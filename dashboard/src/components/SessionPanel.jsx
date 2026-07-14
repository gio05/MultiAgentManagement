import { useState, useEffect, useCallback, useRef } from "react";
import { clsx } from "clsx";
import {
  MessageSquare,
  Loader2,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Clock,
  Wrench,
  Bot,
  User,
  Brain,
  Copy,
  Check,
  ChevronRight,
} from "lucide-react";
import { api } from "../lib/api";

/**
 * SessionPanel — shows opencode session status and message history for a step.
 *
 * Redesigned with a cleaner chat-like layout:
 *  - Compact toggle header with live badge
 *  - Chat messages with role-based alignment and clearer visual grouping
 *  - Tool call chips in a compact row
 *  - Auto-scroll to bottom for live sessions
 */
export default function SessionPanel({ sessionId, isActive = false, stepName }) {
  const [messages, setMessages] = useState(null);
  const [sessionStatus, setSessionStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(null);
  const scrollRef = useRef(null);

  const fetchData = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      const [statusRes, msgRes] = await Promise.allSettled([
        api.sessionStatus(sessionId),
        api.sessionMessages(sessionId),
      ]);

      if (statusRes.status === "fulfilled") {
        setSessionStatus(statusRes.value?.status ?? null);
      }
      if (msgRes.status === "fulfilled") {
        const data = msgRes.value;
        setMessages(Array.isArray(data) ? data : []);
      }

      const bothFailed =
        statusRes.status === "rejected" && msgRes.status === "rejected";
      if (bothFailed) {
        setError("opencode server not reachable");
      } else if (msgRes.status === "rejected") {
        setError(`Could not load messages: ${msgRes.reason?.message}`);
      }

      setLastRefresh(Date.now());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  // Fetch when expanding for the first time or when sessionId changes
  useEffect(() => {
    if (expanded && sessionId) fetchData();
  }, [expanded, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-refresh every 5s while active and panel is open
  useEffect(() => {
    if (!isActive || !expanded || !sessionId) return;
    const interval = setInterval(fetchData, 5000);
    return () => clearInterval(interval);
  }, [isActive, expanded, sessionId, fetchData]);

  // Auto-scroll to bottom when messages update (live session)
  useEffect(() => {
    if (isActive && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isActive]);

  if (!sessionId) return null;

  const shortId = sessionId.slice(-8);
  const statusType = sessionStatus?.type ?? null;

  // Filter to only user + assistant messages
  const displayMessages = (messages ?? []).filter(
    (m) => m.info?.role === "user" || m.info?.role === "assistant"
  );

  const msgCount = displayMessages.length;

  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-white overflow-hidden shadow-sm">
      {/* Toggle header */}
      <button
        onClick={() => setExpanded((v) => !v)}
        className={clsx(
          "flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors",
          expanded ? "bg-slate-50 border-b border-slate-100" : "hover:bg-slate-50"
        )}
      >
        <MessageSquare className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        <span className="font-medium text-slate-600">Session</span>
        <span className="font-mono text-[10px] text-slate-400">…{shortId}</span>

        {/* Live indicator */}
        {isActive && (
          <span className="flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
            <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse" />
            Live
          </span>
        )}

        {/* Status badge */}
        {statusType && !isActive && (
          <span className={clsx(
            "rounded-full px-1.5 py-0.5 text-[10px] font-medium",
            statusType === "busy"
              ? "bg-amber-50 text-amber-600 border border-amber-200"
              : "bg-slate-50 text-slate-400 border border-slate-200"
          )}>
            {statusType}
          </span>
        )}

        {/* Message count */}
        {msgCount > 0 && !expanded && (
          <span className="text-[10px] text-slate-400">
            {msgCount} msg{msgCount !== 1 ? "s" : ""}
          </span>
        )}

        {loading && (
          <Loader2 className="h-3 w-3 animate-spin text-slate-400 ml-0.5" />
        )}

        <span className="ml-auto shrink-0">
          {expanded
            ? <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            : <ChevronDown className="h-3.5 w-3.5 text-slate-400" />}
        </span>
      </button>

      {/* Expanded body */}
      {expanded && (
        <div className="bg-slate-50/30">
          {/* Toolbar */}
          <div className="flex items-center gap-3 px-3 py-1.5 border-b border-slate-100 bg-white">
            <button
              onClick={fetchData}
              disabled={loading}
              className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-slate-600 transition-colors disabled:opacity-40"
            >
              <RefreshCw className={clsx("h-3 w-3", loading && "animate-spin")} />
              Refresh
            </button>
            {lastRefresh && (
              <span className="flex items-center gap-1 text-[10px] text-slate-300">
                <Clock className="h-2.5 w-2.5" />
                {new Date(lastRefresh).toLocaleTimeString()}
              </span>
            )}
            <span className="text-[10px] text-slate-400 ml-auto">
              {msgCount} message{msgCount !== 1 ? "s" : ""}
            </span>
          </div>

          {/* Error */}
          {error && (
            <div className="mx-3 mt-2 flex items-center gap-2 rounded-md bg-red-50 border border-red-100 px-2.5 py-1.5 text-[11px] text-red-600">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {error}
            </div>
          )}

          {/* Empty state */}
          {!loading && !error && messages !== null && msgCount === 0 && (
            <div className="text-center text-[11px] text-slate-400 py-6">
              <MessageSquare className="h-5 w-5 text-slate-300 mx-auto mb-1.5" />
              No messages yet
            </div>
          )}

          {/* Loading skeleton */}
          {loading && messages === null && (
            <div className="p-3 space-y-2">
              {[1, 2].map((i) => (
                <div key={i} className="flex gap-2 items-start">
                  <div className="h-6 w-6 rounded-full bg-slate-200 animate-pulse shrink-0" />
                  <div className="flex-1 space-y-1">
                    <div className="h-3 w-24 rounded bg-slate-200 animate-pulse" />
                    <div className="h-10 rounded-lg bg-slate-100 animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Message list — chat-like layout */}
          {msgCount > 0 && (
            <div
              ref={scrollRef}
              className="max-h-80 overflow-y-auto px-3 py-2 space-y-1"
            >
              {displayMessages.map((msg, i) => (
                <ChatMessage key={i} message={msg} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Copy button ─────────────────────────────────────────────────────────────

function CopyBtn({ text }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };
  return (
    <button
      onClick={handleCopy}
      className="p-0.5 rounded hover:bg-slate-200/50 transition-colors opacity-0 group-hover:opacity-100"
      title="Copy"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3 text-slate-400" />}
    </button>
  );
}

// ── ChatMessage ─────────────────────────────────────────────────────────────

function ChatMessage({ message }) {
  const { info, parts = [] } = message;
  const role = info?.role;
  const [showFull, setShowFull] = useState(false);

  if (!role) return null;

  const isUser = role === "user";

  // Collect text parts
  const textParts = parts
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text.trim())
    .filter(Boolean);

  // Collect reasoning parts
  const reasoningParts = parts
    .filter((p) => p.type === "reasoning" && p.text)
    .map((p) => p.text.trim())
    .filter(Boolean);

  // Collect tool calls
  const toolParts = parts.filter((p) => p.type === "tool");

  const fullText = textParts.join("\n\n");
  const MAX_LEN = 500;
  const isTruncated = fullText.length > MAX_LEN;
  const displayText = isTruncated && !showFull
    ? fullText.slice(0, MAX_LEN) + "…"
    : fullText;

  // If nothing to show, skip
  if (!fullText && reasoningParts.length === 0 && toolParts.length === 0) return null;

  const timestamp = info?.time?.created
    ? new Date(info.time.created).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : null;

  return (
    <div className={clsx("group flex gap-2 py-1.5", isUser ? "flex-row-reverse" : "flex-row")}>
      {/* Avatar */}
      <div className={clsx(
        "flex h-6 w-6 shrink-0 items-center justify-center rounded-full mt-0.5",
        isUser ? "bg-blue-100" : "bg-slate-100"
      )}>
        {isUser
          ? <User className="h-3 w-3 text-blue-600" />
          : <Bot className="h-3 w-3 text-slate-500" />}
      </div>

      {/* Message content */}
      <div className={clsx("flex-1 min-w-0", isUser ? "flex flex-col items-end" : "")}>
        {/* Role + time */}
        <div className={clsx("flex items-center gap-1.5 mb-0.5", isUser ? "flex-row-reverse" : "")}>
          <span className={clsx(
            "text-[10px] font-semibold uppercase tracking-wide",
            isUser ? "text-blue-500" : "text-slate-400"
          )}>
            {isUser ? "User" : "Agent"}
          </span>
          {timestamp && (
            <span className="text-[10px] text-slate-300">{timestamp}</span>
          )}
        </div>

        {/* Bubble */}
        <div className={clsx(
          "rounded-lg px-3 py-2 text-[12px] leading-relaxed max-w-[90%] relative",
          isUser
            ? "bg-blue-600 text-white rounded-tr-sm"
            : "bg-white border border-slate-200 text-slate-700 rounded-tl-sm shadow-sm"
        )}>
          {/* Reasoning (collapsed) */}
          {reasoningParts.length > 0 && (
            <div className={clsx(
              "flex items-start gap-1 mb-1.5 text-[10px] italic",
              isUser ? "text-blue-200" : "text-slate-400"
            )}>
              <Brain className={clsx("h-3 w-3 mt-0.5 shrink-0", isUser ? "text-blue-300" : "text-violet-400")} />
              <span className="line-clamp-2">
                {reasoningParts[0].slice(0, 150)}{reasoningParts[0].length > 150 ? "…" : ""}
              </span>
            </div>
          )}

          {/* Main text */}
          {displayText && (
            <div className="whitespace-pre-wrap break-words">{displayText}</div>
          )}

          {/* Truncation toggle */}
          {isTruncated && (
            <button
              onClick={() => setShowFull((v) => !v)}
              className={clsx(
                "flex items-center gap-0.5 mt-1 text-[10px] font-medium",
                isUser ? "text-blue-200 hover:text-white" : "text-blue-500 hover:text-blue-700"
              )}
            >
              <ChevronRight className={clsx("h-3 w-3 transition-transform", showFull && "rotate-90")} />
              {showFull ? "Less" : `More (${fullText.length} chars)`}
            </button>
          )}
        </div>

        {/* Tool calls — compact chip row below the bubble */}
        {toolParts.length > 0 && (
          <div className={clsx("flex flex-wrap gap-1 mt-1", isUser ? "justify-end" : "")}>
            {toolParts.map((t, i) => (
              <span
                key={i}
                className={clsx(
                  "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-mono border",
                  t.state?.status === "error"
                    ? "bg-red-50 text-red-600 border-red-200"
                    : t.state?.status === "completed"
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-slate-50 text-slate-500 border-slate-200"
                )}
              >
                <Wrench className="h-2.5 w-2.5" />
                {t.tool}
              </span>
            ))}
          </div>
        )}

        {/* Copy text button (on hover) */}
        {fullText && (
          <div className={clsx("mt-0.5", isUser ? "flex justify-end" : "")}>
            <CopyBtn text={fullText} />
          </div>
        )}
      </div>
    </div>
  );
}
