---
name: quality-review
description: The perfection bar for Bedrock entities — DEFINE→PLAN→BUILD→VERIFY→REVIEW→SHIP mapped onto forge tools, a five-axis review, shared-language glossary, and grilling rules before any build.
---

# Quality review — the perfection bar for modeling, texturing, animation

Adapted from production agent-skill practice (lifecycle gates, review axes,
shared language, "grill before you build") onto the forge's tool surface.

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
   `floating`), no_bounds, sane silhouette in `render_svg` (iso/front/side).
2. **UV & texture** — uv_out_of_bounds, **uv_overlap** (warning by default;
   `strict_uv_overlap` to enforce), canvas layout from `uv_pack`, painted
   texture actually matches the geometry (`compare_models` after re-import).
3. **Animation** — anim_missing_bones, **anim_pose_overlap** evidence at
   `t=` (rotation + position channels sampled); keyframe times inside
   clip length; loop modes match the spec.
4. **Bedrock contract** — `export_bedrock` → `check_pack`; cross-pipeline
   `bash scripts/conformance.sh`; manifest/UUID determinism (same seed →
   same bytes).
5. **Honesty** — `not_checked` reviewed line by line; `render_svg` marked
   `visual_status: not_checked`; scores/verdicts only from fresh output;
   research `kept` only when the ledger gate passes (T7 enforces this).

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
