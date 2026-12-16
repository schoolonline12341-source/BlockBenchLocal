# Security & Controlled Version-Pin Policy

## Reporting a Vulnerability

Please **do not open a public issue** for security vulnerabilities. Report issues privately via GitHub's
[private vulnerability reporting](https://github.com/schoolonline12341-source/BlockBenchLocal/security/advisories/new).

| Version | Supported |
| --- | --- |
| `1.11.1-local.2+` (latest) | Yes — loopback-by-default HTTP Studio, mandatory `MCP_AUTH_TOKEN` on non-loopback binds, full `/mcp` + `/__studio/*` auth & same-origin POST guards |
| `1.11.1-local.1` | No — upgrade immediately (`http-studio` defaulted to `0.0.0.0` without auth) |

---

## Authentication Modes: Default Loopback vs. `MCP_AUTH_TOKEN`

`bundles/mcp-http-server.js` (`server/src/http-studio.ts`) operates in one of two explicit modes:

1. **Default Local Single-User Mode (`HOST=127.0.0.1`, `MCP_AUTH_TOKEN` unset)**
   - When `MCP_AUTH_TOKEN` is **not** set, `checkBearerAuth()` intentionally acts as a pass-through (`returns true`) so local Studio tabs and local CLI tools on the same machine work with zero setup.
   - **Important scope boundary:** In this default mode, `/mcp`, `/__studio/fs/*`, and `/files` are **not** authenticated against other local processes running on `127.0.0.1` (treat any process on the same OS user account as trusted).
   - **Never** expose `127.0.0.1:8080` to a LAN, container port-publish (`-p 0.0.0.0:8080:8080`), SSH reverse tunnel, or reverse proxy without setting `MCP_AUTH_TOKEN`.

2. **Token-Enforced / LAN / Container Mode (`MCP_AUTH_TOKEN` set — mandatory when `HOST` is non-loopback)**
   - Binding to any non-loopback interface (`HOST=0.0.0.0` or a LAN IP) **refuses to start (`exit 1`)** unless `MCP_AUTH_TOKEN` is non-empty.
   - Every request to `/mcp`, `/__studio/fs/list`, `/__studio/fs/read`, `/__studio/fs/write`, `/__studio/demo/build-zombie`, and `/files*` must supply either `Authorization: Bearer <MCP_AUTH_TOKEN>` or the `HttpOnly; SameSite=Strict` `bb_studio_auth` cookie (`http://<host>:8080/?token=<MCP_AUTH_TOKEN>`), verified via constant-time `timingSafeEqual`.

---

## Threat Model & Defences

BlockBenchLocal runs an MCP server (`bundles/mcp-server.js` or `bundles/mcp-http-server.js`) and connects to Blockbench (`webapp/` or Desktop `5.2.2`). Because MCP tools include `eval_code` and workspace file exports, reaching `/mcp` or the WebSocket bridge is equivalent to code execution inside the modeling session.

| Threat | Defence |
| --- | --- |
| **LAN / Wi-Fi devices reaching `/mcp` or `eval_code`** | **Both** the Desktop WebSocket hub (`server/src/bridge.ts`, `127.0.0.1:8188`) **and** the HTTP Studio server (`server/src/http-studio.ts`, `127.0.0.1:8080`) bind strictly to **`127.0.0.1` by default**. Non-loopback `HOST` binds refuse to start without `MCP_AUTH_TOKEN`. |
| **Unauthorized HTTP requests when `MCP_AUTH_TOKEN` is set** | Timing-safe `timingSafeEqual` Bearer token / `HttpOnly` cookie verification gates `/mcp`, `/__studio/fs/read`, `/__studio/fs/write`, `/__studio/fs/list`, `/__studio/demo/build-zombie`, and `/files*`. |
| **Cross-site WebSocket hijacking or POST CSRF from a malicious browser tab** | `ws://127.0.0.1:8188` rejects any browser `Origin` header (`scripts/verify-bridge-origin.mjs`). On the Studio HTTP port, `/blockbench` WebSocket upgrades, `POST /mcp`, and `POST /__studio/*` enforce strict same-origin `Origin` host matching (`403 Forbidden` on mismatch, even on loopback without a token). |
| **Workspace path traversal via Studio virtual FS** | `resolveStudioPath()` canonicalizes paths via `path.resolve` and rejects any read/write outside `OUTPUT_DIR` (`400 Bad Request`). |
| **`eval_code` freezing Desktop Blockbench** | Native Node module `require()` calls (`fs`, `child_process`, `net`, etc.) that trigger Electron's modal permission dialog are statically blocked before execution unless `allow_native_modules: true` is explicitly passed. |
| **Third-party plugin shadowing built-in tools** | `BlockbenchMCP.registerTool` validates tool names and refuses to overwrite built-in commands. |

---

## Controlled Blockbench Version Upgrade Procedure (Updating the `5.2.2` Pin)

BlockBenchLocal intentionally freezes Blockbench at a known-good commit (`v5.2.2` @ `c9ace42ef1b770bdadfe656729c7833b8feb37d2`) so upstream breaking changes never silently break local workflows. However, when upstream Blockbench ships Electron/Chromium security fixes (e.g. `v5.2.4+`), maintainers can perform an audited, reproducible pin bump in 4 steps:

1. **Check upstream releases & generate a verified SHA-256 + byte-size lockfile:**
   ```bash
   node scripts/check_blockbench_release.mjs --check-latest
   node scripts/check_blockbench_release.mjs --generate v5.2.4
   ```
   This queries GitHub's official release metadata for `JannisX11/blockbench`, records exact `sha256` digests and `size_bytes` for all Windows, macOS, and Linux installers, and writes `releases/blockbench-5.2.4.lock.json`.

2. **Rebuild the frozen Web Studio (`webapp/`) from the tagged upstream commit:**
   ```bash
   git clone --branch v5.2.4 --depth 1 https://github.com/JannisX11/blockbench.git /tmp/bb-src
   npm --prefix /tmp/bb-src ci
   npm --prefix /tmp/bb-src run build-pwa
   # Copy /tmp/bb-src/dist/* into webapp/ while preserving webapp/studio-boot.js hook in webapp/index.html
   ```

3. **Update default lockfile pointer & run the full compatibility test matrix:**
   - Update the default lockfile filename in `scripts/check_blockbench_release.mjs`, `scripts/install_pinned_blockbench.sh`, and `windows/Install-Desktop-5.2.2.ps1`.
   - Run `npm run typecheck && npm run build && npm test` (and `cargo test --manifest-path bbtool/Cargo.toml`) to verify zero regressions across all 75 MCP tools and `plugin/src/compat.ts`.

4. **Commit lockfile + rebuilt `webapp/` in a single atomic pull request** so CI verifies bundle reproducibility and lockfile integrity before merging to `main`.

---

## Privacy

- **Zero telemetry, analytics, accounts, or background auto-update requests.**
- Desktop launchers set `ELECTRON_DISABLE_UPDATER=1` by default.
