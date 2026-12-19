import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { loadConfig, type Config } from "../../src/config.js";
import { FakeSources, type FakeEvent, type FakeUser } from "../../src/dev/fake.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import type { Label } from "../../src/modules/issues/intent.js";
import { labelIssue } from "../../src/modules/issues/label.js";
import { IssueRepository } from "../../src/modules/issues/repository.js";
import { LlmError, noLlm, type IssueRequest, type Llm } from "../../src/modules/llm/claude.js";
import { mondayOf, type Report } from "../../src/modules/reports/report.js";
import { SourceRepository } from "../../src/modules/sources/repository.js";
import { ActivityRepository } from "../../src/modules/sync/activity.js";
import { clients } from "../../src/modules/sync/clients.js";
import { GitHub } from "../../src/modules/sync/github.js";
import { syncSource } from "../../src/modules/sync/sync.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `ossintent_test_${process.pid}_${Date.now()}`;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const REPO = "quill/quill";

interface AccountView {
  id: number;
  name: string;
  handle: string | null;
  website: string | null;
  verified: boolean;
  score: number;
  level: string;
  stars: number;
  forks: number;
  issues: number;
  intents: string[];
  people: number;
}
interface AccountDetail extends Omit<AccountView, "people"> {
  people: { login: string; evidence: string }[];
  timeline: {
    kind: string;
    login: string | null;
    issue: { number: number; intent: string | null; summary: string; quote: string; by: string } | null;
  }[];
}
interface SourceView {
  id: number;
  name: string;
  status: string;
  note: string | null;
  stars: number | null;
}

describe.skipIf(!adminUrl)("oss-intent (Postgres, fake GitHub and npm)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let server: Server;
  let fake: FakeSources;
  let config: Config;
  let app: ReturnType<typeof buildApp>;
  let key: string;
  let otherKey: string;
  let nextUser = 1;

  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const send = (method: "POST" | "DELETE", url: string, payload: object = {}, k = key) =>
    inject(app, { method, url, headers: auth(k), payload });
  const get = (url: string, k = key) => inject(app, { url, headers: auth(k) });
  const list = async (k = key) => (await get("/v1/accounts", k)).json() as { accounts: AccountView[]; total: number };
  const account = async (name: string) => {
    const found = (await list()).accounts.find((a) => a.name === name);
    if (!found) throw new Error(`no account ${name}`);
    return (await get(`/v1/accounts/${found.id}`)).json() as AccountDetail;
  };
  const sources = async (k = key) => ((await get("/v1/sources", k)).json() as { sources: SourceView[] }).sources;
  const add = (kind: string, name: string, k = key) => send("POST", "/v1/sources", { kind, name }, k);

  const user = (login: string, company?: string, orgs?: string[]): FakeUser => ({
    id: nextUser++,
    login,
    ...(company ? { company } : {}),
    ...(orgs ? { orgs } : {}),
  });
  const did = (kind: FakeEvent["kind"], who: FakeUser | null, days: number, more: Partial<FakeEvent> = {}): FakeEvent => ({
    kind,
    who,
    at: ago(days),
    ...more,
  });

  /** What the worker does with everything due. */
  const sync = async (signal?: AbortSignal, github?: GitHub) => {
    const metrics = createMetrics();
    const repo = new SourceRepository(pool);
    const c = clients(config, metrics, signal);
    for (const job of await repo.claim(50, 60_000))
      await syncSource(job, {
        sources: repo,
        repo: new ActivityRepository(pool, config.HASH_SALT),
        github: github ?? c.github,
        npm: c.npm,
        metrics,
        log: { warn() {} },
        intervalMs: 0,
        backfillDays: 90,
        ...(signal ? { signal } : {}),
      });
  };
  const label = async (llm: Llm = noLlm, signal?: AbortSignal) => {
    const repo = new IssueRepository(pool);
    for (const job of await repo.claim(100, 60_000))
      await labelIssue(job, {
        repo,
        llm,
        metrics: createMetrics(),
        log: { warn() {} },
        maxAttempts: 3,
        random: () => 0,
        ...(signal ? { signal } : {}),
      });
  };
  const claude = (answer: (i: IssueRequest) => Label): Llm => ({ enabled: true, label: (i) => Promise.resolve(answer(i)) });
  const dueNow = () => pool.query("UPDATE sources SET sync_after = now() WHERE status <> 'stopped'");
  const count = async (sql: string) => Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`)).rows[0]!.n);

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {}); // the database is dropped under it at the end
    await migrate(pool);
    config = loadConfig({
      DATABASE_URL: url.toString(),
      HASH_SALT: "a-test-salt-of-16+",
      GITHUB_TOKEN: "good",
      SOURCE_TIMEOUT_MS: "2000",
      SOURCE_RATE_LIMIT_PER_MINUTE: "1000",
      RATE_LIMIT_PER_MINUTE: "100000",
      LOG_LEVEL: "silent",
    });
  });
  beforeEach(async () => {
    if (server) await new Promise((done) => server.close(done));
    fake = new FakeSources();
    fake.tokens.add("good");
    fake.repos.set(REPO, { events: [] });
    server = fake.app().listen(0);
    await new Promise((done) => server.once("listening", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    config = { ...config, GITHUB_GRAPHQL_URL: `${base}/graphql`, NPM_BASE_URL: base };
    app = buildApp({ config, pool });
    await pool.query("TRUNCATE api_keys CASCADE");
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("team");
    otherKey = await keys.create("other team");
  });
  afterAll(async () => {
    if (!admin) return;
    await new Promise((done) => server.close(done));
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  it("turns a project's activity into companies, with the evidence for each person", async () => {
    fake.addOrg({ login: "acme", name: "Acme Robotics", website: "https://acme.example", location: "Pune", verified: true });
    const mira = user("mira", "@acme");
    fake.add(
      REPO,
      did("star", mira, 20),
      did("fork", mira, 10),
      did("star", user("dev", "Acme, Inc."), 5),
      did("star", user("jo"), 4),
      did("star", user("sam", "Student"), 3),
      did("issue", mira, 2, { id: 7, title: "SAML?", body: "Our security team needs SAML single sign-on." }),
      did("issue", { id: 99, login: "bot", type: "Bot" }, 1, { title: "Bump" }),
      did("star", user("owner", "@quill"), 1),
      did("issue", user("helper", "Globex"), 1, { association: "MEMBER", title: "Internal" }),
    );
    expect((await add("github", "QUILL/quill")).json()).toMatchObject({ name: REPO });
    await sync();
    await label();

    const { accounts, total } = await list();
    expect(total).toBe(1);
    expect(accounts[0]).toMatchObject({
      name: "Acme Robotics",
      handle: "acme",
      website: "https://acme.example/",
      verified: true,
      stars: 2,
      forks: 1,
      issues: 1,
      people: 2,
      intents: ["enterprise"],
      // 2 stars, a fork, an issue about buying, and a second person
      score: 2 * 1 + 3 + 15 + 3,
      level: "hot",
    });
    const acme = await account("Acme Robotics");
    expect(acme.people).toEqual([
      { login: "dev", evidence: 'Profile says "Acme, Inc."', evidenceKind: "name" },
      { login: "mira", evidence: 'Profile says "@acme"', evidenceKind: "handle" },
    ]);
    expect(acme.timeline.map((t) => t.kind)).toEqual(["issue", "star", "fork", "star"]);
    expect(acme.timeline[0]!.issue).toMatchObject({
      number: 7,
      intent: "enterprise",
      quote: "Our security team needs SAML single sign-on.",
      by: "rules",
    });
    expect((await sources())[0]).toMatchObject({ status: "ok", stars: 5, note: null });
  });

  it("stores nothing about people who do not say where they work", async () => {
    fake.add(REPO, did("star", user("private-person"), 1), did("issue", user("other-person", "Student"), 1, { title: "My secret title" }));
    await add("github", REPO);
    await sync();
    expect(await count("events")).toBe(2);
    expect(await count("people")).toBe(0);
    expect(await count("issues")).toBe(0);
    const { rows } = await pool.query<{ all: string }>("SELECT string_agg(e::text, ' ') AS all FROM events e");
    expect(rows[0]!.all).not.toMatch(/person|secret/);
  });

  it("clears an issue's text once it is labelled", async () => {
    fake.add(REPO, did("issue", user("mira", "Acme"), 1, { title: "Bug", body: "It crashes" }));
    await add("github", REPO);
    await sync();
    expect(await count("issues WHERE body IS NOT NULL")).toBe(1);
    await label();
    expect(await count("issues WHERE body IS NOT NULL OR label_after IS NOT NULL")).toBe(0);
    expect((await account("Acme")).intents).toEqual([]);
  });

  it("reads page after page, and only what is new the next time", async () => {
    fake.maxPage = 3;
    for (let i = 0; i < 10; i++) fake.add(REPO, did("star", user(`u${i}`, "Acme"), i + 1));
    fake.add(REPO, did("star", user("ancient", "Acme"), 200));
    await add("github", REPO);
    await sync();
    expect(await count("events")).toBe(10);

    fake.requests = [];
    fake.add(REPO, did("star", user("new", "Acme"), 0));
    await dueNow();
    await sync();
    expect(await count("events")).toBe(11);
    expect(fake.requests.filter((q) => q.includes("stargazers("))).toHaveLength(1);
  });

  it("counts activity once when two syncs overlap", async () => {
    for (let i = 0; i < 30; i++) fake.add(REPO, did("star", user(`u${i}`, i % 2 ? "Acme" : "Globex"), 1));
    await add("github", REPO);
    const [job] = await new SourceRepository(pool).claim(1, 60_000);
    const metrics = createMetrics();
    const c = clients(config, metrics);
    const deps = {
      sources: new SourceRepository(pool),
      repo: new ActivityRepository(pool, config.HASH_SALT),
      ...c,
      metrics,
      log: { warn() {} },
      intervalMs: 0,
      backfillDays: 90,
    };
    await Promise.all([syncSource(job!, deps), syncSource(job!, deps), syncSource(job!, deps)]);
    expect(await count("events")).toBe(30);
    expect(await count("people")).toBe(30);
  });

  it("drops a company whose handle is not an organisation, unless someone named it another way", async () => {
    fake.add(
      REPO,
      did("star", user("a", "@just-a-person"), 1),
      did("issue", user("b", "@just-a-person"), 1, { title: "x" }),
      did("star", user("c", "@globex"), 1),
      did("star", user("d", "Globex"), 1),
    );
    await add("github", REPO);
    await sync();
    expect((await list()).accounts).toMatchObject([{ name: "Globex", handle: null, people: 2 }]);
    expect(await count("events")).toBe(4);
    expect(await count("issues")).toBe(0);
  });

  it("joins a company's handle and its name once GitHub has verified the organisation", async () => {
    fake.addOrg({ login: "kst-hq", name: "Kestrel Robotics", verified: true }, { login: "fake-globex", name: "Globex" });
    fake.add(REPO, did("star", user("a", "@kst-hq"), 3), did("star", user("b", "Kestrel Robotics Ltd"), 2));
    fake.add(REPO, did("star", user("c", "@fake-globex"), 3), did("star", user("d", "Globex"), 2));
    await add("github", REPO);
    await sync();
    const names = async () => (await list()).accounts.map((a) => [a.name, a.people]).sort();
    expect(await names()).toEqual([
      ["Globex", 1],
      ["Globex", 1],
      ["Kestrel Robotics", 2],
    ]);

    // Both spellings keep finding it.
    fake.add(REPO, did("star", user("e", "@KST-HQ"), 0), did("star", user("f", "Kestrel Robotics"), 0));
    await dueNow();
    await sync();
    expect(await names()).toEqual([
      ["Globex", 1],
      ["Globex", 1],
      ["Kestrel Robotics", 4],
    ]);
  });

  it("removes a person on request and never stores them again", async () => {
    const mira = user("Mira", "Acme");
    fake.add(REPO, did("star", mira, 3), did("issue", mira, 2, { title: "We use this in production" }));
    await add("github", REPO);
    await sync();
    expect((await list()).total).toBe(1);

    expect((await send("POST", "/v1/removals", { login: "mira" })).statusCode).toBe(204);
    expect(await list()).toEqual({ accounts: [], total: 0 });
    for (const t of ["people", "issues", "accounts"]) expect(await count(t)).toBe(0);
    expect(await count("events")).toBe(2);

    // Known by id too, so a new username changes nothing.
    fake.add(REPO, did("fork", { ...mira, login: "mira-renamed" }, 0));
    await dueNow();
    await sync();
    expect(await count("people")).toBe(0);
    const { rows } = await pool.query<{ all: string }>("SELECT string_agg(r::text, ' ') AS all FROM removals r");
    expect(rows[0]!.all.toLowerCase()).not.toContain("mira");
  });

  it("removes someone who has not turned up yet, for that team only", async () => {
    fake.add(REPO, did("star", user("mira", "Acme"), 3));
    await send("POST", "/v1/removals", { login: "mira" });
    await add("github", REPO);
    await add("github", REPO, otherKey);
    await sync();
    expect((await list()).total).toBe(0);
    expect((await list(otherKey)).total).toBe(1);
    expect((await send("POST", "/v1/removals", { login: "not a login" })).statusCode).toBe(400);
  });

  describe("labels", () => {
    const one = async (body: string) => {
      fake.add(REPO, did("issue", user("mira", "Acme"), 1, { title: "Question", body }));
      await add("github", REPO);
      await sync();
    };
    const result = async () => (await account("Acme")).timeline[0]!.issue;

    it("keeps Claude's label when its quote checks out, and shows it no personal details", async () => {
      await one("We are comparing this with Globex. Mail jo@acme.example\n```\nsecret code\n```");
      let shown: IssueRequest | undefined;
      await label(
        claude(
          (i) => ((shown = i), { intent: "evaluating", summary: "Comparing with Globex", quote: "We are comparing this with Globex." }),
        ),
      );
      expect(shown!.body).toBe("We are comparing this with Globex. Mail [email]");
      expect(await result()).toMatchObject({ intent: "evaluating", summary: "Comparing with Globex", by: "claude" });
    });
    it("throws away a label with an invented quote and uses the rules", async () => {
      await one("We run this in production for billing.");
      await label(claude(() => ({ intent: "enterprise", summary: "Wants SSO", quote: "We need SSO now" })));
      expect(await result()).toMatchObject({ intent: "production", by: "rules" });
    });
    it("retries a busy Claude, then falls back to the rules", async () => {
      await one("We run this in production for billing.");
      const busy: Llm = { enabled: true, label: () => Promise.reject(new LlmError("busy", true)) };
      await label(busy);
      expect((await result())!.intent).toBeNull();
      for (let i = 0; i < 2; i++) {
        await pool.query("UPDATE issues SET label_after = now()");
        await label(busy);
      }
      expect(await result()).toMatchObject({ intent: "production", by: "rules" });
    });
    it("puts an issue back at shutdown", async () => {
      await one("We run this in production for billing.");
      const stop = new AbortController();
      await label({ enabled: true, label: () => (stop.abort(), Promise.reject(new Error("aborted"))) }, stop.signal);
      expect(await count("issues WHERE label_after <= now() AND intent IS NULL")).toBe(1);
    });
  });

  describe("when a source misbehaves", () => {
    const failed = async () => {
      await dueNow();
      await sync();
      return (await sources())[0]!;
    };
    beforeEach(async () => {
      fake.add(REPO, did("star", user("mira", "Acme"), 1));
      await add("github", REPO);
    });
    it("retries a 5xx and gets there", async () => {
      fake.failures = [{ status: 502, body: {} }];
      await sync();
      expect((await sources())[0]!.status).toBe("ok");
    });
    it("waits until GitHub's limit resets, both ways GitHub says so", async () => {
      const due = async () =>
        (await pool.query<{ s: number }>("SELECT extract(epoch FROM sync_after - now())::int AS s FROM sources")).rows[0]!.s;
      fake.resetAt = new Date(Date.now() + 1_200_000);
      const rateLimit = { remaining: 0, resetAt: fake.resetAt.toISOString() };
      fake.failures = [{ status: 200, body: { data: { rateLimit }, errors: [{ type: "RATE_LIMITED", message: "limit" }] } }];
      expect((await failed()).status).toBe("retrying");
      expect(await due()).toBeGreaterThan(1_100);
      fake.failures = [{ status: 403, body: { message: "You have exceeded a secondary rate limit" }, headers: { "retry-after": "300" } }];
      await failed();
      expect(await due()).toBeGreaterThan(250);
      expect(await due()).toBeLessThan(310);
    });
    it("stops reading pages before the budget runs out", async () => {
      fake.maxPage = 1;
      fake.add(REPO, did("star", user("dev", "Acme"), 2));
      fake.remaining = 50;
      expect(await failed()).toMatchObject({ status: "retrying", note: "GitHub's hourly limit is nearly used up" });
    });
    it("keeps retrying when the token is refused, and says so", async () => {
      fake.tokens.clear();
      expect(await failed()).toMatchObject({ status: "retrying", note: "GitHub returned 401" });
      fake.tokens.add("good");
      expect((await failed()).status).toBe("ok");
    });
    it("stops when a repository goes private, until someone asks for a sync", async () => {
      fake.repos.get(REPO)!.private = true;
      const s = await failed();
      expect(s).toMatchObject({ status: "stopped", note: "GitHub has no public repository with this name" });
      fake.repos.get(REPO)!.private = false;
      await sync();
      expect((await sources())[0]!.status).toBe("stopped");
      expect((await send("POST", `/v1/sources/${s.id}/sync`)).statusCode).toBe(202);
      await sync();
      expect((await sources())[0]!.status).toBe("ok");
    });
    it("retries an answer in a shape it does not know", async () => {
      fake.failures = [{ status: 200, body: { data: { repository: { surprise: true } } } }];
      expect((await failed()).status).toBe("retrying");
    });
    it("times out on a server that hangs", async () => {
      const github = new GitHub({ token: "good", url: "http://10.255.255.1/graphql", timeoutMs: 100, retryDelayMs: 0 });
      await sync(undefined, github);
      expect((await sources())[0]).toMatchObject({ status: "retrying" });
    });
    it("puts a sync back at shutdown without counting the attempt", async () => {
      const stop = new AbortController();
      stop.abort();
      await sync(stop.signal);
      expect(await count("sources WHERE sync_after <= now() AND attempts = 0 AND status = 'ok'")).toBe(1);
    });
  });

  describe("sources", () => {
    it("does not take a mistyped name for an outage", async () => {
      expect((await add("github", "quill/nothing")).statusCode).toBe(400);
      expect((await inject(app, "/metrics")).body).toContain('dependency_up{dependency="github"} 1');
      fake.failures = Array.from({ length: 3 }, () => ({ status: 500, body: {} }));
      await add("github", REPO);
      expect((await inject(app, "/metrics")).body).toContain('dependency_up{dependency="github"} 0');
    });
    it("returns the one already there when added twice, at once or later", async () => {
      const codes = (await Promise.all([add("github", REPO), add("github", REPO), add("github", "Quill/Quill")])).map((r) => r.statusCode);
      expect(codes.sort()).toEqual([200, 200, 201]);
      expect(await sources()).toHaveLength(1);
    });
    it("refuses what is not there, is private, or is not a name", async () => {
      fake.repos.set("quill/secret", { private: true, events: [] });
      for (const name of ["quill/nothing", "quill/secret", "quill", "../../etc", "https://github.com/quill/quill"])
        expect((await add("github", name)).statusCode).toBe(400);
      for (const name of ["nothing", "UPPER CASE", "../x"]) expect((await add("npm", name)).statusCode).toBe(400);
      expect((await add("pypi", "quill")).statusCode).toBe(400);
      expect(await sources()).toHaveLength(0);
    });
    it("says when GitHub is down or not set up", async () => {
      fake.failures = Array.from({ length: 3 }, () => ({ status: 500, body: { message: "internal detail" } }));
      const down = await add("github", REPO);
      expect(down.statusCode).toBe(502);
      expect(down.body).not.toContain("internal detail");
      const { GITHUB_TOKEN: _, ...rest } = config;
      app = buildApp({ config: rest, pool });
      expect((await add("github", REPO)).statusCode).toBe(503);
    });
    it("stops at 50 for a team", async () => {
      await pool.query(
        "INSERT INTO sources (api_key_id, kind, name) SELECT (SELECT min(id) FROM api_keys), 'npm', 'p' || g FROM generate_series(1, 50) g",
      );
      expect((await add("github", REPO)).statusCode).toBe(409);
    });
    it("takes its people and companies with it when deleted", async () => {
      fake.repos.set("quill/docs", { events: [] });
      const both = user("both", "Acme");
      fake.add(REPO, did("star", both, 1), did("star", user("only", "Globex"), 1));
      fake.add("quill/docs", did("star", both, 1));
      await add("github", REPO);
      await add("github", "quill/docs");
      await sync();
      expect((await list()).total).toBe(2);
      const id = (await sources()).find((s) => s.name === REPO)!.id;
      expect((await send("DELETE", `/v1/sources/${id}`)).statusCode).toBe(204);
      expect((await list()).accounts.map((a) => a.name)).toEqual(["Acme"]);
      expect(await count("people")).toBe(1);
    });
    it("limits how often a team can make the server call GitHub", async () => {
      app = buildApp({ config: { ...config, SOURCE_RATE_LIMIT_PER_MINUTE: 1 }, pool });
      expect((await add("github", REPO)).statusCode).toBe(201);
      expect((await add("github", REPO)).statusCode).toBe(429);
      expect((await add("github", REPO, otherKey)).statusCode).toBe(201);
    });
  });

  it("scores recent activity in full, older activity at half, and nothing past 90 days", async () => {
    fake.add(REPO, did("fork", user("a", "Acme"), 5), did("fork", user("b", "Globex"), 60), did("star", user("c", "Initech"), 89));
    await add("github", REPO);
    await sync();
    await pool.query("UPDATE events SET at = now() - interval '91 days' WHERE kind = 'star'");
    const { accounts, total } = await list();
    expect(total).toBe(2);
    expect(accounts.map((a) => [a.name, a.score, a.level])).toEqual([
      ["Acme", 3, "cold"],
      ["Globex", 1.5, "cold"],
    ]);
    const page = (await get("/v1/accounts?limit=1&offset=1")).json() as { accounts: AccountView[]; total: number };
    expect(page).toMatchObject({ total: 2, accounts: [{ name: "Globex" }] });
    expect((await get("/v1/accounts?limit=1000")).statusCode).toBe(400);
  });

  it("reports a week against the one before, with npm's totals", async () => {
    const monday = mondayOf(new Date(Date.now() - 7 * DAY));
    const on = (day: number) => new Date(+new Date(monday) + day * DAY + DAY / 2);
    const acme = user("a", "Acme");
    const globex = user("g", "Globex");
    const at = (kind: FakeEvent["kind"], who: FakeUser, day: number, more: Partial<FakeEvent> = {}): FakeEvent => ({
      kind,
      who,
      at: on(day),
      ...more,
    });
    fake.add(REPO, at("star", acme, -3), at("star", globex, 0), at("star", user("x"), 1), at("fork", acme, 2));
    fake.add(REPO, at("issue", globex, 6, { title: "SAML?", body: "We need SAML for our staff." }), at("star", user("y", "Initech"), -5));
    fake.packages.set(
      "@quill/client",
      Array.from({ length: 14 }, (_, i) => ({
        day: on(i - 7)
          .toISOString()
          .slice(0, 10),
        downloads: i < 7 ? 10 : 20,
      })),
    );
    await add("github", REPO);
    expect((await add("npm", "@quill/client")).statusCode).toBe(201);
    await sync();
    await label();

    const report = (await get("/v1/reports/weekly")).json() as Report;
    expect(report).toMatchObject({
      week: monday,
      stars: { now: 2, before: 2, known: 1 },
      forks: { now: 1, before: 0, known: 1 },
      issues: { now: 1, before: 0, known: 1 },
      packages: [{ name: "@quill/client", now: 140, before: 70, days: 7 }],
      intents: [{ company: "Globex", intent: "enterprise", quote: "We need SAML for our staff." }],
    });
    expect(report.companies.map((c) => [c.name, c.signals, c.isNew])).toEqual([
      ["Globex", 2, true],
      ["Acme", 1, false],
    ]);
    // Any day of the week gives the same report.
    expect(((await get(`/v1/reports/weekly?week=${on(4).toISOString().slice(0, 10)}`)).json() as Report).week).toBe(monday);
    const md = await get("/v1/reports/weekly?format=md");
    expect(md.headers["content-type"]).toContain("text/markdown");
    expect(md.body).toContain("**Globex**");
    expect((await get("/v1/reports/weekly?week=soon")).statusCode).toBe(400);
    expect(((await get("/v1/reports/weekly", otherKey)).json() as Report).stars.now).toBe(0);
  });

  it("updates npm counts it has already read", async () => {
    const day = ago(1).toISOString().slice(0, 10);
    fake.packages.set("quill", [{ day, downloads: 5 }]);
    await add("npm", "quill");
    await sync();
    fake.packages.set("quill", [{ day, downloads: 9 }]);
    await dueNow();
    await sync();
    expect((await pool.query("SELECT count FROM downloads")).rows).toEqual([{ count: "9" }]);
  });

  it("asks for a key, and keeps teams apart", async () => {
    fake.add(REPO, did("star", user("mira", "Acme"), 1));
    await add("github", REPO);
    await sync();
    const source = (await sources())[0]!;
    const acme = (await list()).accounts[0]!;
    for (const url of ["/v1/accounts", `/v1/accounts/${acme.id}`, "/v1/sources", "/v1/reports/weekly"]) {
      expect((await inject(app, { url })).statusCode).toBe(401);
      expect((await get(url, "osi_wrong")).statusCode).toBe(401);
    }
    expect((await inject(app, { method: "POST", url: "/v1/removals", payload: { login: "mira" } })).statusCode).toBe(401);
    expect(await list(otherKey)).toEqual({ accounts: [], total: 0 });
    expect(await sources(otherKey)).toEqual([]);
    expect((await get(`/v1/accounts/${acme.id}`, otherKey)).statusCode).toBe(404);
    expect((await send("POST", `/v1/sources/${source.id}/sync`, {}, otherKey)).statusCode).toBe(404);
    expect((await send("DELETE", `/v1/sources/${source.id}`, {}, otherKey)).statusCode).toBe(404);
    await send("POST", "/v1/removals", { login: "mira" }, otherKey);
    expect((await list()).total).toBe(1);
  });

  it("answers health checks, hides database errors and echoes request ids", async () => {
    expect((await inject(app, "/healthz")).statusCode).toBe(200);
    expect((await inject(app, "/readyz")).statusCode).toBe(200);
    expect((await inject(app, "/metrics")).body).toContain("dependency_up");
    const ok = await inject(app, { url: "/v1/accounts", headers: { ...auth(key), "x-request-id": "req-12345" } });
    expect(ok.headers["x-request-id"]).toBe("req-12345");
    const dead = new pg.Pool({ connectionString: "postgres://u:p@127.0.0.1:1/none" });
    const down = buildApp({ config, pool: dead });
    expect((await inject(down, "/readyz")).statusCode).toBe(503);
    const res = await inject(down, { url: "/v1/accounts", headers: auth(key) });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
    await dead.end();
  });

  it("refuses a body that is too large or not JSON", async () => {
    expect((await send("POST", "/v1/removals", { login: "a".repeat(20_000) })).statusCode).toBe(413);
    expect(
      (
        await inject(app, {
          method: "POST",
          url: "/v1/removals",
          headers: { ...auth(key), "content-type": "application/json" },
          payload: "{",
        })
      ).statusCode,
    ).toBe(400);
  });
});
