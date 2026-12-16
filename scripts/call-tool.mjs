#!/usr/bin/env node
// Zero-friction CLI MCP runner for AI agents & shell scripts:
//   node scripts/call-tool.mjs --list
//   node scripts/call-tool.mjs <tool_name> ['<json args>'] [--images <dir>]
//   node scripts/call-tool.mjs --batch <steps.json>
//
// Automatically connects through a live Blockbench Studio/Desktop hub if running on
// BB_BRIDGE_PORT (default 8188), OR falls back seamlessly to the Pure-Node Headless
// Engine (persisting session state in `output/.headless-session.json`) when no GUI is open!

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverBundle = fs.existsSync(path.join(root, 'bundles', 'mcp-server.js'))
  ? path.join(root, 'bundles', 'mcp-server.js')
  : path.join(root, 'dist', 'mcp-server.js');

const rawArgv = process.argv.slice(2);
let imagesDir = null;
let stateFile = process.env.BB_HEADLESS_STATE_FILE || path.join(root, 'output', '.headless-session.json');
let forceHeadless = false;
let isList = false;
let isBatch = false;
let schemaTarget = null;
let showHelp = false;
const positional = [];

for (let i = 0; i < rawArgv.length; i++) {
  const a = rawArgv[i];
  if (a === '--help' || a === '-h') {
    showHelp = true;
  } else if (a === '--list' || (positional.length === 0 && a === 'list')) {
    isList = true;
  } else if (a === '--batch' || (positional.length === 0 && a === 'batch')) {
    isBatch = true;
  } else if (a === '--schema') {
    if (!rawArgv[i + 1]) {
      console.error('ERROR: --schema requires a <tool_name> argument');
      process.exit(2);
    }
    schemaTarget = rawArgv[++i];
  } else if (a === '--headless') {
    forceHeadless = true;
  } else if (a === '--images') {
    if (!rawArgv[i + 1]) {
      console.error('ERROR: --images requires a <dir> argument');
      process.exit(2);
    }
    imagesDir = rawArgv[++i];
  } else if (a === '--state') {
    if (!rawArgv[i + 1]) {
      console.error('ERROR: --state requires a <file> argument');
      process.exit(2);
    }
    stateFile = path.resolve(rawArgv[++i]);
  } else if (a.startsWith('-')) {
    console.error(`ERROR: Unknown CLI flag "${a}". Run with --help for usage.`);
    process.exit(2);
  } else {
    positional.push(a);
  }
}

if (showHelp || (!isList && !isBatch && !schemaTarget && positional.length === 0)) {
  console.error([
    'Usage:',
    '  node scripts/call-tool.mjs --list',
    '  node scripts/call-tool.mjs --schema <tool_name>',
    '  node scripts/call-tool.mjs <tool_name> [\'<json_args>\'] [--images <dir>] [--state <file>] [--headless]',
    '  node scripts/call-tool.mjs --batch <steps.json> [--images <dir>] [--state <file>] [--headless]',
  ].join('\n'));
  process.exit(showHelp ? 0 : 2);
}

const child = spawn(process.execPath, [serverBundle], {
  env: {
    ...process.env,
    BB_BRIDGE_PORT: process.env.BB_BRIDGE_PORT || '8188',
    BB_PURE_HEADLESS: forceHeadless ? '1' : (process.env.BB_PURE_HEADLESS ?? '1'),
    BB_HEADLESS_STATE_FILE: stateFile,
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});
if (process.env.BB_VERBOSE === '1') {
  child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
}

let buffer = '';
const waiters = new Map();
let nextId = 1;
child.stdout.on('data', (chunk) => {
  buffer += chunk.toString();
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiters.has(msg.id)) {
        waiters.get(msg.id)(msg);
        waiters.delete(msg.id);
      }
    } catch {}
  }
});

const rpc = (method, params, timeoutMs = 120000) => {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), timeoutMs);
    waiters.set(id, (m) => {
      clearTimeout(timer);
      resolve(m);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
};

function saveImages(toolName, contentBlocks) {
  if (!imagesDir || !Array.isArray(contentBlocks)) return;
  fs.mkdirSync(imagesDir, { recursive: true });
  let n = 0;
  for (const block of contentBlocks) {
    if (block.type !== 'image') continue;
    const file = path.join(imagesDir, `${toolName}_${n++}.png`);
    fs.writeFileSync(file, Buffer.from(block.data, 'base64'));
    console.error(`[image] ${file}`);
  }
}

let exitCode = 0;
try {
  await new Promise((r) => setTimeout(r, 150));
  await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'blockbench-call-cli', version: '1.11.1-local.4' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');

  if (isList) {
    const res = await rpc('tools/list', {});
    const tools = res.result?.tools ?? [];
    console.log(JSON.stringify({
      count: tools.length,
      tools: tools.map((t) => ({ name: t.name, description: (t.description || '').split('\n')[0] })),
    }, null, 2));
  } else if (schemaTarget) {
    const res = await rpc('tools/list', {});
    const tools = res.result?.tools ?? [];
    const found = tools.find((t) => t.name === schemaTarget);
    if (!found) {
      throw new Error(`Tool "${schemaTarget}" not found in tools/list (${tools.length} registered tools)`);
    }
    console.log(JSON.stringify({
      name: found.name,
      title: found.title,
      description: found.description,
      inputSchema: found.inputSchema,
      annotations: found.annotations,
    }, null, 2));
  } else if (isBatch) {
    const batchFile = positional[0];
    if (!batchFile) throw new Error('Missing path to batch JSON file');
    const steps = JSON.parse(fs.readFileSync(path.resolve(batchFile), 'utf8'));
    if (!Array.isArray(steps)) throw new Error('Batch JSON must be an array of { "tool": "...", "args": {...} }');
    const results = [];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const toolName = step.tool || step.name;
      const toolArgs = step.args || step.arguments || {};
      const res = await rpc('tools/call', { name: toolName, arguments: toolArgs });
      saveImages(`${i}_${toolName}`, res.result?.content);
      const text = res.result?.content?.find((c) => c.type === 'text')?.text;
      let parsed = text;
      try { parsed = text ? JSON.parse(text) : res.result; } catch {}
      results.push({ step: i, tool: toolName, ok: !res.result?.isError && !res.error, result: parsed });
      if (res.result?.isError || res.error) {
        exitCode = 1;
        break;
      }
    }
    console.log(JSON.stringify({ ok: exitCode === 0, executed: results.length, results }, null, 2));
  } else {
    if (positional.length > 2) {
      throw new Error(`Unexpected extra positional argument "${positional[2]}". Pass JSON arguments as a single quoted string.`);
    }
    const name = positional[0];
    let args = {};
    if (positional[1]) {
      try {
        args = JSON.parse(positional[1]);
      } catch (err) {
        console.error(`arguments must be valid JSON: ${err.message}`);
        process.exit(2);
      }
    }
    const res = await rpc('tools/call', { name, arguments: args });
    const text = res.result?.content?.find((c) => c.type === 'text')?.text;
    if (text === undefined) console.log(JSON.stringify(res.result ?? res, null, 2));
    else console.log(text);
    saveImages(name, res.result?.content);
    if (res.result?.isError) exitCode = 1;
    if (res.error) {
      console.error(JSON.stringify(res.error, null, 2));
      exitCode = 1;
    }
  }
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  exitCode = 1;
} finally {
  child.kill();
  process.exit(exitCode);
}
