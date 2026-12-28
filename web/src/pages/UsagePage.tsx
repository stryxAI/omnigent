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
): { since: string | null; until: string | null; rollingHours: number | null } {
  switch (key) {
    case "24h":
      return { since: daysAgoIso(2), until: null, rollingHours: 24 };
    case "7d":
      return { since: daysAgoIso(7), until: null, rollingHours: null };
    case "30d":
      return { since: daysAgoIso(30), until: null, rollingHours: null };
    case "90d":
      return { since: daysAgoIso(90), until: null, rollingHours: null };
    case "all":
      return { since: null, until: null, rollingHours: null };
    case "custom":
      return { since: customStart || null, until: customEnd || null, rollingHours: null };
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

function filterSessions(
  sessions: SessionUsage[],
  since: string | null,
  until: string | null,
  rollingHours: number | null = null,
): SessionUsage[] {
  if (rollingHours !== null) {
    const sinceEpoch = Date.now() / 1000 - rollingHours * 3600;
    return sessions.filter((s) => s.updatedAt >= sinceEpoch);
  }
  if (!since && !until) return sessions;
  const sinceEpoch = since ? new Date(since + "T00:00:00Z").getTime() / 1000 : 0;
  const untilEpoch = until ? new Date(until + "T23:59:59Z").getTime() / 1000 : Infinity;
  return sessions.filter((s) => s.updatedAt >= sinceEpoch && s.updatedAt <= untilEpoch);
}

export function UsagePage() {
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
  const { since, until, rollingHours } = rangeToWindow(rangeKey, customStart, customEnd);

  const filteredCosts = useMemo(
    () => (data ? filterDailyCosts(data.dailyCosts, since, until) : []),
    [data, since, until],
  );

  const filteredSessions = useMemo(
    () => (data ? filterSessions(data.sessions, since, until, rollingHours) : []),
    [data, since, until, rollingHours],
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
    const fromDaily =
      rollingHours !== null
        ? (data?.costToday ?? 0)
        : filteredCosts.reduce((sum, d) => sum + d.costUsd, 0);
    const costUsd = fromDaily > 0 ? Math.max(fromDaily, sessionCost) : sessionCost;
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
  }, [data?.costToday, filteredCosts, filteredSessions, rollingHours]);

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
