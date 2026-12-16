#!/usr/bin/env node
// All-in-one BlockBenchLocal Studio + Streamable-HTTP MCP Server + Bridge Hub.
//
// Hosts on a single loopback port by default (127.0.0.1:8080, configurable via HOST / PORT / MCP_HTTP_PORT):
//   - /                Frozen Blockbench 5.2.2 Web Studio (with blockbench_mcp pre-loaded)
//   - /blockbench      WebSocket Bridge Hub (accepts same-origin Web Studio + Desktop/Relay)
//   - /mcp             Streamable HTTP MCP endpoint (75 tools, stateful & stateless support)
//   - /llms.txt        Machine-readable AI quickstart & endpoint manifest
//   - /dashboard       Interactive AI Client Setup & Status Hub
//   - /viewer          Standalone Offline 3D Mob Viewer (Three.js)
//   - /files           Workspace Output & Example Model Download Center
//   - /docs            Full Architecture & Tool Documentation
//   - /health          JSON health & bridge telemetry

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { startBridge, acceptBridgeSocket, getBridgeStats, call as callBridge } from './bridge';
import { createBlockbenchMcpServer, SERVER_VERSION } from './server-factory';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolve repository root whether running from server/src/ or bundles/ or dist/
function resolveRepoRoot(): string {
  const candidates = [
    process.env.BB_LOCAL_ROOT,
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '../..'),
    process.cwd(),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'package.json')) && (fs.existsSync(path.join(c, 'webapp')) || fs.existsSync(path.join(c, 'plugin')))) {
      return c;
    }
  }
  return process.cwd();
}

const ROOT = resolveRepoRoot();
const WEBAPP_DIR = path.join(ROOT, 'webapp');
const EXAMPLES_DIR = path.join(ROOT, 'examples');
const DOCS_DIR = path.join(ROOT, 'docs');
const OUTPUT_DIR = path.resolve(process.env.BB_OUTPUT_DIR || path.join(ROOT, 'output'));
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(path.join(OUTPUT_DIR, 'tmp'), { recursive: true });

interface CliConfig {
  host: string;
  port: number;
  authToken: string;
  bridgePort?: number;
}

function parsePortValue(raw: string, source: string): number {
  const n = Number(raw);
  if (!raw || !Number.isInteger(n) || n < 0 || n > 65535) {
    console.error(`[studio] ERROR: Invalid port "${raw}" from ${source} (expected integer 0..65535).`);
    process.exit(2);
  }
  return n;
}

function printStudioUsage(): void {
  console.error([
    `BlockBenchLocal Studio + Streamable-HTTP MCP Server (${SERVER_VERSION})`,
    '',
    'Usage:',
    '  node bundles/mcp-http-server.js [--port <port>] [--host <addr>] [--token <secret>] [--bridge-port <port>]',
    '',
    'Options:',
    '  -p, --port <port>        HTTP port to listen on (default: PORT, MCP_HTTP_PORT, or 8080)',
    '      --host <addr>        Bind address (default: HOST or 127.0.0.1; non-loopback requires --token / MCP_AUTH_TOKEN)',
    '      --token <secret>     Bearer token required on /mcp (overrides MCP_AUTH_TOKEN)',
    '      --bridge-port <port> Local WebSocket bridge port for Desktop/Relay (overrides BB_BRIDGE_PORT, default: 8188)',
    '  -h, --help               Show this help message and exit',
  ].join('\n'));
}

function parseStudioCli(argv: string[]): CliConfig {
  let host = (process.env.HOST || '127.0.0.1').trim();
  const envPortRaw = process.env.PORT || process.env.MCP_HTTP_PORT;
  let port = envPortRaw !== undefined && envPortRaw !== ''
    ? parsePortValue(envPortRaw, process.env.PORT ? 'PORT' : 'MCP_HTTP_PORT')
    : 8080;
  let authToken = process.env.MCP_AUTH_TOKEN || '';
  let bridgePort: number | undefined;

  const takeValue = (idx: number, flag: string): string => {
    const val = argv[idx + 1];
    if (val === undefined || val.startsWith('-')) {
      console.error(`[studio] ERROR: Flag ${flag} requires a value. Run with --help for usage.`);
      process.exit(2);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printStudioUsage();
      process.exit(0);
    } else if (arg === '--port' || arg === '-p') {
      port = parsePortValue(takeValue(i++, arg), arg);
    } else if (arg.startsWith('--port=')) {
      port = parsePortValue(arg.slice('--port='.length), '--port');
    } else if (arg === '--host') {
      host = takeValue(i++, arg).trim();
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length).trim();
    } else if (arg === '--token') {
      authToken = takeValue(i++, arg);
    } else if (arg.startsWith('--token=')) {
      authToken = arg.slice('--token='.length);
    } else if (arg === '--bridge-port') {
      bridgePort = parsePortValue(takeValue(i++, arg), arg);
    } else if (arg.startsWith('--bridge-port=')) {
      bridgePort = parsePortValue(arg.slice('--bridge-port='.length), '--bridge-port');
    } else {
      console.error(`[studio] ERROR: Unknown CLI argument "${arg}". Run with --help for supported flags (--port, --host, --token, --bridge-port).`);
      process.exit(2);
    }
  }

  return { host, port, authToken, bridgePort };
}

const CLI = parseStudioCli(process.argv.slice(2));
if (CLI.bridgePort !== undefined) {
  process.env.BB_BRIDGE_PORT = String(CLI.bridgePort);
}

// Security default (Audit A1): bind strictly to loopback unless explicitly configured AND authenticated.
const HOST = CLI.host;
const PORT = CLI.port;
const AUTH_TOKEN = CLI.authToken;
const AUDIT_LOG = process.env.MCP_AUDIT_LOG || '';

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === '::1' || h === 'localhost' || h.startsWith('127.');
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bbmodel': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.mcaddon': 'application/zip',
  '.zip': 'application/zip',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function audit(entry: Record<string, unknown>) {
  if (!AUDIT_LOG) return;
  try {
    fs.appendFileSync(AUDIT_LOG, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  } catch {}
}

function safeTokenEquals(candidate: string, expectedSecret: string): boolean {
  const a = Buffer.from(candidate);
  const b = Buffer.from(expectedSecret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      out[k] = v;
    }
  }
  return out;
}

function checkBearerAuth(req: http.IncomingMessage): boolean {
  if (!AUTH_TOKEN) return true;
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ') && safeTokenEquals(header.slice('Bearer '.length), AUTH_TOKEN)) {
    return true;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.bb_studio_auth && safeTokenEquals(cookies.bb_studio_auth, AUTH_TOKEN)) {
    return true;
  }
  return false;
}

/** Prevent cross-site POST CSRF from untrusted browser tabs even on loopback. */
function isAllowedSameOriginPost(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser CLI / Node / Python client
  if (origin === 'null') return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqHost = String((req.headers['x-forwarded-host'] as string)?.split(',')[0] || req.headers.host || '').trim().toLowerCase();
    return Boolean(reqHost) && originHost === reqHost;
  } catch {
    return false;
  }
}

function readRequestBody(req: http.IncomingMessage, maxBytes = 64 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveStaticFile(res: http.ServerResponse, filePath: string, downloadName?: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    const headers: Record<string, string | number> = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
    };
    if (downloadName) {
      headers['Content-Disposition'] = `attachment; filename="${downloadName.replace(/"/g, '')}"`;
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
    return true;
  } catch {
    return false;
  }
}

/** Map virtual Studio paths (`/workspace/output/foo.bbmodel` or `foo.bbmodel`) strictly inside OUTPUT_DIR (or EXAMPLES_DIR for reads). */
function resolveStudioPath(rawPath: string, allowReadExamples = false): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const normalized = rawPath.replace(/\\/g, '/').trim();

  if (allowReadExamples && normalized.startsWith('/workspace/examples/')) {
    const rel = normalized.slice('/workspace/examples/'.length);
    const candidate = path.resolve(EXAMPLES_DIR, rel);
    if (candidate === EXAMPLES_DIR || candidate.startsWith(EXAMPLES_DIR + path.sep)) return candidate;
    return null;
  }

  let rel = normalized;
  for (const prefix of ['/workspace/output/', '/workspace/output', OUTPUT_DIR.replace(/\\/g, '/') + '/']) {
    if (rel.startsWith(prefix)) {
      rel = rel.slice(prefix.length);
      break;
    }
  }
  rel = rel.replace(/^\/+/, '');
  if (!rel) return null;
  const resolved = path.resolve(OUTPUT_DIR, rel);
  if (resolved !== OUTPUT_DIR && resolved.startsWith(OUTPUT_DIR + path.sep)) {
    return resolved;
  }
  return null;
}

// ───────────────────── Streamable HTTP MCP Session Manager ─────────────────────

type SessionEntry = {
  transport: StreamableHTTPServerTransport;
  dispose: () => void;
  createdAt: number;
};
const sessions = new Map<string, SessionEntry>();

async function handleMcpHttpRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, mcp-session-id, mcp-protocol-version',
    });
    res.end();
    return;
  }

  if ((req.method === 'POST' || req.method === 'DELETE') && !isAllowedSameOriginPost(req)) {
    sendJson(res, 403, { error: 'Forbidden cross-origin request to /mcp' });
    return;
  }
  if (!checkBearerAuth(req)) {
    sendJson(res, 401, { error: 'Unauthorized: valid Authorization: Bearer <MCP_AUTH_TOKEN> required.' });
    return;
  }

  const accept = req.headers.accept || '';
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    const normalizedAccept = 'application/json, text/event-stream';
    req.headers.accept = normalizedAccept;
    if (Array.isArray(req.rawHeaders)) {
      let replaced = false;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (req.rawHeaders[i].toLowerCase() === 'accept') {
          req.rawHeaders[i + 1] = normalizedAccept;
          replaced = true;
        }
      }
      if (!replaced) {
        req.rawHeaders.push('Accept', normalizedAccept);
      }
    }
  }

  const sessionId = (req.headers['mcp-session-id'] as string | undefined)?.trim();

  if (req.method === 'POST') {
    const raw = await readRequestBody(req);
    let parsed: any;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error: invalid JSON' }, id: null });
      return;
    }

    const rpcMethod = Array.isArray(parsed) ? parsed[0]?.method : parsed?.method;
    const toolName = Array.isArray(parsed) ? parsed[0]?.params?.name : parsed?.params?.name;
    const t0 = Date.now();

    if (sessionId && sessions.has(sessionId)) {
      const entry = sessions.get(sessionId)!;
      await entry.transport.handleRequest(req, res, parsed);
      audit({ method: rpcMethod, tool: toolName, session: sessionId, ms: Date.now() - t0 });
      return;
    }

    if (!sessionId && rpcMethod === 'initialize') {
      const { server, dispose } = createBlockbenchMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (sid) => {
          sessions.set(sid, { transport, dispose, createdAt: Date.now() });
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
        dispose();
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, parsed);
      audit({ method: 'initialize', session: transport.sessionId, ms: Date.now() - t0 });
      return;
    }

    if (!sessionId) {
      // Stateless single-shot convenience mode (e.g. one-liner curl tools/list or tools/call)
      const { server, dispose } = createBlockbenchMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close().catch(() => {});
        dispose();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, parsed);
      audit({ method: rpcMethod, tool: toolName, mode: 'stateless', ms: Date.now() - t0 });
      return;
    }

    sendJson(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: `Unknown MCP session: ${sessionId}` }, id: parsed?.id ?? null });
    return;
  }

  if (req.method === 'GET' || req.method === 'DELETE') {
    if (!sessionId || !sessions.has(sessionId)) {
      sendJson(res, 404, { error: 'Missing or unknown mcp-session-id header' });
      return;
    }
    const entry = sessions.get(sessionId)!;
    await entry.transport.handleRequest(req, res);
    if (req.method === 'DELETE') {
      sessions.delete(sessionId);
      entry.dispose();
    }
    return;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
}

// ───────────────────── Live Procedural Demo Builder ─────────────────────

async function runZombieDemoBuild(): Promise<Record<string, unknown>> {
  await callBridge('create_project', {
    name: 'zombie_demo',
    format: 'bedrock',
    model_identifier: 'geometry.zombie_demo',
    texture_width: 64,
    texture_height: 64,
  });
  await callBridge('add_groups', {
    groups: [
      { name: 'root', origin: [0, 0, 0] },
      { name: 'waist', parent: 'root', origin: [0, 12, 0] },
      { name: 'body', parent: 'waist', origin: [0, 24, 0] },
      { name: 'head', parent: 'body', origin: [0, 24, 0] },
      { name: 'left_arm', parent: 'body', origin: [5, 22, 0], rotation: [85, 0, 0] },
      { name: 'right_arm', parent: 'body', origin: [-5, 22, 0], rotation: [85, 0, 0] },
      { name: 'left_leg', parent: 'root', origin: [1.9, 12, 0] },
      { name: 'right_leg', parent: 'root', origin: [-1.9, 12, 0] },
    ],
  });
  await callBridge('add_cubes', {
    cubes: [
      { name: 'head_cube', parent: 'head', from: [-4, 24, -4], to: [4, 32, 4], uv_offset: [0, 0] },
      { name: 'torso_cube', parent: 'body', from: [-4, 12, -2], to: [4, 24, 2], uv_offset: [16, 16] },
      { name: 'left_arm_cube', parent: 'left_arm', from: [4, 12, -2], to: [8, 24, 2], uv_offset: [40, 16], mirror: true },
      { name: 'right_arm_cube', parent: 'right_arm', from: [-8, 12, -2], to: [-4, 24, 2], uv_offset: [40, 16] },
      { name: 'left_leg_cube', parent: 'left_leg', from: [-0.1, 0, -2], to: [3.9, 12, 2], uv_offset: [0, 16], mirror: true },
      { name: 'right_leg_cube', parent: 'right_leg', from: [-3.9, 0, -2], to: [0.1, 12, 2], uv_offset: [0, 16] },
    ],
  });
  await callBridge('generate_texture_template', { name: 'zombie_skin', resolution: 16, apply: true });
  await callBridge('paint_faces', {
    targets: [
      { element: 'head', faces: 'all', color: '#5b8749' },
      { element: 'left_arm', faces: 'all', color: '#537b42' },
      { element: 'right_arm', faces: 'all', color: '#537b42' },
      { element: 'body', faces: 'all', color: '#288999' },
      { element: 'left_leg', faces: 'all', color: '#3b3578' },
      { element: 'right_leg', faces: 'all', color: '#3b3578' },
    ],
  });
  await callBridge('create_animation', { name: 'animation.zombie_demo.walk', length: 1.0, loop: 'loop', snapping: 24 });
  await callBridge('set_keyframes', {
    animation: 'animation.zombie_demo.walk',
    bones: [
      {
        bone: 'left_leg',
        channel: 'rotation',
        keyframes: [
          { time: 0.0, values: [28, 0, 0] },
          { time: 0.5, values: [-28, 0, 0] },
          { time: 1.0, values: [28, 0, 0] },
        ],
      },
      {
        bone: 'right_leg',
        channel: 'rotation',
        keyframes: [
          { time: 0.0, values: [-28, 0, 0] },
          { time: 0.5, values: [28, 0, 0] },
          { time: 1.0, values: [-28, 0, 0] },
        ],
      },
      {
        bone: 'head',
        channel: 'rotation',
        keyframes: [
          { time: 0.0, values: [0, -6, 2] },
          { time: 0.5, values: [3, 6, -2] },
          { time: 1.0, values: [0, -6, 2] },
        ],
      },
    ],
  });
  await callBridge('save_project', { path: '/workspace/output/zombie_demo.bbmodel' });
  await callBridge('export_model', { format: 'bedrock_geo', path: '/workspace/output/zombie_demo.geo.json' });
  await callBridge('export_animations', { path: '/workspace/output/zombie_demo.animation.json' });
  return { ok: true, model: 'zombie_demo', exported: ['zombie_demo.bbmodel', 'zombie_demo.geo.json', 'zombie_demo.animation.json'] };
}

// ───────────────────── Built-in Dashboard & Files UI ─────────────────────

function renderDashboardHtml(req: http.IncomingMessage): string {
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0] || 'http';
  const baseUrl = `${proto}://${host}`;
  const stats = getBridgeStats();
  const stdioPath = path.join(ROOT, 'bundles', 'mcp-server.js').replace(/\\/g, '/');

  const claudeStdioJson = JSON.stringify({
    mcpServers: {
      blockbench: {
        command: 'node',
        args: [stdioPath],
      },
    },
  }, null, 2);

  const httpMcpJson = JSON.stringify({
    mcpServers: {
      blockbench: {
        url: `${baseUrl}/mcp`,
        ...(AUTH_TOKEN ? { headers: { Authorization: 'Bearer <YOUR_MCP_AUTH_TOKEN>' } } : {}),
      },
    },
  }, null, 2);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BlockBenchLocal · AI Agent &amp; MCP Control Center</title>
  <style>
    :root { --bg:#0f131a; --card:#171d28; --border:#283347; --text:#e2e8f0; --muted:#94a3b8; --accent:#4fd1c5; --blue:#63b3ed; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); line-height:1.55; }
    .wrap { max-width:1040px; margin:0 auto; padding:28px 20px 60px; }
    header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:14px; margin-bottom:24px; padding-bottom:18px; border-bottom:1px solid var(--border); }
    h1 { margin:0; font-size:24px; }
    .badge { display:inline-flex; align-items:center; gap:8px; padding:6px 12px; border-radius:999px; background:#1b2638; border:1px solid var(--border); font-size:13px; }
    .dot { width:10px; height:10px; border-radius:50%; background:${stats.connected ? '#3ddc84' : '#f6ad55'}; }
    .nav { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:22px; }
    .btn { display:inline-block; padding:9px 15px; border-radius:8px; background:#233149; color:#fff; text-decoration:none; border:1px solid #384e73; font-size:14px; font-weight:500; cursor:pointer; }
    .btn.primary { background:linear-gradient(135deg,#2b6cb0,#319795); border-color:#4fd1c5; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:18px; margin-bottom:22px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px 20px; }
    .card h2 { margin:0 0 10px; font-size:17px; color:var(--blue); }
    pre { background:#0b0e14; border:1px solid #222c3d; border-radius:8px; padding:12px; overflow-x:auto; font-size:12.5px; color:#cbd5e1; margin:10px 0; }
    code { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; color:#90cdf4; }
    .muted { color:var(--muted); font-size:13.5px; }
    ul { padding-left:20px; margin:8px 0; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>🧊 BlockBenchLocal · Version-Locked AI MCP Hub</h1>
        <div class="muted">Pinned Blockbench <b>5.2.2</b> + 75 MCP Tools + Pure-Headless CLI + Rust <code>bbtool</code> · Loopback-Hardened</div>
      </div>
      <div class="badge">
        <span class="dot"></span>
        <span>${stats.connected ? `Connected (${stats.plugin_windows} Blockbench window · ${stats.plugin_info.blockbench_version || '5.2.2'})` : 'Headless-ready · Open Studio tab for live WebGL viewport'}</span>
      </div>
    </header>

    <div class="nav">
      <a class="btn primary" href="/">🚀 Open Blockbench 5.2.2 Studio</a>
      <a class="btn" href="/viewer">🎮 Open 3D Mob Viewer</a>
      <a class="btn" href="/files">📁 Saved &amp; Exported Files</a>
      <a class="btn" href="/docs">📖 Documentation</a>
      <a class="btn" href="/llms.txt">🤖 /llms.txt (For AIs)</a>
      <a class="btn" href="/health">🩺 JSON Health</a>
    </div>

    <div class="grid">
      <div class="card">
        <h2>🤖 Quick Start for AIs &amp; Developers</h2>
        <ul>
          <li><b>Zero-GUI CLI (Any AI Agent):</b> Run <code>node scripts/call-tool.mjs list</code> or <code>node scripts/call-tool.mjs create_project '{"name":"wolf"}'</code> — works headlessly with zero browser open!</li>
          <li><b>Rust Model Doctor (<code>bbtool</code>):</b> Validate OBB overlaps, compile <code>.bbmodel</code> → <code>.geo.json</code>, and pack/check <code>.mcaddon</code> archives in milliseconds.</li>
          <li><b>Live Browser Studio:</b> Open <a href="/" style="color:#4fd1c5;">Blockbench 5.2.2 Studio</a> for full WebGL viewport screenshots, turntables, and interactive editing.</li>
        </ul>
      </div>

      <div class="card">
        <h2>🔒 Security &amp; Version-Lock Guarantees</h2>
        <ul>
          <li><b>Loopback-Only Default:</b> Binds to <code>127.0.0.1</code> by default and refuses non-loopback binds unless <code>MCP_AUTH_TOKEN</code> is set.</li>
          <li><b>Frozen Blockbench 5.2.2 Engine:</b> Bundled inside <code>webapp/</code> — external Blockbench v6+ updates never break it.</li>
          <li><b>100% Clean GPL-3.0-or-later Licensing:</b> Pre-built bundles in <code>bundles/</code> ship alongside complete <code>THIRD_PARTY_LICENSES.txt</code>.</li>
        </ul>
      </div>
    </div>

    <div class="grid">
      <div class="card">
        <h2>Option A · Streamable HTTP MCP Config (Cursor / Claude Code / Agents)</h2>
        <div class="muted">Connects directly to this running server's <code>/mcp</code> endpoint:</div>
        <pre>${httpMcpJson}</pre>
      </div>

      <div class="card">
        <h2>Option B · Local Stdio MCP Config (Claude Desktop / VS Code / Windsurf)</h2>
        <div class="muted">Spawns the standalone local bundle (supports live Studio, Desktop Blockbench, or <code>BB_PURE_HEADLESS=1</code>):</div>
        <pre>${claudeStdioJson}</pre>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function listFilesRecursive(baseDir: string, prefix = ''): Array<{ rel: string; size: number; mtime: string }> {
  const out: Array<{ rel: string; size: number; mtime: string }> = [];
  if (!fs.existsSync(baseDir)) return out;
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (entry.name === 'tmp' || entry.name.startsWith('.')) continue;
    const full = path.join(baseDir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      const st = fs.statSync(full);
      out.push({ rel, size: st.size, mtime: st.mtime.toISOString() });
    }
  }
  return out;
}

function renderFilesHtml(): string {
  const outFiles = listFilesRecursive(OUTPUT_DIR);
  const exFiles = listFilesRecursive(EXAMPLES_DIR);
  const row = (f: { rel: string; size: number; mtime: string }, scope: 'output' | 'examples') =>
    `<tr>
      <td><code>${f.rel}</code></td>
      <td>${(f.size / 1024).toFixed(1)} KB</td>
      <td><a href="/files/download/${scope}/${encodeURIComponent(f.rel)}" style="color:#4fd1c5;">Download</a></td>
    </tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>BlockBenchLocal · Workspace Files</title>
  <style>
    body { margin:0; font-family:system-ui,sans-serif; background:#0f131a; color:#e2e8f0; padding:28px 20px; }
    .wrap { max-width:920px; margin:0 auto; }
    a.btn { display:inline-block; padding:7px 13px; background:#233149; color:#fff; border-radius:7px; text-decoration:none; margin-right:8px; font-size:13.5px; }
    table { width:100%; border-collapse:collapse; margin:14px 0 28px; background:#171d28; border-radius:10px; overflow:hidden; }
    th, td { text-align:left; padding:10px 14px; border-bottom:1px solid #283347; font-size:13.5px; }
    th { background:#1d2636; color:#90cdf4; }
  </style>
</head>
<body>
  <div class="wrap">
    <div style="margin-bottom:18px;">
      <a class="btn" href="/">← Back to Blockbench 5.2.2 Studio</a>
      <a class="btn" href="/dashboard">Control Center</a>
      <a class="btn" href="/viewer">3D Mob Viewer</a>
    </div>
    <h1>📁 Saved &amp; Exported Models (<code>output/</code>)</h1>
    ${outFiles.length
      ? `<table><thead><tr><th>File</th><th>Size</th><th>Action</th></tr></thead><tbody>${outFiles.map((f) => row(f, 'output')).join('')}</tbody></table>`
      : `<p style="color:#94a3b8;">No exported files in <code>output/</code> yet — save/export from Blockbench Studio or run the Zombie Demo Builder!</p>`}
    <h2>✨ Included Example Models (<code>examples/</code>)</h2>
    <table><thead><tr><th>File</th><th>Size</th><th>Action</th></tr></thead><tbody>${exFiles.map((f) => row(f, 'examples')).join('')}</tbody></table>
  </div>
</body>
</html>`;
}

// ───────────────────── Main HTTP & WebSocket Server ─────────────────────

function findPluginBundle(name: string): string {
  for (const dir of ['bundles', 'dist']) {
    const p = path.join(ROOT, dir, name);
    if (fs.existsSync(p)) return p;
  }
  return path.join(ROOT, 'bundles', name);
}

const httpServer = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    // Optional browser token bootstrap (?token=<MCP_AUTH_TOKEN>) sets HttpOnly SameSite=Strict cookie
    const queryToken = reqUrl.searchParams.get('token');
    if (AUTH_TOKEN && queryToken && safeTokenEquals(queryToken, AUTH_TOKEN)) {
      res.setHeader('Set-Cookie', `bb_studio_auth=${encodeURIComponent(AUTH_TOKEN)}; Path=/; HttpOnly; SameSite=Strict`);
    }

    // 1. Health check
    if (pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'blockbench-local-studio',
        version: SERVER_VERSION,
        pinned_blockbench_version: '5.2.2',
        bind_host: HOST,
        auth_required: Boolean(AUTH_TOKEN),
        bridge: getBridgeStats(),
        http_mcp_sessions: sessions.size,
        endpoints: {
          studio: '/',
          mcp_http: '/mcp',
          ws_bridge: '/blockbench',
          llms_txt: '/llms.txt',
          dashboard: '/dashboard',
          viewer: '/viewer',
          files: '/files',
          docs: '/docs',
        },
      });
      return;
    }

    // 2. Machine-readable AI instructions (/llms.txt)
    if (pathname === '/llms.txt') {
      if (serveStaticFile(res, path.join(ROOT, 'llms.txt'))) return;
    }

    // 3. Streamable HTTP MCP endpoint
    if (pathname === '/mcp') {
      await handleMcpHttpRequest(req, res);
      return;
    }

    // 4. Plugin bundle
    if (pathname === '/plugin/blockbench_mcp.js') {
      if (serveStaticFile(res, findPluginBundle('blockbench_mcp.js'))) return;
    }

    // 5. Studio Virtual Filesystem API (strictly scoped to OUTPUT_DIR + auth-gated)
    if (pathname === '/__studio/fs/write' && req.method === 'POST') {
      if (!checkBearerAuth(req)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      if (!isAllowedSameOriginPost(req)) {
        sendJson(res, 403, { error: 'Forbidden cross-origin POST' });
        return;
      }
      const raw = await readRequestBody(req);
      const body = JSON.parse(raw.toString('utf8'));
      const target = resolveStudioPath(body.path, false);
      if (!target) {
        sendJson(res, 400, { error: `Path "${body.path}" is outside the allowed workspace output directory.` });
        return;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (body.encoding === 'base64') {
        fs.writeFileSync(target, Buffer.from(body.content || '', 'base64'));
      } else {
        fs.writeFileSync(target, String(body.content ?? ''), 'utf8');
      }
      const virtualPath = '/workspace/output/' + path.relative(OUTPUT_DIR, target).replace(/\\/g, '/');
      sendJson(res, 200, { ok: true, path: virtualPath, disk_path: target });
      return;
    }

    if (pathname === '/__studio/fs/read' && req.method === 'GET') {
      if (!checkBearerAuth(req)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      const rawPath = reqUrl.searchParams.get('path') || '';
      const encoding = reqUrl.searchParams.get('encoding') === 'base64' ? 'base64' : 'utf8';
      const target = resolveStudioPath(rawPath, true);
      if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        sendJson(res, 404, { error: `File not found: ${rawPath}` });
        return;
      }
      const content = encoding === 'base64'
        ? fs.readFileSync(target).toString('base64')
        : fs.readFileSync(target, 'utf8');
      sendJson(res, 200, { ok: true, path: rawPath, encoding, content });
      return;
    }

    if (pathname === '/__studio/fs/list' && req.method === 'GET') {
      if (!checkBearerAuth(req)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      sendJson(res, 200, { ok: true, output: listFilesRecursive(OUTPUT_DIR), examples: listFilesRecursive(EXAMPLES_DIR) });
      return;
    }

    // 6. Live Demo Builder endpoint (auth-gated + same-origin guarded)
    if (pathname === '/__studio/demo/build-zombie' && req.method === 'POST') {
      if (!checkBearerAuth(req)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      if (!isAllowedSameOriginPost(req)) {
        sendJson(res, 403, { error: 'Forbidden cross-origin POST' });
        return;
      }
      try {
        const out = await runZombieDemoBuild();
        sendJson(res, 200, out);
      } catch (err: any) {
        sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    // 7. Dashboard, Files, Viewer, Docs, Examples
    if (pathname === '/dashboard') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderDashboardHtml(req));
      return;
    }

    if (pathname === '/files') {
      if (!checkBearerAuth(req)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderFilesHtml());
      return;
    }

    if (pathname.startsWith('/files/download/')) {
      if (!checkBearerAuth(req)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
      const rest = pathname.slice('/files/download/'.length);
      const slash = rest.indexOf('/');
      if (slash > 0) {
        const scope = rest.slice(0, slash);
        const rel = rest.slice(slash + 1);
        const base = scope === 'examples' ? EXAMPLES_DIR : OUTPUT_DIR;
        const resolved = path.resolve(base, rel);
        if (resolved.startsWith(base + path.sep) && serveStaticFile(res, resolved, path.basename(resolved))) {
          return;
        }
      }
    }

    if (pathname === '/viewer') {
      const viewerHtml = path.join(DOCS_DIR, 'mob_viewer.html');
      if (serveStaticFile(res, viewerHtml)) return;
    }

    if (pathname === '/docs' || pathname === '/docs/') {
      if (serveStaticFile(res, path.join(DOCS_DIR, 'index.html'))) return;
    }
    if (pathname.startsWith('/docs/')) {
      const rel = pathname.slice('/docs/'.length);
      const target = path.resolve(DOCS_DIR, rel);
      if (target.startsWith(DOCS_DIR + path.sep) && serveStaticFile(res, target)) return;
    }

    if (pathname.startsWith('/examples/')) {
      const rel = pathname.slice('/examples/'.length);
      const target = path.resolve(EXAMPLES_DIR, rel);
      if (target.startsWith(EXAMPLES_DIR + path.sep) && serveStaticFile(res, target)) return;
    }

    // 8. Frozen Blockbench 5.2.2 Web Studio static assets
    const studioRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const studioFile = path.resolve(WEBAPP_DIR, studioRel);
    if ((studioFile === WEBAPP_DIR || studioFile.startsWith(WEBAPP_DIR + path.sep)) && serveStaticFile(res, studioFile)) {
      return;
    }

    sendJson(res, 404, { error: `Not found: ${pathname}` });
  } catch (err: any) {
    console.error('[studio] Request error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err?.message || 'Internal server error' });
    }
  }
});

// Same-origin guarded WebSocket upgrade for `/blockbench` on the HTTP Studio port
const studioWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });

function isAllowedStudioUpgrade(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin || origin === 'file://') return true;
  if (origin === 'null') return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqHost = String((req.headers['x-forwarded-host'] as string)?.split(',')[0] || req.headers.host || '').trim().toLowerCase();
    return Boolean(reqHost) && originHost === reqHost;
  } catch {
    return false;
  }
}

httpServer.on('upgrade', (req, socket, head) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (reqUrl.pathname !== '/blockbench') {
    socket.destroy();
    return;
  }
  if (!isAllowedStudioUpgrade(req)) {
    console.error(`[studio] Refused cross-origin WebSocket upgrade from ${req.headers.origin}`);
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  studioWss.handleUpgrade(req, socket, head, (ws) => {
    acceptBridgeSocket(ws);
  });
});

async function main() {
  // Audit A1: Refuse non-loopback binds without MCP_AUTH_TOKEN!
  if (!isLoopbackHost(HOST) && !AUTH_TOKEN) {
    console.error(
      `[studio] SECURITY ERROR: Refusing to bind to non-loopback address "${HOST}" without MCP_AUTH_TOKEN.\n` +
      `         Exposing /mcp and eval_code on a non-loopback interface without authentication allows remote code execution.\n` +
      `         Fix: keep default HOST=127.0.0.1, or set MCP_AUTH_TOKEN=<strong-random-secret> before starting.`,
    );
    process.exit(1);
  }

  // Also start the 127.0.0.1:8188 Desktop/Relay bridge hub so stdio MCP servers & Desktop Blockbench share the hub!
  await startBridge();

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[studio] ERROR: Port ${PORT} on ${HOST} is already in use (EADDRINUSE). ` +
        `Pass --port <port> or set MCP_HTTP_PORT=<port>.`,
      );
    } else {
      console.error(`[studio] ERROR: Failed to listen on ${HOST}:${PORT}: ${err.message}`);
    }
    process.exit(1);
  });

  httpServer.listen(PORT, HOST, () => {
    const addr = httpServer.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : PORT;
    const displayHost = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
    console.error(`[studio] BlockBenchLocal Studio (Frozen Blockbench 5.2.2) listening on http://${HOST}:${boundPort}`);
    console.error(`[studio]   • Blockbench 5.2.2 Studio : http://${displayHost}:${boundPort}/`);
    console.error(`[studio]   • Control Center & Config : http://${displayHost}:${boundPort}/dashboard`);
    console.error(`[studio]   • Streamable HTTP MCP     : http://${displayHost}:${boundPort}/mcp`);
    console.error(`[studio]   • AI Manifest (/llms.txt) : http://${displayHost}:${boundPort}/llms.txt`);
    console.error(`[studio]   • 3D Mob Viewer           : http://${displayHost}:${boundPort}/viewer`);
  });
}

main().catch((err) => {
  console.error('[studio] Fatal error:', err);
  process.exit(1);
});
