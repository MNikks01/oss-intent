import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import type { SourceRepository, SyncJob, SyncResult } from "../sources/repository.js";
import type { ActivityRepository } from "./activity.js";
import { attribute } from "./attribute.js";
import { isGone, SourceError } from "./fetch.js";
import { STREAMS, type Activity, type GitHub } from "./github.js";
import type { Npm } from "./npm.js";

export interface SyncDeps {
  sources: Pick<SourceRepository, "synced" | "failed" | "release">;
  repo: ActivityRepository;
  /** Undefined without a GitHub token. */
  github: GitHub | undefined;
  npm: Npm;
  metrics: Metrics;
  log: { warn(obj: object, msg: string): void };
  intervalMs: number;
  backfillDays: number;
  /** Aborted at shutdown. */
  signal?: AbortSignal;
}

const DAY = 86_400_000;
/** A page is 100 stars or forks, or 50 issues. */
export const MAX_PAGES = 100;
const ENRICH_BATCH = 25;
const ENRICH_PER_RUN = 200;

/** Syncs one repository or package. A failed sync keeps what it stored and reads again from the old cursor. */
export async function syncSource(job: SyncJob, d: SyncDeps): Promise<void> {
  try {
    const result = await d.metrics.track(job.kind, () => (job.kind === "github" ? syncGitHub(job, d) : syncNpm(job, d)), isGone);
    d.metrics.syncs.inc({ kind: job.kind, status: "ok" });
    await d.sources.synced(job.id, result, d.intervalMs);
  } catch (err) {
    if (d.signal?.aborted) return d.sources.release(job.id);
    if (!(err instanceof SourceError)) throw err;
    d.metrics.syncs.inc({ kind: job.kind, status: err.kind === "auth" ? "refused" : "failed" });
    d.log.warn({ err, sourceId: job.id }, err.kind === "gone" ? "a source is gone; syncing stopped" : "sync failed; it will be retried");
    // A refused token is the server's, not this repository's, so every repository keeps trying.
    const waitMs = err.retryAt ? Math.max(1_000, +err.retryAt - Date.now()) : 30_000 + backoffMs(job.attempts) * 5;
    await d.sources.failed(job.id, err.message, err.kind === "gone" ? null : waitMs);
  }
}

async function syncGitHub(job: SyncJob, d: SyncDeps): Promise<SyncResult> {
  if (!d.github) throw new SourceError("GITHUB_TOKEN is not set on the server", "retry");
  const { name, stars } = await d.github.repo(job.name);
  const owner = name.split("/")[0]!;
  const cursor = { ...job.cursor };
  const cut: string[] = [];
  for (const stream of STREAMS) {
    const since = new Date(job.cursor[stream] ?? Date.now() - d.backfillDays * DAY);
    let newest = since;
    let after: string | null = null;
    for (let page = 1; ; page++) {
      const { items, next } = await d.github.page(stream, name, after);
      // Newest first, so the first page holds the next cursor. An equal time is read again and dropped as a duplicate.
      const fresh = items.filter((a) => a.at >= since);
      for (const a of fresh) if (a.at > newest) newest = a.at;
      await store(job, owner, fresh, d);
      if (!next || fresh.length < items.length) break;
      if (page === MAX_PAGES) {
        cut.push(`${stream}s`);
        break;
      }
      after = next;
    }
    cursor[stream] = newest.toISOString();
  }
  await enrich(job.owner, d.github, d.repo);
  return {
    cursor,
    name,
    stars,
    note: cut.length ? `Only the newest ${cut.join(" and ")} of the period were read: there were too many` : null,
  };
}

async function store(job: SyncJob, repoOwner: string, items: Activity[], d: SyncDeps): Promise<void> {
  const rows = items
    .map((a) => ({ ...a, company: a.who && attribute(a.who, repoOwner) }))
    // The team's own people starring their own project is not interest.
    .filter((a) => !a.insider && a.company?.key !== ownKey(repoOwner) && a.who?.login.toLowerCase() !== repoOwner.toLowerCase());
  if (!rows.length) return;
  const { added, attributed } = await d.repo.save(job.owner, job.id, rows);
  d.metrics.events.inc({ company: "known" }, attributed);
  d.metrics.events.inc({ company: "unknown" }, added - attributed);
}
const ownKey = (owner: string) => attribute({ githubId: 0, login: "", company: `@${owner}`, orgs: [] }, "")?.key;

/** Adds each organisation's public details. A handle that is not an organisation was never a company, so it goes. */
async function enrich(owner: number, github: GitHub, repo: ActivityRepository): Promise<void> {
  const todo = await repo.toEnrich(owner, ENRICH_PER_RUN);
  for (let i = 0; i < todo.length; i += ENRICH_BATCH) {
    const batch = todo.slice(i, i + ENRICH_BATCH);
    const found = new Map((await github.orgs(batch.map((a) => a.handle))).map((o) => [o.login.toLowerCase(), o]));
    for (const a of batch) {
      const org = found.get(a.handle.toLowerCase());
      await (org ? repo.enrich(owner, a.id, org) : repo.notAnOrg(a.id));
    }
  }
}

async function syncNpm(job: SyncJob, d: SyncDeps): Promise<SyncResult> {
  // npm fills in recent days late and sometimes corrects them, so the last week is read again.
  const from = job.cursor.day ? +new Date(job.cursor.day) - 7 * DAY : Date.now() - d.backfillDays * DAY;
  const { days } = await d.npm.downloads(job.name, new Date(from), new Date());
  await d.repo.saveDownloads(job.id, days);
  const last = days.at(-1)?.day ?? job.cursor.day;
  return { cursor: last ? { day: last } : {}, note: null };
}
