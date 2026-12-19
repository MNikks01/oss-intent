import type pg from "pg";
import { transaction } from "../../lib/tx.js";

export type Kind = "github" | "npm";
export interface SyncJob {
  id: number;
  owner: number;
  kind: Kind;
  name: string;
  attempts: number;
  /** Where the last full read got to. day is npm's. */
  cursor: { star?: string; fork?: string; issue?: string; day?: string };
}
export interface SyncResult {
  cursor: SyncJob["cursor"];
  /** The repository's name now, as it may have been renamed. */
  name?: string;
  stars?: number;
  note: string | null;
}
export interface Source {
  id: number;
  kind: Kind;
  name: string;
  status: "ok" | "retrying" | "stopped";
  note: string | null;
  stars: number | null;
  lastSyncedAt: string | null;
}

const MAX_SOURCES = 50;

export class SourceRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list(owner: number): Promise<Source[]> {
    const { rows } = await this.pool.query<Omit<Source, "id" | "lastSyncedAt"> & { id: string; last_synced_at: Date | null }>(
      `SELECT id, kind, name, status, note, stars, last_synced_at FROM sources WHERE api_key_id = $1 ORDER BY kind, name LIMIT ${MAX_SOURCES}`,
      [owner],
    );
    return rows.map(({ last_synced_at, ...r }) => ({ ...r, id: Number(r.id), lastSyncedAt: last_synced_at?.toISOString() ?? null }));
  }

  /** Adding a source twice returns the one already there. Undefined when the team has as many as it may have. */
  async add(owner: number, kind: Kind, name: string): Promise<{ id: number; created: boolean } | undefined> {
    const { rows } = await this.pool.query<{ id: string; created: boolean }>(
      `INSERT INTO sources (api_key_id, kind, name)
       SELECT $1, $2, $3 WHERE (SELECT count(*) FROM sources WHERE api_key_id = $1) < ${MAX_SOURCES}
          OR EXISTS (SELECT 1 FROM sources WHERE api_key_id = $1 AND kind = $2 AND name = $3)
       ON CONFLICT (api_key_id, kind, name) DO UPDATE SET status = 'ok', sync_after = now()
       RETURNING id, xmax = 0 AS created`,
      [owner, kind, name],
    );
    return rows[0] && { id: Number(rows[0].id), created: rows[0].created };
  }

  /** Deletes a source with its activity, and then the people and companies only it had shown. */
  async remove(owner: number, id: number): Promise<boolean> {
    return transaction(this.pool, async (tx) => {
      const { rowCount } = await tx.query("DELETE FROM sources WHERE id = $2 AND api_key_id = $1", [owner, id]);
      if (!rowCount) return false;
      await tx.query("DELETE FROM people p WHERE api_key_id = $1 AND NOT EXISTS (SELECT 1 FROM events WHERE person_id = p.id)", [owner]);
      await tx.query("DELETE FROM accounts a WHERE api_key_id = $1 AND NOT EXISTS (SELECT 1 FROM people WHERE account_id = a.id)", [owner]);
      return true;
    });
  }

  async syncNow(owner: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "UPDATE sources SET sync_after = now(), status = CASE status WHEN 'stopped' THEN 'ok' ELSE status END WHERE id = $2 AND api_key_id = $1",
      [owner, id],
    );
    return rowCount === 1;
  }

  async claim(limit: number, leaseMs: number): Promise<SyncJob[]> {
    const { rows } = await this.pool.query<{
      id: string;
      api_key_id: string;
      kind: Kind;
      name: string;
      attempts: number;
      cursor: SyncJob["cursor"];
    }>(
      `WITH due AS (
         SELECT id FROM sources WHERE status <> 'stopped' AND sync_after <= now() ORDER BY sync_after LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE sources s SET sync_after = now() + make_interval(secs => $2::float8 / 1000), attempts = s.attempts + 1
       FROM due WHERE s.id = due.id RETURNING s.id, s.api_key_id, s.kind, s.name, s.attempts, s.cursor`,
      [limit, leaseMs],
    );
    return rows.map(({ api_key_id, ...r }) => ({ ...r, id: Number(r.id), owner: Number(api_key_id) }));
  }

  async synced(id: number, r: SyncResult, nextMs: number): Promise<void> {
    await this.pool.query(
      `UPDATE sources s SET status = 'ok', note = $3, attempts = 0, cursor = $2, stars = COALESCE($4, stars), last_synced_at = now(),
              sync_after = now() + make_interval(secs => $6::float8 / 1000),
              -- A renamed repository keeps its old name if the new one is already listed.
              name = CASE WHEN EXISTS (SELECT 1 FROM sources o WHERE o.api_key_id = s.api_key_id AND o.kind = s.kind AND o.name = $5)
                     THEN s.name ELSE COALESCE($5, s.name) END
       WHERE id = $1`,
      [id, JSON.stringify(r.cursor), r.note, r.stars ?? null, r.name ?? null, nextMs],
    );
  }

  /** null stops it until someone asks for a sync. */
  async failed(id: number, note: string, retryMs: number | null): Promise<void> {
    await this.pool.query(
      `UPDATE sources SET status = CASE WHEN $3::float8 IS NULL THEN 'stopped' ELSE 'retrying' END, note = $2,
              sync_after = now() + make_interval(secs => COALESCE($3::float8, 0) / 1000) WHERE id = $1`,
      [id, note, retryMs],
    );
  }

  /** Puts a job back at shutdown without counting the attempt. */
  async release(id: number): Promise<void> {
    await this.pool.query("UPDATE sources SET sync_after = now(), attempts = GREATEST(attempts - 1, 0) WHERE id = $1", [id]);
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM sources WHERE status <> 'stopped' AND sync_after <= now()",
    );
    return rows[0]!.n;
  }
}
