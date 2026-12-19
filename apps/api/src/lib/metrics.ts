import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

/** Process, per-route latency, per-dependency health and run metrics. One registry per process. */
export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const httpDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request duration",
    labelNames: ["method", "route", "status_code"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const dependencyUp = new Gauge({
    name: "dependency_up",
    help: "1 if the last call to the dependency succeeded",
    labelNames: ["dependency"],
    registers: [registry],
  });
  const dependencyLatency = new Histogram({
    name: "dependency_latency_seconds",
    help: "Latency of calls to a dependency",
    labelNames: ["dependency"],
    buckets: [0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 30],
    registers: [registry],
  });

  /** Times a call to a dependency and records whether it worked. answered: an error that is a proper answer, such as "not found". */
  async function track<T>(dependency: string, fn: () => Promise<T>, answered: (err: unknown) => boolean = () => false): Promise<T> {
    const end = dependencyLatency.startTimer({ dependency });
    try {
      const result = await fn();
      dependencyUp.set({ dependency }, 1);
      return result;
    } catch (err) {
      dependencyUp.set({ dependency }, answered(err) ? 1 : 0);
      throw err;
    } finally {
      end();
    }
  }

  const syncs = new Counter({
    name: "source_syncs_total",
    help: "Syncs by source (github, npm) and outcome (ok, failed, refused)",
    labelNames: ["kind", "status"],
    registers: [registry],
  });
  const events = new Counter({
    name: "activity_events_total",
    help: "New stars, forks and issues, by whether the company is known",
    labelNames: ["company"],
    registers: [registry],
  });
  const githubBudget = new Gauge({
    name: "github_rate_limit_remaining",
    help: "Points left in GitHub's hourly limit",
    registers: [registry],
  });
  const labels = new Counter({
    name: "issues_labelled_total",
    help: "Issues labelled, by claude or by the word rules",
    labelNames: ["by"],
    registers: [registry],
  });
  const dropped = new Counter({
    name: "issue_quotes_not_found_total",
    help: "Claude labels thrown away because their quote was not in the issue",
    registers: [registry],
  });
  const llmCalls = new Counter({
    name: "llm_calls_total",
    help: "Model calls by purpose (issue) and outcome (ok, retry, failed)",
    labelNames: ["purpose", "status"],
    registers: [registry],
  });
  const queueBacklog = new Gauge({
    name: "job_queue_backlog",
    help: "Jobs waiting: sources to sync, issues to label",
    labelNames: ["queue"],
    registers: [registry],
  });
  const workerLastLoop = new Gauge({
    name: "worker_last_loop_timestamp_seconds",
    help: "Unix time the worker last completed a poll",
    registers: [registry],
  });

  return { registry, httpDuration, track, syncs, events, githubBudget, labels, dropped, llmCalls, queueBacklog, workerLastLoop };
}

export type Metrics = ReturnType<typeof createMetrics>;
