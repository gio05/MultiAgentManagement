#!/usr/bin/env node

/**
 * cron-pipeline.mjs — Scheduled (cron-mode) pipeline runner
 *
 * Executes a pre-defined, human-authored pipeline on a repeating schedule.
 * Unlike run-pipeline.mjs (which uses AI agents to plan AND execute), this
 * runner reads a fixed pipeline definition from cron/PIPELINE_DEF.yml and
 * executes the same ordered steps every time — forever, or until max_runs.
 *
 * KEY CONCEPTS
 * ─────────────
 * • Pipeline definition  cron/PIPELINE_DEF.yml (or --def <path>)
 *   A YAML file with a "steps" list. Each step is either an "agent" step
 *   (invokes an opencode AI agent) or an "api" step (makes an HTTP call).
 *
 * • Schedule
 *   type: "interval"  → run every N hours/minutes/seconds after the last run
 *   type: "cron"      → run at a cron expression (e.g. "0 9 * * *")
 *   The scheduler lives inside this process. For production, wrap it with a
 *   system scheduler (launchd / systemd / cron) that re-starts this process.
 *
 * • Pause / Resume
 *   Set paused: true in PIPELINE_DEF.yml (or write {"paused":true} to
 *   runtime/cron/PAUSE.json) to prevent any new runs from starting.
 *   An in-progress run is NOT interrupted — only future triggers are blocked.
 *
 * • State
 *   Each run writes to runtime/cron/STATE.json (current run) and appends
 *   an entry to runtime/cron/HISTORY.json (run history).
 *
 * • Step isolation
 *   Every step gets a fresh opencode session. Outputs from one step are
 *   available to subsequent steps via artifact file references.
 *
 * USAGE
 * ──────
 *   node workflow/cron-pipeline.mjs [options]
 *
 * OPTIONS
 *   --def <path>       Path to pipeline definition YAML (default: cron/PIPELINE_DEF.yml)
 *   --run-once         Execute one run immediately then exit (ignores schedule)
 *   --dry-run          Print what would run without executing
 *   --verbose          Show agent streaming output
 *   --status           Print current cron state and last run info, then exit
 *   --pause            Write pause flag and exit (no new runs will start)
 *   --resume           Clear pause flag and exit
 *   --port <n>         opencode server port (default: 0 = random)
 *   --model <m>        Override model for all agent steps
 *   --timeout <ms>     Default per-step timeout in ms (default: 600000)
 *   --max-retries <n>  Default max retries per step (default: 1)
 *   --step <id>        Run only this specific step (implies --run-once)
 *   --from-step <id>   Resume a run starting from this step id
 *   --json             Machine-readable output
 *
 * EXIT CODES
 *   0  Run completed successfully (or --status / --pause / --resume)
 *   1  Run failed (all retries exhausted on a stop-on-failure step)
 *   2  Pipeline is paused
 *   3  Invalid pipeline definition
 */

import {
  existsSync, readFileSync, writeFileSync, mkdirSync,
  readdirSync, statSync, renameSync, unlinkSync,
  copyFileSync,
} from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import yaml from "js-yaml";

// ---------------------------------------------------------------------------
// Bootstrap — resolve paths and SDK
// ---------------------------------------------------------------------------
const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..");

const SDK_PATHS = [
  resolve(process.env.HOME, ".opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
  resolve(process.env.HOME, ".config/opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
];
const sdkPath = SDK_PATHS.find((p) => existsSync(p));
if (!sdkPath) {
  console.error("❌ Could not find @opencode-ai/sdk. Ensure opencode is installed.");
  process.exit(1);
}
const { createOpencodeServer, createOpencodeClient } = await import(sdkPath);

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
function getArg(name, def) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return def;
  if (typeof def === "boolean") return true;
  return args[idx + 1] ?? def;
}

const CLI = {
  def:        getArg("def",         "cron/PIPELINE_DEF.yml"),
  runOnce:    getArg("run-once",    false),
  dryRun:     getArg("dry-run",     false),
  verbose:    getArg("verbose",     false),
  statusOnly: getArg("status",      false),
  pauseCmd:   getArg("pause",       false),
  resumeCmd:  getArg("resume",      false),
  port:       parseInt(getArg("port",     "0"), 10),
  model:      getArg("model",       null),
  timeoutMs:  parseInt(getArg("timeout",  "600000"), 10),
  maxRetries: parseInt(getArg("max-retries", "1"), 10),
  stepOnly:   getArg("step",        null),
  fromStep:   getArg("from-step",   null),
  json:       getArg("json",        false),
};
if (CLI.stepOnly) CLI.runOnce = true;

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
const DEF_PATH        = resolve(PROJECT_ROOT, CLI.def);
const CRON_DIR        = resolve(PROJECT_ROOT, "runtime/cron");
const STATE_FILE      = resolve(CRON_DIR, "STATE.json");
const HISTORY_FILE    = resolve(CRON_DIR, "HISTORY.json");
const PAUSE_FILE      = resolve(CRON_DIR, "PAUSE.json");

function ensureCronDir() {
  if (!existsSync(CRON_DIR)) mkdirSync(CRON_DIR, { recursive: true });
}

// ---------------------------------------------------------------------------
// Artifact rotation — archive previous run's artifacts
// ---------------------------------------------------------------------------
const SYSTEM_FILES = new Set(["STATE.json", "HISTORY.json", "PAUSE.json"]);
const RUNS_DIR = resolve(CRON_DIR, "runs");

/**
 * Archive the current runtime/cron/ step artifacts into runtime/cron/runs/<prevRunIndex>/.
 * System files (STATE.json, HISTORY.json, PAUSE.json) are NOT archived — they stay in place.
 * This preserves a history of prior run outputs so they aren't silently overwritten.
 */
function archivePreviousRun(prevRunIndex) {
  if (!existsSync(CRON_DIR)) return;
  const files = readdirSync(CRON_DIR).filter((f) => {
    if (SYSTEM_FILES.has(f)) return false;
    if (f === "runs") return false;
    const full = resolve(CRON_DIR, f);
    return statSync(full).isFile();
  });
  if (files.length === 0) return;

  const archiveDir = resolve(RUNS_DIR, String(prevRunIndex));
  mkdirSync(archiveDir, { recursive: true });
  for (const f of files) {
    const src = resolve(CRON_DIR, f);
    const dst = resolve(archiveDir, f);
    try {
      copyFileSync(src, dst);
      unlinkSync(src);
    } catch (err) {
      logWarn(`Failed to archive ${f}: ${err.message}`);
    }
  }
  logInfo(`Archived ${files.length} artifact(s) from run #${prevRunIndex} to runtime/cron/runs/${prevRunIndex}/`);
}

/**
 * Remove ALL non-system artifact files from runtime/cron/.
 * Called at the start of every new run to ensure a clean slate — agents will
 * never accidentally read stale data from a previous run.
 */
function cleanArtifacts() {
  if (!existsSync(CRON_DIR)) return;
  const files = readdirSync(CRON_DIR).filter((f) => {
    if (SYSTEM_FILES.has(f)) return false;
    if (f === "runs") return false;
    const full = resolve(CRON_DIR, f);
    return statSync(full).isFile();
  });
  for (const f of files) {
    try { unlinkSync(resolve(CRON_DIR, f)); }
    catch (err) { logWarn(`Failed to clean ${f}: ${err.message}`); }
  }
  if (files.length > 0) {
    logInfo(`Cleaned ${files.length} stale artifact(s) from runtime/cron/`);
  }
}

// ---------------------------------------------------------------------------
// Atomic write
// ---------------------------------------------------------------------------
function writeAtomic(filePath, content) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = filePath + ".tmp";
  writeFileSync(tmp, content, "utf-8");
  renameSync(tmp, filePath);
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------
const C = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m",
  red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m",
  blue: "\x1b[34m", cyan: "\x1b[36m", magenta: "\x1b[35m",
};
const c = (code, str) => CLI.json ? str : `${code}${str}${C.reset}`;

const PREFIX = {
  info:    c(C.cyan,    "[cron] "),
  success: c(C.green,   "[cron] ✔ "),
  warn:    c(C.yellow,  "[cron] ⚠ "),
  error:   c(C.red,     "[cron] ✖ "),
  step:    c(C.magenta, "[cron] ▶ "),
};

function logInfo(msg)    { if (!CLI.json) console.log(`${PREFIX.info}${msg}`); }
function logSuccess(msg) { if (!CLI.json) console.log(`${PREFIX.success}${msg}`); }
function logWarn(msg)    { if (!CLI.json) console.warn(`${PREFIX.warn}${msg}`); }
function logError(msg)   { if (!CLI.json) console.error(`${PREFIX.error}${msg}`); }
function logStep(msg)    { if (!CLI.json) console.log(`${PREFIX.step}${c(C.bold, msg)}`); }

// ---------------------------------------------------------------------------
// Template expansion
// ---------------------------------------------------------------------------
/**
 * Load project secrets from runtime/.project_env (JSON key-value file).
 * Cached after first load.
 */
let _secretsCache = null;
function loadSecrets(projectRoot) {
  if (_secretsCache) return _secretsCache;
  const envPath = resolve(projectRoot, "runtime", ".project_env");
  try {
    _secretsCache = JSON.parse(readFileSync(envPath, "utf-8"));
  } catch {
    _secretsCache = {};
  }
  return _secretsCache;
}

/**
 * Read a nested field from a JSON artifact file produced by a prior step.
 * E.g. for {{steps.generate_blog_post.outputs.title}}, reads the step's
 * output artifact JSON and returns the value of the "title" key.
 * @param {string} stepId
 * @param {string} field     — dot-separated field path (e.g. "title", "nested.key")
 * @param {object} ctx
 * @returns {string|undefined}
 */
function readStepOutputField(stepId, field, ctx) {
  const artifactPath = ctx.outputs?.[stepId]?.artifact;
  if (!artifactPath) return undefined;
  try {
    const data = JSON.parse(readFileSync(artifactPath, "utf-8"));
    // Support dot-separated nested access
    const parts = field.split(".");
    let val = data;
    for (const p of parts) {
      if (val == null || typeof val !== "object") return undefined;
      val = val[p];
    }
    // Return stringified value for template interpolation
    return val != null ? String(val) : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
/**
 * Expand template placeholders. Supported namespaces:
 *   {{run.*}}                          — run context (date, id, etc.)
 *   {{env.*}}                          — process environment variables
 *   {{output.STEP_ID.artifact}}        — artifact file path from a prior step
 *   {{secrets.*}}                      — project secrets from runtime/.project_env
 *   {{steps.STEP_ID.outputs.FIELD}}    — read a field from a prior step's JSON artifact
 *
 * @param {string} template
 * @param {object} ctx   — { run: {...}, outputs: { stepId: { artifact: string } }, projectRoot: string }
 */
function expand(template, ctx) {
  if (typeof template !== "string") return template;
  return template.replace(/\{\{([^}]+)\}\}/g, (match, key) => {
    const parts = key.trim().split(".");
    if (parts[0] === "run") {
      return ctx.run?.[parts[1]] ?? match;
    }
    if (parts[0] === "env") {
      return process.env[parts[1]] ?? match;
    }
    if (parts[0] === "output" && parts.length >= 3) {
      // {{output.step_id.artifact}} — resolved artifact path from a prior step
      const stepId   = parts[1];
      const field    = parts.slice(2).join(".");
      return ctx.outputs?.[stepId]?.[field] ?? match;
    }
    if (parts[0] === "secrets") {
      // {{secrets.BUFFER_ACCESS_TOKEN}} — load from runtime/.project_env
      const secrets = loadSecrets(ctx.projectRoot || ".");
      return secrets[parts[1]] ?? process.env[parts[1]] ?? match;
    }
    if (parts[0] === "steps" && parts.length >= 4 && parts[2] === "outputs") {
      // {{steps.STEP_ID.outputs.FIELD}} — read field from step's JSON artifact
      const stepId = parts[1];
      const field  = parts.slice(3).join(".");
      const val = readStepOutputField(stepId, field, ctx);
      return val ?? match;
    }
    return match;
  });
}

function expandStep(step, ctx) {
  // Deep-clone and expand all string values
  const clone = JSON.parse(JSON.stringify(step));
  function walk(obj) {
    for (const k of Object.keys(obj)) {
      if (typeof obj[k] === "string") obj[k] = expand(obj[k], ctx);
      else if (obj[k] && typeof obj[k] === "object") walk(obj[k]);
    }
  }
  walk(clone);
  return clone;
}

// ---------------------------------------------------------------------------
// Schedule helpers
// ---------------------------------------------------------------------------
/**
 * Parse an interval string like "24h", "30m", "90s" → milliseconds.
 */
function parseInterval(str) {
  const m = String(str).match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i);
  if (!m) throw new Error(`Invalid interval format: "${str}". Use e.g. "24h", "30m", "90s".`);
  const n = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  const factors = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
  return Math.round(n * factors[unit]);
}

/**
 * Parse a 5-field cron expression and return the ms until the next trigger.
 * Supports: minute hour day-of-month month day-of-week (* and numeric values only).
 * This is a minimal cron parser sufficient for scheduling — not a full crond.
 */
function msUntilNextCron(expression, timezone = "UTC") {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`Invalid cron expression: "${expression}"`);
  const [minE, hourE, domE, monE, dowE] = parts;

  function matches(expr, val) {
    if (expr === "*") return true;
    if (expr.includes(",")) return expr.split(",").map(Number).includes(val);
    if (expr.includes("-")) {
      const [lo, hi] = expr.split("-").map(Number);
      return val >= lo && val <= hi;
    }
    if (expr.includes("/")) {
      const [base, step] = expr.split("/");
      const start = base === "*" ? 0 : Number(base);
      return (val - start) % Number(step) === 0 && val >= start;
    }
    return Number(expr) === val;
  }

  // Walk forward minute-by-minute (up to 366 * 24 * 60 minutes)
  const now = new Date();
  const candidate = new Date(now);
  candidate.setSeconds(0, 0);
  candidate.setMinutes(candidate.getMinutes() + 1); // start from next minute

  for (let i = 0; i < 366 * 24 * 60; i++) {
    const tz = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(candidate);
    const get = (t) => parseInt(tz.find((p) => p.type === t)?.value || "0", 10);
    const min  = get("minute");
    const hour = get("hour") % 24;
    const dom  = get("day");
    const mon  = get("month");
    const dow  = candidate.getDay(); // 0=Sun

    if (
      matches(minE, min)  && matches(hourE, hour) &&
      matches(domE, dom)  && matches(monE, mon)   &&
      matches(dowE, dow)
    ) {
      return candidate.getTime() - now.getTime();
    }
    candidate.setMinutes(candidate.getMinutes() + 1);
  }
  throw new Error(`Could not find next trigger for cron: "${expression}"`);
}

/**
 * How many ms until the next scheduled run, given the pipeline definition
 * and the timestamp of the last completed run (or null if never run).
 */
function msUntilNextRun(pipelineDef, lastRunAt) {
  const sched = pipelineDef.schedule;
  if (!sched) return 0; // run immediately if no schedule defined

  if (sched.type === "interval") {
    const intervalMs = parseInterval(sched.interval);
    if (!lastRunAt) return 0; // first run: go immediately
    const elapsed = Date.now() - new Date(lastRunAt).getTime();
    return Math.max(0, intervalMs - elapsed);
  }

  if (sched.type === "cron") {
    return msUntilNextCron(sched.cron, sched.timezone || "UTC");
  }

  return 0; // unknown schedule type → run immediately
}

// ---------------------------------------------------------------------------
// Pipeline definition loading & validation
// ---------------------------------------------------------------------------
function loadPipelineDef() {
  if (!existsSync(DEF_PATH)) {
    logError(`Pipeline definition not found: ${DEF_PATH}`);
    logError(`Run: node workflow/init-project.mjs  to create one, or pass --def <path>`);
    process.exit(3);
  }

  let def;
  try {
    def = yaml.load(readFileSync(DEF_PATH, "utf-8"));
  } catch (err) {
    logError(`Failed to parse pipeline definition: ${err.message}`);
    process.exit(3);
  }

  // Validate required fields
  const errors = [];
  if (!def.name)                   errors.push("Missing: name");
  if (!def.steps || !Array.isArray(def.steps) || def.steps.length === 0)
                                   errors.push("Missing: steps (must be a non-empty list)");
  if (def.mode && def.mode !== "cron")
                                   errors.push(`mode must be "cron", got: "${def.mode}"`);

  // Validate each step
  const stepIds = new Set();
  const warnings = [];
  for (const [i, step] of (def.steps || []).entries()) {
    const prefix = `steps[${i}] (${step.id || "?"})`;
    if (!step.id)   errors.push(`${prefix}: missing id`);
    if (!step.name) errors.push(`${prefix}: missing name`);
    if (!step.type || !["agent", "api"].includes(step.type))
                    errors.push(`${prefix}: type must be "agent" or "api"`);
    if (step.type === "agent" && !step.agent)
                    errors.push(`${prefix}: agent is required for type=agent`);
    if (step.type === "api" && !step.url)
                    errors.push(`${prefix}: url is required for type=api`);
    if (step.id && stepIds.has(step.id))
                    errors.push(`${prefix}: duplicate step id "${step.id}"`);
    if (step.id) stepIds.add(step.id);
    // Warn about type=api limitations
    if (step.type === "api")
      warnings.push(`${prefix}: type "api" cannot iterate dynamic data — if you need to loop over items from a prior step (e.g. submit multiple orders), use type "agent" with agent: "developer" instead`);
    // Detect unsupported ${VAR} syntax (only {{...}} is supported)
    const stepYaml = JSON.stringify(step);
    const dollarBraceMatches = stepYaml.match(/\$\{[^}]+\}/g);
    if (dollarBraceMatches)
      errors.push(`${prefix}: found unsupported template syntax ${dollarBraceMatches.join(", ")} — use {{env.VAR_NAME}} or {{secrets.VAR_NAME}} instead of ${VAR}`);
    // Validate depends_on references
    for (const dep of step.depends_on || []) {
      if (!stepIds.has(dep))
        errors.push(`${prefix}: depends_on "${dep}" is not a known previous step id`);
    }
  }

  // Print warnings even if there are no errors
  if (warnings.length > 0) {
    for (const w of warnings) logWarn(w);
  }

  if (errors.length > 0) {
    logError("Pipeline definition is invalid:");
    errors.forEach((e) => logError(`  • ${e}`));
    process.exit(3);
  }

  return def;
}

// ---------------------------------------------------------------------------
// Pause state
// ---------------------------------------------------------------------------
function isPaused(def) {
  // Paused if either the definition says paused:true OR the PAUSE.json file exists
  if (def.paused === true) return true;
  if (existsSync(PAUSE_FILE)) {
    try {
      const p = JSON.parse(readFileSync(PAUSE_FILE, "utf-8"));
      return p.paused === true;
    } catch { return true; }
  }
  return false;
}

function writePause(reason = "user requested") {
  ensureCronDir();
  writeAtomic(PAUSE_FILE, JSON.stringify({ paused: true, reason, paused_at: new Date().toISOString() }, null, 2));
}

function clearPause() {
  try { unlinkSync(PAUSE_FILE); } catch { /* already gone */ }
}

// ---------------------------------------------------------------------------
// Run state & history
// ---------------------------------------------------------------------------
function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, "utf-8")); } catch { return null; }
}

function saveState(state) {
  ensureCronDir();
  writeAtomic(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
}

function appendHistory(entry) {
  ensureCronDir();
  let history;
  try { history = JSON.parse(readFileSync(HISTORY_FILE, "utf-8")); }
  catch { history = { runs: [] }; }
  history.runs.push(entry);
  if (history.runs.length > 200) history.runs = history.runs.slice(-200);
  writeAtomic(HISTORY_FILE, JSON.stringify(history, null, 2) + "\n");
}

function loadHistory() {
  try { return JSON.parse(readFileSync(HISTORY_FILE, "utf-8")); }
  catch { return { runs: [] }; }
}

/**
 * Create a fresh run state object.
 */
function createRunState(def, runIndex) {
  return {
    run_id:      randomUUID(),
    run_index:   runIndex,
    pipeline:    def.name,
    started_at:  new Date().toISOString(),
    status:      "in_progress",  // "in_progress" | "completed" | "failed" | "paused"
    current_step: null,
    steps:       def.steps.map((s) => ({
      id:          s.id,
      name:        s.name,
      status:      "pending",    // "pending" | "in_progress" | "completed" | "failed" | "skipped"
      attempt:     0,
      started_at:  null,
      completed_at: null,
      error:       null,
      cost:        0,
      tokens:      {},
      session_id:  null,
      summary:     null,   // Brief summary of what this step produced (for downstream context)
    })),
    total_cost:  0,
    error:       null,
  };
}

// ---------------------------------------------------------------------------
// Output artifact resolution
// ---------------------------------------------------------------------------
/**
 * Build an output context map from completed step outputs.
 * Used for template expansion in downstream steps.
 */
function buildOutputContext(runState, def) {
  const ctx = {};
  for (const stepState of runState.steps) {
    if (stepState.status !== "completed") continue;
    const stepDef = def.steps.find((s) => s.id === stepState.id);
    if (!stepDef) continue;
    ctx[stepState.id] = {};
    for (const out of stepDef.outputs || []) {
      if (out.artifact) ctx[stepState.id].artifact = out.artifact;
    }
  }
  return ctx;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------
/**
 * Validate a step's output artifacts after completion.
 * Returns { valid: boolean, error?: string }
 */
function validateOutputs(step, ctx) {
  for (const out of step.outputs || []) {
    if (!out.artifact || out.artifact === "N/A") continue;
    const artifact = expand(out.artifact, ctx);
    const absPath = resolve(PROJECT_ROOT, artifact);

    if (!existsSync(absPath)) {
      return { valid: false, error: `Output missing: ${artifact}` };
    }

    const validation = out.validation || "";

    // file_exists — just checks the file exists (already checked above)
    if (validation === "file_exists") continue;

    // json_valid — file must be valid JSON
    if (validation === "json_valid") {
      try {
        JSON.parse(readFileSync(absPath, "utf-8"));
      } catch (err) {
        return { valid: false, error: `${artifact} is not valid JSON: ${err.message}` };
      }
      continue;
    }

    // json_has_keys:key1,key2 — JSON object must have specific keys
    if (validation.startsWith("json_has_keys:")) {
      const requiredKeys = validation.split(":")[1].split(",").map(k => k.trim());
      try {
        const data = JSON.parse(readFileSync(absPath, "utf-8"));
        const missing = requiredKeys.filter(k => !(k in data));
        if (missing.length > 0) {
          return { valid: false, error: `${artifact} missing required keys: ${missing.join(", ")}` };
        }
      } catch (err) {
        return { valid: false, error: `${artifact} is not valid JSON: ${err.message}` };
      }
      continue;
    }

    if (validation.startsWith("json_array_min_length:")) {
      const minLen = parseInt(validation.split(":")[1], 10);
      try {
        const data = JSON.parse(readFileSync(absPath, "utf-8"));
        if (!Array.isArray(data) || data.length < minLen) {
          return { valid: false, error: `${artifact} must be a JSON array with ≥ ${minLen} items` };
        }
      } catch (err) {
        return { valid: false, error: `${artifact} is not valid JSON: ${err.message}` };
      }
    }

    if (validation.startsWith("directory_min_files:")) {
      const minFiles = parseInt(validation.split(":")[1], 10);
      try {
        const files = readdirSync(absPath).filter((f) => {
          try { return statSync(resolve(absPath, f)).isFile(); } catch { return false; }
        });
        if (files.length < minFiles) {
          return { valid: false, error: `${artifact} must contain ≥ ${minFiles} files, found ${files.length}` };
        }
      } catch (err) {
        return { valid: false, error: `Cannot read directory ${artifact}: ${err.message}` };
      }
    }
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// Model selection (re-uses same logic as run-pipeline.mjs)
// ---------------------------------------------------------------------------
const TIER_MODELS_CRON = {
  premium_thinking:   ["opencode-go/glm-5.1",          "github-copilot/claude-opus-4.6",  "openrouter:anthropic/claude-sonnet-4"],
  reasoning:          ["opencode-go/mimo-v2-pro",        "github-copilot/claude-sonnet-4",  "openrouter:openai/o4-mini"],
  standard:           ["opencode-go/kimi-k2.5",          "github-copilot/gpt-4.1",          "openrouter:openai/gpt-4.1-mini"],
  budget:             ["opencode-go/minimax-m2.7",        "github-copilot/gpt-4.1-mini",     "openrouter:openai/gpt-4.1-nano"],
  specialized_coding: ["opencode-go/kimi-k2.5",          "github-copilot/claude-sonnet-4",  "openrouter:qwen/qwen3-coder"],
  specialized_image:  ["opencode-go/gpt-image-1",        "github-copilot/gpt-image-1",       "openrouter:openai/gpt-image-1"],
};

const AGENT_TIERS_CRON = {
  "developer":           "specialized_coding",
  "content-writer":      "standard",
  "seo-specialist":      "standard",
  "data-analyst":        "reasoning",
  "social-media-manager":"standard",
  "devops-engineer":     "specialized_coding",
  "qa-engineer":         "specialized_coding",
  "product-manager":     "standard",
  "project-coordinator": "budget",
  "ui-ux-designer":      "standard",
  "image-creator":       "specialized_image",
  "video-creator":       "standard",
};

function parseModelStr(s) {
  if (!s) return { providerID: null, modelID: null };
  if (s.startsWith("openrouter:")) return { providerID: "openrouter", modelID: s.slice(11) };
  const i = s.indexOf("/");
  if (i === -1) return { providerID: null, modelID: s };
  return { providerID: s.slice(0, i), modelID: s.slice(i + 1) };
}

function detectAuth() {
  const paths = [
    resolve(process.env.HOME, ".local/share/opencode/auth.json"),
    resolve(process.env.HOME, ".config/opencode/auth.json"),
  ];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    try { return JSON.parse(readFileSync(p, "utf-8")); } catch { /* ignore */ }
  }
  return {};
}

function getModelForAgent(agentName) {
  if (CLI.model) return parseModelStr(CLI.model);
  const auth = detectAuth();
  const tier = AGENT_TIERS_CRON[agentName] || "standard";
  const models = TIER_MODELS_CRON[tier] || TIER_MODELS_CRON.standard;
  const priority = [
    { key: "opencode-go", index: 0 }, { key: "github-copilot", index: 1 }, { key: "openrouter", index: 2 },
  ];
  for (const p of priority) {
    const entry = auth[p.key];
    if (!entry) continue;
    const cred = entry.key || entry.access || "";
    if (cred.length < 10) continue;
    return parseModelStr(models[p.index]);
  }
  return parseModelStr(models[2]); // OpenRouter fallback
}

// ---------------------------------------------------------------------------
// Agent step execution (uses opencode SDK)
// ---------------------------------------------------------------------------
async function runAgentStep(client, step, ctx, runState) {
  const stepState = runState.steps.find((s) => s.id === step.id);
  const { providerID, modelID } = getModelForAgent(step.agent);

  // Build a focused prompt for this step
  const inputsList = (step.inputs || []).map((inp) => {
    const art = expand(inp.artifact || "", ctx);
    return art ? `  - ${art}` : null;
  }).filter(Boolean).join("\n");

  const outputsList = (step.outputs || []).map((out) => {
    const art = expand(out.artifact || "", ctx);
    return art ? `  - ${art} (format: ${out.format || "any"})` : null;
  }).filter(Boolean).join("\n");

  // Build context from completed previous steps in this run
  const prevStepsContext = runState.steps
    .filter((s) => s.status === "completed" && s.summary)
    .map((s) => `### ${s.name} (${s.id})\n${s.summary}`)
    .join("\n\n");

  const prompt = `# Cron Pipeline Step: ${step.name}

## Run Context
- Run ID: ${ctx.run.id}
- Run Index: ${ctx.run.index}
- Run Date: ${ctx.run.date}
${prevStepsContext ? `
## Previous Steps in This Run
The following steps have already completed in this pipeline run. Use their outputs as your inputs — do NOT use any files from prior runs.

${prevStepsContext}
` : ""}
## Your Task
${expand(step.description || step.name, ctx)}

## Input Artifacts
${inputsList || "  - (none — generate from scratch)"}

## Expected Output Artifacts
${outputsList || "  - (no specific output files required)"}

## Constraints
- Write all outputs to the EXACT paths listed above.
- Verify each output file exists after writing it.
- Work autonomously. Do NOT ask for clarification.
- Do NOT modify files outside the specified output paths.
- ONLY read input artifacts listed above. Do NOT read other files in runtime/cron/ from previous runs.`;

  logInfo(`  Prompt length: ${prompt.length} chars`);

  // Create a session
  const createResult = await client.session.create({ body: { title: `Cron: ${step.name}` } });
  if (createResult.error) {
    return { success: false, error: `Session create failed: ${JSON.stringify(createResult.error)}`, cost: 0 };
  }
  const sessionId = createResult.data.id;
  stepState.session_id = sessionId;
  saveState(runState);

  // Subscribe to SSE events
  const abort = new AbortController();
  let sseClient;
  try { sseClient = await client.event.subscribe({ signal: abort.signal }); }
  catch (err) { logWarn(`SSE failed, falling back to polling: ${err.message}`); sseClient = null; }

  let completed = false;
  let agentError = null;
  let cost = 0;
  let tokens = {};

  const eventLoop = sseClient ? (async () => {
    try {
      for await (const event of sseClient.stream) {
        const sid = event.properties?.sessionID;
        if (sid && sid !== sessionId) continue;
        switch (event.type) {
          case "session.idle":
          case "session.status":
            if (event.properties?.sessionID === sessionId) {
              const st = event.properties?.status;
              if (event.type === "session.idle" || st?.type === "idle") { completed = true; return; }
            }
            break;
          case "session.error":
            if (event.properties?.sessionID === sessionId || !event.properties?.sessionID) {
              agentError = event.properties?.error;
              completed = true;
              return;
            }
            break;
          case "message.updated": {
            const msg = event.properties?.info;
            if (msg?.sessionID === sessionId && msg?.role === "assistant") {
              if (msg.cost)   cost = msg.cost;
              if (msg.tokens) tokens = msg.tokens;
              if (msg.error)  agentError = msg.error;
            }
            break;
          }
          case "message.part.updated": {
            const part = event.properties?.part;
            if (part?.sessionID !== sessionId) break;
            if (part.type === "tool") {
              if (part.state?.status === "running")   logInfo(`    Tool: ${part.tool} — ${part.state.title || "running"}`);
              if (part.state?.status === "completed") logInfo(`    Tool done: ${part.tool}`);
            }
            if (part.type === "text" && CLI.verbose && event.properties?.delta) {
              process.stdout.write(event.properties.delta);
            }
            break;
          }
          case "permission.asked":
          case "permission.updated": {
            const perm = event.properties;
            if (perm?.sessionID === sessionId) {
              try {
                await client.postSessionIdPermissionsPermissionId({
                  path: { id: sessionId, permissionID: perm.id },
                  body: { response: "always" },
                });
              } catch { /* ignore */ }
            }
            break;
          }
        }
      }
    } catch (err) {
      if (err.name !== "AbortError" && !abort.signal.aborted) logWarn(`SSE ended: ${err.message}`);
    }
  })() : null;

  // Send prompt
  const promptBody = { parts: [{ type: "text", text: prompt }], agent: step.agent };
  if (providerID && modelID) promptBody.model = { providerID, modelID };

  const promptResult = await client.session.promptAsync({ path: { id: sessionId }, body: promptBody });
  if (promptResult.error) {
    abort.abort();
    return { success: false, error: `Prompt rejected: ${JSON.stringify(promptResult.error)}`, cost: 0, sessionId };
  }

  // Wait with timeout
  const timeoutMs = step.timeout_ms || CLI.timeoutMs;
  const timeoutPromise = new Promise((_, rej) =>
    setTimeout(() => rej(new Error("AGENT_TIMEOUT")), timeoutMs).unref?.()
  );

  try {
    if (eventLoop) await Promise.race([eventLoop, timeoutPromise]);
    else {
      // Polling fallback
      for (let i = 0; i < timeoutMs / 2000; i++) {
        await sleep(2000);
        const s = await client.session.status();
        const st = (s.data || {})[sessionId];
        if (st?.type === "idle") { completed = true; break; }
      }
    }
  } catch (err) {
    abort.abort();
    if (err.message === "AGENT_TIMEOUT") {
      try { await client.session.abort({ path: { id: sessionId } }); } catch { /* ignore */ }
      return { success: false, error: `Timed out after ${timeoutMs / 1000}s`, cost, tokens, sessionId };
    }
    throw err;
  }

  abort.abort();

  // Fetch final message and extract summary for downstream steps
  let summary = null;
  try {
    const msgs = await client.session.messages({ path: { id: sessionId } });
    const getInfo = (m) => m.info || m;
    const last = (msgs.data || []).filter((m) => getInfo(m).role === "assistant").pop();
    if (last) {
      const info = getInfo(last);
      if (info.cost)   cost = info.cost;
      if (info.tokens) tokens = info.tokens;
      if (info.error && !agentError) agentError = info.error;

      // Extract text parts from the last assistant message as a summary
      // This gives downstream steps context about what was produced
      const parts = info.parts || last.parts || [];
      const textParts = parts.filter((p) => p.type === "text").map((p) => p.text || p.content || "").filter(Boolean);
      if (textParts.length > 0) {
        // Take the last text part (usually the final summary) and truncate to keep prompts manageable
        const rawSummary = textParts[textParts.length - 1];
        summary = rawSummary.length > 2000 ? rawSummary.substring(0, 2000) + "\n...(truncated)" : rawSummary;
      }
    }
  } catch { /* best effort */ }

  if (agentError) {
    const errStr = `${agentError.name || "Error"}: ${agentError.data?.message || JSON.stringify(agentError)}`;
    return { success: false, error: errStr, cost, tokens, sessionId };
  }

  return { success: completed, cost, tokens, sessionId, summary };
}

// ---------------------------------------------------------------------------
// API step execution
// ---------------------------------------------------------------------------
async function runApiStep(step, ctx) {
  const method  = (step.method || "POST").toUpperCase();
  const url     = expand(step.url, ctx);
  const headers = {};
  for (const [k, v] of Object.entries(step.headers || {})) {
    headers[expand(k, ctx)] = expand(v, ctx);
  }
  let body = undefined;
  if (step.body_template) {
    body = expand(step.body_template, ctx);
  }

  logInfo(`  ${method} ${url}`);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), step.timeout_ms || 30000);

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body || undefined,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return { success: false, error: `HTTP ${res.status} ${res.statusText}: ${text.substring(0, 200)}` };
    }
    logSuccess(`  API responded: ${res.status}`);
    return { success: true, responseBody: text };
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === "AbortError") return { success: false, error: `API request timed out` };
    return { success: false, error: err.message };
  }
}

// ---------------------------------------------------------------------------
// Single step execution (with retries)
// ---------------------------------------------------------------------------
async function executeStep(client, stepDef, runState, ctx) {
  const stepState = runState.steps.find((s) => s.id === stepDef.id);
  const maxRetries = stepDef.retries ?? CLI.maxRetries;
  const onFailure  = stepDef.on_failure || "retry";

  stepState.status = "in_progress";
  stepState.started_at = new Date().toISOString();
  saveState(runState);

  let lastError = null;
  const maxAttempts = onFailure === "retry" ? maxRetries + 1 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    stepState.attempt = attempt;
    saveState(runState);

    logStep(`Step "${stepDef.name}" — attempt ${attempt}/${maxAttempts}`);

    let result;
    if (stepDef.type === "agent") {
      result = await runAgentStep(client, stepDef, ctx, runState);
    } else if (stepDef.type === "api") {
      result = await runApiStep(stepDef, ctx);
    } else {
      result = { success: false, error: `Unknown step type: "${stepDef.type}"` };
    }

    stepState.cost   = (stepState.cost || 0) + (result.cost || 0);
    stepState.tokens = result.tokens || stepState.tokens || {};

    if (result.success) {
      // For API steps, write responseBody to declared output artifacts
      if (stepDef.type === "api" && result.responseBody && stepDef.outputs?.length) {
        for (const out of stepDef.outputs) {
          if (out.artifact && out.artifact !== "N/A") {
            const outPath = resolve(PROJECT_ROOT, expand(out.artifact, ctx));
            const outDir = dirname(outPath);
            if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
            writeFileSync(outPath, result.responseBody, "utf-8");
          }
        }
      }

      // Validate outputs
      const validation = validateOutputs(stepDef, ctx);
      if (!validation.valid) {
        lastError = `Output validation failed: ${validation.error}`;
        logWarn(`  ${lastError}`);
        if (attempt < maxAttempts) {
          logWarn(`  Retrying step (${attempt + 1}/${maxAttempts})...`);
          continue;
        }
        break;
      }
      stepState.status       = "completed";
      stepState.completed_at = new Date().toISOString();
      stepState.error        = null;
      // Capture summary for downstream step context
      if (result.summary) {
        stepState.summary = result.summary;
      } else if (stepDef.type === "api") {
        // For API steps, generate a brief summary from the response
        const outputArtifacts = (stepDef.outputs || []).map((o) => o.artifact).filter(Boolean);
        stepState.summary = `API ${stepDef.method || "GET"} ${stepDef.url} succeeded. Output written to: ${outputArtifacts.join(", ") || "N/A"}`;
      }
      runState.total_cost    = (runState.total_cost || 0) + stepState.cost;
      saveState(runState);
      logSuccess(`Step "${stepDef.name}" completed ($${stepState.cost.toFixed(4)})`);
      return { success: true };
    } else {
      lastError = result.error || "Unknown error";
      logError(`  Step failed: ${lastError}`);
      if (attempt < maxAttempts) {
        logWarn(`  Retrying step (${attempt + 1}/${maxAttempts}) in 5s...`);
        await sleep(5000);
      }
    }
  }

  // All attempts failed
  stepState.status       = "failed";
  stepState.completed_at = new Date().toISOString();
  stepState.error        = lastError;
  runState.total_cost    = (runState.total_cost || 0) + stepState.cost;
  saveState(runState);

  return { success: false, error: lastError, onFailure };
}

// ---------------------------------------------------------------------------
// Single pipeline run
// ---------------------------------------------------------------------------
async function executePipelineRun(def, runIndex, opts = {}) {
  const { fromStepId = null } = opts;

  // Load or create run state
  let runState;
  const existing = loadState();
  if (existing && fromStepId && (existing.status === "in_progress" || existing.status === "failed")) {
    // Resuming a previous run from a specific step (works for in-progress and failed runs)
    runState = existing;
    logInfo(`Resuming run ${runState.run_id.substring(0, 8)} from step "${fromStepId}"`);

    // Restore input artifacts from the previous run's archive if they are missing
    const prevRunIdx = runState.run_index - 1;
    const prevArchiveDir = resolve(RUNS_DIR, String(prevRunIdx));
    if (existsSync(prevArchiveDir)) {
      for (const s of runState.steps) {
        if (s.status === "completed") continue;
        const stepDef = def.steps.find((d) => d.id === s.id);
        if (!stepDef) continue;
        for (const inp of stepDef.inputs || []) {
          const artPath = (typeof inp === "object" ? inp.artifact : inp);
          if (!artPath) continue;
          const absArtPath = resolve(PROJECT_ROOT, artPath);
          if (!existsSync(absArtPath)) {
            const archived = resolve(prevArchiveDir, basename(absArtPath));
            if (existsSync(archived)) {
              const outDir = dirname(absArtPath);
              if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
              copyFileSync(archived, absArtPath);
              logInfo(`Restored missing artifact: ${artPath} (from run #${prevRunIdx} archive)`);
            }
          }
        }
      }
    }

    // Mark all steps before fromStepId as completed (they ran in a prior attempt)
    // and reset steps from fromStepId onward so they re-execute
    let reached = false;
    for (const s of runState.steps) {
      if (s.id === fromStepId) reached = true;
      if (reached) {
        s.status = "pending";
        s.error = null;
        s.attempt = 0;
        s.started_at = null;
        s.completed_at = null;
        s.summary = null;
      } else {
        s.status = "completed";
        s.error = null;
      }
    }
    runState.status = "in_progress";
    runState.error = null;
  } else {
    // Archive artifacts from the previous run before starting a new one
    if (runIndex > 1) {
      archivePreviousRun(runIndex - 1);
    }
    // Clean any remaining stale artifacts (handles edge cases where archive
    // missed files, or artifacts from runs older than the immediately previous one)
    cleanArtifacts();
    runState = createRunState(def, runIndex);
    logInfo(`Starting run #${runIndex} — ${runState.run_id.substring(0, 8)}`);
  }

  saveState(runState);

  // Template expansion context (run-level)
  const runCtx = {
    id:    runState.run_id,
    index: runState.run_index,
    date:  runState.started_at.split("T")[0],
    time:  runState.started_at,
  };

  // Start opencode server once per run (shared by all agent steps)
  let client = null;
  let server = null;
  const hasAgentSteps = def.steps.some((s) => s.type === "agent");

  if (hasAgentSteps && !CLI.dryRun) {
    logStep("Starting opencode server...");
    try {
      server = await createOpencodeServer({
        port: CLI.port,
        timeout: 30000,
        config: { permission: "allow", ...(CLI.model ? { model: CLI.model } : {}) },
      });
      client = createOpencodeClient({ baseUrl: server.url, directory: PROJECT_ROOT });
      logSuccess(`Server started at ${server.url}`);
    } catch (err) {
      logError(`Failed to start opencode server: ${err.message}`);
      runState.status = "failed";
      runState.error = err.message;
      saveState(runState);
      return { success: false, error: err.message };
    }
  }

  let runSuccess = true;
  let exitReason = null;

  try {
    for (const stepDef of def.steps) {
      // Filter to specific step if --step was given
      if (CLI.stepOnly && stepDef.id !== CLI.stepOnly) {
        logInfo(`Skipping step "${stepDef.name}" (--step ${CLI.stepOnly})`);
        continue;
      }

      const stepState = runState.steps.find((s) => s.id === stepDef.id);

      // Skip already completed steps (crash recovery)
      if (stepState.status === "completed") {
        logInfo(`Step "${stepDef.name}" already completed — skipping`);
        continue;
      }

      // Check depends_on
      for (const dep of stepDef.depends_on || []) {
        const depState = runState.steps.find((s) => s.id === dep);
        if (!depState || depState.status !== "completed") {
          const msg = `Step "${stepDef.name}" depends on "${dep}" which is not completed`;
          logError(msg);
          stepState.status = "failed";
          stepState.error  = msg;
          saveState(runState);
          runSuccess = false;
          exitReason = msg;
          break;
        }
      }
      if (!runSuccess) break;

      // Build context (includes output artifacts from all completed steps)
      const outputCtx = buildOutputContext(runState, def);
      const ctx = { run: runCtx, outputs: outputCtx, env: process.env, projectRoot: PROJECT_ROOT };

      // Expand the step definition (resolve templates in all string fields)
      const expandedStep = expandStep(stepDef, ctx);
      runState.current_step = stepDef.id;
      saveState(runState);

      if (CLI.dryRun) {
        logInfo(`[DRY RUN] Would execute: ${stepDef.name} (type=${stepDef.type})`);
        stepState.status = "completed";
        continue;
      }

      // Execute
      const result = await executeStep(client, expandedStep, runState, ctx);

      if (!result.success) {
        const onFailure = result.onFailure || stepDef.on_failure || "stop";
        if (onFailure === "stop") {
          runSuccess = false;
          exitReason = `Step "${stepDef.name}" failed: ${result.error}`;
          break;
        } else if (onFailure === "continue") {
          logWarn(`Step "${stepDef.name}" failed but on_failure=continue — proceeding`);
          // Mark as failed but keep going
        }
        // "retry" is handled inside executeStep — if we reach here all retries failed
        // and on_failure was "retry" (which acts as "stop" after exhausting retries)
        if (onFailure === "retry") {
          runSuccess = false;
          exitReason = `Step "${stepDef.name}" failed after all retries: ${result.error}`;
          break;
        }
      }
    }
  } finally {
    // Shut down opencode server
    if (server) {
      logStep("Shutting down opencode server...");
      try { server.close(); } catch { /* ignore */ }
      await sleep(2000);
    }
  }

  // Finalize run state
  runState.status       = runSuccess ? "completed" : "failed";
  runState.current_step = null;
  runState.error        = exitReason || null;
  runState.completed_at = new Date().toISOString();
  saveState(runState);

  // Append to history
  appendHistory({
    run_id:       runState.run_id,
    run_index:    runState.run_index,
    started_at:   runState.started_at,
    completed_at: runState.completed_at,
    status:       runState.status,
    total_cost:   runState.total_cost,
    steps:        runState.steps.map((s) => ({ id: s.id, status: s.status, cost: s.cost, error: s.error, summary: s.summary || null })),
    error:        runState.error,
  });

  if (runSuccess) {
    logSuccess(`Run #${runIndex} completed — total cost: $${(runState.total_cost || 0).toFixed(4)}`);
  } else {
    logError(`Run #${runIndex} failed: ${exitReason}`);
  }

  if (CLI.json) {
    console.log(JSON.stringify({ success: runSuccess, run_id: runState.run_id, total_cost: runState.total_cost, error: exitReason }));
  }

  return { success: runSuccess, runState };
}

// ---------------------------------------------------------------------------
// Scheduler loop
// ---------------------------------------------------------------------------
async function runScheduler(def) {
  const history = loadHistory();
  let runIndex = history.runs.length + 1;
  const maxRuns = def.schedule?.max_runs ?? 0;

  logInfo(`Scheduler started. Pipeline: "${def.name}"`);
  logInfo(`Schedule: ${def.schedule?.type === "cron" ? def.schedule.cron : def.schedule?.interval || "immediate"}`);
  if (maxRuns > 0) logInfo(`Max runs: ${maxRuns}`);

  // Graceful shutdown
  let shuttingDown = false;
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      if (!shuttingDown) {
        shuttingDown = true;
        logWarn(`Received ${sig} — scheduler will stop after current run completes`);
      } else {
        process.exit(0);
      }
    });
  }

  while (true) {
    if (shuttingDown) {
      logInfo("Scheduler stopped.");
      break;
    }

    // Check pause
    if (isPaused(def)) {
      if (!CLI.json) console.log(c(C.yellow, "\n  Pipeline is paused. Set paused:false in PIPELINE_DEF.yml or run --resume.\n"));
      process.exit(2);
    }

    // Check max_runs
    if (maxRuns > 0 && runIndex > maxRuns) {
      logSuccess(`Reached max_runs (${maxRuns}). Scheduler stopping.`);
      break;
    }

    // Calculate wait time
    const lastHistory = loadHistory();
    const lastRun = lastHistory.runs[lastHistory.runs.length - 1];
    const lastRunAt = lastRun?.completed_at || lastRun?.started_at || null;
    const waitMs = msUntilNextRun(def, lastRunAt);

    if (waitMs > 0) {
      const waitSec = Math.ceil(waitMs / 1000);
      const nextAt = new Date(Date.now() + waitMs).toISOString();
      logInfo(`Next run in ${waitSec}s (at ${nextAt})`);

      // Sleep in 10s chunks so we can react to pause/shutdown
      const chunkMs = 10_000;
      let remaining = waitMs;
      while (remaining > 0 && !shuttingDown) {
        if (isPaused(def)) {
          logWarn("Pipeline paused while waiting for next run.");
          process.exit(2);
        }
        await sleep(Math.min(chunkMs, remaining));
        remaining -= chunkMs;
      }
      if (shuttingDown) break;
    }

    // Execute run
    logStep(`═══ Starting run #${runIndex} ═══`);
    await executePipelineRun(def, runIndex);
    runIndex++;
  }
}

// ---------------------------------------------------------------------------
// Status display
// ---------------------------------------------------------------------------
function printStatus(def) {
  const state   = loadState();
  const history = loadHistory();
  const paused  = isPaused(def);

  console.log(`\n${c(C.cyan + C.bold, "Cron Pipeline Status")}`);
  console.log(`Pipeline : ${def.name}`);
  console.log(`Mode     : ${def.mode || "cron"}`);
  console.log(`Schedule : ${def.schedule?.type === "cron" ? def.schedule.cron : def.schedule?.interval || "—"}`);
  console.log(`Paused   : ${paused ? c(C.yellow, "YES") : c(C.green, "no")}`);
  console.log(`Runs     : ${history.runs.length} total`);

  if (state) {
    console.log(`\n${c(C.bold, "Current / Last Run")}`);
    console.log(`  Run ID   : ${state.run_id}`);
    console.log(`  Run #    : ${state.run_index}`);
    console.log(`  Status   : ${state.status}`);
    console.log(`  Started  : ${state.started_at}`);
    if (state.completed_at) console.log(`  Ended    : ${state.completed_at}`);
    console.log(`  Cost     : $${(state.total_cost || 0).toFixed(4)}`);
    if (state.error) console.log(`  Error    : ${c(C.red, state.error)}`);
    console.log(`\n  Steps:`);
    for (const s of state.steps || []) {
      const icon = { completed: "✔", failed: "✖", in_progress: "▶", pending: "○", skipped: "—" }[s.status] || "?";
      const col  = { completed: C.green, failed: C.red, in_progress: C.cyan, pending: C.dim }[s.status] || "";
      console.log(`    ${c(col, icon)} ${s.name} — ${s.status}${s.error ? ` (${s.error.substring(0, 60)})` : ""}`);
    }
  }

  if (history.runs.length > 0) {
    console.log(`\n${c(C.bold, "Last 5 Runs")}`);
    for (const r of history.runs.slice(-5).reverse()) {
      const icon = r.status === "completed" ? c(C.green, "✔") : c(C.red, "✖");
      console.log(`  ${icon} #${r.run_index} ${r.started_at.substring(0, 16)} — ${r.status} ($${(r.total_cost || 0).toFixed(4)})`);
    }
  }
  console.log();
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
async function main() {
  // ---- Guard: refuse to run if this project is initialized in orchestrated mode ----
  const PROJECT_MODE_FILE = resolve(PROJECT_ROOT, "runtime/PROJECT_MODE.json");
  if (existsSync(PROJECT_MODE_FILE)) {
    try {
      const pm = JSON.parse(readFileSync(PROJECT_MODE_FILE, "utf-8"));
      if (pm.mode === "orchestrated") {
        logError("This project is configured in ORCHESTRATED mode.");
        logError("Use  node workflow/run-pipeline.mjs  to run the AI-planned pipeline.");
        process.exit(1);
      }
    } catch { /* malformed file — ignore and continue */ }
  }

  const def = loadPipelineDef();
  ensureCronDir();

  // Handle --pause / --resume
  if (CLI.pauseCmd) {
    writePause("user requested via --pause flag");
    logSuccess("Pipeline paused. No new runs will start.");
    logInfo("To resume: node workflow/cron-pipeline.mjs --resume");
    process.exit(0);
  }

  if (CLI.resumeCmd) {
    clearPause();
    // Also clear paused:true in the definition file if present
    if (def.paused) {
      logWarn("Note: the pipeline definition still has paused:true — edit cron/PIPELINE_DEF.yml to fully unpause.");
    }
    logSuccess("Pipeline resumed. Re-run without --resume to start the scheduler.");
    process.exit(0);
  }

  // Handle --status
  if (CLI.statusOnly) {
    printStatus(def);
    process.exit(0);
  }

  // Check pause before starting
  if (isPaused(def)) {
    logWarn("Pipeline is paused. Use --resume to unpause.");
    process.exit(2);
  }

  // Banner
  if (!CLI.json) {
    console.log(`
${c(C.cyan + C.bold, "╔════════════════════════════════════════════════════╗")}
${c(C.cyan + C.bold, "║   Cron Pipeline Runner                              ║")}
${c(C.cyan + C.bold, "║   scheduled · repeating · fault-tolerant            ║")}
${c(C.cyan + C.bold, "╚════════════════════════════════════════════════════╝")}
`);
    logInfo(`Pipeline  : ${def.name}`);
    logInfo(`Steps     : ${def.steps.length}`);
    logInfo(`Definition: ${DEF_PATH}`);
    if (CLI.dryRun) logWarn("DRY RUN — no agents will be executed");
  }

  // --run-once or --step: execute one run now and exit
  if (CLI.runOnce || CLI.stepOnly) {
    const history = loadHistory();
    const runIndex = history.runs.length + 1;
    const result = await executePipelineRun(def, runIndex, { fromStepId: CLI.fromStep });
    process.exit(result.success ? 0 : 1);
  }

  // Scheduler loop
  await runScheduler(def);
  process.exit(0);
}

main().catch((err) => {
  logError(`Fatal error: ${err.message}`);
  if (CLI.verbose) console.error(err.stack);
  process.exit(1);
});
