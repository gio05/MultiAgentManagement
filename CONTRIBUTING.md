# Contributing to MultiAgentManager

Thanks for your interest in contributing! This document outlines the process for contributing to the project.

## Getting Started

1. Fork the repository and clone your fork
2. Install dependencies: `npm install` (and `cd dashboard && npm install`, `cd workflow && npm install` as needed)
3. Create a feature branch off `main`: `git checkout -b my-feature`
4. Make your changes
5. Run the test suite: `node tests/cron-pipeline.test.mjs`
6. Commit your changes with a clear, descriptive message
7. Push to your fork and open a pull request

## Development Setup

- Copy `.env.template` to `.env` and fill in the credentials needed to exercise the integrations you're working on.
- The `workflow/` directory contains the core pipeline runners (`run-pipeline.mjs` for orchestrated mode, `cron-pipeline.mjs` for scheduled mode).
- The `dashboard/` directory is a standalone Vite + Express app; run `npm run dashboard` from the repo root or `npm run dev` inside `dashboard/`.
- The `remotion/` directory contains video compositions; run `npm run remotion:studio` to preview them.

## Pull Request Guidelines

- Keep pull requests focused on a single change or feature.
- Include a clear description of what changed and why.
- Add or update tests when changing pipeline logic.
- Update documentation (`README.md`, `workflow/WORKFLOW.md`, etc.) when behavior changes.
- Ensure no secrets, credentials, or personal data are included in your commits.

## Reporting Issues

When filing an issue, please include:
- A clear description of the problem or feature request
- Steps to reproduce (for bugs)
- Relevant logs or output (with any sensitive data redacted)
- Your environment (Node version, OS)

## Code Style

- Use ES modules (`.mjs` / `"type": "module"`) consistent with the existing codebase.
- Keep functions small and testable; prefer extracting pure logic so it can be unit tested (see `tests/cron-pipeline.test.mjs` for the pattern used with `cron-pipeline.mjs`).

## Code of Conduct

This project follows a [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you are expected to uphold it.

## License

By contributing, you agree that your contributions will be licensed under the project's [MIT License](LICENSE).
