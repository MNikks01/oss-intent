import { expect, it } from "vitest";
import { mondayOf, toMarkdown, type Report } from "../../src/modules/reports/report.js";

const none = { now: 0, before: 0, known: 0 };
const empty: Report = { week: "2026-12-07", stars: none, forks: none, issues: none, companies: [], intents: [], packages: [] };

it("finds the Monday of a week", () => {
  expect(mondayOf(new Date("2026-12-13T23:59:59Z"))).toBe("2026-12-07");
  expect(mondayOf(new Date("2026-12-14T00:00:00Z"))).toBe("2026-12-14");
  expect(mondayOf(new Date("2027-01-01"))).toBe("2026-12-28");
});

it("reads well when nothing happened", () => {
  const md = toMarkdown(empty);
  expect(md).toContain("**Stars:** 0 (no change), 0 from a known company");
  expect(md).toContain("No activity from a known company.");
});

it("compares with the week before, and says when npm is not done publishing", () => {
  const md = toMarkdown({
    ...empty,
    stars: { now: 1_200, before: 1_000, known: 3 },
    forks: { now: 2, before: 0, known: 0 },
    packages: [
      { name: "quill", now: 70, before: 140, days: 7 },
      { name: "@q/b", now: 10, before: 140, days: 1 },
    ],
  });
  expect(md).toContain("**Stars:** 1,200 (up 20%)");
  expect(md).toContain("**Forks:** 2 (none the week before)");
  expect(md).toContain("70 (down 50%), from all sources: npm does not say who");
  expect(md).toContain("10 (1 of 7 days published)");
});

it("lets no name or title act as Markdown", () => {
  const md = toMarkdown({
    ...empty,
    companies: [{ id: 1, name: "[x](https://evil.example)\n# Hi @here", level: "hot", signals: 1, people: 1, isNew: true }],
  });
  expect(md).not.toContain("[x](https");
  expect(md).not.toContain("\n# Hi");
  expect(md).not.toContain("@here");
});
