import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  CpuIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  KeyRoundIcon,
  Loader2Icon,
  LockIcon,
  MonitorIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  TerminalIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { PageScroll } from "@/components/PageScroll";
import { useDocumentTitle } from "@/lib/documentTitle";
import {
  createStryxRepo,
  createStryxToken,
  fetchStryxRepos,
  fetchStryxRunLogs,
  fetchStryxRuns,
  fetchStryxTokens,
  revokeStryxToken,
  triggerStryxRun,
  useStryxGitAccess,
  type StryxBranch,
  type StryxCiJobRun,
  type StryxCiRun,
  type StryxRepo,
} from "@/lib/stryxGitApi";
import { cn } from "@/lib/utils";

function formatDuration(startedAt: number | null, finishedAt: number | null): string {
  if (!startedAt) return "-";
  const end = finishedAt ?? Math.floor(Date.now() / 1000);
  const secs = Math.max(0, end - startedAt);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m${String(rem).padStart(2, "0")}s`;
}

function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return "-";
  return new Date(ts * 1000).toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function StatusBadge({ status, compact = false }: { status: string; compact?: boolean }) {
  const s = status.toLowerCase();
  if (s === "passed") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <CheckCircle2Icon className="h-3 w-3 shrink-0" />
        Passed
      </span>
    );
  }
  if (s === "running" || s === "queued") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-sky-500/15 text-sky-400 border border-sky-500/30 font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <Loader2Icon className="h-3 w-3 shrink-0 animate-spin" />
        {s === "running" ? "Running" : "Queued"}
      </span>
    );
  }
  if (s === "skipped") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-muted text-muted-foreground border border-border font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <ClockIcon className="h-3 w-3 shrink-0" />
        Skipped
      </span>
    );
  }
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 font-medium",
        compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
      )}
    >
      <XCircleIcon className="h-3 w-3 shrink-0" />
      {s === "timeout" ? "Timeout" : "Failed"}
    </span>
  );
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-background/60 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
      title="Copier"
    >
      {copied ? (
        <CheckIcon className="h-3.5 w-3.5 text-emerald-400" />
      ) : (
        <CopyIcon className="h-3.5 w-3.5" />
      )}
      {label ? <span>{copied ? "Copié" : label}</span> : null}
    </button>
  );
}

export function GitCiPage() {
  useDocumentTitle("Git & CI");
  const hasAccess = useStryxGitAccess();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<"repos" | "tokens">("repos");
  const [selectedRepoFilter, setSelectedRepoFilter] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [selectedJobName, setSelectedJobName] = useState<string | null>(null);

  // Create Repo modal state
  const [showCreateRepo, setShowCreateRepo] = useState(false);
  const [newRepoName, setNewRepoName] = useState("");
  const [newRepoProjectId, setNewRepoProjectId] = useState("");

  // Trigger CI dialog state
  const [triggerTarget, setTriggerTarget] = useState<{
    repo: StryxRepo;
    branch: StryxBranch;
  } | null>(null);
  const [selectedJobsToRun, setSelectedJobsToRun] = useState<string[]>([]);
  const [runAllJobs, setRunAllJobs] = useState(false);

  // PAT state
  const [newTokenLabel, setNewTokenLabel] = useState("laptop");
  const [createdTokenSecret, setCreatedTokenSecret] = useState<string | null>(null);

  const reposQuery = useQuery({
    queryKey: ["stryx-git-repos"],
    enabled: hasAccess,
    queryFn: fetchStryxRepos,
    staleTime: 15_000,
  });

  const runsQuery = useQuery({
    queryKey: ["stryx-git-runs", selectedRepoFilter ?? "all"],
    enabled: hasAccess,
    queryFn: () =>
      fetchStryxRuns({
        repo: selectedRepoFilter ?? undefined,
        limit: 30,
      }),
    refetchInterval: (q) => {
      const runs = q.state.data ?? [];
      const anyActive = runs.some((r) => r.status === "queued" || r.status === "running");
      return anyActive ? 3_000 : 20_000;
    },
  });

  const tokensQuery = useQuery({
    queryKey: ["stryx-git-tokens"],
    enabled: hasAccess && activeTab === "tokens",
    queryFn: fetchStryxTokens,
  });

  const runs = useMemo(() => runsQuery.data ?? [], [runsQuery.data]);
  const activeRun: StryxCiRun | null = useMemo(() => {
    if (selectedRunId != null) {
      return runs.find((r) => r.id === selectedRunId) ?? null;
    }
    return runs[0] ?? null;
  }, [runs, selectedRunId]);

  const effectiveJobName = useMemo(() => {
    if (!activeRun) return null;
    const jobs = activeRun.jobs ?? [];
    if (selectedJobName && jobs.some((j) => j.job_name === selectedJobName)) {
      return selectedJobName;
    }
    return null;
  }, [activeRun, selectedJobName]);

  const logsQuery = useQuery({
    queryKey: ["stryx-git-logs", activeRun?.id ?? null, effectiveJobName ?? "__all__"],
    enabled: hasAccess && activeRun != null,
    queryFn: () => fetchStryxRunLogs(activeRun!.id, effectiveJobName),
    refetchInterval:
      activeRun && (activeRun.status === "running" || activeRun.status === "queued")
        ? 3_000
        : false,
  });

  const createRepoMut = useMutation({
    mutationFn: createStryxRepo,
    onSuccess: () => {
      setShowCreateRepo(false);
      setNewRepoName("");
      setNewRepoProjectId("");
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
    },
  });

  const triggerRunMut = useMutation({
    mutationFn: ({
      repo,
      branch,
      jobs,
      all_jobs,
    }: {
      repo: string;
      branch: string;
      jobs?: string[];
      all_jobs?: boolean;
    }) => triggerStryxRun(repo, { branch, jobs, all_jobs }),
    onSuccess: (created) => {
      setTriggerTarget(null);
      setSelectedJobsToRun([]);
      setRunAllJobs(false);
      setSelectedRunId(created.id);
      setSelectedJobName(null);
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-runs"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
    },
  });

  const createTokenMut = useMutation({
    mutationFn: createStryxToken,
    onSuccess: (created) => {
      setCreatedTokenSecret(created.token ?? null);
      setNewTokenLabel("laptop");
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-tokens"] });
    },
  });

  const revokeTokenMut = useMutation({
    mutationFn: revokeStryxToken,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-tokens"] });
    },
  });

  if (!hasAccess) {
    return (
      <PageScroll>
        <div className="mx-auto max-w-2xl px-6 py-16 text-center">
          <ShieldAlertIcon className="mx-auto h-10 w-10 text-muted-foreground mb-3" />
          <h1 className="text-lg font-semibold">Accès restreint</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            La vue Git &amp; CI est actuellement en aperçu privé.
          </p>
        </div>
      </PageScroll>
    );
  }

  const repos = reposQuery.data ?? [];

  return (
    <PageScroll>
      <div className="mx-auto max-w-6xl px-6 py-6 space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div>
            <div className="flex items-center gap-2.5">
              <GitBranchIcon className="h-5 w-5 text-primary" />
              <h1 className="text-xl font-semibold tracking-tight">Git &amp; CI</h1>
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-400">
                Aperçu privé
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Dépôts Git HTTPS auto-hébergés (<code className="text-foreground/80">stryx-git</code>)
              &amp; pipelines CI natifs K3s / KVM.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab("repos")}
                className={cn(
                  "rounded-md px-3 py-1.5 font-medium transition-colors",
                  activeTab === "repos"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Dépôts &amp; CI
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("tokens")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors",
                  activeTab === "tokens"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <KeyRoundIcon className="h-3.5 w-3.5" />
                Tokens Git
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                void reposQuery.refetch();
                void runsQuery.refetch();
                if (activeTab === "tokens") void tokensQuery.refetch();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted transition-colors"
            >
              <RefreshCwIcon
                className={cn(
                  "h-3.5 w-3.5",
                  (reposQuery.isFetching || runsQuery.isFetching) && "animate-spin",
                )}
              />
              Actualiser
            </button>
            {activeTab === "repos" && (
              <button
                type="button"
                onClick={() => setShowCreateRepo((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 transition-opacity"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                Nouveau dépôt
              </button>
            )}
          </div>
        </div>

        {/* Create Repo Inline Panel */}
        {showCreateRepo && activeTab === "repos" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newRepoName.trim()) return;
              createRepoMut.mutate({
                name: newRepoName.trim(),
                project_id: newRepoProjectId.trim() || null,
              });
            }}
            className="rounded-xl border border-border bg-card p-4 space-y-3"
          >
            <div className="text-sm font-medium">Créer un dépôt Git sur stryx-git</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                value={newRepoName}
                onChange={(e) => setNewRepoName(e.target.value)}
                placeholder="Nom du dépôt (ex. firmware-v2)"
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                required
              />
              <input
                type="text"
                value={newRepoProjectId}
                onChange={(e) => setNewRepoProjectId(e.target.value)}
                placeholder="Project ID Omnigent (optionnel)"
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-mono"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={createRepoMut.isPending}
                  className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                >
                  {createRepoMut.isPending ? "Création..." : "Créer"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateRepo(false)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  Annuler
                </button>
              </div>
            </div>
            {createRepoMut.isError && (
              <div className="text-xs text-rose-400">{String(createRepoMut.error)}</div>
            )}
          </form>
        )}

        {activeTab === "repos" ? (
          <>
            {/* Repositories Section */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-foreground">
                  Dépôts disponibles ({repos.length})
                </h2>
                {selectedRepoFilter && (
                  <button
                    type="button"
                    onClick={() => setSelectedRepoFilter(null)}
                    className="text-xs text-primary hover:underline"
                  >
                    Afficher tous les dépôts
                  </button>
                )}
              </div>

              {reposQuery.isLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground py-6">
                  <Loader2Icon className="h-4 w-4 animate-spin" />
                  Chargement des dépôts...
                </div>
              ) : reposQuery.isError ? (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">
                  Erreur de chargement : {String(reposQuery.error)}
                </div>
              ) : repos.length === 0 ? (
                <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground text-center">
                  Aucun dépôt Git créé pour le moment.
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {repos.map((repo) => {
                    const isSelected = selectedRepoFilter === repo.name;
                    const branches = repo.branches ?? [];
                    return (
                      <div
                        key={repo.name}
                        onClick={() =>
                          setSelectedRepoFilter(isSelected ? null : repo.name)
                        }
                        className={cn(
                          "cursor-pointer rounded-xl border bg-card p-4 transition-colors space-y-3",
                          isSelected
                            ? "border-primary ring-1 ring-primary/30"
                            : "border-border hover:border-foreground/30",
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-sm truncate">{repo.name}</span>
                              <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                <LockIcon className="h-2.5 w-2.5" />
                                {repo.protected_branches}
                              </span>
                              {repo.project_id && (
                                <span
                                  className="rounded-md border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 text-[11px] text-violet-300 font-mono"
                                  title={`Lié au projet Omnigent ${repo.project_id}`}
                                >
                                  ACL projet
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 flex items-center gap-1.5">
                              <code className="truncate text-[11px] text-muted-foreground bg-muted/40 px-2 py-0.5 rounded">
                                {repo.clone_url}
                              </code>
                              <CopyButton text={repo.clone_url} />
                            </div>
                          </div>
                          {repo.latest_run ? (
                            <StatusBadge status={repo.latest_run.status} compact />
                          ) : (
                            <span className="text-[11px] text-muted-foreground">Aucun run</span>
                          )}
                        </div>

                        {/* Branches */}
                        <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                          <div className="text-[11px] font-medium text-muted-foreground">
                            Branches ({branches.length})
                          </div>
                          {branches.length === 0 ? (
                            <div className="text-xs text-muted-foreground italic">
                              Dépôt vide
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {branches.slice(0, 5).map((br) => (
                                <div
                                  key={br.name}
                                  onClick={(e) => e.stopPropagation()}
                                  className="flex items-center justify-between gap-2 rounded-lg bg-muted/30 px-2.5 py-1.5 text-xs"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <GitBranchIcon className="h-3 w-3 text-muted-foreground shrink-0" />
                                      <span className="font-mono font-medium truncate">
                                        {br.name}
                                      </span>
                                      <span className="font-mono text-[11px] text-muted-foreground">
                                        {br.sha.slice(0, 8)}
                                      </span>
                                      {br.has_ci && (
                                        <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                                          .stryx-ci ({br.ci_jobs.length} job
                                          {br.ci_jobs.length > 1 ? "s" : ""})
                                        </span>
                                      )}
                                    </div>
                                    <div className="truncate text-[11px] text-muted-foreground mt-0.5">
                                      {br.subject}
                                    </div>
                                  </div>
                                  {br.has_ci && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTriggerTarget({ repo, branch: br });
                                        setSelectedJobsToRun([]);
                                        setRunAllJobs(false);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted shrink-0"
                                    >
                                      <PlayIcon className="h-3 w-3 text-primary" />
                                      Lancer CI
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Trigger CI Inline Modal */}
            {triggerTarget && (
              <div className="rounded-xl border border-primary/40 bg-card p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold">
                    Lancer la CI sur{" "}
                    <code className="text-primary">
                      {triggerTarget.repo.name}@{triggerTarget.branch.name}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTriggerTarget(null)}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    Fermer
                  </button>
                </div>

                {triggerTarget.branch.ci_jobs.length > 1 && (
                  <div className="space-y-2">
                    <div className="text-xs text-muted-foreground">
                      Sélectionne un ou plusieurs jobs spécifiques (ou laisse vide pour filtrer selon
                      le diff Git) :
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {triggerTarget.branch.ci_jobs.map((j) => {
                        const checked = selectedJobsToRun.includes(j.name);
                        return (
                          <button
                            key={j.name}
                            type="button"
                            onClick={() => {
                              setRunAllJobs(false);
                              setSelectedJobsToRun((prev) =>
                                prev.includes(j.name)
                                  ? prev.filter((x) => x !== j.name)
                                  : [...prev, j.name],
                              );
                            }}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-mono transition-colors",
                              checked
                                ? "border-primary bg-primary/15 text-primary"
                                : "border-border bg-background text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {j.runner === "vm" ? (
                              <MonitorIcon className="h-3 w-3" />
                            ) : (
                              <CpuIcon className="h-3 w-3" />
                            )}
                            {j.name}
                            {j.gpu && (
                              <span className="text-[10px] text-amber-400 font-sans">GPU</span>
                            )}
                            {j.manual_only && (
                              <span className="text-[10px] text-muted-foreground font-sans">
                                manuel
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={runAllJobs}
                        onChange={(e) => {
                          setRunAllJobs(e.target.checked);
                          if (e.target.checked) setSelectedJobsToRun([]);
                        }}
                      />
                      Exécuter tous les jobs non-manuels (ignorer le filtre de chemins)
                    </label>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={triggerRunMut.isPending}
                    onClick={() =>
                      triggerRunMut.mutate({
                        repo: triggerTarget.repo.name,
                        branch: triggerTarget.branch.name,
                        jobs: selectedJobsToRun.length > 0 ? selectedJobsToRun : undefined,
                        all_jobs: runAllJobs,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {triggerRunMut.isPending ? (
                      <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <PlayIcon className="h-3.5 w-3.5" />
                    )}
                    Démarrer le run CI
                  </button>
                  {triggerRunMut.isError && (
                    <span className="text-xs text-rose-400">{String(triggerRunMut.error)}</span>
                  )}
                </div>
              </div>
            )}

            {/* CI Runs & Logs Split View */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">
                  Pipelines CI récents{" "}
                  {selectedRepoFilter ? (
                    <span className="text-muted-foreground font-normal">
                      — {selectedRepoFilter}
                    </span>
                  ) : null}
                </h2>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setSelectedRepoFilter(null)}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs border transition-colors",
                      selectedRepoFilter === null
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Tous
                  </button>
                  {repos.map((r) => (
                    <button
                      key={r.name}
                      type="button"
                      onClick={() => setSelectedRepoFilter(r.name)}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs border transition-colors",
                        selectedRepoFilter === r.name
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {r.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                {/* Left: Runs List */}
                <div className="xl:col-span-5 rounded-xl border border-border bg-card overflow-hidden">
                  {runsQuery.isLoading ? (
                    <div className="p-6 text-sm text-muted-foreground flex items-center gap-2">
                      <Loader2Icon className="h-4 w-4 animate-spin" />
                      Chargement des runs...
                    </div>
                  ) : runs.length === 0 ? (
                    <div className="p-6 text-sm text-muted-foreground text-center">
                      Aucun run CI enregistré.
                    </div>
                  ) : (
                    <div className="divide-y divide-border/70 max-h-[640px] overflow-y-auto">
                      {runs.map((run) => {
                        const selected = activeRun?.id === run.id;
                        const jobs = run.jobs ?? [];
                        return (
                          <button
                            key={run.id}
                            type="button"
                            onClick={() => {
                              setSelectedRunId(run.id);
                              setSelectedJobName(null);
                            }}
                            className={cn(
                              "w-full text-left p-3 transition-colors space-y-1.5",
                              selected ? "bg-primary/10" : "hover:bg-muted/40",
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-mono text-xs text-muted-foreground">
                                  #{run.id}
                                </span>
                                <span className="font-medium text-xs truncate">
                                  {run.repo}@{run.branch}
                                </span>
                              </div>
                              <StatusBadge status={run.status} compact />
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span className="inline-flex items-center gap-1 font-mono">
                                <GitCommitHorizontalIcon className="h-3 w-3" />
                                {run.sha.slice(0, 8)} · {run.trigger_kind}
                              </span>
                              <span>
                                {formatDateTime(run.created_at)} ·{" "}
                                {formatDuration(run.started_at, run.finished_at)}
                              </span>
                            </div>
                            {run.summary && (
                              <div className="truncate text-[11px] text-muted-foreground">
                                {run.summary}
                              </div>
                            )}
                            {jobs.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {jobs.map((j) => (
                                  <span
                                    key={j.job_name}
                                    className={cn(
                                      "rounded px-1.5 py-0.5 text-[10px] font-mono border",
                                      j.status === "passed"
                                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                                        : j.status === "running" || j.status === "queued"
                                          ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
                                          : j.status === "skipped"
                                            ? "border-border bg-muted text-muted-foreground"
                                            : "border-rose-500/30 bg-rose-500/10 text-rose-300",
                                    )}
                                  >
                                    {j.job_name}
                                  </span>
                                ))}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Right: Selected Run Detail + Jobs + Logs */}
                <div className="xl:col-span-7 rounded-xl border border-border bg-card overflow-hidden">
                  {!activeRun ? (
                    <div className="p-8 text-sm text-muted-foreground text-center">
                      Sélectionne un run CI pour consulter ses jobs et ses logs.
                    </div>
                  ) : (
                    <div className="divide-y divide-border">
                      <div className="p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-semibold">
                              Run #{activeRun.id}
                            </span>
                            <span className="text-sm text-muted-foreground">
                              {activeRun.repo}@{activeRun.branch}
                            </span>
                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                              {activeRun.sha.slice(0, 10)}
                            </code>
                          </div>
                          <StatusBadge status={activeRun.status} />
                        </div>

                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span>Déclencheur : {activeRun.trigger_kind}</span>
                          {activeRun.triggered_by && <span>Par : {activeRun.triggered_by}</span>}
                          <span>
                            Durée : {formatDuration(activeRun.started_at, activeRun.finished_at)}
                          </span>
                        </div>

                        {/* Job Selector Pills */}
                        {(activeRun.jobs ?? []).length > 0 && (
                          <div className="space-y-1.5 pt-1">
                            <div className="text-[11px] font-medium text-muted-foreground">
                              Jobs du DAG ({(activeRun.jobs ?? []).length}) — clique pour filtrer
                              les logs
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => setSelectedJobName(null)}
                                className={cn(
                                  "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                                  effectiveJobName === null
                                    ? "border-primary bg-primary/15 text-primary"
                                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                                )}
                              >
                                Tous les logs
                              </button>
                              {(activeRun.jobs ?? []).map((job: StryxCiJobRun) => {
                                const isVm = (job.image ?? "").startsWith("vm:");
                                const isSel = effectiveJobName === job.job_name;
                                return (
                                  <button
                                    key={job.job_name}
                                    type="button"
                                    onClick={() => setSelectedJobName(job.job_name)}
                                    className={cn(
                                      "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-mono transition-colors",
                                      isSel
                                        ? "border-primary bg-primary/15 text-foreground"
                                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                                    )}
                                  >
                                    {isVm ? (
                                      <MonitorIcon className="h-3 w-3 text-violet-400" />
                                    ) : (
                                      <CpuIcon className="h-3 w-3 text-sky-400" />
                                    )}
                                    <span>{job.job_name}</span>
                                    <span className="text-[10px] opacity-75">
                                      {formatDuration(job.started_at, job.finished_at)}
                                    </span>
                                    <span
                                      className={cn(
                                        "h-2 w-2 rounded-full",
                                        job.status === "passed"
                                          ? "bg-emerald-400"
                                          : job.status === "running" || job.status === "queued"
                                            ? "bg-sky-400 animate-pulse"
                                            : job.status === "skipped"
                                              ? "bg-muted-foreground"
                                              : "bg-rose-400",
                                      )}
                                    />
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Logs Terminal */}
                      <div className="bg-zinc-950 text-zinc-100">
                        <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-xs text-zinc-400">
                          <span className="inline-flex items-center gap-1.5 font-mono">
                            <TerminalIcon className="h-3.5 w-3.5" />
                            {effectiveJobName
                              ? `run-${activeRun.id} / ${effectiveJobName}`
                              : `run-${activeRun.id} (combiné)`}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void logsQuery.refetch()}
                              className="text-zinc-400 hover:text-zinc-100"
                              title="Rafraîchir les logs"
                            >
                              <RefreshCwIcon
                                className={cn("h-3.5 w-3.5", logsQuery.isFetching && "animate-spin")}
                              />
                            </button>
                            {logsQuery.data && <CopyButton text={logsQuery.data} label="Copier" />}
                          </div>
                        </div>
                        <pre className="max-h-[480px] overflow-auto p-3 text-[11px] leading-relaxed font-mono whitespace-pre-wrap break-words">
                          {logsQuery.isLoading
                            ? "Chargement des logs..."
                            : logsQuery.isError
                              ? `Erreur : ${String(logsQuery.error)}`
                              : logsQuery.data || "(aucun log disponible)"}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>
          </>
        ) : (
          /* Personal Access Tokens Tab */
          <section className="space-y-4 max-w-3xl">
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <div>
                <h2 className="text-sm font-semibold">Créer un token Git personnel (PAT)</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Les pods Omnigent s&apos;authentifient automatiquement sans token. Utilise un PAT
                  uniquement pour cloner/pousser depuis ton poste local (laptop).
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createTokenMut.mutate(newTokenLabel.trim() || "laptop");
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={newTokenLabel}
                  onChange={(e) => setNewTokenLabel(e.target.value)}
                  placeholder="Label (ex. laptop-henri)"
                  className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                />
                <button
                  type="submit"
                  disabled={createTokenMut.isPending}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  Générer
                </button>
              </form>
              {createdTokenSecret && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 space-y-2">
                  <div className="text-xs font-medium text-emerald-300">
                    Token généré (affiché une seule fois) :
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded bg-background/80 px-2 py-1 text-xs font-mono">
                      {createdTokenSecret}
                    </code>
                    <CopyButton text={createdTokenSecret} label="Copier" />
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-border bg-card overflow-hidden">
              <div className="border-b border-border px-4 py-2.5 text-xs font-semibold text-muted-foreground">
                Tokens existants
              </div>
              {tokensQuery.isLoading ? (
                <div className="p-4 text-xs text-muted-foreground">Chargement...</div>
              ) : (tokensQuery.data ?? []).length === 0 ? (
                <div className="p-4 text-xs text-muted-foreground">Aucun token créé.</div>
              ) : (
                <div className="divide-y divide-border/70">
                  {(tokensQuery.data ?? []).map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{t.label}</span>
                          <code className="text-[11px] text-muted-foreground">{t.id}</code>
                          {t.revoked_at ? (
                            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-400">
                              Révoqué
                            </span>
                          ) : (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-400">
                              Actif
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {t.user_id} · créé le {formatDateTime(t.created_at)} · dernier usage{" "}
                          {formatDateTime(t.last_used_at)}
                        </div>
                      </div>
                      {!t.revoked_at && (
                        <button
                          type="button"
                          onClick={() => revokeTokenMut.mutate(t.id)}
                          disabled={revokeTokenMut.isPending}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                        >
                          <Trash2Icon className="h-3 w-3" />
                          Révoquer
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </PageScroll>
  );
}
