import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { ActivityRepository } from "../sync/activity.js";
import type { AccountRepository } from "./repository.js";

const RemovalIn = z.object({
  login: z
    .string()
    .trim()
    .regex(/^[a-z\d][a-z\d-]{0,38}$/i, "must be a GitHub username"),
});

export interface AccountRouteDeps {
  repo: AccountRepository;
  activity: Pick<ActivityRepository, "removePerson">;
  authenticate: RequestHandler;
}

export function accountRoutes({ repo, activity, authenticate }: AccountRouteDeps): Router {
  const router = Router();

  router.get("/v1/accounts", authenticate, async (req, res) => {
    res.json(await repo.list(res.locals.apiKeyId!, PageQuery.parse(req.query)));
  });

  router.get("/v1/accounts/:id", authenticate, async (req, res) => {
    const account = await repo.find(res.locals.apiKeyId!, IdParams.parse(req.params).id);
    if (!account) return void res.status(404).json({ error: "Not found" });
    const [people, timeline] = await Promise.all([repo.people(account.id), repo.timeline(account.id)]);
    res.json({ ...account, people, timeline });
  });

  // The answer is the same whether or not the person was stored.
  router.post("/v1/removals", authenticate, async (req, res) => {
    await activity.removePerson(res.locals.apiKeyId!, RemovalIn.parse(req.body).login);
    res.status(204).end();
  });
  return router;
}
