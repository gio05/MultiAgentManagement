import { useState, useEffect, useCallback, useRef } from "react";
import { clsx } from "clsx";
import {
  FileText,
  Save,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Info,
  ChevronDown,
  ChevronUp,
  Eye,
  Pencil,
} from "lucide-react";
import { api } from "../lib/api";
import { usePipeline } from "../context/PipelineContext";

const FILE_META = [
  {
    filename: "GOAL.md",
    label: "Project Goal",
    required: true,
    description:
      "Define your project name, objective, current state, goals, and success metrics. This is the primary input that drives everything.",
    icon: "🎯",
  },
  {
    filename: "RESOURCES.md",
    label: "Resources & Tools",
    required: true,
    description:
      "List all platforms, services, accounts, and tools available for your project. Include API access details and credentials info.",
    icon: "🛠️",
  },
  {
    filename: "CONSTRAINTS.md",
    label: "Constraints",
    required: false,
    description:
      "Optional. Define timeline, budget, technical constraints, quality standards, and what's out of scope.",
    icon: "📋",
  },
  {
    filename: "REFERENCES.md",
    label: "References",
    required: false,
    description:
      "Optional. Add competitor sites, reference documents, style guidelines, and industry context.",
    icon: "📚",
  },
];

function StatusBadge({ filled, required }) {
  if (filled) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 border border-emerald-200">
        <CheckCircle2 className="h-3 w-3" />
        Filled
      </span>
    );
  }
  if (required) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-600 border border-red-200">
        <AlertCircle className="h-3 w-3" />
        Required
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-500 border border-slate-200">
      Optional
    </span>
  );
}

function FileTab({ meta, file, active, onClick, hasUnsaved }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "relative flex items-center gap-2 rounded-t-lg border px-3 py-2 text-sm transition-colors",
        active
          ? "border-b-white bg-white text-slate-800 font-medium border-slate-200 -mb-px z-10"
          : "border-transparent text-slate-500 hover:text-slate-700 hover:bg-slate-50"
      )}
    >
      <span className="text-base">{meta.icon}</span>
      <span className="hidden sm:inline">{meta.label}</span>
      <span className="sm:hidden">{meta.filename.replace(".md", "")}</span>
      {hasUnsaved && (
        <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-white" />
      )}
      <StatusBadge filled={file?.filled} required={meta.required} />
    </button>
  );
}

function MarkdownPreview({ content }) {
  // Simple markdown-to-HTML for preview — headings, bold, lists, blockquotes, hr
  const html = content
    .replace(/^### (.+)$/gm, '<h3 class="text-sm font-semibold text-slate-700 mt-4 mb-1">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 class="text-base font-semibold text-slate-800 mt-5 mb-2">$1</h2>')
    .replace(/^# (.+)$/gm, '<h1 class="text-lg font-bold text-slate-900 mt-6 mb-2">$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong class="font-semibold">$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code class="rounded bg-slate-100 px-1 py-0.5 text-xs font-mono text-slate-600">$1</code>')
    .replace(/^> (.+)$/gm, '<blockquote class="border-l-2 border-blue-300 pl-3 text-sm text-blue-600 italic my-1">$1</blockquote>')
    .replace(/^---$/gm, '<hr class="my-3 border-slate-200" />')
    .replace(/^- (.+)$/gm, '<li class="ml-4 text-sm text-slate-600 list-disc">$1</li>')
    .replace(/<!--[\s\S]*?-->/g, '<span class="text-slate-300 text-xs">[comment hidden]</span>')
    .replace(/\n\n/g, '<div class="h-2"></div>')
    .replace(/\n/g, "<br />");

  return (
    <div
      className="prose prose-sm max-w-none rounded-lg border border-slate-200 bg-white p-4 overflow-auto"
      style={{ minHeight: "400px", maxHeight: "calc(100vh - 380px)" }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export default function InputEditor() {
  const { inputFiles: contextInputFiles, inputsValid, refreshData } = usePipeline();
  const [files, setFiles] = useState([]);
  const [activeTab, setActiveTab] = useState(0);
  const [contents, setContents] = useState({});
  const [savedContents, setSavedContents] = useState({});
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);
  const [mode, setMode] = useState("edit"); // edit | preview
  const [showHelp, setShowHelp] = useState(false);
  const textareaRef = useRef(null);

  // Load all input files on mount
  useEffect(() => {
    loadFiles();
  }, []);

  const loadFiles = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getInputs();
      setFiles(data.files);
      const contentMap = {};
      const savedMap = {};
      for (const file of data.files) {
        contentMap[file.filename] = file.content;
        savedMap[file.filename] = file.content;
      }
      setContents(contentMap);
      setSavedContents(savedMap);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Update file statuses from context when they change via WebSocket
  useEffect(() => {
    if (contextInputFiles && contextInputFiles.length > 0) {
      setFiles((prev) =>
        prev.map((f) => {
          const updated = contextInputFiles.find(
            (cf) => cf.filename === f.filename
          );
          return updated ? { ...f, filled: updated.filled } : f;
        })
      );
    }
  }, [contextInputFiles]);

  const activeMeta = FILE_META[activeTab];
  const activeFile = files[activeTab];
  const activeContent = contents[activeMeta?.filename] || "";
  const hasUnsaved = (filename) =>
    contents[filename] !== savedContents[filename];
  const anyUnsaved = Object.keys(contents).some(
    (k) => contents[k] !== savedContents[k]
  );

  const handleContentChange = useCallback(
    (value) => {
      if (!activeMeta) return;
      setContents((prev) => ({ ...prev, [activeMeta.filename]: value }));
    },
    [activeMeta]
  );

  const handleSave = async () => {
    if (!activeMeta) return;
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const result = await api.saveInput(
        activeMeta.filename,
        contents[activeMeta.filename]
      );
      if (result.success) {
        setSavedContents((prev) => ({
          ...prev,
          [activeMeta.filename]: contents[activeMeta.filename],
        }));
        setFiles((prev) =>
          prev.map((f) =>
            f.filename === activeMeta.filename
              ? { ...f, filled: result.filled }
              : f
          )
        );
        setSuccessMsg(`${activeMeta.label} saved successfully`);
        setTimeout(() => setSuccessMsg(null), 3000);
        refreshData();
      }
    } catch (err) {
      setError(`Failed to save: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!activeMeta) return;
    if (
      !window.confirm(
        `Reset ${activeMeta.label} to blank template? This will erase all content.`
      )
    )
      return;

    setResetting(true);
    setError(null);
    try {
      const result = await api.resetInput(activeMeta.filename);
      if (result.success) {
        setContents((prev) => ({
          ...prev,
          [activeMeta.filename]: result.content,
        }));
        setSavedContents((prev) => ({
          ...prev,
          [activeMeta.filename]: result.content,
        }));
        setFiles((prev) =>
          prev.map((f) =>
            f.filename === activeMeta.filename ? { ...f, filled: false } : f
          )
        );
        setSuccessMsg(`${activeMeta.label} reset to template`);
        setTimeout(() => setSuccessMsg(null), 3000);
        refreshData();
      }
    } catch (err) {
      setError(`Failed to reset: ${err.message}`);
    } finally {
      setResetting(false);
    }
  };

  // Keyboard shortcut: Ctrl/Cmd+S to save
  useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        if (hasUnsaved(activeMeta?.filename)) {
          handleSave();
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [activeMeta, contents, savedContents]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
          <span className="text-sm">Loading input files...</span>
        </div>
      </div>
    );
  }

  const requiredFilled = files
    .filter((f) => f.required)
    .every((f) => f.filled);
  const totalFilled = files.filter((f) => f.filled).length;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-800 flex items-center gap-2">
            <FileText className="h-5 w-5 text-blue-600" />
            Project Input
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Define your project goals, resources, constraints, and references.
            These files drive the entire pipeline.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* Overall validation status */}
          <div
            className={clsx(
              "flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium border",
              requiredFilled
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : "bg-amber-50 text-amber-700 border-amber-200"
            )}
          >
            {requiredFilled ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5" />
            )}
            {requiredFilled
              ? `Ready — ${totalFilled}/${files.length} filled`
              : `${totalFilled}/${files.length} filled — required files missing`}
          </div>
          <button
            onClick={() => setShowHelp(!showHelp)}
            className="btn-ghost p-1.5"
            title="How input files work"
          >
            <Info className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Help panel */}
      {showHelp && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800">
          <h3 className="font-semibold mb-2">How Input Files Work</h3>
          <ul className="space-y-1.5 text-xs">
            <li>
              • <strong>GOAL.md</strong> and <strong>RESOURCES.md</strong> are{" "}
              <strong>required</strong> — the pipeline will not start without
              them.
            </li>
            <li>
              • <strong>CONSTRAINTS.md</strong> and{" "}
              <strong>REFERENCES.md</strong> are <strong>optional</strong> but
              help agents make better decisions.
            </li>
            <li>
              • Each file is a Markdown template with sections to fill. Replace
              the instructions and examples with your actual content.
            </li>
            <li>
              • The <strong>requirements-completer</strong> agent reads all input
              files to generate the project requirements.
            </li>
            <li>
              • Changes are saved to disk immediately. Use{" "}
              <code className="rounded bg-blue-100 px-1">Ctrl+S</code> to save
              quickly.
            </li>
            <li>
              • Use <strong>Reset</strong> to restore a file to its blank
              template.
            </li>
          </ul>
        </div>
      )}

      {/* Messages */}
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-600">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700">
          {successMsg}
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-end gap-0 border-b border-slate-200">
        {FILE_META.map((meta, idx) => (
          <FileTab
            key={meta.filename}
            meta={meta}
            file={files[idx]}
            active={activeTab === idx}
            onClick={() => setActiveTab(idx)}
            hasUnsaved={hasUnsaved(meta.filename)}
          />
        ))}
      </div>

      {/* Active file editor */}
      {activeMeta && (
        <div className="card border border-slate-200 bg-white">
          {/* File header */}
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="text-xl">{activeMeta.icon}</span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-800">
                    {activeMeta.label}
                  </h3>
                  <StatusBadge
                    filled={activeFile?.filled}
                    required={activeMeta.required}
                  />
                  {hasUnsaved(activeMeta.filename) && (
                    <span className="text-[10px] font-medium text-amber-600 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                      Unsaved changes
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  {activeMeta.description}
                </p>
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2">
              {/* Mode toggle */}
              <div className="flex rounded-lg border border-slate-200 overflow-hidden">
                <button
                  onClick={() => setMode("edit")}
                  className={clsx(
                    "flex items-center gap-1 px-2.5 py-1 text-xs transition-colors",
                    mode === "edit"
                      ? "bg-blue-50 text-blue-700 font-medium"
                      : "text-slate-500 hover:bg-slate-50"
                  )}
                >
                  <Pencil className="h-3 w-3" />
                  Edit
                </button>
                <button
                  onClick={() => setMode("preview")}
                  className={clsx(
                    "flex items-center gap-1 px-2.5 py-1 text-xs transition-colors border-l border-slate-200",
                    mode === "preview"
                      ? "bg-blue-50 text-blue-700 font-medium"
                      : "text-slate-500 hover:bg-slate-50"
                  )}
                >
                  <Eye className="h-3 w-3" />
                  Preview
                </button>
              </div>

              <button
                onClick={handleReset}
                disabled={resetting}
                className="btn-ghost text-xs"
                title="Reset to blank template"
              >
                {resetting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                Reset
              </button>
              <button
                onClick={handleSave}
                disabled={saving || !hasUnsaved(activeMeta.filename)}
                className={clsx(
                  "text-xs",
                  hasUnsaved(activeMeta.filename) ? "btn-success" : "btn-ghost"
                )}
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save
              </button>
            </div>
          </div>

          {/* Editor / Preview area */}
          <div className="p-4">
            {mode === "edit" ? (
              <div className="relative">
                <textarea
                  ref={textareaRef}
                  value={activeContent}
                  onChange={(e) => handleContentChange(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-sm text-slate-700 placeholder:text-slate-300 focus:border-blue-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100 transition-colors resize-y"
                  style={{ minHeight: "400px", maxHeight: "calc(100vh - 380px)" }}
                  spellCheck={false}
                  placeholder={`Start editing ${activeMeta.filename}...`}
                />
                <div className="absolute bottom-3 right-3 flex items-center gap-3 text-[10px] text-slate-400">
                  <span>{activeContent.split("\n").length} lines</span>
                  <span>{activeContent.length} chars</span>
                  <span className="hidden sm:inline">Ctrl+S to save</span>
                </div>
              </div>
            ) : (
              <MarkdownPreview content={activeContent} />
            )}
          </div>

          {/* File path */}
          <div className="border-t border-slate-100 px-4 py-2 flex items-center justify-between">
            <span className="font-mono text-[10px] text-slate-400">
              input/{activeMeta.filename}
            </span>
            {activeFile?.lastModified && (
              <span className="text-[10px] text-slate-400">
                Last modified:{" "}
                {new Date(activeFile.lastModified).toLocaleString()}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Validation summary card */}
      {!requiredFilled && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-500 mt-0.5 shrink-0" />
            <div>
              <h4 className="text-sm font-semibold text-amber-800">
                Pipeline cannot start yet
              </h4>
              <p className="mt-1 text-xs text-amber-700">
                Please fill in the required input files before starting the
                pipeline:
              </p>
              <ul className="mt-2 space-y-1">
                {files
                  .filter((f) => f.required && !f.filled)
                  .map((f) => {
                    const meta = FILE_META.find(
                      (m) => m.filename === f.filename
                    );
                    return (
                      <li
                        key={f.filename}
                        className="flex items-center gap-2 text-xs text-amber-700"
                      >
                        <span className="text-base">{meta?.icon}</span>
                        <button
                          onClick={() => {
                            const idx = FILE_META.findIndex(
                              (m) => m.filename === f.filename
                            );
                            if (idx >= 0) setActiveTab(idx);
                          }}
                          className="underline hover:text-amber-900 font-medium"
                        >
                          {f.label}
                        </button>
                        <span className="text-amber-500">— not filled</span>
                      </li>
                    );
                  })}
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
