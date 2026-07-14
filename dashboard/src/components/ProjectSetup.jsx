/**
 * ProjectSetup — Project onboarding & reconfiguration UI
 *
 * Context-aware: adapts its display based on the current workspace state.
 *
 *   Empty workspace → Full onboarding flow ("What's your project?")
 *   Inputs valid    → "Project configured" state with quick actions
 *   Has content     → Reconfigure option with note about existing project
 *
 * Modes:
 *   Orchestrated — AI plans & runs a multi-stage pipeline (existing)
 *   Cron         — User describes a fixed pipeline; runs on a schedule
 */

import { useState, useRef, useEffect } from "react";
import { clsx } from "clsx";
import {
  Sparkles,
  ChevronDown,
  ChevronUp,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Play,
  ArrowRight,
  ArrowLeft,
  Pencil,
  FolderOpen,
  FileEdit,
  RotateCcw,
  Workflow,
  FilePlus2,
  Info,
  Timer,
  Clock,
  Repeat,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";
import { api } from "../lib/api";

// ─── Placeholder copy ────────────────────────────────────────────────────────

const DESCRIPTION_PLACEHOLDER = `Describe your project in plain language. For example:

"Grow my travel blog's organic traffic by 50% in Q2 by publishing 50 SEO-optimised posts, building a content calendar, and distributing posts across Instagram and TikTok. The blog is at https://the-world-traveler.com — I built it with PHP and I have an API endpoint to create posts."

The more detail you provide, the better the plan will be.`;

const RESOURCES_PLACEHOLDER = `List tools, platforms, and services available to you. For example:
- My blog at https://example.com (PHP, custom /api/createBlog endpoint)
- Instagram business account @myhandle
- Buffer account for scheduling (API key available)
- Ahrefs for keyword research`;

const CONSTRAINTS_PLACEHOLDER = `Any limits or restrictions? For example:
- Budget: $200/month
- Timeline: Must complete by June 30
- No paid ads — organic only
- Only English content`;

const REFERENCES_PLACEHOLDER = `Competitor sites, reference docs, style guides, or examples:
- https://competitor.com (inspiration)
- Brand voice: friendly, authoritative, practical
- Target keywords: travel tips, budget travel, solo travel`;

const CRON_DESCRIPTION_PLACEHOLDER = `Describe the pipeline you want to run on a schedule. For example:

"Every 6 hours, check my RSS feeds for new articles, summarize the top 5, generate social media posts for each, and publish them to Buffer. Input: RSS feed URLs from feeds.txt. Output: Published social posts and a daily summary report."

Include what happens at each step, inputs/outputs, and how often it should run.`;

const CRON_SCHEDULE_OPTIONS = [
  { value: "every-30-min",    label: "Every 30 minutes",          cron: "*/30 * * * *" },
  { value: "every-hour",      label: "Every hour",                cron: "0 * * * *" },
  { value: "every-3-hours",   label: "Every 3 hours",             cron: "0 */3 * * *" },
  { value: "every-6-hours",   label: "Every 6 hours",             cron: "0 */6 * * *" },
  { value: "every-12-hours",  label: "Every 12 hours",            cron: "0 */12 * * *" },
  { value: "daily-midnight",  label: "Once a day (midnight)",     cron: "0 0 * * *" },
  { value: "daily-9am",       label: "Once a day (9 AM)",         cron: "0 9 * * *" },
  { value: "weekly-monday",   label: "Once a week (Monday)",      cron: "0 0 * * 1" },
  { value: "custom",          label: "Custom cron expression",    cron: null },
];

// ─── Step indicators ─────────────────────────────────────────────────────────

function Step({ number, label, active, done }) {
  return (
    <div className="flex items-center gap-2">
      <div
        className={clsx(
          "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-colors",
          done
            ? "bg-emerald-500 text-white"
            : active
              ? "bg-blue-600 text-white"
              : "bg-slate-100 text-slate-400"
        )}
      >
        {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : number}
      </div>
      <span
        className={clsx(
          "text-xs font-medium",
          done ? "text-emerald-600" : active ? "text-slate-800" : "text-slate-400"
        )}
      >
        {label}
      </span>
    </div>
  );
}

// ─── Mode Selector ──────────────────────────────────────────────────────────

function ModeSelector({ selected, onSelect }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {/* Orchestrated mode card */}
      <button
        onClick={() => onSelect("orchestrated")}
        className={clsx(
          "relative flex flex-col gap-3 rounded-xl border-2 p-5 text-left transition-all",
          selected === "orchestrated"
            ? "border-blue-500 bg-blue-50/50 ring-2 ring-blue-200"
            : "border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50/20"
        )}
      >
        <div className="flex items-center gap-3">
          <div className={clsx(
            "flex h-10 w-10 items-center justify-center rounded-xl",
            selected === "orchestrated" ? "bg-blue-100" : "bg-slate-100"
          )}>
            <Workflow className={clsx("h-5 w-5", selected === "orchestrated" ? "text-blue-600" : "text-slate-500")} />
          </div>
          <div>
            <p className={clsx("text-sm font-semibold", selected === "orchestrated" ? "text-blue-900" : "text-slate-800")}>
              Orchestrated
            </p>
            <p className="text-[11px] text-slate-500">AI-planned pipeline</p>
          </div>
        </div>
        <p className="text-xs text-slate-500 leading-relaxed">
          Describe your project and the AI generates a full plan with multiple stages,
          task boards, and adaptive execution. Best for complex, one-off projects.
        </p>
        {selected === "orchestrated" && (
          <div className="absolute top-2 right-2">
            <CheckCircle2 className="h-5 w-5 text-blue-500" />
          </div>
        )}
      </button>

      {/* Cron mode card */}
      <button
        onClick={() => onSelect("cron")}
        className={clsx(
          "relative flex flex-col gap-3 rounded-xl border-2 p-5 text-left transition-all",
          selected === "cron"
            ? "border-violet-500 bg-violet-50/50 ring-2 ring-violet-200"
            : "border-slate-200 bg-white hover:border-violet-300 hover:bg-violet-50/20"
        )}
      >
        <div className="flex items-center gap-3">
          <div className={clsx(
            "flex h-10 w-10 items-center justify-center rounded-xl",
            selected === "cron" ? "bg-violet-100" : "bg-slate-100"
          )}>
            <Timer className={clsx("h-5 w-5", selected === "cron" ? "text-violet-600" : "text-slate-500")} />
          </div>
          <div>
            <p className={clsx("text-sm font-semibold", selected === "cron" ? "text-violet-900" : "text-slate-800")}>
              Scheduled (Cron)
            </p>
            <p className="text-[11px] text-slate-500">Fixed pipeline on a timer</p>
          </div>
        </div>
        <p className="text-xs text-slate-500 leading-relaxed">
          Define a fixed sequence of steps that runs on a schedule forever (or up to N runs).
          Great for recurring tasks like content publishing, monitoring, or data processing.
        </p>
        {selected === "cron" && (
          <div className="absolute top-2 right-2">
            <CheckCircle2 className="h-5 w-5 text-violet-500" />
          </div>
        )}
      </button>
    </div>
  );
}

// ─── Cron Setup Form ────────────────────────────────────────────────────────

function CronSetupForm({ onCancel, onBack, initialValues }) {
  const {
    setView,
    refreshData,
    fetchCurrentProject,
    setupCronPipeline,
    startCronPipeline,
    currentProject,
  } = usePipeline();

  const isEmpty = currentProject?.isEmpty ?? true;
  const displayName = currentProject?.displayName || null;

  // Pre-fill from initialValues (when reconfiguring an existing pipeline)
  const iv = initialValues || {};
  const existingCron = iv.schedule?.cron || "";
  const matchingPreset = CRON_SCHEDULE_OPTIONS.find(o => o.cron === existingCron && o.value !== "custom");

  // Form state
  const [description, setDescription] = useState(iv.user_description || iv.description || "");
  const [schedulePreset, setSchedulePreset] = useState(
    matchingPreset ? matchingPreset.value : existingCron ? "custom" : "every-6-hours"
  );
  const [customCron, setCustomCron] = useState(matchingPreset ? "" : existingCron || "");
  const [maxRuns, setMaxRuns] = useState(
    iv.schedule?.max_runs ? String(iv.schedule.max_runs) : ""
  );
  const [autoStart, setAutoStart] = useState(true);

  // Async state
  const [phase, setPhase] = useState("idle"); // idle | generating | starting | done | error
  const [errorMsg, setErrorMsg] = useState("");

  const descRef = useRef(null);

  useEffect(() => {
    descRef.current?.focus();
  }, []);

  // Resolve the actual cron expression from the selected preset
  const getScheduleCron = () => {
    if (schedulePreset === "custom") return customCron;
    const preset = CRON_SCHEDULE_OPTIONS.find(o => o.value === schedulePreset);
    return preset?.cron || "";
  };

  const schedule = getScheduleCron();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!description.trim() || !schedule.trim()) return;

    setPhase("generating");
    setErrorMsg("");

    try {
      const result = await setupCronPipeline({
        description: description.trim(),
        schedule: schedule.trim(),
        maxRuns: maxRuns ? parseInt(maxRuns) : undefined,
      });

      if (!result.success) {
        throw new Error(result.error || "Failed to generate pipeline definition");
      }

      if (autoStart) {
        setPhase("starting");
        const startResult = await startCronPipeline({});
        if (!startResult.success) {
          throw new Error(startResult.error || "Cron pipeline failed to start");
        }
      }

      setPhase("done");
    } catch (err) {
      setErrorMsg(err.message);
      setPhase("error");
    }
  };

  // Done state
  if (phase === "done") {
    return (
      <div className="flex flex-col items-center gap-6 py-12 px-4">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-violet-100">
          <CheckCircle2 className="h-8 w-8 text-violet-500" />
        </div>
        <div className="text-center space-y-1">
          <h2 className="text-xl font-semibold text-slate-800">
            {autoStart ? "Cron pipeline started!" : "Pipeline configured!"}
          </h2>
          <p className="text-sm text-slate-500 max-w-sm">
            {autoStart
              ? "Your pipeline definition has been generated and the cron scheduler is now running."
              : "Your pipeline definition is ready. Start the cron scheduler whenever you're ready."}
          </p>
        </div>
        <div className="flex gap-3">
          <button onClick={() => setView("dashboard")} className="btn-primary">
            <Repeat className="h-4 w-4" />
            View Dashboard
          </button>
        </div>
      </div>
    );
  }

  const isGenerating = phase === "generating";
  const isStarting = phase === "starting";
  const isBusy = isGenerating || isStarting;
  const canSubmit = description.trim().length > 20 && schedule.trim().length > 0 && !isBusy;

  return (
    <div className="max-w-2xl mx-auto space-y-6 py-4">
      {/* Header */}
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          {onBack && (
            <button
              onClick={onBack}
              disabled={isBusy}
              className="btn-ghost p-1.5"
              title="Back to mode selection"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Timer className="h-6 w-6 text-violet-500" />
            {isEmpty ? "Set up scheduled pipeline" : "Reconfigure cron pipeline"}
          </h1>
        </div>
        <p className="text-sm text-slate-500">
          Describe what should happen at each step — the AI will generate a structured pipeline definition
          that runs on the schedule you choose.
        </p>
      </div>

      {/* Existing project notice */}
      {!isEmpty && displayName && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
          <Info className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-700 space-y-1">
            <p>
              <span className="font-semibold">{displayName}</span> is currently loaded.
              This will switch the project to cron mode and overwrite the pipeline definition.
            </p>
            {onCancel && (
              <button
                onClick={onCancel}
                className="font-medium underline underline-offset-2 hover:text-amber-900"
              >
                Cancel and go back
              </button>
            )}
          </div>
        </div>
      )}

      {/* Progress steps */}
      <div className="flex items-center gap-4">
        <Step number="1" label="Describe" active={!isBusy} done={isBusy || phase === "done"} />
        <div className="h-px flex-1 bg-slate-200" />
        <Step number="2" label="Generate definition" active={isGenerating} done={isStarting || phase === "done"} />
        <div className="h-px flex-1 bg-slate-200" />
        <Step number="3" label="Start scheduler" active={isStarting} done={phase === "done"} />
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Pipeline description */}
        <div className="card p-4 space-y-2 border-2 border-violet-100 focus-within:border-violet-300 transition-colors">
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
            Pipeline Description <span className="text-red-400">*</span>
          </label>
          <textarea
            ref={descRef}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={isBusy}
            placeholder={CRON_DESCRIPTION_PLACEHOLDER}
            className="w-full bg-transparent text-sm text-slate-800 placeholder:text-slate-300 resize-none outline-none leading-relaxed disabled:opacity-50"
            rows={7}
          />
          <div className="flex items-center justify-between pt-1">
            <span className="text-[10px] text-slate-300">
              {description.length} chars · min 20
            </span>
            {description.trim().length > 0 && description.trim().length < 20 && (
              <span className="text-[10px] text-amber-500">A bit short — add more detail</span>
            )}
          </div>
        </div>

        {/* Schedule selection */}
        <div className="card p-4 space-y-3">
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
            Schedule <span className="text-red-400">*</span>
          </label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {CRON_SCHEDULE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setSchedulePreset(opt.value)}
                disabled={isBusy}
                className={clsx(
                  "rounded-lg border px-3 py-2 text-xs font-medium transition-colors text-left",
                  schedulePreset === opt.value
                    ? "border-violet-400 bg-violet-50 text-violet-700"
                    : "border-slate-200 bg-white text-slate-600 hover:border-violet-300 hover:bg-violet-50/30",
                  isBusy && "opacity-50 cursor-not-allowed"
                )}
              >
                <div className="flex items-center gap-1.5">
                  <Clock className="h-3 w-3 shrink-0" />
                  {opt.label}
                </div>
              </button>
            ))}
          </div>
          {schedulePreset === "custom" && (
            <input
              type="text"
              value={customCron}
              onChange={(e) => setCustomCron(e.target.value)}
              disabled={isBusy}
              placeholder="e.g. */15 * * * * (every 15 minutes)"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 placeholder:text-slate-300 focus:border-violet-300 focus:outline-none focus:ring-2 focus:ring-violet-100 font-mono disabled:opacity-50 transition-colors"
            />
          )}
          {schedule && schedulePreset !== "custom" && (
            <p className="text-[10px] text-slate-400 font-mono">
              Cron: <span className="text-slate-500">{schedule}</span>
            </p>
          )}
        </div>

        {/* Max runs (optional) */}
        <div className="flex items-center gap-4">
          <label className="space-y-1 flex-1">
            <span className="text-[10px] font-semibold uppercase text-slate-400">
              Max Runs <span className="normal-case font-normal text-slate-300">(optional — blank = unlimited)</span>
            </span>
            <input
              type="number"
              min="1"
              value={maxRuns}
              onChange={(e) => setMaxRuns(e.target.value)}
              disabled={isBusy}
              placeholder="Unlimited"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 placeholder:text-slate-300 focus:border-violet-300 focus:outline-none focus:ring-2 focus:ring-violet-100 disabled:opacity-50 transition-colors"
            />
          </label>
        </div>

        {/* Error message */}
        {phase === "error" && (
          <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">Something went wrong</p>
              <p className="mt-0.5 text-xs text-red-500">{errorMsg}</p>
            </div>
          </div>
        )}

        {/* Generating status */}
        {isBusy && (
          <div className="flex items-center gap-3 rounded-lg border border-violet-100 bg-violet-50 px-4 py-3 text-sm text-violet-700">
            <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            <span>
              {isGenerating
                ? "AI is generating your pipeline definition…"
                : "Starting the cron scheduler…"}
            </span>
          </div>
        )}

        {/* Bottom row: Auto-start toggle + Submit */}
        <div className="flex items-center justify-between gap-4 pt-1">
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <div
              onClick={() => !isBusy && setAutoStart((v) => !v)}
              className={clsx(
                "relative h-5 w-9 rounded-full transition-colors",
                autoStart ? "bg-violet-500" : "bg-slate-200",
                isBusy ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
              )}
            >
              <div
                className={clsx(
                  "absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform",
                  autoStart ? "translate-x-4" : "translate-x-0.5"
                )}
              />
            </div>
            <span className="text-xs text-slate-600 select-none">
              Auto-start scheduler after setup
            </span>
          </label>

          <div className="flex items-center gap-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={isBusy}
                className="btn-ghost text-sm"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={!canSubmit}
              className={clsx(
                "flex items-center gap-2 rounded-xl px-6 py-2.5 text-sm font-semibold transition-all",
                canSubmit
                  ? "bg-violet-600 text-white hover:bg-violet-700 shadow-sm hover:shadow-md active:scale-95"
                  : "bg-slate-100 text-slate-300 cursor-not-allowed"
              )}
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowRight className="h-4 w-4" />
              )}
              {isGenerating
                ? "Generating…"
                : isStarting
                  ? "Starting…"
                  : autoStart
                    ? "Generate & Start"
                    : "Generate Pipeline"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ─── Already Configured View ─────────────────────────────────────────────────

function ConfiguredView() {
  const {
    currentProject,
    inputsValid,
    pipelineRunning,
    startPipeline,
    setView,
    pipeline,
    projectMode,
    cronRunning,
    cronPaused,
    cronDefinition,
    startCronPipeline,
  } = usePipeline();

  const displayName = currentProject?.displayName || "Current Project";
  const hasPlan = currentProject?.hasPlan ?? false;
  const pipelineStatus = currentProject?.pipelineStatus || pipeline?.status || null;
  const totalTasks = currentProject?.totalTasks || 0;
  const isCron = projectMode === "cron";

  const [reconfigure, setReconfigure] = useState(false);  // false | "same" | "switch"
  const [actionPending, setActionPending] = useState(null);

  // If user wants to reconfigure, show the form (with or without mode selector)
  if (reconfigure === "switch") {
    // Show mode selector → then the chosen form
    return <SetupFormWithModeSelector />;
  }
  if (reconfigure === "same") {
    if (isCron) {
      return <CronSetupForm onCancel={() => setReconfigure(false)} initialValues={cronDefinition} />;
    }
    return <SetupForm onCancel={() => setReconfigure(false)} />;
  }

  const canStart = isCron
    ? !cronRunning
    : inputsValid && !pipelineRunning;
  const canResume = !isCron && !pipelineRunning && (
    pipelineStatus === "paused_user" ||
    pipelineStatus === "interrupted" ||
    pipelineStatus === "in_progress" ||
    pipelineStatus === "failed"
  );

  const handleStart = async () => {
    setActionPending("start");
    try {
      if (isCron) {
        await startCronPipeline({});
      } else {
        await startPipeline({});
      }
    } finally {
      setTimeout(() => setActionPending(null), 500);
    }
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6 py-8">
      {/* Header */}
      <div className="flex flex-col items-center gap-4 text-center">
        <div className={clsx(
          "flex h-16 w-16 items-center justify-center rounded-2xl ring-1",
          isCron ? "bg-violet-50 ring-violet-100" : "bg-emerald-50 ring-emerald-100"
        )}>
          {isCron
            ? <Timer className="h-8 w-8 text-violet-500" />
            : <CheckCircle2 className="h-8 w-8 text-emerald-500" />
          }
        </div>
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-slate-900">Project Ready</h1>
          <p className="text-sm text-slate-500 max-w-md">
            <span className="font-medium text-slate-700">{displayName}</span>
            {" "}is configured
            {isCron && (
              <span className="inline-flex items-center gap-1 ml-1 text-violet-600">
                <Timer className="h-3 w-3" /> cron mode
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Status cards */}
      <div className={clsx("grid grid-cols-1 gap-3", isCron ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
        {isCron ? (
          <>
            {/* Cron: Pipeline Definition */}
            <div className="card p-4 text-center space-y-1">
              <div className="flex justify-center">
                <Workflow className={clsx("h-5 w-5", cronDefinition ? "text-violet-500" : "text-slate-400")} />
              </div>
              <p className="text-xs font-semibold text-slate-700">Pipeline</p>
              <p className={clsx("text-[11px]", cronDefinition ? "text-violet-600" : "text-slate-400")}>
                {cronDefinition
                  ? `${cronDefinition.steps?.length || 0} step${(cronDefinition.steps?.length || 0) !== 1 ? "s" : ""} defined`
                  : "Not yet generated"}
              </p>
            </div>
            {/* Cron: Schedule */}
            <div className="card p-4 text-center space-y-1">
              <div className="flex justify-center">
                <Clock className={clsx("h-5 w-5", cronRunning ? "text-emerald-500" : cronPaused ? "text-amber-500" : "text-slate-400")} />
              </div>
              <p className="text-xs font-semibold text-slate-700">Scheduler</p>
              <p className={clsx("text-[11px]",
                cronRunning ? "text-emerald-600" : cronPaused ? "text-amber-600" : "text-slate-400"
              )}>
                {cronRunning ? "Running" : cronPaused ? "Paused" : "Stopped"}
              </p>
            </div>
          </>
        ) : (
          <>
            {/* Inputs */}
            <div className="card p-4 text-center space-y-1">
              <div className="flex justify-center">
                <FileEdit className={clsx("h-5 w-5", inputsValid ? "text-emerald-500" : "text-amber-500")} />
              </div>
              <p className="text-xs font-semibold text-slate-700">Input Files</p>
              <p className={clsx("text-[11px]", inputsValid ? "text-emerald-600" : "text-amber-600")}>
                {inputsValid ? "All required inputs filled" : "Missing required inputs"}
              </p>
            </div>

            {/* Plan */}
            <div className="card p-4 text-center space-y-1">
              <div className="flex justify-center">
                <Workflow className={clsx("h-5 w-5", hasPlan ? "text-emerald-500" : "text-slate-400")} />
              </div>
              <p className="text-xs font-semibold text-slate-700">Plan</p>
              <p className={clsx("text-[11px]", hasPlan ? "text-emerald-600" : "text-slate-400")}>
                {hasPlan ? `${totalTasks} task${totalTasks !== 1 ? "s" : ""} planned` : "Not yet generated"}
              </p>
            </div>

            {/* Pipeline */}
            <div className="card p-4 text-center space-y-1">
              <div className="flex justify-center">
                <Play className={clsx("h-5 w-5",
                  pipelineStatus === "completed" ? "text-emerald-500" :
                  pipelineStatus === "in_progress" ? "text-blue-500" :
                  pipelineStatus === "failed" ? "text-red-500" :
                  pipelineStatus ? "text-amber-500" :
                  "text-slate-400"
                )} />
              </div>
              <p className="text-xs font-semibold text-slate-700">Pipeline</p>
              <p className={clsx("text-[11px]",
                pipelineStatus === "completed" ? "text-emerald-600" :
                pipelineStatus === "in_progress" ? "text-blue-600" :
                pipelineStatus === "failed" ? "text-red-600" :
                pipelineStatus ? "text-amber-600" :
                "text-slate-400"
              )}>
                {pipelineStatus ? pipelineStatus.replace(/_/g, " ") : "Not started"}
              </p>
            </div>
          </>
        )}
      </div>

      {/* Action buttons */}
      <div className="flex items-center justify-center gap-3">
        {isCron ? (
          <>
            {!cronRunning && (
              <button
                onClick={handleStart}
                disabled={!!actionPending}
                className="btn-success"
              >
                {actionPending === "start" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                Start Scheduler
              </button>
            )}
            <button onClick={() => setView("dashboard")} className="btn-primary">
              <Repeat className="h-4 w-4" />
              View Dashboard
            </button>
          </>
        ) : (
          <>
            {canStart && !pipelineStatus && (
              <button
                onClick={handleStart}
                disabled={!!actionPending}
                className="btn-success"
              >
                {actionPending === "start" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                Start Pipeline
              </button>
            )}
            {canStart && pipelineStatus && pipelineStatus !== "completed" && (
              <button
                onClick={handleStart}
                disabled={!!actionPending}
                className="btn-success"
              >
                {actionPending === "start" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                Restart Pipeline
              </button>
            )}
            {pipelineStatus && (
              <button onClick={() => setView("pipeline")} className="btn-primary">
                <Workflow className="h-4 w-4" />
                View Pipeline
              </button>
            )}
            <button onClick={() => setView("input")} className="btn-ghost">
              <Pencil className="h-4 w-4" />
              Edit Inputs
            </button>
          </>
        )}
      </div>

      {/* Reconfigure option */}
      <div className="border-t border-slate-100 pt-4 text-center space-y-3">
        <p className="text-xs text-slate-400">
          {isCron ? "Want to change the pipeline definition?" : "Want to change the project description?"}
        </p>
        <div className="flex items-center justify-center gap-4">
          <button
            onClick={() => setReconfigure("same")}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-500 hover:text-blue-700 transition-colors"
          >
            <RotateCcw className="h-3 w-3" />
            {isCron ? "Reconfigure cron pipeline" : "Reconfigure project"}
          </button>
          <span className="text-slate-300">·</span>
          <button
            onClick={() => setReconfigure("switch")}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-500 hover:text-violet-700 transition-colors"
          >
            <Workflow className="h-3 w-3" />
            {isCron ? "Switch to orchestrated" : "Switch to cron"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Setup Form ──────────────────────────────────────────────────────────────

function SetupForm({ onCancel, onBack }) {
  const {
    inputsValid,
    startPipeline,
    setView,
    refreshData,
    currentProject,
    fetchCurrentProject,
  } = usePipeline();

  const isEmpty = currentProject?.isEmpty ?? true;
  const displayName = currentProject?.displayName || null;

  // Form state
  const [description, setDescription] = useState("");
  const [resources, setResources] = useState("");
  const [constraints, setConstraints] = useState("");
  const [references, setReferences] = useState("");

  // UI state
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [autoStart, setAutoStart] = useState(true);

  // Async state
  const [phase, setPhase] = useState("idle"); // idle | generating | starting | done | error
  const [errorMsg, setErrorMsg] = useState("");
  const [generatedFiles, setGeneratedFiles] = useState(null);

  const descRef = useRef(null);

  // Focus description on mount
  useEffect(() => {
    descRef.current?.focus();
  }, []);

  // ── Submit handler ──────────────────────────────────────────────────────────
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!description.trim()) return;

    setPhase("generating");
    setErrorMsg("");
    setGeneratedFiles(null);

    try {
      const result = await api.generateInputs({
        description: description.trim(),
        resources: resources.trim(),
        constraints: constraints.trim(),
        references: references.trim(),
      });

      if (!result.success) {
        throw new Error(result.error || "Failed to generate input files");
      }

      setGeneratedFiles({ goal: result.goal, resources: result.resources });
      await refreshData();
      await fetchCurrentProject();

      if (autoStart) {
        setPhase("starting");
        const startResult = await startPipeline({});
        if (!startResult.success) {
          throw new Error(startResult.error || "Pipeline failed to start");
        }
        setPhase("done");
      } else {
        setPhase("done");
      }
    } catch (err) {
      setErrorMsg(err.message);
      setPhase("error");
    }
  };

  // ── Done state ──────────────────────────────────────────────────────────────
  if (phase === "done") {
    return (
      <div className="flex flex-col items-center gap-6 py-12 px-4">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100">
          <CheckCircle2 className="h-8 w-8 text-emerald-500" />
        </div>
        <div className="text-center space-y-1">
          <h2 className="text-xl font-semibold text-slate-800">
            {autoStart ? "Pipeline started!" : "Project configured!"}
          </h2>
          <p className="text-sm text-slate-500 max-w-sm">
            {autoStart
              ? "Your project files have been generated and the pipeline is now running."
              : "Your project files are ready. Start the pipeline whenever you're ready."}
          </p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={() => setView("pipeline")}
            className="btn-primary"
          >
            <Play className="h-4 w-4" />
            View Pipeline
          </button>
          <button
            onClick={() => setView("input")}
            className="btn-ghost"
          >
            <Pencil className="h-4 w-4" />
            Edit Files
          </button>
        </div>
      </div>
    );
  }

  const isGenerating = phase === "generating";
  const isStarting = phase === "starting";
  const isBusy = isGenerating || isStarting;
  const canSubmit = description.trim().length > 20 && !isBusy;

  return (
    <div className="max-w-2xl mx-auto space-y-6 py-4">
      {/* ── Header ── */}
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          {onBack && (
            <button
              onClick={onBack}
              disabled={isBusy}
              className="btn-ghost p-1.5"
              title="Back to mode selection"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <Sparkles className="h-6 w-6 text-blue-500" />
          {isEmpty ? "What's your project?" : "Reconfigure project"}
        </h1>
        <p className="text-sm text-slate-500">
          {isEmpty
            ? "Describe it in plain language — the AI will structure it into a full project plan automatically."
            : "Describe the new direction — the AI will regenerate your input files. This will overwrite current inputs."
          }
        </p>
      </div>

      {/* Existing project notice */}
      {!isEmpty && displayName && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
          <Info className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-700 space-y-1">
            <p>
              <span className="font-semibold">{displayName}</span> is currently loaded.
              Generating new files will overwrite the existing input files.
            </p>
            {onCancel && (
              <button
                onClick={onCancel}
                className="font-medium underline underline-offset-2 hover:text-amber-900"
              >
                Cancel and go back
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Progress steps ── */}
      <div className="flex items-center gap-4">
        <Step number="1" label="Describe" active={!isBusy} done={isBusy || phase === "done"} />
        <div className="h-px flex-1 bg-slate-200" />
        <Step number="2" label="Generate files" active={isGenerating} done={isStarting || phase === "done"} />
        <div className="h-px flex-1 bg-slate-200" />
        <Step number="3" label="Run pipeline" active={isStarting} done={phase === "done"} />
      </div>

      {/* ── Form ── */}
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Main description */}
        <div className="card p-4 space-y-2 border-2 border-blue-100 focus-within:border-blue-300 transition-colors">
          <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
            Project Description <span className="text-red-400">*</span>
          </label>
          <textarea
            ref={descRef}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={isBusy}
            placeholder={DESCRIPTION_PLACEHOLDER}
            className="w-full bg-transparent text-sm text-slate-800 placeholder:text-slate-300 resize-none outline-none leading-relaxed disabled:opacity-50"
            rows={7}
          />
          <div className="flex items-center justify-between pt-1">
            <span className="text-[10px] text-slate-300">
              {description.length} chars · min 20
            </span>
            {description.trim().length > 0 && description.trim().length < 20 && (
              <span className="text-[10px] text-amber-500">A bit short — add more detail</span>
            )}
          </div>
        </div>

        {/* ── Advanced toggle ── */}
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex items-center gap-2 text-xs font-medium text-slate-500 hover:text-blue-600 transition-colors group"
        >
          <span
            className={clsx(
              "flex h-5 w-5 items-center justify-center rounded border transition-colors",
              showAdvanced
                ? "border-blue-300 bg-blue-50 text-blue-600"
                : "border-slate-200 bg-white text-slate-400 group-hover:border-blue-200"
            )}
          >
            {showAdvanced ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </span>
          Advanced input
          {showAdvanced && (
            <span className="text-[10px] font-normal text-slate-400 ml-1">
              (resources · constraints · references)
            </span>
          )}
        </button>

        {/* ── Advanced fields ── */}
        {showAdvanced && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="space-y-1">
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Resources & Tools
              </label>
              <textarea
                value={resources}
                onChange={(e) => setResources(e.target.value)}
                disabled={isBusy}
                placeholder={RESOURCES_PLACEHOLDER}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 placeholder:text-slate-300 focus:border-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-100 resize-none disabled:opacity-50 transition-colors"
                rows={4}
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Constraints <span className="normal-case font-normal text-slate-300">(optional)</span>
              </label>
              <textarea
                value={constraints}
                onChange={(e) => setConstraints(e.target.value)}
                disabled={isBusy}
                placeholder={CONSTRAINTS_PLACEHOLDER}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 placeholder:text-slate-300 focus:border-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-100 resize-none disabled:opacity-50 transition-colors"
                rows={3}
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                References <span className="normal-case font-normal text-slate-300">(optional)</span>
              </label>
              <textarea
                value={references}
                onChange={(e) => setReferences(e.target.value)}
                disabled={isBusy}
                placeholder={REFERENCES_PLACEHOLDER}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 placeholder:text-slate-300 focus:border-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-100 resize-none disabled:opacity-50 transition-colors"
                rows={3}
              />
            </div>
          </div>
        )}

        {/* ── Error message ── */}
        {phase === "error" && (
          <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">Something went wrong</p>
              <p className="mt-0.5 text-xs text-red-500">{errorMsg}</p>
            </div>
          </div>
        )}

        {/* ── Generating status ── */}
        {isBusy && (
          <div className="flex items-center gap-3 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-700">
            <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            <span>
              {isGenerating
                ? "AI agent is structuring your project files…"
                : "Starting the pipeline…"}
            </span>
          </div>
        )}

        {/* ── Bottom row: Auto-start toggle + Submit ── */}
        <div className="flex items-center justify-between gap-4 pt-1">
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <div
              onClick={() => !isBusy && setAutoStart((v) => !v)}
              className={clsx(
                "relative h-5 w-9 rounded-full transition-colors",
                autoStart ? "bg-blue-500" : "bg-slate-200",
                isBusy ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
              )}
            >
              <div
                className={clsx(
                  "absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform",
                  autoStart ? "translate-x-4" : "translate-x-0.5"
                )}
              />
            </div>
            <span className="text-xs text-slate-600 select-none">
              Auto-start pipeline after setup
            </span>
          </label>

          <div className="flex items-center gap-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={isBusy}
                className="btn-ghost text-sm"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={!canSubmit}
              className={clsx(
                "flex items-center gap-2 rounded-xl px-6 py-2.5 text-sm font-semibold transition-all",
                canSubmit
                  ? "bg-blue-600 text-white hover:bg-blue-700 shadow-sm hover:shadow-md active:scale-95"
                  : "bg-slate-100 text-slate-300 cursor-not-allowed"
              )}
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowRight className="h-4 w-4" />
              )}
              {isGenerating
                ? "Generating…"
                : isStarting
                  ? "Starting…"
                  : autoStart
                    ? "Generate & Run"
                    : "Generate Files"}
            </button>
          </div>
        </div>
      </form>

      {/* ── Footer: skip to manual editor ── */}
      <div className="border-t border-slate-100 pt-4 text-center">
        <p className="text-xs text-slate-400">
          Prefer to fill the files manually?{" "}
          <button
            onClick={() => setView("input")}
            className="font-medium text-blue-500 hover:text-blue-700 underline underline-offset-2"
          >
            Open Input Editor
          </button>
        </p>
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function ProjectSetup() {
  const { inputsValid, currentProject, projectMode } = usePipeline();
  const isEmpty = currentProject?.isEmpty ?? true;
  const isCron = projectMode === "cron";

  // If workspace has valid inputs and is not empty (orchestrated),
  // or has a cron definition and is not empty (cron), show configured view
  if ((!isEmpty && inputsValid) || (!isEmpty && isCron)) {
    return <ConfiguredView />;
  }

  // Otherwise show the setup form with mode selector (empty workspace or inputs incomplete)
  return <SetupFormWithModeSelector />;
}

// ─── Setup Form with Mode Selection ──────────────────────────────────────────

function SetupFormWithModeSelector() {
  const { currentProject, projectMode } = usePipeline();
  const isEmpty = currentProject?.isEmpty ?? true;

  // Track which phase we're in: "select" (mode selector) or "form" (setup form)
  // and which mode the user picked
  const [phase, setPhase] = useState(() => {
    // If project already has a non-default mode from the server, go straight to form
    if (projectMode === "cron") return "form";
    // For empty workspaces, always start with mode selection
    if (isEmpty) return "select";
    // For non-empty orchestrated workspaces (incomplete setup), go to form
    return "form";
  });
  const [selectedMode, setSelectedMode] = useState(
    projectMode === "cron" ? "cron" : "orchestrated"
  );

  // KEY FIX: When the workspace becomes empty (e.g. after "New Project"),
  // always reset to the mode selector. This handles the case where the component
  // was already mounted from a prior project or the useState initializer ran
  // with stale values.
  useEffect(() => {
    if (isEmpty && projectMode === "orchestrated") {
      setPhase("select");
      setSelectedMode("orchestrated");
    }
  }, [isEmpty, projectMode]);

  // ── Mode selector screen ──
  if (phase === "select") {
    return (
      <div className="max-w-2xl mx-auto space-y-6 py-8">
        <div className="space-y-2 text-center">
          <h1 className="text-2xl font-bold text-slate-900">How should this project run?</h1>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            Choose how your project pipeline will be executed. You can change this later.
          </p>
        </div>
        <ModeSelector
          selected={selectedMode}
          onSelect={(mode) => setSelectedMode(mode)}
        />
        <div className="flex justify-center pt-2">
          <button
            onClick={() => setPhase("form")}
            className={clsx(
              "flex items-center gap-2 rounded-xl px-8 py-3 text-sm font-semibold transition-all shadow-sm hover:shadow-md active:scale-95",
              selectedMode === "cron"
                ? "bg-violet-600 text-white hover:bg-violet-700"
                : "bg-blue-600 text-white hover:bg-blue-700"
            )}
          >
            Continue
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  // ── Show the appropriate setup form based on selected mode ──
  if (selectedMode === "cron") {
    return (
      <CronSetupForm
        onBack={() => {
          setPhase("select");
        }}
      />
    );
  }

  // Default: orchestrated setup form
  return (
    <SetupForm
      onBack={isEmpty ? () => {
        setPhase("select");
      } : undefined}
    />
  );
}
