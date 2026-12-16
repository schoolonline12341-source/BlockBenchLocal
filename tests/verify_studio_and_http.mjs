// End-to-end security & functional test of `bundles/mcp-http-server.js`:
// Verifies:
//   - Audit A1: Default loopback bind (`127.0.0.1`) AND refusal to bind `0.0.0.0` without `MCP_AUTH_TOKEN`
//   - Audit B2: Bearer auth enforcement across `/mcp`, `/__studio/fs/list`, `/__studio/fs/read`,
//     `/__studio/fs/write`, `/__studio/demo/build-zombie`, and `/files`
//   - Cross-origin POST CSRF rejection (`403`) & cross-origin WebSocket rejection
//   - Frozen Blockbench 5.2.2 Web Studio routes, `/llms.txt`, stateful & stateless HTTP MCP (75 tools),
//     and virtual Studio filesystem path-traversal rejection (`400`)

import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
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

// 0. Audit A1: Verify HOST=0.0.0.0 WITHOUT MCP_AUTH_TOKEN refuses to start (exits non-zero)
{
  const unauthLan = spawnSync(process.execPath, [serverBundle], {
    env: {
      ...process.env,
      HOST: '0.0.0.0',
      PORT: String(HTTP_PORT + 1),
      BB_BRIDGE_PORT: String(BRIDGE_PORT + 1),
      MCP_AUTH_TOKEN: '',
    },
    timeout: 5000,
    encoding: 'utf8',
  });
  check(
    'HOST=0.0.0.0 without MCP_AUTH_TOKEN refuses to start (Audit A1)',
    unauthLan.status !== 0 && /SECURITY ERROR/i.test(unauthLan.stderr || ''),
    `exit=${unauthLan.status}`,
  );
}

// 0b. Usecheck F3: Unknown CLI flags fail loudly (exit 2) instead of silently binding 8080
{
  const unknownFlag = spawnSync(process.execPath, [serverBundle, '--bogus-flag'], {
    env: { ...process.env, PORT: '', MCP_HTTP_PORT: '' },
    timeout: 5000,
    encoding: 'utf8',
  });
  check(
    'Unknown CLI flag rejected loudly with exit code 2 (Usecheck F3)',
    unknownFlag.status === 2 && /Unknown CLI argument/i.test(unknownFlag.stderr || ''),
    `exit=${unknownFlag.status} stderr=${unknownFlag.stderr}`,
  );
}

// Start Studio using CLI flags (--port, --bridge-port, --token) with PORT/MCP_HTTP_PORT unset (Usecheck F3)
const cleanEnv = { ...process.env };
delete cleanEnv.PORT;
delete cleanEnv.MCP_HTTP_PORT;
delete cleanEnv.MCP_AUTH_TOKEN;
delete cleanEnv.BB_BRIDGE_PORT;

const outputTmpDir = path.join(root, 'output', 'tmp');
const outputTmpExistedBefore = fs.existsSync(outputTmpDir);
const fsFixtureSubdir = `studio_fs_test_${process.pid}_${Date.now()}`;
const fsFixtureHostDir = path.join(outputTmpDir, fsFixtureSubdir);
const fsFixtureVirtualPath = `/workspace/output/tmp/${fsFixtureSubdir}/fs_check.txt`;

function cleanupStudioFixture() {
  fs.rmSync(fsFixtureHostDir, { recursive: true, force: true });
  if (!outputTmpExistedBefore) {
    try {
      fs.rmdirSync(outputTmpDir);
    } catch {
      // Non-empty output/tmp: preserve unrelated developer or sibling test files (Recheck-5 F3)
    }
  }
}

const proc = spawn(
  process.execPath,
  [serverBundle, '--port', String(HTTP_PORT), '--bridge-port', String(BRIDGE_PORT), '--token', TOKEN],
  {
    env: cleanEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);

try {
  const ready = await waitForPort(HTTP_PORT);
  if (!ready) throw new Error('HTTP Studio server did not start on --port in time');
  check('mcp-http-server.js honours --port, --bridge-port, and --token CLI flags (Usecheck F3)', true);

  // Usecheck F3: EADDRINUSE on already-bound port prints clean guidance and NO unhandled stack trace
  {
    const busyRun = spawnSync(
      process.execPath,
      [serverBundle, '--port', String(HTTP_PORT), '--bridge-port', String(BRIDGE_PORT + 2)],
      { env: cleanEnv, timeout: 5000, encoding: 'utf8' },
    );
    const errText = busyRun.stderr || '';
    check(
      'EADDRINUSE exits cleanly with --port / MCP_HTTP_PORT guidance and no raw stack trace (Usecheck F3)',
      busyRun.status === 1
        && /EADDRINUSE/i.test(errText)
        && /--port|MCP_HTTP_PORT/.test(errText)
        && !/Unhandled 'error' event/i.test(errText)
        && !/setupListenHandle/.test(errText),
      `exit=${busyRun.status} stderr=${errText}`,
    );
  }

  const base = `http://127.0.0.1:${HTTP_PORT}`;

  // 1. Default loopback bind check via /health
  const healthRes = await fetch(`${base}/health`);
  const healthJson = await healthRes.json();
  check('Default bind_host is 127.0.0.1 (Audit A1)', healthJson.bind_host === '127.0.0.1', JSON.stringify(healthJson.bind_host));

  // 2. Static Studio & AI docs routes
  for (const [route, needle] of [
    ['/', 'app/bundle.js'],
    ['/studio-boot.js', 'blockbench_mcp.js'],
    ['/plugin/blockbench_mcp.js', 'Blockbench MCP Bridge'],
    ['/dashboard', 'BlockBenchLocal'],
    ['/viewer', 'Offline 3D Mob Viewer'],
    ['/docs', 'Four-Layer Independence Guarantee'],
    ['/llms.txt', 'Machine-Readable AI Manifest'],
  ]) {
    const r = await fetch(base + route);
    const body = await r.text();
    check(`GET ${route} -> 200`, r.status === 200 && body.includes(needle), `status=${r.status}`);
  }

  // Authorized /files route
  const filesAuth = await fetch(`${base}/files`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  const filesBody = await filesAuth.text();
  check('GET /files with Bearer token -> 200', filesAuth.status === 200 && filesBody.includes('Saved &amp; Exported Models'));

  const bundleHead = await fetch(`${base}/app/bundle.js`, { method: 'GET' });
  const bundleLen = Number(bundleHead.headers.get('content-length') || 0);
  await bundleHead.arrayBuffer();
  check('Frozen Blockbench 5.2.2 bundle.js served (>5MB)', bundleHead.status === 200 && bundleLen > 5_000_000, `bytes=${bundleLen}`);

  // 3. Audit B2: Bearer token enforcement across ALL sensitive endpoints
  for (const [method, endpoint] of [
    ['POST', '/mcp'],
    ['GET', '/__studio/fs/list'],
    ['GET', '/__studio/fs/read?path=test.txt'],
    ['POST', '/__studio/fs/write'],
    ['POST', '/__studio/demo/build-zombie'],
    ['GET', '/files'],
  ]) {
    const unauth = await fetch(`${base}${endpoint}`, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
      body: method === 'POST' ? '{}' : undefined,
    });
    check(`${method} ${endpoint} without Bearer token -> 401 (Audit B2)`, unauth.status === 401, `status=${unauth.status}`);
  }

  // Cross-origin POST CSRF rejection on /__studio/fs/write AND /mcp
  const csrfPost = await fetch(`${base}/__studio/fs/write`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ path: 'csrf.txt', content: 'bad' }),
  });
  check('Cross-origin POST /__studio/fs/write -> 403', csrfPost.status === 403, `status=${csrfPost.status}`);

  const csrfMcp = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }),
  });
  check('Cross-origin POST /mcp -> 403 (Recheck #4)', csrfMcp.status === 403, `status=${csrfMcp.status}`);

  // 4. Stateless single-shot POST /mcp with Bearer token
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

  // 5. Stateful Python Streamable HTTP client (`cdp/mcp_client.py`)
  const pyOut = execFileSync('python3', [
    path.join(root, 'cdp', 'mcp_client.py'),
    '--url', `${base}/mcp`,
    '--token', TOKEN,
    '--list-tools',
  ], { encoding: 'utf8' });
  const pyParsed = JSON.parse(pyOut);
  check('Python cdp/mcp_client.py stateful session lists 75 tools', pyParsed.count === 75);

  // 6. WebSocket /blockbench same-origin enforcement + live MCP tool round-trip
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
      studioWs.send(JSON.stringify({ event: 'hello', blockbench_version: '5.2.2', plugin_version: '1.11.1-local.2' }));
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

  // 7. Studio virtual FS round-trip + path-traversal rejection
  const traversal = await fetch(`${base}/__studio/fs/write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ path: '../../outside.txt', content: 'nope', encoding: 'utf8' }),
  });
  check('Studio virtual FS blocks path traversal (400)', traversal.status === 400);

  const validWrite = await fetch(`${base}/__studio/fs/write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ path: fsFixtureVirtualPath, content: 'verified-studio-fs', encoding: 'utf8' }),
  });
  const validRead = await fetch(`${base}/__studio/fs/read?path=${encodeURIComponent(fsFixtureVirtualPath)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const readJson = await validRead.json();
  check('Studio virtual FS write + read round-trip succeeds', validWrite.status === 200 && readJson.content === 'verified-studio-fs');

  // Recheck-5 F3 behavioral check: sibling sentinel in output/tmp must survive cleanupStudioFixture()
  const sentinelPath = path.join(outputTmpDir, `sentinel_keep_${process.pid}_${Date.now()}.txt`);
  fs.mkdirSync(outputTmpDir, { recursive: true });
  fs.writeFileSync(sentinelPath, 'keep-me');
  try {
    cleanupStudioFixture();
    check(
      'Scoped Studio FS cleanup removes only its own fixture and preserves sibling files in output/tmp (Recheck-5 F3)',
      !fs.existsSync(fsFixtureHostDir) && fs.existsSync(sentinelPath) && fs.readFileSync(sentinelPath, 'utf8') === 'keep-me',
    );
  } finally {
    fs.rmSync(sentinelPath, { force: true });
  }
} catch (err) {
  console.error('STUDIO HTTP TEST ERROR:', err);
  failures++;
} finally {
  proc.kill();
  cleanupStudioFixture();
}

console.log(failures ? `\n${failures} Studio/HTTP check(s) FAILED` : '\nALL STUDIO & STREAMABLE HTTP CHECKS PASSED');
process.exit(failures ? 1 : 0);
