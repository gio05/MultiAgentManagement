import { useState, useEffect } from "react";
import { clsx } from "clsx";
import {
  Zap,
  Send,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Trash2,
  RefreshCw,
  Clock,
  Slack,
  Monitor,
  Globe,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Info,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";
import { api } from "../lib/api";

// ── Priority config ─────────────────────────────────────────────────────────

const priorityConfig = {
  critical: { label: "Critical", color: "text-red-700 bg-red-50 border-red-200", dot: "bg-red-500" },
  high:     { label: "High",     color: "text-orange-700 bg-orange-50 border-orange-200", dot: "bg-orange-500" },
  normal:   { label: "Normal",   color: "text-blue-700 bg-blue-50 border-blue-200", dot: "bg-blue-500" },
  low:      { label: "Low",      color: "text-slate-600 bg-slate-50 border-slate-200", dot: "bg-slate-400" },
};

const statusConfig = {
  processing:  { label: "Processing",   icon: Loader2,      color: "text-blue-600",    animate: true },
  injected:    { label: "Injected",      icon: CheckCircle2, color: "text-emerald-600",  animate: false },
  replanning:  { label: "Re-planning",   icon: RefreshCw,    color: "text-amber-600",    animate: true },
  completed:   { label: "Completed",     icon: CheckCircle2, color: "text-emerald-600",  animate: false },
  failed:      { label: "Failed",        icon: XCircle,      color: "text-red-600",      animate: false },
};

const sourceIcons = {
  dashboard: Monitor,
  slack:     Slack,
  api:       Globe,
};

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// ── Interrupt history item ──────────────────────────────────────────────────

function InterruptItem({ interrupt }) {
  const [expanded, setExpanded] = useState(false);
  const sc = statusConfig[interrupt.status] || statusConfig.processing;
  const pc = priorityConfig[interrupt.priority] || priorityConfig.normal;
  const Icon = sc.icon;
  const SourceIcon = sourceIcons[interrupt.source] || Globe;

  return (
    <div className="border border-slate-100 rounded-lg overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50/50 transition-colors"
      >
        {/* Status icon */}
        <Icon className={clsx("h-4 w-4 shrink-0", sc.color, sc.animate && "animate-spin")} />

        {/* Message preview */}
        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium text-slate-700 truncate">{interrupt.message}</p>
          <div className="flex items-center gap-2 mt-0.5">
            <SourceIcon className="h-2.5 w-2.5 text-slate-400" />
            <span className="text-[10px] text-slate-400">{interrupt.author}</span>
            <span className="text-[10px] text-slate-300">|</span>
            <span className="text-[10px] text-slate-400">{fmtTime(interrupt.createdAt)}</span>
          </div>
        </div>

        {/* Priority badge */}
        <span className={clsx("shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-medium", pc.color)}>
          {pc.label}
        </span>

        {/* Expand chevron */}
        {expanded ? (
          <ChevronUp className="h-3 w-3 text-slate-400 shrink-0" />
        ) : (
          <ChevronDown className="h-3 w-3 text-slate-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-3 pb-3 border-t border-slate-50 space-y-2 bg-slate-50/30">
          <div className="pt-2">
            <p className="text-xs text-slate-600 whitespace-pre-wrap">{interrupt.message}</p>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <div>
              <span className="font-semibold text-slate-500 uppercase">Status</span>
              <div className={clsx("flex items-center gap-1 mt-0.5", sc.color)}>
                <Icon className={clsx("h-3 w-3", sc.animate && "animate-spin")} />
                <span>{sc.label}</span>
              </div>
            </div>
            <div>
              <span className="font-semibold text-slate-500 uppercase">Source</span>
              <div className="flex items-center gap-1 mt-0.5 text-slate-600">
                <SourceIcon className="h-3 w-3" />
                <span>{interrupt.source}</span>
              </div>
            </div>
            <div>
              <span className="font-semibold text-slate-500 uppercase">Time</span>
              <p className="text-slate-600 mt-0.5">{fmtDate(interrupt.createdAt)}</p>
            </div>
            <div>
              <span className="font-semibold text-slate-500 uppercase">Pipeline was running</span>
              <p className="text-slate-600 mt-0.5">{interrupt.pipelineWasRunning ? "Yes" : "No"}</p>
            </div>
          </div>
          {interrupt.error && (
            <div className="rounded bg-red-50 border border-red-200 px-2 py-1.5 text-[10px] text-red-700">
              {interrupt.error}
            </div>
          )}
          {interrupt.resumedPid && (
            <div className="text-[10px] text-slate-400">
              Resumed with PID: {interrupt.resumedPid}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Slack Setup Info ────────────────────────────────────────────────────────

function SlackSetupInfo() {
  const [config, setConfig] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(null);

  useEffect(() => {
    api.getInterruptConfig().then(setConfig).catch(() => {});
  }, []);

  const copyToClipboard = (text, key) => {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  };

  if (!config) return null;

  const serverBase = typeof window !== "undefined"
    ? `${window.location.protocol}//${window.location.hostname}:3001`
    : "http://localhost:3001";

  return (
    <div className="card border-slate-200 overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-slate-50 transition-colors"
      >
        <Slack className="h-4 w-4 text-[#4A154B] shrink-0" />
        <span className="text-xs font-semibold text-slate-700 flex-1">Slack Integration Setup</span>
        <span className={clsx(
          "rounded-full px-1.5 py-0.5 text-[9px] font-medium border",
          config.slackConfigured
            ? "text-emerald-700 bg-emerald-50 border-emerald-200"
            : "text-amber-700 bg-amber-50 border-amber-200"
        )}>
          {config.slackConfigured ? "Configured" : "Not Configured"}
        </span>
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-4 pb-4 border-t border-slate-100 space-y-4 pt-3">
          {/* Webhook URLs */}
          <div className="space-y-2">
            <h4 className="text-[10px] font-bold uppercase text-slate-500 tracking-wider">Webhook URLs</h4>

            {[
              { label: "Slash Command URL", url: `${serverBase}/api/interrupt/slack`, desc: "For Slack slash commands (e.g. /interrupt)" },
              { label: "Dashboard API", url: `${serverBase}/api/interrupt`, desc: "For direct API calls or Zapier" },
            ].map(({ label, url, desc }) => (
              <div key={label} className="space-y-1">
                <p className="text-[10px] font-medium text-slate-600">{label}</p>
                <div className="flex items-center gap-1">
                  <code className="flex-1 rounded bg-slate-100 px-2 py-1 font-mono text-[10px] text-slate-700 truncate">
                    {url}
                  </code>
                  <button
                    onClick={() => copyToClipboard(url, label)}
                    className="btn-ghost p-1 shrink-0"
                    title="Copy URL"
                  >
                    {copied === label ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <Copy className="h-3 w-3 text-slate-400" />
                    )}
                  </button>
                </div>
                <p className="text-[10px] text-slate-400">{desc}</p>
              </div>
            ))}
          </div>

          {/* Setup instructions */}
          <div className="space-y-2">
            <h4 className="text-[10px] font-bold uppercase text-slate-500 tracking-wider">Setup Steps</h4>
            <ol className="space-y-1.5 text-[11px] text-slate-600 list-decimal list-inside">
              <li>Go to <a href="https://api.slack.com/apps" target="_blank" rel="noopener" className="text-blue-600 underline">api.slack.com/apps</a> and create a new app</li>
              <li>Add a <strong>Slash Command</strong> (e.g. <code className="bg-slate-100 px-1 rounded">/interrupt</code>) pointing to the Slash Command URL above</li>
              <li>Install the app to your workspace</li>
              <li>Copy the <strong>Signing Secret</strong> and set the <code className="bg-slate-100 px-1 rounded">SLACK_SIGNING_SECRET</code> env variable</li>
              <li>Restart the dashboard server</li>
            </ol>
          </div>

          {/* Env vars */}
          <div className="space-y-2">
            <h4 className="text-[10px] font-bold uppercase text-slate-500 tracking-wider">Environment Variables</h4>
            <div className="rounded bg-slate-800 px-3 py-2 font-mono text-[10px] text-green-400 space-y-0.5">
              <p># Add to your .env or shell profile:</p>
              <p>export SLACK_SIGNING_SECRET="your-signing-secret"</p>
              <p># Optional (legacy slash commands):</p>
              <p>export SLACK_WEBHOOK_TOKEN="your-verification-token"</p>
            </div>
          </div>

          {/* Usage */}
          <div className="rounded border border-blue-100 bg-blue-50/50 px-3 py-2">
            <div className="flex items-start gap-2">
              <Info className="h-3.5 w-3.5 text-blue-500 mt-0.5 shrink-0" />
              <div className="text-[11px] text-blue-700 space-y-1">
                <p className="font-medium">Usage from Slack:</p>
                <p><code className="bg-blue-100 px-1 rounded">/interrupt Add dark mode to the settings page</code></p>
                <p><code className="bg-blue-100 px-1 rounded">/interrupt [critical] Fix the login page crash immediately</code></p>
                <p className="text-blue-500 text-[10px]">Prefix with [critical], [high], [normal], or [low] to set priority.</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Active Interrupt Banner ─────────────────────────────────────────────────

function ActiveInterruptBanner({ interrupt }) {
  if (!interrupt) return null;

  const sc = statusConfig[interrupt.status] || statusConfig.processing;
  const Icon = sc.icon;

  return (
    <div className="card border-amber-300 bg-amber-50 p-3">
      <div className="flex items-center gap-3">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100">
          <Zap className="h-4 w-4 text-amber-600" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-amber-800">Interrupt Active</span>
            <div className={clsx("flex items-center gap-1 text-[10px] font-medium", sc.color)}>
              <Icon className={clsx("h-3 w-3", sc.animate && "animate-spin")} />
              {sc.label}
            </div>
          </div>
          <p className="text-[11px] text-amber-700 truncate mt-0.5">{interrupt.message}</p>
        </div>
      </div>
    </div>
  );
}

// ── Main Component ──────────────────────────────────────────────────────────

export default function InterruptPanel() {
  const {
    interrupts,
    activeInterrupt,
    pipelineRunning,
    sendInterrupt,
    clearInterrupts,
    fetchInterrupts,
  } = usePipeline();

  const [message, setMessage] = useState("");
  const [priority, setPriority] = useState("normal");
  const [autoResume, setAutoResume] = useState(true);
  const [sending, setSending] = useState(false);
  const [lastResult, setLastResult] = useState(null);

  // Refresh interrupts on mount
  useEffect(() => {
    fetchInterrupts();
  }, [fetchInterrupts]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!message.trim() || sending) return;

    setSending(true);
    setLastResult(null);

    try {
      const result = await sendInterrupt({
        message: message.trim(),
        priority,
        author: "dashboard-user",
        autoResume,
      });
      setLastResult(result);
      if (result.success) {
        setMessage("");
      }
    } catch (err) {
      setLastResult({ success: false, error: err.message });
    } finally {
      setSending(false);
    }
  };

  const handleClear = async () => {
    if (!confirm("Clear all interrupt history?")) return;
    await clearInterrupts();
  };

  return (
    <div className="space-y-4">
      {/* Active interrupt banner */}
      <ActiveInterruptBanner interrupt={activeInterrupt} />

      {/* Send interrupt form */}
      <div className="card overflow-hidden">
        <div className="px-4 pt-3 pb-2 border-b border-slate-100 flex items-center gap-2">
          <Zap className="h-4 w-4 text-amber-500" />
          <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
            Inject New Requirement
          </span>
          {pipelineRunning && (
            <span className="ml-auto rounded-full bg-blue-50 border border-blue-200 px-1.5 py-0.5 text-[9px] font-medium text-blue-700">
              Pipeline running
            </span>
          )}
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3">
          <div>
            <label className="text-[10px] font-semibold uppercase text-slate-500 tracking-wider">
              New Requirement / Instruction
            </label>
            <textarea
              className="input mt-1 h-28 resize-y font-mono text-xs"
              placeholder="Describe the new requirement to inject...\n\nExample: Add dark mode toggle to the settings page with a system/light/dark preference selector"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              disabled={sending}
            />
          </div>

          <div className="flex items-center gap-4 flex-wrap">
            {/* Priority selector */}
            <div>
              <label className="text-[10px] font-semibold uppercase text-slate-500 tracking-wider block mb-1">
                Priority
              </label>
              <div className="flex gap-1">
                {Object.entries(priorityConfig).map(([key, cfg]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPriority(key)}
                    className={clsx(
                      "rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors",
                      priority === key ? cfg.color : "text-slate-400 bg-white border-slate-200 hover:border-slate-300"
                    )}
                  >
                    {cfg.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Auto-resume toggle */}
            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer mt-4">
              <input
                type="checkbox"
                checked={autoResume}
                onChange={(e) => setAutoResume(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 bg-white text-blue-600 focus:ring-blue-500 focus:ring-offset-0"
              />
              Auto re-plan & resume
            </label>
          </div>

          {/* Result feedback */}
          {lastResult && (
            <div className={clsx(
              "rounded-lg border px-3 py-2 text-xs flex items-center gap-2",
              lastResult.success
                ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                : "bg-red-50 border-red-200 text-red-700"
            )}>
              {lastResult.success ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0" />
              )}
              <span>
                {lastResult.success
                  ? `Interrupt injected successfully${autoResume ? " — pipeline re-planning..." : ""}`
                  : `Failed: ${lastResult.error}`}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <div className="flex items-center gap-1 text-[10px] text-slate-400">
              <AlertTriangle className="h-3 w-3" />
              <span>This will pause the pipeline, inject the requirement, and trigger re-planning</span>
            </div>
            <button
              type="submit"
              disabled={sending || !message.trim()}
              className="btn-warning gap-1.5"
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Zap className="h-4 w-4" />
              )}
              {sending ? "Injecting..." : "Inject & Re-plan"}
            </button>
          </div>
        </form>
      </div>

      {/* Slack integration setup */}
      <SlackSetupInfo />

      {/* Interrupt history */}
      <div className="card overflow-hidden">
        <div className="px-4 pt-3 pb-2 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
              Interrupt History
            </span>
            <span className="text-[10px] text-slate-400">{interrupts.length} total</span>
          </div>
          {interrupts.length > 0 && (
            <button onClick={handleClear} className="btn-ghost gap-1 text-[10px] text-slate-400 hover:text-red-500">
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>

        <div className="p-3 space-y-2">
          {interrupts.length === 0 ? (
            <div className="text-center py-6">
              <Zap className="h-8 w-8 text-slate-200 mx-auto mb-2" />
              <p className="text-xs text-slate-400">No interrupts yet</p>
              <p className="text-[10px] text-slate-300 mt-1">
                Send an interrupt from the form above or via Slack
              </p>
            </div>
          ) : (
            [...interrupts].reverse().map((interrupt) => (
              <InterruptItem key={interrupt.id} interrupt={interrupt} />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
