#!/usr/bin/env node

/**
 * init-project.mjs — Project initialization wizard
 *
 * Asks the user to choose a project mode, then either:
 *   A. "orchestrated" — the default AI-planned pipeline (run-pipeline.mjs)
 *      Copies input template files and prints next steps.
 *
 *   B. "cron"         — a pre-defined repeating pipeline (cron-pipeline.mjs)
 *      Asks for a pipeline description (plain English), invokes an AI agent
 *      to generate a complete PIPELINE_DEF.yml, validates it, and saves it to
 *      cron/PIPELINE_DEF.yml.  The user can then edit it before first run.
 *
 * Usage:
 *   node workflow/init-project.mjs
 *   node workflow/init-project.mjs --mode cron         # skip mode question
 *   node workflow/init-project.mjs --mode orchestrated # skip mode question
 *   node workflow/init-project.mjs --no-ai             # skip AI step gen, copy template only
 *   node workflow/init-project.mjs --def <path>        # custom output path for PIPELINE_DEF.yml
 */

import {
  existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync,
  readdirSync, renameSync,
} from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import yaml from "js-yaml";

const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// SDK
// ---------------------------------------------------------------------------
const SDK_PATHS = [
  resolve(process.env.HOME, ".opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
  resolve(process.env.HOME, ".config/opencode/node_modules/@opencode-ai/sdk/dist/index.js"),
];
const sdkPath = SDK_PATHS.find((p) => existsSync(p));
// SDK is optional here — only needed if --no-ai is not set and mode is cron
const sdk = sdkPath ? await import(sdkPath) : null;

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
function getArg(name, def) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1) return def;
  if (typeof def === "boolean") return true;
  return args[idx + 1] ?? def;
}

const CLI = {
  mode:  getArg("mode",   null),   // "orchestrated" | "cron"
  noAi:  getArg("no-ai",  false),  // skip AI step generation
  def:   getArg("def",    "cron/PIPELINE_DEF.yml"),
  port:  parseInt(getArg("port", "0"), 10),
  model: getArg("model",  null),
};

// ---------------------------------------------------------------------------
// Colors & logging
// ---------------------------------------------------------------------------
const C = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m",
  red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m",
  blue: "\x1b[34m", cyan: "\x1b[36m",
};
const col = (code, str) => `${code}${str}${C.reset}`;

function log(msg)       { console.log(msg); }
function logOk(msg)     { console.log(`${col(C.green,  "✔")} ${msg}`); }
function logInfo(msg)   { console.log(`${col(C.cyan,   "ℹ")} ${msg}`); }
function logWarn(msg)   { console.warn(`${col(C.yellow,"⚠")} ${msg}`); }
function logError(msg)  { console.error(`${col(C.red,  "✖")} ${msg}`); }

// ---------------------------------------------------------------------------
// Interactive prompt helpers
// ---------------------------------------------------------------------------
let rl;
function getRL() {
  if (!rl) rl = createInterface({ input: process.stdin, output: process.stdout });
  return rl;
}
function closeRL() { try { rl?.close(); } catch { /* ignore */ } }

function ask(question) {
  return new Promise((resolve) => {
    getRL().question(`${col(C.cyan, "?")} ${question} `, (ans) => resolve(ans.trim()));
  });
}

async function choose(question, options) {
  while (true) {
    const labels = options.map((o, i) => `  ${col(C.bold, i + 1 + ".")} ${o.label}`).join("\n");
    log(`\n${col(C.cyan, "?")} ${question}\n${labels}`);
    const raw = await ask("Enter number:");
    const idx = parseInt(raw, 10) - 1;
    if (idx >= 0 && idx < options.length) return options[idx].value;
    logWarn(`Please enter a number between 1 and ${options.length}`);
  }
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------
function writeAtomic(filePath, content) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = filePath + ".tmp";
  writeFileSync(tmp, content, "utf-8");
  renameSync(tmp, filePath);
}

function copyTemplate(src, dst) {
  if (!existsSync(dst)) {
    const dir = dirname(dst);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    copyFileSync(src, dst);
    logOk(`Created ${dst}`);
  } else {
    logInfo(`Skipping ${dst} — already exists`);
  }
}

// ---------------------------------------------------------------------------
// Auth detection (for model selection)
// ---------------------------------------------------------------------------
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

function getBestModel() {
  if (CLI.model) return CLI.model;
  const auth = detectAuth();
  const MODELS = {
    "opencode-go":    "opencode-go/glm-5.1",
    "github-copilot": "github-copilot/claude-opus-4.6",
    "openrouter":     "openrouter:anthropic/claude-sonnet-4",
  };
  for (const [key, model] of Object.entries(MODELS)) {
    const e = auth[key];
    if (!e) continue;
    const cred = e.key || e.access || "";
    if (cred.length > 10) return model;
  }
  return null;
}

function parseModelStr(s) {
  if (!s) return { providerID: null, modelID: null };
  if (s.startsWith("openrouter:")) return { providerID: "openrouter", modelID: s.slice(11) };
  const i = s.indexOf("/");
  if (i === -1) return { providerID: null, modelID: s };
  return { providerID: s.slice(0, i), modelID: s.slice(i + 1) };
}

// ---------------------------------------------------------------------------
// AI-assisted pipeline definition generation
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT_FOR_PIPELINE_GEN = `\
You are a pipeline architect. The user will describe a repeating automated pipeline in plain English.
Your job is to generate a complete, valid PIPELINE_DEF.yml for the cron-pipeline.mjs runner.

RULES:
1. Output ONLY the raw YAML. No markdown fences, no explanation, no preamble.
2. Every step must have: id (snake_case), name, type ("agent"), description.
3. Agent steps must have an "agent" field with one of:
   general, content-writer, developer, seo-specialist, data-analyst, social-media-manager,
   devops-engineer, qa-engineer, product-manager, ui-ux-designer, video-creator, image-creator.
4. Steps are executed in order. Use "depends_on" for explicit ordering guarantees.
5. Outputs should write to runtime/cron/ or deliverables/ subdirectories.
6. Available template variables:
   - {{run.id}}, {{run.index}}, {{run.date}} — current run info
   - {{env.VAR_NAME}} — process environment variables
   - {{secrets.VAR_NAME}} — project secrets from runtime/.project_env (JSON key-value file)
   - {{output.STEP_ID.artifact}} — file path of a prior step's output artifact
   - {{steps.STEP_ID.outputs.FIELD}} — read a specific JSON field from a prior step's output artifact
7. Use {{secrets.VAR_NAME}} for API keys/tokens (NOT {{env.*}}). These are loaded from runtime/.project_env.
8. Schedule: default to type: interval, interval: 24h unless user specifies otherwise.
9. Include paused: false.
10. Keep descriptions clear and specific — they are sent directly to AI agents as tasks.
11. CRITICAL: Do NOT use type: "api" for steps. The template engine cannot iterate over dynamic data
   (e.g. submitting multiple orders from a signals file), and ${VAR} syntax is NOT supported for
   credentials — only {{env.*}} and {{secrets.*}} work. Instead, use type: "agent" with agent: "developer"
   and instruct the agent to make API calls via curl, reading credentials from the .env file.
   This gives the agent full flexibility to read inputs, iterate, handle errors, and compose requests.
12. Each agent step description should clearly specify:
    - What input files to read (from prior step outputs)
    - What API calls to make (URL, method, headers — with credential source, e.g. "read from .env")
    - What output file to write and its expected JSON structure
    - Error handling expectations (retry, skip, etc.)

OUTPUT FORMAT (raw YAML, no markdown fences):
name: "..."
description: "..."
mode: cron
schedule:
  type: interval
  interval: 24h
  timezone: UTC
  max_runs: 0
paused: false
steps:
  - id: ...
    ...
`;

async function generatePipelineDef(description) {
  if (!sdk) {
    logWarn("opencode SDK not found — cannot generate pipeline def with AI.");
    return null;
  }

  const model = getBestModel();
  if (!model) {
    logWarn("No authenticated provider found — cannot generate pipeline def with AI.");
    return null;
  }

  logInfo(`Generating pipeline definition using AI (${model})...`);

  let server, client;
  try {
    server = await sdk.createOpencodeServer({
      port: CLI.port,
      timeout: 30000,
      config: { permission: "allow" },
    });
    client = sdk.createOpencodeClient({ baseUrl: server.url, directory: PROJECT_ROOT });
  } catch (err) {
    logError(`Could not start opencode server: ${err.message}`);
    return null;
  }

  try {
    const createResult = await client.session.create({ body: { title: "Pipeline definition generation" } });
    if (createResult.error) throw new Error(`Session create: ${JSON.stringify(createResult.error)}`);
    const sessionId = createResult.data.id;

    const { providerID, modelID } = parseModelStr(model);
    const promptBody = {
      parts: [{ type: "text", text: `${SYSTEM_PROMPT_FOR_PIPELINE_GEN}\n\nUser description:\n${description}` }],
      agent: "agent-creator",
    };
    if (providerID && modelID) promptBody.model = { providerID, modelID };

    const promptResult = await client.session.promptAsync({ path: { id: sessionId }, body: promptBody });
    if (promptResult.error) throw new Error(`Prompt: ${JSON.stringify(promptResult.error)}`);

    // Poll for completion (up to 3 min)
    let elapsed = 0;
    while (elapsed < 180000) {
      await sleep(3000);
      elapsed += 3000;
      const statusResult = await client.session.status();
      const st = (statusResult.data || {})[sessionId];
      if (st?.type === "idle") break;
      if (elapsed % 15000 === 0) logInfo(`  Still generating... (${elapsed / 1000}s)`);
    }

    // Fetch the last assistant message text
    const msgsResult = await client.session.messages({ path: { id: sessionId } });
    const messages   = msgsResult.data || [];
    const getInfo    = (m) => m.info || m;
    const lastAsst   = messages.filter((m) => getInfo(m).role === "assistant").pop();
    if (!lastAsst) throw new Error("No assistant message received");

    // Extract text from parts
    const parts  = lastAsst.parts || [];
    const text   = parts.filter((p) => p.type === "text").map((p) => p.text).join("").trim();

    // Strip any accidental markdown fences the model may have added
    const cleaned = text.replace(/^```ya?ml\s*/i, "").replace(/```\s*$/, "").trim();

    return cleaned;
  } finally {
    try { server.close(); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Validate the generated YAML against pipeline def rules
// ---------------------------------------------------------------------------
function validateDef(rawYaml) {
  let def;
  try { def = yaml.load(rawYaml); }
  catch (err) { return { valid: false, errors: [`YAML parse error: ${err.message}`] }; }

  const warnings = [];
  const errors = [];
  if (!def || typeof def !== "object") return { valid: false, errors: ["Parsed YAML is not an object"], warnings };
  if (!def.name)   errors.push("Missing: name");
  if (!def.steps || !Array.isArray(def.steps) || def.steps.length === 0)
    errors.push("Missing: steps");

  const stepIds = new Set();
  for (const [i, s] of (def.steps || []).entries()) {
    if (!s.id)   errors.push(`steps[${i}]: missing id`);
    if (!s.name) errors.push(`steps[${i}]: missing name`);
    if (!["agent", "api"].includes(s.type)) errors.push(`steps[${i}]: invalid type`);
    if (s.type === "agent" && !s.agent) errors.push(`steps[${i}]: missing agent`);
    if (s.type === "api"   && !s.url)   errors.push(`steps[${i}]: missing url`);
    if (s.type === "api")              warnings.push(`steps[${i}]: type "api" cannot iterate dynamic data or use ${...} for credentials — consider type "agent" with agent: "developer" for API calls`);
    if (s.id) {
      if (stepIds.has(s.id)) errors.push(`steps[${i}]: duplicate id "${s.id}"`);
      stepIds.add(s.id);
    }
  }

  return { valid: errors.length === 0, errors, warnings, def };
}

// ---------------------------------------------------------------------------
// Orchestrated mode setup
// ---------------------------------------------------------------------------
function setupOrchestratedMode() {
  log(`\n${col(C.cyan + C.bold, "Setting up orchestrated mode")}`);
  logInfo("This mode uses AI agents to plan and execute your project from scratch.");
  logInfo("The pipeline is: Requirements → Planning → Audit → Execution\n");

  const inputDir    = resolve(PROJECT_ROOT, "input");
  const templateDir = resolve(PROJECT_ROOT, "templates/input");

  if (!existsSync(inputDir)) mkdirSync(inputDir, { recursive: true });
  if (!existsSync(templateDir)) {
    logWarn(`templates/input/ not found — skipping template copy`);
    return;
  }

  for (const file of readdirSync(templateDir)) {
    copyTemplate(resolve(templateDir, file), resolve(inputDir, file));
  }

  // Write PROJECT_MODE.json
  writeAtomic(
    resolve(PROJECT_ROOT, "runtime/PROJECT_MODE.json"),
    JSON.stringify({ mode: "orchestrated", initialized_at: new Date().toISOString() }, null, 2) + "\n"
  );

  log(`\n${col(C.green + C.bold, "Done! Next steps:")}`);
  log(`  1. Edit ${col(C.bold, "input/GOAL.md")} — describe your project goal`);
  log(`  2. Edit ${col(C.bold, "input/RESOURCES.md")} — list available tools and APIs`);
  log(`  3. (Optional) Edit ${col(C.bold, "input/CONSTRAINTS.md")} and ${col(C.bold, "input/REFERENCES.md")}`);
  log(`  4. Run the pipeline:\n`);
  log(`     ${col(C.bold, "node workflow/run-pipeline.mjs")}\n`);
}

// ---------------------------------------------------------------------------
// Cron mode setup
// ---------------------------------------------------------------------------
async function setupCronMode() {
  log(`\n${col(C.cyan + C.bold, "Setting up cron mode")}`);
  logInfo("This mode runs a fixed, repeating pipeline on a schedule.");
  logInfo("You define the steps; the runner executes them forever.\n");

  const defPath = resolve(PROJECT_ROOT, CLI.def);
  const cronDir = dirname(defPath);
  if (!existsSync(cronDir)) mkdirSync(cronDir, { recursive: true });

  let rawYaml = null;

  if (CLI.noAi) {
    // Copy the template directly
    const templatePath = resolve(PROJECT_ROOT, "templates/cron/PIPELINE_DEF.yml");
    if (existsSync(templatePath)) {
      rawYaml = readFileSync(templatePath, "utf-8");
      logInfo("Copied pipeline definition template (--no-ai)");
    } else {
      logError("Template not found: templates/cron/PIPELINE_DEF.yml");
      process.exit(1);
    }
  } else {
    // Ask the user for a description
    log(`${col(C.bold, "Describe your pipeline in plain English.")}`);
    log(`${col(C.dim, "Example: \"Every day at 9am, generate 10 blog ideas, write the posts, and publish them via POST /api/create-blog\"")}\n`);

    const description = await ask("Pipeline description:");

    if (!description.trim()) {
      logWarn("No description entered — copying template instead");
      const templatePath = resolve(PROJECT_ROOT, "templates/cron/PIPELINE_DEF.yml");
      rawYaml = readFileSync(templatePath, "utf-8");
    } else {
      // Optional: ask for schedule
      log("\nSchedule configuration:");
      const scheduleType = await choose("Schedule type:", [
        { label: "Interval (e.g. every 24 hours, every 30 minutes)", value: "interval" },
        { label: "Cron expression (e.g. every day at 9am)", value: "cron" },
      ]);

      let scheduleConfig = "";
      if (scheduleType === "interval") {
        const interval = await ask("Interval (e.g. 24h, 30m, 7d):");
        scheduleConfig = `  interval: ${interval || "24h"}`;
      } else {
        log(`${col(C.dim, "Examples: \"0 9 * * *\" (daily 9am)  \"0 */6 * * *\" (every 6h)  \"0 9 * * 1\" (Mondays)")}`);
        const cronExpr = await ask("Cron expression:");
        scheduleConfig = `  cron: "${cronExpr || "0 9 * * *"}"`;
        const tz = await ask("Timezone (default: UTC):");
        scheduleConfig += `\n  timezone: ${tz || "UTC"}`;
      }

      // Enrich description with schedule info so the AI produces correct YAML
      const enrichedDescription = `${description}\n\nSchedule: ${scheduleType}\n${scheduleConfig}`;

      // Try to generate with AI
      if (sdk) {
        rawYaml = await generatePipelineDef(enrichedDescription);
      }

      if (!rawYaml) {
        logWarn("AI generation failed or unavailable — using template");
        const templatePath = resolve(PROJECT_ROOT, "templates/cron/PIPELINE_DEF.yml");
        rawYaml = readFileSync(templatePath, "utf-8");
      }
    }
  }

  // Validate
  const validation = validateDef(rawYaml);
  if (!validation.valid) {
    logError("Generated pipeline definition has validation errors:");
    validation.errors.forEach((e) => logError(`  • ${e}`));
    logWarn("Saving anyway so you can fix it manually.");
  }
  if (validation.warnings && validation.warnings.length > 0) {
    logWarn("Pipeline definition warnings:");
    validation.warnings.forEach((w) => logWarn(`  • ${w}`));
  }

  // Save
  if (existsSync(defPath)) {
    const backup = defPath + ".bak";
    renameSync(defPath, backup);
    logInfo(`Backed up existing definition to ${basename(backup)}`);
  }

  writeAtomic(defPath, rawYaml);

  // Write PROJECT_MODE.json
  writeAtomic(
    resolve(PROJECT_ROOT, "runtime/PROJECT_MODE.json"),
    JSON.stringify({
      mode: "cron",
      def: CLI.def,
      initialized_at: new Date().toISOString(),
    }, null, 2) + "\n"
  );

  logOk(`Pipeline definition saved to: ${defPath}`);

  if (validation.valid) {
    const def = validation.def;
    log(`\n${col(C.green + C.bold, "Pipeline generated successfully!")}`);
    log(`  Name  : ${def.name}`);
    log(`  Steps : ${def.steps?.length || 0}`);
    log(`  Schedule: ${def.schedule?.type === "cron" ? def.schedule?.cron : def.schedule?.interval || "—"}`);
    log(`\n${col(C.bold, "Steps:")}`);
    for (const [i, s] of (def.steps || []).entries()) {
      log(`  ${i + 1}. ${col(C.bold, s.name)} [${s.type}${s.type === "agent" ? `:${s.agent}` : ""}]`);
    }
  }

  log(`\n${col(C.green + C.bold, "Next steps:")}`);
  log(`  1. Review and edit: ${col(C.bold, defPath)}`);
  log(`  2. Set any required environment variables in ${col(C.bold, "runtime/.project_env")}`);
  log(`  3. Run the pipeline:\n`);
  log(`     ${col(C.bold, `node workflow/cron-pipeline.mjs`)}`);
  log(`     ${col(C.dim, "# Or: run once immediately:")}`);
  log(`     ${col(C.bold, `node workflow/cron-pipeline.mjs --run-once`)}\n`);
  log(`  ${col(C.dim, "Useful commands:")}`);
  log(`     ${col(C.dim, `node workflow/cron-pipeline.mjs --status`)}`);
  log(`     ${col(C.dim, `node workflow/cron-pipeline.mjs --pause`)}`);
  log(`     ${col(C.dim, `node workflow/cron-pipeline.mjs --resume`)}\n`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  log(`\n${col(C.cyan + C.bold, "╔══════════════════════════════════════════════╗")}`);
  log(`${col(C.cyan + C.bold, "║   Project Initialization Wizard               ║")}`);
  log(`${col(C.cyan + C.bold, "╚══════════════════════════════════════════════╝")}\n`);

  // Check for existing mode
  const modePath = resolve(PROJECT_ROOT, "runtime/PROJECT_MODE.json");
  if (existsSync(modePath)) {
    try {
      const existing = JSON.parse(readFileSync(modePath, "utf-8"));
      logWarn(`Project already initialized as "${existing.mode}" mode (${existing.initialized_at?.substring(0, 10) || "?"})`);
      const proceed = await ask("Re-initialize? [y/N]");
      if (!proceed.toLowerCase().startsWith("y")) {
        logInfo("Aborted.");
        closeRL();
        process.exit(0);
      }
    } catch { /* ignore */ }
  }

  // Choose mode
  let mode = CLI.mode;
  if (!mode) {
    mode = await choose("Choose project mode:", [
      {
        label: `${col(C.bold, "Orchestrated")} — AI agents plan and execute your project from scratch`,
        value: "orchestrated",
      },
      {
        label: `${col(C.bold, "Cron")} — You define a fixed pipeline of steps; it runs on a schedule`,
        value: "cron",
      },
    ]);
  }

  closeRL();

  if (mode === "orchestrated") {
    setupOrchestratedMode();
  } else if (mode === "cron") {
    await setupCronMode();
  } else {
    logError(`Unknown mode: "${mode}". Use "orchestrated" or "cron".`);
    process.exit(1);
  }

  process.exit(0);
}

main().catch((err) => {
  logError(`Fatal: ${err.message}`);
  console.error(err.stack);
  closeRL();
  process.exit(1);
});
