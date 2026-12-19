import { createServer } from "node:http";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { ClaudeLlm, noLlm } from "./modules/llm/claude.js";
import { labelIssue } from "./modules/issues/label.js";
import { IssueRepository } from "./modules/issues/repository.js";
import { SourceRepository } from "./modules/sources/repository.js";
import { ActivityRepository } from "./modules/sync/activity.js";
import { clients } from "./modules/sync/clients.js";
import { syncSource } from "./modules/sync/sync.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool(config, log, "oss-intent-worker");
await migrate(pool);
const metrics = createMetrics();
const stop = new AbortController();
const sources = new SourceRepository(pool);
const issues = new IssueRepository(pool);
const llm = config.ANTHROPIC_API_KEY ? new ClaudeLlm(config.ANTHROPIC_API_KEY, config.MODEL, config.LLM_TIMEOUT_MS) : noLlm;
if (!llm.enabled) log.warn("ANTHROPIC_API_KEY is not set: word rules label the issues");
const { github, npm } = clients(config, metrics, stop.signal);
if (!github) log.warn("GITHUB_TOKEN is not set: repositories are not synced");
const syncDeps = {
  sources,
  repo: new ActivityRepository(pool, config.HASH_SALT),
  github,
  npm,
  metrics,
  log,
  intervalMs: config.SYNC_INTERVAL_MS,
  backfillDays: config.BACKFILL_DAYS,
  signal: stop.signal,
};
const labelDeps = { repo: issues, llm, metrics, log, maxAttempts: config.JOB_MAX_ATTEMPTS, signal: stop.signal };
// A lease outlives the slowest job: a first read of a popular repository, or a model call with the SDK's 2 retries. Both can
// run twice safely, so a job whose worker died is simply done again.
const syncLeaseMs = 15 * 60_000;
const labelLeaseMs = config.LLM_TIMEOUT_MS * 3 + 30_000;

let lastLoop = Date.now();

const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    // Unhealthy if the loop has not polled for a minute (or 20 poll intervals, if longer).
    const stalled = Date.now() - lastLoop > Math.max(60_000, config.POLL_INTERVAL_MS * 20);
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.listen(config.WORKER_PORT, config.HOST);

const inFlight = new Set<Promise<void>>();
let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop claiming and interrupt in-flight jobs; each puts itself back in the queue. Then release resources.
  async () => {
    stop.abort();
    await loopDone;
    await Promise.allSettled(inFlight);
  },
  () => closeServer(health),
  () => pool.end(),
]);

function start(p: Promise<void>, what: object) {
  const tracked = p
    .catch((err: unknown) => log.error({ err, ...what }, "job failed to record; it will be retried after its lease"))
    .finally(() => {
      inFlight.delete(tracked);
      wake(); // a slot is free: claim the next job now rather than at the next poll
    });
  inFlight.add(tracked);
}

let wake = () => {};
let lastBacklog = 0;

async function tick() {
  // Labels first: they are short, and a first sync of a popular repository is not.
  const free = config.WORKER_CONCURRENCY - inFlight.size;
  const due = free > 0 ? await issues.claim(free, labelLeaseMs) : [];
  for (const i of due) start(labelIssue(i, labelDeps), { eventId: i.eventId });
  // Syncs never take the last slot, so a slow source cannot hold up the labels.
  const left = config.WORKER_CONCURRENCY - inFlight.size - 1;
  const jobs = left > 0 ? await sources.claim(left, syncLeaseMs) : [];
  for (const j of jobs) start(syncSource(j, syncDeps), { sourceId: j.id });
  // Queue counts run once per poll interval, not once per claim.
  if (Date.now() - lastBacklog >= config.POLL_INTERVAL_MS) {
    lastBacklog = Date.now();
    const [sync, label] = await Promise.all([sources.backlog(), issues.backlog()]);
    metrics.queueBacklog.set({ queue: "sync" }, sync);
    metrics.queueBacklog.set({ queue: "label" }, label);
  }
  return due.length + jobs.length;
}

async function loop() {
  while (!stop.signal.aborted) {
    let claimed = 0;
    try {
      claimed = await tick();
    } catch (err) {
      log.error({ err }, "worker tick failed");
    }
    lastLoop = Date.now();
    metrics.workerLastLoop.set(lastLoop / 1000);
    // Poll again straight away while there is work and spare capacity.
    if (claimed > 0 && inFlight.size < config.WORKER_CONCURRENCY) continue;
    // Sleep until the poll interval passes, a job finishes, or shutdown starts.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.signal.removeEventListener("abort", done);
        wake = () => {};
        resolve();
      };
      const timer = setTimeout(done, config.POLL_INTERVAL_MS);
      stop.signal.addEventListener("abort", done);
      wake = done;
    });
  }
}

loopDone = loop();
await loopDone;
