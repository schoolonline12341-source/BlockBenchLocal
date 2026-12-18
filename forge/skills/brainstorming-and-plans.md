# Skill: brainstorming & planning (before you build)

Pattern: obra/superpowers `brainstorming` + `writing-plans` + TDD, adapted
for entity authoring. Mandatory before any model-building task.

## Phase 1 — Brainstorm (draw out intent, don't guess)

Ask (or answer, if you're autonomous) these first:

1. **What is this creature/prop?** Silhouette, proportions, what makes it
   recognizable at 16px texture scale?
2. **Reference?** Is there a source `.bbmodel` / vanilla `.geo.json` to
   study (`import_bbmodel` / `import_geo`)? If yes — STUDY before BUILD.
3. **What must move?** Which bones get animations, how many clips?
4. **What does "done" mean?** Name the checks now: e.g. `valid==true`,
   `model_score ≥ 0.9`, `compare_models similarity ≥ 0.95` vs reference.
5. **Constraints?** Texture size, bone/cube budget, vanilla-friendly naming
   (`geometry.<name>`, `animation.<name>.<clip>`).

Then **play your understanding back** in 3-5 lines and, if a human is in the
loop, wait for correction. Autonomous? Write the spec as the first entry's
hypothesis in the research ledger.

## Phase 2 — Plan (a junior engineer could follow it)

Break the work into bite-sized tasks. Every task = **exact tool call +
verification step**. Example:

```
T1  bone_add {"name":"root","origin":[0,0,0]}
    ✓ bone_list shows root
T2  cube_add {"name":"torso","parent":"root",...}
    ✓ cube_list count==1, no validate errors
T3  uv_pack {} + texture_generate {"style":"faces"}
    ✓ uv_pack.packed == element count
T4  anim_create + keyframe_set ...
    ✓ anim_list keyframes ≥ 2
T5  validate_model {}          ← RED first if you're mimicking a reference
    ✓ errors == []
T6  export → check_pack
    ✓ verdict == ok
```

No task may be bigger than one tool call + one check. If it is, split it.

## Phase 3 — RED before GREEN

Before building, write the failing expectation explicitly:

- Mimicking a reference → run `compare_models` against the target NOW and
  record the low similarity as your RED.
- Freehand build → run `validate_model` and record which errors/warnings
  exist (or state "empty model scores needs_work" via `model_score`).

Only then start changing things. Code (models) written before a stated
expectation gets deleted or re-derived — same rule as superpowers TDD.

## Phase 4 — Execute & verify

Follow the plan in order. After the last task, re-run the full check ladder
on the **exported** artifacts (see `forge-playbook` §Steps 3-4) before
declaring done. Then, if you changed anything while iterating,
`research_append` the outcome.
