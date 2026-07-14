/**
 * tests/cron-pipeline.test.mjs
 *
 * Unit tests for cron-pipeline.mjs key functions.
 * Since cron-pipeline.mjs is a monolithic script with top-level side effects
 * (SDK import, CLI parsing, process.exit calls), we extract and test the
 * pure logic functions by re-implementing them here from the source.
 *
 * Run: node tests/cron-pipeline.test.mjs
 */

import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..");
const TMP = resolve(__dirname, ".tmp_test");

// ─────────────────────────────────────────────────────────────────────────────
// Helper: create/cleanup tmp directory
// ─────────────────────────────────────────────────────────────────────────────
function setup() {
  if (existsSync(TMP)) rmSync(TMP, { recursive: true });
  mkdirSync(TMP, { recursive: true });
}
function teardown() {
  if (existsSync(TMP)) rmSync(TMP, { recursive: true });
}

// ─────────────────────────────────────────────────────────────────────────────
// Re-implement pure functions from cron-pipeline.mjs for unit testing
// (These mirror the source — after bugfixes are applied)
// ─────────────────────────────────────────────────────────────────────────────

let _secretsCache = null;
function loadSecrets(projectRoot) {
  if (_secretsCache) return _secretsCache;
  const envPath = resolve(projectRoot, "runtime", ".project_env");
  try {
    _secretsCache = JSON.parse(readFileSync(envPath, "utf-8")); // FIXED: was fs.readFileSync
  } catch {
    _secretsCache = {};
  }
  return _secretsCache;
}

function resetSecretsCache() { _secretsCache = null; }

function readStepOutputField(stepId, field, ctx) {
  const artifactPath = ctx.outputs?.[stepId]?.artifact;
  if (!artifactPath) return undefined;
  try {
    const data = JSON.parse(readFileSync(artifactPath, "utf-8")); // FIXED: was fs.readFileSync
    const parts = field.split(".");
    let val = data;
    for (const p of parts) {
      if (val == null || typeof val !== "object") return undefined;
      val = val[p];
    }
    return val != null ? String(val) : undefined;
  } catch {
    return undefined;
  }
}

function expand(template, ctx) {
  if (typeof template !== "string") return template;
  return template.replace(/\{\{([^}]+)\}\}/g, (match, key) => {
    const parts = key.trim().split(".");
    if (parts[0] === "run") return ctx.run?.[parts[1]] ?? match;
    if (parts[0] === "env") return process.env[parts[1]] ?? match;
    if (parts[0] === "output" && parts.length >= 3) {
      const stepId = parts[1];
      const field  = parts.slice(2).join(".");
      return ctx.outputs?.[stepId]?.[field] ?? match;
    }
    if (parts[0] === "secrets") {
      const secrets = loadSecrets(ctx.projectRoot || ".");
      return secrets[parts[1]] ?? process.env[parts[1]] ?? match;
    }
    if (parts[0] === "steps" && parts.length >= 4 && parts[2] === "outputs") {
      const stepId = parts[1];
      const field  = parts.slice(3).join(".");
      const val = readStepOutputField(stepId, field, ctx);
      return val ?? match;
    }
    return match;
  });
}

function parseInterval(str) {
  const m = String(str).match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i);
  if (!m) throw new Error(`Invalid interval format: "${str}". Use e.g. "24h", "30m", "90s".`);
  const n = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  const factors = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
  return Math.round(n * factors[unit]);
}

function validateOutputs(step, ctx) {
  for (const out of step.outputs || []) {
    if (!out.artifact || out.artifact === "N/A") continue;
    const artifact = expand(out.artifact, ctx);
    const absPath = resolve(PROJECT_ROOT, artifact);
    if (!existsSync(absPath)) {
      return { valid: false, error: `Output missing: ${artifact}` };
    }
    const validation = out.validation || "";
    if (validation === "file_exists") continue;
    if (validation === "json_valid") {
      try { JSON.parse(readFileSync(absPath, "utf-8")); } catch (err) {
        return { valid: false, error: `${artifact} is not valid JSON: ${err.message}` };
      }
      continue;
    }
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
  }
  return { valid: true };
}

const TIER_MODELS_CRON = {
  premium_thinking:   ["opencode-go/glm-5.1",          "github-copilot/claude-opus-4.6",  "openrouter:anthropic/claude-sonnet-4"],
  reasoning:          ["opencode-go/mimo-v2-pro",        "github-copilot/claude-sonnet-4",  "openrouter:openai/o4-mini"],
  standard:           ["opencode-go/kimi-k2.5",          "github-copilot/gpt-4.1",          "openrouter:openai/gpt-4.1-mini"],
  budget:             ["opencode-go/minimax-m2.7",        "github-copilot/gpt-4.1-mini",     "openrouter:openai/gpt-4.1-nano"],
  specialized_coding: ["opencode-go/kimi-k2.5",          "github-copilot/claude-sonnet-4",  "openrouter:qwen/qwen3-coder"],
  specialized_image:  ["opencode-go/gpt-image-1",        "github-copilot/gpt-4.1",          "openrouter:openai/gpt-image-1"],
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

function modelForAgent(agentName) {
  const tier = AGENT_TIERS_CRON[agentName] || "standard";
  const candidates = TIER_MODELS_CRON[tier] || TIER_MODELS_CRON.standard;
  return parseModelStr(candidates[0]);
}

// ═══════════════════════════════════════════════════════════════════════════════
// TEST SUITE
// ═══════════════════════════════════════════════════════════════════════════════

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}`);
    console.error(`     ${err.message}`);
  }
}

console.log("\n🧪 cron-pipeline.mjs — Unit Tests\n");

// ── expand() ────────────────────────────────────────────────────────────────

console.log("── expand() ──");

test("expand: run.date", () => {
  const ctx = { run: { date: "2026-04-16", id: "abc-123" } };
  assert.equal(expand("Today is {{run.date}}", ctx), "Today is 2026-04-16");
});

test("expand: run.id", () => {
  const ctx = { run: { date: "2026-04-16", id: "abc-123" } };
  assert.equal(expand("Run {{run.id}}", ctx), "Run abc-123");
});

test("expand: unknown run field returns raw", () => {
  const ctx = { run: { date: "2026-04-16" } };
  assert.equal(expand("{{run.missing}}", ctx), "{{run.missing}}");
});

test("expand: env variable", () => {
  process.env.__TEST_CRON_VAR = "hello_world";
  const ctx = {};
  assert.equal(expand("Val: {{env.__TEST_CRON_VAR}}", ctx), "Val: hello_world");
  delete process.env.__TEST_CRON_VAR;
});

test("expand: output.stepId.artifact", () => {
  const ctx = { outputs: { step1: { artifact: "/tmp/out.json" } } };
  assert.equal(expand("File: {{output.step1.artifact}}", ctx), "File: /tmp/out.json");
});

test("expand: secrets loads from .project_env", () => {
  resetSecretsCache();
  const ctx = { projectRoot: PROJECT_ROOT };
  // This uses the real runtime/.project_env — test that it doesn't crash
  const result = expand("Token: {{secrets.BUFFER_ACCESS_TOKEN}}", ctx);
  // If the secret exists it gets substituted, otherwise stays raw
  assert.ok(typeof result === "string");
  resetSecretsCache();
});

test("expand: steps.STEP_ID.outputs.FIELD from JSON artifact", () => {
  setup();
  const artifactPath = resolve(TMP, "step_out.json");
  writeFileSync(artifactPath, JSON.stringify({ title: "My Blog Post", meta: { tags: ["a","b"] } }));
  const ctx = { outputs: { gen_post: { artifact: artifactPath } } };
  assert.equal(expand("Title: {{steps.gen_post.outputs.title}}", ctx), "Title: My Blog Post");
  teardown();
});

test("expand: steps nested field access", () => {
  setup();
  const artifactPath = resolve(TMP, "nested.json");
  writeFileSync(artifactPath, JSON.stringify({ meta: { tags: "travel,food" } }));
  const ctx = { outputs: { s1: { artifact: artifactPath } } };
  assert.equal(expand("{{steps.s1.outputs.meta.tags}}", ctx), "travel,food");
  teardown();
});

test("expand: non-string input returns as-is", () => {
  assert.equal(expand(42, {}), 42);
  assert.equal(expand(null, {}), null);
  assert.equal(expand(undefined, {}), undefined);
});

test("expand: multiple placeholders in one string", () => {
  const ctx = { run: { date: "2026-04-16", id: "run-1" } };
  assert.equal(expand("{{run.date}} — {{run.id}}", ctx), "2026-04-16 — run-1");
});

// ── parseInterval() ────────────────────────────────────────────────────────

console.log("\n── parseInterval() ──");

test("parseInterval: hours", () => {
  assert.equal(parseInterval("24h"), 86400000);
});

test("parseInterval: minutes", () => {
  assert.equal(parseInterval("30m"), 1800000);
});

test("parseInterval: seconds", () => {
  assert.equal(parseInterval("90s"), 90000);
});

test("parseInterval: milliseconds", () => {
  assert.equal(parseInterval("500ms"), 500);
});

test("parseInterval: days", () => {
  assert.equal(parseInterval("2d"), 172800000);
});

test("parseInterval: fractional", () => {
  assert.equal(parseInterval("1.5h"), 5400000);
});

test("parseInterval: invalid throws", () => {
  assert.throws(() => parseInterval("abc"), /Invalid interval format/);
  assert.throws(() => parseInterval("10x"), /Invalid interval format/);
});

// ── modelForAgent() ────────────────────────────────────────────────────────

console.log("\n── modelForAgent() ──");

test("modelForAgent: developer gets specialized_coding tier", () => {
  const m = modelForAgent("developer");
  assert.ok(m.modelID, "should have a modelID");
});

test("modelForAgent: image-creator gets specialized_image tier", () => {
  const tier = AGENT_TIERS_CRON["image-creator"];
  assert.equal(tier, "specialized_image", "image-creator should map to specialized_image");
  const models = TIER_MODELS_CRON[tier];
  assert.ok(models, "specialized_image tier should exist in TIER_MODELS_CRON");
  assert.ok(models[0].includes("image"), "model should be image-capable");
});

test("modelForAgent: project-coordinator gets budget tier", () => {
  const tier = AGENT_TIERS_CRON["project-coordinator"];
  assert.equal(tier, "budget", "project-coordinator should map to budget tier");
});

test("modelForAgent: unknown agent defaults to standard", () => {
  const m = modelForAgent("nonexistent-agent");
  assert.ok(m.modelID, "should fallback to standard tier model");
});

// ── parseModelStr() ─────────────────────────────────────────────────────────

console.log("\n── parseModelStr() ──");

test("parseModelStr: openrouter prefix", () => {
  const r = parseModelStr("openrouter:anthropic/claude-sonnet-4");
  assert.equal(r.providerID, "openrouter");
  assert.equal(r.modelID, "anthropic/claude-sonnet-4");
});

test("parseModelStr: provider/model", () => {
  const r = parseModelStr("github-copilot/gpt-4.1");
  assert.equal(r.providerID, "github-copilot");
  assert.equal(r.modelID, "gpt-4.1");
});

test("parseModelStr: null input", () => {
  const r = parseModelStr(null);
  assert.equal(r.providerID, null);
  assert.equal(r.modelID, null);
});

// ── validateOutputs() ───────────────────────────────────────────────────────

console.log("\n── validateOutputs() ──");

test("validateOutputs: no outputs = valid", () => {
  const r = validateOutputs({}, {});
  assert.equal(r.valid, true);
});

test("validateOutputs: N/A artifact skipped", () => {
  const step = { outputs: [{ artifact: "N/A" }] };
  const r = validateOutputs(step, {});
  assert.equal(r.valid, true);
});

test("validateOutputs: missing file = invalid", () => {
  const step = { outputs: [{ artifact: "tests/.tmp_test/nonexistent.json", validation: "file_exists" }] };
  const r = validateOutputs(step, {});
  assert.equal(r.valid, false);
  assert.ok(r.error.includes("Output missing"));
});

test("validateOutputs: json_valid on valid JSON", () => {
  setup();
  const p = resolve(TMP, "valid.json");
  writeFileSync(p, '{"ok": true}');
  const relPath = "tests/.tmp_test/valid.json";
  const step = { outputs: [{ artifact: relPath, validation: "json_valid" }] };
  const r = validateOutputs(step, {});
  assert.equal(r.valid, true);
  teardown();
});

test("validateOutputs: json_valid on invalid JSON", () => {
  setup();
  const p = resolve(TMP, "bad.json");
  writeFileSync(p, 'not json');
  const relPath = "tests/.tmp_test/bad.json";
  const step = { outputs: [{ artifact: relPath, validation: "json_valid" }] };
  const r = validateOutputs(step, {});
  assert.equal(r.valid, false);
  assert.ok(r.error.includes("not valid JSON"));
  teardown();
});

test("validateOutputs: json_has_keys passes", () => {
  setup();
  const p = resolve(TMP, "keys.json");
  writeFileSync(p, '{"title":"a","body":"b"}');
  const step = { outputs: [{ artifact: "tests/.tmp_test/keys.json", validation: "json_has_keys:title,body" }] };
  const r = validateOutputs(step, {});
  assert.equal(r.valid, true);
  teardown();
});

test("validateOutputs: json_has_keys fails on missing key", () => {
  setup();
  const p = resolve(TMP, "keys2.json");
  writeFileSync(p, '{"title":"a"}');
  const step = { outputs: [{ artifact: "tests/.tmp_test/keys2.json", validation: "json_has_keys:title,body" }] };
  const r = validateOutputs(step, {});
  assert.equal(r.valid, false);
  assert.ok(r.error.includes("missing required keys"));
  teardown();
});

// ── loadSecrets() ────────────────────────────────────────────────────────────

console.log("\n── loadSecrets() ──");

test("loadSecrets: loads valid .project_env", () => {
  setup();
  resetSecretsCache();
  const runtimeDir = resolve(TMP, "runtime");
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(resolve(runtimeDir, ".project_env"), '{"API_KEY":"test123","OTHER":"val"}');
  const secrets = loadSecrets(TMP);
  assert.equal(secrets.API_KEY, "test123");
  assert.equal(secrets.OTHER, "val");
  resetSecretsCache();
  teardown();
});

test("loadSecrets: missing file returns empty object", () => {
  setup();
  resetSecretsCache();
  const secrets = loadSecrets(resolve(TMP, "nonexistent"));
  assert.deepEqual(secrets, {});
  resetSecretsCache();
  teardown();
});

test("loadSecrets: caches result", () => {
  setup();
  resetSecretsCache();
  const runtimeDir = resolve(TMP, "runtime");
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(resolve(runtimeDir, ".project_env"), '{"K":"V1"}');
  const s1 = loadSecrets(TMP);
  assert.equal(s1.K, "V1");
  // Overwrite file — should still return cached
  writeFileSync(resolve(runtimeDir, ".project_env"), '{"K":"V2"}');
  const s2 = loadSecrets(TMP);
  assert.equal(s2.K, "V1"); // cached
  resetSecretsCache();
  teardown();
});

// ── readStepOutputField() ──────────────────────────────────────────────────

console.log("\n── readStepOutputField() ──");

test("readStepOutputField: reads simple field", () => {
  setup();
  const p = resolve(TMP, "out.json");
  writeFileSync(p, '{"title":"Hello World"}');
  const ctx = { outputs: { myStep: { artifact: p } } };
  assert.equal(readStepOutputField("myStep", "title", ctx), "Hello World");
  teardown();
});

test("readStepOutputField: reads nested field", () => {
  setup();
  const p = resolve(TMP, "out2.json");
  writeFileSync(p, '{"meta":{"author":"Alice"}}');
  const ctx = { outputs: { myStep: { artifact: p } } };
  assert.equal(readStepOutputField("myStep", "meta.author", ctx), "Alice");
  teardown();
});

test("readStepOutputField: missing step returns undefined", () => {
  const ctx = { outputs: {} };
  assert.equal(readStepOutputField("missing", "field", ctx), undefined);
});

test("readStepOutputField: missing field returns undefined", () => {
  setup();
  const p = resolve(TMP, "out3.json");
  writeFileSync(p, '{"title":"Test"}');
  const ctx = { outputs: { s: { artifact: p } } };
  assert.equal(readStepOutputField("s", "nonexistent", ctx), undefined);
  teardown();
});

// ── SUMMARY ─────────────────────────────────────────────────────────────────

// ── cleanArtifacts / archivePreviousRun isolation ──────────────────────────

console.log("\n── artifact cleanup ──");

test("cleanArtifacts: removes non-system files from cron dir", () => {
  setup();
  const cronDir = resolve(TMP, "cron");
  mkdirSync(cronDir, { recursive: true });
  // Create system files and artifact files
  writeFileSync(resolve(cronDir, "STATE.json"), "{}");
  writeFileSync(resolve(cronDir, "HISTORY.json"), "{}");
  writeFileSync(resolve(cronDir, "stock_analysis.json"), "{}");
  writeFileSync(resolve(cronDir, "best_performers_raw.json"), "{}");

  const SYSTEM = new Set(["STATE.json", "HISTORY.json", "PAUSE.json"]);
  // Simulate cleanArtifacts logic
  const files = readdirSync(cronDir).filter((f) => {
    if (SYSTEM.has(f)) return false;
    if (f === "runs") return false;
    return statSync(resolve(cronDir, f)).isFile();
  });
  for (const f of files) unlinkSync(resolve(cronDir, f));

  const remaining = readdirSync(cronDir);
  assert.ok(remaining.includes("STATE.json"), "STATE.json should remain");
  assert.ok(remaining.includes("HISTORY.json"), "HISTORY.json should remain");
  assert.ok(!remaining.includes("stock_analysis.json"), "artifacts should be removed");
  assert.ok(!remaining.includes("best_performers_raw.json"), "stale artifacts should be removed");
  teardown();
});

// ── step summary in context ────────────────────────────────────────────────

console.log("\n── step summary context ──");

test("previous step summaries are available for prompt building", () => {
  const runState = {
    steps: [
      { id: "step1", name: "Scrape Data", status: "completed", summary: "Scraped 50 stocks from TradingView." },
      { id: "step2", name: "Analyze", status: "completed", summary: null },
      { id: "step3", name: "Report", status: "pending", summary: null },
    ],
  };
  const prevStepsContext = runState.steps
    .filter((s) => s.status === "completed" && s.summary)
    .map((s) => `### ${s.name} (${s.id})\n${s.summary}`)
    .join("\n\n");
  assert.ok(prevStepsContext.includes("Scrape Data"), "should include completed step with summary");
  assert.ok(!prevStepsContext.includes("Analyze"), "should exclude steps without summary");
  assert.ok(!prevStepsContext.includes("Report"), "should exclude pending steps");
});

test("empty summaries produce no context section", () => {
  const runState = {
    steps: [
      { id: "step1", name: "Step 1", status: "completed", summary: null },
    ],
  };
  const prevStepsContext = runState.steps
    .filter((s) => s.status === "completed" && s.summary)
    .map((s) => `### ${s.name} (${s.id})\n${s.summary}`)
    .join("\n\n");
  assert.equal(prevStepsContext, "", "no summaries should produce empty string");
});

// ── SUMMARY ─────────────────────────────────────────────────────────────────

console.log(`\n${"═".repeat(50)}`);
console.log(`  Results: ${passed} passed, ${failed} failed`);
console.log(`${"═".repeat(50)}\n`);

process.exit(failed > 0 ? 1 : 0);
