# OSS Intent

See which companies are adopting your open-source project, and how you can tell. It reads the public stars, forks and issues of your GitHub repositories, names a company only when a person's own profile does, and reports the week.

![oss-intent demo](docs/demo.gif)

## Features

- **GitHub:** new stars, forks and issues of any public repository, every 15 minutes, starting 90 days back.
- **Companies, with evidence:** a person counts towards a company only if their public profile names it, or if it says nothing and they are a public member of exactly one organisation that GitHub has verified. The words it rests on are shown next to each person. Everyone else is only counted.
- **Organisation details:** name, website, location and description from the company's GitHub organisation. `@acme-hq`, "Acme, Inc." and "Acme" become one company when that organisation is verified.
- **What issues say:** Claude labels each issue from a known company as evaluating, enterprise need, in production, migrating or other. It must quote the issue, and a label whose quote is not there is thrown away. With no `ANTHROPIC_API_KEY`, or when Claude keeps failing, word rules do it. Each label says which of the two made it.
- **A score you can add up:** a star is worth 1, a fork 3, an issue 5 or 15 if it is about adopting, and each extra person 3. Activity older than 30 days counts half, and after 90 days not at all.
- **npm downloads:** daily totals for any package, next to the GitHub numbers. npm does not say who downloaded, so they never count towards a company.
- **Weekly report:** this week against the last, active and new companies and what their issues say, as JSON or as Markdown to paste.
- **Removal:** deletes what is stored about a person who asks, and never stores them again.

| Endpoint                                      | Auth    | Purpose                                                               |
| --------------------------------------------- | ------- | --------------------------------------------------------------------- |
| `POST /v1/sources`                            | API key | Add a repository or a package. Adding it again returns the same one   |
| `GET /v1/sources`                             | API key | What is read, with its status and last sync                           |
| `POST /v1/sources/:id/sync`                   | API key | Sync now                                                              |
| `DELETE /v1/sources/:id`                      | API key | Delete it, with the people and companies seen only there              |
| `GET /v1/accounts?limit&offset`               | API key | Companies active in the last 90 days, strongest first                 |
| `GET /v1/accounts/:id`                        | API key | One company with its people, the evidence for each, and what they did |
| `GET /v1/reports/weekly?week&format=json\|md` | API key | The week holding that date; without one, the last full week           |
| `POST /v1/removals`                           | API key | Remove a person by GitHub username, for good                          |
| `GET /healthz`, `/readyz`, `/metrics`         | no      | Liveness, readiness (Postgres; fails while draining), Prometheus      |

Each API key is one team and sees only its own data. Another team's records return 404.

**Frontend:** built, because the company list is the product. `/` lists the companies, `/accounts/:id` shows who and why, `/report` is the week, and `/sources` manages what is read. The Next.js app calls the API server-side with one API key, which never reaches the browser. It has no login of its own: deploy it behind SSO or a VPN.

## Personal data

- **Stored:** a GitHub id, username and the profile words that name a company, and only for people whose profile names one. For their issues: title, link, label and the quoted sentence. The issue text is deleted once it is labelled.
- **Not stored:** anyone else. Their activity is kept as a date and a salted hash, so it is counted once. Email addresses are never requested from GitHub.
- **Before you use it:** GitHub's [Acceptable Use Policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies) limit what information from GitHub may be used for. They rule out spam, unsolicited email to its users and selling personal information, and ask for prompt answers to removal requests. Check that your use fits them and your privacy law.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD, and HASH_SALT (openssl rand -hex 32)
docker compose up -d --build --wait           # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d --wait web
```

**With GitHub:** set `GITHUB_TOKEN` to a token with no scopes, then add a repository on `/sources`. npm needs no token.

**Without it:** uncomment the demo lines in `.env.example`, run `docker compose --profile demo up -d --wait`, and add the repository `quill-demo/quill` and the package `@quill-demo/client`. A bundled stand-in plays GitHub and npm with a made-up project.

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test  # integration tests skip without it
scripts/smoke.sh http://localhost:3000 osi_... http://localhost:4100         # against the demo stack
cd apps/web && pnpm e2e                                                      # Playwright, against the demo stack
```

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/sync/         GitHub and npm clients, attribute.ts (who works where), what to store
  src/modules/issues/       intent.ts (the quote check), rules.ts (word rules), label.ts
  src/modules/accounts/, reports/, sources/, auth/, health/, llm/
  src/worker.ts             syncs sources and labels issues
  src/dev/                  the GitHub and npm stand-in for tests, demos and CI
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4), server-rendered; writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, requests, GitHub's, npm's and Claude's answers, and every API response the web app reads.

**Operations:**

- **Queues:** Postgres rows claimed with `SKIP LOCKED` and a lease, so workers can be added and a dead worker's job is picked up again. Syncs never take the last worker slot, so labels keep moving.
- **Syncing:** each sync reads newest first and stops at what it has seen. Reading something twice stores it once.
- **Failures:** calls to GitHub and npm time out after 15 s and are tried 3 times, then retried later with backoff. When GitHub's hourly limit is nearly used up, syncing waits until it resets. A repository that is deleted or made private stops until someone asks for a sync. Claude times out after 30 s, SQL statements after 10 s.
- **Database pool:** `DB_POOL_MAX` is 10 per process. Keep (API + worker replicas) × 10 below Postgres `max_connections` (100 by default, so up to 9 processes).
- **Shutdown:** SIGTERM fails readiness, drains requests, hands unfinished jobs back to the queue, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every service.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, readiness, a stalled worker, queue backlog, failing syncs, a refused GitHub token, a low GitHub limit, failing Claude calls, and labels that fail the quote check. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`. `backup-restore-test.sh` restores into a scratch database and compares row counts. Keep `HASH_SALT` somewhere else: with a new one, old activity counts twice and removal requests are forgotten.

**Security:** API keys are random, stored as SHA-256 hashes and shown once. Rate limits apply per IP, and per key for anything that calls GitHub or npm. Email addresses, phone numbers and @names are removed before an issue goes to Claude, and its text is treated as data, never as instructions. Text from GitHub is shown as text, never as HTML or Markdown, and only http and https links are followed. Text patterns are bounded, so a crafted issue cannot stall the worker. CORS allows only `CORS_ORIGINS` (none by default). Credential headers are redacted from logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped. `.trivyignore` lists two busybox findings that had no published fix, with an expiry date.

**Measured** (API on the host, Postgres in Docker, MacBook, k6 for 45 s, one team with 3,000 companies and 120,000 stars, forks and issues in 90 days): 20 people reading the company list and opening companies, while 2 weekly reports are built per second. That is 2,807 requests at about 60 req/s with 0 failures. p95 was 184 ms for the list, 35 ms for a company and 104 ms for the report. The list adds up 90 days of activity on every request, so it is the first thing to cache if a team grows well past this.

## Tradeoffs

- **Not run live:** syncing was tested against the stand-in, not GitHub, as no token was used here. The five GraphQL queries were checked against GitHub's published schema. Claude's labels were tested against a stub, so their quality is not measured.
- **Most people name no company,** so this shows part of the interest, never all of it. Profiles can also be out of date or untrue, which is why the evidence is on the page.
- **Names can collide:** two companies called "Acme" become one, unless each has its own verified organisation. Universities are left out.
- **Removed stars stay counted:** GitHub's API does not report them.
- **Very busy repositories are cut:** one sync reads at most 10,000 stars, 10,000 forks and 5,000 issues, and says so when it stops there.
- **Word rules are a fallback:** English only, and they miss anything phrased in an unusual way.
- **The report is not sent anywhere:** paste the Markdown, or fetch it from a scheduled job.
- **Issues only:** no comments, pull requests, discussions, docs visits, or PyPI and Docker Hub downloads.
