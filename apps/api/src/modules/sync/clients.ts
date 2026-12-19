import type { Config } from "../../config.js";
import type { Metrics } from "../../lib/metrics.js";
import { GitHub } from "./github.js";
import { Npm } from "./npm.js";

/** The GitHub and npm clients this server is set up for. */
export function clients(config: Config, metrics: Metrics, signal?: AbortSignal): { github: GitHub | undefined; npm: Npm } {
  const common = { timeoutMs: config.SOURCE_TIMEOUT_MS, ...(signal ? { signal } : {}) };
  return {
    github: config.GITHUB_TOKEN
      ? new GitHub({
          ...common,
          token: config.GITHUB_TOKEN,
          url: config.GITHUB_GRAPHQL_URL,
          onBudget: (n) => metrics.githubBudget.set(n),
        })
      : undefined,
    npm: new Npm({ ...common, baseUrl: config.NPM_BASE_URL }),
  };
}
