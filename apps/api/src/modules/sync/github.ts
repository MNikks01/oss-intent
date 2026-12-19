import { z } from "zod";
import { webAddress, type Profile } from "./attribute.js";
import { read, SourceError, type FetchOptions } from "./fetch.js";

export interface GitHubConfig extends FetchOptions {
  token: string;
  url: string;
  /** Called with what is left of the hourly budget after each request. */
  onBudget?: (remaining: number) => void;
}

export const STREAMS = ["star", "fork", "issue"] as const;
export type Stream = (typeof STREAMS)[number];
/** Someone did something. who is null for bots, organisations and deleted accounts. */
export interface Activity {
  kind: Stream;
  /** Unique within the repository. */
  id: string;
  at: Date;
  who: Profile | null;
  /** Opened by someone who works on the repository. */
  insider: boolean;
  issue?: { number: number; title: string; url: string; body: string };
}
export interface Org {
  login: string;
  name: string | null;
  website: string | null;
  location: string | null;
  description: string | null;
  verified: boolean;
}

const Id = z.number().int().nullish();
const User = z.object({
  __typename: z.string(),
  databaseId: Id,
  login: z.string().optional(),
  company: z.string().nullish(),
  organizations: z
    .object({
      nodes: z
        .array(
          z
            .object({ login: z.string(), name: z.string().nullable(), isVerified: z.boolean(), websiteUrl: z.string().nullable() })
            .nullable(),
        )
        .nullish(),
    })
    .nullish(),
});
const PageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
const Stars = z.object({ edges: z.array(z.object({ starredAt: z.coerce.date(), node: User })), pageInfo: PageInfo });
const Forks = z.object({ nodes: z.array(z.object({ databaseId: Id, createdAt: z.coerce.date(), owner: User })), pageInfo: PageInfo });
const Issues = z.object({
  nodes: z.array(
    z.object({
      number: z.number().int(),
      title: z.string(),
      url: z.string(),
      body: z.string(),
      createdAt: z.coerce.date(),
      authorAssociation: z.string(),
      author: User.nullable(),
    }),
  ),
  pageInfo: PageInfo,
});
const RateLimit = z.object({ remaining: z.number(), resetAt: z.coerce.date() }).nullish();
/** Checked before what was asked for, as a limit that is used up comes with no other data. */
const Reply = z.object({
  data: z.looseObject({ rateLimit: RateLimit }).nullish(),
  errors: z.array(z.object({ type: z.string().optional(), message: z.string() })).optional(),
});

// Public fields only. Email is left out on purpose: GitHub's policies forbid using it for unsolicited mail.
const WHO = `__typename ... on User { databaseId login company organizations(first: 10) { nodes { login name isVerified websiteUrl } } }`;
const PAGE = `pageInfo { hasNextPage endCursor }`;
const REPO = (body: string) => `query($owner: String!, $name: String!, $after: String) {
  rateLimit { remaining resetAt }
  repository(owner: $owner, name: $name) { ${body} }
}`;
export const QUERIES = {
  repo: `query($owner: String!, $name: String!) {
  rateLimit { remaining resetAt }
  repository(owner: $owner, name: $name) { nameWithOwner isPrivate stargazerCount }
}`,
  star: REPO(
    `stargazers(first: 100, after: $after, orderBy: { field: STARRED_AT, direction: DESC }) { edges { starredAt node { ${WHO} } } ${PAGE} }`,
  ),
  fork: REPO(
    `forks(first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { databaseId createdAt owner { ${WHO} } } ${PAGE} }`,
  ),
  issue: REPO(
    `issues(first: 50, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number title url body createdAt authorAssociation author { ${WHO} } } ${PAGE} }`,
  ),
};
export const orgsQuery = (n: number) => `query(${Array.from({ length: n }, (_, i) => `$o${i}: String!`).join(", ")}) {
  rateLimit { remaining resetAt }
  ${Array.from({ length: n }, (_, i) => `o${i}: organization(login: $o${i}) { login name websiteUrl location description isVerified }`).join("\n  ")}
}`;

/** Leaves some of the hourly budget for people adding repositories. */
const RESERVE = 100;
const INSIDER = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** GitHub's GraphQL API: stars, forks and issues come with the public profile of who made them, 100 at a time. */
export class GitHub {
  constructor(private readonly o: GitHubConfig) {}

  private async query<T>(query: string, variables: Record<string, string | null>, data: z.ZodType<T>) {
    const reply = await read("GitHub", this.o.url, Reply, this.o, { token: this.o.token, json: { query, variables } });
    const budget = reply.data?.rateLimit;
    if (budget) this.o.onBudget?.(budget.remaining);
    if (reply.errors?.some((e) => e.type === "RATE_LIMITED" || e.type === "RATE_LIMIT"))
      throw new SourceError("GitHub's hourly limit is used up", "retry", budget?.resetAt ?? new Date(Date.now() + 3_600_000));
    if (!reply.data) throw new SourceError("GitHub could not run the query", "retry");
    // Errors can come with usable data, such as an organisation that hides its details from tokens.
    const parsed = data.safeParse(reply.data);
    if (!parsed.success) throw new SourceError("GitHub sent an answer we do not understand", "retry");
    return { data: parsed.data, budget };
  }

  /** A public repository, under the name GitHub gives it now. */
  async repo(fullName: string): Promise<{ name: string; stars: number }> {
    const { data } = await this.query(
      QUERIES.repo,
      split(fullName),
      z.object({
        repository: z.object({ nameWithOwner: z.string(), isPrivate: z.boolean(), stargazerCount: z.number().int() }).nullable(),
      }),
    );
    // A token may see private repositories; this product is about public activity only.
    if (!data.repository || data.repository.isPrivate) throw new SourceError(NOT_PUBLIC, "gone");
    return { name: data.repository.nameWithOwner, stars: data.repository.stargazerCount };
  }

  /** One page of activity, newest first. */
  async page(stream: Stream, fullName: string, after: string | null): Promise<{ items: Activity[]; next: string | null }> {
    const variables = { ...split(fullName), after };
    const ask = async <T>(shape: z.ZodType<T>) => {
      const { data, budget } = await this.query(QUERIES[stream], variables, z.object({ repository: shape.nullable() }));
      if (!data.repository) throw new SourceError(NOT_PUBLIC, "gone");
      return { repository: data.repository, budget };
    };
    const done = (items: Activity[], page: z.infer<typeof PageInfo>, budget: z.infer<typeof RateLimit>) => {
      const next = page.hasNextPage ? page.endCursor : null;
      if (next && budget && budget.remaining < RESERVE)
        throw new SourceError("GitHub's hourly limit is nearly used up", "retry", budget.resetAt);
      return { items, next };
    };
    if (stream === "star") {
      const { repository, budget } = await ask(z.object({ stargazers: Stars }));
      const items = repository.stargazers.edges.map((e): Activity => {
        const who = toProfile(e.node);
        return { kind: "star", id: `star:${who?.githubId ?? e.starredAt.toISOString()}`, at: e.starredAt, who, insider: false };
      });
      return done(items, repository.stargazers.pageInfo, budget);
    }
    if (stream === "fork") {
      const { repository, budget } = await ask(z.object({ forks: Forks }));
      const items = repository.forks.nodes.map((f): Activity => ({
        kind: "fork",
        id: `fork:${f.databaseId ?? f.createdAt.toISOString()}`,
        at: f.createdAt,
        who: toProfile(f.owner),
        insider: false,
      }));
      return done(items, repository.forks.pageInfo, budget);
    }
    const { repository, budget } = await ask(z.object({ issues: Issues }));
    const items = repository.issues.nodes.map(({ number, title, url, body, createdAt, authorAssociation, author }): Activity => ({
      kind: "issue",
      id: `issue:${number}`,
      at: createdAt,
      who: author && toProfile(author),
      insider: INSIDER.has(authorAssociation),
      issue: { number, title, url, body },
    }));
    return done(items, repository.issues.pageInfo, budget);
  }

  /** Public details of organisations. A login that is not an organisation is missing from the answer. */
  async orgs(logins: string[]): Promise<Org[]> {
    const OrgRow = z
      .object({
        login: z.string(),
        name: z.string().nullable(),
        websiteUrl: z.string().nullable(),
        location: z.string().nullable(),
        description: z.string().nullable(),
        isVerified: z.boolean(),
      })
      .nullish();
    const { data } = await this.query(
      orgsQuery(logins.length),
      Object.fromEntries(logins.map((l, i) => [`o${i}`, l])),
      z.record(z.string(), z.unknown()),
    );
    return logins.flatMap((_, i) => {
      const o = OrgRow.parse(data[`o${i}`]);
      if (!o) return [];
      const { websiteUrl, isVerified, ...rest } = o;
      return [{ ...rest, website: webAddress(websiteUrl), verified: isVerified }];
    });
  }
}

const NOT_PUBLIC = "GitHub has no public repository with this name";
const split = (fullName: string) => {
  const [owner = "", name = ""] = fullName.split("/");
  return { owner, name };
};

function toProfile(u: z.infer<typeof User>): Profile | null {
  if (u.__typename !== "User" || !u.databaseId || !u.login) return null;
  return {
    githubId: u.databaseId,
    login: u.login,
    company: u.company ?? null,
    orgs: (u.organizations?.nodes ?? []).flatMap((o) =>
      o ? [{ login: o.login, name: o.name, verified: o.isVerified, website: o.websiteUrl }] : [],
    ),
  };
}
