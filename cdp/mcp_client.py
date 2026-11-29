#!/usr/bin/env python3
"""
Zero-dependency Streamable HTTP MCP Client for BlockBenchLocal.
Works with BOTH:
  - BlockBenchLocal Studio / Base 75-tool server (http://127.0.0.1:8080/mcp)
  - Guide 59-tool in-plugin server               (http://127.0.0.1:39741/mcp)

CLI examples:
  python3 cdp/mcp_client.py --list-tools
  python3 cdp/mcp_client.py get_status '{}'
  python3 cdp/mcp_client.py create_project '{"name":"fox","format":"bedrock"}'
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional


class BlockBenchMcpClient:
    def __init__(
        self,
        url: Optional[str] = None,
        token: Optional[str] = None,
        timeout: float = 60.0,
    ) -> None:
        self.url = url or os.environ.get("MCP_URL", "http://127.0.0.1:8080/mcp")
        self.token = token if token is not None else os.environ.get("MCP_AUTH_TOKEN", "")
        self.timeout = timeout
        self.session_id: Optional[str] = None
        self._next_id = 1

    def _headers(self) -> Dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if self.session_id:
            headers["mcp-session-id"] = self.session_id
        return headers

    def _parse_body(self, raw_bytes: bytes, content_type: str) -> Any:
        text = raw_bytes.decode("utf-8", errors="replace").strip()
        if not text:
            return {}
        if "text/event-stream" in content_type or text.startswith("event:") or text.startswith("data:"):
            last_json = None
            for line in text.splitlines():
                if line.startswith("data:"):
                    payload = line[5:].strip()
                    if payload:
                        last_json = json.loads(payload)
            return last_json or {}
        return json.loads(text)

    def rpc(self, method: str, params: Optional[Dict[str, Any]] = None, notify: bool = False) -> Any:
        payload: Dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        if not notify:
            payload["id"] = self._next_id
            self._next_id += 1

        req = urllib.request.Request(
            self.url,
            data=json.dumps(payload).encode("utf-8"),
            headers=self._headers(),
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                sid = resp.headers.get("mcp-session-id") or resp.headers.get("Mcp-Session-Id")
                if sid:
                    self.session_id = sid
                if notify:
                    return None
                body = self._parse_body(resp.read(), resp.headers.get("Content-Type", ""))
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"HTTP {exc.code} from {self.url}: {err_body}") from exc

        if "error" in body and body["error"]:
            raise RuntimeError(f"MCP RPC error ({method}): {body['error']}")
        return body.get("result")

    def initialize(self) -> Dict[str, Any]:
        res = self.rpc(
            "initialize",
            {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "blockbench-local-py", "version": "1.0.0"},
            },
        )
        self.rpc("notifications/initialized", {}, notify=True)
        return res

    def list_tools(self) -> List[Dict[str, Any]]:
        if not self.session_id:
            self.initialize()
        res = self.rpc("tools/list", {})
        return res.get("tools", [])

    def call_tool(self, name: str, arguments: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        if not self.session_id:
            self.initialize()
        return self.rpc("tools/call", {"name": name, "arguments": arguments or {}})


def main() -> None:
    parser = argparse.ArgumentParser(description="BlockBenchLocal Streamable HTTP MCP Client")
    parser.add_argument("--url", default=os.environ.get("MCP_URL", "http://127.0.0.1:8080/mcp"))
    parser.add_argument("--token", default=os.environ.get("MCP_AUTH_TOKEN", ""))
    parser.add_argument("--list-tools", action="store_true", help="List all registered MCP tools")
    parser.add_argument("tool", nargs="?", help="Tool name to invoke")
    parser.add_argument("args_json", nargs="?", default="{}", help="JSON arguments object")
    args = parser.parse_args()

    client = BlockBenchMcpClient(url=args.url, token=args.token)
    if args.list_tools:
        tools = client.list_tools()
        print(json.dumps({"count": len(tools), "tools": [t["name"] for t in tools]}, indent=2))
        return

    if not args.tool:
        parser.print_help()
        sys.exit(1)

    parsed_args = json.loads(args.args_json)
    result = client.call_tool(args.tool, parsed_args)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
