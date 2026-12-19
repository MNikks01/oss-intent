/** What GitHub shows publicly about a user that can tie them to a company. Email is never requested. */
export interface Profile {
  githubId: number;
  login: string;
  company: string | null;
  /** Organisations the user shows on their profile. verified: GitHub checked that it owns its domain. */
  orgs: { login: string; name: string | null; verified: boolean; website: string | null }[];
}

export interface Attribution {
  /** Spellings of one company share a key: "@acme-inc", "Acme, Inc." and "acme.com". */
  key: string;
  name: string;
  handle: string | null;
  website: string | null;
  kind: "handle" | "name" | "domain" | "org";
  evidence: string;
}

const LEGAL = new Set(
  "inc incorporated llc llp ltd limited gmbh corp corporation co company pvt private plc sa sas ag bv nv srl oy ab pty kk".split(" "),
);
/** Lower case, no punctuation, no legal suffix. */
export function companyKey(name: string): string {
  const words = name
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}&]+/u)
    .filter(Boolean);
  while (words.length > 1 && LEGAL.has(words.at(-1)!)) words.pop();
  return words.join("");
}

const NOT_A_COMPANY =
  /^(?:n\/?a|none|no|nope|null|me|myself|home|personal|self|self[- ]?employed|free[- ]?lanc(?:e|er|ing)|independent|indie(?: hacker| dev(?:eloper)?)?|consultant|contractor|student|unemployed|retired|stealth(?: (?:mode|startup))?|start[- ]?up|open[- ]?source|open to work|looking for .*|available.*|earth|internet|the internet|world|github|private|secret|-+|\.+)$/i;
const ACADEMIC = /\b(?:universit\w*|universidad\w*|college|school|academy|institute of technology|polytechnic\w*|iit|nit|mit|eth|edu)\b/i;
const FORMER = /^\W*(?:ex|former|formerly|previously|prev|past|was)\b/i;
const HANDLE = /(?:^|[\s(])@([a-z\d](?:[a-z\d-]{0,38}))/i;
const DOMAIN = /^(?:https?:\/\/)?(?:www\.)?((?:[a-z\d-]{1,63}\.){1,4}[a-z]{2,24})\/?$/i;
const NOT_THEIR_DOMAIN =
  /(?:^|\.)(?:github\.com|github\.io|gitlab\.com|gmail\.com|googlemail\.com|outlook\.com|hotmail\.com|yahoo\.com|icloud\.com|proton\.me|protonmail\.com|qq\.com|163\.com|linkedin\.com|twitter\.com|x\.com|medium\.com|vercel\.app|netlify\.app)$/i;

/**
 * The company a profile states, with the words it rests on, or null. The company field comes first; after it, membership of
 * a verified organisation, but only if there is exactly one: two would be a guess. Nothing is inferred from names or habits.
 */
export function attribute(p: Profile, repoOwner: string): Attribution | null {
  const stated = p.company?.trim().slice(0, 120);
  if (stated) {
    const found = fromCompany(stated);
    // Someone who says "student" or "ex-Acme" has answered the question, so their organisations are not used against it.
    return found && { ...found, evidence: `Profile says "${stated}"` };
  }
  const orgs = p.orgs.filter((o) => o.verified && o.login.toLowerCase() !== repoOwner.toLowerCase());
  const only = orgs.length === 1 ? orgs[0]! : undefined;
  const key = only && companyKey(only.login);
  if (!only || !key) return null;
  return {
    key,
    name: only.name?.trim() || only.login,
    handle: only.login,
    website: webAddress(only.website),
    kind: "org",
    evidence: `Public member of the verified GitHub organisation ${only.login}`,
  };
}

function fromCompany(stated: string): Omit<Attribution, "evidence"> | null {
  for (const part of stated.split(/[,;|]|\s[/•·]\s/)) {
    const text = part.trim();
    if (!text || FORMER.test(text)) continue;
    const handle = HANDLE.exec(text)?.[1]?.replace(/-+$/, "");
    const domain = DOMAIN.exec(text)?.[1]?.toLowerCase();
    // "Engineer at Acme" names Acme.
    const name = handle ?? domain ?? text.replace(/^.{0,60}\s(?:at|@)\s+/i, "").trim();
    // An email address is not a company name, and is never stored.
    if (/\S@\S/.test(text) || NOT_A_COMPANY.test(name) || ACADEMIC.test(text) || (domain && NOT_THEIR_DOMAIN.test(domain))) return null;
    const key = companyKey(domain ? domain.split(".").at(-2)! : name);
    if (key.length < 2 || NOT_A_COMPANY.test(key)) return null;
    return {
      key,
      name,
      handle: handle ?? null,
      website: domain ? `https://${domain}` : null,
      kind: handle ? "handle" : domain ? "domain" : "name",
    };
  }
  return null;
}

/** A link we are willing to show: http or https only. */
export function webAddress(s: string | null): string | null {
  if (!s) return null;
  try {
    const url = new URL(/^[a-z]+:/i.test(s) ? s : `https://${s}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString().slice(0, 300) : null;
  } catch {
    return null;
  }
}
