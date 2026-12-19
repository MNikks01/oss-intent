import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/app/forms";
import { IntentBadge, LevelBadge, NeedsKey, Table, Td } from "@/app/ui";
import { AccountSchema, apiGet, configured, Id, type TimelineItem } from "@/lib/api";
import { day } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Company" };
const DID = { star: "starred", fork: "forked", issue: "opened an issue on" };

/** Links go out only to web addresses, and never carry where they came from. */
const Out = ({ href, children }: { href: string; children: React.ReactNode }) =>
  /^https?:\/\//.test(href) ? (
    <a href={href} rel="noreferrer nofollow" target="_blank" className="underline underline-offset-2">
      {children}
    </a>
  ) : (
    <>{children}</>
  );

function Item({ t }: { t: TimelineItem }) {
  return (
    <li className="flex gap-4 py-3 text-sm">
      <time dateTime={t.at} className="w-14 shrink-0 text-zinc-600 dark:text-zinc-400">
        {day(t.at)}
      </time>
      <div className="space-y-1">
        <p>
          <span className="font-medium">{t.login ?? "Someone"}</span> {DID[t.kind]} {t.source}
        </p>
        {t.issue ? (
          <>
            <p>
              <Out href={t.issue.url}>
                #{t.issue.number} {t.issue.title}
              </Out>{" "}
              {t.issue.intent ? <IntentBadge intent={t.issue.intent} /> : <span className="text-xs text-zinc-600">Being read</span>}
            </p>
            {t.issue.summary ? (
              <p>
                {t.issue.summary}
                <span className="text-xs text-zinc-600 dark:text-zinc-400">{t.issue.by === "claude" ? " (Claude)" : " (word rules)"}</span>
              </p>
            ) : null}
            {t.issue.quote ? (
              <blockquote className="border-l-2 border-zinc-300 pl-3 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
                {t.issue.quote}
              </blockquote>
            ) : null}
          </>
        ) : null}
      </div>
    </li>
  );
}

export default async function Company({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  const a = id.success ? await apiGet(`/v1/accounts/${id.data}`, AccountSchema) : null;
  if (!a) notFound();
  return (
    <div className="space-y-8">
      <AutoRefresh seconds={10} />
      <header className="space-y-1">
        <h1 className="flex items-center gap-3 text-2xl font-semibold">
          {a.name} <LevelBadge level={a.level} />
        </h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {[a.description, a.location].filter(Boolean).join(" · ")}
          {a.website ? (
            <>
              {a.description || a.location ? " · " : ""}
              <Out href={a.website}>{a.website.replace(/^https?:\/\/|\/$/g, "")}</Out>
            </>
          ) : null}
          {a.verified ? " · domain verified by GitHub" : ""}
        </p>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Score {a.score}: a star is worth 1, a fork 3, an issue 5 or 15 if it is about adopting, and each extra person 3. Activity older
          than 30 days counts half.
        </p>
      </header>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Who, and how we know</h2>
        <Table head={["GitHub username", "Evidence"]}>
          {a.people.map((p) => (
            <tr key={p.login}>
              <Td className="font-medium">{p.login}</Td>
              <Td>{p.evidence}</Td>
            </tr>
          ))}
        </Table>
      </section>
      <section>
        <h2 className="text-lg font-semibold">What they did</h2>
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {a.timeline.map((t, i) => (
            <Item key={i} t={t} />
          ))}
        </ul>
      </section>
    </div>
  );
}
