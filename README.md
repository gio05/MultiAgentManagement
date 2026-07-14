# MultiAgentManager

**MultiAgentManager** is an AI agent orchestration toolkit for planning, executing, and supervising multi-stage projects with autonomous AI agents. It's built on top of the [OpenCode SDK](https://opencode.ai) and supports two execution modes:

- **Orchestrated mode** — a one-time, AI-planned project run through stages: requirements → plan → audit/refine → execute → supervise → meta-learn.
- **Cron mode** — a repeating, scheduled pipeline (defined in YAML) for recurring workflows such as content generation and publishing.

A companion web dashboard lets you monitor runs, review blockers, and control pipelines in real time, plus a set of Remotion video templates for generating summary/report videos from run data.

## Features

- 🤖 **Multi-stage agent pipeline** with automatic validation between stages
- 🔁 **Cron-based scheduling** for recurring automated workflows
- 🛑 **Structured blocker & pause/resume protocol** for human-in-the-loop control
- 📊 **Audit logging** of every permission request and task execution
- 🧠 **Cross-run learning** via run history analysis
- 🖥️ **Web dashboard** for monitoring and controlling pipelines
- 🎬 **Remotion templates** for generating video summaries/reports

## Project Structure

```
.
├── input/          # Project brief inputs (GOAL.md, RESOURCES.md, CONSTRAINTS.md, REFERENCES.md)
├── pipeline/        # Agent-generated planning artifacts (requirements, plan, audit, context)
├── runtime/         # Execution state (progress, blockers, audit log, run history)
├── cron/            # Scheduled pipeline definition and state (cron mode)
├── deliverables/    # Output artifacts produced by agent runs
├── feedback/        # Evaluation/quality report templates
├── templates/       # Master templates used to bootstrap new projects
├── workflow/        # Core orchestration scripts (run-pipeline.mjs, cron-pipeline.mjs, init-project.mjs)
├── dashboard/        # React + Express web UI for monitoring/controlling pipelines
├── remotion/         # Remotion video compositions for summary/report videos
├── scripts/          # Utility scripts (video creation, AI image generation)
└── tests/            # Test suite
```

## Prerequisites

- Node.js 18+
- [OpenCode CLI](https://opencode.ai) installed and configured
- API keys for whichever integrations you plan to use (see `.env.template`)

## Getting Started

1. **Clone and install dependencies**

   ```bash
   git clone https://github.com/<your-org>/MultiAgentManager.git
   cd MultiAgentManager
   npm install
   ```

2. **Configure credentials**

   ```bash
   cp .env.template .env
   # edit .env with the API keys/services you need
   ```

3. **Describe your project**

   Fill in `input/GOAL.md` and `input/RESOURCES.md` (required). Optionally fill in `input/CONSTRAINTS.md` and `input/REFERENCES.md`.

4. **Run the pipeline**

   ```bash
   # Automated, end-to-end
   node workflow/run-pipeline.mjs

   # Preview without executing
   node workflow/run-pipeline.mjs --dry-run
   ```

   See [`workflow/WORKFLOW.md`](workflow/WORKFLOW.md) for the full CLI reference, stage-by-stage details, and the cron-mode guide.

5. **(Optional) Launch the dashboard**

   ```bash
   npm run dashboard
   ```

   See [`dashboard/README.md`](dashboard/README.md) for details.

## Testing

```bash
node tests/cron-pipeline.test.mjs
```

## Documentation

- [`workflow/WORKFLOW.md`](workflow/WORKFLOW.md) — full pipeline usage guide
- [`dashboard/README.md`](dashboard/README.md) — dashboard setup
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — how to contribute
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — community guidelines

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

This project is licensed under the [MIT License](LICENSE).
