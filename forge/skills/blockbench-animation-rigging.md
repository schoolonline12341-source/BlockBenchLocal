---
name: blockbench-animation-rigging
description: >-
  Blockbench Bedrock rigging and animation discipline — bone hierarchy,
  pivots at joints, keyframe/interpolation choices, anti-stiffness rules,
  loop contracts, mirror semantics. Use with anim_create, keyframe_set,
  bone_add, import_animation. Overlaps: validate_model (missing_animation_bones,
  anim_pose_overlap, pose coverage), model_score.
---

# Blockbench animation & rigging rules (Bedrock)

Adapted from kltyton/blender-blockbench-animation-skill, David-Li0406
blockbench-animation, jasonjgardner/blockbench-animation, NPJigaK —
principles rewritten for OUR tools (see `forge/skills/CREDITS`).
**Tool mapping**: every tool named here is forge's actual tool
(`GET /api/tools`). When you adapt an example from another skill or docs,
map it: `bone_rigging`→`bone_add`/`bone_transform`, `manage_keyframes`/
`animation_graph_editor`→`keyframe_set` (with `interpolation`), `create_
animation`→`anim_create`, batch/mirror ops→repeat `keyframe_set` after
computing values (mirror semantics: §4).

Ground-truth limits: `validate_model` samples rotation+position keyframes
linearly; easing and Catmull-Rom are `not_checked` there — author within
what the gate can see, or verify visually with `render_svg`. Stiffness
defects ARE gated (clean-room ports of the community animation audit):
`anim_loop_seam` (error), `anim_scale_swap` (error), `anim_molang_curve`
(error), `anim_linear_overuse`, `anim_dead_hold`, `anim_twinned_sync`,
`anim_single_axis_core`, `anim_dense_keys`, `anim_catmull_plateau`,
`anim_bezier_export` (warnings).

## 0. Contract before keyframes

1. **Platform**: Bedrock, Y-up, Euler order **ZYX**; vectors are `[x,y,z]`
   degrees. Keyframes are per-vector (you cannot delete one axis on one
   frame — set the whole vector).
2. **Loop contract**: `loop` (seamless), `hold` (stop on last), `once`.
   Decide up front; `anim_create` bakes it into the clip.
3. **Clip key**: names auto-prefix to `animation.<model>.<name>` — call
   tools with the short name only.
4. **Interruptible vs scripted**: gameplay-triggered clips must start/end
   near rest pose so blends don't snap.

## 1. Rigging (bone_add / bone_list)

- **Hierarchy central → distal**: root → torso → head/limbs → digits.
  Reparenting changes child world placement — lock the tree before
  keyframing (`bone_transform` edits origin/rotation of one bone only).
- **Pivot = real joint**: origin at the rotation center (elbow at elbow).
  A pivot 2 units off the joint makes the limb orbit instead of bend —
  the #1 source of "broken" rigs.
- **Legs hang from root, never from body/torso**: Blockbench has no foot
  IK. If `left_leg`/`right_leg` parent under `body`, every breathing or
  leaning keyframe drags the feet (the classic foot-slide bug). Standard
  tree: `root → {waist → chest → head/arms, legs (parallel to waist)}`.
  Fix existing rigs with `bone_transform` before any keyframing.
- **Rest pose first**: all rotations zero at rest, geometry positioned;
  keyframes then express deltas from rest. Never bake a pose into rest
  geometry you intend to animate.
- **Bone names unique** — `dup_bone_name` blocks pack (Bedrock targets
  bones by name; duplicates collapse).
- **One logical motion per bone**: split "shoulder shrug" from "arm swing";
  never overload a bone with two joint's worth of motion.

## 2. Anti-stiffness engineering rules

Stiff/robotic motion is almost never "too few frames" — it is missing
channel extremes, even spacing, and whole-body sync. In order:

1. **Block in `step` first, curves later**: set key poses with step
   interpolation to fix timing; only then smooth (`animation_graph_editor`
   equivalents: our `keyframe_set` records interpolation per key — prefer
   `catmullrom`/`bezier` on top of a correct step skeleton).
2. **Anchor the 4 channel extremes**: contact (foot-down), passing,
   highest/lowest CoM, extreme reach. Missing ground-contact minimum ⇒
   floaty; missing apex ⇒ weightless.
3. **No uniform linear drift**: 50% of time must not be 50% of distance.
   Ease-outs into contacts, ease-ins out of them (gravity does this for
   free on vertical curves: **top-wide, bottom-pointy**).
4. **Break symmetry**: mirror limbs staggered **2–3 frames (0.08–0.12s)**
   apart; torso moves on all three axes; no perfectly mirrored stance.
5. **Moving holds**: never freeze >4 frames on a held pose — keep a slow
   1–2° drift or secondary motion alive.
6. **Double-convergence stops**: after an abrupt action, settle with
   amplitude and period decreasing (4→3→2 frames), not a dead stop.
7. **Bend–straight–bend**: wind-up (coil) → release (extend) → absorb;
   dense → sparse → dense timing along the path.
8. **Silhouette first**: main poses must read in pure silhouette with
   negative space between limbs and body.
9. **Moving holds are numeric**: a hold longer than 0.5s must drift
   0.5–2° (or 0.1–0.3px) across its span — insert one micro-tilt key at
   the midpoint rather than copying identical frames (`anim_dead_hold`
   fires on ≥4-frame identical spans).
10. **Hitstop without dead frames**: on impact, do NOT copy identical
    frames — push the striking limb another 2–6° (or 0.3–1px) over
    0.08–0.2s, optionally ±0.3° micro-shake for 1–2 frames.
11. **Smears via scale, swaps via step**: fast1–2 frame stretches use
    non-uniform scale on a child bone (1.5–2.2× along motion, 0.75–0.85×
    preserving volume, locked back to [1,1,1]); visibility swaps
    (weapon drop, double-model) key scale 1↔0 with **step** — linear or
    smooth shrinks the weapon to a toothpick on camera (`anim_scale_swap`
    blocks pack).
12. **Secondary chains (cape/skirt/hair)**: 2–5 bone segments, each
    segment keyed 1–3 frames later than its parent with amplitude
    increasing root→tip (heavy leather: 2 segments, 1-frame delay, small
    overshoot; light cape: 3–5 segments, 2–3 frame delay, 2 decaying
    waves). One S-wave per reversal, never in-phase flapping.

## 3. Interpolation cheat-sheet

| Need | Use | Watch out |
|---|---|---|
| Mechanical/robotic, switches | `step` | never for organic locomotion |
| Default organic | `catmullrom` | overshoots near ground — add guard frames below foot level |
| Custom ease | `bezier` | handles must be authored, not left auto |
| Constant rate (spin, conveyors) | `linear` | fine only for genuinely constant motion |

- Prefer **one interpolation per channel run**; mixed step/curve on
  adjacent keys creates pops.
- **Loop seams**: last key's value must equal the first's (copy first key
  to the end); cross-channel periods must align or the cycle drifts.

## 4. Mirror semantics (asymmetric rigs, symmetric clips)

- **Position**: mirroring across X negates `x`; Y/Z unchanged.
- **Rotation**: componentwise negation is a *180° conjugate*, not a
  reflection — the complementary form negates Y and Z. Pick one convention
  per model and apply it consistently; verify mirrored limbs swing opposite
  in `render_svg`, not inward.
- When in doubt: author the left side, copy the clip, hand-fix the right
  side's extremes instead of trusting blind negation.

## 5. Runtime honesty

- **Molang on channels**: trig is **degrees**, never radians; never mix
  Molang expressions with catmullrom/bezier on the same key
  (`anim_molang_curve` blocks pack); initialize custom `v.*` variables in
  the controller or they evaluate to NaN.
- The editor preview ≠ the game: Bedrock applies clips from the entity's
  animation controller state machine; a clip that looks right in Blockbench
  may never trigger in-game if the controller doesn't reference it.
- Exported `.animation.json` (our `export_bedrock`) is the contract —
  re-import it (`import_animation`) and re-validate after every export
  round-trip.
- `validate_model` proves: every animated bone exists, every sampled pose
  (rotation+position, linear) is collision-free. It does NOT prove: easing
  fidelity, scale channels, root motion, Molang, controller wiring —
  those are `not_checked`; state so in the report.

## 6. Deliver-and-verify

1. Full-speed grey render (`render_svg` sequence or manual review).
2. Silhouette check on main poses, both sides.
3. ≥3 loop cycles: no seam hitch, no phase drift, no foot slide
   (grounded keyframes at contact).
4. `validate_model` green — pose overlap + missing bones AND the
   anti-stiffness sweep: no `anim_loop_seam`/`anim_scale_swap`/
   `anim_molang_curve` errors; warnings (`anim_linear_overuse`,
   `anim_dead_hold`, `anim_twinned_sync`, `anim_single_axis_core`,
   `anim_dense_keys`, `anim_catmull_plateau`, `anim_bezier_export`)
   reviewed and either fixed or justified (mechanical boss = linear is
   deliberate; write the reason down).
5. Export → re-import → re-validate (round-trip honesty).
