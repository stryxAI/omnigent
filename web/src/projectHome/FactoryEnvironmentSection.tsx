import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ClipboardEvent, type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useProjectConfig, useUpdateProjectConfig } from "@/hooks/useConversations";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import { copyText } from "@/lib/clipboard";
import type { ProjectConfig } from "@/lib/projectsApi";

const DEFAULT_ENV = "__default__";

function normalizeStoredPlugins(stored: ProjectConfig | undefined): string[] {
  const raw = stored?.plugins;
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  );
}

function parsePluginsText(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  );
}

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
  const info = useServerInfo();
  const sandboxEnvironments = info === "loading" ? [] : (info.sandbox_environments ?? []);
  const configQuery = useProjectConfig(enabled && canManage ? projectId : null);
  const updateConfig = useUpdateProjectConfig();
  const nextIdRef = useRef(1);
  const [rows, setRows] = useState<EnvRow[]>([]);
  const [sandboxEnvironment, setSandboxEnvironment] = useState<string>(DEFAULT_ENV);
  const [pluginsText, setPluginsText] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [seededAt, setSeededAt] = useState<number>(0);

  const storedEnv = useMemo(() => normalizeStoredEnv(configQuery.data), [configQuery.data]);
  const storedSandboxEnv = useMemo(() => {
    const raw = configQuery.data?.sandbox_environment;
    return typeof raw === "string" && raw.trim() && raw.trim() !== "base"
      ? raw.trim()
      : DEFAULT_ENV;
  }, [configQuery.data]);
  const storedPlugins = useMemo(
    () => normalizeStoredPlugins(configQuery.data),
    [configQuery.data],
  );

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

  const seedRuntimeFromStored = (envId: string, plugins: string[]) => {
    setSandboxEnvironment(envId);
    setPluginsText(plugins.join("\n"));
  };

  useEffect(() => {
    if (!enabled || !canManage || configQuery.data === undefined) return;
    if (configQuery.dataUpdatedAt === seededAt) return;
    seedFromStored(normalizeStoredEnv(configQuery.data));
    const rawEnv = configQuery.data.sandbox_environment;
    seedRuntimeFromStored(
      typeof rawEnv === "string" && rawEnv.trim() && rawEnv.trim() !== "base"
        ? rawEnv.trim()
        : DEFAULT_ENV,
      normalizeStoredPlugins(configQuery.data),
    );
    setSeededAt(configQuery.dataUpdatedAt);
  }, [enabled, canManage, configQuery.data, configQuery.dataUpdatedAt, seededAt]);

  useEffect(() => {
    if (copiedId === null) return;
    const timer = window.setTimeout(() => setCopiedId(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const isRuntimeDirty = useMemo(() => {
    if (sandboxEnvironment !== storedSandboxEnv) return true;
    const current = parsePluginsText(pluginsText);
    if (current.length !== storedPlugins.length) return true;
    return current.some((url, i) => url !== storedPlugins[i]);
  }, [sandboxEnvironment, storedSandboxEnv, pluginsText, storedPlugins]);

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

  const handleRuntimeSubmit = (event: FormEvent) => {
    event.preventDefault();
    const nextConfig: ProjectConfig = { ...(configQuery.data ?? {}) };
    if (sandboxEnvironment !== DEFAULT_ENV) nextConfig.sandbox_environment = sandboxEnvironment;
    else delete nextConfig.sandbox_environment;

    const parsedPlugins = parsePluginsText(pluginsText);
    if (parsedPlugins.length > 0) nextConfig.plugins = parsedPlugins;
    else delete nextConfig.plugins;

    updateConfig.mutate(
      { id: projectId, name: projectName, config: nextConfig },
      {
        onSuccess: () => {
          toast.success("Container environment & plugins saved");
        },
      },
    );
  };

  const selectedEnvOption = sandboxEnvironments.find(
    (e) => e.id === (sandboxEnvironment === DEFAULT_ENV ? "base" : sandboxEnvironment),
  );
  const includedEnvPlugins = selectedEnvOption?.default_plugins ?? [];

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
    <div className="space-y-6">
      <form
        onSubmit={handleRuntimeSubmit}
        className="space-y-4"
        data-testid="project-runtime-environment-form"
      >
        <div className="space-y-1">
          <h4 className="font-medium">Sandbox container &amp; plugins</h4>
          <p className="text-muted-foreground">
            Container image, compute profile, and Antigravity plugins applied to every new sandbox
            pod in <span className="font-medium text-foreground">{projectName}</span>.
          </p>
        </div>

        {sandboxEnvironments.length > 0 && (
          <div className="space-y-1.5">
            <label
              htmlFor="factory-sandbox-environment"
              className="block text-sm font-medium text-foreground"
            >
              Container environment
            </label>
            <Select
              value={sandboxEnvironment}
              onValueChange={setSandboxEnvironment}
              disabled={updateConfig.isPending}
            >
              <SelectTrigger
                id="factory-sandbox-environment"
                data-testid="factory-sandbox-environment"
                className="w-full max-w-xl"
              >
                <SelectValue placeholder="Default (Base)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_ENV}>Default (Base)</SelectItem>
                {sandboxEnvironments
                  .filter((env) => env.id !== "base")
                  .map((env) => (
                    <SelectItem key={env.id} value={env.id}>
                      {env.label}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {selectedEnvOption?.description && (
              <p className="text-xs text-muted-foreground">{selectedEnvOption.description}</p>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <label
            htmlFor="factory-sandbox-plugins"
            className="block text-sm font-medium text-foreground"
          >
            Plugins (Git URLs)
          </label>
          <p className="text-xs text-muted-foreground">
            One Antigravity plugin repository URL per line, cloned into the pod on startup (outside
            the project repository).
          </p>
          <textarea
            id="factory-sandbox-plugins"
            data-testid="factory-sandbox-plugins"
            rows={2}
            value={pluginsText}
            onChange={(e) => setPluginsText(e.target.value)}
            disabled={updateConfig.isPending}
            placeholder="https://github.com/org/my-plugin.git"
            className="w-full max-w-xl rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:border-ring disabled:opacity-50"
          />
          {!pluginsText.includes("workflow_CAD_AI") &&
            !includedEnvPlugins.some((p) => p.includes("workflow_CAD_AI")) && (
              <div>
                <button
                  type="button"
                  disabled={updateConfig.isPending}
                  onClick={() =>
                    setPluginsText((prev) =>
                      prev.trim()
                        ? `${prev.trim()}\nhttps://github.com/pamplemousse21/workflow_CAD_AI.git`
                        : "https://github.com/pamplemousse21/workflow_CAD_AI.git",
                    )
                  }
                  className="cursor-pointer text-xs text-primary hover:underline"
                >
                  + Add CAD Engineering Studio (workflow_CAD_AI)
                </button>
              </div>
            )}
          {includedEnvPlugins.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Included automatically by this environment:{" "}
              <span className="font-mono text-foreground">
                {includedEnvPlugins
                  .map((p) => p.split("/").pop()?.replace(/\.git$/, "") || p)
                  .join(", ")}
              </span>
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2">
          {isRuntimeDirty && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={updateConfig.isPending}
              onClick={() => seedRuntimeFromStored(storedSandboxEnv, storedPlugins)}
            >
              Reset
            </Button>
          )}
          <Button
            type="submit"
            size="sm"
            loading={updateConfig.isPending}
            disabled={!isRuntimeDirty || updateConfig.isPending}
            data-testid="factory-runtime-env-save"
          >
            Save environment
          </Button>
        </div>
      </form>

      <form
        onSubmit={handleSubmit}
        className="space-y-4 border-t border-border/60 pt-5"
        data-testid="project-environment-form"
      >
        <div className="space-y-1">
          <h4 className="font-medium">Environment variables</h4>
          <p className="text-muted-foreground">
            Variables injected into every new or restarted sandbox pod in{" "}
            <span className="font-medium text-foreground">{projectName}</span>. Values are stored
            encrypted and mounted via per-pod Kubernetes Secrets. You can paste one or more{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">KEY=VALUE</code> lines into a
            name field.
          </p>
        </div>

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
    </div>
  );
}
