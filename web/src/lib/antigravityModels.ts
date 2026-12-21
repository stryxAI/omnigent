import type { NativeModelOption } from "@/lib/types";

/** Curated Antigravity (agy) model families for the Stryx OS picker. */
export const ANTIGRAVITY_MODEL_OPTIONS: readonly NativeModelOption[] = [
  {
    id: "gemini-4-neon",
    model: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    isDefault: true,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-carbon",
    model: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    isDefault: false,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high"],
  },
];

const EFFORT_SUFFIX_RE = /^(gemini-4-(?:neon|carbon))-(low|medium|high|xhigh)$/i;

/** Split an agy combined model id (`gemini-4-neon-xhigh`) into family + effort. */
export function parseAntigravityModelId(raw: string | null | undefined): {
  family: string | null;
  effort: string | null;
} {
  const trimmed = raw?.trim();
  if (!trimmed) return { family: null, effort: null };
  const match = EFFORT_SUFFIX_RE.exec(trimmed);
  if (match) {
    return { family: match[1].toLowerCase(), effort: match[2].toLowerCase() };
  }
  const lower = trimmed.toLowerCase();
  if (lower === "gemini-4-neon" || lower === "gemini-4-carbon") {
    return { family: lower, effort: null };
  }
  return { family: trimmed, effort: null };
}

/** Supported effort rungs for an Antigravity family (or combined model id). */
export function antigravityEffortLevelsForModel(
  model: string | null | undefined,
): readonly string[] {
  const { family } = parseAntigravityModelId(model);
  const option =
    ANTIGRAVITY_MODEL_OPTIONS.find((item) => item.id === family) ??
    ANTIGRAVITY_MODEL_OPTIONS.find((item) => item.isDefault) ??
    ANTIGRAVITY_MODEL_OPTIONS[0];
  return option.supportedReasoningEfforts ?? ["low", "medium", "high"];
}

/**
 * Combine an Antigravity family + effort pick into the exact `--model` id
 * `agy` expects (e.g. `gemini-4-carbon-medium`, `gemini-4-neon-xhigh`).
 * Returns `null` when both are default/unset so `agy` keeps its default.
 */
export function resolveAntigravityLaunchModel(
  model: string | null | undefined,
  effort: string | null | undefined,
): string | null {
  const parsed = parseAntigravityModelId(model);
  const explicitEffort = effort?.trim().toLowerCase() || parsed.effort;
  if (!parsed.family && !explicitEffort) return null;

  const option =
    ANTIGRAVITY_MODEL_OPTIONS.find((item) => item.id === parsed.family) ??
    ANTIGRAVITY_MODEL_OPTIONS.find((item) => item.isDefault) ??
    ANTIGRAVITY_MODEL_OPTIONS[0];
  const allowed = option.supportedReasoningEfforts ?? ["low", "medium", "high"];
  const targetEffort =
    explicitEffort && allowed.includes(explicitEffort)
      ? explicitEffort
      : (option.defaultReasoningEffort ?? "high");
  return `${option.id}-${targetEffort}`;
}

/** Friendly display label for any Antigravity family or combined model id. */
export function formatAntigravityModelLabel(raw: string | null | undefined): string | null {
  const { family } = parseAntigravityModelId(raw);
  if (!family) return null;
  const option = ANTIGRAVITY_MODEL_OPTIONS.find((item) => item.id === family);
  return option?.displayName ?? null;
}
