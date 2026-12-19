import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import type { Intent } from "../issues/intent.js";
import { level, signals, WINDOW_DAYS } from "./score.js";

interface Row {
  id: string;
  name: string;
  handle: string | null;
  website: string | null;
  location: string | null;
  description: string | null;
  verified: boolean;
  score: number | null;
  stars: number | null;
  forks: number | null;
  issues: number | null;
  intents: Intent[] | null;
  people: number | null;
  last_at: Date | null;
}
const COLUMNS = `a.id, a.name, a.handle, a.website, a.location, a.description, a.verified,
  s.score, s.stars, s.forks, s.issues, s.intents, s.people, s.last_at`;

const view = (r: Row) => ({
  id: Number(r.id),
  name: r.name,
  handle: r.handle,
  website: r.website,
  location: r.location,
  description: r.description,
  verified: r.verified,
  score: r.score ?? 0,
  level: level(r.score ?? 0),
  stars: r.stars ?? 0,
  forks: r.forks ?? 0,
  issues: r.issues ?? 0,
  intents: r.intents ?? [],
  people: r.people ?? 0,
  lastAt: r.last_at?.toISOString() ?? null,
});
export type Account = ReturnType<typeof view>;

export interface Person {
  login: string;
  evidence: string;
  evidenceKind: string;
}
export interface TimelineItem {
  kind: "star" | "fork" | "issue";
  at: string;
  login: string | null;
  source: string;
  issue: {
    number: number;
    title: string;
    url: string;
    intent: Intent | null;
    summary: string | null;
    quote: string | null;
    by: "claude" | "rules" | null;
  } | null;
}

export class AccountRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Companies active in the last 90 days, strongest signal first. */
  async list(owner: number, page: PageQuery): Promise<{ accounts: Account[]; total: number }> {
    const { rows } = await this.pool.query<Row & { total: number }>(
      `WITH s AS (${signals()})
       SELECT ${COLUMNS}, (SELECT count(*)::int FROM s) AS total FROM s JOIN accounts a ON a.id = s.account_id
       ORDER BY s.score DESC, s.last_at DESC, a.id LIMIT $2 OFFSET $3`,
      [owner, page.limit, page.offset],
    );
    return { accounts: rows.map(view), total: rows[0]?.total ?? 0 };
  }

  async find(owner: number, id: number): Promise<Account | undefined> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM accounts a LEFT JOIN (${signals("AND e.account_id = $2")}) s ON s.account_id = a.id
       WHERE a.api_key_id = $1 AND a.id = $2`,
      [owner, id],
    );
    return rows[0] && view(rows[0]);
  }

  async people(accountId: number): Promise<Person[]> {
    const { rows } = await this.pool.query<Person>(
      `SELECT login, evidence, evidence_kind AS "evidenceKind" FROM people WHERE account_id = $1 ORDER BY lower(login) LIMIT 100`,
      [accountId],
    );
    return rows;
  }

  async timeline(accountId: number): Promise<TimelineItem[]> {
    const { rows } = await this.pool.query<Omit<TimelineItem, "at"> & { at: Date }>(
      `SELECT e.kind, e.at, p.login, s.name AS source,
              CASE WHEN i.event_id IS NULL THEN NULL ELSE json_build_object('number', i.number, 'title', i.title, 'url', i.url,
                'intent', i.intent, 'summary', i.summary, 'quote', i.quote, 'by', i.made_by) END AS issue
       FROM events e JOIN sources s ON s.id = e.source_id LEFT JOIN people p ON p.id = e.person_id LEFT JOIN issues i ON i.event_id = e.id
       WHERE e.account_id = $1 AND e.at > now() - interval '${WINDOW_DAYS} days' ORDER BY e.at DESC LIMIT 100`,
      [accountId],
    );
    return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
  }
}
