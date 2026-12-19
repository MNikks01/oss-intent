import { z } from "zod";
import { FakeSources, type FakeUser } from "./fake.js";

// Dev and CI only: stands in for GitHub and npm with a made-up project, its made-up users and their made-up employers.
const { PORT } = z.object({ PORT: z.coerce.number().default(4100) }).parse(process.env);
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

const fake = new FakeSources();
const REPO = "quill-demo/quill";
const PACKAGE = "@quill-demo/client";
fake.tokens.add("demo-github-token");
fake.addOrg(
  {
    login: "kestrel-demo",
    name: "Kestrel Robotics",
    website: "https://kestrel.example",
    location: "Pune, India",
    description: "Warehouse robots",
    verified: true,
  },
  {
    login: "tindra-demo",
    name: "Tindra Bank",
    website: "https://tindra.example",
    location: "Stockholm, Sweden",
    description: "Banking for small firms",
    verified: true,
  },
  {
    login: "pellucid-demo",
    name: "Pellucid Labs",
    website: "https://pellucid.example",
    location: "Toronto, Canada",
    description: "Water quality sensors",
    verified: true,
  },
  {
    login: "oakfield-demo",
    name: "Oakfield Games",
    website: "https://oakfield.example",
    location: "Leeds, UK",
    description: "Co-op puzzle games",
  },
);

let id = 100;
const user = (login: string, company?: string, orgs?: string[]): FakeUser => ({
  id: id++,
  login,
  ...(company ? { company } : {}),
  ...(orgs ? { orgs } : {}),
});
const mira = user("mira-demo", "@kestrel-demo");
const dev = user("dev-demo", "Kestrel Robotics");
const anouk = user("anouk-demo", "Platform at @kestrel-demo");
const sanna = user("sanna-demo", "@tindra-demo");
const olle = user("olle-demo", "@tindra-demo");
const ruth = user("ruth-demo", "Marlow Health, Inc.");
const femi = user("femi-demo", "Marlow Health");
const jules = user("jules-demo", undefined, ["pellucid-demo"]);
const casey = user("casey-demo", "@oakfield-demo");
const wen = user("wen-demo", "Ferrowind GmbH");
const noor = user("noor-demo", "sablefinch.example");

const star = (who: FakeUser, days: number) => fake.add(REPO, { kind: "star", at: ago(days), who });
const fork = (who: FakeUser, days: number) => fake.add(REPO, { kind: "fork", at: ago(days), who });
const issue = (who: FakeUser, days: number, title: string, body: string) =>
  fake.add(REPO, { kind: "issue", at: ago(days), who, title, body });

star(mira, 24);
star(dev, 16);
fork(mira, 15);
star(anouk, 9);
issue(
  anouk,
  8,
  "SAML login for self-hosted Quill",
  "We are rolling Quill out to 40 engineers next month. Our security team needs SAML single sign-on before we can go further.\n\n```\nquill 2.4.1, Postgres 17\n```",
);
issue(
  dev,
  3.5,
  "Memory grows during large imports",
  "We run Quill in production for our warehouse logs, about 3M events a day. Memory climbs during imports and never comes back down.",
);
star(sanna, 41);
fork(sanna, 20);
issue(
  sanna,
  10,
  "Importer for existing Elastic indexes?",
  "We are migrating from a self-managed Elastic cluster. Is there an importer, or should we replay from the source?",
);
star(olle, 10);
star(ruth, 13);
issue(femi, 12, "How does Quill handle retention?", "We are evaluating Quill against two hosted options. Can retention be set per index?");
star(jules, 18);
fork(jules, 9);
star(casey, 52);
fork(casey, 50);
issue(wen, 11, "Typo in the config docs", "The retention example says `days: 3O` with a letter O.");
star(noor, 33);

// Most people say nothing about where they work, or something that is not a company. They are counted, never stored.
const vague = [undefined, undefined, undefined, undefined, "Student", "Freelance", "ex-Kestrel Robotics", "University of Lund"];
for (let i = 0; i < 160; i++) star(user(`dev-${i}-demo`, vague[i % vague.length]), 0.3 + ((i * 37) % 88) + (i % 7) / 8);
for (let i = 0; i < 18; i++) fork(user(`forker-${i}-demo`, vague[i % vague.length]), 1 + ((i * 29) % 85));
fake.add(REPO, { kind: "issue", at: ago(6), who: { id: 1, login: "bot", type: "Bot" }, title: "Bump deps", body: "Automated" });

// npm's counts stop at yesterday, dip at weekends, and have been growing.
fake.packages.set(
  PACKAGE,
  Array.from({ length: 100 }, (_, i) => {
    const d = ago(100 - i);
    const weekend = d.getUTCDay() % 6 === 0;
    return { day: d.toISOString().slice(0, 10), downloads: Math.round((weekend ? 420 : 1_150) * (1 + i / 80) + ((i * 53) % 90)) };
  }),
);

// Activity added from here on gets ids above any an earlier run gave out, as the product remembers what it has seen.
fake.nextId = Math.floor(Date.now() / 1000);

const app = fake.app();
// Lets a demo or the smoke test make something happen.
const Who = { login: z.string().min(1).max(39), company: z.string().max(100).optional() };
app.post("/demo/star", (req, res) => {
  const { login, company } = z.object(Who).parse(req.body);
  fake.add(REPO, { kind: "star", at: new Date(), who: { id: fake.nextId++, login, ...(company ? { company } : {}) } });
  res.status(201).json({ ok: true });
});
app.post("/demo/issue", (req, res) => {
  const { login, company, title, body } = z.object({ ...Who, title: z.string(), body: z.string() }).parse(req.body);
  fake.add(REPO, { kind: "issue", at: new Date(), who: { id: fake.nextId++, login, ...(company ? { company } : {}) }, title, body });
  res.status(201).json({ ok: true });
});

const server = app.listen(PORT, () => console.log(`fake GitHub and npm on :${PORT}`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
