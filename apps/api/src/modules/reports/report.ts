import type { Intent } from "../issues/intent.js";

interface Count {
  now: number;
  before: number;
  /** How many of them came from a known company. */
  known: number;
}
export interface Report {
  /** The Monday it starts on. */
  week: string;
  stars: Count;
  forks: Count;
  issues: Count;
  companies: { id: number; name: string; level: string; signals: number; people: number; isNew: boolean }[];
  intents: {
    company: string;
    project: string;
    number: number;
    title: string;
    url: string;
    intent: Intent;
    summary: string;
    quote: string;
  }[];
  /** days: how many of the week's seven npm has published. */
  packages: { name: string; now: number; before: number; days: number }[];
}

const DAY = 86_400_000;
/** The Monday of a date's week, in UTC. */
export function mondayOf(d: Date): string {
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(+d - back * DAY).toISOString().slice(0, 10);
}

/** Company names and issue titles are written by strangers: no markup, links or mentions of theirs may take effect. */
const plain = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/[\\`*_{}[\]()<>#|~!]/g, "\\$&")
    .replaceAll("@", "@\u200b")
    .replace(/:\/\//g, ":\u200b//");
const change = (now: number, before: number) => {
  if (before === 0) return now === 0 ? "no change" : "none the week before";
  const p = Math.round(((now - before) / before) * 100);
  return p === 0 ? "no change" : `${p > 0 ? "up" : "down"} ${Math.abs(p)}%`;
};
const n = (x: number) => x.toLocaleString("en-US");

/** The report as Markdown, to paste into Slack, an email or a doc. */
export function toMarkdown(r: Report): string {
  const line = (label: string, c: Count) => `- **${label}:** ${n(c.now)} (${change(c.now, c.before)}), ${n(c.known)} from a known company`;
  return [
    `# Week of ${r.week}`,
    "",
    line("Stars", r.stars),
    line("Forks", r.forks),
    line("Issues", r.issues),
    ...r.packages.map(
      (p) =>
        `- **Downloads of ${plain(p.name)}:** ${n(p.now)} ` +
        (p.days < 7 ? `(${p.days} of 7 days published)` : `(${change(p.now, p.before)})`) +
        ", from all sources: npm does not say who",
    ),
    "",
    "## Companies",
    "",
    ...(r.companies.length
      ? r.companies.map(
          (c) =>
            `- **${plain(c.name)}** (${c.level}${c.isNew ? ", new" : ""}): ${c.signals} ${c.signals === 1 ? "signal" : "signals"} from ${c.people} ${c.people === 1 ? "person" : "people"}`,
        )
      : ["No activity from a known company."]),
    "",
    "## What their issues say",
    "",
    ...(r.intents.length
      ? r.intents.map(
          (i) =>
            `- **${plain(i.company)}**, ${i.intent}: ${plain(i.summary)} ("${plain(i.quote)}") [${plain(i.project)}\\#${i.number}](${i.url})`,
        )
      : ["Nothing about adopting, buying or moving this week."]),
    "",
  ].join("\n");
}
