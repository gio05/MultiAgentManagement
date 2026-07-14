import { useState, useEffect } from "react";
import { clsx } from "clsx";
import {
  Activity,
  Clock,
  DollarSign,
  Cpu,
  Hash,
  Terminal,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  AlertTriangle,
  Loader2,
  CheckCircle2,
  XCircle,
  Pause,
  SkipForward,
  ArrowRight,
  Zap,
  Timer,
  BarChart3,
  Ban,
  ShieldCheck,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtElapsed(seconds) {
  if (!seconds || seconds <= 0) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return `${h}h ${rm}m`;
}

function fmtElapsedMs(ms) {
  if (!ms || ms <= 0) return "—";
  return fmtElapsed(ms / 1000);
}

function fmtCost(cost) {
  if (!cost || cost === 0) return "—";
  return `$${cost.toFixed(4)}`;
}

function fmtNumber(n) {
  if (!n || n === 0) return "—";
  return n.toLocaleString();
}

function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtDateFull(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function shortModel(model) {
  if (!model) return "—";
  const parts = model.split("/");
  return parts.length > 1 ? parts.slice(1).join("/") : model;
}

// ─── Step status config ─────────────────────────────────────────────────────

const stepStatusConfig = {
  completed:   { Icon: CheckCircle2, color: "text-emerald-600", bg: "bg-emerald-50", border: "border-emerald-200", label: "Completed" },
  in_progress: { Icon: Loader2,      color: "text-blue-600",    bg: "bg-blue-50",    border: "border-blue-200",    label: "Running" },
  failed:      { Icon: XCircle,      color: "text-red-600",     bg: "bg-red-50",     border: "border-red-200",     label: "Failed" },
  paused:      { Icon: Pause,        color: "text-amber-600",   bg: "bg-amber-50",   border: "border-amber-200",   label: "Paused" },
  skipped:     { Icon: SkipForward,  color: "text-slate-400",   bg: "bg-slate-50",   border: "border-slate-200",   label: "Skipped" },
  pending:     { Icon: Clock,        color: "text-slate-300",   bg: "bg-slate-50",   border: "border-slate-100",   label: "Pending" },
};

// ─── Copy-to-clipboard button ───────────────────────────────────────────────

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Fallback — ignore
    }
  };

  return (
    <button
      onClick={handleCopy}
      className="p-0.5 rounded hover:bg-slate-200/50 transition-colors"
      title="Copy to clipboard"
    >
      {copied ? (
        <Check className="h-3 w-3 text-emerald-500" />
      ) : (
        <Copy className="h-3 w-3 text-slate-400" />
      )}
    </button>
  );
}

// ─── Live elapsed timer (ticks every second for running steps) ──────────────

function LiveTimer({ startedAt }) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  if (!startedAt) return <span className="text-slate-400">—</span>;

  const elapsed = Math.max(0, now - new Date(startedAt).getTime());
  return (
    <span className="font-mono text-blue-700 tabular-nums">
      {fmtElapsedMs(elapsed)}
    </span>
  );
}

// ─── Active Step Spotlight ──────────────────────────────────────────────────

function ActiveStepSpotlight({ step }) {
  return (
    <div className="rounded-lg border-2 border-blue-200 bg-gradient-to-br from-blue-50 to-white p-4">
      <div className="flex items-center gap-2 mb-3">
        <div className="relative">
          <Activity className="h-4 w-4 text-blue-600" />
          <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-blue-500 animate-ping" />
        </div>
        <h4 className="text-xs font-semibold text-blue-800 uppercase tracking-wide">Active Step</h4>
        {step.attempt > 1 && (
          <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full font-medium">
            Attempt {step.attempt}
          </span>
        )}
      </div>

      <div className="space-y-2.5">
        {/* Step name — prominent */}
        <p className="text-sm font-semibold text-slate-800">{step.name}</p>

        {/* Key metrics in a clean grid */}
        <div className="grid grid-cols-2 gap-2">
          {/* Agent */}
          {step.agent && (
            <div className="rounded-md bg-white/80 border border-blue-100 px-2.5 py-1.5">
              <span className="text-[9px] text-slate-400 uppercase tracking-wide font-medium">Agent</span>
              <p className="text-xs font-mono text-slate-700 truncate mt-0.5">{step.agent}</p>
            </div>
          )}

          {/* Live elapsed */}
          <div className="rounded-md bg-white/80 border border-blue-100 px-2.5 py-1.5">
            <span className="text-[9px] text-slate-400 uppercase tracking-wide font-medium">Elapsed</span>
            <p className="text-xs mt-0.5">
              <LiveTimer startedAt={step.startedAt} />
            </p>
          </div>

          {/* Model */}
          {step.model && (
            <div className="rounded-md bg-white/80 border border-blue-100 px-2.5 py-1.5">
              <span className="text-[9px] text-slate-400 uppercase tracking-wide font-medium">Model</span>
              <p className="text-xs font-mono text-slate-600 truncate mt-0.5">{shortModel(step.model)}</p>
            </div>
          )}

          {/* Cost */}
          {step.cost > 0 && (
            <div className="rounded-md bg-white/80 border border-blue-100 px-2.5 py-1.5">
              <span className="text-[9px] text-slate-400 uppercase tracking-wide font-medium">Cost</span>
              <p className="text-xs font-mono text-slate-700 mt-0.5">{fmtCost(step.cost)}</p>
            </div>
          )}
        </div>

        {/* Session ID */}
        {step.sessionId && (
          <div className="flex items-center gap-1.5 text-[10px] text-slate-500 bg-white/80 border border-blue-100 rounded-md px-2.5 py-1.5">
            <span className="text-slate-400 shrink-0">Session:</span>
            <span className="font-mono truncate">{step.sessionId}</span>
            <CopyButton text={step.sessionId} />
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Per-Stage Progress Bars ────────────────────────────────────────────────

const STAGE_GROUPS = [
  { id: 1,   label: "Requirements",  keyMatch: (k) => k === "requirements" },
  { id: 2,   label: "Planning",      keyMatch: (k) => k === "planning" },
  { id: 3,   label: "Audit",         keyMatch: (k) => k.startsWith("audit-") },
  { id: 3.5, label: "Refinement",    keyMatch: (k) => k.startsWith("refine-") },
  { id: 3.7, label: "Plan Approval", keyMatch: (k) => k === "plan-approval" },
  { id: 4,   label: "Execution",     keyMatch: (k) => k === "execution" },
  { id: 5,   label: "Supervision",   keyMatch: (k) => k === "supervision" },
  { id: 6,   label: "Meta-Learning", keyMatch: (k) => k === "meta-learning" },
];

function StageProgressBars({ steps, taskProgress }) {
  if (!steps || steps.length === 0) return null;

  const stages = STAGE_GROUPS.map((group) => {
    const groupSteps = steps.filter((s) => group.keyMatch(s.key));
    if (groupSteps.length === 0) return null;

    const done = groupSteps.filter((s) => s.status === "completed" || s.status === "skipped").length;
    const failed = groupSteps.filter((s) => s.status === "failed").length;
    const active = groupSteps.filter((s) => s.status === "in_progress").length;
    const total = groupSteps.length;
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;

    let displayPercent = percent;
    let displayLabel = `${done}/${total}`;
    if (group.id === 4 && taskProgress?.totalTasks > 0) {
      displayPercent = taskProgress.percentComplete || 0;
      displayLabel = `${taskProgress.completed || 0}/${taskProgress.totalTasks} tasks`;
    }

    return {
      ...group, done, failed, active, total, percent, displayPercent, displayLabel,
      isComplete: percent === 100, hasFailed: failed > 0, isActive: active > 0,
    };
  }).filter(Boolean);

  if (stages.length === 0) return null;

  return (
    <div className="space-y-2">
      <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">
        Stage Progress
      </span>
      <div className="space-y-1.5">
        {stages.map((stage) => (
          <div key={stage.id} className="flex items-center gap-2.5">
            <span
              className={clsx(
                "text-[10px] font-medium w-20 truncate",
                stage.isComplete ? "text-emerald-600" :
                stage.hasFailed ? "text-red-600" :
                stage.isActive ? "text-blue-600" :
                "text-slate-500"
              )}
            >
              {stage.label}
            </span>
            <div className="flex-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
              <div
                className={clsx(
                  "h-full rounded-full transition-all duration-500",
                  stage.hasFailed ? "bg-red-400" :
                  stage.isComplete ? "bg-emerald-400" :
                  stage.isActive ? "bg-blue-400" :
                  stage.displayPercent > 0 ? "bg-blue-300" :
                  "bg-slate-200"
                )}
                style={{ width: `${Math.max(stage.displayPercent, stage.isActive ? 15 : 0)}%` }}
              />
            </div>
            <span
              className={clsx(
                "text-[10px] tabular-nums w-16 text-right",
                stage.isComplete ? "text-emerald-600" :
                stage.hasFailed ? "text-red-600" :
                "text-slate-400"
              )}
            >
              {stage.displayLabel}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Run Metadata ───────────────────────────────────────────────────────────

function RunMetadata({ pipeline }) {
  if (!pipeline) return null;

  const totalElapsed = pipeline.steps?.reduce((s, st) => s + (st.elapsed || 0), 0) || 0;
  const totalTokens = pipeline.steps?.reduce((s, st) => {
    const t = st.tokens || {};
    return s + (t.input || 0) + (t.output || 0) + (t.reasoning || 0);
  }, 0) || 0;

  const items = [
    pipeline.runId && { icon: Hash, text: pipeline.runId.slice(0, 8), mono: true, copy: pipeline.runId },
    pipeline.startedAt && { icon: Clock, text: `Started ${fmtDateFull(pipeline.startedAt)}` },
    totalElapsed > 0 && { icon: Timer, text: `Total: ${fmtElapsed(totalElapsed)}` },
    totalTokens > 0 && { icon: Zap, text: `${totalTokens.toLocaleString()} tokens` },
    pipeline.totalCost > 0 && { icon: DollarSign, text: fmtCost(pipeline.totalCost) },
    pipeline.config?.model && { icon: Cpu, text: shortModel(pipeline.config.model), mono: true },
    pipeline.config?.toStage && { icon: Terminal, text: `Stages 1→${pipeline.config.toStage}` },
  ].filter(Boolean);

  if (items.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <item.icon className="h-3.5 w-3.5 text-slate-400" />
          <span className={item.mono ? "font-mono" : ""}>{item.text}</span>
          {item.copy && <CopyButton text={item.copy} />}
        </div>
      ))}
    </div>
  );
}

// ─── Execution Step Row ─────────────────────────────────────────────────────

function ExecutionStepRow({ step, idx, isExpanded, onToggle, isPipelinePaused }) {
  const displayStatus = (isPipelinePaused && step.status === "in_progress") ? "paused" : step.status;
  const cfg = stepStatusConfig[displayStatus] || stepStatusConfig.pending;
  const totalTokens = (step.tokens?.input || 0) + (step.tokens?.output || 0) + (step.tokens?.reasoning || 0);

  return (
    <div className={clsx("border-b border-slate-100 last:border-b-0", isExpanded && "bg-slate-50/50")}>
      {/* Main row */}
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left text-xs hover:bg-slate-50/80 transition-colors"
      >
        {/* Step number */}
        <span className="w-5 text-slate-400 tabular-nums text-center shrink-0">
          {idx + 1}
        </span>

        {/* Status icon */}
        <cfg.Icon
          className={clsx(
            "h-3.5 w-3.5 shrink-0",
            cfg.color,
            displayStatus === "in_progress" && "animate-spin"
          )}
        />

        {/* Step name */}
        <span className="flex-1 font-medium text-slate-700 truncate min-w-0">
          {step.name}
          {step.attempt > 1 && (
            <span className="ml-1.5 text-[10px] text-amber-600 font-normal">
              ×{step.attempt}
            </span>
          )}
        </span>

        {/* Agent */}
        <span className="hidden sm:block w-[120px] font-mono text-slate-500 truncate shrink-0">
          {step.agent}
        </span>

        {/* Elapsed */}
        <span className="w-[60px] text-right font-mono text-slate-600 tabular-nums shrink-0">
          {step.status === "in_progress" && !isPipelinePaused ? (
            <LiveTimer startedAt={step.startedAt} />
          ) : (
            fmtElapsed(step.elapsed)
          )}
        </span>

        {/* Cost */}
        <span className="hidden md:block w-[56px] text-right font-mono text-slate-600 tabular-nums shrink-0">
          {fmtCost(step.cost)}
        </span>

        {/* Expand icon */}
        <span className="shrink-0 text-slate-400">
          {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>

      {/* Expanded detail */}
      {isExpanded && (
        <div className="px-4 pb-3 pt-1 ml-8">
          <div className="rounded-lg bg-white border border-slate-100 p-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {/* Session ID */}
              {step.sessionId && (
                <div>
                  <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wide">Session ID</span>
                  <div className="flex items-center gap-1 mt-0.5">
                    <span className="font-mono text-slate-600 truncate">{step.sessionId}</span>
                    <CopyButton text={step.sessionId} />
                  </div>
                </div>
              )}

              {/* Model */}
              {step.model && (
                <div>
                  <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wide">Model</span>
                  <p className="font-mono text-slate-600 mt-0.5">{shortModel(step.model)}</p>
                </div>
              )}

              {/* Time range */}
              {step.startedAt && (
                <div>
                  <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wide">Time</span>
                  <p className="text-slate-600 mt-0.5">
                    {fmtDate(step.startedAt)}
                    {step.completedAt && (
                      <>
                        <ArrowRight className="inline h-3 w-3 mx-1 text-slate-400" />
                        {fmtDate(step.completedAt)}
                      </>
                    )}
                  </p>
                </div>
              )}

              {/* Token breakdown */}
              {step.tokens && totalTokens > 0 && (
                <div>
                  <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wide">Tokens</span>
                  <div className="mt-0.5 space-y-0.5 text-slate-600">
                    <p>{fmtNumber(step.tokens.input)} in · {fmtNumber(step.tokens.output)} out</p>
                    {step.tokens.reasoning > 0 && (
                      <p>{fmtNumber(step.tokens.reasoning)} reasoning</p>
                    )}
                    {step.tokens.cache && (
                      <p className="text-slate-400">
                        Cache: {fmtNumber(step.tokens.cache.read)} read · {fmtNumber(step.tokens.cache.write)} write
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Stop reason */}
              {step.stopReason && (
                <div>
                  <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wide">Stop Reason</span>
                  <p className="text-slate-600 mt-0.5">
                    <span className="font-medium">{step.stopReason.reason}</span>
                    {step.stopReason.detail && <span className="text-slate-500"> — {step.stopReason.detail}</span>}
                  </p>
                </div>
              )}

              {/* Decision */}
              {step.decision && (
                <div>
                  <span className="text-[10px] text-slate-400 font-medium uppercase tracking-wide">Decision</span>
                  <p className="text-slate-600 mt-0.5">
                    <span className="font-medium capitalize">{step.decision.decision}</span>
                    {step.decision.message && <span className="text-slate-500"> — {step.decision.message}</span>}
                  </p>
                </div>
              )}

              {/* Error */}
              {step.error && (
                <div className="sm:col-span-2">
                  <span className="text-[10px] text-red-500 font-medium uppercase tracking-wide">Error</span>
                  <p className="text-red-600 bg-red-50 border border-red-100 rounded-md px-2.5 py-1.5 mt-0.5 break-words text-[11px]">
                    {step.error}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Execution Table ────────────────────────────────────────────────────────

function ExecutionTable({ steps, isPipelinePaused }) {
  const [expandedRow, setExpandedRow] = useState(null);

  return (
    <div className="rounded-lg border border-slate-200 overflow-hidden">
      {/* Table header */}
      <div className="flex items-center gap-3 px-3 py-2 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200">
        <span className="w-5 text-center">#</span>
        <span className="w-4"></span>
        <span className="flex-1">Step</span>
        <span className="hidden sm:block w-[120px]">Agent</span>
        <span className="w-[60px] text-right">Time</span>
        <span className="hidden md:block w-[56px] text-right">Cost</span>
        <span className="w-4"></span>
      </div>

      {/* Step rows */}
      {steps.map((step, idx) => (
        <ExecutionStepRow
          key={step.key}
          step={step}
          idx={idx}
          isExpanded={expandedRow === idx}
          onToggle={() => setExpandedRow(expandedRow === idx ? null : idx)}
          isPipelinePaused={isPipelinePaused}
        />
      ))}
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function PipelineExecutionDetail() {
  const { pipeline, heartbeat, pipelineRunning } = usePipeline();
  const [showTable, setShowTable] = useState(true);

  const steps = pipeline?.steps || [];
  const pipelineStatus = pipeline?.status ?? null;

  // Determine if the pipeline is effectively paused
  const isPipelinePaused = !pipelineRunning && (
    pipelineStatus === "paused_user" ||
    pipelineStatus === "paused_human" ||
    pipelineStatus === "paused_scheduled" ||
    pipelineStatus === "interrupted" ||
    pipelineStatus === "pending_approval"
  );

  // Only show active step spotlight when pipeline is actually running, not when paused
  const activeStep = isPipelinePaused
    ? null
    : steps.find((s) => s.status === "in_progress");

  // Find the paused step (was in_progress but pipeline is paused)
  const pausedStep = isPipelinePaused
    ? steps.find((s) => s.status === "in_progress")
    : null;

  // Derive progress
  const tp = heartbeat?.taskProgress;
  const hp = heartbeat?.pipeline;
  const stepsCompleted = hp?.stepsCompleted || steps.filter((s) => s.status === "completed").length;
  const stepsTotal = hp?.stepsTotal || steps.length;
  const stepPercent = stepsTotal > 0 ? Math.round((stepsCompleted / stepsTotal) * 100) : 0;
  const taskPercent = tp?.percentComplete || 0;
  const taskTotal = tp?.totalTasks || 0;
  const taskCompleted = tp?.completed || 0;
  const taskFailed = tp?.failed || 0;
  const taskBlocked = tp?.blocked || 0;
  const taskRemaining = tp?.remaining || 0;
  const primaryPercent = taskTotal > 0 ? taskPercent : stepPercent;

  // Nothing to show yet
  if (!pipeline && !pipelineRunning) {
    return (
      <div className="card p-6 text-center">
        <BarChart3 className="h-6 w-6 text-slate-300 mx-auto mb-2" />
        <p className="text-xs text-slate-400">
          No execution data yet. Start the pipeline to see detailed step information.
        </p>
      </div>
    );
  }

  return (
    <div className="card overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-indigo-600" />
          <h3 className="text-sm font-semibold text-slate-800">
            Execution Detail
          </h3>
          {steps.length > 0 && (
            <span className="text-[10px] text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-full">
              {steps.filter((s) => s.status === "completed").length}/{steps.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {/* Overall percentage badge */}
          {(stepsTotal > 0 || taskTotal > 0) && (
            <span
              className={clsx(
                "text-xs font-bold px-2 py-0.5 rounded-full tabular-nums",
                primaryPercent >= 100 ? "bg-emerald-100 text-emerald-700" :
                primaryPercent > 0 ? "bg-blue-100 text-blue-700" :
                "bg-slate-100 text-slate-500"
              )}
            >
              {primaryPercent}%
            </span>
          )}
          {/* Toggle table visibility */}
          {steps.length > 0 && (
            <button
              onClick={() => setShowTable(!showTable)}
              className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700 transition-colors rounded-md px-2 py-1 hover:bg-slate-50"
            >
              {showTable ? "Hide" : "Show"} steps
              {showTable ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
        </div>
      </div>

      {/* ── Progress Section ── */}
      {(stepsTotal > 0 || taskTotal > 0) && (
        <div className="px-4 py-3 border-b border-slate-100 space-y-3">
          {/* Main progress bar */}
          <div className="space-y-2">
            <div className="relative h-2.5 rounded-full bg-slate-100 overflow-hidden">
              <div
                className={clsx(
                  "absolute inset-y-0 left-0 rounded-full transition-all duration-700 ease-out",
                  primaryPercent >= 100 ? "bg-emerald-500" : "bg-gradient-to-r from-blue-500 to-indigo-500"
                )}
                style={{ width: `${Math.min(primaryPercent, 100)}%` }}
              />
              {taskFailed > 0 && taskTotal > 0 && (
                <div
                  className="absolute inset-y-0 rounded-full bg-red-400/70 transition-all duration-500"
                  style={{
                    left: `${Math.min(primaryPercent, 100)}%`,
                    width: `${Math.min((taskFailed / taskTotal) * 100, 100 - primaryPercent)}%`,
                  }}
                />
              )}
              {pipelineRunning && !isPipelinePaused && primaryPercent < 100 && (
                <div
                  className="absolute inset-y-0 left-0 bg-gradient-to-r from-transparent via-white/20 to-transparent animate-pulse"
                  style={{ width: `${Math.min(primaryPercent + 5, 100)}%` }}
                />
              )}
            </div>

            {/* Stats below bar */}
            <div className="flex items-center justify-between text-[10px] text-slate-500">
              <div className="flex items-center gap-3">
                {taskTotal > 0 ? (
                  <>
                    <span className="flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                      {taskCompleted} done
                    </span>
                    {taskFailed > 0 && (
                      <span className="flex items-center gap-1">
                        <XCircle className="h-3 w-3 text-red-500" />
                        {taskFailed} failed
                      </span>
                    )}
                    {taskBlocked > 0 && (
                      <span className="flex items-center gap-1">
                        <Ban className="h-3 w-3 text-amber-500" />
                        {taskBlocked} blocked
                      </span>
                    )}
                    <span className="flex items-center gap-1 text-slate-400">
                      <Clock className="h-3 w-3" />
                      {taskRemaining} remaining
                    </span>
                  </>
                ) : (
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                    {stepsCompleted} of {stepsTotal} stages
                  </span>
                )}
              </div>
              {tp?.currentPhase && (
                <span className="text-slate-400 truncate max-w-[200px]">{tp.currentPhase}</span>
              )}
            </div>

            {/* Phase-level mini bars */}
            {tp?.phases?.length > 1 && (
              <div className="flex gap-1 pt-0.5">
                {tp.phases.map((phase, i) => {
                  const phasePct = phase.totalTasks > 0 ? Math.round((phase.completed / phase.totalTasks) * 100) : 0;
                  const hasFailed = phase.failed > 0;
                  return (
                    <div
                      key={i}
                      className="flex-1"
                      title={`${phase.name}: ${phase.completed}/${phase.totalTasks} tasks (${phasePct}%)`}
                    >
                      <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={clsx(
                            "h-full rounded-full transition-all duration-500",
                            hasFailed ? "bg-red-400" :
                            phasePct >= 100 ? "bg-emerald-400" :
                            phasePct > 0 ? "bg-blue-400" :
                            "bg-slate-200"
                          )}
                          style={{ width: `${phasePct}%` }}
                        />
                      </div>
                      <span className="text-[8px] text-slate-400 leading-none mt-0.5 block truncate">P{i + 1}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Per-stage progress bars */}
          {steps.length > 1 && (
            <StageProgressBars steps={steps} taskProgress={tp} />
          )}
        </div>
      )}

      {/* ── Run Metadata ── */}
      {pipeline && (
        <div className="px-4 py-2.5 border-b border-slate-50 bg-slate-50/30">
          <RunMetadata pipeline={pipeline} />
        </div>
      )}

      {/* ── Active Step Spotlight ── */}
      {activeStep && (
        <div className="px-4 py-3 border-b border-slate-100">
          <ActiveStepSpotlight step={activeStep} />
        </div>
      )}

      {/* ── Paused Step indicator (when pipeline is paused but step was in_progress) ── */}
      {pausedStep && (
        <div className="px-4 py-3 border-b border-slate-100">
          <div className="rounded-lg border-2 border-amber-200 bg-gradient-to-br from-amber-50 to-white p-4">
            <div className="flex items-center gap-2 mb-2">
              <Pause className="h-4 w-4 text-amber-600" />
              <h4 className="text-xs font-semibold text-amber-800 uppercase tracking-wide">Paused Step</h4>
            </div>
            <p className="text-sm font-semibold text-slate-800">{pausedStep.name}</p>
            <div className="flex items-center gap-3 mt-2 text-xs text-slate-500">
              {pausedStep.agent && (
                <span className="font-mono">{pausedStep.agent}</span>
              )}
              {pausedStep.elapsed > 0 && (
                <span>{fmtElapsed(pausedStep.elapsed)}</span>
              )}
              {pausedStep.cost > 0 && (
                <span>{fmtCost(pausedStep.cost)}</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Execution Table ── */}
      {showTable && steps.length > 0 && (
        <div className="p-4">
          <ExecutionTable steps={steps} isPipelinePaused={isPipelinePaused} />
        </div>
      )}
    </div>
  );
}
