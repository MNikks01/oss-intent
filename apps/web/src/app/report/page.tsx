import type { Metadata } from "next";
import Link from "next/link";
import { Empty, IntentBadge, LevelBadge, NeedsKey, Table, Td } from "@/app/ui";
import { apiGet, apiText, configured, ReportSchema } from "@/lib/api";
import { change, day, plural } from "@/lib/format";
import { box } from "@/lib/styles";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Weekly report" };
const DAY = 86_400_000;
const shift = (iso: string, days: number) => new Date(+new Date(iso) + days * DAY).toISOString().slice(0, 10);

const Tile = ({ name, value, sub, note }: { name: string; value: number; sub: string; note: string }) => (
  <div className={box}>
    <p className="text-sm text-zinc-600 dark:text-zinc-400">{name}</p>
    <p className="text-2xl font-semibold tabular-nums">{value.toLocaleString("en-US")}</p>
    <p className="text-sm">{sub}</p>
    <p className="text-xs text-zinc-600 dark:text-zinc-400">{note}</p>
  </div>
);

export default async function Weekly({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const asked = (await searchParams).week;
  const query = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? `?week=${asked}` : "";
  const [r, markdown] = await Promise.all([
    apiGet(`/v1/reports/weekly${query}`, ReportSchema),
    apiText(`/v1/reports/weekly${query}${query ? "&" : "?"}format=md`),
  ]);
  if (!r) return null;
  const known = (n: number) => `${n.toLocaleString("en-US")} from a known company`;
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <h1 className="text-2xl font-semibold">
          Week of {day(r.week)} to {day(shift(r.week, 6))}
        </h1>
        <nav aria-label="Weeks" className="flex gap-4 text-sm">
          <Link href={`/report?week=${shift(r.week, -7)}`}>Week before</Link>
          {+new Date(r.week) + 7 * DAY <= Date.now() ? <Link href={`/report?week=${shift(r.week, 7)}`}>Week after</Link> : null}
        </nav>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile name="New stars" value={r.stars.now} sub={change(r.stars.now, r.stars.before)} note={known(r.stars.known)} />
        <Tile name="New forks" value={r.forks.now} sub={change(r.forks.now, r.forks.before)} note={known(r.forks.known)} />
        <Tile name="New issues" value={r.issues.now} sub={change(r.issues.now, r.issues.before)} note={known(r.issues.known)} />
        {r.packages.map((p) => (
          <Tile
            key={p.name}
            name={`Downloads of ${p.name}`}
            value={p.now}
            sub={p.days < 7 ? `${p.days} of 7 days published` : change(p.now, p.before)}
            note="npm does not say who"
          />
        ))}
      </div>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Companies active this week</h2>
        <Table
          head={["Company", "Interest", "This week"]}
          {...(r.companies.length ? {} : { empty: <Empty cols={3}>No activity from a known company.</Empty> })}
        >
          {r.companies.map((c) => (
            <tr key={c.id}>
              <Td>
                <Link href={`/accounts/${c.id}`} className="font-medium underline-offset-2 hover:underline">
                  {c.name}
                </Link>
                {c.isNew ? <span className="ml-2 text-xs text-emerald-700 dark:text-emerald-400">New this week</span> : null}
              </Td>
              <Td>
                <LevelBadge level={c.level} />
              </Td>
              <Td>
                {plural(c.signals, "signal")} from {c.people === 1 ? "1 person" : `${c.people} people`}
              </Td>
            </tr>
          ))}
        </Table>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">What their issues say</h2>
        {r.intents.length ? (
          <ul className="space-y-4 text-sm">
            {r.intents.map((i) => (
              <li key={i.url} className="space-y-1">
                <p>
                  <span className="font-medium">{i.company}</span> <IntentBadge intent={i.intent} /> {i.summary}
                </p>
                <blockquote className="border-l-2 border-zinc-300 pl-3 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
                  {i.quote}
                </blockquote>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">Nothing about adopting, buying or moving this week.</p>
        )}
      </section>
      <details className={box}>
        <summary className="cursor-pointer text-sm font-medium">Copy as Markdown</summary>
        <pre className="select-all overflow-x-auto whitespace-pre-wrap text-xs">{markdown}</pre>
      </details>
    </div>
  );
}
