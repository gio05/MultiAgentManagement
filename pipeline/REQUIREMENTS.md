# REQUIREMENTS (STRICT + EXTENSIBLE FORMAT)

> RULES:
> - ALL required fields MUST be filled
> - Use "<TBD>" if unknown and auto-derivation is impossible
> - DO NOT remove base sections (1-8)
> - Additional sections are allowed ONLY under section 9
> - Lists MUST contain at least 1 item unless explicitly optional
> - DO NOT leave empty values

---

## 1. Project Overview

- [ ] **project_name**: 
- [ ] **project_goal**: 
- [ ] **project_type**: 

---

## 2. Scope Definition

### In Scope (MIN 1)

- [ ] 

### Out of Scope (MIN 1)

- [ ] 

---

## 3. Core Requirements

### Functional Requirements (MIN 1)

- [ ] FR1: 
- [ ] FR2: 

### Non-Functional Requirements (MIN 1)

- [ ] NFR1 (): 
- [ ] NFR2 (): 

> **FR/NFR ID Rules**:
> - FRs numbered sequentially: FR1, FR2, FR3, ...
> - NFRs numbered sequentially: NFR1, NFR2, NFR3, ...
> - Each ID is unique and permanent -- do not renumber after creation
> - Category in parentheses for NFRs: performance, scalability, quality, security, reliability, etc.
> - These IDs are used by the downstream planner for task-to-requirement traceability

---

## 4. Execution Context

- [ ] **repo_path**: 
- [ ] **programming_language**: 
- [ ] **tools_stack**: 
- [ ] **execution_permissions**: 

### tools_stack Format

Each tool MUST follow this format:
`<tool_name> (<purpose>) [<access_method>] {<status>}`

Where:
- `tool_name`: Specific tool name (NOT a category)
- `purpose`: What it's used for in this project
- `access_method`: API | CLI | dashboard | web_ui | SDK
- `status`: available | to_validate | TBD

Example:
```
- Umami (web analytics) [API/dashboard] {available}
- Buffer (social media scheduling) [API] {available}
- WordPress (blog CMS) [web_ui/API] {to_validate}
- <TBD: keyword research tool> (SEO keyword data) [API/web_ui] {TBD}
```

### execution_permissions Format

Permissions MUST be per-service, not generic:
```
- Filesystem: read, write (project workspace)
- <Service 1>: <read|write|admin> (<auth method: API key | OAuth | direct access>)
- <Service 2>: ...
```

---

## 5. Constraints & Assumptions

### Constraints (MIN 1)

- [ ] 

### Assumptions (MIN 1)

- [ ] 

> Assumptions should be specific enough that they can be validated as true/false
> during project execution.

---

## 6. Open Questions (OPTIONAL)

> Rules for Open Questions:
> - ONLY include questions that genuinely cannot be answered from available context
> - If a question IS answered elsewhere in this document, REMOVE it from this section
> - Each question should note WHERE the answer is expected to come from
> - This section MAY be empty if all questions were resolved during requirements gathering

---

## 7. Project Size Estimation (MANDATORY)

- [ ] **size**: 

- [ ] **justification**:
  - [ ] estimated_scope:  -- 
  - [ ] complexity:  -- 
  - [ ] unknowns:  -- 
  - [ ] reasoning: 

> Size guide:
> - XS: Single task, <1 day, minimal complexity
> - S: Few tasks, 1-3 days, low complexity
> - M: Multiple task groups, 1-2 weeks, moderate complexity
> - L: Multiple phases, 2-8 weeks, high complexity, multi-tool integration
> - XL: Enterprise-scale, 2+ months, very high complexity, multiple teams/systems

---

## 8. Validation Checklist (MUST PASS ALL)

- [ ] No field contains empty values (only "<TBD>" allowed for unknowns)
- [ ] All required fields in sections 1-7 are filled
- [ ] No section is empty (except Open Questions which is optional)
- [ ] No vague terms (e.g., "some", "maybe", "etc.", "various tools")
- [ ] All requirements (FR/NFR) are actionable and testable
- [ ] All FR/NFR have sequential IDs (FR1, FR2, ... / NFR1, NFR2, ...)
- [ ] Scope boundaries are clear (In vs Out with no overlap)
- [ ] Size includes full justification (no "<TBD>" in reasoning)
- [ ] tools_stack uses structured format with specific tool names
- [ ] execution_permissions are per-service, not generic
- [ ] Open questions do NOT duplicate information from other sections
- [ ] KPI targets include measurement method and feasibility notes

---

## 9. Additional Sections (OPTIONAL)

### Success Metrics & KPIs

For each KPI:
- **Metric**: 
- **Target**: 
- **Measurement**: 
- **Baseline**: 
- **Feasibility**: 

### Technical Integration Points

For each integration:
- **Service**: 
- **Data flow**: 
- **Requirements**: 

### Domain-Specific Context



---

## 10. Revision History

| Version | Date | Author | Changes | Sources Used |
|---------|------|--------|---------|-------------|
| 1.0 | | requirements-completer | Initial requirements | |
