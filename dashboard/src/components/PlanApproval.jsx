import { useState, useEffect, useCallback } from "react";
import { clsx } from "clsx";
import {
  ShieldCheck,
  ClipboardCheck,
  MessageSquarePlus,
  XCircle,
  Loader2,
  CheckCircle2,
  FileText,
  Users,
  LayoutList,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Send,
  RotateCcw,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";
import { api } from "../lib/api";

// ── Priority badge colors ───────────────────────────────────────────────────

const priorityColors = {
  P0: "bg-red-100 text-red-700 border-red-200",
  P1: "bg-amber-100 text-amber-700 border-amber-200",
  P2: "bg-blue-100 text-blue-700 border-blue-200",
  P3: "bg-slate-100 text-slate-600 border-slate-200",
};

// ── Plan Approval Component ─────────────────────────────────────────────────

export default function PlanApproval() {
  const { pipeline, heartbeat } = usePipeline();

  const [approvalData, setApprovalData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Action states
  const [mode, setMode] = useState("view"); // view | feedback | approve-confirm | reject-confirm
  const [feedbackText, setFeedbackText] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [approveComment, setApproveComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionResult, setActionResult] = useState(null); // { type: "approved" | "feedback" | "rejected", success }
  const [showDetails, setShowDetails] = useState(false);

  // Is the pipeline actually waiting for approval?
  const isPending =
    pipeline?.status === "pending_approval" ||
    heartbeat?.pipeline?.status === "pending_approval" ||
    heartbeat?.planApproval?.status === "pending";

  // Fetch approval data
  const fetchApproval = useCallback(async () => {
    try {
      setLoading(true);
      const data = await api.planApprovalStatus();
      setApprovalData(data);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Fetch on mount and when pipeline status changes to pending_approval
  useEffect(() => {
    if (isPending) {
      fetchApproval();
    }
  }, [isPending, fetchApproval]);

  // Listen for WebSocket plan-approval events via heartbeat
  useEffect(() => {
    if (heartbeat?.planApproval) {
      setApprovalData((prev) =>
        prev
          ? { ...prev, approval: heartbeat.planApproval, isPendingApproval: heartbeat.pipeline?.status === "pending_approval" }
          : prev
      );
    }
  }, [heartbeat]);

  // Don't render if not pending approval
  if (!isPending && !actionResult) return null;

  // Success state after action
  if (actionResult) {
    const configs = {
      approved: {
        bg: "bg-emerald-50 border-emerald-200",
        icon: CheckCircle2,
        iconColor: "text-emerald-500",
        text: "text-emerald-700",
        message: "Plan approved — pipeline resuming...",
      },
      feedback: {
        bg: "bg-blue-50 border-blue-200",
        icon: RotateCcw,
        iconColor: "text-blue-500",
        text: "text-blue-700",
        message: "Feedback submitted — plan-refiner is updating the plan...",
      },
      rejected: {
        bg: "bg-red-50 border-red-200",
        icon: XCircle,
        iconColor: "text-red-500",
        text: "text-red-700",
        message: "Plan rejected — pipeline stopped.",
      },
    };

    const cfg = configs[actionResult.type] || configs.approved;
    const Icon = cfg.icon;

    return (
      <div className={clsx("card border p-4", cfg.bg)}>
        <div className="flex items-center gap-2">
          <Icon className={clsx("h-5 w-5", cfg.iconColor)} />
          <span className={clsx("text-sm font-medium", cfg.text)}>
            {cfg.message}
          </span>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card border-amber-200 bg-amber-50/50 p-6">
        <div className="flex items-center gap-3 text-amber-600">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span className="text-sm">Loading plan approval details...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card border-red-200 bg-red-50 p-4">
        <div className="flex items-center gap-2 text-red-600 text-sm">
          <AlertTriangle className="h-4 w-4" />
          <span>Failed to load plan approval: {error}</span>
          <button onClick={fetchApproval} className="ml-auto text-xs underline hover:no-underline">
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { planMeta, taskStats, approval } = approvalData || {};
  const hasFeedbackHistory = approval?.previousFeedback;

  // ── Action Handlers ───────────────────────────────────────────────────────

  const handleApprove = async () => {
    setSubmitting(true);
    try {
      const result = await api.planApprovalApprove(approveComment || undefined);
      if (result.success) {
        setActionResult({ type: "approved", success: true });
        setTimeout(() => setActionResult(null), 5000);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
      setMode("view");
    }
  };

  const handleFeedback = async () => {
    if (!feedbackText.trim()) return;
    setSubmitting(true);
    try {
      const result = await api.planApprovalFeedback(feedbackText.trim());
      if (result.success) {
        setActionResult({ type: "feedback", success: true });
        setFeedbackText("");
        setTimeout(() => setActionResult(null), 8000);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
      setMode("view");
    }
  };

  const handleReject = async () => {
    setSubmitting(true);
    try {
      const result = await api.planApprovalReject(rejectReason || undefined);
      if (result.success) {
        setActionResult({ type: "rejected", success: true });
        setRejectReason("");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
      setMode("view");
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="card border-2 border-amber-300 bg-gradient-to-b from-amber-50 to-white p-0 overflow-hidden">
      {/* Header */}
      <div className="bg-amber-100/60 border-b border-amber-200 px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-200/80">
            <ShieldCheck className="h-5 w-5 text-amber-700" />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-semibold text-amber-900">
              Plan Approval Required
            </h2>
            <p className="mt-0.5 text-xs text-amber-600">
              The audit/refine cycle is complete. Review the plan below and approve it to start execution.
            </p>
          </div>
          {hasFeedbackHistory && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 border border-blue-200 px-2.5 py-0.5 text-[10px] font-medium text-blue-700">
              <RotateCcw className="h-3 w-3" />
              Refined from feedback
            </span>
          )}
        </div>
      </div>

      {/* Plan Summary */}
      <div className="px-5 py-4 space-y-4">
        {/* Meta info */}
        {planMeta && (
          <div className="grid grid-cols-2 gap-3">
            {planMeta.projectName && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-slate-400">Project</div>
                <div className="text-sm font-medium text-slate-700 mt-0.5">{planMeta.projectName}</div>
              </div>
            )}
            {planMeta.totalEffort && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-slate-400">Total Effort</div>
                <div className="text-sm font-medium text-slate-700 mt-0.5">{planMeta.totalEffort}</div>
              </div>
            )}
          </div>
        )}

        {/* Task Stats */}
        {taskStats && taskStats.total > 0 && (
          <div className="grid grid-cols-3 gap-3">
            <div className="flex items-center gap-2.5 rounded-lg bg-blue-50 border border-blue-100 px-3 py-2.5">
              <LayoutList className="h-4 w-4 text-blue-500" />
              <div>
                <div className="text-lg font-bold text-blue-700">{taskStats.total}</div>
                <div className="text-[10px] text-blue-500">Tasks</div>
              </div>
            </div>
            <div className="flex items-center gap-2.5 rounded-lg bg-purple-50 border border-purple-100 px-3 py-2.5">
              <FileText className="h-4 w-4 text-purple-500" />
              <div>
                <div className="text-lg font-bold text-purple-700">{taskStats.phases}</div>
                <div className="text-[10px] text-purple-500">Phases</div>
              </div>
            </div>
            <div className="flex items-center gap-2.5 rounded-lg bg-emerald-50 border border-emerald-100 px-3 py-2.5">
              <Users className="h-4 w-4 text-emerald-500" />
              <div>
                <div className="text-lg font-bold text-emerald-700">{taskStats.agents}</div>
                <div className="text-[10px] text-emerald-500">Agents</div>
              </div>
            </div>
          </div>
        )}

        {/* Priority breakdown (expandable) */}
        {taskStats?.priorities && (
          <button
            onClick={() => setShowDetails(!showDetails)}
            className="flex w-full items-center justify-between rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-100 transition-colors"
          >
            <span className="font-medium">Priority Breakdown</span>
            <div className="flex items-center gap-2">
              {Object.entries(taskStats.priorities)
                .filter(([, count]) => count > 0)
                .map(([priority, count]) => (
                  <span
                    key={priority}
                    className={clsx(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                      priorityColors[priority]
                    )}
                  >
                    {priority}: {count}
                  </span>
                ))}
              {showDetails ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </div>
          </button>
        )}

        {/* Feedback history */}
        {hasFeedbackHistory && (
          <div className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2.5">
            <div className="text-[10px] font-semibold uppercase text-blue-500 mb-1">
              Previous Feedback (addressed)
            </div>
            <p className="text-xs text-blue-700 whitespace-pre-wrap">
              {approval.previousFeedback}
            </p>
          </div>
        )}

        {/* Action Buttons */}
        {mode === "view" && (
          <div className="flex items-center gap-2 pt-2">
            <button
              onClick={() => setMode("approve-confirm")}
              disabled={submitting}
              className="btn-primary flex-1 justify-center bg-emerald-600 hover:bg-emerald-700 focus:ring-emerald-500"
            >
              <ClipboardCheck className="h-4 w-4" />
              Approve Plan
            </button>
            <button
              onClick={() => setMode("feedback")}
              disabled={submitting}
              className="btn-secondary flex-1 justify-center border-blue-300 text-blue-700 hover:bg-blue-50"
            >
              <MessageSquarePlus className="h-4 w-4" />
              Provide Feedback
            </button>
            <button
              onClick={() => setMode("reject-confirm")}
              disabled={submitting}
              className="btn-secondary justify-center border-red-200 text-red-600 hover:bg-red-50 px-3"
              title="Reject plan"
            >
              <XCircle className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Approve Confirmation */}
        {mode === "approve-confirm" && (
          <div className="rounded-lg border-2 border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
            <div className="flex items-center gap-2 text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              <span className="text-sm font-medium">Confirm Plan Approval</span>
            </div>
            <div>
              <label className="text-[10px] font-semibold uppercase text-slate-500">
                Comment (optional)
              </label>
              <textarea
                className="input mt-1 h-16 resize-y font-mono text-xs"
                placeholder="Add an optional comment..."
                value={approveComment}
                onChange={(e) => setApproveComment(e.target.value)}
                disabled={submitting}
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleApprove}
                disabled={submitting}
                className="btn-primary bg-emerald-600 hover:bg-emerald-700 focus:ring-emerald-500"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                Confirm Approval
              </button>
              <button
                onClick={() => { setMode("view"); setApproveComment(""); }}
                disabled={submitting}
                className="btn-secondary"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Feedback Form */}
        {mode === "feedback" && (
          <div className="rounded-lg border-2 border-blue-200 bg-blue-50/50 p-4 space-y-3">
            <div className="flex items-center gap-2 text-blue-700">
              <MessageSquarePlus className="h-4 w-4" />
              <span className="text-sm font-medium">Provide Feedback</span>
            </div>
            <p className="text-xs text-blue-600">
              Describe what needs to change. The plan-refiner agent will update the plan based on your feedback.
            </p>
            <div>
              <label className="text-[10px] font-semibold uppercase text-slate-500">
                Your Feedback
              </label>
              <textarea
                className="input mt-1 h-28 resize-y font-mono text-xs"
                placeholder="Describe what needs to be changed, added, or removed from the plan..."
                value={feedbackText}
                onChange={(e) => setFeedbackText(e.target.value)}
                disabled={submitting}
                autoFocus
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleFeedback}
                disabled={submitting || !feedbackText.trim()}
                className="btn-primary bg-blue-600 hover:bg-blue-700 focus:ring-blue-500"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Submit Feedback
              </button>
              <button
                onClick={() => { setMode("view"); setFeedbackText(""); }}
                disabled={submitting}
                className="btn-secondary"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Reject Confirmation */}
        {mode === "reject-confirm" && (
          <div className="rounded-lg border-2 border-red-200 bg-red-50/50 p-4 space-y-3">
            <div className="flex items-center gap-2 text-red-700">
              <XCircle className="h-4 w-4" />
              <span className="text-sm font-medium">Reject Plan</span>
            </div>
            <p className="text-xs text-red-600">
              This will stop the pipeline. You will need to start a new pipeline run.
            </p>
            <div>
              <label className="text-[10px] font-semibold uppercase text-slate-500">
                Reason (optional)
              </label>
              <textarea
                className="input mt-1 h-16 resize-y font-mono text-xs"
                placeholder="Why is this plan being rejected?"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                disabled={submitting}
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleReject}
                disabled={submitting}
                className="btn-primary bg-red-600 hover:bg-red-700 focus:ring-red-500"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <XCircle className="h-4 w-4" />
                )}
                Confirm Rejection
              </button>
              <button
                onClick={() => { setMode("view"); setRejectReason(""); }}
                disabled={submitting}
                className="btn-secondary"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
