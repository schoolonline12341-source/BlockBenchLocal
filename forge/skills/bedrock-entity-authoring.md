# Skill: Bedrock entity authoring with bedrock-forge

You have a headless, sandboxed forge that reproduces Blockbench's Bedrock
entity pipeline. Use this skill whenever you create, modify, validate or
export a Minecraft Bedrock entity model.

## Coordinate system (non-negotiable)
- 1 unit = 1/16 block. A full block is 16×16×16.
- Ground plane is `Y = 0`; `+Y` is up. Models stand ON the ground: min Y = 0.
- Models face **NORTH (`-Z`)**. `+X` = east (the model's LEFT), `-Z` north,
  `+Z` south (the back), `-X` west (the model's RIGHT).
- Rotations are degrees, ZYX intrinsic order. Keyframe rotations are DELTAS
  added to the bone's rest pose.

## Groups ARE bones
Cubes cannot be keyframed in Bedrock — only bones can. Always:
1. `bone_add` a hierarchy first (`root` → `body` → `head`, `leg_l`, `leg_r`, `tail`…).
2. Put accurate joint pivots in `origin` (shoulder ≈ `[5, 22, 0]`, hip ≈
   `[1.9, 12, 0]`, base of tail ≈ `[0, 10, -4]`).
3. `cube_add` cubes with `parent` set to the bone that should move them.

## Box UV rules
- Footprint of a cube (w,h,d) at offset (u,v):
  `2*(w+d)` wide × `(d+h)` tall, laid out exactly like Minecraft:
  north at `(u+d, v+d)`, east `(u, v+d)`, south `(u+2d+w, v+d)`,
  west `(u+d+w, v+d)`, up `(u+d, v)`, down `(u+d+w, v)`.
- Never hand-place UVs for box-UV models — call `uv_pack` (shelf-packs all
  cubes with 1px gutters and grows the texture to a power of two).
- Paint AFTER packing: `texture_generate` (template with per-face hues) then
  `texture_paint {"element":"head","faces":["north","up"],"color":"#e8e8e8"}`.

## Validation gate (do not skip)
Before exporting, always run:
- `validate_model` → `valid` must be true. It checks 15-axis OBB overlaps,
  zero-volume cubes, ground contact (min Y), coplanar z-fighting (warning),
  orphan outliner refs, duplicate UUIDs and animation→bone references.
- `render_svg {"view":"iso"}` to eyeball proportions; `{"view":"front"}`
  for silhouette.

## Export ladder
1. `export_bbmodel` → editable Blockbench file (round-trips in the editor).
2. `export_bedrock` → `*.geo.json` (format 1.12.0) + `*.animation.json`
   (format 1.8.0) + `*.png`.
3. `pack_mcaddon` → installable `.mcaddon` (RP + BP, deterministic UUIDs).
4. `check_pack` → integrity report (manifests, UUIDs, geometry, PNG).
Download artifacts from `GET /files/`.

## Common pitfalls
- Two cubes sharing a face plane (leg top = torso bottom) trigger the
  coplanar z-fighting *warning* — fine for gameplay, avoid for clean UVs.
- Animations reference bones by NAME: keyframe only bones that exist.
- Mirroring (`cube_mirror`) crosses X=0 — re-run `uv_pack` afterwards.
- Textures must exist before painting; `texture_generate` creates one.

## Gates you must respect (2026-12 plan)

- **Ground policy is explicit.** Default validation assumes a grounded entity
  (`min_y≈0`). Flying/hanging/floating mobs must pass
  `ground_policy: "floating"` to `validate_model` / `pack_mcaddon` — otherwise
  `ground_deviation` blocks `ready_for_pack`.
- **Pose sampling is on by default.** `validate_model` samples rotation
  keyframes (key times + midpoints, ≤32/clip, additive-to-rest convention)
  and reports `anim_pose_overlap` with `t=` evidence. Intentional layered
  geometry → `allow_obb_overlap: true` (downgrades to warning, recorded).
- **`pack_mcaddon` fails closed:** session must be `ready_for_pack` under the
  requested policy, and every emitted archive is stage-checked
  (`check_pack`) before an atomic publish. No partial `.mcaddon` can appear.
- **Locators** (`kind:"locator"`, e.g. `mouth`, `right_hand_item`) export to
  Bedrock bone `locators` and round-trip through `import_geo` — add them when
  the entity spec needs particle/item attachment points.
- **`render_svg` is a schematic** (`visual_status: not_checked`): rest-pose
  rotations are applied, textures/animation are not — never treat it as a
  visual pass.
