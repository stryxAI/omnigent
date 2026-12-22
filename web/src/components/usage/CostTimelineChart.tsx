import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import type { Payload } from "recharts/types/component/DefaultTooltipContent";
import {
  formatTokenCount,
  type DailyCost,
  type SessionUsage,
  type UsageMetric,
} from "@/lib/usageApi";
import { formatSessionCostUsd } from "@/lib/formatCost";

interface Props {
  dailyCosts: DailyCost[];
  sessions?: SessionUsage[];
  metric?: UsageMetric;
  filteredByGroup?: boolean;
  now?: Date;
  animate?: boolean;
}

function buildDailySeries(
  points: { day: string; value: number }[],
  now: Date,
): { label: string; value: number }[] {
  if (points.length === 0) return [];
  const sorted = [...points].sort((a, b) => a.day.localeCompare(b.day));
  const map = new Map<string, number>();
  for (const p of sorted) {
    map.set(p.day, (map.get(p.day) ?? 0) + p.value);
  }
  const start = new Date(sorted[0].day + "T00:00:00Z");
  const end = new Date(sorted[sorted.length - 1].day + "T00:00:00Z");
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const last = end > today ? end : today;
  const result: { label: string; value: number }[] = [];
  const lastTs = last.getTime();
  for (
    let cursor = new Date(start);
    cursor.getTime() <= lastTs;
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  ) {
    const iso = cursor.toISOString().slice(0, 10);
    const label = `${cursor.toLocaleString(undefined, { month: "short", timeZone: "UTC" })} ${cursor.getUTCDate()}`;
    result.push({ label, value: map.get(iso) ?? 0 });
  }
  return result;
}

function CustomTooltip({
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
      <p className="text-muted-foreground">{label}</p>
      <p className="font-medium tabular-nums">
        {metric === "tokens" ? `${formatTokenCount(v)} tokens` : formatSessionCostUsd(v)}
      </p>
    </div>
  );
}

export function CostTimelineChart({
  dailyCosts,
  sessions = [],
  metric = "cost",
  filteredByGroup = false,
  now,
  animate = true,
}: Props) {
  const rawPoints =
    metric === "tokens"
      ? sessions
          .filter((s) => s.totalTokens > 0)
          .map((s) => ({
            day: new Date(s.updatedAt * 1000).toISOString().slice(0, 10),
            value: s.totalTokens,
          }))
      : !filteredByGroup && dailyCosts.length > 0
        ? dailyCosts.map((d) => ({ day: d.day, value: d.costUsd }))
        : sessions
            .filter((s) => s.costUsd > 0)
            .map((s) => ({
              day: new Date(s.updatedAt * 1000).toISOString().slice(0, 10),
              value: s.costUsd,
            }));

  const data = buildDailySeries(rawPoints, now ?? new Date());
  if (data.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-card text-sm text-muted-foreground">
        {metric === "tokens" ? "No token data in this range" : "No cost data yet"}
      </div>
    );
  }
  return (
    <div className="h-60 rounded-lg border border-border bg-card p-3">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
            className="fill-muted-foreground"
          />
          <YAxis
            tick={{ fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: number) =>
              metric === "tokens" ? formatTokenCount(v) : `$${v}`
            }
            width={54}
            className="fill-muted-foreground"
          />
          <Tooltip
            content={<CustomTooltip metric={metric} />}
            cursor={{ fill: "var(--accent)", opacity: 0.3 }}
          />
          <Bar
            dataKey="value"
            fill="var(--primary)"
            radius={[3, 3, 0, 0]}
            isAnimationActive={animate}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
