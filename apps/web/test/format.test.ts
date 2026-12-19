import { describe, expect, it } from "vitest";
import { ago, change, day, plural } from "@/lib/format";

describe("format", () => {
  it("shows dates in UTC", () => expect([day("2026-12-19"), day("2026-12-19T23:59:00Z")]).toEqual(["19 Dec", "19 Dec"]));
  it("compares with the week before", () =>
    expect([change(12, 10), change(5, 10), change(10, 10), change(0, 0), change(3, 0)]).toEqual([
      "up 20%",
      "down 50%",
      "no change",
      "no change",
      "none the week before",
    ]));
  it("counts in words", () => expect([plural(1, "star"), plural(1200, "fork")]).toEqual(["1 star", "1,200 forks"]));
  it("shows how long ago", () => {
    const now = +new Date("2026-12-19T12:00:00Z");
    const at = (h: number) => ago(new Date(now - h * 3_600_000).toISOString(), now);
    expect([at(0.5), at(1), at(47), at(72)]).toEqual(["just now", "1 hour ago", "47 hours ago", "3 days ago"]);
  });
});
