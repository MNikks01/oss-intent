import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db", HASH_SALT: "0123456789abcdef" };

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({
      PORT: 3000,
      MODEL: "claude-opus-5-5",
      GITHUB_GRAPHQL_URL: "https://api.github.com/graphql",
      NPM_BASE_URL: "https://api.npmjs.org",
      SYNC_INTERVAL_MS: 900_000,
      SOURCE_RATE_LIMIT_PER_MINUTE: 10,
    });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("treats empty strings as unset", () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: "", GITHUB_TOKEN: "" });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
    expect(c.GITHUB_TOKEN).toBeUndefined();
  });
  it("fails fast on bad values", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: base.DATABASE_URL })).toThrow(/HASH_SALT/);
    expect(() => loadConfig({ ...base, HASH_SALT: "short" })).toThrow(/HASH_SALT/);
    expect(() => loadConfig({ ...base, WORKER_CONCURRENCY: "1" })).toThrow(/WORKER_CONCURRENCY/);
  });
});
