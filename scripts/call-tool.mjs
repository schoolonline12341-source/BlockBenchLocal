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

const argv = process.argv.slice(2);
let imagesDir = null;
const imgFlag = argv.indexOf('--images');
if (imgFlag >= 0) {
  imagesDir = argv[imgFlag + 1];
  argv.splice(imgFlag, 2);
}

let stateFile = process.env.BB_HEADLESS_STATE_FILE || path.join(root, 'output', '.headless-session.json');
const stateFlag = argv.indexOf('--state');
if (stateFlag >= 0) {
  stateFile = path.resolve(argv[stateFlag + 1]);
  argv.splice(stateFlag, 2);
}

const isList = argv[0] === '--list' || argv[0] === 'list';
const isBatch = argv[0] === '--batch' || argv[0] === 'batch';

if (!argv[0] || argv[0] === '--help' || argv[0] === '-h') {
  console.error([
    'Usage:',
    '  node scripts/call-tool.mjs --list',
    '  node scripts/call-tool.mjs <tool_name> [\'<json_args>\'] [--images <dir>] [--state <file>]',
    '  node scripts/call-tool.mjs --batch <steps.json> [--images <dir>] [--state <file>]',
  ].join('\n'));
  process.exit(argv[0] ? 0 : 2);
}

const child = spawn(process.execPath, [serverBundle], {
  env: {
    ...process.env,
    BB_BRIDGE_PORT: process.env.BB_BRIDGE_PORT || '8188',
    BB_PURE_HEADLESS: process.env.BB_PURE_HEADLESS ?? '1',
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
    clientInfo: { name: 'blockbench-call-cli', version: '1.11.1-local.2' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');

  if (isList) {
    const res = await rpc('tools/list', {});
    const tools = res.result?.tools ?? [];
    console.log(JSON.stringify({
      count: tools.length,
      tools: tools.map((t) => ({ name: t.name, description: (t.description || '').split('\n')[0] })),
    }, null, 2));
  } else if (isBatch) {
    const batchFile = argv[1];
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
    const name = argv[0];
    let args = {};
    if (argv[1]) {
      try {
        args = JSON.parse(argv[1]);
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
