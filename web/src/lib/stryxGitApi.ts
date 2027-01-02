import { useQuery } from "@tanstack/react-query";
import { isBootFallbackInfo } from "@/lib/bootCapabilities";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import { authenticatedFetch } from "@/lib/identity";

export interface StryxDagNode {
  name: string;
  logical_name: string;
  needs: string[];
  runner: string;
  gpu: boolean;
  manual_only: boolean;
  allow_failure: boolean;
  image: string;
}

export interface StryxCiJobSpec {
  name: string;
  runner: string;
  gpu: boolean;
  manual_only: boolean;
  shards: number;
  vm_images: string[];
  needs?: string[];
}

export interface StryxApproval {
  repo: string;
  branch: string;
  sha: string;
  approver: string;
  created_at: number;
}

export interface StryxBranchQueueRef {
  id: number;
  status: string;
  run_id?: number | null;
}

export interface StryxDiffFileStat {
  path: string;
  additions: number;
  deletions: number;
}

export interface StryxDiffCommit {
  sha: string;
  author: string;
  subject: string;
  body: string;
}

export interface StryxBranchDiffSummary {
  subject: string;
  body?: string;
  author: string;
  diff_base?: string;
  ahead: number;
  files_changed: number;
  insertions: number;
  deletions: number;
  files: StryxDiffFileStat[];
  commits?: StryxDiffCommit[];
}

export interface StryxQueueCiRef {
  id: number;
  status: string;
  summary: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export interface StryxMergeQueueItem {
  id: number;
  repo: string;
  branch: string;
  source_sha: string;
  target_branch: string;
  parent_branch?: string | null;
  title?: string | null;
  description?: string | null;
  merge_strategy?: "squash" | "rebase";
  requested_by: string;
  status: string; // awaiting_approval | queued | rebasing | testing | merged | failed | cancelled
  run_id: number | null;
  merged_sha: string | null;
  delete_branch: boolean;
  source_project: string | null;
  ticket_ref: string | null;
  detail: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  position?: number | null;
  approvals?: StryxApproval[];
  diff_summary?: StryxBranchDiffSummary | null;
  latest_ci_run?: StryxQueueCiRef | null;
  current_branch_sha?: string | null;
  stale?: boolean;
  blocked_by_parent?: boolean;
  parent_status?: string | null;
  blocked_reason?: string | null;
}

export interface StryxBranchReviewSummary {
  total: number;
  unresolved: number;
  changes_requested: number;
  approved: number;
}

export interface StryxLinkedTicket {
  project_id: string;
  project_name: string;
  ticket_id: string;
  number: number | null;
  ref: string;
  title: string;
  stage_id: string;
  stage_name: string;
  stage_color: string | null;
  is_complete: boolean;
  assignee: string | null;
  needs_human: boolean;
  approved: boolean;
  updated_at: number;
  url: string;
}

export interface StryxBranchComment {
  id: number;
  repo: string;
  branch: string;
  parent_id: number | null;
  author: string;
  author_label: string | null;
  kind: "comment" | "changes_requested" | "approved";
  body: string;
  file_path: string | null;
  line: number | null;
  commit_sha: string | null;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface StryxBranchFilePatch {
  path: string;
  diff_base: string;
  patch: string;
  truncated: boolean;
  binary: boolean;
}

export interface StryxBranch {
  name: string;
  sha: string;
  committed_at: number | null;
  author: string;
  subject: string;
  is_protected?: boolean;
  has_ci: boolean;
  ci_jobs: StryxCiJobSpec[];
  dag?: StryxDagNode[];
  approvals?: StryxApproval[];
  active_queue_item?: StryxBranchQueueRef | null;
  meta?: StryxBranchMetadata | null;
  review_summary?: StryxBranchReviewSummary | null;
  linked_tickets?: StryxLinkedTicket[];
}

export interface StryxBranchDetailBranch extends StryxBranch {
  latest_run?: { id: number; status: string; summary: string | null } | null;
  parent: string | null;
  ancestors: string[];
  children: string[];
  ahead_main: number;
  behind_main: number;
  ahead_parent: number;
  behind_parent: number;
}

export interface StryxBranchDetailResponse {
  repo: string;
  default_branch: string;
  branch: StryxBranchDetailBranch;
  diff: StryxBranchDiffSummary;
  comments: StryxBranchComment[];
  recent_runs: StryxCiRun[];
}

export interface StryxBranchesPage {
  repo: string;
  total: number;
  filtered: number;
  offset: number;
  limit: number;
  branches: StryxBranch[];
}

export interface StryxCiJobRun {
  id: number;
  run_id: number;
  job_name: string;
  status: string;
  k8s_job_name: string | null;
  image: string | null;
  exit_code: number | null;
  summary: string | null;
  started_at: number | null;
  finished_at: number | null;
  needs?: string[];
  all_needs?: string[];
  runner?: string;
  gpu?: boolean;
  logical_name?: string;
  allow_failure?: boolean;
}

export interface StryxArtifact {
  id: number;
  repo: string;
  name: string;
  run_id: number | null;
  run_status?: string | null;
  job_name: string | null;
  branch: string | null;
  sha: string | null;
  ref: string | null;
  s3_key: string;
  sha256: string;
  size_bytes: number;
  content_type: string;
  pinned: boolean;
  uploaded_by: string | null;
  created_at: number;
  expires_at: number | null;
  download_url: string;
  sha256_url: string;
  stable_url: string;
}

export interface StryxArtifactsResponse {
  repo: string;
  default_branch: string;
  s3_configured: boolean;
  bucket: string | null;
  region: string | null;
  latest_default_branch: StryxArtifact[];
  artifacts: StryxArtifact[];
}

export interface StryxCiRun {
  id: number;
  repo: string;
  branch: string;
  sha: string;
  trigger_kind: string;
  triggered_by: string | null;
  status: string;
  job_name: string | null;
  image: string | null;
  exit_code: number | null;
  summary: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  jobs?: StryxCiJobRun[];
  dag?: StryxDagNode[];
  artifacts?: StryxArtifact[];
}

export interface StryxRepoMember {
  repo: string;
  user_id: string;
  role: "read" | "write" | "admin";
  added_by: string | null;
  created_at: number;
}

export interface StryxDirectoryUser {
  user_id: string;
  is_admin: boolean;
  is_guest: boolean;
}

export interface StryxRepoAccess {
  repo: string;
  visibility: "internal" | "private";
  default_branch: string;
  protected_branches: string;
  can_manage: boolean;
  members: StryxRepoMember[];
  directory_users: StryxDirectoryUser[];
}

export interface StryxBranchMetadata {
  repo: string;
  branch: string;
  title: string | null;
  description: string | null;
  ready_status: "draft" | "ready";
  parent_branch: string | null;
  ticket_ref: string | null;
  source_project: string | null;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface StryxBranchTreeNode extends StryxBranch {
  latest_run?: { id: number; status: string; summary: string | null } | null;
  parent: string | null;
  parent_source: "root" | "git" | "queue" | "meta";
  depth: number;
  ahead_main: number;
  behind_main: number;
  ahead_parent: number;
  behind_parent: number;
  subtree_size: number;
  max_subtree_committed_at: number | null;
  children: StryxBranchTreeNode[];
}

export interface StryxBranchTreeResponse {
  repo: string;
  default_branch: string;
  days: number;
  queue_only: boolean;
  ready_only: boolean;
  total_branches: number;
  active_branches: number;
  ready_count: number;
  stack_count: number;
  root: StryxBranchTreeNode | null;
}

export interface StryxRepo {
  name: string;
  clone_url: string;
  visibility: "internal" | "private";
  default_branch: string;
  protected_branches: string;
  created_by: string | null;
  created_at: number;
  branch_count?: number;
  member_count?: number;
  artifact_count?: number;
  can_manage?: boolean;
  ready_branch_count?: number;
  awaiting_approval_count?: number;
  running_queue_count?: number;
  branches?: StryxBranch[];
  latest_run?: StryxCiRun | null;
}

export interface StryxGitToken {
  id: string;
  user_id: string;
  label: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  token?: string;
}

async function readError(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(raw) as { detail?: unknown; message?: unknown };
    if (typeof parsed.detail === "string") return parsed.detail;
    if (parsed.detail && typeof parsed.detail === "object") return JSON.stringify(parsed.detail);
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // ignore JSON parse failure
  }
  return raw || `HTTP ${res.status}`;
}

export async function fetchStryxGitAccess(): Promise<boolean> {
  try {
    const res = await authenticatedFetch("/v1/stryx-git/access");
    if (!res.ok) return false;
    const data = (await res.json()) as { enabled?: boolean };
    return data.enabled === true;
  } catch {
    return false;
  }
}

export function useStryxGitAccess(): boolean {
  const info = useServerInfo();
  const ready = info !== "loading" && !isBootFallbackInfo(info);
  const { data } = useQuery<boolean>({
    queryKey: ["stryx-git-access"],
    enabled: ready,
    queryFn: fetchStryxGitAccess,
    staleTime: 5 * 60_000,
    retry: 0,
  });
  return data === true;
}

export async function fetchStryxRepos(): Promise<StryxRepo[]> {
  const res = await authenticatedFetch("/v1/stryx-git/repos");
  if (!res.ok) throw new Error(await readError(res));
  const data = (await res.json()) as { repos?: StryxRepo[] };
  return data.repos ?? [];
}

export async function fetchStryxRepoBranches(
  repo: string,
  params?: { q?: string; filter?: "all" | "ci" | "queued" | "ready"; limit?: number; offset?: number },
): Promise<StryxBranchesPage> {
  const qs = new URLSearchParams();
  if (params?.q?.trim()) qs.set("q", params.q.trim());
  if (params?.filter && params.filter !== "all") qs.set("filter", params.filter);
  if (params?.limit != null) qs.set("limit", String(params.limit));
  if (params?.offset != null) qs.set("offset", String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branches${suffix}`,
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxBranchesPage;
}

export async function fetchStryxRepoBranchTree(
  repo: string,
  params?: { days?: number; queueOnly?: boolean; readyOnly?: boolean },
): Promise<StryxBranchTreeResponse> {
  const qs = new URLSearchParams();
  if (params?.days != null) qs.set("days", String(params.days));
  if (params?.queueOnly) qs.set("queue_only", "true");
  if (params?.readyOnly) qs.set("ready_only", "true");
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branches/tree${suffix}`,
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxBranchTreeResponse;
}

export async function updateStryxBranchMeta(
  repo: string,
  payload: {
    branch: string;
    title?: string | null;
    description?: string | null;
    ready_status?: "draft" | "ready";
    parent_branch?: string | null;
    ticket_ref?: string | null;
    source_project?: string | null;
  },
): Promise<{ repo: string; branch: string; meta: StryxBranchMetadata }> {
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branch-meta`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as { repo: string; branch: string; meta: StryxBranchMetadata };
}

export async function fetchStryxBranchDiff(
  repo: string,
  branch: string,
  parent?: string | null,
): Promise<StryxBranchDiffSummary> {
  const qs = new URLSearchParams({ branch });
  if (parent) qs.set("parent", parent);
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branch-diff?${qs.toString()}`,
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxBranchDiffSummary;
}

export async function fetchStryxBranchFilePatch(
  repo: string,
  branch: string,
  path: string,
  parent?: string | null,
): Promise<StryxBranchFilePatch> {
  const qs = new URLSearchParams({ branch, path });
  if (parent) qs.set("parent", parent);
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branch-diff-file?${qs.toString()}`,
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxBranchFilePatch;
}

export async function fetchStryxBranchDetail(
  repo: string,
  branch: string,
): Promise<StryxBranchDetailResponse> {
  const qs = new URLSearchParams({ branch });
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branch-detail?${qs.toString()}`,
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxBranchDetailResponse;
}

export async function createStryxBranchComment(
  repo: string,
  payload: {
    branch: string;
    body: string;
    kind?: "comment" | "changes_requested" | "approved";
    parent_id?: number | null;
    author_label?: string | null;
    file_path?: string | null;
    line?: number | null;
  },
): Promise<StryxBranchComment> {
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branch-comments`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxBranchComment;
}

export async function updateStryxBranchComment(
  commentId: number,
  payload: {
    body?: string;
    kind?: "comment" | "changes_requested" | "approved";
    resolved?: boolean;
  },
): Promise<StryxBranchComment> {
  const res = await authenticatedFetch(`/v1/stryx-git/branch-comments/${commentId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxBranchComment;
}

export async function deleteStryxBranchComment(commentId: number): Promise<void> {
  const res = await authenticatedFetch(`/v1/stryx-git/branch-comments/${commentId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await readError(res));
}

export async function deleteStryxBranch(repo: string, branch: string): Promise<void> {
  const encodedBranch = branch
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/branches/${encodedBranch}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(await readError(res));
}

export async function createStryxRepo(payload: {
  name: string;
  visibility?: "internal" | "private";
  default_branch?: string;
  protected_branches?: string;
}): Promise<StryxRepo> {
  const res = await authenticatedFetch("/v1/stryx-git/repos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxRepo;
}

export async function updateStryxRepo(
  repo: string,
  payload: {
    visibility?: "internal" | "private";
    default_branch?: string;
    protected_branches?: string;
  },
): Promise<StryxRepo> {
  const res = await authenticatedFetch(`/v1/stryx-git/repos/${encodeURIComponent(repo)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxRepo;
}

export async function fetchStryxRepoAccess(repo: string): Promise<StryxRepoAccess> {
  const res = await authenticatedFetch(`/v1/stryx-git/repos/${encodeURIComponent(repo)}/access`);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxRepoAccess;
}

export async function upsertStryxRepoMember(
  repo: string,
  payload: { user_id: string; role: "read" | "write" | "admin" },
): Promise<StryxRepoMember> {
  const res = await authenticatedFetch(`/v1/stryx-git/repos/${encodeURIComponent(repo)}/members`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxRepoMember;
}

export async function removeStryxRepoMember(repo: string, userId: string): Promise<void> {
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/members/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(await readError(res));
}

export async function fetchStryxRuns(params?: {
  repo?: string;
  branch?: string;
  limit?: number;
}): Promise<StryxCiRun[]> {
  const qs = new URLSearchParams();
  if (params?.repo) qs.set("repo", params.repo);
  if (params?.branch) qs.set("branch", params.branch);
  if (params?.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await authenticatedFetch(`/v1/stryx-git/runs${suffix}`);
  if (!res.ok) throw new Error(await readError(res));
  const data = (await res.json()) as { runs?: StryxCiRun[] };
  return data.runs ?? [];
}

export async function fetchStryxRunLogs(runId: number, job?: string | null): Promise<string> {
  const qs = job ? `?job=${encodeURIComponent(job)}` : "";
  const res = await authenticatedFetch(`/v1/stryx-git/runs/${runId}/logs${qs}`);
  if (!res.ok) throw new Error(await readError(res));
  return await res.text();
}

export async function triggerStryxRun(
  repo: string,
  payload: { branch: string; jobs?: string[]; all_jobs?: boolean },
): Promise<StryxCiRun> {
  const res = await authenticatedFetch(`/v1/stryx-git/repos/${encodeURIComponent(repo)}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxCiRun;
}

export async function fetchStryxTokens(): Promise<StryxGitToken[]> {
  const res = await authenticatedFetch("/v1/stryx-git/tokens");
  if (!res.ok) throw new Error(await readError(res));
  const data = (await res.json()) as { tokens?: StryxGitToken[] };
  return data.tokens ?? [];
}

export async function createStryxToken(label: string): Promise<StryxGitToken> {
  const res = await authenticatedFetch("/v1/stryx-git/tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label }),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxGitToken;
}

export async function revokeStryxToken(patId: string): Promise<void> {
  const res = await authenticatedFetch(`/v1/stryx-git/tokens/${encodeURIComponent(patId)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await readError(res));
}

export async function approveStryxBranch(
  repo: string,
  payload: { branch: string; sha?: string },
): Promise<{ repo: string; branch: string; sha: string; approvals: StryxApproval[] }> {
  const res = await authenticatedFetch(`/v1/stryx-git/repos/${encodeURIComponent(repo)}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as {
    repo: string;
    branch: string;
    sha: string;
    approvals: StryxApproval[];
  };
}

export async function fetchStryxQueue(params?: {
  repo?: string;
  limit?: number;
}): Promise<StryxMergeQueueItem[]> {
  const qs = new URLSearchParams();
  if (params?.repo) qs.set("repo", params.repo);
  if (params?.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await authenticatedFetch(`/v1/stryx-git/queue${suffix}`);
  if (!res.ok) throw new Error(await readError(res));
  const data = (await res.json()) as { items?: StryxMergeQueueItem[] };
  return data.items ?? [];
}

export async function enqueueStryxMerge(
  repo: string,
  payload: {
    branch: string;
    delete_branch?: boolean;
    parent_branch?: string | null;
    title?: string | null;
    description?: string | null;
    merge_strategy?: "squash" | "rebase";
    source_project?: string;
    ticket_ref?: string;
  },
): Promise<StryxMergeQueueItem> {
  const res = await authenticatedFetch(`/v1/stryx-git/repos/${encodeURIComponent(repo)}/queue`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxMergeQueueItem;
}

export async function updateStryxQueueItem(
  itemId: number,
  payload: {
    title?: string;
    description?: string;
    merge_strategy?: "squash" | "rebase";
    delete_branch?: boolean;
  },
): Promise<StryxMergeQueueItem> {
  const res = await authenticatedFetch(`/v1/stryx-git/queue/${itemId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxMergeQueueItem;
}

export async function approveStryxQueueItem(
  itemId: number,
  payload?: {
    delete_branch?: boolean;
    title?: string;
    description?: string;
    merge_strategy?: "squash" | "rebase";
  },
): Promise<StryxMergeQueueItem> {
  const res = await authenticatedFetch(`/v1/stryx-git/queue/${itemId}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxMergeQueueItem;
}

export async function cancelStryxQueueItem(itemId: number): Promise<StryxMergeQueueItem> {
  const res = await authenticatedFetch(`/v1/stryx-git/queue/${itemId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxMergeQueueItem;
}

export async function fetchStryxRepoArtifacts(
  repo: string,
  params?: { branch?: string; ref?: string; pinned_only?: boolean; limit?: number },
): Promise<StryxArtifactsResponse> {
  const qs = new URLSearchParams();
  if (params?.branch) qs.set("branch", params.branch);
  if (params?.ref) qs.set("ref", params.ref);
  if (params?.pinned_only) qs.set("pinned_only", "true");
  if (params?.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/artifacts${suffix}`,
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxArtifactsResponse;
}

export async function fetchStryxArtifactDownloadUrl(
  repo: string,
  artifactId: number,
): Promise<{ artifact: StryxArtifact; download_url: string; expires_in: number }> {
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/artifacts/${artifactId}/download-url`,
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as {
    artifact: StryxArtifact;
    download_url: string;
    expires_in: number;
  };
}

export async function updateStryxArtifact(
  repo: string,
  artifactId: number,
  payload: { pinned?: boolean; ref?: string },
): Promise<StryxArtifact> {
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/artifacts/${artifactId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as StryxArtifact;
}

export async function deleteStryxArtifact(repo: string, artifactId: number): Promise<void> {
  const res = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/artifacts/${artifactId}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(await readError(res));
}

async function computeFileSha256Hex(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function putFileToPresignedUrl(
  url: string,
  file: File,
  contentType: string,
  onProgress?: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0 && onProgress) {
        onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new Error(`S3 upload failed (HTTP ${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Network/CORS error during direct upload to OVH S3"));
    xhr.send(file);
  });
}

export async function uploadStryxArtifactFile(params: {
  repo: string;
  file: File;
  name: string;
  ref?: string;
  pinned?: boolean;
  onProgress?: (pct: number, stage: "hashing" | "uploading" | "committing") => void;
}): Promise<{ artifact: StryxArtifact; deduplicated: boolean }> {
  const { repo, file, name, ref, pinned, onProgress } = params;
  onProgress?.(0, "hashing");
  const sha256 = await computeFileSha256Hex(file);
  const contentType = file.type || "application/octet-stream";

  const presignRes = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/artifacts/presign-upload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.trim() || file.name,
        sha256,
        size_bytes: file.size,
        content_type: contentType,
        ref: ref?.trim() || undefined,
        pinned: Boolean(pinned || ref?.trim()),
      }),
    },
  );
  if (!presignRes.ok) throw new Error(await readError(presignRes));
  const presign = (await presignRes.json()) as {
    already_exists: boolean;
    s3_key: string;
    upload_url: string | null;
  };

  if (!presign.already_exists && presign.upload_url) {
    onProgress?.(0, "uploading");
    await putFileToPresignedUrl(presign.upload_url, file, contentType, (pct) =>
      onProgress?.(pct, "uploading"),
    );
  }

  onProgress?.(100, "committing");
  const commitRes = await authenticatedFetch(
    `/v1/stryx-git/repos/${encodeURIComponent(repo)}/artifacts/commit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.trim() || file.name,
        sha256,
        size_bytes: file.size,
        content_type: contentType,
        s3_key: presign.s3_key,
        ref: ref?.trim() || undefined,
        pinned: Boolean(pinned || ref?.trim()),
      }),
    },
  );
  if (!commitRes.ok) throw new Error(await readError(commitRes));
  const artifact = (await commitRes.json()) as StryxArtifact;
  return { artifact, deduplicated: presign.already_exists };
}
