import { authenticatedFetch } from "./identity";

export type UsageScope = "workspace" | "mine";
export type UsageMetric = "tokens" | "cost";

// ── Wire types (snake_case from server) ─────────────────────────

interface DailyCostWire {
  day: string;
  cost_usd: number;
}

interface SessionDayUsageWire {
  cost_usd?: number;
  models?: Record<string, number>;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  total_tokens?: number;
  model_tokens?: Record<string, number>;
}

interface SessionUsageWire {
  id: string;
  created_at: number;
  updated_at: number;
  title: string | null;
  cost_usd: number;
  cost_estimated?: boolean;
  models: Record<string, number>;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  total_tokens?: number;
  model_tokens?: Record<string, number>;
  daily_usage?: Record<string, SessionDayUsageWire>;
  project_id?: string | null;
  project_name?: string | null;
  component?: string | null;
  owner?: string | null;
  accessible?: boolean;
  harness: string | null;
  other_harnesses: string[] | null;
  llm_model: string | null;
  agent_name: string | null;
}

interface UsageReportWire {
  cost_today: number;
  cost_last_7d: number;
  cost_last_30d: number;
  total_cost_usd: number;
  daily_costs: DailyCostWire[];
  sessions: SessionUsageWire[];
}

interface OpenRouterCreditsWire {
  available: boolean;
  error?: string | null;
  total_credits: number;
  total_usage: number;
  remaining_credits: number;
  key_usage_daily?: number | null;
  key_usage_weekly?: number | null;
  key_usage_monthly?: number | null;
  key_limit?: number | null;
  key_limit_remaining?: number | null;
  is_free_tier?: boolean;
  fetched_at: number;
}

interface ProviderCreditsWire {
  openrouter?: OpenRouterCreditsWire | null;
}

// ── App types (camelCase) ───────────────────────────────────────

export interface DailyCost {
  day: string;
  costUsd: number;
}

export interface SessionDayUsage {
  costUsd: number;
  models: Record<string, number>;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  modelTokens: Record<string, number>;
}

export interface SessionUsage {
  id: string;
  createdAt: number;
  updatedAt: number;
  title: string | null;
  costUsd: number;
  costEstimated: boolean;
  models: Record<string, number>;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  modelTokens: Record<string, number>;
  dailyUsage?: Record<string, SessionDayUsage>;
  projectId: string | null;
  projectName: string | null;
  component: string | null;
  owner: string | null;
  accessible: boolean;
  harness: string | null;
  otherHarnesses: string[] | null;
  llmModel: string | null;
  agentName: string | null;
}

export interface UsageReport {
  costToday: number;
  costLast7d: number;
  costLast30d: number;
  totalCostUsd: number;
  dailyCosts: DailyCost[];
  sessions: SessionUsage[];
}

export interface OpenRouterCredits {
  available: boolean;
  error: string | null;
  totalCredits: number;
  totalUsage: number;
  remainingCredits: number;
  keyUsageDaily: number | null;
  keyUsageWeekly: number | null;
  keyUsageMonthly: number | null;
  keyLimit: number | null;
  keyLimitRemaining: number | null;
  isFreeTier: boolean;
  fetchedAt: number;
}

export interface ProviderCredits {
  openrouter: OpenRouterCredits | null;
}

// ── Formatting helpers ──────────────────────────────────────────

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 100_000_000 ? 1 : 2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 100_000 ? 0 : 1)}k`;
  return Math.round(tokens).toLocaleString();
}

export function formatExactTokens(tokens: number): string {
  return Math.round(tokens || 0).toLocaleString();
}

// ── Fetch ───────────────────────────────────────────────────────

export async function fetchUsageReport(scope: UsageScope = "workspace"): Promise<UsageReport> {
  const res = await authenticatedFetch(`/v1/usage?scope=${encodeURIComponent(scope)}`);
  if (!res.ok) throw new Error(`Usage fetch failed: ${res.status}`);
  const wire: UsageReportWire = await res.json();
  return {
    costToday: wire.cost_today,
    costLast7d: wire.cost_last_7d,
    costLast30d: wire.cost_last_30d,
    totalCostUsd: wire.total_cost_usd,
    dailyCosts: (wire.daily_costs ?? []).map((d) => ({ day: d.day, costUsd: d.cost_usd })),
    sessions: (wire.sessions ?? []).map((s) => ({
      id: s.id,
      createdAt: s.created_at,
      updatedAt: s.updated_at,
      title: s.title,
      costUsd: s.cost_usd ?? 0,
      costEstimated: s.cost_estimated === true,
      models: s.models ?? {},
      inputTokens: s.input_tokens ?? 0,
      outputTokens: s.output_tokens ?? 0,
      cacheReadTokens: s.cache_read_tokens ?? 0,
      cacheWriteTokens: s.cache_write_tokens ?? 0,
      totalTokens: s.total_tokens ?? 0,
      modelTokens: s.model_tokens ?? {},
      dailyUsage: s.daily_usage
        ? Object.fromEntries(
            Object.entries(s.daily_usage).map(([day, d]) => [
              day,
              {
                costUsd: d.cost_usd ?? 0,
                models: d.models ?? {},
                inputTokens: d.input_tokens ?? 0,
                outputTokens: d.output_tokens ?? 0,
                cacheReadTokens: d.cache_read_tokens ?? 0,
                cacheWriteTokens: d.cache_write_tokens ?? 0,
                totalTokens: d.total_tokens ?? 0,
                modelTokens: d.model_tokens ?? {},
              },
            ]),
          )
        : undefined,
      projectId: s.project_id ?? null,
      projectName: s.project_name ?? null,
      component: s.component ?? null,
      owner: s.owner ?? null,
      accessible: s.accessible !== false,
      harness: s.harness ?? null,
      otherHarnesses: s.other_harnesses ?? null,
      llmModel: s.llm_model ?? null,
      agentName: s.agent_name ?? null,
    })),
  };
}

export async function fetchProviderCredits(refresh = false): Promise<ProviderCredits> {
  const qs = refresh ? "?refresh=true" : "";
  const res = await authenticatedFetch(`/v1/usage/credits${qs}`);
  if (!res.ok) throw new Error(`Provider credits fetch failed: ${res.status}`);
  const wire: ProviderCreditsWire = await res.json();
  const or = wire.openrouter;
  return {
    openrouter: or
      ? {
          available: or.available,
          error: or.error ?? null,
          totalCredits: or.total_credits ?? 0,
          totalUsage: or.total_usage ?? 0,
          remainingCredits: or.remaining_credits ?? 0,
          keyUsageDaily: or.key_usage_daily ?? null,
          keyUsageWeekly: or.key_usage_weekly ?? null,
          keyUsageMonthly: or.key_usage_monthly ?? null,
          keyLimit: or.key_limit ?? null,
          keyLimitRemaining: or.key_limit_remaining ?? null,
          isFreeTier: or.is_free_tier === true,
          fetchedAt: or.fetched_at ?? 0,
        }
      : null,
  };
}
