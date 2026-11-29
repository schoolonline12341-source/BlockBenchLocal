#!/usr/bin/env python3
"""Example: Connect Anthropic Messages MCP Connector to BlockBenchLocal Streamable HTTP MCP."""
import os
import anthropic

client = anthropic.Anthropic()
mcp_url = os.environ.get("BLOCKBENCH_MCP_URL", "http://127.0.0.1:8080/mcp")
token = os.environ.get("MCP_AUTH_TOKEN", "")

server_cfg = {"type": "url", "name": "blockbench", "url": mcp_url}
if token:
    server_cfg["authorization_token"] = token

msg = client.beta.messages.create(
    model="claude-sonnet-4-5",
    max_tokens=4096,
    mcp_servers=[server_cfg],
    betas=["mcp-client-2025-04-04"],
    messages=[{"role": "user", "content": "Inspect Blockbench status and build a treasure chest with lid-opening animation."}],
)
print(msg.content)
