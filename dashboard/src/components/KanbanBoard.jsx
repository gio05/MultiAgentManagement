import { clsx } from "clsx";
import { Columns3, Inbox } from "lucide-react";
import TaskCard from "./TaskCard";
import { usePipeline } from "../context/PipelineContext";

const columns = [
  {
    id: "backlog",
    label: "Backlog",
    color: "border-t-slate-400",
    dotColor: "bg-slate-400",
  },
  {
    id: "ready",
    label: "Ready",
    color: "border-t-cyan-500",
    dotColor: "bg-cyan-500",
  },
  {
    id: "in_progress",
    label: "In Progress",
    color: "border-t-blue-500",
    dotColor: "bg-blue-500",
  },
  {
    id: "blocked",
    label: "Blocked",
    color: "border-t-amber-500",
    dotColor: "bg-amber-500",
  },
  {
    id: "done",
    label: "Done",
    color: "border-t-emerald-500",
    dotColor: "bg-emerald-500",
  },
  {
    id: "failed",
    label: "Failed",
    color: "border-t-red-500",
    dotColor: "bg-red-500",
  },
];

export default function KanbanBoard() {
  const { tasks, hasPlan } = usePipeline();

  if (!hasPlan || tasks.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 py-20 text-slate-400">
        <Inbox className="h-16 w-16 text-slate-300" />
        <div className="text-center">
          <p className="text-lg font-medium text-slate-500">
            No plan loaded yet
          </p>
          <p className="mt-1 text-sm">
            Start the pipeline to generate a plan, or load an existing one.
          </p>
        </div>
      </div>
    );
  }

  // Group tasks by status
  const grouped = {};
  for (const col of columns) grouped[col.id] = [];
  for (const task of tasks) {
    const col = grouped[task.status] ? task.status : "backlog";
    grouped[col].push(task);
  }

  return (
    <div className="space-y-4">
      {/* Title bar */}
      <div className="flex items-center gap-2">
        <Columns3 className="h-5 w-5 text-blue-600" />
        <h2 className="text-lg font-semibold text-slate-800">Task Board</h2>
        <span className="badge bg-slate-100 text-slate-500">
          {tasks.length} tasks
        </span>
      </div>

      {/* Kanban columns */}
      <div className="grid auto-cols-fr grid-flow-col gap-4 overflow-x-auto pb-2"
        style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(220px, 1fr))` }}
      >
        {columns.map((col) => {
          const items = grouped[col.id] || [];
          return (
            <div
              key={col.id}
              className={clsx(
                "flex flex-col rounded-lg border-t-2 bg-slate-50/80",
                col.color
              )}
            >
              {/* Column header */}
              <div className="flex items-center gap-2 px-3 py-2.5">
                <span
                  className={clsx("h-2 w-2 rounded-full", col.dotColor)}
                />
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {col.label}
                </span>
                <span className="ml-auto badge bg-white text-[10px] text-slate-400 border border-slate-200">
                  {items.length}
                </span>
              </div>

              {/* Task list */}
              <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-2" style={{ maxHeight: "calc(100vh - 240px)" }}>
                {items.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400">
                    No tasks
                  </div>
                ) : (
                  items.map((task) => (
                    <TaskCard key={task.task_id} task={task} />
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
