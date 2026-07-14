import { useState } from "react";
import { clsx } from "clsx";
import {
  Users,
  Bot,
  Cpu,
  Wrench,
  Terminal,
  Search,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

const typeColors = {
  pipeline: "bg-purple-100 text-purple-700 border-purple-200",
  execution: "bg-blue-100 text-blue-700 border-blue-200",
};

export default function AgentRoster() {
  const { agents } = usePipeline();
  const [filter, setFilter] = useState("all"); // all | pipeline | execution
  const [search, setSearch] = useState("");

  const filtered = agents.filter((agent) => {
    if (filter !== "all" && agent.type !== filter) return false;
    if (
      search &&
      !agent.title.toLowerCase().includes(search.toLowerCase()) &&
      !agent.id.toLowerCase().includes(search.toLowerCase())
    )
      return false;
    return true;
  });

  const pipelineCount = agents.filter((a) => a.type === "pipeline").length;
  const executionCount = agents.filter((a) => a.type === "execution").length;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center gap-2">
        <Users className="h-5 w-5 text-blue-600" />
        <h2 className="text-lg font-semibold text-slate-800">Agent Roster</h2>
        <span className="badge bg-slate-100 text-slate-500">
          {agents.length} agents
        </span>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            className="input pl-9"
            placeholder="Search agents..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex gap-1">
          {[
            { id: "all", label: `All (${agents.length})` },
            { id: "pipeline", label: `Pipeline (${pipelineCount})` },
            { id: "execution", label: `Execution (${executionCount})` },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={clsx(
                "btn text-xs",
                filter === f.id
                  ? "bg-blue-50 text-blue-700"
                  : "text-slate-500 hover:bg-slate-100"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Agent grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {filtered.map((agent) => (
          <div key={agent.id} className="card-hover p-4 space-y-3">
            {/* Agent header */}
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100">
                <Bot className="h-5 w-5 text-slate-500" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-800 truncate">
                  {agent.title}
                </h3>
                <span className="font-mono text-[10px] text-slate-400">
                  {agent.id}
                </span>
              </div>
            </div>

            {/* Type badge */}
            <div className="flex items-center gap-2">
              <span
                className={clsx(
                  "badge border text-[10px]",
                  typeColors[agent.type]
                )}
              >
                {agent.type}
              </span>
              {agent.model && (
                <span className="badge bg-slate-100 text-[10px] text-slate-500 gap-1">
                  <Cpu className="h-2.5 w-2.5" />
                  {agent.model.length > 20
                    ? agent.model.slice(0, 20) + "..."
                    : agent.model}
                </span>
              )}
            </div>

            {/* Role */}
            {agent.role && (
              <p className="text-xs text-slate-500 leading-relaxed line-clamp-2">
                {agent.role}
              </p>
            )}

            {/* Tools */}
            <div className="space-y-1.5">
              {agent.mcpTools.length > 0 && (
                <div className="flex items-start gap-1.5">
                  <Wrench className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                  <div className="flex flex-wrap gap-1">
                    {agent.mcpTools.slice(0, 4).map((tool, i) => (
                      <span
                        key={i}
                        className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500"
                      >
                        {tool}
                      </span>
                    ))}
                    {agent.mcpTools.length > 4 && (
                      <span className="text-[10px] text-slate-400">
                        +{agent.mcpTools.length - 4}
                      </span>
                    )}
                  </div>
                </div>
              )}
              {agent.cliTools.length > 0 && (
                <div className="flex items-start gap-1.5">
                  <Terminal className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                  <div className="flex flex-wrap gap-1">
                    {agent.cliTools.slice(0, 3).map((tool, i) => (
                      <span
                        key={i}
                        className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500"
                      >
                        {tool}
                      </span>
                    ))}
                    {agent.cliTools.length > 3 && (
                      <span className="text-[10px] text-slate-400">
                        +{agent.cliTools.length - 3}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {filtered.length === 0 && (
        <div className="py-12 text-center text-sm text-slate-400">
          No agents match the current filter.
        </div>
      )}
    </div>
  );
}
