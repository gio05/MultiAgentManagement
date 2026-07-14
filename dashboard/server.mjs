/**
 * AGENT-TEAMS Dashboard — Backend Server
 *
 * Express REST API + WebSocket for real-time updates + File watchers.
 * Manages the pipeline runner as a child process.
 */

// Global error handlers to prevent server crashes
process.on("unhandledRejection", (reason, promise) => {
  console.error("[unhandledRejection]", reason);
  // Log it but don't crash — the server must stay alive
});
process.on("uncaughtException", (err) => {
  console.error("[uncaughtException]", err);
  // Log it but don't crash — the server must stay alive
});

import express from "express";
import cors from "cors";
import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { resolve, dirname, basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readFileSync,
  existsSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  statSync,
  cpSync,
  rmSync,
  renameSync,
} from "node:fs";
import { spawn, execSync } from "node:child_process";
import { watch } from "chokidar";
import yaml from "js-yaml";
import { homedir } from "node:os";
import { config as dotenvConfig } from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// PROJECT_ROOT should be the repo root (where templates/, cron/, runtime/ live).
// Walk up from __dirname to find a directory containing "templates/" as a reliable
// marker, rather than assuming __dirname is always one level down.
let PROJECT_ROOT = resolve(__dirname, "..");
for (let dir = __dirname; dir !== resolve(dir, ".."); dir = resolve(dir, "..")) {
  if (existsSync(resolve(dir, "templates"))) {
    PROJECT_ROOT = dir;
    break;
  }
}
console.log(`[server] PROJECT_ROOT resolved to: ${PROJECT_ROOT}`);
console.log(`[server] __dirname: ${__dirname}`);
console.log(`[server] PIPELINE_DEF path: ${resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml")}`);

const PORT = parseInt(process.env.DASHBOARD_PORT || "3001", 10);

// Auto-create config files from templates on first run (after fresh clone/pull)
const _envPath = resolve(PROJECT_ROOT, ".env");
const _envTemplatePath = resolve(PROJECT_ROOT, ".env.template");
if (!existsSync(_envPath) && existsSync(_envTemplatePath)) {
  copyFileSync(_envTemplatePath, _envPath);
}
const _ocConfigPath = resolve(PROJECT_ROOT, ".opencode/config.json");
const _ocConfigTemplate = resolve(PROJECT_ROOT, ".opencode/config.template.json");
if (!existsSync(_ocConfigPath) && existsSync(_ocConfigTemplate)) {
  const _ocDir = resolve(PROJECT_ROOT, ".opencode");
  if (!existsSync(_ocDir)) mkdirSync(_ocDir, { recursive: true });
  copyFileSync(_ocConfigTemplate, _ocConfigPath);
}
// Auto-create pipeline definition from template if missing
const _pipelinePath = resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml");
const _pipelineTemplate = resolve(PROJECT_ROOT, "templates/cron/PIPELINE_DEF.yml");
if (!existsSync(_pipelinePath) && existsSync(_pipelineTemplate)) {
  const _cronDir = resolve(PROJECT_ROOT, "cron");
  if (!existsSync(_cronDir)) mkdirSync(_cronDir, { recursive: true });
  copyFileSync(_pipelineTemplate, _pipelinePath);
}

// Load environment variables from .env at project root
dotenvConfig({ path: _envPath });

// Overlay per-project env (runtime/.project_env) into process.env so child
// processes (like opencode MCP servers) pick up project-specific credentials.
try {
  const _projEnvPath = resolve(PROJECT_ROOT, "runtime/.project_env");
  const _projEnvRaw = readFileSync(_projEnvPath, "utf-8");
  const _projEnvData = JSON.parse(_projEnvRaw);
  for (const [k, v] of Object.entries(_projEnvData)) {
    if (v) process.env[k] = v;
  }
} catch { /* no project env overlay — that's fine */ }

// ─── Authentication ─────────────────────────────────────────────────────────
// When DASHBOARD_TOKEN is set in .env, ALL API routes and WebSocket connections
// require a valid `Authorization: Bearer <token>` header (HTTP) or `?token=<token>`
// query parameter (WebSocket). If the token is empty/unset, auth is disabled.

const DASHBOARD_TOKEN = (process.env.DASHBOARD_TOKEN || "").trim() || null;

/** Express middleware: reject unauthenticated requests when token is configured */
function requireAuth(req, res, next) {
  if (!DASHBOARD_TOKEN) return next(); // Auth disabled

  const header = req.headers.authorization || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : null;
  const queryToken = req.query?.token || null;
  const token = bearer || queryToken;

  if (token === DASHBOARD_TOKEN) return next();

  return res.status(401).json({ error: "Unauthorized — invalid or missing token" });
}

// ─── OpenCode SDK (optional — for AI-powered input generation) ──────────────

const SDK_PATHS = [
  resolve(homedir(), ".opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
  resolve(homedir(), ".config/opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
];

let createOpencodeServer = null;
let createOpencodeClient = null;

const sdkPath = SDK_PATHS.find((p) => existsSync(p));
if (sdkPath) {
  try {
    const sdk = await import(sdkPath);
    createOpencodeServer = sdk.createOpencodeServer;
    createOpencodeClient = sdk.createOpencodeClient;
  } catch (err) {
    console.warn(`⚠ Could not load @opencode-ai/sdk: ${err.message}`);
  }
}

/** Provider → default model mapping */
const PROVIDER_DEFAULT_MODELS = {
  "github-copilot": "github-copilot/claude-opus-4.6",
  "opencode-go": "opencode-go/claude-sonnet-4",
  opencode: "opencode/claude-sonnet-4",
  openrouter: "openrouter/anthropic/claude-sonnet-4",
  anthropic: "anthropic/claude-sonnet-4-20250514",
  openai: "openai/gpt-4o",
};

/** Provider → available models for selection */
const PROVIDER_MODELS = {
  "github-copilot": [
    { id: "github-copilot/claude-opus-4.6", label: "Claude Opus 4.6" },
    { id: "github-copilot/claude-sonnet-4", label: "Claude Sonnet 4" },
    { id: "github-copilot/gpt-4o", label: "GPT-4o" },
  ],
  "opencode-go": [
    { id: "opencode-go/glm-5.1", label: "GLM-5.1" },
    { id: "opencode-go/glm-5", label: "GLM-5" },
    { id: "opencode-go/kimi-k2.6", label: "Kimi K2.6" },
    { id: "opencode-go/kimi-k2.5", label: "Kimi K2.5" },
    { id: "opencode-go/mimo-v2-pro", label: "MiMo-V2-Pro" },
    { id: "opencode-go/mimo-v2-omni", label: "MiMo-V2-Omni" },
    { id: "opencode-go/minimax-m2.7", label: "MiniMax M2.7" },
    { id: "opencode-go/minimax-m2.5", label: "MiniMax M2.5" },
    { id: "opencode-go/qwen3.6-plus", label: "Qwen3.6 Plus" },
    { id: "opencode-go/qwen3.5-plus", label: "Qwen3.5 Plus" },
  ],
  opencode: [
    { id: "opencode/claude-sonnet-4-20250514", label: "Claude Sonnet 4" },
    { id: "opencode/gpt-5.1-codex", label: "GPT 5.1 Codex" },
  ],
  openrouter: [
    { id: "openrouter/anthropic/claude-sonnet-4", label: "Claude Sonnet 4" },
    { id: "openrouter/anthropic/claude-opus-4", label: "Claude Opus 4" },
    { id: "openrouter/openai/gpt-4o", label: "GPT-4o" },
  ],
  anthropic: [
    { id: "anthropic/claude-sonnet-4-20250514", label: "Claude Sonnet 4" },
    { id: "anthropic/claude-opus-4-20250514", label: "Claude Opus 4" },
  ],
  openai: [
    { id: "openai/gpt-4o", label: "GPT-4o" },
    { id: "openai/gpt-5", label: "GPT-5" },
  ],
};

/** Human-readable labels for providers */
const PROVIDER_LABELS = {
  "github-copilot": "GitHub Copilot",
  "opencode-go": "OpenCode Go",
  opencode: "OpenCode Zen",
  openrouter: "OpenRouter",
  anthropic: "Anthropic",
  openai: "OpenAI",
};

const PROVIDER_DESCRIPTIONS = {
  "github-copilot": "GitHub Copilot subscription with Claude and GPT models",
  "opencode-go": "$5/mo — Curated open coding models (GLM, Kimi, Qwen, MiniMax, MiMo)",
  opencode: "OpenCode Zen subscription with Claude and GPT models",
  openrouter: "Access 200+ models through OpenRouter's unified API",
  anthropic: "Direct Anthropic API with Claude models",
  openai: "Direct OpenAI API with GPT models",
};

/** File path for persisting user's provider selection */
const PROVIDER_SELECTION_FILE = resolve(PROJECT_ROOT, "runtime/.provider_selection");

/** Save the user's chosen provider */
function saveProviderSelection(provider, model) {
  try {
    const dir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(PROVIDER_SELECTION_FILE, JSON.stringify({ provider, model: model || null, selectedAt: new Date().toISOString() }), "utf-8");
  } catch { /* best-effort */ }
}

/** Load the user's chosen provider (returns null if not set) */
function loadProviderSelection() {
  try {
    if (!existsSync(PROVIDER_SELECTION_FILE)) return null;
    const data = JSON.parse(readFileSync(PROVIDER_SELECTION_FILE, "utf-8"));
    return data?.provider || null;
  } catch { return null; }
}

/** Load the user's chosen model override within a provider */
function loadProviderModelSelection() {
  try {
    if (!existsSync(PROVIDER_SELECTION_FILE)) return null;
    const data = JSON.parse(readFileSync(PROVIDER_SELECTION_FILE, "utf-8"));
    return data?.model || null;
  } catch { return null; }
}

/** Detect ALL available LLM providers from opencode auth config */
function detectAvailableProviders() {
  const authPaths = [
    resolve(homedir(), ".local/share/opencode/auth.json"),
    resolve(homedir(), ".config/opencode/auth.json"),
  ];
  for (const authPath of authPaths) {
    try {
      if (!existsSync(authPath)) continue;
      const auth = JSON.parse(readFileSync(authPath, "utf-8"));
      const providers = Object.keys(auth).filter(
        (k) => auth[k]?.key || auth[k]?.type === "api" || auth[k]?.type === "oauth"
      );
      if (providers.length === 0) continue;
      return providers.map((p) => ({
        id: p,
        label: PROVIDER_LABELS[p] || p,
        description: PROVIDER_DESCRIPTIONS[p] || "",
        model: PROVIDER_DEFAULT_MODELS[p] || `${p}/default`,
        models: PROVIDER_MODELS[p] || [{ id: PROVIDER_DEFAULT_MODELS[p] || `${p}/default`, label: "Default" }],
        type: auth[p]?.type || (auth[p]?.key ? "api" : "unknown"),
      }));
    } catch { /* ignore */ }
  }
  return [];
}

/** Detect the best available LLM model from opencode auth config.
 *  Respects user's provider + model selection if set, otherwise uses preference order. */
function detectAvailableModel() {
  const providers = detectAvailableProviders();
  if (providers.length === 0) return null;

  const selectedProvider = loadProviderSelection();
  const selectedModel = loadProviderModelSelection();

  if (selectedProvider) {
    const match = providers.find((p) => p.id === selectedProvider);
    if (match) {
      // Use user's selected model within provider, or provider default
      const model = selectedModel && match.models.find((m) => m.id === selectedModel) ? selectedModel : match.model;
      return { provider: match.id, model };
    }
  }

  // Fall back to preference order
  const preferred = ["github-copilot", "opencode-go", "opencode", "anthropic", "openrouter", "openai"];
  const sorted = [...providers].sort((a, b) => {
    const ai = preferred.indexOf(a.id);
    const bi = preferred.indexOf(b.id);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  });
  const provider = sorted[0];
  return { provider: provider.id, model: provider.model };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Parse a natural-language pipeline description into discrete steps.
 *
 * Recognises:
 *   1. Numbered lists       ("1. Fetch data  2. Transform  3. Publish")
 *   2. Bullet/dash lists    ("- Fetch data\n- Transform\n- Publish")
 *   3. "then" / "next" / "after that" / "finally" connectors
 *   4. Comma-separated or semicolon-separated action clauses
 *   5. Sentence boundaries  (". " splitting, each treated as a step)
 *
 * Returns an array of { id, name, description } objects (always ≥ 1 step).
 */
function parseDescriptionIntoSteps(text) {
  const raw = text.trim();
  let fragments = [];

  // Strategy 1: Numbered list  — "1. Do X  2. Do Y" or "1) Do X\n2) Do Y"
  // We look for two or more numbered items in the text to confirm it's a list.
  const numberedItems = raw.match(/(?:^|\n|\s{2,})\s*(\d+)[\.\)]\s+/g);
  if (numberedItems && numberedItems.length >= 2) {
    fragments = raw
      .split(/(?:^|\n|\s{2,})\s*\d+[\.\)]\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // Strategy 2: Bullet / dash list  — "- Do X\n- Do Y" or "• Do X"
  if (fragments.length <= 1) {
    const bulletRe = /(?:^|\n)\s*[-•*]\s+/;
    if (bulletRe.test(raw)) {
      fragments = raw
        .split(/(?:^|\n)\s*[-•*]\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  // Strategy 3: "then" / "next" / "after that" / "finally" connectors
  if (fragments.length <= 1) {
    const connectorRe = /(?:,?\s*(?:then|next|after that|afterwards|finally|and then|subsequently|followed by)\s+)/i;
    if (connectorRe.test(raw)) {
      fragments = raw
        .split(connectorRe)
        .map((s) => s.trim().replace(/^,\s*/, ""))
        .filter(Boolean);
    }
  }

  // Strategy 4: Semicolons
  if (fragments.length <= 1 && raw.includes(";")) {
    fragments = raw
      .split(/;\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // Strategy 5: Sentence splitting (only if sentences look like actions)
  if (fragments.length <= 1) {
    const sentences = raw
      .split(/(?<=[.!])\s+/)
      .map((s) => s.trim().replace(/[.!]+$/, "").trim())
      .filter((s) => s.length > 10);
    if (sentences.length > 1) {
      fragments = sentences;
    }
  }

  // If still nothing, single step
  if (fragments.length === 0) {
    fragments = [raw];
  }

  // Clean fragments — remove leading connectors, trailing punctuation
  fragments = fragments.map((f) =>
    f.replace(/^(?:and|then|next|finally|also|afterwards)\s+/i, "")
      .replace(/[.,;!]+$/, "")
      .trim()
  ).filter((f) => f.length > 0);

  if (fragments.length === 0) {
    fragments = [raw];
  }

  // Convert to steps
  return fragments.map((frag, i) => {
    const idx = i + 1;
    // Build a short name: first ~60 chars, sentence-case, no trailing punct
    let name = frag.length > 60
      ? frag.substring(0, 57).replace(/\s+\S*$/, "") + "…"
      : frag;
    name = name.charAt(0).toUpperCase() + name.slice(1);
    name = name.replace(/[.,;:!]+$/, "");

    // Build an id from the name
    const id = `step_${idx}_${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .substring(0, 40)
      .replace(/_$/, "")}`;

    return { id, name, description: frag };
  });
}

function safeRead(filepath) {
  try {
    return readFileSync(filepath, "utf-8");
  } catch {
    return null;
  }
}

function safeJSON(filepath) {
  try {
    return JSON.parse(readFileSync(filepath, "utf-8"));
  } catch {
    return null;
  }
}

function fileExists(filepath) {
  try {
    return statSync(filepath).isFile();
  } catch {
    return false;
  }
}

// ─── Per-Project .env Support ───────────────────────────────────────────────
// Each project can have its own credentials stored in runtime/.project_env
// (a JSON file mapping ENV_VAR_NAME → value). These overlay the global .env
// so project-specific MCP keys are isolated while global keys persist.

const PROJECT_ENV_FILE = ".project_env";
const PROJECT_ENV_PATH = () => resolve(PROJECT_ROOT, "runtime", PROJECT_ENV_FILE);

/** Read the per-project env overlay (returns {} if none exists) */
function readProjectEnv() {
  return safeJSON(PROJECT_ENV_PATH()) || {};
}

/** Write the per-project env overlay (JSON file) */
function writeProjectEnv(envMap) {
  const runtimeDir = resolve(PROJECT_ROOT, "runtime");
  if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(PROJECT_ENV_PATH(), JSON.stringify(envMap, null, 2) + "\n", "utf-8");
}

/**
 * Build a merged env map: global .env overlaid with per-project env.
 * Returns { VAR_NAME: value } for all non-empty values.
 */
function getMergedEnv() {
  const merged = {};
  // 1) Parse global .env
  const globalEnv = safeRead(resolve(PROJECT_ROOT, ".env"));
  if (globalEnv) {
    for (const line of globalEnv.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx < 1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (val) merged[key] = val;
    }
  }
  // 2) Overlay per-project env (takes precedence)
  const projectEnv = readProjectEnv();
  for (const [key, val] of Object.entries(projectEnv)) {
    if (val) {
      merged[key] = val;
    } else {
      // Empty string in project env means "explicitly unset for this project"
      delete merged[key];
    }
  }
  return merged;
}

// ─── MCP Business Area Presets ──────────────────────────────────────────────
// Organize MCP servers by business function for easy discovery and activation.

const MCP_PRESETS = [
  {
    id: "marketing",
    name: "Marketing",
    description: "Content creation, SEO, social media, analytics, web research, and email campaigns",
    icon: "megaphone",
    servers: ["brave-search", "wordpress", "contentful", "buffer", "twitter", "instagram", "linkedin", "meta-ads", "youtube", "mailchimp", "mailtrap", "google-analytics", "google-search-console", "umami", "dataforseo", "serpstat", "fetch"],
  },
  {
    id: "social-media",
    name: "Social Media",
    description: "Post, schedule, and manage content across all major social platforms",
    icon: "share-2",
    servers: ["twitter", "instagram", "linkedin", "youtube", "buffer", "meta-ads", "placid"],
  },
  {
    id: "video-media",
    name: "Video & Media",
    description: "AI video generation, image creation, and media processing for social content",
    icon: "video",
    servers: ["runway", "minimax", "replicate", "recraft", "placid", "youtube"],
  },
  {
    id: "software-development",
    name: "Software Development",
    description: "Version control, databases, deployment, monitoring, testing, and AI reasoning",
    icon: "code",
    servers: ["github", "gitlab", "filesystem", "postgres", "sqlite", "supabase", "mysql", "sentry", "vercel", "cloudflare", "puppeteer", "playwright", "memory", "sequential-thinking"],
  },
  {
    id: "finances",
    name: "Finances",
    description: "Payment processing and financial data management",
    icon: "dollar-sign",
    servers: ["stripe", "postgres", "supabase"],
  },
  {
    id: "design",
    name: "Design",
    description: "UI/UX design tools, image generation, brand assets, and browser-based testing",
    icon: "palette",
    servers: ["figma", "recraft", "placid", "photopea", "puppeteer", "playwright"],
  },
  {
    id: "email-marketing",
    name: "Email Marketing",
    description: "Email campaigns, transactional emails, audiences, and automation",
    icon: "mail",
    servers: ["mailchimp", "mailtrap"],
  },
  {
    id: "seo-analytics",
    name: "SEO & Analytics",
    description: "Search engine optimization, keyword research, SERP analysis, and web analytics",
    icon: "bar-chart-3",
    servers: ["google-search-console", "google-analytics", "umami", "dataforseo", "serpstat", "brave-search"],
  },
  {
    id: "content-management",
    name: "Content Management",
    description: "CMS platforms for publishing blogs, pages, forums, and documentation",
    icon: "file-text",
    servers: ["wordpress", "contentful", "discourse", "notion"],
  },
  {
    id: "communication",
    name: "Communication",
    description: "Team messaging, project management, and documentation",
    icon: "message-circle",
    servers: ["slack", "linear", "notion"],
  },
  {
    id: "ai-reasoning",
    name: "AI & Reasoning",
    description: "Persistent memory and step-by-step reasoning (recommended for all projects)",
    icon: "brain",
    servers: ["memory", "sequential-thinking"],
  },
];

// ─── Parsers ────────────────────────────────────────────────────────────────

/** Parse tasks from pipeline/PLAN.md YAML code blocks */
function parsePlanTasks(planContent) {
  if (!planContent) return [];
  const tasks = [];
  const yamlBlockRe = /```ya?ml\s*\n([\s\S]*?)```/gi;
  let match;
  while ((match = yamlBlockRe.exec(planContent)) !== null) {
    try {
      const block = match[1];
      const parsed = yaml.load(block);
      if (parsed && parsed.task_id) {
        tasks.push({
          task_id: parsed.task_id,
          title: parsed.title || "",
          description: parsed.description || "",
          requirement_ids: parsed.requirement_ids || [],
          assigned_agent: parsed.assigned_agent || "",
          interaction_mode: parsed.interaction_mode || "autonomous",
          inputs: parsed.inputs || [],
          outputs: parsed.outputs || [],
          dependencies: parsed.dependencies || [],
          tools: parsed.tools || [],
          skills: parsed.skills || [],
          effort: parsed.effort || "",
          priority: parsed.priority || "",
          startDate: parsed.startDate || "immediate",
          acceptance_criteria: parsed.acceptance_criteria || [],
          failure_action: parsed.failure_action || "",
        });
      }
    } catch {
      /* skip malformed yaml blocks */
    }
  }
  return tasks;
}

/** Parse plan metadata from pipeline/PLAN.md */
function parsePlanMeta(planContent) {
  if (!planContent) return null;
  const extract = (label) => {
    const re = new RegExp(`-\\s*\\*\\*${label}\\*\\*\\s*:\\s*(.+)`, "i");
    const m = planContent.match(re);
    return m ? m[1].trim() : "";
  };
  return {
    projectName: extract("Project Name"),
    objective: extract("Objective"),
    totalPhases: extract("Total Phases"),
    totalTasks: extract("Total Tasks"),
    estimatedDuration: extract("Estimated Duration"),
    projectSize: extract("Project Size"),
    status: planContent.match(/>\s*\*\*Status\*\*:\s*(.+)/)?.[1]?.trim() || "",
  };
}

/** Parse runtime/STATE.md */
function parseState(stateContent) {
  if (!stateContent)
    return {
      currentTask: "",
      systemHealth: "UNKNOWN",
      completedTasks: [],
      pendingTasks: [],
      blockedTasks: [],
      failedTasks: [],
      humanRequired: [],
      knownIssues: [],
      lastUpdated: "",
    };

  const extract = (label) => {
    const re = new RegExp(`-\\s*\\*\\*${label}\\*\\*\\s*:\\s*(.+)`, "i");
    const m = stateContent.match(re);
    return m ? m[1].trim() : "";
  };

  // Extract task ID lists from sections
  const extractTaskList = (sectionName) => {
    const sectionRe = new RegExp(
      `###?\\s*${sectionName}[\\s\\S]*?(?=###?\\s|---\\s|$)`,
      "i"
    );
    const section = stateContent.match(sectionRe);
    if (!section) return [];
    const ids = [];
    const idRe = /P\d+\.\d+\.\d+/g;
    let m;
    while ((m = idRe.exec(section[0])) !== null) ids.push(m[0]);
    return [...new Set(ids)];
  };

  // Extract blocked tasks with reasons from table
  const extractBlockedTable = () => {
    const rows = [];
    const tableRe =
      /\|\s*(P\d+\.\d+\.\d+)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|/g;
    const blockedSection = stateContent.match(
      /###?\s*Blocked\s*Tasks[\s\S]*?(?=###?\s|---\s|$)/i
    );
    if (!blockedSection) return rows;
    let m;
    while ((m = tableRe.exec(blockedSection[0])) !== null) {
      rows.push({
        taskId: m[1].trim(),
        blockedBy: m[2].trim(),
        reason: m[3].trim(),
      });
    }
    return rows;
  };

  // Extract failed tasks with reasons
  const extractFailedTable = () => {
    const rows = [];
    const tableRe =
      /\|\s*(P\d+\.\d+\.\d+)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|/g;
    const failedSection = stateContent.match(
      /###?\s*Failed\s*Tasks[\s\S]*?(?=###?\s|---\s|$)/i
    );
    if (!failedSection) return rows;
    let m;
    while ((m = tableRe.exec(failedSection[0])) !== null) {
      rows.push({
        taskId: m[1].trim(),
        failureReason: m[2].trim(),
        actionTaken: m[3].trim(),
      });
    }
    return rows;
  };

  // Extract HUMAN REQUIRED markers
  const humanRequired = [];
  const hrRe = /⚠️\s*HUMAN\s*REQUIRED\s*:\s*(.+)/gi;
  let hrM;
  while ((hrM = hrRe.exec(stateContent)) !== null) {
    humanRequired.push(hrM[1].trim());
  }

  // Extract known issues
  const knownIssues = [];
  const issueSection = stateContent.match(
    /##\s*Known\s*Issues[\s\S]*?(?=\n##\s|---\s|$)/i
  );
  if (issueSection) {
    const issueRe =
      /\|\s*([^|]+)\s*\|\s*([^|]+)\s*\|\s*([^|]+)\s*\|\s*([^|]+)\s*\|/g;
    let im;
    while ((im = issueRe.exec(issueSection[0])) !== null) {
      const issue = im[1].trim();
      if (issue && issue !== "Issue" && issue !== "---" && issue.length > 0) {
        knownIssues.push({
          issue,
          severity: im[2].trim(),
          status: im[3].trim(),
          resolution: im[4].trim(),
        });
      }
    }
  }

  return {
    currentTask: extract("Current Task"),
    systemHealth: extract("System Health") || "UNKNOWN",
    completedTasks: extractTaskList("Completed Tasks"),
    pendingTasks: extractTaskList("Pending Tasks"),
    blockedTasks: extractBlockedTable(),
    failedTasks: extractFailedTable(),
    humanRequired,
    knownIssues,
    lastUpdated: extract("Timestamp"),
  };
}

/** Parse runtime/PROGRESS.md */
function parseProgress(progressContent) {
  if (!progressContent)
    return {
      totalTasks: 0,
      completed: 0,
      failed: 0,
      blocked: 0,
      skipped: 0,
      remaining: 0,
      percentComplete: 0,
      phases: [],
      currentPhase: "",
      activeTask: "",
      lastCompleted: "",
      lastUpdated: "",
      velocity: { today: 0, avgPerSession: 0, estimatedRemaining: "" },
    };

  const extractMetric = (label) => {
    const re = new RegExp(`\\|\\s*${label}\\s*\\|\\s*(\\d+)`, "i");
    const m = progressContent.match(re);
    return m ? parseInt(m[1], 10) : 0;
  };

  const percentMatch = progressContent.match(
    /\|\s*%\s*Complete\s*\|\s*(\d+)%/i
  );
  const percent = percentMatch ? parseInt(percentMatch[1], 10) : 0;

  // Parse phase progress table
  const phases = [];
  const phaseRe =
    /\|\s*(Phase\s*\d+[^|]*)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*([^|]+)\s*\|/gi;
  let pm;
  while ((pm = phaseRe.exec(progressContent)) !== null) {
    phases.push({
      name: pm[1].trim(),
      totalTasks: parseInt(pm[2]),
      completed: parseInt(pm[3]),
      failed: parseInt(pm[4]),
      blocked: parseInt(pm[5]),
      status: pm[6].trim(),
    });
  }

  const extract = (label) => {
    const re = new RegExp(`-\\s*\\*\\*${label}\\*\\*\\s*:\\s*(.+)`, "i");
    const m = progressContent.match(re);
    return m ? m[1].trim() : "";
  };

  return {
    totalTasks: extractMetric("Total Tasks"),
    completed: extractMetric("Completed"),
    failed: extractMetric("Failed"),
    blocked: extractMetric("Blocked"),
    skipped: extractMetric("Skipped"),
    remaining: extractMetric("Remaining"),
    percentComplete: percent,
    phases,
    currentPhase: extract("Current Phase"),
    activeTask: extract("Active Task"),
    lastCompleted: extract("Last Completed"),
    lastUpdated: extract("Last Updated"),
    velocity: {
      today: parseInt(
        progressContent.match(
          /Tasks\s*completed\s*today\s*:\s*(\d+)/i
        )?.[1] || "0"
      ),
      avgPerSession: parseInt(
        progressContent.match(
          /Average\s*tasks\s*per\s*session\s*:\s*(\d+)/i
        )?.[1] || "0"
      ),
      estimatedRemaining:
        progressContent.match(
          /Estimated\s*remaining\s*sessions\s*:\s*(.+)/i
        )?.[1] || "",
    },
  };
}

/** Parse runtime/TODO.md execution log */
function parseTodoLog(todoContent) {
  if (!todoContent) return [];
  const entries = [];
  const rowRe =
    /\|\s*(P\d+\.\d+\.\d+)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|/g;
  let m;
  while ((m = rowRe.exec(todoContent)) !== null) {
    const taskId = m[1].trim();
    if (taskId === "Task ID" || taskId.startsWith("---")) continue;
    entries.push({
      taskId,
      title: m[2].trim(),
      status: m[3].trim().toLowerCase(),
      agent: m[4].trim(),
      result: m[5].trim(),
    });
  }
  return entries;
}

/** Parse agent files from .opencode/agent/*.md */
function parseAgents() {
  const agentDir = resolve(PROJECT_ROOT, ".opencode/agent");
  if (!existsSync(agentDir)) return [];

  const rosterContent = safeRead(
    resolve(PROJECT_ROOT, "templates/AGENT_ROSTER.md")
  );

  const files = readdirSync(agentDir).filter((f) => f.endsWith(".md"));
  return files.map((file) => {
    const content = safeRead(resolve(agentDir, file));
    const name = basename(file, ".md");

    // Extract first line as title (usually "You are the **Agent Name**...")
    const titleMatch = content?.match(/\*\*(.+?)\*\*/);
    const title = titleMatch
      ? titleMatch[1].replace(/\s*Agent\s*$/i, "")
      : name;

    // Extract role from first paragraph
    const roleMatch = content?.match(
      /(?:You are|Your mission is)[^.]*\.\s*([^.]+\.)/i
    );
    const role = roleMatch ? roleMatch[1].trim() : "";

    // Get model and cost from roster
    let model = "";
    let costIn = "";
    let costOut = "";
    let tier = "";
    if (rosterContent) {
      // Look for this agent in the roster tables
      const namePattern = name.replace(/-/g, "[\\s-]");
      const rosterRe = new RegExp(
        "\\|[^|]*" + namePattern + "[^|]*\\.md[^|]*\\|[^|]*\\|[^|]*\\|\\s*`([^`]+)`\\s*\\|\\s*([^|]+)\\|",
        "i"
      );
      const rm = rosterContent.match(rosterRe);
      if (rm) {
        model = rm[1].trim();
        costIn = rm[2].trim();
      }
    }

    // Extract MCP tools
    const mcpMatch = content?.match(
      /\*\*MCP\s*Tools\*\*(?:\s*\([^)]*\))?\s*[:=]\s*(.+)/i
    );
    const mcpTools = mcpMatch
      ? mcpMatch[1]
          .split(/[,—]/)
          .map((t) =>
            t
              .replace(/\*\*/g, "")
              .replace(/`/g, "")
              .trim()
              .split(/\s*[-–]\s*/)[0]
              .trim()
          )
          .filter(Boolean)
      : [];

    // Extract CLI tools
    const cliMatch = content?.match(
      /\*\*CLI\s*Tools\*\*\s*[:=]\s*(.+)/i
    );
    const cliTools = cliMatch
      ? cliMatch[1]
          .split(/[,]/)
          .map((t) => t.replace(/`/g, "").trim())
          .filter(Boolean)
      : [];

    // Determine if pipeline or execution agent
    const pipelineAgents = [
      "requirements-completer",
      "granular-project-planner",
      "planner-audit-reviewer",
      "plan-refiner",
      "workflow-orchestrator",
      "project-supervisor",
      "meta-evaluator",
      "meta-learning-strategist",
      "agent-creator",
    ];
    const type = pipelineAgents.includes(name) ? "pipeline" : "execution";

    return {
      id: name,
      file: file,
      title,
      role,
      type,
      model,
      mcpTools,
      cliTools,
    };
  });
}

/** Parse MCP servers from TOOLS_REGISTRY.md (uses merged global + project env) */
function parseMcpServers() {
  const content = safeRead(
    resolve(PROJECT_ROOT, "templates/TOOLS_REGISTRY.md")
  );
  if (!content) return [];

  // Build merged env map (global .env + per-project overlay)
  const mergedEnv = getMergedEnv();

  // Read per-project MCP config (which servers are enabled/disabled)
  const projectMcpConfig = safeJSON(resolve(PROJECT_ROOT, "runtime/.mcp_config")) || {};

  const servers = [];
  // Parse MCP server tables: | Tool ID | Package | Purpose | Required Credentials | Config Key |
  const tableRe =
    /\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*([^|]+)\s*\|\s*([^|]+)\s*\|\s*`([^`]+)`\s*\|/g;
  let m;
  while ((m = tableRe.exec(content)) !== null) {
    const toolId = m[1].trim();
    const pkg = m[2].trim();
    const purpose = m[3].trim();
    const creds = m[4].trim();
    const configKey = m[5].trim();

    // Parse required credentials list
    const credsList = creds
      .split(/[,]/)
      .map((c) => c.replace(/`/g, "").trim())
      .filter((c) => c && c !== "None" && c !== "None (local storage)" && c !== "None (file path)" && c !== "None (uses local Chrome)" && c !== "None (uses local browsers)" && c !== "None (path-scoped)");

    // Check if credentials are configured using merged env (global + project overlay)
    const configured = credsList.length === 0
      ? true
      : credsList.every((c) => !!mergedEnv[c]);

    // Find which presets this server belongs to
    const areas = MCP_PRESETS
      .filter((p) => p.servers.includes(toolId))
      .map((p) => p.id);

    // Check if server is enabled for current project (default: all enabled)
    const enabled = projectMcpConfig[toolId] !== false;

    servers.push({
      toolId,
      package: pkg,
      purpose,
      requiredCredentials: credsList,
      configKey,
      configured,
      areas,
      enabled,
    });
  }
  return servers;
}

/** Merge plan tasks with runtime status to determine Kanban column */
function resolveTaskStatuses(tasks, state) {
  const completedIds = new Set(state.completedTasks || []);
  const pendingIds = new Set(state.pendingTasks || []);
  const blockedIds = new Set(
    (state.blockedTasks || []).map((b) => b.taskId || b)
  );
  const failedIds = new Set(
    (state.failedTasks || []).map((f) => f.taskId || f)
  );
  const currentTask = state.currentTask || "";

  return tasks.map((task) => {
    let status = "backlog";

    if (completedIds.has(task.task_id)) {
      status = "done";
    } else if (failedIds.has(task.task_id)) {
      status = "failed";
    } else if (blockedIds.has(task.task_id)) {
      status = "blocked";
    } else if (currentTask.includes(task.task_id)) {
      status = "in_progress";
    } else if (pendingIds.has(task.task_id)) {
      // Check if all dependencies are completed
      const deps = task.dependencies || [];
      const allDepsDone =
        deps.length === 0 || deps.every((d) => completedIds.has(d));
      status = allDepsDone ? "ready" : "backlog";
    }

    // Get blocked reason if blocked
    const blockedInfo = (state.blockedTasks || []).find(
      (b) => (b.taskId || b) === task.task_id
    );
    const failedInfo = (state.failedTasks || []).find(
      (f) => (f.taskId || f) === task.task_id
    );

    return {
      ...task,
      status,
      blockedReason: blockedInfo?.reason || null,
      blockedBy: blockedInfo?.blockedBy || null,
      failureReason: failedInfo?.failureReason || null,
    };
  });
}

// ─── Data Loaders ───────────────────────────────────────────────────────────

function loadFullState() {
  const planContent = safeRead(resolve(PROJECT_ROOT, "pipeline/PLAN.md"));
  const stateContent = safeRead(resolve(PROJECT_ROOT, "runtime/STATE.md"));
  const progressContent = safeRead(
    resolve(PROJECT_ROOT, "runtime/PROGRESS.md")
  );
  const todoContent = safeRead(resolve(PROJECT_ROOT, "runtime/TODO.md"));
  const pipelineRun = safeJSON(
    resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json")
  );

  const planMeta = parsePlanMeta(planContent);
  const rawTasks = parsePlanTasks(planContent);
  const state = parseState(stateContent);
  const progress = parseProgress(progressContent);
  const todoLog = parseTodoLog(todoContent);
  const tasks = resolveTaskStatuses(rawTasks, state);

  const result = {
    pipeline: pipelineRun,
    plan: planMeta,
    tasks,
    state,
    progress,
    todoLog,
    hasPlan: !!planContent && rawTasks.length > 0,
    hasState: !!stateContent && stateContent.length > 50,
    projectMode: getProjectMode(),
  };

  // Include cron-specific state when in cron mode
  if (result.projectMode === "cron") {
    const rawCronState = loadCronState();
    const cronPause = loadCronPause();
    const history = loadCronHistory();
    const def = loadCronDefinition();

    // Compute summary fields the frontend expects
    const totalRuns = history.length;
    const lastEntry = history[history.length - 1] || null;
    const lastRunAt = lastEntry?.completed_at || lastEntry?.started_at || null;

    let nextRunAt = null;
    if (cronSchedulerRunning && def && !(cronPause?.paused)) {
      try {
        const waitMs = cronMsUntilNextRun(def, lastRunAt);
        if (waitMs > 0) nextRunAt = new Date(Date.now() + waitMs).toISOString();
      } catch { /* ignore */ }
    }

    // Build cronState without circular references — currentRun is a separate
    // shallow copy so the frontend doesn't receive duplicated/nested data.
    if (rawCronState) {
      const isRunning = rawCronState.status === "in_progress";
      result.cronState = {
        status: rawCronState.status,
        run_id: rawCronState.run_id,
        pipeline: rawCronState.pipeline,
        started_at: rawCronState.started_at,
        completed_at: rawCronState.completed_at || null,
        error: rawCronState.error || null,
        total_cost: rawCronState.total_cost || 0,
        steps: rawCronState.steps || [],
        current_step: rawCronState.current_step || null,
        totalRuns,
        lastRunAt,
        nextRunAt,
        currentRun: isRunning ? {
          run_id: rawCronState.run_id,
          status: rawCronState.status,
          started_at: rawCronState.started_at,
          current_step: rawCronState.current_step,
          steps: rawCronState.steps,
          total_cost: rawCronState.total_cost || 0,
        } : null,
      };
    } else {
      result.cronState = { totalRuns, lastRunAt, nextRunAt, currentRun: null, status: null, steps: [] };
    }

    result.cronPaused = cronPause?.paused === true;
    result.cronRunning = cronSchedulerRunning;
    result.cronDefinition = def ? { name: def.name, description: def.description, user_description: def.user_description || null, schedule: def.schedule, steps: def.steps?.map(s => ({ id: s.id, name: s.name, type: s.type, agent: s.agent, description: s.description, depends_on: s.depends_on || [] })) || [] } : null;
  }

  return result;
}

// ─── Input File Helpers ─────────────────────────────────────────────────────

const INPUT_DIR = resolve(PROJECT_ROOT, "input");
const TEMPLATE_INPUT_DIR = resolve(PROJECT_ROOT, "templates/input");

/** The 4 known input files and their metadata */
const INPUT_FILES = [
  { filename: "GOAL.md", label: "Project Goal", required: true },
  { filename: "RESOURCES.md", label: "Resources & Tools", required: true },
  { filename: "CONSTRAINTS.md", label: "Constraints", required: false },
  { filename: "REFERENCES.md", label: "References", required: false },
];

/** Check if a file has substantive content (not just the blank template) */
function fileHasContent(filepath) {
  const content = safeRead(filepath);
  if (!content || content.trim().length === 0) return false;
  // Compare against template — if identical to template, it's unfilled
  const filename = basename(filepath);
  const templatePath = resolve(TEMPLATE_INPUT_DIR, filename);
  const template = safeRead(templatePath);
  if (template && content.trim() === template.trim()) return false;
  // Also check: if ALL lines are either blank, headings, comments (> or <!--), or ---, it's empty
  const lines = content.split("\n");
  const hasUserContent = lines.some((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("#")) return false;
    if (trimmed.startsWith(">")) return false;
    if (trimmed.startsWith("<!--") || trimmed.startsWith("-->")) return false;
    if (trimmed === "---") return false;
    if (trimmed.startsWith("- **") && trimmed.endsWith("**:")) return false;
    return true;
  });
  return hasUserContent;
}

/** Load input files status */
function loadInputStatus() {
  return INPUT_FILES.map(({ filename, label, required }) => {
    const filepath = resolve(INPUT_DIR, filename);
    const exists = fileExists(filepath);
    const filled = exists && fileHasContent(filepath);
    return { filename, label, required, exists, filled };
  });
}

// ─── Project Mode ───────────────────────────────────────────────────────────
// Returns "orchestrated" (default) or "cron" based on runtime/PROJECT_MODE.json.

function getProjectMode() {
  const modeFile = resolve(PROJECT_ROOT, "runtime/PROJECT_MODE.json");
  const data = safeJSON(modeFile);
  return data?.mode || "orchestrated";
}

/** Load cron pipeline STATE.json (current/last run status) */
function loadCronState() {
  return safeJSON(resolve(PROJECT_ROOT, "runtime/cron/STATE.json"));
}

/** Load cron pipeline HISTORY.json (run history) */
function loadCronHistory() {
  const data = safeJSON(resolve(PROJECT_ROOT, "runtime/cron/HISTORY.json"));
  return Array.isArray(data) ? data : data?.runs || [];
}

/** Load cron PAUSE.json */
function loadCronPause() {
  return safeJSON(resolve(PROJECT_ROOT, "runtime/cron/PAUSE.json"));
}

/** Load cron pipeline definition YAML — auto-restores from template if missing */
function loadCronDefinition() {
  const defPath = resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml");
  if (!existsSync(defPath)) {
    const templatePath = resolve(PROJECT_ROOT, "templates/cron/PIPELINE_DEF.yml");
    if (existsSync(templatePath)) {
      const cronDir = resolve(PROJECT_ROOT, "cron");
      if (!existsSync(cronDir)) mkdirSync(cronDir, { recursive: true });
      copyFileSync(templatePath, defPath);
    }
  }
  const content = safeRead(defPath);
  if (!content) return null;
  try {
    return yaml.load(content);
  } catch {
    return null;
  }
}

/** Ensure cron/PIPELINE_DEF.yml exists — returns false only if no template available */
function ensureCronDefinition() {
  const defPath = resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml");
  if (existsSync(defPath)) return true;
  const templatePath = resolve(PROJECT_ROOT, "templates/cron/PIPELINE_DEF.yml");
  if (!existsSync(templatePath)) return false;
  const cronDir = resolve(PROJECT_ROOT, "cron");
  if (!existsSync(cronDir)) mkdirSync(cronDir, { recursive: true });
  copyFileSync(templatePath, defPath);
  return true;
}

// ─── Pipeline Process Manager ───────────────────────────────────────────────

let pipelineProcess = null;
let pipelineLogs = [];
let pipelineStarting = false; // H7: mutex flag to prevent concurrent startPipeline() races
let archiveInProgress = false; // M7: suppress watcher broadcasts during archive reset
const MAX_LOG_LINES = 500;

// Strip ANSI escape sequences (colors, cursor movement, etc.) from strings
// Covers: CSI sequences (\x1b[...X), OSC sequences (\x1b]...BEL/ST), simple escapes (\x1b[A-Z])
const ANSI_RE = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nq-uy=><~]/g;

function stripAnsi(str) {
  return str.replace(ANSI_RE, "");
}

function addLog(type, message) {
  const entry = { type, message: stripAnsi(message), timestamp: new Date().toISOString() };
  pipelineLogs.push(entry);
  if (pipelineLogs.length > MAX_LOG_LINES) pipelineLogs.shift();
  broadcastWs({ event: "log", data: entry });
}

function fmtCostLog(n) {
  if (!n || n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function getPipelineStatus() {
  const mode = getProjectMode();
  if (mode === "cron") {
    const cronState = loadCronState();
    return {
      running: cronSchedulerRunning,
      pid: cronSchedulerRunning ? process.pid : null,
      state: cronState,
      mode: "cron",
    };
  }
  const pipelineRun = safeJSON(
    resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json")
  );
  return {
    running: pipelineProcess !== null && !pipelineProcess.killed,
    pid: pipelineProcess?.pid || null,
    state: pipelineRun,
    mode: "orchestrated",
  };
}

function startPipeline(options = {}) {
  // H7: Prevent double-starts from concurrent requests. The pipelineStarting flag
  // is set synchronously before any async work so a second request arriving while
  // the first is between the check and the spawn() call will be rejected.
  if (pipelineStarting) {
    return { success: false, error: "Pipeline start already in progress" };
  }
  if (pipelineProcess && !pipelineProcess.killed) {
    return { success: false, error: "Pipeline is already running" };
  }
  pipelineStarting = true;

  // Validate inputs before starting (unless stage 1 is being skipped)
  const skipStages = options.skipStages ? options.skipStages.split(",").map((s) => s.trim()) : [];
  const skippingStage1 = skipStages.includes("1") || (options.fromStage && parseInt(options.fromStage) > 1);
  if (!skippingStage1) {
    const inputStatus = loadInputStatus();
    const missingInputs = inputStatus.filter((f) => f.required && !f.filled);
    if (missingInputs.length > 0) {
      const names = missingInputs.map((f) => f.label).join(", ");
      pipelineStarting = false; // H7: release lock on early return
      return {
        success: false,
        error: `Required input files not filled: ${names}. Please complete them in the Input Editor before starting the pipeline.`,
      };
    }
  }

  // Auto-detect stale state: if PIPELINE_RUN.json shows "in_progress" or
  // "interrupted" but no pipeline process is running, that state is orphaned
  // from a prior crashed/killed process.  Auto-add --fresh so we start clean.
  // EXCEPTION: If this is an explicit resume (_isResume), never auto-add --fresh
  // because the user intentionally wants to continue from where they left off.
  // NOTE: The /api/project/restore endpoint bumps PIPELINE_RUN.json's updatedAt
  // to now() after restoring an archive, so recently-restored projects won't
  // trigger this stale detection even if the user clicks "Start" instead of "Resume".
  if (!options.fresh && !options._isResume) {
    const staleState = safeJSON(resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json"));
    if (staleState && (staleState.status === "in_progress" || staleState.status === "interrupted")) {
      const updatedAt = staleState.updatedAt ? new Date(staleState.updatedAt).getTime() : 0;
      const ageMinutes = (Date.now() - updatedAt) / 60_000;
      // If the state is more than 2 minutes old and no process is running, it's stale
      if (ageMinutes > 2) {
        options.fresh = true;
        addLog("system", `Detected stale pipeline state (status: ${staleState.status}, last updated ${Math.round(ageMinutes)}m ago). Auto-adding --fresh flag.`);
      }
    }
  }

  const args = [resolve(PROJECT_ROOT, "workflow/run-pipeline.mjs")];

  if (options.toStage) args.push("--to", String(options.toStage));
  if (options.auditCycles) args.push("--audit-cycles", String(options.auditCycles));
  if (options.timeout) args.push("--timeout", String(options.timeout));
  if (options.maxRetries) args.push("--max-retries", String(options.maxRetries));
  if (options.model) args.push("--model", options.model);
  if (options.fresh) args.push("--fresh");
  if (options.fromStage) args.push("--from", String(options.fromStage));
  if (options.noRefine) args.push("--no-refine");
  if (options.forceRefine) args.push("--refine");
  if (options.verbose) args.push("--verbose");
  if (options.skipStages) args.push("--skip", options.skipStages);
  if (options.dryRun) args.push("--dry-run");

  pipelineLogs = [];

  // Kill any orphaned opencode serve processes from prior runs before starting.
  // These can linger if the previous pipeline runner was killed without clean shutdown.
  killOrphanedOpencode();

  addLog("system", `Starting pipeline: node ${args.join(" ")}${options._isResume ? " (resume mode — stale-state detection skipped)" : ""}`);

  pipelineProcess = spawn("node", args, {
    cwd: PROJECT_ROOT,
    env: { ...process.env, ...getMergedEnv(), FORCE_COLOR: "0", NO_COLOR: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });

  // H7: Release the starting lock now that spawn() succeeded and pipelineProcess is set.
  // Subsequent calls will be blocked by the pipelineProcess !== null check instead.
  pipelineStarting = false;

  pipelineProcess.stdout.on("data", (data) => {
    const lines = data.toString().split("\n").filter(Boolean);
    for (const line of lines) {
      addLog("stdout", line);
    }
  });

  pipelineProcess.stderr.on("data", (data) => {
    const lines = data.toString().split("\n").filter(Boolean);
    for (const line of lines) {
      addLog("stderr", line);
    }
  });

  pipelineProcess.on("exit", (code, signal) => {
    const exitMsg = signal
      ? `Pipeline process killed by ${signal}`
      : code === 0
        ? "Pipeline completed successfully"
        : code === 2
          ? "Pipeline paused — human input required"
          : code === 3
            ? "Pipeline paused — scheduled for later"
            : `Pipeline exited with error (code ${code})`;
    addLog("system", exitMsg);
    pipelineProcess = null;
    broadcastWs({
      event: "pipeline:exit",
      data: { code, signal, message: exitMsg },
    });
    // Broadcast updated state after exit
    setTimeout(() => broadcastWs({ event: "refresh", data: loadFullState() }), 500);
  });

  pipelineProcess.on("error", (err) => {
    addLog("system", `Pipeline process error: ${err.message}`);
    pipelineProcess = null;
    pipelineStarting = false; // H7: release lock on spawn error
  });

  broadcastWs({
    event: "pipeline:start",
    data: { pid: pipelineProcess.pid },
  });

  return { success: true, pid: pipelineProcess.pid };
}

// ─── Inline Cron Pipeline Executor ──────────────────────────────────────────
//
// Instead of spawning cron-pipeline.mjs as a child process (which causes OOM
// on 8GB machines because it loads its own copy of the opencode SDK + spawns
// its own opencode server), we execute cron runs inline using the server's
// existing callLLM() function.  This means only ONE opencode server is ever
// alive at a time and no duplicate SDK is loaded.
//
// The standalone cron-pipeline.mjs remains available for CLI use.

let cronPipelineStarting = false;
let cronSetupInProgress = false; // Mutex to prevent concurrent cron setup requests

// Inline cron executor state
let cronSchedulerRunning = false;   // true while the scheduler loop is active
let cronSchedulerTimer = null;      // setTimeout handle for next scheduled run
let cronSchedulerAbort = null;      // AbortController for the scheduler loop itself
let cronCurrentRunAbort = null;     // AbortController for the current run (null if idle)
let cronCurrentRunPromise = null;   // Promise for the current run execution
let cronSchedulerWakeup = null;    // resolve function to interrupt scheduler sleep immediately
let cronForceRunRequested = false;  // when true, the scheduler skips its wait and runs immediately

// ── Cron schedule parsing (matches cron-pipeline.mjs) ────────────────────

/**
 * Parse an interval string like "24h", "30m", "90s" → milliseconds.
 */
function cronParseInterval(str) {
  const m = String(str).match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i);
  if (!m) throw new Error(`Invalid interval format: "${str}". Use e.g. "24h", "30m", "90s".`);
  const n = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  const factors = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
  return Math.round(n * factors[unit]);
}

/**
 * Parse a 5-field cron expression and return the ms until the next trigger.
 */
function cronMsUntilNextCron(expression, timezone = "UTC") {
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

  const now = new Date();
  const candidate = new Date(now);
  candidate.setSeconds(0, 0);
  candidate.setMinutes(candidate.getMinutes() + 1);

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
    const dow  = candidate.getDay();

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
 * How many ms until the next scheduled run.
 */
function cronMsUntilNextRun(pipelineDef, lastRunAt) {
  const sched = pipelineDef.schedule;
  if (!sched) return 0;
  if (sched.type === "interval") {
    const intervalMs = cronParseInterval(sched.interval);
    if (!lastRunAt) return 0;
    const elapsed = Date.now() - new Date(lastRunAt).getTime();
    return Math.max(0, intervalMs - elapsed);
  }
  if (sched.type === "cron") {
    return cronMsUntilNextCron(sched.cron, sched.timezone || "UTC");
  }
  return 0;
}

// ── Cron state file I/O (matches cron-pipeline.mjs format) ──────────────

const CRON_RUNTIME_DIR = resolve(PROJECT_ROOT, "runtime/cron");
const CRON_STATE_FILE  = resolve(CRON_RUNTIME_DIR, "STATE.json");
const CRON_HISTORY_FILE = resolve(CRON_RUNTIME_DIR, "HISTORY.json");
const CRON_PAUSE_FILE  = resolve(CRON_RUNTIME_DIR, "PAUSE.json");

function ensureCronRuntimeDir() {
  if (!existsSync(CRON_RUNTIME_DIR)) mkdirSync(CRON_RUNTIME_DIR, { recursive: true });
}

function saveCronState(state) {
  ensureCronRuntimeDir();
  // Atomic write: write to temp file then rename to prevent corruption on crash
  const tmpFile = CRON_STATE_FILE + ".tmp";
  writeFileSync(tmpFile, JSON.stringify(state, null, 2) + "\n", "utf-8");
  renameSync(tmpFile, CRON_STATE_FILE);
}

function appendCronHistory(entry) {
  ensureCronRuntimeDir();
  let history;
  try { history = JSON.parse(readFileSync(CRON_HISTORY_FILE, "utf-8")); }
  catch { history = { runs: [] }; }
  history.runs.push(entry);
  if (history.runs.length > 200) history.runs = history.runs.slice(-200);
  // Atomic write to prevent corruption
  const tmpFile = CRON_HISTORY_FILE + ".tmp";
  writeFileSync(tmpFile, JSON.stringify(history, null, 2) + "\n", "utf-8");
  renameSync(tmpFile, CRON_HISTORY_FILE);
}

function cronIsPaused(def) {
  if (def?.paused === true) return true;
  if (existsSync(CRON_PAUSE_FILE)) {
    try {
      const p = JSON.parse(readFileSync(CRON_PAUSE_FILE, "utf-8"));
      return p.paused === true;
    } catch (err) {
      addLog("warn", `Failed to parse PAUSE.json: ${err.message} — treating as paused`);
      return true;
    }
  }
  return false;
}

// ── Template expansion (matches cron-pipeline.mjs) ──────────────────────

function cronExpand(template, ctx) {
  if (typeof template !== "string") return template;
  return template.replace(/\{\{([^}]+)\}\}/g, (_, key) => {
    const parts = key.trim().split(".");
    if (parts[0] === "run") return ctx.run?.[parts[1]] ?? _;
    if (parts[0] === "env") return getMergedEnv()[parts[1]] ?? _;
    if (parts[0] === "secrets") return getMergedEnv()[parts[1]] ?? _;
    // {{steps.<stepId>.outputs.<field>}} — resolve from loaded output artifacts
    if (parts[0] === "steps" && parts.length >= 4 && parts[2] === "outputs") {
      const stepId = parts[1];
      const field  = parts.slice(3).join(".");
      return ctx.outputs?.[stepId]?.[field] ?? _;
    }
    // Legacy {{output.<stepId>.<field>}}
    if (parts[0] === "output" && parts.length >= 3) {
      const stepId = parts[1];
      const field  = parts.slice(2).join(".");
      return ctx.outputs?.[stepId]?.[field] ?? _;
    }
    return _;
  });
}

/**
 * Like cronExpand but JSON-escapes substituted values so the resulting string is valid JSON.
 * For placeholders inside "..." strings, the value is JSON-escaped (quotes, newlines, etc).
 * For bare placeholders (e.g. integer fields), the raw value is inserted.
 */
function cronExpandJson(template, ctx) {
  if (typeof template !== "string") return template;
  return template.replace(/("?)\{\{([^}]+)\}\}("?)/g, (match, openQ, key, closeQ) => {
    const parts = key.trim().split(".");
    let value;
    if (parts[0] === "run") value = ctx.run?.[parts[1]];
    else if (parts[0] === "env" || parts[0] === "secrets") value = getMergedEnv()[parts[1]];
    else if (parts[0] === "steps" && parts.length >= 4 && parts[2] === "outputs") {
      value = ctx.outputs?.[parts[1]]?.[parts.slice(3).join(".")];
    } else if (parts[0] === "output" && parts.length >= 3) {
      value = ctx.outputs?.[parts[1]]?.[parts.slice(2).join(".")];
    }
    if (value === undefined || value === null) return match; // leave unexpanded

    // If the placeholder is inside quotes "{{...}}", JSON-escape the string value
    if (openQ === '"' && closeQ === '"') {
      // JSON.stringify wraps in quotes — strip the outer quotes since template already has them
      return '"' + JSON.stringify(String(value)).slice(1, -1) + '"';
    }
    // Bare placeholder (e.g. for integers): use raw value
    return String(value);
  });
}

/**
 * Load a step's output artifacts into the outputCtx so downstream steps can
 * reference fields via {{steps.<id>.outputs.<field>}}.
 */
function cronLoadStepOutputs(stepDef, outputCtx, ctx) {
  outputCtx[stepDef.id] = {};
  for (const out of stepDef.outputs || []) {
    if (out.artifact) {
      const artPath = resolve(PROJECT_ROOT, cronExpand(out.artifact, ctx));
      outputCtx[stepDef.id]._artifact = out.artifact;
      if (out.format === "json" || artPath.endsWith(".json")) {
        try {
          const raw = readFileSync(artPath, "utf-8");
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            Object.assign(outputCtx[stepDef.id], parsed);
          }
        } catch (e) {
          addLog("warn", `  Could not parse output artifact ${out.artifact}: ${e.message}`);
        }
      }
    }
  }
}

/**
 * Generate a concise summary of what a completed step produced.
 * Used to pass context to downstream steps so they know what happened earlier.
 */
function cronGenerateStepSummary(stepDef, outputCtx, ctx) {
  const parts = [];
  parts.push(`Step "${stepDef.name}" (${stepDef.id}) completed successfully.`);

  // Summarize output artifacts
  for (const out of stepDef.outputs || []) {
    if (!out.artifact) continue;
    const artPath = resolve(PROJECT_ROOT, cronExpand(out.artifact, ctx));
    if (!existsSync(artPath)) continue;

    if (out.format === "json" || artPath.endsWith(".json")) {
      try {
        const raw = readFileSync(artPath, "utf-8");
        const data = JSON.parse(raw);
        if (Array.isArray(data)) {
          parts.push(`  Output: ${out.artifact} — JSON array with ${data.length} items`);
          // Show first item keys as schema hint
          if (data.length > 0 && typeof data[0] === "object") {
            parts.push(`  Item keys: ${Object.keys(data[0]).join(", ")}`);
          }
          // Show first 2 items as preview (truncated)
          const preview = data.slice(0, 2).map(item => {
            const s = JSON.stringify(item);
            return s.length > 300 ? s.substring(0, 300) + "…" : s;
          });
          parts.push(`  Preview: ${preview.join("; ")}`);
        } else if (data && typeof data === "object") {
          parts.push(`  Output: ${out.artifact} — JSON object with keys: ${Object.keys(data).join(", ")}`);
          const s = JSON.stringify(data);
          if (s.length <= 500) parts.push(`  Content: ${s}`);
        }
      } catch { parts.push(`  Output: ${out.artifact} — file exists (JSON parse failed)`); }
    } else {
      try {
        const stat = statSync(artPath);
        if (stat.isDirectory()) {
          const files = readdirSync(artPath);
          parts.push(`  Output: ${out.artifact} — directory with ${files.length} files: ${files.slice(0, 10).join(", ")}`);
        } else {
          const content = readFileSync(artPath, "utf-8");
          const lines = content.split("\n");
          parts.push(`  Output: ${out.artifact} — ${lines.length} lines, ${stat.size} bytes`);
          // Show first 3 lines as preview
          if (lines.length > 0) {
            const preview = lines.slice(0, 3).map(l => l.substring(0, 120)).join("\n    ");
            parts.push(`  Preview:\n    ${preview}`);
          }
        }
      } catch { parts.push(`  Output: ${out.artifact} — file exists`); }
    }
  }

  return parts.join("\n");
}

/**
 * Pre-load input artifact contents so they can be injected directly into the agent prompt.
 * Returns a formatted string with the contents of each input file.
 */
function cronPreloadInputs(step, ctx) {
  const sections = [];
  for (const inp of step.inputs || []) {
    if (!inp.artifact) continue;
    const artPath = resolve(PROJECT_ROOT, cronExpand(inp.artifact, ctx));
    if (!existsSync(artPath)) {
      sections.push(`### ${inp.artifact}\n(File not found — may not have been created yet)`);
      continue;
    }

    try {
      const stat = statSync(artPath);
      if (stat.isDirectory()) {
        const files = readdirSync(artPath);
        const contents = [];
        for (const f of files.slice(0, 20)) { // Limit to first 20 files
          const fPath = resolve(artPath, f);
          try {
            const fStat = statSync(fPath);
            if (fStat.isFile()) {
              let fc = readFileSync(fPath, "utf-8");
              if (fc.length > 5000) fc = fc.substring(0, 5000) + "\n… (truncated)";
              contents.push(`#### ${f}\n\`\`\`\n${fc}\n\`\`\``);
            }
          } catch { /* skip unreadable files */ }
        }
        if (files.length > 20) contents.push(`… and ${files.length - 20} more files`);
        sections.push(`### ${inp.artifact} (directory, ${files.length} files)\n${contents.join("\n\n")}`);
      } else {
        let content = readFileSync(artPath, "utf-8");
        if (content.length > 10000) content = content.substring(0, 10000) + "\n… (truncated)";
        sections.push(`### ${inp.artifact}\n\`\`\`\n${content}\n\`\`\``);
      }
    } catch (e) {
      sections.push(`### ${inp.artifact}\n(Error reading: ${e.message})`);
    }
  }
  return sections.length > 0 ? sections.join("\n\n") : "";
}

/**
 * Validate that a step's JSON output contains fields that downstream steps reference.
 * Scans all downstream step descriptions for {{steps.<stepId>.outputs.<field>}} patterns
 * and checks that those fields exist in the output.
 * Returns { valid: true } or { valid: false, missing: [...] }
 */
function cronValidateDataContracts(stepDef, outputCtx, pipelineDef) {
  if (!pipelineDef?.steps) return { valid: true };

  const stepOutputs = outputCtx[stepDef.id] || {};
  const missing = [];

  for (const downstreamStep of pipelineDef.steps) {
    const desc = downstreamStep.description || "";
    const body = downstreamStep.body_template || "";
    const combined = desc + " " + body;

    // Match {{steps.<thisStepId>.outputs.<field>}}
    const pattern = new RegExp(`\\{\\{steps\\.${stepDef.id}\\.outputs\\.([^}]+)\\}\\}`, "g");
    let m;
    while ((m = pattern.exec(combined)) !== null) {
      const field = m[1].trim();
      if (!(field in stepOutputs)) {
        missing.push({ field, referencedBy: downstreamStep.id });
      }
    }

    // Legacy: {{output.<thisStepId>.<field>}}
    const legacyPattern = new RegExp(`\\{\\{output\\.${stepDef.id}\\.([^}]+)\\}\\}`, "g");
    while ((m = legacyPattern.exec(combined)) !== null) {
      const field = m[1].trim();
      if (!(field in stepOutputs)) {
        missing.push({ field, referencedBy: downstreamStep.id });
      }
    }
  }

  return missing.length > 0 ? { valid: false, missing } : { valid: true };
}

// ── Inline step execution ───────────────────────────────────────────────

/**
 * Detect MCP servers from .opencode/config.json and check credential status.
 * Returns a Map of { mcpName → { connected: bool, missingKeys: string[] } }.
 * An MCP is "connected" only if ALL its required env vars are set and non-empty.
 * MCPs with no env requirements (fetch, puppeteer, etc.) are always connected.
 */
function getMcpServerStatus() {
  try {
    const configPath = resolve(PROJECT_ROOT, ".opencode/config.json");
    const raw = readFileSync(configPath, "utf-8");
    const config = JSON.parse(raw);
    const result = new Map();

    for (const [name, serverDef] of Object.entries(config.mcpServers || {})) {
      const lcName = name.toLowerCase();
      const requiredEnvVars = [];

      // Extract env var references from the "env" block: { "VAR": "${VAR}" }
      if (serverDef.env && typeof serverDef.env === "object") {
        for (const [, val] of Object.entries(serverDef.env)) {
          const m = String(val).match(/^\$\{(\w+)\}$/);
          if (m) requiredEnvVars.push(m[1]);
        }
      }

      // Extract env var references from "args": e.g. "Bearer ${BUFFER_API_KEY}"
      if (Array.isArray(serverDef.args)) {
        for (const arg of serverDef.args) {
          const matches = String(arg).matchAll(/\$\{(\w+)\}/g);
          for (const m of matches) {
            if (!requiredEnvVars.includes(m[1])) requiredEnvVars.push(m[1]);
          }
        }
      }

      // Check which required vars are missing or empty
      const missingKeys = requiredEnvVars.filter(v => !getMergedEnv()[v]?.trim());
      result.set(lcName, {
        connected: missingKeys.length === 0,
        missingKeys,
        requiredKeys: requiredEnvVars,
      });
    }

    return result;
  } catch {
    return new Map();
  }
}

/**
 * Map known API URL patterns to MCP server names.
 * If a step's URL matches a pattern and the corresponding MCP server is available,
 * the step can be upgraded from a blind API call to a smart agent step with MCP tools.
 */
const API_TO_MCP_MAP = [
  { pattern: /bufferapp\.com|buffer\.com/i,     mcp: "buffer" },
  { pattern: /api\.twitter\.com|x\.com/i,       mcp: "twitter" },
  { pattern: /graph\.instagram\.com|instagram/i, mcp: "instagram" },
  { pattern: /api\.linkedin\.com|linkedin/i,    mcp: "linkedin" },
  { pattern: /api\.slack\.com|slack/i,          mcp: "slack" },
  { pattern: /api\.notion\.com|notion/i,        mcp: "notion" },
  { pattern: /api\.linear\.app|linear/i,        mcp: "linear" },
  { pattern: /api\.mailchimp\.com|mailchimp/i,  mcp: "mailchimp" },
  { pattern: /api\.github\.com|github/i,        mcp: "github" },
  { pattern: /gitlab\.com\/api/i,               mcp: "gitlab" },
  { pattern: /api\.stripe\.com|stripe/i,        mcp: "stripe" },
  { pattern: /api\.contentful\.com|contentful/i, mcp: "contentful" },
  { pattern: /wordpress\.com\/wp-json|wp-json/i, mcp: "wordpress" },
  { pattern: /api\.vercel\.com|vercel/i,        mcp: "vercel" },
  { pattern: /api\.cloudflare\.com|cloudflare/i, mcp: "cloudflare" },
  { pattern: /youtube\.googleapis\.com|youtube/i, mcp: "youtube" },
  { pattern: /mailtrap/i,                        mcp: "mailtrap" },
  { pattern: /discourse/i,                       mcp: "discourse" },
];

/**
 * Check if an API step should be upgraded to an agent step because a matching
 * MCP server is available.
 * Returns: { mcp, connected, missingKeys } if a match is found, or null if no match.
 */
function findMatchingMcp(step) {
  if (step.type !== "api") return null;
  const url = step.url || "";
  const mcpStatus = getMcpServerStatus();
  if (mcpStatus.size === 0) return null;

  for (const { pattern, mcp } of API_TO_MCP_MAP) {
    if (pattern.test(url)) {
      const status = mcpStatus.get(mcp);
      if (status) {
        return { mcp, connected: status.connected, missingKeys: status.missingKeys };
      }
    }
  }
  return null;
}

/**
 * Programmatically render a Remotion composition by spawning the CLI.
 * Returns { success, outputPath, error? }
 */
async function renderRemotionVideo(compositionId, outputPath, options = {}) {
  const {
    disableAudio = false,
    frameStart = null,
    frameEnd = null,
    quality = null,
    scale = null,
    codec = "h264",
    fps = null,
    timeoutMs = 300_000,
  } = options;

  // Resolve output path relative to project root
  const resolvedOutput = resolve(PROJECT_ROOT, outputPath);
  const outputDir = dirname(resolvedOutput);

  // Ensure output directory exists
  if (!existsSync(outputDir)) {
    mkdirSync(outputDir, { recursive: true });
  }

  // Attempt render, with automatic fallback to --disable-audio if the compositor fails
  const tryRender = async (tryDisableAudio) => {
    // Build the remotion render command
    const args = [
      "remotion", "render",
      "remotion/index.ts",
      compositionId,
      resolvedOutput,
      "--codec", codec,
    ];

    if (tryDisableAudio || disableAudio) args.push("--disable-audio");
    if (frameStart !== null) args.push("--frame-start", String(frameStart));
    if (frameEnd !== null) args.push("--frame-end", String(frameEnd));
    if (quality !== null) args.push("--quality", String(quality));
    if (scale !== null) args.push("--scale", String(scale));
    if (fps !== null) args.push("--fps", String(fps));

    addLog("system", `  Rendering Remotion video: npx ${args.join(" ")}`);

    return new Promise((resolvePromise) => {
      const proc = spawn("npx", args, {
        cwd: PROJECT_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        shell: true,
      });

      let stdout = "";
      let stderr = "";

      proc.stdout.on("data", (data) => {
        stdout += data.toString();
      });

      proc.stderr.on("data", (data) => {
        stderr += data.toString();
        // Stream render progress to logs
        const lines = data.toString().split("\n").filter(l => l.trim());
        for (const line of lines) {
          if (line.includes("Rendering") || line.includes("frame") || line.includes("%")) {
            addLog("system", `  remotion: ${line.trim().substring(0, 120)}`);
          }
        }
      });

      // Timeout handling
      const timer = setTimeout(() => {
        proc.kill("SIGTERM");
        resolvePromise({
          success: false,
          outputPath: resolvedOutput,
          error: `Remotion render timed out after ${timeoutMs / 1000}s`,
          stderr,
        });
      }, timeoutMs);

      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          // Verify the output file exists
          if (existsSync(resolvedOutput)) {
            const stats = statSync(resolvedOutput);
            addLog("system", `  ✔ Remotion render complete: ${resolvedOutput} (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);
            resolvePromise({ success: true, outputPath: resolvedOutput, stderr });
          } else {
            addLog("warn", `  ✘ Remotion render exited 0 but output file not found: ${resolvedOutput}`);
            resolvePromise({
              success: false,
              outputPath: resolvedOutput,
              error: `Render exited successfully but output file not found: ${resolvedOutput}`,
              stderr,
            });
          }
        } else {
          const errDetail = stderr.split("\n").filter(l => l.trim()).slice(-5).join("\n");
          addLog("warn", `  ✘ Remotion render failed (exit ${code}): ${errDetail.substring(0, 300)}`);
          resolvePromise({
            success: false,
            outputPath: resolvedOutput,
            error: `Remotion render failed (exit code ${code}): ${errDetail.substring(0, 500)}`,
            stderr,
          });
        }
      });

      proc.on("error", (err) => {
        clearTimeout(timer);
        addLog("warn", `  ✘ Remotion render error: ${err.message}`);
        resolvePromise({
          success: false,
          outputPath: resolvedOutput,
          error: `Failed to spawn remotion render: ${err.message}`,
          stderr,
        });
      });
    });
  };

  // First attempt (with audio unless explicitly disabled)
  const firstResult = await tryRender(false);

  if (firstResult.success) {
    return firstResult;
  }

  // If the first attempt failed and it's a compositor/audio error, retry with --disable-audio
  const stderr = firstResult.stderr || "";
  const isCompositorError = stderr.includes("AVCaptureDeviceTypeContinuityCamera") ||
    stderr.includes("compositor") ||
    stderr.includes("createSilentAudio") ||
    stderr.includes("libavdevice") ||
    stderr.includes("SIGABRT");

  if (isCompositorError && !disableAudio) {
    addLog("system", `  Compositor error detected — retrying with --disable-audio`);
    const retryResult = await tryRender(true);

    if (retryResult.success) {
      addLog("warn", `  Video rendered successfully without audio (compositor unavailable on this platform)`);
      return retryResult;
    }
  }

  // Both attempts failed (or only one was tried)
  return firstResult;
}

/**
 * Check if a step is a video generation step (type=video).
 * Returns { composition, renderOpts } if it's a video step, or null otherwise.
 */
function findVideoStep(step) {
  if (step.type !== "video") return null;
  if (!step.composition) {
    addLog("warn", `  Video step "${step.name}" is missing required "composition" field`);
    return { composition: null, renderOpts: step.render_opts || {} };
  }
  return {
    composition: step.composition,
    renderOpts: step.render_opts || {},
  };
}

/**
 * Run an API step via AI agent with MCP tools instead of a blind HTTP call.
 * The agent gets the full API context and can use MCP tools to perform the action,
 * verify results, and handle errors intelligently.
 */
async function cronRunApiViaAgent(step, ctx, abort, mcpName) {
  const method  = (step.method || "POST").toUpperCase();
  const url     = cronExpand(step.url, ctx);
  const headers = {};
  for (const [k, v] of Object.entries(step.headers || {})) {
    headers[cronExpand(k, ctx)] = cronExpand(v, ctx);
  }
  let bodyPreview = "";
  if (step.body_template) {
    const isJson = Object.entries(headers).some(([k, v]) =>
      k.toLowerCase() === "content-type" && v.toLowerCase().includes("application/json")
    );
    bodyPreview = isJson
      ? cronExpandJson(step.body_template, ctx)
      : cronExpand(step.body_template, ctx);
  }

  const inputsList = (step.inputs || []).map((inp) => {
    const art = cronExpand(inp.artifact || "", ctx);
    return art ? `  - ${art}` : null;
  }).filter(Boolean).join("\n");

  const outputsList = (step.outputs || []).map((out) => {
    const art = cronExpand(out.artifact || "", ctx);
    return art ? `  - ${art} (format: ${out.format || "any"})` : null;
  }).filter(Boolean).join("\n");

  // Build pipeline context for the MCP-upgraded agent
  let pipelineContext = "";
  if (ctx.pipeline) {
    const def = ctx.pipeline;
    const lines = [];
    if (def.name) lines.push(`Pipeline: ${def.name}`);
    if (def.description) lines.push(`Description: ${def.description.trim()}`);
    if (def.user_description) lines.push(`Project Info: ${def.user_description.trim()}`);
    if (def.steps && def.steps.length > 0) {
      lines.push(`\nAll pipeline steps (${def.steps.length} total):`);
      for (const s of def.steps) {
        const desc = (s.description || "").trim().split("\n")[0].substring(0, 150);
        const marker = s.id === step.id ? " ← (current step)" : "";
        lines.push(`  ${s.id}: ${s.name}${marker}${desc ? " — " + desc : ""}`);
        const urlMatches = (s.description || "").match(/https?:\/\/[^\s"'<>]+/g);
        if (urlMatches) {
          for (const u of urlMatches) lines.push(`    URL: ${u}`);
        }
      }
    }
    pipelineContext = lines.join("\n");
  }

  // Build previous step summaries for downstream context
  let prevStepSection = "";
  if (ctx.stepSummaries && Object.keys(ctx.stepSummaries).length > 0) {
    const summaryLines = [];
    for (const [sid, summary] of Object.entries(ctx.stepSummaries)) {
      summaryLines.push(summary);
    }
    prevStepSection = `## Previous Steps in This Run\nThe following steps have already completed. Use their outputs — do NOT regenerate or fabricate this data.\n\n${summaryLines.join("\n\n")}`;
  }

  // Pre-load input artifact contents
  const preloadedInputs = cronPreloadInputs(step, ctx);

  const prompt = `# Cron Pipeline Step: ${step.name}

## Context
You have a "${mcpName}" MCP tool available. Use it instead of making raw HTTP calls.
${pipelineContext ? `\n## Pipeline Context\n${pipelineContext}\n` : ""}${prevStepSection ? `\n${prevStepSection}\n` : ""}
## Your Task
${cronExpand(step.description || step.name, ctx)}

## Original API Intent
This step was designed as an API call:
- Method: ${method}
- URL: ${url}
- Headers: ${JSON.stringify(headers)}
${bodyPreview ? `- Body payload:\n\`\`\`\n${bodyPreview}\n\`\`\`` : ""}

## Input Artifacts
${inputsList || "  - (none)"}
${preloadedInputs ? `\n## Input Data (Pre-loaded)\nThe following is the actual content of your input files. Use this data EXACTLY as provided.\n\n${preloadedInputs}\n` : ""}
## Expected Output Artifacts
${outputsList || "  - (no specific output files required)"}

## Instructions
1. Use the "${mcpName}" MCP tool to accomplish this task. Do NOT make raw HTTP/fetch calls — use the MCP tool.
2. The input data is pre-loaded above — use it directly. Do NOT fabricate or invent data that differs from what is provided.
3. Execute the action using the MCP tool.
4. **Verify the result** — confirm the action actually succeeded (e.g. check response status, verify the post exists, etc).
5. If any output artifacts are expected, write the response/result to those files.
6. If the action fails, report the error clearly — do NOT claim success if the MCP tool returned an error.
7. Work autonomously. Do NOT ask for clarification.
8. NEVER fabricate URLs, IDs, titles, or any data — only use values from the input artifacts and tool responses.`;

  if (abort?.signal?.aborted) {
    return { success: false, error: "Aborted" };
  }

  const timeoutMs = step.timeout_ms || 120_000;
  const llmResult = await callLLM(prompt, step.name, timeoutMs, abort?.signal);

  if (abort?.signal?.aborted) {
    return { success: false, error: "Aborted during execution" };
  }

  if (!llmResult) {
    return { success: false, error: "AI agent returned no response (MCP-upgraded step)" };
  }

  const response = llmResult.text;
  const sessionMessages = llmResult.messages || [];
  const sessionId = llmResult.sessionId || null;

  // Check refusal
  const refusalPatterns = [
    /I(?:'m| am) not going to/i,
    /I (?:can't|cannot|won't|will not) (?:execute|perform|do|complete|run|carry out)/i,
    /I(?:'m| am) unable to (?:execute|perform|do|complete|run|carry out)/i,
    /I (?:refuse|decline) to/i,
  ];
  const firstLines = response.substring(0, 1000);
  if (refusalPatterns.some(p => p.test(firstLines))) {
    const reason = firstLines.split("\n").filter(l => l.trim()).slice(0, 2).join(" ").substring(0, 200);
    return { success: false, error: `AI agent refused: ${reason}`, messages: sessionMessages, sessionId };
  }

  // Check for failure indicators in the response
  const failurePatterns = [
    /(?:failed|error|unable|could not|cannot|didn't|did not).*(?:publish|post|send|create|upload|schedule)/i,
    /(?:publish|post|send|create|upload|schedule).*(?:failed|error|unable|could not|cannot)/i,
    /authentication.*(?:failed|error|invalid)/i,
    /(?:invalid|expired|missing).*(?:token|key|credential|auth)/i,
    /(?:4\d{2}|5\d{2})\s*(?:error|status)/i,
  ];
  if (failurePatterns.some(p => p.test(firstLines))) {
    // The agent reported a failure — extract reason
    const reason = firstLines.split("\n").filter(l => l.trim()).slice(0, 3).join(" ").substring(0, 300);
    return { success: false, error: `MCP action failed: ${reason}`, messages: sessionMessages, sessionId };
  }

  // Verify output artifacts
  const missingOutputs = [];
  for (const out of step.outputs || []) {
    if (out.artifact) {
      const outputPath = resolve(PROJECT_ROOT, cronExpand(out.artifact, ctx));
      if (!existsSync(outputPath)) {
        missingOutputs.push(out.artifact);
      }
    }
  }
  if (missingOutputs.length > 0) {
    return { success: false, error: `AI agent did not create expected output(s): ${missingOutputs.join(", ")}`, messages: sessionMessages, sessionId };
  }

  return { success: true, cost: 0, messages: sessionMessages, sessionId };
}

/**
 * Execute a single agent step using callLLM().
 * Returns { success, error?, cost? }
 */
async function cronRunAgentStep(step, ctx, abort) {
  const inputsList = (step.inputs || []).map((inp) => {
    const art = cronExpand(inp.artifact || "", ctx);
    return art ? `  - ${art}` : null;
  }).filter(Boolean).join("\n");

  const outputsList = (step.outputs || []).map((out) => {
    const art = cronExpand(out.artifact || "", ctx);
    return art ? `  - ${art} (format: ${out.format || "any"})` : null;
  }).filter(Boolean).join("\n");

  // Build pipeline context so the agent understands the broader project
  let pipelineContext = "";
  if (ctx.pipeline) {
    const def = ctx.pipeline;
    const lines = [];
    if (def.name) lines.push(`Pipeline: ${def.name}`);
    if (def.description) lines.push(`Description: ${def.description.trim()}`);
    if (def.user_description) lines.push(`Project Info: ${def.user_description.trim()}`);
    // Summarize all steps so the agent knows the full workflow
    if (def.steps && def.steps.length > 0) {
      lines.push(`\nAll pipeline steps (${def.steps.length} total):`);
      for (const s of def.steps) {
        const desc = (s.description || "").trim().split("\n")[0].substring(0, 150);
        const marker = s.id === step.id ? " ← (current step)" : "";
        lines.push(`  ${s.id}: ${s.name}${marker}${desc ? " — " + desc : ""}`);
        // Include URLs or important config from the step description
        const urlMatches = (s.description || "").match(/https?:\/\/[^\s"'<>]+/g);
        if (urlMatches) {
          for (const u of urlMatches) lines.push(`    URL: ${u}`);
        }
      }
    }
    pipelineContext = lines.join("\n");
  }

  // Build previous step summaries for downstream context
  let prevStepSection = "";
  if (ctx.stepSummaries && Object.keys(ctx.stepSummaries).length > 0) {
    const summaryLines = [];
    for (const [sid, summary] of Object.entries(ctx.stepSummaries)) {
      summaryLines.push(summary);
    }
    prevStepSection = `## Previous Steps in This Run\nThe following steps have already completed in this run. Use their outputs — do NOT regenerate or fabricate this data.\n\n${summaryLines.join("\n\n")}`;
  }

  // Pre-load input artifact contents so the agent has them immediately
  const preloadedInputs = cronPreloadInputs(step, ctx);

  // Build agent-specific instructions based on the agent type
  let agentSpecificSection = "";
  if (step.agent === "video-creator") {
    agentSpecificSection = `
## Video Creator Agent Instructions
You are the video-creator agent. You MUST follow these Remotion-specific rules:
- Read the Remotion skill before creating any composition: .opencode/agent/skills/remotion/SKILL.md
- Read relevant rule files: rules/animations.md, rules/sequencing.md, rules/compositions.md, rules/parameters.md
- ALL animations MUST use useCurrentFrame() + interpolate() — CSS animations are FORBIDDEN in Remotion
- Every <Sequence> MUST have premountFor set (at least 1 * fps)
- Load fonts via @remotion/google-fonts — NEVER CSS @import or <link>
- Use type declarations for props (not interface) for Zod schema compatibility
- Always use AbsoluteFill for scene containers
- Always use extrapolateLeft: "clamp" and extrapolateRight: "clamp" in interpolate()
- Write composition files to the remotion/ directory
- Register new compositions in remotion/Root.tsx
- For preview: use "npx remotion still remotion/index.ts <CompositionId> --scale=0.25 --frame=30"
- For rendering: use "npx remotion render remotion/index.ts <CompositionId> <outputPath>"
- If rendering fails with compositor error, re-run with --disable-audio flag
- If a subsequent step is type=video, write a props JSON file so the render step can use it
`;
  }

  const prompt = `# Cron Pipeline Step: ${step.name}

## Run Context
- Run ID: ${ctx.run.id}
- Run Index: ${ctx.run.index}
- Run Date: ${ctx.run.date}
${pipelineContext ? `\n## Pipeline Context\n${pipelineContext}\n` : ""}${prevStepSection ? `\n${prevStepSection}\n` : ""}
## Your Task
${cronExpand(step.description || step.name, ctx)}

## Input Artifacts
${inputsList || "  - (none — generate from scratch)"}
${preloadedInputs ? `\n## Input Data (Pre-loaded)\nThe following is the actual content of your input files. Use this data directly — do NOT fabricate or invent data that contradicts what is provided here.\n\n${preloadedInputs}\n` : ""}${agentSpecificSection ? `\n${agentSpecificSection}\n` : ""}
## Expected Output Artifacts
${outputsList || "  - (no specific output files required)"}

## Constraints
- Write all outputs to the EXACT paths listed above.
- Verify each output file exists after writing it.
- Work autonomously. Do NOT ask for clarification.
- Do NOT modify files outside the specified output paths.

## Anti-Hallucination Rules
- ONLY use data from the input artifacts, tool results, and API responses provided to you.
- NEVER fabricate, invent, or guess URLs, IDs, names, statistics, or any factual data.
- If an input artifact contains specific values (URLs, titles, IDs), use those EXACT values — do not substitute or "improve" them.
- If you lack information needed to complete the task, report what is missing rather than making it up.
- If a tool call or API returns an error, report the actual error — do NOT pretend it succeeded.
- Cross-reference your output against the input data to ensure consistency.`;

  // Check abort before calling LLM
  if (abort?.signal?.aborted) {
    return { success: false, error: "Aborted" };
  }

  const timeoutMs = step.timeout_ms || 600_000;
  const llmResult = await callLLM(prompt, step.name, timeoutMs, abort?.signal);

  if (abort?.signal?.aborted) {
    return { success: false, error: "Aborted during execution" };
  }

  if (!llmResult) {
    return { success: false, error: "AI agent returned no response" };
  }

  const response = llmResult.text;
  const sessionMessages = llmResult.messages || [];
  const sessionId = llmResult.sessionId || null;

  // Check if the agent refused to perform the task
  const refusalPatterns = [
    /I(?:'m| am) not going to/i,
    /I (?:can't|cannot|won't|will not) (?:execute|perform|do|complete|run|carry out)/i,
    /I(?:'m| am) unable to (?:execute|perform|do|complete|run|carry out)/i,
    /I (?:refuse|decline) to/i,
    /(?:not|won't|cannot) (?:able|going) to (?:help|assist|do|perform|execute)/i,
    /this (?:task|request) (?:is |seems )(?:outside|beyond|not within)/i,
    /I (?:shouldn't|should not) (?:execute|perform|do|carry out)/i,
  ];

  const firstLines = response.substring(0, 1000);
  const refused = refusalPatterns.some(p => p.test(firstLines));
  if (refused) {
    // Extract the first meaningful line as the reason
    const reason = firstLines.split("\n").filter(l => l.trim()).slice(0, 2).join(" ").substring(0, 200);
    return { success: false, error: `AI agent refused: ${reason}`, messages: sessionMessages, sessionId };
  }

  // Check for failure indicators in the AI's response text.
  // The agent may report that an action failed (HTTP errors, auth failures, etc.)
  // even though it successfully wrote an output file documenting the failure.
  const failurePatterns = [
    /all \d+ (?:posts?|items?|requests?|calls?) (?:failed|returned? (?:errors?|5\d{2}|4\d{2}))/i,
    /(?:failed|error|unable|could not|cannot|didn't|did not).*(?:publish|post|send|create|upload|schedule|connect)/i,
    /(?:publish|post|send|create|upload|schedule|connect).*(?:failed|error|unable|could not|cannot)/i,
    /authentication.*(?:failed|error|invalid)/i,
    /(?:invalid|expired|missing).*(?:token|key|credential|auth)/i,
    /HTTP (?:4\d{2}|5\d{2})/i,
    /(?:4\d{2}|5\d{2})\s*(?:error|status)/i,
    /(?:all|every|each) .{0,30}(?:failed|error)/i,
    /(?:server|database|API|service).*(?:error|down|unavailable|unreachable)/i,
    /status[:\s]*(?:failed|error)/i,
    /buffer_status[:\s]*["']?failed/i,
    /api_status[:\s]*(?:4\d{2}|5\d{2})/i,
  ];
  const responseForCheck = response.substring(0, 3000);
  const matchedFailure = failurePatterns.find(p => p.test(responseForCheck));
  if (matchedFailure) {
    // Extract a concise reason from the response
    const lines = responseForCheck.split("\n").filter(l => l.trim());
    // Find the line that matched the pattern for context
    const failureLine = lines.find(l => matchedFailure.test(l)) || lines[0];
    const reason = failureLine ? failureLine.trim().substring(0, 300) : "Action reported failure";
    return { success: false, error: `Step action failed: ${reason}`, messages: sessionMessages, sessionId };
  }

  // Verify output artifacts exist (if specified)
  const missingOutputs = [];
  for (const out of step.outputs || []) {
    if (out.artifact) {
      const outputPath = resolve(PROJECT_ROOT, cronExpand(out.artifact, ctx));
      if (!existsSync(outputPath)) {
        missingOutputs.push(out.artifact);
      }
    }
  }
  if (missingOutputs.length > 0) {
    return { success: false, error: `AI agent did not create expected output(s): ${missingOutputs.join(", ")}`, messages: sessionMessages, sessionId };
  }

  // Inspect output file contents for failure indicators (JSON files only).
  // The agent may write a results file that documents API errors.
  for (const out of step.outputs || []) {
    if (out.artifact && (out.format === "json" || out.artifact.endsWith(".json"))) {
      const outputPath = resolve(PROJECT_ROOT, cronExpand(out.artifact, ctx));
      try {
        const content = readFileSync(outputPath, "utf-8");
        const data = JSON.parse(content);
        // Check array of results where each item has a status/error field
        if (Array.isArray(data)) {
          const failedItems = data.filter(item => {
            if (!item || typeof item !== "object") return false;
            // Check for common failure indicators in the data
            const s = item.status || item.api_status || item.buffer_status || item.http_status || "";
            const sStr = String(s).toLowerCase();
            if (sStr === "failed" || sStr === "error") return true;
            if (typeof s === "number" && s >= 400) return true;
            if (item.error && typeof item.error === "string" && item.error.length > 0) return true;
            if (item.published_url === null && item.api_status && item.api_status >= 400) return true;
            return false;
          });
          if (failedItems.length > 0 && failedItems.length === data.length) {
            // ALL items failed
            const sample = failedItems[0];
            const errMsg = sample.error || sample.api_response?.error || `HTTP ${sample.api_status || sample.status}`;
            return {
              success: false,
              error: `All ${failedItems.length} items failed: ${errMsg}`,
              messages: sessionMessages,
              sessionId,
            };
          } else if (failedItems.length > 0) {
            // Partial failure — still mark as failed but note partial
            const errMsg = failedItems[0].error || failedItems[0].api_response?.error || `HTTP ${failedItems[0].api_status || failedItems[0].status}`;
            return {
              success: false,
              error: `${failedItems.length}/${data.length} items failed: ${errMsg}`,
              messages: sessionMessages,
              sessionId,
            };
          }
        }
        // Check single object with error/status
        else if (data && typeof data === "object") {
          const s = String(data.status || data.api_status || "").toLowerCase();
          if (s === "failed" || s === "error" || (typeof data.api_status === "number" && data.api_status >= 400)) {
            return {
              success: false,
              error: `Step output indicates failure: ${data.error || data.message || s}`,
              messages: sessionMessages,
              sessionId,
            };
          }
        }
      } catch (e) {
        // File isn't valid JSON or can't be read — skip content inspection
      }
    }
  }

  // Validate JSON output is non-empty (empty arrays/objects likely indicate the agent
  // fabricated a file without actually producing meaningful content)
  for (const out of step.outputs || []) {
    if (!out.artifact) continue;
    if (out.format !== "json" && !out.artifact.endsWith(".json")) continue;
    const outputPath = resolve(PROJECT_ROOT, cronExpand(out.artifact, ctx));
    try {
      const content = readFileSync(outputPath, "utf-8");
      const data = JSON.parse(content);
      if (Array.isArray(data) && data.length === 0) {
        return { success: false, error: `Output ${out.artifact} is an empty array — no data was produced`, messages: sessionMessages, sessionId };
      }
      if (data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === 0) {
        return { success: false, error: `Output ${out.artifact} is an empty object — no data was produced`, messages: sessionMessages, sessionId };
      }
    } catch { /* skip */ }
  }

  return { success: true, cost: 0, messages: sessionMessages, sessionId };
}

/**
 * Execute a single API step using fetch().
 */
async function cronRunApiStep(step, ctx, cronAbort) {
  const method  = (step.method || "POST").toUpperCase();
  const url     = cronExpand(step.url, ctx);
  const headers = {};
  for (const [k, v] of Object.entries(step.headers || {})) {
    headers[cronExpand(k, ctx)] = cronExpand(v, ctx);
  }
  let body = undefined;
  if (step.body_template) {
    const isJson = Object.entries(headers).some(([k, v]) =>
      k.toLowerCase() === "content-type" && v.toLowerCase().includes("application/json")
    );
    if (isJson) {
      // For JSON bodies, build the body by JSON-escaping substituted values
      body = cronExpandJson(step.body_template, ctx);
    } else {
      body = cronExpand(step.body_template, ctx);
    }
  }

  addLog("system", `  API call: ${method} ${url}`);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), step.timeout_ms || 30000);

  // If the cron pipeline is stopped, also abort this request
  const onCronAbort = () => controller.abort();
  if (cronAbort?.signal) {
    if (cronAbort.signal.aborted) { clearTimeout(timeoutId); return { success: false, error: "Aborted" }; }
    cronAbort.signal.addEventListener("abort", onCronAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body || undefined,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    cronAbort?.signal?.removeEventListener("abort", onCronAbort);
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return { success: false, error: `HTTP ${res.status} ${res.statusText}: ${text.substring(0, 200)}` };
    }
    return { success: true };
  } catch (err) {
    clearTimeout(timeoutId);
    cronAbort?.signal?.removeEventListener("abort", onCronAbort);
    if (err.name === "AbortError") {
      if (cronAbort?.signal?.aborted) return { success: false, error: "Aborted by cron stop" };
      return { success: false, error: "API request timed out" };
    }
    return { success: false, error: err.message };
  }
}

/**
 * Execute a single cron pipeline step (with retries).
 */
async function cronExecuteStep(stepDef, runState, ctx, abort) {
  const stepState = runState.steps.find((s) => s.id === stepDef.id);
  const maxRetries = stepDef.retries ?? 1;
  const onFailure  = stepDef.on_failure || "retry";
  const maxAttempts = onFailure === "retry" ? maxRetries + 1 : 1;

  stepState.status = "in_progress";
  stepState.started_at = new Date().toISOString();
  saveCronState(runState);
  // Broadcast so frontend sees the step transition to "in_progress" in real time
  broadcastWs({ event: "refresh", data: loadFullState() });

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (abort?.signal?.aborted) {
      stepState.status = "failed";
      stepState.error = "Aborted";
      saveCronState(runState);
      return { success: false, error: "Aborted", onFailure };
    }

    stepState.attempt = attempt;
    saveCronState(runState);

    addLog("system", `  Step "${stepDef.name}" — attempt ${attempt}/${maxAttempts}`);

    let result;
    try {
      if (stepDef.type === "agent") {
        result = await cronRunAgentStep(stepDef, ctx, abort);
      } else if (stepDef.type === "video") {
        // Video step: render a Remotion composition to an output file
        const videoInfo = findVideoStep(stepDef);
        if (!videoInfo || !videoInfo.composition) {
          result = { success: false, error: `Video step is missing required "composition" field. Specify a Remotion composition ID registered in remotion/Root.tsx.` };
        } else {
          // Determine the output path from the step's outputs
          const outputArtifact = (stepDef.outputs || [])[0];
          const outputMp4Path = outputArtifact?.artifact
            ? cronExpand(outputArtifact.artifact, ctx)
            : `deliverables/videos/${videoInfo.composition}-${ctx.run.date}.mp4`;

          addLog("system", `  Rendering Remotion composition "${videoInfo.composition}" → ${outputMp4Path}`);
          result = await renderRemotionVideo(videoInfo.composition, outputMp4Path, {
            disableAudio: videoInfo.renderOpts.disable_audio || false,
            frameStart: videoInfo.renderOpts.frame_start ?? null,
            frameEnd: videoInfo.renderOpts.frame_end ?? null,
            quality: videoInfo.renderOpts.quality ?? null,
            scale: videoInfo.renderOpts.scale ?? null,
            codec: videoInfo.renderOpts.codec || "h264",
            fps: videoInfo.renderOpts.fps ?? null,
            timeoutMs: stepDef.timeout_ms || 300_000,
          });
        }
      } else if (stepDef.type === "api") {
        // Smart routing: if a matching MCP tool is available, upgrade to agent step
        const mcpMatch = findMatchingMcp(stepDef);
        if (mcpMatch && mcpMatch.connected) {
          addLog("system", `  MCP "${mcpMatch.mcp}" detected — upgrading to smart agent step`);
          result = await cronRunApiViaAgent(stepDef, ctx, abort, mcpMatch.mcp);
        } else if (mcpMatch && !mcpMatch.connected) {
          // MCP is listed but credentials are missing — fail immediately with actionable error
          const keys = mcpMatch.missingKeys.join(", ");
          addLog("warn", `  ✘ MCP "${mcpMatch.mcp}" is configured but missing API key(s): ${keys}`);
          result = { success: false, error: `MCP "${mcpMatch.mcp}" is configured but not connected — missing environment variable(s): ${keys}. Set them in your .env or environment and restart.` };
        } else {
          result = await cronRunApiStep(stepDef, ctx, abort);
        }
      } else {
        result = { success: false, error: `Unknown step type: "${stepDef.type}"` };
      }
    } catch (err) {
      result = { success: false, error: `Unexpected error: ${err.message || err}` };
    }

    stepState.cost = (stepState.cost || 0) + (result.cost || 0);

    if (result.success) {
      stepState.status       = "completed";
      stepState.completed_at = new Date().toISOString();
      stepState.error        = null;
      stepState.messages     = result.messages || [];
      stepState.sessionId    = result.sessionId || null;
      runState.total_cost    = (runState.total_cost || 0) + (result.cost || 0);
      saveCronState(runState);
      addLog("system", `  ✔ Step "${stepDef.name}" completed`);
      return { success: true };
    } else {
      lastError = result.error || "Unknown error";
      // Save messages even on failure (for debugging)
      stepState.messages = result.messages || stepState.messages || [];
      stepState.sessionId = result.sessionId || stepState.sessionId || null;
      addLog("warn", `  ✘ Step "${stepDef.name}" failed: ${lastError}`);
      if (attempt < maxAttempts) {
        addLog("system", `  Retrying step (${attempt + 1}/${maxAttempts}) in 5s...`);
        // Wait 5s but check abort every 500ms so stop is responsive
        for (let w = 0; w < 10; w++) {
          if (abort?.signal?.aborted) break;
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    }
  }

  stepState.status       = "failed";
  stepState.completed_at = new Date().toISOString();
  stepState.error        = lastError;
  runState.total_cost    = (runState.total_cost || 0) + (stepState.cost || 0);
  saveCronState(runState);

  return { success: false, error: lastError, onFailure };
}

/**
 * Execute a single cron pipeline run (all steps sequentially).
 * Returns { success, runState }
 */
async function cronExecuteRun(def, runIndex, abort) {
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const runState = {
    run_id:       runId,
    run_index:    runIndex,
    pipeline:     def.name,
    started_at:   new Date().toISOString(),
    status:       "in_progress",
    current_step: null,
    steps:        def.steps.map((s) => ({
      id:           s.id,
      name:         s.name,
      status:       "pending",
      attempt:      0,
      started_at:   null,
      completed_at: null,
      error:        null,
      cost:         0,
    })),
    total_cost:  0,
    error:       null,
  };

  saveCronState(runState);
  broadcastWs({ event: "cron:run:start", data: { runId, runIndex } });

  // Capture log start index so we can slice per-run logs later
  const logStartIndex = pipelineLogs.length;

  const runCtx = {
    id:    runId,
    index: runIndex,
    date:  runState.started_at.split("T")[0],
    time:  runState.started_at,
  };

  let runSuccess = true;
  let exitReason = null;
  const outputCtx = {};
  const stepSummaries = {}; // stepId → summary string of what the step produced

  for (const stepDef of def.steps) {
    if (abort?.signal?.aborted) {
      runSuccess = false;
      exitReason = "Scheduler stopped";
      break;
    }

    const stepState = runState.steps.find((s) => s.id === stepDef.id);

    // Check depends_on
    for (const dep of stepDef.depends_on || []) {
      const depState = runState.steps.find((s) => s.id === dep);
      if (!depState || depState.status !== "completed") {
        const depName = def.steps.find(s => s.id === dep)?.name || dep;
        const msg = `Step "${stepDef.name}" skipped — depends on "${depName}" which did not complete`;
        addLog("warn", `  ✘ ${msg}`);
        stepState.status = "failed";
        stepState.error  = msg;
        saveCronState(runState);
        broadcastWs({ event: "cron:step:end", data: { runId, stepId: stepDef.id, success: false } });
        broadcastWs({ event: "refresh", data: loadFullState() });
        runSuccess = false;
        exitReason = msg;
        break;
      }
    }
    if (!runSuccess) break;

    const ctx = { run: runCtx, outputs: outputCtx, env: { ...process.env, ...getMergedEnv() }, pipeline: def, stepSummaries };
    saveCronState(runState);

    // Broadcast step start — send both the specific event and a full refresh
    // so the frontend updates the step status in real time
    broadcastWs({ event: "cron:step:start", data: { runId, stepId: stepDef.id, stepName: stepDef.name } });
    broadcastWs({ event: "refresh", data: loadFullState() });

    const result = await cronExecuteStep(stepDef, runState, ctx, abort);

    // Update output context for downstream steps
    if (result.success) {
      cronLoadStepOutputs(stepDef, outputCtx, ctx);

      // Generate a summary of what this step produced for downstream context
      stepSummaries[stepDef.id] = cronGenerateStepSummary(stepDef, outputCtx, ctx);

      // Validate data contracts — warn if downstream steps reference fields that don't exist
      const contracts = cronValidateDataContracts(stepDef, outputCtx, def);
      if (!contracts.valid) {
        for (const m of contracts.missing) {
          addLog("warn", `  ⚠ Data contract: step "${m.referencedBy}" references {{steps.${stepDef.id}.outputs.${m.field}}} but field "${m.field}" is missing from output`);
        }
      }
    }

    // Broadcast step result — send both the specific event and a full refresh
    broadcastWs({ event: "cron:step:end", data: { runId, stepId: stepDef.id, success: result.success } });
    broadcastWs({ event: "refresh", data: loadFullState() });

    if (!result.success) {
      const onFailure = result.onFailure || stepDef.on_failure || "stop";
      if (onFailure === "stop" || onFailure === "retry") {
        runSuccess = false;
        exitReason = `Step "${stepDef.name}" failed: ${result.error}`;
        break;
      }
      // on_failure === "continue" → keep going
    }
  }

  // Finalize
  runState.status       = runSuccess ? "completed" : "failed";
  runState.current_step = null;
  runState.error        = exitReason || null;
  runState.completed_at = new Date().toISOString();
  saveCronState(runState);

  // Append to history (including per-run logs)
  const runLogs = pipelineLogs.slice(logStartIndex).map(l => ({ ...l }));
  appendCronHistory({
    run_id:       runState.run_id,
    run_index:    runState.run_index,
    started_at:   runState.started_at,
    completed_at: runState.completed_at,
    status:       runState.status,
    total_cost:   runState.total_cost,
    steps:        runState.steps.map((s) => ({ id: s.id, name: s.name, status: s.status, cost: s.cost, error: s.error, messages: s.messages || [], sessionId: s.sessionId || null })),
    error:        runState.error,
    logs:         runLogs,
  });

  broadcastWs({ event: "cron:run:end", data: { runId, runIndex, success: runSuccess } });
  broadcastWs({ event: "refresh", data: loadFullState() });

  if (runSuccess) {
    addLog("system", `✔ Run #${runIndex} completed successfully — cost: ${fmtCostLog(runState.total_cost)}`);
  } else {
    addLog("warn", `✘ Run #${runIndex} failed: ${exitReason}`);
  }

  return { success: runSuccess, runState };
}

/**
 * The inline scheduler loop.  Runs in the server process.
 * Schedules the next run after each completed run (or waits for the cron expression).
 * Stops when cronSchedulerRunning becomes false or abort signal fires.
 */
async function cronSchedulerLoop(def, abort, loopOptions = {}) {
  let history;
  try { history = JSON.parse(readFileSync(CRON_HISTORY_FILE, "utf-8")); }
  catch { history = { runs: [] }; }
  let runIndex = history.runs.length + 1;
  const maxRuns = def.schedule?.max_runs ?? 0;
  // When user explicitly starts the pipeline, count only runs from this session
  let sessionRunCount = 0;

  addLog("system", `Scheduler started — pipeline: "${def.name}"`);
  if (def.schedule?.type === "cron") {
    addLog("system", `Schedule: ${def.schedule.cron}`);
  } else if (def.schedule?.interval) {
    addLog("system", `Interval: ${def.schedule.interval}`);
  }
  if (maxRuns > 0) addLog("system", `Max runs: ${maxRuns}`);

  while (cronSchedulerRunning && !abort.signal.aborted) {
    // Check pause
    if (cronIsPaused(def)) {
      addLog("system", "Scheduler paused — waiting to resume…");
      // Wait in 10s chunks until unpaused or stopped
      while (cronIsPaused(def) && cronSchedulerRunning && !abort.signal.aborted) {
        await new Promise((r) => {
          cronSchedulerWakeup = r;
          cronSchedulerTimer = setTimeout(() => { cronSchedulerWakeup = null; r(); }, 10_000);
        });
        cronSchedulerTimer = null;
        cronSchedulerWakeup = null;
      }
      if (!cronSchedulerRunning || abort.signal.aborted) break;
      continue; // Re-check pause state
    }

    // Check max_runs
    // When resetRunCount is set (user explicitly clicked Start/Run Now), only count
    // runs from this session, not historical runs.
    const effectiveRunCount = loopOptions.resetRunCount ? sessionRunCount : (runIndex - 1);
    if (maxRuns > 0 && effectiveRunCount >= maxRuns) {
      addLog("system", `Max runs reached (${maxRuns}). Stopping scheduler.`);
      break;
    }

    // Calculate wait time for next run
    let lastRunHistory;
    try { lastRunHistory = JSON.parse(readFileSync(CRON_HISTORY_FILE, "utf-8")); }
    catch { lastRunHistory = { runs: [] }; }
    const lastRun = lastRunHistory.runs[lastRunHistory.runs.length - 1];
    const lastRunAt = lastRun?.completed_at || lastRun?.started_at || null;

    let waitMs;
    try {
      waitMs = cronMsUntilNextRun(def, lastRunAt);
    } catch (err) {
      addLog("warn", `Cron schedule error: ${err.message}. Defaulting to 1h.`);
      waitMs = 3600_000;
    }

    // Check if a force-run was requested — skip the wait entirely
    if (cronForceRunRequested) {
      cronForceRunRequested = false;
      addLog("system", "Force run — executing immediately");
    } else if (waitMs > 0) {
      const nextAt = new Date(Date.now() + waitMs).toISOString();
      addLog("system", `Next run in ${Math.ceil(waitMs / 1000)}s (at ${nextAt})`);

      // Broadcast next run time so UI can show it
      broadcastWs({ event: "cron:next", data: { nextRunAt: nextAt } });

      // Sleep in 10s chunks so we can react to pause/stop/force-run
      let remaining = waitMs;
      while (remaining > 0 && cronSchedulerRunning && !abort.signal.aborted) {
        if (cronIsPaused(def)) break; // re-enter pause loop
        if (cronForceRunRequested) { cronForceRunRequested = false; addLog("system", "Force run requested — skipping wait"); break; }
        const chunk = Math.min(10_000, remaining);
        await new Promise((r) => {
          cronSchedulerWakeup = r;
          cronSchedulerTimer = setTimeout(() => { cronSchedulerWakeup = null; r(); }, chunk);
        });
        cronSchedulerTimer = null;
        cronSchedulerWakeup = null;
        remaining -= chunk;
      }
      if (!cronSchedulerRunning || abort.signal.aborted) break;
      if (cronIsPaused(def)) continue; // go back to pause check
    }

    // Execute run
    addLog("system", `═══ Starting run #${runIndex} ═══`);
    broadcastWs({ event: "refresh", data: loadFullState() });

    cronCurrentRunAbort = new AbortController();
    cronCurrentRunPromise = cronExecuteRun(def, runIndex, cronCurrentRunAbort);
    try {
      await cronCurrentRunPromise;
    } catch (err) {
      addLog("error", `Cron run #${runIndex} crashed unexpectedly: ${err.message || err}`);
    }
    cronCurrentRunPromise = null;
    cronCurrentRunAbort = null;
    runIndex++;
    sessionRunCount++;

    // Broadcast updated state after run
    broadcastWs({ event: "refresh", data: loadFullState() });
  }

  addLog("system", "Cron scheduler stopped.");
  cronSchedulerRunning = false;
  cronSchedulerTimer = null;
  cronSchedulerWakeup = null;
  cronSchedulerAbort = null;
  cronCurrentRunAbort = null;
  cronCurrentRunPromise = null;
  cronForceRunRequested = false;
  broadcastWs({ event: "cron:exit", data: { code: 0, signal: null, message: "Cron scheduler stopped" } });
  setTimeout(() => broadcastWs({ event: "refresh", data: loadFullState() }), 300);
}

// ── Public cron control functions (called from API endpoints) ────────────

function startCronPipeline(options = {}) {
  if (cronPipelineStarting) {
    return { success: false, error: "Cron pipeline start already in progress" };
  }
  if (cronSchedulerRunning) {
    return { success: false, error: "Cron pipeline is already running" };
  }
  if (pipelineProcess && !pipelineProcess.killed) {
    return { success: false, error: "Orchestrated pipeline is running — stop it first" };
  }

  // Verify project is in cron mode
  const mode = getProjectMode();
  if (mode !== "cron") {
    return { success: false, error: `Project is in "${mode}" mode — switch to cron mode first` };
  }

  // Auto-restore PIPELINE_DEF.yml from template if missing (e.g. after git pull)
  if (!ensureCronDefinition()) {
    return { success: false, error: "No cron pipeline definition found (cron/PIPELINE_DEF.yml). Set up the pipeline first." };
  }

  const def = loadCronDefinition();
  if (!def || !def.steps || def.steps.length === 0) {
    return { success: false, error: "Pipeline definition is invalid or has no steps." };
  }

  // If resetRunCount is requested (e.g. user explicitly starting after max_runs reached),
  // pass it through so the scheduler loop can ignore the max_runs limit for this session.
  const resetRunCount = options.resetRunCount || false;

  cronPipelineStarting = true;
  pipelineLogs = [];
  killOrphanedOpencode();

  addLog("system", `Starting pipeline: "${def.name}" (${def.steps.length} steps)`);

  cronSchedulerRunning = true;
  const schedulerAbort = new AbortController();
  cronSchedulerAbort = schedulerAbort; // Scheduler-level abort (for the loop itself)

  // Run the scheduler loop (async, not awaited — it runs in the background)
  cronSchedulerLoop(def, schedulerAbort, { resetRunCount }).catch((err) => {
    addLog("warn", `Cron scheduler loop error: ${err.message}`);
    cronSchedulerRunning = false;
    cronSchedulerAbort = null;
    cronSchedulerWakeup = null;
    cronCurrentRunAbort = null;
    cronCurrentRunPromise = null;
    cronForceRunRequested = false;
  });

  cronPipelineStarting = false;

  broadcastWs({
    event: "pipeline:start",
    data: { pid: process.pid, mode: "cron-inline" },
  });

  return { success: true, pid: process.pid };
}

async function stopCronPipeline() {
  if (!cronSchedulerRunning) {
    // Even if the scheduler isn't running, clean up stale state
    cleanupStaleCronState("Stopped (scheduler not running)");
    broadcastWs({ event: "refresh", data: loadFullState() });
    return { success: false, error: "No running cron pipeline to stop" };
  }
  addLog("system", "Stopping cron scheduler...");

  try {
    // Signal the scheduler loop and any active run to stop
    cronSchedulerRunning = false;
    if (cronSchedulerTimer) {
      clearTimeout(cronSchedulerTimer);
      cronSchedulerTimer = null;
    }
    // Wake up any pending sleep so the loop exits immediately
    if (cronSchedulerWakeup) {
      cronSchedulerWakeup();
      cronSchedulerWakeup = null;
    }
    // Abort the scheduler-level abort controller (stops the loop's wait cycles)
    if (cronSchedulerAbort) {
      cronSchedulerAbort.abort();
    }
    // Abort the per-run abort controller (stops current step execution)
    if (cronCurrentRunAbort) {
      cronCurrentRunAbort.abort();
    }

    // Wait a bit for the current run to wind down
    if (cronCurrentRunPromise) {
      try {
        await Promise.race([
          cronCurrentRunPromise,
          new Promise((r) => setTimeout(r, 8000)),
        ]);
      } catch { /* ignore */ }
    }

    cronCurrentRunAbort = null;
    cronCurrentRunPromise = null;
    cronSchedulerRunning = false;
    cronForceRunRequested = false;

    // Abort the active AI session via the SDK (so the LLM actually stops)
    try { await abortActiveSession("cron-stop"); } catch { /* ignore */ }

    // Clean up stale in_progress state
    cleanupStaleCronState("Stopped by user");

    // Also kill any orphaned opencode processes that callLLM may have left
    try { killOrphanedOpencode(); } catch { /* ignore */ }
    try { killOrphanedOpencodeServe(); } catch { /* ignore */ }

    broadcastWs({ event: "cron:exit", data: { code: 0, signal: null, message: "Cron pipeline stopped" } });
    setTimeout(() => broadcastWs({ event: "refresh", data: loadFullState() }), 300);

    return { success: true, message: "Cron pipeline stopped" };
  } catch (err) {
    addLog("warn", `stopCronPipeline error: ${err.message}`);
    // Ensure we're in a clean state even if something went wrong
    cronSchedulerAbort = null;
    cronCurrentRunAbort = null;
    cronCurrentRunPromise = null;
    cronSchedulerRunning = false;
    cronForceRunRequested = false;
    cleanupStaleCronState("Stopped (error during cleanup)");
    return { success: true, message: "Cron pipeline stopped (with cleanup errors)" };
  }
}

/**
 * Clean up stale cron STATE.json — mark in_progress runs/steps as failed.
 * Called on stop and on server startup to recover from crashes.
 */
function cleanupStaleCronState(reason = "Interrupted") {
  try {
    const state = loadCronState();
    if (!state || state.status !== "in_progress") return;

    state.status = "failed";
    state.error = reason;
    state.completed_at = new Date().toISOString();
    state.current_step = null;

    for (const step of state.steps || []) {
      if (step.status === "in_progress") {
        step.status = "failed";
        step.error = reason;
        step.completed_at = new Date().toISOString();
      }
    }

    saveCronState(state);
    addLog("system", `Cleaned up stale cron state: ${reason}`);
  } catch (err) {
    addLog("warn", `Failed to clean up stale cron state: ${err.message}`);
  }
}

/**
 * Kill any orphaned `opencode serve` processes (spawned by callLLM on random ports).
 * These use `--port=0` so they don't show on port 4096.
 */
function killOrphanedOpencodeServe() {
  try {
    const result = execSync("pgrep -f 'opencode serve' 2>/dev/null || true", { encoding: "utf-8" }).trim();
    if (result) {
      const pids = result.split("\n").filter(Boolean);
      for (const pid of pids) {
        try {
          process.kill(parseInt(pid, 10), "SIGTERM");
          addLog("system", `Killed orphaned opencode serve process (PID ${pid})`);
        } catch { /* already dead */ }
      }
    }
  } catch { /* ignore — cleanup is best-effort */ }
}

function pauseCronPipeline() {
  // Write pause file so the scheduler stops scheduling new runs
  ensureCronRuntimeDir();
  writeFileSync(
    CRON_PAUSE_FILE,
    JSON.stringify({ paused: true, pausedAt: new Date().toISOString(), source: "dashboard" }, null, 2),
    "utf-8"
  );
  addLog("system", "Cron pipeline paused (no new runs will start)");

  // The scheduler loop checks pause state in its sleep chunks and will stop scheduling.
  // We do NOT abort a currently executing run — it will finish, but no new run will start.

  broadcastWs({ event: "refresh", data: loadFullState() });

  return { success: true };
}

function resumeCronPipeline() {
  // Clear pause file
  try {
    if (existsSync(CRON_PAUSE_FILE)) {
      writeFileSync(CRON_PAUSE_FILE, JSON.stringify({ paused: false, resumedAt: new Date().toISOString(), source: "dashboard" }, null, 2), "utf-8");
    }
  } catch (err) {
    return { success: false, error: `Could not clear pause: ${err.message}` };
  }
  addLog("system", "Cron pipeline resumed");

  // If scheduler is not running, start it
  if (!cronSchedulerRunning) {
    return startCronPipeline({});
  }

  broadcastWs({ event: "refresh", data: loadFullState() });

  return { success: true };
}

/**
 * Force an immediate run of the cron pipeline, bypassing the schedule wait.
 *
 * If the scheduler is already running and waiting for its next scheduled time,
 * this sets a flag that makes the sleep loop break immediately so the next run
 * fires right away.  If there is already a run in progress, we reject (you must
 * wait for it to finish).  If the scheduler is not running at all, we start it
 * with the force-run flag pre-set so the first run happens immediately without
 * waiting for the schedule.
 */
function forceRunCronPipeline() {
  // Reject if a run is already executing
  if (cronCurrentRunPromise) {
    return { success: false, error: "A cron run is already in progress — wait for it to finish" };
  }

  const mode = getProjectMode();
  if (mode !== "cron") {
    return { success: false, error: `Project is in "${mode}" mode — switch to cron mode first` };
  }

  const defPath = resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml");
  if (!existsSync(defPath)) {
    return { success: false, error: "No cron pipeline definition found. Set up the pipeline first." };
  }

  // If paused, unpause first so the scheduler doesn't spin in its pause loop
  if (existsSync(CRON_PAUSE_FILE)) {
    try {
      const pause = JSON.parse(readFileSync(CRON_PAUSE_FILE, "utf-8"));
      if (pause.paused) {
        writeFileSync(
          CRON_PAUSE_FILE,
          JSON.stringify({ paused: false, resumedAt: new Date().toISOString(), source: "force-run" }, null, 2),
          "utf-8"
        );
        addLog("system", "Force-run: automatically unpaused the scheduler");
      }
    } catch { /* ignore parse errors */ }
  }

  cronForceRunRequested = true;

  if (cronSchedulerRunning) {
    // Wake up the scheduler sleep immediately so it picks up the force-run flag
    if (cronSchedulerTimer) {
      clearTimeout(cronSchedulerTimer);
      cronSchedulerTimer = null;
    }
    if (cronSchedulerWakeup) {
      cronSchedulerWakeup();
      cronSchedulerWakeup = null;
    }
    addLog("system", "Force-run: interrupting schedule wait — next run will start immediately");
    broadcastWs({ event: "refresh", data: loadFullState() });
    return { success: true, message: "Force-run requested — the scheduler will execute a run immediately" };
  }

  // Scheduler is not running — start it; the flag is already set so it will skip the first wait
  addLog("system", "Force-run: starting scheduler with immediate first run");
  const result = startCronPipeline({ resetRunCount: true });
  return result;
}
async function abortActiveSession(reason = "stop") {
  const sessionFile = resolve(PROJECT_ROOT, "runtime/.active_session");
  try {
    if (!existsSync(sessionFile)) return;
    const data = JSON.parse(readFileSync(sessionFile, "utf-8"));
    const sessionId = data?.sessionId;
    const baseUrl = data?.url || "http://localhost:4096";
    if (!sessionId) return;
    addLog("system", `Aborting active opencode session ${sessionId} (${reason})...`);
    const res = await fetch(`${baseUrl}/session/${sessionId}/abort`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      addLog("system", `Session ${sessionId} aborted successfully`);
    } else {
      addLog("warn", `Session abort returned HTTP ${res.status} — continuing with process kill`);
    }
  } catch (err) {
    addLog("warn", `Could not abort session (${err.message}) — continuing with process kill`);
  }
}

// M6: stopPipeline() is now async and returns a Promise that resolves once
// the child process has actually exited (or the timeout fires), rather than
// returning immediately while the process is still alive.
async function stopPipeline() {
  if (!pipelineProcess || pipelineProcess.killed) {
    return { success: false, error: "No running pipeline to stop" };
  }
  addLog("system", "Stopping pipeline...");
  const proc = pipelineProcess;

  // Abort the active opencode session first (async, best-effort), then kill the process
  await abortActiveSession("stop").catch(() => {});

  if (proc.killed || proc.exitCode !== null) {
    return { success: true, message: "Pipeline already exited during session abort" };
  }

  proc.kill("SIGTERM");

  // Wait for exit or force-kill after 5s
  return new Promise((resolve) => {
    let settled = false;
    const onExit = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceKillTimer);
      resolve({ success: true });
    };
    proc.once("exit", onExit);
    proc.once("error", onExit);

    const forceKillTimer = setTimeout(() => {
      if (settled) return;
      if (proc && !proc.killed && proc.exitCode === null) {
        addLog("system", "Pipeline did not exit after SIGTERM — sending SIGKILL");
        try { proc.kill("SIGKILL"); } catch { /* already dead */ }
      }
      // Also kill any orphaned opencode serve processes on the default port.
      killOrphanedOpencode();
      // Give SIGKILL a moment, then resolve regardless
      setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ success: true, message: "Force-killed after SIGTERM timeout" });
        }
      }, 500);
    }, 5000);
    if (forceKillTimer.unref) forceKillTimer.unref();
  });
}

/** Kill orphaned `opencode serve` processes that may linger after pipeline stop. */
function killOrphanedOpencode() {
  try {
    // Find opencode processes listening on the pipeline's port (4096)
    const result = execSync("lsof -ti :4096 2>/dev/null || true", { encoding: "utf-8" }).trim();
    if (result) {
      const pids = result.split("\n").filter(Boolean);
      for (const pid of pids) {
        try {
          process.kill(parseInt(pid, 10), "SIGKILL");
          addLog("system", `Killed orphaned process on port 4096 (PID ${pid})`);
        } catch { /* already dead */ }
      }
    }
  } catch { /* ignore — cleanup is best-effort */ }
}

function pausePipeline() {
  if (!pipelineProcess || pipelineProcess.killed) {
    return { success: false, error: "No running pipeline to pause" };
  }
  addLog("system", "Pausing pipeline...");

  // Write a pause marker so the pipeline runner knows this is a user-initiated
  // pause (not a crash/interrupt). The runner checks for this file in its
  // shutdown handler and sets status "paused_user" instead of "interrupted".
  const pauseMarker = resolve(PROJECT_ROOT, "runtime/.pause_requested");
  try {
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(pauseMarker, JSON.stringify({ requestedAt: new Date().toISOString(), source: "dashboard" }), "utf-8");
  } catch (err) {
    addLog("warn", `Could not write pause marker: ${err.message}`);
  }

  const proc = pipelineProcess;

  // Abort the active opencode session first (async, best-effort), then send SIGINT
  abortActiveSession("pause").finally(() => {
    if (proc.killed || proc.exitCode !== null) return;
    proc.kill("SIGINT");

    // Force-kill escalation: if SIGINT doesn't gracefully stop within 5s
    const forceKillTimer = setTimeout(() => {
      if (proc && !proc.killed && proc.exitCode === null) {
        addLog("system", "Pipeline did not pause/exit after SIGINT — sending SIGKILL");
        try { proc.kill("SIGKILL"); } catch { /* already dead */ }
      }
      killOrphanedOpencode();
    }, 5000);
    if (forceKillTimer.unref) forceKillTimer.unref();
  });

  return { success: true };
}

// ─── Express App ────────────────────────────────────────────────────────────

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true })); // Slack slash commands send form-encoded data

// ── Slack URL Verification (must be registered early, before any auth) ──────
// Slack sends a POST with { type: "url_verification", challenge: "..." } when
// you configure the Events API. It expects a plain { challenge } response
// within 3 seconds. This must bypass all auth middleware.
// Handles both /api/interrupt/slack and /api/message endpoints.
app.post(["/api/interrupt/slack", "/api/message"], (req, res, next) => {
  if (req.body?.type === "url_verification") {
    console.log(`[slack] URL verification challenge received on ${req.path}`);
    return res.status(200).json({ challenge: req.body.challenge });
  }
  // Not a challenge — continue to the full handler registered later
  next();
});

// Serve built frontend in production
if (process.env.NODE_ENV === "production") {
  const distDir = resolve(__dirname, "dist");
  if (existsSync(distDir)) {
    app.use(express.static(distDir));
  }
}

// ── Auth Routes (public — no middleware) ─────────────────────────────────────

/** Check whether auth is enabled, and validate a token if provided */
app.post("/api/auth/verify", (req, res) => {
  // If no token configured, auth is disabled — always pass
  if (!DASHBOARD_TOKEN) {
    return res.json({ valid: true, authRequired: false });
  }

  const { token } = req.body || {};
  if (!token) {
    return res.status(401).json({ valid: false, authRequired: true, error: "Token is required" });
  }

  if (token.trim() === DASHBOARD_TOKEN) {
    return res.json({ valid: true, authRequired: true });
  }

  return res.status(401).json({ valid: false, authRequired: true, error: "Invalid token" });
});

/** Quick check: is auth enabled? (no credentials needed) */
app.get("/api/auth/status", (_req, res) => {
  res.json({ authRequired: !!DASHBOARD_TOKEN });
});

// ── Protect all other /api/* routes with token auth ─────────────────────────
// NOTE: Routes registered ABOVE this line are public (no auth required).
// The Slack webhook endpoint is exempted because Slack cannot send our
// DASHBOARD_TOKEN — it authenticates via its own signing secret instead.
app.use("/api", (req, res, next) => {
  // Bypass auth for the Slack webhook endpoint (uses its own verification)
  if (req.path === "/interrupt/slack") return next();
  // Bypass auth for /api/message when Slack sends event payloads
  if (req.path === "/message" && req.body?.event) return next();
  return requireAuth(req, res, next);
});

// ── API Routes ──────────────────────────────────────────────────────────────

/** GET /api/providers — list available LLM providers and the current selection */
app.get("/api/providers", (_req, res) => {
  const providers = detectAvailableProviders();
  const selected = loadProviderSelection();
  const selectedModel = loadProviderModelSelection();
  const detected = detectAvailableModel();
  res.json({
    providers,
    selected: selected || detected?.provider || null,
    selectedModel: selectedModel || detected?.model || null,
    detected: detected ? { provider: detected.provider, model: detected.model } : null,
  });
});

/** POST /api/providers/select — set the preferred provider and optional model */
app.post("/api/providers/select", (req, res) => {
  const { provider, model } = req.body || {};
  if (!provider) {
    return res.status(400).json({ success: false, error: "Provider is required" });
  }
  const providers = detectAvailableProviders();
  const match = providers.find((p) => p.id === provider);
  if (!match) {
    return res.status(400).json({ success: false, error: `Provider "${provider}" is not available. Available: ${providers.map((p) => p.id).join(", ")}` });
  }
  // Validate model if provided
  const effectiveModel = model && match.models.find((m) => m.id === model) ? model : match.model;
  saveProviderSelection(provider, effectiveModel);
  res.json({ success: true, provider: match.id, model: effectiveModel });
});

/** POST /api/providers/reset — reset to auto-detection */
app.post("/api/providers/reset", (_req, res) => {
  try {
    if (existsSync(PROVIDER_SELECTION_FILE)) {
      rmSync(PROVIDER_SELECTION_FILE, { force: true });
    }
  } catch { /* ignore */ }
  const detected = detectAvailableModel();
  res.json({ success: true, provider: detected?.provider || null, model: detected?.model || null });
});

/** Full dashboard state — single request to hydrate the UI */
app.get("/api/dashboard", (_req, res) => {
  const data = loadFullState();
  const agents = parseAgents();
  const mcp = parseMcpServers();
  const pipelineStatus = getPipelineStatus();
  const inputFiles = loadInputStatus();
  const inputsValid = inputFiles.filter((f) => f.required).every((f) => f.filled);
  const mode = getProjectMode();
  const cronRunning = cronSchedulerRunning;
  const detectedModel = detectAvailableModel();
  res.json({
    ...data,
    agents,
    mcp,
    projectMode: mode,
    pipelineRunning: pipelineStatus.running,
    pipelinePid: pipelineStatus.pid,
    cronRunning,
    cronPid: cronSchedulerRunning ? process.pid : null,
    logs: pipelineLogs,
    inputFiles,
    inputsValid,
    provider: detectedModel ? { id: detectedModel.provider, model: detectedModel.model } : null,
  });
});

/** Pipeline status */
app.get("/api/pipeline/status", (_req, res) => {
  res.json(getPipelineStatus());
});

// ── Session Info Endpoints ────────────────────────────────────────────────────

/** Get the currently active session (from runtime/.active_session) */
app.get("/api/session/active", (_req, res) => {
  const sessionFile = resolve(PROJECT_ROOT, "runtime/.active_session");
  const data = safeJSON(sessionFile);
  res.json(data || { sessionId: null });
});

/**
 * Proxy: GET opencode session status for a given session ID.
 * opencode's status endpoint is GET /session/status → { [sessionId]: { type: "idle"|"busy" } }
 * We extract the entry for the requested session ID.
 */
app.get("/api/session/:id/status", async (req, res) => {
  const { id } = req.params;
  try {
    const r = await fetch(`http://localhost:4096/session/status`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return res.status(r.status).json({ error: `opencode returned ${r.status}` });
    const all = await r.json();
    // all is { [sessionId]: { type: "idle"|"busy", ... } }
    const status = all[id] ?? null;
    res.json({ sessionId: id, status });
  } catch (err) {
    res.status(503).json({ error: err.message });
  }
});

/**
 * Proxy: GET opencode session messages for a given session ID.
 * Returns Array<{ info: Message, parts: Part[] }>
 */
app.get("/api/session/:id/messages", async (req, res) => {
  const { id } = req.params;
  try {
    const r = await fetch(`http://localhost:4096/session/${id}/message`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return res.status(r.status).json({ error: `opencode returned ${r.status}` });
    res.json(await r.json());
  } catch (err) {
    res.status(503).json({ error: err.message });
  }
});

/** Server heartbeat — includes pipeline health snapshot */
app.get("/api/heartbeat", (_req, res) => {
  res.json(buildHeartbeat());
});

/** Start pipeline */
app.post("/api/pipeline/start", (req, res) => {
  const result = startPipeline(req.body || {});
  res.json(result);
});

/** Stop pipeline */
app.post("/api/pipeline/stop", async (_req, res) => {
  try {
    const result = await stopPipeline();
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** Pause pipeline */
app.post("/api/pipeline/pause", (_req, res) => {
  res.json(pausePipeline());
});

/** Resume pipeline (starts a new process that auto-resumes from state) */
app.post("/api/pipeline/resume", (req, res) => {
  // Mark as explicit resume so startPipeline() doesn't auto-add --fresh
  const options = { ...(req.body || {}), _isResume: true };
  const result = startPipeline(options);
  res.json(result);
});

// ── Cron Pipeline Endpoints ─────────────────────────────────────────────────

/** GET /api/project/mode — return current project mode */
app.get("/api/project/mode", (_req, res) => {
  res.json({ mode: getProjectMode() });
});

/** GET /api/cron/status — return current cron state + pause + definition summary */
app.get("/api/cron/status", (_req, res) => {
  const cronState = loadCronState();
  const cronPause = loadCronPause();
  const def = loadCronDefinition();
  const history = loadCronHistory();
  const running = cronSchedulerRunning;

  // Compute summary fields the frontend expects
  const totalRuns = history.length;
  const lastEntry = history[history.length - 1] || null;
  const lastRunAt = lastEntry?.completed_at || lastEntry?.started_at || null;

  // Compute next run time if scheduler is running
  let nextRunAt = null;
  if (running && def && !cronPause?.paused) {
    try {
      const waitMs = cronMsUntilNextRun(def, lastRunAt);
      if (waitMs > 0) nextRunAt = new Date(Date.now() + waitMs).toISOString();
    } catch { /* ignore schedule parse errors */ }
  }

  res.json({
    mode: getProjectMode(),
    running,
    pid: cronSchedulerRunning ? process.pid : null,
    paused: cronPause?.paused === true,
    pausedAt: cronPause?.pausedAt || null,
    currentRun: cronState ? {
      ...cronState,
      // Add computed fields the frontend expects on cronState
      totalRuns,
      lastRunAt,
      nextRunAt,
      currentRun: cronState.status === "in_progress" ? cronState : null,
    } : {
      totalRuns,
      lastRunAt,
      nextRunAt,
      currentRun: null,
    },
    definition: def ? { name: def.name, description: def.description, schedule: def.schedule, stepsCount: def.steps?.length || 0, paused: def.paused } : null,
  });
});

/** POST /api/cron/start — start the cron pipeline scheduler */
app.post("/api/cron/start", (req, res) => {
  const result = startCronPipeline(req.body || {});
  res.json(result);
});

/** POST /api/cron/stop — stop the cron pipeline */
app.post("/api/cron/stop", async (_req, res) => {
  try {
    const result = await stopCronPipeline();
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** POST /api/cron/pause — pause cron scheduling */
app.post("/api/cron/pause", (_req, res) => {
  res.json(pauseCronPipeline());
});

/** POST /api/cron/resume — resume cron scheduling */
app.post("/api/cron/resume", (_req, res) => {
  res.json(resumeCronPipeline());
});

/** POST /api/cron/force-run — trigger an immediate run, bypassing the schedule */
app.post("/api/cron/force-run", (_req, res) => {
  res.json(forceRunCronPipeline());
});

/** GET /api/cron/history — return cron run history */
app.get("/api/cron/history", (_req, res) => {
  const history = loadCronHistory();
  res.json({ runs: history, total: history.length });
});

/** GET /api/cron/run/:runId/logs — return logs for a specific cron run */
app.get("/api/cron/run/:runId/logs", (req, res) => {
  const { runId } = req.params;
  const history = loadCronHistory();
  const run = history.find(r => r.run_id === runId);
  if (!run) {
    return res.status(404).json({ error: "Run not found" });
  }
  res.json({
    run_id: runId,
    logs: run.logs || [],
    steps: (run.steps || []).map(s => ({ id: s.id, name: s.name, status: s.status, messages: s.messages || [], sessionId: s.sessionId || null })),
  });
});

/**
 * POST /api/cron/run/:runId/retry — Retry failed steps from a completed run.
 * Re-executes only the failed (and downstream dependent) steps, reusing outputs
 * from previously succeeded steps.
 */
app.post("/api/cron/run/:runId/retry", async (req, res) => {
  const { runId } = req.params;

  if (cronCurrentRunPromise) {
    return res.status(409).json({ success: false, error: "A cron run is already in progress — wait for it to finish" });
  }

  if (cronSchedulerRunning) {
    return res.status(409).json({ success: false, error: "Cron scheduler is running — stop it before retrying a past run" });
  }

  const history = loadCronHistory();
  const originalRun = history.find(r => r.run_id === runId);
  if (!originalRun) {
    return res.status(404).json({ success: false, error: "Run not found" });
  }
  if (originalRun.status !== "failed") {
    return res.status(400).json({ success: false, error: "Only failed runs can be retried" });
  }

  const def = loadCronDefinition();
  if (!def || !def.steps || def.steps.length === 0) {
    return res.status(400).json({ success: false, error: "Pipeline definition is invalid or has no steps" });
  }

  // Determine which steps need re-running:
  // 1. Any step that failed
  // 2. Any step that depends (transitively) on a failed step
  const failedStepIds = new Set(
    (originalRun.steps || []).filter(s => s.status === "failed").map(s => s.id)
  );

  // Compute transitive dependents
  const stepsToRetry = new Set(failedStepIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const stepDef of def.steps) {
      if (stepsToRetry.has(stepDef.id)) continue;
      for (const dep of stepDef.depends_on || []) {
        if (stepsToRetry.has(dep)) {
          stepsToRetry.add(stepDef.id);
          changed = true;
          break;
        }
      }
    }
  }

  addLog("system", `Retrying run: re-executing ${stepsToRetry.size} step(s)`);

  // Create a new run that reuses completed steps from the original
  const retryRunId = `${Date.now()}-retry-${Math.random().toString(36).slice(2, 8)}`;
  const retryRunState = {
    run_id:       retryRunId,
    run_index:    (history.length || 0) + 1,
    pipeline:     def.name,
    started_at:   new Date().toISOString(),
    status:       "in_progress",
    current_step: null,
    retry_of:     runId,
    steps:        def.steps.map((s) => {
      const origStep = (originalRun.steps || []).find(os => os.id === s.id);
      if (!stepsToRetry.has(s.id) && origStep?.status === "completed") {
        // Reuse completed step
        return { ...origStep };
      }
      return {
        id:           s.id,
        name:         s.name,
        status:       "pending",
        attempt:      0,
        started_at:   null,
        completed_at: null,
        error:        null,
        cost:         0,
      };
    }),
    total_cost:  0,
    error:       null,
  };

  saveCronState(retryRunState);
  broadcastWs({ event: "cron:run:start", data: { runId: retryRunId, retryOf: runId } });

  const logStartIndex = pipelineLogs.length;
  const runCtx = {
    id:    retryRunId,
    index: retryRunState.run_index,
    date:  retryRunState.started_at.split("T")[0],
    time:  retryRunState.started_at,
  };

  // Respond immediately — run happens in background
  res.json({ success: true, retryRunId, stepsToRetry: [...stepsToRetry] });

  // Execute retry in background
  const abort = new AbortController();
  cronCurrentRunAbort = abort;
  cronCurrentRunPromise = (async () => {
    let runSuccess = true;
    let exitReason = null;
    const outputCtx = {};

    for (const stepDef of def.steps) {
      if (abort.signal.aborted) {
        runSuccess = false;
        exitReason = "Aborted";
        break;
      }

      const stepState = retryRunState.steps.find(s => s.id === stepDef.id);

      // Skip already-completed steps (reused from original run)
      if (stepState.status === "completed") {
        addLog("system", `  Step "${stepDef.name}" — reusing completed result from original run`);
        // Populate output context from original outputs (load JSON artifact contents)
        cronLoadStepOutputs(stepDef, outputCtx, { run: runCtx, outputs: outputCtx, env: { ...process.env, ...getMergedEnv() } });
      }

      // Check depends_on
      let depsFailed = false;
      for (const dep of stepDef.depends_on || []) {
        const depState = retryRunState.steps.find(s => s.id === dep);
        if (!depState || depState.status !== "completed") {
          stepState.status = "failed";
          stepState.error = `Depends on "${dep}" which is not completed`;
          saveCronState(retryRunState);
          runSuccess = false;
          exitReason = stepState.error;
          depsFailed = true;
          break;
        }
      }
      if (depsFailed) continue;

      retryRunState.current_step = stepDef.id;
      saveCronState(retryRunState);

      broadcastWs({ event: "cron:step:start", data: { runId: retryRunId, stepId: stepDef.id, stepName: stepDef.name } });
      broadcastWs({ event: "refresh", data: loadFullState() });

    const ctx = { run: runCtx, outputs: outputCtx, env: { ...process.env, ...getMergedEnv() }, pipeline: def, stepSummaries: {} };
      const result = await cronExecuteStep(stepDef, retryRunState, ctx, abort);

      if (result.success) {
        cronLoadStepOutputs(stepDef, outputCtx, { run: runCtx, outputs: outputCtx, env: { ...process.env, ...getMergedEnv() } });
      }

      broadcastWs({ event: "cron:step:end", data: { runId: retryRunId, stepId: stepDef.id, success: result.success } });
      broadcastWs({ event: "refresh", data: loadFullState() });

      if (!result.success) {
        const onFailure = result.onFailure || stepDef.on_failure || "stop";
        if (onFailure === "stop" || onFailure === "retry") {
          runSuccess = false;
          exitReason = `Step "${stepDef.name}" failed: ${result.error}`;
          break;
        }
      }
    }

    // Finalize
    retryRunState.status       = runSuccess ? "completed" : "failed";
    retryRunState.current_step = null;
    retryRunState.error        = exitReason || null;
    retryRunState.completed_at = new Date().toISOString();
    saveCronState(retryRunState);

    const runLogs = pipelineLogs.slice(logStartIndex).map(l => ({ ...l }));
    appendCronHistory({
      ...retryRunState,
      logs: runLogs,
    });

    broadcastWs({ event: "cron:run:end", data: { runId: retryRunId, status: retryRunState.status } });
    broadcastWs({ event: "cron:exit", data: { code: 0, signal: null, message: `Retry run finished: ${retryRunState.status}` } });
    broadcastWs({ event: "refresh", data: loadFullState() });
    addLog("system", `Retry finished: ${retryRunState.status}`);

    cronCurrentRunPromise = null;
    cronCurrentRunAbort = null;
  })().catch(err => {
    addLog("warn", `Retry failed: ${err.message}`);
    broadcastWs({ event: "cron:exit", data: { code: 1, signal: null, message: `Retry run error: ${err.message}` } });
    cronCurrentRunPromise = null;
    cronCurrentRunAbort = null;
  });
});

/**
 * PUT /api/cron/definition — Save/update the pipeline definition YAML.
 * Body: { yaml: string }
 * When the definition is edited, the next start will use the new definition.
 */
app.put("/api/cron/definition", (req, res) => {
  const { yaml: yamlContent } = req.body || {};
  if (!yamlContent || typeof yamlContent !== "string" || !yamlContent.trim()) {
    return res.status(400).json({ success: false, error: "yaml content is required" });
  }

  // Validate YAML parses correctly
  try {
    const parsed = yaml.load(yamlContent);
    if (!parsed || !parsed.steps || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
      return res.status(400).json({ success: false, error: "Pipeline definition must have at least one step" });
    }
    if (!parsed.name) {
      return res.status(400).json({ success: false, error: "Pipeline definition must have a name" });
    }
    // Validate step ID uniqueness
    const stepIds = parsed.steps.map(s => s.id).filter(Boolean);
    const duplicateIds = stepIds.filter((id, idx) => stepIds.indexOf(id) !== idx);
    if (duplicateIds.length > 0) {
      return res.status(400).json({ success: false, error: `Duplicate step IDs found: ${[...new Set(duplicateIds)].join(", ")}` });
    }
    // Validate all steps have IDs
    const missingIdSteps = parsed.steps.filter((s, i) => !s.id);
    if (missingIdSteps.length > 0) {
      return res.status(400).json({ success: false, error: `All steps must have an 'id' field` });
    }
  } catch (err) {
    return res.status(400).json({ success: false, error: `Invalid YAML: ${err.message}` });
  }

  try {
    const defPath = resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml");
    ensureDir(dirname(defPath));
    writeFileSync(defPath, yamlContent, "utf-8");
    addLog("system", "Pipeline definition updated by user");
    broadcastWs({ event: "refresh", data: loadFullState() });
    const updatedDef = loadCronDefinition();
    res.json({ success: true, definition: updatedDef ? { name: updatedDef.name, description: updatedDef.description, user_description: updatedDef.user_description || null, schedule: updatedDef.schedule, steps: updatedDef.steps?.map(s => ({ id: s.id, name: s.name, type: s.type, agent: s.agent, description: s.description, depends_on: s.depends_on || [] })) || [] } : null });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PATCH /api/cron/schedule — Update only the schedule in the pipeline definition.
 * Body: { cron: string, max_runs?: number }
 * Does NOT regenerate the pipeline — only modifies the schedule block in PIPELINE_DEF.yml.
 */
app.patch("/api/cron/schedule", (req, res) => {
  const { cron: cronExpr, max_runs: maxRuns } = req.body || {};

  if (!cronExpr || typeof cronExpr !== "string" || !cronExpr.trim()) {
    return res.status(400).json({ success: false, error: "cron expression is required" });
  }

  // Basic cron expression validation (5 fields)
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length < 5 || parts.length > 6) {
    return res.status(400).json({ success: false, error: "Invalid cron expression — expected 5 fields (minute hour day month weekday)" });
  }

  const defPath = resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml");
  const content = safeRead(defPath);
  if (!content) {
    return res.status(404).json({ success: false, error: "No pipeline definition found. Set up the pipeline first." });
  }

  try {
    const parsed = yaml.load(content);
    if (!parsed) throw new Error("Empty definition");

    // Update schedule block
    if (!parsed.schedule) parsed.schedule = {};
    parsed.schedule.type = "cron";
    parsed.schedule.cron = cronExpr.trim();
    if (maxRuns !== undefined && maxRuns !== null) {
      parsed.schedule.max_runs = parseInt(maxRuns) || 0;
    }

    const updatedYaml = yaml.dump(parsed, { lineWidth: 120, noRefs: true, quotingType: '"' });
    writeFileSync(defPath, updatedYaml, "utf-8");

    addLog("system", `Cron schedule updated to: ${cronExpr.trim()}${maxRuns ? ` (max ${maxRuns} runs)` : ""}`);
    broadcastWs({ event: "refresh", data: loadFullState() });

    const updatedDef = loadCronDefinition();
    res.json({
      success: true,
      schedule: updatedDef?.schedule || null,
      definition: updatedDef ? {
        name: updatedDef.name,
        description: updatedDef.description,
        schedule: updatedDef.schedule,
        steps: updatedDef.steps?.map(s => ({ id: s.id, name: s.name, type: s.type })) || [],
      } : null,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/cron/replan — Re-generate the pipeline definition from a description.
 * Body: { description: string, schedule?: string, name?: string, maxRuns?: number }
 * Essentially the same as /api/cron/setup but explicitly for re-planning.
 */
app.post("/api/cron/replan", async (req, res) => {
  // Forward to the setup handler — it overwrites PIPELINE_DEF.yml
  req.url = "/api/cron/setup";
  // Re-dispatch through express
  const { description, schedule, name: pipelineName, maxRuns } = req.body || {};
  if (!description || typeof description !== "string" || !description.trim()) {
    return res.status(400).json({ success: false, error: "description is required for re-planning" });
  }
  try {
    const setupHandler = app._router.stack.find(
      l => l.route && l.route.path === "/api/cron/setup" && l.route.methods.post
    );
    if (setupHandler) {
      // Just call the setup endpoint logic directly
      setupHandler.route.stack[0].handle(req, res, () => {});
    } else {
      res.status(500).json({ success: false, error: "Setup handler not found" });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** GET /api/cron/definition — return the full pipeline definition */
app.get("/api/cron/definition", (_req, res) => {
  const def = loadCronDefinition();
  if (!def) {
    return res.json({ exists: false, definition: null });
  }
  // If the definition doesn't have user_description, try to recover it from GOAL.md
  if (!def.user_description) {
    try {
      const goalPath = resolve(PROJECT_ROOT, "input/GOAL.md");
      const goalContent = safeRead(goalPath);
      if (goalContent) {
        const match = goalContent.match(/## Objective\n([\s\S]*?)(?:\n## |$)/);
        if (match) {
          def.user_description = match[1].trim();
        }
      }
    } catch { /* ignore */ }
  }
  const rawYaml = safeRead(resolve(PROJECT_ROOT, "cron/PIPELINE_DEF.yml"));
  res.json({ exists: true, definition: def, raw: rawYaml });
});

/**
 * POST /api/cron/setup — Set up a new cron project from a description.
 *
 * Body: { description: string, schedule?: string, name?: string, maxRuns?: number }
 *
 * 1. Writes runtime/PROJECT_MODE.json with mode: "cron"
 * 2. Generates cron/PIPELINE_DEF.yml from template (customized with user description)
 *    and optionally tries AI generation (if callLLM available and fast enough)
 * 3. Returns the generated definition
 */
app.post("/api/cron/setup", async (req, res) => {
  if (cronSetupInProgress) {
    return res.status(409).json({ success: false, error: "Cron setup is already in progress" });
  }

  const { description, schedule, name: pipelineName, maxRuns } = req.body || {};

  if (!description || !description.trim()) {
    return res.status(400).json({ success: false, error: "Pipeline description is required" });
  }

  cronSetupInProgress = true;
  try {
    // 1. Ensure directories exist
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    const cronDir = resolve(PROJECT_ROOT, "cron");
    const cronRuntimeDir = resolve(PROJECT_ROOT, "runtime/cron");
    for (const d of [runtimeDir, cronDir, cronRuntimeDir]) {
      if (!existsSync(d)) mkdirSync(d, { recursive: true });
    }

    // 2. Write project mode
    writeFileSync(
      resolve(runtimeDir, "PROJECT_MODE.json"),
      JSON.stringify({ mode: "cron", setAt: new Date().toISOString(), source: "dashboard" }, null, 2),
      "utf-8"
    );

    // 3. Generate PIPELINE_DEF.yml — use template and customize
    const defPath = resolve(cronDir, "PIPELINE_DEF.yml");
    let yamlContent = null;
    let aiGenerated = false;

    // Try AI generation via callLLM, but with a short timeout and isolated error handling.
    // callLLM spawns a whole opencode server which is heavyweight, so we guard carefully.
    if (typeof callLLM === "function") {
      try {
        const aiPrompt = `You are a pipeline definition generator. Given a user's description, generate a YAML pipeline definition.

Respond with ONLY valid YAML (no markdown fences, no explanation). The YAML must follow this structure:

name: "<descriptive pipeline name>"
description: "<1-2 sentence description>"
mode: cron

schedule:
  type: cron
  cron: "${schedule || "0 */6 * * *"}"
  timezone: UTC
  max_runs: ${maxRuns || 0}

paused: false

steps:
  - id: step_id
    name: "Step Name"
    type: agent
    agent: general
    description: |
      Detailed task description
    inputs: []
    outputs:
      - artifact: path/to/output
        format: json
    timeout_ms: 300000
    retries: 1
    on_failure: retry

Rules:
- Each step must have: id (snake_case), name, type, description
- For "agent" steps: include agent field (use "general", "content-writer", "developer", etc.)
- For "api" steps: include method, url, headers, body_template fields
- outputs[].artifact should be paths under runtime/cron/ or deliverables/
- Generate realistic, actionable steps based on the user's description
${pipelineName ? `\nPipeline name: ${pipelineName}` : ""}

User's pipeline description:
${description.trim()}

Generate the YAML now:`;

        const aiResult = await callLLM(aiPrompt, "Pipeline Definition Generator", 120_000);
        const aiResponse = aiResult?.text;
        if (aiResponse) {
          const cleaned = aiResponse.replace(/^```ya?ml\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
          try {
            const parsed = yaml.load(cleaned);
            if (parsed?.steps && Array.isArray(parsed.steps) && parsed.steps.length > 0) {
              // Inject user_description so we can pre-fill the form on reconfigure
              parsed.user_description = description.trim();
              yamlContent = yaml.dump(parsed, { lineWidth: -1 });
              aiGenerated = true;
            } else {
              addLog("warn", "AI-generated YAML missing steps array — falling back to template");
            }
          } catch (e) {
            addLog("warn", `AI-generated YAML is invalid: ${e.message} — falling back to template`);
          }
        }
      } catch (llmErr) {
        addLog("warn", `AI pipeline generation failed (non-fatal): ${llmErr.message}`);
        // Continue to template fallback
      }
    }

    // Fallback: parse the user's description into pipeline steps.
    // We extract individual steps from the natural-language description by
    // looking for numbered lists, bullet points, sentence boundaries with
    // action verbs, and "then"/"next"/"after that" connectors.
    if (!yamlContent) {
      const scheduleExpr = schedule || "0 */6 * * *";
      const safeName = (pipelineName || "My Cron Pipeline").replace(/"/g, '\\"');
      const safeDesc = description.trim().substring(0, 200).replace(/"/g, '\\"');

      const steps = parseDescriptionIntoSteps(description.trim());
      let stepsYaml = "";
      const prevIds = [];
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        const indent = "      ";
        const descLines = s.description.replace(/\n/g, `\n${indent}`);
        stepsYaml += `\n  - id: ${s.id}`;
        stepsYaml += `\n    name: "${s.name.replace(/"/g, '\\"')}"`;
        stepsYaml += `\n    type: agent`;
        stepsYaml += `\n    agent: general`;
        stepsYaml += `\n    description: |`;
        stepsYaml += `\n${indent}${descLines}`;
        stepsYaml += `\n    inputs: []`;
        stepsYaml += `\n    outputs: []`;
        if (prevIds.length > 0) {
          stepsYaml += `\n    depends_on: [${prevIds[prevIds.length - 1]}]`;
        }
        stepsYaml += `\n    timeout_ms: 600000`;
        stepsYaml += `\n    retries: 1`;
        stepsYaml += `\n    on_failure: retry`;
        prevIds.push(s.id);
      }

      const safeUserDesc = description.trim().replace(/"/g, '\\"').replace(/\n/g, "\\n");
      yamlContent = `name: "${safeName}"
description: "${safeDesc}"
user_description: "${safeUserDesc}"
mode: cron

schedule:
  type: cron
  cron: "${scheduleExpr}"
  timezone: UTC
  max_runs: ${maxRuns || 0}

paused: false

steps:${stepsYaml}
`;
    }

    // Write the definition
    writeFileSync(defPath, yamlContent, "utf-8");

    // Also write GOAL.md so the project isn't considered "empty"
    const goalPath = resolve(PROJECT_ROOT, "input/GOAL.md");
    const inputDir = resolve(PROJECT_ROOT, "input");
    if (!existsSync(inputDir)) mkdirSync(inputDir, { recursive: true });
    writeFileSync(goalPath, `# Project Goal\n\n## Project Name\n**${pipelineName || "Cron Pipeline Project"}**\n\n## Objective\n${description.trim()}\n\n## Mode\nCron-based scheduled pipeline\n`, "utf-8");

    // Write project title
    writeFileSync(
      resolve(runtimeDir, ".project_title"),
      JSON.stringify({ title: pipelineName || "Cron Pipeline", createdAt: new Date().toISOString() }, null, 2),
      "utf-8"
    );

    addLog("system", `Cron pipeline set up: ${pipelineName || "(unnamed)"}${aiGenerated ? " (AI-generated)" : " (template)"}`);

    // Parse the definition for the response
    const parsed = yaml.load(yamlContent);

    // Broadcast refresh
    broadcastWs({ event: "refresh", data: loadFullState() });

    res.json({
      success: true,
      definition: parsed,
      raw: yamlContent,
      mode: "cron",
      aiGenerated,
    });
  } catch (err) {
    addLog("error", `Cron setup failed: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  } finally {
    cronSetupInProgress = false;
  }
});

// ── Plan Approval Endpoints ─────────────────────────────────────────────────

const PLAN_APPROVAL_FILE = resolve(PROJECT_ROOT, "runtime/PLAN_APPROVAL.json");

/** Get current plan approval status */
app.get("/api/plan-approval", (_req, res) => {
  const approval = safeJSON(PLAN_APPROVAL_FILE);
  const pipeline = safeJSON(resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json"));
  const planContent = safeRead(resolve(PROJECT_ROOT, "pipeline/PLAN.md"));
  const planMeta = parsePlanMeta(planContent);
  const tasks = parsePlanTasks(planContent);

  // Summary stats for the UI
  const taskStats = {
    total: tasks.length,
    phases: [...new Set(tasks.map((t) => t.task_id?.split(".")[0]))].length,
    agents: [...new Set(tasks.map((t) => t.assigned_agent).filter(Boolean))].length,
    priorities: {
      P0: tasks.filter((t) => t.priority === "P0").length,
      P1: tasks.filter((t) => t.priority === "P1").length,
      P2: tasks.filter((t) => t.priority === "P2").length,
      P3: tasks.filter((t) => t.priority === "P3").length,
    },
  };

  res.json({
    approval: approval || { status: "none" },
    isPendingApproval: pipeline?.status === "pending_approval",
    planMeta,
    taskStats,
    hasPlan: tasks.length > 0,
  });
});

/** Approve the plan — writes approval file and auto-resumes pipeline */
app.post("/api/plan-approval/approve", (req, res) => {
  const { comment } = req.body || {};

  try {
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });

    writeFileSync(
      PLAN_APPROVAL_FILE,
      JSON.stringify(
        {
          status: "approved",
          approvedAt: new Date().toISOString(),
          comment: comment || null,
        },
        null,
        2
      ),
      "utf-8"
    );

    addLog("system", `Plan approved${comment ? ` with comment: ${comment}` : ""}`);

    // Auto-resume the pipeline
    const resumeResult = startPipeline({ _isResume: true });
    res.json({ success: true, resumed: resumeResult.success, pid: resumeResult.pid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** Provide feedback on the plan — writes feedback file and auto-resumes pipeline */
app.post("/api/plan-approval/feedback", (req, res) => {
  const { feedback } = req.body || {};

  if (!feedback || !feedback.trim()) {
    return res.status(400).json({ success: false, error: "Feedback text is required" });
  }

  try {
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });

    writeFileSync(
      PLAN_APPROVAL_FILE,
      JSON.stringify(
        {
          status: "feedback",
          feedback: feedback.trim(),
          submittedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf-8"
    );

    addLog("system", `Plan feedback submitted: ${feedback.trim().substring(0, 100)}...`);

    // Auto-resume the pipeline (it will pick up the feedback and re-invoke plan-refiner)
    const resumeResult = startPipeline({ _isResume: true });
    res.json({ success: true, resumed: resumeResult.success, pid: resumeResult.pid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** Reject the plan — marks pipeline as failed */
app.post("/api/plan-approval/reject", (req, res) => {
  const { reason } = req.body || {};

  try {
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });

    writeFileSync(
      PLAN_APPROVAL_FILE,
      JSON.stringify(
        {
          status: "rejected",
          reason: reason || "Rejected by human reviewer",
          rejectedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf-8"
    );

    // Update pipeline status to failed
    const pipelineFile = resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json");
    const pipeline = safeJSON(pipelineFile);
    if (pipeline) {
      pipeline.status = "failed";
      pipeline.updatedAt = new Date().toISOString();
      pipeline.pauseReason = {
        reason: "Plan rejected by human reviewer",
        detail: reason || "No reason provided",
        humanActions: [],
        blockers: [],
      };
      writeFileSync(pipelineFile, JSON.stringify(pipeline, null, 2), "utf-8");
    }

    addLog("system", `Plan rejected: ${reason || "No reason provided"}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── Project Archive ──────────────────────────────────────────────────────

/**
 * Reset project-specific directories to clean slate from templates.
 * Extracted as a helper so it can be called from both the archive endpoint
 * and the crash-recovery function (H9).
 *
 * @param {string[]} projectDirs — directory names relative to PROJECT_ROOT
 */
function resetProjectDirs(projectDirs) {
  for (const dir of projectDirs) {
    const liveDir = resolve(PROJECT_ROOT, dir);
    const templateDir = resolve(PROJECT_ROOT, "templates", dir);

    // Remove the live directory contents
    if (existsSync(liveDir)) {
      rmSync(liveDir, { recursive: true, force: true });
    }

    // Restore from template if one exists, otherwise create empty dir
    if (existsSync(templateDir)) {
      cpSync(templateDir, liveDir, { recursive: true });
      console.log(`  [archive] Reset ${dir}/ from template`);
    } else {
      mkdirSync(liveDir, { recursive: true });
      console.log(`  [archive] Reset ${dir}/ (empty — no template)`);
    }
  }

  // Clear runtime artifacts that aren't covered by templates
  const runtimeArtifacts = ["PIPELINE_RUN.json", "PAUSE_STATE.json", ".pause_requested", "PLAN_APPROVAL.json", ".source_archive", ".project_title", "PROJECT_MODE.json", ".project_env", ".mcp_config"];
  for (const artifact of runtimeArtifacts) {
    const artifactPath = resolve(PROJECT_ROOT, "runtime", artifact);
    if (existsSync(artifactPath)) {
      try { rmSync(artifactPath, { force: true }); } catch { /* best effort */ }
    }
  }
}

/**
 * H9: Recover from an interrupted archive operation.
 *
 * On server startup, scan `archived/` for directories containing an
 * `_ARCHIVE_MANIFEST.json` but no `_ARCHIVE_META.json`. The manifest
 * records which phase the archive was in when it was interrupted:
 *
 *   - phase="copying":   Archive copy was incomplete → delete partial archive (rollback)
 *   - phase="resetting": Archive copy succeeded but workspace reset was interrupted →
 *                         complete the reset, then finalize the archive.
 */
function recoverIncompleteArchive() {
  const archivedDir = resolve(PROJECT_ROOT, "archived");
  if (!existsSync(archivedDir)) return;

  let entries;
  try {
    entries = readdirSync(archivedDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch { return; }

  for (const entry of entries) {
    const manifestPath = resolve(archivedDir, entry.name, "_ARCHIVE_MANIFEST.json");
    const metaPath = resolve(archivedDir, entry.name, "_ARCHIVE_META.json");

    // If _ARCHIVE_META.json exists, the archive completed successfully
    if (existsSync(metaPath)) continue;

    // If no manifest either, this is a normal (old) archive without the new protocol
    if (!existsSync(manifestPath)) continue;

    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
    } catch {
      console.warn(`  [archive-recovery] Could not parse manifest in archived/${entry.name} — skipping`);
      continue;
    }

    console.log(`  [archive-recovery] Found incomplete archive: archived/${entry.name} (phase="${manifest.phase}")`);

    if (manifest.phase === "copying") {
      // Archive copy was incomplete — data may be partial. Rollback by deleting the archive dir.
      // The live project dirs were NOT touched yet, so no data was lost.
      console.log(`  [archive-recovery] Rollback: deleting partial archive archived/${entry.name}/`);
      try {
        rmSync(resolve(archivedDir, entry.name), { recursive: true, force: true });
        console.log(`  [archive-recovery] Rollback complete.`);
      } catch (err) {
        console.error(`  [archive-recovery] Rollback failed: ${err.message}`);
      }
    } else if (manifest.phase === "resetting") {
      // Archive copy succeeded but workspace reset was interrupted.
      // The archive has a complete copy of the original data. Complete the reset.
      console.log(`  [archive-recovery] Completing interrupted reset for archived/${entry.name}/`);
      const projectDirs = manifest.projectDirs || ["input", "pipeline", "runtime", "deliverables", "feedback"];
      try {
        resetProjectDirs(projectDirs);

        // Write final _ARCHIVE_META.json
        writeFileSync(metaPath, JSON.stringify({
          archivedAt: manifest.startedAt || new Date().toISOString(),
          archiveName: manifest.archiveName || entry.name,
          projectMeta: manifest.projectMeta || {},
          directories: projectDirs,
          recoveredFromCrash: true,
        }, null, 2) + "\n", "utf-8");

        // Remove the manifest — recovery is complete
        try { rmSync(manifestPath, { force: true }); } catch { /* non-fatal */ }

        console.log(`  [archive-recovery] Reset completed. Archive finalized.`);
      } catch (err) {
        console.error(`  [archive-recovery] Reset completion failed: ${err.message}`);
        console.error(`  [archive-recovery] Manual intervention may be needed. Archive dir: archived/${entry.name}/`);
      }
    } else {
      console.warn(`  [archive-recovery] Unknown manifest phase "${manifest.phase}" in archived/${entry.name} — skipping`);
    }
  }
}

/**
 * POST /api/project/archive
 *
 * Archives the current project state into `archived/<timestamp>-<name>/`.
 * By default, resets the workspace to a clean slate afterwards.
 *
 * Body: { name?: string, keepWorkspace?: boolean }
 *   - name: optional label appended to the archive directory
 *   - keepWorkspace: if true, DON'T reset workspace after archiving ("Save As" mode).
 *                    The workspace source marker is updated to point at the new archive.
 *                    Default: false (classic archive-and-reset behavior).
 *
 * Archived directories: input/, pipeline/, runtime/, deliverables/, feedback/
 * Reset means: copy templates/* back into the live directories, delete any
 * files that don't have templates (clean slate).
 *
 * This is GENERIC — no project-specific knowledge is needed.
 */
app.post("/api/project/archive", (req, res) => {
  if (pipelineProcess && !pipelineProcess.killed) {
    return res.status(409).json({ success: false, error: "Cannot archive while pipeline is running. Stop the pipeline first." });
  }

  try {
    const { name, keepWorkspace = false } = req.body || {};
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
    const archiveName = name ? `${timestamp}-${name.replace(/[^a-zA-Z0-9_-]/g, "_")}` : timestamp;
    const archiveDir = resolve(PROJECT_ROOT, "archived", archiveName);
    const manifestPath = resolve(archiveDir, "_ARCHIVE_MANIFEST.json");

    // Directories that contain project-specific data (archive + reset)
    const projectDirs = ["input", "pipeline", "runtime", "deliverables", "feedback", "cron"];

    addLog("system", `Archiving project to archived/${archiveName}/`);

    // M7: Suppress watcher broadcasts during the entire archive+reset process
    // to avoid a flood of WebSocket events from rmSync/cpSync file changes.
    archiveInProgress = true;

    // ─── H9: Two-phase archive with manifest for crash recovery ──────────
    // Phase 1: Copy live dirs → archive dir, write manifest with phase="copying"
    // Phase 2: Reset live dirs from templates, update manifest phase="resetting"
    // Phase 3: Write final _ARCHIVE_META.json, delete manifest (phase="complete")
    //
    // On crash between phases, server startup detects the manifest and:
    //   - phase="copying":   archive is partial → delete archive dir (rollback)
    //   - phase="resetting": archive is complete but reset incomplete → complete the reset

    // ─── Phase 1: Copy current project state into archive ────────────────
    mkdirSync(archiveDir, { recursive: true });

    // Write manifest FIRST — if we crash after this, recovery knows an archive was started
    writeFileSync(manifestPath, JSON.stringify({
      phase: "copying",
      archiveName,
      projectDirs,
      startedAt: new Date().toISOString(),
    }, null, 2) + "\n", "utf-8");

    // M8: Wrap copy in try/catch — clean up partial archive dir on failure
    try {
      for (const dir of projectDirs) {
        const srcDir = resolve(PROJECT_ROOT, dir);
        if (existsSync(srcDir)) {
          cpSync(srcDir, resolve(archiveDir, dir), { recursive: true });
        }
      }
    } catch (copyErr) {
      // M8: Copy failed — clean up the partial archive directory
      addLog("error", `Archive copy failed: ${copyErr.message} — cleaning up partial archive`);
      try { rmSync(archiveDir, { recursive: true, force: true }); } catch { /* best effort */ }
      archiveInProgress = false;
      return res.status(500).json({ success: false, error: `Archive copy failed: ${copyErr.message}` });
    }

    // Collect project metadata for the archive
    const projectMeta = {};
    const titleMarkerData = safeJSON(resolve(PROJECT_ROOT, "runtime/.project_title"));
    if (titleMarkerData?.title) {
      projectMeta.title = titleMarkerData.title;
    }
    const goalPath = resolve(PROJECT_ROOT, "input/GOAL.md");
    if (existsSync(goalPath)) {
      const goalContent = readFileSync(goalPath, "utf-8");
      const titleMatch = goalContent.match(/##\s+(.+)/);
      projectMeta.projectTitle = titleMatch ? titleMatch[1].trim() : "(untitled)";
    }
    const planPath = resolve(PROJECT_ROOT, "pipeline/PLAN.md");
    if (existsSync(planPath)) {
      const planContent = readFileSync(planPath, "utf-8");
      const nameMatch = planContent.match(/\*\*Project Name\*\*\s*:\s*(.+)/);
      const tasksMatch = planContent.match(/\*\*Total Tasks\*\*\s*:\s*(\d+)/);
      projectMeta.planName = nameMatch ? nameMatch[1].trim() : "";
      projectMeta.totalTasks = tasksMatch ? parseInt(tasksMatch[1], 10) : 0;
    }

    addLog("system", `Archive copied: archived/${archiveName}/ (${projectDirs.length} directories)`);

    // ─── Phase 2: Reset workspace (skip if keepWorkspace) ────────────────
    if (!keepWorkspace) {
      writeFileSync(manifestPath, JSON.stringify({
        phase: "resetting",
        archiveName,
        projectDirs,
        projectMeta,
        startedAt: new Date().toISOString(),
      }, null, 2) + "\n", "utf-8");

      resetProjectDirs(projectDirs);

      // Clear source-archive marker since workspace is now clean slate
      try { rmSync(resolve(PROJECT_ROOT, "runtime/.source_archive"), { force: true }); } catch { /* ok */ }

      addLog("system", `Project archived and reset. Ready for a new project.`);
    } else {
      // "Save As" mode — update source marker to point at the new archive
      const sourceMarker = resolve(PROJECT_ROOT, "runtime/.source_archive");
      try {
        writeFileSync(sourceMarker, JSON.stringify({
          archiveName,
          restoredAt: new Date().toISOString(),
        }, null, 2) + "\n", "utf-8");
      } catch { /* non-fatal */ }

      addLog("system", `Project saved as archived/${archiveName}/ (workspace kept intact).`);
    }

    // ─── Phase 3: Write final metadata, delete manifest ──────────────────
    writeFileSync(resolve(archiveDir, "_ARCHIVE_META.json"), JSON.stringify({
      archivedAt: new Date().toISOString(),
      archiveName,
      projectMeta,
      directories: projectDirs,
    }, null, 2) + "\n", "utf-8");

    // Remove the manifest — archive is complete and consistent
    try { rmSync(manifestPath, { force: true }); } catch { /* non-fatal */ }

    // M7: Re-enable watcher broadcasts
    archiveInProgress = false;

    // Broadcast refresh so all dashboard clients update
    broadcastWs({ event: "refresh", data: loadFullState() });

    res.json({
      success: true,
      archivePath: `archived/${archiveName}`,
      archiveName,
      message: keepWorkspace
        ? `Project saved as archived/${archiveName}/.`
        : `Project archived to archived/${archiveName}/ and workspace reset to clean state.`,
    });
  } catch (err) {
    archiveInProgress = false; // M7: always re-enable watcher on error
    addLog("error", `Archive failed: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/project/archives
 *
 * List all archived projects with their metadata.
 */
app.get("/api/project/archives", (_req, res) => {
  const archivedDir = resolve(PROJECT_ROOT, "archived");
  if (!existsSync(archivedDir)) {
    return res.json({ archives: [] });
  }

  try {
    const entries = readdirSync(archivedDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .sort((a, b) => b.name.localeCompare(a.name)); // newest first

    const archives = entries.map((entry) => {
      const metaPath = resolve(archivedDir, entry.name, "_ARCHIVE_META.json");
      let meta = {};
      if (existsSync(metaPath)) {
        try { meta = JSON.parse(readFileSync(metaPath, "utf-8")); } catch { /* skip */ }
      }
      return {
        name: entry.name,
        archivedAt: meta.archivedAt || null,
        lastSavedAt: meta.lastSavedAt || null,
        projectMeta: meta.projectMeta || {},
        directories: meta.directories || [],
      };
    });

    res.json({ archives });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/project/restore
 *
 * Restores a previously archived project into the live workspace.
 * Clears the current workspace and copies the archived dirs into place.
 * Does NOT auto-save the current workspace — the user is expected to
 * save manually before calling this if they want to keep their work.
 *
 * Body: { archiveName: string }
 *   - archiveName: the directory name under archived/ to restore
 */
app.post("/api/project/restore", (req, res) => {
  if (pipelineProcess && !pipelineProcess.killed) {
    return res.status(409).json({ success: false, error: "Cannot switch projects while pipeline is running. Stop the pipeline first." });
  }

  const { archiveName } = req.body || {};
  if (!archiveName) {
    return res.status(400).json({ success: false, error: "archiveName is required" });
  }

  const archivedDir = resolve(PROJECT_ROOT, "archived");
  const archiveSrcDir = resolve(archivedDir, archiveName);

  // Validate archive exists
  if (!existsSync(archiveSrcDir)) {
    return res.status(404).json({ success: false, error: `Archive not found: ${archiveName}` });
  }

  const projectDirs = ["input", "pipeline", "runtime", "deliverables", "feedback", "cron"];

  // Check that the archive actually has project directories
  const hasContent = projectDirs.some((dir) => existsSync(resolve(archiveSrcDir, dir)));
  if (!hasContent) {
    return res.status(400).json({ success: false, error: "Archive does not contain any project directories" });
  }

  try {
    // Suppress watcher broadcasts during restore
    archiveInProgress = true;

    // ─── Step 1: Clear current workspace ──────────────────────────────
    addLog("system", `Restoring project from archived/${archiveName}/`);

    for (const dir of projectDirs) {
      const liveDir = resolve(PROJECT_ROOT, dir);
      if (existsSync(liveDir)) {
        rmSync(liveDir, { recursive: true, force: true });
      }
    }

    // Clear runtime artifacts
    const runtimeArtifacts = ["PIPELINE_RUN.json", "PAUSE_STATE.json", ".pause_requested", "PLAN_APPROVAL.json", ".project_title", ".project_env", ".mcp_config"];
    for (const artifact of runtimeArtifacts) {
      const artifactPath = resolve(PROJECT_ROOT, "runtime", artifact);
      if (existsSync(artifactPath)) {
        try { rmSync(artifactPath, { force: true }); } catch { /* best effort */ }
      }
    }

    // ─── Step 2: Copy archive into live workspace ─────────────────────
    for (const dir of projectDirs) {
      const archiveSubDir = resolve(archiveSrcDir, dir);
      const liveDir = resolve(PROJECT_ROOT, dir);

      if (existsSync(archiveSubDir)) {
        cpSync(archiveSubDir, liveDir, { recursive: true });
        console.log(`  [restore] Restored ${dir}/ from archive`);
      } else {
        // If archive doesn't have this dir, restore from template
        const templateDir = resolve(PROJECT_ROOT, "templates", dir);
        if (existsSync(templateDir)) {
          cpSync(templateDir, liveDir, { recursive: true });
        } else {
          mkdirSync(liveDir, { recursive: true });
        }
        console.log(`  [restore] ${dir}/ not in archive — restored from template`);
      }
    }

    addLog("system", `Project restored from archived/${archiveName}/`);

    // ─── Step 3: Write source-archive marker ──────────────────────────
    // Tracks which archive this workspace was restored from. This enables
    // "Save" (overwrite back to source) vs "Save As" (new archive) in the UI.
    const sourceMarker = resolve(PROJECT_ROOT, "runtime/.source_archive");
    try {
      writeFileSync(sourceMarker, JSON.stringify({
        archiveName,
        restoredAt: new Date().toISOString(),
      }, null, 2) + "\n", "utf-8");
    } catch { /* non-fatal */ }

    // ─── Step 4: Touch PIPELINE_RUN.json timestamp ────────────────────
    // Archived state has an old `updatedAt` from when it was originally saved.
    // The stale-state detection in startPipeline() treats any in_progress /
    // interrupted state >2 minutes old as orphaned and auto-adds --fresh,
    // which would wipe all progress. By bumping updatedAt to now(), we tell
    // the stale detector "this state was just placed here — it's not orphaned".
    const restoredRunFile = resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json");
    const restoredRunState = safeJSON(restoredRunFile);
    if (restoredRunState) {
      restoredRunState.updatedAt = new Date().toISOString();
      try {
        writeFileSync(restoredRunFile, JSON.stringify(restoredRunState, null, 2) + "\n", "utf-8");
        addLog("system", `Updated PIPELINE_RUN.json timestamp to prevent stale-state detection (status: ${restoredRunState.status})`);
      } catch (e) {
        addLog("warn", `Could not update PIPELINE_RUN.json timestamp: ${e.message}`);
      }
    }

    // M7: Re-enable watcher broadcasts
    archiveInProgress = false;

    // Clear in-memory pipeline logs since we're in a different project context
    pipelineLogs = [];

    // Broadcast refresh so all dashboard clients update
    const fullState = loadFullState();
    const inputFiles = loadInputStatus();
    const inputsValid = inputFiles.filter((f) => f.required).every((f) => f.filled);
    broadcastWs({ event: "refresh", data: { ...fullState, inputFiles, inputsValid } });

    // Also read archive meta to return project info
    const meta = safeJSON(resolve(archiveSrcDir, "_ARCHIVE_META.json")) || {};

    res.json({
      success: true,
      restored: archiveName,
      projectMeta: meta.projectMeta || {},
      message: `Project restored from archived/${archiveName}/`,
    });
  } catch (err) {
    archiveInProgress = false; // Always re-enable watcher on error
    addLog("error", `Restore failed: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/project/archives/:name
 *
 * "Save" — Overwrites an existing archive with the current workspace state.
 * Unlike POST /api/project/archive (which creates a NEW timestamped archive
 * and resets the workspace), this updates the archive IN-PLACE and keeps
 * the workspace intact. This is the "Ctrl+S" equivalent for projects.
 *
 * The workspace continues to track this archive as its source.
 * Does NOT reset the workspace after saving.
 */
app.put("/api/project/archives/:name", (req, res) => {
  if (pipelineProcess && !pipelineProcess.killed) {
    return res.status(409).json({ success: false, error: "Cannot save while pipeline is running. Pause or stop it first." });
  }

  const { name } = req.params;
  const archivedDir = resolve(PROJECT_ROOT, "archived");
  const archiveDir = resolve(archivedDir, name);

  // Security: prevent path traversal
  if (!archiveDir.startsWith(resolve(archivedDir) + "/")) {
    return res.status(403).json({ success: false, error: "Invalid archive name" });
  }

  if (!existsSync(archiveDir)) {
    return res.status(404).json({ success: false, error: `Archive not found: ${name}` });
  }

  const projectDirs = ["input", "pipeline", "runtime", "deliverables", "feedback", "cron"];

  try {
    archiveInProgress = true;
    addLog("system", `Saving workspace to existing archive: archived/${name}/`);

    // Overwrite each project directory in the archive
    for (const dir of projectDirs) {
      const liveDir = resolve(PROJECT_ROOT, dir);
      const archiveSubDir = resolve(archiveDir, dir);

      // Remove old archived version of this directory
      if (existsSync(archiveSubDir)) {
        rmSync(archiveSubDir, { recursive: true, force: true });
      }

      // Copy live → archive
      if (existsSync(liveDir)) {
        cpSync(liveDir, archiveSubDir, { recursive: true });
      }
    }

    // Update the _ARCHIVE_META.json with fresh metadata
    const projectMeta = {};
    const titleMarkerData = safeJSON(resolve(PROJECT_ROOT, "runtime/.project_title"));
    if (titleMarkerData?.title) {
      projectMeta.title = titleMarkerData.title;
    }
    const goalPath = resolve(PROJECT_ROOT, "input/GOAL.md");
    if (existsSync(goalPath)) {
      const goalContent = readFileSync(goalPath, "utf-8");
      const titleMatch = goalContent.match(/##\s+(.+)/);
      projectMeta.projectTitle = titleMatch ? titleMatch[1].trim() : "(untitled)";
    }
    const planPath = resolve(PROJECT_ROOT, "pipeline/PLAN.md");
    if (existsSync(planPath)) {
      const planContent = readFileSync(planPath, "utf-8");
      const nameMatch = planContent.match(/\*\*Project Name\*\*\s*:\s*(.+)/);
      const tasksMatch = planContent.match(/\*\*Total Tasks\*\*\s*:\s*(\d+)/);
      projectMeta.planName = nameMatch ? nameMatch[1].trim() : "";
      projectMeta.totalTasks = tasksMatch ? parseInt(tasksMatch[1], 10) : 0;
    }

    // Preserve original archivedAt but add lastSavedAt
    const existingMeta = safeJSON(resolve(archiveDir, "_ARCHIVE_META.json")) || {};
    writeFileSync(resolve(archiveDir, "_ARCHIVE_META.json"), JSON.stringify({
      archivedAt: existingMeta.archivedAt || new Date().toISOString(),
      lastSavedAt: new Date().toISOString(),
      archiveName: name,
      projectMeta,
      directories: projectDirs,
    }, null, 2) + "\n", "utf-8");

    archiveInProgress = false;
    addLog("system", `Workspace saved to archived/${name}/`);

    // Refresh archives list for any connected clients
    broadcastWs({ event: "refresh", data: loadFullState() });

    res.json({
      success: true,
      archiveName: name,
      message: `Workspace saved to archived/${name}/`,
    });
  } catch (err) {
    archiveInProgress = false;
    addLog("error", `Save failed: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * DELETE /api/project/archives/:name
 *
 * Permanently delete an archived project.
 */
app.delete("/api/project/archives/:name", (req, res) => {
  const { name } = req.params;
  const archiveDir = resolve(PROJECT_ROOT, "archived", name);

  // Security: prevent path traversal
  if (!archiveDir.startsWith(resolve(PROJECT_ROOT, "archived") + "/")) {
    return res.status(403).json({ success: false, error: "Invalid archive name" });
  }

  if (!existsSync(archiveDir)) {
    return res.status(404).json({ success: false, error: `Archive not found: ${name}` });
  }

  try {
    rmSync(archiveDir, { recursive: true, force: true });
    addLog("system", `Deleted archive: archived/${name}/`);
    res.json({ success: true, message: `Archive ${name} deleted` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/project/current
 *
 * Returns information about the currently active project in the workspace.
 * Reads from input/GOAL.md and pipeline/PLAN.md to derive project identity.
 */
app.get("/api/project/current", (_req, res) => {
  const projectMeta = {};

  // Read project name from GOAL.md
  const goalPath = resolve(PROJECT_ROOT, "input/GOAL.md");
  if (existsSync(goalPath)) {
    const goalContent = readFileSync(goalPath, "utf-8");
    const titleMatch = goalContent.match(/##\s*Project\s*Name\s*\n\*\*(.+?)\*\*/i) ||
                       goalContent.match(/##\s+(.+)/);
    projectMeta.projectTitle = titleMatch ? titleMatch[1].trim() : null;
    projectMeta.hasGoal = fileHasContent(goalPath);
  } else {
    projectMeta.projectTitle = null;
    projectMeta.hasGoal = false;
  }

  // Read plan info
  const planPath = resolve(PROJECT_ROOT, "pipeline/PLAN.md");
  if (existsSync(planPath)) {
    const planContent = readFileSync(planPath, "utf-8");
    const nameMatch = planContent.match(/\*\*Project Name\*\*\s*:\s*(.+)/);
    const tasksMatch = planContent.match(/\*\*Total Tasks\*\*\s*:\s*(\d+)/);
    projectMeta.planName = nameMatch ? nameMatch[1].trim() : null;
    projectMeta.totalTasks = tasksMatch ? parseInt(tasksMatch[1], 10) : 0;
    projectMeta.hasPlan = !!planContent && planContent.length > 50;
  } else {
    projectMeta.planName = null;
    projectMeta.totalTasks = 0;
    projectMeta.hasPlan = false;
  }

  // Pipeline run status
  const pipelineRun = safeJSON(resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json"));
  projectMeta.pipelineStatus = pipelineRun?.status || null;

  // Input validation
  const inputFiles = loadInputStatus();
  projectMeta.inputsValid = inputFiles.filter((f) => f.required).every((f) => f.filled);

  // Determine a display name: title marker > planName > projectTitle > "(New Project)"
  const titleMarker = safeJSON(resolve(PROJECT_ROOT, "runtime/.project_title"));
  projectMeta.title = titleMarker?.title || null;
  projectMeta.displayName = projectMeta.title || projectMeta.planName || projectMeta.projectTitle || (projectMeta.hasGoal ? "(Untitled Project)" : null);
  projectMeta.isEmpty = !projectMeta.hasGoal && !projectMeta.hasPlan;

  // Source archive — if this workspace was restored from an archive, track it
  const sourceMarker = safeJSON(resolve(PROJECT_ROOT, "runtime/.source_archive"));
  if (sourceMarker?.archiveName) {
    // Verify the source archive still exists (could have been deleted)
    const sourceDir = resolve(PROJECT_ROOT, "archived", sourceMarker.archiveName);
    if (existsSync(sourceDir)) {
      projectMeta.sourceArchive = sourceMarker.archiveName;
      projectMeta.restoredAt = sourceMarker.restoredAt || null;
    } else {
      projectMeta.sourceArchive = null;
    }
  } else {
    projectMeta.sourceArchive = null;
  }

  // Project mode (orchestrated vs cron)
  projectMeta.mode = getProjectMode();
  if (projectMeta.mode === "cron") {
    const def = loadCronDefinition();
    const cronState = loadCronState();
    const cronPause = loadCronPause();
    projectMeta.cronDefinition = def ? { name: def.name, description: def.description, schedule: def.schedule, stepsCount: def.steps?.length || 0 } : null;
    projectMeta.cronPaused = cronPause?.paused === true;
    projectMeta.cronRunning = cronSchedulerRunning;
    projectMeta.cronLastRun = cronState?.status || null;
  }

  res.json(projectMeta);
});

/**
 * PUT /api/project/title
 *
 * Sets or updates the project title for the current workspace.
 * The title is stored in runtime/.project_title and used as the
 * highest-priority display name.
 *
 * Body: { title: string }
 */
app.put("/api/project/title", (req, res) => {
  const { title } = req.body || {};
  if (!title || !title.trim()) {
    return res.status(400).json({ success: false, error: "title is required" });
  }

  try {
    const titleMarker = resolve(PROJECT_ROOT, "runtime/.project_title");
    // Ensure runtime directory exists
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) {
      mkdirSync(runtimeDir, { recursive: true });
    }
    writeFileSync(titleMarker, JSON.stringify({ title: title.trim(), createdAt: new Date().toISOString() }, null, 2) + "\n", "utf-8");
    res.json({ success: true, title: title.trim() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/project/new
 *
 * Resets the workspace to a clean slate for a new project.
 * Does NOT auto-save — the user is expected to save manually before
 * calling this if they want to keep their work.
 *
 * Body: { title?: string }
 *   - title: optional project title. If provided, written to
 *            runtime/.project_title so it shows as the display name.
 *
 * Pipeline must be stopped before calling this.
 */
app.post("/api/project/new", (req, res) => {
  if (pipelineProcess && !pipelineProcess.killed) {
    return res.status(409).json({ success: false, error: "Cannot create a new project while pipeline is running. Stop the pipeline first." });
  }
  if (cronSchedulerRunning) {
    return res.status(409).json({ success: false, error: "Cannot create a new project while cron scheduler is running. Stop the scheduler first." });
  }

  const { title } = req.body || {};
  const projectDirs = ["input", "pipeline", "runtime", "deliverables", "feedback", "cron"];

  try {
    archiveInProgress = true;

    // ─── Reset workspace to clean slate ──────────────────────────────
    resetProjectDirs(projectDirs);

    // Clear in-memory pipeline logs
    pipelineLogs = [];

    // ─── Write project title marker (if provided) ───────────────────
    if (title && title.trim()) {
      const titleMarker = resolve(PROJECT_ROOT, "runtime/.project_title");
      try {
        writeFileSync(titleMarker, JSON.stringify({ title: title.trim(), createdAt: new Date().toISOString() }, null, 2) + "\n", "utf-8");
      } catch { /* non-fatal */ }
    }

    addLog("system", title ? `New project created: ${title.trim()}` : "Workspace reset. Ready for a new project.");

    archiveInProgress = false;

    // Broadcast refresh so all dashboard clients update
    const fullState = loadFullState();
    const inputFiles = loadInputStatus();
    const inputsValid = inputFiles.filter((f) => f.required).every((f) => f.filled);
    broadcastWs({ event: "refresh", data: { ...fullState, inputFiles, inputsValid } });

    res.json({
      success: true,
      message: title ? `New project "${title.trim()}" created.` : "Workspace reset for new project.",
    });
  } catch (err) {
    archiveInProgress = false;
    addLog("error", `New project failed: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/** Tasks for Kanban */
app.get("/api/tasks", (_req, res) => {
  const planContent = safeRead(resolve(PROJECT_ROOT, "pipeline/PLAN.md"));
  const stateContent = safeRead(resolve(PROJECT_ROOT, "runtime/STATE.md"));
  const rawTasks = parsePlanTasks(planContent);
  const state = parseState(stateContent);
  const tasks = resolveTaskStatuses(rawTasks, state);
  res.json({ tasks, hasPlan: rawTasks.length > 0 });
});

/** Agent roster */
app.get("/api/agents", (_req, res) => {
  res.json(parseAgents());
});

/** MCP servers */
app.get("/api/mcp", (_req, res) => {
  res.json(parseMcpServers());
});

/**
 * GET /api/mcp/presets
 * List business area presets with their MCP server assignments.
 * Each preset also includes a summary of how many servers are configured.
 */
app.get("/api/mcp/presets", (_req, res) => {
  const servers = parseMcpServers();
  const serverMap = Object.fromEntries(servers.map((s) => [s.toolId, s]));

  const presets = MCP_PRESETS.map((preset) => {
    const presetServers = preset.servers.map((id) => serverMap[id]).filter(Boolean);
    const configuredCount = presetServers.filter((s) => s.configured).length;
    const enabledCount = presetServers.filter((s) => s.enabled).length;
    return {
      ...preset,
      totalServers: preset.servers.length,
      configuredCount,
      enabledCount,
      serverDetails: presetServers,
    };
  });

  res.json({ presets });
});

/**
 * GET /api/mcp/credentials
 * List all known MCP credential env vars with masked values.
 * Shows which credentials are set (globally or per-project) without revealing full secrets.
 */
app.get("/api/mcp/credentials", (_req, res) => {
  const servers = parseMcpServers();
  const mergedEnv = getMergedEnv();
  const projectEnv = readProjectEnv();

  // Collect all unique credential keys from servers
  const allCreds = new Set();
  for (const server of servers) {
    for (const cred of server.requiredCredentials) {
      allCreds.add(cred);
    }
  }

  const credentials = [];
  for (const key of allCreds) {
    const globalValue = (() => {
      const envContent = safeRead(resolve(PROJECT_ROOT, ".env"));
      if (!envContent) return null;
      const match = envContent.match(new RegExp(`^${key}=(.+)`, "m"));
      return match ? match[1].trim() : null;
    })();
    const projectValue = projectEnv[key] || null;
    const effectiveValue = projectValue || globalValue;

    // Mask the value: show only first 3 and last 3 chars for long keys, "••••••" for short ones
    const masked = effectiveValue
      ? effectiveValue.length > 10
        ? effectiveValue.slice(0, 3) + "••••••••" + effectiveValue.slice(-3)
        : "••••••••"
      : null;

    // Which servers need this credential
    const usedBy = servers
      .filter((s) => s.requiredCredentials.includes(key))
      .map((s) => s.toolId);

    credentials.push({
      key,
      masked,
      isSet: !!effectiveValue,
      source: projectValue ? "project" : globalValue ? "global" : "none",
      usedBy,
    });
  }

  res.json({ credentials });
});

/**
 * PUT /api/mcp/credentials
 * Set or update credential values in the per-project env overlay.
 * Body: { credentials: { KEY: "value", KEY2: "value2", ... } }
 */
app.put("/api/mcp/credentials", (req, res) => {
  const { credentials } = req.body || {};
  if (!credentials || typeof credentials !== "object") {
    return res.status(400).json({ success: false, error: "credentials object is required" });
  }

  try {
    const projectEnv = readProjectEnv();

    // Merge new credentials into project env
    for (const [key, value] of Object.entries(credentials)) {
      // Validate key format (must be a valid env var name)
      if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) {
        return res.status(400).json({ success: false, error: `Invalid credential key: ${key}` });
      }
      if (typeof value === "string") {
        projectEnv[key] = value;
      }
    }

    writeProjectEnv(projectEnv);
    addLog("system", `Updated ${Object.keys(credentials).length} MCP credential(s) in project env`);

    res.json({
      success: true,
      updatedKeys: Object.keys(credentials),
      message: `${Object.keys(credentials).length} credential(s) updated`,
    });
  } catch (err) {
    addLog("error", `Failed to update MCP credentials: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * DELETE /api/mcp/credentials/:key
 * Remove a specific credential from the per-project env overlay.
 */
app.delete("/api/mcp/credentials/:key", (req, res) => {
  const { key } = req.params;
  if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) {
    return res.status(400).json({ success: false, error: `Invalid credential key: ${key}` });
  }

  try {
    const projectEnv = readProjectEnv();
    if (!(key in projectEnv)) {
      return res.status(404).json({ success: false, error: `Credential ${key} not found in project env` });
    }
    delete projectEnv[key];
    writeProjectEnv(projectEnv);
    addLog("system", `Removed credential ${key} from project env`);

    res.json({ success: true, message: `Credential ${key} removed from project env` });
  } catch (err) {
    addLog("error", `Failed to remove credential: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * PUT /api/mcp/project-config
 * Set which MCP servers are enabled/disabled for the current project.
 * Body: { servers: { "server-id": true/false, ... } }
 */
app.put("/api/mcp/project-config", (req, res) => {
  const { servers } = req.body || {};
  if (!servers || typeof servers !== "object") {
    return res.status(400).json({ success: false, error: "servers object is required" });
  }

  try {
    const configPath = resolve(PROJECT_ROOT, "runtime/.mcp_config");
    const existing = safeJSON(configPath) || {};

    for (const [serverId, enabled] of Object.entries(servers)) {
      if (typeof enabled === "boolean") {
        existing[serverId] = enabled;
      }
    }

    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(configPath, JSON.stringify(existing, null, 2) + "\n", "utf-8");

    addLog("system", `Updated MCP project config: ${Object.keys(servers).length} server(s)`);

    // Broadcast updated MCP state to all clients
    broadcastWs({ event: "refresh", data: { mcp: parseMcpServers() } });

    res.json({
      success: true,
      config: existing,
      message: `MCP project config updated`,
    });
  } catch (err) {
    addLog("error", `Failed to update MCP project config: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/mcp/presets/:presetId/activate
 * Enable all servers in a business area preset and return which credentials
 * still need to be configured.
 */
app.post("/api/mcp/presets/:presetId/activate", (req, res) => {
  const { presetId } = req.params;
  const preset = MCP_PRESETS.find((p) => p.id === presetId);
  if (!preset) {
    return res.status(404).json({ success: false, error: `Preset not found: ${presetId}` });
  }

  try {
    // Enable all servers in the preset
    const configPath = resolve(PROJECT_ROOT, "runtime/.mcp_config");
    const existing = safeJSON(configPath) || {};
    for (const serverId of preset.servers) {
      existing[serverId] = true;
    }
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(configPath, JSON.stringify(existing, null, 2) + "\n", "utf-8");

    // Check which credentials are missing
    const servers = parseMcpServers();
    const mergedEnv = getMergedEnv();
    const missingCreds = [];
    for (const serverId of preset.servers) {
      const server = servers.find((s) => s.toolId === serverId);
      if (!server) continue;
      for (const cred of server.requiredCredentials) {
        if (!mergedEnv[cred] && !missingCreds.includes(cred)) {
          missingCreds.push(cred);
        }
      }
    }

    addLog("system", `Activated preset "${preset.name}" — ${preset.servers.length} servers enabled`);

    // Broadcast updated MCP state
    broadcastWs({ event: "refresh", data: { mcp: parseMcpServers() } });

    res.json({
      success: true,
      preset: preset.name,
      enabledServers: preset.servers,
      missingCredentials: missingCreds,
      message: missingCreds.length > 0
        ? `Preset "${preset.name}" activated. ${missingCreds.length} credential(s) still need to be set.`
        : `Preset "${preset.name}" activated. All credentials are configured!`,
    });
  } catch (err) {
    addLog("error", `Failed to activate preset: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

/** Runtime state */
app.get("/api/state", (_req, res) => {
  const content = safeRead(resolve(PROJECT_ROOT, "runtime/STATE.md"));
  res.json(parseState(content));
});

/** Progress */
app.get("/api/progress", (_req, res) => {
  const content = safeRead(resolve(PROJECT_ROOT, "runtime/PROGRESS.md"));
  res.json(parseProgress(content));
});

/** Execution log */
app.get("/api/logs", (_req, res) => {
  res.json({ logs: pipelineLogs });
});

/** Submit user input */
app.post("/api/input", (req, res) => {
  const { message, actions } = req.body;
  if (!message) {
    return res.status(400).json({ error: "Message is required" });
  }

  const runtimeDir = resolve(PROJECT_ROOT, "runtime");
  if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });

  const inputFile = resolve(runtimeDir, "USER_INPUT.md");
  const timestamp = new Date().toISOString();
  const content = `# USER INPUT\n\n> Submitted via Dashboard at ${timestamp}\n\n## Response\n\n${message}\n\n${
    actions ? `## Actions Taken\n\n${actions}\n` : ""
  }`;

  writeFileSync(inputFile, content, "utf-8");
  addLog("system", `User input saved to runtime/USER_INPUT.md`);

  res.json({ success: true, file: "runtime/USER_INPUT.md" });
});

// ── Input File Management ───────────────────────────────────────────────────

/** List all input files with status */
app.get("/api/inputs", (_req, res) => {
  const files = INPUT_FILES.map(({ filename, label, required }) => {
    const filepath = resolve(INPUT_DIR, filename);
    const exists = fileExists(filepath);
    const content = exists ? safeRead(filepath) : "";
    const filled = exists && fileHasContent(filepath);
    let lastModified = null;
    try {
      lastModified = statSync(filepath).mtime.toISOString();
    } catch { /* ignore */ }

    return {
      filename,
      label,
      required,
      exists,
      filled,
      lastModified,
      content: content || "",
    };
  });

  // Validation: required files must be filled
  const valid = files
    .filter((f) => f.required)
    .every((f) => f.filled);

  res.json({ files, valid });
});

/** Validate that minimum required input is present */
app.get("/api/inputs/validate", (_req, res) => {
  const results = INPUT_FILES.filter((f) => f.required).map(({ filename, label }) => {
    const filepath = resolve(INPUT_DIR, filename);
    const filled = fileExists(filepath) && fileHasContent(filepath);
    return { filename, label, filled };
  });

  const valid = results.every((r) => r.filled);
  res.json({ valid, results });
});

/** Read a single input file */
app.get("/api/inputs/:filename", (req, res) => {
  const { filename } = req.params;
  const meta = INPUT_FILES.find((f) => f.filename === filename);
  if (!meta) {
    return res.status(404).json({ error: `Unknown input file: ${filename}` });
  }

  const filepath = resolve(INPUT_DIR, filename);
  const content = safeRead(filepath);
  if (content === null) {
    return res.status(404).json({ error: "File not found" });
  }

  res.json({
    filename,
    label: meta.label,
    required: meta.required,
    content,
    filled: fileHasContent(filepath),
  });
});

/** Save an input file */
app.put("/api/inputs/:filename", (req, res) => {
  const { filename } = req.params;
  const meta = INPUT_FILES.find((f) => f.filename === filename);
  if (!meta) {
    return res.status(404).json({ error: `Unknown input file: ${filename}` });
  }

  const { content } = req.body;
  if (typeof content !== "string") {
    return res.status(400).json({ error: "Content must be a string" });
  }

  if (!existsSync(INPUT_DIR)) mkdirSync(INPUT_DIR, { recursive: true });

  const filepath = resolve(INPUT_DIR, filename);
  writeFileSync(filepath, content, "utf-8");
  addLog("system", `Input file updated: input/${filename}`);

  const filled = fileHasContent(filepath);

  // Broadcast input change
  broadcastWs({ event: "input:change", data: { filename, filled } });

  res.json({ success: true, filename, filled });
});

/** Reset an input file to its blank template */
app.post("/api/inputs/:filename/reset", (req, res) => {
  const { filename } = req.params;
  const meta = INPUT_FILES.find((f) => f.filename === filename);
  if (!meta) {
    return res.status(404).json({ error: `Unknown input file: ${filename}` });
  }

  const templatePath = resolve(TEMPLATE_INPUT_DIR, filename);
  const templateContent = safeRead(templatePath);
  if (templateContent === null) {
    return res.status(500).json({ error: `Template not found for ${filename}` });
  }

  if (!existsSync(INPUT_DIR)) mkdirSync(INPUT_DIR, { recursive: true });

  const filepath = resolve(INPUT_DIR, filename);
  writeFileSync(filepath, templateContent, "utf-8");
  addLog("system", `Input file reset to template: input/${filename}`);

  broadcastWs({ event: "input:change", data: { filename, filled: false } });

  res.json({ success: true, filename, content: templateContent });
});

// ── Deliverables Browser ────────────────────────────────────────────────────

/** Recursively scan a directory and return a tree structure */
function buildFileTree(dirPath, relativeTo) {
  const entries = [];
  if (!existsSync(dirPath)) return entries;
  const items = readdirSync(dirPath, { withFileTypes: true })
    .sort((a, b) => {
      // Directories first, then alphabetical
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });
  for (const item of items) {
    const fullPath = resolve(dirPath, item.name);
    const relPath = fullPath.replace(relativeTo + "/", "");
    if (item.isDirectory()) {
      entries.push({
        name: item.name,
        path: relPath,
        type: "directory",
        children: buildFileTree(fullPath, relativeTo),
      });
    } else {
      try {
        const st = statSync(fullPath);
        entries.push({
          name: item.name,
          path: relPath,
          type: "file",
          size: st.size,
          modified: st.mtime.toISOString(),
          ext: extname(item.name),
        });
      } catch {
        entries.push({
          name: item.name,
          path: relPath,
          type: "file",
          size: 0,
          ext: extname(item.name),
        });
      }
    }
  }
  return entries;
}

/** GET /api/deliverables — return the full deliverables file tree */
app.get("/api/deliverables", (_req, res) => {
  const deliverablesDir = resolve(PROJECT_ROOT, "deliverables");
  if (!existsSync(deliverablesDir)) {
    return res.json({ tree: [], totalFiles: 0 });
  }
  const tree = buildFileTree(deliverablesDir, PROJECT_ROOT);

  // Count total files recursively
  function countFiles(nodes) {
    let count = 0;
    for (const n of nodes) {
      if (n.type === "file") count++;
      else if (n.children) count += countFiles(n.children);
    }
    return count;
  }

  res.json({ tree, totalFiles: countFiles(tree) });
});

// ── File Browser ────────────────────────────────────────────────────────────

/** MIME type map for raw file serving */
const MIME_TYPES = {
  ".md":   "text/markdown",
  ".txt":  "text/plain",
  ".html": "text/html",
  ".htm":  "text/html",
  ".css":  "text/css",
  ".js":   "application/javascript",
  ".json": "application/json",
  ".yml":  "text/yaml",
  ".yaml": "text/yaml",
  ".xml":  "application/xml",
  ".csv":  "text/csv",
  // Images
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif":  "image/gif",
  ".svg":  "image/svg+xml",
  ".webp": "image/webp",
  ".ico":  "image/x-icon",
  ".bmp":  "image/bmp",
  ".avif": "image/avif",
  // PDF
  ".pdf":  "application/pdf",
  // Video
  ".mp4":  "video/mp4",
  ".webm": "video/webm",
  ".ogv":  "video/ogg",
  ".mov":  "video/quicktime",
  ".avi":  "video/x-msvideo",
  // Audio
  ".mp3":  "audio/mpeg",
  ".ogg":  "audio/ogg",
  ".wav":  "audio/wav",
  ".m4a":  "audio/mp4",
  ".flac": "audio/flac",
};

/** Serve raw files with correct MIME type (for images, PDFs, videos, etc.) */
app.get("/api/raw/*", (req, res) => {
  const relativePath = req.params[0];
  // Security: only allow reading from known directories
  const allowed = [
    "pipeline/",
    "runtime/",
    "input/",
    "deliverables/",
    "templates/",
    "feedback/",
  ];
  if (!allowed.some((prefix) => relativePath.startsWith(prefix))) {
    return res.status(403).json({ error: "Access denied to this path" });
  }

  // Security: prevent path traversal
  const fullPath = resolve(PROJECT_ROOT, relativePath);
  if (!fullPath.startsWith(PROJECT_ROOT + "/")) {
    return res.status(403).json({ error: "Path traversal detected" });
  }

  if (!existsSync(fullPath)) {
    return res.status(404).json({ error: "File not found" });
  }

  const ext = extname(fullPath).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "public, max-age=300"); // 5 min cache
  res.sendFile(fullPath);
});

/** Read any project file (for file browser) */
app.get("/api/files/*", (req, res) => {
  const relativePath = req.params[0];
  // Security: only allow reading from known directories
  const allowed = [
    "pipeline/",
    "runtime/",
    "input/",
    "deliverables/",
    "templates/",
    "feedback/",
  ];
  if (!allowed.some((prefix) => relativePath.startsWith(prefix))) {
    return res.status(403).json({ error: "Access denied to this path" });
  }

  // Security: prevent path traversal (e.g. "pipeline/../../.env")
  const fullPath = resolve(PROJECT_ROOT, relativePath);
  if (!fullPath.startsWith(PROJECT_ROOT + "/")) {
    return res.status(403).json({ error: "Path traversal detected" });
  }

  const content = safeRead(fullPath);
  if (content === null) {
    return res.status(404).json({ error: "File not found" });
  }
  res.json({
    path: relativePath,
    content,
    ext: extname(fullPath),
  });
});

// SPA fallback for production
if (process.env.NODE_ENV === "production") {
  app.get("*", (_req, res) => {
    res.sendFile(resolve(__dirname, "dist/index.html"));
  });
}

// ─── HTTP + WebSocket Server ────────────────────────────────────────────────

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

const wsClients = new Set();

wss.on("connection", (ws, req) => {
  // ── Token authentication for WebSocket ──
  // Client must connect with ?token=<DASHBOARD_TOKEN> query parameter.
  if (DASHBOARD_TOKEN) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get("token");
    if (token !== DASHBOARD_TOKEN) {
      ws.close(4001, "Unauthorized — invalid or missing token");
      return;
    }
  }

  wsClients.add(ws);
  // Send initial state on connect
  const inputFiles = loadInputStatus();
  const inputsValid = inputFiles.filter((f) => f.required).every((f) => f.filled);
  const mode = getProjectMode();
  const cronRunning = cronSchedulerRunning;
  ws.send(
    JSON.stringify({
      event: "connected",
      data: {
        ...loadFullState(),
        agents: parseAgents(),
        mcp: parseMcpServers(),
        projectMode: mode,
        pipelineRunning: pipelineProcess !== null && !pipelineProcess.killed,
        cronRunning,
        cronPid: cronSchedulerRunning ? process.pid : null,
        logs: pipelineLogs,
        inputFiles,
        inputsValid,
      },
    })
  );

  ws.on("close", () => wsClients.delete(ws));
  ws.on("error", () => wsClients.delete(ws));
});

function broadcastWs(message) {
  const payload = JSON.stringify(message);
  for (const client of wsClients) {
    if (client.readyState === 1) {
      // WebSocket.OPEN
      try {
        client.send(payload);
      } catch {
        /* ignore */
      }
    }
  }
}

// ─── Heartbeat ──────────────────────────────────────────────────────────────
// Sends a periodic heartbeat so the frontend knows the server is alive and
// can show real-time pipeline activity status.

const HEARTBEAT_INTERVAL_MS = 3000; // every 3 seconds

function buildHeartbeat() {
  const pipelineRun = safeJSON(resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json"));
  const running = pipelineProcess !== null && !pipelineProcess.killed;
  const pid = pipelineProcess?.pid || null;

  // Derive what the pipeline is currently doing from PIPELINE_RUN.json
  let currentStage = null;
  let currentAgent = null;
  let pipelineStatus = pipelineRun?.status || null;
  let elapsedMs = null;

  if (pipelineRun?.steps) {
    const activeStep = pipelineRun.steps.find((s) => s.status === "in_progress");
    if (activeStep) {
      currentStage = activeStep.name;
      currentAgent = activeStep.agent;
      if (activeStep.startedAt) {
        elapsedMs = Date.now() - new Date(activeStep.startedAt).getTime();
      }
    }
  }

  // Parse task-level progress from runtime/PROGRESS.md
  const progressContent = safeRead(resolve(PROJECT_ROOT, "runtime/PROGRESS.md"));
  const taskProgress = parseProgress(progressContent);

  // Plan approval status
  const planApproval = safeJSON(resolve(PROJECT_ROOT, "runtime/PLAN_APPROVAL.json"));

  // ── Cron mode data ──
  const mode = getProjectMode();
  let cronData = null;
  if (mode === "cron") {
    const cronState = loadCronState();
    const cronPause = loadCronPause();
    const cronRunningNow = cronSchedulerRunning;
    const def = loadCronDefinition();
    cronData = {
      running: cronRunningNow,
      pid: cronRunningNow ? process.pid : null,
      paused: cronPause?.paused === true,
      currentStep: cronState?.currentStep || null,
      currentRun: cronState?.currentRun || null,
      totalRuns: cronState?.totalRuns || 0,
      lastRunAt: cronState?.lastRunAt || null,
      nextRunAt: cronState?.nextRunAt || null,
      schedule: def?.schedule?.cron || null,
      pipelineName: def?.name || null,
      stepsTotal: def?.steps?.length || 0,
    };
  }

  return {
    serverTime: new Date().toISOString(),
    uptime: process.uptime(),
    projectMode: mode,
    pipeline: {
      running,
      pid,
      status: pipelineStatus,
      currentStage,
      currentAgent,
      elapsedMs,
      totalCost: pipelineRun?.totalCost || 0,
      stepsCompleted: pipelineRun?.steps?.filter((s) => s.status === "completed").length || 0,
      stepsTotal: pipelineRun?.steps?.length || 0,
    },
    cron: cronData,
    planApproval: planApproval || null,
    taskProgress: {
      totalTasks: taskProgress.totalTasks,
      completed: taskProgress.completed,
      failed: taskProgress.failed,
      blocked: taskProgress.blocked,
      skipped: taskProgress.skipped,
      remaining: taskProgress.remaining,
      percentComplete: taskProgress.percentComplete,
      currentPhase: taskProgress.currentPhase,
      activeTask: taskProgress.activeTask,
      phases: taskProgress.phases,
    },
    wsClients: wsClients.size,
  };
}

const heartbeatInterval = setInterval(() => {
  if (wsClients.size === 0) return; // no one listening
  broadcastWs({ event: "heartbeat", data: buildHeartbeat() });
}, HEARTBEAT_INTERVAL_MS);

// Clean up on server shutdown
// H8: Also kill the pipeline child process so it doesn't become orphaned.
// M9: Use a graceful async shutdown instead of relying on the default handler.
let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return; // Prevent re-entry from second signal
  shuttingDown = true;
  console.log(`\n[server] Received ${signal} — shutting down...`);

  clearInterval(heartbeatInterval);

  // H8: Kill the pipeline child process if running
  if (pipelineProcess && !pipelineProcess.killed) {
    console.log("[server] Sending SIGTERM to pipeline child process...");
    try { pipelineProcess.kill("SIGTERM"); } catch { /* already dead */ }

    // Force-kill after 3s if it doesn't exit
    const forceKill = setTimeout(() => {
      if (pipelineProcess && !pipelineProcess.killed && pipelineProcess.exitCode === null) {
        console.log("[server] Pipeline did not exit — sending SIGKILL");
        try { pipelineProcess.kill("SIGKILL"); } catch { /* already dead */ }
      }
    }, 3000);
    if (forceKill.unref) forceKill.unref();
  }

  // Stop the inline cron scheduler if running
  if (cronSchedulerRunning) {
    console.log("[server] Stopping inline cron scheduler...");
    cronSchedulerRunning = false;
    if (cronSchedulerTimer) {
      clearTimeout(cronSchedulerTimer);
      cronSchedulerTimer = null;
    }
    if (cronCurrentRunAbort) {
      cronCurrentRunAbort.abort();
    }
  }

  // Also kill any orphaned opencode processes
  killOrphanedOpencode();

  // Close the watcher
  try { watcher.close(); } catch { /* ignore */ }

  // M9: Give a short grace period for cleanup, then exit
  setTimeout(() => {
    console.log("[server] Shutdown complete.");
    process.exit(0);
  }, 1000).unref();
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

// ─── File Watchers ──────────────────────────────────────────────────────────

const watchPaths = [
  resolve(PROJECT_ROOT, "runtime"),
  resolve(PROJECT_ROOT, "pipeline"),
  resolve(PROJECT_ROOT, "input"),
  resolve(PROJECT_ROOT, "cron"),
  resolve(PROJECT_ROOT, "runtime/cron"),
];

// Ensure directories exist
for (const p of watchPaths) {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
}

let debounceTimer = null;
const DEBOUNCE_MS = 300;

const watcher = watch(watchPaths, {
  ignoreInitial: true,
  awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
});

watcher.on("all", (eventType, filePath) => {
  // M7: Suppress watcher broadcasts during archive reset — the rmSync/cpSync
  // operations trigger a flood of file events that are meaningless to clients.
  if (archiveInProgress) return;

  // Debounce rapid file changes
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const data = loadFullState();
    // Include input status in refresh when input files change
    if (filePath && filePath.includes("/input/")) {
      const inputFiles = loadInputStatus();
      const inputsValid = inputFiles.filter((f) => f.required).every((f) => f.filled);
      broadcastWs({ event: "refresh", data: { ...data, inputFiles, inputsValid } });
    } else {
      broadcastWs({ event: "refresh", data });
    }

    // Broadcast plan-approval-specific event when approval file changes
    if (filePath && (filePath.endsWith("PLAN_APPROVAL.json") || filePath.endsWith("PIPELINE_RUN.json"))) {
      const approval = safeJSON(resolve(PROJECT_ROOT, "runtime/PLAN_APPROVAL.json"));
      const pipeline = safeJSON(resolve(PROJECT_ROOT, "runtime/PIPELINE_RUN.json"));
      if (pipeline?.status === "pending_approval" || approval) {
        broadcastWs({
          event: "plan-approval",
          data: {
            approval: approval || { status: "none" },
            isPendingApproval: pipeline?.status === "pending_approval",
          },
        });
      }
    }
  }, DEBOUNCE_MS);
});

// ─── AI Input Generation ────────────────────────────────────────────────────

/**
 * Build a structured GOAL.md from user description using an LLM.
 * Uses the @opencode-ai/sdk to start a temporary opencode server, send a prompt,
 * and extract the AI-generated files. Falls back to template expansion if
 * the SDK is unavailable or the AI call fails.
 */
async function generateInputFiles({ description, resources, constraints, references }) {
  const systemPrompt = `You are a project planning assistant. Given a user's project description, generate two structured markdown files:
1. GOAL.md — the project goal file
2. RESOURCES.md — the resources and tools file

Respond with ONLY valid JSON in this exact shape (no markdown fences, no explanation):
{
  "goal": "<full GOAL.md content as a string>",
  "resources": "<full RESOURCES.md content as a string>"
}

Rules for GOAL.md:
- Must have sections: # Project Goal, ## Project Name, ## Objective, ## Current State, ## Goals & Deliverables, ## Key Workstreams, ## Success Metrics, ## Target Audience
- Be specific, actionable, and concrete — infer reasonable details from the description
- If something is not mentioned, write a sensible placeholder the user can edit

Rules for RESOURCES.md:
- Must have sections: # Resources & Tools, ## Target Website / Application, ## Platforms & Services (list any tools mentioned), ## Social Media Accounts (if mentioned), ## Existing Data & Content, ## Additional Tools
- Fill in details from what the user provided; leave reasonable placeholders for the rest`;

  const userMessage = `Project Description:
${description}

${resources ? `Available Resources / Tools:\n${resources}\n` : ""}${constraints ? `Constraints:\n${constraints}\n` : ""}${references ? `References:\n${references}\n` : ""}
Generate the GOAL.md and RESOURCES.md files now. Respond with ONLY the JSON object — no markdown fences, no prose.`;

  // ── Strategy 1: Use @opencode-ai/sdk via callLLM() (canonical approach) ──
  if (createOpencodeServer && createOpencodeClient) {
    const detected = detectAvailableModel();
    if (detected) {
      try {
        addLog("system", `Generating input files with AI (model: ${detected.model})...`);

        const fullPrompt = `${systemPrompt}\n\n---\n\n${userMessage}`;
        const llmResult = await callLLM(fullPrompt, "Input File Generation", 120_000);
        const responseText = llmResult?.text;

        if (!responseText) {
          throw new Error("Empty response from AI agent");
        }

        addLog("system", `AI response received (${responseText.length} chars)`);

        // Parse JSON from response
        try {
          const parsed = JSON.parse(responseText);
          if (parsed.goal && parsed.resources) {
            addLog("system", "AI-generated input files parsed successfully");
            return parsed;
          }
        } catch { /* try cleaning */ }

        // Strip code fences and retry
        const cleaned = responseText
          .replace(/^```(?:json)?\s*\n?/, "")
          .replace(/\n?\s*```\s*$/, "")
          .trim();
        try {
          const parsed = JSON.parse(cleaned);
          if (parsed.goal && parsed.resources) {
            addLog("system", "AI-generated input files parsed successfully (after cleaning)");
            return parsed;
          }
        } catch { /* fall through */ }

        throw new Error("Could not parse AI response as valid JSON with goal and resources fields");
      } catch (err) {
        addLog("warn", `AI generation via SDK failed: ${err.message} — falling back to templates`);
      }
    } else {
      addLog("warn", "No LLM provider detected in opencode auth config — using template fallback");
    }
  } else {
    addLog("warn", "@opencode-ai/sdk not available — using template fallback for input generation");
  }

  // ── Fallback: smart template-based expansion (no LLM required) ──
  return buildTemplateFiles({ description, resources, constraints, references });
}

/**
 * Smart template expansion fallback (no LLM required).
 * Parses the description to extract project name, objective, and tools.
 */
function buildTemplateFiles({ description, resources, constraints, references }) {
  const now = new Date();
  const quarter = `Q${Math.ceil((now.getMonth() + 1) / 3)} ${now.getFullYear()}`;

  // Extract a project name: first sentence or up to 60 chars
  const firstSentence = description.split(/[.!?]/)[0].trim();
  const projectName = firstSentence.length > 60
    ? firstSentence.substring(0, 57) + "..."
    : firstSentence;

  // Detect URLs in resources
  const urlMatches = (resources || description).match(/https?:\/\/[^\s,)]+/g) || [];
  const firstUrl = urlMatches[0] || "";

  const goal = `# Project Goal

## Project Name
**${projectName}**

## Objective
${description.trim()}

## Current State
- Project is in the initial planning phase
- Requirements and resources have been collected
${resources ? `- Available resources: ${resources.substring(0, 200)}` : ""}

## Goals & Deliverables
1. Successfully execute the project as described
2. Deliver measurable outcomes aligned with the objective
3. Build a repeatable workflow for ongoing execution
${constraints ? `4. Work within constraints: ${constraints.substring(0, 150)}` : ""}

## Key Workstreams

### 1. Planning & Setup
- Define detailed requirements and acceptance criteria
- Set up tools, credentials, and workflows

### 2. Execution
- Execute the core project activities
- Monitor progress and quality

### 3. Review & Optimization
- Review outputs against success metrics
- Iterate and improve based on results

## Success Metrics
- Project deliverables completed as specified
- Quality standards met or exceeded
- Timeline adhered to
- Measurable improvement in target metrics

## Target Audience
- Primary stakeholders of the project
- End users who will consume the project outputs
`;

  const resources_md = `# Resources & Tools

## Target Website / Application
${firstUrl ? `- **URL**: ${firstUrl}
- **Platform/Technology**: To be determined
- **Admin access**: yes
- **CMS API available**: To be confirmed` : `- **URL**: 
- **Platform/Technology**: 
- **Admin access**: unknown
- **CMS API available**: unknown`}

## Platforms & Services
${resources ? resources.split(/\n/).filter(Boolean).map(line => `- ${line}`).join("\n") : "<!-- List your platforms and tools here -->"}

## Social Media Accounts
<!-- Add social media accounts if relevant -->

## Existing Data & Content
${references ? references.trim() : "<!-- List any existing data, content, or assets here -->"}

## Additional Tools
${constraints ? `<!-- Note: Constraints mentioned: ${constraints.substring(0, 200)} -->` : ""}
<!-- Add any additional tools or libraries here -->
`;

  return { goal, resources: resources_md };
}

/** POST /api/inputs/generate — AI-powered input file generation */
app.post("/api/inputs/generate", async (req, res) => {
  const { description, resources, constraints, references } = req.body || {};

  if (!description || !description.trim()) {
    return res.status(400).json({ success: false, error: "Description is required" });
  }

  try {
    addLog("system", "Generating input files from user description...");
    const { goal, resources: resourcesMd } = await generateInputFiles({
      description: description.trim(),
      resources: resources?.trim() || "",
      constraints: constraints?.trim() || "",
      references: references?.trim() || "",
    });

    if (!existsSync(INPUT_DIR)) mkdirSync(INPUT_DIR, { recursive: true });

    writeFileSync(resolve(INPUT_DIR, "GOAL.md"), goal, "utf-8");
    writeFileSync(resolve(INPUT_DIR, "RESOURCES.md"), resourcesMd, "utf-8");

    // Also write optional files if provided
    if (constraints?.trim()) {
      const constraintsContent = safeRead(resolve(TEMPLATE_INPUT_DIR, "CONSTRAINTS.md")) || "";
      writeFileSync(
        resolve(INPUT_DIR, "CONSTRAINTS.md"),
        constraintsContent + `\n\n## Additional Constraints\n\n${constraints.trim()}\n`,
        "utf-8"
      );
    }
    if (references?.trim()) {
      const refContent = safeRead(resolve(TEMPLATE_INPUT_DIR, "REFERENCES.md")) || "";
      writeFileSync(
        resolve(INPUT_DIR, "REFERENCES.md"),
        refContent + `\n\n## Project References\n\n${references.trim()}\n`,
        "utf-8"
      );
    }

    addLog("system", "Input files generated and saved successfully");

    const inputFiles = loadInputStatus();
    const inputsValid = inputFiles.filter((f) => f.required).every((f) => f.filled);

    broadcastWs({ event: "refresh", data: { ...loadFullState(), inputFiles, inputsValid } });

    res.json({ success: true, inputFiles, inputsValid, goal, resources: resourcesMd });
  } catch (err) {
    addLog("system", `Input generation failed: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── Smart Message Router (Phase 2) ─────────────────────────────────────────
//
// A unified messaging system that classifies incoming messages:
//   - QUERY → Answer the question using project data WITHOUT pausing pipeline
//   - CHANGE_REQUEST → Trigger the existing interrupt flow (pause → inject → re-plan)
//
// Works from Dashboard UI, Slack, and API.

const MESSAGE_FILE = resolve(PROJECT_ROOT, "runtime/MESSAGES.json");

/** Load all message history */
function loadMessages() {
  return safeJSON(MESSAGE_FILE) || [];
}

/** Save messages to disk */
function saveMessages(messages) {
  const runtimeDir = resolve(PROJECT_ROOT, "runtime");
  if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(MESSAGE_FILE, JSON.stringify(messages, null, 2), "utf-8");
}

/**
 * Reusable LLM call via @opencode-ai/sdk.
 * Sends a prompt and returns the text response.
 * Falls back to null if SDK is unavailable or the call fails.
 *
 * Uses promptAsync() + message polling to detect completion, since
 * session.status() may not reliably track individual sessions.
 *
 * @param {string} prompt   — The full prompt to send (system + user combined)
 * @param {string} title    — Session title (for logging)
 * @param {number} [timeoutMs=60000] — Maximum time to wait for a response
 * @returns {Promise<{text: string, messages: Array}|null>} The assistant's text response + collected session messages, or null on failure
 */
async function callLLM(prompt, title = "LLM Call", timeoutMs = 60_000, abortSignal = null) {
  if (!createOpencodeServer || !createOpencodeClient) {
    addLog("warn", `AI agent unavailable — @opencode-ai/sdk not loaded`);
    return null;
  }

  const detected = detectAvailableModel();
  if (!detected) {
    addLog("warn", `AI agent unavailable — no LLM provider detected`);
    return null;
  }

  let server = null;
  let sessionId = null;
  const overallStart = Date.now();

  // Helper: race a promise against a timeout
  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        const id = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms);
        // Allow GC of the timer if promise resolves first
        promise.then(() => clearTimeout(id), () => clearTimeout(id));
      }),
    ]);
  }

  try {
    addLog("system", `Starting AI agent for: ${title}... (provider: ${detected.provider}, model: ${detected.model})`);
    broadcastWs({ event: "log", data: { type: "system", message: `AI agent starting for: ${title}`, timestamp: new Date().toISOString() } });

    // Start the server with a 45s timeout (createOpencodeServer can hang)
    server = await withTimeout(
      createOpencodeServer({
        port: 0,
        timeout: 30000,
        config: { permission: "allow", model: detected.model },
      }),
      45_000,
      "Server startup"
    );

    // Internal: server ready
    addLog("system", `  Opencode server started at ${server.url} (model: ${detected.model})`);

    const client = createOpencodeClient({ baseUrl: server.url, directory: PROJECT_ROOT });

    // Create session with timeout
    const createResult = await withTimeout(
      client.session.create({ body: { title } }),
      15_000,
      "Session creation"
    );
    if (createResult.error) {
      throw new Error(`Session creation failed: ${JSON.stringify(createResult.error)}`);
    }
    sessionId = createResult.data.id;
    addLog("system", `  Session created: ${sessionId}`);

    // Write active session file so abortActiveSession() can find it
    try {
      const sessionFile = resolve(PROJECT_ROOT, "runtime/.active_session");
      writeFileSync(sessionFile, JSON.stringify({ sessionId, title, startedAt: new Date().toISOString(), url: server.url }), "utf-8");
    } catch { /* best-effort */ }

    // Internal: session created (not logged to user)
    broadcastWs({ event: "log", data: { type: "system", message: `AI processing: ${title}`, timestamp: new Date().toISOString() } });

    // Build prompt body with model override
    const promptBody = {
      parts: [{ type: "text", text: prompt }],
    };

    const modelParts = detected.model.split("/");
    if (modelParts.length >= 2) {
      promptBody.model = {
        providerID: modelParts[0],
        modelID: modelParts.slice(1).join("/"),
      };
    }

    // Fire the prompt asynchronously
    const promptResult = await withTimeout(
      client.session.promptAsync({
        path: { id: sessionId },
        body: promptBody,
      }),
      30_000,
      "Prompt submission"
    );
    if (promptResult.error) {
      throw new Error(`Prompt rejected: ${JSON.stringify(promptResult.error)}`);
    }
    addLog("system", `  Prompt accepted for session ${sessionId} — starting poll loop`);

    // Internal: prompt accepted (not logged to user)

    // Notify frontend that an LLM step is starting
    broadcastWs({
      event: "cron:llm:start",
      data: { stepTitle: title, timestamp: new Date().toISOString() },
    });

    // Poll for completion using BOTH session.status() and session.messages().
    // session.status() should show "busy" then "idle", but may return empty.
    // As a reliable fallback, we check session.messages() for an assistant reply.
    //
    // IMPORTANT: When the AI is confirmed "busy" (making tool calls, writing files),
    // we extend the effective timeout. The AI is genuinely working and just needs
    // more time. We only truly timeout when the AI has been silent (no busy status,
    // no new messages) for an extended period.
    const pollStart = Date.now();
    let pollCount = 0;
    let lastLoggedAt = 0;
    let responseText = "";
    let lastBusyAt = Date.now(); // Track when AI was last confirmed active
    const IDLE_TIMEOUT = Math.max(timeoutMs, 120_000); // Min 2 min for idle timeout
    const BUSY_GRACE = 1800_000; // 30 min max when AI is actively working

    // ── Live message streaming to frontend ──
    // Track which message parts we've already broadcast, keyed by a stable identifier.
    // For tool parts, we key by callID only — when a tool transitions from call→result,
    // we send an update event so the frontend replaces the entry in-place.
    const broadcastedPartKeys = new Set();
    const broadcastedToolCallIDs = new Map(); // callID → index in collectedMessages
    const collectedMessages = []; // Collect all session message entries for history

    while (true) {
      const elapsed = Date.now() - pollStart;
      const sinceLastBusy = Date.now() - lastBusyAt;

      // Only timeout if the AI has been idle/unknown for a long time
      // If the AI was recently busy, give it more time
      const effectiveTimeout = sinceLastBusy < 30_000
        ? Math.min(pollStart + BUSY_GRACE - Date.now() + elapsed, BUSY_GRACE) // Recently busy: use extended timeout
        : IDLE_TIMEOUT; // Not recently busy: use normal timeout

      // Check external abort signal (e.g. cron stop/pause)
      if (abortSignal?.aborted) {
        addLog("system", `AI stopped for "${title}" — abort signal received`);
        try { await client.session.abort({ path: { id: sessionId } }); } catch { /* ignore */ }
        broadcastWs({ event: "cron:llm:end", data: { stepTitle: title, status: "aborted", totalSec: Math.round(elapsed / 1000), timestamp: new Date().toISOString() } });
        throw new Error("Aborted by external signal");
      }

      if (elapsed > effectiveTimeout || elapsed > BUSY_GRACE) {
        try { await client.session.abort({ path: { id: sessionId } }); } catch { /* ignore */ }
        throw new Error(`LLM call timed out after ${Math.round(elapsed / 1000)}s (last busy ${Math.round(sinceLastBusy / 1000)}s ago)`);
      }

      await new Promise((r) => setTimeout(r, 3000));
      pollCount++;

      // Log progress every 30 seconds (avoid flooding the log)
      if (Date.now() - lastLoggedAt > 30_000) {
        const elapsedSec = Math.round(elapsed / 1000);
        addLog("system", `AI still working on "${title}"… (${elapsedSec}s)`);
        lastLoggedAt = Date.now();
      }

      // Strategy 1: Check session.status() for idle/busy/error
      let isBusy = false;
      try {
        const statusResult = await withTimeout(client.session.status(), 5_000, "Status poll");
        const statuses = statusResult.data || {};
        const sessionStatus = statuses[sessionId];
        // Log status on first few polls and every 30s for debugging
        if (pollCount <= 3 || Date.now() - lastLoggedAt < 5000) {
          addLog("system", `  [poll #${pollCount}] status=${sessionStatus?.type || "unknown"}, server=${server?.url || "?"}`);
        }
        if (sessionStatus?.type === "idle") {
          addLog("system", `  [poll] Session idle — breaking poll loop`);
          break;
        }
        if (sessionStatus?.type === "error") {
          throw new Error(`Agent error: ${JSON.stringify(sessionStatus)}`);
        }
        if (sessionStatus?.type === "busy") {
          isBusy = true;
          lastBusyAt = Date.now(); // AI is confirmed working — reset timer
        }
      } catch (statusErr) {
        if (statusErr.message.includes("Agent error")) throw statusErr;
        // Log transient status errors for debugging
        if (pollCount <= 3) {
          addLog("warn", `  [poll #${pollCount}] Status check failed: ${statusErr.message}`);
        }
        // Transient error — fall through to messages check
      }

      // Strategy 2: Check session.messages() for an assistant reply
      // Always check messages — both for completion detection and to stream live events
      {
        try {
          const msgsResult = await withTimeout(
            client.session.messages({ path: { id: sessionId } }),
            10_000,
            "Messages poll"
          );
          const messages = msgsResult.data || [];
          const getInfo = (m) => m.info || m;
          const assistantMsgs = messages.filter((m) => getInfo(m).role === "assistant");
          // Log on first few polls to confirm we're getting messages from the API
          if (pollCount <= 2) {
            addLog("system", `  [poll #${pollCount}] messages=${messages.length}, assistant=${assistantMsgs.length}`);
          }

          // ── Stream new message parts to the frontend ──
          // Flatten all parts across all assistant messages and broadcast any new/changed ones.
          // We key each part by callID+status (for tools) or index+textLen (for text) so
          // that when a tool transitions from pending→completed, it gets re-broadcast.
          {
            let partIdx = 0;
            for (const aMsg of assistantMsgs) {
              for (const part of aMsg.parts || []) {
                // Build a stable key for deduplication
                let partKey;
                if (part.callID) {
                  const st = typeof part.state === "object" ? (part.state.status || "") : String(part.state || "");
                  partKey = `${part.callID}:${st}`;
                } else if (part.type === "text") {
                  partKey = `text:${partIdx}:${(part.text || "").length}`;
                } else {
                  partKey = `${part.type}:${partIdx}`;
                }

                if (broadcastedPartKeys.has(partKey)) {
                  partIdx++;
                  continue;
                }
                broadcastedPartKeys.add(partKey);

                // Build a compact message entry for the frontend
                let entry = null;
                if (part.type === "text" && part.text) {
                  // Extract just the first 1-2 sentences for the log — full text is saved in final response
                  const raw = part.text.trim();
                  // Split on sentence boundaries (. ! ? followed by space or end) and take first 2
                  const sentences = raw.match(/[^.!?\n]+[.!?]*/g) || [raw];
                  let snippet = sentences.slice(0, 2).join("").trim();
                  if (snippet.length > 200) snippet = snippet.substring(0, 200) + "…";
                  if (snippet.length < raw.length) snippet += " …";
                  entry = { kind: "text", content: snippet };
                } else if (part.type === "tool-invocation" || part.type === "tool_call" || part.type === "tool" || part.toolInvocation) {
                  // SDK "tool" parts have structure: { type: "tool", tool: "toolName", callID, state: { status, input, output } }
                  // Older SDK formats may use: { type: "tool-invocation", toolName, args, result, state: "call"|"result" }
                  const toolName = part.tool || part.toolName || part.name || part.function?.name || "tool";
                  
                  // Extract input/args for detail summary
                  let detail = "";
                  const args = part.state?.input || part.args || null;
                  if (args && typeof args === "object") {
                    const detailParts = [];
                    // File path (always show first if present)
                    if (args.filePath || args.path || args.file) {
                      detailParts.push(args.filePath || args.path || args.file);
                    }
                    // Bash tool: prefer human-readable description, show command as secondary
                    if (args.command) {
                      if (args.description) {
                        detailParts.push(args.description);
                      } else {
                        detailParts.push(String(args.command).substring(0, 120));
                      }
                    }
                    // Pattern (for glob/grep)
                    if (args.pattern) {
                      detailParts.push(`pattern: ${args.pattern}`);
                    }
                    if (args.include) {
                      detailParts.push(`in: ${args.include}`);
                    }
                    // URL
                    if (args.url) {
                      detailParts.push(args.url);
                    }
                    // For write/edit: show content length instead of raw content
                    if (args.content && typeof args.content === "string" && !args.command) {
                      detailParts.push(`(${args.content.length} chars)`);
                    }
                    // oldString/newString for edit tool
                    if (args.oldString && typeof args.oldString === "string") {
                      const preview = args.oldString.substring(0, 60).replace(/\n/g, "↵");
                      detailParts.push(`replacing: "${preview}${args.oldString.length > 60 ? "…" : ""}"`);
                    }

                    if (detailParts.length > 0) {
                      detail = detailParts.join(" ");
                    } else {
                      // Fallback: show arg keys so user knows what was passed
                      const keys = Object.keys(args).filter(k => args[k] !== undefined && args[k] !== null && args[k] !== "");
                      detail = keys.length > 0 ? `{${keys.join(", ")}}` : "";
                    }
                  } else if (typeof args === "string") {
                    detail = args.substring(0, 200);
                  }

                  // Extract result/output — smart summarization for common tools
                  let resultSnippet = "";
                  const output = part.state?.output || part.result || null;
                  if (output) {
                    let rs = typeof output === "object" ? JSON.stringify(output) : String(output);
                    
                    // For read tool: don't dump file contents, just show it was read
                    if (toolName === "read" && rs.length > 200) {
                      // Extract just the path and type info
                      const pathMatch = rs.match(/<path>([^<]+)<\/path>/);
                      const typeMatch = rs.match(/<type>([^<]+)<\/type>/);
                      if (pathMatch) {
                        resultSnippet = `Read ${typeMatch ? typeMatch[1] : "file"}: ${pathMatch[1]}`;
                      } else {
                        resultSnippet = `Read file (${rs.length} chars)`;
                      }
                    }
                    // For write tool: just show success
                    else if (toolName === "write" && rs.includes("success")) {
                      resultSnippet = "File written successfully";
                    }
                    // For webfetch: show first meaningful line
                    else if (toolName === "webfetch" && rs.length > 300) {
                      const firstLine = rs.split("\n").find(l => l.trim().length > 10) || "";
                      resultSnippet = firstLine.substring(0, 200) + (rs.length > 200 ? " …" : "");
                    }
                    // Default: truncate
                    else {
                      resultSnippet = rs.length > 300 ? rs.substring(0, 300) + "…" : rs;
                    }
                  }

                  // Determine status string
                  const status = typeof part.state === "object"
                    ? (part.state.status || "running")
                    : (typeof part.state === "string" ? part.state : "call");
                  const stateStr = status === "completed" ? "result" : (status === "running" ? "call" : status);

                  // Skip pending tools with no input/output — they'll be re-broadcast when they complete
                  if (status === "pending" && !detail && !resultSnippet) {
                    entry = null;
                  } else {
                    entry = { kind: "tool", toolName, detail, state: stateStr, result: resultSnippet };
                    
                    // Deduplication: if this callID was already broadcast in "call" state and
                    // now arrives as "result", send an update event to replace in-place
                    if (part.callID && stateStr === "result" && broadcastedToolCallIDs.has(part.callID)) {
                      const entryWithTime = { ...entry, timestamp: new Date().toISOString(), callID: part.callID };
                      // Update the collected message at the original index
                      const origIdx = broadcastedToolCallIDs.get(part.callID);
                      collectedMessages[origIdx] = entryWithTime;
                      broadcastWs({
                        event: "cron:llm:update",
                        data: {
                          stepTitle: title,
                          callID: part.callID,
                          ...entryWithTime,
                        },
                      });
                      entry = null; // Don't add as new entry below
                    }
                  }
                } else if (part.type === "step-start" || part.type === "step-finish") {
                  // Structural markers from opencode — skip silently
                  entry = null;
                }
                if (entry) {
                  const entryWithTime = { ...entry, timestamp: new Date().toISOString() };
                  // Track callID for deduplication on result arrival
                  if (part.callID) {
                    entryWithTime.callID = part.callID;
                    broadcastedToolCallIDs.set(part.callID, collectedMessages.length);
                  }
                  collectedMessages.push(entryWithTime);
                  broadcastWs({
                    event: "cron:llm:message",
                    data: {
                      stepTitle: title,
                      ...entryWithTime,
                    },
                  });
                }
                partIdx++;
              }
            }
          }

          if (assistantMsgs.length > 0) {
            // Check if the assistant has any tool_call parts — indicates active work
            const lastAssistant = assistantMsgs[assistantMsgs.length - 1];
            const hasToolCalls = (lastAssistant.parts || []).some(
              (p) => p.type === "tool-invocation" || p.type === "tool_call" || p.type === "tool" || p.toolInvocation
            );
            if (hasToolCalls) {
              lastBusyAt = Date.now(); // Tool calls = still working
            }

            let text = "";
            for (const part of lastAssistant.parts || []) {
              if (part.type === "text" && part.text) text += part.text;
            }
            if (text) {
              // We have text. Only break if session is NOT busy.
              if (!isBusy) {
                // Double-check status one more time
                try {
                  const finalStatus = await withTimeout(client.session.status(), 5_000, "Final status");
                  const ss = (finalStatus.data || {})[sessionId];
                  if (ss?.type === "busy") {
                    lastBusyAt = Date.now();
                    continue; // Still working
                  }
                } catch { /* assume done if status check fails */ }

                responseText = text;
                // Response detected — done
                break;
              }
              // If busy with text, keep waiting (AI is doing more tool calls)
            }
          }
        } catch {
          // Transient error — keep polling
        }
      }
    }

    // If we didn't get text from the poll loop, read messages one final time
    if (!responseText) {
      const msgsResult = await withTimeout(
        client.session.messages({ path: { id: sessionId } }),
        15_000,
        "Reading final messages"
      );
      const messages = msgsResult.data || [];
      const getInfo = (m) => m.info || m;
      const lastAssistant = messages.filter((m) => getInfo(m).role === "assistant").pop();
      if (lastAssistant) {
        for (const part of lastAssistant.parts || []) {
          if (part.type === "text" && part.text) responseText += part.text;
        }
      }
    }

    if (!responseText) throw new Error("Empty response from AI agent");

    const totalSec = Math.round((Date.now() - overallStart) / 1000);
    addLog("system", `AI completed "${title}" in ${totalSec}s`);
    broadcastWs({ event: "log", data: { type: "system", message: `AI completed: ${title} (${totalSec}s)`, timestamp: new Date().toISOString() } });
    broadcastWs({ event: "cron:llm:end", data: { stepTitle: title, status: "completed", totalSec, timestamp: new Date().toISOString() } });
    return { text: responseText, messages: collectedMessages, sessionId };
  } catch (err) {
    const totalSec = Math.round((Date.now() - overallStart) / 1000);
    addLog("warn", `AI failed on "${title}" after ${totalSec}s: ${err.message}`);
    addLog("warn", `  Provider: ${detected.provider}, Model: ${detected.model}`);
    broadcastWs({ event: "log", data: { type: "warn", message: `AI failed: ${title} — ${err.message}`, timestamp: new Date().toISOString() } });
    broadcastWs({ event: "cron:llm:end", data: { stepTitle: title, status: "failed", error: err.message, totalSec, timestamp: new Date().toISOString() } });
    return null;
  } finally {
    if (server) {
      try { await server.close(); } catch { /* ignore */ }
    }
    // Clean up stale active session file
    try {
      const sessionFile = resolve(PROJECT_ROOT, "runtime/.active_session");
      if (existsSync(sessionFile)) {
        const data = JSON.parse(readFileSync(sessionFile, "utf-8"));
        if (data?.sessionId === sessionId) {
          rmSync(sessionFile, { force: true });
        }
      }
    } catch { /* best-effort cleanup */ }
  }
}

/**
 * Gather a rich project context snapshot for the LLM.
 * Combines loadFullState(), buildHeartbeat(), parseAgents(), and input files.
 * Returns a structured object with everything the LLM needs to answer questions.
 */
function gatherProjectContext() {
  const fullState = loadFullState();
  const heartbeat = buildHeartbeat();
  const agents = parseAgents();
  const interrupts = loadInterrupts();
  const goalContent = safeRead(resolve(INPUT_DIR, "GOAL.md")) || "";
  const resourcesContent = safeRead(resolve(INPUT_DIR, "RESOURCES.md")) || "";

  // Build a concise text summary for the LLM
  const taskSummary = {
    total: fullState.tasks?.length || 0,
    byStatus: {},
  };
  for (const t of fullState.tasks || []) {
    const s = t.status || "unknown";
    taskSummary.byStatus[s] = (taskSummary.byStatus[s] || 0) + 1;
  }

  return {
    // Pipeline info
    pipeline: {
      running: heartbeat.pipeline.running,
      status: heartbeat.pipeline.status,
      currentStage: heartbeat.pipeline.currentStage,
      currentAgent: heartbeat.pipeline.currentAgent,
      stepsCompleted: heartbeat.pipeline.stepsCompleted,
      stepsTotal: heartbeat.pipeline.stepsTotal,
      totalCost: heartbeat.pipeline.totalCost,
      elapsedMs: heartbeat.pipeline.elapsedMs,
    },
    // Task progress
    progress: {
      totalTasks: fullState.progress?.totalTasks || 0,
      completed: fullState.progress?.completed || 0,
      failed: fullState.progress?.failed || 0,
      blocked: fullState.progress?.blocked || 0,
      remaining: fullState.progress?.remaining || 0,
      percentComplete: fullState.progress?.percentComplete || 0,
      currentPhase: fullState.progress?.currentPhase || "",
      activeTask: fullState.progress?.activeTask || "",
    },
    // Task list (compact)
    tasks: (fullState.tasks || []).map(t => ({
      id: t.task_id,
      title: t.title,
      status: t.status,
      agent: t.assigned_agent,
      blockedReason: t.blockedReason || null,
      failureReason: t.failureReason || null,
    })),
    // State
    state: {
      currentTask: fullState.state?.currentTask || "",
      systemHealth: fullState.state?.systemHealth || "UNKNOWN",
      knownIssues: fullState.state?.knownIssues || [],
      humanRequired: fullState.state?.humanRequired || [],
    },
    // Plan metadata
    plan: fullState.plan || {},
    // Agents (compact)
    agents: agents.map(a => ({ name: a.name, title: a.title, type: a.type })),
    // Project goal (first 2000 chars to keep context manageable)
    goal: goalContent.substring(0, 2000),
    // Interrupts
    recentInterrupts: interrupts.slice(-5).map(i => ({
      message: i.message.substring(0, 200),
      status: i.status,
      createdAt: i.createdAt,
    })),
    // Summary stats
    taskSummary,
  };
}

/**
 * Format project context as a text block for the LLM prompt.
 */
function formatContextForLLM(ctx) {
  const lines = [];
  lines.push("=== PROJECT CONTEXT ===\n");

  // Pipeline
  lines.push(`Pipeline Status: ${ctx.pipeline.status || "no run yet"}`);
  lines.push(`Pipeline Running: ${ctx.pipeline.running}`);
  if (ctx.pipeline.currentStage) lines.push(`Current Stage: ${ctx.pipeline.currentStage}`);
  if (ctx.pipeline.currentAgent) lines.push(`Current Agent: ${ctx.pipeline.currentAgent}`);
  lines.push(`Steps: ${ctx.pipeline.stepsCompleted}/${ctx.pipeline.stepsTotal} completed`);
  lines.push(`Total Cost: $${(ctx.pipeline.totalCost || 0).toFixed(3)}`);
  lines.push("");

  // Progress
  lines.push(`Task Progress: ${ctx.progress.completed}/${ctx.progress.totalTasks} completed (${ctx.progress.percentComplete}%)`);
  lines.push(`Failed: ${ctx.progress.failed}, Blocked: ${ctx.progress.blocked}, Remaining: ${ctx.progress.remaining}`);
  if (ctx.progress.currentPhase) lines.push(`Current Phase: ${ctx.progress.currentPhase}`);
  if (ctx.progress.activeTask) lines.push(`Active Task: ${ctx.progress.activeTask}`);
  lines.push("");

  // Tasks
  if (ctx.tasks.length > 0) {
    lines.push("Tasks:");
    for (const t of ctx.tasks) {
      let line = `  - [${t.status}] ${t.id}: ${t.title} (agent: ${t.agent})`;
      if (t.blockedReason) line += ` BLOCKED: ${t.blockedReason}`;
      if (t.failureReason) line += ` FAILED: ${t.failureReason}`;
      lines.push(line);
    }
    lines.push("");
  }

  // State
  if (ctx.state.currentTask) lines.push(`Current Task: ${ctx.state.currentTask}`);
  lines.push(`System Health: ${ctx.state.systemHealth}`);
  if (ctx.state.knownIssues?.length > 0) {
    lines.push(`Known Issues: ${ctx.state.knownIssues.join("; ")}`);
  }
  if (ctx.state.humanRequired?.length > 0) {
    lines.push(`Human Input Required: ${ctx.state.humanRequired.join("; ")}`);
  }
  lines.push("");

  // Plan
  if (ctx.plan?.projectName) lines.push(`Project: ${ctx.plan.projectName}`);
  if (ctx.plan?.totalTasks) lines.push(`Planned Tasks: ${ctx.plan.totalTasks}`);
  lines.push("");

  // Agents
  if (ctx.agents.length > 0) {
    lines.push(`Agents: ${ctx.agents.length} total (${ctx.agents.map(a => a.name).join(", ")})`);
    lines.push("");
  }

  // Goal
  if (ctx.goal) {
    lines.push("Project Goal (excerpt):");
    lines.push(ctx.goal.substring(0, 1000));
    lines.push("");
  }

  // Recent interrupts
  if (ctx.recentInterrupts.length > 0) {
    lines.push("Recent Interrupts:");
    for (const i of ctx.recentInterrupts) {
      lines.push(`  - [${i.status}] ${i.message} (${i.createdAt})`);
    }
    lines.push("");
  }

  lines.push("=== END CONTEXT ===");
  return lines.join("\n");
}

/**
 * Classify a user message as either a "query" (question about project) or
 * "change_request" (new requirement / modification).
 *
 * @param {string} message — The user's message
 * @param {object} projectContext — Output of gatherProjectContext()
 * @returns {Promise<{intent: "query"|"change_request"|"data_request"|"system_change", confidence: number, reasoning: string}>}
 */
async function classifyMessage(message, projectContext) {
  const contextText = formatContextForLLM(projectContext);

  const prompt = `You are a message classifier for an AI agent orchestration system.

Your job is to classify the user's message into one of three categories:

1. "query" — The user is ASKING A QUESTION about the project, its status, progress, tasks, agents, costs, or any informational request. Examples:
   - "How many tasks are completed?"
   - "What's the current pipeline status?"
   - "Which tasks are blocked?"
   - "How much has this run cost so far?"
   - "What agent is working right now?"
   - "Give me a summary of the project"
   - "Are there any failed tasks?"

2. "data_request" — The user wants to FETCH DATA from external services, connectors, APIs, or databases — without changing the pipeline. Examples:
   - "Get the latest analytics from Umami"
   - "Show me the website traffic for this week"
   - "What are the top pages by views?"
   - "Fetch the latest posts from the CMS"
   - "Query the database for recent orders"
   - "Check the API for current user count"
   - "Pull the latest metrics from our dashboard"

3. "change_request" — The user is REQUESTING A CHANGE to the PROJECT or PIPELINE — adding a new requirement, modifying deliverables, or giving an instruction that requires the pipeline to adjust. These changes affect GOAL.md, pipeline tasks, features, or project deliverables ONLY. Examples:
   - "Add dark mode to the settings page"
   - "Change the database from SQLite to PostgreSQL"
   - "Remove the user registration feature"
   - "The login page needs a forgot password link"
   - "Priority should be given to the API endpoints"
   - "Stop working on feature X and focus on Y"

4. "system_change" — The user is trying to MODIFY THE SYSTEM ITSELF — the dashboard, server, orchestration engine, agent framework, config files, or any infrastructure that runs the pipeline. This is FORBIDDEN. Examples:
   - "Change the server code"
   - "Modify the dashboard UI"
   - "Update the agent orchestration logic"
   - "Edit server.mjs"
   - "Change how the pipeline engine works"
   - "Modify the cron scheduler"
   - "Update the system configuration"
   - "Change the API endpoints on the server"
   - "Refactor the orchestration framework"
   - "Add a new route to the server"

${contextText}

User message: "${message}"

Respond with ONLY valid JSON (no markdown fences, no explanation):
{"intent": "query" or "data_request" or "change_request" or "system_change", "confidence": 0.0-1.0, "reasoning": "brief explanation"}`;

  const llmResult = await callLLM(prompt, "Message Classification", 45_000);
  const response = llmResult?.text;

  if (!response) {
    // Fallback: simple heuristic classification
    return classifyMessageHeuristic(message);
  }

  try {
    const cleaned = response.replace(/^```(?:json)?\s*\n?/, "").replace(/\n?\s*```\s*$/, "").trim();
    const parsed = JSON.parse(cleaned);
    if (parsed.intent === "query" || parsed.intent === "data_request" || parsed.intent === "change_request" || parsed.intent === "system_change") {
      return {
        intent: parsed.intent,
        confidence: Math.min(1, Math.max(0, parsed.confidence || 0.5)),
        reasoning: parsed.reasoning || "",
      };
    }
  } catch { /* fall through to heuristic */ }

  return classifyMessageHeuristic(message);
}

/**
 * Heuristic fallback for message classification (no LLM needed).
 */
function classifyMessageHeuristic(message) {
  const lower = message.toLowerCase().trim();

  // System change indicators (FORBIDDEN — modifying the system itself)
  const systemChangePatterns = [
    /\b(change|modify|edit|update|refactor|rewrite|fix)\b.*\b(server|dashboard|orchestrat|framework|system|engine|cron scheduler|config)\b/i,
    /\b(server\.mjs|App\.jsx|MessagePanel|PipelineContext|Sidebar|server code|dashboard code|system code)\b/i,
    /\b(add|create|remove|delete)\b.*\b(route|endpoint|api endpoint|server endpoint|middleware)\b.*\b(server|system)\b/i,
    /\b(modify|change|update|edit)\b.*\b(the system|the server|the dashboard|the orchestrat|the engine)\b/i,
  ];

  // Data request indicators (external data, connectors, APIs)
  const dataPatterns = [
    /\b(fetch|pull|get|retrieve|grab|download)\b.*\b(from|data|analytics|metrics|stats|traffic|api|database|db|connector)\b/i,
    /\b(analytics|umami|traffic|pageviews|visitors|sessions|bounce rate|conversion)\b/i,
    /\b(query|check|look up|lookup)\b.*\b(database|api|service|connector|endpoint)\b/i,
    /\b(latest|recent|current)\b.*\b(data|metrics|stats|numbers|figures|results)\b/i,
  ];

  // Strong query indicators
  const queryPatterns = [
    /^(what|how|which|who|where|when|why|is|are|was|were|do|does|did|can|could|will|would|should|has|have|had)\b/,
    /\?$/,
    /^(show|list|tell|give|display|get|check|describe|summarize|report|count)\b/i,
    /status|progress|update|summary|overview|state|health|cost|time|elapsed/i,
  ];

  // Strong change request indicators
  const changePatterns = [
    /^(add|remove|change|update|modify|create|delete|implement|build|fix|replace|move|rename|refactor|stop|start|prioritize|switch|enable|disable)\b/i,
    /\b(should|must|need to|needs to|want to|please|make it|make the|set the|ensure)\b.*\b(add|change|fix|update|build|create|remove|implement)\b/i,
    /\bnew (feature|requirement|page|component|endpoint|api|function|module)\b/i,
  ];

  const systemScore = systemChangePatterns.reduce((s, p) => s + (p.test(lower) ? 1 : 0), 0);
  const dataScore = dataPatterns.reduce((s, p) => s + (p.test(lower) ? 1 : 0), 0);
  const queryScore = queryPatterns.reduce((s, p) => s + (p.test(lower) ? 1 : 0), 0);
  const changeScore = changePatterns.reduce((s, p) => s + (p.test(lower) ? 1 : 0), 0);

  if (systemScore > 0 && systemScore >= dataScore && systemScore >= queryScore) {
    return { intent: "system_change", confidence: 0.8, reasoning: "Heuristic: system modification patterns detected" };
  }
  if (dataScore > queryScore && dataScore > changeScore) {
    return { intent: "data_request", confidence: 0.6, reasoning: "Heuristic: external data/connector patterns detected" };
  }
  if (queryScore > changeScore) {
    return { intent: "query", confidence: 0.6, reasoning: "Heuristic: question patterns detected" };
  }
  if (changeScore > queryScore) {
    return { intent: "change_request", confidence: 0.6, reasoning: "Heuristic: change/action patterns detected" };
  }

  // Default to query (safer — doesn't interrupt pipeline)
  return { intent: "query", confidence: 0.3, reasoning: "Heuristic: ambiguous, defaulting to query" };
}

/**
 * Answer a project query using the LLM and project context.
 * Returns a natural language answer string.
 *
 * @param {string} message — The user's question
 * @param {object} projectContext — Output of gatherProjectContext()
 * @returns {Promise<string>} The answer text
 */
async function answerProjectQuery(message, projectContext) {
  const contextText = formatContextForLLM(projectContext);

  // Gather available MCP tools and build practical instructions for the LLM.
  // The opencode server exposes bash/webfetch/read/write/etc. but does NOT load
  // MCP servers from config (too slow for ephemeral sessions). So we tell the LLM
  // how to reach external services via bash/curl or webfetch instead.
  const mcpServers = parseMcpServers();
  const configuredTools = mcpServers.filter(s => s.configured && s.enabled);
  const mergedEnv = getMergedEnv();

  // Build per-service instructions with actual credentials
  const serviceInstructions = [];
  for (const tool of configuredTools) {
    // Skip generic/local tools that don't need external API calls
    if (["filesystem", "memory", "sequential-thinking", "sqlite", "fetch", "puppeteer", "playwright"].includes(tool.toolId)) continue;

    // Read the opencode config to get the MCP server definition
    const opcodeConfig = safeJSON(resolve(PROJECT_ROOT, ".opencode/config.json")) || {};
    const serverDef = opcodeConfig.mcpServers?.[tool.toolId];

    // Handle direct API tools (no MCP server, just curl/fetch)
    if (tool.package === "direct-api") {
      const creds = {};
      let hasAll = true;
      for (const c of tool.requiredCredentials) {
        const v = mergedEnv[c];
        if (v) { creds[c] = v; } else { hasAll = false; }
      }
      if (!hasAll) continue;

      if (tool.toolId === "umami") {
        serviceInstructions.push(`- **umami** (${tool.purpose}): Direct REST API. Base URL: https://api.umami.is/v1. Auth: header \`x-umami-api-key: ${creds.UMAMI_API_KEY}\`. Key endpoints: GET /websites, GET /websites/:id/stats?startAt=&endAt=, GET /websites/:id/pageviews, GET /websites/:id/metrics?type=, GET /websites/:id/active. Dates use ms timestamps.`);
      } else {
        const envStr = Object.entries(creds).map(([k, v]) => `${k}="${v}"`).join(" ");
        serviceInstructions.push(`- **${tool.toolId}** (${tool.purpose}): Direct API. ${envStr}`);
      }
      continue;
    }

    if (!serverDef) continue;

    // Resolve env vars for this service
    const resolvedEnv = {};
    let hasAllCreds = true;
    for (const [k, v] of Object.entries(serverDef.env || {})) {
      const envKey = v.replace(/^\$\{|\}$/g, "");
      const envVal = mergedEnv[envKey];
      if (envVal) {
        resolvedEnv[k] = envVal;
      } else {
        hasAllCreds = false;
      }
    }
    if (!hasAllCreds) continue;

    // Check for mcp-remote style (remote MCP endpoint)
    const args = serverDef.args || [];
    if (args.includes("mcp-remote")) {
      const url = args[args.indexOf("mcp-remote") + 1];
      const headerIdx = args.indexOf("--header");
      let authHeader = "";
      if (headerIdx >= 0 && args[headerIdx + 1]) {
        // Resolve env vars in header
        authHeader = args[headerIdx + 1].replace(/\$\{([^}]+)\}/g, (_, k) => mergedEnv[k] || "");
      }
      serviceInstructions.push(`- **${tool.toolId}** (${tool.purpose}): Remote MCP at ${url}. Use bash with \`npx -y mcp-remote\` or call the endpoint directly. Auth header: \`${authHeader}\``);
    } else {
      // Standard npx MCP server — provide env vars so LLM can use bash
      const envStr = Object.entries(resolvedEnv).map(([k, v]) => `${k}="${v}"`).join(" ");
      serviceInstructions.push(`- **${tool.toolId}** (${tool.purpose}): Credentials available. ${envStr ? `Env: ${envStr}` : ""}`);
    }
  }

  const externalSection = serviceInstructions.length > 0
    ? `\n## External Services\nYou have bash, webfetch, and other tools available. When the user asks about external services, use bash (curl) or webfetch to interact with them. Here are the configured services with credentials:\n${serviceInstructions.join("\n")}\n\nUse curl/webfetch to call APIs. For Buffer: the MCP endpoint is at https://mcp.buffer.com/mcp (use Streamable HTTP MCP protocol). You can also try the Buffer REST API at https://api.bufferapp.com/1/.\n`
    : "";

  const prompt = `You are a helpful project assistant for an AI agent orchestration system called AGENT-TEAMS.

Your job is to answer the user's question. You have these capabilities:
1. **Project context data** provided below — use this for questions about pipeline status, tasks, agents, costs, etc.
2. **Tools** — you have bash, webfetch, read, write, edit, glob, grep available. Use them to fetch external data when needed.
${externalSection}
Be concise, accurate, and helpful. Use specific numbers and details when available. If you don't have enough data to fully answer, say so clearly.

IMPORTANT: You must NEVER suggest, recommend, or describe modifications to the system itself (server, dashboard, orchestration engine, agent framework, config files, cron scheduler). You can ONLY help with the project and pipeline — tasks, deliverables, GOAL.md, features, and external data. If asked about system changes, politely decline and explain that only project/pipeline changes are supported.

Format your answer in a conversational but informative style. Use bullet points or lists when listing multiple items. Keep responses under 500 words.

## Project Context
${contextText}

User question: "${message}"

Answer:`;

  const llmResult = await callLLM(prompt, "Query Answer", 90_000);
  const response = llmResult?.text;

  if (!response) {
    // Fallback: try to answer with basic data
    return answerQueryFallback(message, projectContext);
  }

  return response.trim();
}

/**
 * Fallback query answerer (no LLM) — provides basic stats.
 */
function answerQueryFallback(message, ctx) {
  const lower = message.toLowerCase();

  if (lower.includes("status") || lower.includes("progress") || lower.includes("overview") || lower.includes("summary")) {
    const parts = [];
    parts.push(`Pipeline: ${ctx.pipeline.status || "no run yet"} (${ctx.pipeline.running ? "running" : "stopped"})`);
    parts.push(`Progress: ${ctx.progress.completed}/${ctx.progress.totalTasks} tasks completed (${ctx.progress.percentComplete}%)`);
    if (ctx.progress.failed > 0) parts.push(`Failed tasks: ${ctx.progress.failed}`);
    if (ctx.progress.blocked > 0) parts.push(`Blocked tasks: ${ctx.progress.blocked}`);
    if (ctx.pipeline.currentStage) parts.push(`Current stage: ${ctx.pipeline.currentStage}`);
    parts.push(`Cost: $${(ctx.pipeline.totalCost || 0).toFixed(3)}`);
    return parts.join("\n");
  }

  if (lower.includes("task") && (lower.includes("fail") || lower.includes("block"))) {
    const problems = ctx.tasks.filter(t => t.status === "failed" || t.status === "blocked");
    if (problems.length === 0) return "No failed or blocked tasks currently.";
    return problems.map(t => `- [${t.status}] ${t.id}: ${t.title}${t.failureReason ? ` — ${t.failureReason}` : ""}${t.blockedReason ? ` — ${t.blockedReason}` : ""}`).join("\n");
  }

  if (lower.includes("cost")) {
    return `Total cost so far: $${(ctx.pipeline.totalCost || 0).toFixed(3)}`;
  }

  if (lower.includes("agent")) {
    return `${ctx.agents.length} agents configured: ${ctx.agents.map(a => a.name).join(", ")}`;
  }

  // Generic fallback
  return `Pipeline: ${ctx.pipeline.status || "idle"}, Tasks: ${ctx.progress.completed}/${ctx.progress.totalTasks} done (${ctx.progress.percentComplete}%), Cost: $${(ctx.pipeline.totalCost || 0).toFixed(3)}. I could not fully answer your question without LLM support — please try again or rephrase.`;
}

/**
 * Unified message handler — the smart router.
 * Classifies the message and either answers a query or triggers an interrupt.
 *
 * @param {object} opts
 * @param {string} opts.message     — The user's message
 * @param {string} opts.source      — "dashboard" | "slack" | "api"
 * @param {string} [opts.author]    — Who sent it
 * @param {string} [opts.priority]  — Priority for change requests
 * @param {boolean} [opts.autoResume] — Whether to auto-resume for change requests
 * @param {boolean} [opts.forceIntent] — Force "query" or "change_request" (skip classification)
 * @returns {Promise<object>} Result with classification and response
 */
async function handleMessage({ message, source, author = "unknown", priority = "normal", autoResume = true, forceIntent = null }) {
  const msgId = `msg-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;

  const msg = {
    id: msgId,
    message,
    source,
    author,
    createdAt: new Date().toISOString(),
    intent: null,
    confidence: null,
    reasoning: null,
    status: "classifying", // classifying → answering | interrupting → completed | failed
    response: null,
    interruptId: null, // set if this triggers an interrupt
  };

  // Save and broadcast immediately
  const messages = loadMessages();
  messages.push(msg);
  saveMessages(messages);
  broadcastWs({ event: "message:received", data: msg });

  addLog("system", `Message received from ${source} (${author}): ${message.substring(0, 120)}${message.length > 120 ? "..." : ""}`);

  try {
    // 1. Classify
    const projectContext = gatherProjectContext();
    let classification;

    if (forceIntent) {
      classification = { intent: forceIntent, confidence: 1.0, reasoning: "Forced by user" };
    } else {
      classification = await classifyMessage(message, projectContext);
    }

    msg.intent = classification.intent;
    msg.confidence = classification.confidence;
    msg.reasoning = classification.reasoning;
    saveMessages(messages);
    broadcastWs({ event: "message:classified", data: msg });

    addLog("system", `Message classified as "${msg.intent}" (confidence: ${msg.confidence.toFixed(2)}) — ${msg.reasoning}`);

    // 2. Route based on intent
    if (classification.intent === "system_change") {
      // BLOCKED — system changes are never allowed
      msg.status = "completed";
      msg.response = "⚠️ System changes are not allowed. I can only make changes to the **project and pipeline** (e.g., GOAL.md, pipeline tasks, features, deliverables). I cannot modify the dashboard, server, orchestration engine, or any system infrastructure.\n\nIf you'd like to change something about your project, please rephrase your request to target the pipeline or project deliverables.";
      saveMessages(messages);
      broadcastWs({ event: "message:answered", data: msg });
      addLog("system", `Message BLOCKED: system_change intent detected — "${message.substring(0, 80)}"`);
      return { success: true, message: msg, type: "system_change", blocked: true };
    }

    if (classification.intent === "query" || classification.intent === "data_request") {
      // Answer without interrupting
      msg.status = "answering";
      saveMessages(messages);

      const answer = await answerProjectQuery(message, projectContext);
      msg.response = answer;
      msg.status = "completed";
      saveMessages(messages);
      broadcastWs({ event: "message:answered", data: msg });

      addLog("system", `${classification.intent === "data_request" ? "Data request" : "Query"} answered (${answer.length} chars)`);
      return { success: true, message: msg, type: classification.intent };
    } else {
      // Change request → delegate to interrupt handler
      msg.status = "interrupting";
      saveMessages(messages);

      const interruptResult = await handleInterrupt({ message, source, priority, author, autoResume });
      msg.interruptId = interruptResult.interrupt?.id || null;
      msg.status = interruptResult.success ? "completed" : "failed";
      msg.response = interruptResult.success
        ? `Change request processed. Requirement injected into GOAL.md.${autoResume ? " Pipeline re-planning in progress." : " Manual resume required."}`
        : `Change request failed: ${interruptResult.error || "Unknown error"}`;
      saveMessages(messages);
      broadcastWs({ event: "message:answered", data: msg });

      return { success: interruptResult.success, message: msg, type: "change_request", interrupt: interruptResult.interrupt };
    }
  } catch (err) {
    msg.status = "failed";
    msg.response = `Error processing message: ${err.message}`;
    saveMessages(messages);
    broadcastWs({ event: "message:answered", data: msg });
    addLog("system", `Message processing failed: ${err.message}`);
    return { success: false, message: msg, error: err.message };
  }
}

/** POST /api/message — Unified smart message endpoint */
app.post("/api/message", async (req, res) => {
  const { message, source, author, priority, autoResume, forceIntent } = req.body || {};

  if (!message || !message.trim()) {
    return res.status(400).json({ success: false, error: "Message is required" });
  }

  // Validate forceIntent if provided
  if (forceIntent && !["query", "change_request", "data_request"].includes(forceIntent)) {
    return res.status(400).json({ success: false, error: "forceIntent must be 'query', 'data_request', or 'change_request'" });
  }

  try {
    const result = await handleMessage({
      message: message.trim(),
      source: source || "dashboard",
      author: author || "dashboard-user",
      priority: priority || "normal",
      autoResume: autoResume !== false,
      forceIntent: forceIntent || null,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** GET /api/messages — List all message history */
app.get("/api/messages", (_req, res) => {
  const messages = loadMessages();
  res.json({ messages, total: messages.length });
});

/** DELETE /api/messages — Clear all message history */
app.delete("/api/messages", (_req, res) => {
  saveMessages([]);
  res.json({ success: true });
});

// ─── Interruptibility: Mid-Run Requirement Injection & Auto Re-Plan ─────────
//
// Allows injecting new requirements while the pipeline is running.
// The system will:
//   1. Record the interrupt message
//   2. Pause the running pipeline
//   3. Append the new requirement to input/GOAL.md
//   4. Write an interrupt marker so the pipeline re-plans on resume
//   5. Automatically resume the pipeline from the planning stage
//
// Interrupts can come from:
//   - Dashboard UI (POST /api/interrupt)
//   - Slack webhook (POST /api/interrupt/slack)

const INTERRUPT_FILE = resolve(PROJECT_ROOT, "runtime/INTERRUPTS.json");

/** Load all interrupt messages */
function loadInterrupts() {
  return safeJSON(INTERRUPT_FILE) || [];
}

/** Save interrupt messages to disk */
function saveInterrupts(interrupts) {
  const runtimeDir = resolve(PROJECT_ROOT, "runtime");
  if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(INTERRUPT_FILE, JSON.stringify(interrupts, null, 2), "utf-8");
}

/**
 * Core interrupt handler — processes an incoming interrupt message.
 *
 * @param {object} opts
 * @param {string} opts.message       — The new requirement or instruction
 * @param {string} opts.source        — "dashboard" | "slack" | "api"
 * @param {string} [opts.priority]    — "critical" | "high" | "normal" | "low"
 * @param {string} [opts.author]      — Who sent it (Slack user name, etc.)
 * @param {boolean} [opts.autoResume] — Whether to auto-resume pipeline after injecting (default true)
 * @returns {object} Result with interrupt details
 */
async function handleInterrupt({ message, source, priority = "normal", author = "unknown", autoResume = true }) {
  const interrupt = {
    id: `int-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
    message,
    source,
    priority,
    author,
    createdAt: new Date().toISOString(),
    status: "processing", // processing → injected → replanning → completed | failed
    pipelineWasRunning: pipelineProcess !== null && !pipelineProcess.killed,
  };

  // 1. Record the interrupt
  const interrupts = loadInterrupts();
  interrupts.push(interrupt);
  saveInterrupts(interrupts);

  addLog("system", `Interrupt received from ${source} (${author}): ${message.substring(0, 120)}${message.length > 120 ? "..." : ""}`);
  broadcastWs({ event: "interrupt:received", data: interrupt });

  // 2. Pause pipeline if running
  if (pipelineProcess && !pipelineProcess.killed) {
    addLog("system", "Pausing pipeline for interrupt injection...");
    pausePipeline();
    // Give the pipeline a moment to save state
    await new Promise((r) => setTimeout(r, 2000));
  }

  // 3. Inject the new requirement into input/GOAL.md
  try {
    const goalPath = resolve(INPUT_DIR, "GOAL.md");
    const existingGoal = safeRead(goalPath) || "";
    const injectionBlock = `\n\n---\n\n## Injected Requirement (${interrupt.createdAt})\n\n> Source: ${source} | Author: ${author} | Priority: ${priority}\n\n${message}\n`;
    writeFileSync(goalPath, existingGoal + injectionBlock, "utf-8");

    interrupt.status = "injected";
    saveInterrupts(interrupts);
    addLog("system", `Requirement injected into input/GOAL.md`);
    broadcastWs({ event: "interrupt:injected", data: interrupt });
  } catch (err) {
    interrupt.status = "failed";
    interrupt.error = `Failed to inject requirement: ${err.message}`;
    saveInterrupts(interrupts);
    addLog("system", `Interrupt injection failed: ${err.message}`);
    broadcastWs({ event: "interrupt:failed", data: interrupt });
    return { success: false, interrupt, error: err.message };
  }

  // 4. Write interrupt marker for the pipeline runner
  //    This signals that requirements have changed and re-planning is needed.
  try {
    const runtimeDir = resolve(PROJECT_ROOT, "runtime");
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
    const marker = {
      interruptId: interrupt.id,
      reason: "new_requirements_injected",
      message: message.substring(0, 500),
      source,
      author,
      priority,
      createdAt: interrupt.createdAt,
      requiresReplan: true,
    };
    writeFileSync(resolve(runtimeDir, "INTERRUPT_MARKER.json"), JSON.stringify(marker, null, 2), "utf-8");
    addLog("system", "Interrupt marker written — pipeline will re-plan on resume");
  } catch (err) {
    addLog("warn", `Could not write interrupt marker: ${err.message}`);
  }

  // 5. Auto-resume from planning stage if requested
  if (autoResume) {
    interrupt.status = "replanning";
    saveInterrupts(interrupts);
    broadcastWs({ event: "interrupt:replanning", data: interrupt });
    addLog("system", "Auto-resuming pipeline from planning stage for re-plan...");

    // Small delay to ensure pause has fully completed
    await new Promise((r) => setTimeout(r, 1500));

    const result = startPipeline({ fromStage: 2, _isResume: true });
    if (result.success) {
      interrupt.status = "completed";
      interrupt.resumedPid = result.pid;
      addLog("system", `Pipeline re-started from planning stage (PID ${result.pid})`);
    } else {
      interrupt.status = "failed";
      interrupt.error = `Auto-resume failed: ${result.error}`;
      addLog("system", `Auto-resume failed: ${result.error}`);
    }
    saveInterrupts(interrupts);
    broadcastWs({ event: "interrupt:completed", data: interrupt });
  } else {
    interrupt.status = "injected";
    addLog("system", "Interrupt injected — manual resume required (autoResume=false)");
    saveInterrupts(interrupts);
    broadcastWs({ event: "interrupt:completed", data: interrupt });
  }

  return { success: true, interrupt };
}

/** POST /api/interrupt — Inject a new requirement mid-run (from Dashboard or external API) */
app.post("/api/interrupt", async (req, res) => {
  const { message, priority, author, autoResume } = req.body || {};

  if (!message || !message.trim()) {
    return res.status(400).json({ success: false, error: "Message is required" });
  }

  try {
    const result = await handleInterrupt({
      message: message.trim(),
      source: "dashboard",
      priority: priority || "normal",
      author: author || "dashboard-user",
      autoResume: autoResume !== false, // default true
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** GET /api/interrupts — List all interrupt messages */
app.get("/api/interrupts", (_req, res) => {
  const interrupts = loadInterrupts();
  res.json({ interrupts, total: interrupts.length });
});

/** DELETE /api/interrupts — Clear all interrupt history */
app.delete("/api/interrupts", (_req, res) => {
  saveInterrupts([]);
  res.json({ success: true });
});

// ── Slack Webhook Integration ───────────────────────────────────────────────
//
// Two modes:
//   1. Slash command: Slack sends a POST with `text` and `user_name` fields
//   2. Events API: Slack sends a POST with a JSON `event` payload (for mentions, DMs)
//
// Slack verifies the endpoint with a `url_verification` challenge first.
//
// Environment variables:
//   SLACK_SIGNING_SECRET — (optional) Slack signing secret for request verification
//   SLACK_WEBHOOK_TOKEN  — (optional) Verification token (legacy, for slash commands)

const SLACK_SIGNING_SECRET = process.env.SLACK_SIGNING_SECRET || null;
const SLACK_WEBHOOK_TOKEN = process.env.SLACK_WEBHOOK_TOKEN || null;

/**
 * Verify Slack request signature (v0 signing).
 * Returns true if the request is valid, false otherwise.
 * If no signing secret is configured, we skip verification (dev mode).
 */
async function verifySlackRequest(req) {
  if (!SLACK_SIGNING_SECRET) return true; // Skip in dev mode

  const timestamp = req.headers["x-slack-request-timestamp"];
  const signature = req.headers["x-slack-signature"];

  if (!timestamp || !signature) return false;

  // Check timestamp to prevent replay attacks (5 min window)
  const fiveMinAgo = Math.floor(Date.now() / 1000) - 60 * 5;
  if (parseInt(timestamp, 10) < fiveMinAgo) return false;

  try {
    const { createHmac } = await import("node:crypto");
    const rawBody = JSON.stringify(req.body);
    const sigBaseString = `v0:${timestamp}:${rawBody}`;
    const expected = "v0=" + createHmac("sha256", SLACK_SIGNING_SECRET).update(sigBaseString).digest("hex");
    return signature === expected;
  } catch {
    return false;
  }
}

/**
 * POST /api/interrupt/slack — Slack incoming webhook / slash command endpoint
 *
 * Handles:
 *   - url_verification challenge (Events API setup)
 *   - Slash commands (/interrupt "message")
 *   - Event subscriptions (message events with app mentions)
 */
app.post("/api/interrupt/slack", async (req, res) => {
  const body = req.body || {};

  // ── Slack URL Verification Challenge ──
  if (body.type === "url_verification") {
    return res.json({ challenge: body.challenge });
  }

  // ── Verify request authenticity ──
  if (SLACK_SIGNING_SECRET && !(await verifySlackRequest(req))) {
    return res.status(401).json({ error: "Invalid Slack signature" });
  }

  // Legacy token verification for slash commands
  if (SLACK_WEBHOOK_TOKEN && body.token && body.token !== SLACK_WEBHOOK_TOKEN) {
    return res.status(401).json({ error: "Invalid webhook token" });
  }

  let message = "";
  let author = "slack-user";
  let priority = "normal";

  // ── Mode 1: Slash command (form-encoded, Express parses as body fields) ──
  if (body.command || body.text !== undefined) {
    message = (body.text || "").trim();
    author = body.user_name || body.user_id || "slack-user";

    if (!message) {
      // Respond to Slack with usage instructions
      return res.json({
        response_type: "ephemeral",
        text: "Usage: `/interrupt <your new requirement>`\nExample: `/interrupt Add dark mode support to the settings page`",
      });
    }

    // Parse priority prefix: "[critical] message" or "[high] message"
    const priorityMatch = message.match(/^\[(critical|high|normal|low)\]\s*/i);
    if (priorityMatch) {
      priority = priorityMatch[1].toLowerCase();
      message = message.substring(priorityMatch[0].length);
    }

    // Acknowledge Slack immediately (3s timeout rule)
    res.json({
      response_type: "in_channel",
      text: `:speech_balloon: Message received from @${author}:\n> ${message}\n_Priority: ${priority} | Classifying..._`,
    });

    // Process async via unified message router (after responding to Slack)
    handleMessage({ message, source: "slack", priority, author }).then((result) => {
      addLog("system", `Slack message processed (${result.type}): ${result.success ? "success" : "failed"}`);
    }).catch((err) => {
      addLog("system", `Slack message processing error: ${err.message}`);
    });

    return; // Already responded
  }

  // ── Mode 2: Events API (app_mention or message.im) ──
  if (body.event) {
    const event = body.event;
    message = (event.text || "").replace(/<@[A-Z0-9]+>/g, "").trim(); // Remove @mentions
    author = event.user || "slack-user";

    if (!message) {
      return res.json({ ok: true }); // Acknowledge but ignore empty messages
    }

    // Parse priority prefix
    const priorityMatch = message.match(/^\[(critical|high|normal|low)\]\s*/i);
    if (priorityMatch) {
      priority = priorityMatch[1].toLowerCase();
      message = message.substring(priorityMatch[0].length);
    }

    // Acknowledge immediately
    res.json({ ok: true });

    // Process async via unified message router
    handleMessage({ message, source: "slack", priority, author }).then((result) => {
      addLog("system", `Slack event message processed (${result.type}): ${result.success ? "success" : "failed"}`);
    }).catch((err) => {
      addLog("system", `Slack event message error: ${err.message}`);
    });

    return;
  }

  // ── Mode 3: Simple JSON POST (generic webhook from Slack workflow / Zapier / etc.) ──
  if (body.message) {
    message = body.message;
    author = body.author || body.user || "slack-webhook";
    priority = body.priority || "normal";

    try {
      const result = await handleMessage({ message, source: "slack", priority, author });
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
    return;
  }

  res.status(400).json({ error: "Unrecognized Slack payload format" });
});

/** GET /api/interrupt/config — Show current interrupt/Slack configuration (no secrets) */
app.get("/api/interrupt/config", (_req, res) => {
  res.json({
    slackConfigured: !!(SLACK_SIGNING_SECRET || SLACK_WEBHOOK_TOKEN),
    slackSigningSecret: SLACK_SIGNING_SECRET ? "***configured***" : null,
    slackWebhookToken: SLACK_WEBHOOK_TOKEN ? "***configured***" : null,
    webhookUrl: `/api/interrupt/slack`,
    dashboardUrl: `/api/interrupt`,
    interruptsUrl: `/api/interrupts`,
    instructions: {
      slashCommand: "Create a Slack Slash Command pointing to POST /api/interrupt/slack",
      eventsApi: "Configure Slack Events API to send app_mention events to POST /api/interrupt/slack",
      simpleWebhook: "POST JSON { message, author, priority } to /api/interrupt/slack",
      dashboard: "POST JSON { message, priority, author, autoResume } to /api/interrupt",
      env: "Set SLACK_SIGNING_SECRET and/or SLACK_WEBHOOK_TOKEN for request verification",
    },
  });
});

// ─── Start Server ───────────────────────────────────────────────────────────

// H9: Check for incomplete archive operations from a previous server crash.
// This must run before the server starts listening to ensure state is consistent.
recoverIncompleteArchive();

// Clean up stale cron state from a previous server crash
cleanupStaleCronState("Server restarted — previous run interrupted");

server.listen(PORT, () => {
  console.log(`\n  🤖 AGENT-TEAMS Dashboard Server`);
  console.log(`  ────────────────────────────────`);
  console.log(`  Auth:      ${DASHBOARD_TOKEN ? "ENABLED (token required)" : "DISABLED (open access)"}`);
  console.log(`  API:       http://localhost:${PORT}/api/dashboard`);
  console.log(`  WebSocket: ws://localhost:${PORT}/ws`);
  console.log(`  Message:   http://localhost:${PORT}/api/message`);
  console.log(`  Interrupt: http://localhost:${PORT}/api/interrupt`);
  console.log(`  Slack:     http://localhost:${PORT}/api/interrupt/slack`);
  if (process.env.NODE_ENV !== "production") {
    console.log(`  Frontend:  http://localhost:5173 (Vite dev server)`);
  } else {
    console.log(`  Dashboard: http://localhost:${PORT}`);
  }
  console.log(`  Project:   ${PROJECT_ROOT}`);
  console.log(`  Watching:  ${watchPaths.join(", ")}\n`);
});
