import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  LayersIcon,
  Loader2Icon,
  LockIcon,
  MessageSquareIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  ReplyIcon,
  SendIcon,
  ShieldCheckIcon,
  TicketIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { Link } from "@/lib/routing";
import {
  createStryxBranchComment,
  deleteStryxBranchComment,
  fetchStryxBranchDetail,
  fetchStryxBranchFilePatch,
  updateStryxBranchComment,
  updateStryxBranchMeta,
  type StryxBranch,
  type StryxBranchComment,
  type StryxBranchFilePatch,
  type StryxRepo,
} from "@/lib/stryxGitApi";
import { cn } from "@/lib/utils";

type BranchDetailTab = "reviews" | "files" | "commits" | "ci";
type CommentKind = "comment" | "changes_requested" | "approved";

interface ParsedPatchLine {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

function parseUnifiedPatch(patch: string): ParsedPatchLine[] {
  const rawLines = patch.split("\n");
  const out: ParsedPatchLine[] = [];
  let oldNum = 0;
  let newNum = 0;
  const hunkRe = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

  for (const line of rawLines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode") ||
      line.startsWith("rename from ") ||
      line.startsWith("rename to ") ||
      line.startsWith("similarity index") ||
      line.startsWith("Binary files ")
    ) {
      out.push({ kind: "meta", text: line, oldLine: null, newLine: null });
      continue;
    }
    const hm = hunkRe.exec(line);
    if (hm) {
      oldNum = Number.parseInt(hm[1], 10);
      newNum = Number.parseInt(hm[2], 10);
      out.push({ kind: "hunk", text: line, oldLine: null, newLine: null });
      continue;
    }
    if (line.startsWith("+")) {
      out.push({ kind: "add", text: line, oldLine: null, newLine: newNum });
      newNum += 1;
      continue;
    }
    if (line.startsWith("-")) {
      out.push({ kind: "del", text: line, oldLine: oldNum, newLine: null });
      oldNum += 1;
      continue;
    }
    if (line.startsWith("\\")) {
      out.push({ kind: "meta", text: line, oldLine: null, newLine: null });
      continue;
    }
    out.push({
      kind: "ctx",
      text: line,
      oldLine: oldNum > 0 ? oldNum : null,
      newLine: newNum > 0 ? newNum : null,
    });
    if (oldNum > 0) oldNum += 1;
    if (newNum > 0) newNum += 1;
  }
  return out;
}

function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return "-";
  return new Date(ts * 1000).toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function shortUser(userId: string): string {
  const at = userId.indexOf("@");
  return at > 0 ? userId.slice(0, at) : userId;
}

function formatDuration(startedAt: number | null, finishedAt: number | null): string {
  if (!startedAt) return "-";
  const end = finishedAt ?? Math.floor(Date.now() / 1000);
  const secs = Math.max(0, end - startedAt);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m${String(rem).padStart(2, "0")}s`;
}

function CiStatusPill({ status }: { status: string }) {
  const s = status.toLowerCase();
  if (s === "passed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 text-[11px] font-medium">
        <CheckCircle2Icon className="h-3 w-3 shrink-0" />
        Passed
      </span>
    );
  }
  if (s === "running" || s === "queued") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 text-sky-400 border border-sky-500/30 px-2 py-0.5 text-[11px] font-medium">
        <Loader2Icon className="h-3 w-3 shrink-0 animate-spin" />
        {s === "running" ? "Running" : "Queued"}
      </span>
    );
  }
  if (s === "skipped") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-muted text-muted-foreground border border-border px-2 py-0.5 text-[11px] font-medium">
        <ClockIcon className="h-3 w-3 shrink-0" />
        Skipped
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 px-2 py-0.5 text-[11px] font-medium">
      <XCircleIcon className="h-3 w-3 shrink-0" />
      {s === "timeout" ? "Timeout" : "Failed"}
    </span>
  );
}

function CommentKindBadge({ kind }: { kind: StryxBranchComment["kind"] }) {
  if (kind === "changes_requested") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 border border-rose-500/35 px-2 py-0.5 text-[10px] font-medium text-rose-300">
        <AlertTriangleIcon className="h-2.5 w-2.5" />
        Changes requested
      </span>
    );
  }
  if (kind === "approved") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
        <CheckCircle2Icon className="h-2.5 w-2.5" />
        Approved
      </span>
    );
  }
  return null;
}

export interface BranchDetailViewProps {
  repo: StryxRepo;
  branchName: string;
  onBack: () => void;
  onSelectBranch: (branchName: string) => void;
  onOpenRunInDag: (repoName: string, runId: number) => void;
  onOpenQueue: (repoName: string) => void;
  onTriggerCi: (repo: StryxRepo, branch: StryxBranch) => void;
  onApproveAndQueue: (repo: StryxRepo, branch: StryxBranch, parentBranch?: string | null) => void;
  onDeleteBranch?: (repoName: string, branchName: string) => void;
}

export function BranchDetailView({
  repo,
  branchName,
  onBack,
  onSelectBranch,
  onOpenRunInDag,
  onOpenQueue,
  onTriggerCi,
  onApproveAndQueue,
  onDeleteBranch,
}: BranchDetailViewProps) {
  const queryClient = useQueryClient();

  const [subTab, setSubTab] = useState<BranchDetailTab>("reviews");
  const [unresolvedOnly, setUnresolvedOnly] = useState(false);

  // Branch metadata inline editor
  const [editingMeta, setEditingMeta] = useState(false);
  const [metaTitle, setMetaTitle] = useState("");
  const [metaDesc, setMetaDesc] = useState("");
  const [metaReady, setMetaReady] = useState<"draft" | "ready">("draft");
  const [metaParent, setMetaParent] = useState("");
  const [metaTicket, setMetaTicket] = useState("");

  // New root review / comment composer
  const [newCommentBody, setNewCommentBody] = useState("");
  const [newCommentKind, setNewCommentKind] = useState<CommentKind>("comment");
  const [newCommentFile, setNewCommentFile] = useState("");
  const [newCommentLine, setNewCommentLine] = useState("");

  // Thread reply state
  const [replyingToId, setReplyingToId] = useState<number | null>(null);
  const [replyBody, setReplyBody] = useState("");

  // Diff viewer state
  const [fileSearch, setFileSearch] = useState("");
  const [expandedPatches, setExpandedPatches] = useState<
    Record<string, StryxBranchFilePatch | "loading" | "error">
  >({});

  // Confirm branch delete
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedBranchUrl, setCopiedBranchUrl] = useState(false);

  const detailQuery = useQuery({
    queryKey: ["stryx-git-branch-detail", repo.name, branchName],
    queryFn: () => fetchStryxBranchDetail(repo.name, branchName),
    refetchInterval: 15_000,
  });

  const invalidateBranchQueries = () => {
    void queryClient.invalidateQueries({
      queryKey: ["stryx-git-branch-detail", repo.name, branchName],
    });
    void queryClient.invalidateQueries({ queryKey: ["stryx-git-branch-tree"] });
    void queryClient.invalidateQueries({ queryKey: ["stryx-git-branches"] });
    void queryClient.invalidateQueries({ queryKey: ["stryx-git-repos"] });
  };

  const saveMetaMut = useMutation({
    mutationFn: (payload: {
      title?: string | null;
      description?: string | null;
      ready_status?: "draft" | "ready";
      parent_branch?: string | null;
      ticket_ref?: string | null;
    }) => updateStryxBranchMeta(repo.name, { branch: branchName, ...payload }),
    onSuccess: () => {
      setEditingMeta(false);
      invalidateBranchQueries();
    },
  });

  const createCommentMut = useMutation({
    mutationFn: (payload: {
      body: string;
      kind?: CommentKind;
      parent_id?: number | null;
      file_path?: string | null;
      line?: number | null;
    }) => createStryxBranchComment(repo.name, { branch: branchName, ...payload }),
    onSuccess: (_data, vars) => {
      if (vars.parent_id) {
        setReplyingToId(null);
        setReplyBody("");
      } else {
        setNewCommentBody("");
        setNewCommentKind("comment");
        setNewCommentFile("");
        setNewCommentLine("");
      }
      invalidateBranchQueries();
    },
  });

  const updateCommentMut = useMutation({
    mutationFn: ({
      commentId,
      resolved,
    }: {
      commentId: number;
      resolved: boolean;
    }) => updateStryxBranchComment(commentId, { resolved }),
    onSuccess: invalidateBranchQueries,
  });

  const deleteCommentMut = useMutation({
    mutationFn: deleteStryxBranchComment,
    onSuccess: invalidateBranchQueries,
  });

  const data = detailQuery.data;
  const br = data?.branch ?? null;
  const diff = data?.diff ?? null;
  const comments = useMemo(() => data?.comments ?? [], [data?.comments]);
  const recentRuns = data?.recent_runs ?? [];

  // Group comments into root threads + replies
  const threads = useMemo(() => {
    const roots: StryxBranchComment[] = [];
    const repliesByParent = new Map<number, StryxBranchComment[]>();
    for (const c of comments) {
      if (c.parent_id == null) {
        roots.push(c);
      } else {
        const list = repliesByParent.get(c.parent_id) ?? [];
        list.push(c);
        repliesByParent.set(c.parent_id, list);
      }
    }
    return roots
      .filter((r) => !unresolvedOnly || (!r.resolved && r.kind !== "approved"))
      .map((root) => ({
        root,
        replies: repliesByParent.get(root.id) ?? [],
      }));
  }, [comments, unresolvedOnly]);

  const commentsCountByFile = useMemo(() => {
    const m = new Map<string, { total: number; unresolved: number }>();
    for (const c of comments) {
      if (c.parent_id == null && c.file_path) {
        const cur = m.get(c.file_path) ?? { total: 0, unresolved: 0 };
        cur.total += 1;
        if (!c.resolved && c.kind !== "approved") cur.unresolved += 1;
        m.set(c.file_path, cur);
      }
    }
    return m;
  }, [comments]);

  const filteredFiles = useMemo(() => {
    const all = diff?.files ?? [];
    const q = fileSearch.trim().toLowerCase();
    if (!q) return all;
    return all.filter((f) => f.path.toLowerCase().includes(q));
  }, [diff?.files, fileSearch]);

  const toggleFilePatch = async (filePath: string) => {
    const key = `${branchName}:${filePath}`;
    if (expandedPatches[key]) {
      setExpandedPatches((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    setExpandedPatches((prev) => ({ ...prev, [key]: "loading" }));
    try {
      const parent =
        br?.parent && br.parent !== (data?.default_branch ?? repo.default_branch)
          ? br.parent
          : null;
      const patch = await fetchStryxBranchFilePatch(repo.name, branchName, filePath, parent);
      setExpandedPatches((prev) => ({ ...prev, [key]: patch }));
    } catch {
      setExpandedPatches((prev) => ({ ...prev, [key]: "error" }));
    }
  };

  const jumpToFileInDiff = (filePath: string) => {
    setSubTab("files");
    setFileSearch("");
    const key = `${branchName}:${filePath}`;
    if (!expandedPatches[key]) {
      void toggleFilePatch(filePath);
    }
  };

  const startCommentOnFileLine = (filePath: string, lineNum?: number | null) => {
    setNewCommentFile(filePath);
    setNewCommentLine(lineNum ? String(lineNum) : "");
    setSubTab("reviews");
  };

  if (detailQuery.isLoading) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-xs text-muted-foreground flex items-center gap-2">
        <Loader2Icon className="h-4 w-4 animate-spin" />
        Loading branch <code className="font-mono text-foreground">{branchName}</code>...
      </div>
    );
  }

  if (detailQuery.isError || !br || !data) {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
        >
          <ArrowLeftIcon className="h-3.5 w-3.5" />
          Back to branches
        </button>
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300">
          Failed to load branch <code className="font-mono">{branchName}</code>:{" "}
          {String(detailQuery.error ?? "Not found")}
        </div>
      </div>
    );
  }

  const isProtected = Boolean(br.is_protected);
  const meta = br.meta ?? null;
  const isReady = meta?.ready_status === "ready";
  const activeQ = br.active_queue_item ?? null;
  const reviewSummary = br.review_summary ?? {
    total: comments.length,
    unresolved: 0,
    changes_requested: 0,
    approved: 0,
  };
  const defBranch = data.default_branch;

  const openMetaEditor = () => {
    setMetaTitle(meta?.title ?? br.subject ?? "");
    setMetaDesc(meta?.description ?? "");
    setMetaReady(isReady ? "ready" : "draft");
    setMetaParent(meta?.parent_branch ?? (br.parent && br.parent !== defBranch ? br.parent : ""));
    setMetaTicket(meta?.ticket_ref ?? "");
    setEditingMeta(true);
  };

  return (
    <div className="space-y-4">
      {/* Top navigation & stack breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted transition-colors"
          >
            <ArrowLeftIcon className="h-3.5 w-3.5" />
            Branches
          </button>

          {br.ancestors.length > 0 && (
            <div className="flex items-center gap-1 text-muted-foreground flex-wrap">
              <LayersIcon className="h-3.5 w-3.5 text-sky-400 shrink-0" />
              {br.ancestors.map((anc) => (
                <span key={anc} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectBranch(anc)}
                    className="font-mono text-[11px] hover:text-foreground hover:underline"
                  >
                    {anc}
                  </button>
                  <ChevronRightIcon className="h-3 w-3 opacity-60" />
                </span>
              ))}
              <span className="font-mono text-[11px] font-medium text-foreground">{br.name}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const qs = new URLSearchParams({
                tab: "branches",
                repo: repo.name,
                branch: br.name,
              });
              const fullUrl =
                typeof window !== "undefined"
                  ? `${window.location.origin}/git-ci?${qs.toString()}`
                  : `/git-ci?${qs.toString()}`;
              void navigator.clipboard.writeText(fullUrl).then(() => {
                setCopiedBranchUrl(true);
                setTimeout(() => setCopiedBranchUrl(false), 1800);
              });
            }}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted"
            title="Copy canonical branch link (paste into an Omnigent Factory ticket output)"
          >
            {copiedBranchUrl ? (
              <CheckIcon className="h-3 w-3 text-emerald-400" />
            ) : (
              <CopyIcon className="h-3 w-3" />
            )}
            {copiedBranchUrl ? "Link copied" : "Copy link"}
          </button>
          <button
            type="button"
            onClick={() => void detailQuery.refetch()}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted"
            title="Refresh branch details"
          >
            <RefreshCwIcon className={cn("h-3 w-3", detailQuery.isFetching && "animate-spin")} />
            Refresh
          </button>
        </div>
      </div>

      {/* Linked Omnigent Factory Tickets (multi-project) */}
      {br.linked_tickets && br.linked_tickets.length > 0 && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/[0.04] px-3.5 py-2.5 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-violet-300">
            <TicketIcon className="h-3.5 w-3.5" />
            Linked Omnigent Ticket{br.linked_tickets.length > 1 ? "s" : ""} (
            {br.linked_tickets.length})
          </div>
          <div className="space-y-1.5">
            {br.linked_tickets.map((t) => (
              <Link
                key={`${t.project_id}:${t.ticket_id}`}
                to={t.url}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/70 px-3 py-2 text-xs hover:border-violet-400/50 hover:bg-muted/40 transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                    {t.project_name}
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-foreground">
                    {t.ref}
                  </span>
                  <span className="text-foreground/90 truncate">{t.title}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">
                    {t.stage_name}
                  </span>
                  {t.assignee && (
                    <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground">
                      → {shortUser(t.assignee)}
                    </span>
                  )}
                  {t.needs_human && (
                    <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      Needs human
                    </span>
                  )}
                  {t.approved && (
                    <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      Approved
                    </span>
                  )}
                  <ExternalLinkIcon className="h-3 w-3 text-muted-foreground" />
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Stacked children bar (if other branches build on top of this one) */}
      {br.children.length > 0 && (
        <div className="rounded-lg border border-sky-500/25 bg-sky-500/[0.05] px-3 py-2 flex items-center gap-2 flex-wrap text-xs">
          <span className="text-sky-300 font-medium inline-flex items-center gap-1">
            <LayersIcon className="h-3.5 w-3.5" />
            Stacked on top ({br.children.length}):
          </span>
          {br.children.map((ch) => (
            <button
              key={ch}
              type="button"
              onClick={() => onSelectBranch(ch)}
              className="rounded border border-sky-500/30 bg-background/70 px-2 py-0.5 font-mono text-[11px] text-foreground hover:border-sky-400 hover:bg-sky-500/10 transition-colors"
            >
              {ch}
            </button>
          ))}
        </div>
      )}

      {/* Main Branch Header Card */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <GitBranchIcon
                className={cn(
                  "h-4 w-4 shrink-0",
                  isProtected
                    ? "text-emerald-400"
                    : isReady
                      ? "text-amber-400"
                      : "text-muted-foreground",
                )}
              />
              <h2 className="font-mono text-sm font-semibold text-foreground break-all">
                {br.name}
              </h2>
              {isProtected && (
                <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  <LockIcon className="h-2.5 w-2.5" />
                  protected
                </span>
              )}
              {!isProtected && !activeQ && (
                <button
                  type="button"
                  disabled={saveMetaMut.isPending}
                  onClick={() =>
                    saveMetaMut.mutate({ ready_status: isReady ? "draft" : "ready" })
                  }
                  title={isReady ? "Switch back to Draft" : "Mark Ready for review"}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border transition-colors",
                    isReady
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                      : "border-border bg-muted/60 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <ShieldCheckIcon className="h-3 w-3" />
                  {isReady ? "Ready" : "Draft"}
                </button>
              )}
              {meta?.source_project && (
                <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-300">
                  {meta.source_project}
                </span>
              )}
              {meta?.ticket_ref && (
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {meta.ticket_ref}
                </span>
              )}
              {br.latest_run && (
                <button
                  type="button"
                  onClick={() => onOpenRunInDag(repo.name, br.latest_run!.id)}
                  className="hover:opacity-85"
                  title={`Open CI Run #${br.latest_run.id}`}
                >
                  <CiStatusPill status={br.latest_run.status} />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                HEAD <code className="font-mono text-foreground/90">{br.sha.slice(0, 8)}</code>
              </span>
              <span>by {br.author}</span>
              <span>{formatDateTime(br.committed_at)}</span>
              {!isProtected && (
                <span className="font-mono text-[11px]">
                  <span className="text-emerald-400">+{br.ahead_parent}</span>
                  {br.behind_parent > 0 && (
                    <span className="text-amber-300"> -{br.behind_parent}</span>
                  )}{" "}
                  vs {br.parent ?? defBranch}
                </span>
              )}
              {diff && !isProtected && (
                <span className="font-mono text-[11px]">
                  {diff.files_changed} file{diff.files_changed === 1 ? "" : "s"} (
                  <span className="text-emerald-400">+{diff.insertions}</span>{" "}
                  <span className="text-rose-400">-{diff.deletions}</span>)
                </span>
              )}
            </div>
          </div>

          {/* Primary action buttons */}
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {br.has_ci && (
              <button
                type="button"
                onClick={() => onTriggerCi(repo, br)}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
              >
                <PlayIcon className="h-3.5 w-3.5 text-muted-foreground" />
                Run CI
              </button>
            )}

            {!isProtected &&
              (activeQ ? (
                <button
                  type="button"
                  onClick={() => {
                    if (activeQ.run_id) {
                      onOpenRunInDag(repo.name, activeQ.run_id);
                    } else {
                      onOpenQueue(repo.name);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25"
                >
                  <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                  Queue #{activeQ.id}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    onApproveAndQueue(
                      repo,
                      br,
                      meta?.parent_branch ?? (br.parent && br.parent !== defBranch ? br.parent : null),
                    )
                  }
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                    isReady
                      ? "bg-emerald-600 text-white hover:bg-emerald-500"
                      : "border border-border bg-background text-foreground hover:bg-muted",
                  )}
                >
                  <GitMergeIcon className="h-3.5 w-3.5" />
                  Approve & Queue
                </button>
              ))}

            {!isProtected &&
              onDeleteBranch &&
              (confirmDelete ? (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteBranch(repo.name, br.name);
                      setConfirmDelete(false);
                    }}
                    className="rounded-md bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
                  >
                    Confirm delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-md border border-border px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  title={`Delete branch ${br.name}`}
                  className="rounded-md border border-border p-1.5 text-muted-foreground hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-400 transition-colors"
                >
                  <Trash2Icon className="h-3.5 w-3.5" />
                </button>
              ))}
          </div>
        </div>

        {/* Review warning banner (advisory, non-blocking for humans) */}
        {!isProtected && (reviewSummary.changes_requested > 0 || reviewSummary.unresolved > 0) && (
          <div
            className={cn(
              "rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 flex-wrap",
              reviewSummary.changes_requested > 0
                ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
                : "border-amber-500/30 bg-amber-500/10 text-amber-200",
            )}
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
              {reviewSummary.changes_requested > 0
                ? `${reviewSummary.changes_requested} unresolved change request${reviewSummary.changes_requested > 1 ? "s" : ""}`
                : `${reviewSummary.unresolved} open review thread${reviewSummary.unresolved > 1 ? "s" : ""}`}
              {reviewSummary.approved > 0
                ? ` · ${reviewSummary.approved} approval${reviewSummary.approved > 1 ? "s" : ""}`
                : ""}
            </span>
            {subTab !== "reviews" && (
              <button
                type="button"
                onClick={() => setSubTab("reviews")}
                className="underline hover:opacity-85"
              >
                Jump to reviews
              </button>
            )}
          </div>
        )}

        {/* Squash & Merge Commit Message / Branch Notes */}
        <div className="border-t border-border/70 pt-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Squash & Merge Commit Message
            </span>
            {!isProtected && (
              <button
                type="button"
                onClick={() => (editingMeta ? setEditingMeta(false) : openMetaEditor())}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <PencilIcon className="h-3 w-3" />
                {editingMeta ? "Close editor" : meta?.title || meta?.description ? "Edit" : "Add notes"}
              </button>
            )}
          </div>

          {editingMeta ? (
            <div className="rounded-lg border border-border bg-background/80 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">Branch metadata</span>
                <div className="inline-flex items-center gap-1">
                  {(["draft", "ready"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setMetaReady(st)}
                      className={cn(
                        "rounded-md px-2 py-0.5 text-[11px] border transition-colors",
                        metaReady === st
                          ? st === "ready"
                            ? "border-amber-500/50 bg-amber-500/15 text-amber-300 font-medium"
                            : "border-foreground/30 bg-muted text-foreground font-medium"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {st === "ready" ? "Ready for review" : "Draft"}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="text"
                value={metaTitle}
                onChange={(e) => setMetaTitle(e.target.value)}
                placeholder="Short commit subject for Squash & Merge..."
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-foreground/30"
              />
              <textarea
                rows={5}
                value={metaDesc}
                onChange={(e) => setMetaDesc(e.target.value)}
                placeholder="Why, how, simulation / test results..."
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-mono leading-relaxed focus:outline-none focus:ring-1 focus:ring-foreground/30"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={metaParent}
                  onChange={(e) => setMetaParent(e.target.value)}
                  placeholder="Parent branch (optional, for stacks)"
                  className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-mono"
                />
                <input
                  type="text"
                  value={metaTicket}
                  onChange={(e) => setMetaTicket(e.target.value)}
                  placeholder="Ticket ref (optional, e.g. STM32N6 (#2377))"
                  className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-mono"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingMeta(false)}
                  className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saveMetaMut.isPending}
                  onClick={() =>
                    saveMetaMut.mutate({
                      title: metaTitle.trim() || null,
                      description: metaDesc.trim() || null,
                      ready_status: metaReady,
                      parent_branch: metaParent.trim() || null,
                      ticket_ref: metaTicket.trim() || null,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-foreground text-background px-3 py-1 text-xs font-medium hover:opacity-90 disabled:opacity-50"
                >
                  {saveMetaMut.isPending && <Loader2Icon className="h-3 w-3 animate-spin" />}
                  Save
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="text-sm font-medium text-foreground">
                {meta?.title || br.subject}
              </div>
              {meta?.description ? (
                <div className="rounded-lg border border-border/70 bg-background/60 px-3 py-2.5 text-xs text-foreground/90 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                  {meta.description}
                </div>
              ) : (
                <div className="text-xs text-muted-foreground italic">
                  No long description yet.
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Sub-tabs bar */}
      <div className="flex items-center gap-1 border-b border-border pb-2 flex-wrap">
        {(
          [
            {
              id: "reviews" as const,
              label: "Reviews & Discussion",
              icon: MessageSquareIcon,
              count: comments.length,
              badge:
                reviewSummary.changes_requested > 0
                  ? { text: `${reviewSummary.changes_requested} req`, tone: "rose" as const }
                  : reviewSummary.unresolved > 0
                    ? { text: `${reviewSummary.unresolved} open`, tone: "amber" as const }
                    : reviewSummary.approved > 0
                      ? { text: `${reviewSummary.approved} ok`, tone: "emerald" as const }
                      : null,
            },
            {
              id: "files" as const,
              label: "Files & Diff",
              icon: FileCode2Icon,
              count: diff?.files_changed ?? 0,
              badge: null,
            },
            {
              id: "commits" as const,
              label: "Commits",
              icon: GitCommitHorizontalIcon,
              count: diff?.ahead ?? 0,
              badge: null,
            },
            {
              id: "ci" as const,
              label: "CI Runs",
              icon: PlayIcon,
              count: recentRuns.length,
              badge: null,
            },
          ]
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium border transition-colors",
                active
                  ? "border-foreground/30 bg-muted text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/40",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
              <span className="font-mono text-[11px] opacity-75">({t.count})</span>
              {t.badge && (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                    t.badge.tone === "rose"
                      ? "bg-rose-500/20 text-rose-300"
                      : t.badge.tone === "amber"
                        ? "bg-amber-500/20 text-amber-300"
                        : "bg-emerald-500/20 text-emerald-300",
                  )}
                >
                  {t.badge.text}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: REVIEWS & DISCUSSION */}
      {subTab === "reviews" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-3 text-muted-foreground">
              <span>
                {reviewSummary.unresolved} open thread{reviewSummary.unresolved === 1 ? "" : "s"}
              </span>
              {reviewSummary.changes_requested > 0 && (
                <span className="text-rose-300 font-medium">
                  · {reviewSummary.changes_requested} change request
                  {reviewSummary.changes_requested === 1 ? "" : "s"}
                </span>
              )}
              {reviewSummary.approved > 0 && (
                <span className="text-emerald-400 font-medium">
                  · {reviewSummary.approved} approval{reviewSummary.approved === 1 ? "" : "s"}
                </span>
              )}
            </div>
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setUnresolvedOnly(false)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs border transition-colors",
                  !unresolvedOnly
                    ? "border-foreground/30 bg-muted text-foreground font-medium"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                All ({comments.filter((c) => c.parent_id == null).length})
              </button>
              <button
                type="button"
                onClick={() => setUnresolvedOnly(true)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs border transition-colors",
                  unresolvedOnly
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-300 font-medium"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                Unresolved ({reviewSummary.unresolved})
              </button>
            </div>
          </div>

          {threads.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card/50 p-6 text-center text-xs text-muted-foreground space-y-1">
              <div>
                {unresolvedOnly
                  ? "No unresolved review threads on this branch."
                  : "No review comments on this branch yet."}
              </div>
              <div className="text-[11px] opacity-80">
                Agents and humans can post reviews, request changes on specific files/lines, and
                resolve threads here.
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {threads.map(({ root, replies }) => {
                const isOutdated =
                  Boolean(root.commit_sha) &&
                  root.commit_sha !== br.sha &&
                  root.commit_sha!.slice(0, 8) !== br.sha.slice(0, 8);
                const isReplying = replyingToId === root.id;
                return (
                  <div
                    key={root.id}
                    className={cn(
                      "rounded-xl border bg-card overflow-hidden",
                      root.resolved
                        ? "border-border/60 opacity-75"
                        : root.kind === "changes_requested"
                          ? "border-rose-500/35"
                          : root.kind === "approved"
                            ? "border-emerald-500/35"
                            : "border-border",
                    )}
                  >
                    {/* Root thread header */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3.5 py-2 text-xs">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-foreground">
                          {root.author_label || shortUser(root.author)}
                        </span>
                        {root.author_label && (
                          <span className="text-[11px] text-muted-foreground">
                            ({shortUser(root.author)})
                          </span>
                        )}
                        <CommentKindBadge kind={root.kind} />
                        {root.file_path && (
                          <button
                            type="button"
                            onClick={() => jumpToFileInDiff(root.file_path!)}
                            className="inline-flex items-center gap-1 rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-sky-500/25"
                            title="Open file diff"
                          >
                            <FileCode2Icon className="h-2.5 w-2.5" />
                            {root.file_path}
                            {root.line ? `:${root.line}` : ""}
                          </button>
                        )}
                        {root.commit_sha && (
                          <span
                            className={cn(
                              "font-mono text-[10px] rounded px-1.5 py-0.5",
                              isOutdated
                                ? "bg-amber-500/10 text-amber-300"
                                : "bg-muted text-muted-foreground",
                            )}
                            title={
                              isOutdated
                                ? `Posted on older commit ${root.commit_sha.slice(0, 8)} (HEAD is ${br.sha.slice(0, 8)})`
                                : `Posted on commit ${root.commit_sha.slice(0, 8)}`
                            }
                          >
                            {root.commit_sha.slice(0, 8)}
                            {isOutdated ? " · outdated" : ""}
                          </span>
                        )}
                        <span className="text-[11px] text-muted-foreground">
                          · {formatDateTime(root.created_at)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {root.resolved && (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
                            Resolved{root.resolved_by ? ` by ${shortUser(root.resolved_by)}` : ""}
                          </span>
                        )}
                        {root.kind !== "approved" && (
                          <button
                            type="button"
                            disabled={updateCommentMut.isPending}
                            onClick={() =>
                              updateCommentMut.mutate({
                                commentId: root.id,
                                resolved: !root.resolved,
                              })
                            }
                            className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted"
                          >
                            {root.resolved ? "Reopen" : "Resolve"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (isReplying) {
                              setReplyingToId(null);
                              setReplyBody("");
                            } else {
                              setReplyingToId(root.id);
                              setReplyBody("");
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted"
                        >
                          <ReplyIcon className="h-3 w-3" />
                          Reply
                        </button>
                        <button
                          type="button"
                          disabled={deleteCommentMut.isPending}
                          onClick={() => deleteCommentMut.mutate(root.id)}
                          title="Delete thread"
                          className="rounded-md p-1 text-muted-foreground hover:text-rose-400 hover:bg-rose-500/10"
                        >
                          <Trash2Icon className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* Root comment body */}
                    <div className="px-3.5 py-2.5 text-xs text-foreground/95 whitespace-pre-wrap leading-relaxed">
                      {root.body}
                    </div>

                    {/* Replies */}
                    {replies.length > 0 && (
                      <div className="border-t border-border/60 bg-background/40 divide-y divide-border/50">
                        {replies.map((rep) => (
                          <div key={rep.id} className="pl-7 pr-3.5 py-2 space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <div className="flex items-center gap-1.5">
                                <span className="font-medium text-foreground">
                                  {rep.author_label || shortUser(rep.author)}
                                </span>
                                {rep.author_label && (
                                  <span className="text-muted-foreground">
                                    ({shortUser(rep.author)})
                                  </span>
                                )}
                                {rep.commit_sha && (
                                  <code className="text-[10px] text-muted-foreground">
                                    {rep.commit_sha.slice(0, 8)}
                                  </code>
                                )}
                                <span className="text-muted-foreground">
                                  · {formatDateTime(rep.created_at)}
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={deleteCommentMut.isPending}
                                onClick={() => deleteCommentMut.mutate(rep.id)}
                                title="Delete reply"
                                className="rounded p-0.5 text-muted-foreground hover:text-rose-400"
                              >
                                <Trash2Icon className="h-3 w-3" />
                              </button>
                            </div>
                            <div className="text-xs text-foreground/90 whitespace-pre-wrap leading-relaxed">
                              {rep.body}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Inline reply composer */}
                    {isReplying && (
                      <div className="border-t border-border/60 bg-background/60 p-3 space-y-2">
                        <textarea
                          rows={3}
                          value={replyBody}
                          onChange={(e) => setReplyBody(e.target.value)}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && replyBody.trim()) {
                              e.preventDefault();
                              createCommentMut.mutate({
                                body: replyBody.trim(),
                                parent_id: root.id,
                              });
                            }
                          }}
                          placeholder="Write a reply... (Ctrl+Enter to send)"
                          className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs leading-relaxed focus:outline-none focus:ring-1 focus:ring-foreground/30"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingToId(null);
                              setReplyBody("");
                            }}
                            className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={createCommentMut.isPending || !replyBody.trim()}
                            onClick={() =>
                              createCommentMut.mutate({
                                body: replyBody.trim(),
                                parent_id: root.id,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md bg-foreground text-background px-3 py-1 text-xs font-medium hover:opacity-90 disabled:opacity-50"
                          >
                            {createCommentMut.isPending && (
                              <Loader2Icon className="h-3 w-3 animate-spin" />
                            )}
                            Send reply
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* New Comment / Review Composer */}
          <div className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">Add review or comment</span>
              <div className="inline-flex items-center gap-1">
                {(
                  [
                    { id: "comment" as const, label: "Comment" },
                    { id: "changes_requested" as const, label: "Request changes" },
                    { id: "approved" as const, label: "Approve" },
                  ]
                ).map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    onClick={() => setNewCommentKind(k.id)}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-[11px] border transition-colors",
                      newCommentKind === k.id
                        ? k.id === "changes_requested"
                          ? "border-rose-500/50 bg-rose-500/15 text-rose-300 font-medium"
                          : k.id === "approved"
                            ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 font-medium"
                            : "border-foreground/30 bg-muted text-foreground font-medium"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {k.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px] gap-2">
              <input
                type="text"
                value={newCommentFile}
                onChange={(e) => setNewCommentFile(e.target.value)}
                placeholder="Optional file path (e.g. cppstryx/src/guidance.cpp)"
                className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-mono"
              />
              <input
                type="number"
                min={1}
                value={newCommentLine}
                onChange={(e) => setNewCommentLine(e.target.value)}
                placeholder="Line #"
                className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-mono"
              />
            </div>

            <textarea
              rows={4}
              value={newCommentBody}
              onChange={(e) => setNewCommentBody(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && newCommentBody.trim()) {
                  e.preventDefault();
                  const parsedLine = newCommentLine.trim()
                    ? Number.parseInt(newCommentLine.trim(), 10)
                    : null;
                  createCommentMut.mutate({
                    body: newCommentBody.trim(),
                    kind: newCommentKind,
                    file_path: newCommentFile.trim() || null,
                    line: parsedLine && !Number.isNaN(parsedLine) ? parsedLine : null,
                  });
                }
              }}
              placeholder="Write your review feedback, questions, or approval note... (Ctrl+Enter to submit)"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs leading-relaxed focus:outline-none focus:ring-1 focus:ring-foreground/30"
            />

            {createCommentMut.isError && (
              <div className="text-xs text-rose-400">{String(createCommentMut.error)}</div>
            )}

            <div className="flex items-center justify-end">
              <button
                type="button"
                disabled={createCommentMut.isPending || !newCommentBody.trim()}
                onClick={() => {
                  const parsedLine = newCommentLine.trim()
                    ? Number.parseInt(newCommentLine.trim(), 10)
                    : null;
                  createCommentMut.mutate({
                    body: newCommentBody.trim(),
                    kind: newCommentKind,
                    file_path: newCommentFile.trim() || null,
                    line: parsedLine && !Number.isNaN(parsedLine) ? parsedLine : null,
                  });
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                  newCommentKind === "changes_requested"
                    ? "bg-rose-600 text-white hover:bg-rose-500"
                    : newCommentKind === "approved"
                      ? "bg-emerald-600 text-white hover:bg-emerald-500"
                      : "bg-foreground text-background hover:opacity-90",
                )}
              >
                {createCommentMut.isPending ? (
                  <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <SendIcon className="h-3.5 w-3.5" />
                )}
                {newCommentKind === "changes_requested"
                  ? "Request changes"
                  : newCommentKind === "approved"
                    ? "Submit approval"
                    : "Post comment"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FILES & DIFF */}
      {subTab === "files" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-muted-foreground">
              Diff vs <code className="font-mono text-foreground">{diff?.diff_base ?? defBranch}</code>
              {" · "}
              {diff?.files_changed ?? 0} file{(diff?.files_changed ?? 0) === 1 ? "" : "s"} (
              <span className="font-mono text-emerald-400">+{diff?.insertions ?? 0}</span>{" "}
              <span className="font-mono text-rose-400">-{diff?.deletions ?? 0}</span>)
            </div>
            <input
              type="text"
              value={fileSearch}
              onChange={(e) => setFileSearch(e.target.value)}
              placeholder="Filter files..."
              className="rounded-md border border-border bg-background px-2.5 py-1 text-xs w-56"
            />
          </div>

          {filteredFiles.length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
              No changed files match.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredFiles.map((f) => {
                const key = `${branchName}:${f.path}`;
                const patchState = expandedPatches[key];
                const isOpen = Boolean(patchState);
                const fileComments = commentsCountByFile.get(f.path);
                return (
                  <div
                    key={f.path}
                    className="rounded-xl border border-border bg-card overflow-hidden"
                  >
                    <div className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs hover:bg-muted/30 transition-colors">
                      <button
                        type="button"
                        onClick={() => void toggleFilePatch(f.path)}
                        className="min-w-0 flex-1 flex items-center gap-2 text-left"
                      >
                        {isOpen ? (
                          <ChevronDownIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        ) : (
                          <ChevronRightIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        )}
                        <span className="font-mono text-foreground truncate">{f.path}</span>
                        {fileComments && (
                          <span
                            className={cn(
                              "rounded-full px-1.5 py-0.5 text-[10px] font-medium shrink-0",
                              fileComments.unresolved > 0
                                ? "bg-amber-500/20 text-amber-300"
                                : "bg-muted text-muted-foreground",
                            )}
                          >
                            {fileComments.total} comment{fileComments.total > 1 ? "s" : ""}
                          </span>
                        )}
                      </button>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="font-mono text-[11px]">
                          <span className="text-emerald-400">+{f.additions}</span>{" "}
                          <span className="text-rose-400">-{f.deletions}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => startCommentOnFileLine(f.path)}
                          className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted"
                          title="Add review comment on this file"
                        >
                          Comment
                        </button>
                      </div>
                    </div>

                    {patchState && (
                      <div className="border-t border-border bg-background/80 overflow-x-auto">
                        {patchState === "loading" ? (
                          <div className="p-3 text-xs text-muted-foreground flex items-center gap-2">
                            <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                            Loading patch...
                          </div>
                        ) : patchState === "error" ? (
                          <div className="p-3 text-xs text-rose-400">Failed to load patch.</div>
                        ) : patchState.binary ? (
                          <div className="p-3 text-xs text-muted-foreground italic">
                            Binary file changed.
                          </div>
                        ) : !patchState.patch ? (
                          <div className="p-3 text-xs text-muted-foreground italic">
                            Empty diff (mode or rename change only).
                          </div>
                        ) : (
                          <div className="font-mono text-[11px] leading-5">
                            {patchState.truncated && (
                              <div className="px-3 py-1 bg-amber-500/10 text-amber-300 border-b border-amber-500/20 text-[11px]">
                                Diff truncated at 200 KB.
                              </div>
                            )}
                            {parseUnifiedPatch(patchState.patch).map((ln, idx) => (
                              <div
                                key={idx}
                                className={cn(
                                  "flex items-stretch px-2 group",
                                  ln.kind === "add" && "bg-emerald-500/10 text-emerald-200",
                                  ln.kind === "del" && "bg-rose-500/10 text-rose-200",
                                  ln.kind === "hunk" && "bg-sky-500/10 text-sky-300",
                                  ln.kind === "meta" && "text-muted-foreground/70 bg-muted/20",
                                  ln.kind === "ctx" && "text-foreground/85",
                                )}
                              >
                                <span className="w-10 shrink-0 select-none text-right pr-2 text-[10px] text-muted-foreground/60">
                                  {ln.oldLine ?? ""}
                                </span>
                                <span className="w-10 shrink-0 select-none text-right pr-2 text-[10px] text-muted-foreground/60">
                                  {ln.newLine ?? ""}
                                </span>
                                {ln.newLine != null ? (
                                  <button
                                    type="button"
                                    onClick={() => startCommentOnFileLine(f.path, ln.newLine)}
                                    title={`Comment on ${f.path}:${ln.newLine}`}
                                    className="w-5 shrink-0 opacity-0 group-hover:opacity-100 text-sky-400 hover:text-sky-300 transition-opacity"
                                  >
                                    +
                                  </button>
                                ) : (
                                  <span className="w-5 shrink-0" />
                                )}
                                <span className="whitespace-pre">{ln.text}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: COMMITS */}
      {subTab === "commits" && (
        <div className="rounded-xl border border-border bg-card divide-y divide-border/70">
          {!diff?.commits?.length ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              No commits ahead of {diff?.diff_base ?? defBranch}.
            </div>
          ) : (
            diff.commits.map((c) => (
              <div key={c.sha} className="px-4 py-2.5 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <code className="font-mono text-[11px] text-sky-400 shrink-0">{c.sha}</code>
                    <span className="font-medium text-foreground truncate">{c.subject}</span>
                  </div>
                  <span className="text-[11px] text-muted-foreground shrink-0">{c.author}</span>
                </div>
                {c.body && (
                  <div className="pl-16 text-[11px] text-muted-foreground whitespace-pre-wrap">
                    {c.body}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 4: CI RUNS */}
      {subTab === "ci" && (
        <div className="rounded-xl border border-border bg-card divide-y divide-border/70">
          {recentRuns.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              No CI runs recorded for this branch yet.
            </div>
          ) : (
            recentRuns.map((run) => (
              <div
                key={run.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-muted/25"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-mono font-medium text-foreground">#{run.id}</span>
                  <CiStatusPill status={run.status} />
                  <code className="font-mono text-[11px] text-muted-foreground">
                    {run.sha.slice(0, 8)}
                  </code>
                  <span className="text-muted-foreground">
                    {run.trigger_kind}
                    {run.triggered_by ? ` · ${shortUser(run.triggered_by)}` : ""}
                  </span>
                  <span className="text-muted-foreground">
                    · {formatDateTime(run.created_at)} ·{" "}
                    {formatDuration(run.started_at, run.finished_at)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenRunInDag(repo.name, run.id)}
                  className="rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-muted"
                >
                  Open DAG & Logs
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
