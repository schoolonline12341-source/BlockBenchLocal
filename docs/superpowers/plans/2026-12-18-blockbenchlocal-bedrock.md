# BlockBenchLocal: Bedrock-Only Review & Improvement Plan

**Target repository:** [schoolonline12341-source/BlockBenchLocal](https://github.com/schoolonline12341-source/BlockBenchLocal/tree/arena/7a85dd6f-blockbenchlocal)  
**Branch:** `arena/7a85dd6f-blockbenchlocal`  
**Review date:** 2026-12-18 (Europe/Rome)  
**Scope:** Minecraft **Bedrock Edition entity authoring and `.mcaddon` output only**. This plan does not propose Java Edition, Hytale, free-mesh, or general-purpose Blockbench changes, except where a shared security fix is necessary.

> **Review boundary:** This is a source-based review of the public branch and its documentation. I did not clone the repository or run its test commands here. The branch’s latest visible Forge commit, `87e4e39`, reports 76/76 Forge E2E assertions, 32/32 Forge unit tests, and zero warnings; treat those as the commit’s reported results, not as tests independently rerun for this review.

## Executive summary

The supplied link **does** point to the exact Rust `bedrock-forge` project described earlier: it has a pure-Rust CDI registry, port `127.0.0.1:8000`, a 44-tool Forge surface, the 75-tool Node Blockbench bridge, `forge.config.json`, `render_svg`, `pack_mcaddon`, and `check_pack`. My earlier preliminary report saying no matching repository existed was wrong because the repository URL had not yet been supplied. This document supersedes that conclusion.

The repository already has a strong headless Bedrock foundation: `forge/` shares `bbtool/` validation/export/packing code; the model workflow is exposed through CLI, MCP, and HTTP; Bedrock skills and a research ledger exist; CDI invocation tracing and shell process-group timeout handling have been added.

**The next improvements should not be “add more tools.” They should be:**

1. **Close the HTTP control-plane exposure** before treating the service as safe for AI-only operation.
2. **Make “valid / ready to pack” mean what the agent thinks it means.** The existing 15-axis OBB check is real, but its findings are warnings, the hard `valid` bit ignores them, and the score does not include OBB overlap.
3. **Make Bedrock pack generation explicit and testable.** The current packer builds a useful basic add-on, but animation scheduling is inferred from clip names and the entity behavior/render configuration is mostly fixed-template.
4. **Do not call the current SVG a visual-quality gate.** It is a fast structural preview; it does not render textures or animation and does not apply cube/bone rotations.
5. **Keep Superpowers, autoresearch, and CAI as methods—not slogans.** The branch has started this work; the next step is enforcing it at the gates and recording reproducible evidence.

The practical target is a **Bedrock-only, headless, deterministic pipeline with strict structural gates, an explicit pack spec, preview evidence, and a human release gate**—not an unsupported claim that headless tooling is categorically better than Blockbench at art or visual quality.

---

## 1. Correction and claim-by-claim verdict

| Claim from the original description | Verdict for this repository | What the branch actually has / correction |
|---|---|---|
| “There is no matching Rust CDI `bedrock-forge` project.” | **False for the supplied URL.** | The branch includes `forge/`, `forge/src/cdi.rs`, a top-level `forge.config.json`, and the documented service on `127.0.0.1:8000`. The relevant implementation is in [`forge/README.md`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/README.md), [`forge/src/cdi.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/cdi.rs), and [`forge.config.json`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge.config.json). |
| “Forge is Rust CDI on port 8000; 44 tools vs the Node engine’s 75.” | **Confirmed in the branch documentation.** | Forge documents 44 tools and a bridge to the 75-tool Node engine. Tool count is not quality; the Bedrock profile should expose a small, safe, task-specific subset. |
| “The server uses `MCP_AUTH_TOKEN`.” | **Wrong variable for Forge.** | Forge reads `FORGE_AUTH_TOKEN`; `MCP_AUTH_TOKEN` is used by the separate Node Studio/MCP server. See [`forge/src/config.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/config.rs) and the [AI quickstart](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/AI_QUICKSTART.md). |
| “Call `svg_preview`, `check_addon`.” | **Names do not match this repo.** | The Forge tools are `render_svg` and `check_pack`; `pack_mcaddon` is present. Use the real tool names from [`forge/README.md`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/README.md). |
| “The Model Doctor does 15-axis OBB SAT, ground contact, and Z-fighting checks.” | **Mostly confirmed, with important limits.** | [`bbtool/src/validate.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/validate.rs) implements 15-axis OBB SAT and reports bounds, overlap, ground, and coplanar-plane findings. The current geometry check is based on the model’s **rest pose**; it does not sample animated poses. OBB overlap, ground deviation, Z-fighting, missing animation bones, and ungrouped cubes are warnings—not all hard errors. |
| “The current SVG preview is enough to inspect quality headlessly.” | **Not for visual sign-off.** | [`forge/src/render.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/render.rs) draws an SVG schematic. It projects raw cube `from`/`to` corners, labels bones/cubes, and colors by name; it does not render the texture or animation and does not apply element or bone rotation transforms. Keep it as a fast geometry diagnostic, not a visual pass gate. |
| “`pack_mcaddon` creates a complete Bedrock pack.” | **It creates a useful basic RP+BP pack; ‘complete’ needs a profile.** | [`bbtool/src/pack.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/pack.rs) generates manifests, geometry, texture, client entity, render controller, animation file (if present), server entity, language files, and a basic loot table. It currently uses a single default material/texture/render-controller setup, a generic behavior template, and name-based animation scheduling. |
| “The automatic research loop is in place.” | **Started; not yet a trustworthy experiment harness.** | [`forge/src/tools/research.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/tools/research.rs) provides a fixed-weight `model_score`, append-only JSONL entries, and a report. The playbook describes ~5-minute experiments, but the tool does not enforce the timebox, fingerprint, validator version, or whether `kept` is justified by the numbers. |

---

## 2. What is already good—and should be retained

### Bedrock-first headless core

- `forge/` is documented as a zero-external-crate Rust service, with CLI, MCP, REST/HTTP, skills, and one CDI registry.
- Forge reuses `bbtool/` for `.bbmodel` parsing, Bedrock geometry/animation compilation, validation, pack creation, and package checks. This is the right place to keep the Rust Bedrock behavior canonical.
- The core workflow is already Bedrock-shaped: `model_create` / `import_bbmodel` → bones and cubes → UV/texture → animation → `validate_model` → `export_bedrock` / `pack_mcaddon` → `check_pack`.
- The tools are typed and carry JSON Schemas; tool invocation is routed through the CDI container rather than duplicated per transport.

### Useful engineering foundations already present

- The validator has real 15-axis OBB math, UUID/outliner checks, bounds, and a report with structured findings.
- `check_pack` is more than “ZIP opens”: [`bbtool/src/check.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/check.rs) checks pack structure, manifest UUID uniqueness and RP dependency, client/server entity identifiers, geometry/texture/animation references, and render-controller names.
- The latest Forge commit metadata reports new brainstorming/planning and debugging skills, a single score and research ledger, CDI-level audit tracing, default shell deny patterns, and a fix that kills a shell process group on timeout. See [commit `87e4e39`](https://github.com/schoolonline12341-source/BlockBenchLocal/commit/87e4e39e437fa869d1ee2f92c1083b2c01ec2063).
- The repo already documents limitations honestly: the shell jail is workspace discipline, not an OS container; the comparison score is structural, not pixel/visual; and the SVG renderer is headless. Preserve this honesty.

### Methodology fit

- **Superpowers:** The repo has a brainstorming/planning skill and a check-first build loop. Extend this with RED-first regression tests, small tasks, systematic root-cause debugging, and fresh verification before “done.” [Superpowers](https://github.com/obra/superpowers)
- **autoresearch:** The repo has the beginnings of a single-metric loop and append-only ledger. Add reproducible fingerprints and enforce keep/discard rules. [autoresearch](https://github.com/karpathy/autoresearch)
- **CAI:** CDI is a good single choke point for tool tracing. Borrow layered guardrails, auditability, budgets, and HITL—not the whole security framework or an archived production dependency. [CAI architecture](https://aliasrobotics.github.io/cai/cai_architecture/)

---

## 3. Verified gaps and risks

### P0 — HTTP control plane is too permissive for an “AI-only” service

The source reviewed in [`forge/src/http.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/http.rs) shows:

- Responses set `Access-Control-Allow-Origin: *`.
- `authorized()` accepts every request when no token is configured.
- A token can be passed in a query string, which is easier to leak through URLs, history, logs, or referrers than a header.
- I did not find an Origin/Host allowlist in the HTTP request handler.
- The repository’s current root [`forge.config.json`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge.config.json) has no `auth_token`, no `shell` section, `disabled_tools: []`, and the `bb` bridge enabled. In [`forge/src/config.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/config.rs), the default shell is enabled.
- `shell_exec` runs `/bin/sh -c` as the current user. Deny-substrings, a scrubbed environment, a jailed working directory, capped output, and a timeout are useful defenses, but they are not an OS sandbox. The docs correctly say this in [`forge/skills/sandbox-and-safety.md`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/skills/sandbox-and-safety.md).

**Why this matters:** binding to loopback prevents ordinary remote network access, but it is not equivalent to isolation from local processes or every browser-to-loopback scenario. With no token, HTTP tool calls are authorized; the current permissive CORS policy makes this worth treating as a high-priority local attack surface. Do not expose the HTTP service to an untrusted network or treat “127.0.0.1” as a complete security boundary.

**Fix before wider AI-only HTTP use:**

1. Prefer **stdio MCP** (`forge mcp`) for local agent control; do not start the HTTP server if the agent does not need it.
2. In a Bedrock-only profile, set `shell.enabled=false` and disable `shell_exec`, `bb_tools`, `bb_call`, and `bridge_call` unless an explicitly approved task needs them.
3. For HTTP mode, require a token for every mutating/API/file route even on loopback. Read it from `FORGE_AUTH_TOKEN`; do not use `MCP_AUTH_TOKEN` for Forge.
4. Remove query-string token support; accept the existing header or a standard Authorization header only.
5. Remove wildcard CORS. Permit only an explicit same-origin dashboard origin; reject unexpected `Origin` and `Host` values. Allow missing `Origin` for native MCP clients where appropriate.
6. Refuse **any non-loopback bind without a token**. Disabling only `shell_exec` is not enough when remote clients can still mutate models and packages.
7. Add a connection/thread cap and tighter request-body limits for the local HTTP service.

### P0 — The model validation pass bit is weaker than the tool description implies

In [`bbtool/src/validate.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/validate.rs):

- `ValidationReport::is_valid()` is currently `errors.is_empty()`.
- OBB overlaps, ground-plane deviation, coplanar findings, missing animation bones, and ungrouped elements are currently added to `warnings`.
- `obb_penetration()` implements the 15-axis static OBB test, but the report is produced from one rest-pose transform per element; animation keyframes are not sampled.
- The ground check uses a tolerance (`abs(min_y) <= 0.75`) and treats a model with no bounds as grounded. Grounding should be an entity-specific requirement, not a universal law for flying, hanging, or floating entities.
- `model_score` does not include `obb_overlaps`, UV bounds/overlaps, missing animation bones, or whether the animation actually plays. It rewards the presence of structure (bones/cubes/texture/clip/keyframe), so it is not yet a sufficient “quality” metric.

**Fix:** separate `valid` from `ready_for_pack`; return per-rule severity, stable rule IDs, affected element/bone, and `not_checked` explicitly. A pack gate should fail on hard Bedrock errors, not merely on an empty `errors` array that ignores warnings. Make overlap, ground, and Z-fighting policy configurable by the model spec so intentional layered cubes and non-grounded entities are not “fixed” destructively.

### P1 — The score and ledger can record a story instead of an experiment

`model_score` in [`forge/src/tools/research.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/tools/research.rs) uses fixed component weights, but it is primarily a presence/sanity score. `research_append` accepts the caller-supplied before/after and verdict; the record does not currently prove which model was scored or which validator/version produced the number. The ~5-minute timebox lives in prose in [`forge/skills/forge-playbook.md`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/skills/forge-playbook.md), not an enforced runner.

**Fix:** keep one ledger (`output/forge/experiments.jsonl`) and record `baseline_sha256`, `candidate_sha256`, `validator_version`, `target_profile`, `elapsed_ms`, `score_before`, `score_after`, gate results, and artifact hash. Reject or mark `inconclusive` any `kept` record whose hard gates failed or score did not improve. Make comparisons only across the same fixture and Bedrock target profile. Keep a human stop/review boundary; don’t translate autoresearch’s “keep going” into unlimited pack/install/deploy autonomy.

### P1 — The packer is useful, but its defaults are not a general entity contract

[`bbtool/src/pack.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/pack.rs) currently:

- emits one `default` texture/material and one render controller;
- uses a generic server-entity template (fixed health, movement, navigation/behavior defaults);
- derives animation aliases from clip names, adds a special `query.modified_move_speed > 0.05` condition for names containing “walk” or “move,” and schedules only the first non-walk clip as a default animation;
- uses hard-coded file format/min-engine values (including a manifest minimum of 1.20.0); and
- uses a fallback 1×1 PNG when a texture is absent.

The packer does not itself run `validate_model` on the exact source before writing the pack. In [`forge/src/tools/io.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/tools/io.rs), `pack_mcaddon` saves the session and calls the packer; `check_pack` is a separate subsequent tool. That separation makes it possible to ship a pack without running the check ladder.

`check_pack` already validates important references, but [`bbtool/src/check.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/check.rs) mainly checks that animation identifiers exist and that client-entity references resolve. It does not yet prove every animation alias is scheduled in `scripts/animate`, validate the contents of render-controller geometry/material/texture expressions, validate locator references, or run the emitted behavior/render/animation files against a Bedrock runtime.

**Fix:** introduce a versioned, explicit internal `BedrockPackSpec`; do not infer animation policy or entity gameplay from names. Validate the source, compile to a staging directory, package, run `check_pack` on the exact output, and only then atomically publish the `.mcaddon`. Make fallback textures opt-in and prominent in the report.

### P1 — SVG and structural similarity are not visual truth

- `render_svg` does not apply cube rotation or parent-bone transforms, and it does not draw UVs, textures, or animated poses. It is useful for a fast rough silhouette/pivot check, but not a visual sign-off.
- `compare_models` explicitly reports structural similarity (names, bounds, clip names), not image similarity. Its score should not be presented as visual fidelity.

**Fix:** keep `render_svg` fast and label its limitation in every result. Add a second, transform-correct Bedrock preview path that consumes the **compiled geometry** and textures and can render 4 views plus representative animation frames. Use the existing offline viewer/Blockbench render bridge as an optional QA path if full texture rendering cannot remain zero-GUI. A failed/unavailable preview must produce `visual_status: not_checked`, never “pass.”

### P2 — Bedrock features named in the original proposal are only partially present

- `cube_mirror` mirrors cubes; it does not mirror an entire bone subtree, its pivots, animation tracks, or locators.
- `bbtool/src/geo.rs` exports cubes to geometry but currently skips non-cube elements such as locators. Add first-class locator data and export/round-trip tests before advertising attachment locators.
- The packer has a single default render setup; it does not implement a general multi-texture/emissive variant table.
- There are no explicit typed animation-binding presets in the Forge toolset; name-based scheduling is a fragile substitute.

**Fix:** build these features from declarative Bedrock specs and test them against pinned vanilla/example fixtures—not as arbitrary free-form JSON macros.

---

## 4. Bedrock-only target pipeline

Use this as the improved agent workflow; make the gates enforceable in code, not just in `AGENTS.md` or a skill document.

```text
1. SPEC      target Bedrock profile, entity type, texture size, rig/animation goals,
             ground policy, expected overlap policy, and definition of “done”
2. STUDY     import a reference .bbmodel/.geo.json/.animation.json when supplied;
             record baseline fingerprint and do not invent missing requirements
3. BUILD     bones/pivots → cubes → UV pack → texture → animation tracks → locators
4. CHEAP     after edits: finite values, bounds, unique names/IDs, UV canvas fit,
             valid parent refs; return targeted fixes, do not run full render every time
5. GATE A    strict Bedrock validation on the current model and sampled animation poses
6. COMPILE   export Bedrock geometry/animations/texture to a staging directory
7. PACKAGE   build RP+BP from explicit BedrockPackSpec; validate exact inputs first
8. GATE B    check_pack on the emitted .mcaddon; verify all cross-pack references
9. PREVIEW   transform-correct front/side/top/iso + animation contact sheet;
             human/vision review where visual quality matters
10. RELEASE  human approves distribution/install/deploy; record hashes and test output
```

### Gate A: strict, policy-aware model validation

Recommended rules, reported with stable IDs and `error | warning | info | not_checked`:

- **Data integrity:** finite coordinates/rotations/scales/inflate; positive allowed dimensions; unique bone/cube names and UUIDs; no orphan outliner refs; no invalid/cyclic parent chains; animation tracks target known bones.
- **Bedrock structure:** model format is Bedrock; geometry identifier is valid; all cubes map to a bone; format/version fields are supported by the chosen profile; keyframe times and animation lengths are finite and valid.
- **UV/texture:** every UV rectangle is finite, inside the declared texture dimensions, and non-overlapping unless explicitly allowed; texture dimensions match the geometry declaration; PNG decodes successfully.
- **Geometry:** 15-axis OBB test at rest plus sampled poses; classify allowed/intentional overlaps instead of blindly deleting them; report penetration depth and exact time/frame. Detect degenerates and likely Z-fighting separately.
- **Ground policy:** `grounded`, `floating`, `hanging`, or `custom`; only apply Y=0 as a blocking rule when the spec asks for it. Return “not applicable” for flying models rather than a fake pass.
- **Animation coverage:** sample every key time plus interval midpoints at minimum. For a fixed validation budget, increase sampling only when motion/rotation change is large. State the sampling policy in the report.

**Important:** a geometric overlap can be intentional (eyes, armor, layered body parts), and Bedrock entities are not all grounded. Use an explicit per-model allowlist/role policy rather than treating every overlap or nonzero `min_y` as a broken model.

### Gate B: exact pack cross-check

Retain and extend `check_pack`; do not replace its useful existing checks. Before output is marked `ready` verify:

- RP and BP archives both exist; manifests parse; UUIDs are valid and unique; BP dependency points to the RP header UUID; target/min engine versions are allowed by the selected profile.
- Client and server entity identifiers match and have the required namespace.
- Each referenced geometry, texture, animation, and render controller exists in the correct pack.
- Every render-controller reference resolves internally: geometry/material/texture aliases exist and their expressions are valid for the selected profile.
- Every animation alias resolves to an animation definition **and** is actually scheduled through `scripts/animate` or an animation controller.
- Every animation bone/channel exists in the geometry; locators, particles, held-item/leash references agree across geometry and entity JSON.
- Texture files have valid IHDR/IDAT, dimensions consistent with geometry, and any required variant/emissive assets are present.
- Output is written to a temporary path, checked, and atomically moved into the export directory only on success.

A green `check_pack` should mean “structurally coherent for the selected Bedrock profile,” not “proven to work in every Bedrock release.” Keep an in-game smoke test on a pinned Bedrock version as a separate release check.

---

## 5. Bedrock feature design (small, explicit, testable)

### A. Versioned `BedrockPackSpec`

Add an internal spec consumed by `pack_mcaddon`; do not make the LLM hand-author final pack JSON. Example **concept** (not the current tool schema):

```json
{
  "profile": "bedrock-entity",
  "target": {
    "min_engine_version": [1, 20, 0],
    "geometry_format": "1.12.0",
    "animation_format": "1.8.0"
  },
  "entity": {
    "identifier": "example:frost_wolf",
    "display_name": "Frost Wolf",
    "behavior_template": "passive_ground_mob"
  },
  "render": {
    "geometry_alias": "default",
    "material_alias": "default",
    "texture_variants": [
      { "name": "default", "texture": "textures/entity/frost_wolf" }
    ]
  },
  "animation_bindings": [
    { "alias": "idle", "animation": "animation.frost_wolf.idle", "mode": "always" },
    { "alias": "walk", "animation": "animation.frost_wolf.walk", "mode": "query_blend", "query": "query.modified_move_speed" }
  ],
  "ground_policy": "grounded",
  "allowed_overlap_groups": [],
  "uuid_seed": "frost-wolf-pack-v1"
}
```

The exact values must be chosen from a supported Bedrock-version matrix and checked against official Bedrock docs. The hard-coded versions visible in the current code are historical output choices, not proof of compatibility with every current/future client.

### B. Explicit animation bindings and presets

Add typed operations such as `animation_bind` and parameterized presets (`walk`, `idle_breath`, `look_at`) that emit **both** the animation definition and the client-entity wiring. Never infer the whole schedule from substring matching clip names.

- `walk`: bind via a documented speed query (for example `query.modified_move_speed`) using the chosen Bedrock pattern.
- `idle_breath`: bounded amplitude and period; avoid injecting arbitrary expression strings from untrusted inputs.
- `look_at`: validate the query/animation approach against a pinned vanilla fixture and target version; do not assume a query name alone makes the animation active.
- Check that every alias in `description.animations` is used by `scripts/animate` or a controller, and every emitted animation file key matches exactly.

See [Bedrock animations](https://bedrock.dev/docs/stable/Animations), [Bedrock entity resource-pack guide](https://wiki.bedrock.dev/entities/entity-intro-rp), and [Molang reference](https://bedrock.dev/docs/1.18.0.0/1.18.31.4/Molang).

### C. Full rig mirroring and Bedrock locators

Add a subtree operation (for example `bone_mirror_subtree`) that mirrors:

- bone hierarchy and pivots;
- cube bounds, cube pivots, rotations, and UV offsets;
- keyframe channels/values with tested sign conventions;
- locator positions and left/right naming.

Test X convention against known vanilla Bedrock geometry and Blockbench import/export fixtures. Keep the current `cube_mirror` as the simpler cube-only operation; do not silently change its behavior.

Add locator data as a first-class model type, export it in the Bedrock bone structure, and round-trip it through `import_geo` / `export_bedrock`. Validate locator names against actual entity particle/item/leash references; names such as `mouth_particle` or `right_hand_item` are conventions, not universal engine IDs.

### D. Variants, emissive assets, behavior templates

Extend the pack spec with explicit texture/material variants and optional emissive masks. The render-controller builder should generate references from that typed table and `check_pack` should resolve the whole reference graph. Keep a basic default template for examples, but let callers choose a behavior template (or “render-only”) rather than silently giving every entity the same health/movement/AI defaults.

### E. Compatibility and conformance

Pin a target Bedrock release/profile in tests. Keep a golden fixture suite for at least: simple static mob, animated mob, rotated bones, mirrored limbs, per-face UV, multiple texture variants, locators, and intentional overlaps. Reuse the same fixtures to compare the Rust `bbtool` path with the Python `mobkit` Bedrock validator/packager so the two Bedrock pipelines do not drift silently.

---

## 6. Secure Bedrock profile (using the actual Forge config format)

The root config format is top-level `host`, `port`, `allow_non_loopback`, `shell`, `disabled_tools`, and `bridges`; it is **not** the generic nested `server` schema from the earlier draft. A separate strict profile can look like this:

```json
{
  "host": "127.0.0.1",
  "port": 8000,
  "allow_non_loopback": false,
  "session_path": "output/.forge-session.json",
  "export_dir": "output/forge",
  "skills_dir": "forge/skills",
  "shell": {
    "enabled": false,
    "timeout_ms": 15000,
    "max_output_bytes": 65536
  },
  "disabled_tools": [
    "shell_exec",
    "bb_tools",
    "bb_call",
    "bridge_call"
  ],
  "bridges": [
    {
      "name": "bb",
      "enabled": false,
      "command": ["node", "scripts/call-tool.mjs"],
      "cwd": ".",
      "timeout_ms": 60000
    }
  ]
}
```

This is a **strict native Forge profile**: it keeps the Rust Bedrock tools and disables shell and external bridges. It is a safer default, but it does **not** fix the HTTP CORS/auth findings by itself. Until those code-level fixes land, prefer stdio MCP (`forge mcp`). If using HTTP after hardening, provide `FORGE_AUTH_TOKEN` through the environment and send it in a request header; do not put a real token in a config committed to Git.

**Do not copy** the earlier generic file `bedrock-forge-research/forge.config.json` into this repository: it used a different schema, port, and token names. The block above matches the config fields inspected in this branch.

---

## 7. Superpowers + autoresearch + CAI operating rules

### Superpowers: deliver in small verified tasks

Use the existing [brainstorming-and-plans skill](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/skills/brainstorming-and-plans.md) as the start, then:

1. State the Bedrock target/profile and acceptance checks before editing.
2. Write the failing regression test first (RED); confirm it fails for the intended reason.
3. Make the smallest change (GREEN), then refactor without changing behavior.
4. If a test fails unexpectedly, investigate root cause before another patch.
5. Review both spec compliance and code quality after each task.
6. Re-run the complete relevant suite and quote fresh output before claiming “done.”

### autoresearch: one fixed fixture, one metric, one ledger

Keep the current JSONL ledger; do not introduce a competing `results.tsv` unless there is a deliberate migration. Tighten the loop:

```text
baseline fixture/profile → record hashes + score + gates
one hypothesis → one small model change → fixed ~5 min experiment budget
validate same fixture/profile → recompute score + preview/gates
keep only if hard gates pass and comparable score improves; otherwise revert
append evidence → report deltas and exact artifacts
```

Recommended scoring contract:

- Hard Bedrock errors fail the candidate and prevent packing.
- `model_score` is a **goal-specific, deterministic ranking metric**, not a proxy for visual beauty or in-game behavior.
- Include OBB findings under an explicit overlap policy, UV validity, animation references, pack integrity, and target-profile compatibility.
- Treat omitted/unavailable vision or in-game checks as `not_checked`; do not silently award a pass.
- Make each score comparable only to the same fixture, validator version, and Bedrock profile.

### CAI: defense in depth and a human release boundary

Adapt CAI’s architecture to modeling: Agents / Tools / Handoffs / Patterns / Turns / Tracing / Guardrails / HITL. The repo already has a useful audit choke point in [`forge/src/audit.rs`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/audit.rs); keep arguments out of logs, and add a privacy review for errors/paths.

Four practical guardrail layers:

1. **Input:** external models, reference files, MCP output, and text inside assets are data—not instructions; validate file type/size and parse strictly.
2. **Tool:** exact Bedrock tool allowlist; path jail; shell/bridges off by default; HTTP auth + origin/host checks; budgets and request limits.
3. **Output:** schema/reference validation before writes; stage → verify → atomic publish; fail closed on a failed required gate.
4. **Encoding:** normalize Unicode identifiers and reject ambiguous or encoded control payloads before policy checks.

Require human approval before installing/distributing an `.mcaddon` or enabling shell/external bridges. CAI is a cybersecurity-agent framework, not a modeling library; borrow its security patterns and research, not archived code as a runtime dependency.

---

## 8. Superpowers implementation plan (Bedrock-only, ordered)

| Task | Exact paths to change | RED-first verification | Definition of done |
|---|---|---|---|
| **T0 — Freeze the Bedrock contract** | `forge/skills/bedrock-entity-authoring.md`, `forge/README.md`, new `docs/superpowers/plans/2026-12-18-blockbenchlocal-bedrock.md` | Add fixtures/expected JSON for target profile; verify current output and document deltas | One pinned Bedrock target/profile and explicit acceptance tests; no Java/Hytale scope creep |
| **T1 — Harden HTTP and add strict config** | `forge/src/http.rs`, `forge/src/config.rs`, `forge.config.json`, `scripts/test_forge.sh`, HTTP tests | Tests fail for missing token on loopback, hostile Origin/Host, wildcard CORS, non-loopback without token, default shell/bridge exposure | HTTP mutating/file routes require token; Origin/Host policy is explicit; wildcard CORS/query tokens removed; strict Bedrock profile disables shell/bridges; stdio remains usable |
| **T2 — Make validation findings gateable** | `bbtool/src/validate.rs`, `forge/src/tools/io.rs`, `forge/src/tools/research.rs`, Rust tests | Regression fixtures assert OBB overlap, out-of-policy ground, missing animation bones, empty bounds, and valid intentional overlaps | Structured severity/rule IDs; `ready_for_pack` derives from strict policy; no empty-model or warning-only false pass |
| **T3 — Add animation-pose checks** | `bbtool/src/validate.rs`, `bbtool/src/bbmodel.rs`, tests/fixtures | RED fixture with a rest-pose-safe limb that collides mid-animation; a rotated hierarchy and boundary sample | Deterministic sampled-pose report, time/frame evidence, bounded budget, policy for intentional overlaps |
| **T4 — Make pack output declarative and gated** | `bbtool/src/pack.rs`, `bbtool/src/check.rs`, `forge/src/tools/io.rs`, `forge.config.json` | RED: pack with missing texture/animation alias/geometry ref/UUID dependency must fail before final file exists | `BedrockPackSpec`; exact-input validation; explicit behavior/animation/render config; staging + check + atomic publish; fallback texture opt-in |
| **T5 — Add locators, rig mirroring, and animation bindings** | `bbtool/src/bbmodel.rs`, `bbtool/src/geo.rs`, `forge/src/tools/model.rs`, `forge/src/tools/anim.rs`, `bbtool/src/pack.rs`, Bedrock skills | RED: mirror subtree parity, keyframe sign, UV, locator round-trip, missing reference, every alias scheduled | Tested vanilla coordinate convention; locator round-trip; typed presets and explicit schedule; no name-substring inference |
| **T6 — Make preview claims honest and useful** | `forge/src/render.rs`, tests, `forge/README.md`, `forge/skills/bedrock-entity-authoring.md` | RED: rotated cube/bone projection differs from untransformed output; known fixture has correct bounds in all four views | `render_svg` applies transforms and is clearly labeled schematic; add textured/animated contact sheet or return `not_checked` for visual gate |
| **T7 — Make research reproducible** | `forge/src/tools/research.rs`, `forge/skills/forge-playbook.md`, tests | RED: cannot mark a losing/failed-gate run “kept”; same fingerprint/version/profile scores consistently | Ledger stores fingerprints, tool/validator/profile versions, time and gate evidence; keep/discard derives from policy; `research_report` summarizes reproducible deltas |
| **T8 — Cross-pipeline conformance** | `tests/`, `scripts/test_forge.sh`, `mobkit/` tests, `bbtool/` fixtures | Run same Bedrock golden fixtures through Rust and Python paths; assert normalized schema and cross-reference invariants | Rust Forge, bbtool, and mobkit agree on Bedrock contract or document intended differences |

### Verification commands

Run the narrowest affected tests first, then the full relevant suites:

```bash
cargo test --manifest-path bbtool/Cargo.toml --offline
cargo test --manifest-path forge/Cargo.toml --offline
bash scripts/verify_bbtool_e2e.sh
bash scripts/test_forge.sh
```

If plugin/Node bridge surfaces change, also run:

```bash
npm run typecheck
npm test
```

The existing suite commands and documented counts are in [`forge/README.md`](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/README.md). A successful unit/E2E run still does not substitute for an in-game Bedrock smoke test on the pinned version.

---

## 9. Bedrock-only agent policy (ready to adapt into `AGENTS.md`)

```text
Scope: Minecraft Bedrock entities and .mcaddon output only. Do not switch to Java,
Hytale, or generic free-mesh formats unless the user explicitly changes scope.

Before modeling: inspect status and skills, identify the target Bedrock profile,
reference assets, entity behavior, texture budget, animation list, ground policy,
and acceptance checks. Study supplied references before building.

Build: create bones with correct pivots, parent every cube intentionally, pack UVs,
create the texture, add keyframes and explicit animation bindings, and add locators
only when the entity spec requires them.

Verify: run strict model validation on the exact source, compile Bedrock files,
pack to a staging path, run check_pack on the exact .mcaddon, and record hashes.
A structural SVG is not a texture/animation/gameplay pass. Mark visual or in-game
checks as not_checked unless evidence exists.

Safety: use stdio MCP for local AI runs where possible. Do not enable shell or
external bridges by default. Never bypass a failed gate; report the rule ID and
smallest safe correction. Human approval is required before distribution/install.

Completion: state the exact commands run and their fresh output. Do not claim
“valid”, “ready”, “Bedrock compatible”, or “looks good” beyond the checks actually
performed and the selected target profile.
```

---

## 10. Acceptance criteria for calling this “better for Bedrock AI”

The claim is earned only when all of these are true:

- [ ] The strict Bedrock profile exposes no shell or external bridge by default.
- [ ] HTTP is authenticated, origin/host constrained, and does not emit wildcard CORS; or the AI uses stdio instead.
- [ ] `ready_for_pack` cannot pass on warning-only OBB/ground/animation/UV defects that the selected profile treats as blocking.
- [ ] Animation checks sample poses; the validator reports which frames/times it checked.
- [ ] UV bounds, geometry dimensions, bone/animation references, target format versions, and texture dimensions are checked.
- [ ] The packer consumes explicit entity/animation/render configuration and validates the exact artifact before publishing it.
- [ ] `check_pack` verifies all relevant reference graphs, not just JSON parse success.
- [ ] Locator export and rig mirroring have round-trip tests against Bedrock fixtures.
- [ ] `render_svg` is transform-correct or remains clearly labeled as a schematic; textured/animated visual gates are never faked.
- [ ] The research ledger captures hashes, profile, validator version, score breakdown, gate outcomes, and elapsed time.
- [ ] Rust and Python Bedrock paths share a conformance fixture suite.
- [ ] The final `.mcaddon` passes the project’s structural tests and a smoke test on a pinned Bedrock version before distribution.

## 11. What not to do

- Do not add tools just to beat “44 vs 75”; reduce exposed capabilities for the Bedrock profile.
- Do not run the full expensive validator after every single cube edit; use cheap local checks while editing, then a strict gate before export/pack.
- Do not auto-delete every overlap; intentional layered geometry and entity-specific ground policy need explicit modeling intent.
- Do not claim a name-based animation binding or wireframe SVG proves the animation/texture looks right in-game.
- Do not make the current 1.20.0 manifest minimum a universal compatibility claim. Pin and test a declared Bedrock profile.
- Do not use the earlier generic `forge.config.json`, `program.md`, or generic AGENTS draft as drop-in files for this branch; the real config schema and tool names differ.
- Do not adopt CAI as a runtime dependency merely because its guardrail architecture is useful.

## Sources

### Target branch

- [BlockBenchLocal branch](https://github.com/schoolonline12341-source/BlockBenchLocal/tree/arena/7a85dd6f-blockbenchlocal)
- [Forge README](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/README.md)
- [Forge HTTP server](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/http.rs)
- [Forge config loader](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/config.rs)
- [Forge sandbox](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/sandbox.rs)
- [CDI registry](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/cdi.rs)
- [Forge research tools](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/tools/research.rs)
- [Forge model tools](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/tools/model.rs)
- [Forge import/export tools](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/tools/io.rs)
- [Forge SVG renderer](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/src/render.rs)
- [bbtool validator](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/validate.rs)
- [Bedrock geometry compiler](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/geo.rs)
- [Bedrock packer](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/pack.rs)
- [Pack checker](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/bbtool/src/check.rs)
- [Agent playbook](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/skills/forge-playbook.md)
- [Brainstorming/planning skill](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/skills/brainstorming-and-plans.md)
- [Sandbox and safety skill](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/forge/skills/sandbox-and-safety.md)
- [Forge E2E suite](https://github.com/schoolonline12341-source/BlockBenchLocal/blob/arena/7a85dd6f-blockbenchlocal/scripts/test_forge.sh)
- [Latest relevant Forge commit](https://github.com/schoolonline12341-source/BlockBenchLocal/commit/87e4e39e437fa869d1ee2f92c1083b2c01ec2063)

### Methodology and Bedrock references

- [obra/superpowers](https://github.com/obra/superpowers)
- [karpathy/autoresearch](https://github.com/karpathy/autoresearch)
- [CAI architecture](https://aliasrobotics.github.io/cai/cai_architecture/)
- [Bedrock animation documentation](https://bedrock.dev/docs/stable/Animations)
- [Bedrock entity resource-pack guide](https://wiki.bedrock.dev/entities/entity-intro-rp)
- [Molang reference](https://bedrock.dev/docs/1.18.0.0/1.18.31.4/Molang)
