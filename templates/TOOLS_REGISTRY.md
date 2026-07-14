# TOOLS REGISTRY — Available MCP Servers & CLI Tools

> **Purpose**: Master catalog of all tools that can be connected to opencode for agent use.
> **Location**: `templates/TOOLS_REGISTRY.md`
> **Usage**: Agents reference this to know what tools are available. The planner reads this during environment discovery to populate `pipeline/TOOLBOX.md`.
> **Setup**: The human configures MCP servers in `.opencode/config.json` or the opencode settings. This file lists what's available — actual connectivity must be validated per-project.

---

## How Tools Work in This System

1. **MCP Servers** are connected to opencode and provide tools that agents can invoke directly (search, API calls, database queries, etc.)
2. **CLI Tools** are system-installed commands available via the bash tool
3. **Built-in Tools** are provided by opencode itself (file read/write, glob, grep, bash, web fetch, task delegation)

Agents reference tools by their **Tool ID** (listed below). The planner maps these to tasks in `pipeline/TOOLBOX.md`.

---

## MCP Servers

### Content Management

| Tool ID | Package / Server | Purpose | Required Credentials | Config Key |
|---------|-----------------|---------|---------------------|------------|
| `wordpress` | `direct-api` | WordPress REST API — posts, pages, media, categories, tags (Basic Auth with Application Passwords) | `WP_URL`, `WP_USERNAME`, `WP_APP_PASSWORD` | `wordpress` |

### Marketing & Social

| Tool ID | Package / Server | Purpose | Required Credentials | Config Key |
|---------|-----------------|---------|---------------------|------------|
| `buffer` | `buffer-mcp-server` | Buffer — schedule posts, manage social profiles, analytics | `BUFFER_API_KEY` | `buffer` |

### Analytics & SEO

| Tool ID | Package / Server | Purpose | Required Credentials | Config Key |
|---------|-----------------|---------|---------------------|------------|
| `umami` | `direct-api` | Umami Cloud — privacy-focused web analytics (direct API at https://api.umami.is/v1, header: x-umami-api-key, rate limit: 50/15s) | `UMAMI_API_KEY` | `umami` |

---

## CLI Tools

These are system-installed commands that agents can invoke via the bash tool. Availability depends on the host machine.

| Tool | Purpose | Used By |
|------|---------|---------|
| `git` | Version control — clone, commit, push, branch, merge | Developer, DevOps, QA |
| `node` | Node.js runtime — execute JavaScript/TypeScript | Developer, UI/UX, QA |
| `npm` / `npx` | Package management, run packages without install | Developer, UI/UX, QA |
| `python3` | Python runtime — scripts, data processing, automation | Developer, Data Analyst, DevOps |
| `pip3` | Python package management | Developer, Data Analyst |
| `docker` | Container management — build, run, compose | DevOps, Developer |
| `curl` | HTTP requests from command line | All agents |
| `wget` | File downloads | All agents |
| `jq` | JSON processing and transformation | Data Analyst, Developer, DevOps |
| `ffmpeg` | Audio/video processing and conversion | Content Writer, Social Media |
| `convert` (ImageMagick) | Image processing and conversion | UI/UX, Content Writer, Social Media |
| `aws` | AWS CLI — S3, Lambda, CloudFormation, etc. | DevOps |
| `gcloud` | Google Cloud CLI | DevOps |
| `terraform` | Infrastructure as Code | DevOps |
| `kubectl` | Kubernetes cluster management | DevOps |

---

## Built-in Opencode Tools

These are always available to every agent — no configuration needed.

| Tool | Purpose |
|------|---------|
| `Read` | Read file contents |
| `Write` | Write file contents |
| `Edit` | Find-and-replace edits in files |
| `Glob` | Find files by pattern |
| `Grep` | Search file contents by regex |
| `Bash` | Execute shell commands |
| `WebFetch` | Fetch and parse web pages |
| `Task` | Delegate to sub-agents |
| `TodoWrite` | Track task progress |

---

## Agent-to-Tool Matrix

Quick reference showing which MCP tools each agent uses:

| Tool ID | Developer | UI/UX | Content Writer | SEO | Data Analyst | Social Media | DevOps | QA | Product Mgr | Project Coord | Image Creator | Video Creator |
|---------|:---------:|:-----:|:--------------:|:---:|:------------:|:------------:|:------:|:--:|:-----------:|:-------------:|:-------------:|:-------------:|
| `wordpress` | | | x | x | | | | | | | | |
| `buffer` | | | | | | x | | | | | | |
| `umami` | | | | x | x | | | | | | | |

---

## Setup Instructions

### 0. Configure AI Model Providers

The system uses three AI model sources in priority order: OpenCode Go → GitHub Copilot → OpenRouter. At least one must be configured for the pipeline to run.

#### OpenCode Go (Priority 1 — Recommended)

1. Subscribe at [opencode.ai](https://opencode.ai) — $5 first month, then $10/month
2. Run `/connect` in the opencode TUI and select "OpenCode Go"
3. Paste your API key when prompted
4. Models available: `glm-5.1`, `glm-5`, `kimi-k2.5`, `mimo-v2-pro`, `mimo-v2-omni`, `minimax-m2.7`, `minimax-m2.5`
5. Usage limits: $12/5hr, $30/week, $60/month

To use in config: `opencode-go/kimi-k2.5` format (see [Go docs](https://opencode.ai/docs/go/))

#### GitHub Copilot (Priority 2)

1. Have an active GitHub Copilot subscription
2. Run `/connect` in the opencode TUI and select "GitHub Copilot"
3. Authenticate via your GitHub account
4. Models available: `claude-opus-4.6`, `claude-sonnet-4`, `gpt-4.1`, `gpt-4.1-mini`, `gpt-4.1-nano`

To use in config: `github-copilot/claude-sonnet-4` format

#### OpenRouter (Priority 3 — Pay-per-token fallback)

1. Get an API key at [openrouter.ai](https://openrouter.ai)
2. Run `/connect` in the opencode TUI and select "OpenRouter"
3. Paste your API key when prompted
4. 75+ models available (see [OpenRouter models](https://openrouter.ai/models))

To use in config: `openrouter/anthropic/claude-sonnet-4` format

#### Per-Agent Model Selection

The pipeline runner automatically selects the best model for each agent based on:
- **Task tier**: Premium Thinking, Reasoning, Standard, Budget, Specialized Coding, Specialized Image
- **Available providers**: Uses the highest-priority authenticated provider
- **Fallback chain**: Go → Copilot → OpenRouter

See `templates/AGENT_ROSTER.md` for the full model registry and tier assignments.

### 1. Choose Your Tools

Review the matrix above and decide which tools your project needs. You don't need all of them — start with what's relevant.

### 2. Get Credentials

For each tool you want to use:
1. Create an account on the service (if needed)
2. Generate an API key or token
3. Add the credential to your `.env` file using the variable name in the "Required Credentials" column

### 3. Configure MCP Servers in Opencode

Add MCP server configurations to your opencode settings. Each tool's "Config Key" column shows the key to use.

Example configuration (in `.opencode/config.json` or opencode settings):

```json
{
  "mcpServers": {
    "brave-search": {
      "command": "npx",
      "args": ["-y", "@anthropic/mcp-server-brave-search"],
      "env": {
        "BRAVE_API_KEY": "${BRAVE_API_KEY}"
      }
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@anthropic/mcp-server-github"],
      "env": {
        "GITHUB_TOKEN": "${GITHUB_TOKEN}"
      }
    },
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@anthropic/mcp-server-filesystem", "./"]
    },
    "memory": {
      "command": "npx",
      "args": ["-y", "@anthropic/mcp-server-memory"]
    }
  }
}
```

### 4. Validate Connection

After configuring, test each MCP server by running opencode and asking the agent to use the tool. Fix any connection issues before starting project execution.

---

## Adding New Tools

To add a new MCP tool to the system:

1. Add it to this registry with all fields filled
2. Update the Agent-to-Tool Matrix
3. Update the relevant agent(s) in `.opencode/agent/` to reference the new tool
4. Update `templates/AGENT_ROSTER.md` if agent capabilities change
5. Configure the MCP server in opencode settings
6. Add credentials to `.env.template`
