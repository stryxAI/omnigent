import { useDocumentTitle } from "@/lib/documentTitle";
import { useMemo, useState } from "react";
import { CalendarIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { useOmnigentAnalytics } from "@/lib/analytics";
import { PageScroll } from "@/components/PageScroll";
import { CostTimelineChart } from "@/components/usage/CostTimelineChart";
import { OpenRouterCreditsCard } from "@/components/usage/OpenRouterCreditsCard";
import {
  sessionGroupKeys,
  USAGE_GROUP_OPTIONS,
  UsageBreakdownCharts,
  type UsageGroupBy,
} from "@/components/usage/UsageBreakdownCharts";
import { UsageSessionTable } from "@/components/usage/UsageSessionTable";
import { useIsGuest } from "@/hooks/useUserProfiles";
import { useUsageReport, useProviderCredits } from "@/hooks/useUsageReport";
import { formatSessionCostUsd } from "@/lib/formatCost";
import {
  formatExactTokens,
  formatTokenCount,
  type DailyCost,
  type SessionUsage,
  type UsageMetric,
  type UsageScope,
} from "@/lib/usageApi";
import { cn } from "@/lib/utils";

type RangeKey = "24h" | "7d" | "30d" | "90d" | "all" | "custom";

const RANGE_PRESETS: { key: RangeKey; label: string }[] = [
  { key: "24h", label: "24h" },
  { key: "7d", label: "7d" },
  { key: "30d", label: "30d" },
  { key: "90d", label: "90d" },
  { key: "all", label: "All" },
  { key: "custom", label: "Custom" },
];

function daysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days + 1);
  return d.toISOString().slice(0, 10);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function rangeToWindow(
  key: RangeKey,
  customStart: string,
  customEnd: string,
): { since: string | null; until: string | null } {
  switch (key) {
    case "24h":
      return { since: daysAgoIso(1), until: null };
    case "7d":
      return { since: daysAgoIso(7), until: null };
    case "30d":
      return { since: daysAgoIso(30), until: null };
    case "90d":
      return { since: daysAgoIso(90), until: null };
    case "all":
      return { since: null, until: null };
    case "custom":
      return { since: customStart || null, until: customEnd || null };
  }
}

function filterDailyCosts(
  costs: DailyCost[],
  since: string | null,
  until: string | null,
): DailyCost[] {
  return costs.filter((d) => {
    if (since && d.day < since) return false;
    if (until && d.day > until) return false;
    return true;
  });
}

function projectSessionToWindow(
  session: SessionUsage,
  since: string | null,
  until: string | null,
): SessionUsage | null {
  if (!since && !until) return session;
  const entries = Object.entries(session.dailyUsage ?? {});
  if (entries.length === 0) {
    // Legacy session without per-day buckets: fall back to updatedAt filtering.
    const sinceEpoch = since ? new Date(since + "T00:00:00Z").getTime() / 1000 : 0;
    const untilEpoch = until ? new Date(until + "T23:59:59Z").getTime() / 1000 : Infinity;
    return session.updatedAt >= sinceEpoch && session.updatedAt <= untilEpoch ? session : null;
  }

  let costUsd = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let totalTokens = 0;
  const models: Record<string, number> = {};
  const modelTokens: Record<string, number> = {};

  let trackedCost = 0;
  let trackedInput = 0;
  let trackedOutput = 0;
  let trackedCacheRead = 0;
  let trackedCacheWrite = 0;
  let trackedTotal = 0;
  const trackedModels: Record<string, number> = {};
  const trackedModelTokens: Record<string, number> = {};

  let matchedAnyDay = false;
  for (const [day, bucket] of entries) {
    trackedCost += bucket.costUsd;
    trackedInput += bucket.inputTokens;
    trackedOutput += bucket.outputTokens;
    trackedCacheRead += bucket.cacheReadTokens;
    trackedCacheWrite += bucket.cacheWriteTokens;
    trackedTotal += bucket.totalTokens;
    for (const [m, c] of Object.entries(bucket.models)) {
      trackedModels[m] = (trackedModels[m] ?? 0) + c;
    }
    for (const [m, t] of Object.entries(bucket.modelTokens)) {
      trackedModelTokens[m] = (trackedModelTokens[m] ?? 0) + t;
    }
    if ((since && day < since) || (until && day > until)) continue;
    matchedAnyDay = true;
    costUsd += bucket.costUsd;
    inputTokens += bucket.inputTokens;
    outputTokens += bucket.outputTokens;
    cacheReadTokens += bucket.cacheReadTokens;
    cacheWriteTokens += bucket.cacheWriteTokens;
    totalTokens += bucket.totalTokens;
    for (const [m, c] of Object.entries(bucket.models)) {
      models[m] = (models[m] ?? 0) + c;
    }
    for (const [m, t] of Object.entries(bucket.modelTokens)) {
      modelTokens[m] = (modelTokens[m] ?? 0) + t;
    }
  }

  // Attribute any pre-tracking legacy remainder (from before `by_day` existed)
  // to the session's creation day so wider windows (7d/30d) include it while
  // short windows (24h) only report the actual delta incurred in the window.
  const createdDay = new Date(session.createdAt * 1000).toISOString().slice(0, 10);
  const createdInWindow = (!since || createdDay >= since) && (!until || createdDay <= until);
  const legacyCost = Math.max(0, session.costUsd - trackedCost);
  const legacyTotal = Math.max(0, session.totalTokens - trackedTotal);
  if (createdInWindow && (legacyCost > 1e-6 || legacyTotal > 0)) {
    matchedAnyDay = true;
    costUsd += legacyCost;
    inputTokens += Math.max(0, session.inputTokens - trackedInput);
    outputTokens += Math.max(0, session.outputTokens - trackedOutput);
    cacheReadTokens += Math.max(0, session.cacheReadTokens - trackedCacheRead);
    cacheWriteTokens += Math.max(0, session.cacheWriteTokens - trackedCacheWrite);
    totalTokens += legacyTotal;
    for (const [m, c] of Object.entries(session.models)) {
      const rem = Math.max(0, c - (trackedModels[m] ?? 0));
      if (rem > 1e-6) models[m] = (models[m] ?? 0) + rem;
    }
    for (const [m, t] of Object.entries(session.modelTokens)) {
      const rem = Math.max(0, t - (trackedModelTokens[m] ?? 0));
      if (rem > 0) modelTokens[m] = (modelTokens[m] ?? 0) + rem;
    }
  }

  if (!matchedAnyDay) return null;
  return {
    ...session,
    costUsd,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    models,
    modelTokens,
  };
}

function filterSessions(
  sessions: SessionUsage[],
  since: string | null,
  until: string | null,
): SessionUsage[] {
  if (!since && !until) return sessions;
  const projected: SessionUsage[] = [];
  for (const s of sessions) {
    const p = projectSessionToWindow(s, since, until);
    if (p !== null) projected.push(p);
  }
  return projected;
}

export function UsagePage() {
  useDocumentTitle("Usage");
  const isGuest = useIsGuest();
  const [scope, setScope] = useState<UsageScope>("workspace");
  const effectiveScope: UsageScope = isGuest ? "mine" : scope;
  const [metric, setMetric] = useState<UsageMetric>("tokens");
  const [groupBy, setGroupBy] = useState<UsageGroupBy>("project");
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useUsageReport(effectiveScope);
  const providerCredits = useProviderCredits();
  const { trackClick } = useOmnigentAnalytics();

  const [rangeKey, setRangeKey] = useState<RangeKey>("30d");
  const [customStart, setCustomStart] = useState(() => daysAgoIso(30));
  const [customEnd, setCustomEnd] = useState(todayIso);

  const today = todayIso();
  const { since, until } = rangeToWindow(rangeKey, customStart, customEnd);

  const filteredCosts = useMemo(
    () => (data ? filterDailyCosts(data.dailyCosts, since, until) : []),
    [data, since, until],
  );

  const filteredSessions = useMemo(
    () => (data ? filterSessions(data.sessions, since, until) : []),
    [data, since, until],
  );

  const tableSessions = useMemo(() => {
    if (!selectedGroup) return filteredSessions;
    return filteredSessions.filter((s) => sessionGroupKeys(s, groupBy).includes(selectedGroup));
  }, [filteredSessions, groupBy, selectedGroup]);

  const totals = useMemo(() => {
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let totalTokens = 0;
    let sessionCost = 0;
    let estimatedCost = 0;
    for (const s of filteredSessions) {
      inputTokens += s.inputTokens;
      outputTokens += s.outputTokens;
      cacheReadTokens += s.cacheReadTokens;
      totalTokens += s.totalTokens;
      sessionCost += s.costUsd;
      if (s.costEstimated) estimatedCost += s.costUsd;
    }
    const fromDaily = filteredCosts.reduce((sum, d) => sum + d.costUsd, 0);
    // Daily rollups track actual per-day spend deltas, whereas `sessionCost`
    // sums lifetime cumulative costs of sessions touched in the window. Trust
    // `fromDaily` whenever available so multi-day sessions don't inflate short
    // ranges like 24h or single-day custom windows.
    const costUsd = fromDaily > 0 ? fromDaily : sessionCost;
    const cacheShare = totalTokens > 0 ? (cacheReadTokens / totalTokens) * 100 : 0;
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      totalTokens,
      costUsd,
      estimatedCost,
      cacheShare,
    };
  }, [filteredCosts, filteredSessions]);

  const groupLabel = USAGE_GROUP_OPTIONS.find((o) => o.key === groupBy)?.label ?? groupBy;

  return (
    <PageScroll>
      <div className="mx-auto w-full max-w-5xl px-4 py-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-lg font-semibold">Usage</h1>
            {!isGuest && (
              <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
                {(
                  [
                    ["workspace", "Workspace"],
                    ["mine", "My sessions"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setScope(key);
                      setSelectedGroup(null);
                    }}
                    className={cn(
                      "rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer",
                      scope === key
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
              {(
                [
                  ["tokens", "Tokens"],
                  ["cost", "Cost ($)"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMetric(key)}
                  className={cn(
                    "rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer",
                    metric === key
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1">
            {RANGE_PRESETS.map(({ key, label }) => (
              <button
                type="button"
                key={key}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                  rangeKey === key
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted/80",
                )}
                onClick={() => {
                  trackClick(`usage.range_${key}`, "button");
                  setRangeKey(key);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {rangeKey === "custom" && (
          <div className="mb-6 flex items-center gap-2 text-sm">
            <CalendarIcon className="h-4 w-4 text-muted-foreground" />
            <input
              type="date"
              value={customStart}
              max={customEnd < today ? customEnd : today}
              onChange={(e) => {
                const v = e.target.value;
                setCustomStart(v);
                if (v > customEnd) setCustomEnd(v);
              }}
              className="rounded-md border border-border bg-background px-2 py-1 text-sm"
            />
            <span className="text-muted-foreground">to</span>
            <input
              type="date"
              value={customEnd}
              min={customStart}
              max={today}
              onChange={(e) => {
                const v = e.target.value;
                setCustomEnd(v);
                if (v < customStart) setCustomStart(v);
              }}
              className="rounded-md border border-border bg-background px-2 py-1 text-sm"
            />
          </div>
        )}

        {providerCredits.data?.openrouter && (
          <OpenRouterCreditsCard
            credits={providerCredits.data.openrouter}
            isRefreshing={providerCredits.isRefreshing}
            onRefresh={() => void providerCredits.refresh()}
          />
        )}

        {isLoading && (
          <div className="flex h-64 items-center justify-center">
            <Loader2Icon className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}

        {isError && (
          <div className="flex h-64 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <TriangleAlertIcon className="h-5 w-5" />
            <p>Failed to load usage data</p>
            <button
              type="button"
              className="text-primary underline"
              onClick={() => {
                trackClick("usage.retry", "button");
                void refetch();
              }}
            >
              Retry
            </button>
          </div>
        )}

        {data && (
          <div className="flex flex-col gap-8">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div
                className="rounded-lg border border-border bg-card p-4"
                title={formatExactTokens(totals.totalTokens)}
              >
                <p className="text-xs text-muted-foreground">Total tokens</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {formatTokenCount(totals.totalTokens)}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {filteredSessions.length} session{filteredSessions.length !== 1 && "s"}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <p className="text-xs text-muted-foreground">Input / Output</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {formatTokenCount(totals.inputTokens + totals.outputTokens)}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {formatTokenCount(totals.inputTokens)} in · {formatTokenCount(totals.outputTokens)} out
                </p>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <p className="text-xs text-muted-foreground">Cache read</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {formatTokenCount(totals.cacheReadTokens)}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {totals.cacheShare.toFixed(1)}% of total tokens
                </p>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <p className="text-xs text-muted-foreground">Total cost</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {totals.estimatedCost > 0 && totals.estimatedCost >= totals.costUsd ? "~" : ""}
                  {formatSessionCostUsd(totals.costUsd)}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {totals.estimatedCost > 0
                    ? `incl. ~${formatSessionCostUsd(totals.estimatedCost)} est. (Gemini API)`
                    : "Reported + catalog rates"}
                </p>
              </div>
            </div>

            <UsageBreakdownCharts
              sessions={filteredSessions}
              groupBy={groupBy}
              onGroupByChange={(next) => {
                setGroupBy(next);
                setSelectedGroup(null);
              }}
              metric={metric}
              selectedGroup={selectedGroup}
              onSelectGroup={setSelectedGroup}
            />

            <section>
              <h2 className="mb-3 text-sm font-medium text-muted-foreground">
                {metric === "tokens" ? "Daily tokens" : "Daily cost"}
              </h2>
              <CostTimelineChart
                dailyCosts={filteredCosts}
                sessions={tableSessions}
                metric={metric}
                filteredByGroup={selectedGroup !== null}
              />
            </section>

            <section>
              <h2 className="mb-3 text-sm font-medium text-muted-foreground">Conversations</h2>
              <UsageSessionTable
                sessions={tableSessions}
                metric={metric}
                activeFilterLabel={selectedGroup ? `${groupLabel}: ${selectedGroup}` : null}
                onClearFilter={() => setSelectedGroup(null)}
              />
            </section>
          </div>
        )}
      </div>
    </PageScroll>
  );
}
