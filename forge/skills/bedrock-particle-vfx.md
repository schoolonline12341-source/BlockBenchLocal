---
name: bedrock-particle-vfx
description: >-
  Bedrock entity particle VFX discipline — locator placement for emitters,
  Snowstorm (.particle.json) authoring rules, anti-whiteout layering,
  non-linear burst timing, budgets and overdraw. Use when a boss/attack
  needs particles (locator_add for attach points) or when reviewing VFX
  claims. Honest limit: pack_mcaddon ships geometry/texture/animation only —
  particle files are authored separately and referenced by the pack.
---

# Bedrock particle VFX rules

Adapted from kltyton/universal-particle-vfx-skill (no license file —
principles rewritten, not copied; see `forge/skills/CREDITS`). Scope is
**Minecraft Bedrock / Snowstorm only** — Unity/UE5 material from the source
was out of scope and skipped. Tool names here are forge's actual tools
(`GET /api/tools`); examples from other skills must be mapped
(`locator_add` ≙ their `bone_rigging`/locator placement, etc.).

## 0. Contract before effects

1. **Where does the effect attach?** Every gameplay-visible burst needs a
   locator first: `locator_add` at the real emit point (weapon tip, palm,
   ground-impact center, aura origin). Locator offset = world position at
   rest; animating locators is `not_checked` by pose sampling (rotation +
   position of bones only).
2. **Budget tier**: pick `mobile` (≤250 particles, ≤1 light), `desktop`
   (≤1200, ≤3 lights) or `cinematic` — and assume 10–20 concurrent
   instances of your effect during a fight. Effects are designed to the
   tier, not tuned after the framerate dies.
3. **Which layers?** List the layers your effect needs (see L1–L6 below)
   before authoring. One emitter that does everything is the classic AI
   failure.

## 1. The layering rules (the anti-whiteout core)

- **L1 pure-white core**: tiny — **3–8% of the effect's screen area**,
  very short-lived. It is the spark, not the cloud.
- **L4 dark Alpha-Blend underlay**: smoke/ring in *dark* colors blended
  with **alpha, not additive** — it is the contrast container that lets the
  small white core read as bright. **Never stack multiple additive
  emitters**: the result is a flat white blob with no shape.
- Blend-mode discipline: additive for energy cores and sparks only;
  everything meant to have silhouette (smoke, dust, rings, decals) uses
  alpha blend.
- Bright dies fast, dark disperses slow: embers flash out in a few frames
  while smoke lingers and spreads — this asymmetry is what reads as
  "impact".

## 2. Timing rules (the anti-linear core)

- **Slow charge → 2–6 frame instant burst → asymmetric decay.** Never a
  constant-rate puff. Model velocity with strong drag (the game-side
  equivalent of `1 - exp(-t/tau)`): particles launch fast, brake hard.
- Attack timing follows the animation: telegraph (charge, 0.2–0.5s),
  contact (burst on the hit frame), recovery (dissipate). Ground slams
  emit on the frame the foot/root hits, from the ground locator.
- Loops (auras) breathe: intensity and emission rate oscillate; a
  constant-rate aura looks like a screensaver.

## 3. Snowstorm (.particle.json) pitfalls — Bedrock runtime facts

- **Flipbooks**: set `max_frame` explicitly and `size_UV` to the
  *single-frame* size; out-of-range frames render garbage.
- **Catmull-Rom curves need ≥4 points** (endpoints are tangent-only —
  a 2-point "curve" does nothing).
- **Molang trig is in degrees**, not radians (`math.sin(90)` not
  `math.sin(math.pi/2)`).
- `variable.particle_age` must never go into `emitter_shape.offset` —
  particles deadlock at the origin.
- `local_space.velocity` requires `local_space.position` enabled first,
  or velocity silently does nothing.
- `Only in Blocks` must include `air` or particles die mid-air; emissive
  (self-lit) particles must not depend on ambient light or they vanish
  at night.
- Locator binding: emitters follow the model through Blockbench/Bedrock
  locator attachment — name locators semantically (`vfx_hand_r`,
  `vfx_ground`) so the particle file and the rig agree.

## 4. Overdraw & performance

- No light renderers on high-frequency emitters (every lit particle
  multiplies cost).
- Non-rectangular sprites: cut out transparent pixels (alpha-cut), don't
  let a big quad of near-zero alpha cover the screen.
- Stress-test with the assumed concurrency (10–20 instances), not a
  single showcase replay.

## 5. Six-stage production loop (short form)

1. **Layer & timeline plan** — layers, blend modes, budget, telegraph/
   burst/decay windows.
2. **Grayscale motion pass** — shape, initial speed, drag, sim space only;
   verify burst energy with no color yet.
3. **Value & contrast pass** — add the dark alpha underlay, 3–8% white
   core, ground anchoring.
4. **Detail pass** — flipbooks (max_frame checked), rotation, collision,
   sub-emitters.
5. **Audit pass** — re-read §3 pitfalls against the file; our honest
   gate: locators exist (`bone_list`), animation timing lines up
   (`validate_model` pose samples at the burst frame), budget claim
   written down.
6. **Concurrency pass** — how it looks with 10–20 instances and the
   camera at play distance, not zoomed.

## 6. Honest limits of this forge

- `pack_mcaddon` currently stages geometry, textures, animations and
  sounds — **`.particle.json` files are not yet written by our tools**;
  the skill governs locator design, timing contracts and review of
  particle files authored elsewhere (attach them to the pack manually or
  wait for tooling). Never claim a pack ships particles it doesn't.
- Visual playback of particles is `visual_status: not_checked` — static
  SVG renders don't show them.
