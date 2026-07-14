import { useState, useEffect } from "react";
import { clsx } from "clsx";
import {
  Wifi,
  WifiOff,
  Activity,
  RefreshCw,
  Bot,
  Pause,
  Circle,
  Zap,
  ShieldCheck,
  Play,
  Square,
  RotateCcw,
  Shuffle,
  Settings2,
  Loader2,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Lock,
  Unlock,
  LogOut,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";
import { useAuth } from "../context/AuthContext";
import ProjectSwitcher from "./ProjectSwitcher";

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Determine high-level pipeline status from heartbeat + context state */
function getPipelineStatus(heartbeat, pipelineRunning) {
  if (!heartbeat?.pipeline) {
    return pipelineRunning ? "running" : "idle";
  }
  const hb = heartbeat.pipeline;
  if (hb.running) {
    if (hb.status === "paused") return "paused";
    return "running";
  }
  if (hb.status === "pending_approval") return "pending_approval";
  if (hb.status === "completed") return "completed";
  if (hb.status === "failed") return "failed";
  if (hb.status === "paused_human" || hb.status === "paused_user" || hb.status === "paused_scheduled") return "paused";
  if (hb.status === "interrupted") return "paused";
  return "idle";
}

const statusConfig = {
  running: {
    label: "Running",
    color: "border-blue-200 bg-blue-50 text-blue-700",
    dotColor: "bg-blue-500",
    animate: true,
    Icon: Activity,
  },
  paused: {
    label: "Paused",
    color: "border-amber-200 bg-amber-50 text-amber-700",
    dotColor: "bg-amber-500",
    animate: false,
    Icon: Pause,
  },
  pending_approval: {
    label: "Awaiting Approval",
    color: "border-amber-200 bg-amber-50 text-amber-700",
    dotColor: "bg-amber-500",
    animate: true,
    Icon: ShieldCheck,
  },
  completed: {
    label: "Completed",
    color: "border-emerald-200 bg-emerald-50 text-emerald-700",
    dotColor: "bg-emerald-500",
    animate: false,
    Icon: Circle,
  },
  failed: {
    label: "Failed",
    color: "border-red-200 bg-red-50 text-red-700",
    dotColor: "bg-red-500",
    animate: false,
    Icon: Zap,
  },
  idle: {
    label: "Idle",
    color: "border-slate-200 bg-slate-50 text-slate-500",
    dotColor: "bg-slate-400",
    animate: false,
    Icon: Circle,
  },
};

// ─── Inline Pipeline Controls (shown in header when on pipeline view) ───────

function HeaderPipelineControls() {
  const {
    pipelineRunning,
    startPipeline,
    stopPipeline,
    pausePipeline,
    resumePipeline,
    inputsValid,
    setView,
    state: runtimeState,
  } = usePipeline();

  const [actionPending, setActionPending] = useState(null);
  const [freshStart, setFreshStart] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [options, setOptions] = useState({
    toStage: "",
    auditCycles: "",
    model: "",
    noRefine: false,
    skipStages: "",
  });

  const existingConfig = runtimeState?.config ?? null;
  const pipelineStatus = runtimeState?.status ?? null;
  const hasExistingState = !!existingConfig;
  const configEditable = !pipelineRunning && (!hasExistingState || freshStart);

  const canResume = !pipelineRunning && (
    pipelineStatus === "paused_user" ||
    pipelineStatus === "interrupted" ||
    pipelineStatus === "in_progress" || // orphaned/restored state — safe to resume
    pipelineStatus === "failed" ||
    pipelineStatus === "pending_approval"
  );

  const handleAction = async (action, fn, payload) => {
    setActionPending(action);
    try {
      await fn(payload);
    } finally {
      setTimeout(() => setActionPending(null), 500);
    }
  };

  const buildOptions = () => {
    const opts = {};
    if (options.toStage) opts.toStage = parseInt(options.toStage);
    if (options.auditCycles) opts.auditCycles = parseInt(options.auditCycles);
    if (options.model) opts.model = options.model;
    if (options.noRefine) opts.noRefine = true;
    if (options.skipStages) opts.skipStages = options.skipStages;
    if (freshStart) opts.fresh = true;
    return opts;
  };

  return (
    <div className="relative flex items-center gap-1.5">
      {pipelineRunning ? (
        /* ── Running state: Pause + Stop ── */
        <>
          <button
            onClick={() => handleAction("pause", pausePipeline)}
            disabled={!!actionPending}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700 hover:bg-amber-100 transition-colors disabled:opacity-50"
          >
            {actionPending === "pause" ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Pause className="h-3 w-3" />
            )}
            Pause
          </button>
          <button
            onClick={() => handleAction("stop", stopPipeline)}
            disabled={!!actionPending}
            className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 transition-colors disabled:opacity-50"
          >
            {actionPending === "stop" ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Square className="h-3 w-3" />
            )}
            Stop
          </button>
        </>
      ) : (
        /* ── Idle state: Start/Resume + options ── */
        <>
          {/* Start button */}
          <button
            onClick={() => {
              if (!inputsValid && !options.skipStages?.includes("1")) {
                setView("input");
                return;
              }
              handleAction("start", startPipeline, buildOptions());
            }}
            disabled={!!actionPending}
            className={clsx(
              "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50",
              inputsValid
                ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                : "border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed"
            )}
            title={freshStart ? "Start fresh — existing state will be discarded" : "Start pipeline"}
          >
            {actionPending === "start" ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            {freshStart ? "Fresh" : "Start"}
          </button>

          {/* Resume button */}
          {canResume && !freshStart && (
            <button
              onClick={() => handleAction("resume", resumePipeline, buildOptions())}
              disabled={!!actionPending}
              className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 transition-colors disabled:opacity-50"
            >
              {actionPending === "resume" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RotateCcw className="h-3 w-3" />
              )}
              Resume
            </button>
          )}

          {/* Fresh start toggle */}
          <button
            onClick={() => setFreshStart((v) => !v)}
            className={clsx(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
              freshStart
                ? "border-orange-300 bg-orange-50 text-orange-700"
                : "border-slate-200 bg-white text-slate-400 hover:text-slate-600 hover:bg-slate-50"
            )}
            title={freshStart ? "Fresh Start ON" : "Toggle Fresh Start"}
          >
            <Shuffle className="h-3 w-3" />
          </button>

          {/* Config dropdown toggle */}
          <button
            onClick={() => setShowConfig((v) => !v)}
            className={clsx(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
              showConfig
                ? "border-blue-300 bg-blue-50 text-blue-700"
                : "border-slate-200 bg-white text-slate-400 hover:text-slate-600 hover:bg-slate-50"
            )}
            title="Pipeline configuration"
          >
            <Settings2 className="h-3 w-3" />
            {showConfig ? <ChevronUp className="h-2.5 w-2.5" /> : <ChevronDown className="h-2.5 w-2.5" />}
          </button>

        </>
      )}

      {/* Config dropdown panel */}
      {showConfig && !pipelineRunning && (
        <div className="absolute top-full right-0 mt-1.5 z-50 w-80 rounded-lg border border-slate-200 bg-white shadow-lg overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/50 flex items-center gap-2">
            <Settings2 className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-xs font-semibold text-slate-600">Configuration</span>
          </div>
          <div className="p-3 space-y-2.5">
            {/* Read-only / editable notice */}
            {!configEditable ? (
              <div className="flex items-center gap-2 rounded-md bg-slate-100 px-2.5 py-1.5 text-[11px] text-slate-500">
                <Lock className="h-3 w-3 shrink-0" />
                <span>
                  Read-only from last run.{" "}
                  <button
                    onClick={() => setFreshStart(true)}
                    className="font-semibold text-slate-700 underline underline-offset-2 hover:text-orange-600"
                  >
                    Fresh Start
                  </button>{" "}
                  to edit.
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-[11px] text-emerald-600">
                <Unlock className="h-3 w-3" />
                <span>Config editable{freshStart ? " (fresh start)" : ""}</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Run to Stage</span>
                <input
                  type="number" min="1" max="6" className="input text-xs py-1.5"
                  disabled={!configEditable}
                  value={options.toStage}
                  onChange={(e) => setOptions({ ...options, toStage: e.target.value })}
                  placeholder="All"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Audit Cycles</span>
                <input
                  type="number" min="1" max="5" className="input text-xs py-1.5"
                  disabled={!configEditable}
                  value={options.auditCycles}
                  onChange={(e) => setOptions({ ...options, auditCycles: e.target.value })}
                  placeholder="2"
                />
              </label>
              <label className="space-y-0.5 col-span-2">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Skip Stages</span>
                <input
                  type="text" className="input text-xs py-1.5"
                  disabled={!configEditable}
                  value={options.skipStages}
                  onChange={(e) => setOptions({ ...options, skipStages: e.target.value })}
                  placeholder="e.g. 3,5"
                />
              </label>
              <label className="space-y-0.5 col-span-2">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Model Override</span>
                <input
                  type="text" className="input text-xs py-1.5"
                  disabled={!configEditable}
                  value={options.model}
                  onChange={(e) => setOptions({ ...options, model: e.target.value })}
                  placeholder="e.g. openrouter/anthropic/claude-sonnet-4"
                />
              </label>
            </div>

            <label className={clsx(
              "flex items-center gap-2 text-[11px] cursor-pointer",
              configEditable ? "text-slate-600" : "text-slate-400 cursor-not-allowed"
            )}>
              <input
                type="checkbox"
                disabled={!configEditable}
                checked={options.noRefine}
                onChange={(e) => setOptions({ ...options, noRefine: e.target.checked })}
                className="h-3 w-3 rounded border-slate-300 bg-white text-blue-600 focus:ring-blue-500 focus:ring-offset-0 disabled:opacity-50"
              />
              Skip Audit + Refine (--no-refine)
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function Header() {
  const {
    connected,
    pipeline,
    progress,
    heartbeat,
    pipelineRunning,
    refreshData,
    loading,
    wsLastHeartbeat,
    view,
  } = usePipeline();

  const { authRequired, logout } = useAuth();

  // Use PIPELINE_RUN.json status — real data
  const runStatus  = pipeline?.status ?? null;
  const percent    = progress?.percentComplete || 0;
  const total      = progress?.totalTasks || 0;
  const totalCost  = pipeline?.totalCost ?? 0;

  // Pipeline status badge (from heartbeat for live state)
  const pipelineStatus = getPipelineStatus(heartbeat, pipelineRunning);
  const sc = statusConfig[pipelineStatus];

  // Server liveness
  const serverAlive =
    connected && wsLastHeartbeat && Date.now() - wsLastHeartbeat < 10000;

  // Run status colors for compact badge
  const runStatusColors = {
    completed:        "bg-emerald-100 text-emerald-700 border-emerald-200",
    failed:           "bg-red-100 text-red-700 border-red-200",
    in_progress:      "bg-blue-100 text-blue-700 border-blue-200",
    pending_approval: "bg-amber-100 text-amber-700 border-amber-200",
    interrupted:      "bg-amber-100 text-amber-700 border-amber-200",
    paused:           "bg-amber-100 text-amber-700 border-amber-200",
  };
  const runStatusLabels = {
    completed:        "Completed",
    failed:           "Failed",
    in_progress:      "In Progress",
    pending_approval: "Awaiting Approval",
    interrupted:      "Interrupted",
    paused:           "Paused",
  };

  const isPipelineView = view === "pipeline";

  // Read brand name from localStorage settings
  const [brandName, setBrandName] = useState(() => {
    try {
      const stored = localStorage.getItem("agent-teams-pipeline-settings");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.brandName && parsed.brandName.trim()) return parsed.brandName.trim();
      }
    } catch { /* use default */ }
    return "AGENT-TEAMS";
  });

  useEffect(() => {
    const handler = (e) => {
      if (e.key === "agent-teams-pipeline-settings" && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          setBrandName(parsed.brandName?.trim() || "AGENT-TEAMS");
        } catch { /* ignore */ }
      }
    };
    // Also poll for changes from the same tab
    const interval = setInterval(() => {
      try {
        const stored = localStorage.getItem("agent-teams-pipeline-settings");
        if (stored) {
          const parsed = JSON.parse(stored);
          const newName = parsed.brandName?.trim() || "AGENT-TEAMS";
          if (newName !== brandName) setBrandName(newName);
        }
      } catch { /* ignore */ }
    }, 2000);
    window.addEventListener("storage", handler);
    return () => {
      window.removeEventListener("storage", handler);
      clearInterval(interval);
    };
  }, [brandName]);

  return (
    <header className="flex h-12 items-center justify-between border-b border-slate-200 bg-white px-5">
      {/* Left — Branding + core status badges */}
      <div className="flex items-center gap-3">
        {/* Brand */}
        <div className="flex items-center gap-2">
          <Bot className="h-4.5 w-4.5 text-blue-600" />
          <span className="text-sm font-semibold text-slate-800">
            {brandName}
          </span>
        </div>

        {/* Divider */}
        <div className="h-4 w-px bg-slate-200" />

        {/* Project Switcher */}
        <ProjectSwitcher />

        {/* Divider */}
        <div className="h-4 w-px bg-slate-200" />

        {/* Server liveness dot */}
        <div
          className="flex items-center gap-1.5"
          title={serverAlive ? "Server heartbeat OK" : "No heartbeat from server"}
        >
          <span className="relative flex h-2 w-2">
            {serverAlive && (
              <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 animate-ping-slow" />
            )}
            <span
              className={clsx(
                "relative inline-flex h-2 w-2 rounded-full",
                serverAlive ? "bg-emerald-500" : "bg-slate-400"
              )}
            />
          </span>
          <span className="text-xs text-slate-500">
            {serverAlive ? "Live" : "No signal"}
          </span>
        </div>

        {/* Run status badge */}
        {runStatus && (
          <div className={clsx("badge gap-1.5 border", runStatusColors[runStatus] ?? "bg-slate-100 text-slate-500 border-slate-200")}>
            <span className={clsx("h-1.5 w-1.5 rounded-full",
              runStatus === "completed"        ? "bg-emerald-500" :
              runStatus === "failed"           ? "bg-red-500"     :
              runStatus === "in_progress"      ? "bg-blue-500 animate-pulse" :
              runStatus === "pending_approval" ? "bg-amber-500 animate-pulse" :
                                                 "bg-amber-400"
            )} />
            {runStatusLabels[runStatus] ?? runStatus}
          </div>
        )}

        {/* Live pipeline status badge */}
        <div className={clsx("badge gap-1.5 border", sc.color)}>
          <sc.Icon className={clsx("h-3 w-3", sc.animate && "animate-pulse")} />
          {sc.label}
        </div>

        {/* Compact cost */}
        {totalCost > 0 && (
          <div className="flex items-center gap-1 text-xs text-slate-500">
            <span className="font-mono text-slate-700">${totalCost.toFixed(3)}</span>
          </div>
        )}

        {/* Compact progress */}
        {total > 0 && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
              <div
                className={clsx(
                  "h-full rounded-full transition-all duration-700",
                  percent === 100 ? "bg-emerald-500" : "bg-blue-500"
                )}
                style={{ width: `${percent}%` }}
              />
            </div>
            <span className="font-mono text-slate-700 tabular-nums">{percent}%</span>
          </div>
        )}
      </div>

      {/* Right — Pipeline controls (when on pipeline view) + Connection & Actions */}
      <div className="flex items-center gap-3">
        {/* Pipeline controls — only on pipeline view */}
        {isPipelineView && (
          <>
            <HeaderPipelineControls />
            <div className="h-4 w-px bg-slate-200" />
          </>
        )}

        {/* Refresh */}
        <button
          onClick={refreshData}
          disabled={loading}
          className="btn-ghost p-1.5"
          title="Refresh data"
        >
          <RefreshCw className={clsx("h-4 w-4", loading && "animate-spin")} />
        </button>

        {/* Connection indicator */}
        <div
          className={clsx(
            "flex items-center gap-1.5 text-xs",
            connected ? "text-emerald-600" : "text-red-500"
          )}
        >
          {connected ? (
            <>
              <Wifi className="h-3.5 w-3.5" />
              <span>Connected</span>
            </>
          ) : (
            <>
              <WifiOff className="h-3.5 w-3.5" />
              <span>Disconnected</span>
            </>
          )}
        </div>

        {/* Logout button */}
        <button
          onClick={logout}
          className="btn-ghost p-1.5"
          title="Cerrar sesión"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
