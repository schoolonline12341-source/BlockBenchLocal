---
name: blockbench-modeling-rules
description: >-
  Blockbench Bedrock modeling discipline — polygon budgets, box-UV texel rules,
  vanilla texture sourcing/tinting, pivots and hierarchy, z-fighting, naming.
  Use when creating or revising geometry (cube_add, cube_update, bone_add) or
  when a model must look clean at native 16px/block scale. Enforced partially
  by validate_model findings: zero_volume, zfight_coplanar, uv_out_of_bounds,
  uv_overlap, box_uv_fractional, uv_stretch, mixel_density, dup_bone_name,
  generic_naming, ground_deviation.
---

# Blockbench modeling rules (Bedrock)

Adapted from jasonjgardner/blockbench-mcp-project (Apache-2.0), kltyton/
blender-blockbench-modeling-skill, NPJigaK/minecraft-modeling-skill, and the
Blockbench wiki style guide — principles rewritten for OUR tools. See
`forge/skills/CREDITS`. If a rule here and `validate_model` disagree,
`validate_model` is the gate. **Tool mapping**: every tool named here is
forge's actual tool (`GET /api/tools`); when adapting examples from other
skills/docs, map `place_cube`/`box_uv_faces`→`cube_add`/`cube_update`,
`apply_texture`→`texture_paint`, auto-UV→`uv_pack`, audit scripts→
`validate_model` findings.

## 0. Before you build

1. **Establish the request type**: creation (reference first) vs revision
   (preserve existing geometry/UVs/names; change only what was asked).
2. **Pick a comparison model**: one strong finished example (vanilla or our
   `examples/*.bbmodel`) viewed at intended play distance. Compare your draft
   against it *before* detailing.
3. **Budget first, build second**: decide element/face counts up front
   (tight: ≤20 elements, medium: ≤80). Prototype ONE repeated section
   (e.g. one bolt) before multiplying it. Braces, straps, rivets are painted
   detail or 1–2 shared cubes — never a cube per fastener.

## 1. Geometry discipline

- **Block out the silhouette first** (6–10 cuboids), then spend faces on
  silhouette, parallax and deformation — never on flat regions that paint
  can carry. No auto-subdivision.
- **Intersect, don't stitch**: overlapping boxes are cheaper and cleaner
  than boolean welds. But: **every visible part must be physically
  connected** — no floating pieces (they read as detached and break
  grounding).
- **Delete invisible geometry**: interior walls between merged parts are
  waste; hidden faces still cost draw calls.
- **Z-fighting**: never leave two coplanar faces in the same plane. Fix by
  shifting one side or inflating the outer layer **0.05–0.1** (layered
  armor/clothing). `zfight_coplanar` finds exact-plane + area overlap.
- **Bedrock bounds**: entity coordinates roughly x/z ∈ [−30, 30],
  y ∈ [−14, 30]; oversized-block ceiling 30³. `sane_bounds` warns.
- **Integer box-UV sizes**: fractional cube sizes truncate box-UV spans →
  half-pixel blur (`box_uv_fractional`). Round to integers.
- **Anchors/pivots**: bone origin = rotation center, NOT a translation
  offset. Pivot at the real joint (shoulder at shoulder, knee at knee);
  parent central → distal (torso→limb→digit). A cube's `origin` must match
  its bone pivot or `element_tree` reports it.
- **Mirroring**: `cube_mirror` mirrors geometry+UV — re-check the mirrored
  half's UVs and delete the source duplicate afterwards.

## 2. UV and texel rules (the messy-geometry killers)

- **Baseline: 16 texture px = 1 block = 1 model unit.** Never stretch a
  16×16 texture across a 48-unit face — either split the geometry into
  blocks or author the texture at the face's native resolution.
- **Zero mixels**: one texel density everywhere on a model (and across a
  set). A 32px texture on a face whose twin uses 16px = mixed pixel sizes.
  `mixel_density` flags density >1.6× the model median.
- **No UV stretch**: per-face UV aspect must match the face's world aspect
  (±1.5×, `uv_stretch`). Painted circles must not become ovals.
- **Resize ⇒ re-check UV**: changing cube size changes the world face; box
  UV re-lays it, per-face UVs do not — re-fit `uv_size` after any
  `cube_update` that alters dimensions.
- **Box UV caveats**: box UV derives all six faces from `uv`+`uv_size` —
  per-face textures are impossible (atlas or per-face mode required, e.g.
  log sides vs ends). Keep integer sizes; `uv_pack` audits layout.
- **Islands**: ≥1px padding between islands at target resolution, no
  islands outside the atlas (`uv_out_of_bounds`, `uv_overlap`).
- **Projection ≠ packing**: auto-UV may project but does not guarantee
  non-overlap — always finish with `validate_model`.

## 3. Vanilla texture guide

- **Source**: Mojang `bedrock-samples` on jsDelivr
  (`cdn.jsdelivr.net/gh/Mojang/bedrock-samples@<tag>/resource_pack/textures/blocks/…`)
  — pin the tag; don't hotlink raw GitHub. (Fetch with `web_fetch`.)
- **Licensing**: Mojang's EULA limits redistribution — reference textures
  to learn style/palette; ship only our own textures in packs.
- **Tints**: vanilla stores grayscale masks that the game tints at runtime
  (`grass_side` alpha = tint mask). If we bake tinted grass/leaves
  ourselves, bake the final color; if we keep grayscale, note the pack must
  supply tint.
- **Tiling**: a texture that repeats must tile seamlessly; repeating a
  non-tiling 16×16 across a larger face shows the seam — split the face
  into 1-unit blocks instead (`tileable` texture flag).
- **Flipbooks**: `frames > 1` maps the whole texture across N frames
  (water, fire) — animation length in the texture, not extra cubes.
- **Per-face textures**: logs/furnaces need distinct sides/ends → per-face
  UV mode, not box UV.
- **Judge at native size**: inspect every texture at 16×16 (or its native
  resolution) — previews hide blur, stray pixels and weak contrast.

## 4. Pixel-art texture construction (texture_generate / texture_paint)

- **Paint the subject big, downsample to target** (16/32/64): programmatic
  or hand-painted detail above target resolution then nearest-neighbor
  downsample keeps edges crisp.
- **Transparent background via chroma key**: asking a generator for
  "transparent" usually yields grey fill — request a flat rare backdrop
  (e.g. magenta), then key it out; detection at full resolution before
  downsample avoids halo fringes.
- **Palette discipline**: quantise to a small palette (≤32 colors for
  16×16) with hue-shifted shadows — no pure black/white shading; top-light /
  bottom-dark within the same hue family.
- **No sub-pixel noise**: after downsample, kill stray single pixels;
  they read as dirt at play size.

## 5. Deliver-and-verify checklist

For each named feature: **feature → revealing view → before → after →
result** (preserved / absent / unverified). Then:

1. `validate_model` with strict gates where the contract demands it
   (uv_overlap strict, grounded).
2. `render_svg` from ≥2 angles; silhouette must read at target distance.
3. Proportions verified against the comparison model at native size.
4. Openings bigger than the object that must pass through them.
5. Nothing floats; every part connects; no coplanar faces.
6. Names semantic (`head`, `wing_left`) — `generic_naming` warns at scale;
   `dup_bone_name` blocks pack.
