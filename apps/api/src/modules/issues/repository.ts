import type pg from "pg";
import type { Label } from "./intent.js";

export interface LabelJob {
  eventId: number;
  attempts: number;
  project: string;
  title: string;
  body: string;
}

export class IssueRepository {
  constructor(private readonly pool: pg.Pool) {}

  async claim(limit: number, leaseMs: number): Promise<LabelJob[]> {
    const { rows } = await this.pool.query<{
      event_id: string;
      label_attempts: number;
      project: string;
      title: string;
      body: string | null;
    }>(
      `WITH due AS (
         SELECT event_id FROM issues WHERE label_after <= now() ORDER BY label_after LIMIT $1 FOR UPDATE SKIP LOCKED
       ), taken AS (
         UPDATE issues i SET label_after = now() + make_interval(secs => $2::float8 / 1000), label_attempts = i.label_attempts + 1
         FROM due WHERE i.event_id = due.event_id RETURNING i.event_id, i.label_attempts, i.title, i.body
       )
       SELECT t.*, s.name AS project FROM taken t JOIN events e ON e.id = t.event_id JOIN sources s ON s.id = e.source_id`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      eventId: Number(r.event_id),
      attempts: r.label_attempts,
      project: r.project,
      title: r.title,
      body: r.body ?? "",
    }));
  }

  /** The issue's text has done its job, so it is not kept. */
  async save(eventId: number, l: Label, by: "claude" | "rules"): Promise<void> {
    await this.pool.query(
      `UPDATE issues SET intent = $2, summary = NULLIF($3, ''), quote = NULLIF($4, ''), made_by = $5, body = NULL, label_after = NULL
       WHERE event_id = $1`,
      [eventId, l.intent, l.summary, l.quote, by],
    );
  }

  async retry(eventId: number, inMs: number): Promise<void> {
    await this.pool.query("UPDATE issues SET label_after = now() + make_interval(secs => $2::float8 / 1000) WHERE event_id = $1", [
      eventId,
      inMs,
    ]);
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM issues WHERE label_after <= now()");
    return rows[0]!.n;
  }
}
