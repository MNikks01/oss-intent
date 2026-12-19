import { createHmac } from "node:crypto";
import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import { companyKey, type Attribution } from "./attribute.js";
import type { Activity, Org } from "./github.js";

const MAX_BODY = 8_000;
/** Postgres text cannot hold a NUL. */
const clean = (s: string, max: number) => s.replaceAll("\0", "").slice(0, max);

/** Taken by syncs and removals, so nobody is stored again by a sync that was already running when they asked to leave. */
const LOCK = "SELECT pg_advisory_xact_lock(1001, $1::int)";

export class ActivityRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly salt: string,
  ) {}

  private hash(s: string): string {
    return createHmac("sha256", this.salt).update(s).digest("hex");
  }
  private identities(who: { githubId: number; login: string }): string[] {
    return [this.hash(`id:${who.githubId}`), this.hash(`login:${who.login.toLowerCase()}`)];
  }

  /** Stores a page of activity. People without a stated company, or who asked to be left out, are counted but not stored. */
  async save(
    owner: number,
    sourceId: number,
    items: (Activity & { company: Attribution | null })[],
  ): Promise<{ added: number; attributed: number }> {
    const known = new Map(
      items.flatMap((a) => (a.who && a.company ? [[a.who.githubId, { who: a.who, company: a.company }] as const] : [])),
    );
    return transaction(this.pool, async (tx) => {
      await tx.query(LOCK, [owner]);
      const { rows: gone } = await tx.query<{ hash: string }>("SELECT hash FROM removals WHERE api_key_id = $1 AND hash = ANY($2)", [
        owner,
        [...known.values()].flatMap((k) => this.identities(k.who)),
      ]);
      const removed = new Set(gone.map((r) => r.hash));
      const matched = [...known.values()].filter((k) => !this.identities(k.who).some((h) => removed.has(h)));
      // A company already known by this handle may go by another key: its organisation's name, once looked up.
      const { rows: handles } = await tx.query<{ handle: string; key: string }>(
        "SELECT lower(handle) AS handle, key FROM accounts WHERE api_key_id = $1 AND lower(handle) = ANY($2)",
        [owner, matched.flatMap((p) => p.company.handle?.toLowerCase() ?? [])],
      );
      const keyOf = new Map(handles.map((h) => [h.handle, h.key]));
      const people = matched.map((p) => ({
        ...p,
        company: { ...p.company, key: keyOf.get(p.company.handle?.toLowerCase() ?? "") ?? p.company.key },
      }));
      const companies = [...new Map(people.map((p) => [p.company.key, p.company])).values()];
      const { rows: accounts } = await tx.query<{ id: string; key: string }>(
        `INSERT INTO accounts (api_key_id, key, name, handle, website)
         SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[])
         ON CONFLICT (api_key_id, key) DO UPDATE
           SET handle = COALESCE(accounts.handle, EXCLUDED.handle), website = COALESCE(accounts.website, EXCLUDED.website)
         RETURNING id, key`,
        [
          owner,
          companies.map((c) => c.key),
          companies.map((c) => clean(c.name, 120)),
          companies.map((c) => c.handle),
          companies.map((c) => c.website),
        ],
      );
      const accountOf = new Map(accounts.map((a) => [a.key, a.id]));
      const { rows: stored } = await tx.query<{ id: string; github_id: string; account_id: string }>(
        `INSERT INTO people (api_key_id, account_id, github_id, login, evidence_kind, evidence)
         SELECT $1, * FROM unnest($2::bigint[], $3::bigint[], $4::text[], $5::text[], $6::text[])
         ON CONFLICT (api_key_id, github_id) DO UPDATE
           SET account_id = EXCLUDED.account_id, login = EXCLUDED.login, evidence_kind = EXCLUDED.evidence_kind, evidence = EXCLUDED.evidence
         RETURNING id, github_id, account_id`,
        [
          owner,
          people.map((p) => accountOf.get(p.company.key)),
          people.map((p) => p.who.githubId),
          people.map((p) => p.who.login),
          people.map((p) => p.company.kind),
          people.map((p) => clean(p.company.evidence, 200)),
        ],
      );
      const personOf = new Map(stored.map((p) => [Number(p.github_id), p]));
      const rows = items.map((a) => ({ a, key: this.hash(a.id), person: a.who ? personOf.get(a.who.githubId) : undefined }));
      const { rows: added } = await tx.query<{ id: string; event_key: string; attributed: boolean }>(
        `INSERT INTO events (api_key_id, source_id, account_id, person_id, kind, event_key, at)
         SELECT $1, $2, * FROM unnest($3::bigint[], $4::bigint[], $5::text[], $6::text[], $7::timestamptz[])
         ON CONFLICT (source_id, event_key) DO NOTHING
         RETURNING id, event_key, account_id IS NOT NULL AS attributed`,
        [
          owner,
          sourceId,
          rows.map((r) => r.person?.account_id ?? null),
          rows.map((r) => r.person?.id ?? null),
          rows.map((r) => r.a.kind),
          rows.map((r) => r.key),
          rows.map((r) => r.a.at),
        ],
      );
      const eventOf = new Map(added.filter((e) => e.attributed).map((e) => [e.event_key, e.id]));
      const issues = rows.flatMap(({ a, key }) => {
        const event = eventOf.get(key);
        return a.issue && event ? [{ ...a.issue, event }] : [];
      });
      if (issues.length)
        await tx.query(
          `INSERT INTO issues (event_id, number, title, url, body, label_after)
           SELECT *, now() FROM unnest($1::bigint[], $2::int[], $3::text[], $4::text[], $5::text[])`,
          [
            issues.map((i) => i.event),
            issues.map((i) => i.number),
            issues.map((i) => clean(i.title, 300)),
            issues.map((i) => i.url),
            issues.map((i) => clean(i.body, MAX_BODY)),
          ],
        );
      return { added: added.length, attributed: eventOf.size };
    });
  }

  /** Accounts whose organisation has not been looked up for a month. */
  async toEnrich(owner: number, limit: number): Promise<{ id: number; handle: string }[]> {
    const { rows } = await this.pool.query<{ id: string; handle: string }>(
      `SELECT id, handle FROM accounts
       WHERE api_key_id = $1 AND handle IS NOT NULL AND (enriched_at IS NULL OR enriched_at < now() - interval '30 days')
       ORDER BY enriched_at NULLS FIRST LIMIT $2`,
      [owner, limit],
    );
    return rows.map((r) => ({ id: Number(r.id), handle: r.handle }));
  }

  /**
   * Stores an organisation's public details. People who wrote the company's name instead of its handle are the same company,
   * so a verified organisation takes over the account of that name. Anyone can call an unverified one "Google".
   */
  async enrich(owner: number, accountId: number, o: Org): Promise<void> {
    const name = clean(o.name?.trim() ?? "", 120);
    await transaction(this.pool, async (tx) => {
      await tx.query(LOCK, [owner]);
      const key = companyKey(name);
      if (o.verified && key) {
        const { rows } = await tx.query<{ id: string; free: boolean }>(
          `SELECT id, handle IS NULL AS free FROM accounts WHERE api_key_id = $1 AND key = $2 AND id <> $3`,
          [owner, key, accountId],
        );
        const same = rows[0];
        if (same?.free) {
          await tx.query("UPDATE people SET account_id = $2 WHERE account_id = $1", [same.id, accountId]);
          await tx.query("UPDATE events SET account_id = $2 WHERE account_id = $1", [same.id, accountId]);
          await tx.query("DELETE FROM accounts WHERE id = $1", [same.id]);
        }
        if (!same || same.free) await tx.query("UPDATE accounts SET key = $2 WHERE id = $1", [accountId, key]);
      }
      await tx.query(
        `UPDATE accounts SET name = COALESCE(NULLIF($2, ''), name), website = COALESCE($3, website), location = $4, description = $5,
                verified = $6, enriched_at = now() WHERE id = $1`,
        [accountId, name, o.website, o.location && clean(o.location, 120), o.description && clean(o.description, 300), o.verified],
      );
    });
  }

  /** The handle is not an organisation. The account stays only if someone named the company another way. */
  async notAnOrg(accountId: number): Promise<void> {
    await transaction(this.pool, async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE accounts SET handle = NULL WHERE id = $1
         AND EXISTS (SELECT 1 FROM people WHERE account_id = $1 AND evidence_kind <> 'handle')`,
        [accountId],
      );
      if (rowCount) return;
      await tx.query("DELETE FROM issues i USING events e WHERE e.id = i.event_id AND e.account_id = $1", [accountId]);
      await tx.query("DELETE FROM accounts WHERE id = $1", [accountId]);
    });
  }

  async saveDownloads(sourceId: number, days: { day: string; count: number }[]): Promise<void> {
    await this.pool.query(
      `INSERT INTO downloads (source_id, day, count) SELECT $1, * FROM unnest($2::date[], $3::bigint[])
       ON CONFLICT (source_id, day) DO UPDATE SET count = EXCLUDED.count`,
      [sourceId, days.map((d) => d.day), days.map((d) => d.count)],
    );
  }

  /** Deletes a person and the issues they wrote, and keeps them out from now on. Their activity stays as a bare count. */
  async removePerson(owner: number, login: string): Promise<void> {
    await transaction(this.pool, async (tx) => {
      await tx.query(LOCK, [owner]);
      const { rows } = await tx.query<{ id: string; github_id: string; account_id: string }>(
        "SELECT id, github_id, account_id FROM people WHERE api_key_id = $1 AND lower(login) = lower($2)",
        [owner, login],
      );
      await tx.query("INSERT INTO removals (api_key_id, hash) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING", [
        owner,
        [this.hash(`login:${login.toLowerCase()}`), ...rows.map((r) => this.hash(`id:${r.github_id}`))],
      ]);
      for (const p of rows) {
        await tx.query("DELETE FROM issues i USING events e WHERE e.id = i.event_id AND e.person_id = $1", [p.id]);
        await tx.query("UPDATE events SET account_id = NULL WHERE person_id = $1", [p.id]);
        await tx.query("DELETE FROM people WHERE id = $1", [p.id]);
        await tx.query("DELETE FROM accounts a WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM people WHERE account_id = a.id)", [
          p.account_id,
        ]);
      }
    });
  }
}
