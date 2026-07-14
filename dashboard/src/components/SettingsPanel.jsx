import { useState, useEffect } from "react";
import {
  Settings,
  Save,
  RotateCcw,
  Info,
  Cpu,
  Check,
  Wifi,
  WifiOff,
  Type,
} from "lucide-react";

const SETTINGS_KEY = "agent-teams-pipeline-settings";

const defaultSettings = {
  toStage: "",
  fromStage: "",
  auditCycles: "2",
  timeout: "300000",
  maxRetries: "2",
  model: "",
  fresh: false,
  noRefine: false,
  forceRefine: false,
  verbose: false,
  skipStages: "",
  dryRun: false,
  brandName: "",
};

export default function SettingsPanel() {
  const [settings, setSettings] = useState({ ...defaultSettings });
  const [saved, setSaved] = useState(false);
  const [providers, setProviders] = useState([]);
  const [selectedProvider, setSelectedProvider] = useState(null);
  const [selectedModel, setSelectedModel] = useState(null);
  const [detectedModel, setDetectedModel] = useState(null);
  const [providerLoading, setProviderLoading] = useState(true);
  const [providerSaving, setProviderSaving] = useState(false);
  const [providerMsg, setProviderMsg] = useState(null);

  const update = (key, value) => {
    setSettings({ ...settings, [key]: value });
    setSaved(false);
  };

  const reset = () => {
    setSettings({ ...defaultSettings });
    setSaved(false);
  };

  const save = () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify(settings)
    );
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  useState(() => {
    try {
      const stored = localStorage.getItem(SETTINGS_KEY);
      if (stored) setSettings(JSON.parse(stored));
    } catch {
      /* use defaults */
    }
  });

  useEffect(() => {
    fetch("/api/providers")
      .then((r) => r.json())
      .then((data) => {
        setProviders(data.providers || []);
        setSelectedProvider(data.selected);
        setSelectedModel(data.selectedModel || null);
        setDetectedModel(data.detected);
        setProviderLoading(false);
      })
      .catch(() => setProviderLoading(false));
  }, []);

  const selectProvider = async (providerId) => {
    const provider = providers.find((p) => p.id === providerId);
    const defaultModel = provider?.model || null;
    setProviderSaving(true);
    setProviderMsg(null);
    try {
      const res = await fetch("/api/providers/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId, model: defaultModel }),
      });
      const data = await res.json();
      if (data.success) {
        setSelectedProvider(providerId);
        setSelectedModel(data.model);
        setDetectedModel({ provider: data.provider, model: data.model });
        setProviderMsg({ type: "success", text: `Using ${providerId} (${data.model})` });
      } else {
        setProviderMsg({ type: "error", text: data.error || "Failed to select provider" });
      }
    } catch {
      setProviderMsg({ type: "error", text: "Network error selecting provider" });
    }
    setProviderSaving(false);
    setTimeout(() => setProviderMsg(null), 4000);
  };

  const selectModel = async (modelId) => {
    if (!selectedProvider) return;
    setProviderSaving(true);
    setProviderMsg(null);
    try {
      const res = await fetch("/api/providers/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: selectedProvider, model: modelId }),
      });
      const data = await res.json();
      if (data.success) {
        setSelectedModel(data.model);
        setDetectedModel({ provider: data.provider, model: data.model });
        setProviderMsg({ type: "success", text: `Model set to ${data.model}` });
      } else {
        setProviderMsg({ type: "error", text: data.error || "Failed to select model" });
      }
    } catch {
      setProviderMsg({ type: "error", text: "Network error selecting model" });
    }
    setProviderSaving(false);
    setTimeout(() => setProviderMsg(null), 4000);
  };

  const resetProvider = async () => {
    setProviderSaving(true);
    setProviderMsg(null);
    try {
      const res = await fetch("/api/providers/reset", { method: "POST" });
      const data = await res.json();
      if (data.success) {
        setSelectedProvider(null);
        setSelectedModel(null);
        setDetectedModel(data.model ? { provider: data.provider, model: data.model } : null);
        setProviderMsg({ type: "success", text: "Reset to auto-detection" });
        const fresh = await fetch("/api/providers").then((r) => r.json());
        setProviders(fresh.providers || []);
        setSelectedProvider(fresh.selected);
        setSelectedModel(fresh.selectedModel || null);
        setDetectedModel(fresh.detected);
      }
    } catch {
      setProviderMsg({ type: "error", text: "Network error resetting provider" });
    }
    setProviderSaving(false);
    setTimeout(() => setProviderMsg(null), 4000);
  };

  const activeProvider = providers.find((p) => p.id === selectedProvider) || providers[0];
  const activeModels = activeProvider?.models || [];

  return (
    <div className="max-w-2xl space-y-6">
      <div className="flex items-center gap-2">
        <Settings className="h-5 w-5 text-blue-600" />
        <h2 className="text-lg font-semibold text-slate-800">
          Pipeline Settings
        </h2>
      </div>

      <div className="card p-6 space-y-6">
        <div className="flex items-start gap-2 rounded-lg bg-blue-50 border border-blue-200 p-3 text-xs text-blue-700">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            These settings are saved locally and used as defaults when starting
            the pipeline. You can also override them per-run in the Pipeline
            Controls panel.
          </span>
        </div>

        {/* Brand Name */}
        <label className="block space-y-1.5">
          <div className="flex items-center gap-2">
            <Type className="h-4 w-4 text-slate-500" />
            <span className="text-xs font-medium text-slate-600">
              Brand Name
            </span>
          </div>
          <input
            type="text"
            className="input"
            value={settings.brandName}
            onChange={(e) => update("brandName", e.target.value)}
            placeholder="AGENT-TEAMS"
            maxLength={24}
          />
          <span className="text-[10px] text-slate-400">
            The name displayed in the header bar. Leave empty for default.
          </span>
        </label>

        {/* AI Provider Selection */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-slate-500" />
            <span className="text-xs font-medium text-slate-600">
              AI Provider
            </span>
          </div>

          {providerLoading ? (
            <div className="text-xs text-slate-400 py-2">Detecting providers…</div>
          ) : providers.length === 0 ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>No AI providers configured. Add an API key in your opencode auth config to enable LLM features.</span>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                {providers.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => selectProvider(p.id)}
                    disabled={providerSaving}
                    className={`flex items-start gap-2 rounded-lg border p-3 text-left text-sm transition-colors ${
                      selectedProvider === p.id
                        ? "border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-500"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="font-medium truncate">{p.label}</div>
                      <div className="text-[10px] text-slate-400 truncate mt-0.5">
                        {p.description || p.model}
                      </div>
                    </div>
                    {selectedProvider === p.id && (
                      <Check className="h-4 w-4 text-blue-500 shrink-0 mt-0.5" />
                    )}
                    <Wifi className={`h-3 w-3 shrink-0 mt-1 ${p.type === "oauth" ? "text-green-500" : "text-slate-400"}`} />
                  </button>
                ))}
              </div>

              {/* Model selector for active provider */}
              {activeProvider && activeModels.length > 1 && (
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">
                    Model ({activeProvider.label})
                  </span>
                  <select
                    className="input"
                    value={selectedModel || activeProvider.model}
                    onChange={(e) => selectModel(e.target.value)}
                    disabled={providerSaving}
                  >
                    {activeModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="flex items-center gap-2">
                {detectedModel && (
                  <span className="text-[10px] text-slate-400">
                    Active: <span className="font-medium text-slate-600">{detectedModel.provider}</span> / {detectedModel.model}
                  </span>
                )}
                {selectedProvider && (
                  <button
                    onClick={resetProvider}
                    disabled={providerSaving}
                    className="text-[10px] text-slate-400 hover:text-slate-600 underline"
                  >
                    Reset to auto
                  </button>
                )}
              </div>

              {providerMsg && (
                <div className={`text-xs px-2 py-1 rounded ${providerMsg.type === "success" ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"}`}>
                  {providerMsg.text}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-slate-200" />

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1.5">
            <span className="text-xs font-medium text-slate-600">
              Run To Stage
            </span>
            <select
              className="input"
              value={settings.toStage}
              onChange={(e) => update("toStage", e.target.value)}
            >
              <option value="">All Stages (1-6)</option>
              <option value="1">Stage 1 — Requirements</option>
              <option value="2">Stage 2 — Planning</option>
              <option value="3">Stage 3 — Audit</option>
              <option value="4">Stage 4 — Refinement</option>
              <option value="5">Stage 5 — Execution</option>
              <option value="6">Stage 6 — Review</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="text-xs font-medium text-slate-600">
              Start From Stage
            </span>
            <select
              className="input"
              value={settings.fromStage}
              onChange={(e) => update("fromStage", e.target.value)}
            >
              <option value="">Auto (resume from saved state)</option>
              <option value="1">Stage 1 — Requirements</option>
              <option value="2">Stage 2 — Planning</option>
              <option value="3">Stage 3 — Audit</option>
              <option value="4">Stage 4 — Refinement</option>
              <option value="5">Stage 5 — Execution</option>
              <option value="6">Stage 6 — Review</option>
            </select>
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-1.5">
            <span className="text-xs font-medium text-slate-600">
              Audit Cycles
            </span>
            <input
              type="number"
              min="1"
              max="5"
              className="input"
              value={settings.auditCycles}
              onChange={(e) => update("auditCycles", e.target.value)}
            />
          </label>

          <label className="space-y-1.5">
            <span className="text-xs font-medium text-slate-600">
              Timeout (ms)
            </span>
            <input
              type="number"
              min="60000"
              step="60000"
              className="input"
              value={settings.timeout}
              onChange={(e) => update("timeout", e.target.value)}
            />
          </label>

          <label className="space-y-1.5">
            <span className="text-xs font-medium text-slate-600">
              Max Retries
            </span>
            <input
              type="number"
              min="0"
              max="5"
              className="input"
              value={settings.maxRetries}
              onChange={(e) => update("maxRetries", e.target.value)}
            />
          </label>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-600">
            Model Override
          </span>
          <input
            type="text"
            className="input"
            value={settings.model}
            onChange={(e) => update("model", e.target.value)}
            placeholder={`Default: ${detectedModel?.model || "auto-detected"}`}
          />
          <span className="text-[10px] text-slate-400">
            Leave empty to use the provider's default model. Override takes precedence over provider selection.
          </span>
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-600">
            Skip Stages
          </span>
          <input
            type="text"
            className="input"
            value={settings.skipStages}
            onChange={(e) => update("skipStages", e.target.value)}
            placeholder="Comma-separated stage numbers, e.g. 3,5"
          />
        </label>

        <div className="space-y-3">
          <span className="text-xs font-medium text-slate-600">Flags</span>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              {
                key: "fresh",
                label: "Fresh Start",
                desc: "Clear all runtime state and start from scratch",
              },
              {
                key: "noRefine",
                label: "No Refinement",
                desc: "Skip the plan refinement stage even if audit finds issues",
              },
              {
                key: "forceRefine",
                label: "Force Refinement",
                desc: "Always run refinement regardless of audit verdict",
              },
              {
                key: "verbose",
                label: "Verbose Output",
                desc: "Enable detailed logging",
              },
              {
                key: "dryRun",
                label: "Dry Run",
                desc: "Validate the pipeline configuration without executing",
              },
            ].map(({ key, label, desc }) => (
              <label
                key={key}
                className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50/50 p-3 cursor-pointer hover:bg-slate-50 transition-colors"
              >
                <input
                  type="checkbox"
                  checked={settings[key]}
                  onChange={(e) => update(key, e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 bg-white text-blue-600 focus:ring-blue-500 focus:ring-offset-0"
                />
                <div>
                  <span className="text-sm font-medium text-slate-700">
                    {label}
                  </span>
                  <p className="mt-0.5 text-[10px] text-slate-400">{desc}</p>
                </div>
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 border-t border-slate-200 pt-4">
          <button onClick={save} className="btn-primary">
            <Save className="h-4 w-4" />
            {saved ? "Saved!" : "Save Settings"}
          </button>
          <button onClick={reset} className="btn-ghost">
            <RotateCcw className="h-4 w-4" />
            Reset to Defaults
          </button>
        </div>
      </div>
    </div>
  );
}