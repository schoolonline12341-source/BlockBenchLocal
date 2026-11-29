// End-to-end test of `bundles/mcp-http-server.js`:
// Verifies Frozen Blockbench 5.2.2 Web Studio routes, Bearer auth, Streamable HTTP MCP
// (both stateful Python client & stateless JSON-RPC), WebSocket same-origin guard & bridge round-trip,
// and virtual Studio filesystem security (path traversal rejection).

import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverBundle = path.join(root, 'bundles', 'mcp-http-server.js');
const HTTP_PORT = 18080;
const BRIDGE_PORT = 18188;
const TOKEN = 'test-local-token-999';

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}${!ok && detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function waitForPort(port, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const up = await new Promise((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (up) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

const proc = spawn(process.execPath, [serverBundle], {
  env: {
    ...process.env,
    PORT: String(HTTP_PORT),
    BB_BRIDGE_PORT: String(BRIDGE_PORT),
    MCP_AUTH_TOKEN: TOKEN,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  const ready = await waitForPort(HTTP_PORT);
  if (!ready) throw new Error('HTTP Studio server did not start in time');

  const base = `http://127.0.0.1:${HTTP_PORT}`;

  // 1. Static Studio & UI routes
  for (const [route, needle] of [
    ['/', 'app/bundle.js'],
    ['/studio-boot.js', 'blockbench_mcp.js'],
    ['/plugin/blockbench_mcp.js', 'Blockbench MCP Bridge'],
    ['/plugin/blockbench_mcp_guide.js', 'mcp_port'],
    ['/dashboard', 'BlockBenchLocal'],
    ['/viewer', 'Offline 3D Mob Viewer'],
    ['/files', 'Saved &amp; Exported Models'],
    ['/docs', 'Four-Layer Independence Guarantee'],
  ]) {
    const r = await fetch(base + route);
    const body = await r.text();
    check(`GET ${route} -> 200`, r.status === 200 && body.includes(needle), `status=${r.status}`);
  }

  const bundleHead = await fetch(`${base}/app/bundle.js`, { method: 'GET' });
  const bundleLen = Number(bundleHead.headers.get('content-length') || 0);
  await bundleHead.arrayBuffer();
  check('Frozen Blockbench 5.2.2 bundle.js served (>5MB)', bundleHead.status === 200 && bundleLen > 5_000_000, `bytes=${bundleLen}`);

  // 2. Bearer token enforcement on /mcp
  const unauth = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  check('POST /mcp without Bearer token -> 401', unauth.status === 401, `status=${unauth.status}`);

  // 3. Stateless single-shot POST /mcp with Bearer token
  const stateless = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  const statelessJson = await stateless.json();
  const statelessTools = statelessJson?.result?.tools || [];
  check(`Stateless POST /mcp tools/list returns 75 tools (${statelessTools.length})`, statelessTools.length === 75);

  // 4. Stateful Python Streamable HTTP client (`cdp/mcp_client.py`)
  const pyOut = execFileSync('python3', [
    path.join(root, 'cdp', 'mcp_client.py'),
    '--url', `${base}/mcp`,
    '--token', TOKEN,
    '--list-tools',
  ], { encoding: 'utf8' });
  const pyParsed = JSON.parse(pyOut);
  check('Python cdp/mcp_client.py stateful session lists 75 tools', pyParsed.count === 75);

  // 5. WebSocket /blockbench same-origin enforcement + live MCP tool round-trip
  const evilOpened = await new Promise((resolve) => {
    const badWs = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/blockbench`, { origin: 'https://evil.example' });
    badWs.on('open', () => { badWs.close(); resolve(true); });
    badWs.on('error', () => resolve(false));
  });
  check('Cross-origin Studio WebSocket upgrade is rejected', evilOpened === false);

  const studioWs = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/blockbench`, { origin: `http://127.0.0.1:${HTTP_PORT}` });
  studioWs.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.command === 'get_status') {
      studioWs.send(JSON.stringify({
        id: msg.id,
        ok: true,
        result: { connected: true, blockbench_version: '5.2.2', runtime_mode: 'web-studio' },
      }));
    }
  });
  await new Promise((resolve, reject) => {
    studioWs.on('open', () => {
      studioWs.send(JSON.stringify({ event: 'hello', blockbench_version: '5.2.2', plugin_version: '1.11.1-local.1' }));
      resolve();
    });
    studioWs.on('error', reject);
  });
  check('Same-origin Studio WebSocket upgrade accepted', true);

  const callRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_status', arguments: {} } }),
  });
  const callJson = await callRes.json();
  const statusText = callJson?.result?.content?.[0]?.text || '';
  check('HTTP MCP tools/call -> Studio WebSocket round-trip succeeds', statusText.includes('"blockbench_version": "5.2.2"'), statusText);
  studioWs.close();

  // 6. Studio virtual FS round-trip + path-traversal rejection
  const traversal = await fetch(`${base}/__studio/fs/write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ path: '../../outside.txt', content: 'nope', encoding: 'utf8' }),
  });
  check('Studio virtual FS blocks path traversal (400)', traversal.status === 400);

  const validWrite = await fetch(`${base}/__studio/fs/write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ path: '/workspace/output/tmp/fs_check.txt', content: 'verified-studio-fs', encoding: 'utf8' }),
  });
  const validRead = await fetch(`${base}/__studio/fs/read?path=${encodeURIComponent('/workspace/output/tmp/fs_check.txt')}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const readJson = await validRead.json();
  check('Studio virtual FS write + read round-trip succeeds', validWrite.status === 200 && readJson.content === 'verified-studio-fs');
} catch (err) {
  console.error('STUDIO HTTP TEST ERROR:', err);
  failures++;
} finally {
  proc.kill();
}

console.log(failures ? `\n${failures} Studio/HTTP check(s) FAILED` : '\nALL STUDIO & STREAMABLE HTTP CHECKS PASSED');
process.exit(failures ? 1 : 0);
