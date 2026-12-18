# Skill: using-the-forge (read this first)

This is the bootstrap skill. Like obra/superpowers' `using-superpowers`, the
rule is: **check your skills before any task — workflows here are mandatory,
not suggestions.**

## The ritual (every session, before touching tools)

1. `skills_list` → see what's available, then `skill_get` the ones relevant
   to the task at hand (usually this one + `forge-playbook`).
2. Classify the task:
   - **Building or changing a model?** → `brainstorming-and-plans` first.
   - **Something failed, looks wrong, or a check is red?** →
     `systematic-debugging` first. Never patch symptoms.
   - **Improving output quality over time?** → `forge-playbook` §Research loop.
   - **Safety / permissions / jail questions?** → `sandbox-and-safety`.
3. Execute the chosen workflow end-to-end. Do not skip verification because
   "it probably worked" — `validate_model` and `model_score` exist so you
   don't have to guess.

## Canonical order of operations

```
brainstorm (intent)  →  plan (bite-sized, tool-exact)  →  RED (failing
expectation)  →  build (CDI tools)  →  GREEN (validate/score)  →  export
→  verification-before-completion (re-run checks on the FINAL artifacts)
```

## Ground rules

- **Evidence over vibes.** Results carry `evidence` / `limitations` — read
  them; put your own proofs there too (hashes, counts, similarity numbers).
- **One metric.** When iterating on quality, `model_score` is the number
  that decides kept-vs-discarded. Don't argue with the ledger.
- **Timebox experiments.** ~5 minutes per change, then score and log
  (`research_append`). An unbounded experiment is a rabbit hole.
- **Red before green.** Write down the check that should fail right now
  (a validate error you expect, a compare threshold you want) before you
  change anything.
- **Nothing is done until the final artifacts re-pass the checks** on disk
  (`.bbmodel` → `.geo.json` → `.mcaddon` → `check_pack`), not just in the
  in-memory session.
