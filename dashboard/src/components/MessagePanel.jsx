import { useState, useEffect, useRef } from "react";
import { clsx } from "clsx";
import {
  MessageSquare,
  Send,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Trash2,
  Clock,
  Slack,
  Monitor,
  Globe,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Info,
  Zap,
  Search,
  ArrowUpRight,
  Bot,
  User,
  Sparkles,
  Database,
  HelpCircle,
  FileEdit,
  BarChart3,
  Activity,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";
import { api } from "../lib/api";

// ── Intent & status config ──────────────────────────────────────────────────

const intentConfig = {
  query:          { label: "Question",       color: "text-blue-700 bg-blue-50 border-blue-200",     icon: Search,      dot: "bg-blue-500" },
  data_request:   { label: "Data Request",   color: "text-cyan-700 bg-cyan-50 border-cyan-200",     icon: Database,    dot: "bg-cyan-500" },
  change_request: { label: "Change Request", color: "text-amber-700 bg-amber-50 border-amber-200",  icon: Zap,         dot: "bg-amber-500" },
  system_change:  { label: "Blocked",        color: "text-red-700 bg-red-50 border-red-200",        icon: XCircle,     dot: "bg-red-500" },
};

const statusConfig = {
  classifying:  { label: "Classifying...", icon: Loader2,      color: "text-slate-500",    animate: true },
  answering:    { label: "Thinking...",    icon: Sparkles,     color: "text-blue-500",     animate: true },
  interrupting: { label: "Interrupting...",icon: Zap,          color: "text-amber-500",    animate: true },
  completed:    { label: "Done",           icon: CheckCircle2, color: "text-emerald-500",  animate: false },
  failed:       { label: "Failed",         icon: XCircle,      color: "text-red-500",      animate: false },
};

const sourceIcons = {
  dashboard: Monitor,
  slack:     Slack,
  api:       Globe,
};

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}

// ── Chat message bubble ─────────────────────────────────────────────────────

function MessageBubble({ msg }) {
  const sc = statusConfig[msg.status] || statusConfig.classifying;
  const ic = intentConfig[msg.intent] || null;
  const StatusIcon = sc.icon;
  const SourceIcon = sourceIcons[msg.source] || Globe;
  const isProcessing = msg.status === "classifying" || msg.status === "answering" || msg.status === "interrupting";

  return (
    <div className="space-y-2">
      {/* User message (right-aligned) */}
      <div className="flex justify-end gap-2">
        <div className="max-w-[80%] space-y-1">
          <div className={clsx(
            "rounded-2xl rounded-tr-sm px-4 py-2.5 text-sm shadow-sm",
            msg.intent === "change_request"
              ? "bg-amber-500 text-white"
              : msg.intent === "data_request"
                ? "bg-cyan-600 text-white"
                : msg.intent === "system_change"
                  ? "bg-red-500 text-white"
                  : "bg-blue-600 text-white"
          )}>
            {msg.message}
          </div>
          <div className="flex items-center justify-end gap-2 px-1">
            <SourceIcon className="h-2.5 w-2.5 text-slate-400" />
            <span className="text-[10px] text-slate-400">{msg.author}</span>
            <span className="text-[10px] text-slate-300">{fmtTime(msg.createdAt)}</span>
            {ic && (
              <span className={clsx("inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-medium", ic.color)}>
                <ic.icon className="h-2 w-2" />
                {ic.label}
              </span>
            )}
          </div>
        </div>
        <div className={clsx(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full mt-1",
          msg.intent === "change_request" ? "bg-amber-100" :
          msg.intent === "data_request" ? "bg-cyan-100" :
          msg.intent === "system_change" ? "bg-red-100" : "bg-blue-100"
        )}>
          <User className={clsx(
            "h-3.5 w-3.5",
            msg.intent === "change_request" ? "text-amber-600" :
            msg.intent === "data_request" ? "text-cyan-600" :
            msg.intent === "system_change" ? "text-red-600" : "text-blue-600"
          )} />
        </div>
      </div>

      {/* Assistant response (left-aligned) */}
      {(msg.response || isProcessing) && (
        <div className="flex gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 mt-1">
            <Bot className="h-3.5 w-3.5 text-slate-500" />
          </div>
          <div className="max-w-[80%] space-y-1">
            {isProcessing ? (
              <div className="rounded-2xl rounded-tl-sm bg-slate-100 px-4 py-3 shadow-sm">
                <div className="flex items-center gap-2">
                  <StatusIcon className={clsx("h-4 w-4", sc.color, sc.animate && "animate-spin")} />
                  <span className={clsx("text-sm font-medium", sc.color)}>{sc.label}</span>
                </div>
              </div>
            ) : (
              <div className={clsx(
                "rounded-2xl rounded-tl-sm px-4 py-2.5 text-sm shadow-sm whitespace-pre-wrap",
                msg.status === "failed"
                  ? "bg-red-50 text-red-700 border border-red-200"
                  : msg.intent === "system_change"
                    ? "bg-red-50 text-red-800 border border-red-300"
                    : msg.intent === "change_request"
                      ? "bg-amber-50 text-amber-900 border border-amber-200"
                      : msg.intent === "data_request"
                        ? "bg-cyan-50 text-cyan-900 border border-cyan-200"
                        : "bg-slate-100 text-slate-700"
              )}>
                {msg.response}
              </div>
            )}
            {msg.response && (
              <div className="flex items-center gap-2 px-1">
                <StatusIcon className={clsx("h-2.5 w-2.5", sc.color, sc.animate && "animate-spin")} />
                <span className={clsx("text-[10px]", sc.color)}>{sc.label}</span>
                {msg.confidence != null && (
                  <span className="text-[10px] text-slate-300">
                    ({Math.round(msg.confidence * 100)}% confidence)
                  </span>
                )}
                {msg.interruptId && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-500">
                    <Zap className="h-2 w-2" />
                    Interrupt triggered
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Quick action suggestion chips ───────────────────────────────────────────

function QuickActions({ onSelect }) {
  const categories = [
    {
      intent: "query",
      label: "Project Status",
      icon: HelpCircle,
      color: "border-blue-200 bg-blue-50/50 hover:bg-blue-50 hover:border-blue-300",
      textColor: "text-blue-700",
      suggestions: [
        "What's the current pipeline status?",
        "How many tasks are completed?",
        "Which agents are active right now?",
        "Give me a project summary",
      ],
    },
    {
      intent: "data_request",
      label: "Fetch Data",
      icon: BarChart3,
      color: "border-cyan-200 bg-cyan-50/50 hover:bg-cyan-50 hover:border-cyan-300",
      textColor: "text-cyan-700",
      suggestions: [
        "Get the latest website analytics",
        "Show traffic stats for this week",
        "What are the top pages by views?",
        "Pull the latest metrics",
      ],
    },
    {
      intent: "change_request",
      label: "Request Changes",
      icon: FileEdit,
      color: "border-amber-200 bg-amber-50/50 hover:bg-amber-50 hover:border-amber-300",
      textColor: "text-amber-700",
      suggestions: [
        "Add a new section to the homepage",
        "Update the color scheme of the project",
        "Change the navigation layout",
        "Prioritize mobile responsive design",
      ],
    },
  ];

  return (
    <div className="space-y-4">
      {categories.map((cat) => {
        const CatIcon = cat.icon;
        return (
          <div key={cat.intent}>
            <div className="flex items-center gap-1.5 mb-2">
              <CatIcon className={clsx("h-3.5 w-3.5", cat.textColor)} />
              <span className={clsx("text-[11px] font-semibold uppercase tracking-wider", cat.textColor)}>
                {cat.label}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {cat.suggestions.map((s) => (
                <button
                  key={s}
                  onClick={() => onSelect(s, cat.intent)}
                  className={clsx(
                    "rounded-lg border px-3 py-2 text-left text-[11px] transition-all",
                    cat.color,
                    cat.textColor
                  )}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        );
      })}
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
    <div className="border-t border-slate-100">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-slate-50 transition-colors"
      >
        <Slack className="h-3.5 w-3.5 text-[#4A154B] shrink-0" />
        <span className="text-[11px] font-medium text-slate-600 flex-1">Slack Integration</span>
        <span className={clsx(
          "rounded-full px-1.5 py-0.5 text-[9px] font-medium border",
          config.slackConfigured
            ? "text-emerald-700 bg-emerald-50 border-emerald-200"
            : "text-slate-500 bg-slate-50 border-slate-200"
        )}>
          {config.slackConfigured ? "Connected" : "Setup"}
        </span>
        {expanded ? (
          <ChevronUp className="h-3 w-3 text-slate-400 shrink-0" />
        ) : (
          <ChevronDown className="h-3 w-3 text-slate-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-4 pb-4 space-y-3">
          <div className="space-y-2">
            {[
              { label: "Slack Webhook", url: `${serverBase}/api/interrupt/slack` },
              { label: "Message API", url: `${serverBase}/api/message` },
            ].map(({ label, url }) => (
              <div key={label} className="flex items-center gap-1">
                <span className="text-[10px] text-slate-500 w-20 shrink-0">{label}:</span>
                <code className="flex-1 rounded bg-slate-100 px-2 py-0.5 font-mono text-[9px] text-slate-600 truncate">
                  {url}
                </code>
                <button
                  onClick={() => copyToClipboard(url, label)}
                  className="btn-ghost p-0.5 shrink-0"
                  title="Copy URL"
                >
                  {copied === label ? (
                    <Check className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy className="h-3 w-3 text-slate-400" />
                  )}
                </button>
              </div>
            ))}
          </div>

          <div className="rounded border border-blue-100 bg-blue-50/50 px-3 py-2">
            <div className="flex items-start gap-2">
              <Info className="h-3 w-3 text-blue-500 mt-0.5 shrink-0" />
              <div className="text-[10px] text-blue-700 space-y-0.5">
                <p>Messages from Slack are automatically classified.</p>
                <p>Questions get answered, data requests fetch info, change requests trigger interrupts.</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main Component ──────────────────────────────────────────────────────────

export default function MessagePanel() {
  const {
    messages,
    activeMessage,
    pipelineRunning,
    cronRunning,
    sendMessage,
    clearMessages,
    fetchMessages,
  } = usePipeline();

  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [forceIntent, setForceIntent] = useState(null); // null = auto-detect
  const chatEndRef = useRef(null);

  // Refresh messages on mount
  useEffect(() => {
    fetchMessages();
  }, [fetchMessages]);

  // Auto-scroll to bottom when new messages arrive
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!input.trim() || sending) return;

    const text = input.trim();
    setInput("");
    setSending(true);

    try {
      await sendMessage({
        message: text,
        author: "dashboard-user",
        priority: "normal",
        autoResume: true,
        forceIntent,
      });
    } catch (err) {
      // Error is handled via WS events
    } finally {
      setSending(false);
    }
  };

  const handleQuickAction = (suggestion, intent) => {
    setInput(suggestion);
    setForceIntent(intent);
  };

  const handleClear = async () => {
    if (!confirm("Clear all message history?")) return;
    await clearMessages();
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const isRunning = pipelineRunning || cronRunning;

  const intentModes = [
    { key: null,             label: "Auto-detect",    icon: Sparkles, color: "text-violet-600 bg-violet-50 border-violet-200" },
    { key: "query",          label: "Question",       icon: Search,   color: "text-blue-600 bg-blue-50 border-blue-200" },
    { key: "data_request",   label: "Fetch Data",     icon: Database, color: "text-cyan-600 bg-cyan-50 border-cyan-200" },
    { key: "change_request", label: "Change Request", icon: Zap,      color: "text-amber-600 bg-amber-50 border-amber-200" },
  ];

  return (
    <div className="flex flex-col h-full max-h-[calc(100vh-6rem)]">
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center justify-center h-7 w-7 rounded-lg bg-blue-100">
            <MessageSquare className="h-3.5 w-3.5 text-blue-600" />
          </div>
          <div>
            <span className="text-sm font-semibold text-slate-700">Messages</span>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-[10px] text-slate-400">{messages.length} total</span>
              {isRunning && (
                <span className="flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[9px] font-medium text-emerald-700">
                  <Activity className="h-2 w-2 animate-pulse" />
                  Pipeline active
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {messages.length > 0 && (
            <button onClick={handleClear} className="btn-ghost gap-1 text-[10px] text-slate-400 hover:text-red-500">
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Chat messages area */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full py-8">
            {/* Hero */}
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-50 to-violet-50 ring-1 ring-blue-100 mb-4">
              <MessageSquare className="h-7 w-7 text-blue-400" />
            </div>
            <p className="text-sm font-semibold text-slate-700">Project Assistant</p>
            <p className="text-xs text-slate-400 max-w-sm mt-1 text-center">
              Ask questions, fetch data from connected services, or request changes to the pipeline — all without interrupting execution.
            </p>

            {/* Capability cards */}
            <div className="grid grid-cols-3 gap-3 mt-6 w-full max-w-lg">
              <div className="rounded-xl border border-blue-100 bg-blue-50/30 p-3 text-center">
                <div className="flex items-center justify-center h-8 w-8 rounded-lg bg-blue-100 mx-auto mb-2">
                  <HelpCircle className="h-4 w-4 text-blue-500" />
                </div>
                <p className="text-[11px] font-semibold text-blue-700">Ask Questions</p>
                <p className="text-[10px] text-blue-500 mt-0.5">Pipeline status, tasks, agents, costs</p>
              </div>
              <div className="rounded-xl border border-cyan-100 bg-cyan-50/30 p-3 text-center">
                <div className="flex items-center justify-center h-8 w-8 rounded-lg bg-cyan-100 mx-auto mb-2">
                  <Database className="h-4 w-4 text-cyan-500" />
                </div>
                <p className="text-[11px] font-semibold text-cyan-700">Fetch Data</p>
                <p className="text-[10px] text-cyan-500 mt-0.5">Analytics, APIs, connectors</p>
              </div>
              <div className="rounded-xl border border-amber-100 bg-amber-50/30 p-3 text-center">
                <div className="flex items-center justify-center h-8 w-8 rounded-lg bg-amber-100 mx-auto mb-2">
                  <FileEdit className="h-4 w-4 text-amber-500" />
                </div>
                <p className="text-[11px] font-semibold text-amber-700">Request Changes</p>
                <p className="text-[10px] text-amber-500 mt-0.5">Project & pipeline only</p>
              </div>
            </div>

            {/* Quick actions */}
            <div className="mt-6 w-full max-w-lg">
              <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-3">Try asking</p>
              <QuickActions onSelect={handleQuickAction} />
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <MessageBubble key={msg.id} msg={msg} />
          ))
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Slack integration (collapsible) */}
      <SlackSetupInfo />

      {/* Input area */}
      <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 space-y-2">
        {/* Intent mode selector */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-slate-400 mr-0.5">Mode:</span>
          {intentModes.map(({ key, label, icon: Icon, color }) => (
            <button
              key={label}
              type="button"
              onClick={() => setForceIntent(key)}
              className={clsx(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-all",
                forceIntent === key ? color : "text-slate-400 bg-white border-slate-200 hover:border-slate-300"
              )}
            >
              <Icon className="h-2.5 w-2.5" />
              {label}
            </button>
          ))}
        </div>

        {/* Input form */}
        <form onSubmit={handleSubmit} className="flex items-end gap-2">
          <div className="flex-1 relative">
            <textarea
              className="input min-h-[42px] max-h-32 resize-none text-sm pr-3 py-2.5"
              placeholder={
                forceIntent === "query"
                  ? "Ask a question about the project..."
                  : forceIntent === "data_request"
                    ? "What data do you want to fetch?"
                    : forceIntent === "change_request"
                       ? "Describe the project/pipeline change..."
                      : "Ask a question, fetch data, or request a change..."
              }
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={sending}
              rows={1}
            />
          </div>
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className={clsx(
              "btn gap-1.5 shrink-0 h-[42px] px-4",
              forceIntent === "change_request"
                ? "btn-warning"
                : forceIntent === "data_request"
                  ? "bg-cyan-600 hover:bg-cyan-700 text-white border-cyan-700"
                  : "btn-primary"
            )}
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            {sending ? "Sending..." : "Send"}
          </button>
        </form>

        {/* Helper text */}
        <div className="flex items-center gap-1 text-[10px] text-slate-400">
          <Info className="h-3 w-3" />
          <span>
            {forceIntent === null
              ? "Messages are auto-classified. Questions and data requests don't affect the pipeline."
              : forceIntent === "query"
                ? "Question mode — answers instantly without affecting the pipeline."
                : forceIntent === "data_request"
                  ? "Data mode — fetches from connected services without affecting the pipeline."
                  : "Change request mode — will pause pipeline and inject the requirement."
            }
          </span>
        </div>
      </div>
    </div>
  );
}
