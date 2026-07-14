import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import {
  ScrollText,
  ArrowDown,
  Pause,
  Play,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

const typeColors = {
  stdout: "text-slate-300",
  stderr: "text-red-400",
  system: "text-blue-400",
};

export default function LogViewer() {
  const { logs } = usePipeline();
  const containerRef = useRef(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [filter, setFilter] = useState("all"); // all | stdout | stderr | system

  const filtered =
    filter === "all" ? logs : logs.filter((l) => l.type === filter);

  // Auto-scroll to bottom when new logs arrive
  useEffect(() => {
    if (autoScroll && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [filtered, autoScroll]);

  // Detect manual scroll
  const handleScroll = () => {
    if (!containerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    const atBottom = scrollHeight - scrollTop - clientHeight < 40;
    setAutoScroll(atBottom);
  };

  const scrollToBottom = () => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
      setAutoScroll(true);
    }
  };

  return (
    <div className="flex h-full flex-col space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ScrollText className="h-5 w-5 text-blue-600" />
          <h2 className="text-lg font-semibold text-slate-800">
            Pipeline Logs
          </h2>
          <span className="badge bg-slate-100 text-slate-500">
            {logs.length} entries
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Filter */}
          <div className="flex gap-1">
            {["all", "stdout", "stderr", "system"].map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={clsx(
                  "btn text-xs",
                  filter === f
                    ? "bg-blue-50 text-blue-700"
                    : "text-slate-500 hover:bg-slate-100"
                )}
              >
                {f}
              </button>
            ))}
          </div>

          {/* Auto-scroll toggle */}
          <button
            onClick={() => setAutoScroll(!autoScroll)}
            className={clsx(
              "btn-ghost p-1.5",
              autoScroll && "text-blue-600"
            )}
            title={autoScroll ? "Auto-scroll ON" : "Auto-scroll OFF"}
          >
            {autoScroll ? (
              <Play className="h-4 w-4" />
            ) : (
              <Pause className="h-4 w-4" />
            )}
          </button>

          {/* Scroll to bottom */}
          <button
            onClick={scrollToBottom}
            className="btn-ghost p-1.5"
            title="Scroll to bottom"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Log output — kept dark for terminal aesthetic */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-3 font-mono text-xs shadow-inner"
        style={{ minHeight: "300px", maxHeight: "calc(100vh - 240px)" }}
      >
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center text-slate-500">
            No logs yet. Start the pipeline to see output here.
          </div>
        ) : (
          filtered.map((entry, i) => (
            <div
              key={i}
              className={clsx(
                "flex gap-2 py-0.5 hover:bg-slate-800/50",
                typeColors[entry.type]
              )}
            >
              <span className="shrink-0 text-slate-600 select-none w-20">
                {new Date(entry.timestamp).toLocaleTimeString()}
              </span>
              <span
                className={clsx(
                  "shrink-0 w-12 text-[10px] uppercase",
                  typeColors[entry.type]
                )}
              >
                {entry.type}
              </span>
              <span className="whitespace-pre-wrap break-all">
                {entry.message}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
