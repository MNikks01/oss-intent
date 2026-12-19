/** Dates are shown in UTC, the clock the weeks of the report run on. "2026-12-19" or a full time becomes "19 Dec". */
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });

/** 1 star, 2 stars. */
export const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** "up 20%", against the week before. */
export function change(now: number, before: number): string {
  if (before === 0) return now === 0 ? "no change" : "none the week before";
  const p = Math.round(((now - before) / before) * 100);
  return p === 0 ? "no change" : `${p > 0 ? "up" : "down"} ${Math.abs(p)}%`;
}

/** "just now", "5 hours ago", "3 days ago". */
export function ago(iso: string, now: number): string {
  const hours = Math.floor((now - +new Date(iso)) / 3_600_000);
  if (hours < 1) return "just now";
  const [n, unit] = hours < 48 ? [hours, "hour"] : [Math.floor(hours / 24), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
