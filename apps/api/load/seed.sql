-- Load-test data for one team: 10 repositories, 120,000 stars, forks and issues in 90 days, 40% of them from 3,000 known companies.
-- psql "$DATABASE_URL" -v key_id=<api_keys.id> -f apps/api/load/seed.sql
INSERT INTO sources (api_key_id, kind, name, status) SELECT :key_id, 'github', 'load/repo' || g, 'stopped' FROM generate_series(1, 10) g;
INSERT INTO sources (api_key_id, kind, name, status) SELECT :key_id, 'npm', 'load-package' || g, 'stopped' FROM generate_series(1, 5) g;
INSERT INTO downloads (source_id, day, count)
SELECT s.id, current_date - n, 1000 + n FROM sources s, generate_series(1, 90) n WHERE s.api_key_id = :key_id AND s.kind = 'npm';
INSERT INTO accounts (api_key_id, key, name, website, location, enriched_at)
SELECT :key_id, 'load' || g, 'Load company ' || g, 'https://load' || g || '.example', 'Pune', now() FROM generate_series(1, 3000) g;
INSERT INTO people (api_key_id, account_id, github_id, login, evidence_kind, evidence)
SELECT :key_id, a.id, a.id * 10 + n, 'load-' || a.id || '-' || n, 'name', 'Profile says "' || a.name || '"'
FROM accounts a, generate_series(1, 4) n WHERE a.api_key_id = :key_id;
WITH p AS (SELECT array_agg(id) AS ids, array_agg(account_id) AS accounts FROM people WHERE api_key_id = :key_id),
     s AS (SELECT array_agg(id) AS ids FROM sources WHERE api_key_id = :key_id AND kind = 'github'),
     -- Squaring makes a few companies far busier than the rest, as they are in life.
     g AS (SELECT n, 1 + floor(power(random(), 2) * 12000)::int AS person FROM generate_series(1, 120000) n)
INSERT INTO events (api_key_id, source_id, account_id, person_id, kind, event_key, at)
SELECT :key_id, s.ids[1 + n % 10], CASE WHEN n % 5 < 2 THEN p.accounts[person] END, CASE WHEN n % 5 < 2 THEN p.ids[person] END,
       CASE WHEN n / 5 % 20 < 14 THEN 'star' WHEN n / 5 % 20 < 17 THEN 'fork' ELSE 'issue' END, md5(n::text) || md5('x' || n), now() - random() * interval '90 days'
FROM g, p, s;
INSERT INTO issues (event_id, number, title, url, intent, summary, quote, made_by)
SELECT id, id % 100000, 'Load issue ' || id, 'https://github.com/load/repo/issues/' || id,
       (ARRAY['other', 'other', 'other', 'production', 'enterprise', 'evaluating'])[1 + id % 6], 'Runs it in production', 'We run this in production', 'rules'
FROM events WHERE api_key_id = :key_id AND kind = 'issue' AND account_id IS NOT NULL;
ANALYZE;
