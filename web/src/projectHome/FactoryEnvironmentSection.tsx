import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ClipboardEvent, type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useProjectConfig, useUpdateProjectConfig } from "@/hooks/useConversations";
import { copyText } from "@/lib/clipboard";
import type { ProjectConfig } from "@/lib/projectsApi";

interface EnvRow {
  id: number;
  key: string;
  value: string;
  revealed: boolean;
}

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_ENV_KEYS = new Set(["HOME", "PATH", "POD_IP"]);

function normalizeStoredEnv(stored: ProjectConfig | undefined): Record<string, string> {
  const raw = stored?.env_vars;
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === "string" && typeof v === "string") out[k] = v;
  }
  return out;
}

function parseDotEnvBlock(text: string): { key: string; value: string }[] {
  const parsed: { key: string; value: string }[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key) parsed.push({ key, value });
  }
  return parsed;
}

export function FactoryEnvironmentSection({
  projectId,
  projectName,
  canManage,
  enabled,
}: {
  projectId: string;
  projectName: string;
  canManage: boolean;
  enabled: boolean;
}) {
  const configQuery = useProjectConfig(enabled && canManage ? projectId : null);
  const updateConfig = useUpdateProjectConfig();
  const nextIdRef = useRef(1);
  const [rows, setRows] = useState<EnvRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [seededAt, setSeededAt] = useState<number>(0);

  const storedEnv = useMemo(() => normalizeStoredEnv(configQuery.data), [configQuery.data]);

  const seedFromStored = (envMap: Record<string, string>) => {
    setRows(
      Object.entries(envMap)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => ({
          id: nextIdRef.current++,
          key,
          value,
          revealed: false,
        })),
    );
    setError(null);
  };

  useEffect(() => {
    if (!enabled || !canManage || configQuery.data === undefined) return;
    if (configQuery.dataUpdatedAt === seededAt) return;
    seedFromStored(normalizeStoredEnv(configQuery.data));
    setSeededAt(configQuery.dataUpdatedAt);
  }, [enabled, canManage, configQuery.data, configQuery.dataUpdatedAt, seededAt]);

  useEffect(() => {
    if (copiedId === null) return;
    const timer = window.setTimeout(() => setCopiedId(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const isDirty = useMemo(() => {
    const currentEntries = rows
      .filter((r) => r.key.trim() !== "" || r.value !== "")
      .map((r) => [r.key.trim(), r.value] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    const storedEntries = Object.entries(storedEnv).sort(([a], [b]) => a.localeCompare(b));
    if (currentEntries.length !== storedEntries.length) return true;
    return currentEntries.some(
      ([k, v], i) => k !== storedEntries[i]?.[0] || v !== storedEntries[i]?.[1],
    );
  }, [rows, storedEnv]);

  if (!canManage) {
    return (
      <p className="text-muted-foreground">
        Only the project owner and managers can view or edit environment variables for{" "}
        <span className="font-medium text-foreground">{projectName}</span>.
      </p>
    );
  }

  if (configQuery.isPending) {
    return (
      <div className="flex items-center gap-2 py-4 text-muted-foreground">
        <Spinner className="size-4" aria-label="Loading environment variables" />
        Loading environment variables…
      </div>
    );
  }

  if (configQuery.isError && configQuery.data === undefined) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-destructive">Couldn’t load environment variables for this project.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void configQuery.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const handleKeyPaste = (rowId: number, event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (!text.includes("=")) return;
    const parsed = parseDotEnvBlock(text);
    if (parsed.length === 0) return;
    event.preventDefault();
    setError(null);
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.id === rowId);
      if (idx === -1) return prev;
      const [first, ...rest] = parsed;
      const updated = prev.map((r) =>
        r.id === rowId ? { ...r, key: first.key, value: first.value } : r,
      );
      if (rest.length === 0) return updated;
      const inserted: EnvRow[] = rest.map((entry) => ({
        id: nextIdRef.current++,
        key: entry.key,
        value: entry.value,
        revealed: false,
      }));
      return [...updated.slice(0, idx + 1), ...inserted, ...updated.slice(idx + 1)];
    });
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsedEnv: Record<string, string> = {};
    for (const row of rows) {
      const key = row.key.trim();
      const value = row.value;
      if (!key && !value) continue;
      if (!key) {
        setError("Every environment variable needs a name.");
        return;
      }
      if (!ENV_KEY_RE.test(key)) {
        setError(`Invalid variable name “${key}” (use letters, digits, and underscores).`);
        return;
      }
      if (RESERVED_ENV_KEYS.has(key) || key.startsWith("OMNIGENT_")) {
        setError(`“${key}” is reserved by Stryx OS.`);
        return;
      }
      if (Object.prototype.hasOwnProperty.call(parsedEnv, key)) {
        setError(`Duplicate variable name “${key}”.`);
        return;
      }
      parsedEnv[key] = value;
    }
    setError(null);
    const nextConfig: ProjectConfig = { ...(configQuery.data ?? {}) };
    if (Object.keys(parsedEnv).length > 0) nextConfig.env_vars = parsedEnv;
    else delete nextConfig.env_vars;
    updateConfig.mutate(
      { id: projectId, name: projectName, config: nextConfig },
      {
        onSuccess: () => {
          toast.success("Environment variables saved");
        },
      },
    );
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" data-testid="project-environment-form">
      <p className="text-muted-foreground">
        Variables injected into every new or restarted sandbox pod in{" "}
        <span className="font-medium text-foreground">{projectName}</span>. Values are stored
        encrypted and mounted via per-pod Kubernetes Secrets. You can paste one or more{" "}
        <code className="rounded bg-muted px-1 py-0.5 text-xs">KEY=VALUE</code> lines into a name
        field.
      </p>

      {rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/70 px-4 py-6 text-center text-muted-foreground">
          No environment variables configured for this project yet.
        </div>
      ) : (
        <div className="space-y-2">
          <div className="hidden grid-cols-[minmax(12rem,1fr)_minmax(14rem,1.4fr)_auto] gap-2 px-1 text-xs font-medium text-muted-foreground sm:grid">
            <span>Name</span>
            <span>Value</span>
            <span className="w-[4.5rem]" />
          </div>
          {rows.map((row) => (
            <div
              key={row.id}
              className="grid grid-cols-1 gap-2 rounded-lg border border-border/50 bg-muted/20 p-2 sm:grid-cols-[minmax(12rem,1fr)_minmax(14rem,1.4fr)_auto] sm:items-center sm:border-0 sm:bg-transparent sm:p-0"
            >
              <Input
                aria-label="Variable name"
                placeholder="VARIABLE_NAME"
                autoComplete="off"
                spellCheck={false}
                className="h-9 font-mono text-xs"
                value={row.key}
                disabled={updateConfig.isPending}
                onPaste={(e) => handleKeyPaste(row.id, e)}
                onChange={(e) => {
                  setError(null);
                  const val = e.target.value;
                  setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, key: val } : r)));
                }}
              />
              <div className="relative min-w-0">
                <Input
                  aria-label="Variable value"
                  type={row.revealed ? "text" : "password"}
                  placeholder="value"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-9 pr-9 font-mono text-xs"
                  value={row.value}
                  disabled={updateConfig.isPending}
                  onChange={(e) => {
                    setError(null);
                    const val = e.target.value;
                    setRows((prev) =>
                      prev.map((r) => (r.id === row.id ? { ...r, value: val } : r)),
                    );
                  }}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={row.revealed ? "Hide value" : "Show value"}
                  disabled={updateConfig.isPending}
                  onClick={() =>
                    setRows((prev) =>
                      prev.map((r) => (r.id === row.id ? { ...r, revealed: !r.revealed } : r)),
                    )
                  }
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {row.revealed ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                </button>
              </div>
              <div className="flex items-center justify-end gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Copy value"
                  title="Copy value"
                  disabled={updateConfig.isPending || row.value === ""}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    void copyText(row.value).then(
                      () => setCopiedId(row.id),
                      () => toast.error("Couldn’t copy value"),
                    );
                  }}
                >
                  {copiedId === row.id ? (
                    <CheckIcon className="size-3.5 text-success" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove variable"
                  title="Remove variable"
                  disabled={updateConfig.isPending}
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => {
                    setError(null);
                    setRows((prev) => prev.filter((r) => r.id !== row.id));
                  }}
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {(error || updateConfig.isError) && (
        <p role="alert" className="text-destructive text-sm">
          {error ?? (updateConfig.error as Error).message}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={updateConfig.isPending}
          data-testid="project-env-add"
          onClick={() => {
            setError(null);
            setRows((prev) => [
              ...prev,
              { id: nextIdRef.current++, key: "", value: "", revealed: false },
            ]);
          }}
        >
          <PlusIcon className="size-3.5" />
          Add variable
        </Button>

        <div className="flex items-center gap-2">
          {isDirty && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={updateConfig.isPending}
              onClick={() => seedFromStored(storedEnv)}
            >
              Reset
            </Button>
          )}
          <Button
            type="submit"
            size="sm"
            loading={updateConfig.isPending}
            disabled={!isDirty || updateConfig.isPending}
            data-testid="project-env-save"
          >
            Save variables
          </Button>
        </div>
      </div>
    </form>
  );
}
