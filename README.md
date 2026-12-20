# BlockBenchLocal — Independent, Version-Locked Blockbench 5.2.2 + AI MCP & Headless Suite

**BlockBenchLocal** is a self-contained, upstream-independent, security-hardened 3D modeling, texturing, rigging, animation, and Minecraft Bedrock `.mcaddon` suite designed to be **shared freely with AI agents** and developers.

It combines:
1. **75-Tool MCP Engine + Pure-Headless AI Fallback** (*based on `RenasDemirbas/BlockBenchMCP` v1.11.1.1*, [GPL-3.0-or-later](LICENSE)) — Minecraft Bedrock/Java cubes & bones, low-poly meshes (loft/extrude/inset/loop-cut/bevel), BlockSmooth subdivision, armatures/weights/IK, layered painting & PBR map baking, 2D pixel-art sprite sheets, and Hytale export — upgraded with **Stdio (`bundles/mcp-server.js`)**, **Streamable HTTP (`bundles/mcp-http-server.js`)**, a **Zero-GUI Pure-Node Headless Engine (`server/src/headless-engine.ts`)**, and a **Cross-Version Blockbench API Compatibility Shim (`plugin/src/compat.ts`)**.
2. **Frozen Self-Hosted Blockbench `5.2.2` Web Studio (`webapp/`)** — Official Blockbench `v5.2.2` bundled directly inside this repository with `blockbench_mcp` pre-installed, auto-connected over WebSocket, and wired to an authenticated, path-sandboxed workspace disk bridge (`output/`). Runs in any browser on Windows, macOS, or Linux with **zero Blockbench installation and zero auto-update drift**.
3. **Zero-Dependency Rust `bbtool` ("Model Doctor" — [`bbtool/`](bbtool/))** — Pure safe Rust (`#![forbid(unsafe_code)]`, zero external crates, `--offline` buildable) CLI providing 15-axis 3D OBB SAT overlap validation (`bbtool validate`), deterministic `.bbmodel` → Bedrock `1.12.0` `.geo.json` + `1.8.0` `.animation.json` + `.png` compilation (`bbtool geo`), RFC-4122 `.mcaddon` packaging (`bbtool pack`), and cross-pack archive integrity verification (`bbtool check`).
4. **Declarative Python `mobkit/` & Offline 3D Viewer (`viewer/`)** — Zero-pip-dependency Mob Builder, Bedrock schema validator, `.mcaddon` packager/checker, CDP automation (`cdp/`), and standalone Three.js **3D Mob Viewer (`docs/mob_viewer.html`)**.
5. **Pure-Rust `bedrock-forge` AI Sandbox (`forge/`)** — Zero-external-crate, headless HTTP+MCP+REST+CLI service on **`127.0.0.1:8000`** that re-creates the Blockbench Bedrock-entity pipeline (bones/cubes/box-UV/textures/animations → validate → `.bbmodel`/`.geo.json`/`.mcaddon`) behind a **CDI (Container Dependency Injection)** tool registry with 45 sandboxed tools, JSON Schemas, agent skills, `/llms.txt`, a zero-JS-dependency dashboard, and bridges to the75-tool engine, [rea](https://github.com/morluto/rea) and [craft-anything](https://github.com/storytold/craft-anything). See [`forge/README.md`](forge/README.md).

---

## Quick Start (For AI Agents & Humans)

> Sharing this repo with an AI agent? Point it straight to **[`AI_QUICKSTART.md`](AI_QUICKSTART.md)**, **[`llms.txt`](llms.txt)**, and **[`AGENTS.md`](AGENTS.md)** (see also **[`Share_QUICKSTART.md`](Share_QUICKSTART.md)**).

### A. Zero-GUI CLI for AI Agents (Works Immediately — No `npm install`, No Browser Needed)
All production bundles are pre-compiled in [`bundles/`](bundles/):

```bash
# List all 75 MCP tools
node scripts/call-tool.mjs --list

# Create, rig, UV-pack, paint, validate & export a model headlessly from any terminal
node scripts/call-tool.mjs create_project '{"name":"frost_wolf","format":"bedrock"}'
node scripts/call-tool.mjs add_groups '{"groups":[{"name":"root","origin":[0,0,0]},{"name":"body","parent":"root","origin":[0,8,0]}]}'
node scripts/call-tool.mjs add_cubes '{"cubes":[{"name":"torso","parent":"body","from":[-3,5,-6],"to":[3,11,6]}]}'
node scripts/call-tool.mjs generate_texture_template '{"name":"frost_wolf_tex","rearrange_uv":true}'
node scripts/call-tool.mjs paint_faces '{"targets":[{"element":"torso","faces":"all","color":"#63b3ed"}]}'
node scripts/call-tool.mjs validate_model '{}'
node scripts/call-tool.mjs project_file '{"action":"save","path":"output/frost_wolf.bbmodel"}'
```

### B. Launch Frozen Blockbench `5.2.2` Browser Studio + Loopback MCP Hub
- **Windows:** Double-click **[`Start-Studio-Windows.bat`](Start-Studio-Windows.bat)**
- **macOS:** Double-click **[`start_studio.command`](start_studio.command)** (or run `./start_studio.sh`)
- **Linux:** Run `./start_studio.sh` (or `node bundles/mcp-http-server.js`)

By default, the Studio server binds **strictly to `127.0.0.1:8080`** (and refuses non-loopback binds unless `MCP_AUTH_TOKEN` is set):
- **`http://127.0.0.1:8080/`** — Full interactive **Blockbench 5.2.2** with the MCP Bridge pre-loaded (`🟢 MCP: connected`) and a **Quick Demo Models** menu
- **`http://127.0.0.1:8080/mcp`** — Streamable HTTP MCP endpoint (all 75 tools)
- **`http://127.0.0.1:8080/llms.txt`** — Machine-readable AI instructions
- **`http://127.0.0.1:8080/dashboard`** — Interactive AI Setup & Copy-Paste Config Center
- **`http://127.0.0.1:8080/viewer`** — Standalone 3D Mob Viewer (with 5 animated mobs pre-loaded)
- **`http://127.0.0.1:8080/files`** — Download saved `.bbmodel`, `.geo.json`, `.png`, and `.mcaddon` packs
- **`http://127.0.0.1:8080/docs`** — Full built-in documentation

### C. Connect Any MCP Client (`Claude Desktop`, `Claude Code`, `Cursor`, `VS Code`, `Windsurf`)
```bash
node scripts/configure_ai_clients.mjs
```
Or use the ready-made templates in [`sdk/`](sdk/):

**Stdio MCP (`Claude Desktop` / `VS Code` / `Windsurf` / `Claude Code`):**
```json
{
  "mcpServers": {
    "blockbench": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/BlockBenchLocal/bundles/mcp-server.js"],
      "env": { "BB_PURE_HEADLESS": "1" }
    }
  }
}
```

**Streamable HTTP MCP (`Cursor` / `OpenAI & Anthropic Agents`):**
```json
{
  "mcpServers": {
    "blockbench": {
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

### D. `bedrock-forge` — Pure-Rust Headless AI Sandbox (`127.0.0.1:8000`)
```bash
cargo build --manifest-path forge/Cargo.toml --release --offline
./forge/target/release/forge serve           # dashboard + MCP + REST on http://127.0.0.1:8000/

# Same tools from the CLI:
./forge/target/release/forge call import_bbmodel '{"path":"examples/forest_fox.bbmodel"}'
./forge/target/release/forge call validate_model '{}'
./forge/target/release/forge call pack_mcaddon '{"namespace":"custom"}'

# Prove everything end-to-end (110 assertions: modeling → export → jail → MCP):
bash scripts/test_forge.sh
```

---

## Why This Stays Working Forever (4-Layer Independence Design)

| Risk | How BlockBenchLocal Eliminates It |
| :--- | :--- |
| **Upstream GitHub repos change, break, or vanish** | Complete TypeScript source (`plugin/`, `server/`), zero-dependency Rust source (`bbtool/`), Three.js (`viewer/vendor/three.min.js`), and pre-built standalone bundles (`bundles/*.js`) with reproducible byte-identical CI verification are committed directly in-tree. |
| **Blockbench updates to v6+ with breaking APIs** | **Layer A:** `webapp/` freezes complete **Blockbench `5.2.2`** inside the repo so Browser Studio never drifts.<br>**Layer B:** [`releases/blockbench-5.2.2.lock.json`](releases/blockbench-5.2.2.lock.json), [`windows/Install-Desktop-5.2.2.ps1`](windows/Install-Desktop-5.2.2.ps1), and [`scripts/install_pinned_blockbench.sh`](scripts/install_pinned_blockbench.sh) verify official Desktop `5.2.2` binaries by exact byte size + SHA-256 with `ELECTRON_DISABLE_UPDATER=1`.<br>**Layer C:** [`plugin/src/compat.ts`](plugin/src/compat.ts) dynamically bridges API differences (`Settings.add` ↔ `new Setting`, `animator.rotations` ↔ `animator.rotation`, `PathModule`, `SystemInfo`, and web/desktop `Filesystem` I/O).<br>**Layer D:** Controlled security upgrades to newer upstream tags (e.g. `v5.2.4`) are automated via [`scripts/check_blockbench_release.mjs`](scripts/check_blockbench_release.mjs) (documented in [`SECURITY.md`](SECURITY.md)). |
| **Headless AI environments lack WebGL / X11** | [`server/src/headless-engine.ts`](server/src/headless-engine.ts), [`bbtool/`](bbtool/), and [`mobkit/`](mobkit/) execute modeling, box-UV packing, RGBA PNG painting, keyframe animation, 15-axis OBB validation, and `.bbmodel`/`.geo.json`/`.mcaddon` packaging with zero browser or GPU required. |

---

## Rust `bbtool` ("Model Doctor") & Python `mobkit` Pipelines

### Rust `bbtool/` (Zero External Crates)
```bash
cargo build --manifest-path bbtool/Cargo.toml --release --offline

# 1. Validate 3D OBB intersections, ground contact (Y=0), coplanar z-fighting & bone sanity
./bbtool/target/release/bbtool validate examples/forest_fox.bbmodel

# 2. Compile .bbmodel -> deterministic Bedrock 1.12.0 .geo.json + 1.8.0 .animation.json + .png
./bbtool/target/release/bbtool geo examples/forest_fox.bbmodel -o output/fox_bedrock/

# 3. Package into an installable Minecraft Bedrock .mcaddon (RP + BP + RFC-4122 UUIDs)
./bbtool/target/release/bbtool pack examples/forest_fox.bbmodel -o output/addons/forest_fox.mcaddon --seed v1

# 4. Run cross-pack UUID / entity / geometry / PNG IHDR / animation integrity checks
./bbtool/target/release/bbtool check output/addons/forest_fox.mcaddon
```

### Python `mobkit/` (Pure Python 3 Standard Library)
```bash
python3 mobkit/mob_builder.py mobkit/specs/frost_golem.json --out-dir output/mobs
python3 mobkit/validate_bedrock.py output/mobs/frost_golem.geo.json output/mobs/frost_golem.animation.json
python3 mobkit/make_addon.py --id frost_golem --name "Frost Golem" \
  --geo output/mobs/frost_golem.geo.json \
  --texture output/mobs/frost_golem.png \
  --animation output/mobs/frost_golem.animation.json \
  --out output/addons/frost_golem.mcaddon
python3 mobkit/check_addon.py output/addons/frost_golem.mcaddon
python3 viewer/build_viewer.py --mobs-dir output/mobs --out docs/mob_viewer.html
```

---

## Repository Layout

- [`AI_QUICKSTART.md`](AI_QUICKSTART.md), [`llms.txt`](llms.txt), [`AGENTS.md`](AGENTS.md), [`Share_QUICKSTART.md`](Share_QUICKSTART.md) — AI agent onboarding, CLI workflows, and modeling conventions
- [`bundles/`](bundles/) — Pre-built standalone production bundles (`blockbench_mcp.js`, `mcp-server.js`, `mcp-http-server.js`) + [`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt)
- [`bbtool/`](bbtool/) — Zero-dependency pure-Rust headless model doctor (`validate`, `geo`, `pack`, `check`) — also consumed as a library by `forge/`
- [`forge/`](forge/) — **bedrock-forge**: pure-Rust headless sandboxed AI service (`127.0.0.1:8000`) with MCP/REST/CLI transports, CDI tool registry, path/shell jails, agent skills and SVG preview ([`forge/README.md`](forge/README.md)) + [`forge.config.json`](forge.config.json) + [`scripts/test_forge.sh`](scripts/test_forge.sh)
- [`plugin/`](plugin/) — 75-tool Blockbench plugin TypeScript source + [`plugin/src/compat.ts`](plugin/src/compat.ts) cross-version API & Web-Studio shim
- [`server/`](server/) — Stdio MCP server (`index.ts`), hub/relay WebSocket bridge (`bridge.ts`), Pure-Node Headless Engine (`headless-engine.ts`), and loopback-hardened Studio + Streamable HTTP server (`http-studio.ts`)
- [`webapp/`](webapp/) — Frozen official Blockbench `v5.2.2` web application + [`webapp/studio-boot.js`](webapp/studio-boot.js) auto-loader
- [`mobkit/`](mobkit/) — Declarative Mob Builder, `.mcaddon` packager, cross-pack checker, Bedrock schema validator, and 5 mob specs (`specs/*.json`)
- [`viewer/`](viewer/) — Offline Three.js Bedrock model & animation renderer + standalone HTML packager
- [`cdp/`](cdp/) — Headless Electron CDP helpers, Streamable HTTP reverse-proxy gateway, Python MCP client, and audit log analyzer
- [`releases/`](releases/) & [`windows/`](windows/) & [`instances/`](instances/) — Byte-size & SHA-256 pinned Blockbench `5.2.2` lockfile, release upgrade verifier (`scripts/check_blockbench_release.mjs`), Windows Portable installer, and multi-instance launchers
- [`sdk/`](sdk/) — Ready-to-use configs & Python SDK examples (`Claude`, `Cursor`, `VS Code`, `OpenAI`, `Anthropic`)
- [`docs/`](docs/) — Interactive HTML docs (`index.html`) and standalone 3D viewer (`mob_viewer.html`)
- [`examples/`](examples/) & [`output/`](output/) — Pre-built animated `.bbmodel` gallery models (`forest_fox`, `dragon_whelp`, `dungeon_mimic`, `sentinel_drone`) + compiled mobs & `.mcaddon` packs
- [`tests/`](tests/) — Automated verification runner covering stdio MCP, Streamable HTTP MCP, auth & loopback gates, Pure-Node headless CLI, API compat shims, repo link/license integrity, and Bedrock `.mcaddon` checks

---

## Rebuild & Run All Tests

```bash
npm run typecheck   # Strict TypeScript verification (strict: true, noImplicitAny: true)
npm run build       # Rebuilds all standalone bundles in bundles/
npm test            # Runs all automated Node, security, headless, link/license, and Python suites

# Rust suites (require a Rust toolchain; zero crates.io dependencies)
cargo test --manifest-path bbtool/Cargo.toml --offline   # Model Doctor unit tests
cargo test --manifest-path forge/Cargo.toml --offline    # bedrock-forge unit tests (45)
bash scripts/verify_bbtool_e2e.sh                        # bbtool end-to-end pipeline
bash scripts/test_forge.sh                               # bedrock-forge end-to-end (110 asserts)
```

## License

Distributed under **[GPL-3.0-or-later](LICENSE)**. Bundled third-party package notices are reproduced in **[`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt)** and **[`bundles/THIRD_PARTY_LICENSES.txt`](bundles/THIRD_PARTY_LICENSES.txt)**.
