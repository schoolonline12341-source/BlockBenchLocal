# Skill: systematic-debugging (when something is wrong)

Pattern: obra/superpowers `systematic-debugging` + `verification-before-
completion`, adapted to the forge. **Mandatory whenever a check fails, an
export looks wrong, or a tool errors.** Band-aids are forbidden.

## Phase 1 — REPRODUCE (make it fail on demand)

- Get the smallest failing case: which exact tool + args? Reproduce it via
  REST/MCP/CLI (any transport — same CDI container).
- Capture the raw response: error string, `validate_model` errors/warnings,
  `check_pack` verdict. No paraphrasing — quotes and numbers only.

## Phase 2 — LOCALIZE (which layer?)

Walk the pipeline in order and stop at the first red light:

```
args/schema  →  tool handler  →  session state  →  bbtool (validate/geo/pack)
→  sandbox (path/shell)  →  transport (HTTP/MCP)  →  file on disk
```

Fast probes:
- `model_info` / `bone_list` / `cube_list` / `anim_list` — is the state what
  you think it is? (Half of all bugs are a missing bone, a wrong parent, a
  suffix-mismatched animation name, or a session that was replaced by a
  later import.)
- `audit_tail {"limit":20}` — what actually ran, in what order, which failed?
- `fs_read` the exported `.geo.json` — does the *file* disagree with the
  *session*? (Then it's export/serialization, not modeling.)

## Phase 3 — ROOT CAUSE (one sentence, with evidence)

State the single root cause in one sentence, with the line/field/number that
proves it. If you can't state it, you haven't found it — keep probing.
Common real causes, in order of frequency:

1. wrong/missing argument (`req_str` error text tells you the field),
2. animation identifier mismatch (suffix vs full `animation.<geo>.<name>`),
3. parent bone typo → orphan reference → validate error,
4. floating geometry (min_y ≠ 0) → not grounded,
5. coplanar faces with equal inflate → z-fighting warning,
6. path outside `allowed_roots` → jail refusal (working as intended),
7. tool disabled by config → `status` shows it in `disabled_tools`.

## Phase 4 — FIX + REGRESSION (then prove it)

- Fix the root cause, not the symptom. If the fix is in a tool, add/extend a
  unit test (`cargo test --offline`) so it can't come back.
- Re-run the FULL ladder: `validate_model` → `model_score` →
  `check_pack` on a fresh export. One green check proves nothing.
- Log it: `research_append {hypothesis:"…", action:"…", before, after,
  verdict:"kept"}` — even bug fixes are experiments.

## Verification-before-completion (the exit gate)

Before you tell anyone "done":

1. `validate_model` → `valid: true`, zero errors.
2. `model_score` → meets the threshold you set in brainstorming.
3. Fresh `export_bbmodel` + `export_bedrock` + `pack_mcaddon` + `check_pack`
   → verdict ok. Artifacts on disk, re-read, not memory.
4. `render_svg` viewed (or its size sanity-checked) — eyes on it.
5. `audit_tail` — no hidden failures you glossed over.

If any step fails, you are back at Phase 1. "Looks fine" is not a check.
