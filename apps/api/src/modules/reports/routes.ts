import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { mondayOf, toMarkdown } from "./report.js";
import type { ReportRepository } from "./repository.js";

const DAY = 86_400_000;
const Query = z.object({
  /** Any day of the week wanted. Left out, the last full week. */
  week: z.iso.date().optional(),
  format: z.enum(["json", "md"]).default("json"),
});

export function reportRoutes({ repo, authenticate }: { repo: ReportRepository; authenticate: RequestHandler }): Router {
  const router = Router();
  router.get("/v1/reports/weekly", authenticate, async (req, res) => {
    const { week, format } = Query.parse(req.query);
    const report = await repo.weekly(res.locals.apiKeyId!, mondayOf(week ? new Date(week) : new Date(Date.now() - 7 * DAY)));
    if (format === "md") res.type("text/markdown").send(toMarkdown(report));
    else res.json(report);
  });
  return router;
}
