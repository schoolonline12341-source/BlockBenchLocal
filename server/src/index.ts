#!/usr/bin/env node
// Blockbench MCP server — stdio entrypoint spawned by Claude Desktop, Cursor, VS Code, Windsurf, etc.
// stdout is reserved for JSON-RPC; log to stderr only.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { startBridge } from './bridge';
import { createBlockbenchMcpServer } from './server-factory';

const { server } = createBlockbenchMcpServer();

async function main() {
  await startBridge();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[mcp] Blockbench MCP server running on stdio');
}

main().catch((err) => {
  console.error('[mcp] Fatal error:', err);
  process.exit(1);
});
