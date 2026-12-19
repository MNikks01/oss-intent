import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { LlmError, type Llm } from "../llm/claude.js";
import { holds, prose, redact, type Label } from "./intent.js";
import type { IssueRepository, LabelJob } from "./repository.js";
import { ruleLabel } from "./rules.js";

export interface LabelDeps {
  repo: Pick<IssueRepository, "save" | "retry">;
  llm: Llm;
  metrics: Metrics;
  log: { warn(obj: object, msg: string): void };
  maxAttempts: number;
  random?: () => number;
  /** Aborted at shutdown. */
  signal?: AbortSignal;
}

/** Labels one issue. Claude when it is on; the word rules when it is off, keeps failing, or quotes something that is not there. */
export async function labelIssue(job: LabelJob, d: LabelDeps): Promise<void> {
  const issue = { title: job.title, body: prose(job.body) };
  let label: Label | undefined;
  if (d.llm.enabled) {
    const shown = { title: redact(issue.title), body: redact(issue.body) };
    try {
      const answer = await d.metrics.track("anthropic", () => d.llm.label({ project: job.project, ...shown }, d.signal));
      d.metrics.llmCalls.inc({ purpose: "issue", status: "ok" });
      if (holds(answer, shown)) label = answer.intent === "other" ? { intent: "other", summary: "", quote: "" } : answer;
      else d.metrics.dropped.inc();
    } catch (err) {
      if (d.signal?.aborted) return d.repo.retry(job.eventId, 0);
      const retry = err instanceof LlmError && err.retryable && job.attempts < d.maxAttempts;
      d.metrics.llmCalls.inc({ purpose: "issue", status: retry ? "retry" : "failed" });
      if (retry) return d.repo.retry(job.eventId, backoffMs(job.attempts, d.random));
      d.log.warn({ err, eventId: job.eventId }, "Claude could not label an issue; using the word rules");
    }
  }
  const by = label ? "claude" : "rules";
  await d.repo.save(job.eventId, label ?? ruleLabel(issue), by);
  d.metrics.labels.inc({ by });
}
