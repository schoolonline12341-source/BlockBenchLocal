# ⛏ bedrock-forge — headless, sandboxed, AI-native Bedrock entity forge

**bedrock-forge** re-creates Blockbench's *Bedrock entity* pipeline as a
pure-Rust, zero-GUI service: bones, cubes, box-UV packing, textures,
animations, validation, `.bbmodel` ⇄ `.geo.json`⇄ `.mcaddon` export — exposed
over **HTTP + MCP + REST + CLI** and driven through a **CDI (Container
Dependency Injection)** tool registry so every part is customizable without
recompiling.

- **100 % Rust, zero external crates** (std only; builds `--offline`), reusing
  the repo's battle-tested [`bbtool`](../bbtool/) library for validation,
  geometry compile, packaging and integrity checks.
- **Headless by design** — no browser, no GPU, no display. A software SVG
  renderer gives agents eyes (`render_svg`).
- **Sandboxed** — every path is jailed to `allowed_roots`; shell runs with a
  scrubbed env, jailed cwd, hard timeouts and capped output.
- **AI-first** — MCP transports, JSON Schemas on every tool, `/llms.txt`,
  agent **skills**, and rea-style `evidence` / `limitations` in results.

Design influences (patterns only, no code copied):
[morluto/rea](https://github.com/morluto/rea) — MCP + agent skills +
evidence-based answers ·
[storytold/craft-anything](https://github.com/storytold/craft-anything) —
pure-Rust *study → build → check → ready* loop, one engine behind CLI+MCP ·
[obra/superpowers](https://github.com/obra/superpowers) — mandatory skill
workflows: brainstorm → plan → RED/GREEN → systematic debugging →
verification-before-completion ·
[karpathy/autoresearch](https://github.com/karpathy/autoresearch) — one
metric, fixed timebox, append-only experiment ledger with keep-or-discard ·
[CAI](https://aliasrobotics.github.io/cai/) — guardrails + tool-call tracing
(audit) at a single choke point.

---

## Quick start

```bash
# build (zero deps, offline)
cargo build --manifest-path forge/Cargo.toml --release --offline

# serve on http://127.0.0.1:8000/ (dashboard + MCP + REST)
./forge/target/release/forge serve

# one-shot CLI (same 45 tools as HTTP/MCP)
./forge/target/release/forge tools
./forge/target/release/forge call model_create '{"name":"frost_wolf"}'
./forge/target/release/forge call bone_add    '{"name":"body","origin":[0,8,0]}'
./forge/target/release/forge call cube_add    '{"name":"torso","parent":"body","from":[-3,8,-2],"to":[3,14,2]}'
./forge/target/release/forge call uv_pack     '{}'
./forge/target/release/forge call validate_model '{}'

# stdio MCP for Claude Desktop / Cursor / VS Code
./forge/target/release/forge mcp
```

End-to-end proof (boots a server and exercises **every** tool family):
```bash
bash scripts/test_forge.sh        # 124 assertions, expects ALL GREEN
```

## Server surface (default `127.0.0.1:8000`)

| Route | What it does |
| --- | --- |
| `GET /` | interactive dashboard: tool picker, schema filler, runner, artifact links |
| `GET /health` | liveness `{status, version, uptime}` |
| `GET /status` | full runtime status: config, session, bridges, disabled tools |
| `GET /llms.txt` | machine-readable playbook + entire tool catalog |
| `GET /skills` · `GET /skills/<name>` | agent skill documents (`forge/skills/*.md`) |
| `GET /api/tools` | tool catalog with JSON Schemas |
| `POST /api/tools/<name>` | invoke one tool (body = arguments JSON) |
| `POST /mcp` · `GET /mcp` | MCP streamable-HTTP transport (JSON-RPC 2.0) |
| `GET /files` · `GET /files/<path>` | download exports from `export_dir` |
| `OPTIONS *` | CORS preflight (the dashboard is a first-class client) |

Auth (P0-hardened): HTTP is **always** authenticated — `serve` uses
`FORGE_AUTH_TOKEN` / `auth_token`, and generates a random token at boot if none
is supplied (printed once in the banner). Every `POST` and `/files` requires
`x-forge-token: <token>` (or `Authorization: Bearer <token>`); **query-string
tokens are rejected** (URLs leak). Additional control-plane gates: same-origin
`Origin` policy (no wildcard CORS), loopback binds answer only loopback `Host`
headers (else 421), non-loopback binds require a token to start at all, and a
`max_connections` cap (default 64) sheds load with 503. The dashboard token
field persists to `localStorage`; `/?token=` only pre-fills it client-side.
Strict deployments: start with `forge.config.strict.json`
(`FORGE_CONFIG=forge.config.strict.json forge serve`) — shell and all external
bridges disabled, only native Bedrock tools exposed.

## Tool catalog (45 tools)

**Modeling** — `model_create` `model_info` `bone_add` `bone_remove`
`bone_list` `cube_add` `cube_update` `cube_remove` `cube_list` `cube_mirror`
`uv_pack` `render_svg`
**Texture** — `texture_generate` `texture_paint`
**Animation** — `anim_create` `anim_list` `anim_remove` `keyframe_set`
`keyframe_remove`
**Pipeline** — `validate_model` `import_bbmodel` `import_geo`
`import_animation` `export_bbmodel` `export_bedrock` `pack_mcaddon`
`check_pack` `compare_models`
**Research** — `model_score` (single 0..1 quality metric) `research_append`
(keep/discard ledger) `research_report` (delta summary)
**Agent utilities** — `status` `help` `audit_tail` `fs_read` `fs_write`
`fs_list` `fs_search` `shell_exec` `skills_list` `skill_get`
**Web** — `web_fetch` (gated HTTP(S) client: status/headers/body as JSON with
caps and honest limitations; off unless `web.enabled` / `FORGE_WEB=1`)
**Bridges** — `bb_tools` `bb_call` (the repo's 75-tool Blockbench MCP engine)
`bridge_call` (any configured external CLI, e.g. rea / craft-anything)

Run `GET /api/tools` for JSON Schemas, or `forge tools`.

## The canonical loop (study → build → check → ready)

```
STUDY   import_bbmodel {"path":"examples/forest_fox.bbmodel"}   # or import_geo
BUILD   bone_add → cube_add → cube_mirror → uv_pack
        texture_generate → texture_paint → anim_create → keyframe_set
CHECK   validate_model            # OBB overlaps, ground contact, z-fighting…
        compare_models {"a":orig,"b":recreated}   # similarity 0..1 + deltas
        render_svg {"view":"iso"}                 # eyeball, zero GPU
READY   export_bbmodel → export_bedrock → pack_mcaddon → check_pack
        GET /files/…                               # download artifacts
```

The full walkthrough lives in `forge/skills/forge-playbook.md` (served at
`/skills/forge-playbook`).

## Configuration (the CDI layer)

Precedence: **CLI flags > env > `forge.config.json` > defaults.**

```jsonc
{
  "host": "127.0.0.1",            // bind address (loopback by default)
  "port": 8000,
  "allow_non_loopback": false,     // safety latch for 0.0.0.0 binds
  "auth_token": null,              // or FORGE_AUTH_TOKEN
  "session_path": "output/.forge-session.json",
  "export_dir": "output/forge",
  "skills_dir": "forge/skills",
  "shell": { "enabled": true, "timeout_ms": 15000,
             "max_output_bytes": 65536, "deny": [] },
  "disabled_tools": ["shell_exec"],           // CDI: switch tools off
  "bridges": [                                 // CDI: repoint ecosystems
    { "name": "bb",     "enabled": true,
      "command": ["node", "scripts/call-tool.mjs"], "cwd": "." },
    { "name": "rea",    "enabled": false, "command": ["npx", "rea-agents"] },
    { "name": "craft",  "enabled": false, "command": ["craft-anything"] }
  ],
  "mcp_name": "bedrock-forge", "mcp_version": "1.0.0"
}
```

Env overrides: `FORGE_CONFIG` `FORGE_HOST` `FORGE_PORT` `FORGE_AUTH_TOKEN`
`FORGE_ALLOW_NON_LOOPBACK=1` `FORGE_DISABLED_TOOLS=a,b`.

**How CDI works here:** tools are `ToolDef`s (name + description + JSON Schema
+ handler `fn(&Ctx, &Json)`) registered into one `Container`. Handlers never
touch globals — they receive the injected `Ctx` (config `RwLock`, session
`RwLock`, clock). The HTTP layer, MCP transports and CLI all drive the *same*
container, so enabling/disabling/replacing a tool or swapping a bridge is a
config edit, not a code change.

## Validation gates (pack contract)

`validate_model` returns three layers:

- `valid` — no hard errors (historical semantics, kept for compatibility),
- `ready_for_pack` — **no error-severity finding under the active policy**;
  this is what `pack_mcaddon` enforces (fail-closed, before any bytes are
  written), and what `model_score`'s main component tracks,
- `findings[]` — stable rule ids (`dup_uuid`, `orphan_ref`, `zero_volume`,
  `anim_missing_bone`, `ground_deviation`, `obb_overlap`, `zfight_coplanar`,
  `non_finite`, `uv_out_of_bounds`, `uv_overlap`, `empty_model`,
  `anim_pose_overlap`, `dup_bone_name`, `box_uv_fractional`, `uv_stretch`,
  `mixel_density`, `generic_naming`, plus the anti-stiffness animation
  sweep: `anim_loop_seam`/`anim_scale_swap`/`anim_molang_curve` (errors),
  `anim_linear_overuse`, `anim_dead_hold`, `anim_twinned_sync`,
  `anim_single_axis_core`, `anim_dense_keys`, `anim_catmull_plateau`,
  `anim_bezier_export` (warnings), …)
  with `error|warning|info` severity + subject + detail,
- `not_checked[]` — everything deliberately skipped (never silently passed).

Policy args: `ground_policy: grounded|floating` (default grounded — flying
entities must say so), `allow_obb_overlap` (intentional layered geometry),
`strict_zfight`, `sample_animations` (pose sampling at key times + midpoints,
rotation + position channels, additive-to-rest convention, evidence carries `t=`;
  `strict_uv_overlap` promotes pairwise UV overlap to blocking).

**Research ledger (autoresearch):** `research_append` records
`candidate_sha256`, `validator_version`, `profile`, `gates{ready_for_pack,
blocking}` computed from the actual session — and **downgrades `kept` to
`inconclusive`** unless the gate passes AND the score strictly improved.
`research_report` flags mixed `validator_version` entries as incomparable.

**Preview honesty:** `render_svg` applies rest-pose element/bone rotations
(ZYX, same as validation) but returns `visual_status: "not_checked"` — it is a
structural schematic, never a texture/animation/gameplay pass.

**Locator round-trip:** `kind:"locator"` elements export to Bedrock bone
`locators` and import back (unit-tested) — attachment points survive
`.bbmodel → .geo.json → .bbmodel`.

**Cross-pipeline conformance:** `bash scripts/conformance.sh` compiles a pinned
example with Rust bbtool and feeds the exact output to the independent Python
`mobkit/validate_bedrock.py` — the two Bedrock pipelines must agree.

## Apps & websites (CLI-Anything style)

`web_fetch` connects the agent to local apps and websites under the same
fail-closed posture as `shell`: **off unless** `web.enabled` (config) or
`FORGE_WEB=1`. Policy is pure Rust (http/https only, no URL userinfo,
link-local/metadata IPs always denied, `allow`/`deny` host lists,
`allow_private` toggle, time/size/redirect caps, header sanitisation);
system `curl` only performs sockets/TLS, and redirect targets are re-checked
against the same policy. Response JSON carries `status`, `headers`, `body`,
`truncated`, `elapsed_ms` and an honest `limitations` list (DNS-level SSRF
not_checked). `"extract":"text"` gives browser-use-style readable content
(scripts/styles/tags stripped, entities decoded — no JS, so SPA content stays
not_checked).

Headless CLI verbs (no server required):

```bash
forge tools                     # full tool catalog + JSON Schemas
forge call validate_model '{}'  # any tool, in-process, JSON on stdout
forge mcp                       # MCP over stdio
```

The `clihub` bridge (disabled by default) plugs into the
[CLI-Anything](https://github.com/HKUDS/CLI-Anything) ecosystem —
`pip install cli-anything-hub`, enable the bridge, then
`bridge_call {"bridge":"clihub","args":["search","..."]}`. See
`skills/cli-anything-bridge.md`.

**Modeling/animation discipline** (adapted from the community Blockbench
skill corpus — sources and licenses in `skills/CREDITS`):
`skills/blockbench-modeling-rules.md` (budgets, UV/texel rules, vanilla
textures, naming), `skills/blockbench-animation-rigging.md` (pivots,
anti-stiffness, interpolation, loops), gated by `skills/quality-review.md`.
The audit ideas from those repos are ported as first-class
`validate_model` findings: `dup_bone_name`, `box_uv_fractional`,
`uv_stretch`, `mixel_density`, `generic_naming`, plus the `anim_*`
anti-stiffness sweep (loop seam, scale swaps, Molang/curve conflicts,
linear overuse, dead holds, twinning, dense keys). Boss/attack effect
attach points: `skills/bedrock-particle-vfx.md` (Bedrock/Snowstorm rules;
particle files themselves are not yet written by our packer — the skill
says so).

## Security model

- **Path jail** — every read/write resolves through one canonicalizer:
  `..` refused, canonical result must sit under `allowed_roots`.
- **Shell jail** — `/bin/sh -c`, cwd jailed, env scrubbed (`PATH HOME LANG
  TERM`), no stdin, hard kill at `timeout_ms`, output capped and drained
  (never wedges the child), deny-substrings with a conservative **default
  guardrail set** (raw-disk/mkfs/fork-bomb/passwd redirections) overridable
  via `shell.deny`.
- **Audit trail** — every invocation (incl. refusals) is traced at the CDI
  choke point to `output/.forge-audit.jsonl` + `audit_tail`; arguments are
  never logged (metadata only).
- **Bind policy** — loopback default; non-loopback requires
  `allow_non_loopback`, and *without* a token `shell_exec` is force-disabled.
- **Honest limits** — this is workspace discipline, not an OS container; the
  shell still runs as your user. See `/skills/sandbox-and-safety`.

## Architecture

```
forge/
  src/main.rs        CLI: serve | tools | call | mcp
  src/config.rs      config loading + env + bind policy
  src/cdi.rs         CDI container: ToolDef registry + injected Ctx
  src/http.rs        std-only HTTP/1.1 server (thread-per-conn) + routes
  src/mcp.rs         MCP JSON-RPC (HTTP + stdio transports)
  src/session.rs     one active .bbmodel, persisted after every mutation
  src/bbwrite.rs     BbModel → Blockbench .bbmodel serializer
  src/sandbox.rs     path jail + guarded process execution
  src/uvx.rs         box-UV math (exact Blockbench/Minecraft layout)
  src/pngx.rs        pure-Rust PNG encode/decode (stored-deflate zlib)
  src/sha256.rs      evidence hashing
  src/render.rs      headless SVG renderer (iso/front/side/top)
  src/audit.rs       CAI-style tool-call tracing (JSONL + ring)
  src/tools/*        the 45 tool handlers + JSON Schemas
  src/dashboard.html zero-dependency dashboard (include_str!)
  skills/*.md        agent skills served at /skills
```

Reused from `bbtool` (now a lib+bin): JSON, `.bbmodel` parsing, 15-axis OBB
validation, Bedrock geometry/animation compile, `.mcaddon` ZIP packer,
integrity checker, CRC32 + zlib inflate.

## Testing

| Layer | Command |
| --- | --- |
| Unit (45 tests) | `cargo test --manifest-path forge/Cargo.toml --offline` |
| bbtool regression (18 tests) | `cargo test --manifest-path bbtool/Cargo.toml --offline` |
| bbtool e2e | `bash scripts/verify_bbtool_e2e.sh` |
| Rust↔Python conformance | `bash scripts/conformance.sh` |
| forge e2e (124 asserts) | `bash scripts/test_forge.sh` |

## License

GPL-3.0-or-later (same as the rest of the repository).
