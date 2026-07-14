import { clsx } from "clsx";
import {
  LayoutDashboard,
  Users,
  Server,
  ScrollText,
  Settings,
  Play,
  Pause,
  Square,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  FileEdit,
  AlertCircle,
  Workflow,
  Columns3,
  Sparkles,
  FolderOpen,
  MessageSquare,
  Timer,
  History,
  Package,
  Plug,
} from "lucide-react";
import { useState, useMemo } from "react";
import { usePipeline } from "../context/PipelineContext";

// Top section: project setup + main views
const orchestratedPrimaryNav = [
  { id: "setup",         label: "Project Setup",  icon: Sparkles },
  { id: "dashboard",     label: "Dashboard",       icon: LayoutDashboard },
  { id: "pipeline",      label: "Pipeline",        icon: Workflow },
  { id: "kanban",        label: "Kanban",          icon: Columns3 },
  { id: "deliverables",  label: "Deliverables",    icon: Package },
];

const cronPrimaryNav = [
  { id: "setup",         label: "Project Setup",  icon: Sparkles },
  { id: "dashboard",     label: "Dashboard",       icon: LayoutDashboard },
  { id: "cronruns",      label: "Cron Runs",       icon: History },
  { id: "deliverables",  label: "Deliverables",    icon: Package },
];

// Bottom section: config / tooling
const orchestratedSecondaryNav = [
  { id: "input",      label: "Input Editor", icon: FileEdit },
  { id: "messages",   label: "Messages",     icon: MessageSquare },
  { id: "agents",     label: "Agents",       icon: Users },
  { id: "mcp",        label: "Connectors",   icon: Plug },
  { id: "logs",       label: "Logs",         icon: ScrollText },
  { id: "settings",   label: "Settings",     icon: Settings },
];

const cronSecondaryNav = [
  { id: "messages",   label: "Messages",     icon: MessageSquare },
  { id: "agents",     label: "Agents",       icon: Users },
  { id: "mcp",        label: "Connectors",   icon: Plug },
  { id: "logs",       label: "Logs",         icon: ScrollText },
  { id: "settings",   label: "Settings",     icon: Settings },
];

export default function Sidebar() {
  const {
    view,
    setView,
    pipelineRunning,
    startPipeline,
    stopPipeline,
    pausePipeline,
    resumePipeline,
    inputsValid,
    currentProject,
    state: runtimeState,
    activeInterrupt,
    activeMessage,
    projectMode,
    cronRunning,
    cronPaused,
    startCronPipeline,
    stopCronPipeline,
    pauseCronPipeline,
    resumeCronPipeline,
  } = usePipeline();

  const [collapsed, setCollapsed] = useState(false);

  const isCron = projectMode === "cron";
  const primaryNavItems = isCron ? cronPrimaryNav : orchestratedPrimaryNav;
  const secondaryNavItems = isCron ? cronSecondaryNav : orchestratedSecondaryNav;

  const currentTask = runtimeState?.currentTask || "";
  const humanRequired = (runtimeState?.humanRequired || []).length > 0;
  const isEmpty = currentProject?.isEmpty ?? true;
  const displayName = currentProject?.displayName || null;
  // Show the pulsing indicator on Setup when workspace is empty (no goal content)
  const needsSetup = isEmpty;

  // Determine if the "active" process is running (either orchestrated or cron)
  const isProcessRunning = isCron ? cronRunning : pipelineRunning;

  // Mode badge for collapsed sidebar
  const modeBadge = isCron ? (
    <span className="text-[9px] font-semibold text-violet-500 uppercase tracking-wider">cron</span>
  ) : null;

  return (
    <aside
      className={clsx(
        "flex flex-col border-r border-slate-200 bg-white transition-all duration-200",
        collapsed ? "w-16" : "w-56"
      )}
    >
      {/* Collapse toggle */}
      <div className="flex items-center justify-end p-2">
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="btn-ghost p-1"
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-2 space-y-0.5">
        {/* Primary group */}
        {primaryNavItems.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setView(id)}
            className={clsx(
              "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
              view === id
                ? "bg-blue-50 text-blue-700 font-medium"
                : id === "setup" && needsSetup
                  ? "text-blue-600 hover:bg-blue-50"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            )}
            title={collapsed ? label : undefined}
          >
            <Icon
              className={clsx(
                "h-4 w-4 shrink-0",
                id === "setup" && needsSetup && view !== id && "text-blue-500"
              )}
            />
            {!collapsed && <span>{label}</span>}
            {/* Pulse dot on Setup when workspace is empty */}
            {id === "setup" && needsSetup && (
              <span
                className={clsx(
                  "relative flex h-2 w-2 shrink-0",
                  collapsed ? "" : "ml-auto"
                )}
              >
                <span className="absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75 animate-ping" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-blue-500" />
              </span>
            )}
          </button>
        ))}

        {/* Divider */}
        <div className="my-2 h-px bg-slate-100" />

        {/* Secondary group */}
        {secondaryNavItems.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setView(id)}
            className={clsx(
              "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
              view === id
                ? "bg-blue-50 text-blue-700 font-medium"
                : id === "messages" && (activeInterrupt || activeMessage)
                  ? "text-amber-600 hover:bg-amber-50"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            )}
            title={collapsed ? label : undefined}
          >
            <Icon
              className={clsx(
                "h-4 w-4 shrink-0",
                id === "messages" && (activeInterrupt || activeMessage) && view !== id && "text-amber-500"
              )}
            />
            {!collapsed && <span>{label}</span>}
            {/* Pulse dot on Messages when an interrupt or message is active */}
            {id === "messages" && (activeInterrupt || activeMessage) && (
              <span
                className={clsx(
                  "relative flex h-2 w-2 shrink-0",
                  collapsed ? "" : "ml-auto"
                )}
              >
                <span className="absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75 animate-ping" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500" />
              </span>
            )}
          </button>
        ))}
      </nav>

      {/* Mini pipeline/cron controls */}
      <div className="border-t border-slate-200 p-3">
        {/* Current project indicator */}
        {!collapsed && (
          <div className="mb-2">
            {displayName ? (
              <button
                onClick={() => setView("dashboard")}
                className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-slate-50 transition-colors group"
              >
                <FolderOpen className="h-3 w-3 shrink-0 text-slate-400 group-hover:text-blue-500" />
                <span className="text-[11px] font-medium text-slate-600 truncate group-hover:text-slate-800">
                  {displayName}
                </span>
                {isCron && (
                  <span className="ml-auto shrink-0 rounded-full bg-violet-100 px-1.5 py-0.5 text-[9px] font-semibold text-violet-600">
                    cron
                  </span>
                )}
              </button>
            ) : (
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {isCron ? "Cron Pipeline" : "Pipeline"}
              </div>
            )}
          </div>
        )}

        {/* Controls: mode-aware */}
        <div
          className={clsx(
            "flex gap-1",
            collapsed ? "flex-col items-center" : "flex-row"
          )}
        >
          {isCron ? (
            /* ── Cron mode controls ── */
            <>
              {!cronRunning ? (
                <button
                  onClick={() => startCronPipeline()}
                  className="btn-success p-1.5"
                  title="Start cron scheduler"
                >
                  <Play className="h-3.5 w-3.5" />
                </button>
              ) : (
                <>
                  {!cronPaused ? (
                    <button
                      onClick={pauseCronPipeline}
                      className="btn-warning p-1.5"
                      title="Pause cron scheduling"
                    >
                      <Pause className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <button
                      onClick={resumeCronPipeline}
                      className="btn-primary p-1.5"
                      title="Resume cron scheduling"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    onClick={stopCronPipeline}
                    className="btn-danger p-1.5"
                    title="Stop cron pipeline"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </>
          ) : (
            /* ── Orchestrated mode controls ── */
            <>
              {!pipelineRunning ? (
                <>
                  <button
                    onClick={() => {
                      if (!inputsValid) {
                        setView("setup");
                        return;
                      }
                      startPipeline();
                    }}
                    className={clsx(
                      "p-1.5",
                      inputsValid ? "btn-success" : "btn-ghost border border-slate-200"
                    )}
                    title={inputsValid ? "Start pipeline" : "Set up project first"}
                  >
                    {!inputsValid ? (
                      <AlertCircle className="h-3.5 w-3.5 text-amber-500" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={pausePipeline}
                    className="btn-warning p-1.5"
                    title="Pause pipeline"
                  >
                    <Pause className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={stopPipeline}
                    className="btn-danger p-1.5"
                    title="Stop pipeline"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
              {!pipelineRunning && (
                <button
                  onClick={() => resumePipeline()}
                  className="btn-primary p-1.5"
                  title="Resume pipeline"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}
        </div>

        {/* Current task indicator (orchestrated) */}
        {!collapsed && !isCron && currentTask && (
          <div className="mt-2 truncate text-[10px] text-slate-400">
            Active: <span className="font-mono text-slate-600">{currentTask}</span>
          </div>
        )}

        {/* Cron status indicator */}
        {!collapsed && isCron && cronRunning && (
          <div className="mt-2 flex items-center gap-1.5 text-[10px]">
            <span className={clsx(
              "h-1.5 w-1.5 rounded-full shrink-0",
              cronPaused ? "bg-amber-400" : "bg-emerald-400 animate-pulse"
            )} />
            <span className={cronPaused ? "text-amber-500" : "text-emerald-500"}>
              {cronPaused ? "Paused" : "Scheduling"}
            </span>
          </div>
        )}

        {/* Human required alert */}
        {humanRequired && (
          <div
            className={clsx(
              "mt-2 rounded border border-amber-300 bg-amber-50 text-amber-700",
              collapsed ? "p-1 text-center text-[10px]" : "p-2 text-xs"
            )}
          >
            {collapsed ? "!" : "Input Required"}
          </div>
        )}
      </div>
    </aside>
  );
}
