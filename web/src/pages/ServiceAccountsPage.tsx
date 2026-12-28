import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { PageScroll } from "@/components/PageScroll";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { authenticatedFetch } from "@/lib/identity";
import { toast } from "sonner";

interface ServiceAccount {
  client_id: string;
  sub: string;
  name: string;
  description: string | null;
  token_ttl_seconds: number;
  created_by: string;
  created_at: number;
  last_used_at: number | null;
}

interface CreatedServiceAccount {
  service_account: ServiceAccount;
  client_id: string;
  client_secret: string;
  sub: string;
  token_endpoint: string;
  rotated?: boolean;
}

function formatEpoch(ts: number | null): string {
  if (!ts) return "Never";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return "Never";
  }
}

function slugPreview(name: string, slug: string): string {
  const raw = (slug.trim() || name.trim()).toLowerCase();
  if (!raw) return "<slug>@bot.local";
  if (raw.includes("@")) return raw;
  const cleaned = raw.replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "").slice(0, 48);
  return cleaned ? `${cleaned}@bot.local` : "<slug>@bot.local";
}

function CopyButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      title={`Copy ${label ?? value}`}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          toast.success(label ? `Copied ${label}` : "Copied to clipboard");
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <CheckIcon className="size-3.5 text-emerald-500" /> : <CopyIcon className="size-3.5" />}
    </Button>
  );
}

export function ServiceAccountsPage() {
  const isAdmin = useIsAdmin();
  const [accounts, setAccounts] = useState<ServiceAccount[] | null>(null);
  const [tokenEndpoint, setTokenEndpoint] = useState("/oauth/token");
  const [enabled, setEnabled] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [createdResult, setCreatedResult] = useState<CreatedServiceAccount | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ServiceAccount | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ServiceAccount | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authenticatedFetch("/v1/service-accounts");
      if (!res.ok) {
        setLoadError(`Failed to load service accounts (${res.status})`);
        return;
      }
      const data = (await res.json()) as {
        enabled?: boolean;
        token_endpoint?: string;
        service_accounts?: ServiceAccount[];
      };
      setEnabled(data.enabled !== false);
      if (data.token_endpoint) setTokenEndpoint(data.token_endpoint);
      setAccounts(data.service_accounts ?? []);
      setLoadError(null);
    } catch {
      setLoadError("Unable to reach the server");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isAdmin) {
      void refresh();
    }
  }, [isAdmin, refresh]);

  const handleCreate = async () => {
    setSubmitting(true);
    setCreateError(null);
    try {
      const res = await authenticatedFetch("/v1/service-accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          slug: slug.trim() || null,
          description: description.trim() || null,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { detail?: string; error?: string } | null;
        setCreateError(err?.detail || err?.error || `Create failed (${res.status})`);
        return;
      }
      const created = (await res.json()) as CreatedServiceAccount;
      setShowCreate(false);
      setName("");
      setSlug("");
      setDescription("");
      setCreatedResult(created);
      void refresh();
    } catch {
      setCreateError("Network error while creating service account");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRotate = async () => {
    if (!rotateTarget) return;
    setSubmitting(true);
    try {
      const res = await authenticatedFetch(
        `/v1/service-accounts/${encodeURIComponent(rotateTarget.client_id)}/rotate`,
        { method: "POST" },
      );
      if (!res.ok) {
        toast.error(`Failed to rotate secret (${res.status})`);
        return;
      }
      const rotated = (await res.json()) as CreatedServiceAccount;
      setRotateTarget(null);
      setCreatedResult({ ...rotated, rotated: true });
      void refresh();
    } catch {
      toast.error("Network error while rotating secret");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setSubmitting(true);
    try {
      const res = await authenticatedFetch(
        `/v1/service-accounts/${encodeURIComponent(revokeTarget.client_id)}`,
        { method: "DELETE" },
      );
      if (!res.ok && res.status !== 204) {
        toast.error(`Failed to revoke service account (${res.status})`);
        return;
      }
      toast.success(`Revoked ${revokeTarget.name}`);
      setRevokeTarget(null);
      void refresh();
    } catch {
      toast.error("Network error while revoking service account");
    } finally {
      setSubmitting(false);
    }
  };

  if (!isAdmin) {
    return (
      <PageScroll maxWidthClassName="max-w-4xl" contentClassName="px-4 md:px-8">
        <div className="py-12 text-sm text-muted-foreground">
          Admin privileges are required to manage service accounts.
        </div>
      </PageScroll>
    );
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const fullTokenUrl = `${origin}${tokenEndpoint}`;

  return (
    <PageScroll maxWidthClassName="max-w-4xl" contentClassName="px-4 md:px-8">
      <div className="flex flex-col gap-6 py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold">Service accounts</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Isolated OAuth 2.0 client-credentials identities for headless agents and external VMs.
              Service accounts are treated as Guests (zero public access) — share specific projects
              or conversations with their <code className="text-xs">@bot.local</code> identity.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void refresh()}
            >
              <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!enabled}
              onClick={() => {
                setCreateError(null);
                setShowCreate(true);
              }}
            >
              <PlusIcon className="size-3.5" />
              New service account
            </Button>
          </div>
        </div>

        {!enabled && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-500">
            Service accounts require OIDC or Accounts authentication mode.
          </div>
        )}

        {loadError && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {loadError}
          </div>
        )}

        {accounts !== null && accounts.length === 0 && (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-12 text-center">
            <KeyRoundIcon className="mb-3 size-8 text-muted-foreground/60" />
            <p className="text-sm font-medium">No service accounts yet</p>
            <p className="mt-1 max-w-md text-xs text-muted-foreground">
              Create a service account to let an external VM or script authenticate via{" "}
              <code>POST {tokenEndpoint}</code> and push updates into shared projects or
              conversations.
            </p>
          </div>
        )}

        {accounts !== null && accounts.length > 0 && (
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-ui">
              <thead className="bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Service account</th>
                  <th className="px-3 py-2 font-medium">Client ID</th>
                  <th className="px-3 py-2 font-medium">Last used</th>
                  <th className="px-3 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => (
                  <tr key={acc.client_id} className="border-t border-border">
                    <td className="px-3 py-2.5 align-middle">
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{acc.name}</span>
                          <Badge
                            variant="outline"
                            className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-500"
                          >
                            Bot / Guest
                          </Badge>
                        </div>
                        <div className="flex items-center gap-1 text-xs text-muted-foreground">
                          <code className="font-mono">{acc.sub}</code>
                          <CopyButton value={acc.sub} label="identity" />
                        </div>
                        {acc.description && (
                          <span className="text-xs text-muted-foreground">{acc.description}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 align-middle">
                      <div className="flex items-center gap-1">
                        <code className="font-mono text-xs text-muted-foreground">
                          {acc.client_id}
                        </code>
                        <CopyButton value={acc.client_id} label="client ID" />
                      </div>
                    </td>
                    <td className="px-3 py-2.5 align-middle text-xs text-muted-foreground">
                      <div>{formatEpoch(acc.last_used_at)}</div>
                      <div className="text-[11px] opacity-70">
                        Created {formatEpoch(acc.created_at)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right align-middle">
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          title="Generate a new client secret"
                          onClick={() => setRotateTarget(acc)}
                        >
                          <KeyRoundIcon className="size-3.5" />
                          New secret
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="text-destructive hover:text-destructive"
                          onClick={() => setRevokeTarget(acc)}
                        >
                          <Trash2Icon className="size-3.5" />
                          Revoke
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New service account</DialogTitle>
            <DialogDescription>
              Creates an isolated bot identity with OAuth 2.0 <code>client_credentials</code>. Share
              specific conversations or projects with its <code>@bot.local</code> identity after
              creation.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 py-2">
            <div>
              <label className="mb-1 block text-xs font-medium">Name</label>
              <Input
                placeholder="e.g. Recherche locaux VM"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Identifier slug <span className="text-muted-foreground">(optional)</span>
              </label>
              <Input
                placeholder="e.g. locaux-bot"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Shareable identity: <code className="font-mono">{slugPreview(name, slug)}</code>
              </p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Description <span className="text-muted-foreground">(optional)</span>
              </label>
              <Input
                placeholder="e.g. Reads real-estate emails on local VM and pushes summaries"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            {createError && <p className="text-xs text-destructive">{createError}</p>}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowCreate(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!name.trim() || submitting}
              onClick={() => void handleCreate()}
            >
              {submitting ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* One-time secret reveal dialog */}
      <Dialog open={createdResult !== null} onOpenChange={(o) => !o && setCreatedResult(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {createdResult?.rotated ? "New client secret generated" : "Service account created"}
            </DialogTitle>
            <DialogDescription>
              {createdResult?.rotated
                ? "The previous secret has been invalidated. Copy this new client secret now — only its HMAC hash is stored on the server and it will not be shown again."
                : "Copy the client secret now — only its HMAC hash is stored on the server and it will not be shown again."}
            </DialogDescription>
          </DialogHeader>
          {createdResult && (
            <div className="flex flex-col gap-3 py-2 text-xs">
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-500">
                To grant access, open any project or conversation → <strong>Share</strong> → add{" "}
                <code className="font-mono font-semibold">{createdResult.sub}</code>.
              </div>
              {[
                { label: "Identity (sub)", value: createdResult.sub },
                { label: "Client ID", value: createdResult.client_id },
                { label: "Client Secret", value: createdResult.client_secret },
                { label: "Token URL", value: fullTokenUrl },
              ].map((row) => (
                <div key={row.label} className="flex flex-col gap-1">
                  <span className="font-medium text-muted-foreground">{row.label}</span>
                  <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5">
                    <code className="break-all font-mono text-foreground">{row.value}</code>
                    <CopyButton value={row.value} label={row.label} />
                  </div>
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => setCreatedResult(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rotate confirmation dialog */}
      <Dialog open={rotateTarget !== null} onOpenChange={(o) => !o && setRotateTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Generate a new client secret?</DialogTitle>
            <DialogDescription>
              A new secret will be generated for <strong>{rotateTarget?.name}</strong> (
              <code>{rotateTarget?.sub}</code>). The previous secret will immediately stop working
              on <code>/oauth/token</code>, while the client ID and all existing shares are
              preserved.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setRotateTarget(null)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="button" disabled={submitting} onClick={() => void handleRotate()}>
              {submitting ? "Generating…" : "Generate new secret"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke confirmation dialog */}
      <Dialog open={revokeTarget !== null} onOpenChange={(o) => !o && setRevokeTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke service account?</DialogTitle>
            <DialogDescription>
              <strong>{revokeTarget?.name}</strong> (<code>{revokeTarget?.sub}</code>) will
              immediately stop being able to mint new tokens. Any active access token expires within
              its TTL.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setRevokeTarget(null)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={submitting}
              onClick={() => void handleRevoke()}
            >
              {submitting ? "Revoking…" : "Revoke"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageScroll>
  );
}
