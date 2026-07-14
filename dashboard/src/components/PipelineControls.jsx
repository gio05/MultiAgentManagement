import { useState, useEffect, useCallback } from "react";
import { clsx } from "clsx";
import {
  Play,
  Pause,
  Square,
  RotateCcw,
  Shuffle,
  Settings2,
  ChevronDown,
  ChevronUp,
  Loader2,
  AlertCircle,
  Lock,
  Unlock,
  Archive,
  Save,
  FolderPlus,
  FilePlus2,
  X,
  CheckCircle2,
  FolderInput,
  Timer,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

/**
 * PipelineControls — redesigned with clear visual grouping
 *
 * Structure:
 *   Section 1 — Status + primary actions (start/stop/pause/resume) [orchestrated only]
 *   Section 2 — Configuration (collapsible) [orchestrated only]
 *   Section 3 — Project actions (Save / Save As / New Project) [both modes]
 */
export default function PipelineControls() {
  const {
    pipelineRunning,
    startPipeline,
    stopPipeline,
    pausePipeline,
    resumePipeline,
    archiveProject,
    saveProject,
    newProject,
    currentProject,
    inputsValid,
    setView,
    state: runtimeState,
    projectMode,
    cronRunning,
  } = usePipeline();

  const isCron = projectMode === "cron";

  const [actionPending, setActionPending] = useState(null);
  const [freshStart, setFreshStart] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [showSaveAsForm, setShowSaveAsForm] = useState(false);
  const [saveAsName, setSaveAsName] = useState("");
  const [showNewProjectForm, setShowNewProjectForm] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [projectActionError, setProjectActionError] = useState(null);
  const [projectSuccessMsg, setProjectSuccessMsg] = useState(null);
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

  // Project context
  const projectEmpty = currentProject?.isEmpty ?? true;
  const sourceArchive = currentProject?.sourceArchive || null;
  const hasSource = !!sourceArchive;

  // In cron mode, consider "running" as the cron scheduler running
  const isRunning = isCron ? cronRunning : pipelineRunning;

  // Auto-dismiss success message
  useEffect(() => {
    if (projectSuccessMsg) {
      const t = setTimeout(() => setProjectSuccessMsg(null), 3000);
      return () => clearTimeout(t);
    }
  }, [projectSuccessMsg]);

  useEffect(() => {
    if (hasExistingState && !freshStart && !pipelineRunning) {
      setOptions({
        toStage: existingConfig.toStage != null ? String(existingConfig.toStage) : "",
        auditCycles: existingConfig.auditCycles != null ? String(existingConfig.auditCycles) : "",
        model: existingConfig.model ?? "",
        noRefine: existingConfig.refineMode === "disabled",
        skipStages: (existingConfig.skipStages ?? []).join(","),
      });
    }
  }, [hasExistingState, freshStart, pipelineRunning, existingConfig]);

  const canResume = !pipelineRunning && (
    pipelineStatus === "paused_user" ||
    pipelineStatus === "interrupted" ||
    pipelineStatus === "failed" ||
    pipelineStatus === "pending_approval"
  );

  const currentTask = runtimeState?.currentTask || null;

  const handleAction = async (action, fn, payload) => {
    setActionPending(action);
    try {
      await fn(payload);
    } finally {
      setTimeout(() => setActionPending(null), 500);
    }
  };

  // ── Save: overwrite source archive in-place ──
  const handleSave = useCallback(async () => {
    if (!sourceArchive) return;
    setProjectActionError(null);
    setActionPending("save");
    try {
      const result = await saveProject(sourceArchive);
      if (result.success) {
        setProjectSuccessMsg("Saved");
      } else {
        setProjectActionError(result.error || "Save failed");
      }
    } catch (err) {
      setProjectActionError(err.message);
    } finally {
      setActionPending(null);
    }
  }, [sourceArchive, saveProject]);

  // ── Save As: create a new archive, keep working ──
  const handleSaveAs = useCallback(async () => {
    setProjectActionError(null);
    setActionPending("save-as");
    try {
      const result = await archiveProject(saveAsName || undefined, { keepWorkspace: true });
      if (result.success) {
        setProjectSuccessMsg("Saved as new archive");
        setShowSaveAsForm(false);
        setSaveAsName("");
      } else {
        setProjectActionError(result.error || "Save failed");
      }
    } catch (err) {
      setProjectActionError(err.message);
    } finally {
      setActionPending(null);
    }
  }, [archiveProject, saveAsName]);

  // ── New Project: reset workspace with optional title ──
  const handleNewProject = useCallback(async () => {
    setProjectActionError(null);
    setActionPending("new-project");
    try {
      const opts = {};
      if (newProjectTitle.trim()) opts.title = newProjectTitle.trim();
      const result = await newProject(opts);
      if (result.success) {
        setProjectSuccessMsg("New project created");
        setShowNewProjectForm(false);
        setNewProjectTitle("");
      } else {
        setProjectActionError(result.error || "Failed to create new project");
      }
    } catch (err) {
      setProjectActionError(err.message);
    } finally {
      setActionPending(null);
    }
  }, [newProject, newProjectTitle]);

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

  const statusBadge = pipelineStatus ? (
    <span className={clsx(
      "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
      pipelineRunning ? "bg-emerald-100 text-emerald-700" :
      pipelineStatus === "completed" ? "bg-blue-100 text-blue-700" :
      pipelineStatus === "paused_user" ? "bg-amber-100 text-amber-700" :
      pipelineStatus === "pending_approval" ? "bg-violet-100 text-violet-700" :
      pipelineStatus === "failed" || pipelineStatus === "interrupted" ? "bg-red-100 text-red-700" :
      "bg-slate-100 text-slate-500"
    )}>
      {pipelineRunning ? "Running" : pipelineStatus.replace(/_/g, " ")}
    </span>
  ) : null;

  return (
    <div className="space-y-3">
      {/* ── Section 1: Actions (orchestrated mode only) ── */}
      {!isCron && (
        <div className="card overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-800">Controls</h3>
              {statusBadge}
            </div>
          </div>

          {/* Current task indicator */}
          {currentTask && (
            <div className="px-4 py-2 border-b border-slate-50 bg-slate-50/30">
              <div className="text-[10px] text-slate-400 truncate">
                Task: <span className="font-mono text-slate-600">{currentTask}</span>
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="p-4 space-y-3">
            {pipelineRunning ? (
              /* ── Running state ── */
              <div className="flex gap-2">
                <button
                  onClick={() => handleAction("pause", pausePipeline)}
                  disabled={!!actionPending}
                  className="btn-warning flex-1"
                  title="Pause the pipeline gracefully at the next checkpoint"
                >
                  {actionPending === "pause" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Pause className="h-4 w-4" />
                  )}
                  Pause
                </button>
                <button
                  onClick={() => handleAction("stop", stopPipeline)}
                  disabled={!!actionPending}
                  className="btn-danger flex-1"
                  title="Stop and abort the pipeline"
                >
                  {actionPending === "stop" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Square className="h-4 w-4" />
                  )}
                  Stop
                </button>
              </div>
            ) : (
              /* ── Idle state ── */
              <div className="space-y-2">
                {/* Input validation warning */}
                {!inputsValid && !options.skipStages?.includes("1") && (
                  <button
                    onClick={() => setView("input")}
                    className="flex w-full items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700 hover:bg-amber-100 transition-colors"
                  >
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span className="flex-1 text-left">Fill required inputs first</span>
                  </button>
                )}

                {/* Primary action buttons */}
                <div className="flex gap-2">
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
                      "flex-1",
                      inputsValid ? "btn-success" : "btn-ghost opacity-60"
                    )}
                    title={freshStart ? "Start fresh — existing state will be discarded" : "Start pipeline"}
                  >
                    {actionPending === "start" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    {freshStart ? "Fresh Start" : "Start"}
                  </button>

                  {canResume && !freshStart && (
                    <button
                      onClick={() => handleAction("resume", resumePipeline, buildOptions())}
                      disabled={!!actionPending}
                      className="btn-primary flex-1"
                      title="Resume from where the pipeline paused"
                    >
                      {actionPending === "resume" ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <RotateCcw className="h-4 w-4" />
                      )}
                      Resume
                    </button>
                  )}
                </div>

                {/* Toggle row: Fresh Start */}
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setFreshStart((v) => !v)}
                    className={clsx(
                      "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors flex-1",
                      freshStart
                        ? "border-orange-300 bg-orange-50 text-orange-700 hover:bg-orange-100"
                        : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                    )}
                    title={freshStart ? "Fresh Start is ON — will discard existing state" : "Toggle Fresh Start"}
                  >
                    <Shuffle className="h-3.5 w-3.5" />
                    Fresh Start
                  </button>

                  {/* Config toggle */}
                  <button
                    onClick={() => setShowConfig((v) => !v)}
                    className={clsx(
                      "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                      showConfig
                        ? "border-blue-300 bg-blue-50 text-blue-700"
                        : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                    )}
                    title="Pipeline configuration"
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    Config
                    {showConfig ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Section 2: Config panel (collapsible, orchestrated only) ── */}
      {!isCron && showConfig && !pipelineRunning && (
        <div className="card overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/50">
            <div className="flex items-center gap-2">
              <Settings2 className="h-3.5 w-3.5 text-slate-400" />
              <span className="text-xs font-semibold text-slate-600">Configuration</span>
            </div>
          </div>

          <div className="p-4 space-y-3">
            {/* Read-only / editable banner */}
            {!configEditable ? (
              <div className="flex items-center gap-2 rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-500">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Config is read-only — loaded from last run.{" "}
                  <button
                    onClick={() => setFreshStart(true)}
                    className="font-semibold text-slate-700 underline underline-offset-2 hover:text-orange-600"
                  >
                    Enable Fresh Start
                  </button>{" "}
                  to edit.
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-emerald-600">
                <Unlock className="h-3.5 w-3.5" />
                <span>Config is editable{freshStart ? " (Fresh Start mode)" : ""}.</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Run to Stage</span>
                <input
                  type="number" min="1" max="6" className="input"
                  disabled={!configEditable}
                  value={options.toStage}
                  onChange={(e) => setOptions({ ...options, toStage: e.target.value })}
                  placeholder="All"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Audit Cycles</span>
                <input
                  type="number" min="1" max="5" className="input"
                  disabled={!configEditable}
                  value={options.auditCycles}
                  onChange={(e) => setOptions({ ...options, auditCycles: e.target.value })}
                  placeholder="2"
                />
              </label>
              <label className="space-y-1 col-span-2">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Skip Stages</span>
                <input
                  type="text" className="input"
                  disabled={!configEditable}
                  value={options.skipStages}
                  onChange={(e) => setOptions({ ...options, skipStages: e.target.value })}
                  placeholder="e.g. 3,5"
                />
              </label>
              <label className="space-y-1 col-span-2">
                <span className="text-[10px] font-semibold uppercase text-slate-400">Model Override</span>
                <input
                  type="text" className="input"
                  disabled={!configEditable}
                  value={options.model}
                  onChange={(e) => setOptions({ ...options, model: e.target.value })}
                  placeholder="e.g. openrouter/anthropic/claude-sonnet-4"
                />
              </label>
            </div>

            {/* Toggles */}
            <label className={clsx(
              "flex items-center gap-2 text-xs cursor-pointer",
              configEditable ? "text-slate-600" : "text-slate-400 cursor-not-allowed"
            )}>
              <input
                type="checkbox"
                disabled={!configEditable}
                checked={options.noRefine}
                onChange={(e) => setOptions({ ...options, noRefine: e.target.checked })}
                className="h-3.5 w-3.5 rounded border-slate-300 bg-white text-blue-600 focus:ring-blue-500 focus:ring-offset-0 disabled:opacity-50"
              />
              Skip Audit + Refine (--no-refine)
            </label>
          </div>
        </div>
      )}

      {/* ── Cron mode info badge (replaces Sections 1 & 2 in cron mode) ── */}
      {isCron && (
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Timer className="h-3.5 w-3.5 text-violet-500" />
              <h3 className="text-sm font-semibold text-slate-800">Mode</h3>
              <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide bg-violet-100 text-violet-700">
                cron
              </span>
            </div>
          </div>
          <div className="px-4 py-3">
            <p className="text-xs text-slate-500">
              This project uses a scheduled cron pipeline. Use the Cron Controls on the dashboard to start, pause, or stop the scheduler.
            </p>
          </div>
        </div>
      )}

      {/* ── Section 3: Project Actions (Save / Save As / New Project) ── */}
      {!isRunning && !projectEmpty && (
        <div className="card overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/50">
            <div className="flex items-center gap-2">
              <FolderInput className="h-3.5 w-3.5 text-slate-400" />
              <span className="text-xs font-semibold text-slate-600">Project</span>
              {hasSource && (
                <span className="text-[10px] text-slate-400 truncate flex-1 min-w-0 text-right">saved</span>
              )}
            </div>
          </div>

          <div className="p-4 space-y-3">
            {/* Success / Error feedback */}
            {projectSuccessMsg && (
              <div className="flex items-center gap-2 rounded-md bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {projectSuccessMsg}
              </div>
            )}
            {projectActionError && (
              <div className="flex items-center gap-2 rounded-md bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="flex-1 min-w-0 truncate">{projectActionError}</span>
                <button onClick={() => setProjectActionError(null)} className="text-red-400 hover:text-red-600 shrink-0">
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* Action buttons row */}
            <div className="flex items-center gap-2 flex-wrap">
              {/* Save (overwrite source archive) — only shown if loaded from archive */}
              {hasSource && (
                <button
                  onClick={handleSave}
                  disabled={!!actionPending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 transition-colors disabled:opacity-50"
                  title={`Save to archive: ${sourceArchive}`}
                >
                  {actionPending === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  Save
                </button>
              )}

              {/* Save As — creates new archive, keeps working */}
              <button
                onClick={() => {
                  setShowSaveAsForm((v) => !v);
                  setSaveAsName("");
                  setProjectActionError(null);
                }}
                disabled={!!actionPending}
                className={clsx(
                  "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                  showSaveAsForm
                    ? "border-blue-300 bg-blue-50 text-blue-700"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-700"
                )}
                title="Save as a new archive"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                {hasSource ? "Save As" : "Save"}
              </button>

              {/* New Project */}
              <button
                onClick={() => setShowNewProjectForm((v) => !v)}
                disabled={!!actionPending}
                className={clsx(
                  "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                  showNewProjectForm
                    ? "border-blue-300 bg-blue-50 text-blue-700"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-700"
                )}
                title="Start a new project"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                New Project
              </button>
            </div>

            {/* Save As inline form */}
            {showSaveAsForm && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={saveAsName}
                  onChange={(e) => setSaveAsName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSaveAs()}
                  placeholder="name (optional)…"
                  className="h-7 flex-1 min-w-0 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-700 placeholder:text-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-400"
                  autoFocus
                />
                <button
                  onClick={handleSaveAs}
                  disabled={actionPending === "save-as"}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 transition-colors disabled:opacity-50 shrink-0"
                >
                  {actionPending === "save-as" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />}
                  Save
                </button>
                <button
                  onClick={() => { setShowSaveAsForm(false); setSaveAsName(""); }}
                  className="text-slate-400 hover:text-slate-600 shrink-0 p-1"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* New Project form */}
            {showNewProjectForm && (
              <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50/50 px-3 py-2.5">
                {/* Warning if workspace has content */}
                {!projectEmpty && (
                  <div className="flex items-center gap-1.5 text-[11px] text-amber-600">
                    <AlertCircle className="h-3 w-3 shrink-0" />
                    <span>Unsaved changes will be lost</span>
                  </div>
                )}
                {/* Title input + action buttons */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newProjectTitle}
                    onChange={(e) => setNewProjectTitle(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleNewProject()}
                    placeholder="Project title (optional)…"
                    className="h-7 flex-1 min-w-0 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-700 placeholder:text-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-400"
                    autoFocus
                  />
                  <button
                    onClick={handleNewProject}
                    disabled={!!actionPending}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 transition-colors disabled:opacity-50 shrink-0"
                  >
                    {actionPending === "new-project" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FilePlus2 className="h-3.5 w-3.5" />
                    )}
                    Create
                  </button>
                  <button
                    onClick={() => { setShowNewProjectForm(false); setNewProjectTitle(""); }}
                    className="text-slate-400 hover:text-slate-600 shrink-0 p-1"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
