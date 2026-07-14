import { useState, useRef, useEffect, useCallback } from "react";
import { clsx } from "clsx";
import {
  FolderOpen,
  ChevronDown,
  Archive,
  RotateCcw,
  Trash2,
  Loader2,
  Clock,
  AlertCircle,
  X,
  CheckCircle2,
  Save,
  FolderPlus,
  FolderInput,
  FilePlus2,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Format ISO date to a short human-readable form */
function formatDate(isoStr) {
  if (!isoStr) return "";
  try {
    const d = new Date(isoStr);
    const now = new Date();
    const diffMs = now - d;
    const diffH = diffMs / (1000 * 60 * 60);

    if (diffH < 1) return `${Math.round(diffMs / 60000)}m ago`;
    if (diffH < 24) return `${Math.round(diffH)}h ago`;
    if (diffH < 48) return "Yesterday";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

/** Extract display name from archive metadata */
function getArchiveDisplayName(archive) {
  const meta = archive.projectMeta || {};
  return meta.title || meta.planName || meta.projectTitle || extractNameFromArchive(archive.name);
}

/** Extract a readable name from the archive directory name (timestamp-name) */
function extractNameFromArchive(dirName) {
  // Format: 2025-01-15_12-30-00-my_project_name or just 2025-01-15_12-30-00
  const nameStart = dirName.indexOf("-", dirName.indexOf("_") + 4);
  if (nameStart > 0 && nameStart < dirName.length - 1) {
    return dirName.substring(nameStart + 1).replace(/_/g, " ").replace(/auto\s+before\s+restore/i, "(auto-saved)");
  }
  return "(unnamed)";
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function ProjectSwitcher() {
  const {
    currentProject,
    archives,
    pipelineRunning,
    archiveProject,
    saveProject,
    newProject,
    restoreProject,
    fetchArchives,
    deleteArchive,
  } = usePipeline();

  const [open, setOpen] = useState(false);
  const [actionPending, setActionPending] = useState(null); // "save" | "archive" | "restore:<name>" | "delete:<name>"
  const [confirmDelete, setConfirmDelete] = useState(null); // archive name pending delete confirmation
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);
  // "Save As New" / "Archive & Close" inline form
  const [showNewArchiveForm, setShowNewArchiveForm] = useState(null); // "save-as" | "archive-close" | null
  const [newArchiveName, setNewArchiveName] = useState("");
  const [showNewProjectForm, setShowNewProjectForm] = useState(false); // title input form for new project
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const dropdownRef = useRef(null);

  // Close dropdown on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setOpen(false);
        resetForms();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // Refresh archives when dropdown opens
  useEffect(() => {
    if (open) {
      fetchArchives();
    }
  }, [open, fetchArchives]);

  // Auto-dismiss success message
  useEffect(() => {
    if (successMsg) {
      const t = setTimeout(() => setSuccessMsg(null), 3000);
      return () => clearTimeout(t);
    }
  }, [successMsg]);

  const resetForms = () => {
    setConfirmDelete(null);
    setError(null);
    setShowNewArchiveForm(null);
    setNewArchiveName("");
    setShowNewProjectForm(false);
    setNewProjectTitle("");
  };

  // ── Save: overwrite source archive in-place ──
  const handleSave = useCallback(async () => {
    const source = currentProject?.sourceArchive;
    if (!source) return;
    setError(null);
    setActionPending("save");
    try {
      const result = await saveProject(source);
      if (result.success) {
        setSuccessMsg("Saved");
      } else {
        setError(result.error || "Save failed");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setActionPending(null);
    }
  }, [currentProject, saveProject]);

  // ── Save As New: create a new archive, keep working ──
  const handleSaveAsNew = useCallback(async () => {
    setError(null);
    setActionPending("save-as");
    try {
      const result = await archiveProject(newArchiveName || undefined, { keepWorkspace: true });
      if (result.success) {
        setSuccessMsg("Saved as new archive");
        setShowNewArchiveForm(null);
        setNewArchiveName("");
      } else {
        setError(result.error || "Save failed");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setActionPending(null);
    }
  }, [archiveProject, newArchiveName]);

  // ── Restore: switch to an archived project ──
  const handleRestore = useCallback(async (archiveName) => {
    setError(null);
    setActionPending(`restore:${archiveName}`);
    try {
      const result = await restoreProject(archiveName);
      if (result.success) {
        setSuccessMsg("Switched to project");
        setOpen(false);
        resetForms();
      } else {
        setError(result.error || "Restore failed");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setActionPending(null);
    }
  }, [restoreProject]);

  // ── Delete archive ──
  const handleDelete = useCallback(async (archiveName) => {
    setError(null);
    setActionPending(`delete:${archiveName}`);
    try {
      const result = await deleteArchive(archiveName);
      if (!result.success) {
        setError(result.error || "Delete failed");
      }
      setConfirmDelete(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setActionPending(null);
    }
  }, [deleteArchive]);

  // ── New Project: reset workspace with optional title ──
  const handleNewProject = useCallback(async () => {
    setError(null);
    setActionPending("new-project");
    try {
      const opts = {};
      if (newProjectTitle.trim()) opts.title = newProjectTitle.trim();
      const result = await newProject(opts);
      if (result.success) {
        setSuccessMsg("New project created");
        setOpen(false);
        resetForms();
      } else {
        setError(result.error || "Failed to create new project");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setActionPending(null);
      setShowNewProjectForm(false);
      setNewProjectTitle("");
    }
  }, [newProject, newProjectTitle]);

  const displayName = currentProject?.displayName || null;
  const isEmpty = currentProject?.isEmpty ?? true;
  const sourceArchive = currentProject?.sourceArchive || null;
  const hasSource = !!sourceArchive;
  const archiveCount = archives.length;

  return (
    <div className="relative" ref={dropdownRef}>
      {/* Trigger button */}
      <button
        onClick={() => { setOpen((v) => !v); resetForms(); }}
        className={clsx(
          "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
          open
            ? "border-blue-300 bg-blue-50 text-blue-700"
            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-800"
        )}
        title="Projects"
      >
        <FolderOpen className="h-3.5 w-3.5" />
        <span className="max-w-[140px] truncate">
          {displayName || (isEmpty ? "No Project" : "Current Project")}
        </span>
        {archiveCount > 0 && (
          <span className="ml-0.5 rounded-full bg-slate-100 px-1.5 py-px text-[10px] text-slate-500">
            {archiveCount}
          </span>
        )}
        <ChevronDown className={clsx("h-3 w-3 transition-transform", open && "rotate-180")} />
      </button>

      {/* Success toast */}
      {successMsg && !open && (
        <div className="absolute top-full left-0 mt-1.5 z-50 flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs text-emerald-700 shadow-sm whitespace-nowrap">
          <CheckCircle2 className="h-3 w-3" />
          {successMsg}
        </div>
      )}

      {/* Dropdown panel */}
      {open && (
        <div className="absolute top-full left-0 mt-1.5 z-50 w-80 rounded-lg border border-slate-200 bg-white shadow-lg overflow-hidden">
          {/* Header */}
          <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderOpen className="h-3.5 w-3.5 text-slate-400" />
              <span className="text-xs font-semibold text-slate-600">Projects</span>
            </div>
            <button
              onClick={() => { setOpen(false); resetForms(); }}
              className="p-0.5 text-slate-400 hover:text-slate-600"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Active Workspace */}
          <div className="px-3 py-2.5 border-b border-slate-100">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
              Active Workspace
            </div>
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 animate-ping-slow" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              <span className="text-sm font-medium text-slate-800 truncate flex-1 min-w-0">
                {displayName || (isEmpty ? "Empty Workspace" : "Untitled Project")}
              </span>
              {currentProject?.pipelineStatus && (
                <span className={clsx(
                  "badge text-[10px] shrink-0",
                  currentProject.pipelineStatus === "completed" ? "bg-emerald-100 text-emerald-700" :
                  currentProject.pipelineStatus === "failed" ? "bg-red-100 text-red-700" :
                  currentProject.pipelineStatus === "in_progress" ? "bg-blue-100 text-blue-700" :
                  "bg-slate-100 text-slate-500"
                )}>
                  {currentProject.pipelineStatus.replace(/_/g, " ")}
                </span>
              )}
            </div>

            {/* Source info */}
            {hasSource && (
              <div className="mt-1 text-[10px] text-slate-400 flex items-center gap-1">
                <FolderInput className="h-2.5 w-2.5" />
                <span className="truncate">from archive</span>
              </div>
            )}

            {/* Save actions — only if workspace has content */}
            {!isEmpty && !pipelineRunning && (
              <div className="mt-2 flex items-center gap-1.5">
                {/* Save (overwrite source) — only if loaded from an archive */}
                {hasSource && (
                  <button
                    onClick={handleSave}
                    disabled={!!actionPending}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 transition-colors disabled:opacity-50"
                    title={`Save to archive: ${sourceArchive}`}
                  >
                    {actionPending === "save" ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Save className="h-3 w-3" />
                    )}
                    Save
                  </button>
                )}
                {/* Save As New (new archive, keep working) */}
                <button
                  onClick={() => {
                    setShowNewArchiveForm((v) => v === "save-as" ? null : "save-as");
                    setNewArchiveName("");
                    setError(null);
                  }}
                  disabled={!!actionPending}
                  className={clsx(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50",
                    showNewArchiveForm === "save-as"
                      ? "border-blue-300 bg-blue-50 text-blue-700"
                      : "border-slate-200 bg-white text-slate-500 hover:text-slate-700 hover:bg-slate-50"
                  )}
                  title="Save as a new archive"
                >
                  <FolderPlus className="h-3 w-3" />
                  {hasSource ? "Save As" : "Save"}
                </button>
              </div>
            )}

            {/* Inline form for "Save As New" */}
            {showNewArchiveForm === "save-as" && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  type="text"
                  value={newArchiveName}
                  onChange={(e) => setNewArchiveName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSaveAsNew()}
                  placeholder="name (optional)…"
                  className="h-6 flex-1 min-w-0 rounded-md border border-slate-200 bg-white px-2 text-[11px] text-slate-700 placeholder:text-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-400"
                  autoFocus
                />
                <button
                  onClick={handleSaveAsNew}
                  disabled={actionPending === "save-as"}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 transition-colors disabled:opacity-50 shrink-0"
                >
                  {actionPending === "save-as" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Archive className="h-3 w-3" />}
                  Save
                </button>
                <button
                  onClick={() => { setShowNewArchiveForm(null); setNewArchiveName(""); }}
                  className="text-slate-400 hover:text-slate-600 shrink-0 p-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          {/* Pipeline running warning */}
          {pipelineRunning && (
            <div className="px-3 py-2 bg-amber-50 border-b border-amber-100 flex items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
              <span className="text-[11px] text-amber-700">
                Stop the pipeline before switching or saving
              </span>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="px-3 py-2 bg-red-50 border-b border-red-100 flex items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 text-red-500 shrink-0" />
              <span className="text-[11px] text-red-700 truncate">{error}</span>
              <button onClick={() => setError(null)} className="ml-auto text-red-400 hover:text-red-600">
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Success toast inside dropdown */}
          {successMsg && (
            <div className="px-3 py-2 bg-emerald-50 border-b border-emerald-100 flex items-center gap-2">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              <span className="text-[11px] text-emerald-700">{successMsg}</span>
            </div>
          )}

          {/* Archived projects list */}
          <div className="max-h-64 overflow-y-auto">
            {archiveCount === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-slate-400">
                <Archive className="h-5 w-5 mx-auto mb-1.5 text-slate-300" />
                No saved projects yet.
                <br />
                <span className="text-[10px]">Use Save to create your first archive.</span>
              </div>
            ) : (
              <div className="py-1">
                <div className="px-3 py-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Saved Projects ({archiveCount})
                  </span>
                </div>
                {archives.map((archive) => {
                  const name = getArchiveDisplayName(archive);
                  const isRestoring = actionPending === `restore:${archive.name}`;
                  const isDeleting = actionPending === `delete:${archive.name}`;
                  const isConfirmingDelete = confirmDelete === archive.name;
                  const isAutoArchive = archive.projectMeta?.autoArchive || archive.name.includes("auto_before_restore");
                  const isCurrentSource = sourceArchive === archive.name;
                  const totalTasks = archive.projectMeta?.totalTasks || 0;
                  const lastSaved = archive.lastSavedAt;

                  return (
                    <div
                      key={archive.name}
                      className={clsx(
                        "group px-3 py-2 flex items-center gap-2 hover:bg-slate-50 transition-colors",
                        isAutoArchive && !isCurrentSource && "opacity-60 hover:opacity-100",
                        isCurrentSource && "bg-blue-50/40"
                      )}
                    >
                      {/* Archive icon */}
                      <Archive className={clsx(
                        "h-3.5 w-3.5 shrink-0",
                        isCurrentSource ? "text-blue-400" : isAutoArchive ? "text-slate-300" : "text-slate-400"
                      )} />

                      {/* Info */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-slate-700 truncate" title={archive.name}>
                            {name}
                          </span>
                          {isCurrentSource && (
                            <span className="shrink-0 rounded-full bg-blue-100 px-1.5 py-px text-[9px] font-medium text-blue-600">
                              active
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[10px] text-slate-400">
                          {(lastSaved || archive.archivedAt) && (
                            <span className="flex items-center gap-0.5">
                              <Clock className="h-2.5 w-2.5" />
                              {formatDate(lastSaved || archive.archivedAt)}
                            </span>
                          )}
                          {totalTasks > 0 && (
                            <span>{totalTasks} tasks</span>
                          )}
                          {isAutoArchive && !isCurrentSource && (
                            <span className="text-slate-300">auto-saved</span>
                          )}
                        </div>
                      </div>

                      {/* Actions */}
                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-[10px] text-red-500">Delete?</span>
                          <button
                            onClick={() => handleDelete(archive.name)}
                            disabled={!!actionPending}
                            className="p-1 rounded text-red-600 hover:bg-red-100 disabled:opacity-50"
                            title="Confirm delete"
                          >
                            {isDeleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                          </button>
                          <button
                            onClick={() => setConfirmDelete(null)}
                            className="p-1 rounded text-slate-400 hover:bg-slate-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                          {/* Switch button — don't show if this is already the active source */}
                          {!isCurrentSource && (
                            <button
                              onClick={() => handleRestore(archive.name)}
                              disabled={pipelineRunning || !!actionPending}
                              className="p-1 rounded text-blue-600 hover:bg-blue-100 disabled:opacity-30 disabled:cursor-not-allowed"
                              title={pipelineRunning ? "Stop pipeline first" : "Switch to this project"}
                            >
                              {isRestoring ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3.5 w-3.5" />
                              )}
                            </button>
                          )}
                          {/* Delete button */}
                          <button
                            onClick={() => setConfirmDelete(archive.name)}
                            disabled={!!actionPending}
                            className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-30"
                            title="Delete archive"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Footer with New Project + hint */}
          <div className="px-3 py-2 border-t border-slate-100 bg-slate-50/30">
            {/* New Project button / form */}
            {!pipelineRunning && (
              <div className="mb-2">
                {showNewProjectForm ? (
                  <div className="space-y-2">
                    {/* Warning if workspace has content */}
                    {!isEmpty && (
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
                        className="h-6 flex-1 min-w-0 rounded-md border border-slate-200 bg-white px-2 text-[11px] text-slate-700 placeholder:text-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-400"
                        autoFocus
                      />
                      <button
                        onClick={handleNewProject}
                        disabled={!!actionPending}
                        className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 transition-colors disabled:opacity-50 shrink-0"
                      >
                        {actionPending === "new-project" ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <FilePlus2 className="h-3 w-3" />
                        )}
                        Create
                      </button>
                      <button
                        onClick={() => { setShowNewProjectForm(false); setNewProjectTitle(""); }}
                        className="text-slate-400 hover:text-slate-600 shrink-0 p-0.5"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setShowNewProjectForm(true)}
                    disabled={!!actionPending}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:text-slate-800 hover:bg-slate-50 hover:border-slate-300 transition-colors disabled:opacity-50"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    New Project
                  </button>
                )}
              </div>
            )}
            <p className="text-[10px] text-slate-400 leading-relaxed">
              {hasSource
                ? <><strong>Save</strong> overwrites the source archive. <strong>Save As</strong> creates a new copy.</>
                : <><strong>Save</strong> creates an archived copy of your current workspace.</>
              }
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
