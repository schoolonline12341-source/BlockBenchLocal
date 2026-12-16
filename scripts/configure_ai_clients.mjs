#!/usr/bin/env node
// Automatic Cross-Platform AI Client Configurator (Windows / macOS / Linux)
// Discovers installed MCP clients (Claude Desktop, Cursor, Windsurf, OpenCode),
// backs up existing config files as `<file>.bak`, and registers `blockbench`.
//
// Usage:
//   node scripts/configure_ai_clients.mjs              (writes configs + backups)
//   node scripts/configure_ai_clients.mjs --dry-run    (prints planned edits only)
//   node scripts/configure_ai_clients.mjs --http       (prefers http://127.0.0.1:8080/mcp)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const stdioBundle = path.join(root, 'bundles', 'mcp-server.js');
const dryRun = process.argv.includes('--dry-run');
const preferHttp = process.argv.includes('--http');
const httpUrl = process.env.MCP_PUBLIC_URL || 'http://127.0.0.1:8080/mcp';

const home = os.homedir();
const platform = process.platform;
const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');

const targets = [
  {
    name: 'Claude Desktop',
    file: platform === 'win32'
      ? path.join(appData, 'Claude', 'claude_desktop_config.json')
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
        : path.join(home, '.config', 'Claude', 'claude_desktop_config.json'),
    rootKey: 'mcpServers',
    entry: { command: 'node', args: [stdioBundle] },
  },
  {
    name: 'Cursor (Global)',
    file: path.join(home, '.cursor', 'mcp.json'),
    rootKey: 'mcpServers',
    entry: preferHttp ? { url: httpUrl } : { command: 'node', args: [stdioBundle] },
  },
  {
    name: 'Windsurf / Codeium',
    file: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
    rootKey: 'mcpServers',
    entry: { command: 'node', args: [stdioBundle] },
  },
];

console.log(`BlockBenchLocal AI Client Configurator (${dryRun ? 'DRY RUN' : 'APPLY'})`);
console.log(`  Stdio bundle : ${stdioBundle}`);
console.log(`  HTTP MCP URL : ${httpUrl}\n`);

let updatedCount = 0;
for (const t of targets) {
  const parentExists = fs.existsSync(path.dirname(t.file));
  const fileExists = fs.existsSync(t.file);
  if (!parentExists && !fileExists) {
    console.log(`  [skip] ${t.name} not detected (${t.file})`);
    continue;
  }

  let data = {};
  if (fileExists) {
    try {
      data = JSON.parse(fs.readFileSync(t.file, 'utf8'));
    } catch (err) {
      console.warn(`  [warn] Skipping ${t.name}: existing JSON could not be parsed (${err.message})`);
      continue;
    }
  }
  if (!data[t.rootKey] || typeof data[t.rootKey] !== 'object') {
    data[t.rootKey] = {};
  }
  data[t.rootKey].blockbench = t.entry;

  if (dryRun) {
    console.log(`  [dry-run] Would update ${t.name} -> ${t.file}`);
  } else {
    fs.mkdirSync(path.dirname(t.file), { recursive: true });
    if (fileExists) {
      fs.copyFileSync(t.file, `${t.file}.bak`);
    }
    fs.writeFileSync(t.file, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`  [updated] ${t.name} -> ${t.file}`);
  }
  updatedCount++;
}

if (updatedCount === 0) {
  console.log('\nNo existing global client directories found yet — ready-to-copy configs are in sdk/ and /dashboard!');
}
