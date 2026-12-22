import { useMemo, useState } from "react";
import { Link } from "@/lib/routing";
import { ArrowDownIcon, ArrowUpIcon, SearchIcon, XIcon } from "lucide-react";
import {
  formatExactTokens,
  formatTokenCount,
  type SessionUsage,
  type UsageMetric,
} from "@/lib/usageApi";
import { formatSessionCostUsd } from "@/lib/formatCost";

interface Props {
  sessions: SessionUsage[];
  metric?: UsageMetric;
  activeFilterLabel?: string | null;
  onClearFilter?: () => void;
  now?: Date;
}

type SortKey = "title" | "project" | "owner" | "harness" | "totalTokens" | "costUsd" | "updatedAt";
type SortDir = "asc" | "desc";

const COLUMNS: { key: SortKey; label: string; align?: "right" }[] = [
  { key: "title", label: "Conversation" },
  { key: "project", label: "Project" },
  { key: "owner", label: "User" },
  { key: "harness", label: "Harness" },
  { key: "totalTokens", label: "Tokens", align: "right" },
  { key: "costUsd", label: "Cost", align: "right" },
  { key: "updatedAt", label: "Last active", align: "right" },
];

function primaryModel(session: SessionUsage): string | null {
  const tokenEntries = Object.entries(session.modelTokens);
  if (tokenEntries.length > 0) {
    tokenEntries.sort(([, a], [, b]) => b - a);
    return tokenEntries[0][0];
  }
  const costEntries = Object.entries(session.models);
  if (costEntries.length > 0) {
    costEntries.sort(([, a], [, b]) => b - a);
    return costEntries[0][0];
  }
  return session.llmModel;
}

function formatRelativeDate(epochSec: number, now: Date): string {
  const diff = now.getTime() / 1000 - epochSec;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(epochSec * 1000).toLocaleDateString();
}

function compareSessions(a: SessionUsage, b: SessionUsage, key: SortKey, dir: SortDir): number {
  let cmp = 0;
  switch (key) {
    case "title":
      cmp = (a.title ?? "").localeCompare(b.title ?? "");
      break;
    case "project":
      cmp = (a.projectName ?? "").localeCompare(b.projectName ?? "");
      break;
    case "owner":
      cmp = (a.owner ?? "").localeCompare(b.owner ?? "");
      break;
    case "harness":
      cmp = (a.harness ?? "").localeCompare(b.harness ?? "");
      break;
    case "totalTokens":
      cmp = a.totalTokens - b.totalTokens;
      break;
    case "costUsd":
      cmp = a.costUsd - b.costUsd;
      break;
    case "updatedAt":
      cmp = a.updatedAt - b.updatedAt;
      break;
  }
  return dir === "asc" ? cmp : -cmp;
}

export function UsageSessionTable({
  sessions,
  metric = "tokens",
  activeFilterLabel,
  onClearFilter,
  now,
}: Props) {
  const currentTime = now ?? new Date();
  const [sortKey, setSortKey] = useState<SortKey>(metric === "tokens" ? "totalTokens" : "costUsd");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        (s.title ?? "").toLowerCase().includes(q) ||
        (s.projectName ?? "").toLowerCase().includes(q) ||
        (s.owner ?? "").toLowerCase().includes(q) ||
        (s.harness ?? "").toLowerCase().includes(q) ||
        (primaryModel(s) ?? "").toLowerCase().includes(q),
    );
  }, [sessions, search]);

  const sorted = useMemo(
    () => [...filtered].sort((a, b) => compareSessions(a, b, sortKey, sortDir)),
    [filtered, sortKey, sortDir],
  );

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter conversations, projects, models…"
            className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-3 text-xs outline-none focus:border-primary"
          />
        </div>
        {activeFilterLabel && onClearFilter && (
          <button
            type="button"
            onClick={onClearFilter}
            className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20 cursor-pointer"
          >
            <span>{activeFilterLabel}</span>
            <XIcon className="size-3" />
          </button>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {sorted.length} conversation{sorted.length !== 1 ? "s" : ""}
        </span>
      </div>

      {sorted.length === 0 ? (
        <div className="flex h-32 items-center justify-center rounded-lg border border-border text-sm text-muted-foreground">
          No sessions
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-xs">
                {COLUMNS.map(({ key, label, align }) => (
                  <th
                    key={key}
                    className={`cursor-pointer select-none px-3 py-2 font-medium text-muted-foreground ${
                      align === "right" ? "text-right" : "text-left"
                    }`}
                    onClick={() => handleSort(key)}
                  >
                    <span className="inline-flex items-center gap-1">
                      {label}
                      {sortKey === key &&
                        (sortDir === "asc" ? (
                          <ArrowUpIcon className="h-3 w-3" />
                        ) : (
                          <ArrowDownIcon className="h-3 w-3" />
                        ))}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((s) => {
                const model = primaryModel(s);
                const tokenBreakdown = `Input: ${formatExactTokens(s.inputTokens)} · Output: ${formatExactTokens(s.outputTokens)} · Cache read: ${formatExactTokens(s.cacheReadTokens)}`;
                return (
                  <tr
                    key={s.id}
                    className="border-b border-border last:border-b-0 hover:bg-muted/30"
                  >
                    <td className="max-w-xs truncate px-3 py-2">
                      {s.accessible ? (
                        <Link to={`/c/${s.id}`} className="text-foreground hover:underline">
                          {s.title ?? "Untitled"}
                        </Link>
                      ) : (
                        <span className="italic text-muted-foreground">
                          {s.title ?? "Private session"}
                        </span>
                      )}
                      {model && (
                        <span className="ml-2 text-xs text-muted-foreground">{model}</span>
                      )}
                    </td>
                    <td className="max-w-[140px] truncate px-3 py-2 text-muted-foreground">
                      {s.projectName ?? "—"}
                    </td>
                    <td className="max-w-[140px] truncate px-3 py-2 text-xs text-muted-foreground">
                      {s.owner ? s.owner.split("@")[0] : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                      {s.harness ?? "—"}
                      {s.otherHarnesses && s.otherHarnesses.length > 0 && (
                        <span
                          className="ml-1 inline-flex items-center rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                          title={s.otherHarnesses.join(", ")}
                        >
                          +{s.otherHarnesses.length}
                        </span>
                      )}
                    </td>
                    <td
                      className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums"
                      title={tokenBreakdown}
                    >
                      {s.totalTokens > 0 ? formatTokenCount(s.totalTokens) : "—"}
                    </td>
                    <td
                      className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground"
                      title={
                        s.costEstimated
                          ? "Estimated from token counts using Gemini API catalog rates"
                          : undefined
                      }
                    >
                      {s.costUsd > 0
                        ? `${s.costEstimated ? "~" : ""}${formatSessionCostUsd(s.costUsd)}`
                        : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-xs text-muted-foreground">
                      {formatRelativeDate(s.updatedAt, currentTime)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
