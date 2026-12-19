import type pg from "pg";
import { level, signals } from "../accounts/score.js";
import type { Intent } from "../issues/intent.js";
import type { Report } from "./report.js";

const LIMIT = 10;

export class ReportRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** A week from Monday 00:00 UTC, next to the week before it. */
  async weekly(owner: number, monday: string): Promise<Report> {
    const week = `$2::date::timestamp AT TIME ZONE 'UTC'`;
    const inWeek = `e.at >= ${week} AND e.at < ${week} + interval '7 days'`;
    const [activity, companies, issues, packages] = await Promise.all([
      this.pool.query<{ kind: "star" | "fork" | "issue"; now: number; before: number; known: number }>(
        `SELECT kind, count(*) FILTER (WHERE ${inWeek})::int AS now, count(*) FILTER (WHERE e.at < ${week})::int AS before,
                count(*) FILTER (WHERE ${inWeek} AND account_id IS NOT NULL)::int AS known
         FROM events e WHERE api_key_id = $1 AND e.at >= ${week} - interval '7 days' AND e.at < ${week} + interval '7 days'
         GROUP BY kind`,
        [owner, monday],
      ),
      // Active this week, strongest first. New: nothing from them before this week.
      this.pool.query<{ id: string; name: string; score: number; now: number; people: number; fresh: boolean }>(
        `WITH w AS (
           SELECT e.account_id, count(*)::int AS now, count(DISTINCT e.person_id)::int AS people
           FROM events e WHERE e.api_key_id = $1 AND e.account_id IS NOT NULL AND ${inWeek} GROUP BY e.account_id
         ), s AS (${signals("AND e.account_id IN (SELECT account_id FROM events e WHERE e.api_key_id = $1 AND e.account_id IS NOT NULL AND " + inWeek + ")")})
         SELECT a.id, a.name, COALESCE(s.score, 0) AS score, w.now, w.people,
                NOT EXISTS (SELECT 1 FROM events o WHERE o.account_id = a.id AND o.at < ${week}) AS fresh
         FROM w JOIN accounts a ON a.id = w.account_id LEFT JOIN s ON s.account_id = a.id
         ORDER BY score DESC, w.now DESC, a.id LIMIT ${LIMIT}`,
        [owner, monday],
      ),
      this.pool.query<{
        company: string;
        project: string;
        number: number;
        title: string;
        url: string;
        intent: Intent;
        summary: string;
        quote: string;
      }>(
        `SELECT a.name AS company, s.name AS project, i.number, i.title, i.url, i.intent, i.summary, i.quote
         FROM events e JOIN issues i ON i.event_id = e.id JOIN accounts a ON a.id = e.account_id JOIN sources s ON s.id = e.source_id
         WHERE e.api_key_id = $1 AND i.intent <> 'other' AND ${inWeek} ORDER BY e.at DESC LIMIT ${LIMIT}`,
        [owner, monday],
      ),
      this.pool.query<{ name: string; now: string | null; before: string | null; days: number }>(
        `SELECT s.name, sum(d.count) FILTER (WHERE d.day >= $2::date) AS now, sum(d.count) FILTER (WHERE d.day < $2::date) AS before,
                count(d.day) FILTER (WHERE d.day >= $2::date)::int AS days
         FROM sources s LEFT JOIN downloads d ON d.source_id = s.id AND d.day >= $2::date - 7 AND d.day < $2::date + 7
         WHERE s.api_key_id = $1 AND s.kind = 'npm' GROUP BY s.id ORDER BY s.name`,
        [owner, monday],
      ),
    ]);
    const count = (kind: "star" | "fork" | "issue") => {
      const r = activity.rows.find((x) => x.kind === kind);
      return { now: r?.now ?? 0, before: r?.before ?? 0, known: r?.known ?? 0 };
    };
    return {
      week: monday,
      stars: count("star"),
      forks: count("fork"),
      issues: count("issue"),
      companies: companies.rows.map((c) => ({
        id: Number(c.id),
        name: c.name,
        level: level(c.score),
        signals: c.now,
        people: c.people,
        isNew: c.fresh,
      })),
      intents: issues.rows,
      packages: packages.rows.map((p) => ({ name: p.name, now: Number(p.now ?? 0), before: Number(p.before ?? 0), days: p.days })),
    };
  }
}
