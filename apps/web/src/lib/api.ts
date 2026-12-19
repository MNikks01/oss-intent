import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const Intent = z.enum(["evaluating", "enterprise", "production", "migration", "other"]);
export type Intent = z.infer<typeof Intent>;
const Level = z.enum(["hot", "warm", "cold"]);
export type Level = z.infer<typeof Level>;

const AccountSummarySchema = z.object({
  id: z.number(),
  name: z.string(),
  handle: z.string().nullable(),
  website: z.string().nullable(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  verified: z.boolean(),
  score: z.number(),
  level: Level,
  stars: z.number(),
  forks: z.number(),
  issues: z.number(),
  intents: z.array(Intent),
  people: z.number(),
  lastAt: z.string().nullable(),
});
export const AccountListSchema = z.object({ accounts: z.array(AccountSummarySchema), total: z.number() });
const TimelineSchema = z.object({
  kind: z.enum(["star", "fork", "issue"]),
  at: z.string(),
  login: z.string().nullable(),
  source: z.string(),
  issue: z
    .object({
      number: z.number(),
      title: z.string(),
      url: z.string(),
      intent: Intent.nullable(),
      summary: z.string().nullable(),
      quote: z.string().nullable(),
      by: z.enum(["claude", "rules"]).nullable(),
    })
    .nullable(),
});
export type TimelineItem = z.infer<typeof TimelineSchema>;
export const AccountSchema = AccountSummarySchema.extend({
  people: z.array(z.object({ login: z.string(), evidence: z.string() })),
  timeline: z.array(TimelineSchema),
});
export const SourceListSchema = z.object({
  sources: z.array(
    z.object({
      id: z.number(),
      kind: z.enum(["github", "npm"]),
      name: z.string(),
      status: z.enum(["ok", "retrying", "stopped"]),
      note: z.string().nullable(),
      stars: z.number().nullable(),
      lastSyncedAt: z.string().nullable(),
    }),
  ),
});
const Count = z.object({ now: z.number(), before: z.number(), known: z.number() });
export const ReportSchema = z.object({
  week: z.string(),
  stars: Count,
  forks: Count,
  issues: Count,
  companies: z.array(
    z.object({ id: z.number(), name: z.string(), level: Level, signals: z.number(), people: z.number(), isNew: z.boolean() }),
  ),
  intents: z.array(
    z.object({
      company: z.string(),
      project: z.string(),
      number: z.number(),
      title: z.string(),
      url: z.string(),
      intent: Intent,
      summary: z.string(),
      quote: z.string(),
    }),
  ),
  packages: z.array(z.object({ name: z.string(), now: z.number(), before: z.number(), days: z.number() })),
});

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

/** A plain-text answer, such as the Markdown report. */
export async function apiText(path: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await call(path, {}, fetchImpl);
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return res.text();
}

export async function apiPost(
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  return send("POST", path, body, fetchImpl);
}

export function apiDelete(path: string, fetchImpl: typeof fetch = fetch) {
  return send("DELETE", path, undefined, fetchImpl);
}

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(
  method: "POST" | "DELETE",
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const res = await call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "login: Invalid".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
