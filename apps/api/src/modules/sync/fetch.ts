import { setTimeout as sleep } from "node:timers/promises";
import type { z } from "zod";

/** auth: the credential was refused. gone: 404. retry: rate limits, 5xx, timeouts. */
export class SourceError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "gone" | "retry" | "bad_request",
    /** When the source said to come back, if it did. */
    readonly retryAt?: Date,
  ) {
    super(message);
  }
}

export interface FetchOptions {
  timeoutMs: number;
  fetch?: typeof fetch;
  /** Wait between tries; tests pass 0. */
  retryDelayMs?: number;
  /** Aborted at shutdown, so a long sync stops between or during requests. */
  signal?: AbortSignal;
}
interface Init {
  token?: string;
  json?: unknown;
}

const TRIES = 3;

/** "There is no such repository" comes from a source that is up. */
export const isGone = (err: unknown) => err instanceof SourceError && err.kind === "gone";

/** A read from GitHub or npm: timed out, tried up to 3 times, and checked against a schema. Every call here only reads. */
export async function read<T>(name: string, url: string, schema: z.ZodType<T>, o: FetchOptions, init: Init = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(name, url, schema, o, init);
    } catch (err) {
      if (!(err instanceof SourceError) || err.kind !== "retry" || err.retryAt || attempt === TRIES || o.signal?.aborted) throw err;
      await sleep((o.retryDelayMs ?? 1_000) * attempt, undefined, o.signal ? { signal: o.signal } : {}).catch(() => undefined);
    }
  }
}

async function once<T>(name: string, url: string, schema: z.ZodType<T>, o: FetchOptions, { token, json }: Init): Promise<T> {
  let res: Response;
  let body: unknown;
  try {
    res = await (o.fetch ?? fetch)(url, {
      method: json === undefined ? "GET" : "POST",
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(o.timeoutMs), ...(o.signal ? [o.signal] : [])]),
      headers: {
        // GitHub refuses requests without one.
        "user-agent": "oss-intent",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    body = await res.json().catch(() => null);
  } catch {
    throw new SourceError(`${name} did not answer`, "retry");
  }
  if (!res.ok) {
    const wait = Number(res.headers.get("retry-after"));
    throw new SourceError(
      `${name} returned ${res.status}`,
      kindOf(res.status, JSON.stringify(body)),
      wait > 0 ? new Date(Date.now() + Math.min(wait, 3_600) * 1000) : undefined,
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new SourceError(`${name} sent an answer we do not recognise`, "bad_request");
  return parsed.data;
}

function kindOf(status: number, body: string): SourceError["kind"] {
  // GitHub reports some rate limits as 403.
  if (status === 429 || status >= 500 || (status === 403 && /rate limit|abuse/i.test(body))) return "retry";
  if (status === 401 || status === 403) return "auth";
  return status === 404 ? "gone" : "bad_request";
}
