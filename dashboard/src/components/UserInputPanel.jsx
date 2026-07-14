import { useState } from "react";
import { clsx } from "clsx";
import {
  AlertTriangle,
  Send,
  MessageSquare,
  Loader2,
  CheckCircle2,
} from "lucide-react";
import { usePipeline } from "../context/PipelineContext";

export default function UserInputPanel() {
  const { state: runtimeState, submitInput, resumePipeline } = usePipeline();
  const [message, setMessage] = useState("");
  const [actions, setActions] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [autoResume, setAutoResume] = useState(true);

  const humanRequired = runtimeState?.humanRequired || [];
  const isVisible = humanRequired.length > 0;

  if (!isVisible) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!message.trim()) return;

    setSubmitting(true);
    try {
      const result = await submitInput(message, actions || undefined);
      if (result.success) {
        setSubmitted(true);
        if (autoResume) {
          await resumePipeline();
        }
        // Reset after a short delay
        setTimeout(() => {
          setMessage("");
          setActions("");
          setSubmitted(false);
        }, 3000);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="card border-emerald-200 bg-emerald-50 p-4">
        <div className="flex items-center gap-2 text-emerald-700">
          <CheckCircle2 className="h-5 w-5" />
          <span className="text-sm font-medium">
            Input submitted successfully
            {autoResume && " — pipeline resuming..."}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="card border-amber-300 bg-amber-50 p-4 space-y-4">
      {/* Alert header */}
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
        <div>
          <h3 className="text-sm font-semibold text-amber-800">
            Human Input Required
          </h3>
          <p className="mt-1 text-xs text-amber-600">
            The pipeline has paused and is waiting for your input.
          </p>
        </div>
      </div>

      {/* Required items */}
      <div className="space-y-1.5">
        {humanRequired.map((item, i) => (
          <div
            key={i}
            className="flex items-start gap-2 rounded-lg bg-amber-100/50 border border-amber-200 px-3 py-2 text-xs text-amber-800"
          >
            <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{item}</span>
          </div>
        ))}
      </div>

      {/* Input form */}
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="text-[10px] font-semibold uppercase text-slate-500">
            Your Response
          </label>
          <textarea
            className="input mt-1 h-24 resize-y font-mono text-xs"
            placeholder="Type your response here..."
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div>
          <label className="text-[10px] font-semibold uppercase text-slate-500">
            Actions Taken (optional)
          </label>
          <textarea
            className="input mt-1 h-16 resize-y font-mono text-xs"
            placeholder="Describe any manual actions you took..."
            value={actions}
            onChange={(e) => setActions(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={autoResume}
              onChange={(e) => setAutoResume(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 bg-white text-blue-600 focus:ring-blue-500 focus:ring-offset-0"
            />
            Auto-resume pipeline after submit
          </label>

          <button
            type="submit"
            disabled={submitting || !message.trim()}
            className="btn-primary"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            Submit
          </button>
        </div>
      </form>
    </div>
  );
}
