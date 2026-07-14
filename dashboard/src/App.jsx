import { useState, useEffect, useRef, useMemo } from "react";
import { PipelineProvider, usePipeline } from "./context/PipelineContext";
import { AuthProvider } from "./context/AuthContext";
import AuthGate from "./components/AuthGate";
import Layout from "./components/Layout";
import KanbanBoard from "./components/KanbanBoard";
import PipelineControls from "./components/PipelineControls";
import StageProgress from "./components/StageProgress";
import UserInputPanel from "./components/UserInputPanel";
import AgentRoster from "./components/AgentRoster";
import McpServers from "./components/McpServers";
import LogViewer from "./components/LogViewer";
import SettingsPanel from "./components/SettingsPanel";
import InputEditor from "./components/InputEditor";
import LiveActivity from "./components/LiveActivity";
import PipelineExecutionDetail from "./components/PipelineExecutionDetail";
import PlanApproval from "./components/PlanApproval";
import ProjectSetup from "./components/ProjectSetup";
import InterruptPanel from "./components/InterruptPanel";
import MessagePanel from "./components/MessagePanel";
import FileContentRenderer, { isBinaryFile } from "./components/FileContentRenderer";
import {
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  X,
  Activity,
  Clock,
  DollarSign,
  ChevronRight,
  ChevronDown,
  FileEdit,
  FileText,
  Folder,
  Play,
  Users,
  Circle,
  SkipForward,
  Hourglass,
  ArrowRight,
  FolderOpen,
  Archive,
  Sparkles,
  FolderInput,
  Zap,
  MessageSquare,
  Timer,
  Pause,
  Square,
  Repeat,
  History,
  Hash,
  Terminal,
  Wrench,
  ArrowDown,
  Trash2,
  Eye,
  RotateCcw,
} from "lucide-react";
import { clsx } from "clsx";
import { api } from "./lib/api";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmtElapsed(sec) {
  if (!sec || sec <= 0) return null;
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m}m ${s}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function fmtCost(n) {
  if (!n || n === 0) return "$0.000";
  if (n < 0.001) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(3)}`;
}

/** Convert a cron expression or interval string to a human-readable description */
function humanSchedule(schedule) {
  if (!schedule) return "—";
  if (schedule.type === "interval") {
    const raw = schedule.interval || "";
    const m = raw.match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i);
    if (m) {
      const n = parseFloat(m[1]);
      const unit = m[2].toLowerCase();
      const labels = { ms: "millisecond", s: "second", m: "minute", h: "hour", d: "day" };
      const label = labels[unit] || unit;
      return `Every ${n} ${label}${n !== 1 ? "s" : ""}`;
    }
    return raw;
  }
  if (schedule.type === "cron" && schedule.cron) {
    // Parse common cron patterns to human-readable
    const c = schedule.cron.trim();
    const parts = c.split(/\s+/);
    if (parts.length === 5) {
      const [min, hour, dom, mon, dow] = parts;
      // Every minute
      if (c === "* * * * *") return "Every minute";
      // Every N minutes
      if (min.startsWith("*/") && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
        return `Every ${min.slice(2)} minutes`;
      }
      // Every hour at :MM
      if (hour === "*" && dom === "*" && mon === "*" && dow === "*" && !min.includes("/") && !min.includes("*")) {
        return `Every hour at :${min.padStart(2, "0")}`;
      }
      // Daily at HH:MM
      if (dom === "*" && mon === "*" && dow === "*" && !hour.includes("/") && !hour.includes("*") && !min.includes("/") && !min.includes("*")) {
        return `Daily at ${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
      }
      // Weekdays
      if (dom === "*" && mon === "*" && dow === "1-5" && !hour.includes("*") && !min.includes("*")) {
        return `Weekdays at ${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
      }
    }
    // Fallback: show raw cron with label
    return `Cron: ${c}`;
  }
  return "—";
}

// ─── Exit Banner ─────────────────────────────────────────────────────────────

function InterruptBanner() {
  const { activeInterrupt, activeMessage, setView } = usePipeline();

  // Show active message processing (from smart router)
  if (activeMessage) {
    const msgStatusLabels = {
      classifying: "Classifying message...",
      answering: "Answering question...",
      interrupting: "Processing change request...",
    };
    const isActive = activeMessage.status === "classifying" || activeMessage.status === "answering" || activeMessage.status === "interrupting";
    if (!isActive) return null; // Only show while processing

    return (
      <div className="flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm">
        <MessageSquare className="h-5 w-5 shrink-0 text-blue-500 animate-pulse" />
        <div className="flex-1 min-w-0">
          <span className="font-medium text-blue-700">
            {msgStatusLabels[activeMessage.status] || "Processing message..."}
          </span>
          <span className="text-xs text-blue-600 ml-2 truncate">
            {activeMessage.message.substring(0, 80)}{activeMessage.message.length > 80 ? "..." : ""}
          </span>
        </div>
        <button
          onClick={() => setView("messages")}
          className="shrink-0 text-xs text-blue-600 hover:text-blue-800 font-medium underline"
        >
          View details
        </button>
      </div>
    );
  }

  // Fall back to showing active interrupt
  if (!activeInterrupt) return null;

  const statusLabels = {
    processing: "Processing interrupt...",
    injected: "Requirement injected",
    replanning: "Re-planning pipeline...",
    completed: "Interrupt handled",
    failed: "Interrupt failed",
  };

  const isActive = activeInterrupt.status === "processing" || activeInterrupt.status === "replanning";

  return (
    <div className="flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
      <Zap className={clsx("h-5 w-5 shrink-0 text-amber-500", isActive && "animate-pulse")} />
      <div className="flex-1 min-w-0">
        <span className="font-medium text-amber-700">
          {statusLabels[activeInterrupt.status] || "Interrupt active"}
        </span>
        <span className="text-xs text-amber-600 ml-2 truncate">
          {activeInterrupt.message.substring(0, 80)}{activeInterrupt.message.length > 80 ? "..." : ""}
        </span>
      </div>
      <button
        onClick={() => setView("messages")}
        className="shrink-0 text-xs text-amber-600 hover:text-amber-800 font-medium underline"
      >
        View details
      </button>
    </div>
  );
}

function ExitBanner() {
  const { pipelineExit, dismissExit } = usePipeline();
  if (!pipelineExit) return null;

  const isSuccess = pipelineExit.code === 0;
  const isPaused = pipelineExit.code === 2 || pipelineExit.code === 3;
  const isError = !isSuccess && !isPaused;

  const config = isSuccess
    ? { bg: "bg-emerald-50 border-emerald-200", text: "text-emerald-700", icon: CheckCircle2, iconColor: "text-emerald-500" }
    : isPaused
      ? { bg: "bg-amber-50 border-amber-200", text: "text-amber-700", icon: AlertTriangle, iconColor: "text-amber-500" }
      : { bg: "bg-red-50 border-red-200", text: "text-red-700", icon: XCircle, iconColor: "text-red-500" };

  const Icon = config.icon;
  return (
    <div className={clsx("flex items-center gap-3 rounded-lg border px-4 py-3 text-sm", config.bg)}>
      <Icon className={clsx("h-5 w-5 shrink-0", config.iconColor)} />
      <div className="flex-1">
        <span className={clsx("font-medium", config.text)}>
          {pipelineExit.message || (isSuccess ? "Pipeline completed successfully" : isError ? "Pipeline exited with an error" : "Pipeline paused")}
        </span>
        {pipelineExit.code != null && pipelineExit.code !== 0 && (
          <span className="text-xs text-slate-500 ml-2">(exit code {pipelineExit.code})</span>
        )}
      </div>
      <button onClick={dismissExit} className="shrink-0 p-1 rounded-md hover:bg-white/50 text-slate-400 hover:text-slate-600 transition-colors">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

// ─── Quick-action row shown when idle ────────────────────────────────────────

function QuickActions() {
  const {
    inputsValid, pipelineRunning, startPipeline, setView, currentProject,
    projectMode, cronRunning, cronPaused, startCronPipeline, pauseCronPipeline, resumeCronPipeline, stopCronPipeline,
  } = usePipeline();

  const isEmpty = currentProject?.isEmpty ?? true;
  const displayName = currentProject?.displayName || null;
  const isCron = projectMode === "cron";

  // Hide when orchestrated pipeline is running (cron mode has its own logic below)
  if (!isCron && pipelineRunning) return null;

  // ── Cron mode quick actions ──
  if (isCron) {
    return (
      <div className="flex items-center gap-2 flex-wrap">
        {displayName && !isEmpty && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-50 px-2.5 py-1 text-xs text-violet-600 font-medium mr-1">
            <Timer className="h-3 w-3 text-violet-400" />
            {displayName}
          </span>
        )}
        {isEmpty ? (
          <button onClick={() => setView("setup")} className="btn-primary gap-2 text-xs">
            <Sparkles className="h-3.5 w-3.5" />
            Set up cron pipeline
            <ChevronRight className="h-3.5 w-3.5 opacity-60" />
          </button>
        ) : !cronRunning ? (
          <button onClick={() => startCronPipeline()} className="btn-success gap-2 text-xs">
            <Play className="h-3.5 w-3.5" />
            Start scheduler
          </button>
        ) : cronPaused ? (
          <button onClick={() => resumeCronPipeline()} className="btn-primary gap-2 text-xs">
            <Play className="h-3.5 w-3.5" />
            Resume scheduler
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs text-emerald-600 font-medium">
              <Circle className="h-2.5 w-2.5 text-emerald-500 animate-pulse" />
              Scheduler running
            </span>
            <button onClick={() => pauseCronPipeline()} className="btn-ghost gap-1.5 text-xs">
              <Pause className="h-3.5 w-3.5" />
              Pause
            </button>
          </div>
        )}
        <button onClick={() => setView("cronruns")} className="btn-ghost gap-2 text-xs">
          <History className="h-3.5 w-3.5" />
          Run history
        </button>
      </div>
    );
  }

  // ── Orchestrated mode quick actions (original) ──
  return (
    <div className="flex items-center gap-2 flex-wrap">
      {/* Show project name badge when we have a named project */}
      {displayName && !isEmpty && (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-600 font-medium mr-1">
          <FolderOpen className="h-3 w-3 text-slate-400" />
          {displayName}
        </span>
      )}

      {isEmpty && (
        <button onClick={() => setView("setup")} className="btn-primary gap-2 text-xs">
          <Sparkles className="h-3.5 w-3.5" />
          Set up a new project
          <ChevronRight className="h-3.5 w-3.5 opacity-60" />
        </button>
      )}
      {!isEmpty && !inputsValid && (
        <button onClick={() => setView("setup")} className="btn-primary gap-2 text-xs">
          <Sparkles className="h-3.5 w-3.5" />
          Complete project setup
          <ChevronRight className="h-3.5 w-3.5 opacity-60" />
        </button>
      )}
      {inputsValid && (
        <button onClick={() => startPipeline({})} className="btn-success gap-2 text-xs">
          <Play className="h-3.5 w-3.5" />
          Start pipeline
        </button>
      )}
      <button onClick={() => setView("input")} className="btn-ghost gap-2 text-xs">
        <FileEdit className="h-3.5 w-3.5" />
        Edit inputs
      </button>
    </div>
  );
}

// ─── Step status pill ────────────────────────────────────────────────────────

const stepStyles = {
  completed:   { bar: "bg-emerald-500", badge: "bg-emerald-50 text-emerald-700 border-emerald-200", icon: CheckCircle2,  label: "Done"       },
  failed:      { bar: "bg-red-500",     badge: "bg-red-50 text-red-700 border-red-200",             icon: XCircle,       label: "Failed"     },
  in_progress: { bar: "bg-blue-500",    badge: "bg-blue-50 text-blue-700 border-blue-200",          icon: Activity,      label: "Running"    },
  waiting:     { bar: "bg-amber-300",   badge: "bg-amber-50 text-amber-600 border-amber-200",       icon: Clock,         label: "Waiting"    },
  skipped:     { bar: "bg-slate-300",   badge: "bg-slate-50 text-slate-400 border-slate-200",       icon: SkipForward,   label: "Skipped"    },
  pending:     { bar: "bg-slate-200",   badge: "bg-slate-50 text-slate-400 border-slate-200",       icon: Hourglass,     label: "Pending"    },
};

function stepStyle(status) {
  return stepStyles[status] ?? stepStyles.pending;
}

// ─── Pipeline Steps Summary ───────────────────────────────────────────────────

function PipelineSteps({ steps }) {
  if (!steps?.length) return null;

  return (
    <div className="card overflow-hidden">
      <div className="px-4 pt-3 pb-2 border-b border-slate-100 flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Pipeline Stages</span>
        <span className="text-[10px] text-slate-400">{steps.length} steps</span>
      </div>
      <div className="divide-y divide-slate-50">
        {steps.map((step, i) => {
          const ss = stepStyle(step.status);
          const Icon = ss.icon;
          const elapsed = fmtElapsed(step.elapsed);
          const tokens = step.tokens?.total;
          const isActive = step.status === "in_progress";

          return (
            <div key={step.id ?? step.key ?? i} className="flex items-center gap-3 px-4 py-2.5">
              {/* Color bar */}
              <div className={clsx("h-7 w-1 rounded-full shrink-0", ss.bar, isActive && "animate-pulse")} />

              {/* Step name */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-700 truncate">{step.name}</span>
                  {step.agent && step.agent !== "human" && (
                    <span className="text-[10px] text-slate-400 truncate hidden sm:block">{step.agent}</span>
                  )}
                </div>
                {step.error && (
                  <p className="text-[10px] text-red-500 truncate mt-0.5">{step.error}</p>
                )}
                {step.reason && step.status === "skipped" && (
                  <p className="text-[10px] text-slate-400 truncate mt-0.5">{step.reason}</p>
                )}
              </div>

              {/* Metrics */}
              <div className="flex items-center gap-3 shrink-0">
                {elapsed && (
                  <div className="flex items-center gap-1 text-[10px] text-slate-400">
                    <Clock className="h-3 w-3" />
                    {elapsed}
                  </div>
                )}
                {tokens > 0 && (
                  <div className="text-[10px] text-slate-400 hidden md:block">
                    {(tokens / 1000).toFixed(0)}k tok
                  </div>
                )}
              </div>

              {/* Status badge */}
              <div className={clsx("flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium shrink-0", ss.badge)}>
                <Icon className={clsx("h-2.5 w-2.5", isActive && "animate-pulse")} />
                {ss.label}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Dashboard: project summary from real data ───────────────────────────────

function DashboardView() {
  const { pipeline, pipelineRunning, agents, setView, inputsValid, startPipeline, currentProject, archives, restoreProject } = usePipeline();

  // ── Derive everything from PIPELINE_RUN.json ──────────────────────────────
  const steps    = pipeline?.steps ?? [];
  const status   = pipeline?.status ?? null;           // "completed" | "failed" | "in_progress" | "pending_approval" | etc.
  const runId    = pipeline?.runId ?? null;
  const totalCost = pipeline?.totalCost ?? 0;
  const config   = pipeline?.config ?? {};

  const stepsCompleted  = steps.filter(s => s.status === "completed").length;
  const stepsFailed     = steps.filter(s => s.status === "failed").length;
  const stepsSkipped    = steps.filter(s => s.status === "skipped").length;
  const stepsInProgress = steps.filter(s => s.status === "in_progress").length;
  const stepsPending    = steps.filter(s => s.status === "pending").length;
  const stepsTotal      = steps.length;

  const totalElapsed    = steps.reduce((sum, s) => sum + (s.elapsed ?? 0), 0);
  const totalTokens     = steps.reduce((sum, s) => sum + (s.tokens?.total ?? 0), 0);

  const currentStep = steps.find(s => s.status === "in_progress") ?? null;
  const lastDoneStep = [...steps].reverse().find(s => s.status === "completed") ?? null;

  const hasAnyRun = !!pipeline && stepsTotal > 0;

  // ── Status display ────────────────────────────────────────────────────────
  const statusMap = {
    completed:        { label: "Completed",        color: "emerald", dot: "bg-emerald-500", pulse: false },
    failed:           { label: "Failed",           color: "red",     dot: "bg-red-500",     pulse: false },
    in_progress:      { label: "Running",          color: "blue",    dot: "bg-blue-500",    pulse: true  },
    pending_approval: { label: "Awaiting Approval",color: "amber",   dot: "bg-amber-500",   pulse: true  },
    interrupted:      { label: "Interrupted",      color: "amber",   dot: "bg-amber-400",   pulse: false },
    paused:           { label: "Paused",           color: "amber",   dot: "bg-amber-400",   pulse: false },
  };
  const sm = statusMap[status] ?? { label: status ?? "—", color: "slate", dot: "bg-slate-400", pulse: false };

  const colorMap = {
    emerald: "text-emerald-700 bg-emerald-50 border-emerald-200",
    red:     "text-red-700 bg-red-50 border-red-200",
    blue:    "text-blue-700 bg-blue-50 border-blue-200",
    amber:   "text-amber-700 bg-amber-50 border-amber-200",
    slate:   "text-slate-600 bg-slate-50 border-slate-200",
  };

  // ── Agent count from roster ───────────────────────────────────────────────
  const totalAgents     = agents?.length ?? 0;
  const execAgents      = agents?.filter(a => a.type === "execution").length ?? 0;
  const pipelineAgents  = agents?.filter(a => a.type === "pipeline").length ?? 0;

  // Derive project context
  const displayName = currentProject?.displayName || null;
  const isEmpty = currentProject?.isEmpty ?? true;
  const sourceArchive = currentProject?.sourceArchive || null;
  const recentArchives = archives.slice(0, 5); // Show up to 5 recent projects

  // No run at all yet
  if (!hasAnyRun) {
    return (
      <div className="space-y-4">
        <ExitBanner />
        <InterruptBanner />
        <UserInputPanel />
        <PlanApproval />
        <QuickActions />

        {/* Empty state — project-aware */}
        <div className="card border-dashed p-10 text-center space-y-4">
          <div className="flex justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-blue-50 ring-1 ring-blue-100">
              {isEmpty ? <Sparkles className="h-8 w-8 text-blue-400" /> : <Activity className="h-8 w-8 text-blue-400" />}
            </div>
          </div>
          <div className="space-y-1">
            {displayName && !isEmpty ? (
              <>
                <p className="text-sm font-semibold text-slate-700">{displayName}</p>
                <p className="text-xs text-slate-400 max-w-xs mx-auto">
                  Project is set up. Start the pipeline to begin execution.
                </p>
              </>
            ) : isEmpty ? (
              <>
                <p className="text-sm font-semibold text-slate-700">No project loaded</p>
                <p className="text-xs text-slate-400 max-w-xs mx-auto">
                  Set up a new project or open a saved project to get started.
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold text-slate-700">No pipeline run yet</p>
                <p className="text-xs text-slate-400 max-w-xs mx-auto">
                  Complete your project setup and start the pipeline to see a live summary here.
                </p>
              </>
            )}
          </div>
          {isEmpty ? (
            <button onClick={() => setView("setup")} className="btn-primary gap-2 text-xs mx-auto">
              <Sparkles className="h-3.5 w-3.5" />
              Set up new project
            </button>
          ) : !inputsValid ? (
            <button onClick={() => setView("setup")} className="btn-primary gap-2 text-xs mx-auto">
              <Sparkles className="h-3.5 w-3.5" />
              Complete project setup
            </button>
          ) : (
            <button onClick={() => startPipeline({})} className="btn-success gap-2 text-xs mx-auto">
              <Play className="h-3.5 w-3.5" />
              Start pipeline
            </button>
          )}
        </div>

        {/* Recent saved projects — quick switch */}
        {recentArchives.length > 0 && (
          <div className="card overflow-hidden">
            <div className="px-4 pt-3 pb-2 border-b border-slate-100 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Recent Projects</span>
              <span className="text-[10px] text-slate-400">{archives.length} saved</span>
            </div>
            <div className="divide-y divide-slate-50">
              {recentArchives.map((archive) => {
                const meta = archive.projectMeta || {};
                const name = meta.title || meta.planName || meta.projectTitle || archive.name;
                const isCurrentSource = sourceArchive === archive.name;
                const totalTasks = meta.totalTasks || 0;
                const archivedDate = archive.lastSavedAt || archive.archivedAt;

                return (
                  <button
                    key={archive.name}
                    onClick={() => !isCurrentSource && restoreProject(archive.name)}
                    disabled={pipelineRunning || isCurrentSource}
                    className={clsx(
                      "flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors",
                      isCurrentSource
                        ? "bg-blue-50/40 cursor-default"
                        : "hover:bg-slate-50 cursor-pointer"
                    )}
                  >
                    <Archive className={clsx("h-3.5 w-3.5 shrink-0", isCurrentSource ? "text-blue-400" : "text-slate-400")} />
                    <div className="flex-1 min-w-0">
                      <span className="text-xs font-medium text-slate-700 truncate block">{name}</span>
                      <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
                        {archivedDate && (
                          <span>{new Date(archivedDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                        )}
                        {totalTasks > 0 && <span>{totalTasks} tasks</span>}
                      </div>
                    </div>
                    {isCurrentSource ? (
                      <span className="shrink-0 rounded-full bg-blue-100 px-1.5 py-0.5 text-[9px] font-medium text-blue-600">active</span>
                    ) : (
                      <ArrowRight className="h-3 w-3 text-slate-300 shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Agent roster mini-card */}
        {totalAgents > 0 && (
          <div className="card p-4 flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 ring-1 ring-violet-100">
              <Users className="h-4 w-4 text-violet-500" />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Agent Roster</p>
              <p className="text-sm font-bold text-slate-700">{totalAgents} agents configured</p>
              <p className="text-[11px] text-slate-400">{pipelineAgents} pipeline · {execAgents} execution</p>
            </div>
            <button onClick={() => setView("agents")} className="btn-ghost gap-1 text-xs ml-auto">
              View <ArrowRight className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>
    );
  }

  // ── Full summary when a run exists ────────────────────────────────────────
  return (
    <div className="space-y-4">
      {/* Sticky alerts */}
      <ExitBanner />
      <InterruptBanner />
      <UserInputPanel />
      <PlanApproval />

      {/* Quick actions (idle only) */}
      {!pipelineRunning && <QuickActions />}

      {/* ── Project header row ── */}
      {displayName && (
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FolderOpen className="h-4 w-4 text-slate-400 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-700 truncate">{displayName}</h2>
          </div>
          {sourceArchive && (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500 shrink-0">
              <FolderInput className="h-2.5 w-2.5" />
              saved
            </span>
          )}
        </div>
      )}

      {/* ── Top stat row ── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">

        {/* Pipeline status */}
        <div className="card p-4 flex items-start gap-3">
          <div className={clsx("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ring-1",
            sm.color === "emerald" ? "bg-emerald-50 ring-emerald-100" :
            sm.color === "red"     ? "bg-red-50 ring-red-100"         :
            sm.color === "blue"    ? "bg-blue-50 ring-blue-100"       :
            sm.color === "amber"   ? "bg-amber-50 ring-amber-100"     :
                                     "bg-slate-50 ring-slate-100"
          )}>
            <Circle className={clsx("h-4 w-4", sm.pulse && "animate-pulse",
              sm.color === "emerald" ? "text-emerald-500" :
              sm.color === "red"     ? "text-red-500"     :
              sm.color === "blue"    ? "text-blue-500"    :
              sm.color === "amber"   ? "text-amber-500"   :
                                       "text-slate-400"
            )} />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Status</p>
            <p className={clsx("text-base font-bold leading-tight mt-0.5",
              sm.color === "emerald" ? "text-emerald-700" :
              sm.color === "red"     ? "text-red-700"     :
              sm.color === "blue"    ? "text-blue-700"    :
              sm.color === "amber"   ? "text-amber-700"   :
                                       "text-slate-600"
            )}>{sm.label}</p>
            {config.model && (
              <p className="text-[10px] text-slate-400 truncate mt-0.5">{config.model.split("/").pop()}</p>
            )}
          </div>
        </div>

        {/* Steps */}
        <div className="card p-4 flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 ring-1 ring-emerald-100">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Steps</p>
            <p className="text-xl font-bold text-emerald-700 leading-tight mt-0.5">
              {stepsCompleted}<span className="text-sm font-medium text-slate-400">/{stepsTotal}</span>
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {stepsFailed > 0 ? `${stepsFailed} failed` : stepsSkipped > 0 ? `${stepsSkipped} skipped` : "done"}
            </p>
          </div>
        </div>

        {/* Total cost */}
        <div className="card p-4 flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 ring-1 ring-violet-100">
            <DollarSign className="h-4 w-4 text-violet-500" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Total Cost</p>
            <p className="text-xl font-bold text-violet-700 leading-tight mt-0.5 font-mono">{fmtCost(totalCost)}</p>
            {totalTokens > 0 && (
              <p className="text-[11px] text-slate-400 mt-0.5">{(totalTokens / 1000).toFixed(0)}k tokens</p>
            )}
          </div>
        </div>

        {/* Total elapsed */}
        <div className="card p-4 flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-50 ring-1 ring-sky-100">
            <Clock className="h-4 w-4 text-sky-500" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Run Time</p>
            <p className="text-xl font-bold text-sky-700 leading-tight mt-0.5">
              {fmtElapsed(totalElapsed) ?? "—"}
            </p>
            {lastDoneStep && (
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                Last: {lastDoneStep.name}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* ── Two-column: stages + right panel ── */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">

        {/* Left — pipeline steps (wider) */}
        <div className="lg:col-span-3">
          <PipelineSteps steps={steps} />
        </div>

        {/* Right — agent count + pipeline controls ── */}
        <div className="lg:col-span-2 space-y-4">

          {/* Agent roster mini */}
          {totalAgents > 0 && (
            <div className="card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Agents</span>
                <button onClick={() => setView("agents")} className="btn-ghost text-[10px] gap-1 py-0.5 px-2">
                  View all <ArrowRight className="h-2.5 w-2.5" />
                </button>
              </div>
              <div className="flex gap-3">
                <div className="flex-1 rounded-lg bg-slate-50 p-3 text-center border border-slate-100">
                  <p className="text-xl font-bold text-slate-700">{totalAgents}</p>
                  <p className="text-[10px] text-slate-400 uppercase tracking-wide">Total</p>
                </div>
                <div className="flex-1 rounded-lg bg-violet-50 p-3 text-center border border-violet-100">
                  <p className="text-xl font-bold text-violet-700">{pipelineAgents}</p>
                  <p className="text-[10px] text-violet-400 uppercase tracking-wide">Pipeline</p>
                </div>
                <div className="flex-1 rounded-lg bg-blue-50 p-3 text-center border border-blue-100">
                  <p className="text-xl font-bold text-blue-700">{execAgents}</p>
                  <p className="text-[10px] text-blue-400 uppercase tracking-wide">Exec</p>
                </div>
              </div>
              {/* Currently active agent */}
              {currentStep && (
                <div className="rounded-lg border border-blue-100 bg-blue-50/60 px-3 py-2 flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse shrink-0" />
                  <div className="min-w-0">
                    <p className="text-[10px] text-blue-500 font-medium truncate">{currentStep.agent}</p>
                    <p className="text-[10px] text-blue-400 truncate">{currentStep.name}</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Pipeline controls */}
          <PipelineControls />
        </div>
      </div>

      {/* ── Live activity feed ── */}
      <LiveActivity />
    </div>
  );
}


// ─── Setup: New project onboarding ──────────────────────────────────────────

function SetupView() {
  return <ProjectSetup />;
}

// ─── Pipeline: Full-width layout with controls in the header ─────────────────

function PipelineView() {
  return (
    <div className="space-y-4">
      {/* ── Alerts zone: only renders when there's something to show ── */}
      <ExitBanner />
      <InterruptBanner />
      <PlanApproval />
      <UserInputPanel />

      {/* ── Full-width pipeline stages + execution detail ── */}
      <StageProgress />
      <PipelineExecutionDetail />
    </div>
  );
}

// ─── Kanban: Task board (full-page) ─────────────────────────────────────────

function KanbanView() {
  return <KanbanBoard />;
}

// ─── Cron Execution Log Panel ────────────────────────────────────────────────
// Shows live AI session messages grouped by pipeline step with clean formatting.

function CronExecLogPanel({ entries, active, onClear }) {
  const containerRef = useRef(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [expanded, setExpanded] = useState(true);

  // Auto-scroll when new entries arrive
  useEffect(() => {
    if (autoScroll && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [entries, autoScroll]);

  const handleScroll = () => {
    if (!containerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    setAutoScroll(scrollHeight - scrollTop - clientHeight < 40);
  };

  // Group entries into steps based on system "Starting:" / "Completed:" markers
  const steps = useMemo(() => {
    const result = [];
    let currentStep = null;
    for (const entry of entries) {
      if (entry.kind === "system" && entry.content?.startsWith("Starting:")) {
        currentStep = {
          title: entry.content.replace("Starting: ", ""),
          startTime: entry.timestamp,
          endTime: null,
          status: "running",
          entries: [],
        };
        result.push(currentStep);
      } else if (entry.kind === "system" && (entry.content?.startsWith("Completed:") || entry.content?.startsWith("Failed:"))) {
        if (currentStep) {
          currentStep.endTime = entry.timestamp;
          currentStep.status = entry.content.startsWith("Completed:") ? "completed" : "failed";
          // Extract duration if present
          const durMatch = entry.content.match(/\((\d+)s\)/);
          if (durMatch) currentStep.duration = parseInt(durMatch[1]);
          const errMatch = entry.content.match(/— (.+)$/);
          if (errMatch) currentStep.error = errMatch[1];
        }
        currentStep = null;
      } else if (currentStep) {
        currentStep.entries.push(entry);
      } else {
        // Orphan entry (before any step or between steps)
        if (!result.length || result[result.length - 1].title !== "__orphan__") {
          result.push({ title: "__orphan__", entries: [entry], status: "none" });
        } else {
          result[result.length - 1].entries.push(entry);
        }
      }
    }
    return result;
  }, [entries]);

  if (!expanded) {
    return (
      <div className="card overflow-hidden mt-4">
        <button
          onClick={() => setExpanded(true)}
          className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-slate-50 transition-colors"
        >
          <div className="flex items-center gap-2">
            <Terminal className={clsx("h-3.5 w-3.5", active ? "text-blue-500 animate-pulse" : "text-slate-400")} />
            <span className="text-xs font-semibold text-slate-600">AI Execution Log</span>
            {active && (
              <span className="flex items-center gap-1 text-[10px] font-medium text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded-full">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-blue-600" />
                </span>
                LIVE
              </span>
            )}
          </div>
          <span className="text-[10px] text-slate-400">{steps.length} steps · click to expand</span>
        </button>
      </div>
    );
  }

  return (
    <div className="card overflow-hidden mt-4">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <Terminal className={clsx("h-3.5 w-3.5", active ? "text-blue-500 animate-pulse" : "text-slate-400")} />
          <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">AI Execution Log</span>
          {active && (
            <span className="flex items-center gap-1 text-[10px] font-medium text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded-full">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-blue-600" />
              </span>
              LIVE
            </span>
          )}
          <span className="text-[10px] text-slate-400">{steps.length} steps · {entries.length} entries</span>
        </div>
        <div className="flex items-center gap-1">
          {!active && entries.length > 0 && (
            <button
              onClick={onClear}
              className="btn-ghost text-[10px] gap-1 py-0.5 px-2 text-slate-400 hover:text-red-500"
              title="Clear log"
            >
              <Trash2 className="h-2.5 w-2.5" />
            </button>
          )}
          <button
            onClick={() => {
              if (containerRef.current) {
                containerRef.current.scrollTop = containerRef.current.scrollHeight;
                setAutoScroll(true);
              }
            }}
            className="btn-ghost text-[10px] gap-1 py-0.5 px-2 text-slate-400 hover:text-blue-500"
            title="Scroll to bottom"
          >
            <ArrowDown className="h-2.5 w-2.5" />
          </button>
          <button
            onClick={() => setExpanded(false)}
            className="btn-ghost text-[10px] gap-1 py-0.5 px-2 text-slate-400 hover:text-slate-600"
            title="Collapse"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </div>
      </div>

      {/* Log content */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="bg-slate-900 p-3 font-mono text-[11px] leading-relaxed overflow-auto"
        style={{ maxHeight: "500px", minHeight: "120px" }}
      >
        {entries.length === 0 && active ? (
          <div className="flex items-center justify-center text-slate-500 py-6">
            <div className="text-center space-y-1">
              <Loader2 className="h-5 w-5 mx-auto text-blue-400 animate-spin" />
              <p className="text-slate-400 text-xs">Waiting for AI session messages…</p>
            </div>
          </div>
        ) : (
          steps.map((step, si) => (
            <CronExecLogStep key={si} step={step} defaultOpen={si === steps.length - 1 || step.status === "running"} />
          ))
        )}
      </div>
    </div>
  );
}

// ─── Step group: collapsible section per pipeline step ────────────────────────

function CronExecLogStep({ step, defaultOpen }) {
  const [open, setOpen] = useState(defaultOpen);

  // Auto-open when step is running
  useEffect(() => {
    if (step.status === "running") setOpen(true);
  }, [step.status]);

  if (step.title === "__orphan__") {
    return step.entries.map((entry, i) => <CronExecLogEntry key={i} entry={entry} />);
  }

  const statusIcon = step.status === "completed" ? "✓" : step.status === "failed" ? "✗" : "▸";
  const statusColor = step.status === "completed"
    ? "text-emerald-400"
    : step.status === "failed"
      ? "text-red-400"
      : "text-blue-400";

  const toolCount = step.entries.filter(e => e.kind === "tool").length;
  const timeStr = step.startTime ? new Date(step.startTime).toLocaleTimeString() : "";

  return (
    <div className="mb-2">
      {/* Step header */}
      <button
        onClick={() => setOpen(!open)}
        className={clsx(
          "w-full flex items-center gap-2 py-1.5 px-2 rounded transition-colors",
          "hover:bg-slate-800/50",
          statusColor
        )}
      >
        <span className="shrink-0 text-slate-600 select-none w-14 text-[10px] text-right">{timeStr}</span>
        <span className="font-bold text-sm">{statusIcon}</span>
        <span className="font-semibold text-[12px] flex-1 text-left">{step.title}</span>
        <span className="text-slate-600 text-[10px] shrink-0">
          {toolCount > 0 && `${toolCount} tools`}
          {step.duration != null && ` · ${step.duration}s`}
        </span>
        {step.status === "running" && (
          <Loader2 className="h-3 w-3 animate-spin text-blue-400 shrink-0" />
        )}
        <ChevronDown className={clsx("h-3 w-3 shrink-0 transition-transform text-slate-600", open && "rotate-180")} />
      </button>

      {/* Step error */}
      {step.status === "failed" && step.error && (
        <div className="ml-20 text-red-400 text-[10px] mt-0.5 px-2">{step.error}</div>
      )}

      {/* Step entries */}
      {open && (
        <div className="ml-4 border-l border-slate-800 pl-2 mt-1 space-y-0.5">
          {step.entries.map((entry, i) => (
            <CronExecLogEntry key={i} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Individual log entry ────────────────────────────────────────────────────

function CronExecLogEntry({ entry }) {
  if (entry.kind === "system") {
    return (
      <div className="flex items-center gap-2 py-0.5 text-blue-400">
        <span className="shrink-0 text-slate-600 select-none w-14 text-[10px] text-right">
          {entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : ""}
        </span>
        <span className="shrink-0 h-1.5 w-1.5 rounded-full bg-blue-400" />
        <span className="text-[11px]">{entry.content}</span>
      </div>
    );
  }

  if (entry.kind === "text") {
    return (
      <div className="flex items-start gap-2 py-0.5 text-slate-500">
        <span className="shrink-0 text-slate-700 select-none w-14 text-[10px] text-right">
          {entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : ""}
        </span>
        <span className="shrink-0 mt-1 h-1 w-1 rounded-full bg-slate-700" />
        <span className="text-[10px] italic leading-snug">{entry.content}</span>
      </div>
    );
  }

  if (entry.kind === "tool") {
    const stateColors = {
      call: "text-amber-400",
      result: "text-emerald-400",
      partial: "text-amber-300",
    };
    const stateLabel = entry.state === "result" ? "✓" : entry.state === "call" ? "⏳" : "…";
    const [showOutput, setShowOutput] = useState(false);
    const hasResult = entry.result && entry.result.length > 0;
    return (
      <div className="py-0.5">
        <div className={clsx("flex items-center gap-2", stateColors[entry.state] || "text-amber-400")}>
          <span className="shrink-0 text-slate-700 select-none w-14 text-[10px] text-right">
            {entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : ""}
          </span>
          <span className="text-[11px] shrink-0">{stateLabel}</span>
          <span className="font-semibold text-[11px] shrink-0">{entry.toolName}</span>
          {entry.detail && (
            <span className="text-slate-500 text-[10px] truncate max-w-[400px]" title={entry.detail}>
              {entry.detail}
            </span>
          )}
          {hasResult && (
            <button
              onClick={() => setShowOutput(!showOutput)}
              className="text-slate-600 hover:text-slate-400 text-[9px] shrink-0 ml-auto px-1 rounded border border-slate-700 hover:border-slate-600"
            >
              {showOutput ? "hide" : "output"}
            </button>
          )}
        </div>
        {hasResult && (entry.state === "result" || showOutput) && (
          <div className="ml-[calc(3.5rem+1.75rem)] text-slate-600 text-[10px] mt-0.5 whitespace-pre-wrap break-all max-h-32 overflow-auto border-l-2 border-slate-700/50 pl-2">
            {entry.result}
          </div>
        )}
      </div>
    );
  }

  // Fallback
  return (
    <div className="flex items-start gap-2 py-0.5 text-slate-600">
      <span className="shrink-0 text-slate-700 select-none w-14 text-[10px] text-right">
        {entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : ""}
      </span>
      <span className="text-[10px]">{JSON.stringify(entry)}</span>
    </div>
  );
}

// ─── Cron Dashboard: overview for cron-mode projects ─────────────────────────

function CronDashboardView() {
  const {
    cronRunning,
    cronPaused,
    cronState,
    cronDefinition,
    cronHistory,
    currentProject,
    startCronPipeline,
    stopCronPipeline,
    pauseCronPipeline,
    resumeCronPipeline,
    forceRunCronPipeline,
    fetchCronHistory,
    fetchCronStatus,
    setView,
    pipelineExit,
    cronExecLog,
    cronExecActive,
    clearCronExecLog,
    updateCronSchedule,
  } = usePipeline();

  const displayName = currentProject?.displayName || "Cron Project";
  const isEmpty = currentProject?.isEmpty ?? true;
  const stepsTotal = cronDefinition?.steps?.length || 0;
  const schedule = cronDefinition?.schedule ? humanSchedule(cronDefinition.schedule) : "—";
  const maxRuns = cronDefinition?.schedule?.max_runs || null;
  const totalRuns = cronState?.totalRuns || 0;
  const lastRunAt = cronState?.lastRunAt || null;
  const nextRunAt = cronState?.nextRunAt || null;
  // Derive currentRun — handle both data shapes:
  // 1. REFRESH path: cronState = { ..., currentRun: { steps, status, ... } }
  // 2. SET_CRON_STATE path: cronState IS the run state directly (has steps array, status field)
  const currentRun = cronState?.currentRun
    || (cronState?.status === "in_progress" && cronState?.steps ? cronState : null);

  // Compute run stats from history
  const historyRuns = cronHistory || [];
  const successRuns = historyRuns.filter(r => r.status === "completed").length;
  const failedRuns = historyRuns.filter(r => r.status === "failed").length;

  const [actionPending, setActionPending] = useState(null);
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [scheduleSelection, setScheduleSelection] = useState("");
  const [customCronInput, setCustomCronInput] = useState("");
  const [scheduleSaving, setScheduleSaving] = useState(false);

  const SCHEDULE_PRESETS = [
    { value: "*/30 * * * *",  label: "Every 30 min" },
    { value: "0 * * * *",     label: "Every hour" },
    { value: "0 */3 * * *",   label: "Every 3 hours" },
    { value: "0 */6 * * *",   label: "Every 6 hours" },
    { value: "0 */12 * * *",  label: "Every 12 hours" },
    { value: "0 0 * * *",     label: "Daily (midnight)" },
    { value: "0 9 * * *",     label: "Daily (9 AM)" },
    { value: "0 0 * * 1",     label: "Weekly (Mon)" },
  ];

  const openScheduleEditor = () => {
    const currentCron = cronDefinition?.schedule?.cron || "";
    const isPreset = SCHEDULE_PRESETS.some(p => p.value === currentCron);
    setScheduleSelection(isPreset ? currentCron : currentCron ? "custom" : "0 */6 * * *");
    setCustomCronInput(isPreset ? "" : currentCron);
    setEditingSchedule(true);
  };

  const saveSchedule = async () => {
    const cron = scheduleSelection === "custom" ? customCronInput.trim() : scheduleSelection;
    if (!cron) return;
    setScheduleSaving(true);
    try {
      const result = await updateCronSchedule({ cron });
      if (result.success) setEditingSchedule(false);
    } finally {
      setScheduleSaving(false);
    }
  };

  // Tick every second while a step is in_progress so elapsed time updates live
  const [, setTick] = useState(0);
  const hasActiveStep = currentRun?.steps?.some(s => s.status === "in_progress");
  useEffect(() => {
    if (!hasActiveStep) return;
    const id = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [hasActiveStep]);

  const handleAction = async (action, fn) => {
    setActionPending(action);
    try {
      await fn();
    } finally {
      setTimeout(() => setActionPending(null), 500);
    }
  };

  // Load history on mount
  useEffect(() => {
    fetchCronHistory();
    fetchCronStatus();
  }, []);

  // Empty state — no cron definition yet
  if (!cronDefinition && isEmpty) {
    return (
      <div className="space-y-4">
        <ExitBanner />
        <div className="card border-dashed p-10 text-center space-y-4">
          <div className="flex justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-violet-50 ring-1 ring-violet-100">
              <Timer className="h-8 w-8 text-violet-400" />
            </div>
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-700">No cron pipeline configured</p>
            <p className="text-xs text-slate-400 max-w-xs mx-auto">
              Set up a scheduled pipeline to see live status and run history here.
            </p>
          </div>
          <button onClick={() => setView("setup")} className="btn-primary gap-2 text-xs mx-auto">
            <Sparkles className="h-3.5 w-3.5" />
            Set up cron pipeline
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <ExitBanner />

      {/* Project header */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <FolderOpen className="h-4 w-4 text-slate-400 shrink-0" />
          <h2 className="text-sm font-semibold text-slate-700 truncate">{displayName}</h2>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-medium text-violet-600 shrink-0">
          <Timer className="h-2.5 w-2.5" />
          cron
        </span>
      </div>

      {/* Top stat row */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {/* Status */}
        <div className="card p-4 flex items-start gap-3">
          <div className={clsx(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ring-1",
            cronRunning && !cronPaused ? "bg-emerald-50 ring-emerald-100" :
            cronPaused ? "bg-amber-50 ring-amber-100" :
            "bg-slate-50 ring-slate-100"
          )}>
            <Circle className={clsx(
              "h-4 w-4",
              cronRunning && !cronPaused ? "text-emerald-500 animate-pulse" :
              cronPaused ? "text-amber-500" :
              "text-slate-400"
            )} />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Scheduler</p>
            <p className={clsx(
              "text-base font-bold leading-tight mt-0.5",
              cronRunning && !cronPaused ? "text-emerald-700" :
              cronPaused ? "text-amber-700" :
              "text-slate-600"
            )}>
              {cronRunning ? (cronPaused ? "Paused" : "Running") : "Stopped"}
            </p>
            <p className="text-[10px] text-slate-400 truncate mt-0.5 font-mono">{schedule}</p>
          </div>
        </div>

        {/* Steps */}
        <div className="card p-4 flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 ring-1 ring-violet-100">
            <Hash className="h-4 w-4 text-violet-500" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Steps</p>
            <p className="text-xl font-bold text-violet-700 leading-tight mt-0.5">{stepsTotal}</p>
            <p className="text-[11px] text-slate-400 mt-0.5">per run</p>
          </div>
        </div>

        {/* Total runs */}
        <div className="card p-4 flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 ring-1 ring-blue-100">
            <Repeat className="h-4 w-4 text-blue-500" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Runs</p>
            <p className="text-xl font-bold text-blue-700 leading-tight mt-0.5">
              {totalRuns}
              {maxRuns && <span className="text-sm font-medium text-slate-400">/{maxRuns}</span>}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {successRuns > 0 && `${successRuns} ok`}
              {failedRuns > 0 && `${successRuns > 0 ? " · " : ""}${failedRuns} failed`}
              {successRuns === 0 && failedRuns === 0 && "none yet"}
            </p>
          </div>
        </div>

        {/* Last / Next run */}
        <div className="card p-4 flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-50 ring-1 ring-sky-100">
            <Clock className="h-4 w-4 text-sky-500" />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Timing</p>
            {lastRunAt ? (
              <p className="text-[11px] text-slate-600 mt-1">
                Last: {new Date(lastRunAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
              </p>
            ) : (
              <p className="text-[11px] text-slate-400 mt-1">No runs yet</p>
            )}
            {nextRunAt && cronRunning && !cronPaused && (
              <p className="text-[11px] text-blue-500 mt-0.5">
                Next: {new Date(nextRunAt).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" })}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Two-column: pipeline def + controls */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        {/* Left — pipeline steps */}
        <div className="lg:col-span-3">
          {cronDefinition?.steps?.length > 0 && (
            <div className="card overflow-hidden">
              <div className="px-4 pt-3 pb-2 border-b border-slate-100 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Pipeline Steps</span>
                <span className="text-[10px] text-slate-400">{stepsTotal} steps</span>
              </div>
              <div className="divide-y divide-slate-50">
                {cronDefinition.steps.map((step, i) => {
                  // Check if current run has status for this step
                  const runStep = currentRun?.steps?.find(s => s.id === step.id);
                  let status = runStep?.status || "pending";

                  // Derive "waiting" status: if a step is pending and has unmet dependencies, it's waiting
                  if (status === "pending" && currentRun && step.depends_on?.length > 0) {
                    const allDepsDone = step.depends_on.every(depId => {
                      const depRunStep = currentRun.steps?.find(s => s.id === depId);
                      return depRunStep?.status === "completed";
                    });
                    if (!allDepsDone) status = "waiting";
                  }

                  const ss = stepStyle(status);
                  const StepIcon = ss.icon;
                  const isActive = status === "in_progress";
                  const isWaiting = status === "waiting";

                  // Resolve dependency names for the tooltip / subtitle
                  const depNames = (step.depends_on || []).map(depId => {
                    const depStep = cronDefinition.steps.find(s => s.id === depId);
                    return depStep?.name || depId;
                  });

                   // Elapsed time calculation
                  const elapsed = (() => {
                    if (!runStep?.started_at) return null;
                    const start = new Date(runStep.started_at).getTime();
                    const end = runStep.completed_at ? new Date(runStep.completed_at).getTime() : Date.now();
                    const secs = Math.floor((end - start) / 1000);
                    if (secs < 60) return `${secs}s`;
                    const mins = Math.floor(secs / 60);
                    const remSecs = secs % 60;
                    return `${mins}m ${remSecs}s`;
                  })();

                  return (
                    <div key={step.id ?? step.key ?? i} className="flex items-center gap-3 px-4 py-2.5">
                      <div className={clsx("h-7 w-1 rounded-full shrink-0", ss.bar, (isActive || isWaiting) && "animate-pulse")} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-slate-700 truncate">{step.name}</span>
                          {step.agent && (
                            <span className="text-[10px] text-slate-400 truncate hidden sm:block">{step.agent}</span>
                          )}
                        </div>
                        {isWaiting && depNames.length > 0 ? (
                          <p className="text-[10px] text-amber-500 truncate mt-0.5">
                            Waiting on: {depNames.join(", ")}
                          </p>
                        ) : step.description ? (
                          <p className="text-[10px] text-slate-400 truncate mt-0.5">{step.description}</p>
                        ) : null}
                        {runStep?.error && (
                          <p className="text-[10px] text-red-500 truncate mt-0.5">{runStep.error}</p>
                        )}
                      </div>
                      {elapsed && (
                        <span className="text-[10px] text-slate-400 tabular-nums shrink-0">{elapsed}</span>
                      )}
                      <div className={clsx("flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium shrink-0", ss.badge)}>
                        <StepIcon className={clsx("h-2.5 w-2.5", (isActive || isWaiting) && "animate-pulse")} />
                        {ss.label}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live AI Execution Log (visible during active runs) */}
          {(cronExecLog?.length > 0 || cronExecActive) && (
            <CronExecLogPanel
              entries={cronExecLog || []}
              active={cronExecActive}
              onClear={clearCronExecLog}
            />
          )}

          {/* Recent runs */}
          {historyRuns.length > 0 && (
            <div className="card overflow-hidden mt-4">
              <div className="px-4 pt-3 pb-2 border-b border-slate-100 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Recent Runs</span>
                <button onClick={() => setView("cronruns")} className="btn-ghost text-[10px] gap-1 py-0.5 px-2">
                  View all <ArrowRight className="h-2.5 w-2.5" />
                </button>
              </div>
              <div className="divide-y divide-slate-50">
                {historyRuns.slice(-5).reverse().map((run, i) => {
                  const elapsed = (run.started_at && run.completed_at)
                    ? (new Date(run.completed_at) - new Date(run.started_at)) / 1000
                    : null;
                  return (
                    <div key={run.run_id || i} className="flex items-center gap-3 px-4 py-2.5">
                      <div className={clsx(
                        "h-7 w-1 rounded-full shrink-0",
                        run.status === "completed" ? "bg-emerald-500" :
                        run.status === "failed" ? "bg-red-500" :
                        run.status === "in_progress" ? "bg-blue-500" :
                        "bg-slate-300"
                      )} />
                      <div className="flex-1 min-w-0">
                        <span className="text-xs font-medium text-slate-700">
                          Run #{run.run_index || i + 1}
                        </span>
                        {run.started_at && (
                          <p className="text-[10px] text-slate-400 mt-0.5">
                            {new Date(run.started_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {elapsed != null && elapsed > 0 && (
                          <span className="text-[10px] text-slate-400">{fmtElapsed(elapsed)}</span>
                        )}
                        <span className={clsx(
                          "rounded-full px-2 py-0.5 text-[10px] font-medium",
                          run.status === "completed" ? "bg-emerald-50 text-emerald-700" :
                          run.status === "failed" ? "bg-red-50 text-red-700" :
                          run.status === "in_progress" ? "bg-blue-50 text-blue-700" :
                          "bg-slate-50 text-slate-500"
                        )}>
                          {run.status}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right — controls */}
        <div className="lg:col-span-2 space-y-4">
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
              <h3 className="text-sm font-semibold text-slate-800">Cron Controls</h3>
              <span className={clsx(
                "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                cronRunning && !cronPaused ? "bg-emerald-100 text-emerald-700" :
                cronPaused ? "bg-amber-100 text-amber-700" :
                "bg-slate-100 text-slate-500"
              )}>
                {cronRunning ? (cronPaused ? "Paused" : "Running") : "Stopped"}
              </span>
            </div>
            <div className="p-4 space-y-3">
              {!cronRunning ? (
                /* ── Scheduler stopped ── */
                <div className="space-y-2">
                  <button
                    onClick={() => handleAction("start", startCronPipeline)}
                    disabled={!!actionPending}
                    className="btn-success w-full"
                  >
                    {actionPending === "start" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                    Start Scheduler
                  </button>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleAction("force-run", forceRunCronPipeline)}
                      disabled={!!actionPending}
                      className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg border border-violet-200 bg-violet-50 px-4 py-2 text-sm font-medium text-violet-700 hover:bg-violet-100 transition-colors disabled:opacity-50"
                      title="Run the pipeline once immediately without starting the schedule"
                    >
                      {actionPending === "force-run" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
                      Run Now
                    </button>
                    {actionPending === "force-run" && (
                      <button
                        onClick={() => handleAction("stop", stopCronPipeline)}
                        className="btn-danger px-3"
                        title="Cancel the run"
                      >
                        <Square className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                /* ── Scheduler running ── */
                <div className="space-y-2">
                  <div className="flex gap-2">
                    {!cronPaused ? (
                      <button
                        onClick={() => handleAction("pause", pauseCronPipeline)}
                        disabled={!!actionPending}
                        className="btn-warning flex-1"
                        title="Pauses scheduling — the current step will finish, but no new runs will start"
                      >
                        {actionPending === "pause" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pause className="h-4 w-4" />}
                        Pause
                      </button>
                    ) : (
                      <button
                        onClick={() => handleAction("resume", resumeCronPipeline)}
                        disabled={!!actionPending}
                        className="btn-primary flex-1"
                      >
                        {actionPending === "resume" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                        Resume
                      </button>
                    )}
                    <button
                      onClick={() => handleAction("stop", stopCronPipeline)}
                      disabled={!!actionPending}
                      className="btn-danger flex-1"
                    >
                      {actionPending === "stop" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />}
                      Stop
                    </button>
                  </div>
                  {/* Force Run Now — skip the schedule wait */}
                  <button
                    onClick={() => handleAction("force-run", forceRunCronPipeline)}
                    disabled={!!actionPending || !!currentRun}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-100 transition-colors disabled:opacity-50"
                    title={currentRun ? "Wait for the current run to finish" : "Skip the schedule wait and run immediately"}
                  >
                    {actionPending === "force-run" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                    {currentRun ? "Run in progress…" : "Run Now"}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Pipeline info card */}
          {cronDefinition && (
            <div className="card p-4 space-y-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Pipeline Info</p>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500">Name</span>
                  <span className="text-slate-700 font-medium truncate ml-2">{cronDefinition.name || "—"}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500">Schedule</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-700 font-mono">{schedule}</span>
                    <button
                      onClick={openScheduleEditor}
                      className="p-0.5 rounded hover:bg-slate-100 text-slate-400 hover:text-violet-600 transition-colors"
                      title="Change schedule"
                    >
                      <FileEdit className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Inline schedule editor */}
                {editingSchedule && (
                  <div className="rounded-lg border border-violet-200 bg-violet-50/50 p-3 space-y-2 mt-1">
                    <div className="grid grid-cols-2 gap-1.5">
                      {SCHEDULE_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => setScheduleSelection(p.value)}
                          className={clsx(
                            "rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors text-left",
                            scheduleSelection === p.value
                              ? "border-violet-400 bg-violet-100 text-violet-700"
                              : "border-slate-200 bg-white text-slate-600 hover:border-violet-300"
                          )}
                        >
                          {p.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setScheduleSelection("custom")}
                        className={clsx(
                          "rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors text-left col-span-2",
                          scheduleSelection === "custom"
                            ? "border-violet-400 bg-violet-100 text-violet-700"
                            : "border-slate-200 bg-white text-slate-600 hover:border-violet-300"
                        )}
                      >
                        Custom cron expression
                      </button>
                    </div>
                    {scheduleSelection === "custom" && (
                      <input
                        type="text"
                        value={customCronInput}
                        onChange={(e) => setCustomCronInput(e.target.value)}
                        placeholder="e.g. */15 * * * *"
                        className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-700 font-mono placeholder:text-slate-300 focus:border-violet-300 focus:outline-none focus:ring-1 focus:ring-violet-100"
                      />
                    )}
                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        onClick={() => setEditingSchedule(false)}
                        className="rounded-md px-2.5 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100 transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={saveSchedule}
                        disabled={scheduleSaving || (scheduleSelection === "custom" && !customCronInput.trim())}
                        className="rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-700 transition-colors disabled:opacity-50"
                      >
                        {scheduleSaving ? "Saving…" : "Update Schedule"}
                      </button>
                    </div>
                  </div>
                )}

                {maxRuns && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Max Runs</span>
                    <span className="text-slate-700">{maxRuns}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-500">Steps</span>
                  <span className="text-slate-700">{stepsTotal}</span>
                </div>
              </div>
            </div>
          )}


          <PipelineControls />
        </div>
      </div>
    </div>
  );
}

// ─── File Tree & Deliverables ────────────────────────────────────────────────

function FileTreeNode({ node, depth = 0, selectedPath, onSelect }) {
  const [expanded, setExpanded] = useState(depth < 2);
  const isDir = node.type === "directory";
  const isSelected = selectedPath === node.path;

  if (isDir) {
    const fileCount = node.children?.filter(c => c.type === "file").length || 0;
    const dirCount = node.children?.filter(c => c.type === "directory").length || 0;
    return (
      <div>
        <button
          onClick={() => setExpanded(!expanded)}
          className={clsx(
            "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm transition-colors hover:bg-slate-100",
            isSelected && "bg-blue-50"
          )}
          style={{ paddingLeft: `${depth * 16 + 8}px` }}
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          {expanded ? (
            <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
          ) : (
            <Folder className="h-4 w-4 shrink-0 text-amber-400" />
          )}
          <span className="font-medium text-slate-700 truncate">{node.name}</span>
          <span className="ml-auto text-[10px] text-slate-400 shrink-0">
            {fileCount > 0 && `${fileCount} file${fileCount !== 1 ? "s" : ""}`}
            {fileCount > 0 && dirCount > 0 && ", "}
            {dirCount > 0 && `${dirCount} dir${dirCount !== 1 ? "s" : ""}`}
          </span>
        </button>
        {expanded && node.children?.map((child) => (
          <FileTreeNode
            key={child.path}
            node={child}
            depth={depth + 1}
            selectedPath={selectedPath}
            onSelect={onSelect}
          />
        ))}
      </div>
    );
  }

  return (
    <button
      onClick={() => onSelect(node)}
      className={clsx(
        "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm transition-colors",
        isSelected
          ? "bg-blue-50 text-blue-700 font-medium"
          : "text-slate-600 hover:bg-slate-50 hover:text-slate-800"
      )}
      style={{ paddingLeft: `${depth * 16 + 8 + 18}px` }}
    >
      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      <span className="truncate">{node.name}</span>
      {node.size != null && (
        <span className="ml-auto text-[10px] text-slate-400 shrink-0">
          {node.size < 1024 ? `${node.size}B` : `${(node.size / 1024).toFixed(1)}KB`}
        </span>
      )}
    </button>
  );
}

function DeliverablesView() {
  const [tree, setTree] = useState([]);
  const [totalFiles, setTotalFiles] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selectedFile, setSelectedFile] = useState(null);
  const [fileContent, setFileContent] = useState(null);
  const [loadingContent, setLoadingContent] = useState(false);
  const [error, setError] = useState(null);
  const contentRef = useRef(null);

  useEffect(() => {
    setLoading(true);
    api.deliverables()
      .then((data) => {
        setTree(data.tree || []);
        setTotalFiles(data.totalFiles || 0);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const handleSelectFile = async (node) => {
    if (node.type !== "file") return;
    setSelectedFile(node);
    setFileContent(null);
    if (contentRef.current) contentRef.current.scrollTop = 0;
    if (isBinaryFile(node.ext)) {
      setLoadingContent(false);
      return;
    }
    setLoadingContent(true);
    try {
      const data = await api.readFile(node.path);
      setFileContent(data.content);
    } catch (err) {
      setFileContent(`Error loading file: ${err.message}`);
    } finally {
      setLoadingContent(false);
    }
  };

  const handleRefresh = () => {
    setLoading(true);
    setSelectedFile(null);
    setFileContent(null);
    api.deliverables()
      .then((data) => {
        setTree(data.tree || []);
        setTotalFiles(data.totalFiles || 0);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  };

  if (error) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-800 flex items-center gap-2">
          <FolderOpen className="h-5 w-5 text-violet-500" />
          Deliverables
        </h2>
        <div className="card border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-slate-800 flex items-center gap-2">
          <FolderOpen className="h-5 w-5 text-violet-500" />
          Deliverables
          {!loading && (
            <span className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-medium text-violet-700">
              {totalFiles} file{totalFiles !== 1 ? "s" : ""}
            </span>
          )}
        </h2>
        <button onClick={handleRefresh} disabled={loading} className="btn-ghost text-xs gap-1">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Repeat className="h-3.5 w-3.5" />}
          Refresh
        </button>
      </div>

      {loading ? (
        <div className="card p-8 flex items-center justify-center gap-2 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading deliverables…
        </div>
      ) : totalFiles === 0 ? (
        <div className="card border-dashed p-8 text-center space-y-2">
          <FolderOpen className="h-8 w-8 text-slate-300 mx-auto" />
          <p className="text-sm text-slate-500">No deliverables yet</p>
          <p className="text-xs text-slate-400">Run the pipeline to generate output files.</p>
        </div>
      ) : (
        <div className="flex gap-4" style={{ height: "calc(100vh - 180px)" }}>
          <div className="w-80 shrink-0 card overflow-hidden flex flex-col">
            <div className="px-3 py-2 border-b border-slate-100 bg-slate-50">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">File Browser</span>
            </div>
            <div className="flex-1 overflow-y-auto py-1">
              {tree.map((node) => (
                <FileTreeNode key={node.path} node={node} depth={0} selectedPath={selectedFile?.path} onSelect={handleSelectFile} />
              ))}
            </div>
          </div>
          <div className="flex-1 card overflow-hidden flex flex-col min-w-0">
            {selectedFile ? (
              <>
                <div className="px-4 py-2 border-b border-slate-100 bg-slate-50 flex items-center gap-2 min-w-0">
                  <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                  <span className="text-sm font-medium text-slate-700 truncate">{selectedFile.name}</span>
                  <span className="ml-auto text-[10px] text-slate-400 shrink-0 flex items-center gap-2">
                    {selectedFile.ext && <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{selectedFile.ext}</span>}
                    {selectedFile.size != null && (
                      <span>
                        {selectedFile.size < 1024 ? `${selectedFile.size} bytes` : selectedFile.size < 1048576 ? `${(selectedFile.size / 1024).toFixed(1)} KB` : `${(selectedFile.size / 1048576).toFixed(1)} MB`}
                      </span>
                    )}
                    {selectedFile.modified && (
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {new Date(selectedFile.modified).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                      </span>
                    )}
                  </span>
                </div>
                <div ref={contentRef} className="flex-1 overflow-y-auto">
                  {loadingContent ? (
                    <div className="p-8 flex items-center justify-center gap-2 text-sm text-slate-400">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading…
                    </div>
                  ) : (
                    <FileContentRenderer content={fileContent} ext={selectedFile.ext} filePath={selectedFile.path} fileName={selectedFile.name} />
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-sm text-slate-400">
                <div className="text-center space-y-2">
                  <Eye className="h-8 w-8 text-slate-300 mx-auto" />
                  <p>Select a file to preview its content</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Cron Runs: history of all cron executions ──────────────────────────────

function CronRunsView() {
  const { cronHistory, fetchCronHistory, retryCronRun, cronExecLog, cronExecActive, clearCronExecLog } = usePipeline();
  const [loading, setLoading] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState(null);
  const [runLogs, setRunLogs] = useState({});
  const [logsLoading, setLogsLoading] = useState({});
  const [retryPending, setRetryPending] = useState(null);
  const [activeTab, setActiveTab] = useState({});
  const [statusFilter, setStatusFilter] = useState("all");
  const [viewTab, setViewTab] = useState("history");

  useEffect(() => {
    setLoading(true);
    fetchCronHistory().finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (cronExecActive) setViewTab("live");
  }, [cronExecActive]);

  const runs = cronHistory || [];
  const reversedRuns = [...runs].reverse();

  const stats = {
    total: runs.length,
    completed: runs.filter(r => r.status === "completed").length,
    failed: runs.filter(r => r.status === "failed").length,
    in_progress: runs.filter(r => r.status === "in_progress").length,
  };

  const filteredRuns = statusFilter === "all"
    ? reversedRuns
    : reversedRuns.filter(r => r.status === statusFilter);

  const toggleLogs = async (runId) => {
    if (expandedRunId === runId) {
      setExpandedRunId(null);
      return;
    }
    setExpandedRunId(runId);
    if (!runLogs[runId]) {
      setLogsLoading(prev => ({ ...prev, [runId]: true }));
      try {
        const data = await api.cronRunLogs(runId);
        setRunLogs(prev => ({ ...prev, [runId]: { logs: data.logs || [], steps: data.steps || [] } }));
      } catch {
        setRunLogs(prev => ({ ...prev, [runId]: { logs: [], steps: [] } }));
      } finally {
        setLogsLoading(prev => ({ ...prev, [runId]: false }));
      }
    }
  };

  const statusIcon = (status) => {
    if (status === "completed") return <CheckCircle2 className="h-4 w-4 text-emerald-500" />;
    if (status === "failed") return <XCircle className="h-4 w-4 text-red-500" />;
    if (status === "in_progress") return <Loader2 className="h-4 w-4 text-blue-500 animate-spin" />;
    return <Circle className="h-4 w-4 text-slate-300" />;
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2.5">
            <div className="flex items-center justify-center h-8 w-8 rounded-lg bg-violet-100">
              <History className="h-4.5 w-4.5 text-violet-600" />
            </div>
            Cron Runs
          </h2>
        </div>
        <button
          onClick={() => { setLoading(true); fetchCronHistory().finally(() => setLoading(false)); }}
          disabled={loading}
          className="btn-ghost text-xs gap-1.5 px-3 py-1.5"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Repeat className="h-3.5 w-3.5" />}
          Refresh
        </button>
      </div>

      {/* Top-level Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200">
        <button
          onClick={() => setViewTab("history")}
          className={clsx(
            "flex items-center gap-1.5 px-4 py-2 text-xs font-semibold transition-colors border-b-2 -mb-px",
            viewTab === "history"
              ? "text-violet-600 border-violet-500"
              : "text-slate-400 border-transparent hover:text-slate-600"
          )}
        >
          <History className="h-3.5 w-3.5" />
          Run History
          {runs.length > 0 && (
            <span className={clsx(
              "rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums",
              viewTab === "history" ? "bg-violet-100 text-violet-600" : "bg-slate-100 text-slate-400"
            )}>
              {stats.total}
            </span>
          )}
        </button>
        <button
          onClick={() => setViewTab("live")}
          className={clsx(
            "flex items-center gap-1.5 px-4 py-2 text-xs font-semibold transition-colors border-b-2 -mb-px",
            viewTab === "live"
              ? "text-blue-600 border-blue-500"
              : "text-slate-400 border-transparent hover:text-slate-600"
          )}
        >
          <Terminal className="h-3.5 w-3.5" />
          AI Execution Log
          {cronExecActive && (
            <span className="flex items-center gap-1 text-[10px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded-full">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-blue-600" />
              </span>
              LIVE
            </span>
          )}
          {!cronExecActive && cronExecLog.length > 0 && (
            <span className={clsx(
              "rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums",
              viewTab === "live" ? "bg-blue-100 text-blue-600" : "bg-slate-100 text-slate-400"
            )}>
              {cronExecLog.length}
            </span>
          )}
        </button>
      </div>

      {/* Tab Content */}
      {viewTab === "live" ? (
        <div>
          {cronExecLog.length > 0 || cronExecActive ? (
            <CronExecLogPanel
              entries={cronExecLog}
              active={cronExecActive}
              onClear={clearCronExecLog}
            />
          ) : (
            <div className="card border-dashed p-12 text-center space-y-3">
              <div className="flex items-center justify-center h-14 w-14 rounded-2xl bg-slate-100 mx-auto">
                <Terminal className="h-7 w-7 text-slate-300" />
              </div>
              <p className="text-sm font-medium text-slate-600">No active execution</p>
              <p className="text-xs text-slate-400 max-w-xs mx-auto">
                AI execution messages will appear here in real-time when a cron run is in progress.
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Summary Stats Cards */}
          {runs.length > 0 && (
            <div className="grid grid-cols-4 gap-3">
              {[
                { label: "Total", value: stats.total, color: "slate", filter: "all" },
                { label: "Completed", value: stats.completed, color: "emerald", filter: "completed" },
                { label: "Failed", value: stats.failed, color: "red", filter: "failed" },
                { label: "Running", value: stats.in_progress, color: "blue", filter: "in_progress" },
              ].map(({ label, value, color, filter }) => (
                <button
                  key={filter}
                  onClick={() => setStatusFilter(statusFilter === filter ? "all" : filter)}
                  className={clsx(
                    "card p-3 text-center transition-all cursor-pointer hover:shadow-md",
                    statusFilter === filter
                      ? `ring-2 ring-${color}-400 bg-${color}-50/50`
                      : "hover:bg-slate-50"
                  )}
                  style={statusFilter === filter ? {
                    ringColor: color === "slate" ? "#94a3b8" : color === "emerald" ? "#34d399" : color === "red" ? "#f87171" : "#60a5fa",
                    backgroundColor: color === "slate" ? "#f8fafc" : color === "emerald" ? "#ecfdf5" : color === "red" ? "#fef2f2" : "#eff6ff",
                  } : {}}
                >
                  <div className={clsx(
                    "text-2xl font-bold",
                    color === "slate" ? "text-slate-700" :
                    color === "emerald" ? "text-emerald-600" :
                    color === "red" ? "text-red-600" :
                    "text-blue-600"
                  )}>
                    {value}
                  </div>
                  <div className="text-[10px] font-medium text-slate-400 uppercase tracking-wider mt-0.5">{label}</div>
                </button>
              ))}
            </div>
          )}

          {/* Empty State */}
          {runs.length === 0 ? (
            <div className="card border-dashed p-12 text-center space-y-3">
              <div className="flex items-center justify-center h-14 w-14 rounded-2xl bg-slate-100 mx-auto">
                <History className="h-7 w-7 text-slate-300" />
              </div>
              <p className="text-sm font-medium text-slate-600">No runs yet</p>
              <p className="text-xs text-slate-400 max-w-xs mx-auto">
                Start the cron scheduler to begin executing runs. Each run will appear here with its status and logs.
              </p>
            </div>
          ) : filteredRuns.length === 0 ? (
            <div className="card border-dashed p-8 text-center space-y-2">
              <p className="text-sm text-slate-500">No {statusFilter} runs found</p>
              <button onClick={() => setStatusFilter("all")} className="text-xs text-violet-500 hover:text-violet-700">
                Show all runs
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredRuns.map((run, i) => {
                const elapsed = (run.started_at && run.completed_at)
                  ? (new Date(run.completed_at) - new Date(run.started_at)) / 1000
                  : null;
                const stepsCompletedCount = run.steps?.filter(s => s.status === "completed").length ?? null;
                const stepsTotalCount = run.steps?.length ?? null;
                const stepsProgress = (stepsCompletedCount != null && stepsTotalCount != null && stepsTotalCount > 0)
                  ? Math.round((stepsCompletedCount / stepsTotalCount) * 100)
                  : null;
                const isExpanded = expandedRunId === run.run_id;
                const runData = runLogs[run.run_id] || { logs: [], steps: [] };
                const logs = runData.logs;
                const stepsWithMessages = runData.steps || [];
                const isLoadingLogs = logsLoading[run.run_id];
                const tab = activeTab[run.run_id] || "session";

                return (
                  <div
                    key={run.run_id || i}
                    className={clsx(
                      "card overflow-hidden transition-all",
                      isExpanded && "ring-1 ring-slate-200 shadow-md",
                      run.status === "in_progress" && "ring-1 ring-blue-200"
                    )}
                  >
                    {/* Run Header */}
                    <div className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className={clsx(
                          "flex items-center justify-center h-9 w-9 rounded-xl shrink-0",
                          run.status === "completed" ? "bg-emerald-50" :
                          run.status === "failed" ? "bg-red-50" :
                          run.status === "in_progress" ? "bg-blue-50" :
                          "bg-slate-50"
                        )}>
                          {statusIcon(run.status)}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-slate-800">
                              Run #{run.run_index || i + 1}
                            </span>
                            <span className={clsx(
                              "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                              run.status === "completed" ? "bg-emerald-100 text-emerald-700" :
                              run.status === "failed" ? "bg-red-100 text-red-700" :
                              run.status === "in_progress" ? "bg-blue-100 text-blue-700" :
                              "bg-slate-100 text-slate-500"
                            )}>
                              {run.status === "in_progress" ? "running" : run.status}
                            </span>
                            {run.retry_of && (
                              <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-700 uppercase tracking-wide flex items-center gap-1">
                                <RotateCcw className="h-2.5 w-2.5" />
                                retry
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-4 text-[11px] text-slate-400 mt-1.5">
                            {run.started_at && (
                              <span className="flex items-center gap-1">
                                <Clock className="h-3 w-3 text-slate-300" />
                                {new Date(run.started_at).toLocaleString("en-US", {
                                  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit"
                                })}
                              </span>
                            )}
                            {elapsed != null && elapsed > 0 && (
                              <span className="flex items-center gap-1 font-medium text-slate-500">
                                <Timer className="h-3 w-3 text-slate-300" />
                                {fmtElapsed(elapsed)}
                              </span>
                            )}
                            {stepsCompletedCount != null && stepsTotalCount != null && (
                              <span className="flex items-center gap-1">
                                <Activity className="h-3 w-3 text-slate-300" />
                                {stepsCompletedCount}/{stepsTotalCount} steps
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {run.run_id && (
                            <button
                              onClick={() => toggleLogs(run.run_id)}
                              className={clsx(
                                "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-all shrink-0",
                                isExpanded
                                  ? "bg-slate-800 text-slate-200 border-slate-700 shadow-sm"
                                  : "bg-white text-slate-500 border-slate-200 hover:bg-slate-50 hover:border-slate-300"
                              )}
                              title="View execution logs"
                            >
                              <Terminal className="h-3.5 w-3.5" />
                              Logs
                              {isExpanded
                                ? <ChevronDown className="h-3 w-3" />
                                : <ChevronRight className="h-3 w-3" />
                              }
                            </button>
                          )}
                          {run.status === "failed" && run.run_id && (
                            <button
                              onClick={async () => {
                                setRetryPending(run.run_id);
                                try {
                                  await retryCronRun(run.run_id);
                                } finally {
                                  setRetryPending(null);
                                }
                              }}
                              disabled={retryPending === run.run_id}
                              className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-medium text-amber-700 hover:bg-amber-100 transition-all shrink-0 disabled:opacity-50"
                              title="Retry failed steps"
                            >
                              {retryPending === run.run_id
                                ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                : <RotateCcw className="h-3.5 w-3.5" />
                              }
                              Retry
                            </button>
                          )}
                        </div>
                      </div>

                      {stepsProgress != null && stepsTotalCount > 0 && (
                        <div className="mt-3 ml-12">
                          <div className="flex items-center gap-2 mb-1.5">
                            <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className={clsx(
                                  "h-full rounded-full transition-all duration-500",
                                  run.status === "completed" ? "bg-emerald-500" :
                                  run.status === "failed" ? "bg-red-400" :
                                  "bg-blue-500"
                                )}
                                style={{ width: `${stepsProgress}%` }}
                              />
                            </div>
                            <span className="text-[10px] font-medium text-slate-400 tabular-nums w-8 text-right">
                              {stepsProgress}%
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {run.steps?.length > 0 && (
                      <div className="px-4 pb-3">
                        <div className="ml-12 flex flex-wrap gap-1.5">
                          {run.steps.map((step, j) => {
                            const ss = stepStyle(step.status);
                            return (
                              <div
                                key={step.id ?? step.key ?? j}
                                className={clsx(
                                  "flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] border",
                                  step.status === "completed" ? "bg-emerald-50/50 border-emerald-100 text-emerald-700" :
                                  step.status === "failed" ? "bg-red-50/50 border-red-100 text-red-700" :
                                  step.status === "in_progress" ? "bg-blue-50/50 border-blue-100 text-blue-700" :
                                  "bg-slate-50/50 border-slate-100 text-slate-500"
                                )}
                                title={step.error || ""}
                              >
                                <div className={clsx("h-1.5 w-1.5 rounded-full shrink-0", ss.bar)} />
                                <span className="truncate max-w-[120px]">{step.name || step.id}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {isExpanded && (
                      <div className="border-t border-slate-100">
                        <div className="flex items-center bg-slate-800 px-2">
                          {[
                            { key: "session", label: "AI Session", icon: Sparkles },
                            { key: "pipeline", label: "Pipeline Log", icon: Terminal },
                          ].map(({ key, label, icon: TabIcon }) => (
                            <button
                              key={key}
                              onClick={() => setActiveTab(prev => ({ ...prev, [run.run_id]: key }))}
                              className={clsx(
                                "flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold tracking-wide transition-colors border-b-2",
                                tab === key
                                  ? "text-blue-400 border-blue-400"
                                  : "text-slate-500 border-transparent hover:text-slate-300"
                              )}
                            >
                              <TabIcon className="h-3 w-3" />
                              {label}
                            </button>
                          ))}
                          <span className="ml-auto text-[10px] text-slate-500 pr-2 tabular-nums">
                            {tab === "session"
                              ? `${stepsWithMessages.reduce((n, s) => n + (s.messages?.length || 0), 0)} messages`
                              : `${logs.length} entries`
                            }
                          </span>
                        </div>

                        <div className="bg-slate-900 max-h-[28rem] overflow-y-auto p-3 font-mono text-[11px] leading-relaxed">
                          {isLoadingLogs ? (
                            <div className="flex items-center justify-center py-8 text-slate-500">
                              <Loader2 className="h-4 w-4 animate-spin mr-2" />
                              Loading logs...
                            </div>
                          ) : tab === "session" ? (
                            stepsWithMessages.length === 0 || stepsWithMessages.every(s => !s.messages?.length) ? (
                              <div className="text-center py-8">
                                <Sparkles className="h-5 w-5 text-slate-600 mx-auto mb-2" />
                                <p className="text-slate-500 text-xs">No AI session messages recorded for this run.</p>
                              </div>
                            ) : (
                              stepsWithMessages.map((step, si) => (
                                step.messages?.length > 0 && (
                                  <div key={step.id || si} className="mb-4 last:mb-0">
                                    <div className="flex items-center gap-2 mb-2 px-1 py-1 rounded bg-slate-800/50">
                                      <div className={clsx(
                                        "h-2 w-2 rounded-full",
                                        step.status === "completed" ? "bg-emerald-500" :
                                        step.status === "failed" ? "bg-red-500" : "bg-slate-500"
                                      )} />
                                      <span className="text-[10px] font-semibold text-slate-300 uppercase tracking-wider">
                                        {step.name || step.id}
                                      </span>
                                      <span className="text-[10px] text-slate-600 ml-auto tabular-nums">
                                        {step.messages.length} msg{step.messages.length !== 1 ? "s" : ""}
                                      </span>
                                    </div>
                                    {step.messages.map((entry, ei) => (
                                      <CronExecLogEntry key={ei} entry={entry} />
                                    ))}
                                  </div>
                                )
                              ))
                            )
                          ) : (
                            logs.length === 0 ? (
                              <div className="text-center py-8">
                                <Terminal className="h-5 w-5 text-slate-600 mx-auto mb-2" />
                                <p className="text-slate-500 text-xs">No logs recorded for this run.</p>
                              </div>
                            ) : (
                              logs.map((entry, k) => (
                                <div key={k} className="flex gap-2 py-0.5 hover:bg-slate-800/50 px-1 rounded">
                                  <span className="text-slate-600 shrink-0 select-none tabular-nums">
                                    {new Date(entry.timestamp).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                                  </span>
                                  <span className={clsx(
                                    "shrink-0 w-12 text-right font-medium",
                                    entry.type === "stderr" || entry.type === "warn" ? "text-amber-400" :
                                    entry.type === "system" ? "text-blue-400" :
                                    "text-slate-500"
                                  )}>
                                    {entry.type}
                                  </span>
                                  <span className={clsx(
                                    "break-all",
                                    entry.type === "stderr" || entry.type === "warn" ? "text-amber-300" :
                                    entry.type === "system" ? "text-slate-300" :
                                    "text-slate-400"
                                  )}>
                                    {entry.message}
                                  </span>
                                </div>
                              ))
                            )
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── App Content ────────────────────────────────────────────────────────────

function AppContent() {
  const { view, loading, error, projectMode } = usePipeline();

  if (loading) {
    return (
      <Layout>
        <div className="flex h-full items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-slate-400">
            <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
            <span className="text-sm">Connecting to dashboard server...</span>
          </div>
        </div>
      </Layout>
    );
  }

  if (error) {
    return (
      <Layout>
        <div className="flex h-full items-center justify-center">
          <div className="card border-red-200 bg-red-50 p-6 text-center max-w-md">
            <p className="text-sm font-medium text-red-600">Connection Error</p>
            <p className="mt-2 text-xs text-slate-500">{error}</p>
            <p className="mt-3 text-xs text-slate-400">
              Make sure the dashboard server is running:{" "}
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600">npm run dev</code>
            </p>
          </div>
        </div>
      </Layout>
    );
  }

  // Mode-aware dashboard: cron mode shows the CronDashboardView
  const isCron = projectMode === "cron";
  const dashboardComponent = isCron ? <CronDashboardView /> : <DashboardView />;

  const views = {
    dashboard:     dashboardComponent,
    setup:         <SetupView />,
    input:         <InputEditor />,
    messages:      <MessagePanel />,
    interrupts:    <MessagePanel />,
    pipeline:      isCron ? <CronDashboardView /> : <PipelineView />,
    kanban:        isCron ? dashboardComponent : <KanbanView />,
    cronruns:      <CronRunsView />,
    deliverables:  <DeliverablesView />,
    agents:        <AgentRoster />,
    mcp:           <McpServers />,
    logs:          <LogViewer />,
    settings:      <SettingsPanel />,
  };

  return <Layout>{views[view] || dashboardComponent}</Layout>;
}

export default function App() {
  return (
    <AuthProvider>
      <AuthGate>
        <PipelineProvider>
          <AppContent />
        </PipelineProvider>
      </AuthGate>
    </AuthProvider>
  );
}
