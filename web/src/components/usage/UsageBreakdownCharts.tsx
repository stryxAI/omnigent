import { useMemo } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import type { Payload } from "recharts/types/component/DefaultTooltipContent";
import { formatSessionCostUsd } from "@/lib/formatCost";
import {
  formatExactTokens,
  formatTokenCount,
  type SessionUsage,
  type UsageMetric,
} from "@/lib/usageApi";
import { cn } from "@/lib/utils";

export type UsageGroupBy = "project" | "component" | "harness" | "model" | "owner";

export const USAGE_GROUP_OPTIONS: { key: UsageGroupBy; label: string }[] = [
  { key: "project", label: "Project" },
  { key: "component", label: "Component" },
  { key: "harness", label: "Harness" },
  { key: "model", label: "Model" },
  { key: "owner", label: "User" },
];

export interface UsageGroupRow {
  name: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  costUsd: number;
}

interface Props {
  sessions: SessionUsage[];
  groupBy?: UsageGroupBy;
  onGroupByChange?: (next: UsageGroupBy) => void;
  metric?: UsageMetric;
  selectedGroup?: string | null;
  onSelectGroup?: (groupName: string | null) => void;
  animate?: boolean;
}

export function sessionGroupKeys(session: SessionUsage, groupBy: UsageGroupBy): string[] {
  switch (groupBy) {
    case "project":
      return [session.projectName ?? "No project"];
    case "component":
      return [session.component ?? "Ungrouped"];
    case "harness":
      return [session.harness ?? "Unknown"];
    case "owner":
      return [session.owner ?? "Unknown"];
    case "model": {
      const tokenModels = Object.keys(session.modelTokens);
      if (tokenModels.length > 0) return tokenModels;
      const costModels = Object.keys(session.models);
      if (costModels.length > 0) return costModels;
      return [session.llmModel ?? "Unknown"];
    }
  }
}

function aggregateGroups(
  sessions: SessionUsage[],
  groupBy: UsageGroupBy,
  metric: UsageMetric,
): UsageGroupRow[] {
  const map = new Map<string, UsageGroupRow>();
  const ensure = (name: string) => {
    let row = map.get(name);
    if (!row) {
      row = {
        name,
        sessions: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      };
      map.set(name, row);
    }
    return row;
  };

  for (const s of sessions) {
    if (groupBy === "model") {
      const modelKeys = Array.from(
        new Set([...Object.keys(s.modelTokens), ...Object.keys(s.models)]),
      );
      if (modelKeys.length === 0) {
        const row = ensure(s.llmModel ?? "Unknown");
        row.sessions += 1;
        row.inputTokens += s.inputTokens;
        row.outputTokens += s.outputTokens;
        row.cacheReadTokens += s.cacheReadTokens;
        row.totalTokens += s.totalTokens;
        row.costUsd += s.costUsd;
      } else {
        for (const m of modelKeys) {
          const row = ensure(m);
          row.sessions += 1;
          row.totalTokens += s.modelTokens[m] ?? 0;
          row.costUsd += s.models[m] ?? 0;
          if (modelKeys.length === 1) {
            row.inputTokens += s.inputTokens;
            row.outputTokens += s.outputTokens;
            row.cacheReadTokens += s.cacheReadTokens;
          }
        }
      }
      continue;
    }

    const key = sessionGroupKeys(s, groupBy)[0];
    const row = ensure(key);
    row.sessions += 1;
    row.inputTokens += s.inputTokens;
    row.outputTokens += s.outputTokens;
    row.cacheReadTokens += s.cacheReadTokens;
    row.totalTokens += s.totalTokens;
    row.costUsd += s.costUsd;
  }

  return Array.from(map.values()).sort((a, b) =>
    metric === "tokens"
      ? b.totalTokens - a.totalTokens || b.costUsd - a.costUsd || b.sessions - a.sessions
      : b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || b.sessions - a.sessions,
  );
}

function BreakdownTooltip({
  active,
  payload,
  label,
  metric,
}: {
  active?: boolean;
  payload?: readonly Payload<number, string>[];
  label?: string;
  metric: UsageMetric;
}) {
  if (!active || !payload?.length) return null;
  const v = payload[0].value ?? 0;
  return (
    <div className="rounded-md border border-border bg-popover px-3 py-1.5 text-sm shadow-md">
      <p className="truncate text-muted-foreground">{label}</p>
      <p className="font-medium tabular-nums">
        {metric === "tokens" ? `${formatTokenCount(v)} tokens` : formatSessionCostUsd(v)}
      </p>
    </div>
  );
}

export function UsageBreakdownCharts({
  sessions,
  groupBy = "project",
  onGroupByChange,
  metric = "tokens",
  selectedGroup = null,
  onSelectGroup,
  animate = true,
}: Props) {
  const rows = useMemo(
    () => aggregateGroups(sessions, groupBy, metric),
    [sessions, groupBy, metric],
  );

  const grandTotal = useMemo(
    () => rows.reduce((sum, r) => sum + (metric === "tokens" ? r.totalTokens : r.costUsd), 0),
    [rows, metric],
  );

  const chartData = useMemo(
    () =>
      rows
        .slice(0, 12)
        .map((r) => ({ name: r.name, value: metric === "tokens" ? r.totalTokens : r.costUsd }))
        .filter((d) => d.value > 0),
    [rows, metric],
  );

  const chartHeight = Math.max(160, chartData.length * 34 + 36);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-muted-foreground">
          {metric === "tokens" ? "Tokens by" : "Cost by"}
        </h2>
        {onGroupByChange && (
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-0.5">
            {USAGE_GROUP_OPTIONS.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => onGroupByChange(key)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                  groupBy === key
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="flex h-36 items-center justify-center rounded-lg border border-border bg-card text-sm text-muted-foreground">
          No data
        </div>
      ) : (
        <div className="space-y-4">
          {chartData.length > 0 && (
            <div className="rounded-lg border border-border bg-card p-3" style={{ height: chartHeight }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} layout="vertical" margin={{ top: 4, right: 12, bottom: 0, left: 0 }}>
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v: number) =>
                      metric === "tokens" ? formatTokenCount(v) : `$${v}`
                    }
                    className="fill-muted-foreground"
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    tick={{ fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    width={150}
                    className="fill-muted-foreground"
                  />
                  <Tooltip
                    content={<BreakdownTooltip metric={metric} />}
                    cursor={{ fill: "var(--accent)", opacity: 0.3 }}
                  />
                  <Bar
                    dataKey="value"
                    fill="var(--primary)"
                    radius={[0, 3, 3, 0]}
                    isAnimationActive={animate}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}

          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-xs text-muted-foreground">
                  <th className="px-3 py-2 text-left font-medium">
                    {USAGE_GROUP_OPTIONS.find((o) => o.key === groupBy)?.label}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">Sessions</th>
                  <th className="px-3 py-2 text-right font-medium">Input</th>
                  <th className="px-3 py-2 text-right font-medium">Output</th>
                  <th className="px-3 py-2 text-right font-medium">Cache read</th>
                  <th className="px-3 py-2 text-right font-medium">Total tokens</th>
                  <th className="px-3 py-2 text-right font-medium">Cost</th>
                  <th className="px-3 py-2 text-right font-medium">Share</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const val = metric === "tokens" ? r.totalTokens : r.costUsd;
                  const pct = grandTotal > 0 ? (val / grandTotal) * 100 : 0;
                  const isSelected = selectedGroup === r.name;
                  return (
                    <tr
                      key={r.name}
                      onClick={() =>
                        onSelectGroup?.(isSelected ? null : r.name)
                      }
                      className={cn(
                        "border-b border-border last:border-b-0 transition-colors",
                        onSelectGroup && "cursor-pointer hover:bg-muted/40",
                        isSelected && "bg-primary/10",
                      )}
                    >
                      <td className="max-w-[220px] truncate px-3 py-2 font-medium text-foreground">
                        {r.name}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {r.sessions}
                      </td>
                      <td
                        className="px-3 py-2 text-right tabular-nums text-muted-foreground"
                        title={formatExactTokens(r.inputTokens)}
                      >
                        {formatTokenCount(r.inputTokens)}
                      </td>
                      <td
                        className="px-3 py-2 text-right tabular-nums text-muted-foreground"
                        title={formatExactTokens(r.outputTokens)}
                      >
                        {formatTokenCount(r.outputTokens)}
                      </td>
                      <td
                        className="px-3 py-2 text-right tabular-nums text-muted-foreground"
                        title={formatExactTokens(r.cacheReadTokens)}
                      >
                        {formatTokenCount(r.cacheReadTokens)}
                      </td>
                      <td
                        className="px-3 py-2 text-right font-medium tabular-nums"
                        title={formatExactTokens(r.totalTokens)}
                      >
                        {formatTokenCount(r.totalTokens)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {r.costUsd > 0 ? formatSessionCostUsd(r.costUsd) : "—"}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {pct >= 0.1 ? `${pct.toFixed(1)}%` : pct > 0 ? "<0.1%" : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
