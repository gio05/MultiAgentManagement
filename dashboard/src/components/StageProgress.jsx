import { useState } from "react";
import { clsx } from "clsx";
import {
  FileText,
  Map,
  Search,
  PenTool,
  Hammer,
  Eye,
  Brain,
  Rocket,
  ChevronDown,
  ChevronUp,
  Clock,
  DollarSign,
  Cpu,
  Pause,
  SkipForward,
  XCircle,
  CheckCircle2,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";
import SessionPanel from "./SessionPanel";

// ── Stage definitions matching run-pipeline.mjs step keys ──────────────────

const STAGE_DEFS = [
  { id: 1,   label: "Requirements",   icon: FileText,    keyMatch: (k) => k === "requirements" },
  { id: 2,   label: "Planning",       icon: Map,         keyMatch: (k) => k === "planning" },
  { id: 3,   label: "Audit",          icon: Search,      keyMatch: (k) => k.startsWith("audit-") },
  { id: 3.5, label: "Refinement",     icon: PenTool,     keyMatch: (k) => k.startsWith("refine-") },
  { id: 3.7, label: "Plan Approval",  icon: ShieldCheck,  keyMatch: (k) => k === "plan-approval" },
  { id: 4,   label: "Execution",      icon: Hammer,      keyMatch: (k) => k === "execution" },
  { id: 5,   label: "Supervision",    icon: Eye,         keyMatch: (k) => k === "supervision" },
  { id: 6,   label: "Meta-Learning",  icon: Brain,       keyMatch: (k) => k === "meta-learning" },
];

// ── Derive stage status from pipeline.steps[] ──────────────────────────────

function getStageSteps(stageDef, steps) {
  if (!steps || !Array.isArray(steps)) return [];
  return steps.filter((s) => stageDef.keyMatch(s.key));
}

/**
 * Derive the visual status for a stage group.
 * When the pipeline is paused, steps that were "in_progress" should show as "paused"
 * rather than "active" so the UI doesn't falsely indicate running.
 */
function deriveStageStatus(stageSteps, isPipelinePaused) {
  if (stageSteps.length === 0) return "pending";

  // If pipeline is paused and any step claims in_progress, treat it as paused
  if (isPipelinePaused && stageSteps.some((s) => s.status === "in_progress")) return "paused";
  if (stageSteps.some((s) => s.status === "in_progress")) return "active";
  if (stageSteps.some((s) => s.status === "paused")) return "paused";

  const allDone = stageSteps.every(
    (s) => s.status === "completed" || s.status === "skipped"
  );
  if (allDone && stageSteps.some((s) => s.status === "completed")) return "completed";
  if (allDone && stageSteps.every((s) => s.status === "skipped")) return "skipped";
  if (stageSteps.some((s) => s.status === "failed")) return "failed";

  return "pending";
}

// ── Style maps ─────────────────────────────────────────────────────────────

const statusStyles = {
  completed: {
    node: "ring-2 ring-emerald-500 bg-emerald-50",
    icon: "text-emerald-600",
    connector: "bg-emerald-400",
    label: "text-emerald-700 font-semibold",
    badge: "bg-emerald-100 text-emerald-700 border-emerald-200",
    badgeText: "Done",
    row: "bg-emerald-50/30",
  },
  active: {
    node: "ring-2 ring-blue-500 bg-blue-50",
    icon: "text-blue-600 animate-pulse",
    connector: "bg-blue-300",
    label: "text-blue-700 font-semibold",
    badge: "bg-blue-100 text-blue-700 border-blue-200",
    badgeText: "Running",
    row: "bg-blue-50/40",
  },
  paused: {
    node: "ring-2 ring-amber-500 bg-amber-50",
    icon: "text-amber-600",
    connector: "bg-amber-300",
    label: "text-amber-700 font-semibold",
    badge: "bg-amber-100 text-amber-700 border-amber-200",
    badgeText: "Paused",
    row: "bg-amber-50/30",
  },
  failed: {
    node: "ring-2 ring-red-500 bg-red-50",
    icon: "text-red-600",
    connector: "bg-red-300",
    label: "text-red-700 font-semibold",
    badge: "bg-red-100 text-red-700 border-red-200",
    badgeText: "Failed",
    row: "bg-red-50/30",
  },
  skipped: {
    node: "bg-slate-100 ring-1 ring-slate-300",
    icon: "text-slate-400",
    connector: "bg-slate-300",
    label: "text-slate-400",
    badge: "bg-slate-100 text-slate-500 border-slate-200",
    badgeText: "Skipped",
    row: "",
  },
  pending: {
    node: "bg-slate-50 ring-1 ring-slate-200",
    icon: "text-slate-300",
    connector: "bg-slate-200",
    label: "text-slate-400",
    badge: null,
    badgeText: null,
    row: "",
  },
};

const statusIcons = {
  completed: CheckCircle2,
  active: Loader2,
  paused: Pause,
  failed: XCircle,
  skipped: SkipForward,
  pending: null,
};

// ── Format helpers ─────────────────────────────────────────────────────────

function formatCost(cost) {
  if (!cost || cost === 0) return null;
  return `$${cost.toFixed(4)}`;
}

function formatTime(seconds) {
  if (!seconds || seconds === 0) return null;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}m ${s}s`;
}

function formatTokens(tokens) {
  if (!tokens) return null;
  const parts = [];
  if (tokens.input) parts.push(`${tokens.input.toLocaleString()} in`);
  if (tokens.output) parts.push(`${tokens.output.toLocaleString()} out`);
  if (tokens.reasoning) parts.push(`${tokens.reasoning.toLocaleString()} reason`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function shortModel(model) {
  if (!model) return null;
  const parts = model.split("/");
  return parts.length > 1 ? parts.slice(1).join("/") : model;
}

/**
 * Resolve the display status for a step, accounting for pipeline-level paused state.
 * When the pipeline is paused but a step still shows "in_progress",
 * we return "paused" so the UI doesn't show a running animation.
 */
function resolveStepDisplayStatus(stepStatus, isPipelinePaused) {
  if (isPipelinePaused && stepStatus === "in_progress") return "paused";
  return stepStatus;
}

// ── Step detail row ────────────────────────────────────────────────────────

function StepDetail({ step, isPipelinePaused }) {
  const displayStatus = resolveStepDisplayStatus(step.status, isPipelinePaused);
  const statusIcon = statusIcons[displayStatus];
  const StatusIcon = statusIcon || null;

  return (
    <div className="flex items-start gap-2.5 py-2 px-3 text-xs rounded-lg bg-white border border-slate-100 shadow-sm">
      <div className="flex-shrink-0 mt-0.5">
        {StatusIcon ? (
          <StatusIcon
            className={clsx("h-3.5 w-3.5", {
              "text-emerald-500": displayStatus === "completed",
              "text-blue-500 animate-spin": displayStatus === "active",
              "text-amber-500": displayStatus === "paused",
              "text-red-500": displayStatus === "failed",
              "text-slate-400": displayStatus === "skipped",
            })}
          />
        ) : (
          <div className="h-3.5 w-3.5 rounded-full bg-slate-200" />
        )}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-slate-700 truncate">
            {step.name}
          </span>
          {step.attempt > 1 && (
            <span className="text-[10px] text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded-full font-medium">
              attempt {step.attempt}
            </span>
          )}
          {/* Show paused badge when pipeline paused but step was in_progress */}
          {isPipelinePaused && step.status === "in_progress" && (
            <span className="text-[10px] text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded-full font-medium border border-amber-200">
              paused
            </span>
          )}
        </div>

        {/* Metrics row */}
        <div className="flex items-center gap-3 mt-1 text-slate-500">
          {formatTime(step.elapsed) && (
            <span className="flex items-center gap-0.5">
              <Clock className="h-3 w-3" />
              {formatTime(step.elapsed)}
            </span>
          )}
          {formatCost(step.cost) && (
            <span className="flex items-center gap-0.5">
              <DollarSign className="h-3 w-3" />
              {formatCost(step.cost)}
            </span>
          )}
          {step.model && (
            <span className="flex items-center gap-0.5 truncate">
              <Cpu className="h-3 w-3 shrink-0" />
              <span className="truncate">{shortModel(step.model)}</span>
            </span>
          )}
          {step.status === "skipped" && step.reason && (
            <span className="text-slate-400 italic truncate">
              {step.reason}
            </span>
          )}
        </div>

        {/* Tokens */}
        {formatTokens(step.tokens) && (
          <div className="text-slate-400 mt-0.5">{formatTokens(step.tokens)}</div>
        )}

        {/* Error */}
        {step.status === "failed" && step.error && (
          <div className="text-red-600 mt-1.5 bg-red-50 px-2 py-1.5 rounded-md text-[11px] break-words border border-red-100">
            {step.error}
          </div>
        )}

        {/* Pause reason */}
        {(step.status === "paused" || (isPipelinePaused && step.status === "in_progress")) && step.stopReason && (
          <div className="text-amber-600 mt-1.5 bg-amber-50 px-2 py-1.5 rounded-md text-[11px] border border-amber-100">
            <span className="font-medium">{step.stopReason.reason}</span>
            {step.stopReason.detail && ` — ${step.stopReason.detail}`}
            {step.stopReason.humanActions?.length > 0 && (
              <ul className="mt-1 list-disc list-inside">
                {step.stopReason.humanActions.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Decision info */}
        {step.decision &&
          step.status !== "completed" &&
          step.status !== "skipped" && (
            <div className="text-slate-500 mt-0.5 text-[10px]">
              Decision: {step.decision.decision}
              {step.decision.message && ` — ${step.decision.message}`}
            </div>
          )}
      </div>
    </div>
  );
}

// ── Compact horizontal timeline (overview) ─────────────────────────────────

function HorizontalTimeline({ stageData, selectedStage, setSelectedStage }) {
  return (
    <div className="flex items-start gap-0 overflow-x-auto py-2">
      {stageData.map((stage, idx) => {
        const styles = statusStyles[stage.status];
        const Icon = stage.icon;
        const isLast = idx === stageData.length - 1;
        const isSelected = selectedStage === stage.id;
        const hasSteps = stage.stageSteps.length > 0;

        return (
          <div key={stage.id} className="flex flex-1 items-start min-w-0">
            {/* Stage node */}
            <div className="flex flex-col items-center gap-1.5 shrink-0 min-w-[52px]">
              <button
                onClick={() =>
                  hasSteps && setSelectedStage(isSelected ? null : stage.id)
                }
                disabled={!hasSteps}
                className={clsx(
                  "flex h-9 w-9 items-center justify-center rounded-full transition-all relative",
                  styles.node,
                  hasSteps && "cursor-pointer hover:scale-110",
                  !hasSteps && "cursor-default opacity-80",
                  isSelected && "scale-110 shadow-md"
                )}
                title={
                  stage.isConfigSkipped && stage.stageSteps.length === 0
                    ? `${stage.label}: skipped via config`
                    : hasSteps
                    ? `${stage.label}: ${stage.status} — Click for details`
                    : `${stage.label}: pending`
                }
              >
                {stage.isConfigSkipped && stage.stageSteps.length === 0 ? (
                  <SkipForward className={clsx("h-3.5 w-3.5", styles.icon)} />
                ) : (
                  <Icon className={clsx("h-3.5 w-3.5", styles.icon)} />
                )}
                {/* Mini status dot */}
                {styles.badge && (
                  <span
                    className={clsx(
                      "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white",
                      {
                        "bg-emerald-500": stage.status === "completed",
                        "bg-blue-500": stage.status === "active",
                        "bg-amber-500": stage.status === "paused",
                        "bg-red-500": stage.status === "failed",
                        "bg-slate-400": stage.status === "skipped",
                      }
                    )}
                  />
                )}
              </button>
              <span
                className={clsx(
                  "text-[9px] font-medium whitespace-nowrap leading-tight",
                  styles.label,
                  isSelected && "underline underline-offset-2"
                )}
              >
                {stage.label}
              </span>
            </div>

            {/* Connector line — vertically centered with the 36px (h-9) node */}
            {!isLast && (
              <div
                className={clsx(
                  "mt-[17px] mx-1 h-0.5 flex-1 rounded-full transition-all min-w-3",
                  styles.connector
                )}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Vertical stage list (detailed view) ────────────────────────────────────

function VerticalStageList({ stageData, selectedStage, setSelectedStage, isPipelinePaused }) {
  return (
    <div className="relative">
      {stageData.map((stage, idx) => {
        const styles = statusStyles[stage.status];
        const Icon = stage.icon;
        const isLast = idx === stageData.length - 1;
        const isSelected = selectedStage === stage.id;
        const hasSteps = stage.stageSteps.length > 0;

        return (
          <div key={stage.id} className="relative">
            {/* Vertical connector line */}
            {!isLast && (
              <div
                className={clsx(
                  "absolute left-[17px] top-[36px] bottom-0 w-0.5 rounded-full",
                  styles.connector
                )}
              />
            )}

            {/* Stage row */}
            <button
              onClick={() =>
                hasSteps && setSelectedStage(isSelected ? null : stage.id)
              }
              disabled={!hasSteps}
              className={clsx(
                "relative flex w-full items-center gap-3 px-2 py-2.5 rounded-lg text-left transition-colors",
                hasSteps && "hover:bg-slate-50 cursor-pointer",
                !hasSteps && "cursor-default",
                isSelected && styles.row
              )}
            >
              {/* Stage node */}
              <div
                className={clsx(
                  "flex h-[34px] w-[34px] items-center justify-center rounded-full shrink-0 transition-all z-10",
                  styles.node,
                  isSelected && "shadow-md scale-110"
                )}
              >
                {stage.isConfigSkipped && stage.stageSteps.length === 0 ? (
                  <SkipForward className={clsx("h-3.5 w-3.5", styles.icon)} />
                ) : (
                  <Icon className={clsx("h-3.5 w-3.5", styles.icon)} />
                )}
              </div>

              {/* Stage info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className={clsx("text-xs font-medium", styles.label)}>
                    {stage.label}
                  </span>
                  {/* Status badge */}
                  {styles.badge && (
                    <span className={clsx("text-[9px] px-1.5 py-0.5 rounded-full font-medium border", styles.badge)}>
                      {styles.badgeText}
                    </span>
                  )}
                </div>
                {/* Metrics line */}
                {(stage.totalStepTime > 0 || stage.totalStepCount > 0) && (
                  <div className="flex items-center gap-2.5 mt-0.5">
                    {stage.totalStepCount > 0 && (
                      <span className="text-[10px] text-slate-400">
                        {stage.doneSteps}/{stage.totalStepCount} steps
                      </span>
                    )}
                    {stage.totalStepTime > 0 && (
                      <span className="text-[10px] text-slate-400 flex items-center gap-0.5">
                        <Clock className="h-2.5 w-2.5" />
                        {formatTime(stage.totalStepTime)}
                      </span>
                    )}
                    {stage.totalStepCost > 0 && (
                      <span className="text-[10px] text-slate-400 flex items-center gap-0.5">
                        <DollarSign className="h-2.5 w-2.5" />
                        {formatCost(stage.totalStepCost)}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Progress bar for multi-step stages */}
              {stage.totalStepCount > 1 && (
                <div className="w-16 shrink-0">
                  <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className={clsx(
                        "h-full rounded-full transition-all duration-300",
                        stage.status === "completed" ? "bg-emerald-500" :
                        stage.status === "active" ? "bg-blue-500" :
                        stage.status === "failed" ? "bg-red-400" :
                        stage.status === "paused" ? "bg-amber-400" :
                        "bg-slate-300"
                      )}
                      style={{ width: `${stage.progressPercent}%` }}
                    />
                  </div>
                  <span className="text-[9px] text-slate-400 mt-0.5 block text-right">
                    {stage.progressPercent}%
                  </span>
                </div>
              )}

              {/* Expand indicator */}
              {hasSteps && (
                <div className="shrink-0">
                  {isSelected
                    ? <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                    : <ChevronDown className="h-3.5 w-3.5 text-slate-400" />}
                </div>
              )}
            </button>

            {/* Expanded step details (inline) */}
            {isSelected && hasSteps && (
              <div className="ml-[42px] pl-3 pb-3 space-y-2 border-l-2 border-slate-100">
                <div className="flex items-center gap-2 pt-1 pb-0.5">
                  <stage.icon className="h-3 w-3 text-slate-400" />
                  <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">
                    {stage.stageSteps.length} step{stage.stageSteps.length > 1 ? "s" : ""}
                  </span>
                </div>
                {stage.stageSteps.map((step) => (
                  <div key={step.key}>
                    <StepDetail step={step} isPipelinePaused={isPipelinePaused} />
                    {step.sessionId && (
                      <SessionPanel
                        sessionId={step.sessionId}
                        isActive={!isPipelinePaused && step.status === "in_progress"}
                        stepName={step.name}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────

export default function StageProgress() {
  const { pipeline, pipelineRunning } = usePipeline();
  const [expanded, setExpanded] = useState(false);
  const [selectedStage, setSelectedStage] = useState(null);

  const steps = pipeline?.steps || [];
  const pipelineStatus = pipeline?.status || (pipelineRunning ? "in_progress" : null);
  const pauseReason = pipeline?.pauseReason || null;

  // Determine if the pipeline is effectively paused
  // (status is paused_user / paused_human / paused_scheduled / interrupted, OR
  //  the process is not running but a step still says in_progress)
  const isPipelinePaused = !pipelineRunning && (
    pipelineStatus === "paused_user" ||
    pipelineStatus === "paused_human" ||
    pipelineStatus === "paused_scheduled" ||
    pipelineStatus === "interrupted" ||
    pipelineStatus === "pending_approval"
  );

  // Read skip config from pipeline state
  const configSkipStages = pipeline?.config?.skipStages ?? [];
  const refineMode = pipeline?.config?.refineMode ?? "auto";

  // Build per-stage data
  const stageData = STAGE_DEFS.map((def) => {
    const stageSteps = getStageSteps(def, steps);
    const status = deriveStageStatus(stageSteps, isPipelinePaused);

    const isConfigSkipped =
      configSkipStages.includes(def.id) ||
      configSkipStages.map(Number).includes(def.id) ||
      (refineMode === "disabled" && (def.id === 3 || def.id === 3.5));

    const totalStepCost = stageSteps.reduce((s, st) => s + (st.cost || 0), 0);
    const totalStepTime = stageSteps.reduce((s, st) => s + (st.elapsed || 0), 0);
    const doneSteps = stageSteps.filter((s) => s.status === "completed" || s.status === "skipped").length;
    const totalStepCount = stageSteps.length;
    const progressPercent = totalStepCount > 0 ? Math.round((doneSteps / totalStepCount) * 100) : 0;
    const effectiveStatus = (isConfigSkipped && stageSteps.length === 0) ? "skipped" : status;

    return { ...def, stageSteps, status: effectiveStatus, isConfigSkipped, totalStepCost, totalStepTime, progressPercent, doneSteps, totalStepCount };
  });

  return (
    <div className="card">
      {/* Header */}
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <div className="flex items-center gap-2">
          <Rocket className="h-4 w-4 text-blue-600" />
          <h3 className="text-sm font-semibold text-slate-800">
            Pipeline Stages
          </h3>
          {/* Pause reason inline hint */}
          {isPipelinePaused && pauseReason?.detail && (
            <span className="text-[10px] text-amber-600 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 font-medium truncate max-w-xs">
              {pauseReason.detail}
            </span>
          )}
        </div>
        <button
          onClick={() => { setExpanded(!expanded); if (expanded) setSelectedStage(null); }}
          className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700 transition-colors rounded-md px-2 py-1 hover:bg-slate-50"
        >
          {expanded ? "Timeline" : "Detailed"}
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {/* Content area */}
      <div className="px-4 pb-4 pt-1">
        {!expanded ? (
          /* ── Compact horizontal timeline view ── */
          <>
            <HorizontalTimeline
              stageData={stageData}
              selectedStage={selectedStage}
              setSelectedStage={setSelectedStage}
            />

            {/* Selected stage details (below timeline) */}
            {selectedStage && (() => {
              const stage = stageData.find((s) => s.id === selectedStage);
              if (!stage || stage.stageSteps.length === 0) return null;
              return (
                <div className="mt-3 pt-3 border-t border-slate-100 space-y-2">
                  <div className="flex items-center gap-2">
                    <stage.icon className="h-3.5 w-3.5 text-slate-500" />
                    <span className="text-xs font-semibold text-slate-700">
                      {stage.label}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {stage.stageSteps.length} step{stage.stageSteps.length > 1 ? "s" : ""}
                    </span>
                    {statusStyles[stage.status].badge && (
                      <span className={clsx("text-[9px] px-1.5 py-0.5 rounded-full font-medium border", statusStyles[stage.status].badge)}>
                        {statusStyles[stage.status].badgeText}
                      </span>
                    )}
                  </div>
                  {stage.stageSteps.map((step) => (
                    <div key={step.key}>
                      <StepDetail step={step} isPipelinePaused={isPipelinePaused} />
                      {step.sessionId && (
                        <SessionPanel
                          sessionId={step.sessionId}
                          isActive={!isPipelinePaused && step.status === "in_progress"}
                          stepName={step.name}
                        />
                      )}
                    </div>
                  ))}
                </div>
              );
            })()}
          </>
        ) : (
          /* ── Detailed vertical list view ── */
          <VerticalStageList
            stageData={stageData}
            selectedStage={selectedStage}
            setSelectedStage={setSelectedStage}
            isPipelinePaused={isPipelinePaused}
          />
        )}
      </div>

      {/* No pipeline data */}
      {!pipeline && !pipelineRunning && (
        <div className="px-4 pb-4 text-xs text-slate-400 text-center">
          No pipeline run data. Start the pipeline to see stage progress.
        </div>
      )}
    </div>
  );
}
