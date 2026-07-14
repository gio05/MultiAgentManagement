import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { api, getStoredToken, setStoredToken, clearStoredToken } from "../lib/api";

// ─── Context ────────────────────────────────────────────────────────────────

const AuthContext = createContext(null);

/**
 * AuthProvider — manages token authentication state.
 *
 * On mount, checks if auth is required (/api/auth/status) and whether
 * we have a stored token. If auth is required and no valid token exists,
 * the `authenticated` flag stays false and the UI shows the login gate.
 */
export function AuthProvider({ children }) {
  const [authenticated, setAuthenticated] = useState(false);
  const [authRequired, setAuthRequired] = useState(null); // null = loading, true/false = known
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState(null);

  // Check auth status on mount
  useEffect(() => {
    let cancelled = false;

    async function checkAuth() {
      try {
        // 1. Ask the server if auth is enabled
        const status = await api.authStatus();

        if (cancelled) return;

        if (!status.authRequired) {
          // Auth is disabled — let everything through
          setAuthRequired(false);
          setAuthenticated(true);
          setChecking(false);
          return;
        }

        setAuthRequired(true);

        // 2. Auth is required — check if we have a valid stored token
        const storedToken = getStoredToken();
        if (!storedToken) {
          setAuthenticated(false);
          setChecking(false);
          return;
        }

        // 3. Verify the stored token
        const result = await api.authVerify(storedToken);
        if (cancelled) return;

        if (result.valid) {
          setAuthenticated(true);
        } else {
          clearStoredToken();
          setAuthenticated(false);
        }
      } catch {
        // If the server is unreachable, we'll show the error through PipelineContext
        // For now, assume auth is not required so the connection error shows properly
        setAuthRequired(false);
        setAuthenticated(true);
      } finally {
        if (!cancelled) setChecking(false);
      }
    }

    checkAuth();
    return () => { cancelled = true; };
  }, []);

  // Listen for auth:unauthorized events (from api.js / useSocket.js)
  useEffect(() => {
    function handleUnauthorized() {
      clearStoredToken();
      setAuthenticated(false);
      setError("Session expired — please enter your token again.");
    }

    window.addEventListener("auth:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("auth:unauthorized", handleUnauthorized);
  }, []);

  // Login action — verify the token and store it
  const login = useCallback(async (token) => {
    setError(null);
    try {
      const result = await api.authVerify(token);
      if (result.valid) {
        setStoredToken(token);
        setAuthenticated(true);
        return true;
      }
      setError("Token invalido.");
      return false;
    } catch (err) {
      setError(err.message || "Error de verificacion.");
      return false;
    }
  }, []);

  // Logout action
  const logout = useCallback(() => {
    clearStoredToken();
    setAuthenticated(false);
    setError(null);
    // Force reload to clean up WS connections and state
    window.location.reload();
  }, []);

  return (
    <AuthContext.Provider value={{ authenticated, authRequired, checking, error, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
