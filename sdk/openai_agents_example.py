#!/usr/bin/env python3
"""Example: Connect OpenAI Responses / Agents SDK to BlockBenchLocal Streamable HTTP MCP."""
import os
from openai import OpenAI

client = OpenAI()
mcp_url = os.environ.get("BLOCKBENCH_MCP_URL", "http://127.0.0.1:8080/mcp")
token = os.environ.get("MCP_AUTH_TOKEN", "")

tool_spec = {
    "type": "mcp",
    "server_label": "blockbench",
    "server_url": mcp_url,
    "require_approval": "never",
}
if token:
    tool_spec["headers"] = {"Authorization": f"Bearer {token}"}

resp = client.responses.create(
    model="gpt-5",
    tools=[tool_spec],
    input="Create a rigged Minecraft Bedrock lantern fox in Blockbench with a looping idle tail-wag animation.",
)
print(resp.output_text)
