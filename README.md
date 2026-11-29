# BlockBenchLocal — Independent, Version-Locked Blockbench 5.2.2 + AI MCP Suite

**BlockBenchLocal** is a completely self-contained, upstream-independent 3D modeling, texturing, rigging, animation, and Minecraft Bedrock `.mcaddon` suite powered by the **Model Context Protocol (MCP)**.

It combines:
1. **75-Tool Base MCP Engine** (*clean `RenasDemirbas/BlockBenchMCP` v1.11.1.1 architecture*, GPL-3.0-or-later) — Minecraft Bedrock/Java cubes & bones, low-poly meshes (loft/extrude/inset/loop-cut/bevel), BlockSmooth subdivision, armatures/weights/IK, layered painting & PBR map baking, 2D pixel-art sprite sheets, and Hytale export — upgraded with **both Stdio (`bundles/mcp-server.js`) and Streamable HTTP (`bundles/mcp-http-server.js`) transports** plus a **Cross-Version Blockbench API Compatibility Shim (`plugin/src/compat.ts`)**.
2. **Frozen Self-Hosted Blockbench `5.2.2` Web Studio (`webapp/`)** — Official Blockbench `v5.2.2` bundled directly inside this repository with `blockbench_mcp` pre-installed, auto-connected over WebSocket, and wired to a sandboxed local disk bridge (`output/`). Runs in any browser on Windows, macOS, or Linux with **zero Blockbench installation and zero auto-update drift**.
3. **Complete Headless / CDP / MobKit / 3D Viewer Stack** (*from the BlockBench MCP Guide*) — Vendored & patched **59-tool Guide Plugin (`bundles/blockbench_mcp_guide.js`)**, CDP automation (`cdp/`), hardened HTTP gateway (`cdp/mcp_gateway.js`), declarative Mob Factory & `.mcaddon` packager/validator (`mobkit/`), and a zero-network standalone Three.js **3D Mob Viewer (`docs/mob_viewer.html`)**.

---

## Quick Start (Works in 10 Seconds — Great for Sharing!)

> Sharing this with your sister or a friend? Point them straight to **[`SIS_QUICKSTART.md`](SIS_QUICKSTART.md)**!

### 1. Launch Frozen Blockbench 5.2.2 Studio + MCP Hub
Only **Node.js 18+** is required (no `npm install` needed — all bundles are pre-compiled in [`bundles/`](bundles/)):

- **Windows:** Double-click **[`Start-Studio-Windows.bat`](Start-Studio-Windows.bat)**
- **macOS:** Double-click **[`start_studio.command`](start_studio.command)** (or run `./start_studio.sh`)
- **Linux / Codespaces:** Run `./start_studio.sh` (or `node bundles/mcp-http-server.js`)

Then open **`http://127.0.0.1:8080/`**:
- **`http://127.0.0.1:8080/`** — Full interactive **Blockbench 5.2.2** with the MCP Bridge pre-loaded (`🟢 MCP: connected`) and a **1-Click Demo Models** menu in the top-right bar!
- **`http://127.0.0.1:8080/dashboard`** — Interactive AI Setup & Copy-Paste Config Center
- **`http://127.0.0.1:8080/mcp`** — Streamable HTTP MCP endpoint (all 75 tools)
- **`http://127.0.0.1:8080/viewer`** — Standalone 3D Mob Viewer (with 5 animated mobs pre-loaded)
- **`http://127.0.0.1:8080/files`** — Download saved `.bbmodel`, `.geo.json`, `.png`, and `.mcaddon` packs
- **`http://127.0.0.1:8080/docs`** — Full built-in documentation

### 2. Connect Your AI Client (1 Command)
```bash
node scripts/configure_ai_clients.mjs
```
Automatically configures **Claude Desktop**, **Cursor**, and **Windsurf** (creating `.bak` backups first), or use the templates in [`sdk/`](sdk/):

**Stdio MCP (`Claude Desktop` / `VS Code` / `Windsurf`):**
```json
{
  "mcpServers": {
    "blockbench": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/BlockBenchLocal/bundles/mcp-server.js"]
    }
  }
}
```

**Streamable HTTP MCP (`Cursor` / `Claude Code` / `OpenAI & Anthropic Agents`):**
```json
{
  "mcpServers": {
    "blockbench": {
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

---

## Why This Stays Working Forever (4-Layer Independence Design)

| Risk | How BlockBenchLocal Eliminates It |
| :--- | :--- |
| **Upstream GitHub repos change, break, or vanish** | Full clean source for **both** MCP engines (`plugin/`, `server/`, `engines/guide-plugin/`), Three.js (`viewer/vendor/three.min.js`), and pre-built zero-dependency bundles (`bundles/*.js`) are committed directly inside this repository. Exact npm versions are pinned in `package.json` + `package-lock.json`. |
| **Blockbench updates to v6+ with breaking APIs** | **Layer A:** `webapp/` freezes complete **Blockbench `5.2.2`** inside the repo so Browser Studio never changes.<br>**Layer B:** [`releases/blockbench-5.2.2.lock.json`](releases/blockbench-5.2.2.lock.json), [`windows/Install-Desktop-5.2.2.ps1`](windows/Install-Desktop-5.2.2.ps1), and [`scripts/install_pinned_blockbench.sh`](scripts/install_pinned_blockbench.sh) pin official Desktop `5.2.2` binaries by SHA-256 with `ELECTRON_DISABLE_UPDATER=1` and isolated `--user-data-dir`.<br>**Layer C:** [`plugin/src/compat.ts`](plugin/src/compat.ts) dynamically bridges API differences (`Settings.add` ↔ `new Setting`, `animator.rotations` ↔ `animator.rotation`, `PathModule`, `SystemInfo`, and web/desktop `Filesystem` I/O) if loaded into older or newer Blockbench builds. |
| **Classic Guide plugin bugs on Blockbench 5.2.2** | Both [`patches/fix-rotation-channel.patch`](patches/fix-rotation-channel.patch) and [`patches/fix-blockbench-522-settings.patch`](patches/fix-blockbench-522-settings.patch) are applied in [`engines/guide-plugin/`](engines/guide-plugin/) and pre-compiled into [`bundles/blockbench_mcp_guide.js`](bundles/blockbench_mcp_guide.js). |

---

## Declarative Mob Factory & Bedrock `.mcaddon` Pipeline (`mobkit/`)

Zero third-party Python packages required (pure Python 3 standard library):

```bash
# 1. Compile a mob spec offline (or pass --mcp-url http://127.0.0.1:8080/mcp to build live in Blockbench!)
python3 mobkit/mob_builder.py mobkit/specs/frost_golem.json --out-dir output/mobs

# 2. Validate Bedrock 1.12.0 geometry & 1.8.0 animations offline
python3 mobkit/validate_bedrock.py output/mobs/frost_golem.geo.json output/mobs/frost_golem.animation.json

# 3. Package into an installable Minecraft Bedrock .mcaddon (Resource Pack + Behavior Pack + Spawn Egg)
python3 mobkit/make_addon.py --id frost_golem --name "Frost Golem" \
  --geo output/mobs/frost_golem.geo.json \
  --texture output/mobs/frost_golem.png \
  --animation output/mobs/frost_golem.animation.json \
  --out output/addons/frost_golem.mcaddon

# 4. Run cross-pack UUID / identifier / PNG / animation integrity checks
python3 mobkit/check_addon.py output/addons/frost_golem.mcaddon

# 5. Bundle mobs into a single offline 3D Three.js HTML viewer
python3 viewer/build_viewer.py --mobs-dir output/mobs --out docs/mob_viewer.html
```

---

## Repository Layout

- `bundles/` — Pre-built zero-install production bundles (`blockbench_mcp.js`, `mcp-server.js`, `mcp-http-server.js`, `blockbench_mcp_guide.js`)
- `plugin/` — 75-tool Blockbench plugin TypeScript source + `plugin/src/compat.ts` cross-version API & Web-Studio shim
- `server/` — Stdio MCP server (`index.ts`), hub/relay WebSocket bridge (`bridge.ts`), and all-in-one Studio + Streamable HTTP server (`http-studio.ts`)
- `webapp/` — Frozen official Blockbench `v5.2.2` web application + `studio-boot.js` auto-loader
- `engines/guide-plugin/` & `patches/` — Vendored & patched 59-tool Guide plugin (`SwagRee` v0.6.2)
- `cdp/` — Headless Electron CDP helpers, Streamable HTTP reverse-proxy gateway, Python MCP client, audit log analyzer, batch compiler & animation renderer
- `mobkit/` — Declarative Mob Builder, `.mcaddon` packager, cross-pack checker, Bedrock schema validator, and 5 mob specs (`specs/*.json`)
- `viewer/` — Offline Three.js Bedrock model & animation renderer + standalone HTML packager
- `releases/` & `windows/` & `instances/` — SHA-256 pinned Blockbench `5.2.2` lockfile, Windows Portable installer, and multi-instance headless launchers
- `sdk/` — Ready-to-use configs & Python SDK examples (`Claude`, `Cursor`, `VS Code`, `OpenAI`, `Anthropic`)
- `docs/` — Interactive HTML docs (`index.html`), standalone 3D viewer (`mob_viewer.html`), and full original guide (`guide_original.html`)
- `examples/` & `output/` — Pre-built animated `.bbmodel` gallery models (`forest_fox`, `dragon_whelp`, `dungeon_mimic`, `sentinel_drone`) + compiled mobs & `.mcaddon` packs
- `tests/` — Automated verification suite covering stdio MCP, Streamable HTTP MCP, origin security, API compatibility shims, and Bedrock `.mcaddon` integrity

---

## Rebuild & Run Tests

```bash
npm run typecheck   # TypeScript strict verification
npm run build       # Rebuilds all 4 bundles in bundles/
npm test            # Runs full end-to-end verification suite
```

## License
- **Blockbench (`webapp/`) & Base 75-tool MCP (`plugin/`, `server/`)**: [GPL-3.0-or-later](LICENSE)
- **Guide 59-tool Plugin (`engines/guide-plugin/`)**: MIT
