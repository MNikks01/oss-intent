import type { Metadata } from "next";
import { deleteSource, syncSource } from "@/app/actions";
import { AutoRefresh, RemovalForm, SourceForm } from "@/app/forms";
import { Badge, Empty, NeedsKey, Table, Td } from "@/app/ui";
import { apiGet, configured, SourceListSchema } from "@/lib/api";
import { ago } from "@/lib/format";
import { quiet } from "@/lib/styles";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sources" };
const STATUS = {
  ok: { tone: "good", text: "Synced" },
  retrying: { tone: "warn", text: "Retrying" },
  stopped: { tone: "bad", text: "Stopped" },
} as const;

export default async function Sources() {
  if (!configured()) return <NeedsKey />;
  const { sources } = (await apiGet("/v1/sources", SourceListSchema)) ?? { sources: [] };
  const now = Date.now();
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={5} />
      <h1 className="text-2xl font-semibold">Sources</h1>
      <Table
        head={["Source", "Name", "Status", "Last synced", ""]}
        {...(sources.length ? {} : { empty: <Empty cols={5}>Nothing is being read yet.</Empty> })}
      >
        {sources.map((s) => (
          <tr key={s.id}>
            <Td>{s.kind === "github" ? "GitHub" : "npm"}</Td>
            <Td>
              {s.name}
              {s.stars === null ? null : (
                <span className="text-zinc-600 dark:text-zinc-400"> · {s.stars.toLocaleString("en-US")} stars in all</span>
              )}
            </Td>
            <Td>
              {s.status === "ok" && !s.lastSyncedAt ? (
                <Badge tone="neutral">First sync</Badge>
              ) : (
                <Badge tone={STATUS[s.status].tone}>{STATUS[s.status].text}</Badge>
              )}
              {s.note ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{s.note}</p> : null}
            </Td>
            <Td>{s.lastSyncedAt ? ago(s.lastSyncedAt, now) : "Not yet"}</Td>
            <Td className="text-right">
              <form action={syncSource} className="inline">
                <input type="hidden" name="id" value={s.id} />
                <button className={quiet} aria-label={`Sync ${s.name} now`}>
                  Sync now
                </button>
              </form>
              <details>
                <summary className="cursor-pointer text-xs">Delete</summary>
                <form action={deleteSource} className="mt-2 space-y-2">
                  <p className="text-xs">
                    {s.kind === "github"
                      ? "This deletes its activity, and the people and companies seen only there."
                      : "This deletes its download counts."}
                  </p>
                  <input type="hidden" name="id" value={s.id} />
                  <button className={quiet}>Delete {s.name}</button>
                </form>
              </details>
            </Td>
          </tr>
        ))}
      </Table>
      <div className="grid gap-6 lg:grid-cols-3">
        <SourceForm
          kind="github"
          name="GitHub repository"
          label="Owner and name"
          placeholder="owner/repository"
          help="Public repositories only. Reads new stars, forks and issues, starting 90 days back."
        />
        <SourceForm
          kind="npm"
          name="npm package"
          label="Package name"
          placeholder="@scope/package"
          help="Daily download totals. npm does not say who downloaded, so these never count towards a company."
        />
        <RemovalForm />
      </div>
    </div>
  );
}
