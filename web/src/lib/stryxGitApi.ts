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

export interface StryxBranchDiffSummary {
  subject: string;
  author: string;
  ahead: number;
  files_changed: number;
  insertions: number;
  deletions: number;
  files: StryxDiffFileStat[];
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
  can_manage?: boolean;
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
  params?: { q?: string; filter?: "all" | "ci" | "queued"; limit?: number; offset?: number },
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

export async function approveStryxQueueItem(
  itemId: number,
  payload?: { delete_branch?: boolean },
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
