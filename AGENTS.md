# AGENTS.md — AI Modeling, Texturing & Animation Playbook for BlockBenchLocal

Drop this file (or reference it) in any AI coding/modeling agent workspace driving **BlockBenchLocal**.

## 1. Available MCP Transports
- **Stdio (Claude Desktop / Cursor / VS Code / Windsurf):** `node bundles/mcp-server.js` (exposes all **75 tools**, connects via hub/relay on `ws://127.0.0.1:8188/blockbench`).
- **Streamable HTTP (OpenAI Agents / Anthropic MCP / Cursor HTTP / Python):** `http://127.0.0.1:8080/mcp` (served by `node bundles/mcp-http-server.js`, alongside the Frozen Blockbench `5.2.2` Web Studio at `http://127.0.0.1:8080/`).
- **Classic 59-tool Guide Plugin (optional headless compatibility):** `bundles/blockbench_mcp_guide.js` (`http://127.0.0.1:39741/mcp`).

## 2. Coordinate & Rigging Conventions (Minecraft / Bedrock)
- **Units:** `1` unit = `1/16` block (`16×16×16` = 1 full block). Ground plane is `Y = 0`, `+Y` is up.
- **Facing:** Models face **NORTH (`-Z`)**. `+X` is east (model's left), `-X` is west (model's right), `+Z` is south (back). Use camera preset `"north"` for front views.
- **Groups ARE Bones:** Cubes cannot be keyframed directly in Bedrock. Always create a bone hierarchy with `add_groups`, set accurate joint `origin` pivots (e.g. shoulder `[5, 22, 0]`, hip `[1.9, 12, 0]`), and parent cubes under those groups.
- **Euler Rotations:** Degrees, ZYX intrinsic order. Keyframe rotations are **deltas** added to the bone's rest pose.

## 3. Recommended End-to-End Build Sequence (75-Tool Engine)
1. `get_status` → check connection, `paths`, and `features`.
2. `create_project` → pick `bedrock` (animated Minecraft mobs), `java_block`, `free` (meshes/armatures/glTF), or `skin`.
3. `add_groups` → create root, body, head, limbs, tail with exact joint `origin` pivots.
4. `add_cubes` (or `add_loft` / `add_mesh_primitive` in `free` format) → build geometry (`mirror: true` for symmetric limbs).
5. `generate_texture_template` → pack clean non-overlapping UVs **before** painting!
6. `paint_faces` / `paint_texture` → lay down base colors, world-space gradients (`space: "world"`), fur `strands`, eyes, and `blend_seams`.
7. `create_animation` + `set_keyframes` / `mirror_keyframes` → add `idle` and `walk` clips (`snap: false` when exact decimal timestamps are needed).
8. `validate_model` + `query_geometry` + `capture_screenshot` → verify ground contact (`Y = 0`), zero z-fighting, and silhouette from multiple angles.
9. `project_file` (`save` `.bbmodel` + `export` `bedrock_geo` / `gltf`) + `export_animations`.
10. Optional Bedrock packaging: run `python3 mobkit/make_addon.py` + `python3 mobkit/check_addon.py` to produce a verified `.mcaddon`!

## 4. Safety Rules for `eval_code`
- **Never** call `require('fs')`, `require('os')`, `require('child_process')`, etc. inside `eval_code` — Desktop Blockbench gates native Node modules behind a synchronous modal dialog.
- Instead use `Blockbench.writeFile`, `Blockbench.read`, `PathModule`, and the paths returned by `get_status` (all polyfilled transparently in both Desktop and Web Studio via `plugin/src/compat.ts`).
