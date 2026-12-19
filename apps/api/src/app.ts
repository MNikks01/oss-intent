import express from "express";
import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { AccountRepository } from "./modules/accounts/repository.js";
import { accountRoutes } from "./modules/accounts/routes.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { ReportRepository } from "./modules/reports/repository.js";
import { reportRoutes } from "./modules/reports/routes.js";
import { SourceRepository } from "./modules/sources/repository.js";
import { sourceRoutes } from "./modules/sources/routes.js";
import { ActivityRepository } from "./modules/sync/activity.js";
import { clients } from "./modules/sync/clients.js";
import { isGone } from "./modules/sync/fetch.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in the domain files, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const perKey = (limit: number) => perMinute(limit, (_req, res) => `key:${res.locals.apiKeyId}`);
  const { github, npm } = clients(config, metrics);

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(express.json({ limit: "10kb" }));
  app.use(
    sourceRoutes({
      repo: new SourceRepository(pool),
      check: {
        github: github && ((name) => metrics.track("github", async () => (await github.repo(name)).name, isGone)),
        npm: (name) =>
          metrics.track("npm", async () => (await npm.downloads(name, new Date(Date.now() - 7 * 86_400_000), new Date())).name, isGone),
      },
      authenticate,
      limit: perKey(config.SOURCE_RATE_LIMIT_PER_MINUTE),
    }),
  );
  app.use(accountRoutes({ repo: new AccountRepository(pool), activity: new ActivityRepository(pool, config.HASH_SALT), authenticate }));
  app.use(reportRoutes({ repo: new ReportRepository(pool), authenticate }));
  return finish(app);
}
