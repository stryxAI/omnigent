import { ExternalLinkIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import type { OpenRouterCredits } from "@/lib/usageApi";
import { cn } from "@/lib/utils";

const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatUsd(value: number): string {
  return usdFormatter.format(Number.isFinite(value) ? value : 0);
}

interface OpenRouterCreditsCardProps {
  credits: OpenRouterCredits;
  isRefreshing: boolean;
  onRefresh: () => void;
}

export function OpenRouterCreditsCard({
  credits,
  isRefreshing,
  onRefresh,
}: OpenRouterCreditsCardProps) {
  if (!credits.available) {
    return (
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <TriangleAlertIcon className="h-3.5 w-3.5 text-amber-500" />
          <span>
            OpenRouter credits unavailable{credits.error ? ` (${credits.error})` : ""}
          </span>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground hover:bg-muted/60 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCwIcon className={cn("h-3 w-3", isRefreshing && "animate-spin")} />
          Retry
        </button>
      </div>
    );
  }

  const remainingPct =
    credits.totalCredits > 0
      ? Math.max(0, Math.min(100, (credits.remainingCredits / credits.totalCredits) * 100))
      : 0;

  const isCritical =
    credits.remainingCredits < 100 || (credits.totalCredits > 0 && remainingPct < 5);
  const isLow =
    !isCritical &&
    (credits.remainingCredits < 300 || (credits.totalCredits > 0 && remainingPct < 15));

  const statusDotClass = isCritical
    ? "bg-red-500"
    : isLow
      ? "bg-amber-500"
      : "bg-emerald-500";
  const amountClass = isCritical
    ? "text-red-500 dark:text-red-400"
    : isLow
      ? "text-amber-600 dark:text-amber-400"
      : "text-foreground";
  const barClass = isCritical
    ? "bg-red-500"
    : isLow
      ? "bg-amber-500"
      : "bg-emerald-500";
  const borderClass = isCritical
    ? "border-red-500/40"
    : isLow
      ? "border-amber-500/40"
      : "border-border";

  return (
    <div className={cn("mb-6 rounded-lg border bg-card px-4 py-3.5", borderClass)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <div className="flex items-center gap-2">
            <span className={cn("h-2 w-2 rounded-full shrink-0", statusDotClass)} />
            <span className="text-xs font-medium text-muted-foreground">
              OpenRouter credits
            </span>
            {isCritical && (
              <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-500 dark:text-red-400">
                Top up soon
              </span>
            )}
            {isLow && (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                Low balance
              </span>
            )}
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className={cn("text-xl font-semibold", amountClass)}>
              {formatUsd(credits.remainingCredits)}
            </span>
            <span className="text-xs text-muted-foreground">
              remaining of {formatUsd(credits.totalCredits)} ({remainingPct.toFixed(0)}%)
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
            <span>Used: {formatUsd(credits.totalUsage)}</span>
            {credits.keyUsageDaily !== null && (
              <span>Key today: {formatUsd(credits.keyUsageDaily)}</span>
            )}
            {credits.keyUsageWeekly !== null && (
              <span>7d: {formatUsd(credits.keyUsageWeekly)}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <a
              href="https://openrouter.ai/settings/credits"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
            >
              Top up
              <ExternalLinkIcon className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              title="Refresh OpenRouter credits"
              aria-label="Refresh OpenRouter credits"
              className="inline-flex items-center justify-center rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-50 cursor-pointer"
            >
              <RefreshCwIcon className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")} />
            </button>
          </div>
        </div>
      </div>

      {credits.totalCredits > 0 && (
        <div
          className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-muted"
          title={`${remainingPct.toFixed(1)}% remaining`}
        >
          <div
            className={cn("h-full rounded-full transition-all duration-300", barClass)}
            style={{ width: `${Math.max(remainingPct, remainingPct > 0 ? 1 : 0)}%` }}
          />
        </div>
      )}
    </div>
  );
}
