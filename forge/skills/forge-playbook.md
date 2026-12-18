# Skill: bedrock-forge playbook (study → build → check → ready)

The forge follows the same four-step loop as craft-anything: study the
original, build your version, check them against each other, ship it.

## Step 1 — STUDY (load, don't guess)
```
import_bbmodel  {"path":"examples/forest_fox.bbmodel"}   # Blockbench source
import_geo      {"path":"path/to/vanilla.geo.json"}      # Bedrock geometry
import_animation{"path":"path/to/animations.json"}       # Bedrock clips
model_info                                                  # what you loaded
cube_list / bone_list / anim_list                            # full inventory
```
Evidence-first (rea-style): every tool result may carry `evidence` and
`limitations` keys — read them before drawing conclusions.

## Step 2 — BUILD
```
model_create   {"name":"my_mob"}                # or keep the imported model
bone_add       {"name":"body","origin":[0,8,0]}
bone_add       {"name":"head","parent":"body","origin":[0,14,0]}
cube_add       {"name":"torso","parent":"body","from":[-3,8,-2],"to":[3,14,2]}
cube_add       {"name":"head_c","parent":"head","from":[-2,14,-2],"to":[2,18,2]}
cube_mirror    {"name":"leg_l"}                 # symmetric limbs
uv_pack        {}                               # box-UV shelf pack
texture_generate {"style":"faces"}
texture_paint  {"element":"head_c","faces":["north"],"color":"#f2c9a0"}
anim_create    {"name":"idle","length":2.0}
keyframe_set   {"animation":"idle","bone":"head","channel":"rotation",
                "time":0,"value":[0,0,0]}
keyframe_set   {"animation":"idle","bone":"head","channel":"rotation",
                "time":1,"value":[0,15,0]}
```

## Step 3 — CHECK (never trust, verify)
```
validate_model     {}                                  # hard gate: ready_for_pack==true
                   # (findings carry stable rule ids; pass ground_policy/
                   #  allow_obb_overlap only when the spec says so)
compare_models     {"a":"examples/forest_fox.bbmodel",
                    "b":"output/forge/forest_fox.bbmodel"}   # similarity 0..1
render_svg         {"view":"iso"}                      # look at it
check_pack         {"path":"output/forge/my_mob.mcaddon"}
```
`compare_models` reports bone/cube/animation Jaccard + geometry accuracy and
a weighted `similarity` with a human verdict (`identical`, `ready`, …).

## Step 4 — READY
```
export_bbmodel  {}
export_bedrock  {}
pack_mcaddon    {"namespace":"custom"}
```
Fetch files at `GET /files/<name>` (or `GET /files` to list).

## Research loop (one metric, one ledger, keep-or-discard)
Pattern: karpathy/autoresearch — the agent iterates, a single metric decides,
and everything lands in a log you can read in the morning.

```
1. BEFORE   model_score {}                    # record the number
2. HYPOTHESIS  "mirroring legs will raise score / fix z-fight"
3. ACT      one small change (timebox ≈5 min, one or two tool calls)
4. AFTER    model_score {}                    # same metric, same conditions
5. LOG      research_append {"hypothesis":…, "before":…, "after":…,
              "verdict":"kept"|"discarded", "action":…}
6. repeat   research_report {}                # totals, avg/best delta, recent
```

Rules:
- **One metric.** `model_score` (0..1) is the val_bpb of this repo: comparable
  across runs because the weights are fixed (validity gate + structure +
  ground contact + z-fight + sane bounds).
- **Keep-or-discard honestly.** A change that doesn't raise the score (or
  clear a specific validation error) is `discarded` — revert it. The ledger
  is append-only; don't rewrite history. The tool **enforces** this: `kept`
  is downgraded to `inconclusive` unless `ready_for_pack` passed AND the
  score strictly improved; every entry stores `candidate_sha256`,
  `validator_version`, `profile` and `gates` so deltas are comparable only
  across the same fixture/version/profile.
- **Timebox.** ~5 minutes per experiment. Wake-up reading = `research_report`.
- **This playbook is the `program.md`.** You edit *this file* to change how
  the research org behaves; the agent edits the *model*. Keep it lean.

## Extending your reach
- `bb_tools` / `bb_call` → the full 75-tool Blockbench MCP engine
  (loft, extrude, meshes, armatures, IK, pixel painting, screenshots).
- `bridge_call {"bridge":"rea"}` / `{"bridge":"craft"}` → enable those
  ecosystems in `forge.config.json` first (`bridges[name].enabled=true`).
- `shell_exec`, `fs_*` → general agent work inside the jail.

## Meta
- `help {"topic":"workflow|tools|mcp|sandbox|conventions"}`
- `skills_list` / `skill_get` for documents like this one.
- `status` for runtime + session + bridge state.
