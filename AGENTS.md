# AGENTS.md — AI Modeling, Texturing & Animation Playbook for BlockBenchLocal

Drop this file (or reference [`llms.txt`](llms.txt) / [`AI_QUICKSTART.md`](AI_QUICKSTART.md)) in any AI coding or 3D modeling agent workspace driving **BlockBenchLocal**.

## 1. Available Execution Modes & MCP Transports
- **Zero-GUI CLI (`scripts/call-tool.mjs`):** `node scripts/call-tool.mjs <tool_name> '<json>'` (or `--list`, `--batch <file.json>`). Automatically uses a live Blockbench window if connected on `127.0.0.1:8188`, or runs in the built-in **Pure-Node Headless Engine** (`server/src/headless-engine.ts`) persisting state in `output/.headless-session.json`.
- **Stdio MCP (`bundles/mcp-server.js`):** Exposes all **75 tools** over stdio (set `BB_PURE_HEADLESS=1` in headless environments without a GUI).
- **Streamable HTTP MCP (`bundles/mcp-http-server.js`):** Serves `http://127.0.0.1:8080/mcp` alongside the Frozen Blockbench `5.2.2` Web Studio at `http://127.0.0.1:8080/` (set `MCP_AUTH_TOKEN` whenever binding `HOST` to a non-loopback interface).
- **Rust Model Doctor (`bbtool/`):** Zero-dependency Rust CLI (`validate`, `geo`, `pack`, `check`) with `--json` output for fast deterministic OBB checks and `.mcaddon` packaging.
- **Bedrock-only agent policy (binding):** Scope is Minecraft **Bedrock entities and `.mcaddon` output only** — do not switch to Java/Hytale/free-mesh formats unless the user explicitly changes scope. Before modeling: inspect `status` + skills, identify the target Bedrock profile, references, ground policy and acceptance checks; study references before building. Verify with the gates: `validate_model` (structured findings + `ready_for_pack`), pose sampling, compile to staging, `pack_mcaddon` (stage → check → atomic publish), `check_pack` on the exact artifact, hashes recorded. A structural SVG is **not** a visual pass (`visual_status: not_checked`); mark visual/in-game checks not_checked unless evidence exists. Never bypass a failed gate — report the rule id and the smallest safe correction. Human approval is required before distributing/installing an `.mcaddon`. Claim only what the fresh command output proves. Full plan: `docs/superpowers/plans/2026-12-18-blockbenchlocal-bedrock.md`.

- **`bedrock-forge` (`forge/`): Pure-Rust headless HTTP service on `127.0.0.1:8000` with the same modeling pipeline as MCP (`POST /mcp`), REST (`POST /api/tools/<name>`), CLI (`forge call <tool> '<json>'` / `forge mcp`), agent skills (`GET /skills`), a `/llms.txt` playbook and a path/shell jail. Start with `GET /api/tools`, then `model_create`/`import_bbmodel` → `validate_model` → `export_bedrock` → `pack_mcaddon`. Customization lives in `forge.config.json` (CDI: enable/disable tools, bridges, roots, limits).

## 2. Coordinate & Rigging Conventions (Minecraft / Bedrock)
- **Units:** `1` unit = `1/16` block (`16×16×16` = 1 full block). Ground plane is `Y = 0`, `+Y` is up.
- **Facing:** Models face **NORTH (`-Z`)**. `+X` is east (model's left), `-X` is west (model's right), `+Z` is south (back). Use camera preset `"north"` for front views.
- **Groups ARE Bones:** Cubes cannot be keyframed directly in Bedrock. Always create a bone hierarchy with `add_groups`, set accurate joint `origin` pivots (e.g. shoulder `[5, 22, 0]`, hip `[1.9, 12, 0]`), and parent cubes under those groups.
- **Euler Rotations:** Degrees, ZYX intrinsic order. Keyframe rotations are **deltas** added to the bone's rest pose.

## 3. Recommended End-to-End Build Sequence (75-Tool Engine)
1. `get_status` → check connection, `runtime_mode` (`web-studio`, `desktop`, or `pure-headless-node`), and `features`.
2. `create_project` → pick `bedrock` (animated Minecraft mobs), `java_block`, `free` (meshes/armatures/glTF), or `skin`.
3. `add_groups` → create root, body, head, limbs, tail with exact joint `origin` pivots.
4. `add_cubes` (or `add_loft` / `add_mesh_primitive` in live `free` format) → build geometry (`mirror: true` for symmetric limbs).
5. `generate_texture_template` → pack clean non-overlapping UVs **before** painting.
6. `paint_faces` / `paint_texture` → lay down base colors, gradients, pixel details, eyes, and `blend_seams`.
7. `create_animation` + `set_keyframes` / `mirror_keyframes` → add `idle` and `walk` clips (`snap: false` when exact decimal timestamps are needed).
8. `validate_model` + `query_geometry` (plus `capture_screenshot` when WebGL Studio is open, or `bbtool validate <file.bbmodel> --json` in headless mode) → verify ground contact (`Y = 0`), zero OBB overlaps, and zero z-fighting.
9. `project_file` (`save` `.bbmodel` + `export` `bedrock_geo`) + `export_animations`.
10. Bedrock `.mcaddon` packaging & verification: run `bbtool pack` + `bbtool check` (or `python3 mobkit/make_addon.py` + `python3 mobkit/check_addon.py`).

## 4. Safety Rules for `eval_code`
- **Never** call `require('fs')`, `require('os')`, `require('child_process')`, etc. inside `eval_code` — Desktop Blockbench gates native Node modules behind a synchronous modal dialog.
- Instead use `Blockbench.writeFile`, `Blockbench.read`, `PathModule`, and the paths returned by `get_status` (all polyfilled transparently across Desktop and Web Studio via [`plugin/src/compat.ts`](plugin/src/compat.ts)).
