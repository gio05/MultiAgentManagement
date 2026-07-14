import { useState, useEffect, useCallback } from "react";
import { clsx } from "clsx";
import {
  Server,
  CheckCircle2,
  XCircle,
  Search,
  Key,
  Eye,
  EyeOff,
  Save,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle,
  X,
  Plug,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

// ─── Logo background colors ────────────────────────────────────────────────

const SERVER_LOGO_BG = {
  wordpress:   "bg-blue-50",
  buffer:      "bg-slate-100",
  umami:       "bg-slate-100",
};

function ServerLogo({ toolId, size = "h-5 w-5", className = "" }) {
  return (
    <img
      src={`/logos/mcp/${toolId}.svg`}
      alt={toolId}
      className={clsx(size, "object-contain", className)}
      onError={(e) => {
        e.target.style.display = "none";
        e.target.nextElementSibling?.classList.remove("hidden");
      }}
    />
  );
}

function ServerLogoWithFallback({ toolId, size = "h-5 w-5", className = "" }) {
  return (
    <>
      <ServerLogo toolId={toolId} size={size} className={className} />
      <Server className={clsx(size, "hidden text-slate-400", className)} />
    </>
  );
}

// ─── Credential Editor Modal ────────────────────────────────────────────────

function CredentialModal({ credential, onSave, onDelete, onClose }) {
  const [value, setValue] = useState("");
  const [showValue, setShowValue] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const handleSave = async () => {
    if (!value.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await onSave(credential.key, value.trim());
      if (result?.success) {
        onClose();
      } else {
        setError(result?.error || "Failed to save");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (credential.source !== "project") return;
    setSaving(true);
    try {
      await onDelete(credential.key);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <form
        autoComplete="off"
        onSubmit={(e) => { e.preventDefault(); handleSave(); }}
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        {/* Header */}
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Key className="h-5 w-5 text-amber-500" />
            <h3 className="text-lg font-semibold text-slate-800">{credential.key}</h3>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Current status */}
        <div className="mb-4 rounded-lg bg-slate-50 p-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-slate-500">Status:</span>
            <span className={clsx("font-medium", credential.isSet ? "text-emerald-600" : "text-red-500")}>
              {credential.isSet ? "Configured" : "Not set"}
            </span>
          </div>
          {credential.isSet && (
            <>
              <div className="mt-1 flex items-center justify-between">
                <span className="text-slate-500">Current value:</span>
                <code className="font-mono text-xs text-slate-600">{credential.masked}</code>
              </div>
              <div className="mt-1 flex items-center justify-between">
                <span className="text-slate-500">Source:</span>
                <span className={clsx(
                  "badge text-[10px]",
                  credential.source === "project" ? "bg-blue-50 text-blue-600" : "bg-slate-100 text-slate-500"
                )}>
                  {credential.source === "project" ? "Project-specific" : "Global .env"}
                </span>
              </div>
            </>
          )}
        </div>

        {/* Input */}
        <div className="mb-4">
          <label className="mb-1 block text-sm font-medium text-slate-700">
            New Value (saved to project env)
          </label>
          <div className="relative">
            <input type="text" name="prevent_autofill" style={{ display: "none" }} tabIndex={-1} />
            <input
              type={showValue ? "text" : "password"}
              className="input w-full pr-10 font-mono text-sm"
              placeholder={`Enter ${credential.key}...`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoFocus
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              data-form-type="other"
            />
            <button
              type="button"
              onClick={() => setShowValue(!showValue)}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-600"
              title={showValue ? "Hide" : "Show"}
            >
              {showValue ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-3 flex items-center gap-2 rounded-lg bg-red-50 p-2 text-sm text-red-600">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center justify-between">
          <div>
            {credential.source === "project" && credential.isSet && (
              <button
                type="button"
                onClick={handleDelete}
                disabled={saving}
                className="btn text-xs text-red-500 hover:bg-red-50 gap-1"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn text-sm text-slate-500 hover:bg-slate-100">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !value.trim()}
              className="btn bg-blue-600 text-sm text-white hover:bg-blue-700 disabled:opacity-50 gap-1.5"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Save
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ─── Connector Card ─────────────────────────────────────────────────────────

function ConnectorCard({ server, onEditCredential, credentials }) {
  const bg = SERVER_LOGO_BG[server.toolId] || "bg-slate-100";
  const allSet = server.configured;

  // Friendly display name
  const displayName = server.toolId
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());

  return (
    <div
      className={clsx(
        "group relative rounded-xl border bg-white p-5 transition-all hover:shadow-md",
        allSet
          ? "border-emerald-200 hover:border-emerald-300"
          : "border-slate-200 hover:border-blue-300"
      )}
    >
      {/* Status indicator dot */}
      <div className={clsx(
        "absolute right-3 top-3 h-2.5 w-2.5 rounded-full ring-2 ring-white",
        allSet ? "bg-emerald-400" : "bg-amber-400"
      )} />

      {/* Logo + Name */}
      <div className="flex items-center gap-3 mb-3">
        <div className={clsx("flex h-11 w-11 items-center justify-center rounded-xl shrink-0 p-2", bg)}>
          <ServerLogoWithFallback toolId={server.toolId} size="h-full w-full" />
        </div>
        <div className="min-w-0">
          <h3 className="font-semibold text-slate-800 text-sm">{displayName}</h3>
          <span className={clsx(
            "text-[10px] font-medium uppercase tracking-wide",
            allSet ? "text-emerald-500" : "text-amber-500"
          )}>
            {allSet ? "Connected" : "Not connected"}
          </span>
        </div>
      </div>

      {/* Description */}
      <p className="text-xs text-slate-500 leading-relaxed mb-4 line-clamp-2">
        {server.purpose}
      </p>

      {/* Credentials */}
      {server.requiredCredentials.length > 0 && (
        <div className="space-y-1.5">
          {server.requiredCredentials.map((cred) => {
            const credInfo = credentials.find((c) => c.key === cred);
            const isSet = credInfo?.isSet;
            return (
              <button
                key={cred}
                onClick={() =>
                  onEditCredential(
                    credInfo || { key: cred, isSet: false, source: "none", usedBy: [server.toolId], masked: null }
                  )
                }
                className={clsx(
                  "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors",
                  isSet
                    ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                    : "bg-slate-50 text-slate-500 hover:bg-slate-100"
                )}
              >
                {isSet ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                )}
                <span className="font-mono flex-1 truncate">{cred}</span>
                {isSet && credInfo?.masked && (
                  <code className="font-mono text-[10px] text-emerald-400 shrink-0">{credInfo.masked}</code>
                )}
                {!isSet && (
                  <span className="text-[10px] text-blue-500 font-medium shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                    Configure
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {server.requiredCredentials.length === 0 && (
        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <CheckCircle2 className="h-3 w-3" />
          No credentials needed
        </div>
      )}
    </div>
  );
}

// ─── Toast ──────────────────────────────────────────────────────────────────

function Toast({ message, type = "success", onDismiss }) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, 4000);
    return () => clearTimeout(timer);
  }, [onDismiss]);

  return (
    <div
      className={clsx(
        "fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg px-4 py-3 text-sm shadow-lg transition-all animate-in fade-in slide-in-from-bottom-4",
        type === "success" ? "bg-emerald-600 text-white" : "bg-red-600 text-white"
      )}
    >
      {type === "success" ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
      {message}
      <button onClick={onDismiss} className="ml-2 opacity-70 hover:opacity-100">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function McpServers() {
  const {
    mcp,
    mcpPresets,
    mcpCredentials,
    fetchMcpServers,
    fetchMcpPresets,
    fetchMcpCredentials,
    setMcpCredentials,
    deleteMcpCredential,
    setMcpProjectConfig,
    activateMcpPreset,
  } = usePipeline();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all"); // all | connected | pending
  const [editingCredential, setEditingCredential] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    fetchMcpPresets();
    fetchMcpCredentials();
  }, []);

  const showToast = useCallback((message, type = "success") => {
    setToast({ message, type });
  }, []);

  const handleSaveCredential = async (key, value) => {
    const result = await setMcpCredentials({ [key]: value });
    if (result?.success) {
      showToast(`${key} saved`);
    }
    return result;
  };

  const handleDeleteCredential = async (key) => {
    const result = await deleteMcpCredential(key);
    if (result?.success) {
      showToast(`${key} removed`);
    }
    return result;
  };

  // Filtering
  const filtered = mcp.filter((s) => {
    if (filter === "connected" && !s.configured) return false;
    if (filter === "pending" && s.configured) return false;
    if (search && !s.toolId.toLowerCase().includes(search.toLowerCase()) && !s.purpose.toLowerCase().includes(search.toLowerCase()))
      return false;
    return true;
  });

  const connectedCount = mcp.filter((s) => s.configured).length;
  const pendingCount = mcp.filter((s) => !s.configured).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100 text-blue-600">
            <Plug className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-800">Connectors</h2>
            <p className="text-xs text-slate-500">
              Connect your tools and services
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="badge bg-emerald-100 text-emerald-700 gap-1">
            <CheckCircle2 className="h-3 w-3" />
            {connectedCount} connected
          </span>
          {pendingCount > 0 && (
            <span className="badge bg-amber-100 text-amber-700 gap-1">
              <AlertCircle className="h-3 w-3" />
              {pendingCount} pending
            </span>
          )}
        </div>
      </div>

      {/* Search + Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            className="input pl-9"
            placeholder="Search connectors..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex gap-1">
          {[
            { id: "all", label: `All (${mcp.length})` },
            { id: "connected", label: `Connected (${connectedCount})` },
            { id: "pending", label: `Pending (${pendingCount})` },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={clsx(
                "btn text-xs",
                filter === f.id ? "bg-blue-50 text-blue-700" : "text-slate-500 hover:bg-slate-100"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Connector Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {filtered.map((server) => (
          <ConnectorCard
            key={server.toolId}
            server={server}
            onEditCredential={setEditingCredential}
            credentials={mcpCredentials}
          />
        ))}
      </div>

      {filtered.length === 0 && (
        <div className="py-16 text-center text-sm text-slate-400">
          {search ? "No connectors match your search." : "No connectors available."}
        </div>
      )}

      {/* Credential Modal */}
      {editingCredential && (
        <CredentialModal
          credential={editingCredential}
          onSave={handleSaveCredential}
          onDelete={handleDeleteCredential}
          onClose={() => setEditingCredential(null)}
        />
      )}

      {/* Toast */}
      {toast && (
        <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />
      )}
    </div>
  );
}
