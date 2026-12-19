/** What each signal is worth. Plain numbers on purpose: anyone can add up an account's score from its page. */
export const WEIGHTS = { star: 1, fork: 3, issue: 5, buyingIssue: 15, extraPerson: 3 };
/** Signals older than this count half, and after WINDOW_DAYS not at all. */
export const FRESH_DAYS = 30;
export const WINDOW_DAYS = 90;

/** One row per company with activity in the window. $1 is the team; `and` can narrow it further. */
export const signals = (and = "") => `
  SELECT e.account_id,
    (sum(CASE e.kind WHEN 'star' THEN ${WEIGHTS.star} WHEN 'fork' THEN ${WEIGHTS.fork}
           ELSE CASE WHEN i.intent <> 'other' THEN ${WEIGHTS.buyingIssue} ELSE ${WEIGHTS.issue} END END
         * CASE WHEN e.at > now() - interval '${FRESH_DAYS} days' THEN 1 ELSE 0.5 END)
       + ${WEIGHTS.extraPerson} * (count(DISTINCT e.person_id) - 1))::float8 AS score,
    count(*) FILTER (WHERE e.kind = 'star')::int AS stars,
    count(*) FILTER (WHERE e.kind = 'fork')::int AS forks,
    count(*) FILTER (WHERE e.kind = 'issue')::int AS issues,
    array_remove(array_agg(DISTINCT i.intent) FILTER (WHERE i.intent <> 'other'), NULL) AS intents,
    count(DISTINCT e.person_id)::int AS people,
    max(e.at) AS last_at
  FROM events e LEFT JOIN issues i ON i.event_id = e.id
  WHERE e.api_key_id = $1 AND e.account_id IS NOT NULL AND e.at > now() - interval '${WINDOW_DAYS} days' ${and}
  GROUP BY e.account_id`;

export const level = (score: number) => (score >= 20 ? "hot" : score >= 8 ? "warm" : "cold");
