import { useState } from "react";
import { clsx } from "clsx";
import {
  ChevronDown,
  ChevronUp,
  User,
  Link,
  AlertTriangle,
  XCircle,
} from "lucide-react";

const priorityColors = {
  P0: "bg-red-100 text-red-700 border-red-200",
  P1: "bg-amber-100 text-amber-700 border-amber-200",
  P2: "bg-blue-100 text-blue-700 border-blue-200",
  P3: "bg-slate-100 text-slate-600 border-slate-200",
};

const effortColors = {
  XS: "text-emerald-600",
  S: "text-emerald-600",
  M: "text-blue-600",
  L: "text-amber-600",
  XL: "text-red-600",
};

const statusIcons = {
  blocked: AlertTriangle,
  failed: XCircle,
};

export default function TaskCard({ task }) {
  const [expanded, setExpanded] = useState(false);

  const StatusIcon = statusIcons[task.status];

  return (
    <div
      className={clsx(
        "card-hover cursor-pointer p-3 animate-slide-in",
        task.status === "blocked" && "border-amber-300",
        task.status === "failed" && "border-red-300",
        task.status === "in_progress" && "border-blue-300"
      )}
      onClick={() => setExpanded(!expanded)}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] text-slate-400">
              {task.task_id}
            </span>
            {StatusIcon && (
              <StatusIcon
                className={clsx(
                  "h-3 w-3",
                  task.status === "blocked"
                    ? "text-amber-500"
                    : "text-red-500"
                )}
              />
            )}
          </div>
          <p className="mt-0.5 text-sm font-medium text-slate-800 leading-snug">
            {task.title}
          </p>
        </div>
        <button className="shrink-0 text-slate-400 hover:text-slate-600">
          {expanded ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Badges row */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {/* Priority */}
        {task.priority && (
          <span
            className={clsx(
              "badge border text-[10px]",
              priorityColors[task.priority] || priorityColors.P3
            )}
          >
            {task.priority}
          </span>
        )}
        {/* Effort */}
        {task.effort && (
          <span
            className={clsx(
              "badge bg-slate-100 text-[10px]",
              effortColors[task.effort]
            )}
          >
            {task.effort}
          </span>
        )}
        {/* Agent */}
        {task.assigned_agent && (
          <span className="badge gap-1 bg-slate-100 text-[10px] text-slate-500">
            <User className="h-2.5 w-2.5" />
            {task.assigned_agent}
          </span>
        )}
        {/* Dependencies count */}
        {task.dependencies?.length > 0 && (
          <span className="badge gap-1 bg-slate-100 text-[10px] text-slate-400">
            <Link className="h-2.5 w-2.5" />
            {task.dependencies.length}
          </span>
        )}
      </div>

      {/* Blocked/Failed reasons */}
      {task.status === "blocked" && task.blockedReason && (
        <div className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-700">
          Blocked: {task.blockedReason}
        </div>
      )}
      {task.status === "failed" && task.failureReason && (
        <div className="mt-2 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">
          Failed: {task.failureReason}
        </div>
      )}

      {/* Expanded details */}
      {expanded && (
        <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 text-xs text-slate-500">
          {/* Description */}
          {task.description && (
            <div>
              <span className="font-semibold text-slate-400">Description:</span>
              <p className="mt-0.5 leading-relaxed">{task.description}</p>
            </div>
          )}

          {/* Requirements */}
          {task.requirement_ids?.length > 0 && (
            <div>
              <span className="font-semibold text-slate-400">Requirements:</span>{" "}
              <span className="font-mono">
                {task.requirement_ids.join(", ")}
              </span>
            </div>
          )}

          {/* Dependencies */}
          {task.dependencies?.length > 0 && (
            <div>
              <span className="font-semibold text-slate-400">Depends on:</span>{" "}
              <span className="font-mono">
                {task.dependencies.join(", ")}
              </span>
            </div>
          )}

          {/* Tools */}
          {task.tools?.length > 0 && (
            <div>
              <span className="font-semibold text-slate-400">Tools:</span>{" "}
              {task.tools.join(", ")}
            </div>
          )}

          {/* Outputs */}
          {task.outputs?.length > 0 && (
            <div>
              <span className="font-semibold text-slate-400">Outputs:</span>
              <ul className="mt-0.5 list-inside list-disc">
                {task.outputs.map((o, i) => (
                  <li key={i} className="font-mono">
                    {o.artifact || o}
                    {o.format && (
                      <span className="text-slate-400"> ({o.format})</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Acceptance criteria */}
          {task.acceptance_criteria?.length > 0 && (
            <div>
              <span className="font-semibold text-slate-400">
                Acceptance Criteria:
              </span>
              <ul className="mt-0.5 list-inside list-disc">
                {task.acceptance_criteria.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Interaction mode & failure action */}
          <div className="flex gap-4">
            {task.interaction_mode && (
              <span>
                <span className="font-semibold text-slate-400">Mode:</span>{" "}
                {task.interaction_mode}
              </span>
            )}
            {task.failure_action && (
              <span>
                <span className="font-semibold text-slate-400">On Fail:</span>{" "}
                {task.failure_action}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
