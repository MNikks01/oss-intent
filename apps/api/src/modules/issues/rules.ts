import type { Intent, IssueText, Label } from "./intent.js";

// In order: the first kind with a match wins. Each needs words about adopting, not only a feature's name.
const RULES: [Exclude<Intent, "other">, string, RegExp][] = [
  [
    "enterprise",
    "Asks about something larger companies need",
    /\b(?:sso|saml|scim|ldap|rbac|audit (?:log|trail)s?|soc ?2|hipaa|gdpr|fedramp|air[- ]?gapped|sla|enterprise (?:plan|support|licen[cs]e|version|edition|customers?)|commercial licen[cs]e|paid support|security review|procurement)\b/i,
  ],
  [
    "evaluating",
    "Is comparing or trying it before adopting",
    /\b(?:evaluat(?:e|ing|ion)|proof of concept|poc|compar(?:e|ed|ing|ison) (?:to|with|against)|considering (?:using|switching|moving|adopting|this)|trial(?:l?ing)?|shortlist(?:ed|ing)?|before we (?:adopt|commit|roll))\b/i,
  ],
  [
    "migration",
    "Is moving to it from something else",
    /\b(?:migrat(?:e|ed|ing|ion) (?:from|to|our|over)|(?:switch(?:ed|ing)?|mov(?:ed|ing)|port(?:ed|ing)?) (?:over )?(?:from|away from)|replac(?:e|ing) (?:our|an existing))\b/i,
  ],
  [
    "production",
    "Runs it in production or at scale",
    /\b(?:in prod(?:uction)?\b|production (?:cluster|environment|workloads?|traffic|deployment|outage)|our (?:customers|clusters?|fleet|\d+ (?:services|engineers|developers))|(?:millions?|thousands|\d+[km]) (?:of )?(?:requests|events|users|jobs|rows))/i,
  ],
];
const NEGATED = /\b(?:not|never|isn't|aren't|don't|no plans?)\b.{0,25}$/i;

/** The label when Claude is off or failing: a sentence picked by its wording. */
export function ruleLabel(i: IssueText): Label {
  // The body says more than the title, so it is searched first.
  const sentences = `${i.body}\n${i.title}`
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8 && s.length <= 400);
  for (const [intent, summary, pattern] of RULES)
    for (const quote of sentences) {
      const hit = pattern.exec(quote);
      if (hit && !NEGATED.test(quote.slice(0, hit.index))) return { intent, summary, quote };
    }
  return { intent: "other", summary: "", quote: "" };
}
