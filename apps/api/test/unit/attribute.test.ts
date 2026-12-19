import { describe, expect, it } from "vitest";
import { attribute, companyKey, webAddress, type Profile } from "../../src/modules/sync/attribute.js";
import { QUERIES, orgsQuery } from "../../src/modules/sync/github.js";

const org = (login: string, verified = true) => ({ login, name: null, verified, website: null });
const who = (company: string | null, orgs: Profile["orgs"] = []) => attribute({ githubId: 1, login: "someone", company, orgs }, "quill");

describe("attribute", () => {
  it.each([
    ["@acme", "acme", "handle"],
    ["  @Acme-Inc ", "acme", "handle"],
    ["Staff engineer at @acme", "acme", "handle"],
    ["Acme, Inc.", "acme", "name"],
    ["ACME GmbH", "acme", "name"],
    ["Engineer at Acme", "acme", "name"],
    ["https://www.acme.com/", "acme", "domain"],
    ["ex-Globex, Acme", "acme", "name"],
    ["Société Générale", "sociétégénérale", "name"],
    ["株式会社アクメ", "株式会社アクメ", "name"],
  ])("%s is %s", (company, key, kind) => {
    expect(who(company)).toMatchObject({ key, kind, evidence: `Profile says "${company.trim()}"` });
  });

  it.each([
    "Student",
    "freelancer",
    "Self-employed",
    "none",
    "N/A",
    "-",
    "ex-Acme",
    "Formerly @acme",
    "Open Source",
    "University of Lund",
    "MIT",
    "someone.github.io",
    "jo@acme.com",
    "Looking for work",
    "@",
    "!!!",
    "  ",
  ])("%j names no company", (company) => {
    expect(who(company)).toBeNull();
  });

  it("uses a verified organisation only when there is exactly one and the profile says nothing", () => {
    expect(who(null, [org("acme"), org("hobby", false)])).toMatchObject({ key: "acme", kind: "org", handle: "acme" });
    expect(who(null, [org("acme"), org("globex")])).toBeNull();
    expect(who(null, [org("hobby", false)])).toBeNull();
    expect(who(null, [org("Quill")])).toBeNull();
    expect(who("Student", [org("acme")])).toBeNull();
  });

  it("answers quickly on hostile text", () => {
    const started = Date.now();
    for (const s of ["@".repeat(5_000), "a.".repeat(5_000), "a at ".repeat(5_000), " / ".repeat(5_000), "-".repeat(5_000)]) who(s);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it("keeps a name that is only a legal suffix", () => expect(companyKey("SA")).toBe("sa"));

  it("shows web addresses only", () => {
    expect(webAddress("acme.com")).toBe("https://acme.com/");
    expect(webAddress("javascript:alert(1)")).toBeNull();
    expect(webAddress("data:text/html,x")).toBeNull();
    expect(webAddress("not a url")).toBeNull();
  });
});

it("never asks GitHub for an email address", () => {
  for (const q of [...Object.values(QUERIES), orgsQuery(2)]) expect(q).not.toMatch(/email/i);
});
