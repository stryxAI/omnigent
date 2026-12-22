import { authenticatedFetch } from "./identity";

export type UsageScope = "workspace" | "mine";
export type UsageMetric = "tokens" | "cost";

// ── Wire types (snake_case from server) ─────────────────────────

interface DailyCostWire {
  day: string;
  cost_usd: number;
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

// ── App types (camelCase) ───────────────────────────────────────

export interface DailyCost {
  day: string;
  costUsd: number;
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
