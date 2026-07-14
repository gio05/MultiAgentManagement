// In dev mode (Vite on port 5173), the Vite proxy handles /api → localhost:3001,
// so BASE can be empty. In production, the Express server serves both the static
// files and the API on the same origin, so BASE is also empty.
// This ensures API calls always go to the same host the browser loaded the page from,
// which is critical when deployed on a VPS behind a reverse proxy or accessed by IP.
const BASE = "";

// ─── Token Management ───────────────────────────────────────────────────────
// The token is stored in localStorage and injected into every request header.

const TOKEN_KEY = "dashboard_auth_token";

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch { /* ignore */ }
}

export function clearStoredToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch { /* ignore */ }
}

// ─── HTTP Client ────────────────────────────────────────────────────────────

async function request(path, options = {}) {
  const token = getStoredToken();
  const headers = {
    "Content-Type": "application/json",
    ...options.headers,
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers,
  });

  // If we get a 401, the token is invalid — clear it so the auth gate shows
  if (res.status === 401) {
    clearStoredToken();
    // Dispatch a custom event so the auth context can react
    window.dispatchEvent(new CustomEvent("auth:unauthorized"));
    const err = await res.json().catch(() => ({ error: "Unauthorized" }));
    throw new Error(err.error || "Unauthorized");
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

// ─── Auth-specific requests (no token needed) ───────────────────────────────

async function authRequest(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

export const api = {
  // ── Auth ──
  authStatus: () => authRequest("/api/auth/status"),
  authVerify: (token) =>
    authRequest("/api/auth/verify", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),

  // Full dashboard hydration
  dashboard: () => request("/api/dashboard"),

  // Pipeline control
  startPipeline: (options = {}) =>
    request("/api/pipeline/start", {
      method: "POST",
      body: JSON.stringify(options),
    }),
  stopPipeline: () =>
    request("/api/pipeline/stop", { method: "POST" }),
  pausePipeline: () =>
    request("/api/pipeline/pause", { method: "POST" }),
  resumePipeline: (options = {}) =>
    request("/api/pipeline/resume", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  // Data endpoints
  tasks: () => request("/api/tasks"),
  agents: () => request("/api/agents"),
  mcp: () => request("/api/mcp"),
  state: () => request("/api/state"),
  progress: () => request("/api/progress"),
  logs: () => request("/api/logs"),
  pipelineStatus: () => request("/api/pipeline/status"),

  // ── MCP Management ──
  mcpPresets: () => request("/api/mcp/presets"),
  mcpCredentials: () => request("/api/mcp/credentials"),
  mcpSetCredentials: (credentials) =>
    request("/api/mcp/credentials", {
      method: "PUT",
      body: JSON.stringify({ credentials }),
    }),
  mcpDeleteCredential: (key) =>
    request(`/api/mcp/credentials/${encodeURIComponent(key)}`, { method: "DELETE" }),
  mcpSetProjectConfig: (servers) =>
    request("/api/mcp/project-config", {
      method: "PUT",
      body: JSON.stringify({ servers }),
    }),
  mcpActivatePreset: (presetId) =>
    request(`/api/mcp/presets/${encodeURIComponent(presetId)}/activate`, { method: "POST" }),

  // User input
  submitInput: (message, actions) =>
    request("/api/input", {
      method: "POST",
      body: JSON.stringify({ message, actions }),
    }),

  // AI input generation
  generateInputs: (payload) =>
    request("/api/inputs/generate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Input file management
  getInputs: () => request("/api/inputs"),
  getInput: (filename) => request(`/api/inputs/${filename}`),
  saveInput: (filename, content) =>
    request(`/api/inputs/${filename}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),
  resetInput: (filename) =>
    request(`/api/inputs/${filename}/reset`, { method: "POST" }),
  validateInputs: () => request("/api/inputs/validate"),

  // File viewer
  readFile: (path) => request(`/api/files/${path}`),

  // Deliverables browser
  deliverables: () => request("/api/deliverables"),

  // Plan approval
  planApprovalStatus: () => request("/api/plan-approval"),
  planApprovalApprove: (comment) =>
    request("/api/plan-approval/approve", {
      method: "POST",
      body: JSON.stringify({ comment }),
    }),
  planApprovalFeedback: (feedback) =>
    request("/api/plan-approval/feedback", {
      method: "POST",
      body: JSON.stringify({ feedback }),
    }),
  planApprovalReject: (reason) =>
    request("/api/plan-approval/reject", {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  // Project archiving & switching
  archiveProject: (name, { keepWorkspace = false } = {}) =>
    request("/api/project/archive", {
      method: "POST",
      body: JSON.stringify({ name, keepWorkspace }),
    }),
  listArchives: () => request("/api/project/archives"),
  restoreProject: (archiveName) =>
    request("/api/project/restore", {
      method: "POST",
      body: JSON.stringify({ archiveName }),
    }),
  saveToArchive: (name) =>
    request(`/api/project/archives/${encodeURIComponent(name)}`, { method: "PUT" }),
  deleteArchive: (name) =>
    request(`/api/project/archives/${encodeURIComponent(name)}`, { method: "DELETE" }),
  currentProject: () => request("/api/project/current"),
  setProjectTitle: (title) =>
    request("/api/project/title", {
      method: "PUT",
      body: JSON.stringify({ title }),
    }),
  newProject: ({ title } = {}) =>
    request("/api/project/new", {
      method: "POST",
      body: JSON.stringify({ title }),
    }),

  // Session info (proxied from opencode server on port 4096)
  activeSession: () => request("/api/session/active"),
  sessionStatus: (id) => request(`/api/session/${id}/status`),
  sessionMessages: (id) => request(`/api/session/${id}/messages`),

  // Interruptibility — inject new requirements mid-run
  sendInterrupt: ({ message, priority, author, autoResume }) =>
    request("/api/interrupt", {
      method: "POST",
      body: JSON.stringify({ message, priority, author, autoResume }),
    }),
  getInterrupts: () => request("/api/interrupts"),
  clearInterrupts: () => request("/api/interrupts", { method: "DELETE" }),
  getInterruptConfig: () => request("/api/interrupt/config"),

  // Smart Message Router — unified messaging (queries + change requests)
  sendMessage: ({ message, author, priority, autoResume, forceIntent }) =>
    request("/api/message", {
      method: "POST",
      body: JSON.stringify({ message, author, priority, autoResume, forceIntent }),
    }),
  getMessages: () => request("/api/messages"),
  clearMessages: () => request("/api/messages", { method: "DELETE" }),

  // ── Project Mode ──
  getProjectMode: () => request("/api/project/mode"),

  // ── Cron Pipeline ──
  cronStatus: () => request("/api/cron/status"),
  cronStart: (options = {}) =>
    request("/api/cron/start", {
      method: "POST",
      body: JSON.stringify(options),
    }),
  cronStop: () => request("/api/cron/stop", { method: "POST" }),
  cronPause: () => request("/api/cron/pause", { method: "POST" }),
  cronResume: () => request("/api/cron/resume", { method: "POST" }),
  cronForceRun: () => request("/api/cron/force-run", { method: "POST" }),
  cronHistory: () => request("/api/cron/history"),
  cronRunLogs: (runId) => request(`/api/cron/run/${encodeURIComponent(runId)}/logs`),
  cronDefinition: () => request("/api/cron/definition"),
  cronSetup: (payload) =>
    request("/api/cron/setup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  cronRetryRun: (runId) =>
    request(`/api/cron/run/${encodeURIComponent(runId)}/retry`, { method: "POST" }),
  cronSaveDefinition: (yaml) =>
    request("/api/cron/definition", {
      method: "PUT",
      body: JSON.stringify({ yaml }),
    }),
  cronUpdateSchedule: ({ cron, max_runs }) =>
    request("/api/cron/schedule", {
      method: "PATCH",
      body: JSON.stringify({ cron, max_runs }),
    }),
  cronReplan: (description) =>
    request("/api/cron/replan", {
      method: "POST",
      body: JSON.stringify({ description }),
    }),
};
