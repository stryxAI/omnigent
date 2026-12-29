import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightIcon,
  BanIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  KeyRoundIcon,
  LayersIcon,
  Loader2Icon,
  LockIcon,
  PackageIcon,
  PencilIcon,
  PinIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TagIcon,
  TerminalIcon,
  Trash2Icon,
  UploadIcon,
  UsersIcon,
  XCircleIcon,
} from "lucide-react";
import { PageScroll } from "@/components/PageScroll";
import { CiDagGraph } from "@/components/git/CiDagGraph";
import { useDocumentTitle } from "@/lib/documentTitle";
import { useSearchParams } from "@/lib/routing";
import {
  approveStryxQueueItem,
  cancelStryxQueueItem,
  createStryxRepo,
  createStryxToken,
  deleteStryxArtifact,
  deleteStryxBranch,
  enqueueStryxMerge,
  fetchStryxArtifactDownloadUrl,
  fetchStryxQueue,
  fetchStryxRepoAccess,
  fetchStryxRepoArtifacts,
  fetchStryxRepoBranches,
  fetchStryxRepos,
  fetchStryxRunLogs,
  fetchStryxRuns,
  fetchStryxTokens,
  removeStryxRepoMember,
  revokeStryxToken,
  triggerStryxRun,
  updateStryxArtifact,
  updateStryxQueueItem,
  updateStryxRepo,
  uploadStryxArtifactFile,
  upsertStryxRepoMember,
  useStryxGitAccess,
  type StryxArtifact,
  type StryxBranch,
  type StryxCiRun,
  type StryxMergeQueueItem,
  type StryxRepo,
} from "@/lib/stryxGitApi";
import { cn } from "@/lib/utils";

type ActiveTab = "queue" | "ci" | "branches" | "artifacts" | "tokens";
type RunStatusFilter = "all" | "active" | "failed" | "passed";
type BranchFilterKind = "all" | "ci" | "queued";
type ArtifactFilterKind = "all" | "pinned" | "main";

const VALID_TABS: readonly ActiveTab[] = ["queue", "ci", "branches", "artifacts", "tokens"];
const VALID_RUN_FILTERS: readonly RunStatusFilter[] = ["all", "active", "failed", "passed"];
const VALID_BRANCH_FILTERS: readonly BranchFilterKind[] = ["all", "ci", "queued"];
const VALID_ARTIFACT_FILTERS: readonly ArtifactFilterKind[] = ["all", "pinned", "main"];

const TAB_LABELS: Record<ActiveTab, string> = {
  queue: "Merge Queue",
  ci: "Pipelines CI",
  branches: "Branches",
  artifacts: "Artefacts",
  tokens: "Tokens",
};

function parseActiveTab(raw: string | null): ActiveTab {
  if (raw && (VALID_TABS as readonly string[]).includes(raw)) {
    return raw as ActiveTab;
  }
  return "queue";
}

function parseRunStatusFilter(raw: string | null): RunStatusFilter {
  if (raw && (VALID_RUN_FILTERS as readonly string[]).includes(raw)) {
    return raw as RunStatusFilter;
  }
  return "all";
}

function parseBranchFilter(raw: string | null): BranchFilterKind {
  if (raw && (VALID_BRANCH_FILTERS as readonly string[]).includes(raw)) {
    return raw as BranchFilterKind;
  }
  return "all";
}

function parseArtifactFilter(raw: string | null): ArtifactFilterKind {
  if (raw && (VALID_ARTIFACT_FILTERS as readonly string[]).includes(raw)) {
    return raw as ArtifactFilterKind;
  }
  return "all";
}

const BRANCHES_PAGE_SIZE = 50;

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

function shortUser(userId: string): string {
  const at = userId.indexOf("@");
  return at > 0 ? userId.slice(0, at) : userId;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  const units = ["Ko", "Mo", "Go", "To"];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[u]}`;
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

interface StackedQueueRow {
  item: StryxMergeQueueItem;
  depth: number;
}

function orderStackedQueueItems(items: StryxMergeQueueItem[]): StackedQueueRow[] {
  const byKey = new Map<string, StryxMergeQueueItem>();
  for (const it of items) {
    byKey.set(`${it.repo}::${it.branch}`, it);
  }
  const childrenMap = new Map<string, StryxMergeQueueItem[]>();
  const roots: StryxMergeQueueItem[] = [];
  for (const it of items) {
    const parentKey = it.parent_branch ? `${it.repo}::${it.parent_branch}` : null;
    if (parentKey && byKey.has(parentKey)) {
      const list = childrenMap.get(parentKey) ?? [];
      list.push(it);
      childrenMap.set(parentKey, list);
    } else {
      roots.push(it);
    }
  }
  const ordered: StackedQueueRow[] = [];
  const visited = new Set<number>();
  const walk = (node: StryxMergeQueueItem, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    ordered.push({ item: node, depth });
    const kids = childrenMap.get(`${node.repo}::${node.branch}`) ?? [];
    for (const child of kids) {
      walk(child, Math.min(depth + 1, 5));
    }
  };
  for (const r of roots) {
    walk(r, 0);
  }
  for (const it of items) {
    if (!visited.has(it.id)) {
      ordered.push({ item: it, depth: 0 });
    }
  }
  return ordered;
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

function RepoStatusDot({ status }: { status?: string | null }) {
  const s = (status ?? "").toLowerCase();
  if (s === "passed") {
    return <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" title="Dernier CI : Passed" />;
  }
  if (s === "running" || s === "queued") {
    return (
      <span
        className="h-2 w-2 rounded-full bg-sky-400 animate-pulse shrink-0"
        title="CI en cours"
      />
    );
  }
  if (s === "failed" || s === "timeout") {
    return <span className="h-2 w-2 rounded-full bg-rose-400 shrink-0" title="Dernier CI : Échec" />;
  }
  return <span className="h-2 w-2 rounded-full bg-zinc-600 shrink-0" title="Aucun run CI" />;
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-background/60 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
      title="Copier"
    >
      {copied ? <CheckIcon className="h-3 w-3 text-emerald-400" /> : <CopyIcon className="h-3 w-3" />}
      {label ? <span>{copied ? "Copié" : label}</span> : null}
    </button>
  );
}

export function GitCiPage() {
  const hasAccess = useStryxGitAccess();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  // URL-backed navigation & view state (shareable links + browser Back/Forward)
  const activeTab = parseActiveTab(searchParams.get("tab"));
  const selectedRepoName = searchParams.get("repo")?.trim() || null;
  const rawRunParam = searchParams.get("run");
  const selectedRunId =
    rawRunParam && /^\d+$/.test(rawRunParam) ? Number.parseInt(rawRunParam, 10) : null;
  const selectedJobName = searchParams.get("job")?.trim() || null;
  const showRepoAccess = searchParams.get("access") === "1";
  const runStatusFilter =
    activeTab === "ci" ? parseRunStatusFilter(searchParams.get("filter")) : "all";
  const branchFilter =
    activeTab === "branches" ? parseBranchFilter(searchParams.get("filter")) : "all";
  const artifactFilter =
    activeTab === "artifacts" ? parseArtifactFilter(searchParams.get("filter")) : "all";

  const patchUrl = useCallback(
    (
      updates: Record<string, string | number | boolean | null | undefined>,
      opts?: { replace?: boolean },
    ) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(updates)) {
            if (v === null || v === undefined || v === "" || v === false) {
              next.delete(k);
            } else {
              next.set(k, v === true ? "1" : String(v));
            }
          }
          return next;
        },
        { replace: opts?.replace ?? false },
      );
    },
    [setSearchParams],
  );

  const setActiveTab = useCallback(
    (tab: ActiveTab, extra?: Record<string, string | number | boolean | null | undefined>) => {
      patchUrl({
        tab,
        // Clear tab-specific params when switching tabs
        run: tab === "ci" ? undefined : null,
        job: tab === "ci" ? undefined : null,
        filter: null,
        ...(tab === "tokens" ? { access: null } : {}),
        ...extra,
      });
    },
    [patchUrl],
  );

  const setSelectedRepoName = useCallback(
    (repo: string | null) => {
      patchUrl({ repo, run: null, job: null, access: null });
    },
    [patchUrl],
  );

  const setSelectedRunId = useCallback(
    (runId: number | null) => {
      patchUrl({ run: runId, job: null });
    },
    [patchUrl],
  );

  const setSelectedJobName = useCallback(
    (job: string | null) => {
      patchUrl({ job });
    },
    [patchUrl],
  );

  const setShowRepoAccess = useCallback(
    (val: boolean | ((prev: boolean) => boolean)) => {
      const nextVal = typeof val === "function" ? val(showRepoAccess) : val;
      patchUrl({ access: nextVal ? "1" : null }, { replace: true });
    },
    [patchUrl, showRepoAccess],
  );

  const setRunStatusFilter = useCallback(
    (f: RunStatusFilter) => {
      patchUrl({ filter: f === "all" ? null : f }, { replace: true });
    },
    [patchUrl],
  );

  const setBranchFilter = useCallback(
    (f: BranchFilterKind) => {
      patchUrl({ filter: f === "all" ? null : f }, { replace: true });
    },
    [patchUrl],
  );

  const setArtifactFilter = useCallback(
    (f: ArtifactFilterKind) => {
      patchUrl({ filter: f === "all" ? null : f }, { replace: true });
    },
    [patchUrl],
  );

  const docTitle = selectedRepoName
    ? `${selectedRepoName} · ${TAB_LABELS[activeTab]} — Git & CI`
    : `${TAB_LABELS[activeTab]} — Git & CI`;
  useDocumentTitle(docTitle);

  const [repoSearch, setRepoSearch] = useState("");
  const [runSearch, setRunSearch] = useState("");
  const [branchSearch, setBranchSearch] = useState("");
  const [branchOffset, setBranchOffset] = useState(0);
  const [confirmDeleteBranch, setConfirmDeleteBranch] = useState<string | null>(null);

  // Create Repo modal state
  const [showCreateRepo, setShowCreateRepo] = useState(false);
  const [newRepoName, setNewRepoName] = useState("");
  const [newRepoVisibility, setNewRepoVisibility] = useState<"internal" | "private">("internal");

  // Repo access drawer state
  const [memberUserId, setMemberUserId] = useState("");
  const [memberRole, setMemberRole] = useState<"read" | "write" | "admin">("write");

  // Trigger CI inline panel (in Branches tab)
  const [triggerTarget, setTriggerTarget] = useState<{
    repo: StryxRepo;
    branch: StryxBranch;
  } | null>(null);
  const [selectedJobsToRun, setSelectedJobsToRun] = useState<string[]>([]);
  const [runAllJobs, setRunAllJobs] = useState(false);

  // Merge Queue submit / approval state
  const [queueTarget, setQueueTarget] = useState<{
    repo: StryxRepo;
    branch: StryxBranch;
  } | null>(null);
  const [queueDeleteBranch, setQueueDeleteBranch] = useState(true);
  const [queueParentBranch, setQueueParentBranch] = useState("");
  const [queueTicketRef, setQueueTicketRef] = useState("");
  const [queueTitle, setQueueTitle] = useState("");
  const [queueDescription, setQueueDescription] = useState("");
  const [queueStrategy, setQueueStrategy] = useState<"squash" | "rebase">("squash");
  const [approvingQueueId, setApprovingQueueId] = useState<number | null>(null);
  const [expandedDiffIds, setExpandedDiffIds] = useState<Record<number, boolean>>({});
  const [expandedCommitIds, setExpandedCommitIds] = useState<Record<number, boolean>>({});
  const [editingQueueId, setEditingQueueId] = useState<number | null>(null);
  const [editQueueTitle, setEditQueueTitle] = useState("");
  const [editQueueDesc, setEditQueueDesc] = useState("");
  const [editQueueStrategy, setEditQueueStrategy] = useState<"squash" | "rebase">("squash");

  // PAT state
  const [newTokenLabel, setNewTokenLabel] = useState("laptop");
  const [createdTokenSecret, setCreatedTokenSecret] = useState<string | null>(null);

  // Artifacts tab state
  const [artifactSearch, setArtifactSearch] = useState("");
  const [showUploadArtifact, setShowUploadArtifact] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState("");
  const [uploadRef, setUploadRef] = useState("");
  const [uploadPinned, setUploadPinned] = useState(true);
  const [uploadProgress, setUploadProgress] = useState<{
    pct: number;
    stage: "hashing" | "uploading" | "committing";
  } | null>(null);
  const [uploadStatusMsg, setUploadStatusMsg] = useState<string | null>(null);
  const [downloadingArtifactId, setDownloadingArtifactId] = useState<number | null>(null);

  const reposQuery = useQuery({
    queryKey: ["stryx-git-repos"],
    enabled: hasAccess,
    queryFn: fetchStryxRepos,
    staleTime: 10_000,
    refetchInterval: 20_000,
  });

  const repos = useMemo(() => reposQuery.data ?? [], [reposQuery.data]);

  // Effective repo for the Branches tab (always needs a single repo selected)
  const effectiveBranchesRepoName = useMemo(() => {
    if (selectedRepoName && repos.some((r) => r.name === selectedRepoName)) {
      return selectedRepoName;
    }
    return repos[0]?.name ?? null;
  }, [selectedRepoName, repos]);

  const selectedRepoObj: StryxRepo | null = useMemo(() => {
    const targetName =
      activeTab === "branches" || activeTab === "artifacts"
        ? effectiveBranchesRepoName
        : selectedRepoName;
    if (!targetName) return null;
    return repos.find((r) => r.name === targetName) ?? null;
  }, [activeTab, effectiveBranchesRepoName, selectedRepoName, repos]);

  const visibleRailRepos = useMemo(() => {
    const q = repoSearch.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((r) => r.name.toLowerCase().includes(q));
  }, [repos, repoSearch]);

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
    queryKey: ["stryx-git-runs", selectedRepoName ?? "all"],
    enabled: hasAccess && activeTab === "ci",
    queryFn: () =>
      fetchStryxRuns({
        repo: selectedRepoName ?? undefined,
        limit: 50,
      }),
    refetchInterval: (q) => {
      const runs = q.state.data ?? [];
      const anyActive = runs.some((r) => r.status === "queued" || r.status === "running");
      return anyActive ? 3_000 : 20_000;
    },
  });

  const branchesQuery = useQuery({
    queryKey: [
      "stryx-git-branches",
      effectiveBranchesRepoName ?? "__none__",
      branchSearch.trim(),
      branchFilter,
      branchOffset,
    ],
    enabled: hasAccess && activeTab === "branches" && effectiveBranchesRepoName != null,
    queryFn: () =>
      fetchStryxRepoBranches(effectiveBranchesRepoName!, {
        q: branchSearch.trim() || undefined,
        filter: branchFilter,
        limit: BRANCHES_PAGE_SIZE,
        offset: branchOffset,
      }),
    staleTime: 5_000,
  });

  const tokensQuery = useQuery({
    queryKey: ["stryx-git-tokens"],
    enabled: hasAccess && activeTab === "tokens",
    queryFn: fetchStryxTokens,
  });

  const repoAccessQuery = useQuery({
    queryKey: ["stryx-git-repo-access", selectedRepoObj?.name ?? "__none__"],
    enabled: hasAccess && showRepoAccess && selectedRepoObj != null,
    queryFn: () => fetchStryxRepoAccess(selectedRepoObj!.name),
  });

  const artifactsQuery = useQuery({
    queryKey: ["stryx-git-artifacts", effectiveBranchesRepoName ?? "__none__"],
    enabled: hasAccess && activeTab === "artifacts" && effectiveBranchesRepoName != null,
    queryFn: () => fetchStryxRepoArtifacts(effectiveBranchesRepoName!, { limit: 150 }),
    staleTime: 10_000,
  });

  const allQueueItems = useMemo(() => queueQuery.data ?? [], [queueQuery.data]);
  const filteredQueueItems = useMemo(
    () =>
      selectedRepoName
        ? allQueueItems.filter((it) => it.repo === selectedRepoName)
        : allQueueItems,
    [allQueueItems, selectedRepoName],
  );
  const awaitingApprovalItems = useMemo(
    () => filteredQueueItems.filter((it) => it.status === "awaiting_approval"),
    [filteredQueueItems],
  );
  const orderedAwaitingRows = useMemo(
    () => orderStackedQueueItems(awaitingApprovalItems),
    [awaitingApprovalItems],
  );
  const runningQueueItems = useMemo(
    () => filteredQueueItems.filter((it) => isQueueRunningStatus(it.status)),
    [filteredQueueItems],
  );
  const orderedRunningRows = useMemo(
    () => orderStackedQueueItems(runningQueueItems),
    [runningQueueItems],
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
  const filteredRuns = useMemo(() => {
    const needle = runSearch.trim().toLowerCase();
    return runs.filter((r) => {
      if (runStatusFilter === "active" && r.status !== "running" && r.status !== "queued") {
        return false;
      }
      if (runStatusFilter === "failed" && r.status !== "failed" && r.status !== "timeout") {
        return false;
      }
      if (runStatusFilter === "passed" && r.status !== "passed") {
        return false;
      }
      if (needle) {
        const hay = `${r.id} ${r.repo} ${r.branch} ${r.sha} ${r.summary ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [runs, runStatusFilter, runSearch]);

  const activeRun: StryxCiRun | null = useMemo(() => {
    if (selectedRunId != null) {
      const exact = runs.find((r) => r.id === selectedRunId);
      if (exact) return exact;
    }
    return filteredRuns[0] ?? runs[0] ?? null;
  }, [runs, filteredRuns, selectedRunId]);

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
    enabled: hasAccess && activeTab === "ci" && activeRun != null,
    queryFn: () => fetchStryxRunLogs(activeRun!.id, effectiveJobName),
    refetchInterval:
      activeRun && (activeRun.status === "running" || activeRun.status === "queued")
        ? 3_000
        : false,
  });

  const createRepoMut = useMutation({
    mutationFn: createStryxRepo,
    onSuccess: (created) => {
      setShowCreateRepo(false);
      setNewRepoName("");
      setNewRepoVisibility("internal");
      setSelectedRepoName(created.name);
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
    },
  });

  const updateRepoMut = useMutation({
    mutationFn: ({
      repo,
      visibility,
      protected_branches,
    }: {
      repo: string;
      visibility?: "internal" | "private";
      protected_branches?: string;
    }) => updateStryxRepo(repo, { visibility, protected_branches }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repo-access"] });
    },
  });

  const upsertMemberMut = useMutation({
    mutationFn: ({
      repo,
      user_id,
      role,
    }: {
      repo: string;
      user_id: string;
      role: "read" | "write" | "admin";
    }) => upsertStryxRepoMember(repo, { user_id, role }),
    onSuccess: () => {
      setMemberUserId("");
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repo-access"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
    },
  });

  const removeMemberMut = useMutation({
    mutationFn: ({ repo, userId }: { repo: string; userId: string }) =>
      removeStryxRepoMember(repo, userId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repo-access"] });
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
      patchUrl({
        repo: created.repo,
        tab: "ci",
        run: created.id,
        job: null,
        filter: null,
      });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-runs"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
    },
  });

  const enqueueMergeMut = useMutation({
    mutationFn: ({
      repo,
      branch,
      delete_branch,
      parent_branch,
      title,
      description,
      merge_strategy,
      ticket_ref,
    }: {
      repo: string;
      branch: string;
      delete_branch: boolean;
      parent_branch?: string;
      title?: string;
      description?: string;
      merge_strategy?: "squash" | "rebase";
      ticket_ref?: string;
    }) =>
      enqueueStryxMerge(repo, {
        branch,
        delete_branch,
        parent_branch: parent_branch?.trim() || undefined,
        title: title?.trim() || undefined,
        description: description?.trim() || undefined,
        merge_strategy: merge_strategy ?? "squash",
        ticket_ref: ticket_ref?.trim() || undefined,
      }),
    onSuccess: () => {
      setQueueTarget(null);
      setQueueParentBranch("");
      setQueueTicketRef("");
      setQueueTitle("");
      setQueueDescription("");
      setQueueStrategy("squash");
      setActiveTab("queue");
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-queue"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-branches"] });
    },
  });

  const updateQueueItemMut = useMutation({
    mutationFn: ({
      itemId,
      title,
      description,
      merge_strategy,
    }: {
      itemId: number;
      title: string;
      description: string;
      merge_strategy: "squash" | "rebase";
    }) => updateStryxQueueItem(itemId, { title, description, merge_strategy }),
    onSuccess: () => {
      setEditingQueueId(null);
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-queue"] });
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
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-branches"] });
    },
  });

  const cancelQueueMut = useMutation({
    mutationFn: cancelStryxQueueItem,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-queue"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-branches"] });
    },
  });

  const deleteBranchMut = useMutation({
    mutationFn: ({ repo, branch }: { repo: string; branch: string }) =>
      deleteStryxBranch(repo, branch),
    onSuccess: () => {
      setConfirmDeleteBranch(null);
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-branches"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-queue"] });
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

  const filteredArtifacts = useMemo(() => {
    const all = artifactsQuery.data?.artifacts ?? [];
    const defBranch = selectedRepoObj?.default_branch ?? "main";
    const q = artifactSearch.trim().toLowerCase();
    return all.filter((a) => {
      if (artifactFilter === "pinned" && !a.pinned && !a.ref) return false;
      if (artifactFilter === "main" && a.branch !== defBranch) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        (a.ref ?? "").toLowerCase().includes(q) ||
        (a.branch ?? "").toLowerCase().includes(q) ||
        (a.job_name ?? "").toLowerCase().includes(q) ||
        a.sha256.toLowerCase().includes(q)
      );
    });
  }, [artifactsQuery.data, artifactFilter, artifactSearch, selectedRepoObj]);

  const handleDownloadArtifact = async (art: StryxArtifact) => {
    setDownloadingArtifactId(art.id);
    try {
      const { download_url } = await fetchStryxArtifactDownloadUrl(art.repo, art.id);
      const a = document.createElement("a");
      a.href = download_url;
      a.rel = "noopener noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setUploadStatusMsg(`Erreur de téléchargement : ${String(err)}`);
    } finally {
      setDownloadingArtifactId(null);
    }
  };

  const uploadArtifactMut = useMutation({
    mutationFn: ({
      repo,
      file,
      name,
      ref,
      pinned,
    }: {
      repo: string;
      file: File;
      name: string;
      ref?: string;
      pinned?: boolean;
    }) =>
      uploadStryxArtifactFile({
        repo,
        file,
        name,
        ref,
        pinned,
        onProgress: (pct, stage) => setUploadProgress({ pct, stage }),
      }),
    onSuccess: ({ artifact, deduplicated }) => {
      setUploadProgress(null);
      setUploadFile(null);
      setUploadName("");
      setUploadRef("");
      setShowUploadArtifact(false);
      setUploadStatusMsg(
        deduplicated
          ? `Artefact #${artifact.id} (${artifact.name}) enregistré instantanément (dédupliqué SHA-256 sur S3).`
          : `Artefact #${artifact.id} (${artifact.name}, ${formatBytes(artifact.size_bytes)}) envoyé vers OVH S3.`,
      );
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-artifacts"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
    },
    onError: () => {
      setUploadProgress(null);
    },
  });

  const updateArtifactMut = useMutation({
    mutationFn: ({
      repo,
      artifactId,
      pinned,
      ref,
    }: {
      repo: string;
      artifactId: number;
      pinned?: boolean;
      ref?: string;
    }) => updateStryxArtifact(repo, artifactId, { pinned, ref }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-artifacts"] });
    },
  });

  const deleteArtifactMut = useMutation({
    mutationFn: ({ repo, artifactId }: { repo: string; artifactId: number }) =>
      deleteStryxArtifact(repo, artifactId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-artifacts"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
      void queryClient.invalidateQueries({ queryKey: ["stryx-git-runs"] });
    },
  });

  const openRunInDag = (repo: string, runId: number) => {
    setRunSearch("");
    patchUrl({
      repo,
      tab: "ci",
      run: runId,
      job: null,
      filter: null,
      access: null,
    });
  };

  const selectRepoFromRail = (name: string | null) => {
    setBranchOffset(0);
    setConfirmDeleteBranch(null);
    setTriggerTarget(null);
    setQueueTarget(null);
    const nextTab =
      name === null && (activeTab === "branches" || activeTab === "artifacts")
        ? "queue"
        : activeTab;
    patchUrl({
      repo: name,
      tab: nextTab,
      run: null,
      job: null,
      access: null,
      filter: nextTab !== activeTab ? null : undefined,
    });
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

  const branchesPage = branchesQuery.data;
  const pageBranches = branchesPage?.branches ?? [];
  const totalFilteredBranches = branchesPage?.filtered ?? 0;
  const hasPrevBranchesPage = branchOffset > 0;
  const hasNextBranchesPage = branchOffset + BRANCHES_PAGE_SIZE < totalFilteredBranches;

  return (
    <PageScroll maxWidthClassName="max-w-[1800px]" contentClassName="px-4 sm:px-6">
      <div className="py-3 space-y-4">
        {/* Top Navigation Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <GitBranchIcon className="h-5 w-5 text-primary" />
              <h1 className="text-lg font-semibold tracking-tight">Git &amp; CI</h1>
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-400">
                Aperçu privé
              </span>
            </div>

            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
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
                    title="Merges en cours"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
                    {totalRunningQueueCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("ci")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors",
                  activeTab === "ci"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <LayersIcon className="h-3.5 w-3.5" />
                Pipelines CI
              </button>

              <button
                type="button"
                onClick={() => {
                  const targetRepo = selectedRepoName ?? repos[0]?.name ?? null;
                  setActiveTab("branches", { repo: targetRepo });
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors",
                  activeTab === "branches"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <GitBranchIcon className="h-3.5 w-3.5" />
                Branches
                {selectedRepoObj?.branch_count != null && (
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {selectedRepoObj.branch_count}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  const targetRepo = selectedRepoName ?? repos[0]?.name ?? null;
                  setActiveTab("artifacts", { repo: targetRepo });
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors",
                  activeTab === "artifacts"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <PackageIcon className="h-3.5 w-3.5" />
                Artefacts
                {(selectedRepoObj?.artifact_count ?? 0) > 0 && (
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {selectedRepoObj?.artifact_count}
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
                Tokens
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void reposQuery.refetch();
                void queueQuery.refetch();
                if (activeTab === "ci") void runsQuery.refetch();
                if (activeTab === "branches") void branchesQuery.refetch();
                if (activeTab === "artifacts") void artifactsQuery.refetch();
                if (activeTab === "tokens") void tokensQuery.refetch();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted transition-colors"
            >
              <RefreshCwIcon
                className={cn(
                  "h-3.5 w-3.5",
                  (reposQuery.isFetching ||
                    runsQuery.isFetching ||
                    queueQuery.isFetching ||
                    branchesQuery.isFetching ||
                    artifactsQuery.isFetching) &&
                    "animate-spin",
                )}
              />
              Actualiser
            </button>
            <button
              type="button"
              onClick={() => setShowCreateRepo((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 transition-opacity"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Nouveau dépôt
            </button>
          </div>
        </header>

        {/* Create Repo Inline Drawer */}
        {showCreateRepo && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newRepoName.trim()) return;
              createRepoMut.mutate({
                name: newRepoName.trim(),
                visibility: newRepoVisibility,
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
              <select
                value={newRepoVisibility}
                onChange={(e) =>
                  setNewRepoVisibility(e.target.value === "private" ? "private" : "internal")
                }
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
              >
                <option value="internal">Interne (tous les @stryx.ai)</option>
                <option value="private">Privé (membres explicites uniquement)</option>
              </select>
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

        {activeTab === "tokens" ? (
          /* Tokens Tab */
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
        ) : (
          /* Master-Detail Workspace: Compact Repo Rail + Focused Main Pane */
          <div className="flex flex-col lg:flex-row gap-4 items-start">
            {/* Left Compact Repository Rail */}
            <aside className="w-full lg:w-[256px] shrink-0 rounded-xl border border-border bg-card overflow-hidden">
              <div className="border-b border-border px-3 py-2.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-foreground inline-flex items-center gap-1.5">
                    <FolderGit2Icon className="h-3.5 w-3.5 text-muted-foreground" />
                    Dépôts ({repos.length})
                  </span>
                </div>
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    value={repoSearch}
                    onChange={(e) => setRepoSearch(e.target.value)}
                    placeholder="Filtrer un dépôt..."
                    className="w-full rounded-lg border border-border bg-background pl-8 pr-2.5 py-1 text-xs placeholder:text-muted-foreground/70 focus:outline-none focus:border-primary"
                  />
                </div>
              </div>

              <div className="p-1.5 space-y-0.5 max-h-[calc(100vh-230px)] overflow-y-auto">
                {activeTab !== "branches" && activeTab !== "artifacts" && (
                  <button
                    type="button"
                    onClick={() => selectRepoFromRail(null)}
                    className={cn(
                      "w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors text-left",
                      selectedRepoName === null
                        ? "bg-primary/15 text-foreground font-medium"
                        : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    <span className="truncate">Tous les dépôts</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {totalAwaitingCount > 0 && (
                        <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                          {totalAwaitingCount}
                        </span>
                      )}
                      {totalRunningQueueCount > 0 && (
                        <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                          {totalRunningQueueCount}
                        </span>
                      )}
                    </div>
                  </button>
                )}

                {activeTab !== "branches" && activeTab !== "artifacts" && (
                  <div className="my-1 border-t border-border/60" />
                )}

                {reposQuery.isLoading ? (
                  <div className="p-3 text-xs text-muted-foreground flex items-center gap-2">
                    <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                    Chargement...
                  </div>
                ) : visibleRailRepos.length === 0 ? (
                  <div className="p-3 text-xs text-muted-foreground text-center">
                    Aucun dépôt trouvé.
                  </div>
                ) : (
                  visibleRailRepos.map((repo) => {
                    const isSelected =
                      activeTab === "branches" || activeTab === "artifacts"
                        ? effectiveBranchesRepoName === repo.name
                        : selectedRepoName === repo.name;
                    const awaitCnt = repo.awaiting_approval_count ?? 0;
                    const runCnt = repo.running_queue_count ?? 0;
                    return (
                      <button
                        key={repo.name}
                        type="button"
                        onClick={() => selectRepoFromRail(repo.name)}
                        className={cn(
                          "w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors text-left",
                          isSelected
                            ? "bg-primary/15 text-foreground font-medium ring-1 ring-primary/30"
                            : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                        )}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <RepoStatusDot status={repo.latest_run?.status} />
                          <span className="truncate font-mono text-[12px]">{repo.name}</span>
                          {repo.visibility === "private" && (
                            <LockIcon
                              className="h-3 w-3 text-amber-400 shrink-0"
                              aria-label="Dépôt privé"
                            />
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {awaitCnt > 0 && (
                            <span
                              className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
                              title={`${awaitCnt} branche(s) à approuver`}
                            >
                              {awaitCnt}
                            </span>
                          )}
                          {runCnt > 0 && (
                            <span
                              className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300"
                              title={`${runCnt} merge(s) en cours`}
                            >
                              {runCnt}
                            </span>
                          )}
                          {repo.branch_count != null && (
                            <span
                              className="font-mono text-[10px] text-muted-foreground/80"
                              title={`${repo.branch_count} branches`}
                            >
                              {repo.branch_count}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right Main Pane */}
            <div className="min-w-0 flex-1 space-y-4 w-full">
              {/* Compact 1-line Selected Repo Context Bar */}
              {selectedRepoObj && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5">
                    <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                      <span className="font-mono font-semibold text-sm">
                        {selectedRepoObj.name}
                      </span>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
                          selectedRepoObj.visibility === "private"
                            ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                            : "border-sky-500/30 bg-sky-500/10 text-sky-300",
                        )}
                        title={
                          selectedRepoObj.visibility === "private"
                            ? "Privé : seuls les admins et membres explicites y ont accès"
                            : "Interne : tous les membres @stryx.ai y ont accès (guests bloqués sauf exception)"
                        }
                      >
                        {selectedRepoObj.visibility === "private" ? (
                          <LockIcon className="h-2.5 w-2.5" />
                        ) : (
                          <UsersIcon className="h-2.5 w-2.5" />
                        )}
                        {selectedRepoObj.visibility === "private" ? "Privé" : "Interne"}
                        {(selectedRepoObj.member_count ?? 0) > 0 && (
                          <span className="opacity-80">+{selectedRepoObj.member_count}</span>
                        )}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground"
                        title="Branches protégées (merge uniquement via Merge Queue)"
                      >
                        <ShieldCheckIcon className="h-2.5 w-2.5" />
                        {selectedRepoObj.protected_branches}
                      </span>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <code className="truncate max-w-[340px] text-[11px] text-muted-foreground bg-muted/40 px-2 py-0.5 rounded">
                          {selectedRepoObj.clone_url}
                        </code>
                        <CopyButton text={selectedRepoObj.clone_url} />
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {selectedRepoObj.latest_run && (
                        <button
                          type="button"
                          onClick={() =>
                            openRunInDag(selectedRepoObj.name, selectedRepoObj.latest_run!.id)
                          }
                          title={`Ouvrir le dernier run CI (#${selectedRepoObj.latest_run.id})`}
                        >
                          <StatusBadge status={selectedRepoObj.latest_run.status} compact />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowRepoAccess((v) => !v)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors",
                          showRepoAccess
                            ? "border-primary bg-primary/15 text-primary"
                            : "border-border bg-background hover:bg-muted",
                        )}
                      >
                        <UsersIcon className="h-3 w-3" />
                        Accès
                      </button>
                      {activeTab !== "branches" && (
                        <button
                          type="button"
                          onClick={() => setActiveTab("branches")}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted"
                        >
                          <GitBranchIcon className="h-3 w-3" />
                          Branches ({selectedRepoObj.branch_count ?? 0})
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Inline Repo Access Drawer */}
                  {showRepoAccess && (
                    <div className="rounded-xl border border-border bg-card p-4 space-y-4 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-sm">
                            Accès au dépôt <code>{selectedRepoObj.name}</code>
                          </div>
                          <p className="text-muted-foreground mt-0.5">
                            Annuaire partagé avec Stryx OS (Slack / Omnigent) — droits gérés
                            indépendamment des projets.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowRepoAccess(false)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          Fermer
                        </button>
                      </div>

                      {repoAccessQuery.isLoading ? (
                        <div className="flex items-center gap-2 text-muted-foreground py-2">
                          <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                          Chargement des accès...
                        </div>
                      ) : repoAccessQuery.data ? (
                        <div className="space-y-4">
                          {/* Visibility toggle */}
                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
                            <div className="space-y-0.5">
                              <div className="font-medium">Visibilité par défaut</div>
                              <div className="text-[11px] text-muted-foreground">
                                {repoAccessQuery.data.visibility === "private"
                                  ? "Privé : seuls les admins et les membres ci-dessous peuvent accéder au code."
                                  : "Interne : tous les membres @stryx.ai ont accès R/W sur les branches de travail ; les guests externes sont bloqués sauf ajout ci-dessous."}
                              </div>
                            </div>
                            {repoAccessQuery.data.can_manage && (
                              <div className="inline-flex rounded-lg border border-border bg-background p-0.5">
                                <button
                                  type="button"
                                  disabled={updateRepoMut.isPending}
                                  onClick={() =>
                                    updateRepoMut.mutate({
                                      repo: selectedRepoObj.name,
                                      visibility: "internal",
                                    })
                                  }
                                  className={cn(
                                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                                    repoAccessQuery.data.visibility === "internal"
                                      ? "bg-sky-500/20 text-sky-300"
                                      : "text-muted-foreground hover:text-foreground",
                                  )}
                                >
                                  Interne (@stryx.ai)
                                </button>
                                <button
                                  type="button"
                                  disabled={updateRepoMut.isPending}
                                  onClick={() =>
                                    updateRepoMut.mutate({
                                      repo: selectedRepoObj.name,
                                      visibility: "private",
                                    })
                                  }
                                  className={cn(
                                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                                    repoAccessQuery.data.visibility === "private"
                                      ? "bg-amber-500/20 text-amber-300"
                                      : "text-muted-foreground hover:text-foreground",
                                  )}
                                >
                                  Privé
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Explicit Members / Guests */}
                          <div className="space-y-2.5">
                            <div className="font-medium">
                              Accès nominatifs ({repoAccessQuery.data.members.length})
                            </div>

                            {repoAccessQuery.data.can_manage && (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  if (!memberUserId.trim()) return;
                                  upsertMemberMut.mutate({
                                    repo: selectedRepoObj.name,
                                    user_id: memberUserId.trim(),
                                    role: memberRole,
                                  });
                                }}
                                className="flex flex-wrap items-center gap-2"
                              >
                                <select
                                  value={memberUserId}
                                  onChange={(e) => setMemberUserId(e.target.value)}
                                  className="min-w-[220px] flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                                  required
                                >
                                  <option value="">Sélectionner un utilisateur Stryx OS...</option>
                                  {repoAccessQuery.data.directory_users.map((u) => (
                                    <option key={u.user_id} value={u.user_id}>
                                      {u.user_id}
                                      {u.is_guest ? " (Guest)" : u.is_admin ? " (Admin)" : ""}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={memberRole}
                                  onChange={(e) =>
                                    setMemberRole(
                                      e.target.value === "read" || e.target.value === "admin"
                                        ? e.target.value
                                        : "write",
                                    )
                                  }
                                  className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                                >
                                  <option value="read">Lecture seule</option>
                                  <option value="write">Écriture (branches)</option>
                                  <option value="admin">Admin dépôt</option>
                                </select>
                                <button
                                  type="submit"
                                  disabled={upsertMemberMut.isPending || !memberUserId}
                                  className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                                >
                                  <PlusIcon className="h-3.5 w-3.5" />
                                  Ajouter
                                </button>
                              </form>
                            )}

                            {repoAccessQuery.data.members.length === 0 ? (
                              <div className="text-[11px] text-muted-foreground italic">
                                Aucune exception nominative configurée sur ce dépôt.
                              </div>
                            ) : (
                              <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                                {repoAccessQuery.data.members.map((m) => (
                                  <div
                                    key={m.user_id}
                                    className="flex items-center justify-between gap-2 px-3 py-2"
                                  >
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono">{m.user_id}</span>
                                      <span
                                        className={cn(
                                          "rounded px-1.5 py-0.5 text-[10px] font-medium",
                                          m.role === "admin"
                                            ? "bg-amber-500/15 text-amber-300"
                                            : m.role === "write"
                                              ? "bg-emerald-500/15 text-emerald-300"
                                              : "bg-muted text-muted-foreground",
                                        )}
                                      >
                                        {m.role === "admin"
                                          ? "Admin dépôt"
                                          : m.role === "write"
                                            ? "Écriture"
                                            : "Lecture"}
                                      </span>
                                    </div>
                                    {repoAccessQuery.data.can_manage && (
                                      <button
                                        type="button"
                                        disabled={removeMemberMut.isPending}
                                        onClick={() =>
                                          removeMemberMut.mutate({
                                            repo: selectedRepoObj.name,
                                            userId: m.user_id,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-400 hover:bg-rose-500/10"
                                      >
                                        <Trash2Icon className="h-3 w-3" />
                                        Retirer
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 1: MERGE QUEUE */}
              {activeTab === "queue" && (
                <section className="space-y-4">
                  {/* Awaiting Human Approval */}
                  <div className="rounded-xl border border-amber-500/40 bg-card overflow-hidden">
                    <div className="flex items-center justify-between gap-2 border-b border-border bg-amber-500/[0.05] px-4 py-2.5">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                        <ShieldCheckIcon className="h-3.5 w-3.5" />
                        En attente d&apos;approbation ({awaitingApprovalItems.length})
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {selectedRepoName ? `Dépôt : ${selectedRepoName}` : "Tous les dépôts"} · 1
                        clic pour valider et lancer le merge
                      </span>
                    </div>
                    {queueQuery.isLoading ? (
                      <div className="p-5 text-xs text-muted-foreground flex items-center gap-2">
                        <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                        Chargement...
                      </div>
                    ) : awaitingApprovalItems.length === 0 ? (
                      <div className="p-6 text-xs text-muted-foreground text-center">
                        Aucune branche en attente d&apos;approbation
                        {selectedRepoName ? ` sur ${selectedRepoName}` : ""}. Soumets une branche
                        depuis un pod agentiel ou via l&apos;onglet{" "}
                        <button
                          type="button"
                          onClick={() => {
                            const targetRepo = selectedRepoName ?? repos[0]?.name ?? null;
                            setActiveTab("branches", { repo: targetRepo });
                          }}
                          className="text-primary hover:underline"
                        >
                          Branches
                        </button>
                        .
                      </div>
                    ) : (
                      <div className="divide-y divide-border/70">
                        {orderedAwaitingRows.map(({ item, depth }) => {
                          const diff = item.diff_summary;
                          const expanded = Boolean(expandedDiffIds[item.id]);
                          const ciRun = item.latest_ci_run;
                          const isApproving = approvingQueueId === item.id;
                          const diffBase = diff?.diff_base ?? item.target_branch;
                          const isIncrementalDiff = Boolean(
                            diffBase && diffBase !== item.target_branch,
                          );
                          const parentFailed =
                            item.parent_status === "failed" ||
                            item.parent_status === "cancelled" ||
                            item.parent_status === "missing";
                          return (
                            <div
                              key={item.id}
                              className={cn(
                                "px-4 py-3.5 text-xs space-y-2.5",
                                depth > 0 && "bg-primary/[0.025]",
                              )}
                              style={depth > 0 ? { paddingLeft: `${16 + depth * 22}px` } : undefined}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    {depth > 0 && (
                                      <span
                                        className="font-mono text-xs text-primary/70 select-none"
                                        title={`Empilée sur ${item.parent_branch}`}
                                      >
                                        └─
                                      </span>
                                    )}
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
                                    {item.parent_branch && (
                                      <span
                                        className={cn(
                                          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] border",
                                          parentFailed
                                            ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                                            : "border-sky-500/30 bg-sky-500/10 text-sky-300",
                                        )}
                                        title={item.blocked_reason ?? `Branche parente : ${item.parent_branch}`}
                                      >
                                        <LayersIcon className="h-2.5 w-2.5" />
                                        sur {item.parent_branch}
                                      </span>
                                    )}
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

                                  {(item.title || diff?.subject) && (
                                    <div className="text-xs font-medium text-foreground">
                                      {item.title || diff?.subject}
                                    </div>
                                  )}

                                  {item.description && editingQueueId !== item.id && (
                                    <div className="rounded-lg border border-border/70 bg-background/70 px-3 py-2 text-[11px] leading-relaxed text-foreground/90 whitespace-pre-wrap">
                                      {item.description}
                                    </div>
                                  )}

                                  <div className="flex items-center gap-3 flex-wrap text-[11px] text-muted-foreground">
                                    <span className="font-mono">
                                      SHA {item.source_sha.slice(0, 8)}
                                    </span>
                                    {diff && (
                                      <>
                                        {isIncrementalDiff && (
                                          <span className="rounded bg-sky-500/10 border border-sky-500/30 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                                            diff vs {diffBase}
                                          </span>
                                        )}
                                        <span>
                                          {diff.ahead} commit{diff.ahead > 1 ? "s" : ""} ·{" "}
                                          {diff.files_changed} fichier
                                          {diff.files_changed > 1 ? "s" : ""}
                                        </span>
                                        <span className="font-mono">
                                          <span className="text-emerald-400">
                                            +{diff.insertions}
                                          </span>{" "}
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
                                        {(diff.commits?.length ?? 0) > 0 && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setExpandedCommitIds((prev) => ({
                                                ...prev,
                                                [item.id]: !prev[item.id],
                                              }))
                                            }
                                            className="text-primary hover:underline"
                                          >
                                            {expandedCommitIds[item.id]
                                              ? "Masquer commits"
                                              : `Commits (${diff.commits!.length})`}
                                          </button>
                                        )}
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (editingQueueId === item.id) {
                                          setEditingQueueId(null);
                                        } else {
                                          setEditingQueueId(item.id);
                                          setEditQueueTitle(item.title ?? diff?.subject ?? "");
                                          setEditQueueDesc(item.description ?? diff?.body ?? "");
                                          setEditQueueStrategy(
                                            item.merge_strategy === "rebase" ? "rebase" : "squash",
                                          );
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 text-primary hover:underline"
                                    >
                                      <PencilIcon className="h-3 w-3" />
                                      {editingQueueId === item.id
                                        ? "Fermer éditeur"
                                        : item.description
                                          ? "Éditer message"
                                          : "Ajouter notes"}
                                    </button>
                                    <span>Soumis par {shortUser(item.requested_by)}</span>
                                    <span>{formatDateTime(item.created_at)}</span>
                                  </div>

                                  {item.blocked_by_parent && item.blocked_reason && (
                                    <div
                                      className={cn(
                                        "text-[11px]",
                                        parentFailed ? "text-rose-300" : "text-amber-300/90",
                                      )}
                                    >
                                      {item.blocked_reason} (peut être pré-approuvée)
                                    </div>
                                  )}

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
                                          <span className="text-muted-foreground truncate max-w-[300px]">
                                            · {ciRun.summary}
                                          </span>
                                        )}
                                      </button>
                                    ) : (
                                      <span className="text-[11px] text-muted-foreground italic">
                                        CI lancée automatiquement après rebase sur{" "}
                                        {item.target_branch}
                                      </span>
                                    )}
                                    <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                      {item.merge_strategy === "rebase"
                                        ? "Rebase & FF"
                                        : "Squash & Merge"}
                                    </span>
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

                              {editingQueueId === item.id && (
                                <div className="rounded-lg border border-primary/40 bg-background/90 p-3 space-y-2.5 text-xs">
                                  <div className="text-[11px] font-medium text-muted-foreground">
                                    Message du commit sur <code>{item.target_branch}</code> (Squash
                                    &amp; Merge)
                                  </div>
                                  <input
                                    type="text"
                                    value={editQueueTitle}
                                    onChange={(e) => setEditQueueTitle(e.target.value)}
                                    placeholder="Titre du commit (1re ligne)"
                                    className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium"
                                  />
                                  <textarea
                                    rows={5}
                                    value={editQueueDesc}
                                    onChange={(e) => setEditQueueDesc(e.target.value)}
                                    placeholder="Pourquoi, comment, résultats quantitatifs (simu / essais)..."
                                    className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 font-mono text-[11px] leading-relaxed"
                                  />
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <select
                                      value={editQueueStrategy}
                                      onChange={(e) =>
                                        setEditQueueStrategy(
                                          e.target.value === "rebase" ? "rebase" : "squash",
                                        )
                                      }
                                      className="rounded-lg border border-border bg-card px-2 py-1 text-xs"
                                    >
                                      <option value="squash">
                                        Squash &amp; Merge (1 commit propre sur {item.target_branch}
                                        )
                                      </option>
                                      <option value="rebase">
                                        Rebase &amp; Fast-forward (garder chaque commit)
                                      </option>
                                    </select>
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => setEditingQueueId(null)}
                                        className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                                      >
                                        Annuler
                                      </button>
                                      <button
                                        type="button"
                                        disabled={updateQueueItemMut.isPending}
                                        onClick={() =>
                                          updateQueueItemMut.mutate({
                                            itemId: item.id,
                                            title: editQueueTitle,
                                            description: editQueueDesc,
                                            merge_strategy: editQueueStrategy,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                                      >
                                        {updateQueueItemMut.isPending && (
                                          <Loader2Icon className="h-3 w-3 animate-spin" />
                                        )}
                                        Enregistrer
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {expandedCommitIds[item.id] &&
                                diff?.commits &&
                                diff.commits.length > 0 && (
                                  <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-[11px] space-y-2">
                                    {diff.commits.map((c) => (
                                      <div key={c.sha} className="space-y-0.5">
                                        <div className="flex items-center gap-2">
                                          <code className="font-mono text-[10px] text-primary">
                                            {c.sha}
                                          </code>
                                          <span className="font-medium text-foreground">
                                            {c.subject}
                                          </span>
                                          <span className="text-[10px] text-muted-foreground">
                                            ({c.author})
                                          </span>
                                        </div>
                                        {c.body && (
                                          <div className="pl-14 text-[11px] text-muted-foreground whitespace-pre-wrap">
                                            {c.body}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}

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

                  {/* Running / Queued FIFO Pipeline */}
                  <div className="rounded-xl border border-border bg-card overflow-hidden">
                    <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                      <span className="text-xs font-semibold">
                        File d&apos;exécution FIFO ({runningQueueItems.length})
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        Rebase → DAG CI → Fast-forward atomique
                      </span>
                    </div>
                    {runningQueueItems.length === 0 ? (
                      <div className="p-5 text-xs text-muted-foreground text-center">
                        Aucun merge en cours d&apos;exécution.
                      </div>
                    ) : (
                      <div className="divide-y divide-border/70">
                        {orderedRunningRows.map(({ item, depth }) => {
                          const parentFailed =
                            item.parent_status === "failed" ||
                            item.parent_status === "cancelled" ||
                            item.parent_status === "missing";
                          return (
                            <div
                              key={item.id}
                              className={cn(
                                "flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs",
                                depth > 0 && "bg-primary/[0.025]",
                              )}
                              style={depth > 0 ? { paddingLeft: `${16 + depth * 22}px` } : undefined}
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  {depth > 0 && (
                                    <span className="font-mono text-xs text-primary/70 select-none">
                                      └─
                                    </span>
                                  )}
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
                                  {item.parent_branch && (
                                    <span
                                      className={cn(
                                        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] border",
                                        item.blocked_by_parent
                                          ? parentFailed
                                            ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                                            : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                                          : "border-sky-500/30 bg-sky-500/10 text-sky-300",
                                      )}
                                    >
                                      <LayersIcon className="h-2.5 w-2.5" />
                                      {item.blocked_by_parent
                                        ? parentFailed
                                          ? `Bloqué (${item.parent_branch})`
                                          : `En attente de ${item.parent_branch}`
                                        : `sur ${item.parent_branch}`}
                                    </span>
                                  )}
                                  {item.ticket_ref && (
                                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                      {item.ticket_ref}
                                    </span>
                                  )}
                                  {item.delete_branch && (
                                    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                      auto-delete
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-3 flex-wrap text-[11px] text-muted-foreground">
                                  <span className="font-mono">
                                    SHA {item.source_sha.slice(0, 8)}
                                  </span>
                                  <span>Demandé par {shortUser(item.requested_by)}</span>
                                  {(item.approvals ?? []).length > 0 && (
                                    <span className="inline-flex items-center gap-1 text-emerald-400">
                                      <ShieldCheckIcon className="h-3 w-3" />
                                      Approuvé par{" "}
                                      {(item.approvals ?? [])
                                        .map((a) => shortUser(a.approver))
                                        .join(", ")}
                                    </span>
                                  )}
                                </div>
                                {item.blocked_by_parent && item.blocked_reason ? (
                                  <div
                                    className={cn(
                                      "text-[11px] font-medium",
                                      parentFailed ? "text-rose-300" : "text-amber-300",
                                    )}
                                  >
                                    {item.blocked_reason}
                                  </div>
                                ) : item.detail ? (
                                  <div className="text-[11px] text-sky-300/90">{item.detail}</div>
                                ) : null}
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
                          );
                        })}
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
                                <span>
                                  Terminé le {formatDateTime(item.finished_at ?? item.created_at)}
                                </span>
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
              )}

              {/* TAB 2: PIPELINES CI (Full Focus on Runs + DAG + Logs) */}
              {activeTab === "ci" && (
                <section className="space-y-3">
                  {/* Compact CI Filter Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {(
                        [
                          { id: "all", label: "Tous" },
                          { id: "active", label: "En cours" },
                          { id: "failed", label: "Échecs" },
                          { id: "passed", label: "Réussis" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRunStatusFilter(opt.id)}
                          className={cn(
                            "rounded-md px-2.5 py-1 text-xs border transition-colors",
                            runStatusFilter === opt.id
                              ? "border-primary bg-primary/15 text-primary font-medium"
                              : "border-border text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                      <span className="text-xs text-muted-foreground pl-1">
                        {filteredRuns.length} run{filteredRuns.length > 1 ? "s" : ""}
                      </span>
                    </div>

                    <div className="relative w-full sm:w-64">
                      <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                      <input
                        type="text"
                        value={runSearch}
                        onChange={(e) => setRunSearch(e.target.value)}
                        placeholder="Filtrer branche, SHA, #run..."
                        className="w-full rounded-lg border border-border bg-card pl-8 pr-2.5 py-1 text-xs placeholder:text-muted-foreground/70 focus:outline-none focus:border-primary"
                      />
                    </div>
                  </div>

                  {/* Runs List + Visual DAG & Logs Split */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    <div className="lg:col-span-4 xl:col-span-3 rounded-xl border border-border bg-card overflow-hidden">
                      {runsQuery.isLoading ? (
                        <div className="p-6 text-sm text-muted-foreground flex items-center gap-2">
                          <Loader2Icon className="h-4 w-4 animate-spin" />
                          Chargement des runs...
                        </div>
                      ) : filteredRuns.length === 0 ? (
                        <div className="p-6 text-xs text-muted-foreground text-center">
                          Aucun run CI ne correspond aux filtres.
                        </div>
                      ) : (
                        <div className="divide-y divide-border/70 max-h-[740px] overflow-y-auto">
                          {filteredRuns.map((run) => {
                            const selected = activeRun?.id === run.id;
                            const jobs = run.jobs ?? [];
                            return (
                              <button
                                key={run.id}
                                type="button"
                                onClick={() => {
                                  setSelectedRunId(run.id);
                                }}
                                className={cn(
                                  "w-full text-left p-3 transition-colors space-y-1.5",
                                  selected ? "bg-primary/10" : "hover:bg-muted/40",
                                )}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="font-mono text-xs text-muted-foreground">
                                      #{run.id}
                                    </span>
                                    <span className="font-medium text-xs truncate">
                                      {selectedRepoName ? run.branch : `${run.repo}@${run.branch}`}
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
                                    {jobs.slice(0, 6).map((j) => (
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
                                    {jobs.length > 6 && (
                                      <span className="text-[10px] text-muted-foreground self-center">
                                        +{jobs.length - 6}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="lg:col-span-8 xl:col-span-9 rounded-xl border border-border bg-card overflow-hidden">
                      {!activeRun ? (
                        <div className="p-8 text-sm text-muted-foreground text-center">
                          Sélectionne un run CI pour consulter son DAG et ses logs.
                        </div>
                      ) : (
                        <div className="divide-y divide-border">
                          <div className="p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-wrap">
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
                              {activeRun.triggered_by && (
                                <span>Par : {shortUser(activeRun.triggered_by)}</span>
                              )}
                              <span>
                                Durée : {formatDuration(activeRun.started_at, activeRun.finished_at)}
                              </span>
                            </div>

                            {((activeRun.jobs ?? []).length > 0 ||
                              (activeRun.dag ?? []).length > 0) && (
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

                            {(activeRun.artifacts ?? []).length > 0 && (
                              <div className="pt-2 space-y-1.5">
                                <div className="text-[11px] font-semibold text-muted-foreground inline-flex items-center gap-1.5">
                                  <PackageIcon className="h-3.5 w-3.5" />
                                  Artefacts produits ({activeRun.artifacts!.length})
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {activeRun.artifacts!.map((art) => (
                                    <button
                                      key={art.id}
                                      type="button"
                                      disabled={downloadingArtifactId === art.id}
                                      onClick={() => void handleDownloadArtifact(art)}
                                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted transition-colors"
                                      title={`sha256: ${art.sha256}`}
                                    >
                                      {downloadingArtifactId === art.id ? (
                                        <Loader2Icon className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <DownloadIcon className="h-3 w-3 text-primary" />
                                      )}
                                      <span className="font-mono">{art.name}</span>
                                      <span className="text-[10px] text-muted-foreground">
                                        {formatBytes(art.size_bytes)}
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>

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
                                    className={cn(
                                      "h-3.5 w-3.5",
                                      logsQuery.isFetching && "animate-spin",
                                    )}
                                  />
                                </button>
                                {logsQuery.data && (
                                  <CopyButton text={logsQuery.data} label="Copier" />
                                )}
                              </div>
                            </div>
                            <pre className="max-h-[540px] overflow-auto p-3 text-[11px] leading-relaxed font-mono whitespace-pre-wrap break-words">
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
              )}

              {/* TAB 3: BRANCHES (Scalable Paginated Table for Selected Repo) */}
              {activeTab === "branches" && (
                <section className="space-y-3">
                  {/* Inline Trigger CI Modal */}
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
                          <span className="text-xs text-rose-400">
                            {String(triggerRunMut.error)}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Inline Propose Merge Drawer */}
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
                          <code className="text-foreground">
                            {queueTarget.branch.sha.slice(0, 10)}
                          </code>{" "}
                          — <span className="text-foreground/90">{queueTarget.branch.subject}</span>
                        </div>
                        <div>
                          La branche apparaîtra dans la <strong>Merge Queue</strong> en attente
                          d&apos;approbation humaine.
                        </div>
                      </div>

                      <div className="space-y-2.5 text-xs">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                          <div className="md:col-span-2">
                            <label className="block text-muted-foreground mb-1">
                              Titre du commit sur <code>{queueTarget.repo.default_branch}</code>
                            </label>
                            <input
                              type="text"
                              value={queueTitle}
                              onChange={(e) => setQueueTitle(e.target.value)}
                              placeholder={queueTarget.branch.subject}
                              className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium"
                            />
                          </div>
                          <div>
                            <label className="block text-muted-foreground mb-1">
                              Stratégie de merge
                            </label>
                            <select
                              value={queueStrategy}
                              onChange={(e) =>
                                setQueueStrategy(e.target.value === "rebase" ? "rebase" : "squash")
                              }
                              className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                            >
                              <option value="squash">Squash &amp; Merge (1 commit)</option>
                              <option value="rebase">Rebase &amp; FF (garder commits)</option>
                            </select>
                          </div>
                        </div>
                        <div>
                          <label className="block text-muted-foreground mb-1">
                            Description (Pourquoi / Comment / Résultats — devient le corps du commit
                            Git)
                          </label>
                          <textarea
                            rows={4}
                            value={queueDescription}
                            onChange={(e) => setQueueDescription(e.target.value)}
                            placeholder="Pourquoi : ...&#10;Comment : ...&#10;Résultats simu / tests : ..."
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-[11px] leading-relaxed"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div>
                          <label className="block text-muted-foreground mb-1">
                            Branche parente (optionnel — pour empiler des branches)
                          </label>
                          <select
                            value={queueParentBranch}
                            onChange={(e) => {
                              const nextParent = e.target.value;
                              setQueueParentBranch(nextParent);
                              if (nextParent && !queueTicketRef.trim()) {
                                const match = allQueueItems.find(
                                  (q) =>
                                    q.repo === queueTarget.repo.name &&
                                    q.branch === nextParent &&
                                    q.ticket_ref,
                                );
                                if (match?.ticket_ref) {
                                  setQueueTicketRef(match.ticket_ref);
                                }
                              }
                            }}
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
                          >
                            <option value="">
                              {queueTarget.repo.default_branch} (aucune pile — merge direct)
                            </option>
                            {Array.from(
                              new Set([
                                ...allQueueItems
                                  .filter(
                                    (q) =>
                                      q.repo === queueTarget.repo.name &&
                                      isQueueActiveStatus(q.status) &&
                                      q.branch !== queueTarget.branch.name,
                                  )
                                  .map((q) => q.branch),
                                ...pageBranches
                                  .filter(
                                    (b) =>
                                      !b.is_protected &&
                                      b.name !== queueTarget.repo.default_branch &&
                                      b.name !== queueTarget.branch.name,
                                  )
                                  .map((b) => b.name),
                              ]),
                            ).map((bname) => {
                              const inQ = allQueueItems.some(
                                (q) =>
                                  q.repo === queueTarget.repo.name &&
                                  isQueueActiveStatus(q.status) &&
                                  q.branch === bname,
                              );
                              return (
                                <option key={bname} value={bname}>
                                  {bname}
                                  {inQ ? " (dans la Merge Queue)" : ""}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                        <div>
                          <label className="block text-muted-foreground mb-1">
                            Référence ticket / pile (optionnel)
                          </label>
                          <input
                            type="text"
                            value={queueTicketRef}
                            onChange={(e) => setQueueTicketRef(e.target.value)}
                            placeholder="ex: STRYX-42"
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
                          />
                        </div>
                      </div>

                      <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={queueDeleteBranch}
                          onChange={(e) => setQueueDeleteBranch(e.target.checked)}
                        />
                        Supprimer la branche <code>{queueTarget.branch.name}</code> après merge
                        réussi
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
                              parent_branch: queueParentBranch || undefined,
                              title: queueTitle || undefined,
                              description: queueDescription || undefined,
                              merge_strategy: queueStrategy,
                              ticket_ref: queueTicketRef || undefined,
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
                          <span className="text-xs text-rose-400">
                            {String(enqueueMergeMut.error)}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Branch Search + Filter Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap flex-1 min-w-[240px]">
                      <div className="relative flex-1 max-w-md">
                        <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                        <input
                          type="text"
                          value={branchSearch}
                          onChange={(e) => {
                            setBranchSearch(e.target.value);
                            setBranchOffset(0);
                          }}
                          placeholder="Filtrer branche, auteur, commit, SHA..."
                          className="w-full rounded-lg border border-border bg-card pl-8 pr-2.5 py-1.5 text-xs placeholder:text-muted-foreground/70 focus:outline-none focus:border-primary"
                        />
                      </div>

                      <div className="inline-flex items-center gap-1">
                        {(
                          [
                            { id: "all", label: "Toutes" },
                            { id: "ci", label: "Avec CI" },
                            { id: "queued", label: "En queue" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setBranchFilter(opt.id);
                              setBranchOffset(0);
                            }}
                            className={cn(
                              "rounded-md px-2.5 py-1 text-xs border transition-colors",
                              branchFilter === opt.id
                                ? "border-primary bg-primary/15 text-primary font-medium"
                                : "border-border text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {branchesPage && (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span>
                          {totalFilteredBranches === 0
                            ? "0 branche"
                            : `${branchOffset + 1}–${Math.min(
                                branchOffset + pageBranches.length,
                                totalFilteredBranches,
                              )} sur ${totalFilteredBranches}`}
                          {branchesPage.total !== totalFilteredBranches
                            ? ` (${branchesPage.total} au total)`
                            : ""}
                        </span>
                        {(hasPrevBranchesPage || hasNextBranchesPage) && (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={!hasPrevBranchesPage}
                              onClick={() =>
                                setBranchOffset((o) => Math.max(0, o - BRANCHES_PAGE_SIZE))
                              }
                              className="rounded-md border border-border bg-background p-1 hover:bg-muted disabled:opacity-40"
                              title="Page précédente"
                            >
                              <ChevronLeftIcon className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={!hasNextBranchesPage}
                              onClick={() => setBranchOffset((o) => o + BRANCHES_PAGE_SIZE)}
                              className="rounded-md border border-border bg-background p-1 hover:bg-muted disabled:opacity-40"
                              title="Page suivante"
                            >
                              <ChevronRightIcon className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Branches Table */}
                  <div className="rounded-xl border border-border bg-card overflow-hidden">
                    {!selectedRepoObj ? (
                      <div className="p-6 text-xs text-muted-foreground text-center">
                        Sélectionne un dépôt dans la colonne de gauche.
                      </div>
                    ) : branchesQuery.isLoading ? (
                      <div className="p-6 text-xs text-muted-foreground flex items-center gap-2">
                        <Loader2Icon className="h-4 w-4 animate-spin" />
                        Chargement des branches de {selectedRepoObj.name}...
                      </div>
                    ) : branchesQuery.isError ? (
                      <div className="p-4 text-xs text-rose-300">
                        Erreur : {String(branchesQuery.error)}
                      </div>
                    ) : pageBranches.length === 0 ? (
                      <div className="p-6 text-xs text-muted-foreground text-center">
                        Aucune branche ne correspond aux filtres.
                      </div>
                    ) : (
                      <div className="divide-y divide-border/70">
                        {pageBranches.map((br) => {
                          const isProtected = Boolean(br.is_protected);
                          const activeQ = br.active_queue_item ?? null;
                          const confirmingDel = confirmDeleteBranch === br.name;
                          return (
                            <div
                              key={br.name}
                              className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-muted/25 transition-colors"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <GitBranchIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                  <span className="font-mono font-medium text-foreground">
                                    {br.name}
                                  </span>
                                  {isProtected && (
                                    <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                      <LockIcon className="h-2.5 w-2.5" />
                                      protégée
                                    </span>
                                  )}
                                  <code className="text-[11px] text-muted-foreground">
                                    {br.sha.slice(0, 8)}
                                  </code>
                                  {br.has_ci && (
                                    <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                                      .stryx-ci ({br.ci_jobs.length} job
                                      {br.ci_jobs.length > 1 ? "s" : ""})
                                    </span>
                                  )}
                                  <span className="text-[11px] text-muted-foreground">
                                    · {br.author} · {formatDateTime(br.committed_at)}
                                  </span>
                                </div>
                                <div className="truncate text-[11px] text-muted-foreground pl-5">
                                  {br.subject}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {br.has_ci && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setQueueTarget(null);
                                      setTriggerTarget({ repo: selectedRepoObj, branch: br });
                                      setSelectedJobsToRun([]);
                                      setRunAllJobs(false);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted"
                                  >
                                    <PlayIcon className="h-3 w-3 text-primary" />
                                    Lancer CI
                                  </button>
                                )}

                                {!isProtected &&
                                  (activeQ ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (activeQ.run_id) {
                                          openRunInDag(selectedRepoObj.name, activeQ.run_id);
                                        } else {
                                          patchUrl({
                                            repo: selectedRepoObj.name,
                                            tab: "queue",
                                            run: null,
                                            job: null,
                                            filter: null,
                                          });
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
                                        setQueueTarget({ repo: selectedRepoObj, branch: br });
                                        setQueueDeleteBranch(true);
                                        setQueueParentBranch("");
                                        setQueueTicketRef("");
                                        setQueueTitle(br.subject || "");
                                        setQueueDescription("");
                                        setQueueStrategy("squash");
                                      }}
                                      className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted"
                                    >
                                      <GitMergeIcon className="h-3 w-3 text-primary" />
                                      Proposer au merge
                                    </button>
                                  ))}

                                {!isProtected &&
                                  (confirmingDel ? (
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={deleteBranchMut.isPending}
                                        onClick={() =>
                                          deleteBranchMut.mutate({
                                            repo: selectedRepoObj.name,
                                            branch: br.name,
                                          })
                                        }
                                        className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500"
                                      >
                                        Confirmer
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteBranch(null)}
                                        className="rounded-md border border-border px-1.5 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                                      >
                                        Non
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteBranch(br.name)}
                                      title={`Supprimer la branche ${br.name}`}
                                      className="rounded-md border border-transparent p-1 text-muted-foreground hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-400 transition-colors"
                                    >
                                      <Trash2Icon className="h-3.5 w-3.5" />
                                    </button>
                                  ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {deleteBranchMut.isError && (
                      <div className="border-t border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
                        {String(deleteBranchMut.error)}
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* TAB 4: ARTIFACTS (OVH S3 Presigned Direct Storage) */}
              {activeTab === "artifacts" && selectedRepoObj && (
                <section className="space-y-4">
                  {/* Toolbar & Upload toggle */}
                  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <PackageIcon className="h-4 w-4 text-primary" />
                          Artefacts — {selectedRepoObj.name}
                          {artifactsQuery.data?.bucket && (
                            <span className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] font-normal text-sky-300">
                              OVH S3 · {artifactsQuery.data.bucket} ({artifactsQuery.data.region})
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Stockage objet S3 présigné (dédupliqué SHA-256). Les derniers artefacts verts de{" "}
                          <code>{selectedRepoObj.default_branch}</code>, les commits taggés et les éléments épinglés sont conservés indéfiniment ; les autres expirent après 30 jours.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowUploadArtifact((v) => !v);
                          setUploadStatusMsg(null);
                        }}
                        disabled={!artifactsQuery.data?.s3_configured}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                      >
                        <UploadIcon className="h-3.5 w-3.5" />
                        Uploader un artefact
                      </button>
                    </div>

                    {showUploadArtifact && (
                      <div className="rounded-lg border border-primary/30 bg-background/80 p-3.5 space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                          <div>
                            <label className="block text-muted-foreground mb-1">
                              Fichier (upload direct navigateur → OVH S3)
                            </label>
                            <input
                              type="file"
                              onChange={(e) => {
                                const f = e.target.files?.[0] ?? null;
                                setUploadFile(f);
                                if (f && !uploadName.trim()) {
                                  setUploadName(f.name);
                                }
                              }}
                              className="w-full rounded-lg border border-border bg-card px-2 py-1 text-xs"
                            />
                            {uploadFile && (
                              <div className="mt-1 text-[11px] text-muted-foreground">
                                {uploadFile.name} · {formatBytes(uploadFile.size)}
                              </div>
                            )}
                          </div>
                          <div>
                            <label className="block text-muted-foreground mb-1">Nom logique</label>
                            <input
                              type="text"
                              value={uploadName}
                              onChange={(e) => setUploadName(e.target.value)}
                              placeholder="stryx_drone_jetson_build.tar.gz"
                              className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 font-mono text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-muted-foreground mb-1">
                              Ref / Tag épinglé (optionnel)
                            </label>
                            <input
                              type="text"
                              value={uploadRef}
                              onChange={(e) => setUploadRef(e.target.value)}
                              placeholder="ex: jetson-firmware-r36.4.4-20261204"
                              className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 font-mono text-xs"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              checked={uploadPinned || Boolean(uploadRef.trim())}
                              disabled={Boolean(uploadRef.trim())}
                              onChange={(e) => setUploadPinned(e.target.checked)}
                              className="rounded border-border"
                            />
                            Épingler (conservation permanente)
                          </label>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setShowUploadArtifact(false)}
                              className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                            >
                              Annuler
                            </button>
                            <button
                              type="button"
                              disabled={!uploadFile || uploadArtifactMut.isPending}
                              onClick={() => {
                                if (!uploadFile) return;
                                setUploadStatusMsg(null);
                                uploadArtifactMut.mutate({
                                  repo: selectedRepoObj.name,
                                  file: uploadFile,
                                  name: uploadName.trim() || uploadFile.name,
                                  ref: uploadRef.trim() || undefined,
                                  pinned: uploadPinned || Boolean(uploadRef.trim()),
                                });
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                            >
                              {uploadArtifactMut.isPending ? (
                                <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <UploadIcon className="h-3.5 w-3.5" />
                              )}
                              Envoyer vers S3
                            </button>
                          </div>
                        </div>

                        {uploadProgress && (
                          <div className="space-y-1">
                            <div className="flex justify-between text-[11px] text-muted-foreground">
                              <span>
                                {uploadProgress.stage === "hashing"
                                  ? "Calcul du SHA-256..."
                                  : uploadProgress.stage === "uploading"
                                    ? "Upload direct vers OVH S3..."
                                    : "Validation et enregistrement..."}
                              </span>
                              <span className="font-mono">{uploadProgress.pct}%</span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                              <div
                                className="h-full bg-primary transition-all duration-150"
                                style={{ width: `${uploadProgress.pct}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {uploadArtifactMut.isError && (
                          <div className="text-xs text-rose-400">
                            {String(uploadArtifactMut.error)}
                          </div>
                        )}
                      </div>
                    )}

                    {uploadStatusMsg && (
                      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                        {uploadStatusMsg}
                      </div>
                    )}
                  </div>

                  {/* Latest passing artifacts on default branch */}
                  {(artifactsQuery.data?.latest_default_branch ?? []).length > 0 && (
                    <div className="rounded-xl border border-emerald-500/30 bg-card overflow-hidden">
                      <div className="border-b border-border bg-emerald-500/5 px-4 py-2.5 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5">
                          <CheckCircle2Icon className="h-3.5 w-3.5" />
                          Derniers artefacts verts sur <code>{selectedRepoObj.default_branch}</code>
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          URL stable (remplace les releases glissantes)
                        </span>
                      </div>
                      <div className="divide-y divide-border/70">
                        {artifactsQuery.data!.latest_default_branch.map((art) => (
                          <div
                            key={`latest-${art.id}`}
                            className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono font-semibold text-foreground">
                                  {art.name}
                                </span>
                                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  {formatBytes(art.size_bytes)}
                                </span>
                                {art.run_id && (
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                                    Run #{art.run_id}
                                  </span>
                                )}
                                {art.sha && (
                                  <code className="text-[10px] text-muted-foreground">
                                    {art.sha.slice(0, 10)}
                                  </code>
                                )}
                              </div>
                              <div className="text-[11px] text-muted-foreground flex items-center gap-2 flex-wrap">
                                <span>sha256: {art.sha256.slice(0, 16)}…</span>
                                <span>·</span>
                                <span>{formatDateTime(art.created_at)}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <CopyButton
                                text={`curl -fL -H "Authorization: Bearer $STRYX_GIT_TOKEN" -o "${art.name}" "${art.stable_url}"`}
                                label="curl"
                              />
                              <button
                                type="button"
                                disabled={downloadingArtifactId === art.id}
                                onClick={() => void handleDownloadArtifact(art)}
                                className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                              >
                                {downloadingArtifactId === art.id ? (
                                  <Loader2Icon className="h-3 w-3 animate-spin" />
                                ) : (
                                  <DownloadIcon className="h-3 w-3" />
                                )}
                                Télécharger
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Full artifacts table */}
                  <div className="rounded-xl border border-border bg-card overflow-hidden">
                    <div className="border-b border-border px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {(
                          [
                            ["all", "Tous"],
                            ["pinned", "Épinglés & tags"],
                            ["main", selectedRepoObj.default_branch],
                          ] as const
                        ).map(([k, lbl]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setArtifactFilter(k)}
                            className={cn(
                              "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                              artifactFilter === k
                                ? "bg-primary/15 text-foreground"
                                : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
                            )}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      <div className="relative w-full sm:w-64">
                        <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                        <input
                          type="text"
                          value={artifactSearch}
                          onChange={(e) => setArtifactSearch(e.target.value)}
                          placeholder="Filtrer par nom, ref, branche..."
                          className="w-full rounded-lg border border-border bg-background pl-8 pr-2.5 py-1 text-xs focus:outline-none focus:border-primary"
                        />
                      </div>
                    </div>

                    {artifactsQuery.isLoading ? (
                      <div className="p-6 text-xs text-muted-foreground flex items-center gap-2">
                        <Loader2Icon className="h-4 w-4 animate-spin" />
                        Chargement des artefacts...
                      </div>
                    ) : filteredArtifacts.length === 0 ? (
                      <div className="p-8 text-center text-xs text-muted-foreground space-y-1">
                        <div>Aucun artefact enregistré pour ce dépôt.</div>
                        <div className="text-[11px]">
                          Ajoute <code>artifacts: [fichier]</code> à un job dans{" "}
                          <code>.stryx-ci.yaml</code> ou utilise « Uploader un artefact » ci-dessus.
                        </div>
                      </div>
                    ) : (
                      <div className="divide-y divide-border/70">
                        {filteredArtifacts.map((art) => (
                          <div
                            key={art.id}
                            className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-muted/20"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono font-medium text-foreground">
                                  {art.name}
                                </span>
                                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                  {formatBytes(art.size_bytes)}
                                </span>
                                {art.ref && (
                                  <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 border border-violet-500/30 px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
                                    <TagIcon className="h-2.5 w-2.5" />
                                    {art.ref}
                                  </span>
                                )}
                                {art.branch && (
                                  <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                    <GitBranchIcon className="h-2.5 w-2.5" />
                                    {art.branch}
                                  </span>
                                )}
                                {art.run_id && (
                                  <span className="text-[10px] font-mono text-muted-foreground">
                                    Run #{art.run_id}
                                    {art.job_name ? ` (${art.job_name})` : ""}
                                  </span>
                                )}
                                {art.pinned && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-300">
                                    <PinIcon className="h-2.5 w-2.5" />
                                    Épinglé
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-muted-foreground flex items-center gap-2 flex-wrap">
                                <span title={art.sha256}>sha256: {art.sha256.slice(0, 16)}…</span>
                                {art.uploaded_by && (
                                  <>
                                    <span>·</span>
                                    <span>par {shortUser(art.uploaded_by)}</span>
                                  </>
                                )}
                                <span>·</span>
                                <span>{formatDateTime(art.created_at)}</span>
                                <span>·</span>
                                <span>
                                  {art.expires_at
                                    ? `Expire le ${formatDateTime(art.expires_at)}`
                                    : "Permanent"}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <CopyButton
                                text={`curl -fL -H "Authorization: Bearer $STRYX_GIT_TOKEN" -o "${art.name}" "${art.stable_url}"`}
                                label="curl"
                              />
                              <button
                                type="button"
                                disabled={downloadingArtifactId === art.id}
                                onClick={() => void handleDownloadArtifact(art)}
                                className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                              >
                                {downloadingArtifactId === art.id ? (
                                  <Loader2Icon className="h-3 w-3 animate-spin" />
                                ) : (
                                  <DownloadIcon className="h-3 w-3 text-primary" />
                                )}
                                Télécharger
                              </button>
                              <button
                                type="button"
                                disabled={updateArtifactMut.isPending}
                                onClick={() =>
                                  updateArtifactMut.mutate({
                                    repo: selectedRepoObj.name,
                                    artifactId: art.id,
                                    pinned: !art.pinned,
                                  })
                                }
                                title={art.pinned ? "Désépingler" : "Épingler (permanent)"}
                                className={cn(
                                  "rounded-md border p-1 transition-colors",
                                  art.pinned
                                    ? "border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                                )}
                              >
                                <PinIcon className="h-3.5 w-3.5" />
                              </button>
                              {selectedRepoObj.can_manage && (
                                <button
                                  type="button"
                                  disabled={deleteArtifactMut.isPending}
                                  onClick={() =>
                                    deleteArtifactMut.mutate({
                                      repo: selectedRepoObj.name,
                                      artifactId: art.id,
                                    })
                                  }
                                  title="Supprimer cet artefact"
                                  className="rounded-md border border-transparent p-1 text-muted-foreground hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-400 transition-colors"
                                >
                                  <Trash2Icon className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>
          </div>
        )}
      </div>
    </PageScroll>
  );
}
