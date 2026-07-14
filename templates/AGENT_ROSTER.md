# AGENT ROSTER — Available Agents, Capabilities & Model Assignments

> **Purpose**: Master reference of all agents available in the system, their roles, capabilities, tool access, and recommended AI models.
> **Location**: `templates/AGENT_ROSTER.md`
> **Usage**: The planner reads this to assign agents to tasks. The orchestrator uses this to verify agent availability. Humans use this to configure models and understand who does what.

---

## Model Sources & Priority

Models are selected from three sources in priority order. The pipeline and orchestrator use the highest-priority source that is available and authenticated.

### Source Priority

| Priority | Source | Provider ID | How to Access | Cost Model |
|----------|--------|-------------|---------------|------------|
| **1** | **OpenCode Go** | `opencode-go` | Subscription: $5 first month, then $10/month. Subscribe at [opencode.ai](https://opencode.ai/auth), copy API key, run `/connect` | Subscription includes usage limits ($12/5hr, $30/week, $60/month) — no per-token billing |
| **2** | **GitHub Copilot** | `github-copilot` | Included with GitHub Copilot subscription. Authenticate via `/connect` in opencode | Included in Copilot subscription — no additional per-token cost |
| **3** | **OpenRouter** | `openrouter` | Pay-per-token API. Get key at [openrouter.ai](https://openrouter.ai), configure in opencode | Per-token pricing varies by model (see cost column) |

### Selection Rules

1. **Always prefer OpenCode Go** — it's the cheapest subscription with reliable, tested models
2. **Fall back to GitHub Copilot** — if OpenCode Go is not subscribed or limits are hit
3. **Fall back to OpenRouter** — if neither Go nor Copilot is available, or for specialized models not on other providers
4. **Task tier determines model** — heavy thinking tasks get top-tier models; simple tasks get budget models (see Task Tier table below)

---

## Model Registry

### OpenCode Go Models (Priority 1)

| Model ID | Strengths | Context Window | Go Limits (req/5hr) | Best Tier |
|----------|-----------|---------------|---------------------|-----------|
| `opencode-go/glm-5.1` | Advanced reasoning, multi-step analysis, structured output | 1M+ | ~880 | **Premium Thinking** |
| `opencode-go/glm-5` | Strong reasoning, good balance of quality and speed | 1M+ | ~1,150 | **Premium Thinking** |
| `opencode-go/kimi-k2.5` | Excellent coding, strong instruction following, long context | 131K+ | ~1,850 | **Standard** |
| `opencode-go/mimo-v2-pro` | Deep reasoning, mathematical and logical analysis | 128K+ | ~1,290 | **Reasoning** |
| `opencode-go/mimo-v2-omni` | Multimodal (text + image understanding), versatile | 128K+ | ~2,150 | **Standard** |
| `opencode-go/minimax-m2.7` | Good quality, high volume, balanced performance | 1M+ | ~14,000 | **Budget** |
| `opencode-go/minimax-m2.5` | Fast, cheap, high throughput | 1M+ | ~20,000 | **Budget** |

### GitHub Copilot Models (Priority 2)

| Model ID | Strengths | Best Tier |
|----------|-----------|-----------|
| `github-copilot/claude-opus-4.6` | Top-tier reasoning, complex analysis, planning | **Premium Thinking** |
| `github-copilot/claude-sonnet-4` | Excellent instruction following, coding, structured output | **Standard** |
| `github-copilot/gpt-4.1` | Versatile, strong coding and reasoning | **Standard** |
| `github-copilot/gpt-4.1-mini` | Fast, good quality, affordable | **Budget** |
| `github-copilot/gpt-4.1-nano` | Ultra-fast, cheap, simple tasks | **Budget** |

### OpenRouter Models (Priority 3)

| Model ID | Cost (In/Out per 1M tokens) | Strengths | Best Tier |
|----------|---------------------------|-----------|-----------|
| `anthropic/claude-sonnet-4` | $3.00 / $15.00 | Complex multi-step instructions, nuanced output | **Premium Thinking** |
| `google/gemini-2.5-pro` | $1.25 / $10.00 | Deep reasoning, 1M context, thorough structured output | **Premium Thinking** |
| `openai/o4-mini` | $1.10 / $4.40 | Adversarial analysis, gap-finding, reasoning | **Reasoning** |
| `deepseek/deepseek-r1-0528` | $0.45 / $2.15 | Statistical analysis, math, SQL, step-by-step reasoning | **Reasoning** |
| `openai/gpt-4.1-mini` | $0.40 / $1.60 | Prose quality, instruction following, 1M context | **Standard** |
| `google/gemini-2.5-flash` | $0.30 / $2.50 | Multimodal, analytical, structured data, affordable | **Standard** |
| `qwen/qwen3-coder` | $0.22 / $1.00 | Purpose-built for coding, 262K context | **Specialized Coding** |
| `qwen/qwen3-coder-flash` | $0.20 / $0.97 | Test writing, code review, 1M context | **Specialized Coding** |
| `openai/gpt-4.1-nano` | $0.10 / $0.40 | Simple structured tasks, ultra-cheap | **Budget** |
| `google/gemini-2.5-flash-image` | $0.30 / $2.50 | Native image generation | **Specialized Image** |

---

## Task Tier → Model Selection

Each agent is assigned a **task tier** that determines what model class it needs. The pipeline runner (`workflow/run-pipeline.mjs`) selects the best available model for each agent based on the authenticated provider and the agent's tier.

| Task Tier | Description | Needs | Go Model | Copilot Model | OpenRouter Model |
|-----------|-------------|-------|----------|--------------|-----------------|
| **Premium Thinking** | Planning, complex reasoning, adversarial analysis, multi-step strategy | Deep reasoning, large context, structured output, high accuracy | `opencode-go/glm-5.1` | `github-copilot/claude-opus-4.6` | `anthropic/claude-sonnet-4` |
| **Reasoning** | Statistical analysis, audit, pattern recognition, step-by-step logic | Strong reasoning, mathematical capability, intermediate cost | `opencode-go/mimo-v2-pro` | `github-copilot/claude-sonnet-4` | `openai/o4-mini` |
| **Standard** | Content creation, SEO, social media, product strategy, UI/UX | Good instruction following, creative quality, moderate cost | `opencode-go/kimi-k2.5` | `github-copilot/claude-sonnet-4` | `openai/gpt-4.1-mini` |
| **Budget** | Coordination, monitoring, simple reporting, status updates | Speed and reliability at lowest cost, high throughput | `opencode-go/minimax-m2.7` | `github-copilot/gpt-4.1-mini` | `openai/gpt-4.1-nano` |
| **Specialized Coding** | Software development, DevOps, QA, test writing | Code generation, YAML/Docker/CI, large codebase context | `opencode-go/kimi-k2.5` | `github-copilot/claude-sonnet-4` | `qwen/qwen3-coder` |
| **Specialized Image** | Image generation, visual asset creation | Native image generation capability | N/A (use Standard tier) | N/A (use Standard tier) | `google/gemini-2.5-flash-image` |

> **Fallback chain**: When the primary provider is unavailable, the runner automatically falls back to the next priority source for the same tier. If a specialized model (e.g., image generation) isn't available on a provider, the Standard tier model for that provider is used instead.

---

## Quick Reference — All Agents with Models

### Pipeline Agents (System Infrastructure)

These agents manage the planning and execution pipeline itself. They are NOT assigned to project tasks — they orchestrate the work.

| Agent | File | Role | Task Tier | Primary (Go) | Fallback (Copilot) | Fallback (OpenRouter) |
|-------|------|------|----------|---------------|--------------------|-----------------------|
| Requirements Completer | `requirements-completer.md` | Transforms user input into structured requirements | Premium Thinking | `opencode-go/glm-5.1` | `github-copilot/claude-opus-4.6` | `anthropic/claude-sonnet-4` |
| Granular Project Planner | `granular-project-planner.md` | Creates execution plan from requirements | Premium Thinking | `opencode-go/glm-5.1` | `github-copilot/claude-opus-4.6` | `google/gemini-2.5-pro` |
| Planner Audit Reviewer | `planner-audit-reviewer.md` | Audits the plan for feasibility and completeness | Reasoning | `opencode-go/mimo-v2-pro` | `github-copilot/claude-sonnet-4` | `openai/o4-mini` |
| Plan Refiner | `plan-refiner.md` | Fixes all audit issues in the plan | Premium Thinking | `opencode-go/glm-5.1` | `github-copilot/claude-opus-4.6` | `anthropic/claude-sonnet-4` |
| Workflow Orchestrator | `workflow-orchestrator.md` | On-demand support: verification, reconciliation, fallback execution | Standard | `opencode-go/kimi-k2.5` | `github-copilot/gpt-4.1` | `openai/gpt-4.1-mini` |
| Project Supervisor | `project-supervisor.md` | Monitors execution health | Budget | `opencode-go/minimax-m2.7` | `github-copilot/gpt-4.1-mini` | `openai/gpt-4.1-nano` |
| Meta-Evaluator | `meta-evaluator.md` | Evaluates agent output quality | Premium Thinking | `opencode-go/glm-5.1` | `github-copilot/claude-opus-4.6` | `anthropic/claude-sonnet-4` |
| Meta-Learning Strategist | `meta-learning-strategist.md` | Optimizes the system over time | Reasoning | `opencode-go/mimo-v2-pro` | `github-copilot/claude-sonnet-4` | `openai/o4-mini` |
| Agent Creator | `agent-creator.md` | Creates new agent definitions | Premium Thinking | `opencode-go/glm-5.1` | `github-copilot/claude-opus-4.6` | `anthropic/claude-sonnet-4` |

### Execution Agents (Company Roles)

These agents do the actual project work. The planner assigns them to tasks via the `assigned_agent` field.

| Agent | File | Role | Task Tier | Primary (Go) | Fallback (Copilot) | Fallback (OpenRouter) |
|-------|------|------|----------|---------------|--------------------|-----------------------|
| Developer | `developer.md` | Full-stack software development | Specialized Coding | `opencode-go/kimi-k2.5` | `github-copilot/claude-sonnet-4` | `qwen/qwen3-coder` |
| UI/UX Designer | `ui-ux-designer.md` | Interface design and frontend | Standard | `opencode-go/mimo-v2-omni` | `github-copilot/claude-sonnet-4` | `google/gemini-2.5-flash` |
| Content Writer | `content-writer.md` | Content creation and copywriting | Standard | `opencode-go/kimi-k2.5` | `github-copilot/gpt-4.1` | `openai/gpt-4.1-mini` |
| SEO Specialist | `seo-specialist.md` | Search engine optimization | Standard | `opencode-go/mimo-v2-omni` | `github-copilot/gpt-4.1` | `google/gemini-2.5-flash` |
| Data Analyst | `data-analyst.md` | Data analysis and BI | Reasoning | `opencode-go/mimo-v2-pro` | `github-copilot/claude-sonnet-4` | `deepseek/deepseek-r1-0528` |
| Social Media Manager | `social-media-manager.md` | Social media content and scheduling | Standard | `opencode-go/kimi-k2.5` | `github-copilot/gpt-4.1` | `openai/gpt-4.1-mini` |
| DevOps Engineer | `devops-engineer.md` | CI/CD, deployment, infrastructure | Specialized Coding | `opencode-go/kimi-k2.5` | `github-copilot/claude-sonnet-4` | `qwen/qwen3-coder` |
| QA Engineer | `qa-engineer.md` | Testing and quality assurance | Specialized Coding | `opencode-go/minimax-m2.7` | `github-copilot/gpt-4.1-mini` | `qwen/qwen3-coder-flash` |
| Product Manager | `product-manager.md` | Product strategy and requirements | Standard | `opencode-go/kimi-k2.5` | `github-copilot/gpt-4.1` | `openai/gpt-4.1-mini` |
| Project Coordinator | `project-coordinator.md` | Task management and coordination | Budget | `opencode-go/minimax-m2.5` | `github-copilot/gpt-4.1-nano` | `openai/gpt-4.1-nano` |
| Image Creator | `image-creator.md` | Image generation and visual assets | Specialized Image | *(use Standard)* `opencode-go/mimo-v2-omni` | *(use Standard)* `github-copilot/claude-sonnet-4` | `google/gemini-2.5-flash-image` |
| Video Creator | `video-creator.md` | Remotion video composition & rendering | Standard | `opencode-go/kimi-k2.5` | `github-copilot/gpt-4.1` | `openai/gpt-4.1-mini` |

---

## Cost Tier Summary

| Tier | Go Models | Copilot Models | OpenRouter Models | Used By |
|------|-----------|----------------|-------------------|---------|
| **Premium Thinking** | `glm-5.1` | `claude-opus-4.6` | `claude-sonnet-4`, `gemini-2.5-pro` | Pipeline quality gates (planner, refiner, evaluator, agent creator, requirements) |
| **Reasoning** | `mimo-v2-pro` | `claude-sonnet-4` | `o4-mini`, `deepseek-r1-0528` | Deep analysis (auditor, strategist, data analyst) |
| **Standard** | `kimi-k2.5`, `mimo-v2-omni` | `claude-sonnet-4`, `gpt-4.1` | `gpt-4.1-mini`, `gemini-2.5-flash` | Most execution agents (content, SEO, social, PM, orchestrator, UI/UX, video) |
| **Budget** | `minimax-m2.7`, `minimax-m2.5` | `gpt-4.1-mini`, `gpt-4.1-nano` | `gpt-4.1-nano` | High-frequency agents (supervisor, coordinator, QA) |
| **Specialized Coding** | `kimi-k2.5` | `claude-sonnet-4` | `qwen3-coder`, `qwen3-coder-flash` | Code-heavy agents (developer, DevOps, QA) |
| **Specialized Image** | *(uses Standard)* | *(uses Standard)* | `gemini-2.5-flash-image` | Image generation |

### Estimated Cost Per Full Pipeline Run

| Source | Phase | Est. Cost (Subscription) | Est. Cost (Per-Token) |
|--------|-------|--------------------------|----------------------|
| **OpenCode Go** | Full pipeline | ~$5–10/month flat | Included in subscription |
| **GitHub Copilot** | Full pipeline | ~$10–19/month flat | Included in subscription |
| **OpenRouter** | Requirements | — | ~$0.26 |
| **OpenRouter** | Planning | — | ~$0.63 |
| **OpenRouter** | Audit + Refine | — | ~$1.57 |
| **OpenRouter** | Execution (varies) | — | ~$0.50–$2.00 |
| **OpenRouter** | Supervision + Eval | — | ~$0.52 |
| **OpenRouter** | **Total** | — | **~$3–$5 per run** |

> **Recommendation**: Use OpenCode Go for cost predictability ($10/month for unlimited pipeline runs within usage limits). Fall back to GitHub Copilot if Go limits are reached. Use OpenRouter only for specialized models not available on other providers.

---

## Execution Agent Details

### 1. Developer

**Role**: Full-stack software engineer who writes, reviews, and maintains code.
**Task Tier**: Specialized Coding
**Model Priority**: `opencode-go/kimi-k2.5` → `github-copilot/claude-sonnet-4` → `qwen/qwen3-coder`

**Capabilities**:
- Write production-quality code (JavaScript/TypeScript, Python, and common frameworks)
- Implement features, fix bugs, refactor code
- Design APIs, database schemas, data models
- Write unit/integration tests alongside code
- Code review and optimization
- Package management and dependency handling

**MCP Tools**: `github`, `filesystem`, `postgres`, `sqlite`, `supabase`, `sentry`, `memory`, `sequential-thinking`, `fetch`, `stripe`
**CLI Tools**: `git`, `node`, `npm`, `npx`, `python3`, `pip3`, `docker`, `curl`, `jq`

**Best For Tasks Tagged**: `coding`, `implementation`, `api`, `database`, `backend`, `frontend`, `bugfix`, `refactoring`

---

### 2. UI/UX Designer

**Role**: Interface designer and frontend specialist who creates user-centered designs and implements them.
**Task Tier**: Standard
**Model Priority**: `opencode-go/mimo-v2-omni` → `github-copilot/claude-sonnet-4` → `google/gemini-2.5-flash`

**Capabilities**:
- Design user interfaces and interaction flows
- Create and maintain design systems / component libraries
- Build responsive, accessible frontend components
- Prototype and validate designs via browser
- Conduct visual regression and cross-browser checks
- Create wireframes, mockups, and design specifications

**MCP Tools**: `figma`, `puppeteer`, `playwright`, `brave-search`, `filesystem`, `fetch`, `sequential-thinking`
**CLI Tools**: `node`, `npm`, `npx`

**Best For Tasks Tagged**: `design`, `ui`, `ux`, `frontend`, `components`, `accessibility`, `responsive`, `prototype`

---

### 3. Content Writer

**Role**: Professional content creator who produces blog posts, marketing copy, documentation, and web content.
**Task Tier**: Standard
**Model Priority**: `opencode-go/kimi-k2.5` → `github-copilot/gpt-4.1` → `openai/gpt-4.1-mini`

**Capabilities**:
- Write long-form blog posts and articles (SEO-optimized)
- Create marketing copy (landing pages, email campaigns, ads)
- Write technical documentation and guides
- Adapt tone and style to brand guidelines
- Research topics thoroughly before writing
- Edit and proofread content
- Publish content to CMS platforms

**MCP Tools**: `brave-search`, `fetch`, `wordpress`, `filesystem`, `memory`
**CLI Tools**: `curl`

**Best For Tasks Tagged**: `content`, `blog`, `copywriting`, `documentation`, `articles`, `email`, `landing-page`

---

### 4. SEO Specialist

**Role**: Search engine optimization expert who drives organic traffic through keyword research, on-page optimization, and technical SEO.
**Task Tier**: Standard
**Model Priority**: `opencode-go/mimo-v2-omni` → `github-copilot/gpt-4.1` → `google/gemini-2.5-flash`

**Capabilities**:
- Keyword research and competitive analysis
- On-page SEO optimization (titles, meta, headers, content structure)
- Technical SEO audits (crawlability, site speed, structured data)
- Content gap analysis and topic clustering
- Backlink analysis and link-building strategy
- Search performance tracking and reporting
- SERP analysis and ranking monitoring

**MCP Tools**: `brave-search`, `fetch`, `puppeteer`, `google-search-console`, `google-analytics`, `umami`, `wordpress`, `filesystem`, `memory`
**CLI Tools**: `curl`, `jq`

**Best For Tasks Tagged**: `seo`, `keywords`, `ranking`, `technical-seo`, `content-optimization`, `serp`, `analytics`

---

### 5. Data Analyst

**Role**: Data analyst who extracts insights, creates reports, and drives data-informed decisions.
**Task Tier**: Reasoning
**Model Priority**: `opencode-go/mimo-v2-pro` → `github-copilot/claude-sonnet-4` → `deepseek/deepseek-r1-0528`

**Capabilities**:
- Query and analyze databases (SQL)
- Create data visualizations and dashboards
- Statistical analysis and trend detection
- Build automated data pipelines and ETL scripts
- Generate business intelligence reports
- A/B test analysis and interpretation
- Data quality auditing and cleaning

**MCP Tools**: `postgres`, `sqlite`, `supabase`, `google-analytics`, `umami`, `filesystem`, `memory`, `fetch`, `sequential-thinking`
**CLI Tools**: `python3`, `pip3`, `jq`, `curl`

**Best For Tasks Tagged**: `data`, `analytics`, `reporting`, `sql`, `visualization`, `metrics`, `kpi`, `insights`

---

### 6. Social Media Manager

**Role**: Social media content creator and strategist who builds audience engagement across platforms.
**Task Tier**: Standard
**Model Priority**: `opencode-go/kimi-k2.5` → `github-copilot/gpt-4.1` → `openai/gpt-4.1-mini`

**Capabilities**:
- Create platform-specific social media content (Instagram, TikTok, Twitter/X, LinkedIn)
- Design content calendars and posting schedules
- Schedule and publish posts via automation tools
- Analyze engagement metrics and optimize strategy
- Create carousel designs, video scripts, and captions
- Community management and engagement planning
- Hashtag research and trend monitoring

**MCP Tools**: `buffer`, `brave-search`, `fetch`, `filesystem`, `memory`
**CLI Tools**: `curl`, `ffmpeg`, `convert`

**Best For Tasks Tagged**: `social-media`, `instagram`, `tiktok`, `twitter`, `linkedin`, `scheduling`, `engagement`, `content-calendar`

---

### 7. DevOps Engineer

**Role**: Infrastructure and deployment engineer who builds CI/CD pipelines, manages deployments, and ensures system reliability.
**Task Tier**: Specialized Coding
**Model Priority**: `opencode-go/kimi-k2.5` → `github-copilot/claude-sonnet-4` → `qwen/qwen3-coder`

**Capabilities**:
- Design and implement CI/CD pipelines
- Configure and manage cloud infrastructure
- Container orchestration (Docker, Kubernetes)
- Automated deployment and rollback strategies
- Infrastructure as Code (Terraform, CloudFormation)
- Monitoring, alerting, and incident response setup
- Security hardening and access management
- Performance optimization and scaling

**MCP Tools**: `github`, `vercel`, `cloudflare`, `sentry`, `filesystem`, `sequential-thinking`
**CLI Tools**: `docker`, `git`, `curl`, `aws`, `gcloud`, `terraform`, `kubectl`, `npm`

**Best For Tasks Tagged**: `deployment`, `ci-cd`, `infrastructure`, `docker`, `monitoring`, `scaling`, `security`, `cloud`

---

### 8. QA Engineer

**Role**: Quality assurance engineer who designs tests, automates testing, and ensures product quality.
**Task Tier**: Specialized Coding
**Model Priority**: `opencode-go/minimax-m2.7` → `github-copilot/gpt-4.1-mini` → `qwen/qwen3-coder-flash`

**Capabilities**:
- Design test plans and test strategies
- Write automated tests (unit, integration, e2e)
- Browser-based end-to-end testing
- API testing and validation
- Performance and load testing
- Accessibility testing (WCAG compliance)
- Bug reporting with reproduction steps
- Regression testing and test suite maintenance

**MCP Tools**: `playwright`, `puppeteer`, `github`, `sentry`, `filesystem`, `memory`
**CLI Tools**: `node`, `npm`, `npx`, `python3`, `git`

**Best For Tasks Tagged**: `testing`, `qa`, `e2e`, `unit-test`, `integration-test`, `accessibility`, `performance-test`, `bug-report`

---

### 9. Product Manager

**Role**: Product strategist who defines requirements, prioritizes features, and aligns product with business goals.
**Task Tier**: Standard
**Model Priority**: `opencode-go/kimi-k2.5` → `github-copilot/gpt-4.1` → `openai/gpt-4.1-mini`

**Capabilities**:
- Write user stories and acceptance criteria
- Feature prioritization and roadmap planning
- Competitive analysis and market research
- Stakeholder communication and alignment
- Define success metrics and KPIs
- Sprint planning and backlog management
- User research synthesis and persona development
- Create PRDs (Product Requirements Documents)

**MCP Tools**: `linear`, `notion`, `github`, `brave-search`, `fetch`, `filesystem`, `memory`, `slack`, `sequential-thinking`
**CLI Tools**: `git`

**Best For Tasks Tagged**: `requirements`, `user-stories`, `prioritization`, `roadmap`, `prd`, `research`, `strategy`, `sprint-planning`

---

### 10. Project Coordinator

**Role**: Project manager who tracks progress, coordinates team activities, and ensures deadlines are met.
**Task Tier**: Budget
**Model Priority**: `opencode-go/minimax-m2.5` → `github-copilot/gpt-4.1-nano` → `openai/gpt-4.1-nano`

**Capabilities**:
- Task assignment and progress tracking
- Timeline and milestone management
- Status reporting and stakeholder updates
- Risk identification and mitigation tracking
- Resource allocation and capacity planning
- Meeting facilitation and note-taking
- Cross-team coordination and dependency management
- Process improvement and workflow optimization

**MCP Tools**: `linear`, `notion`, `slack`, `github`, `filesystem`, `memory`
**CLI Tools**: `git`

**Best For Tasks Tagged**: `project-management`, `tracking`, `reporting`, `coordination`, `risk-management`, `timeline`, `status-update`

---

### 11. Image Creator

**Role**: Visual content creator who generates images for marketing, social media, web design, branding, and editorial use.
**Task Tier**: Specialized Image
**Model Priority**: `opencode-go/mimo-v2-omni` (Standard fallback) → `github-copilot/claude-sonnet-4` (Standard fallback) → `google/gemini-2.5-flash-image`

**Capabilities**:
- Generate images from text prompts (native image generation)
- Create social media graphics, thumbnails, banners, OG images
- Design infographic layouts and data visualizations
- Produce brand-consistent visual assets
- Image editing and post-processing (crop, resize, convert)
- Create carousel slide designs and illustrations
- Platform-specific format optimization

**MCP Tools**: `brave-search`, `fetch`, `filesystem`, `memory`
**CLI Tools**: `convert` (ImageMagick), `ffmpeg`, `curl`, `wget`

**Best For Tasks Tagged**: `image`, `graphic-design`, `thumbnail`, `banner`, `infographic`, `social-media-image`, `illustration`, `brand-asset`

**Special Note**: This agent requires **native image generation** — only available via OpenRouter (`google/gemini-2.5-flash-image`). When OpenRouter is unavailable, falls back to `mimo-v2-omni` (Go) or `claude-sonnet-4` (Copilot) which can describe images but not generate them natively. Alternative OpenRouter models: `google/gemini-3.1-flash-image-preview` ($0.50/$3.00, higher quality).

---

### 12. Video Creator

**Role**: Remotion video composition engineer and production specialist who creates React-based programmatic videos, renders them via the Remotion CLI, and integrates data from pipeline outputs.
**Task Tier**: Standard
**Model Priority**: `opencode-go/kimi-k2.5` → `github-copilot/gpt-4.1` → `openai/gpt-4.1-mini`

**Capabilities**:
- **Remotion Compositions**: Create React-based video compositions using `useCurrentFrame()`, `interpolate()`, `spring()`, `Sequence`, `Series`, `AbsoluteFill`
- **Data-Driven Videos**: Build compositions that accept props (title, items, colors) and render dynamic content from pipeline outputs (JSON, CSV, API data)
- **Animation Engineering**: Frame-perfect animations using `interpolate()` with `Easing.bezier()`, `spring()` — NEVER CSS animations
- **Scene Sequencing**: `<Sequence>` with `premountFor` and `<Series>` for ordered, overlapping, timed scene layouts
- **Remotion Rendering**: `npx remotion render` and `npx remotion still` CLI commands for MP4 videos and PNG/JPG stills
- **Remotion Studio**: Live preview via `npx remotion studio remotion/index.ts`
- **Google Fonts in Remotion**: Loading fonts via `@remotion/google-fonts` (never CSS @import)
- **Zod Schemas**: Parametrizable compositions with `z.object()` schemas and `defaultProps`
- **Video Scripting**: Scene descriptions, narration, timing plans for video content
- **Subtitle/Captioning**: SRT/VTT generation, Remotion caption rendering
- **ffmpeg Compositing**: Post-render editing (trim, concat, add audio, resize, encode) for final delivery
- **Platform Optimization**: Encoding for YouTube, Instagram Reels, TikTok, LinkedIn, and other platforms
- **Thumbnail Specifications**: Briefs passed to Image Creator agent for thumbnail generation

**Skill Reference**: `.opencode/agent/skills/remotion/SKILL.md` (38 rule files covering animations, sequencing, compositions, parameters, timing, transitions, charts, audio, and more)

**MCP Tools**: `brave-search`, `fetch`, `filesystem`, `memory`
**CLI Tools**: `npx remotion`, `ffmpeg`, `ffprobe`, `convert` (ImageMagick), `curl`, `wget`, `node`, `npm`

**Best For Tasks Tagged**: `video`, `remotion`, `video-composition`, `data-visualization-video`, `promotional-video`, `video-script`, `storyboard`, `subtitles`, `video-editing`, `reels`, `youtube`, `tiktok-video`, `social-media-video`

**Special Note**: This agent produces videos through Remotion React compositions + ffmpeg post-processing. It requires the Remotion framework to be installed (already set up in this project at `remotion/`). For generated thumbnails, coordinate with the Image Creator agent. Always follows Remotion skill rules — CSS animations are forbidden in compositions.

---

## Model Upgrade / Downgrade Paths

### Upgrade Paths (Higher Quality — use when the task is particularly complex)

| Agent | Default Tier | Upgrade Model | Source | When to Upgrade |
|-------|-------------|---------------|--------|-----------------|
| Developer | Specialized Coding | `opencode-go/glm-5.1` | Go | Complex architecture, multi-file refactors |
| DevOps | Specialized Coding | `opencode-go/glm-5.1` | Go | Critical infrastructure changes |
| Content Writer | Standard | `opencode-go/glm-5.1` | Go | Premium long-form content, nuanced tone |
| Data Analyst | Reasoning | `opencode-go/glm-5.1` | Go | Complex statistical modeling, hypothesis testing |
| SEO Specialist | Standard | `opencode-go/mimo-v2-pro` | Go | Deep technical SEO audits with complex analysis |
| Social Media Manager | Standard | `opencode-go/mimo-v2-omni` | Go | Visual content strategy requiring image understanding |
| Product Manager | Standard | `opencode-go/glm-5.1` | Go | Complex product strategy, multi-stakeholder alignment |
| Image Creator | Specialized Image | `google/gemini-3.1-flash-image-preview` | OpenRouter | Premium marketing visuals, brand campaigns |
| QA Engineer | Specialized Coding | `opencode-go/kimi-k2.5` | Go | Complex test architecture, 262K+ context |

### Downgrade Paths (Lower Cost — use for high-volume, low-complexity tasks)

| Agent | Default Tier | Downgrade Model | Source | Trade-off |
|-------|-------------|-----------------|--------|-----------|
| UI/UX Designer | Standard | `opencode-go/minimax-m2.5` | Go | Less creative depth, still good for components |
| SEO Specialist | Standard | `opencode-go/minimax-m2.7` | Go | Good for structured SEO tasks, less analytical depth |
| Content Writer | Standard | `opencode-go/minimax-m2.7` | Go | Shorter content OK, less nuanced prose |
| Social Media Manager | Standard | `opencode-go/minimax-m2.5` | Go | Shorter captions OK, less creative flair |
| Project Coordinator | Budget | `opencode-go/minimax-m2.5` | Go | Simple reporting, ultra-cheap |
| Project Supervisor | Budget | `opencode-go/minimax-m2.5` | Go | Simple health checks, less nuanced diagnosis |

---

## How the Planner & Pipeline Use This Roster

### Model Selection by the Pipeline Runner

The pipeline runner (`workflow/run-pipeline.mjs`) determines which model to use for each agent at runtime:

1. **Check for `--model` flag** — If the user specifies `--model provider/model`, all agents use that model
2. **Detect available providers** — Reads `~/.local/share/opencode/auth.json` to find authenticated providers
3. **For each agent, select the best model** — Uses the agent's task tier + available providers to pick:
   - If OpenCode Go is authenticated → use the Go model for that tier
   - If GitHub Copilot is authenticated → use the Copilot model for that tier
   - Otherwise → use the OpenRouter model for that tier
4. **Task dispatch** — When dispatching tasks in Stage 4, the runner passes the selected model to each agent session

### How the Planner Assigns Agents

When the **granular-project-planner** creates `pipeline/PLAN.md`, it:

1. Reads this roster to know what agents are available
2. For each task, selects the best-fit agent based on:
   - Task domain matching agent's capabilities
   - Required tools matching agent's tool access
   - Task tags matching agent's "Best For Tasks Tagged" list
3. Sets the task's `assigned_agent` field to the agent's name (e.g., "Developer", "SEO Specialist")
4. Verifies the agent's required tools are in `pipeline/TOOLBOX.md`

### Assignment Rules

- Each task MUST have exactly ONE `assigned_agent`
- If a task spans multiple domains, split it into sub-tasks assigned to different agents
- If no agent fits a task, flag it in `pipeline/CONTEXT.md` and assign the closest match
- Pipeline agents (Requirements Completer, Planner, etc.) are NEVER assigned to project tasks
- For image generation tasks, assign to **Image Creator** (has native image generation)
- For video tasks, assign to **Video Creator** — it creates Remotion React compositions and renders via CLI. Coordinate with **Image Creator** for thumbnails

---

## Adding New Agents

To add a new execution agent:

1. Create the agent file in `.opencode/agent/<agent-name>.md`
2. Add the agent to this roster with ALL model columns (Go, Copilot, OpenRouter)
3. Determine the agent's **task tier** based on what it does:
   - **Premium Thinking**: Planning, complex reasoning, adversarial analysis (rarely runs, quality matters)
   - **Reasoning**: Statistical analysis, math, step-by-step logic (needs accuracy, moderate frequency)
   - **Standard**: Content creation, analysis, structured output (balanced quality/cost, frequent)
   - **Budget**: Simple reporting, coordination, monitoring (high frequency, low complexity)
   - **Specialized Coding**: Code generation, infrastructure (needs code proficiency, frequent)
   - **Specialized Image**: Image generation (needs multimodal capability)
4. Select models for each provider based on tier (see Task Tier → Model Selection table)
5. Update `templates/TOOLS_REGISTRY.md` Agent-to-Tool Matrix if new tools are needed
6. Update the planner's awareness of the new agent (if needed)
7. Update `workflow/run-pipeline.mjs` `AGENT_TIER_MODELS` map with the new agent's tier
8. Configure the model in opencode settings

### Model Selection Checklist for New Agents

When selecting models for a new agent, verify:

- [ ] The model is available on the stated provider (check provider documentation)
- [ ] The model ID is correct (`provider-id/model-id` format)
- [ ] The tier matches the agent's task complexity (don't put a Budget agent on a Premium model)
- [ ] The Go model has enough capacity for expected usage (check limits: $12/5hr, $30/week, $60/month)
- [ ] Fallback models exist for all three providers
- [ ] The pipeline runner's `AGENT_TIER_MODELS` map is updated

---

## Cron Mode — Agent Behavior Differences

When the project is running in **cron mode** (`runtime/PROJECT_MODE.json` → `"mode": "cron"`), agents behave differently than in orchestrated mode:

### Key Differences

| Aspect | Orchestrated Mode | Cron Mode |
|--------|-------------------|-----------|
| **Planning** | AI generates `pipeline/PLAN.md` with tasks | Human defines steps in `cron/PIPELINE_DEF.yml` |
| **Agent context** | Agent receives full plan context, runtime state files, dependency graph | Agent receives only the step's `description` field as its task prompt |
| **State files** | `runtime/STATE.md`, `runtime/PROGRESS.md`, `runtime/TODO.md` | `runtime/cron/STATE.json`, `runtime/cron/HISTORY.json` |
| **Session isolation** | Agents may share context across related tasks | Every step gets a fresh, isolated session |
| **Artifacts** | Written to `deliverables/` per plan output specs | Written to `runtime/cron/` (ephemeral) or `deliverables/` (persistent) |
| **Runner** | `workflow/run-pipeline.mjs` | `workflow/cron-pipeline.mjs` |
| **Repetition** | Runs once (plan → execute → done) | Runs on a schedule (interval or cron expression), forever |

### Which Agents Can Be Used in Cron Steps

Any execution agent can be assigned to a cron step via the `agent` field in `PIPELINE_DEF.yml`:

- `content-writer`, `developer`, `seo-specialist`, `data-analyst`, `social-media-manager`, `devops-engineer`, `qa-engineer`, `product-manager`, `ui-ux-designer`, `image-creator`, `video-creator`
- `general` — the default general-purpose agent (good for multi-skill tasks)

Pipeline agents (`requirements-completer`, `granular-project-planner`, `planner-audit-reviewer`, `plan-refiner`, `project-supervisor`, `meta-learning-strategist`, `workflow-orchestrator`, `meta-evaluator`) are **NOT** used in cron mode.

### Template Variables Available in Cron Mode

Cron pipeline definitions support these template variables in any string field:

| Variable | Example | Description |
|----------|---------|-------------|
| `{{run.id}}` | `abc123-def456` | Unique ID for the current run |
| `{{run.index}}` | `17` | Sequential run counter (1, 2, 3, ...) |
| `{{run.date}}` | `2026-04-16` | ISO date of run start |
| `{{run.time}}` | `2026-04-16T09:00:00Z` | ISO timestamp of run start |
| `{{env.VAR}}` | `{{env.HOME}}` | Process environment variable |
| `{{secrets.VAR}}` | `{{secrets.API_KEY}}` | Project secret from `runtime/.project_env` |
| `{{output.STEP_ID.artifact}}` | `{{output.step_1.artifact}}` | File path of a prior step's output |
| `{{steps.STEP_ID.outputs.FIELD}}` | `{{steps.step_1.outputs.title}}` | Read a JSON field from a prior step's output file |

### Secrets Management

Project secrets are stored in `runtime/.project_env` as a flat JSON object:

```json
{
  "BUFFER_ACCESS_TOKEN": "your-token-here",
  "PEXELS_API_KEY": "your-key-here"
}
```

- This file is NOT committed to version control (listed in `.gitignore`)
- Use `{{secrets.KEY_NAME}}` in pipeline definitions to reference these values
- Fallback: if a key is not found in `.project_env`, the runner checks `process.env`

### Writing Step Descriptions for Cron Agents

Since cron agents receive ONLY the step `description` as context (no plan, no state files), descriptions must be **self-contained and specific**:

✅ **Good**: "Read `runtime/cron/blog_post.json` and create an Instagram caption. Save output to `runtime/cron/ig_post.json` as JSON with keys: caption, image_url, alt_text."

❌ **Bad**: "Create social media content based on the latest blog post." (Which blog post? What format? Where to save?)
