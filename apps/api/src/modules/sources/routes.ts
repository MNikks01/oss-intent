import { Router, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { IdParams } from "../../lib/params.js";
import { SourceError } from "../sync/fetch.js";
import type { Kind, SourceRepository } from "./repository.js";

const SourceIn = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("github"),
    name: z
      .string()
      .trim()
      .regex(/^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i, "must look like owner/repository"),
  }),
  z.object({
    kind: z.literal("npm"),
    name: z
      .string()
      .trim()
      .max(214)
      .regex(/^(?:@[a-z\d~-][a-z\d._~-]*\/)?[a-z\d~-][a-z\d._~-]*$/, "must be an npm package name"),
  }),
]);

export interface SourceRouteDeps {
  repo: SourceRepository;
  /** Finds the source and returns the name its home gives it. Undefined where the server is not set up for that kind. */
  check: Record<Kind, ((name: string) => Promise<string>) | undefined>;
  authenticate: RequestHandler;
  /** Each of these calls GitHub or npm, now or a moment later. */
  limit: RequestHandler;
}

export function sourceRoutes({ repo, check, authenticate, limit }: SourceRouteDeps): Router {
  const router = Router();
  const notFound = (res: Response) => void res.status(404).json({ error: "Not found" });

  router.get("/v1/sources", authenticate, async (_req, res) => {
    res.json({ sources: await repo.list(res.locals.apiKeyId!) });
  });

  // Adding the same source again returns the one already there, so a client can safely retry.
  router.post("/v1/sources", authenticate, limit, async (req, res) => {
    const { kind, name } = SourceIn.parse(req.body);
    const find = check[kind];
    if (!find) return void res.status(503).json({ error: "GITHUB_TOKEN is not set on this server" });
    let canonical: string;
    try {
      canonical = await find(name);
    } catch (err) {
      if (!(err instanceof SourceError)) throw err;
      if (err.kind === "gone") return void res.status(400).json({ error: err.message });
      req.log.warn({ err }, "could not check a source");
      return void res.status(502).json({ error: `${err.message}. Try again in a moment` });
    }
    const added = await repo.add(res.locals.apiKeyId!, kind, canonical);
    if (!added) return void res.status(409).json({ error: "This team already has 50 sources" });
    res.status(added.created ? 201 : 200).json({ id: added.id, name: canonical });
  });

  router.post("/v1/sources/:id/sync", authenticate, limit, async (req, res) => {
    if (!(await repo.syncNow(res.locals.apiKeyId!, IdParams.parse(req.params).id))) return notFound(res);
    res.status(202).json({ status: "queued" });
  });

  router.delete("/v1/sources/:id", authenticate, async (req, res) => {
    if (!(await repo.remove(res.locals.apiKeyId!, IdParams.parse(req.params).id))) return notFound(res);
    res.status(204).end();
  });
  return router;
}
