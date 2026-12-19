import { z } from "zod";

/** Why someone opened an issue, as far as it says anything about adopting the project. */
export const INTENTS = ["evaluating", "enterprise", "production", "migration", "other"] as const;
export type Intent = (typeof INTENTS)[number];

/** What the model returns. summary and quote are empty for "other". */
export const Label = z.object({ intent: z.enum(INTENTS), summary: z.string().max(300), quote: z.string().max(400) });
export type Label = z.infer<typeof Label>;

export interface IssueText {
  title: string;
  body: string;
}

const norm = (s: string) =>
  s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

/** A label counts only if its quote is, word for word, in the issue. */
export function holds(l: Label, i: IssueText): boolean {
  if (l.intent === "other") return true;
  const quote = norm(l.quote);
  return quote.length >= 8 && norm(`${i.title} ${i.body}`).includes(quote);
}

/** The words of an issue without code, logs, quoted replies or template comments. Each step takes time in proportion to the text. */
export function prose(markdown: string): string {
  let fenced = false;
  const lines = markdown
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .split(/\r?\n/)
    .filter((line) => {
      if (/^\s{0,3}(?:```|~~~)/.test(line)) {
        fenced = !fenced;
        return false;
      }
      return !fenced && !/^(?:\s{4,}|\t|\s{0,3}>)/.test(line);
    });
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What goes to Claude: no email addresses, phone-length numbers or @names. Every repeat is capped, so no text can stall a pattern. */
export const redact = (s: string) =>
  s
    .replace(/[\w.+-]{1,64}@[\w-]{1,63}\.[\w.-]{1,200}/g, "[email]")
    .replace(/\+?\d[\d\s()-]{7,30}\d/g, (m) => (m.replace(/\D/g, "").length >= 9 ? "[number]" : m))
    .replace(/(^|[^\w/])@[a-z\d][a-z\d-]{0,38}/gi, "$1[person]");
