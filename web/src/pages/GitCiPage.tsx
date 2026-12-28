import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightIcon,
  BanIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  KeyRoundIcon,
  Loader2Icon,
  LockIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { PageScroll } from "@/components/PageScroll";
import { CiDagGraph } from "@/components/git/CiDagGraph";
import { useDocumentTitle } from "@/lib/documentTitle";
import {
  approveStryxQueueItem,
  cancelStryxQueueItem,
  createStryxRepo,
  createStryxToken,
  enqueueStryxMerge,
  fetchStryxQueue,
  fetchStryxRepos,
  fetchStryxRunLogs,
  fetchStryxRuns,
  fetchStryxTokens,
  revokeStryxToken,
  triggerStryxRun,
  useStryxGitAccess,
  type StryxBranch,
  type StryxCiRun,
  type StryxMergeQueueItem,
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

function shortUser(userId: string): string {
  const at = userId.indexOf("@");
  return at > 0 ? userId.slice(0, at) : userId;
}

function isQueueActiveStatus(status: string): boolean {
  return (
    status === "awaiting_approval" ||
    status === "queued" ||
    status === "rebasing" ||
    status === "testing"
  );
}

function isQueueRunningStatus(status: string): boolean {
  return status === "queued" || status === "rebasing" || status === "testing";
}

function QueueStatusBadge({ status, compact = false }: { status: string; compact?: boolean }) {
  const s = status.toLowerCase();
  if (s === "awaiting_approval") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <ShieldCheckIcon className="h-3 w-3 shrink-0" />
        À approuver
      </span>
    );
  }
  if (s === "merged") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <GitMergeIcon className="h-3 w-3 shrink-0" />
        Mergé
      </span>
    );
  }
  if (s === "rebasing" || s === "testing") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <Loader2Icon className="h-3 w-3 shrink-0 animate-spin" />
        {s === "rebasing" ? "Rebase" : "Tests CI"}
      </span>
    );
  }
  if (s === "queued") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <ClockIcon className="h-3 w-3 shrink-0" />
        En file
      </span>
    );
  }
  if (s === "cancelled") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-muted text-muted-foreground border border-border font-medium",
          compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-0.5 text-xs",
        )}
      >
        <BanIcon className="h-3 w-3 shrink-0" />
        Annulé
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
      Échec
    </span>
  );
}

export function GitCiPage() {
  useDocumentTitle("Git & CI");
  const hasAccess = useStryxGitAccess();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<"repos" | "queue" | "tokens">("repos");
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

  // Merge Queue enqueue / approval state
  const [queueTarget, setQueueTarget] = useState<{
    repo: StryxRepo;
    branch: StryxBranch;
  } | null>(null);
  const [queueDeleteBranch, setQueueDeleteBranch] = useState(true);
  const [approvingQueueId, setApprovingQueueId] = useState<number | null>(null);
  const [expandedDiffIds, setExpandedDiffIds] = useState<Record<number, boolean>>({});

  // PAT state
  const [newTokenLabel, setNewTokenLabel] = useState("laptop");
  const [createdTokenSecret, setCreatedTokenSecret] = useState<string | null>(null);

  const reposQuery = useQuery({
    queryKey: ["stryx-git-repos"],
    enabled: hasAccess,
    queryFn: fetchStryxRepos,
    staleTime: 10_000,
  });

  const queueQuery = useQuery({
    queryKey: ["stryx-git-queue", "all"],
    enabled: hasAccess,
    queryFn: () => fetchStryxQueue({ limit: 50 }),
    refetchInterval: (q) => {
      const items = q.state.data ?? [];
      const anyActive = items.some((it) => isQueueActiveStatus(it.status));
      return anyActive ? 3_000 : 15_000;
    },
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

  const allQueueItems = useMemo(() => queueQuery.data ?? [], [queueQuery.data]);
  const filteredQueueItems = useMemo(
    () =>
      selectedRepoFilter
        ? allQueueItems.filter((it) => it.repo === selectedRepoFilter)
        : allQueueItems,
    [allQueueItems, selectedRepoFilter],
  );
  const awaitingApprovalItems = useMemo(
    () => filteredQueueItems.filter((it) => it.status === "awaiting_approval"),
    [filteredQueueItems],
  );
  const runningQueueItems = useMemo(
    () => filteredQueueItems.filter((it) => isQueueRunningStatus(it.status)),
    [filteredQueueItems],
  );
  const activeQueueItems = useMemo(
    () => filteredQueueItems.filter((it) => isQueueActiveStatus(it.status)),
    [filteredQueueItems],
  );
  const historyQueueItems = useMemo(
    () => filteredQueueItems.filter((it) => !isQueueActiveStatus(it.status)),
    [filteredQueueItems],
  );
  const totalAwaitingCount = useMemo(
    () => allQueueItems.filter((it) => it.status === "awaiting_approval").length,
    [allQueueItems],
  );
  const totalRunningQueueCount = useMemo(
    () => allQueueItems.filter((it) => isQueueRunningStatus(it.status)).length,
    [allQueueItems],
  );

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

  const approveQueueItemMut = useMutation({
    mutationFn: ({ itemId, delete_branch }: { itemId: number; delete_branch?: boolean }) =>
      approveStryxQueueItem(itemId, delete_branch !== undefined ? { delete_branch } : undefined),
    onMutate: ({ itemId }) => {
      setApprovingQueueId(itemId);
    },
    onSettled: () => {
      setApprovingQueueId(null);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-queue"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-runs"] });
    },
  });

  const enqueueMergeMut = useMutation({
    mutationFn: ({
      repo,
      branch,
      delete_branch,
    }: {
      repo: string;
      branch: string;
      delete_branch: boolean;
    }) => enqueueStryxMerge(repo, { branch, delete_branch }),
    onSuccess: () => {
      setQueueTarget(null);
      setActiveTab("queue");
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-queue"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-runs"] });
    },
  });

  const cancelQueueMut = useMutation({
    mutationFn: cancelStryxQueueItem,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-queue"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
    },
  });

  const openRunInDag = (repo: string, runId: number) => {
    setSelectedRepoFilter(repo);
    setSelectedRunId(runId);
    setSelectedJobName(null);
    setActiveTab("repos");
  };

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
    <PageScroll maxWidthClassName="max-w-[1680px]" contentClassName="px-5 sm:px-8">
      <div className="py-4 space-y-6">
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
                onClick={() => setActiveTab("queue")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors",
                  activeTab === "queue"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <GitMergeIcon className="h-3.5 w-3.5" />
                Merge Queue
                {totalAwaitingCount > 0 && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
                    title="Branches en attente d'approbation"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    {totalAwaitingCount}
                  </span>
                )}
                {totalRunningQueueCount > 0 && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300"
                    title="Merges en cours d'exécution"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
                    {totalRunningQueueCount}
                  </span>
                )}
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
                void queueQuery.refetch();
                if (activeTab === "tokens") void tokensQuery.refetch();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted transition-colors"
            >
              <RefreshCwIcon
                className={cn(
                  "h-3.5 w-3.5",
                  (reposQuery.isFetching || runsQuery.isFetching || queueQuery.isFetching) &&
                    "animate-spin",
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
                <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4 items-start">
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
                              {branches.slice(0, 6).map((br) => {
                                const protectedSet = new Set(
                                  repo.protected_branches
                                    .split(",")
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                );
                                const isProtected =
                                  br.name === repo.default_branch || protectedSet.has(br.name);
                                const activeQ = br.active_queue_item ?? null;
                                return (
                                  <div
                                    key={br.name}
                                    onClick={(e) => e.stopPropagation()}
                                    className="flex items-center justify-between gap-2 rounded-lg bg-muted/30 px-2.5 py-2 text-xs"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 flex-wrap">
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
                                    <div className="flex items-center gap-1 shrink-0">
                                      {br.has_ci && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setQueueTarget(null);
                                            setTriggerTarget({ repo, branch: br });
                                            setSelectedJobsToRun([]);
                                            setRunAllJobs(false);
                                          }}
                                          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted"
                                        >
                                          <PlayIcon className="h-3 w-3 text-primary" />
                                          CI
                                        </button>
                                      )}
                                      {!isProtected &&
                                        (activeQ ? (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (activeQ.run_id) {
                                                openRunInDag(repo.name, activeQ.run_id);
                                              } else {
                                                setSelectedRepoFilter(repo.name);
                                                setActiveTab("queue");
                                              }
                                            }}
                                            className={cn(
                                              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
                                              activeQ.status === "awaiting_approval"
                                                ? "border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                                                : "border-sky-500/40 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25",
                                            )}
                                          >
                                            {activeQ.status === "awaiting_approval" ? (
                                              <ShieldCheckIcon className="h-3 w-3" />
                                            ) : (
                                              <Loader2Icon className="h-3 w-3 animate-spin" />
                                            )}
                                            {activeQ.status === "awaiting_approval"
                                              ? "À approuver"
                                              : `Queue #${activeQ.id}`}
                                          </button>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setTriggerTarget(null);
                                              setQueueTarget({ repo, branch: br });
                                              setQueueDeleteBranch(true);
                                            }}
                                            title={`Soumettre ${br.name} dans la Merge Queue vers ${repo.default_branch}`}
                                            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted transition-colors"
                                          >
                                            <GitMergeIcon className="h-3 w-3 text-primary" />
                                            Proposer au merge
                                          </button>
                                        ))}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Enqueue to Merge Queue Inline Modal */}
            {queueTarget && (
              <div className="rounded-xl border border-primary/40 bg-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold flex-wrap">
                    <GitMergeIcon className="h-4 w-4 text-primary" />
                    <span>Proposer au merge :</span>
                    <code className="text-primary">
                      {queueTarget.repo.name}@{queueTarget.branch.name}
                    </code>
                    <ArrowRightIcon className="h-3.5 w-3.5 text-muted-foreground" />
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                      {queueTarget.repo.default_branch}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => setQueueTarget(null)}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    Fermer
                  </button>
                </div>

                <div className="text-xs text-muted-foreground space-y-1">
                  <div>
                    Commit :{" "}
                    <code className="text-foreground">{queueTarget.branch.sha.slice(0, 10)}</code> —{" "}
                    <span className="text-foreground/90">{queueTarget.branch.subject}</span>
                  </div>
                  <div>
                    La branche apparaîtra dans la <strong>Merge Queue</strong> en attente
                    d&apos;approbation humaine. Dès que tu cliqueras sur{" "}
                    <strong>Approuver &amp; Merger</strong>, le worker la rebasera sur{" "}
                    <code>{queueTarget.repo.default_branch}</code>, exécutera le DAG CI et la
                    mergera si tout est vert.
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={queueDeleteBranch}
                    onChange={(e) => setQueueDeleteBranch(e.target.checked)}
                  />
                  Supprimer la branche <code>{queueTarget.branch.name}</code> après merge réussi
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={enqueueMergeMut.isPending}
                    onClick={() =>
                      enqueueMergeMut.mutate({
                        repo: queueTarget.repo.name,
                        branch: queueTarget.branch.name,
                        delete_branch: queueDeleteBranch,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {enqueueMergeMut.isPending ? (
                      <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <GitMergeIcon className="h-3.5 w-3.5" />
                    )}
                    Soumettre à la Merge Queue
                  </button>
                  {enqueueMergeMut.isError && (
                    <span className="text-xs text-rose-400">{String(enqueueMergeMut.error)}</span>
                  )}
                </div>
              </div>
            )}

            {/* Live Active Merge Queue Strip (awaiting approval + running) */}
            {activeQueueItems.length > 0 && (
              <section
                className={cn(
                  "rounded-xl border p-3.5 space-y-2.5",
                  awaitingApprovalItems.length > 0
                    ? "border-amber-500/40 bg-amber-500/[0.04]"
                    : "border-sky-500/30 bg-sky-500/[0.04]",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <GitMergeIcon
                      className={cn(
                        "h-3.5 w-3.5",
                        awaitingApprovalItems.length > 0 ? "text-amber-400" : "text-sky-400",
                      )}
                    />
                    <span>
                      Merge Queue ({awaitingApprovalItems.length} à approuver ·{" "}
                      {runningQueueItems.length} en cours)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab("queue")}
                    className="text-xs text-primary hover:underline"
                  >
                    Ouvrir la Merge Queue →
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                  {activeQueueItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-card px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] font-semibold text-primary">
                            #{item.position ?? item.id}
                          </span>
                          <span className="font-mono font-medium truncate">
                            {item.repo}@{item.branch}
                          </span>
                          <QueueStatusBadge status={item.status} compact />
                        </div>
                        <div className="truncate text-[11px] text-muted-foreground">
                          {item.diff_summary?.subject ||
                            item.detail ||
                            `→ ${item.target_branch} · ${item.source_sha.slice(0, 8)}`}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {item.status === "awaiting_approval" && (
                          <button
                            type="button"
                            disabled={approvingQueueId === item.id || Boolean(item.stale)}
                            onClick={() => approveQueueItemMut.mutate({ itemId: item.id })}
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {approvingQueueId === item.id ? (
                              <Loader2Icon className="h-3 w-3 animate-spin" />
                            ) : (
                              <ShieldCheckIcon className="h-3 w-3" />
                            )}
                            Approuver &amp; Merger
                          </button>
                        )}
                        {item.run_id && (
                          <button
                            type="button"
                            onClick={() => openRunInDag(item.repo, item.run_id!)}
                            className="rounded-md border border-border bg-background px-2 py-1 text-[11px] hover:bg-muted"
                          >
                            Run #{item.run_id}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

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

                {(triggerTarget.branch.dag?.length ?? 0) > 0 && (
                  <div className="space-y-2.5">
                    <div className="text-xs text-muted-foreground">
                      Clique sur un ou plusieurs jobs dans le graphe pour cibler le run (les
                      dépendances <code className="text-sky-300">needs</code> sont incluses
                      automatiquement), ou laisse vide pour filtrer selon le diff Git :
                    </div>
                    <CiDagGraph
                      mode="select"
                      dag={triggerTarget.branch.dag ?? []}
                      selectedLogicalJobs={selectedJobsToRun}
                      onToggleLogicalJob={(logicalName) => {
                        setRunAllJobs(false);
                        setSelectedJobsToRun((prev) =>
                          prev.includes(logicalName)
                            ? prev.filter((x) => x !== logicalName)
                            : [...prev, logicalName],
                        );
                      }}
                    />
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

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* Left: Runs List */}
                <div className="lg:col-span-4 xl:col-span-3 rounded-xl border border-border bg-card overflow-hidden">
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

                {/* Right: Selected Run Detail + Visual DAG + Logs */}
                <div className="lg:col-span-8 xl:col-span-9 rounded-xl border border-border bg-card overflow-hidden">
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

                        {/* Visual Interactive CI DAG */}
                        {((activeRun.jobs ?? []).length > 0 || (activeRun.dag ?? []).length > 0) && (
                          <div className="pt-1">
                            <CiDagGraph
                              mode="run"
                              jobs={activeRun.jobs ?? []}
                              fullDag={activeRun.dag}
                              selectedJobName={effectiveJobName}
                              onSelectJob={setSelectedJobName}
                            />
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
        ) : activeTab === "queue" ? (
          /* Merge Queue Tab */
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">
                  Merge Queue par dépôt (FIFO · validation humaine obligatoire)
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Chaque branche approuvée est rebasée à son tour sur la branche cible, testée par
                  le DAG CI, puis mergée en fast-forward atomique sans bloquer les suivantes en cas
                  d&apos;échec.
                </p>
              </div>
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
                  Tous les dépôts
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

            {/* Section 1: Awaiting Human Approval */}
            <div className="rounded-xl border border-amber-500/40 bg-card overflow-hidden">
              <div className="flex items-center justify-between border-b border-border bg-amber-500/[0.05] px-4 py-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <ShieldCheckIcon className="h-3.5 w-3.5" />
                  En attente d&apos;approbation ({awaitingApprovalItems.length})
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Branches soumises par un agent ou un membre — 1 clic pour approuver et lancer le
                  merge
                </span>
              </div>
              {queueQuery.isLoading ? (
                <div className="p-5 text-xs text-muted-foreground flex items-center gap-2">
                  <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                  Chargement...
                </div>
              ) : awaitingApprovalItems.length === 0 ? (
                <div className="p-6 text-xs text-muted-foreground text-center">
                  Aucune branche en attente d&apos;approbation. Un agent peut soumettre une branche
                  directement ou tu peux cliquer <strong>Proposer au merge</strong> dans{" "}
                  <button
                    type="button"
                    onClick={() => setActiveTab("repos")}
                    className="text-primary hover:underline"
                  >
                    Dépôts &amp; CI
                  </button>
                  .
                </div>
              ) : (
                <div className="divide-y divide-border/70">
                  {awaitingApprovalItems.map((item: StryxMergeQueueItem) => {
                    const diff = item.diff_summary;
                    const expanded = Boolean(expandedDiffIds[item.id]);
                    const ciRun = item.latest_ci_run;
                    const isApproving = approvingQueueId === item.id;
                    return (
                      <div key={item.id} className="px-4 py-3.5 text-xs space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-[11px] text-muted-foreground">
                                #{item.id}
                              </span>
                              <span className="font-semibold text-sm">{item.repo}</span>
                              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                                {item.branch}
                              </code>
                              <ArrowRightIcon className="h-3 w-3 text-muted-foreground" />
                              <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px]">
                                {item.target_branch}
                              </code>
                              <QueueStatusBadge status={item.status} compact />
                              {item.stale && (
                                <span className="rounded bg-rose-500/15 border border-rose-500/30 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                                  Branche mise à jour — re-soumettre
                                </span>
                              )}
                              {item.source_project && (
                                <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-300">
                                  {item.source_project}
                                </span>
                              )}
                              {item.ticket_ref && (
                                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  {item.ticket_ref}
                                </span>
                              )}
                            </div>

                            {diff?.subject && (
                              <div className="text-xs font-medium text-foreground">
                                {diff.subject}
                              </div>
                            )}

                            <div className="flex items-center gap-3 flex-wrap text-[11px] text-muted-foreground">
                              <span className="font-mono">SHA {item.source_sha.slice(0, 8)}</span>
                              {diff && (
                                <>
                                  <span>
                                    {diff.ahead} commit{diff.ahead > 1 ? "s" : ""} ·{" "}
                                    {diff.files_changed} fichier{diff.files_changed > 1 ? "s" : ""}
                                  </span>
                                  <span className="font-mono">
                                    <span className="text-emerald-400">+{diff.insertions}</span>{" "}
                                    <span className="text-rose-400">-{diff.deletions}</span>
                                  </span>
                                  {diff.files.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedDiffIds((prev) => ({
                                          ...prev,
                                          [item.id]: !prev[item.id],
                                        }))
                                      }
                                      className="text-primary hover:underline"
                                    >
                                      {expanded ? "Masquer fichiers" : "Voir fichiers"}
                                    </button>
                                  )}
                                </>
                              )}
                              <span>Soumis par {shortUser(item.requested_by)}</span>
                              <span>{formatDateTime(item.created_at)}</span>
                            </div>

                            {/* Latest CI status pill for this SHA */}
                            <div className="flex items-center gap-2 flex-wrap pt-0.5">
                              {ciRun ? (
                                <button
                                  type="button"
                                  onClick={() => openRunInDag(item.repo, ciRun.id)}
                                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] hover:bg-muted"
                                >
                                  <StatusBadge status={ciRun.status} compact />
                                  <span className="font-mono">Run #{ciRun.id}</span>
                                  {ciRun.summary && (
                                    <span className="text-muted-foreground truncate max-w-[260px]">
                                      · {ciRun.summary}
                                    </span>
                                  )}
                                </button>
                              ) : (
                                <span className="text-[11px] text-muted-foreground italic">
                                  La CI sera exécutée automatiquement après rebase sur{" "}
                                  {item.target_branch}
                                </span>
                              )}
                              {item.delete_branch && (
                                <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  suppr. branche auto
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isApproving || Boolean(item.stale)}
                              onClick={() => approveQueueItemMut.mutate({ itemId: item.id })}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              {isApproving ? (
                                <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <ShieldCheckIcon className="h-3.5 w-3.5" />
                              )}
                              Approuver &amp; Merger
                            </button>
                            <button
                              type="button"
                              disabled={cancelQueueMut.isPending}
                              onClick={() => cancelQueueMut.mutate(item.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 py-1.5 text-xs text-rose-400 hover:bg-rose-500/10"
                            >
                              <BanIcon className="h-3.5 w-3.5" />
                              Rejeter
                            </button>
                          </div>
                        </div>

                        {expanded && diff && diff.files.length > 0 && (
                          <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 font-mono text-[11px] space-y-1">
                            {diff.files.map((f) => (
                              <div
                                key={f.path}
                                className="flex items-center justify-between gap-4"
                              >
                                <span className="truncate text-foreground/90">{f.path}</span>
                                <span className="shrink-0">
                                  <span className="text-emerald-400">+{f.additions}</span>{" "}
                                  <span className="text-rose-400">-{f.deletions}</span>
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {approveQueueItemMut.isError && (
                <div className="border-t border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
                  {String(approveQueueItemMut.error)}
                </div>
              )}
            </div>

            {/* Section 2: Running / Queued FIFO Pipeline */}
            <div className="rounded-xl border border-border bg-card overflow-hidden">
              <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                <span className="text-xs font-semibold">
                  File d&apos;exécution FIFO ({runningQueueItems.length})
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Rebase → DAG CI → Fast-forward atomique sur la branche cible
                </span>
              </div>
              {runningQueueItems.length === 0 ? (
                <div className="p-5 text-xs text-muted-foreground text-center">
                  Aucun merge en cours d&apos;exécution.
                </div>
              ) : (
                <div className="divide-y divide-border/70">
                  {runningQueueItems.map((item: StryxMergeQueueItem) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="inline-flex h-5 min-w-[26px] items-center justify-center rounded-md bg-primary/15 px-1.5 font-mono text-[11px] font-semibold text-primary">
                            #{item.position ?? item.id}
                          </span>
                          <span className="font-semibold">{item.repo}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                            {item.branch}
                          </code>
                          <ArrowRightIcon className="h-3 w-3 text-muted-foreground" />
                          <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px]">
                            {item.target_branch}
                          </code>
                          <QueueStatusBadge status={item.status} compact />
                          {item.delete_branch && (
                            <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              auto-delete
                            </span>
                          )}
                          {item.source_project && (
                            <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-300">
                              {item.source_project}
                            </span>
                          )}
                          {item.ticket_ref && (
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {item.ticket_ref}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 flex-wrap text-[11px] text-muted-foreground">
                          <span className="font-mono">SHA {item.source_sha.slice(0, 8)}</span>
                          <span>Demandé par {shortUser(item.requested_by)}</span>
                          {(item.approvals ?? []).length > 0 && (
                            <span className="inline-flex items-center gap-1 text-emerald-400">
                              <ShieldCheckIcon className="h-3 w-3" />
                              Approuvé par{" "}
                              {(item.approvals ?? []).map((a) => shortUser(a.approver)).join(", ")}
                            </span>
                          )}
                          <span>Ajouté le {formatDateTime(item.created_at)}</span>
                        </div>
                        {item.detail && (
                          <div className="text-[11px] text-sky-300/90">{item.detail}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.run_id && (
                          <button
                            type="button"
                            onClick={() => openRunInDag(item.repo, item.run_id!)}
                            className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20"
                          >
                            <TerminalIcon className="h-3 w-3" />
                            Voir DAG · Run #{item.run_id}
                          </button>
                        )}
                        {item.status === "queued" && (
                          <button
                            type="button"
                            disabled={cancelQueueMut.isPending}
                            onClick={() => cancelQueueMut.mutate(item.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 px-2.5 py-1 text-xs text-rose-400 hover:bg-rose-500/10"
                          >
                            <BanIcon className="h-3 w-3" />
                            Annuler
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Recent History */}
            <div className="rounded-xl border border-border bg-card overflow-hidden">
              <div className="border-b border-border px-4 py-2.5 text-xs font-semibold text-muted-foreground">
                Historique récent ({historyQueueItems.length})
              </div>
              {historyQueueItems.length === 0 ? (
                <div className="p-5 text-xs text-muted-foreground text-center">
                  Aucun merge terminé pour le moment.
                </div>
              ) : (
                <div className="divide-y divide-border/70">
                  {historyQueueItems.map((item: StryxMergeQueueItem) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-[11px] text-muted-foreground">
                            #{item.id}
                          </span>
                          <span className="font-medium">{item.repo}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                            {item.branch}
                          </code>
                          <ArrowRightIcon className="h-3 w-3 text-muted-foreground" />
                          <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px]">
                            {item.target_branch}
                          </code>
                          <QueueStatusBadge status={item.status} compact />
                          {item.merged_sha && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400">
                              <GitCommitHorizontalIcon className="h-3 w-3" />
                              {item.merged_sha.slice(0, 8)}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 flex-wrap text-[11px] text-muted-foreground">
                          <span>Par {shortUser(item.requested_by)}</span>
                          <span>Terminé le {formatDateTime(item.finished_at ?? item.created_at)}</span>
                          <span>Durée {formatDuration(item.started_at, item.finished_at)}</span>
                        </div>
                        {item.detail && (
                          <div
                            className={cn(
                              "text-[11px] whitespace-pre-wrap break-words",
                              item.status === "failed"
                                ? "text-rose-300/90"
                                : "text-muted-foreground",
                            )}
                          >
                            {item.detail}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {item.run_id && (
                          <button
                            type="button"
                            onClick={() => openRunInDag(item.repo, item.run_id!)}
                            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted"
                          >
                            <TerminalIcon className="h-3 w-3" />
                            Logs · Run #{item.run_id}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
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
