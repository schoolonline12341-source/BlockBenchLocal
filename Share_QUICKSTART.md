# Sharing BlockBenchLocal with AIs & Collaborators

Want to share this repository with an **AI coding agent** (Claude Code, Codex, Cursor, Windsurf, OpenAI/Anthropic SDKs) or a teammate so they can build 3D models and Minecraft Bedrock `.mcaddon` packs right away?

1. **For AI Agents:** Point the AI straight to **[`AI_QUICKSTART.md`](AI_QUICKSTART.md)**, **[`llms.txt`](llms.txt)**, and **[`AGENTS.md`](AGENTS.md)**.
   - Pre-built standalone bundles live in [`bundles/`](bundles/) — **no `npm install` or browser is required** for headless CLI modeling (`node scripts/call-tool.mjs ...`), Python [`mobkit/`](mobkit/), or the zero-dependency Rust [`bbtool/`](bbtool/) model doctor.
2. **For Interactive Browser Modeling (Frozen Blockbench `5.2.2`):**
   - **Windows:** Double-click **[`Start-Studio-Windows.bat`](Start-Studio-Windows.bat)**
   - **macOS:** Double-click **[`start_studio.command`](start_studio.command)**
   - **Linux:** Run `./start_studio.sh`
   - Opens **`http://127.0.0.1:8080/`** with frozen Blockbench `5.2.2` and the 75-tool MCP Bridge pre-loaded.
3. **Verify Everything Works Locally:**
   ```bash
   node tests/run_all_tests.mjs
   ```
