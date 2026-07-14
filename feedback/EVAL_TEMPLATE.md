# 📊 AGENT OUTPUT EVALUATION REPORT

> **Template Version**: 1.0
> **Usage**: The meta-evaluator copies this template when creating a new evaluation report.
> **Output Location**: `feedback/<AGENT_NAME>/EVAL_<ARTIFACT_NAME>_<YYYY-MM-DD>.md`

---

## Meta
- **Evaluated Agent**: <agent name>
- **Artifact Evaluated**: <file path>
- **Evaluation Date**: <YYYY-MM-DD>
- **Evaluator**: Meta-Evaluator Agent

---

## 1. Evaluation Contract

<Summary of what the producing agent was supposed to produce, based on its contract at `.opencode/agent/<name>.md`>

### Required Outputs
<What artifacts must the agent produce?>

### Quality Rules
<What behavioral rules constrain output quality?>

### Validation Criteria
<What must be true before the agent considers itself done?>

---

## 2. Structural Compliance

**Score**: COMPLIANT | PARTIALLY COMPLIANT | NON-COMPLIANT

<Details: Are ALL mandatory sections present? Is the format consistent with the agent's specification? Are required fields populated?>

---

## 3. Completeness Assessment

**Score**: Complete | Mostly Complete | Incomplete

<Does the output cover ALL inputs? Are there gaps?>

### Gaps Found

```
GAP: <what is missing>
EXPECTED: <what should be there based on contract>
IMPACT: <what downstream effect this gap causes>
```

---

## 4. Quality Assessment

| Dimension | Score | Summary |
|-----------|-------|---------|
| Clarity | Excellent / Good / Adequate / Insufficient / Poor | |
| Accuracy | Excellent / Good / Adequate / Insufficient / Poor | |
| Actionability | Excellent / Good / Adequate / Insufficient / Poor | |
| Consistency | Excellent / Good / Adequate / Insufficient / Poor | |
| Depth | Excellent / Good / Adequate / Insufficient / Poor | |
| Downstream Readiness | Excellent / Good / Adequate / Insufficient / Poor | |

---

## 5. Findings

### Critical Findings

```
FINDING-<N>:
  Severity: CRITICAL
  Dimension: <quality dimension>
  Location: <exact section, task ID, or line reference>
  Issue: <precise description>
  Evidence: <quote or reference from the output>
  Impact: <what goes wrong if not fixed>
  Recommendation: <specific, actionable fix>
```

<findings or "None">

### Major Findings

<findings or "None">

### Minor Findings

<findings or "None">

### Suggestions

<findings or "None">

---

## 6. Strengths

<What the agent did well — effective patterns worth preserving, areas exceeding expectations>

---

## 7. Overall Assessment

- **Overall Quality**: Excellent / Good / Adequate / Needs Improvement / Unacceptable
- **Contract Compliance**: Fully Compliant / Mostly Compliant / Partially Compliant / Non-Compliant
- **Downstream Ready**: Yes / Yes with minor fixes / No — requires rework
- **Critical Findings**: <count>
- **Major Findings**: <count>
- **Verdict**: APPROVED / APPROVED WITH CONDITIONS / REWORK REQUIRED

---

## 8. Prioritized Improvement Actions

<Ordered list of the most impactful improvements, starting with critical fixes>

1. **[CRITICAL]** <action>
2. **[MAJOR]** <action>
3. **[MINOR]** <action>

---

## 9. Feedback for Producing Agent

<Direct, constructive message to the producing agent summarizing what to fix and what to preserve>
