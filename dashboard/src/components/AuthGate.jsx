import { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { Lock, Loader2, AlertCircle, ShieldCheck } from "lucide-react";

/**
 * AuthGate — full-page login screen shown when authentication is required.
 *
 * Renders a centered card with a token input field. Validates against the
 * server via POST /api/auth/verify. On success, stores the token in
 * localStorage and renders children.
 */
export default function AuthGate({ children }) {
  const { authenticated, authRequired, checking, error, login } = useAuth();
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Still checking auth status — show loading spinner
  if (checking) {
const brandName = (() => {
    try {
      const stored = localStorage.getItem("agent-teams-pipeline-settings");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.brandName?.trim()) return parsed.brandName.trim();
      }
    } catch { /* use default */ }
    return "AGENT-TEAMS";
  })();

  return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3 text-slate-400">
          <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
          <span className="text-sm">Checking authentication...</span>
        </div>
      </div>
    );
  }

  // Auth not required or already authenticated — render app
  if (!authRequired || authenticated) {
    return children;
  }

  // ── Login form ──
  async function handleSubmit(e) {
    e.preventDefault();
    if (!token.trim() || submitting) return;

    setSubmitting(true);
    try {
      const success = await login(token.trim());
      if (!success) {
        // Error is set by the AuthContext
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-gradient-to-br from-slate-50 to-slate-100">
      <div className="w-full max-w-sm mx-4">
        {/* Logo / Title */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center h-16 w-16 rounded-2xl bg-blue-600 shadow-lg shadow-blue-200 mb-4">
            <ShieldCheck className="h-8 w-8 text-white" />
          </div>
          <h1 className="text-xl font-bold text-slate-800">{brandName} Dashboard</h1>
          <p className="text-sm text-slate-500 mt-1">Ingresa tu token de acceso para continuar</p>
        </div>

        {/* Card */}
        <form onSubmit={handleSubmit} className="card p-6 space-y-5">
          {/* Error message */}
          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-500" />
              <span>{error}</span>
            </div>
          )}

          {/* Token input */}
          <div className="space-y-1.5">
            <label htmlFor="auth-token" className="block text-xs font-semibold text-slate-600 uppercase tracking-wider">
              Token de acceso
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                id="auth-token"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Ingresa tu token..."
                autoFocus
                autoComplete="off"
                className="input pl-10"
                disabled={submitting}
              />
            </div>
          </div>

          {/* Submit button */}
          <button
            type="submit"
            disabled={!token.trim() || submitting}
            className="btn-primary w-full justify-center"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Verificando...
              </>
            ) : (
              <>
                <Lock className="h-4 w-4" />
                Ingresar
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
