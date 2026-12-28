import { useId, useMemo, useState } from "react";
import {
  CheckCircle2Icon,
  CircleDashedIcon,
  ClockIcon,
  CpuIcon,
  GitForkIcon,
  Loader2Icon,
  MonitorIcon,
  SkipForwardIcon,
  XCircleIcon,
  ZapIcon,
} from "lucide-react";
import type { StryxCiJobRun, StryxDagNode } from "@/lib/stryxGitApi";
import { cn } from "@/lib/utils";

export interface VisualDagItem {
  name: string;
  logicalName: string;
  needs: string[];
  runner: "k3s" | "vm";
  gpu: boolean;
  manualOnly: boolean;
  allowFailure: boolean;
  status: string; // passed | running | queued | failed | timeout | skipped | pending | idle
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  summary: string | null;
  executed: boolean;
}

function splitJobName(name: string): { base: string; variant: string | null } {
  const idx = name.indexOf("[");
  if (idx > 0 && name.endsWith("]")) {
    return { base: name.slice(0, idx), variant: name.slice(idx + 1, -1) };
  }
  return { base: name, variant: null };
}

function formatDuration(startedAt: number | null, finishedAt: number | null): string | null {
  if (!startedAt) return null;
  const end = finishedAt ?? Math.floor(Date.now() / 1000);
  const secs = Math.max(0, end - startedAt);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m${String(rem).padStart(2, "0")}s`;
}

function normalizeStatus(status: string): string {
  return status.toLowerCase();
}

function statusTheme(status: string, executed: boolean) {
  if (!executed) {
    return {
      accent: "bg-muted-foreground/30",
      border: "border-border/60 border-dashed",
      bg: "bg-muted/15",
      text: "text-muted-foreground",
      edge: "#52525b",
      dashed: true,
      animated: false,
      label: "Non déclenché",
    };
  }
  const s = normalizeStatus(status);
  if (s === "passed") {
    return {
      accent: "bg-emerald-500",
      border: "border-emerald-500/40",
      bg: "bg-emerald-500/[0.06]",
      text: "text-emerald-400",
      edge: "#10b981",
      dashed: false,
      animated: false,
      label: "Passed",
    };
  }
  if (s === "running") {
    return {
      accent: "bg-sky-400 animate-pulse",
      border: "border-sky-400/60",
      bg: "bg-sky-500/[0.09]",
      text: "text-sky-300",
      edge: "#38bdf8",
      dashed: true,
      animated: true,
      label: "Running",
    };
  }
  if (s === "queued" || s === "pending") {
    return {
      accent: "bg-amber-400/80",
      border: "border-amber-400/40",
      bg: "bg-amber-500/[0.06]",
      text: "text-amber-300",
      edge: "#f59e0b",
      dashed: true,
      animated: true,
      label: s === "queued" ? "Queued" : "En attente",
    };
  }
  if (s === "skipped") {
    return {
      accent: "bg-zinc-500",
      border: "border-border",
      bg: "bg-muted/30",
      text: "text-muted-foreground",
      edge: "#71717a",
      dashed: true,
      animated: false,
      label: "Skipped",
    };
  }
  if (s === "idle") {
    return {
      accent: "bg-zinc-500/60",
      border: "border-border",
      bg: "bg-background/80",
      text: "text-muted-foreground",
      edge: "#71717a",
      dashed: false,
      animated: false,
      label: "Prêt",
    };
  }
  return {
    accent: "bg-rose-500",
    border: "border-rose-500/50",
    bg: "bg-rose-500/[0.08]",
    text: "text-rose-400",
    edge: "#f43f5e",
    dashed: false,
    animated: false,
    label: s === "timeout" ? "Timeout" : "Failed",
  };
}

function StatusIcon({ status, executed }: { status: string; executed: boolean }) {
  if (!executed) {
    return <CircleDashedIcon className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />;
  }
  const s = normalizeStatus(status);
  if (s === "passed") {
    return <CheckCircle2Icon className="h-3.5 w-3.5 text-emerald-400 shrink-0" />;
  }
  if (s === "running") {
    return <Loader2Icon className="h-3.5 w-3.5 text-sky-400 animate-spin shrink-0" />;
  }
  if (s === "queued" || s === "pending") {
    return <ClockIcon className="h-3.5 w-3.5 text-amber-400 shrink-0" />;
  }
  if (s === "skipped") {
    return <SkipForwardIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
  }
  if (s === "idle") {
    return <CircleDashedIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
  }
  return <XCircleIcon className="h-3.5 w-3.5 text-rose-400 shrink-0" />;
}

interface PositionedNode {
  item: VisualDagItem;
  stage: number;
  x: number;
  y: number;
  hasIn: boolean;
  hasOut: boolean;
}

interface GraphEdge {
  from: string;
  to: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  fromItem: VisualDagItem;
  toItem: VisualDagItem;
}

const CARD_W = 224;
const CARD_H = 74;
const STAGE_GAP_X = 64;
const NODE_GAP_Y = 14;
const PAD_X = 16;
const PAD_TOP = 34;
const PAD_BOTTOM = 16;

function buildLayeredLayout(items: VisualDagItem[]): {
  connectedNodes: PositionedNode[];
  edges: GraphEdge[];
  stageCount: number;
  width: number;
  height: number;
  standaloneItems: VisualDagItem[];
} {
  const byName = new Map<string, VisualDagItem>();
  for (const it of items) byName.set(it.name, it);

  const inMap = new Map<string, string[]>();
  const outMap = new Map<string, string[]>();
  for (const it of items) {
    const validNeeds = it.needs.filter((d) => byName.has(d) && d !== it.name);
    inMap.set(it.name, validNeeds);
    if (!outMap.has(it.name)) outMap.set(it.name, []);
    for (const dep of validNeeds) {
      const list = outMap.get(dep) ?? [];
      list.push(it.name);
      outMap.set(dep, list);
    }
  }

  // Split connected pipeline chains from purely standalone jobs so big repos
  // stay scannable instead of creating a 15-row-tall Stage 1 column.
  const hasAnyEdges = items.some(
    (it) => (inMap.get(it.name)?.length ?? 0) > 0 || (outMap.get(it.name)?.length ?? 0) > 0,
  );
  const connected = hasAnyEdges
    ? items.filter(
        (it) => (inMap.get(it.name)?.length ?? 0) > 0 || (outMap.get(it.name)?.length ?? 0) > 0,
      )
    : [];
  const standaloneItems = hasAnyEdges
    ? items.filter(
        (it) => (inMap.get(it.name)?.length ?? 0) === 0 && (outMap.get(it.name)?.length ?? 0) === 0,
      )
    : items;

  if (connected.length === 0) {
    return {
      connectedNodes: [],
      edges: [],
      stageCount: 0,
      width: 0,
      height: 0,
      standaloneItems,
    };
  }

  // Longest-path stage assignment with cycle guard
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const getDepth = (name: string): number => {
    const cached = depthMemo.get(name);
    if (cached !== undefined) return cached;
    if (visiting.has(name)) return 0;
    visiting.add(name);
    const deps = inMap.get(name) ?? [];
    const d = deps.length === 0 ? 0 : 1 + Math.max(...deps.map((dep) => getDepth(dep)));
    visiting.delete(name);
    depthMemo.set(name, d);
    return d;
  };

  const stages: VisualDagItem[][] = [];
  for (const it of connected) {
    const s = getDepth(it.name);
    while (stages.length <= s) stages.push([]);
    stages[s].push(it);
  }

  // Group stage 0 roots by their downstream fan-out so chains sit cleanly together,
  // then order subsequent stages by the average row index of their parents (barycenter)
  // to minimize edge crossings.
  const rowIndexByName = new Map<string, number>();
  stages[0].forEach((it, idx) => rowIndexByName.set(it.name, idx));

  for (let s = 1; s < stages.length; s++) {
    stages[s].sort((a, b) => {
      const aDeps = inMap.get(a.name) ?? [];
      const bDeps = inMap.get(b.name) ?? [];
      const aAvg =
        aDeps.length > 0
          ? aDeps.reduce((acc, d) => acc + (rowIndexByName.get(d) ?? 0), 0) / aDeps.length
          : 0;
      const bAvg =
        bDeps.length > 0
          ? bDeps.reduce((acc, d) => acc + (rowIndexByName.get(d) ?? 0), 0) / bDeps.length
          : 0;
      if (aAvg !== bAvg) return aAvg - bAvg;
      return a.name.localeCompare(b.name);
    });
    stages[s].forEach((it, idx) => rowIndexByName.set(it.name, idx));
  }

  // Position nodes — align single parents vertically with the center of their children
  // when a stage has fewer nodes than its downstream stage for crisp horizontal symmetry.
  const posByName = new Map<string, PositionedNode>();
  const stageHeights = stages.map(
    (col) => col.length * CARD_H + Math.max(0, col.length - 1) * NODE_GAP_Y,
  );
  const maxColHeight = Math.max(...stageHeights, CARD_H);

  // First pass: lay out the tallest / downstream stages cleanly, then refine root y
  for (let s = 0; s < stages.length; s++) {
    const col = stages[s];
    const x = PAD_X + s * (CARD_W + STAGE_GAP_X);
    const colH = stageHeights[s];
    const offsetY = PAD_TOP + Math.round((maxColHeight - colH) / 2);
    col.forEach((item, idx) => {
      const y = offsetY + idx * (CARD_H + NODE_GAP_Y);
      posByName.set(item.name, {
        item,
        stage: s,
        x,
        y,
        hasIn: (inMap.get(item.name)?.length ?? 0) > 0,
        hasOut: (outMap.get(item.name)?.length ?? 0) > 0,
      });
    });
  }

  // Second pass: if a column has fewer nodes than the next column and nodes don't collide,
  // align each parent directly to the vertical midpoint of its children!
  for (let s = stages.length - 2; s >= 0; s--) {
    const col = stages[s];
    const desired = col.map((item) => {
      const children = (outMap.get(item.name) ?? [])
        .map((c) => posByName.get(c))
        .filter((n): n is PositionedNode => Boolean(n));
      const cur = posByName.get(item.name)!;
      if (children.length === 0) return { item, targetY: cur.y };
      const minY = Math.min(...children.map((c) => c.y));
      const maxY = Math.max(...children.map((c) => c.y));
      return { item, targetY: Math.round((minY + maxY) / 2) };
    });
    // Resolve any vertical overlap top-to-bottom
    let prevBottom = PAD_TOP - NODE_GAP_Y;
    for (const entry of desired) {
      const y = Math.max(entry.targetY, prevBottom + NODE_GAP_Y);
      const node = posByName.get(entry.item.name)!;
      node.y = y;
      prevBottom = y + CARD_H;
    }
  }

  const connectedNodes = Array.from(posByName.values());
  const maxY = Math.max(...connectedNodes.map((n) => n.y + CARD_H), PAD_TOP + CARD_H);
  const width = PAD_X * 2 + stages.length * CARD_W + (stages.length - 1) * STAGE_GAP_X;
  const height = maxY + PAD_BOTTOM;

  const edges: GraphEdge[] = [];
  for (const node of connectedNodes) {
    const deps = inMap.get(node.item.name) ?? [];
    for (const dep of deps) {
      const src = posByName.get(dep);
      if (!src) continue;
      edges.push({
        from: src.item.name,
        to: node.item.name,
        x1: src.x + CARD_W,
        y1: src.y + CARD_H / 2,
        x2: node.x,
        y2: node.y + CARD_H / 2,
        fromItem: src.item,
        toItem: node.item,
      });
    }
  }

  return {
    connectedNodes,
    edges,
    stageCount: stages.length,
    width,
    height,
    standaloneItems,
  };
}

function collectLineage(focusName: string | null, items: VisualDagItem[]): Set<string> {
  if (!focusName) return new Set();
  const byName = new Map(items.map((it) => [it.name, it]));
  const result = new Set<string>([focusName]);

  // Upstream
  const upQueue = [focusName];
  while (upQueue.length > 0) {
    const cur = upQueue.pop()!;
    const node = byName.get(cur);
    if (!node) continue;
    for (const dep of node.needs) {
      if (byName.has(dep) && !result.has(dep)) {
        result.add(dep);
        upQueue.push(dep);
      }
    }
  }

  // Downstream
  const downQueue = [focusName];
  while (downQueue.length > 0) {
    const cur = downQueue.pop()!;
    for (const it of items) {
      if (it.needs.includes(cur) && !result.has(it.name)) {
        result.add(it.name);
        downQueue.push(it.name);
      }
    }
  }

  return result;
}

function computeRequiredLogicalDeps(
  selectedLogical: string[],
  nodes: StryxDagNode[],
): Set<string> {
  const byLogical = new Map<string, Set<string>>();
  for (const n of nodes) {
    const set = byLogical.get(n.logical_name) ?? new Set<string>();
    for (const dep of n.needs) {
      set.add(dep.split("[", 1)[0]);
    }
    byLogical.set(n.logical_name, set);
  }
  const selectedSet = new Set(selectedLogical);
  const required = new Set<string>();
  const queue = [...selectedLogical];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    const deps = byLogical.get(cur);
    if (!deps) continue;
    for (const dep of deps) {
      if (!selectedSet.has(dep) && !required.has(dep)) {
        required.add(dep);
        queue.push(dep);
      }
    }
  }
  return required;
}

function DagJobCard({
  item,
  mode,
  selected,
  impliedRequired,
  dimmed,
  hasInPort,
  hasOutPort,
  onClick,
  onMouseEnter,
  onMouseLeave,
}: {
  item: VisualDagItem;
  mode: "run" | "select";
  selected: boolean;
  impliedRequired: boolean;
  dimmed: boolean;
  hasInPort?: boolean;
  hasOutPort?: boolean;
  onClick?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const { base, variant } = splitJobName(item.name);
  const theme = statusTheme(item.status, item.executed);
  const duration = formatDuration(item.startedAt, item.finishedAt);
  const clickable = mode === "select" || item.executed;

  return (
    <button
      type="button"
      disabled={!clickable}
      onClick={clickable ? onClick : undefined}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      title={
        mode === "run"
          ? item.executed
            ? `${item.name} — ${theme.label}${item.summary ? ` : ${item.summary}` : ""}`
            : `${item.name} — Non déclenché sur ce run`
          : `${item.name} (${item.runner === "vm" ? "KVM VM" : "K3s"}${item.gpu ? ", GPU" : ""}) — cliquer pour sélectionner`
      }
      className={cn(
        "group relative flex h-full w-full flex-col justify-between rounded-xl border text-left transition-all duration-150 overflow-visible px-3 py-2.5",
        mode === "select"
          ? selected
            ? "border-primary bg-primary/15 shadow-sm shadow-primary/20 ring-1 ring-primary/40"
            : impliedRequired
              ? "border-sky-400/60 border-dashed bg-sky-500/10"
              : "border-border bg-background/90 hover:border-foreground/40"
          : cn(
              theme.border,
              theme.bg,
              selected
                ? "ring-2 ring-primary border-primary shadow-md shadow-primary/15"
                : clickable
                  ? "hover:border-foreground/45 hover:shadow-sm"
                  : "cursor-default",
            ),
        dimmed && "opacity-45",
      )}
    >
      {/* Left accent stripe */}
      <span
        className={cn(
          "pointer-events-none absolute left-0 top-2 bottom-2 w-1 rounded-r-full",
          mode === "select"
            ? selected
              ? "bg-primary"
              : impliedRequired
                ? "bg-sky-400"
                : "bg-border"
            : theme.accent,
        )}
      />

      {/* Port dots for SVG edges */}
      {hasInPort && (
        <span
          className={cn(
            "pointer-events-none absolute -left-[5px] top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full border-2 border-card",
            mode === "select"
              ? selected || impliedRequired
                ? "bg-primary"
                : "bg-zinc-500"
              : theme.accent.split(" ")[0],
          )}
        />
      )}
      {hasOutPort && (
        <span
          className={cn(
            "pointer-events-none absolute -right-[5px] top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full border-2 border-card",
            mode === "select"
              ? selected || impliedRequired
                ? "bg-primary"
                : "bg-zinc-500"
              : theme.accent.split(" ")[0],
          )}
        />
      )}

      {/* Top row: status + name */}
      <div className="flex items-center justify-between gap-1.5 pl-1">
        <div className="flex items-center gap-1.5 min-w-0">
          {mode === "run" ? (
            <StatusIcon status={item.status} executed={item.executed} />
          ) : (
            <span
              className={cn(
                "h-2.5 w-2.5 rounded-full shrink-0 border",
                selected
                  ? "border-primary bg-primary"
                  : impliedRequired
                    ? "border-sky-400 bg-sky-400/50"
                    : "border-muted-foreground/50 bg-transparent",
              )}
            />
          )}
          <span className="font-mono text-xs font-semibold truncate text-foreground">{base}</span>
        </div>
        {mode === "run" && duration && (
          <span className="font-mono text-[10px] text-muted-foreground shrink-0">{duration}</span>
        )}
        {mode === "select" && impliedRequired && !selected && (
          <span className="rounded bg-sky-500/15 px-1 py-0.5 text-[9px] font-medium text-sky-300 shrink-0">
            requis
          </span>
        )}
      </div>

      {/* Bottom row: variant chip + runner badges */}
      <div className="flex items-center justify-between gap-1.5 pl-1">
        <div className="flex items-center gap-1 min-w-0 flex-wrap">
          {variant && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/85 truncate max-w-[104px]">
              {variant}
            </span>
          )}
          {item.runner === "vm" ? (
            <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
              <MonitorIcon className="h-2.5 w-2.5" />
              VM
            </span>
          ) : (
            <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300/90">
              <CpuIcon className="h-2.5 w-2.5" />
              K3s
            </span>
          )}
          {item.gpu && (
            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              <ZapIcon className="h-2.5 w-2.5" />
              GPU
            </span>
          )}
          {item.manualOnly && (
            <span className="rounded bg-muted/80 px-1 py-0.5 text-[9px] text-muted-foreground">
              manuel
            </span>
          )}
        </div>
        {mode === "run" && !item.executed && (
          <span className="text-[9px] text-muted-foreground/75 shrink-0">ignoré</span>
        )}
        {mode === "run" && item.executed && item.exitCode != null && item.exitCode !== 0 && (
          <span className="font-mono text-[10px] text-rose-400 shrink-0">exit {item.exitCode}</span>
        )}
      </div>
    </button>
  );
}

interface CiDagGraphRunProps {
  mode: "run";
  jobs: StryxCiJobRun[];
  fullDag?: StryxDagNode[];
  selectedJobName: string | null;
  onSelectJob: (jobName: string | null) => void;
}

interface CiDagGraphSelectProps {
  mode: "select";
  dag: StryxDagNode[];
  selectedLogicalJobs: string[];
  onToggleLogicalJob: (logicalName: string) => void;
}

export type CiDagGraphProps = CiDagGraphRunProps | CiDagGraphSelectProps;

export function CiDagGraph(props: CiDagGraphProps) {
  const markerPrefix = useId().replace(/:/g, "");
  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const [showFullPipeline, setShowFullPipeline] = useState(false);

  const runJobs = props.mode === "run" ? props.jobs : null;
  const runFullDag = props.mode === "run" ? props.fullDag : null;
  const selectDag = props.mode === "select" ? props.dag : null;

  const hasHiddenBlueprintJobs =
    props.mode === "run" &&
    Array.isArray(runFullDag) &&
    runFullDag.length > (runJobs?.length ?? 0);

  const items: VisualDagItem[] = useMemo(() => {
    if (selectDag) {
      return selectDag.map((n) => ({
        name: n.name,
        logicalName: n.logical_name || n.name.split("[", 1)[0],
        needs: n.needs ?? [],
        runner: n.runner === "vm" ? "vm" : "k3s",
        gpu: Boolean(n.gpu),
        manualOnly: Boolean(n.manual_only),
        allowFailure: Boolean(n.allow_failure),
        status: "idle",
        startedAt: null,
        finishedAt: null,
        exitCode: null,
        summary: null,
        executed: true,
      }));
    }

    const jobs = runJobs ?? [];
    const executedByName = new Map(jobs.map((j) => [j.job_name, j]));

    if (showFullPipeline && runFullDag && runFullDag.length > 0) {
      const merged: VisualDagItem[] = runFullDag.map((n) => {
        const exec = executedByName.get(n.name);
        if (exec) {
          return {
            name: exec.job_name,
            logicalName: exec.logical_name ?? n.logical_name,
            needs: n.needs ?? [],
            runner: n.runner === "vm" || (exec.image ?? "").startsWith("vm:") ? "vm" : "k3s",
            gpu: Boolean(exec.gpu ?? n.gpu),
            manualOnly: Boolean(n.manual_only),
            allowFailure: Boolean(exec.allow_failure ?? n.allow_failure),
            status: exec.status,
            startedAt: exec.started_at,
            finishedAt: exec.finished_at,
            exitCode: exec.exit_code,
            summary: exec.summary,
            executed: true,
          };
        }
        return {
          name: n.name,
          logicalName: n.logical_name,
          needs: n.needs ?? [],
          runner: n.runner === "vm" ? "vm" : "k3s",
          gpu: Boolean(n.gpu),
          manualOnly: Boolean(n.manual_only),
          allowFailure: Boolean(n.allow_failure),
          status: "skipped",
          startedAt: null,
          finishedAt: null,
          exitCode: null,
          summary: null,
          executed: false,
        };
      });
      // Append any executed job not present in template (e.g. legacy single-job run)
      const known = new Set(merged.map((m) => m.name));
      for (const j of jobs) {
        if (!known.has(j.job_name)) {
          merged.push({
            name: j.job_name,
            logicalName: j.logical_name ?? j.job_name.split("[", 1)[0],
            needs: j.needs ?? [],
            runner: j.runner === "vm" || (j.image ?? "").startsWith("vm:") ? "vm" : "k3s",
            gpu: Boolean(j.gpu),
            manualOnly: false,
            allowFailure: Boolean(j.allow_failure),
            status: j.status,
            startedAt: j.started_at,
            finishedAt: j.finished_at,
            exitCode: j.exit_code,
            summary: j.summary,
            executed: true,
          });
        }
      }
      return merged;
    }

    return jobs.map((j) => ({
      name: j.job_name,
      logicalName: j.logical_name ?? j.job_name.split("[", 1)[0],
      needs: j.needs ?? [],
      runner: j.runner === "vm" || (j.image ?? "").startsWith("vm:") ? "vm" : "k3s",
      gpu: Boolean(j.gpu),
      manualOnly: false,
      allowFailure: Boolean(j.allow_failure),
      status: j.status,
      startedAt: j.started_at,
      finishedAt: j.finished_at,
      exitCode: j.exit_code,
      summary: j.summary,
      executed: true,
    }));
  }, [runJobs, runFullDag, selectDag, showFullPipeline]);

  const layout = useMemo(() => buildLayeredLayout(items), [items]);

  const focusName =
    hoveredName ?? (props.mode === "run" ? props.selectedJobName : null);

  const highlightedLineage = useMemo(
    () => collectLineage(focusName, items),
    [focusName, items],
  );

  const selectedLogicalSet = useMemo(
    () => new Set(props.mode === "select" ? props.selectedLogicalJobs : []),
    [props],
  );

  const requiredLogicalDeps = useMemo(
    () =>
      props.mode === "select"
        ? computeRequiredLogicalDeps(props.selectedLogicalJobs, props.dag)
        : new Set<string>(),
    [props],
  );

  const isSelectMode = props.mode === "select";

  const getEdgeStyle = (edge: GraphEdge) => {
    const inLineage =
      highlightedLineage.size > 0 &&
      highlightedLineage.has(edge.from) &&
      highlightedLineage.has(edge.to);
    const dimmed = highlightedLineage.size > 0 && !inLineage;

    if (isSelectMode) {
      const toSelected =
        selectedLogicalSet.has(edge.toItem.logicalName) ||
        requiredLogicalDeps.has(edge.toItem.logicalName);
      const fromActive =
        selectedLogicalSet.has(edge.fromItem.logicalName) ||
        requiredLogicalDeps.has(edge.fromItem.logicalName);
      if (toSelected && fromActive) {
        return {
          stroke: "#38bdf8",
          marker: `${markerPrefix}-sky`,
          width: inLineage ? 2.5 : 2,
          dashed: false,
          animated: false,
          opacity: dimmed ? 0.25 : 0.95,
        };
      }
      return {
        stroke: inLineage ? "#a1a1aa" : "#52525b",
        marker: `${markerPrefix}-muted`,
        width: inLineage ? 2.2 : 1.5,
        dashed: false,
        animated: false,
        opacity: dimmed ? 0.2 : 0.75,
      };
    }

    if (!edge.fromItem.executed || !edge.toItem.executed) {
      return {
        stroke: "#52525b",
        marker: `${markerPrefix}-muted`,
        width: 1.5,
        dashed: true,
        animated: false,
        opacity: dimmed ? 0.15 : 0.45,
      };
    }

    const fromS = normalizeStatus(edge.fromItem.status);
    const toS = normalizeStatus(edge.toItem.status);
    if (fromS === "failed" || fromS === "timeout" || toS === "failed" || toS === "timeout") {
      return {
        stroke: "#f43f5e",
        marker: `${markerPrefix}-rose`,
        width: inLineage ? 2.6 : 2,
        dashed: false,
        animated: false,
        opacity: dimmed ? 0.2 : 0.95,
      };
    }
    if (toS === "running" || toS === "queued" || fromS === "running" || fromS === "queued") {
      return {
        stroke: "#38bdf8",
        marker: `${markerPrefix}-sky`,
        width: inLineage ? 2.6 : 2,
        dashed: true,
        animated: true,
        opacity: dimmed ? 0.25 : 0.95,
      };
    }
    if (fromS === "passed" && toS === "passed") {
      return {
        stroke: "#10b981",
        marker: `${markerPrefix}-emerald`,
        width: inLineage ? 2.6 : 2,
        dashed: false,
        animated: false,
        opacity: dimmed ? 0.2 : 0.9,
      };
    }
    return {
      stroke: "#71717a",
      marker: `${markerPrefix}-muted`,
      width: inLineage ? 2.2 : 1.5,
      dashed: true,
      animated: false,
      opacity: dimmed ? 0.2 : 0.65,
    };
  };

  if (items.length === 0) return null;

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <GitForkIcon className="h-3.5 w-3.5 text-primary" />
            {props.mode === "run"
              ? `DAG du pipeline (${props.jobs.length} job${props.jobs.length > 1 ? "s" : ""})`
              : `Graphe CI (${items.length} job${items.length > 1 ? "s" : ""}) — clique pour cibler`}
          </span>

          {props.mode === "run" && (
            <button
              type="button"
              onClick={() => props.onSelectJob(null)}
              className={cn(
                "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
                props.selectedJobName === null
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              Tous les logs
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {hasHiddenBlueprintJobs && props.mode === "run" && (
            <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setShowFullPipeline(false)}
                className={cn(
                  "rounded px-2 py-0.5 transition-colors",
                  !showFullPipeline
                    ? "bg-background text-foreground font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Exécutés ({props.jobs.length})
              </button>
              <button
                type="button"
                onClick={() => setShowFullPipeline(true)}
                className={cn(
                  "rounded px-2 py-0.5 transition-colors",
                  showFullPipeline
                    ? "bg-background text-foreground font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Complet ({props.fullDag?.length ?? 0})
              </button>
            </div>
          )}

          <div className="hidden sm:flex items-center gap-2 text-[10px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <CpuIcon className="h-2.5 w-2.5 text-sky-400" />
              K3s
            </span>
            <span className="inline-flex items-center gap-1">
              <MonitorIcon className="h-2.5 w-2.5 text-violet-400" />
              KVM VM
            </span>
            <span className="inline-flex items-center gap-1">
              <ZapIcon className="h-2.5 w-2.5 text-amber-400" />
              GPU
            </span>
          </div>
        </div>
      </div>

      {/* Connected Multi-Stage DAG Canvas */}
      {layout.connectedNodes.length > 0 && (
        <div
          className="relative overflow-x-auto rounded-xl border border-border/80 bg-zinc-950/40"
          style={{
            backgroundImage:
              "radial-gradient(circle, rgba(161,161,170,0.14) 1px, transparent 1px)",
            backgroundSize: "18px 18px",
          }}
        >
          <style>{`
            @keyframes stryxDagFlow {
              from { stroke-dashoffset: 24; }
              to { stroke-dashoffset: 0; }
            }
          `}</style>
          <div
            className="relative"
            style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
          >
            {/* Stage headers & subtle column bands */}
            {Array.from({ length: layout.stageCount }, (_, idx) => idx + 1).map((stageNumber) => {
              const colX = PAD_X + (stageNumber - 1) * (CARD_W + STAGE_GAP_X);
              return (
                <div
                  key={`stage-${stageNumber}`}
                  className="pointer-events-none absolute top-0 bottom-0"
                  style={{ left: `${colX}px`, width: `${CARD_W}px` }}
                >
                  <div className="pt-2.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80">
                    Étape {stageNumber}
                  </div>
                </div>
              );
            })}

            {/* SVG Bézier Dependency Connectors */}
            <svg
              width={layout.width}
              height={layout.height}
              className="pointer-events-none absolute inset-0"
              aria-hidden="true"
            >
              <defs>
                {[
                  { id: "emerald", color: "#10b981" },
                  { id: "sky", color: "#38bdf8" },
                  { id: "rose", color: "#f43f5e" },
                  { id: "muted", color: "#71717a" },
                ].map((m) => (
                  <marker
                    key={m.id}
                    id={`${markerPrefix}-${m.id}`}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill={m.color} />
                  </marker>
                ))}
              </defs>

              {layout.edges.map((edge) => {
                const st = getEdgeStyle(edge);
                const dx = Math.max(24, (edge.x2 - edge.x1) * 0.5);
                // Stop slightly before target card edge so the arrowhead kisses the port cleanly
                const endX = edge.x2 - 5;
                const d = `M ${edge.x1} ${edge.y1} C ${edge.x1 + dx} ${edge.y1}, ${endX - dx} ${edge.y2}, ${endX} ${edge.y2}`;
                return (
                  <path
                    key={`${edge.from}->${edge.to}`}
                    d={d}
                    fill="none"
                    stroke={st.stroke}
                    strokeWidth={st.width}
                    strokeOpacity={st.opacity}
                    strokeDasharray={st.dashed ? "6 4" : undefined}
                    markerEnd={`url(#${st.marker})`}
                    style={
                      st.animated
                        ? { animation: "stryxDagFlow 1.1s linear infinite" }
                        : undefined
                    }
                    className="transition-opacity duration-150"
                  />
                );
              })}
            </svg>

            {/* Positioned Node Cards */}
            {layout.connectedNodes.map((node) => {
              const selected =
                props.mode === "run"
                  ? props.selectedJobName === node.item.name
                  : selectedLogicalSet.has(node.item.logicalName);
              const implied =
                props.mode === "select" && requiredLogicalDeps.has(node.item.logicalName);
              const dimmed =
                highlightedLineage.size > 0 && !highlightedLineage.has(node.item.name);

              return (
                <div
                  key={node.item.name}
                  className="absolute"
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${CARD_W}px`,
                    height: `${CARD_H}px`,
                  }}
                >
                  <DagJobCard
                    item={node.item}
                    mode={props.mode}
                    selected={selected}
                    impliedRequired={implied}
                    dimmed={dimmed}
                    hasInPort={node.hasIn}
                    hasOutPort={node.hasOut}
                    onClick={() => {
                      if (props.mode === "run") {
                        props.onSelectJob(
                          props.selectedJobName === node.item.name ? null : node.item.name,
                        );
                      } else {
                        props.onToggleLogicalJob(node.item.logicalName);
                      }
                    }}
                    onMouseEnter={() => setHoveredName(node.item.name)}
                    onMouseLeave={() => setHoveredName(null)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Standalone Parallel Jobs Grid */}
      {layout.standaloneItems.length > 0 && (
        <div className="space-y-1.5">
          {layout.connectedNodes.length > 0 && (
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80">
              Jobs parallèles indépendants ({layout.standaloneItems.length})
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-2">
            {layout.standaloneItems.map((item) => {
              const selected =
                props.mode === "run"
                  ? props.selectedJobName === item.name
                  : selectedLogicalSet.has(item.logicalName);
              const implied =
                props.mode === "select" && requiredLogicalDeps.has(item.logicalName);
              return (
                <div key={item.name} className="h-[70px]">
                  <DagJobCard
                    item={item}
                    mode={props.mode}
                    selected={selected}
                    impliedRequired={implied}
                    dimmed={false}
                    onClick={() => {
                      if (props.mode === "run") {
                        props.onSelectJob(
                          props.selectedJobName === item.name ? null : item.name,
                        );
                      } else {
                        props.onToggleLogicalJob(item.logicalName);
                      }
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
