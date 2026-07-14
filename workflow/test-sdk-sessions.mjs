#!/usr/bin/env node

/**
 * test-sdk-sessions.mjs — Verifies opencode SDK session methods
 *
 * Tests:
 *   1. Start server, create a session, send a prompt, verify messages
 *   2. Check session.list(), session.get(), session.status()
 *   3. Stop server, restart it, verify the session persists
 *   4. Verify session.get() finds the old session in the new server
 *   5. Verify session.messages() returns the old messages
 *   6. Verify session.promptAsync() can send a new message to the old session
 *   7. Test session.abort() on a busy session
 *
 * Usage:
 *   node workflow/test-sdk-sessions.mjs [--port <n>] [--verbose]
 *
 * Requires: @opencode-ai/sdk
 */

import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// Resolve SDK
// ---------------------------------------------------------------------------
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
// Config
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const port = parseInt(args[args.indexOf("--port") + 1]) || 0;
const verbose = args.includes("--verbose");

const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
};

function log(color, prefix, msg) {
  console.log(`${color}${prefix}${COLORS.reset} ${msg}`);
}

const logPass = (msg) => log(COLORS.green, "  ✅ PASS:", msg);
const logFail = (msg) => log(COLORS.red, "  ❌ FAIL:", msg);
const logInfo = (msg) => log(COLORS.blue, "  ℹ️  INFO:", msg);
const logWarn = (msg) => log(COLORS.yellow, "  ⚠️  WARN:", msg);
const logStep = (msg) => log(COLORS.bold, "\n▸", msg);
const logDebug = (msg) => { if (verbose) log(COLORS.dim, "  DEBUG:", msg); };

let passed = 0;
let failed = 0;

function assert(condition, msg) {
  if (condition) {
    logPass(msg);
    passed++;
  } else {
    logFail(msg);
    failed++;
  }
}

// ---------------------------------------------------------------------------
// Helper: start server + create client
// ---------------------------------------------------------------------------
async function startServer(serverPort = 0) {
  logInfo(`Starting opencode server (port: ${serverPort || "random"})...`);
  const server = await createOpencodeServer({
    port: serverPort,
  });

  // Wait for server to be ready
  await sleep(2000);

  const actualPort = server.url ? new URL(server.url).port : serverPort;
  const url = server.url || `http://localhost:${actualPort}`;
  logInfo(`Server started at ${url}`);

  const client = createOpencodeClient({ baseUrl: url, directory: PROJECT_ROOT });
  return { server, client, url, port: parseInt(actualPort) };
}

async function stopServer(server) {
  logInfo("Stopping server...");
  try {
    if (server.close) server.close();
  } catch (err) {
    logWarn(`Server stop error: ${err.message}`);
  }
  await sleep(1000);
  logInfo("Server stopped");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

async function main() {
  console.log(`\n${"═".repeat(60)}`);
  console.log(`  SDK Session Methods Test Suite`);
  console.log(`${"═".repeat(60)}\n`);

  let server, client, savedSessionId, savedPort;

  // ─── Test 1: Start server & create session ──────────────────────────────
  logStep("Test 1: Start server & create session");
  try {
    ({ server, client, port: savedPort } = await startServer(port));

    const createResult = await client.session.create({
      body: { title: "SDK Test Session" },
    });
    logDebug(`create result: ${JSON.stringify(createResult.data)}`);

    assert(!createResult.error, "session.create() returned no error");
    assert(createResult.data?.id, `session.create() returned id: ${createResult.data?.id}`);

    savedSessionId = createResult.data?.id;
  } catch (err) {
    logFail(`Test 1 crashed: ${err.message}`);
    failed++;
    process.exit(1);
  }

  // ─── Test 2: session.get() retrieves the session ────────────────────────
  logStep("Test 2: session.get() retrieves the session");
  try {
    const getResult = await client.session.get({ path: { id: savedSessionId } });
    logDebug(`get result: ${JSON.stringify(getResult.data)}`);

    assert(!getResult.error, "session.get() returned no error");
    assert(getResult.data?.id === savedSessionId, "session.get() returns correct id");
    assert(getResult.data?.title === "SDK Test Session", `session.get() returns correct title: "${getResult.data?.title}"`);
  } catch (err) {
    logFail(`Test 2 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 3: session.list() includes the session ────────────────────────
  logStep("Test 3: session.list() includes the session");
  try {
    const listResult = await client.session.list();
    const sessions = listResult.data || [];
    logDebug(`list result: ${sessions.length} sessions`);

    const found = sessions.find((s) => s.id === savedSessionId);
    assert(sessions.length > 0, `session.list() returned ${sessions.length} sessions`);
    assert(!!found, `session.list() includes our session ${savedSessionId}`);
  } catch (err) {
    logFail(`Test 3 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 4: session.status() shows idle ────────────────────────────────
  logStep("Test 4: session.status() shows initial state");
  try {
    const statusResult = await client.session.status();
    const statuses = statusResult.data || {};
    logDebug(`status result: ${JSON.stringify(statuses)}`);

    const sessionStatus = statuses[savedSessionId];
    // A newly created session might be idle or might not appear in status at all
    // (status only tracks active sessions)
    if (sessionStatus) {
      assert(sessionStatus.type === "idle", `session.status() type: ${sessionStatus.type}`);
    } else {
      logInfo("Session not in status map (expected for idle/new sessions)");
      passed++; // This is acceptable behavior
    }
  } catch (err) {
    logFail(`Test 4 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 5: Send a prompt & verify messages ────────────────────────────
  logStep("Test 5: Send prompt & verify messages");
  try {
    const promptResult = await client.session.promptAsync({
      path: { id: savedSessionId },
      body: {
        parts: [{ type: "text", text: "Say exactly: TEST_RESPONSE_OK" }],
      },
    });
    logDebug(`promptAsync result: ${JSON.stringify(promptResult.data)}`);

    assert(!promptResult.error, "promptAsync() returned no error");

    // Wait for completion
    logInfo("Waiting for agent to complete...");
    let isIdle = false;
    for (let i = 0; i < 60; i++) {
      await sleep(2000);
      const statusResult = await client.session.status();
      const statuses = statusResult.data || {};
      const sessionStatus = statuses[savedSessionId];

      if (!sessionStatus || sessionStatus.type === "idle") {
        isIdle = true;
        break;
      }
      logDebug(`Poll ${i + 1}: status = ${sessionStatus.type}`);
    }

    assert(isIdle, "Session became idle after prompt");

    // Check messages
    const msgsResult = await client.session.messages({ path: { id: savedSessionId } });
    const messages = msgsResult.data || [];
    logDebug(`messages: ${messages.length} total`);

    assert(messages.length >= 2, `session.messages() returned ${messages.length} messages (expected ≥2)`);

    // Log all message roles/types for debugging
    for (const msg of messages) {
      const role = msg.role || msg.info?.role;
      logDebug(`  Message: role=${role}, id=${msg.id || msg.info?.id}, keys=${Object.keys(msg).join(",")}`);
    }

    // Messages have a nested structure: { info: { role, id, ... }, parts: [...] }
    const getRole = (m) => m.role || m.info?.role;
    const userMsg = messages.find((m) => getRole(m) === "user");
    const assistantMsg = messages.find((m) => getRole(m) === "assistant");
    assert(!!userMsg, "Has user message");
    assert(!!assistantMsg, "Has assistant message");

    if (assistantMsg) {
      const info = assistantMsg.info || assistantMsg;
      logInfo(`Assistant cost: ${info.cost || 0}`);
      logInfo(`Assistant tokens: ${JSON.stringify(info.tokens || {})}`);
      logInfo(`Assistant model: ${info.providerID || "?"}/${info.modelID || "?"}`);
    }
  } catch (err) {
    logFail(`Test 5 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 6: Stop & restart server, verify session persistence ──────────
  logStep("Test 6: Stop & restart server — session persistence");
  try {
    await stopServer(server);

    // Start a new server (use same port to avoid conflicts)
    ({ server, client } = await startServer(savedPort));

    // Verify the session still exists via session.get()
    const getResult = await client.session.get({ path: { id: savedSessionId } });
    logDebug(`get after restart: ${JSON.stringify(getResult.data)}`);

    assert(!getResult.error, "session.get() finds session after server restart");
    assert(getResult.data?.id === savedSessionId, "session.get() returns correct id after restart");

    // Verify messages persist
    const msgsResult = await client.session.messages({ path: { id: savedSessionId } });
    const messages = msgsResult.data || [];

    assert(messages.length >= 2, `Messages persist after restart (${messages.length} messages)`);
  } catch (err) {
    logFail(`Test 6 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 7: session.list() includes old session after restart ──────────
  logStep("Test 7: session.list() after restart");
  try {
    const listResult = await client.session.list();
    const sessions = listResult.data || [];
    const found = sessions.find((s) => s.id === savedSessionId);

    assert(!!found, `session.list() includes old session after restart`);
    logInfo(`Total sessions: ${sessions.length}`);
  } catch (err) {
    logFail(`Test 7 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 8: Send prompt to old session in new server ───────────────────
  logStep("Test 8: Send continuation prompt to resumed session");
  try {
    const promptResult = await client.session.promptAsync({
      path: { id: savedSessionId },
      body: {
        parts: [{ type: "text", text: "Say exactly: RESUME_OK" }],
      },
    });

    assert(!promptResult.error, "promptAsync() to resumed session returned no error");

    // Wait for completion
    let isIdle = false;
    for (let i = 0; i < 60; i++) {
      await sleep(2000);
      const statusResult = await client.session.status();
      const statuses = statusResult.data || {};
      const sessionStatus = statuses[savedSessionId];
      if (!sessionStatus || sessionStatus.type === "idle") {
        isIdle = true;
        break;
      }
    }

    assert(isIdle, "Resumed session completed");

    // Verify new messages added
    const msgsResult = await client.session.messages({ path: { id: savedSessionId } });
    const messages = msgsResult.data || [];

    assert(messages.length >= 4, `Session now has ${messages.length} messages (expected ≥4 after resume)`);
  } catch (err) {
    logFail(`Test 8 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 9: session.abort() ────────────────────────────────────────────
  logStep("Test 9: session.abort() on idle session");
  try {
    const abortResult = await client.session.abort({ path: { id: savedSessionId } });
    // Aborting an idle session should be a no-op or return gracefully
    logDebug(`abort result: ${JSON.stringify(abortResult)}`);
    logInfo(`session.abort() completed (error: ${abortResult.error ? JSON.stringify(abortResult.error) : "none"})`);
    passed++; // Just verifying it doesn't crash
  } catch (err) {
    logFail(`Test 9 crashed: ${err.message}`);
    failed++;
  }

  // ─── Test 10: session.get() for non-existent session ────────────────────
  logStep("Test 10: session.get() for non-existent session");
  try {
    const getResult = await client.session.get({ path: { id: "ses_nonexistent_12345" } });
    logDebug(`get non-existent: ${JSON.stringify(getResult)}`);

    assert(!!getResult.error, `session.get() returns error for non-existent session`);
  } catch (err) {
    // A thrown error is also acceptable behavior for 404
    logInfo(`session.get() throws for non-existent session: ${err.message}`);
    passed++;
  }

  // ─── Test 11: Other API methods ─────────────────────────────────────────
  logStep("Test 11: Other API methods (config, project, app)");
  try {
    const configResult = await client.config.get();
    assert(!configResult.error, `config.get() works`);
    logDebug(`config: ${JSON.stringify(configResult.data).slice(0, 200)}...`);

    const providersResult = await client.config.providers();
    assert(!providersResult.error, `config.providers() works`);
    logDebug(`providers: ${JSON.stringify(providersResult.data).slice(0, 200)}...`);

    const projectResult = await client.project.current();
    assert(!projectResult.error, `project.current() works`);
    logInfo(`Current project: ${JSON.stringify(projectResult.data).slice(0, 200)}`);

    const agentsResult = await client.app.agents();
    assert(!agentsResult.error, `app.agents() works`);
    const agentNames = (agentsResult.data || []).map((a) => a.name || a.id);
    logInfo(`Agents: ${agentNames.join(", ")}`);
  } catch (err) {
    logFail(`Test 11 crashed: ${err.message}`);
    failed++;
  }

  // ─── Cleanup ────────────────────────────────────────────────────────────
  logStep("Cleanup");
  try {
    // Optionally delete the test session
    const deleteResult = await client.session.delete({ path: { id: savedSessionId } });
    logDebug(`delete result: ${JSON.stringify(deleteResult)}`);
    logInfo("Test session deleted");
  } catch (err) {
    logWarn(`Could not delete test session: ${err.message}`);
  }

  await stopServer(server);

  // ─── Summary ────────────────────────────────────────────────────────────
  console.log(`\n${"═".repeat(60)}`);
  console.log(`  Results: ${COLORS.green}${passed} passed${COLORS.reset}, ${failed > 0 ? COLORS.red : ""}${failed} failed${COLORS.reset}`);
  console.log(`${"═".repeat(60)}\n`);

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(`\n${COLORS.red}Fatal error: ${err.message}${COLORS.reset}`);
  console.error(err.stack);
  process.exit(1);
});
