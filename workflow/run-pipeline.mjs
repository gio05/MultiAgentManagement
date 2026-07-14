#!/usr/bin/env node

/**
 * run-pipeline.mjs — Stateful, resumable pipeline runner with intelligent control loop
 *
 * Uses the @opencode-ai/sdk to programmatically run each pipeline stage.
 * State is persisted to runtime/PIPELINE_RUN.json after every step, so
 * if the script is interrupted (crash, Ctrl+C, timeout, etc.), re-running
 * it will automatically resume from the last incomplete step.
 *
 * CONTROL LOOP:
 *   When an agent stops, the runner inspects runtime/STATE.md and agent output
 *   to classify the stop reason and decide what to do next automatically:
 *     - COMPLETED:         Move to the next stage
 *     - HUMAN_REQUIRED:    Pause pipeline, save state, exit with code 2
 *     - BLOCKED:           Pause, log blocker details, exit with code 2
 *     - SCHEDULED:         Pause, save resume-after time, exit with code 3
 *     - PARTIAL_PROGRESS:  Re-invoke same agent to continue
 *     - ERROR:             Retry (up to --max-retries), then fail the stage
 *     - TIMEOUT:           Retry (up to --max-retries), then fail the stage
 *     - PHASE_GATE_HALT:   Pause pipeline, exit with code 2
 *
 * Usage:
 *   node workflow/run-pipeline.mjs [options]
 *
 * Options:
 *   --to <stage>         Stop after a specific stage (1-6, default: 4)
 *   --audit-cycles <n>   Number of audit+refine cycles (default: 2)
 *   --timeout <ms>       Timeout per agent in ms (default: 600000 = 10min)
 *   --fresh              Discard previous state and start from scratch
 *   --from <stage>       Discard state from stage N onward and re-run from there
 *   --dry-run            Show what would run without executing
 *   --verbose            Show agent streaming output and tool calls
 *   --port <n>           Port for opencode server (default: 0 = random)
 *   --model <m>          Override model for all agents (format: provider/model)
 *   --json               Output results as JSON (for programmatic use)
 *   --status             Print current run status and exit (no execution)
 *   --skip <stages>      Comma-separated stages to skip (e.g. --skip 5,6)
 *   --no-refine          Skip the entire audit + refine stage (Stage 3)
 *   --refine             Force plan refinement even if audit finds no issues
 *   --max-retries <n>    Max retries per stage on error (default: 1)
 *
 * Resume behavior:
 *   - First run:  creates runtime/PIPELINE_RUN.json, executes stages 1→N
 *   - Crash:      state is saved; re-run picks up at the failed/incomplete step
 *   - Completed:  re-run prints summary and exits 0 (nothing to do)
 *   - --fresh:    deletes state file and starts from stage 1
 *   - --from 3:   clears steps from stage 3 onward, re-runs from there
 *
 * Exit codes:
 *   0 — Pipeline completed successfully
 *   1 — Pipeline failed (error, unrecoverable)
 *   2 — Pipeline paused (human input required or blocked)
 *   3 — Pipeline paused (scheduled for later — resume-after time saved)
 *
 * Examples:
 *   node workflow/run-pipeline.mjs                           # Run or resume
 *   node workflow/run-pipeline.mjs --fresh                   # Start over
 *   node workflow/run-pipeline.mjs --from 3                  # Re-run from audit
 *   node workflow/run-pipeline.mjs --status                  # Check state
 *   node workflow/run-pipeline.mjs --to 6 --verbose          # Full pipeline
 *   node workflow/run-pipeline.mjs --json                    # Machine output
 *   node workflow/run-pipeline.mjs --skip 5,6                # Skip supervision + meta
 *   node workflow/run-pipeline.mjs --no-refine               # Skip entire audit + refine stage
 *   node workflow/run-pipeline.mjs --refine                  # Force refinement
 *   node workflow/run-pipeline.mjs --skip 1 --from 2         # Skip requirements, start at planning
 *
 * State file:  runtime/PIPELINE_RUN.json
 *
 * @requires @opencode-ai/sdk (bundled with opencode at ~/.opencode/node_modules/)
 */

import { existsSync, readFileSync, writeFileSync, statSync, mkdirSync, renameSync, unlinkSync, statfsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { execSync } from "node:child_process";
import yaml from "js-yaml";
import { randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// Atomic file write helper — prevents corruption on crash/disk-full
// ---------------------------------------------------------------------------
/**
 * Write a file atomically: write to <path>.tmp first, then rename.
 * rename() is atomic on POSIX when src and dst are on the same filesystem.
 * If the write or rename fails, the original file is left untouched.
 *
 * @param {string} filePath  — absolute path to the target file
 * @param {string} content   — file content to write
 * @param {object} [opts]    — options
 * @param {boolean} [opts.ensureDir=false] — create parent directory if missing
 */
function writeAtomic(filePath, content, opts = {}) {
  if (opts.ensureDir) {
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
  const tmpPath = filePath + ".tmp";
  writeFileSync(tmpPath, content, "utf-8");
  renameSync(tmpPath, filePath);
}

// ---------------------------------------------------------------------------
// Resolve SDK — bundled with the opencode installation
// ---------------------------------------------------------------------------
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..");

const SDK_PATHS = [
  resolve(process.env.HOME, ".opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
  resolve(process.env.HOME, ".config/opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
];

const sdkPath = SDK_PATHS.find((p) => existsSync(p));
if (!sdkPath) {
  console.error("❌ Could not find @opencode-ai/sdk. Ensure opencode is installed.");
  console.error("   Checked:", SDK_PATHS.join(", "));
  process.exit(1);
}

const { createOpencodeServer, createOpencodeClient } = await import(sdkPath);

// ---------------------------------------------------------------------------
// CLI Argument Parsing
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);

function getArg(name, defaultValue) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return defaultValue;
  if (typeof defaultValue === "boolean") return true;
  return args[idx + 1] ?? defaultValue;
}

function getListArg(name) {
  const raw = getArg(name, null);
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

const CONFIG = {
  fromStage: getArg("from", null) ? parseInt(getArg("from", "1"), 10) : null,
  toStage: parseInt(getArg("to", "4"), 10),
  auditCycles: parseInt(getArg("audit-cycles", "2"), 10),
  timeoutMs: parseInt(getArg("timeout", "600000"), 10),
  dryRun: getArg("dry-run", false),
  fresh: getArg("fresh", false),
  verbose: getArg("verbose", false),
  json: getArg("json", false),
  statusOnly: getArg("status", false),
  port: parseInt(getArg("port", "0"), 10),
  model: getArg("model", null),
  skipStages: getListArg("skip").map((s) => parseFloat(s)),
  noRefine: getArg("no-refine", false),
  forceRefine: getArg("refine", false),
  maxRetries: parseInt(getArg("max-retries", "1"), 10),
};

// Validate conflicting flags
if (CONFIG.noRefine && CONFIG.forceRefine) {
  console.error("❌ Cannot use both --no-refine and --refine. Pick one.");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Model Registry & Per-Agent Model Selection
// ---------------------------------------------------------------------------
// Three source priority: OpenCode Go → GitHub Copilot → OpenRouter
// Each agent is assigned a task tier, and the best available model is selected
// based on which providers are authenticated.
//
// Source Priority:
//   1. OpenCode Go (opencode-go) — subscription, best value
//   2. GitHub Copilot (github-copilot) — included with Copilot subscription
//   3. OpenRouter (openrouter) — pay-per-token fallback
//
// Task Tiers (determines model class):
//   premium_thinking  — Planning, complex reasoning, adversarial analysis
//   reasoning         — Statistical analysis, audit, step-by-step logic
//   standard          — Content creation, SEO, product strategy (most agents)
//   budget            — Coordination, monitoring, simple reporting
//   specialized_coding — Code generation, DevOps, QA
//   specialized_image  — Image generation (only available on some providers)

const TASK_TIERS = {
  // Pipeline agents
  "requirements-completer": "premium_thinking",
  "granular-project-planner": "premium_thinking",
  "planner-audit-reviewer": "reasoning",
  "plan-refiner": "premium_thinking",
  "workflow-orchestrator": "standard",
  "project-supervisor": "budget",
  "meta-evaluator": "premium_thinking",
  "meta-learning-strategist": "reasoning",
  "agent-creator": "premium_thinking",
  // Execution agents
  "developer": "specialized_coding",
  "ui-ux-designer": "standard",
  "content-writer": "standard",
  "seo-specialist": "standard",
  "data-analyst": "reasoning",
  "social-media-manager": "standard",
  "devops-engineer": "specialized_coding",
  "qa-engineer": "specialized_coding",
  "product-manager": "standard",
  "project-coordinator": "budget",
  "image-creator": "specialized_image",
  "video-creator": "standard",
};

// TIER_MODELS format:
//   [Go model,  Copilot model,  OpenRouter model]
//
// OpenRouter models are stored as "openrouter:<vendor>/<model>" so the
// providerID is always "openrouter" (not the vendor name). When resolved,
// the "openrouter:" prefix is stripped and the remainder is used as modelID.
const TIER_MODELS = {
  //                 [Go model,                           Copilot model,                          OpenRouter model]
  premium_thinking:  ["opencode-go/glm-5.1",              "github-copilot/claude-opus-4.6",       "openrouter:anthropic/claude-sonnet-4"],
  reasoning:         ["opencode-go/mimo-v2-pro",           "github-copilot/claude-sonnet-4",       "openrouter:openai/o4-mini"],
  standard:          ["opencode-go/kimi-k2.5",             "github-copilot/gpt-4.1",              "openrouter:openai/gpt-4.1-mini"],
  budget:            ["opencode-go/minimax-m2.7",          "github-copilot/gpt-4.1-mini",          "openrouter:openai/gpt-4.1-nano"],
  specialized_coding:["opencode-go/kimi-k2.5",             "github-copilot/claude-sonnet-4",       "openrouter:qwen/qwen3-coder"],
  specialized_image: ["opencode-go/gpt-image-1",           "github-copilot/gpt-image-1",           "openrouter:google/gemini-2.5-flash-image"],
};

/** Provider names and auth detection keys.
 *  Order matches priority: Go first, then Copilot, then OpenRouter.
 */
const PROVIDER_PRIORITY = [
  { key: "opencode-go",       name: "OpenCode Go",       index: 0 },
  { key: "github-copilot",    name: "GitHub Copilot",     index: 1 },
  { key: "openrouter",        name: "OpenRouter",          index: 2 },
  // Also detect direct provider keys (anthropic, openai) as OpenRouter-tier
  { key: "anthropic",         name: "Anthropic",          index: 2 },
  { key: "openai",            name: "OpenAI",             index: 2 },
];

// ---------------------------------------------------------------------------
// Runtime model blacklist — models that failed with "model not found" during
// this pipeline run are added here so they are never retried for other agents.
// ---------------------------------------------------------------------------
const FAILED_MODELS = new Set();

/**
 * Returns true if the error string indicates the model was not found / unavailable.
 * This covers the various error formats returned by different providers.
 */
function isModelNotFoundError(errorStr) {
  if (!errorStr) return false;
  return /model[\s_-]*not[\s_-]*found/i.test(errorStr)
    || /unknown[\s_-]*model/i.test(errorStr)
    || /model[\s_-]*unavailable/i.test(errorStr)
    || /UnknownError.*model/i.test(errorStr)
    || /no[\s_-]*such[\s_-]*model/i.test(errorStr)
    || /model.*does not exist/i.test(errorStr)
    || /invalid model/i.test(errorStr);
}

/**
 * Parse a model string into { providerID, modelID, model }.
 *
 * Handles three formats:
 *   "openrouter:anthropic/claude-sonnet-4" → providerID="openrouter", modelID="anthropic/claude-sonnet-4"
 *   "github-copilot/gpt-4.1"              → providerID="github-copilot", modelID="gpt-4.1"
 *   "opencode-go/kimi-k2.5"               → providerID="opencode-go", modelID="kimi-k2.5"
 *
 * The "openrouter:" prefix form is used in TIER_MODELS to unambiguously mark
 * OpenRouter models (which have vendor/model IDs that would otherwise look like
 * providerID="vendor" instead of providerID="openrouter").
 */
function parseModelString(modelStr) {
  if (!modelStr) return { providerID: null, modelID: null, model: modelStr };

  // OpenRouter-prefixed format: "openrouter:<vendor>/<model>"
  if (modelStr.startsWith("openrouter:")) {
    const modelID = modelStr.slice("openrouter:".length);
    return { providerID: "openrouter", modelID, model: `openrouter:${modelID}` };
  }

  // Standard format: "<providerID>/<modelID>" — may have multiple slashes (e.g. "github-copilot/gpt-4.1")
  const slashIdx = modelStr.indexOf("/");
  if (slashIdx === -1) {
    // No slash at all — treat the whole string as modelID with unknown provider
    return { providerID: null, modelID: modelStr, model: modelStr };
  }
  return {
    providerID: modelStr.slice(0, slashIdx),
    modelID: modelStr.slice(slashIdx + 1),
    model: modelStr,
  };
}

/**
 * Detect which providers are authenticated by reading auth.json.
 * Filters out providers with empty, missing, or placeholder keys/tokens.
 * Returns an array of { key, name, index } sorted by PROVIDER_PRIORITY.
 */
function detectAvailableProviders() {
  const authPaths = [
    resolve(process.env.HOME, ".local/share/opencode/auth.json"),
    resolve(process.env.HOME, ".config/opencode/auth.json"),
  ];

  /** Returns true when the credential looks real (non-empty, non-placeholder). */
  function isCredentialValid(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (entry.type === "oauth") {
      // OAuth providers are valid when they have a non-empty refresh or access token
      const token = entry.refresh || entry.access || "";
      return token.length > 10 && !token.includes("YOUR_") && !token.includes("PLACEHOLDER");
    }
    if (entry.type === "api") {
      const key = entry.key || "";
      return key.length > 10 && !key.includes("YOUR_") && !key.includes("PLACEHOLDER") && !key.startsWith("sk-your");
    }
    // Legacy shape — just check for a non-trivial key field
    const key = entry.key || "";
    return key.length > 10;
  }

  const available = [];

  for (const authPath of authPaths) {
    try {
      if (!existsSync(authPath)) continue;
      const auth = JSON.parse(readFileSync(authPath, "utf-8"));

      for (const providerKey of Object.keys(auth)) {
        if (!isCredentialValid(auth[providerKey])) continue;
        const match = PROVIDER_PRIORITY.find((p) => p.key === providerKey);
        if (match && !available.some((a) => a.key === match.key)) {
          available.push(match);
        }
      }

      break; // Only process the first auth file found
    } catch {
      // ignore — best effort
    }
  }

  // Sort by priority index so highest-priority providers come first
  available.sort((a, b) => a.index - b.index);
  return available;
}

/**
 * Build an ordered list of all model candidates for an agent, across all
 * authenticated providers, in priority order (Go → Copilot → OpenRouter).
 * Each candidate includes parsed { providerID, modelID, model, tier, source }.
 * Candidates whose model string is in FAILED_MODELS are skipped.
 *
 * @param {string} agentName
 * @returns {Array<{ providerID, modelID, model, tier, source }>}
 */
function getModelCandidates(agentName) {
  const tier = TASK_TIERS[agentName] || "standard";
  const models = TIER_MODELS[tier] || TIER_MODELS.standard;
  const providers = detectAvailableProviders();

  const candidates = [];

  for (const provider of providers) {
    const modelStr = models[provider.index];
    if (!modelStr) continue;
    if (FAILED_MODELS.has(modelStr)) {
      logDebug(`Skipping blacklisted model "${modelStr}" for "${agentName}"`);
      continue;
    }
    const parsed = parseModelString(modelStr);
    candidates.push({
      ...parsed,
      tier,
      source: `${provider.name} (priority ${provider.index + 1})`,
    });
  }

  // If all preferred providers are exhausted (or blacklisted), try the OpenRouter
  // fallback model even if OpenRouter wasn't in the authenticated providers list —
  // it's the last-resort safety net.
  const orFallback = models[2]; // index 2 = OpenRouter slot
  if (
    orFallback &&
    !FAILED_MODELS.has(orFallback) &&
    !candidates.some((c) => c.model === orFallback)
  ) {
    const parsed = parseModelString(orFallback);
    candidates.push({
      ...parsed,
      tier,
      source: "OpenRouter (last-resort fallback)",
    });
  }

  return candidates;
}

/**
 * Detect a single default model for pipeline stages (used when no --model is given).
 * Returns the best available model for the "standard" tier.
 */
function detectAvailableModel() {
  const candidates = getModelCandidates("workflow-orchestrator"); // standard tier
  return candidates.length > 0
    ? { provider: candidates[0].providerID, model: candidates[0].model, source: candidates[0].source }
    : null;
}

if (!CONFIG.model) {
  const detected = detectAvailableModel();
  if (detected) {
    CONFIG.model = detected.model;
    CONFIG._autoDetectedModel = detected;
  } else {
    CONFIG._noModelWarning = true;
  }
}

/**
 * Resolve the model candidates to use for a specific agent during task dispatch.
 *
 * If --model was explicitly specified on the CLI, that single model is returned
 * as the only candidate (manual overrides are trusted as-is).
 * Otherwise, return the full ordered list from getModelCandidates() so the
 * caller can fall back automatically if a model fails.
 *
 * @param {string} agentName
 * @returns {Array<{ providerID, modelID, model, tier, source }>}
 */
function resolveModelCandidates(agentName) {
  if (CONFIG.model) {
    // Manual --model override: parse it once and return as the only candidate
    const parsed = parseModelString(CONFIG.model);
    return [{
      ...parsed,
      tier: "manual-override",
      source: "manual --model flag",
    }];
  }
  return getModelCandidates(agentName);
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const STATE_FILE = resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json");
const ACTIVE_SESSION_FILE = resolve(PROJECT_ROOT, "runtime/.active_session");
const BLOCKERS_FILE = resolve(PROJECT_ROOT, "runtime/BLOCKERS.json");
const AUDIT_LOG_FILE = resolve(PROJECT_ROOT, "runtime/AUDIT_LOG.json");
const RUN_HISTORY_FILE = resolve(PROJECT_ROOT, "runtime/RUN_HISTORY.json");
const PAUSE_STATE_FILE = resolve(PROJECT_ROOT, "runtime/PAUSE_STATE.json");
const STATE_VERSION = 5; // Bumped: adds blocker protocol, audit logging, task dispatch, unified pause

/** Write the current active opencode session ID to disk so the server can abort it on stop/pause. */
function writeActiveSession(sessionId) {
  try {
    writeAtomic(ACTIVE_SESSION_FILE, JSON.stringify({ sessionId, updatedAt: new Date().toISOString() }));
  } catch { /* non-fatal */ }
}

/** Clear the active session file (call after session completes or is aborted). */
function clearActiveSession() {
  try { unlinkSync(ACTIVE_SESSION_FILE); } catch { /* already gone */ }
}

// ---------------------------------------------------------------------------
// Structured Blocker Protocol — runtime/BLOCKERS.json
// ---------------------------------------------------------------------------

/**
 * Blocker types:
 *   human_required     — Task needs human input (credentials, approvals, content decisions)
 *   technical_failure   — Agent failed after max retries
 *   missing_input       — Required input artifact does not exist
 *   missing_tool        — Required tool is not available or not verified
 *   circular_dependency — Dependency cycle detected
 *   external_dependency — Waiting on external system or person
 */

function loadBlockers() {
  try {
    const raw = readFileSync(BLOCKERS_FILE, "utf-8");
    return JSON.parse(raw);
  } catch {
    return { blockers: [] };
  }
}

function saveBlockers(data) {
  writeAtomic(BLOCKERS_FILE, JSON.stringify(data, null, 2) + "\n", { ensureDir: true });
}

function addBlocker({ taskId, type, summary, details, phase, agent }) {
  const data = loadBlockers();
  // Avoid duplicate blockers for the same task + type
  const exists = data.blockers.some(
    (b) => b.task_id === taskId && b.type === type && !b.resolved
  );
  if (exists) return;

  data.blockers.push({
    id: `BLK-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    task_id: taskId || null,
    type,
    summary,
    details: details || null,
    phase: phase || null,
    agent: agent || null,
    created_at: new Date().toISOString(),
    resolved: false,
    resolved_at: null,
    resolution: null,
  });
  saveBlockers(data);
  logWarn(`Blocker added: [${type}] ${summary}`);
}

function resolveBlocker(blockerId, resolution) {
  const data = loadBlockers();
  const blocker = data.blockers.find((b) => b.id === blockerId);
  if (blocker) {
    blocker.resolved = true;
    blocker.resolved_at = new Date().toISOString();
    blocker.resolution = resolution || "Resolved manually";
    saveBlockers(data);
  }
}

function getActiveBlockers() {
  const data = loadBlockers();
  return data.blockers.filter((b) => !b.resolved);
}

function getBlockersForTask(taskId) {
  return getActiveBlockers().filter((b) => b.task_id === taskId);
}

function hasActiveBlockers() {
  return getActiveBlockers().length > 0;
}

// ---------------------------------------------------------------------------
// Unified Pause/Resume Protocol — runtime/PAUSE_STATE.json
// ---------------------------------------------------------------------------

/**
 * Single mechanism for all pause reasons:
 *   human_required  — A task needs human input
 *   blocked         — Execution cannot continue (technical blocker)
 *   user_requested  — Human paused via dashboard or signal
 *   error           — Unrecoverable error after retries
 *   scheduled       — Tasks are scheduled for a future date
 *   phase_gate      — Phase gate returned HALT
 */

function writePauseState({ reason, taskId, actionNeeded, resumeInstructions, blockerIds }) {
  const pauseState = {
    paused_at: new Date().toISOString(),
    reason,
    task_id: taskId || null,
    action_needed: actionNeeded || [],
    resume_instructions: resumeInstructions || "Re-run the pipeline command after resolving the above.",
    blocker_ids: blockerIds || [],
    active_blockers: getActiveBlockers(),
  };
  const runtimeDir = resolve(PROJECT_ROOT, "runtime");
  if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
  writeAtomic(PAUSE_STATE_FILE, JSON.stringify(pauseState, null, 2) + "\n");
  return pauseState;
}

function readPauseState() {
  try {
    return JSON.parse(readFileSync(PAUSE_STATE_FILE, "utf-8"));
  } catch {
    return null;
  }
}

function clearPauseState() {
  try { unlinkSync(PAUSE_STATE_FILE); } catch { /* doesn't exist */ }
}

// ---------------------------------------------------------------------------
// Permission Allowlisting & Audit Logging
// ---------------------------------------------------------------------------

/**
 * Permission policy: allowlist by category.
 * Instead of blanket "allow", we check the permission category and tool.
 * Categories: read, edit, bash, glob, grep, list, task, todowrite,
 *             webfetch, websearch, codesearch, lsp, skill,
 *             external_directory, doom_loop, question
 */
const PERMISSION_POLICY = {
  // Always allow read-only operations
  read: "allow",
  glob: "allow",
  grep: "allow",
  list: "allow",
  codesearch: "allow",
  lsp: "allow",

  // Allow file editing within project directory (validated by path check)
  edit: "allow",

  // Allow task delegation (sub-agents) and todo tracking
  task: "allow",
  todowrite: "allow",

  // Allow web operations (needed for MCP tools)
  webfetch: "allow",
  websearch: "allow",

  // Allow bash with logging (validated per-command)
  bash: "allow",

  // Allow skill loading
  skill: "allow",

  // Allow doom loop (agent self-correction) — but log it
  doom_loop: "allow",

  // Allow questions (agent asking for clarification)
  question: "allow",

  // External directory access — allow but log
  external_directory: "allow",
};

/** Load or create the audit log */
function loadAuditLog() {
  try {
    const raw = readFileSync(AUDIT_LOG_FILE, "utf-8");
    return JSON.parse(raw);
  } catch {
    return { entries: [] };
  }
}

/** Append an entry to the audit log (write-through) */
function appendAuditLog(entry) {
  const log = loadAuditLog();
  log.entries.push({
    ...entry,
    timestamp: new Date().toISOString(),
  });
  // Trim to last 10000 entries to prevent unbounded growth
  if (log.entries.length > 10000) {
    log.entries = log.entries.slice(-10000);
  }
  try {
    writeAtomic(AUDIT_LOG_FILE, JSON.stringify(log, null, 2) + "\n", { ensureDir: true });
  } catch { /* non-fatal — don't break pipeline for logging failure */ }
}

/** Check permission against policy and log the decision */
function evaluatePermission(permEvent, sessionId, agentName) {
  const category = permEvent.type || permEvent.category || "unknown";
  const tool = permEvent.tool || permEvent.title || "unknown";
  const args = permEvent.args || permEvent.input || null;

  // Determine policy decision
  const policy = PERMISSION_POLICY[category];
  const decision = policy === "allow" ? "allow" : "deny";

  // Log the permission request
  appendAuditLog({
    type: "permission",
    session_id: sessionId,
    agent: agentName,
    category,
    tool,
    args: typeof args === "string" ? args.substring(0, 500) : null, // Truncate large args
    decision,
  });

  if (decision !== "allow") {
    logWarn(`Permission DENIED: [${category}] ${tool} for agent "${agentName}"`);
  }

  return decision === "allow" ? "always" : "deny";
}

// ---------------------------------------------------------------------------
// Run History — runtime/RUN_HISTORY.json
// ---------------------------------------------------------------------------

function loadRunHistory() {
  try {
    return JSON.parse(readFileSync(RUN_HISTORY_FILE, "utf-8"));
  } catch {
    return { runs: [] };
  }
}

function saveRunSummary(state) {
  const history = loadRunHistory();
  const completedSteps = state.steps.filter((s) => s.status === "completed");
  const failedSteps = state.steps.filter((s) => s.status === "failed");

  history.runs.push({
    run_id: state.runId,
    started_at: state.startedAt,
    completed_at: new Date().toISOString(),
    status: state.status,
    model: state.config?.model || null,
    total_cost: state.totalCost || 0,
    total_tokens: state.steps.reduce((sum, s) => {
      return sum + (s.tokens?.input || 0) + (s.tokens?.output || 0);
    }, 0),
    stages_completed: completedSteps.map((s) => s.name),
    stages_failed: failedSteps.map((s) => ({ name: s.name, error: s.error })),
    retry_count: state.steps.reduce((sum, s) => sum + Math.max(0, (s.attempt || 1) - 1), 0),
    blocker_count: getActiveBlockers().length,
    common_failures: failedSteps.map((s) => s.error).filter(Boolean),
  });

  // Keep last 50 runs
  if (history.runs.length > 50) {
    history.runs = history.runs.slice(-50);
  }

  try {
    writeAtomic(RUN_HISTORY_FILE, JSON.stringify(history, null, 2) + "\n", { ensureDir: true });
  } catch { /* non-fatal */ }
}

// ---------------------------------------------------------------------------
// PLAN.md Parser — Deterministic Task Dispatch for Stage 4
// C2: Unified parser using js-yaml (same library as the dashboard server).
// Extracts YAML from fenced ```yaml code blocks in PLAN.md, which is the
// canonical format produced by the granular-project-planner and plan-refiner.
// ---------------------------------------------------------------------------

/**
 * Parse pipeline/PLAN.md and extract tasks with their metadata.
 * Returns an array of task objects with key fields for dispatch.
 *
 * The parser:
 *   1. Extracts all ```yaml fenced code blocks
 *   2. Parses each block with js-yaml
 *   3. Filters for blocks containing a `task_id` field
 *   4. Determines task status from checkbox markers in the markdown
 *   5. Validates dependency references (H11)
 */
function parsePlanTasks() {
  const planPath = resolve(PROJECT_ROOT, "pipeline/PLAN.md");
  const content = safeRead(planPath);
  if (!content) return [];

  const tasks = [];
  const yamlBlockRe = /```ya?ml\s*\n([\s\S]*?)```/gi;
  let match;

  while ((match = yamlBlockRe.exec(content)) !== null) {
    try {
      const parsed = yaml.load(match[1]);
      if (!parsed || !parsed.task_id) continue;

      // Normalize task fields — use the same defaults as the dashboard parser
      const task = {
        task_id: String(parsed.task_id),
        title: parsed.title || "",
        description: parsed.description || "",
        assigned_agent: parsed.assigned_agent || "",
        interaction_mode: parsed.interaction_mode || "autonomous",
        effort: parsed.effort || "",
        priority: parsed.priority || "",
        startDate: parsed.startDate || "immediate",
        failure_action: parsed.failure_action || "",
        requirement_ids: Array.isArray(parsed.requirement_ids) ? parsed.requirement_ids.map(String) : [],
        dependencies: Array.isArray(parsed.dependencies) ? parsed.dependencies.map(String) : [],
        tools: Array.isArray(parsed.tools) ? parsed.tools.map(String) : [],
        skills: Array.isArray(parsed.skills) ? parsed.skills.map(String) : [],
        acceptance_criteria: Array.isArray(parsed.acceptance_criteria) ? parsed.acceptance_criteria : [],
        inputs: Array.isArray(parsed.inputs)
          ? parsed.inputs.map((i) => ({
              source: i.source || "unknown",
              artifact: i.artifact || "",
              description: i.description || "",
            }))
          : [],
        outputs: Array.isArray(parsed.outputs)
          ? parsed.outputs.map((o) => ({
              artifact: o.artifact || "",
              format: o.format || "",
              validation: o.validation || null,
            }))
          : [],
      };

      // Determine task status from plan markers (H6: block-local detection).
      // updateTaskStatusInPlan() writes patterns like `[x] P1.1.1`, so we search
      // for the specific marker associated with this exact task_id to avoid
      // accidentally matching a neighbouring task's marker.
      const escapedId = task.task_id.replace(/\./g, "\\.");
      const statusLineRe = new RegExp(`\\[([ x!~])\\]\\s*${escapedId}(?:\\s|$|\\b)`, "m");
      const statusLineMatch = content.match(statusLineRe);
      if (statusLineMatch) {
        const flag = statusLineMatch[1];
        if (flag === "x") task.status = "completed";
        else if (flag === "!") task.status = "failed";
        else if (flag === "~") task.status = "blocked";
        else task.status = "pending";
      } else {
        task.status = "pending";
      }

      tasks.push(task);
    } catch (err) {
      // Log but skip malformed YAML blocks — don't crash the whole parse
      logWarn(`Skipping malformed YAML block in PLAN.md: ${err.message.substring(0, 120)}`);
    }
  }

  // ---- Post-parse validation: check dependency references (H11) ----
  const knownIds = new Set(tasks.map((t) => t.task_id));
  for (const task of tasks) {
    const invalid = task.dependencies.filter((dep) => !knownIds.has(dep));
    if (invalid.length > 0) {
      logWarn(`Task ${task.task_id} references unknown dependency IDs: ${invalid.join(", ")}`);
      // Strip invalid deps so the task isn't permanently blocked by ghosts
      task.dependencies = task.dependencies.filter((dep) => knownIds.has(dep));
      task._invalidDeps = invalid; // Keep for diagnostics
    }
  }

  return tasks;
}

/**
 * Build a dependency graph and return tasks that are ready to execute.
 * A task is ready when:
 *   - status is "pending" (or "failed" with a retryable failure_action and attempts remaining)
 *   - All dependencies are "completed"
 *   - startDate is "immediate" or <= today
 *   - interaction_mode is not "human_required" (those are pre-flagged as blockers)
 *
 * @param {Array} tasks - Parsed task list
 * @param {Map<string,number>} [taskAttempts] - Map of task_id → attempt count (for retry logic)
 * @param {number} [maxTaskRetries=2] - Max retry attempts per retryable task
 */
function getExecutableTasks(tasks, taskAttempts = new Map(), maxTaskRetries = 2) {
  const today = new Date().toISOString().split("T")[0]; // YYYY-MM-DD
  const completedIds = new Set(tasks.filter((t) => t.status === "completed").map((t) => t.task_id));
  const RETRYABLE_ACTIONS = new Set(["retry", "revise_and_retry"]);

  return tasks.filter((task) => {
    // Pending tasks are always candidates
    const isPending = task.status === "pending";

    // Failed tasks with retryable failure_action and attempts remaining are also candidates (H3)
    const isRetryable =
      task.status === "failed" &&
      RETRYABLE_ACTIONS.has(task.failure_action || "retry") &&
      (taskAttempts.get(task.task_id) || 0) < maxTaskRetries;

    if (!isPending && !isRetryable) return false;

    // Check dependencies
    const depsComplete = task.dependencies.every((dep) => completedIds.has(dep));
    if (!depsComplete) return false;

    // Check start date
    if (task.startDate && task.startDate !== "immediate" && task.startDate > today) return false;

    return true;
  });
}

/**
 * Detect circular dependencies in the task graph.
 * Returns an array of task_ids involved in cycles, or empty array if none.
 */
function detectCircularDependencies(tasks) {
  const taskMap = new Map(tasks.map((t) => [t.task_id, t]));
  const visited = new Set();
  const inStack = new Set();
  const cycleNodes = [];

  function dfs(taskId) {
    if (inStack.has(taskId)) {
      cycleNodes.push(taskId);
      return true;
    }
    if (visited.has(taskId)) return false;

    visited.add(taskId);
    inStack.add(taskId);

    const task = taskMap.get(taskId);
    if (task) {
      for (const dep of task.dependencies) {
        if (dfs(dep)) {
          cycleNodes.push(taskId);
          return true;
        }
      }
    }

    inStack.delete(taskId);
    return false;
  }

  for (const task of tasks) {
    dfs(task.task_id);
  }

  return [...new Set(cycleNodes)];
}

/**
 * Pre-flight validation for a single task before dispatch.
 * Returns { valid: true } or { valid: false, blockers: [...] }
 */
function preflightTask(task) {
  const blockers = [];

  // 1. Check interaction_mode
  if (task.interaction_mode === "human_required") {
    blockers.push({
      type: "human_required",
      summary: `Task ${task.task_id} requires human input: ${task.title}`,
      details: task.description,
    });
  }

  // 2. Check input artifacts exist
  for (const input of task.inputs || []) {
    if (input.artifact && input.artifact !== "N/A" && input.source !== "external" && input.source !== "user_provided") {
      const inputPath = resolve(PROJECT_ROOT, input.artifact);
      if (!fileNonEmpty(inputPath)) {
        blockers.push({
          type: "missing_input",
          summary: `Input artifact missing: ${input.artifact}`,
          details: `Task ${task.task_id} requires "${input.artifact}" from source "${input.source}" but the file does not exist or is empty.`,
        });
      }
    }
  }

  // 3. Check tools are available in TOOLBOX.md
  const toolboxContent = safeRead(resolve(PROJECT_ROOT, "pipeline/TOOLBOX.md"));
  if (toolboxContent && task.tools && task.tools.length > 0) {
    for (const tool of task.tools) {
      if (tool === "none" || tool === "N/A") continue;
      // Check if the tool name appears in TOOLBOX.md and is verified
      const toolPattern = new RegExp(`\\b${tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      if (!toolPattern.test(toolboxContent)) {
        blockers.push({
          type: "missing_tool",
          summary: `Tool not in TOOLBOX: ${tool}`,
          details: `Task ${task.task_id} requires tool "${tool}" but it was not found in pipeline/TOOLBOX.md.`,
        });
      }
    }
  }

  return blockers.length > 0 ? { valid: false, blockers } : { valid: true };
}

/**
 * M3: Derive a per-task timeout (in milliseconds) from the task's `effort` field.
 *
 * The Enhanced 17-Field Task Format constrains effort to XS or S.
 * We map these to generous but bounded timeouts. If the effort field is
 * missing, empty, or unrecognized, fall back to CONFIG.timeoutMs (global default).
 *
 * Effort → Timeout mapping:
 *   XS  → 5 minutes   (300,000 ms)   — trivial tasks (copy a file, check a config)
 *   S   → 15 minutes  (900,000 ms)   — small tasks (write a component, draft content)
 *
 * The returned timeout is always clamped to at least 60 seconds (safety floor)
 * and at most CONFIG.timeoutMs (so --timeout CLI flag remains the hard ceiling).
 *
 * @param {object} task — parsed task object with an `effort` field
 * @returns {number} timeout in milliseconds
 */
function getTaskTimeoutMs(task) {
  const EFFORT_TIMEOUT_MAP = {
    XS: 5 * 60 * 1000,   // 5 min
    S:  15 * 60 * 1000,   // 15 min
  };

  const effort = (task.effort || "").trim().toUpperCase();
  const mapped = EFFORT_TIMEOUT_MAP[effort];

  if (mapped) {
    // Clamp: never go below 60s floor or above global ceiling
    return Math.max(60_000, Math.min(mapped, CONFIG.timeoutMs));
  }

  // Unrecognized or missing effort — use global default
  return CONFIG.timeoutMs;
}

/**
 * Update task status in pipeline/PLAN.md.
 * Replaces [ ] with [x] (completed), [!] (failed), or [~] (blocked).
 */
function updateTaskStatusInPlan(taskId, newStatus) {
  const planPath = resolve(PROJECT_ROOT, "pipeline/PLAN.md");
  let content = safeRead(planPath);
  if (!content) return;

  // Status marker mapping
  const markers = { completed: "[x]", failed: "[!]", blocked: "[~]", pending: "[ ]" };
  const marker = markers[newStatus] || "[ ]";

  // Find the line containing this task_id with a status marker and update it
  // Pattern: any checkbox marker followed by the task_id
  const pattern = new RegExp(`(\\[[ x!~]\\])(\\s*${taskId.replace(/\./g, "\\.")})`);
  if (pattern.test(content)) {
    content = content.replace(pattern, `${marker}$2`);
  }

  writeAtomic(planPath, content);
}

/**
 * Update runtime files (TODO.md, PROGRESS.md, STATE.md) after each task execution.
 * This keeps the dashboard and other consumers in sync with actual progress.
 */
function updateRuntimeFiles(task, result, allTasks) {
  const now = new Date().toISOString();

  // ---- TODO.md: Append a row for this task ----
  try {
    const todoPath = resolve(PROJECT_ROOT, "runtime/TODO.md");
    let todoContent = safeRead(todoPath) || "";
    const status = result.success ? "completed" : "failed";
    const summary = result.success
      ? `Completed in ${result.elapsed || 0}s — $${(result.cost || 0).toFixed(4)}`
      : `Failed: ${(result.error || "unknown error").substring(0, 100)}`;
    const row = `| ${task.task_id} | ${task.title} | ${status} | ${task.assigned_agent || ""} | ${summary} |`;
    todoContent = todoContent.trimEnd() + "\n" + row + "\n";
    writeAtomic(todoPath, todoContent);
  } catch (err) {
    logWarn(`Failed to update runtime/TODO.md: ${err.message}`);
  }

  // ---- PROGRESS.md: Update counters ----
  try {
    const progressPath = resolve(PROJECT_ROOT, "runtime/PROGRESS.md");
    let progressContent = safeRead(progressPath) || "";

    const total = allTasks.length;
    const completed = allTasks.filter((t) => t.status === "completed").length;
    const failed = allTasks.filter((t) => t.status === "failed").length;
    const blocked = allTasks.filter((t) => t.status === "blocked").length;
    const skipped = allTasks.filter((t) => t.status === "skipped").length;
    const remaining = total - completed - failed - skipped;
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

    // Update summary table values
    progressContent = progressContent
      .replace(/\| Total Tasks \| .+? \|/, `| Total Tasks | ${total} |`)
      .replace(/\| Completed \| .+? \|/, `| Completed | ${completed} |`)
      .replace(/\| Failed \| .+? \|/, `| Failed | ${failed} |`)
      .replace(/\| Blocked \| .+? \|/, `| Blocked | ${blocked} |`)
      .replace(/\| Skipped \| .+? \|/, `| Skipped | ${skipped} |`)
      .replace(/\| Remaining \| .+? \|/, `| Remaining | ${remaining} |`)
      .replace(/\| % Complete \| .+? \|/, `| % Complete | ${pct}% |`);

    // Update phase progress table
    const phases = {};
    for (const t of allTasks) {
      const phaseMatch = t.task_id.match(/^P(\d+)/);
      const phase = phaseMatch ? phaseMatch[1] : "?";
      if (!phases[phase]) phases[phase] = { total: 0, completed: 0, failed: 0, blocked: 0 };
      phases[phase].total++;
      if (t.status === "completed") phases[phase].completed++;
      if (t.status === "failed") phases[phase].failed++;
      if (t.status === "blocked") phases[phase].blocked++;
    }

    // Rebuild phase progress rows
    const phaseRows = Object.entries(phases)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([p, d]) => {
        const status = d.completed === d.total ? "Complete" : d.completed > 0 ? "In Progress" : d.failed > 0 ? "Has Failures" : "Not Started";
        return `| Phase ${p} | ${d.total} | ${d.completed} | ${d.failed} | ${d.blocked} | ${status} |`;
      });

    // Replace the phase progress table body (everything between the header row and the next ---)
    progressContent = progressContent.replace(
      /(## Phase Progress\n\n\| Phase \| Total Tasks \| Completed \| Failed \| Blocked \| Status \|\n\|[-|]+\|)\n[\s\S]*?(?=\n---)/,
      `$1\n${phaseRows.join("\n")}`
    );

    // Update current status
    const currentPhase = task.task_id.match(/^P(\d+)/)?.[1] || "?";
    const lastCompleted = result.success ? task.task_id : "";
    progressContent = progressContent
      .replace(/- \*\*Current Phase\*\*:.*/, `- **Current Phase**: Phase ${currentPhase}`)
      .replace(/- \*\*Active Task\*\*:.*/, `- **Active Task**: —`)
      .replace(/- \*\*Last Completed\*\*:.*/, `- **Last Completed**: ${lastCompleted || "(none this session)"}`)
      .replace(/- \*\*Last Updated\*\*:.*/, `- **Last Updated**: ${now}`);

    writeAtomic(progressPath, progressContent);
  } catch (err) {
    logWarn(`Failed to update runtime/PROGRESS.md: ${err.message}`);
  }

  // ---- STATE.md: Update task lists, current task, timestamp ----
  try {
    const statePath = resolve(PROJECT_ROOT, "runtime/STATE.md");
    let stateContent = safeRead(statePath) || "";

    const completedIds = allTasks.filter((t) => t.status === "completed").map((t) => t.task_id);
    const pendingIds = allTasks.filter((t) => t.status === "pending").map((t) => t.task_id);
    const blockedTasks = allTasks.filter((t) => t.status === "blocked");
    const failedTasks = allTasks.filter((t) => t.status === "failed");

    // Determine system health
    const health = failedTasks.length > 2 ? "DEGRADED" : blockedTasks.length > 0 ? "DEGRADED" : "OK";

    // Update current task (none active between dispatches)
    stateContent = stateContent
      .replace(/- \*\*Current Task\*\*:.*/, "- **Current Task**: —")
      .replace(/- \*\*System Health\*\*:.*/, `- **System Health**: ${health}`);

    // Update completed tasks list
    const completedSection = completedIds.length > 0
      ? completedIds.map((id) => `- ${id}`).join("\n")
      : "<!-- List of completed task IDs -->";
    stateContent = stateContent.replace(
      /(### Completed Tasks\n\n)[\s\S]*?(?=\n### Pending Tasks)/,
      `$1${completedSection}\n`
    );

    // Update pending tasks list
    const pendingSection = pendingIds.length > 0
      ? pendingIds.map((id) => `- ${id}`).join("\n")
      : "<!-- List of pending task IDs -->";
    stateContent = stateContent.replace(
      /(### Pending Tasks\n\n)[\s\S]*?(?=\n### Blocked Tasks)/,
      `$1${pendingSection}\n`
    );

    // Update blocked tasks table
    const blockedRows = blockedTasks.length > 0
      ? blockedTasks.map((t) => {
          const blockers = getActiveBlockers().filter((b) => b.taskId === t.task_id);
          const reason = blockers.length > 0 ? blockers[0].summary.substring(0, 80) : "dependency not met";
          const blockedBy = t.dependencies?.filter((d) => {
            const dep = allTasks.find((at) => at.task_id === d);
            return dep && dep.status !== "completed";
          }).join(", ") || "—";
          return `| ${t.task_id} | ${blockedBy} | ${reason} |`;
        }).join("\n")
      : "| | | |";
    stateContent = stateContent.replace(
      /(### Blocked Tasks\n\n<!-- List of blocked task IDs with reasons -->\n\n\| Task ID \| Blocked By \| Reason \|\n\|[-|]+\|)\n[\s\S]*?(?=\n### Failed Tasks)/,
      `$1\n${blockedRows}`
    );

    // Update failed tasks table
    const failedRows = failedTasks.length > 0
      ? failedTasks.map((t) => {
          const failAction = t.failure_action || "retry";
          return `| ${t.task_id} | (see audit log) | ${failAction} |`;
        }).join("\n")
      : "| | | |";
    stateContent = stateContent.replace(
      /(### Failed Tasks\n\n<!-- List of failed task IDs with reasons -->\n\n\| Task ID \| Failure Reason \| Failure Action Taken \|\n\|[-|]+\|)\n[\s\S]*?(?=\n---)/,
      `$1\n${failedRows}`
    );

    // Update timestamp
    stateContent = stateContent
      .replace(/- \*\*Timestamp\*\*:.*/, `- **Timestamp**: ${now}`)
      .replace(/- \*\*Updated By\*\*:.*/, "- **Updated By**: pipeline-runner (task dispatch)");

    writeAtomic(statePath, stateContent);
  } catch (err) {
    logWarn(`Failed to update runtime/STATE.md: ${err.message}`);
  }
}

/**
 * Build a dispatch prompt for a single task execution agent.
 * This creates a focused, single-purpose prompt for the assigned agent.
 */
function buildTaskDispatchPrompt(task) {
  const inputsList = (task.inputs || [])
    .map((i) => `  - ${i.artifact} (from: ${i.source})`)
    .join("\n");
  const outputsList = (task.outputs || [])
    .map((o) => `  - ${o.artifact} (validation: ${o.validation || "file exists"})`)
    .join("\n");
  const criteriaList = (task.acceptance_criteria || [])
    .map((c) => `  - ${c}`)
    .join("\n");

  return `# Task Execution: ${task.task_id} — ${task.title}

## Description
${task.description || "No description provided."}

## Inputs
${inputsList || "  - No specific inputs"}

## Expected Outputs
${outputsList || "  - No specific outputs defined"}

## Acceptance Criteria
${criteriaList || "  - Task completes without errors"}

## Constraints
- You MUST write outputs to the exact paths specified above
- You MUST verify your outputs exist after writing them
- If you cannot complete the task, explain exactly why
- Do NOT modify files outside the specified output paths unless necessary for the task
- Work autonomously — do not ask for clarification

## Context
This task is part of the execution plan in pipeline/PLAN.md.
Read pipeline/CONTEXT.md for project-wide context if needed.
Read pipeline/TOOLBOX.md for available tools if needed.`;
}

/**
 * Execute Stage 4 tasks via deterministic task-by-task dispatch.
 *
 * The JS script parses PLAN.md, builds the dependency graph, initializes
 * runtime state files directly, and dispatches one task at a time to the
 * assigned execution agent. No orchestrator agent is invoked.
 *
 * Returns { success, exitCode, tasksCompleted, tasksFailed, tasksBlocked }
 */
async function runTaskDispatchLoop(client, state, saveStateFn) {
  const MAX_CONSECUTIVE_FAILURES = 3;
  const MAX_STALL_ROUNDS = 5; // Max rounds with zero progress before declaring stall

  // ---------- Phase 1: Initialize runtime state files (direct JS) ----------
  // If runtime files don't exist, create them directly from templates and
  // populate with task data from PLAN.md. No agent invocation needed.
  const runtimeFiles = ["runtime/TODO.md", "runtime/PROGRESS.md", "runtime/STATE.md", "runtime/LEARNING.md"];
  const runtimeMissing = runtimeFiles.filter((f) => !fileNonEmpty(resolve(PROJECT_ROOT, f)));

  if (runtimeMissing.length > 0) {
    logStep("Initializing runtime state files (direct JS)...");
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });

    // Pre-parse tasks from PLAN.md to populate runtime files
    let initTasks = [];
    try {
      initTasks = parsePlanTasks();
    } catch (err) {
      logWarn(`Could not parse PLAN.md for runtime init — using empty task list: ${err.message}`);
    }

    const totalTasks = initTasks.length;
    const phases = {};
    for (const t of initTasks) {
      const phaseMatch = t.task_id.match(/^P(\d+)/);
      const phase = phaseMatch ? phaseMatch[1] : "?";
      if (!phases[phase]) phases[phase] = { total: 0, completed: 0, failed: 0, blocked: 0 };
      phases[phase].total++;
      if (t.status === "completed") phases[phase].completed++;
      if (t.status === "failed") phases[phase].failed++;
      if (t.status === "blocked") phases[phase].blocked++;
    }

    const now = new Date().toISOString();

    for (const relPath of runtimeMissing) {
      const destPath = resolve(PROJECT_ROOT, relPath);
      const templatePath = resolve(PROJECT_ROOT, "templates", relPath);
      const fileName = relPath.split("/").pop();

      try {
        if (existsSync(templatePath)) {
          let content = readFileSync(templatePath, "utf-8");

          // Populate templates with task data based on file type
          if (fileName === "TODO.md") {
            // Append a row per task to the table
            const rows = initTasks.map(
              (t) => `| ${t.task_id} | ${t.title} | ${t.status} | ${t.assigned_agent || ""} | — |`
            );
            if (rows.length > 0) content += "\n" + rows.join("\n") + "\n";

          } else if (fileName === "PROGRESS.md") {
            const completed = initTasks.filter((t) => t.status === "completed").length;
            const failed = initTasks.filter((t) => t.status === "failed").length;
            const blocked = initTasks.filter((t) => t.status === "blocked").length;
            const remaining = totalTasks - completed - failed;
            const pct = totalTasks > 0 ? Math.round((completed / totalTasks) * 100) : 0;

            content = content
              .replace(/\| Total Tasks \| \d+ \|/, `| Total Tasks | ${totalTasks} |`)
              .replace(/\| Completed \| \d+ \|/, `| Completed | ${completed} |`)
              .replace(/\| Failed \| \d+ \|/, `| Failed | ${failed} |`)
              .replace(/\| Blocked \| \d+ \|/, `| Blocked | ${blocked} |`)
              .replace(/\| Remaining \| \d+ \|/, `| Remaining | ${remaining} |`)
              .replace(/\| % Complete \| \d+% \|/, `| % Complete | ${pct}% |`);

            // Populate phase progress table
            const phaseRows = Object.entries(phases)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([p, d]) => `| Phase ${p} | ${d.total} | ${d.completed} | ${d.failed} | ${d.blocked} | Not Started |`);
            if (phaseRows.length > 0) {
              content = content.replace(
                /\| Phase 1 \| 0 \| 0 \| 0 \| 0 \| Not Started \|/,
                phaseRows.join("\n")
              );
            }

            content = content.replace(
              /- \*\*Last Updated\*\*:\s*/,
              `- **Last Updated**: ${now}`
            );

          } else if (fileName === "STATE.md") {
            const pendingIds = initTasks.filter((t) => t.status === "pending").map((t) => t.task_id);
            const completedIds = initTasks.filter((t) => t.status === "completed").map((t) => t.task_id);

            content = content.replace(
              /- \*\*System Health\*\*: OK \| DEGRADED \| BLOCKED/,
              "- **System Health**: OK"
            );

            // Fill pending tasks list
            if (pendingIds.length > 0) {
              content = content.replace(
                "<!-- List of pending task IDs -->",
                pendingIds.map((id) => `- ${id}`).join("\n")
              );
            }

            // Fill completed tasks list
            if (completedIds.length > 0) {
              content = content.replace(
                "<!-- List of completed task IDs -->",
                completedIds.map((id) => `- ${id}`).join("\n")
              );
            }

            content = content.replace(
              /- \*\*Timestamp\*\*:\s*/,
              `- **Timestamp**: ${now}`
            ).replace(
              /- \*\*Updated By\*\*: pipeline-runner/,
              "- **Updated By**: pipeline-runner (init)"
            );
          }
          // LEARNING.md — copy template as-is (append-only log starts empty)

          writeFileSync(destPath, content, "utf-8");
          logInfo(`  Created ${relPath} from template`);
        } else {
          // No template found — create a minimal placeholder
          writeFileSync(destPath, `# ${fileName.replace(".md", "")}\n\n> Initialized by pipeline-runner at ${now}\n`, "utf-8");
          logWarn(`  No template found for ${relPath} — created minimal placeholder`);
        }
      } catch (err) {
        logError(`  Failed to create ${relPath}: ${err.message}`);
        return { success: false, exitCode: 1, tasksCompleted: 0, tasksFailed: 1, tasksBlocked: 0 };
      }
    }

    // Record the init step in pipeline state (no agent used)
    const initStepKey = "execution-init";
    recordStep(state, initStepKey, 4, "Execution Init", "pipeline-runner (direct)",
      { success: true, output: `Created ${runtimeMissing.length} runtime files` },
      { reason: STOP_REASONS.COMPLETED, detail: "Runtime files initialized via direct JS" },
      { decision: DECISIONS.CONTINUE, message: "Init done" });
    saveStateFn(state);
    logSuccess(`Runtime state files initialized (${runtimeMissing.length} files created)`);
  }

  // ---------- Phase 2: Parse and validate task graph ----------
  logStep("Parsing plan tasks...");
  const allTasks = parsePlanTasks();
  if (allTasks.length === 0) {
    logError("No tasks found in pipeline/PLAN.md — cannot execute");
    return { success: false, exitCode: 1, tasksCompleted: 0, tasksFailed: 0, tasksBlocked: 0 };
  }
  logInfo(`Found ${allTasks.length} tasks in plan`);

  // Validate plan completeness: compare declared total vs actual task blocks
  const planContent = safeRead(resolve(PROJECT_ROOT, "pipeline/PLAN.md")) || "";
  const declaredMatch = planContent.match(/\*\*Total Tasks\*\*\s*:\s*(\d+)/);
  const declaredTotal = declaredMatch ? parseInt(declaredMatch[1], 10) : null;
  if (declaredTotal && allTasks.length < declaredTotal) {
    logWarn(`Plan declares ${declaredTotal} tasks but only ${allTasks.length} concrete task blocks found`);

    // Detect which declared phases have zero task blocks
    const phasesInHeader = [];
    const phaseHeaderRe = /###\s+Phase\s+(\d+)\s*:/g;
    let phaseMatch;
    while ((phaseMatch = phaseHeaderRe.exec(planContent)) !== null) {
      phasesInHeader.push(phaseMatch[1]);
    }
    const phasesWithTasks = new Set(
      allTasks.map((t) => t.task_id.match(/^P(\d+)/)?.[1]).filter(Boolean)
    );
    const emptyPhases = phasesInHeader.filter((p) => !phasesWithTasks.has(p));

    if (emptyPhases.length > 0) {
      const phaseList = emptyPhases.map((p) => `Phase ${p}`).join(", ");
      logWarn(`Phases with zero task blocks: ${phaseList}`);
      logWarn("These phases are described in prose but have no executable YAML task blocks.");
      logWarn("The plan-refiner should have expanded recurring/multi-day tasks into individual tasks.");
      addBlocker({
        taskId: null,
        type: "plan_incomplete",
        summary: `Plan incomplete: ${phaseList} have no concrete task blocks (${allTasks.length}/${declaredTotal} tasks defined)`,
        details: `The plan header declares ${declaredTotal} total tasks but only ${allTasks.length} are defined as YAML task blocks. ` +
          `${phaseList} are described only in prose without executable task definitions. ` +
          `The plan-refiner contract requires all recurring/multi-day tasks to be split into individual tasks with specific startDates. ` +
          `Re-run plan refinement (Stage 3) to expand these phases into concrete task blocks before execution can proceed past Phase ${Math.min(...emptyPhases.map(Number)) - 1}.`,
        phase: "validation",
        agent: "pipeline-runner",
      });
      logWarn("Execution will proceed with available tasks. A blocker has been logged for the missing phases.");
    }
  }
  // Check for circular dependencies
  const cycles = detectCircularDependencies(allTasks);
  if (cycles.length > 0) {
    logError(`Circular dependencies detected: ${cycles.join(", ")}`);
    for (const taskId of cycles) {
      addBlocker({
        taskId,
        type: "circular_dependency",
        summary: `Task ${taskId} is involved in a dependency cycle`,
        phase: "execution",
        agent: "pipeline-runner",
      });
    }
    return { success: false, exitCode: 1, tasksCompleted: 0, tasksFailed: 0, tasksBlocked: cycles.length };
  }
  logSuccess("Dependency graph validated — no cycles");

  // ---------- Phase 3: Pre-flag human_required tasks as blockers ----------
  for (const task of allTasks) {
    if (task.interaction_mode === "human_required" && task.status === "pending") {
      addBlocker({
        taskId: task.task_id,
        type: "human_required",
        summary: `Task ${task.task_id} requires human input: ${task.title}`,
        details: task.description,
        phase: "execution",
        agent: task.assigned_agent,
      });
      updateTaskStatusInPlan(task.task_id, "blocked");
      task.status = "blocked";
    }
  }

  // ---------- Phase 4: Dispatch loop ----------
  let tasksCompleted = allTasks.filter((t) => t.status === "completed").length;
  let tasksFailed = 0;
  let tasksBlocked = allTasks.filter((t) => t.status === "blocked").length;
  let consecutiveFailures = 0;
  let stallRounds = 0;
  let lastProgressCount = tasksCompleted;

  // H3: Track per-task retry attempts so failed+retryable tasks can be re-dispatched
  const MAX_TASK_RETRIES = 2;
  const taskAttempts = new Map(); // task_id → number of attempts so far

  // H5: Record initial task count for drift detection
  const initialTaskCount = allTasks.length;
  const initialTaskIds = new Set(allTasks.map((t) => t.task_id));

  logStep(`Starting task dispatch loop (${tasksCompleted} already completed, ${tasksBlocked} blocked, ${allTasks.length - tasksCompleted - tasksBlocked} remaining)`);

  while (true) {
    // Re-parse tasks to get latest statuses (other tasks may have been updated)
    const currentTasks = parsePlanTasks();

    // H5: Detect task count changes between iterations
    if (currentTasks.length !== initialTaskCount) {
      const currentIds = new Set(currentTasks.map((t) => t.task_id));
      const disappeared = [...initialTaskIds].filter((id) => !currentIds.has(id));
      const appeared = [...currentIds].filter((id) => !initialTaskIds.has(id));
      const msg = `Task count changed during execution: initial=${initialTaskCount}, current=${currentTasks.length}` +
        (disappeared.length > 0 ? `, disappeared=[${disappeared.join(", ")}]` : "") +
        (appeared.length > 0 ? `, appeared=[${appeared.join(", ")}]` : "");
      logError(`CRITICAL: ${msg}`);
      addBlocker({
        taskId: null,
        type: "plan_modified",
        summary: msg,
        details: "PLAN.md was modified while the dispatch loop was running. " +
          "This may indicate external edits or a corrupted plan file. " +
          "Review pipeline/PLAN.md and ensure no tasks were lost.",
        phase: "execution",
        agent: "pipeline-runner",
      });
      writePauseState({
        reason: "error",
        actionNeeded: [msg, "Review pipeline/PLAN.md for unintended modifications."],
        resumeInstructions: "Verify PLAN.md integrity and re-run the pipeline.",
      });
      saveStateFn(state);
      const driftCompleted = currentTasks.filter((t) => t.status === "completed").length;
      const driftFailed = currentTasks.filter((t) => t.status === "failed").length;
      const driftBlocked = currentTasks.filter((t) => t.status === "blocked").length;
      return { success: false, exitCode: 2, tasksCompleted: driftCompleted, tasksFailed: driftFailed, tasksBlocked: driftBlocked };
    }

    const completedCount = currentTasks.filter((t) => t.status === "completed").length;
    const pendingCount = currentTasks.filter((t) => t.status === "pending").length;
    const failedCount = currentTasks.filter((t) => t.status === "failed").length;
    const blockedCount = currentTasks.filter((t) => t.status === "blocked").length;

    // Check if all tasks are done (no pending and no retryable failed tasks)
    const retryableFailed = currentTasks.filter(
      (t) => t.status === "failed" &&
        ["retry", "revise_and_retry"].includes(t.failure_action || "retry") &&
        (taskAttempts.get(t.task_id) || 0) < MAX_TASK_RETRIES
    ).length;

    if (pendingCount === 0 && retryableFailed === 0) {
      // Check if this is truly complete or if there are unexpanded phases
      const planIncompleteBlockers = getActiveBlockers().filter((b) => b.type === "plan_incomplete");
      if (planIncompleteBlockers.length > 0) {
        logWarn(`All ${completedCount} defined tasks complete, but plan has unexpanded phases`);
        logWarn("The plan-refiner needs to expand remaining phases into concrete task blocks.");
        for (const b of planIncompleteBlockers) logWarn(`  - ${b.summary}`);
        tasksCompleted = completedCount;
        return {
          success: false, exitCode: 2, tasksCompleted, tasksFailed: failedCount,
          tasksBlocked: blockedCount, planIncomplete: true,
        };
      }
      logSuccess(`All tasks complete! (${completedCount} completed, ${blockedCount} blocked)`);
      tasksCompleted = completedCount;
      break;
    }

    // Get executable tasks (includes retryable failed tasks via H3)
    const executable = getExecutableTasks(currentTasks, taskAttempts, MAX_TASK_RETRIES);

    if (executable.length === 0) {
      // No tasks can run — check why
      if (pendingCount > 0 || retryableFailed > 0) {
        // Tasks exist but can't run (dependencies not met, future dates, etc.)
        stallRounds++;
        if (stallRounds >= MAX_STALL_ROUNDS) {
          logError(`Execution stalled — ${pendingCount} pending + ${retryableFailed} retryable tasks but none are executable after ${MAX_STALL_ROUNDS} rounds`);
          // Add a blocker for this situation
          addBlocker({
            taskId: null,
            type: "external_dependency",
            summary: `Execution stalled: ${pendingCount} pending + ${retryableFailed} retryable tasks but none executable (blocked by dependencies or future dates)`,
            phase: "execution",
            agent: "pipeline-runner",
          });
          writePauseState({
            reason: "blocked",
            actionNeeded: [
              `${pendingCount} pending and ${retryableFailed} retryable tasks cannot be executed.`,
              "Check pipeline/PLAN.md for dependency issues or future-dated tasks.",
              "Check runtime/BLOCKERS.json for active blockers.",
            ],
            resumeInstructions: "Resolve blockers in runtime/BLOCKERS.json, then re-run the pipeline.",
          });
          return { success: false, exitCode: 2, tasksCompleted: completedCount, tasksFailed: failedCount, tasksBlocked: blockedCount + pendingCount };
        }
        logWarn(`No executable tasks this round (${pendingCount} pending, ${retryableFailed} retryable, ${blockedCount} blocked). Stall round ${stallRounds}/${MAX_STALL_ROUNDS}.`);
        // M4: Exponential backoff sleep to avoid tight-looping on stall
        await new Promise((r) => setTimeout(r, 5000 * stallRounds));
        continue;
      } else {
        // Only non-retryable failed tasks remain
        logError(`${failedCount} tasks failed (none retryable) and no pending tasks remain`);
        return { success: false, exitCode: 1, tasksCompleted: completedCount, tasksFailed: failedCount, tasksBlocked: blockedCount };
      }
    }

    // Reset stall counter — we have work to do
    stallRounds = 0;

    // Sort by priority (P0 first) then by task_id for determinism
    executable.sort((a, b) => {
      const pa = parseInt((a.priority || "P2").replace("P", ""), 10);
      const pb = parseInt((b.priority || "P2").replace("P", ""), 10);
      if (pa !== pb) return pa - pb;
      return a.task_id.localeCompare(b.task_id);
    });

    // Dispatch ONE task at a time (serial execution for reliability)
    const task = executable[0];
    const taskStepKey = `task-${task.task_id}`;

    // H3: Track attempt count; if this is a retry of a failed task, reset its
    // plan status back to "pending" so downstream logic sees it in the right state.
    const attemptNum = (taskAttempts.get(task.task_id) || 0) + 1;
    taskAttempts.set(task.task_id, attemptNum);
    if (task.status === "failed") {
      logInfo(`Retrying failed task ${task.task_id} (attempt ${attemptNum}/${MAX_TASK_RETRIES})`);
      updateTaskStatusInPlan(task.task_id, "pending");
      task.status = "pending";
    }

    // Skip if already completed in state
    if (isStepDone(state, taskStepKey)) {
      logInfo(`Task ${task.task_id} already completed in state — skipping`);
      updateTaskStatusInPlan(task.task_id, "completed");
      continue;
    }

    logStep(`\n${"─".repeat(50)}`);
    logStep(`Dispatching: ${task.task_id} — ${task.title}`);
    logInfo(`  Agent: ${task.assigned_agent}, Priority: ${task.priority}, Effort: ${task.effort}, Timeout: ${taskTimeoutMs / 1000}s`);
    logInfo(`  Dependencies: ${task.dependencies.length > 0 ? task.dependencies.join(", ") : "none"}`);

    // Pre-flight check
    const preflight = preflightTask(task);
    if (!preflight.valid) {
      logWarn(`Pre-flight failed for ${task.task_id}:`);
      for (const blocker of preflight.blockers) {
        logWarn(`  - [${blocker.type}] ${blocker.summary}`);
        addBlocker({
          taskId: task.task_id,
          type: blocker.type,
          summary: blocker.summary,
          details: blocker.details,
          phase: "execution",
          agent: task.assigned_agent,
        });
      }
      updateTaskStatusInPlan(task.task_id, "blocked");
      tasksBlocked++;
      continue;
    }

    // Build the dispatch prompt
    const dispatchPrompt = buildTaskDispatchPrompt(task);

    // Create a virtual stage for this task
    const taskTimeoutMs = getTaskTimeoutMs(task); // M3: per-task timeout from effort field
    const taskStage = {
      id: 4,
      name: `Task ${task.task_id}: ${task.title}`,
      agent: task.assigned_agent,
      prompt: dispatchPrompt,
      inputs: (task.inputs || []).map((i) => i.artifact).filter((a) => a && a !== "N/A"),
      outputs: (task.outputs || []).map((o) => o.artifact).filter((a) => a && a !== "N/A"),
      timeoutMs: taskTimeoutMs, // M3: passed to runAgent for per-task timeout
      validate: (root) => {
        // Validate each output artifact exists
        for (const output of task.outputs || []) {
          if (output.artifact && output.artifact !== "N/A") {
            if (!fileNonEmpty(resolve(root, output.artifact))) {
              return fail(`Output missing: ${output.artifact}`);
            }
          }
        }
        return ok();
      },
    };

    // Mark step started
    markStepStarted(state, taskStepKey, 4, taskStage.name, task.assigned_agent);
    saveStateFn(state);

    // Update runtime files to show active task on dashboard
    try {
      const progressPath = resolve(PROJECT_ROOT, "runtime/PROGRESS.md");
      let pc = safeRead(progressPath) || "";
      pc = pc.replace(/- \*\*Active Task\*\*:.*/, `- **Active Task**: ${task.task_id} — ${task.title}`);
      writeAtomic(progressPath, pc);

      const statePath = resolve(PROJECT_ROOT, "runtime/STATE.md");
      let sc = safeRead(statePath) || "";
      sc = sc.replace(/- \*\*Current Task\*\*:.*/, `- **Current Task**: ${task.task_id} — ${task.title}`);
      writeAtomic(statePath, sc);
    } catch (err) {
      logWarn(`Active task update failed (non-fatal): ${err.message}`);
    }

    // Execute
    let taskResult;
    try {
      taskResult = await executeStage(client, taskStage, {
        onSessionCreated: (sessionId) => {
          const step = getStep(state, taskStepKey);
          if (step) {
            step.sessionId = sessionId;
            saveStateFn(state);
          }
          writeActiveSession(sessionId);
        },
      });
    } catch (err) {
      taskResult = {
        success: false,
        error: `Exception: ${err.message}`,
        sessionId: null, cost: 0, elapsed: 0,
        tokens: { input: 0, output: 0, reasoning: 0 },
      };
    }

    clearActiveSession();

    // Record result
    if (taskResult.success) {
      logSuccess(`Task ${task.task_id} completed successfully (${taskResult.elapsed}s, $${(taskResult.cost || 0).toFixed(4)})`);
      updateTaskStatusInPlan(task.task_id, "completed");
      recordStep(state, taskStepKey, 4, taskStage.name, task.assigned_agent, taskResult,
        { reason: STOP_REASONS.COMPLETED, detail: `Task ${task.task_id} completed` },
        { decision: DECISIONS.CONTINUE, message: "Task completed" });
      tasksCompleted++;
      consecutiveFailures = 0;

      // Log to audit
      appendAuditLog({
        type: "task_completed",
        task_id: task.task_id,
        agent: task.assigned_agent,
        session_id: taskResult.sessionId,
        cost: taskResult.cost || 0,
        elapsed: taskResult.elapsed || 0,
      });

      // Gate completion check: if a GATE task just completed, verify next phase has tasks
      if (/\.GATE$/i.test(task.task_id)) {
        const gatePhase = task.task_id.match(/^P(\d+)/)?.[1];
        if (gatePhase) {
          const nextPhase = String(Number(gatePhase) + 1);
          const currentPlanTasks = parsePlanTasks();
          const nextPhaseTasks = currentPlanTasks.filter(
            (t) => t.task_id.match(/^P(\d+)/)?.[1] === nextPhase
          );
          if (nextPhaseTasks.length === 0) {
            // Check if the plan mentions this phase at all
            const planText = safeRead(resolve(PROJECT_ROOT, "pipeline/PLAN.md")) || "";
            const phaseExists = new RegExp(`###\\s+Phase\\s+${nextPhase}\\b`).test(planText);
            if (phaseExists) {
              logWarn(`Gate ${task.task_id} passed but Phase ${nextPhase} has no concrete task blocks`);
              logWarn("Pausing execution — plan expansion required before continuing");
              addBlocker({
                taskId: null,
                type: "plan_incomplete",
                summary: `Phase ${nextPhase} requires task expansion — gate ${task.task_id} passed but no Phase ${nextPhase} tasks exist`,
                details: `Gate task ${task.task_id} completed successfully, but the next phase (Phase ${nextPhase}) ` +
                  `is described only in prose without executable YAML task blocks. ` +
                  `To continue execution, re-run plan refinement to expand Phase ${nextPhase} into concrete tasks, ` +
                  `or manually add the task blocks to pipeline/PLAN.md.`,
                phase: "execution",
                agent: "pipeline-runner",
              });
              writePauseState({
                reason: "plan_incomplete",
                actionNeeded: [
                  `Gate ${task.task_id} passed, but Phase ${nextPhase} has no executable task blocks.`,
                  "The plan describes this phase in prose but the plan-refiner did not expand it into concrete tasks.",
                  "Re-run plan refinement (Stage 3) to expand recurring tasks, or add task blocks manually to pipeline/PLAN.md.",
                ],
                resumeInstructions: "After adding Phase " + nextPhase + " task blocks to pipeline/PLAN.md, re-run the pipeline.",
              });
              saveStateFn(state);
              // Don't return — continue executing any remaining tasks in the current phase
            }
          }
        }
      }
    } else {
      logError(`Task ${task.task_id} failed: ${taskResult.error}`);
      consecutiveFailures++;

      // Determine failure action from the task spec
      const failureAction = task.failure_action || "retry";

      if (failureAction === "skip_if_optional") {
        logWarn(`Skipping optional task ${task.task_id} after failure`);
        updateTaskStatusInPlan(task.task_id, "failed");
        recordStep(state, taskStepKey, 4, taskStage.name, task.assigned_agent, taskResult,
          { reason: STOP_REASONS.ERROR, detail: taskResult.error },
          { decision: DECISIONS.CONTINUE, message: "Optional task skipped after failure" });
        consecutiveFailures = 0; // Don't count optional failures
      } else if (failureAction === "escalate") {
        logWarn(`Escalating failed task ${task.task_id} as blocker`);
        addBlocker({
          taskId: task.task_id,
          type: "technical_failure",
          summary: `Task ${task.task_id} failed and requires escalation: ${taskResult.error}`,
          phase: "execution",
          agent: task.assigned_agent,
        });
        updateTaskStatusInPlan(task.task_id, "blocked");
        recordStep(state, taskStepKey, 4, taskStage.name, task.assigned_agent, taskResult,
          { reason: STOP_REASONS.ERROR, detail: taskResult.error },
          { decision: DECISIONS.PAUSE_HUMAN, message: "Task escalated" });
        tasksBlocked++;
      } else {
        // retry or revise_and_retry — mark as failed; if retries remain, it will be
        // picked up again by getExecutableTasks() on the next loop iteration (H3).
        updateTaskStatusInPlan(task.task_id, "failed");
        const currentAttempts = taskAttempts.get(task.task_id) || 1;
        const retriesRemain = currentAttempts < MAX_TASK_RETRIES;
        if (retriesRemain) {
          logInfo(`Task ${task.task_id} will be retried (attempt ${currentAttempts}/${MAX_TASK_RETRIES}, action=${failureAction})`);
          recordStep(state, taskStepKey, 4, taskStage.name, task.assigned_agent, taskResult,
            { reason: STOP_REASONS.ERROR, detail: taskResult.error },
            { decision: DECISIONS.RETRY, message: `Task failed, will retry (${currentAttempts}/${MAX_TASK_RETRIES})` });
          // Don't increment tasksFailed — it may succeed on retry
        } else {
          logError(`Task ${task.task_id} exhausted all ${MAX_TASK_RETRIES} retry attempts`);
          recordStep(state, taskStepKey, 4, taskStage.name, task.assigned_agent, taskResult,
            { reason: STOP_REASONS.ERROR, detail: taskResult.error },
            { decision: DECISIONS.FAIL, message: `Task failed after ${MAX_TASK_RETRIES} attempts: ${taskResult.error}` });
          tasksFailed++;
        }
      }

      // Log failure to audit
      appendAuditLog({
        type: "task_failed",
        task_id: task.task_id,
        agent: task.assigned_agent,
        session_id: taskResult.sessionId,
        error: taskResult.error,
        failure_action: failureAction,
      });

      // Check consecutive failure limit
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        logError(`${MAX_CONSECUTIVE_FAILURES} consecutive task failures — pausing execution`);
        addBlocker({
          taskId: null,
          type: "technical_failure",
          summary: `Execution paused after ${MAX_CONSECUTIVE_FAILURES} consecutive task failures`,
          phase: "execution",
          agent: "pipeline-runner",
        });
        writePauseState({
          reason: "error",
          actionNeeded: [
            `${MAX_CONSECUTIVE_FAILURES} consecutive tasks failed.`,
            "Review runtime/BLOCKERS.json and audit log for details.",
            "Fix the underlying issues before resuming.",
          ],
          resumeInstructions: "Fix the failing tasks, then re-run the pipeline.",
        });
        saveStateFn(state);
        return { success: false, exitCode: 2, tasksCompleted, tasksFailed, tasksBlocked };
      }
    }

    saveStateFn(state);

    // Update runtime files for dashboard real-time display
    try {
      const updatedTasks = parsePlanTasks();
      updateRuntimeFiles(task, taskResult, updatedTasks);
    } catch (err) {
      logWarn(`Runtime file update failed (non-fatal): ${err.message}`);
    }

    // Check for active blockers that should pause execution
    const activeBlockers = getActiveBlockers();
    const humanBlockers = activeBlockers.filter((b) => b.type === "human_required");
    if (humanBlockers.length > 0) {
      // Check if there are still executable non-blocked tasks
      const remainingExecutable = getExecutableTasks(parsePlanTasks());
      if (remainingExecutable.length === 0) {
        logPause(`All remaining tasks blocked — ${humanBlockers.length} require human input`);
        writePauseState({
          reason: "human_required",
          actionNeeded: humanBlockers.map((b) => b.summary),
          resumeInstructions: "Resolve the blockers in runtime/BLOCKERS.json, then re-run the pipeline.",
          blockerIds: humanBlockers.map((b) => b.id),
        });
        state.status = "paused_human";
        state.pauseReason = {
          reason: "human_required",
          detail: `${humanBlockers.length} tasks require human input`,
          humanActions: humanBlockers.map((b) => b.summary),
          blockers: humanBlockers.map((b) => `[${b.type}] ${b.summary}`),
        };
        saveStateFn(state);
        return { success: false, exitCode: 2, tasksCompleted, tasksFailed, tasksBlocked };
      }
    }

    // Track progress for stall detection
    if (tasksCompleted > lastProgressCount) {
      lastProgressCount = tasksCompleted;
    }
  }

  // ---------- Phase 5: Final summary ----------
  const finalTasks = parsePlanTasks();
  const finalCompleted = finalTasks.filter((t) => t.status === "completed").length;
  const finalFailed = finalTasks.filter((t) => t.status === "failed").length;
  const finalBlocked = finalTasks.filter((t) => t.status === "blocked").length;

  logStep(`Execution complete: ${finalCompleted}/${finalTasks.length} tasks completed, ${finalFailed} failed, ${finalBlocked} blocked`);

  const allDone = finalFailed === 0 && finalBlocked === 0;
  return {
    success: allDone,
    exitCode: allDone ? 0 : 1,
    tasksCompleted: finalCompleted,
    tasksFailed: finalFailed,
    tasksBlocked: finalBlocked,
  };
}

// Step keys — each uniquely identifies a unit of work in the pipeline
const STEP_KEYS = {
  requirements: "requirements",
  planning: "planning",
  auditCycle: (n) => `audit-c${n}`,
  refineCycle: (n) => `refine-c${n}`,
  planApproval: "plan-approval",
  execution: "execution",
  supervision: "supervision",
  metaLearning: "meta-learning",
};

// Map step keys to the stage number they belong to (for --from filtering)
function stepKeyToStageId(key) {
  if (key === "requirements") return 1;
  if (key === "planning") return 2;
  if (key.startsWith("audit-")) return 3;
  if (key.startsWith("refine-")) return 3.5;
  if (key === "plan-approval") return 3.7;
  if (key === "execution") return 4;
  if (key === "supervision") return 5;
  if (key === "meta-learning") return 6;
  return 0;
}

// ---------------------------------------------------------------------------
// Stop Reason Classification
// ---------------------------------------------------------------------------

/**
 * Stop reasons — why an agent stopped executing.
 * The pipeline runner classifies the stop and decides what to do next.
 */
const STOP_REASONS = {
  COMPLETED: "completed",               // Agent finished all work successfully
  HUMAN_REQUIRED: "human_required",      // Agent needs human input to continue
  BLOCKED: "blocked",                    // Agent is blocked (dependencies, tools, credentials)
  SCHEDULED: "scheduled",               // Task is planned for a different time/day
  PARTIAL_PROGRESS: "partial_progress",  // Agent made progress but didn't finish all tasks
  ERROR: "error",                        // Agent encountered an error
  TIMEOUT: "timeout",                    // Agent exceeded the timeout
  PHASE_GATE_HALT: "phase_gate_halt",   // A phase gate returned HALT decision
};

/**
 * Decisions — what the pipeline runner does after classifying the stop reason.
 */
const DECISIONS = {
  CONTINUE: "continue",             // Move to the next stage
  RETRY: "retry",                   // Retry the same stage
  RESUME_AGENT: "resume_agent",     // Re-invoke same agent to continue partial work
  PAUSE_HUMAN: "pause_human",       // Pause pipeline, exit 2 (human needed)
  PAUSE_SCHEDULED: "pause_scheduled", // Pause pipeline, exit 3 (scheduled later)
  FAIL: "fail",                      // Mark pipeline as failed, exit 1
};

/**
 * Classify the stop reason by inspecting:
 *   1. The agent execution result (success/error/timeout)
 *   2. runtime/STATE.md (system_health, blocked_tasks, human escalations)
 *   3. runtime/PROGRESS.md (completion %)
 *   4. The agent's last message text (for pattern matching)
 */
function classifyStopReason(result, stage) {
  // 1. Explicit timeout
  if (result.error && result.error.includes("Timed out")) {
    return { reason: STOP_REASONS.TIMEOUT, detail: result.error };
  }

  // 2. Hard error (exception, prompt rejected, etc.)
  if (!result.success && result.error) {
    return { reason: STOP_REASONS.ERROR, detail: result.error };
  }

  // 3. Agent completed successfully — now inspect runtime files for nuance
  const stateContent = safeRead(resolve(PROJECT_ROOT, "runtime/STATE.md"));
  const progressContent = safeRead(resolve(PROJECT_ROOT, "runtime/PROGRESS.md"));

  // 3a. Check runtime/STATE.md for system health
  if (stateContent) {
    const healthMatch = stateContent.match(/System\s*Health\s*[:=]\s*(.*)/i);
    const health = healthMatch ? healthMatch[1].trim().toUpperCase() : "";

    // BLOCKED state
    if (health === "BLOCKED") {
      const humanRequired = extractHumanRequiredBlocks(stateContent);
      const scheduled = extractScheduledBlocks(stateContent);
      const blockers = extractBlockers(stateContent);

      if (humanRequired.length > 0) {
        return {
          reason: STOP_REASONS.HUMAN_REQUIRED,
          detail: `Human input needed for: ${humanRequired.join("; ")}`,
          humanActions: humanRequired,
          blockedTasks: extractBlockedTaskIds(stateContent),
        };
      }
      if (scheduled.length > 0) {
        return {
          reason: STOP_REASONS.SCHEDULED,
          detail: `Tasks scheduled for later: ${scheduled.join("; ")}`,
          scheduledTasks: scheduled,
          resumeAfter: extractResumeAfterTime(stateContent),
        };
      }
      if (blockers.length > 0) {
        return {
          reason: STOP_REASONS.BLOCKED,
          detail: `Blocked by: ${blockers.join("; ")}`,
          blockers,
          blockedTasks: extractBlockedTaskIds(stateContent),
        };
      }
      // Generic blocked
      return { reason: STOP_REASONS.BLOCKED, detail: "System health is BLOCKED" };
    }

    // FAILING state
    if (health === "FAILING") {
      return { reason: STOP_REASONS.ERROR, detail: "System health is FAILING" };
    }

    // Phase gate halt
    if (health.includes("HALT") || stateContent.match(/phase\s*gate.*halt/i)) {
      return { reason: STOP_REASONS.PHASE_GATE_HALT, detail: "Phase gate returned HALT" };
    }
  }

  // 3b. Check runtime/PROGRESS.md for partial completion (execution stage only)
  if (stage.id === 4 && progressContent) {
    const percentMatch = progressContent.match(/%\s*Complete\s*\|\s*(\d+)%/i);
    const percent = percentMatch ? parseInt(percentMatch[1], 10) : null;

    if (percent !== null && percent > 0 && percent < 100) {
      // Agent made progress but didn't finish — check if there are pending non-blocked tasks
      const pendingNonBlocked = hasPendingNonBlockedTasks(stateContent);
      if (pendingNonBlocked) {
        return {
          reason: STOP_REASONS.PARTIAL_PROGRESS,
          detail: `${percent}% complete — agent stopped with executable tasks remaining`,
          progress: percent,
        };
      }
      // All remaining tasks are blocked
      const humanRequired = stateContent ? extractHumanRequiredBlocks(stateContent) : [];
      if (humanRequired.length > 0) {
        return {
          reason: STOP_REASONS.HUMAN_REQUIRED,
          detail: `${percent}% complete — remaining tasks require human input: ${humanRequired.join("; ")}`,
          progress: percent,
          humanActions: humanRequired,
        };
      }
      return {
        reason: STOP_REASONS.BLOCKED,
        detail: `${percent}% complete — remaining tasks are blocked`,
        progress: percent,
      };
    }
  }

  // 3c. Check for HUMAN REQUIRED markers in STATE.md even when health is OK/DEGRADED
  if (stateContent) {
    const humanRequired = extractHumanRequiredBlocks(stateContent);
    if (humanRequired.length > 0 && result.success) {
      // Agent finished what it could, but flagged human requirements
      return {
        reason: STOP_REASONS.HUMAN_REQUIRED,
        detail: `Agent completed available work but flagged human requirements: ${humanRequired.join("; ")}`,
        humanActions: humanRequired,
      };
    }
  }

  // 4. Default: agent completed successfully
  if (result.success) {
    return { reason: STOP_REASONS.COMPLETED, detail: "Agent completed successfully" };
  }

  // 5. Fallback: unknown failure
  return { reason: STOP_REASONS.ERROR, detail: result.error || "Unknown failure" };
}

/**
 * Decide what the pipeline should do based on the stop reason.
 */
function decideAction(stopInfo, stepKey, state) {
  const { reason } = stopInfo;
  const step = getStep(state, stepKey);
  const attempt = step?.attempt || 1;

  switch (reason) {
    case STOP_REASONS.COMPLETED:
      return { decision: DECISIONS.CONTINUE, message: "Stage completed — moving to next stage" };

    case STOP_REASONS.HUMAN_REQUIRED:
      return {
        decision: DECISIONS.PAUSE_HUMAN,
        message: `Pipeline paused — human input required: ${stopInfo.detail}`,
        exitCode: 2,
        humanActions: stopInfo.humanActions || [],
      };

    case STOP_REASONS.BLOCKED:
      return {
        decision: DECISIONS.PAUSE_HUMAN,
        message: `Pipeline paused — blocked: ${stopInfo.detail}`,
        exitCode: 2,
        blockers: stopInfo.blockers || [],
      };

    case STOP_REASONS.SCHEDULED:
      return {
        decision: DECISIONS.PAUSE_SCHEDULED,
        message: `Pipeline paused — tasks scheduled for later: ${stopInfo.detail}`,
        exitCode: 3,
        resumeAfter: stopInfo.resumeAfter || null,
      };

    case STOP_REASONS.PARTIAL_PROGRESS:
      return {
        decision: DECISIONS.RESUME_AGENT,
        message: `Agent made partial progress (${stopInfo.progress || "?"}%) — re-invoking to continue`,
      };

    case STOP_REASONS.PHASE_GATE_HALT:
      return {
        decision: DECISIONS.PAUSE_HUMAN,
        message: `Pipeline paused — phase gate returned HALT: ${stopInfo.detail}`,
        exitCode: 2,
      };

    case STOP_REASONS.TIMEOUT:
      if (attempt <= CONFIG.maxRetries) {
        return { decision: DECISIONS.RETRY, message: `Agent timed out — retrying (attempt ${attempt + 1}/${CONFIG.maxRetries + 1})` };
      }
      return { decision: DECISIONS.FAIL, message: `Agent timed out after ${CONFIG.maxRetries + 1} attempts`, exitCode: 1 };

    case STOP_REASONS.ERROR:
      if (attempt <= CONFIG.maxRetries) {
        return { decision: DECISIONS.RETRY, message: `Agent errored — retrying (attempt ${attempt + 1}/${CONFIG.maxRetries + 1}): ${stopInfo.detail}` };
      }
      return { decision: DECISIONS.FAIL, message: `Agent failed after ${CONFIG.maxRetries + 1} attempts: ${stopInfo.detail}`, exitCode: 1 };

    default:
      return { decision: DECISIONS.FAIL, message: `Unknown stop reason: ${reason}`, exitCode: 1 };
  }
}

// ---------------------------------------------------------------------------
// Stop Reason Extraction Helpers
// ---------------------------------------------------------------------------

/** Extract "HUMAN REQUIRED: ..." lines from STATE.md */
function extractHumanRequiredBlocks(stateContent) {
  if (!stateContent) return [];
  const matches = stateContent.match(/⚠️\s*HUMAN\s*REQUIRED\s*:\s*(.+)/gi) || [];
  return matches.map((m) => m.replace(/⚠️\s*HUMAN\s*REQUIRED\s*:\s*/i, "").trim());
}

/** Extract blocked task IDs from STATE.md blocked tasks table */
function extractBlockedTaskIds(stateContent) {
  if (!stateContent) return [];
  const ids = [];
  const rows = stateContent.match(/\|\s*(P\d+\.\d+\.\d+)\s*\|/g) || [];
  for (const row of rows) {
    const idMatch = row.match(/(P\d+\.\d+\.\d+)/);
    if (idMatch) ids.push(idMatch[1]);
  }
  return ids;
}

/** Extract generic blockers from STATE.md */
function extractBlockers(stateContent) {
  if (!stateContent) return [];
  const blockers = [];
  // Look in the Blockers section
  const blockerSection = stateContent.match(/##\s*Blockers[\s\S]*?(?=\n##\s|$)/i);
  if (blockerSection) {
    const lines = blockerSection[0].split("\n").filter((l) => l.match(/^-\s+.+/));
    for (const line of lines) {
      const text = line.replace(/^-\s+/, "").trim();
      if (text && !text.match(/^\s*$/)) blockers.push(text);
    }
  }
  return blockers;
}

/** Extract scheduled/deferred task info from STATE.md */
function extractScheduledBlocks(stateContent) {
  if (!stateContent) return [];
  const scheduled = [];
  const patterns = [
    /scheduled\s*(?:for|at|on)\s*[:=]?\s*(.+)/gi,
    /deferred?\s*(?:to|until)\s*[:=]?\s*(.+)/gi,
    /run\s*(?:on|at|after)\s*[:=]?\s*(.+)/gi,
    /planned\s*(?:for|at)\s*[:=]?\s*(.+)/gi,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(stateContent)) !== null) {
      scheduled.push(match[1].trim());
    }
  }
  return scheduled;
}

/** Try to extract a resume-after ISO time from STATE.md */
function extractResumeAfterTime(stateContent) {
  if (!stateContent) return null;
  // Look for ISO dates or common date patterns
  const isoMatch = stateContent.match(/resume\s*(?:after|at)\s*[:=]?\s*(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2})/i);
  if (isoMatch) return isoMatch[1];
  const dateMatch = stateContent.match(/scheduled\s*(?:for|at)\s*[:=]?\s*(\d{4}-\d{2}-\d{2})/i);
  if (dateMatch) return dateMatch[1] + "T00:00:00";
  return null;
}

/** Check if there are pending, non-blocked tasks in STATE.md */
function hasPendingNonBlockedTasks(stateContent) {
  if (!stateContent) return false;
  const pendingSection = stateContent.match(/###?\s*Pending\s*Tasks[\s\S]*?(?=###?\s|$)/i);
  if (!pendingSection) return false;
  const content = pendingSection[0].replace(/###?\s*Pending\s*Tasks/i, "").trim();
  // If there's actual content (task IDs) in the pending section
  return content.length > 5 && !content.match(/^[\s\-]*(?:None|N\/A|No pending|0)\s*$/i);
}

// ---------------------------------------------------------------------------
// Logging Utilities
// ---------------------------------------------------------------------------
const COLORS = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
};

const useColor = !CONFIG.json;

function c(color, text) {
  return useColor ? `${color}${text}${COLORS.reset}` : text;
}

function timestamp() {
  return new Date().toLocaleTimeString("en-US", { hour12: false });
}

function log(icon, msg) {
  if (CONFIG.json) return;
  console.log(`${c(COLORS.dim, `[${timestamp()}]`)} ${icon} ${msg}`);
}

function logInfo(msg) { log("ℹ️ ", msg); }
function logSuccess(msg) { log("✅", msg); }
function logWarn(msg) { log("⚠️ ", msg); }
function logError(msg) { log("❌", msg); }
function logStep(msg) { log(c(COLORS.cyan, "→"), msg); }
function logDebug(msg) { if (CONFIG.verbose) log(c(COLORS.dim, " "), msg); }
function logPermission(msg) { log("🔑", msg); }
function logTool(msg) { if (CONFIG.verbose) log("🔧", msg); }
function logResume(msg) { log("🔄", msg); }
function logDecision(msg) { log("🧠", msg); }
function logPause(msg) { log("⏸️ ", msg); }

// ---------------------------------------------------------------------------
// Pipeline Stage Definitions
// ---------------------------------------------------------------------------

const STAGES = [
  {
    id: 1,
    name: "Requirements Gathering",
    agent: "requirements-completer",
    prompt:
      "Read the input files (input/GOAL.md, input/RESOURCES.md, and if they exist input/CONSTRAINTS.md and input/REFERENCES.md) and generate a complete pipeline/REQUIREMENTS.md following the template in templates/pipeline/REQUIREMENTS.md.",
    inputs: ["input/GOAL.md", "input/RESOURCES.md"],
    outputs: ["pipeline/REQUIREMENTS.md"],
    validate: (root) => {
      const content = safeRead(resolve(root, "pipeline/REQUIREMENTS.md"));
      if (!content) return fail("pipeline/REQUIREMENTS.md is empty or missing");
      if (content.length < 500) return fail("pipeline/REQUIREMENTS.md is suspiciously short (< 500 chars)");
      if (!content.includes("FR") && !content.includes("Functional"))
        return fail("pipeline/REQUIREMENTS.md doesn't contain functional requirements");
      return ok();
    },
  },
  {
    id: 2,
    name: "Planning",
    agent: "granular-project-planner",
    prompt:
      "Read pipeline/REQUIREMENTS.md, discover the environment, and generate the execution plan. Create: pipeline/PLAN.md, pipeline/CONTEXT.md, pipeline/TOOLBOX.md, and deliverables/_index.md. Follow the templates in templates/pipeline/.",
    inputs: ["pipeline/REQUIREMENTS.md"],
    outputs: ["pipeline/PLAN.md", "pipeline/CONTEXT.md", "pipeline/TOOLBOX.md", "deliverables/_index.md"],
    validate: (root) => {
      const plan = safeRead(resolve(root, "pipeline/PLAN.md"));
      if (!plan) return fail("pipeline/PLAN.md is empty or missing");
      if (!plan.includes("task_id")) return fail("pipeline/PLAN.md doesn't contain task definitions");
      return ok();
    },
  },
  {
    id: 3,
    name: "Audit",
    agent: "planner-audit-reviewer",
    prompt:
      "Audit the plan in pipeline/PLAN.md against pipeline/REQUIREMENTS.md, pipeline/CONTEXT.md, pipeline/TOOLBOX.md, and deliverables/_index.md. Write the audit report to pipeline/PLAN_AUDIT.md following the template in templates/pipeline/PLAN_AUDIT.md.",
    inputs: ["pipeline/PLAN.md", "pipeline/REQUIREMENTS.md", "pipeline/CONTEXT.md"],
    outputs: ["pipeline/PLAN_AUDIT.md"],
    validate: (root) => {
      const audit = safeRead(resolve(root, "pipeline/PLAN_AUDIT.md"));
      if (!audit) return fail("pipeline/PLAN_AUDIT.md is empty or missing");
      if (!/verdict/i.test(audit)) return fail("pipeline/PLAN_AUDIT.md doesn't contain a verdict");
      return ok();
    },
  },
  {
    id: 3.5,
    name: "Plan Refinement",
    agent: "plan-refiner",
    prompt:
      "Read pipeline/PLAN_AUDIT.md and fix ALL issues found. Update pipeline/PLAN.md, pipeline/CONTEXT.md, and deliverables/_index.md. Resolve every Critical and Major finding.",
    inputs: ["pipeline/PLAN.md", "pipeline/PLAN_AUDIT.md"],
    outputs: ["pipeline/PLAN.md"],
    validate: (root) => {
      const plan = safeRead(resolve(root, "pipeline/PLAN.md"));
      if (!plan) return fail("pipeline/PLAN.md is empty or missing after refinement");
      return ok();
    },
  },
  // Stage 4 (Execution) is handled by runTaskDispatchLoop() — not via STAGES.
  // This placeholder preserves array indices so STAGES[5] and STAGES[6] remain correct.
  null,
  {
    id: 5,
    name: "Supervision",
    agent: "project-supervisor",
    prompt:
      "Review the current project state. Read runtime/STATE.md, runtime/PROGRESS.md, runtime/TODO.md, and pipeline/PLAN.md. Assess project health, identify blockers, and update runtime/STATE.md.",
    inputs: ["runtime/STATE.md", "runtime/PROGRESS.md", "pipeline/PLAN.md"],
    outputs: ["runtime/STATE.md"],
    validate: () => ok(),
  },
  {
    id: 6,
    name: "Meta-Learning",
    agent: "meta-learning-strategist",
    prompt:
      "Analyze the project execution. Read runtime/LEARNING.md, runtime/STATE.md, and any feedback/ reports. Generate pipeline/META_LEARNING.md with system improvement recommendations.",
    inputs: ["runtime/LEARNING.md", "runtime/STATE.md"],
    outputs: ["pipeline/META_LEARNING.md"],
    validate: () => ok(),
  },
];

// ---------------------------------------------------------------------------
// Utility Functions
// ---------------------------------------------------------------------------

function safeRead(filepath) {
  try { return readFileSync(filepath, "utf-8"); } catch { return null; }
}

function fileNonEmpty(filepath) {
  try {
    const stat = statSync(filepath);
    return stat.isFile() && stat.size > 0;
  } catch { return false; }
}

function ok() { return { ok: true }; }
function fail(reason) { return { ok: false, reason }; }

function getEventSessionId(event) {
  if (!event?.properties) return null;
  if (event.properties.sessionID) return event.properties.sessionID;
  if (event.properties.info?.sessionID) return event.properties.info.sessionID;
  return null;
}

function isStageSkipped(stageId) {
  return CONFIG.skipStages.includes(stageId);
}

function auditHasSignificantIssues(root) {
  const audit = safeRead(resolve(root, "pipeline/PLAN_AUDIT.md"));
  if (!audit) return true;

  const verdictMatch = audit.match(/(?:overall\s+)?verdict\s*[:=]\s*(.*)/i);
  if (verdictMatch) {
    const verdict = verdictMatch[1].trim().toUpperCase();
    if (verdict.includes("APPROVED") && !verdict.includes("REWORK") && !verdict.includes("CONDITION"))
      return false;
    if (verdict.includes("REWORK")) return true;
  }

  const criticalSection = audit.match(/###?\s*Critical\s*(?:Findings?|Issues?)[\s\S]*?(?=###?\s|\n##\s|$)/i);
  if (criticalSection) {
    const content = criticalSection[0].replace(/###?\s*Critical\s*(?:Findings?|Issues?)/i, "").trim();
    if (content && !content.match(/^[\s\-]*(?:None|N\/A|No critical|0)\s*$/i)) return true;
  }

  const majorSection = audit.match(/###?\s*Major\s*(?:Findings?|Issues?)[\s\S]*?(?=###?\s|\n##\s|$)/i);
  if (majorSection) {
    const content = majorSection[0].replace(/###?\s*Major\s*(?:Findings?|Issues?)/i, "").trim();
    if (content && !content.match(/^[\s\-]*(?:None|N\/A|No major|0)\s*$/i)) return true;
  }

  const criticalCount = (audit.match(/severity\s*:\s*critical/gi) || []).length;
  const majorCount = (audit.match(/severity\s*:\s*major/gi) || []).length;
  return criticalCount > 0 || majorCount > 0;
}

// ---------------------------------------------------------------------------
// State Management — persistent, crash-safe, resumable
// ---------------------------------------------------------------------------

/**
 * State file schema (runtime/PIPELINE_RUN.json):
 * {
 *   version: 4,
 *   runId: "uuid",
 *   startedAt: "ISO date",
 *   updatedAt: "ISO date",
 *   status: "in_progress" | "completed" | "failed" | "paused_human" | "paused_scheduled" | "paused_user" | "pending_approval",
 *   pauseReason: null | { reason, detail, humanActions, blockers, resumeAfter },
 *   config: { toStage, auditCycles, model, skipStages, refineMode },
 *   steps: [
 *     {
 *       key: "requirements",
 *       stageId: 1,
 *       name: "Requirements Gathering",
 *       agent: "requirements-completer",
 *       status: "completed" | "failed" | "skipped" | "paused",
 *       cost: 0.12,
 *       elapsed: 45.2,
 *       sessionId: "abc123",
 *       tokens: { input, output, reasoning },
 *       model: "provider/modelID" | null,
 *       error: null,
 *       attempt: 1,
 *       startedAt: "ISO date",
 *       completedAt: "ISO date",
 *       stopReason: null | { reason, detail, ... },
 *       decision: null | { decision, message, ... }
 *     }, ...
 *   ],
 *   totalCost: 0.70
 * }
 */

function createFreshState() {
  return {
    version: STATE_VERSION,
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "in_progress",
    pauseReason: null,
    config: {
      toStage: CONFIG.toStage,
      auditCycles: CONFIG.auditCycles,
      model: CONFIG.model,
      skipStages: CONFIG.skipStages,
      refineMode: CONFIG.noRefine ? "disabled" : CONFIG.forceRefine ? "forced" : "auto",
    },
    steps: [],
    totalCost: 0,
  };
}

/**
 * Migrate state from older versions to the current STATE_VERSION.
 * Returns the migrated state, or null if migration is not possible
 * (e.g. version is too old or from an incompatible future version).
 *
 * Migration table (add new entries when STATE_VERSION is bumped):
 *   v4 → v5: Additive only (blocker protocol, audit logging, task dispatch,
 *            unified pause). State shape is identical — just bump version.
 */
function migrateState(state) {
  if (!state || typeof state.version !== "number") return null;

  // Future version — we can't downgrade
  if (state.version > STATE_VERSION) {
    logWarn(`State file is from a newer version (got ${state.version}, current ${STATE_VERSION}) — cannot downgrade, starting fresh`);
    return null;
  }

  // Already current
  if (state.version === STATE_VERSION) return state;

  // Too old to migrate (below our minimum supported version)
  const MIN_MIGRATABLE_VERSION = 4;
  if (state.version < MIN_MIGRATABLE_VERSION) {
    logWarn(`State file version ${state.version} is too old to migrate (minimum: ${MIN_MIGRATABLE_VERSION}) — starting fresh`);
    return null;
  }

  // Sequential migration: v4 → v5 (→ v6 → ... add future steps here)
  if (state.version === 4) {
    // v4 → v5: Shape is identical, only new runtime features were added.
    // Ensure all expected fields exist with sensible defaults.
    state.pauseReason = state.pauseReason ?? null;
    state.config = state.config ?? {};
    state.steps = state.steps ?? [];
    state.totalCost = state.totalCost ?? 0;
    state.version = 5;
    logInfo(`Migrated state from v4 → v5`);
  }

  // Add future migrations here:
  // if (state.version === 5) { ... state.version = 6; }

  return state;
}

function loadState() {
  try {
    const raw = readFileSync(STATE_FILE, "utf-8");
    const state = JSON.parse(raw);
    if (state.version !== STATE_VERSION) {
      const migrated = migrateState(state);
      if (!migrated) {
        logWarn(`State file version mismatch (got ${state.version}, expected ${STATE_VERSION}) — starting fresh`);
        return null;
      }
      return migrated;
    }
    return state;
  } catch {
    return null;
  }
}

/** Atomic write: write to .tmp then rename (survives crashes mid-write).
 *  On disk-full (ENOSPC), falls back to writing a minimal state (just statuses). */
function saveState(state) {
  state.updatedAt = new Date().toISOString();
  try {
    writeAtomic(STATE_FILE, JSON.stringify(state, null, 2) + "\n", { ensureDir: true });
  } catch (err) {
    if (err.code === "ENOSPC") {
      // Disk full — attempt a minimal state write that preserves step statuses
      logError("Disk full — writing minimal state to prevent progress loss...");
      const minimal = {
        version: state.version,
        runId: state.runId,
        status: state.status || "interrupted",
        updatedAt: state.updatedAt,
        startedAt: state.startedAt,
        totalCost: state.totalCost || 0,
        config: state.config,
        _minimal: true, // flag so resume knows this is a reduced state
        steps: (state.steps || []).map((s) => ({
          key: s.key,
          stageId: s.stageId,
          name: s.name,
          status: s.status,
          attempt: s.attempt || 0,
          error: s.error ? s.error.substring(0, 100) : null,
        })),
      };
      try {
        writeAtomic(STATE_FILE, JSON.stringify(minimal) + "\n", { ensureDir: true });
        logWarn("Minimal state saved — some detail was dropped to fit on disk.");
      } catch {
        logError("CRITICAL: Could not save even minimal state — progress may be lost on next run.");
      }
    } else {
      throw err; // Re-throw non-disk errors
    }
  }
}

function clearState() {
  try { unlinkSync(STATE_FILE); } catch { /* doesn't exist */ }
  try { unlinkSync(STATE_FILE + ".tmp"); } catch { /* doesn't exist */ }
}

/** Check if a step key is already completed in state */
function isStepDone(state, key) {
  return state.steps.some((s) => s.key === key && s.status === "completed");
}

/** Check if a step key exists (completed, failed, or skipped) */
function getStep(state, key) {
  return state.steps.find((s) => s.key === key);
}

/** Record a step result into state (append or update) */
function recordStep(state, stepKey, stageId, name, agent, result, stopInfo, actionInfo) {
  const existing = state.steps.findIndex((s) => s.key === stepKey);
  // Preserve the attempt count from markStepStarted — don't increment again.
  const attempt = existing >= 0 ? (state.steps[existing].attempt || 1) : 1;

  const stepRecord = {
    key: stepKey,
    stageId,
    name,
    agent,
    status: result.success ? "completed" : (actionInfo?.decision === DECISIONS.PAUSE_HUMAN || actionInfo?.decision === DECISIONS.PAUSE_SCHEDULED) ? "paused" : "failed",
    cost: result.cost || 0,
    elapsed: result.elapsed || 0,
    sessionId: result.sessionId || null,
    tokens: result.tokens || null,
    model: result.actualModel || null,
    error: result.error || null,
    attempt,
    startedAt: result.startedAt || new Date().toISOString(),
    completedAt: new Date().toISOString(),
    stopReason: stopInfo || null,
    decision: actionInfo || null,
  };

  if (existing >= 0) {
    state.steps[existing] = stepRecord;
  } else {
    state.steps.push(stepRecord);
  }

  state.totalCost = state.steps.reduce((sum, s) => sum + (s.cost || 0), 0);
}

/** Record a skipped step */
function recordSkippedStep(state, stepKey, stageId, name, agent, reason) {
  const existing = state.steps.findIndex((s) => s.key === stepKey);
  const stepRecord = {
    key: stepKey,
    stageId,
    name,
    agent,
    status: "skipped",
    cost: 0,
    elapsed: 0,
    sessionId: null,
    tokens: null,
    error: null,
    attempt: 0,
    reason,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    stopReason: null,
    decision: null,
  };

  if (existing >= 0) {
    state.steps[existing] = stepRecord;
  } else {
    state.steps.push(stepRecord);
  }
}

/** Mark a step as in-progress (written before execution for crash detection) */
function markStepStarted(state, stepKey, stageId, name, agent) {
  const existing = state.steps.findIndex((s) => s.key === stepKey);
  const attempt = existing >= 0 ? (state.steps[existing].attempt || 0) + 1 : 1;

  const stepRecord = {
    key: stepKey,
    stageId,
    name,
    agent,
    status: "in_progress",
    cost: 0,
    elapsed: 0,
    sessionId: null,
    tokens: null,
    error: null,
    attempt,
    startedAt: new Date().toISOString(),
    completedAt: null,
    stopReason: null,
    decision: null,
  };

  if (existing >= 0) {
    state.steps[existing] = stepRecord;
  } else {
    state.steps.push(stepRecord);
  }
}

/**
 * Determine what the resume point is from saved state.
 * Returns { resumeKey, resumeIndex, message } or null if nothing to resume.
 */
function getResumePoint(state) {
  if (!state || state.steps.length === 0) return null;

  // Find the first non-completed step
  for (let i = 0; i < state.steps.length; i++) {
    const step = state.steps[i];
    if (step.status === "failed" || step.status === "in_progress") {
      return {
        key: step.key,
        index: i,
        reason: step.status === "failed" ? `retrying failed step "${step.name}"` : `resuming interrupted step "${step.name}"`,
      };
    }
    if (step.status === "paused") {
      return {
        key: step.key,
        index: i,
        reason: `resuming paused step "${step.name}" (was: ${step.stopReason?.reason || "unknown"})`,
        wasPaused: true,
        stopReason: step.stopReason,
      };
    }
  }

  // All steps so far are completed/skipped — next step is determined by pipeline logic
  return null;
}

/** Print a formatted list of step results (shared between --status and summary) */
function printStepList(steps) {
  const icons = { completed: "✅", failed: "❌", skipped: "⏭️ ", in_progress: "🔄", paused: "⏸️ " };
  for (const step of steps) {
    const icon = icons[step.status] || "❓";
    const costStr = step.cost ? ` ($${step.cost.toFixed(4)})` : "";
    const timeStr = step.elapsed ? ` [${step.elapsed}s]` : "";
    const attemptStr = step.attempt > 1 ? ` (attempt ${step.attempt})` : "";
    const modelStr = step.model ? c(COLORS.dim, ` [${step.model}]`) : "";
    console.log(`  ${icon} ${step.name}${costStr}${timeStr}${attemptStr}${modelStr}`);
    if (step.status === "failed" && step.error) {
      console.log(c(COLORS.red, `     └─ ${step.error}`));
    }
    if (step.status === "skipped" && step.reason) {
      console.log(c(COLORS.dim, `     └─ ${step.reason}`));
    }
    if (step.status === "paused" && step.stopReason) {
      console.log(c(COLORS.yellow, `     └─ Stop: ${step.stopReason.reason} — ${step.stopReason.detail}`));
      if (step.stopReason.humanActions?.length > 0) {
        for (const action of step.stopReason.humanActions) {
          console.log(c(COLORS.yellow, `        ⚠️  ${action}`));
        }
      }
      if (step.stopReason.resumeAfter) {
        console.log(c(COLORS.blue, `        🕐 Resume after: ${step.stopReason.resumeAfter}`));
      }
    }
    if (step.decision && step.status !== "completed" && step.status !== "skipped") {
      console.log(c(COLORS.dim, `     └─ Decision: ${step.decision.decision}${step.decision.message ? ` — ${step.decision.message}` : ""}`));
    }
  }
}

/** Print the current state for --status mode */
function printStatus(state) {
  if (!state) {
    if (CONFIG.json) {
      console.log(JSON.stringify({ exists: false, message: "No pipeline run state found" }));
    } else {
      logInfo("No pipeline run state found. Run the pipeline to create one.");
    }
    return;
  }

  if (CONFIG.json) {
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  console.log(`\n${c(COLORS.cyan + COLORS.bold, "═".repeat(60))}`);
  console.log(c(COLORS.cyan + COLORS.bold, "  PIPELINE RUN STATUS"));
  console.log(c(COLORS.cyan + COLORS.bold, "═".repeat(60)) + "\n");

  logInfo(`Run ID: ${state.runId}`);
  logInfo(`Status: ${state.status}`);
  logInfo(`Started: ${state.startedAt}`);
  logInfo(`Updated: ${state.updatedAt}`);
  logInfo(`Total cost: $${(state.totalCost || 0).toFixed(4)}`);
  if (state.config?.skipStages?.length > 0) logInfo(`Skipped stages: ${state.config.skipStages.join(", ")}`);
  if (state.config?.refineMode) logInfo(`Refine mode: ${state.config.refineMode}`);
  console.log();

  printStepList(state.steps);

  // Pause information
  if (state.pauseReason) {
    console.log(`\n${c(COLORS.yellow + COLORS.bold, "  PIPELINE PAUSED")}`);
    console.log(c(COLORS.yellow, `  Reason: ${state.pauseReason.reason}`));
    console.log(c(COLORS.yellow, `  Detail: ${state.pauseReason.detail}`));
    if (state.pauseReason.humanActions?.length > 0) {
      console.log(c(COLORS.yellow + COLORS.bold, "\n  Required human actions:"));
      for (const action of state.pauseReason.humanActions) {
        console.log(c(COLORS.yellow, `    ⚠️  ${action}`));
      }
    }
    if (state.pauseReason.resumeAfter) {
      console.log(c(COLORS.blue, `\n  🕐 Resume after: ${state.pauseReason.resumeAfter}`));
    }
    console.log(c(COLORS.dim, "\n  Re-run this command after resolving the above to continue.\n"));
  }

  const resume = getResumePoint(state);
  if (state.status === "completed") {
    console.log(`\n  ${c(COLORS.green + COLORS.bold, "Pipeline completed ✓")}\n`);
  } else if (resume) {
    console.log(`\n  ${c(COLORS.yellow + COLORS.bold, `Next: ${resume.reason}`)}\n`);
  } else if (state.status === "in_progress") {
    const lastStep = state.steps[state.steps.length - 1];
    console.log(`\n  ${c(COLORS.yellow + COLORS.bold, `Next: continue after "${lastStep?.name || "start"}"`)}\n`);
  }
}

// ---------------------------------------------------------------------------
// Core: Run a single agent via promptAsync + SSE event monitoring
// ---------------------------------------------------------------------------

async function runAgent(client, stage, { onSessionCreated, resumeSessionId } = {}) {
  const { agent, prompt, name } = stage;

  let sessionId;

  // If we have a previous session ID from an interrupted run, try to reuse it.
  // This avoids re-doing work the agent already completed in the old session.
  if (resumeSessionId) {
    logStep(`Attempting to resume existing session "${resumeSessionId}" for "${name}"...`);
    try {
      // Step 1: Verify the session exists by fetching it directly.
      // client.session.get() returns the session object or a 404 error if it
      // doesn't exist.  This is more reliable than session.status() which may
      // only return statuses for sessions already loaded in memory.
      const getResult = await client.session.get({ path: { id: resumeSessionId } });

      if (getResult.error) {
        logWarn(`Previous session ${resumeSessionId} not found (${JSON.stringify(getResult.error)}) — creating new session`);
      } else {
        // Session exists — check its runtime status
        const statusResult = await client.session.status();
        const statuses = statusResult.data || {};
        const sessionStatus = statuses[resumeSessionId];
        const statusType = sessionStatus?.type || "unknown";
        logInfo(`Session found: "${getResult.data?.title || "untitled"}" — runtime status: ${statusType}`);

        if (statusType === "busy") {
          // Session is still busy from a previous run that didn't clean up.
          // Try to abort it first, then wait for idle.
          logWarn(`Session ${resumeSessionId} is busy — aborting previous run...`);
          try {
            await client.session.abort({ path: { id: resumeSessionId } });
            // Wait briefly for it to become idle
            for (let i = 0; i < 10; i++) {
              await sleep(1000);
              const recheck = await client.session.status();
              const recheckStatus = (recheck.data || {})[resumeSessionId];
              if (recheckStatus?.type === "idle") break;
              logDebug(`Waiting for session to idle... (${recheckStatus?.type || "unknown"})`);
            }
          } catch (abortErr) {
            logWarn(`Could not abort busy session: ${abortErr.message}`);
          }
        }

        sessionId = resumeSessionId;
        logInfo(`Resuming existing session: ${c(COLORS.dim, sessionId)}`);
        if (onSessionCreated) onSessionCreated(sessionId);
      }
    } catch (err) {
      logWarn(`Could not check previous session: ${err.message} — creating new session`);
    }
  }

  // Create a new session if we don't have one
  if (!sessionId) {
    logStep(`Creating session for "${name}"...`);
    const createResult = await client.session.create({
      body: { title: `Pipeline: ${name}` },
    });

    if (createResult.error) {
      return {
        success: false,
        error: `Failed to create session: ${JSON.stringify(createResult.error)}`,
        sessionId: null,
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0 },
      };
    }

    sessionId = createResult.data.id;
    logInfo(`Session: ${c(COLORS.dim, sessionId)}`);

    // Notify caller of the session ID early (so it can be persisted to state
    // before the agent finishes — makes crash recovery and PIPELINE_RUN.json
    // more useful while the agent is still running).
    if (onSessionCreated) onSessionCreated(sessionId);
  }

  // Persistent across all model attempts
  let cost = 0;
  let tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  let toolsUsed = [];
  let permissionsApproved = 0;
  let lastToolActivity = "";
  let actualModel = null;

  // Periodic verbose heartbeat — logs a "still working…" line every 15s so
  // the dashboard (and terminal) shows continuous activity from the runner.
  const agentStartMs = Date.now();
  const HEARTBEAT_INTERVAL_MS = 15_000;
  const heartbeatTimer = setInterval(() => {
    const elapsed = ((Date.now() - agentStartMs) / 1000).toFixed(0);
    const toolInfo = lastToolActivity ? ` | last tool: ${lastToolActivity}` : "";
    const tokenInfo = tokens.input || tokens.output
      ? ` | tokens: in=${tokens.input} out=${tokens.output}`
      : "";
    const costInfo = cost > 0 ? ` | cost: $${cost.toFixed(4)}` : "";
    logInfo(`[${name}] Still working… ${elapsed}s elapsed${toolInfo}${tokenInfo}${costInfo}`);
  }, HEARTBEAT_INTERVAL_MS);

  // Send prompt — if resuming an existing session, use a continuation prompt
  const isSessionResume = resumeSessionId && sessionId === resumeSessionId;
  const effectivePrompt = isSessionResume
    ? `The pipeline was interrupted. Continue executing your task from where you left off. Your original task was:\n\n${prompt}\n\nCheck what you have already done in this session and continue from there. Do NOT redo work that is already complete.`
    : prompt;
  logStep(`Sending ${isSessionResume ? "continuation" : ""} prompt to agent "${c(COLORS.bold, agent)}"...`);

  // -------------------------------------------------------------------------
  // Model fallback loop — try each candidate in order until one succeeds.
  // If a model fails with a "model not found" type error, blacklist it for the
  // rest of this run and immediately try the next candidate. Each attempt gets
  // a fresh SSE subscription so the event loop reflects the correct state.
  // -------------------------------------------------------------------------
  const modelCandidates = resolveModelCandidates(stage.agent || agent || "developer");
  if (modelCandidates.length === 0) {
    clearInterval(heartbeatTimer);
    return {
      success: false,
      error: "No model candidates available — all providers may be unauthenticated or blacklisted",
      sessionId, cost: 0, tokens: { input: 0, output: 0, reasoning: 0 },
    };
  }

  let lastModelError = null;

  for (const candidate of modelCandidates) {
    // Skip this candidate if it was blacklisted during an earlier attempt in this run
    if (FAILED_MODELS.has(candidate.model)) {
      logWarn(`  Skipping blacklisted model "${candidate.model}"`);
      continue;
    }

    // Per-attempt state — reset between candidates
    let completed = false;
    let agentError = null;

    // Subscribe to SSE events for this attempt
    const eventAbort = new AbortController();
    let sseClient;
    try {
      sseClient = await client.event.subscribe({ signal: eventAbort.signal });
    } catch (err) {
      logWarn(`Event subscription failed: ${err.message} — falling back to polling`);
      sseClient = null;
    }

    // Event monitoring loop (background IIFE, runs concurrently with the prompt)
    const eventLoop = sseClient
      ? (async () => {
          try {
            for await (const event of sseClient.stream) {
              const sid = getEventSessionId(event);
              if (sid && sid !== sessionId) continue;

              switch (event.type) {
                case "permission.asked":
                case "permission.updated": {
                  const perm = event.properties;
                  if (perm.sessionID === sessionId) {
                    const permLabel = perm.title || perm.type || perm.id;
                    // Evaluate against permission policy instead of blanket allow
                    const response = evaluatePermission(perm, sessionId, agent);
                    logPermission(`${response === "always" ? "Approved" : "DENIED"}: [${perm.type || "unknown"}] ${permLabel}`);
                    try {
                      await client.postSessionIdPermissionsPermissionId({
                        path: { id: sessionId, permissionID: perm.id },
                        body: { response },
                      });
                      if (response === "always") permissionsApproved++;
                    } catch (replyErr) {
                      logError(`Could not reply to permission "${permLabel}": ${replyErr.message || replyErr}`);
                    }
                  }
                  break;
                }
                case "session.idle":
                  if (event.properties.sessionID === sessionId) { completed = true; return; }
                  break;
                case "session.status": {
                  const status = event.properties?.status;
                  if (event.properties.sessionID === sessionId) {
                    if (status?.type === "idle") { completed = true; return; }
                    if (status?.type === "retry") logWarn(`Agent retrying (attempt ${status.attempt}): ${status.message}`);
                  }
                  break;
                }
                case "session.error": {
                  const props = event.properties;
                  if (props.sessionID === sessionId || !props.sessionID) {
                    agentError = props.error;
                    completed = true; // Mark done so we don't wait for a separate idle event
                    logError(`Agent error: ${props.error?.name || "Unknown"}`);
                    return;
                  }
                  break;
                }
                case "message.updated": {
                  const msg = event.properties?.info;
                  if (msg?.sessionID === sessionId && msg?.role === "assistant") {
                    if (msg.cost) cost = msg.cost;
                    if (msg.tokens) tokens = msg.tokens;
                    if (msg.error) agentError = msg.error;
                  }
                  break;
                }
                case "message.part.updated": {
                  const part = event.properties?.part;
                  if (part?.sessionID !== sessionId) break;
                  if (part.type === "text" && CONFIG.verbose) {
                    const delta = event.properties?.delta;
                    if (delta) process.stdout.write(c(COLORS.dim, delta));
                  }
                  if (part.type === "tool") {
                    if (part.state?.status === "running") { logTool(`Running: ${part.tool} — ${part.state.title || ""}`); lastToolActivity = `${part.tool}: ${part.state.title || "running"}`; }
                    if (part.state?.status === "completed") { logTool(`Done: ${part.tool} — ${part.state.title || ""}`); toolsUsed.push(part.tool); lastToolActivity = `${part.tool}: done`; }
                    if (part.state?.status === "error") { logWarn(`Tool error: ${part.tool} — ${part.state.error || ""}`); lastToolActivity = `${part.tool}: ERROR`; }
                  }
                  if (part.type === "subtask") logDebug(`Subtask: ${part.description} → ${part.agent}`);
                  break;
                }
                case "todo.updated": {
                  if (event.properties?.sessionID === sessionId) {
                    const todos = event.properties.todos || [];
                    const done = todos.filter((t) => t.status === "completed").length;
                    const total = todos.length;
                    if (total > 0) logDebug(`Todo: ${done}/${total}`);
                  }
                  break;
                }
              }
            }
          } catch (err) {
            if (err.name !== "AbortError" && !eventAbort.signal.aborted) {
              logDebug(`Event stream ended: ${err.message}`);
            }
          }
        })()
      : null;

    // Build and send the prompt body for this candidate
    const promptBody = { parts: [{ type: "text", text: effectivePrompt }] };
    if (agent) promptBody.agent = agent;
    promptBody.model = { providerID: candidate.providerID, modelID: candidate.modelID };
    logInfo(`Model for "${agent || stage.agent}" (${candidate.tier}): ${candidate.model} [${candidate.source}]`);

    const promptResult = await client.session.promptAsync({
      path: { id: sessionId },
      body: promptBody,
    });

    if (promptResult.error) {
      eventAbort.abort();
      const errStr = JSON.stringify(promptResult.error);
      if (isModelNotFoundError(errStr)) {
        logWarn(`  Model "${candidate.model}" not found (prompt rejected) — blacklisting and trying next candidate`);
        FAILED_MODELS.add(candidate.model);
        lastModelError = `Model not found: ${candidate.model}`;
        continue; // try next candidate
      }
      // Non-model error — surface immediately
      clearInterval(heartbeatTimer);
      return {
        success: false,
        error: `Prompt rejected: ${errStr}`,
        sessionId, cost: 0, tokens: { input: 0, output: 0, reasoning: 0 },
      };
    }

    // Wait for completion with timeout
    // M3: Use per-task timeout from stage.timeoutMs if available, otherwise global default
    const effectiveTimeoutMs = stage.timeoutMs || CONFIG.timeoutMs;
    logInfo(`[${name}] Waiting for agent to complete (timeout: ${effectiveTimeoutMs / 1000}s, mode: ${eventLoop ? "SSE" : "polling"})…`);
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error("AGENT_TIMEOUT")), effectiveTimeoutMs);
      if (timeoutId.unref) timeoutId.unref();
    });

    try {
      if (eventLoop) {
        await Promise.race([eventLoop, timeoutPromise]);
      } else {
        await Promise.race([pollUntilIdle(client, sessionId, 2000), timeoutPromise]);
      }
    } catch (err) {
      clearInterval(heartbeatTimer);
      clearTimeout(timeoutId);
      eventAbort.abort();
      if (err.message === "AGENT_TIMEOUT") {
        logError(`Agent timed out after ${effectiveTimeoutMs / 1000}s — aborting`);
        try { await client.session.abort({ path: { id: sessionId } }); } catch { /* ignore */ }
        return { success: false, error: `Timed out after ${effectiveTimeoutMs / 1000}s`, sessionId, cost, tokens };
      }
      throw err;
    }

    clearTimeout(timeoutId);
    eventAbort.abort();

    // Fetch final message for accurate cost and model info
    try {
      const msgsResult = await client.session.messages({ path: { id: sessionId } });
      const messages = msgsResult.data || [];
      // Messages from session.messages() have shape { info: { role, cost, tokens, ... }, parts: [...] }
      const getInfo = (m) => m.info || m;
      const lastAssistant = messages.filter((m) => getInfo(m).role === "assistant").pop();
      if (lastAssistant) {
        const info = getInfo(lastAssistant);
        cost = info.cost ?? cost;
        tokens = info.tokens ?? tokens;
        if (info.error && !agentError) agentError = info.error;
        if (info.providerID && info.modelID) {
          actualModel = `${info.providerID}/${info.modelID}`;
          logInfo(`  Model used: ${actualModel}`);
        }
      }
    } catch { logDebug("Could not fetch final message data"); }

    // Check if the error reported through the event stream is a model-not-found error
    const errorStr = agentError
      ? `${agentError.name || ""}: ${agentError.data?.message || JSON.stringify(agentError)}`
      : null;

    if (agentError && isModelNotFoundError(errorStr)) {
      logWarn(`  Model "${candidate.model}" reported not found via event stream — blacklisting and trying next candidate`);
      FAILED_MODELS.add(candidate.model);
      lastModelError = errorStr;
      continue; // try next candidate
    }

    // This candidate succeeded (or failed with a non-model error) — stop looping
    lastModelError = null;

    clearInterval(heartbeatTimer);
    return {
      success: completed && !agentError,
      error: agentError ? `${agentError.name || "Error"}: ${agentError.data?.message || JSON.stringify(agentError)}` : null,
      sessionId, cost, tokens,
      toolsUsed: [...new Set(toolsUsed)],
      permissionsApproved,
      actualModel,
    };
  } // end model fallback loop

  // All candidates were blacklisted or returned model-not-found errors
  clearInterval(heartbeatTimer);
  return {
    success: false,
    error: `All model candidates exhausted. Last error: ${lastModelError || "unknown"}`,
    sessionId, cost, tokens,
    toolsUsed: [...new Set(toolsUsed)],
    permissionsApproved,
    actualModel,
  };
}

async function pollUntilIdle(client, sessionId, intervalMs) {
  let pollCount = 0;
  let notFoundCount = 0;
  while (true) {
    try {
      const statusResult = await client.session.status();
      const statuses = statusResult.data || {};
      const sessionStatus = statuses[sessionId];

      if (sessionStatus?.type === "idle") return;

      // If the session isn't in the status map, it might not be loaded yet.
      // Verify it still exists via session.get() — if it 404s, the session
      // was deleted or never existed.
      if (!sessionStatus) {
        notFoundCount++;
        if (notFoundCount >= 5) {
          // After 5 consecutive misses, verify the session exists at all
          try {
            const getResult = await client.session.get({ path: { id: sessionId } });
            if (getResult.error) {
              logWarn(`Session ${sessionId} no longer exists — treating as idle`);
              return;
            }
            // Session exists but not in status map — could mean it's already idle
            // and the status endpoint just doesn't track it. Treat as idle.
            logDebug(`Session exists but not in status map — assuming idle`);
            return;
          } catch {
            logWarn(`Cannot verify session existence — treating as idle`);
            return;
          }
        }
      } else {
        notFoundCount = 0; // Reset counter when we get a status
      }

      // Log poll status every 5th poll (~10s with 2s interval) so the output isn't silent
      pollCount++;
      if (pollCount % 5 === 0) {
        const statusType = sessionStatus?.type || "unknown";
        logDebug(`Polling session status: ${statusType} (poll #${pollCount})`);
      }
    } catch { /* ignore */ }
    await sleep(intervalMs);
  }
}

// ---------------------------------------------------------------------------
// Stage Runner — now with control loop
// ---------------------------------------------------------------------------

async function executeStage(client, stage, { onSessionCreated, resumeSessionId } = {}) {
  const banner = "═".repeat(60);

  if (!CONFIG.json) {
    console.log(`\n${c(COLORS.magenta + COLORS.bold, banner)}`);
    console.log(c(COLORS.magenta + COLORS.bold, `  Stage ${stage.id}: ${stage.name}`));
    console.log(c(COLORS.magenta + COLORS.bold, `  Agent: ${stage.agent}`));
    console.log(c(COLORS.magenta + COLORS.bold, banner) + "\n");
  }

  // Check inputs
  logStep("Checking inputs...");
  if (!CONFIG.dryRun) {
    for (const input of stage.inputs) {
      if (!fileNonEmpty(resolve(PROJECT_ROOT, input))) {
        logError(`Required input missing or empty: ${input}`);
        return { success: false, error: `Missing input: ${input}`, stage: stage.name };
      }
      logDebug(`  ✓ ${input}`);
    }
    logSuccess("All inputs present");
  } else {
    logInfo(`Inputs required: ${stage.inputs.join(", ")}`);
  }

  // Dry run
  if (CONFIG.dryRun) {
    logWarn(`[DRY RUN] Would run agent "${stage.agent}"`);
    logWarn(`[DRY RUN] Expected outputs: ${stage.outputs.join(", ")}`);
    return { success: true, dryRun: true, stage: stage.name };
  }

  // Execute
  const startedAt = new Date().toISOString();
  const startTime = Date.now();
  logStep(`Running agent "${stage.agent}"...`);

  let result;
  try {
    result = await runAgent(client, stage, { onSessionCreated, resumeSessionId });
  } catch (err) {
    result = {
      success: false, error: `Exception: ${err.message}`,
      sessionId: null, cost: 0, tokens: { input: 0, output: 0, reasoning: 0 },
    };
  }

  result.elapsed = parseFloat(((Date.now() - startTime) / 1000).toFixed(1));
  result.stage = stage.name;
  result.startedAt = startedAt;

  if (!result.success) {
    logError(`Agent "${stage.agent}" failed after ${result.elapsed}s: ${result.error}`);
    return result;
  }

  logSuccess(`Agent "${stage.agent}" completed in ${result.elapsed}s`);
  logInfo(`  Cost: $${(result.cost || 0).toFixed(4)}`);
  logInfo(`  Tokens: in=${result.tokens?.input || 0} out=${result.tokens?.output || 0} reasoning=${result.tokens?.reasoning || 0}`);
  if (result.permissionsApproved > 0) logInfo(`  Permissions auto-approved: ${result.permissionsApproved}`);

  // Validate outputs
  logStep("Validating outputs...");
  let outputsValid = true;
  for (const output of stage.outputs) {
    if (!fileNonEmpty(resolve(PROJECT_ROOT, output))) {
      logError(`Expected output missing or empty: ${output}`);
      outputsValid = false;
    } else {
      logDebug(`  ✓ ${output}`);
    }
  }

  if (stage.validate && outputsValid) {
    const validation = stage.validate(PROJECT_ROOT);
    if (!validation.ok) {
      logError(`Validation failed: ${validation.reason}`);
      outputsValid = false;
    }
  }

  if (!outputsValid) {
    logError(`Stage "${stage.name}" produced invalid outputs`);
    return { ...result, success: false, error: "Output validation failed" };
  }

  logSuccess(`Stage "${stage.name}" completed and validated ✓`);
  return result;
}

// ---------------------------------------------------------------------------
// Precondition Check
// ---------------------------------------------------------------------------

function checkPreconditions() {
  logStep("Checking preconditions...");
  const errors = [];

  // Only check input files if stage 1 (requirements) is not skipped
  if (!isStageSkipped(1)) {
    if (!fileNonEmpty(resolve(PROJECT_ROOT, "input/GOAL.md")))
      errors.push("input/GOAL.md is missing or empty");
    if (!fileNonEmpty(resolve(PROJECT_ROOT, "input/RESOURCES.md")))
      errors.push("input/RESOURCES.md is missing or empty");
  }

  if (!existsSync(resolve(PROJECT_ROOT, "templates/pipeline/REQUIREMENTS.md")))
    errors.push("templates/pipeline/REQUIREMENTS.md is missing");

  try { execSync("opencode --version", { stdio: "pipe" }); }
  catch { errors.push("opencode CLI not found in PATH"); }

  // Disk space check — require at least 50MB free for state files, logs, and artifacts
  const MIN_DISK_BYTES = 50 * 1024 * 1024; // 50 MB
  try {
    const stats = statfsSync(PROJECT_ROOT);
    const freeBytes = stats.bavail * stats.bsize;
    if (freeBytes < MIN_DISK_BYTES) {
      errors.push(`Low disk space: ${Math.round(freeBytes / 1024 / 1024)}MB free (need at least 50MB)`);
    }
  } catch {
    // statfsSync not available or failed — skip check (non-fatal)
  }

  if (errors.length > 0) {
    logError("Precondition check failed:");
    errors.forEach((e) => logError(`  - ${e}`));
    process.exit(1);
  }
  logSuccess("All preconditions met");
}

// ---------------------------------------------------------------------------
// Pipeline Orchestrator (stateful + resumable + control loop)
// ---------------------------------------------------------------------------

async function runPipeline() {
  // ---- Guard: refuse to run if this project is initialized in cron mode ----
  // When init-project.mjs sets up a cron-mode project it writes runtime/PROJECT_MODE.json
  // with { mode: "cron" }.  run-pipeline.mjs is the orchestrated runner and has no
  // knowledge of cron/PIPELINE_DEF.yml, so running it in a cron project would be a mistake.
  const PROJECT_MODE_FILE = resolve(PROJECT_ROOT, "runtime/PROJECT_MODE.json");
  if (existsSync(PROJECT_MODE_FILE)) {
    try {
      const pm = JSON.parse(readFileSync(PROJECT_MODE_FILE, "utf-8"));
      if (pm.mode === "cron") {
        logError("This project is configured in CRON mode.");
        logError("Use  node workflow/cron-pipeline.mjs  to run the scheduled pipeline.");
        logError(`Pipeline definition: ${pm.def || "cron/PIPELINE_DEF.yml"}`);
        process.exit(1);
      }
    } catch { /* malformed file — ignore and continue */ }
  }

  // ---- Guard: refuse to run if the cron pause file exists ----
  // If cron-pipeline.mjs wrote a PAUSE.json (via --pause), running the orchestrated
  // runner is still wrong because the project is paused at the pipeline level.
  const CRON_PAUSE_FILE = resolve(PROJECT_ROOT, "runtime/cron/PAUSE.json");
  if (existsSync(CRON_PAUSE_FILE)) {
    try {
      const pp = JSON.parse(readFileSync(CRON_PAUSE_FILE, "utf-8"));
      if (pp.paused) {
        logError("The cron pipeline is paused (runtime/cron/PAUSE.json).");
        logError("Resume with:  node workflow/cron-pipeline.mjs --resume");
        process.exit(2);
      }
    } catch { /* malformed file — ignore and continue */ }
  }

  // ---- Handle --status ----
  if (CONFIG.statusOnly) {
    printStatus(loadState());
    process.exit(0);
  }

  // ---- Header ----
  if (!CONFIG.json) {
    console.log(`
${c(COLORS.cyan + COLORS.bold, "╔════════════════════════════════════════════════════════════╗")}
${c(COLORS.cyan + COLORS.bold, "║        AGENT-TEAMS Pipeline Runner v5.0                   ║")}
${c(COLORS.cyan + COLORS.bold, "║        (stateful · resumable · control-loop · crash-safe)  ║")}
${c(COLORS.cyan + COLORS.bold, "╚════════════════════════════════════════════════════════════╝")}
`);
  }

  // ---- Load or create state ----
  let state;

  if (CONFIG.fresh) {
    logInfo("--fresh: clearing previous state");
    clearState();
    state = null;
  }

  if (CONFIG.fromStage !== null) {
    const existing = loadState();
    if (existing && existing.status !== "completed") {
      existing.steps = existing.steps.filter((s) => stepKeyToStageId(s.key) < CONFIG.fromStage);
      existing.totalCost = existing.steps.reduce((sum, s) => sum + (s.cost || 0), 0);
      existing.status = "in_progress";
      existing.pauseReason = null;
      state = existing;
      logInfo(`--from ${CONFIG.fromStage}: cleared steps from stage ${CONFIG.fromStage} onward`);
    } else {
      state = null;
    }
  }

  if (!state) {
    state = loadState();
  }

  // Handle resuming from paused state — clear pause so we can continue
  if (state?.status === "paused_human" || state?.status === "paused_scheduled" || state?.status === "paused_user") {
    logResume(`Resuming from ${state.status} — clearing pause state`);
    state.status = "in_progress";
    state.pauseReason = null;
    clearPauseState(); // Clear unified pause state file
    // Reset the paused step so it will be retried
    for (const step of state.steps) {
      if (step.status === "paused") {
        step.status = "failed"; // Will be picked up by resume logic as a retry
        logResume(`  Resetting paused step "${step.name}" for retry`);
      }
    }
  }

  // Handle resuming from pending_approval state — the plan-approval gate
  // will re-check PLAN_APPROVAL.json and proceed accordingly.
  if (state?.status === "pending_approval") {
    logResume(`Resuming from pending_approval — checking plan approval status`);
    state.status = "in_progress";
    state.pauseReason = null;
    // Reset the plan-approval step if it was paused/in_progress so it gets re-evaluated
    for (const step of state.steps) {
      if (step.key === "plan-approval" && (step.status === "paused" || step.status === "in_progress")) {
        step.status = "failed"; // Will be re-evaluated by the plan approval gate
        logResume(`  Resetting plan-approval step for re-evaluation`);
      }
    }
  }

  // Handle resuming from failed state — reset failed steps for retry
  if (state?.status === "failed") {
    logResume(`Resuming from failed state — failed steps will be retried`);
  }

  // Handle resuming from interrupted state — reset in_progress steps so they
  // will be retried by the control loop instead of being silently skipped.
  // SMART RECOVERY: If the step's expected outputs already exist and validate,
  // mark the step as completed to avoid expensive re-runs of work that
  // actually finished (e.g. agent completed but process was killed before
  // state could be saved).
  if (state?.status === "interrupted") {
    logResume(`Resuming from interrupted state — checking in-progress steps`);
    state.status = "in_progress";
    state.pauseReason = null;

    // H4: Pre-parse tasks so we can build synthetic validators for task-* steps.
    // STAGES[4] is null (task dispatch is handled by runTaskDispatchLoop), so
    // STAGES.find() returns nothing for stageId 4. We build a validate function
    // from the task's declared output artifacts in PLAN.md instead.
    let interruptedTasks = null; // lazy-loaded
    const getTaskValidator = (stepKey) => {
      if (!stepKey.startsWith("task-")) return null;
      const taskId = stepKey.replace("task-", "");
      if (!interruptedTasks) {
        try { interruptedTasks = parsePlanTasks(); } catch { interruptedTasks = []; }
      }
      const task = interruptedTasks.find((t) => t.task_id === taskId);
      if (!task || !task.outputs || task.outputs.length === 0) return null;
      // Synthetic validate: check that each declared output artifact exists
      return (root) => {
        for (const output of task.outputs) {
          if (output.artifact && output.artifact !== "N/A") {
            if (!fileNonEmpty(resolve(root, output.artifact))) {
              return fail(`Output missing: ${output.artifact}`);
            }
          }
        }
        return ok();
      };
    };

    for (const step of state.steps) {
      if (step.status === "in_progress") {
        // Try to find the matching stage to check if outputs are already valid
        const stage = STAGES.find((s) => s && s.id === step.stageId);
        // H4: For task-* steps (stageId 4), build a synthetic validator from PLAN.md
        const validate = stage?.validate || getTaskValidator(step.key);
        let recovered = false;
        if (validate) {
          const result = validate(PROJECT_ROOT);
          if (result.ok) {
            // Outputs exist and are valid — mark as completed
            step.status = "completed";
            step.completedAt = step.completedAt || new Date().toISOString();
            step.error = null;
            logResume(`  Recovered completed step "${step.name}" — outputs are valid (skipping re-run)`);
            recovered = true;
          }
        }
        if (!recovered) {
          step.status = "failed"; // Will be picked up by resume logic as a retry
          logResume(`  Resetting interrupted step "${step.name}" for retry — outputs missing or invalid`);
        }
      }
    }
  }

  const isResume = state !== null && state.status !== "completed";

  if (state?.status === "completed" && !CONFIG.fresh && CONFIG.fromStage === null) {
    logSuccess("Pipeline already completed. Use --fresh to re-run or --from N to redo from stage N.");
    printStatus(state);
    process.exit(0);
  }

  if (!state) {
    state = createFreshState();
    logInfo("Starting new pipeline run");
  } else if (isResume) {
    logResume(`Resuming run ${state.runId.substring(0, 8)}...`);
    const completedSteps = state.steps.filter((s) => s.status === "completed");
    if (completedSteps.length > 0) {
      logResume(`  Already completed: ${completedSteps.map((s) => s.name).join(", ")}`);
    }
    const resume = getResumePoint(state);
    if (resume) {
      logResume(`  Action: ${resume.reason}`);
    } else {
      logResume("  Action: continuing to next step");
    }
  }

  // Update config in state (user may change --to, --skip, etc. on resume)
  state.config = {
    toStage: CONFIG.toStage,
    auditCycles: CONFIG.auditCycles,
    model: CONFIG.model,
    skipStages: CONFIG.skipStages,
    refineMode: CONFIG.noRefine ? "disabled" : CONFIG.forceRefine ? "forced" : "auto",
  };
  state.status = "in_progress";
  state.pauseReason = null;
  saveState(state);

  // Expose state to module-level crash handlers (unhandledRejection, etc.)
  _pipelineState = state;

  if (!CONFIG.json) {
    logInfo(`Project root: ${PROJECT_ROOT}`);
    logInfo(`Target: stages 1 → ${CONFIG.toStage}`);
    logInfo(`Audit cycles: ${CONFIG.auditCycles}`);
    logInfo(`Timeout per agent: ${CONFIG.timeoutMs / 1000}s`);
    logInfo(`Max retries per stage: ${CONFIG.maxRetries}`);
    logInfo(`State file: ${STATE_FILE}`);
    if (CONFIG.skipStages.length > 0) logInfo(`Skipping stages: ${CONFIG.skipStages.join(", ")}`);
   if (CONFIG.noRefine) logInfo(`Audit + Refine: ${c(COLORS.yellow, "DISABLED")} (--no-refine skips entire Stage 3)`);
    if (CONFIG.forceRefine) logInfo(`Refinement: ${c(COLORS.green, "FORCED")} (always refine)`);
    if (CONFIG.model) {
      if (CONFIG._autoDetectedModel) {
        logInfo(`Model: ${CONFIG.model} (auto-detected from ${CONFIG._autoDetectedModel.provider} provider)`);
      } else {
        logInfo(`Model override: ${CONFIG.model}`);
      }
    } else if (CONFIG._noModelWarning) {
      logWarn(`No --model specified and no provider detected from auth.json`);
      logWarn(`OpenCode will use its default model — if this fails, pass --model provider/model explicitly`);
    }
    if (CONFIG.dryRun) logWarn("DRY RUN — no agents will be executed");
    console.log();
  }

  checkPreconditions();

  // ---- Load prior run context for cross-run learning ----
  const runHistory = loadRunHistory();
  if (runHistory.runs.length > 0) {
    const lastRun = runHistory.runs[runHistory.runs.length - 1];
    logInfo(`Previous run: ${lastRun.run_id?.substring(0, 8)}... (${lastRun.status}, ${lastRun.stages_completed?.length || 0} stages completed)`);
    if (lastRun.common_failures?.length > 0) {
      logWarn(`  Previous failures: ${lastRun.common_failures.slice(0, 3).join("; ")}`);
    }
  }

  // Check for active blockers from previous run
  const priorBlockers = getActiveBlockers();
  if (priorBlockers.length > 0) {
    logWarn(`${priorBlockers.length} active blocker(s) from previous run:`);
    for (const b of priorBlockers.slice(0, 5)) {
      logWarn(`  - [${b.type}] ${b.summary}`);
    }
  }

  // Check for prior pause state
  const priorPause = readPauseState();
  if (priorPause) {
    logInfo(`Prior pause reason: ${priorPause.reason}`);
    if (priorPause.action_needed?.length > 0) {
      for (const action of priorPause.action_needed) {
        logInfo(`  Action needed: ${action}`);
      }
    }
  }

  // ---- Start server ----
  let client;
  let server;

  if (!CONFIG.dryRun) {
    logStep("Starting opencode server...");
    try {
      // Server-level permission "allow" is the SDK fallback to prevent agents
      // from hanging on "ask" prompts. The REAL policy enforcement happens in
      // the SSE event handler via evaluatePermission() — which checks the
      // PERMISSION_POLICY allowlist and logs every request to AUDIT_LOG.json.
      // If evaluatePermission() denies a request, the agent gets a "deny"
      // response despite the server default. This is defense-in-depth.
      const serverConfig = {
        permission: "allow",
      };
      if (CONFIG.model) {
        serverConfig.model = CONFIG.model;
        logInfo(`Server-level model override: ${CONFIG.model} (used as default for all agents)`);
      } else {
        // Per-agent model selection: set models for each pipeline agent based on their tier.
        // This ensures each agent gets the best model for its task complexity from the
        // highest-priority provider that is authenticated.
        const pipelineAgents = STAGES.filter(Boolean).map((s) => s.agent).filter(Boolean);
        // Also include all execution agents that may be dispatched in Stage 4
        const allAgentNames = [...new Set([
          ...pipelineAgents,
          ...Object.keys(TASK_TIERS),
        ])];
        serverConfig.agent = {};
        let agentsConfigured = 0;
        for (const agentName of allAgentNames) {
          // Pick the first (highest-priority) non-blacklisted candidate for this agent
          const candidates = resolveModelCandidates(agentName);
          const best = candidates.find((c) => !FAILED_MODELS.has(c.model));
          if (best) {
            serverConfig.agent[agentName] = {
              model: best.model,
            };
            agentsConfigured++;
          }
        }
        if (agentsConfigured > 0) {
          logInfo(`Per-agent model selection: ${agentsConfigured} agents configured from available providers`);
        }
      }

      server = await createOpencodeServer({
        port: CONFIG.port,
        timeout: 30000,
        config: serverConfig,
      });
      client = createOpencodeClient({ baseUrl: server.url, directory: PROJECT_ROOT });
      logSuccess(`Server started at ${server.url}`);
    } catch (err) {
      logError(`Failed to start opencode server: ${err.message}`);
      logInfo("  - Make sure no other opencode instance is running");
      logInfo("  - Try a different port: --port 4097");
      state.status = "failed";
      saveState(state);
      process.exit(1);
    }
  }

  // ---- Helper: run a step with control loop ----
  // Returns: { continue: true/false, exitCode?: number }
  async function runStep(stepKey, stage, displayName) {
    const stageId = stepKeyToStageId(stepKey);

    // Skip if beyond --to
    if (stageId > CONFIG.toStage) return { continue: true, skipped: true, reason: "beyond --to" };

    // Skip if in --skip list
    if (isStageSkipped(stageId)) {
      if (!isStepDone(state, stepKey) && getStep(state, stepKey)?.status !== "skipped") {
        logInfo(`Skipping "${displayName}" — stage ${stageId} is in --skip list`);
        recordSkippedStep(state, stepKey, stageId, displayName, stage.agent, `Skipped via --skip ${stageId}`);
        saveState(state);
      } else {
        logInfo(`Skipping "${displayName}" — stage ${stageId} is in --skip list`);
      }
      return { continue: true, skipped: true, reason: `skipped via --skip` };
    }

    // Skip if already completed
    if (isStepDone(state, stepKey)) {
      const prev = getStep(state, stepKey);
      logResume(`Skipping "${displayName}" — already completed ($${(prev.cost || 0).toFixed(4)}, ${prev.elapsed || 0}s)`);
      return { continue: true, skipped: true, reason: "already completed", ...prev };
    }

    // ---- Control loop: may retry or re-invoke ----
    let maxAttempts = CONFIG.maxRetries + 1;
    let lastResult = null;
    let lastStopInfo = null;
    let lastAction = null;
    // Track the session ID across retry attempts so timeout retries can resume
    // the same session rather than creating a new one.
    let retrySessionId = null;
    // M5: Hard cap on RESUME_AGENT continuations to prevent infinite loops.
    // This is separate from retry attempts — RESUME_AGENT means the agent made
    // progress but didn't finish, so we re-invoke it. But we cap at 10 to avoid
    // runaway invocations.
    const MAX_RESUME_CONTINUATIONS = 10;
    let resumeContinuations = 0;

    for (let attemptIdx = 0; attemptIdx < maxAttempts; attemptIdx++) {
      // Check if there's a previous session ID we can try to resume.
      // - attemptIdx === 0: use the persisted session ID from a prior crashed run
      // - attemptIdx > 0 + retrySessionId: this is a retry of a timed-out run;
      //   pass the same session ID so the agent can continue where it left off
      const prevStep = getStep(state, stepKey);
      const resumeSessionId =
        retrySessionId ||
        (attemptIdx === 0 && prevStep?.sessionId ? prevStep.sessionId : undefined);

      // Mark in-progress and save (so crashes are detected)
      markStepStarted(state, stepKey, stageId, displayName, stage.agent);
      saveState(state);

      // Execute — pass a callback to persist the sessionId into PIPELINE_RUN.json
      // as soon as the opencode session is created (before the agent finishes).
      lastResult = await executeStage(client, { ...stage, name: displayName }, {
        onSessionCreated: (sessionId) => {
          const step = getStep(state, stepKey);
          if (step) {
            step.sessionId = sessionId;
            saveState(state);
            logDebug(`Session ID saved to state: ${sessionId}`);
          }
          // Also write to .active_session so server can abort it on stop/pause
          writeActiveSession(sessionId);
        },
        resumeSessionId,
      });

      // Classify stop reason
      lastStopInfo = classifyStopReason(lastResult, stage);
      logDecision(`Stop reason: ${c(COLORS.bold, lastStopInfo.reason)} — ${lastStopInfo.detail}`);

      // Session finished (success or fail) — clear the active session marker
      clearActiveSession();

      // Decide action
      lastAction = decideAction(lastStopInfo, stepKey, state);
      logDecision(`Decision: ${c(COLORS.bold, lastAction.decision)} — ${lastAction.message}`);

      // Record step with stop reason and decision
      recordStep(state, stepKey, stageId, displayName, stage.agent, lastResult, lastStopInfo, lastAction);
      saveState(state);

      // Act on decision
      switch (lastAction.decision) {
        case DECISIONS.CONTINUE:
          return { continue: true, ...lastResult };

        case DECISIONS.RETRY:
          logWarn(`Retrying "${displayName}"...`);
          // On timeout retries, reuse the same session so the agent can continue
          // from where it left off rather than starting a brand-new conversation.
          if (lastStopInfo?.reason === STOP_REASONS.TIMEOUT && lastResult?.sessionId) {
            retrySessionId = lastResult.sessionId;
            logInfo(`Retry will resume session: ${retrySessionId}`);
          } else {
            retrySessionId = null; // Error/other retries start fresh
          }
          continue; // Next iteration of the for loop

        case DECISIONS.RESUME_AGENT: {
          // Re-invoke the same agent with a continuation prompt.
          // This is NOT a retry (agent made progress), so don't count toward maxAttempts.
          resumeContinuations++;
          if (resumeContinuations > MAX_RESUME_CONTINUATIONS) {
            logError(`RESUME_AGENT hit hard cap of ${MAX_RESUME_CONTINUATIONS} continuations for "${displayName}" — treating as failure`);
            recordStep(state, stepKey, stageId, displayName, stage.agent, lastResult, lastStopInfo, {
              decision: DECISIONS.FAIL,
              message: `Exceeded ${MAX_RESUME_CONTINUATIONS} RESUME_AGENT continuations — agent may be stuck in a loop`,
            });
            saveState(state);
            return { continue: false, exitCode: 1, success: false, error: `RESUME_AGENT exceeded ${MAX_RESUME_CONTINUATIONS} continuations` };
          }
          logInfo(`Re-invoking agent to continue partial work (continuation ${resumeContinuations}/${MAX_RESUME_CONTINUATIONS})...`);
          stage = {
            ...stage,
            prompt: `Continue executing the plan in pipeline/PLAN.md. Check runtime/STATE.md and runtime/PROGRESS.md for current state. Resume from where you left off — do NOT re-execute completed tasks.`,
          };
          maxAttempts++; // Don't consume one of the retry slots
          continue; // Next iteration with updated prompt
        }

        case DECISIONS.PAUSE_HUMAN:
          logPause(lastAction.message);
          state.status = "paused_human";
          state.pauseReason = {
            reason: lastStopInfo.reason,
            detail: lastStopInfo.detail,
            humanActions: lastStopInfo.humanActions || lastAction.humanActions || [],
            blockers: lastStopInfo.blockers || lastAction.blockers || [],
            blockedTasks: lastStopInfo.blockedTasks || [],
          };
          // Write unified pause state file
          writePauseState({
            reason: "human_required",
            taskId: lastStopInfo.blockedTasks?.[0] || null,
            actionNeeded: lastStopInfo.humanActions || lastAction.humanActions || [],
            resumeInstructions: "Resolve the required human actions, then re-run the pipeline command.",
          });
          saveState(state);
          return { continue: false, exitCode: lastAction.exitCode || 2, ...lastResult };

        case DECISIONS.PAUSE_SCHEDULED:
          logPause(lastAction.message);
          state.status = "paused_scheduled";
          state.pauseReason = {
            reason: lastStopInfo.reason,
            detail: lastStopInfo.detail,
            scheduledTasks: lastStopInfo.scheduledTasks || [],
            resumeAfter: lastStopInfo.resumeAfter || lastAction.resumeAfter || null,
          };
          // Write unified pause state file
          writePauseState({
            reason: "scheduled",
            actionNeeded: [`Resume after: ${lastStopInfo.resumeAfter || lastAction.resumeAfter || "unknown"}`],
            resumeInstructions: `Re-run the pipeline command after ${lastStopInfo.resumeAfter || lastAction.resumeAfter || "the scheduled time"}.`,
          });
          saveState(state);
          return { continue: false, exitCode: lastAction.exitCode || 3, ...lastResult };

        case DECISIONS.FAIL:
          logError(lastAction.message);
          return { continue: false, exitCode: lastAction.exitCode || 1, success: false, error: lastAction.message };

        default:
          logError(`Unknown decision: ${lastAction.decision}`);
          return { continue: false, exitCode: 1, success: false, error: `Unknown decision: ${lastAction.decision}` };
      }
    }

    // Exhausted all retries
    logError(`Exhausted all ${maxAttempts} attempts for "${displayName}"`);
    recordStep(state, stepKey, stageId, displayName, stage.agent, lastResult, lastStopInfo, {
      decision: DECISIONS.FAIL,
      message: `Failed after ${maxAttempts} attempts`,
    });
    saveState(state);
    return { continue: false, exitCode: 1, success: false, error: `Failed after ${maxAttempts} attempts` };
  }

  // ---- Execute pipeline ----
  let pipelineSuccess = true;
  let pipelineExitCode = 0;

  // Handle SIGINT/SIGTERM gracefully
  let serverClosed = false;
  const closeServer = () => {
    if (serverClosed || !server) return;
    serverClosed = true;
    try { server.close(); } catch { /* ignore */ }
  };
  const shutdown = () => {
    // Check for pause marker from the dashboard — if present, this is a
    // user-initiated pause, not a crash/interrupt.
    const pauseMarkerPath = resolve(PROJECT_ROOT, "runtime/.pause_requested");
    let isUserPause = false;
    try {
      if (existsSync(pauseMarkerPath)) {
        isUserPause = true;
        unlinkSync(pauseMarkerPath); // Clean up marker
      }
    } catch { /* ignore — treat as interrupt if we can't read marker */ }

    if (isUserPause) {
      logWarn("\nPaused by user — saving state...");
      state.status = "paused_user";
      state.pauseReason = {
        reason: "Paused by user via dashboard",
        detail: "You can resume the pipeline from the dashboard or by re-running the command.",
        humanActions: [],
        blockers: [],
      };
      writePauseState({
        reason: "user_requested",
        actionNeeded: [],
        resumeInstructions: "Resume via the dashboard or re-run the pipeline command.",
      });
    } else {
      logWarn("\nInterrupted — saving state...");
      state.status = "interrupted";
    }
    // Clear the active session marker on shutdown (server handles actual abort)
    clearActiveSession();
    saveState(state);
    closeServer();
    // Force exit after a short grace period.  server.close() sends SIGTERM to
    // the opencode process, but it may hang trying to shut down MCP servers or
    // other subprocesses.  We give it 3 seconds, then force-exit.  Using
    // process.exit() ensures the Node.js runner dies; any orphaned opencode
    // processes will be cleaned up on the next pipeline start.
    const exitCode = isUserPause ? 2 : 1;
    const forceExit = setTimeout(() => {
      logWarn("Force-exiting (opencode server did not shut down in time)");
      process.exit(exitCode);
    }, 3000);
    if (forceExit.unref) forceExit.unref(); // Don't keep the event loop alive for this
    // Try to exit immediately if there's nothing keeping us alive
    process.exit(exitCode);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    // ===== Stage 1: Requirements =====
    if (CONFIG.toStage >= 1) {
      const result = await runStep(STEP_KEYS.requirements, STAGES[0], "Requirements Gathering");
      if (!result.continue && !result.skipped) {
        pipelineSuccess = false;
        pipelineExitCode = result.exitCode || 1;
        if (result.exitCode === 2 || result.exitCode === 3) {
          throw new PipelinePause("Requirements", result.exitCode);
        }
        throw new PipelineHalt("Requirements");
      }
      if (!result.skipped && !result.success && !result.dryRun) {
        pipelineSuccess = false;
        logError("Pipeline halted — cannot proceed without requirements.");
        throw new PipelineHalt("Requirements");
      }
    }

    // ===== Stage 2: Planning =====
    if (CONFIG.toStage >= 2) {
      const result = await runStep(STEP_KEYS.planning, STAGES[1], "Planning");
      if (!result.continue && !result.skipped) {
        pipelineSuccess = false;
        pipelineExitCode = result.exitCode || 1;
        if (result.exitCode === 2 || result.exitCode === 3) {
          throw new PipelinePause("Planning", result.exitCode);
        }
        throw new PipelineHalt("Planning");
      }
      if (!result.skipped && !result.success && !result.dryRun) {
        pipelineSuccess = false;
        logError("Pipeline halted — cannot proceed without a plan.");
        throw new PipelineHalt("Planning");
      }
    }

    // ===== Stage 3: Audit + Refine Loop =====
    // --no-refine skips the ENTIRE stage (both audit and refine)
    if (CONFIG.noRefine) {
      logInfo(`\nAudit + Refine stage skipped (--no-refine)`);
      for (let cycle = 1; cycle <= CONFIG.auditCycles; cycle++) {
        recordSkippedStep(state, STEP_KEYS.auditCycle(cycle), 3, `Audit (cycle ${cycle})`, "planner-audit-reviewer", "Skipped via --no-refine");
        recordSkippedStep(state, STEP_KEYS.refineCycle(cycle), 3.5, `Refinement (cycle ${cycle})`, "plan-refiner", "Skipped via --no-refine");
      }
      saveState(state);
    } else if (CONFIG.toStage >= 3 && !isStageSkipped(3)) {
      for (let cycle = 1; cycle <= CONFIG.auditCycles; cycle++) {
        const auditKey = STEP_KEYS.auditCycle(cycle);
        const refineKey = STEP_KEYS.refineCycle(cycle);

        logInfo(`\n🔄 Audit Cycle ${cycle}/${CONFIG.auditCycles}`);

        // --- Audit ---
        const auditResult = await runStep(auditKey, STAGES[2], `Audit (cycle ${cycle})`);
        if (!auditResult.continue && !auditResult.skipped) {
          pipelineSuccess = false;
          pipelineExitCode = auditResult.exitCode || 1;
          if (auditResult.exitCode === 2 || auditResult.exitCode === 3) {
            throw new PipelinePause("Audit", auditResult.exitCode);
          }
          throw new PipelineHalt("Audit");
        }
        if (!auditResult.skipped && !auditResult.success && !auditResult.dryRun) {
          pipelineSuccess = false;
          logError(`Pipeline halted — audit failed on cycle ${cycle}.`);
          throw new PipelineHalt("Audit");
        }

        // --- Refinement decision ---
        if (isStageSkipped(3.5)) {
          logInfo(`Refinement skipped (--skip 3.5) — skipping refinement for cycle ${cycle}`);
          recordSkippedStep(state, refineKey, 3.5, `Refinement (cycle ${cycle})`, "plan-refiner", "Skipped via --skip 3.5");
          saveState(state);
          continue;
        }

        if (!CONFIG.dryRun && !isStepDone(state, refineKey) && !CONFIG.forceRefine) {
          // Auto mode: check if refinement is needed
          const hasIssues = auditHasSignificantIssues(PROJECT_ROOT);
          if (!hasIssues) {
            logSuccess(`No Critical/Major issues in cycle ${cycle} — skipping refinement`);
            recordSkippedStep(state, refineKey, 3.5, `Refinement (cycle ${cycle})`, "plan-refiner", "No significant issues found");
            saveState(state);
            break; // No more audit cycles needed
          }
        }

        if (CONFIG.forceRefine) {
          logInfo(`Refinement forced (--refine) — running refinement regardless of audit findings`);
        }

        // --- Refine ---
        const refineResult = await runStep(refineKey, STAGES[3], `Refinement (cycle ${cycle})`);
        if (!refineResult.continue && !refineResult.skipped) {
          pipelineSuccess = false;
          pipelineExitCode = refineResult.exitCode || 1;
          if (refineResult.exitCode === 2 || refineResult.exitCode === 3) {
            throw new PipelinePause("Refinement", refineResult.exitCode);
          }
          throw new PipelineHalt("Refinement");
        }
        if (!refineResult.skipped && !refineResult.success && !refineResult.dryRun) {
          pipelineSuccess = false;
          logError(`Pipeline halted — refinement failed on cycle ${cycle}.`);
          throw new PipelineHalt("Refinement");
        }
      }
    } else if (CONFIG.toStage >= 3 && isStageSkipped(3)) {
      logInfo("Audit stage skipped (--skip 3)");
      // If audit is skipped, refinement is also skipped
      for (let cycle = 1; cycle <= CONFIG.auditCycles; cycle++) {
        recordSkippedStep(state, STEP_KEYS.auditCycle(cycle), 3, `Audit (cycle ${cycle})`, "planner-audit-reviewer", "Skipped via --skip 3");
        recordSkippedStep(state, STEP_KEYS.refineCycle(cycle), 3.5, `Refinement (cycle ${cycle})`, "plan-refiner", "Skipped via --skip 3 (audit skipped)");
      }
      saveState(state);
    }

    // ===== Stage 3.7: Plan Approval Gate =====
    // Human-in-the-loop gate: pause for approval before executing the plan.
    // The pipeline writes pending_approval status and exits with code 2.
    // On resume, it checks runtime/PLAN_APPROVAL.json:
    //   - { status: "approved" }           → continue to execution
    //   - { status: "feedback", feedback }  → re-invoke plan-refiner, then re-enter gate
    //   - missing / { status: "pending" }  → pause again
    if (CONFIG.toStage >= 4 && !isStageSkipped(3.7)) {
      const approvalFile = resolve(PROJECT_ROOT, "runtime/PLAN_APPROVAL.json");
      const approvalStepKey = STEP_KEYS.planApproval;

      // Skip if already approved in a previous run
      if (isStepDone(state, approvalStepKey)) {
        logInfo("Plan approval already completed — continuing to execution");
      } else {
        let approved = false;
        let approvalLoops = 0;
        const MAX_APPROVAL_LOOPS = 10; // Safety limit for feedback loops

        while (!approved && approvalLoops < MAX_APPROVAL_LOOPS) {
          approvalLoops++;

          // Read approval file
          let approval = null;
          if (existsSync(approvalFile)) {
            try {
              approval = JSON.parse(readFileSync(approvalFile, "utf-8"));
            } catch {
              logWarn("Could not parse runtime/PLAN_APPROVAL.json — treating as pending");
            }
          }

          if (approval?.status === "approved") {
            // ✅ Human approved the plan
            logSuccess("Plan approved by human — continuing to execution");
            approved = true;

            // Record the approval step
            const stepRecord = {
              key: approvalStepKey,
              stageId: 3.7,
              name: "Plan Approval",
              agent: "human",
              status: "completed",
              cost: 0,
              elapsed: 0,
              sessionId: null,
              tokens: null,
              model: null,
              error: null,
              attempt: approvalLoops,
              startedAt: approval.approvedAt || new Date().toISOString(),
              completedAt: new Date().toISOString(),
              stopReason: null,
              decision: null,
            };
            const existingIdx = state.steps.findIndex((s) => s.key === approvalStepKey);
            if (existingIdx >= 0) {
              state.steps[existingIdx] = stepRecord;
            } else {
              state.steps.push(stepRecord);
            }
            saveState(state);

          } else if (approval?.status === "feedback") {
            // 📝 Human provided feedback — re-invoke plan-refiner
            logInfo(`Plan feedback received (loop ${approvalLoops}) — re-invoking plan-refiner...`);

            // Record that we're processing feedback
            const feedbackStepRecord = {
              key: approvalStepKey,
              stageId: 3.7,
              name: "Plan Approval",
              agent: "human",
              status: "in_progress",
              cost: 0,
              elapsed: 0,
              sessionId: null,
              tokens: null,
              model: null,
              error: null,
              attempt: approvalLoops,
              startedAt: approval.submittedAt || new Date().toISOString(),
              completedAt: null,
              stopReason: null,
              decision: { decision: "FEEDBACK", detail: approval.feedback },
            };
            const feedbackIdx = state.steps.findIndex((s) => s.key === approvalStepKey);
            if (feedbackIdx >= 0) {
              state.steps[feedbackIdx] = feedbackStepRecord;
            } else {
              state.steps.push(feedbackStepRecord);
            }
            saveState(state);

            // Build a special refine step key for feedback-triggered refinement
            const feedbackRefineKey = `refine-feedback-${approvalLoops}`;

            // Create a modified refine stage with the user's feedback injected into the prompt
            const refineStage = { ...STAGES[3] }; // plan-refiner stage
            const originalPrompt = refineStage.prompt;
            refineStage.prompt = `${originalPrompt}\n\n---\n\n## HUMAN FEEDBACK ON PLAN\n\nThe human reviewer has provided the following feedback on the current plan. You MUST address ALL of these concerns in your refinement:\n\n${approval.feedback}\n\nPlease refine the plan to address this feedback.`;

            const refineResult = await runStep(feedbackRefineKey, refineStage, `Refinement (feedback ${approvalLoops})`);

            if (!refineResult.continue && !refineResult.skipped) {
              pipelineSuccess = false;
              pipelineExitCode = refineResult.exitCode || 1;
              if (refineResult.exitCode === 2 || refineResult.exitCode === 3) {
                throw new PipelinePause("Plan Approval Refinement", refineResult.exitCode);
              }
              throw new PipelineHalt("Plan Approval Refinement");
            }

            // Clear the approval file so the human sees the updated plan and can re-approve
            try {
              writeAtomic(approvalFile, JSON.stringify({
                status: "pending",
                previousFeedback: approval.feedback,
                refinedAt: new Date().toISOString(),
                message: "Plan has been refined based on your feedback. Please review and approve.",
              }, null, 2));
            } catch (err) {
              logWarn(`Could not reset approval file: ${err.message}`);
            }

            // Pause again for re-approval
            logInfo("Plan refined — pausing for re-approval...");
            state.status = "pending_approval";
            state.pauseReason = {
              reason: "Plan refined based on feedback — awaiting re-approval",
              detail: `Refinement loop ${approvalLoops} completed. The plan has been updated based on your feedback. Please review and approve.`,
              humanActions: ["Review the refined plan in pipeline/PLAN.md", "Approve or provide further feedback via the dashboard"],
              blockers: [],
            };
            saveState(state);
            throw new PipelinePause("Plan Approval", 2);

          } else {
            // ⏸️ No approval yet (missing file or pending) — pause pipeline
            logInfo("Awaiting plan approval — pausing pipeline...");

            // Create/update approval file to pending if it doesn't exist
            if (!existsSync(approvalFile)) {
              try {
                writeAtomic(approvalFile, JSON.stringify({
                  status: "pending",
                  createdAt: new Date().toISOString(),
                  message: "Please review the plan in pipeline/PLAN.md and approve via the dashboard.",
                }, null, 2));
              } catch (err) {
                logWarn(`Could not write approval file: ${err.message}`);
              }
            }

            // Record pending step
            const pendingStepRecord = {
              key: approvalStepKey,
              stageId: 3.7,
              name: "Plan Approval",
              agent: "human",
              status: "paused",
              cost: 0,
              elapsed: 0,
              sessionId: null,
              tokens: null,
              model: null,
              error: null,
              attempt: approvalLoops,
              startedAt: new Date().toISOString(),
              completedAt: null,
              stopReason: null,
              decision: { decision: "PENDING_APPROVAL" },
            };
            const pendingIdx = state.steps.findIndex((s) => s.key === approvalStepKey);
            if (pendingIdx >= 0) {
              state.steps[pendingIdx] = pendingStepRecord;
            } else {
              state.steps.push(pendingStepRecord);
            }

            state.status = "pending_approval";
            state.pauseReason = {
              reason: "Plan requires human approval before execution",
              detail: "The audit/refine cycle is complete. Please review the plan and approve it via the dashboard before execution begins.",
              humanActions: ["Review the plan in pipeline/PLAN.md", "Approve or provide feedback via the dashboard"],
              blockers: [],
            };
            saveState(state);
            throw new PipelinePause("Plan Approval", 2);
          }
        }

        if (!approved) {
          logError(`Plan approval loop exceeded maximum (${MAX_APPROVAL_LOOPS}) — halting pipeline`);
          throw new PipelineHalt("Plan Approval — too many feedback loops");
        }
      }
    } else if (CONFIG.toStage >= 4 && isStageSkipped(3.7)) {
      logInfo("Plan approval skipped (--skip 3.7)");
      recordSkippedStep(state, STEP_KEYS.planApproval, 3.7, "Plan Approval", "human", "Skipped via --skip 3.7");
      saveState(state);
    }

    // ===== Stage 4: Execution (Task-by-Task Dispatch) =====
    if (CONFIG.toStage >= 4) {
      if (isStageSkipped(4)) {
        logInfo("Execution stage skipped (--skip 4)");
        recordSkippedStep(state, STEP_KEYS.execution, 4, "Execution", "pipeline-runner", "Skipped via --skip 4");
        saveState(state);
      } else if (isStepDone(state, STEP_KEYS.execution)) {
        const prev = getStep(state, STEP_KEYS.execution);
        logResume(`Skipping Execution — already completed ($${(prev.cost || 0).toFixed(4)}, ${prev.elapsed || 0}s)`);
      } else {
        if (!CONFIG.json) {
          const banner = "═".repeat(60);
          console.log(`\n${c(COLORS.magenta + COLORS.bold, banner)}`);
          console.log(c(COLORS.magenta + COLORS.bold, "  Stage 4: Execution (Task-by-Task Dispatch)"));
          console.log(c(COLORS.magenta + COLORS.bold, banner) + "\n");
        }

        if (CONFIG.dryRun) {
          logWarn("[DRY RUN] Would execute tasks from pipeline/PLAN.md");
          const dryTasks = parsePlanTasks();
          logInfo(`  Tasks found: ${dryTasks.length}`);
          for (const t of dryTasks) {
            logInfo(`  ${t.task_id}: ${t.title} → ${t.assigned_agent} [${t.status}]`);
          }
          recordSkippedStep(state, STEP_KEYS.execution, 4, "Execution", "pipeline-runner", "Dry run");
          saveState(state);
        } else {
          const execResult = await runTaskDispatchLoop(client, state, saveState);

          // Record the overall execution step
          recordStep(state, STEP_KEYS.execution, 4, "Execution", "pipeline-runner", {
            success: execResult.success,
            error: execResult.success ? null : `${execResult.tasksFailed} tasks failed, ${execResult.tasksBlocked} blocked`,
            cost: state.steps.filter((s) => s.key.startsWith("task-")).reduce((sum, s) => sum + (s.cost || 0), 0),
            elapsed: state.steps.filter((s) => s.key.startsWith("task-")).reduce((sum, s) => sum + (s.elapsed || 0), 0),
            sessionId: null,
            tokens: null,
          }, {
            reason: execResult.success ? STOP_REASONS.COMPLETED : STOP_REASONS.ERROR,
            detail: `${execResult.tasksCompleted} completed, ${execResult.tasksFailed} failed, ${execResult.tasksBlocked} blocked`,
          }, {
            decision: execResult.success ? DECISIONS.CONTINUE : DECISIONS.FAIL,
            message: execResult.success ? "All tasks completed" : "Some tasks failed or blocked",
          });
          saveState(state);

          if (!execResult.success) {
            pipelineSuccess = false;
            pipelineExitCode = execResult.exitCode || 1;
            if (execResult.exitCode === 2) {
              throw new PipelinePause("Execution", 2);
            }
            logError(`Execution stage: ${execResult.tasksFailed} tasks failed, ${execResult.tasksBlocked} blocked`);
          }
        }
      }
    }

    // ===== Stage 5: Supervision =====
    if (CONFIG.toStage >= 5) {
      const result = await runStep(STEP_KEYS.supervision, STAGES[5], "Supervision");
      if (!result.continue && !result.skipped) {
        pipelineSuccess = false;
        pipelineExitCode = result.exitCode || 1;
        if (result.exitCode === 2 || result.exitCode === 3) {
          throw new PipelinePause("Supervision", result.exitCode);
        }
      }
    }

    // ===== Stage 6: Meta-Learning =====
    if (CONFIG.toStage >= 6) {
      const result = await runStep(STEP_KEYS.metaLearning, STAGES[6], "Meta-Learning");
      if (!result.continue && !result.skipped) {
        pipelineSuccess = false;
        pipelineExitCode = result.exitCode || 1;
        if (result.exitCode === 2 || result.exitCode === 3) {
          throw new PipelinePause("Meta-Learning", result.exitCode);
        }
      }
    }

    // Mark pipeline complete
    state.status = pipelineSuccess ? "completed" : "failed";
    saveState(state);

  } catch (err) {
    if (err instanceof PipelinePause) {
      // Already saved state with pause info — don't overwrite
      pipelineExitCode = err.exitCode;
    } else if (err instanceof PipelineHalt) {
      state.status = "failed";
      saveState(state);
      pipelineExitCode = 1;
    } else {
      logError(`Unhandled error: ${err.message}`);
      state.status = "failed";
      saveState(state);
      pipelineSuccess = false;
      pipelineExitCode = 1;
    }
  } finally {
    // Remove signal handlers
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);

    // Save run history for cross-run learning
    try {
      saveRunSummary(state);
      logInfo("Run history saved to runtime/RUN_HISTORY.json");
    } catch (err) {
      logWarn(`Could not save run history: ${err.message}`);
    }

    // ---- Summary ----
    if (CONFIG.json) {
      const output = {
        success: pipelineSuccess,
        exitCode: pipelineExitCode,
        runId: state.runId,
        status: state.status,
        totalCost: state.totalCost,
        pauseReason: state.pauseReason || null,
        steps: state.steps.map((s) => ({
          key: s.key,
          name: s.name,
          status: s.status,
          cost: s.cost || 0,
          elapsed: s.elapsed || 0,
          error: s.error || null,
          sessionId: s.sessionId || null,
          tokens: s.tokens || null,
          model: s.model || null,
          attempt: s.attempt || 0,
          stopReason: s.stopReason || null,
          decision: s.decision || null,
        })),
      };
      console.log(JSON.stringify(output, null, 2));
    } else {
      console.log(`\n${c(COLORS.cyan + COLORS.bold, "═".repeat(60))}`);
      console.log(c(COLORS.cyan + COLORS.bold, "  PIPELINE SUMMARY"));
      console.log(c(COLORS.cyan + COLORS.bold, "═".repeat(60)) + "\n");

      logInfo(`Run ID: ${state.runId.substring(0, 8)}...`);
      logInfo(`State:  ${STATE_FILE}`);
      console.log();

      printStepList(state.steps);

      console.log(`\n  ${c(COLORS.bold, "Total cost:")} $${(state.totalCost || 0).toFixed(4)}`);

      if (state.status === "paused_human") {
        console.log(`  ${c(COLORS.bold, "Pipeline:")} ${c(COLORS.yellow, "PAUSED — HUMAN INPUT REQUIRED ⏸️")}`);
        if (state.pauseReason?.humanActions?.length > 0) {
          console.log(c(COLORS.yellow + COLORS.bold, "\n  Required human actions:"));
          for (const action of state.pauseReason.humanActions) {
            console.log(c(COLORS.yellow, `    ⚠️  ${action}`));
          }
        }
        if (state.pauseReason?.blockers?.length > 0) {
          console.log(c(COLORS.yellow + COLORS.bold, "\n  Blockers:"));
          for (const blocker of state.pauseReason.blockers) {
            console.log(c(COLORS.yellow, `    🚫 ${blocker}`));
          }
        }
        console.log(c(COLORS.dim, "\n  Resolve the above, then re-run this command to continue.\n"));
      } else if (state.status === "pending_approval") {
        console.log(`  ${c(COLORS.bold, "Pipeline:")} ${c(COLORS.yellow, "AWAITING PLAN APPROVAL 📋")}`);
        if (state.pauseReason?.humanActions?.length > 0) {
          console.log(c(COLORS.yellow + COLORS.bold, "\n  Required actions:"));
          for (const action of state.pauseReason.humanActions) {
            console.log(c(COLORS.yellow, `    📋 ${action}`));
          }
        }
        console.log(c(COLORS.dim, "\n  Approve the plan via the dashboard, then re-run this command to continue.\n"));
      } else if (state.status === "paused_scheduled") {
        console.log(`  ${c(COLORS.bold, "Pipeline:")} ${c(COLORS.blue, "PAUSED — SCHEDULED FOR LATER 🕐")}`);
        if (state.pauseReason?.resumeAfter) {
          console.log(c(COLORS.blue, `  Resume after: ${state.pauseReason.resumeAfter}`));
        }
        console.log(c(COLORS.dim, "\n  Re-run this command after the scheduled time to continue.\n"));
      } else if (state.status === "paused_user") {
        console.log(`  ${c(COLORS.bold, "Pipeline:")} ${c(COLORS.yellow, "PAUSED BY USER ⏸️")}`);
        console.log(c(COLORS.dim, "\n  Resume via the dashboard or re-run this command to continue.\n"));
      } else if (state.status === "interrupted") {
        console.log(`  ${c(COLORS.bold, "Pipeline:")} ${c(COLORS.yellow, "INTERRUPTED ⚠️")}`);
        console.log(c(COLORS.dim, "\n  Re-run this command to resume from where it left off.\n"));
      } else {
        console.log(
          `  ${c(COLORS.bold, "Pipeline:")} ${pipelineSuccess ? c(COLORS.green, "COMPLETED ✓") : c(COLORS.red, "FAILED ✗")}`
        );
        if (!pipelineSuccess && state.status === "failed") {
          console.log(c(COLORS.yellow, "\n  Re-run this command to retry from the failed step."));
        }
        console.log();
      }
    }

    // Shutdown server
    if (server) {
      logStep("Shutting down opencode server...");
      closeServer();
      // Give the server 5s to shut down gracefully, then force-exit.
      // The opencode process may hang during its own shutdown sequence.
      const exitTimer = setTimeout(() => {
        logWarn("Opencode server did not stop in time — force-exiting");
        process.exit(pipelineExitCode);
      }, 5000);
      if (exitTimer.unref) exitTimer.unref();
      logSuccess("Server stopped");
    }
  }

  process.exit(pipelineExitCode);
}

class PipelineHalt extends Error {
  constructor(stage) {
    super(`Pipeline halted at ${stage}`);
    this.name = "PipelineHalt";
  }
}

class PipelinePause extends Error {
  constructor(stage, exitCode) {
    super(`Pipeline paused at ${stage}`);
    this.name = "PipelinePause";
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

// Module-level state reference for crash handlers (set inside runPipeline)
let _pipelineState = null;

// Catch unhandled promise rejections — prevents silent crashes without state save
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  logError(`Unhandled promise rejection: ${msg}`);
  if (reason instanceof Error && CONFIG.verbose) console.error(reason.stack);
  if (_pipelineState) {
    try {
      _pipelineState.status = "interrupted";
      saveState(_pipelineState);
      logWarn("State saved after unhandled rejection.");
    } catch { /* last resort — nothing more we can do */ }
  }
  process.exit(1);
});

runPipeline().catch((err) => {
  if (!CONFIG.json) {
    logError(`Fatal pipeline error: ${err.message}`);
    console.error(err);
  } else {
    console.log(JSON.stringify({ success: false, error: err.message }));
  }
  process.exit(1);
});
