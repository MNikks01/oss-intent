import Link from "next/link";
import { AccountListSchema, apiGet, configured } from "@/lib/api";
import { ago, plural } from "@/lib/format";
import { AutoRefresh } from "./forms";
import { Empty, IntentBadge, LevelBadge, NeedsKey, Table, Td } from "./ui";

export const dynamic = "force-dynamic";
const PAGE = 20;

export default async function Companies({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const page = Math.max(1, Math.min(1000, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const { accounts, total } = (await apiGet(`/v1/accounts?limit=${PAGE}&offset=${(page - 1) * PAGE}`, AccountListSchema)) ?? {
    accounts: [],
    total: 0,
  };
  const now = Date.now();
  const empty = (
    <Empty cols={6}>
      No activity from a known company yet.{" "}
      <Link href="/sources" className="underline">
        Add a repository
      </Link>
    </Empty>
  );
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={10} />
      <div>
        <h1 className="text-2xl font-semibold">Companies</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Active in the last 90 days, strongest signal first. Open one to see who, and how we know where they work.
        </p>
      </div>
      <Table
        head={["Company", "Interest", "What their issues say", "Activity", "People", "Last seen"]}
        {...(accounts.length ? {} : { empty })}
      >
        {accounts.map((a) => (
          <tr key={a.id}>
            <Td className="min-w-48">
              <Link href={`/accounts/${a.id}`} className="font-medium underline-offset-2 hover:underline">
                {a.name}
              </Link>
              {a.location ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{a.location}</p> : null}
            </Td>
            <Td className="whitespace-nowrap">
              <LevelBadge level={a.level} /> <span className="tabular-nums text-zinc-600 dark:text-zinc-400">{a.score}</span>
            </Td>
            <Td>
              <div className="flex flex-wrap gap-1">
                {a.intents.length ? a.intents.map((i) => <IntentBadge key={i} intent={i} />) : "—"}
              </div>
            </Td>
            <Td className="min-w-44">
              {[a.stars && plural(a.stars, "star"), a.forks && plural(a.forks, "fork"), a.issues && plural(a.issues, "issue")]
                .filter(Boolean)
                .join(", ")}
            </Td>
            <Td className="tabular-nums">{a.people}</Td>
            <Td className="whitespace-nowrap">{a.lastAt ? ago(a.lastAt, now) : "—"}</Td>
          </tr>
        ))}
      </Table>
      <nav aria-label="Pages" className="flex gap-4 text-sm">
        {page > 1 ? <Link href={`/?page=${page - 1}`}>Previous</Link> : null}
        {page * PAGE < total ? <Link href={`/?page=${page + 1}`}>Next</Link> : null}
      </nav>
    </div>
  );
}
