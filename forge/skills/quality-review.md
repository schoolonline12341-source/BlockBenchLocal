---
name: quality-review
description: The perfection bar for Bedrock entities — DEFINE→PLAN→BUILD→VERIFY→REVIEW→SHIP mapped onto forge tools, a five-axis review, shared-language glossary, and grilling rules before any build.
---

# Quality review — the perfection bar for modeling, texturing, animation

Adapted from production agent-skill practice (lifecycle gates, review axes,
shared language, "grill before you build") onto the forge's tool surface,
plus the physical-accuracy review discipline of
jasonjgardner/blockbench-mcp-project (Apache-2.0; see CREDITS).

**Tool mapping**: tool names across our skills are forge's actual tools
(`GET /api/tools`); never quote another skill's MCP tool names verbatim —
map them first (see `blockbench-modeling-rules` §0).

**Companion skills**: modeling specifics → `blockbench-modeling-rules`;
animation specifics → `blockbench-animation-rigging`; effect attach
points → `bedrock-particle-vfx`. This skill is the gate; those are the
craft.

**Spec first, inspect second.** Before judging any model, write the
reference: what the entity is, its source (official art / vanilla analog /
user brief), scale anchor and expected proportions. Never invent a spec to
match what you see; cite the source or mark the axis `NOT_CHECKED (no
reference)`. A review without a reference is an opinion.

## 0. GRILL first (alignment before bytes)

Before touching `model_create`, get answers — not guesses — for:

1. What is the entity? (reference: official skin/geometry or screenshots)
2. Grounded or floating? (sets `ground_policy`)
3. Which attach points exist? (locators: mouth, hands, particle sockets…)
4. Animation list + loop modes? (idle/walk/attack… names must match spec)
5. Texture size and box-UV vs per-face UV?
6. What does "done" mean? (the acceptance checks below)

Write the answers down (session notes / plan file). Every later gate maps
back to them.

## Shared language (say it once, mean it always)

| Term | Means |
|---|---|
| `valid` | no hard errors — **not** a quality claim |
| `ready_for_pack` | no error-severity finding under the active policy |
| finding | `{id, severity, subject, detail}` — stable rule ids only |
| not_checked | deliberately skipped — never implied as passed |
| box UV | one `uv_offset` per cube; faces laid out by the 2(w+d)×(d+h) footprint |
| OBB | oriented bounding box; SAT penetration > 0.05u = overlap |
| rest pose | model as authored; sampled poses are derived from it |
| stage → check → atomic publish | how `pack_mcaddon` writes `.mcaddon` |
| Critical / Major / Minor | severity ladder for *review findings*: Critical = contract/runtime break, Major = visible quality defect at play size, Minor = polish |
| preserved / absent / unverified | per-feature verdict when revising: visible in before AND after / missing in a revealing view / no view can decide it |

## Lifecycle → forge tools

```
DEFINE   grill (above) + import reference (import_bbmodel / import_geo)
PLAN     bones first, cubes second, UV third, animations last
BUILD    bone_add → cube_add → uv_pack → texture_* → anim_* → keyframe_set
VERIFY   validate_model (all findings + pose samples) → model_score
REVIEW   the five axes below → render_svg eyeball (schematic, not a pass)
SHIP     export_* → pack_mcaddon (stage-check-atomic) → check_pack
         HUMAN APPROVAL before installing/distributing the .mcaddon
```

## The five review axes (run every one; report each honestly)

1. **Geometry** — `validate_model`: zero_volume, obb_overlap (or explicit
   `allow_obb_overlap` with a written reason), ground_deviation (or explicit
   `floating`), no_bounds, zfight_coplanar, dup_bone_name, generic_naming,
   sane silhouette in `render_svg` (iso/front/side).
2. **UV & texture** — uv_out_of_bounds, **uv_overlap** (warning by default;
   `strict_uv_overlap` to enforce), box_uv_fractional, uv_stretch,
   mixel_density (zero-mixel discipline), canvas layout from `uv_pack`,
   painted texture actually matches the geometry (`compare_models` after
   re-import), texel baseline 16px = 1 unit held everywhere.
3. **Animation** — anim_missing_bones, **anim_pose_overlap** evidence at
   `t=` (rotation + position channels sampled); keyframe times inside
   clip length; loop modes match the spec.
4. **Bedrock contract** — `export_bedrock` → `check_pack`; cross-pipeline
   `bash scripts/conformance.sh`; manifest/UUID determinism (same seed →
   same bytes).
5. **Honesty** — `not_checked` reviewed line by line; `render_svg` marked
   `visual_status: not_checked`; scores/verdicts only from fresh output;
   research `kept` only when the ledger gate passes (T7 enforces this).

## Physical-accuracy checklist (run on every "realistic" or semi-realistic entity)

Adapted from the physical-accuracy reviewer pattern. Each item: PASS /
FAIL (smallest correction) / NOT_CHECKED (why). Nothing floats:

1. **Scale & proportion** — scale anchor (block = 1m) set; ratios hold at
   play distance; ±10% tolerance realistic, ±25% stylized — and stylization
   never *contradicts* the function.
2. **Function & flow** — every visible part serves the function implied by
   its geometry (a grip looks grippable, a vent vented).
3. **Layout & hierarchy** — parts sit where function demands (eyes
   forward, joints at anatomy), not wherever boxes were cheap.
4. **Structure & support** — every part connects to the whole; nothing
   floats; center of mass plausible for the stance.
5. **Contact & interpenetration** — objects that touch share a surface;
   nothing interpenetrates without a deliberate, visible reason.
6. **Motion pivots & clearance** — animation pivots at real joints;
   rotated parts sweep a volume that stays clear of the body at every
   sampled pose (use `validate_model` pose evidence + `render_svg`).
7. **Surface claims vs geometry** — painted surface features (panel lines,
   bolts, straps) correspond to real geometry where they imply relief at
   play size; flat paint must not claim depth it lacks.

## Review output format

```
AXIS geometry : PASS | FAIL (rule ids…) | NOT_CHECKED (why)
AXIS uv       : …
AXIS animation: …
AXIS contract : …
AXIS honesty  : …
VERDICT: ship-ready | fix-first: <smallest correction per failing rule>
```

Never collapse axes into one "looks good". A failing axis names the rule id
and the smallest safe correction — never bypass a gate.
