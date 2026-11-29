#!/usr/bin/env python3
"""Zero-dependency direct Python automation against BlockBenchLocal /mcp."""
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from cdp.mcp_client import BlockBenchMcpClient  # noqa: E402

client = BlockBenchMcpClient(url=os.environ.get("MCP_URL", "http://127.0.0.1:8080/mcp"))
info = client.initialize()
tools = client.list_tools()
print(f"Connected to {info['serverInfo']['name']} v{info['serverInfo']['version']} ({len(tools)} tools available)")
