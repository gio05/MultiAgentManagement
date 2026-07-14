import { useEffect, useRef } from "react";
import { clsx } from "clsx";
import { Activity, Terminal, ExternalLink } from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

const typeColors = {
  stdout: "text-slate-300",
  stderr: "text-red-400",
  system: "text-blue-400",
};

const typeDots = {
  stdout: "bg-slate-400",
  stderr: "bg-red-400",
  system: "bg-blue-400",
};

/**
 * Compact real-time activity feed for the main dashboard view.
 * Shows the last N log entries in a mini terminal-style panel.
 */
export default function LiveActivity() {
  const { logs, pipelineRunning, setView } = usePipeline();
  const containerRef = useRef(null);
  const MAX_VISIBLE = 10;

  // Always auto-scroll to bottom in the compact view
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [logs]);

  // Only show the most recent entries
  const recentLogs = logs.slice(-MAX_VISIBLE);
  const hasLogs = logs.length > 0;

  return (
    <div className="card overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <Activity
            className={clsx(
              "h-4 w-4",
              pipelineRunning ? "text-blue-600 animate-pulse" : "text-slate-400"
            )}
          />
          <h3 className="text-sm font-semibold text-slate-800">
            Live Activity
          </h3>
          {pipelineRunning && (
            <span className="flex items-center gap-1.5 text-[10px] font-medium text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-blue-600" />
              </span>
              LIVE
            </span>
          )}
          {hasLogs && (
            <span className="text-[10px] text-slate-400">
              {logs.length} total
            </span>
          )}
        </div>
        <button
          onClick={() => setView("logs")}
          className="flex items-center gap-1 text-xs text-slate-400 hover:text-blue-600 transition-colors"
          title="Open full log viewer"
        >
          <Terminal className="h-3.5 w-3.5" />
          Full Logs
          <ExternalLink className="h-3 w-3" />
        </button>
      </div>

      {/* Mini log output */}
      <div
        ref={containerRef}
        className="bg-slate-900 p-3 font-mono text-[11px] leading-relaxed overflow-auto"
        style={{ maxHeight: "240px", minHeight: "120px" }}
      >
        {!hasLogs ? (
          <div className="flex h-full items-center justify-center text-slate-500 py-6">
            <div className="text-center space-y-1">
              <Terminal className="h-5 w-5 mx-auto text-slate-600" />
              <p>No activity yet.</p>
              <p className="text-slate-600 text-[10px]">
                Start the pipeline to see real-time output.
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Show indicator when there are older logs not visible */}
            {logs.length > MAX_VISIBLE && (
              <button
                onClick={() => setView("logs")}
                className="text-slate-600 hover:text-slate-400 text-[10px] mb-2 block transition-colors"
              >
                ··· {logs.length - MAX_VISIBLE} older entries — click for full
                logs
              </button>
            )}
            {recentLogs.map((entry, i) => (
              <div
                key={logs.length - MAX_VISIBLE + i}
                className={clsx(
                  "flex items-start gap-2 py-0.5",
                  typeColors[entry.type]
                )}
              >
                <span
                  className={clsx(
                    "mt-1.5 h-1.5 w-1.5 rounded-full shrink-0",
                    typeDots[entry.type]
                  )}
                />
                <span className="shrink-0 text-slate-600 select-none w-16">
                  {new Date(entry.timestamp).toLocaleTimeString()}
                </span>
                <span className="whitespace-pre-wrap break-all leading-snug">
                  {entry.message}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
