# Skill: connecting AI clients to bedrock-forge

The forge speaks MCP (Model Context Protocol, JSON-RPC 2.0) on three
transports plus a plain REST API and a CLI — same tool catalog everywhere.

## Streamable HTTP (recommended)
Endpoint: `POST http://127.0.0.1:8000/mcp`

Claude Desktop / Cursor / custom agents:
```json
{ "mcpServers": { "forge": { "url": "http://127.0.0.1:8000/mcp" } } }
```
Protocol flow: `initialize` → `notifications/initialized` → `tools/list` →
`tools/call`. Tool errors come back as `result.isError = true` with the
message in the text content (per MCP spec); protocol problems are JSON-RPC
errors (`-32601` unknown method, `-32700` parse error).

If the server runs with `auth_token` configured, send
`x-forge-token: <token>` on every POST (query `?token=` also works).

## stdio
```bash
forge mcp          # newline-delimited JSON-RPC on stdin/stdout
```
```json
{ "mcpServers": { "forge": { "command": "/path/to/forge", "args": ["mcp"] } } }
```

## REST (no MCP needed)
```bash
curl -s http://127.0.0.1:8000/api/tools | jq '.count'
curl -s -X POST http://127.0.0.1:8000/api/tools/model_create \
  -H 'content-type: application/json' -d '{"name":"demo"}'
curl -s http://127.0.0.1:8000/status | jq '.session'
```

## CLI one-shots (scripts, CI)
```bash
forge tools                                   # catalog as JSON
forge call uv_pack '{}'
forge call validate_model '{}' | jq .valid
```

## Server routes
| Route | Purpose |
| --- | --- |
| `GET /` | interactive dashboard (tool picker + runner) |
| `GET /health` · `GET /status` | liveness / full runtime status |
| `GET /llms.txt` | machine-readable playbook + tool catalog |
| `GET /skills` · `GET /skills/<name>` | agent skill documents |
| `GET /api/tools` · `POST /api/tools/<name>` | catalog / invoke |
| `POST /mcp` · `GET /mcp` | MCP transport |
| `GET /files` · `GET /files/<path>` | download exports (jail: export_dir) |

## Customization (CDI)
Everything is driven by `forge.config.json` + env vars:
`FORGE_HOST`, `FORGE_PORT`, `FORGE_CONFIG`, `FORGE_AUTH_TOKEN`,
`FORGE_ALLOW_NON_LOOPBACK=1`, `FORGE_DISABLED_TOOLS=a,b`.
Tools can be disabled, bridges repointed, roots/shell limits tuned —
no recompilation needed.
