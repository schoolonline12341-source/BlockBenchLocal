# AI Quickstart — Autonomous Usage Guide for AI Agents & Developers

**BlockBenchLocal** is built so that when you share this repository with **any AI coding or modeling agent** (Claude Code, Codex, OpenAI Agents, Cursor, Windsurf, Gemini, or custom Python/Node bots), the AI can create, texture, animate, validate, and package 3D Blockbench & Minecraft Bedrock models **freely with zero manual GUI setup**.

All runtime JavaScript bundles in [`bundles/`](bundles/) are pre-compiled and committed — **only Node.js 18+ is needed** (plus Python 3 for [`mobkit/`](mobkit/) or Rust `cargo` if compiling [`bbtool/`](bbtool/)).

---

## Mode 1: Pure Shell CLI (Zero Server, Zero Browser — Works Anywhere)

Any AI agent with bash/terminal access can inspect and call all MCP tools directly via [`scripts/call-tool.mjs`](scripts/call-tool.mjs). When no Blockbench GUI window is connected, it automatically executes in the built-in **Pure-Node Headless Engine** ([`server/src/headless-engine.ts`](server/src/headless-engine.ts)) and persists session state across commands in `output/.headless-session.json`:

```bash
# List all 75 MCP tools
node scripts/call-tool.mjs --list

# Create a rigged, textured, animated Bedrock mob headlessly
node scripts/call-tool.mjs create_project '{"name":"ember_hound","format":"bedrock"}'
node scripts/call-tool.mjs add_groups '{"groups":[{"name":"root","origin":[0,0,0]},{"name":"body","parent":"root","origin":[0,7,0]},{"name":"head","parent":"body","origin":[0,9,-6]}]}'
node scripts/call-tool.mjs add_cubes '{"cubes":[{"name":"torso","parent":"body","from":[-3,5,-6],"to":[3,10,6]},{"name":"snout","parent":"head","from":[-2.5,7,-11],"to":[2.5,11,-6]}]}'
node scripts/call-tool.mjs generate_texture_template '{"name":"ember_hound_tex","rearrange_uv":true}'
node scripts/call-tool.mjs paint_faces '{"targets":[{"element":"torso","faces":"all","color":"#c05621"},{"element":"snout","faces":"all","color":"#ed8936"}]}'
node scripts/call-tool.mjs validate_model '{}'
node scripts/call-tool.mjs project_file '{"action":"save","path":"output/ember_hound.bbmodel"}'
node scripts/call-tool.mjs project_file '{"action":"export","format":"bedrock_geo","path":"output/ember_hound.geo.json"}'
```

You can also execute an entire multi-step build in **one process** using `--batch`:

```bash
node scripts/call-tool.mjs --batch path/to/steps.json --images output/renders
```

---

## Mode 2: Stdio MCP Server (Claude Code, Claude Desktop, Cursor, Windsurf, VS Code)

Connect [`bundles/mcp-server.js`](bundles/mcp-server.js) as a standard MCP stdio server:

```json
{
  "mcpServers": {
    "blockbench": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/BlockBenchLocal/bundles/mcp-server.js"],
      "env": {
        "BB_PURE_HEADLESS": "1"
      }
    }
  }
}
```

- With `"BB_PURE_HEADLESS": "1"`, every non-WebGL modeling, UV, RGBA PNG painting, animation, validation, and export tool works **even when Blockbench is closed**.
- As soon as a human opens **Blockbench 5.2.2 Web Studio** (`./start_studio.sh`) or **Pinned Desktop Blockbench**, commands route live to the 3D WebGL viewport (unlocking `capture_screenshot`, `capture_multi_view`, and `render_animation`).

---

## Mode 3: Self-Hosted Frozen Blockbench `5.2.2` Studio + Streamable HTTP MCP

Start the all-in-one loopback Studio & HTTP MCP hub (`127.0.0.1:8080` by default):

```bash
node bundles/mcp-http-server.js
```

- **Streamable HTTP MCP endpoint:** `http://127.0.0.1:8080/mcp` (supports both stateful `mcp-session-id` sessions and stateless single-POST JSON-RPC)
- **Frozen Blockbench `5.2.2` Web Studio:** `http://127.0.0.1:8080/`
- **Machine-readable AI manifest:** `http://127.0.0.1:8080/llms.txt`
- **Remote / Container Security:** Binding to a non-loopback address (`HOST=0.0.0.0`) requires `MCP_AUTH_TOKEN=<strong-secret>` and `Authorization: Bearer <strong-secret>`.

---

## Mode 4: Declarative Python `mobkit` & Zero-Dependency Rust `bbtool`

### Python `mobkit/` (Zero third-party pip packages)
```bash
python3 mobkit/mob_builder.py mobkit/specs/frost_golem.json --out-dir output/mobs
python3 mobkit/make_addon.py --id frost_golem --name "Frost Golem" \
  --geo output/mobs/frost_golem.geo.json \
  --texture output/mobs/frost_golem.png \
  --animation output/mobs/frost_golem.animation.json \
  --out output/addons/frost_golem.mcaddon
python3 mobkit/check_addon.py output/addons/frost_golem.mcaddon
```

### Rust `bbtool/` ("Model Doctor" — Zero external crates, `--offline` build)
```bash
cargo build --manifest-path bbtool/Cargo.toml --release --offline
./bbtool/target/release/bbtool validate examples/forest_fox.bbmodel --json
./bbtool/target/release/bbtool geo examples/forest_fox.bbmodel -o output/fox_geo/ --json
./bbtool/target/release/bbtool pack examples/forest_fox.bbmodel -o output/addons/forest_fox.mcaddon --seed v1 --json
./bbtool/target/release/bbtool check output/addons/forest_fox.mcaddon --json
```
