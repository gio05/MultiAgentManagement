# Workflow Guide

> **Purpose**: Step-by-step instructions for running the agent pipeline.
> This is a human reference document — not consumed by agents.

---

## Prerequisites

1. **Opencode installed and configured** — `opencode` CLI is available
2. **Input files filled** — At minimum `input/GOAL.md` and `input/RESOURCES.md`
3. **Credentials configured** — Copy `.env.template` to `.env` and fill in required values

---

## Quick Start

```bash
# 1. Fill in your project inputs
#    Edit: input/GOAL.md (required)
#    Edit: input/RESOURCES.md (required)
#    Edit: input/CONSTRAINTS.md (optional)
#    Edit: input/REFERENCES.md (optional)

# 2. Set up credentials
cp .env.template .env
# Edit .env with your API keys

# 3. Run the pipeline — choose one:

# Option A: Automated (recommended)
node workflow/run-pipeline.mjs

# Option B: Manual (run each stage individually — see stages below)
```

---

## Automated Pipeline (Recommended)

The `workflow/run-pipeline.mjs` script runs the full pipeline end-to-end using the `@opencode-ai/sdk`. It starts a headless opencode server, executes each stage sequentially via `promptAsync` + SSE event monitoring, validates outputs between stages, and reports costs.

**v5 Architecture**: The script is the **sole authority** for lifecycle control. In Stage 4 (Execution), it parses `pipeline/PLAN.md` directly, builds the dependency graph, and dispatches individual tasks to their assigned execution agents — replacing the previous approach of delegating the entire execution loop to the workflow-orchestrator agent.

The script includes:
- **Intelligent control loop** — classifies why agents stopped and decides next action
- **Permission allowlisting** — evaluates permissions against a category-based policy (not blanket allow)
- **Audit logging** — records every permission request and task execution to `runtime/AUDIT_LOG.json`
- **Structured blocker protocol** — tracks blockers in machine-readable `runtime/BLOCKERS.json`
- **Unified pause/resume** — single `runtime/PAUSE_STATE.json` mechanism for all pause reasons
- **Run history** — saves run outcomes to `runtime/RUN_HISTORY.json` for cross-run learning

```bash
# Full pipeline (stages 1-4: requirements → plan → audit/refine → execute)
node workflow/run-pipeline.mjs

# Preview without executing
node workflow/run-pipeline.mjs --dry-run

# Only planning + audit (skip requirements and execution)
node workflow/run-pipeline.mjs --from 2 --to 3

# Extra audit thoroughness (3 cycles instead of default 2)
node workflow/run-pipeline.mjs --audit-cycles 3

# Include supervision + meta-learning (stages 1-6)
node workflow/run-pipeline.mjs --to 6

# Verbose mode (see agent streaming output and tool calls)
node workflow/run-pipeline.mjs --verbose

# Machine-readable output (for CI/CD or programmatic use)
node workflow/run-pipeline.mjs --json

# Custom timeout (default is 10 minutes per agent)
node workflow/run-pipeline.mjs --timeout 900000

# Override model for all agents
node workflow/run-pipeline.mjs --model anthropic/claude-sonnet-4

# Skip specific stages (comma-separated)
node workflow/run-pipeline.mjs --skip 5,6         # skip supervision + meta-learning
node workflow/run-pipeline.mjs --skip 1 --from 2   # skip requirements, start at planning

# Control plan refinement
node workflow/run-pipeline.mjs --no-refine          # audit-only, never refine
node workflow/run-pipeline.mjs --refine             # always refine, even if audit passes

# Error handling
node workflow/run-pipeline.mjs --max-retries 2      # retry failed stages up to 2 times
```

### What the script does

1. **Starts a headless opencode server** with category-based permission allowlisting (read-only ops auto-approved, writes/bash logged to audit trail)
2. **For each stage (1-3)**: creates a session, sends the prompt via `promptAsync`, monitors SSE events for progress/permissions/completion
3. **Between stages**: validates that expected output files exist and are non-empty
4. **For the audit loop**: runs audit + refine for N cycles (default 2), skips refinement if no Critical/Major issues found
5. **Stage 4 (Execution)**: parses `pipeline/PLAN.md`, builds dependency graph, validates no cycles, then dispatches tasks one-by-one to their assigned agent
6. **Permission handling**: evaluates each permission request against `PERMISSION_POLICY` allowlist, logs all requests to `runtime/AUDIT_LOG.json`
7. **Blocker management**: tracks blockers in `runtime/BLOCKERS.json`, pauses via `runtime/PAUSE_STATE.json`
8. **Control loop**: after each agent stops, classifies the stop reason and decides the next action
9. **Run history**: saves run summary to `runtime/RUN_HISTORY.json` for cross-run pattern analysis
10. **At the end**: prints a cost summary and exits with the appropriate code

### Control loop — stop reason classification

When an agent finishes (or stops), the runner inspects `runtime/STATE.md`, `runtime/PROGRESS.md`, and the agent's result to classify **why** it stopped:

| Stop Reason | Detection | Pipeline Decision |
|-------------|-----------|-------------------|
| `completed` | Agent finished successfully, no blockers | **Continue** to next stage |
| `human_required` | `runtime/STATE.md` contains `HUMAN REQUIRED` markers or `system_health: BLOCKED` with human escalations | **Pause** pipeline — exit code 2 |
| `blocked` | `runtime/STATE.md` shows `system_health: BLOCKED` with non-human blockers (tools, credentials, dependencies) | **Pause** pipeline — exit code 2 |
| `scheduled` | `runtime/STATE.md` contains scheduled/deferred task markers with future dates | **Pause** pipeline — exit code 3 |
| `partial_progress` | `runtime/PROGRESS.md` shows 0% < completion < 100% with executable tasks remaining | **Re-invoke** same agent to continue |
| `error` | Agent returned an error or exception | **Retry** (up to `--max-retries`), then fail |
| `timeout` | Agent exceeded `--timeout` | **Retry** (up to `--max-retries`), then fail |
| `phase_gate_halt` | Phase gate in `runtime/STATE.md` returned HALT | **Pause** pipeline — exit code 2 |

**Partial progress re-invocation**: When `partial_progress` is detected, the runner re-invokes the same agent with a continuation prompt: _"Continue executing the plan... Resume from where you left off — do NOT re-execute completed tasks."_ This lets the agent pick up where it stopped without duplicating work.

**Graceful shutdown**: If the runner receives SIGINT (Ctrl+C) or SIGTERM, it saves the current state as `interrupted` before exiting. Re-running the script will resume from the interrupted step.

### How agent communication works

The script communicates with agents through the opencode SDK's HTTP API:

| Mechanism | Purpose |
|-----------|---------|
| `session.create()` | Creates an isolated session for each pipeline stage or task |
| `session.promptAsync()` | Sends a prompt to the agent without blocking |
| `event.subscribe()` | SSE stream for real-time progress, permissions, completion detection |
| `session.abort()` | Cancels an agent that exceeds the timeout |
| `session.messages()` | Fetches final message data (cost, tokens) after completion |
| Permission policy check | Evaluates each `permission.asked` event against `PERMISSION_POLICY` allowlist |
| Audit logging | Records every permission request + task execution to `runtime/AUDIT_LOG.json` |

### Exit codes

| Code | Meaning |
|------|---------|
| 0 | All stages completed successfully |
| 1 | A stage failed (error, unrecoverable) |
| 2 | Pipeline paused — human input required or blocked (re-run after resolving) |
| 3 | Pipeline paused — tasks scheduled for later (re-run after scheduled time) |

### Controlling plan refinement

By default, the audit loop runs audit + refine in cycles, and refinement is **automatically skipped** if the audit finds no Critical or Major issues. You can override this:

| Flag | Behavior |
|------|----------|
| _(default)_ | Auto-detect: refine if Critical/Major issues found, skip otherwise |
| `--no-refine` | Never run the plan-refiner. Audit report is generated but no fixes applied. Useful for review-only runs. |
| `--refine` | Always run the plan-refiner after every audit, even if no issues are found. Useful for thoroughness. |
| `--skip 3.5` | Skip refinement (stage 3.5) but still run audits (stage 3) |

> **Note**: `--no-refine` and `--refine` are mutually exclusive. Using both will produce an error and exit immediately.

### Skipping stages

Use `--skip` to skip stages you don't need:

| Command | Effect |
|---------|--------|
| `--skip 1` | Skip requirements gathering (assumes `pipeline/REQUIREMENTS.md` already exists) |
| `--skip 5,6` | Skip supervision and meta-learning |
| `--skip 3` | Skip both audit and refinement entirely |
| `--skip 3.5` | Skip refinement only (audit still runs) |

Skipped stages are recorded in the state file as `skipped` with the reason.

---

## Pipeline Stages

### Stage 1: Requirements Gathering

Transforms your `input/` files into a structured `pipeline/REQUIREMENTS.md`.

```bash
opencode run "Start gathering the requirements" --agent "requirements-completer"
```

**Reads**: `input/GOAL.md`, `input/RESOURCES.md`, `input/CONSTRAINTS.md`, `input/REFERENCES.md`
**Writes**: `pipeline/REQUIREMENTS.md`

**When done**: Review `pipeline/REQUIREMENTS.md` — check that your goals are accurately captured.

---

### Stage 2: Planning

Creates the execution plan, discovers the environment, and defines the deliverables structure.

```bash
opencode run "Create the plan" --agent "granular-project-planner"
```

**Reads**: `pipeline/REQUIREMENTS.md`, `.env`
**Writes**: `pipeline/PLAN.md`, `pipeline/CONTEXT.md`, `pipeline/TOOLBOX.md`, `deliverables/_index.md`

**When done**: Review `pipeline/PLAN.md` — check phases, tasks, and timeline make sense.

---

### Stage 3: Audit & Refinement (repeat 1-3 times)

Adversarially audits the plan, then fixes all issues found.

```bash
# Audit
opencode run "Audit the plan" --agent "planner-audit-reviewer"

# Fix
opencode run "Fix the plan" --agent "plan-refiner"
```

**Audit reads**: `pipeline/PLAN.md`, `pipeline/REQUIREMENTS.md`, `pipeline/CONTEXT.md`, `pipeline/TOOLBOX.md`, `deliverables/_index.md`
**Audit writes**: `pipeline/PLAN_AUDIT.md`

**Refiner reads**: All of the above + `pipeline/PLAN_AUDIT.md`
**Refiner writes**: Updated `pipeline/PLAN.md`, `pipeline/CONTEXT.md`, `deliverables/_index.md`

**When done**: Review `pipeline/PLAN_AUDIT.md` — if Critical/Major issues remain, run another audit cycle.

---

### Stage 4: Execution (Task-by-Task Dispatch)

The pipeline runner dispatches tasks individually to their assigned execution agents, rather than delegating to a single long-lived orchestrator session.

**How it works**:
1. Parses `pipeline/PLAN.md` to extract all tasks with their 17-field metadata
2. Validates the dependency graph (detects circular dependencies)
3. Pre-flags `human_required` tasks as blockers in `runtime/BLOCKERS.json`
4. Loops: selects highest-priority executable task → runs pre-flight checks → dispatches to assigned agent → verifies outputs → updates PLAN.md status → repeats
5. Handles failures according to each task's `failure_action` field
6. Pauses if consecutive failures exceed threshold or all remaining tasks are blocked

The workflow-orchestrator is only invoked on-demand for:
- **State reconciliation** — when runtime files become inconsistent with PLAN.md
- **Fallback execution** — when the JS dispatcher cannot handle a complex task

Runtime file initialization (TODO.md, PROGRESS.md, STATE.md, LEARNING.md) is handled directly by the JS pipeline runner from templates — no agent invocation needed.

**Reads**: `pipeline/PLAN.md`, `pipeline/TOOLBOX.md`, `deliverables/_index.md`
**Writes**: `runtime/TODO.md`, `runtime/PROGRESS.md`, `runtime/STATE.md`, `runtime/LEARNING.md`, `runtime/BLOCKERS.json`, `runtime/AUDIT_LOG.json`, `deliverables/`

**During execution**: The runner pauses and creates blockers for `human_required` tasks. Check `runtime/BLOCKERS.json` and `runtime/PAUSE_STATE.json` for details.

---

### Stage 5: Supervision (optional — for long-running projects)

Monitors execution health and triggers re-planning if needed.

```bash
opencode run "Supervise the project" --agent "project-supervisor"
```

---

### Stage 6: Meta-Learning (optional — for system improvement)

Analyzes execution patterns and proposes system-level improvements.

```bash
opencode run "Analyze system performance" --agent "meta-learning-strategist"
```

---

## Pipeline Flow Diagram (v5 Architecture)

```
┌─────────────────────────────────────────────────────────────────┐
│                        HUMAN INPUT                               │
│  input/GOAL.md + input/RESOURCES.md [+ CONSTRAINTS + REFERENCES] │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
              ┌────────────────────────┐
              │ requirements-completer  │
              │ → pipeline/REQUIREMENTS │
              └────────────┬───────────┘
                           │
                           ▼
              ┌────────────────────────┐
              │ granular-project-       │
              │ planner                 │
              │ → pipeline/PLAN         │
              │ → pipeline/CONTEXT      │
              │ → pipeline/TOOLBOX      │
              │ → deliverables/_index   │
              └────────────┬───────────┘
                           │
                    ┌──────┴──────┐
                    │  AUDIT LOOP  │ (repeat 1-3x)
                    │  ┌────────┐  │
                    │  │ audit  │  │
                    │  │   ↓    │  │
                    │  │ refine │  │
                    │  └────────┘  │
                    └──────┬──────┘
                           │
                           ▼
              ┌────────────────────────┐
              │ PLAN APPROVAL GATE     │
              │ (optional human review)│
              └────────────┬───────────┘
                           │
                           ▼
   ┌───────────────────────────────────────────────────┐
   │            PIPELINE RUNNER (JS)                    │
   │  ┌─────────────────────────────────────────────┐  │
   │  │  Parse PLAN.md → Dependency Graph → Dispatch │  │
   │  │                                              │  │
   │  │  ┌──────────┐  ┌──────────┐  ┌──────────┐  │  │
   │  │  │developer │  │content-  │  │seo-      │  │  │
   │  │  │          │  │writer    │  │specialist│  │  │
   │  │  └──────────┘  └──────────┘  └──────────┘  │  │
   │  │  ┌──────────┐  ┌──────────┐  ┌──────────┐  │  │
   │  │  │ui-ux-    │  │data-     │  │devops-   │  │  │
   │  │  │designer  │  │analyst   │  │engineer  │  │  │
   │  │  └──────────┘  └──────────┘  └──────────┘  │  │
   │  │          ... (any execution agent) ...      │  │
   │  └─────────────────────────────────────────────┘  │
   │                                                    │
   │  → runtime/BLOCKERS.json  → runtime/AUDIT_LOG.json│
   │  → runtime/PAUSE_STATE.json                        │
   └───────────────────────┬───────────────────────────┘
                           │
                    ┌──────┴──────┐
                    │ supervisor   │ (monitors)
                    │ meta-learner │ (improves)
                    │ meta-eval    │ (evaluates)
                    └─────────────┘
```

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| Agent says "No user input found" | Ensure `input/GOAL.md` exists and is not empty |
| Agent says "REQUIREMENTS.md invalid" | Run requirements-completer first |
| Agent says "TOOLBOX.md missing" | Run planner first — it generates TOOLBOX.md |
| Plan has too many Critical issues | Run another audit + refine cycle |
| Orchestrator blocks on credentials | Fill in the relevant `.env` variable |
| Agent references wrong file paths | Check that all agents use `input/`, `pipeline/`, `runtime/` paths |
| Pipeline exits with code 2 | Human input required — check `runtime/BLOCKERS.json` and `runtime/PAUSE_STATE.json` for details |
| Pipeline exits with code 3 | Tasks scheduled for later — check `--status` for the resume-after time, then re-run |
| Pipeline keeps retrying a stage | Increase `--max-retries` or check the agent's error in `--status` output |
| State file version mismatch | The script version changed — use `--fresh` to start over |
| Want to re-run audit without refining | Use `--no-refine` to run audit-only |
| Want to skip requirements (already exist) | Use `--skip 1` to skip stage 1 |
| Task keeps failing in Stage 4 | Check `runtime/AUDIT_LOG.json` for permission denials, `runtime/BLOCKERS.json` for blocker details |
| Need to resolve a blocker | Edit `runtime/BLOCKERS.json` — set `resolved: true` on the blocker, then re-run |

---

## File Ownership Rules

| Directory | Who writes | Human editable? |
|-----------|-----------|-----------------|
| `input/` | Human ONLY | ✅ Yes — this is YOUR space |
| `templates/` | System (meta-evaluator / maintainer) | ⚠️ Do not edit unless changing the system structure |
| `workflow/` | System (pipeline orchestration) | ⚠️ Modify only when changing pipeline logic |
| `scripts/` | System (agent execution tools) | ⚠️ Modify only when changing agent tooling |
| `pipeline/` | Agents only | ⚠️ Review only — don't edit directly |
| `runtime/` | Pipeline runner + agents | ⚠️ `BLOCKERS.json` is human-editable (to resolve blockers) |
| `deliverables/` | Agents only | ⚠️ Review outputs, don't restructure |
| `feedback/` | Meta-evaluator | ❌ No — quality reports |
| `.env` | Human ONLY | ✅ Yes — your credentials |

---

## Cron Mode (Pre-Defined Repeating Pipeline)

> **Cron mode** is an alternative to the default orchestrated mode. Instead of AI agents planning and executing a one-time project, you define a fixed sequence of steps in a YAML file and the runner executes them on a repeating schedule — every N hours, or on a cron expression (e.g. every day at 9am).

### When to use cron mode

| Use case | Recommended mode |
|----------|-----------------|
| Build a novel project from scratch (app, report, campaign) | **Orchestrated** (default) |
| Repeat the same pipeline daily/weekly (content generation, data pulls, publishing) | **Cron** |

---

### Quick Start — Cron Mode

```bash
# 1. Initialize the project in cron mode
node workflow/init-project.mjs
#    Select "Cron" when prompted, describe your pipeline in plain English.
#    The wizard generates cron/PIPELINE_DEF.yml (optionally using AI).

# 2. Review and edit the generated definition
#    Edit: cron/PIPELINE_DEF.yml

# 3. Set any required environment variables
cp .env.template .env
# Edit .env with your API keys / secrets used in pipeline steps

# 4. Run the pipeline
node workflow/cron-pipeline.mjs           # Start scheduler (runs forever on schedule)
node workflow/cron-pipeline.mjs --run-once  # Execute one run immediately, then exit
```

---

### `workflow/init-project.mjs` — Initialization Wizard

Guides you through choosing a mode and setting up the project files.

```bash
node workflow/init-project.mjs                    # Interactive wizard
node workflow/init-project.mjs --mode cron        # Skip mode prompt
node workflow/init-project.mjs --mode orchestrated
node workflow/init-project.mjs --no-ai            # Copy template, skip AI generation
node workflow/init-project.mjs --def <path>       # Custom output path for PIPELINE_DEF.yml
```

**What it does in cron mode:**
1. Asks for a plain-English pipeline description
2. Asks for schedule type (interval or cron expression)
3. Calls an AI agent to generate a complete `PIPELINE_DEF.yml`
4. Validates the YAML and saves it to `cron/PIPELINE_DEF.yml`
5. Writes `runtime/PROJECT_MODE.json` to record the mode

---

### `workflow/cron-pipeline.mjs` — Scheduled Pipeline Runner

```bash
# Core usage
node workflow/cron-pipeline.mjs                    # Start scheduler (runs on schedule forever)
node workflow/cron-pipeline.mjs --run-once         # One run now, then exit
node workflow/cron-pipeline.mjs --dry-run          # Print what would run, no execution

# Status and control
node workflow/cron-pipeline.mjs --status           # Print pipeline state and last run info
node workflow/cron-pipeline.mjs --pause            # Pause — no new runs will start
node workflow/cron-pipeline.mjs --resume           # Clear pause flag

# Debugging
node workflow/cron-pipeline.mjs --step <id>        # Run only one specific step
node workflow/cron-pipeline.mjs --from-step <id>   # Resume run from a specific step
node workflow/cron-pipeline.mjs --verbose          # Show agent streaming output
node workflow/cron-pipeline.mjs --json             # Machine-readable output

# Advanced
node workflow/cron-pipeline.mjs --model <provider/model>  # Override model for all agent steps
node workflow/cron-pipeline.mjs --timeout <ms>            # Per-step timeout (default: 600000)
node workflow/cron-pipeline.mjs --max-retries <n>         # Default retries per step (default: 1)
node workflow/cron-pipeline.mjs --def <path>              # Custom pipeline definition path
node workflow/cron-pipeline.mjs --port <n>                # opencode server port (default: random)
```

#### Exit codes

| Code | Meaning |
|------|---------|
| 0 | Run completed successfully (or --status / --pause / --resume) |
| 1 | Run failed (step failed after all retries) |
| 2 | Pipeline is paused |
| 3 | Invalid pipeline definition (YAML errors, missing required fields) |

---

### Pipeline Definition Format (`cron/PIPELINE_DEF.yml`)

```yaml
name: "My Daily Pipeline"
description: "Generates blog posts and publishes them every morning."
mode: cron

schedule:
  type: interval       # "interval" or "cron"
  interval: 24h        # for type:interval — e.g. "24h", "30m", "7d"
  # cron: "0 9 * * *" # for type:cron — standard 5-field expression
  # timezone: UTC      # for type:cron (default: UTC)
  max_runs: 0          # 0 = run forever

paused: false

steps:
  - id: generate_ideas
    name: "Generate Blog Ideas"
    type: agent
    agent: content-writer
    description: |
      Generate 10 unique blog post ideas on AI productivity tools.
      Save as a JSON array to runtime/cron/ideas-{{run.date}}.json.
    outputs:
      - artifact: runtime/cron/ideas-{{run.date}}.json
        format: json
        validation: json_array_min_length:5
    timeout_ms: 300000
    retries: 1
    on_failure: stop    # "stop" | "continue" | "retry"

  - id: write_posts
    name: "Write Blog Posts"
    type: agent
    agent: content-writer
    depends_on: [generate_ideas]
    description: |
      Read the ideas from {{output.generate_ideas.artifact}}.
      Write a full blog post for each idea. Save each post to
      deliverables/posts/{{run.date}}/ as separate markdown files.
    inputs:
      - artifact: "{{output.generate_ideas.artifact}}"
    outputs:
      - artifact: deliverables/posts/{{run.date}}
        format: markdown
        validation: directory_min_files:3
    timeout_ms: 600000
    retries: 1
    on_failure: stop

  - id: publish
    name: "Publish via API"
    type: api
    depends_on: [write_posts]
    method: POST
    url: "{{env.PUBLISH_API_URL}}"
    headers:
      Authorization: "Bearer {{secrets.PUBLISH_API_KEY}}"
      Content-Type: application/json
    body_template: |
      {"run_id": "{{run.id}}", "date": "{{run.date}}", "posts_dir": "{{output.write_posts.artifact}}"}
    timeout_ms: 30000
    on_failure: continue
```

#### Template variables

| Variable | Description |
|----------|-------------|
| `{{run.id}}` | UUID for the current run |
| `{{run.index}}` | Sequential run number (1, 2, 3…) |
| `{{run.date}}` | Run start date — `YYYY-MM-DD` |
| `{{run.time}}` | Run start ISO timestamp |
| `{{env.VAR_NAME}}` | Process environment variable |
| `{{secrets.VAR_NAME}}` | Project secret from `runtime/.project_env` (JSON key-value file) |
| `{{output.STEP_ID.artifact}}` | Output artifact path from a completed upstream step |
| `{{steps.STEP_ID.outputs.FIELD}}` | Read a specific JSON field from a prior step's output artifact |

> **Secrets vs env**: Use `{{secrets.*}}` for API keys and tokens — stored in `runtime/.project_env`.
> Use `{{env.*}}` only for system environment variables. If a secret is not found in `.project_env`,
> the runner falls back to `process.env`.

#### Step types

| Field | `type: agent` | `type: api` |
|-------|--------------|-------------|
| `agent` | Required — agent name (e.g. `content-writer`) | — |
| `url` | — | Required — HTTP endpoint |
| `method` | — | Optional (default: `POST`) |
| `headers` | — | Optional key-value map |
| `body_template` | — | Optional string body |

#### Output validation

| Validator | Description |
|-----------|-------------|
| `file_exists` | File must exist at the artifact path |
| `json_valid` | File must be valid JSON |
| `json_array_min_length:N` | File must be a JSON array with ≥ N items |
| `directory_min_files:N` | Directory must contain ≥ N files |

---

### Pause / Resume

The pipeline can be paused two ways:

1. **Via CLI**: `node workflow/cron-pipeline.mjs --pause` → writes `runtime/cron/PAUSE.json`
2. **Via YAML**: set `paused: true` in `cron/PIPELINE_DEF.yml`

An in-progress run is **never interrupted** — only the next scheduled trigger is blocked.

To resume: `node workflow/cron-pipeline.mjs --resume` (clears `PAUSE.json`)

> **Note**: If `PIPELINE_DEF.yml` still has `paused: true` after `--resume`, edit that field manually.

---

### State Files (Cron Mode)

| File | Purpose |
|------|---------|
| `cron/PIPELINE_DEF.yml` | Pipeline definition — steps, schedule, options |
| `runtime/cron/STATE.json` | State of the current or most recent run |
| `runtime/cron/HISTORY.json` | All run history (last 200 runs) |
| `runtime/cron/PAUSE.json` | Pause flag (created by `--pause`, deleted by `--resume`) |
| `runtime/cron/runs/<N>/` | Archived artifacts from run #N (auto-created by artifact rotation) |
| `runtime/PROJECT_MODE.json` | Mode marker written by `init-project.mjs` |

### Artifact Rotation

When a new cron run starts, the runner automatically archives the previous run's step artifacts from `runtime/cron/` into `runtime/cron/runs/<previous_run_index>/`. System files (`STATE.json`, `HISTORY.json`, `PAUSE.json`) are NOT archived — they remain in place. This ensures:

- Previous run outputs are preserved and inspectable (e.g. for debugging or comparison)
- Current run starts with a clean `runtime/cron/` directory
- The `runs/` subdirectory provides a chronological archive indexed by run number

---

### Mode Safety

- **`run-pipeline.mjs`** checks `runtime/PROJECT_MODE.json` at startup. If the project is in `cron` mode, it exits with an error and points you to `cron-pipeline.mjs`.
- **`cron-pipeline.mjs`** checks `runtime/PROJECT_MODE.json` at startup. If the project is in `orchestrated` mode, it exits with an error and points you to `run-pipeline.mjs`.
- **`cron-pipeline.mjs`** also checks `runtime/cron/PAUSE.json` and `paused: true` in the definition before every trigger.

---

## Templates

The `templates/` directory contains clean, unmodified structural templates for every file the agents produce. Agents copy from here when creating files for the first time, ensuring consistent structure across all pipeline runs.

```
templates/
├── input/                        # Input file templates (copy to input/)
│   ├── GOAL.md
│   ├── RESOURCES.md
│   ├── CONSTRAINTS.md
│   └── REFERENCES.md
├── pipeline/                     # Pipeline artifact templates
│   ├── REQUIREMENTS.md           # Used by requirements-completer
│   ├── PLAN.md                   # Used by granular-project-planner
│   ├── CONTEXT.md                # Used by granular-project-planner
│   ├── TOOLBOX.md                # Used by granular-project-planner
│   ├── PLAN_AUDIT.md             # Used by planner-audit-reviewer
│   └── META_LEARNING.md          # Used by meta-learning-strategist
├── runtime/                      # Runtime state templates
│   ├── TODO.md                   # Initialized by pipeline runner
│   ├── PROGRESS.md               # Initialized by pipeline runner
│   ├── STATE.md                  # Initialized by pipeline runner
│   ├── LEARNING.md               # Initialized by pipeline runner
│   ├── BLOCKERS.json             # Used by pipeline runner (structured blocker protocol)
│   ├── AUDIT_LOG.json            # Used by pipeline runner (permission audit trail)
│   └── RUN_HISTORY.json          # Used by pipeline runner (cross-run learning)
├── cron/                         # Cron mode templates
│   ├── PIPELINE_DEF.yml          # Pipeline definition template (copy to cron/)
│   ├── STATE.json                # Run state template (auto-created by cron runner)
│   ├── HISTORY.json              # Run history template (auto-created by cron runner)
│   └── PAUSE.json                # Pause flag template (auto-created by cron runner)
├── feedback/                     # Evaluation report templates
│   └── EVAL_TEMPLATE.md          # Used by meta-evaluator
├── AGENT_ROSTER.md               # Master list of all agents + model assignments
├── TOOLS_REGISTRY.md             # Master catalog of all MCP/CLI tools
└── deliverables/
    └── _index.md                 # Used by granular-project-planner
```

**For new projects**: Copy `templates/input/` files to `input/` and fill them in:
```bash
cp templates/input/GOAL.md input/GOAL.md
cp templates/input/RESOURCES.md input/RESOURCES.md
cp templates/input/CONSTRAINTS.md input/CONSTRAINTS.md    # optional
cp templates/input/REFERENCES.md input/REFERENCES.md      # optional
```
