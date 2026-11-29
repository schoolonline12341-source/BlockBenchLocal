# Hey! Quick-Start Guide (Zero Stress, Works Forever) 🎨🧊

Everything in this folder is **self-contained and version-locked** so it will keep working even if Blockbench or GitHub projects change in the future. You are completely free to use, edit, and share everything here!

---

## Step 1: Make sure Node.js is installed (one-time check)
Open a terminal (Command Prompt / PowerShell on Windows, or Terminal on Mac) and type:
```bash
node -v
```
If you see `v18`, `v20`, `v22`, or newer — you're ready!
If not, download the free **LTS** installer from **https://nodejs.org/** (takes ~1 minute).

---

## Step 2: Start Blockbench 5.2.2 + AI Bridge (Pick whichever way you like!)

### Option A — Instant Browser Studio (Recommended! Zero Blockbench install needed)
- **On Windows:** Double-click **`Start-Studio-Windows.bat`**
- **On Mac:** Double-click **`start_studio.command`** (or run `./start_studio.sh` in Terminal)
- **On Linux:** Run `./start_studio.sh`

Your web browser will open **`http://127.0.0.1:8080/`** running **pinned Blockbench 5.2.2** with the **MCP AI Bridge already installed and connected** (`🟢 MCP: connected` in the bottom bar)!

> **Try a 1-Click Demo right away:**
> In the top-right bar of Blockbench, open **`✨ Quick Demo Models…`** and pick **🦊 Forest Fox**, **🐉 Dragon Whelp**, **📦 Dungeon Mimic**, or **🧟 Run Live MCP Zombie Builder** to see a rigged & animated 3D model appear!

### Option B — Native Desktop App (Windows / Mac / Linux)
Prefer the standalone Desktop app instead of a browser tab?
- **Windows (PowerShell):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\windows\Install-Desktop-5.2.2.ps1
  ```
  Then double-click **`Start-Desktop-BlockBench.bat`** anytime! (It uses an isolated portable Blockbench `5.2.2` profile with auto-updates turned OFF so future updates can never break your plugin.)
- **Mac / Linux:**
  ```bash
  ./scripts/install_pinned_blockbench.sh
  ```

---

## Step 3: Connect Your AI Assistant (Claude Desktop, Cursor, VS Code, Windsurf)

Run this one command inside the folder to automatically configure your AI apps (it safely backs up any existing config as `.bak` first):
```bash
node scripts/configure_ai_clients.mjs
```
Or open **`http://127.0.0.1:8080/dashboard`** in your browser to copy-paste the exact config block for your favorite AI tool!

Restart Claude Desktop / Cursor once, keep Blockbench open, and ask:
> *"Build a cute Minecraft Bedrock red panda with a fluffy striped tail, paint its texture, add a happy idle & walk animation, and export it!"*

---

## Bonus: Preview 3D Models Offline & Export `.mcaddon` for Minecraft!
- **3D Viewer (works 100% offline!):** Double-click **`docs/mob_viewer.html`** (or visit `http://127.0.0.1:8080/viewer`) to orbit, zoom, and play animations on 5 included custom mobs!
- **Ready-to-play `.mcaddon` packs:** Check **`output/addons/`** (`frost_golem.mcaddon`, `zombie.mcaddon`, `creeper.mcaddon`, `pig.mcaddon`, `chicken.mcaddon`) — double-clicking a `.mcaddon` file imports the custom mob + spawn egg straight into Minecraft Bedrock Edition!
