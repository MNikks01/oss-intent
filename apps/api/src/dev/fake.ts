import express, { type Express, type Response } from "express";
import { z } from "zod";

export interface FakeUser {
  id: number;
  login: string;
  type?: "User" | "Bot" | "Organization";
  company?: string;
  /** Logins of organisations in FakeSources.orgs. */
  orgs?: string[];
}
export interface FakeOrg {
  login: string;
  name?: string;
  website?: string;
  location?: string;
  description?: string;
  verified?: boolean;
}
export interface FakeEvent {
  kind: "star" | "fork" | "issue";
  at: Date;
  /** null: a deleted account. */
  who: FakeUser | null;
  id?: number;
  association?: string;
  title?: string;
  body?: string;
}
const Query = z.object({ query: z.string(), variables: z.record(z.string(), z.string().nullable()) });

/** GitHub's GraphQL API and npm's download counts over real HTTP, as far as this product uses them. For tests, CI and demos. */
export class FakeSources {
  tokens = new Set<string>();
  repos = new Map<string, { private?: boolean; events: FakeEvent[] }>();
  orgs = new Map<string, FakeOrg>();
  /** Downloads per day, oldest first. */
  packages = new Map<string, { day: string; downloads: number }[]>();
  /** Answers given instead of the real ones, in order. */
  failures: { status: number; body: unknown; headers?: Record<string, string> }[] = [];
  remaining = 5_000;
  resetAt = new Date(Date.now() + 3_600_000);
  maxPage = 100;
  nextId = 1;
  requests: string[] = [];

  addOrg(...orgs: FakeOrg[]) {
    for (const o of orgs) this.orgs.set(o.login.toLowerCase(), o);
  }
  add(repo: string, ...events: FakeEvent[]) {
    const r = this.repos.get(repo) ?? { events: [] };
    r.events.push(...events.map((e) => ({ ...e, id: e.id ?? this.nextId++ })));
    this.repos.set(repo, r);
  }

  private who(u: FakeUser) {
    const nodes = (u.orgs ?? []).flatMap((l) => this.org(l) ?? []);
    if (u.type && u.type !== "User") return { __typename: u.type };
    return { __typename: "User", databaseId: u.id, login: u.login, company: u.company ?? null, organizations: { nodes } };
  }
  private org(login: string) {
    const o = this.orgs.get(login.toLowerCase());
    return (
      o && {
        login: o.login,
        name: o.name ?? null,
        websiteUrl: o.website ?? null,
        location: o.location ?? null,
        description: o.description ?? null,
        isVerified: o.verified ?? false,
      }
    );
  }

  private graphql({ query, variables }: z.infer<typeof Query>) {
    const rateLimit = { remaining: this.remaining, resetAt: this.resetAt.toISOString() };
    if (query.includes("organization(login:"))
      return {
        data: { rateLimit, ...Object.fromEntries(Object.entries(variables).map(([k, login]) => [k, this.org(login ?? "") ?? null])) },
      };
    const name = `${variables.owner}/${variables.name}`;
    const found = [...this.repos].find(([n]) => n.toLowerCase() === name.toLowerCase());
    if (!found)
      return { data: { rateLimit, repository: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] };
    const [nameWithOwner, repo] = found;
    const kind = /stargazers\(/.test(query) ? "star" : /forks\(/.test(query) ? "fork" : /issues\(/.test(query) ? "issue" : undefined;
    if (!kind) {
      const stargazerCount = repo.events.filter((e) => e.kind === "star").length;
      return { data: { rateLimit, repository: { nameWithOwner, isPrivate: repo.private ?? false, stargazerCount } } };
    }
    const all = repo.events.filter((e) => e.kind === kind).sort((a, b) => +b.at - +a.at);
    const from = Number(variables.after ?? 0);
    const to = from + Math.min(this.maxPage, Number(/first: (\d+)/.exec(query)?.[1]));
    const page = all.slice(from, to);
    const pageInfo = { hasNextPage: to < all.length, endCursor: String(to) };
    const at = (e: FakeEvent) => e.at.toISOString();
    if (kind === "star")
      return {
        data: {
          rateLimit,
          repository: {
            stargazers: { edges: page.flatMap((e) => (e.who ? [{ starredAt: at(e), node: this.who(e.who) }] : [])), pageInfo },
          },
        },
      };
    if (kind === "fork")
      return {
        data: {
          rateLimit,
          repository: {
            forks: {
              nodes: page.flatMap((e) => (e.who ? [{ databaseId: e.id, createdAt: at(e), owner: this.who(e.who) }] : [])),
              pageInfo,
            },
          },
        },
      };
    const nodes = page.map((e) => ({
      number: e.id,
      title: e.title ?? "",
      url: `https://github.com/${nameWithOwner}/issues/${e.id}`,
      body: e.body ?? "",
      createdAt: at(e),
      authorAssociation: e.association ?? "NONE",
      author: e.who && this.who(e.who),
    }));
    return { data: { rateLimit, repository: { issues: { nodes, pageInfo } } } };
  }

  app(): Express {
    const app = express();
    const failed = (res: Response) => {
      const f = this.failures.shift();
      if (f)
        res
          .status(f.status)
          .set(f.headers ?? {})
          .json(f.body);
      return f !== undefined;
    };
    app.get("/healthz", (_req, res) => void res.json({ status: "ok" }));
    app.post("/graphql", express.json(), (req, res) => {
      if (failed(res)) return;
      if (!this.tokens.has(req.get("authorization")?.replace(/^Bearer /, "") ?? ""))
        return void res.status(401).json({ message: "Bad credentials" });
      const q = Query.parse(req.body);
      this.requests.push(q.query);
      res.json(this.graphql(q));
    });
    app.get("/downloads/range/:range/{*name}", (req, res) => {
      if (failed(res)) return;
      const name = [req.params.name ?? []].flat().join("/");
      const days = this.packages.get(name);
      if (!days) return void res.status(404).json({ error: `package ${name} not found` });
      const [start = "", end = ""] = req.params.range.split(":");
      res.json({ start, end, package: name, downloads: days.filter((d) => d.day >= start && d.day <= end) });
    });
    app.use(express.json());
    return app;
  }
}
