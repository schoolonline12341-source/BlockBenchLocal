#!/usr/bin/env node
// Hardened MCP Reverse-Proxy Gateway (BlockBench_MCP_Guide Section 11.4)
// Adds timing-safe Bearer token auth, per-IP rate limiting, CORS origin allowlist,
// /health endpoint, and JSONL audit logging in front of an upstream Streamable HTTP MCP server.

import http from 'node:http';
import fs from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

const LISTEN_HOST = process.env.GATEWAY_HOST || '0.0.0.0';
const LISTEN_PORT = Number(process.env.GATEWAY_PORT || 8081);
const UPSTREAM_HOST = process.env.UPSTREAM_MCP_HOST || '127.0.0.1';
const UPSTREAM_PORT = Number(process.env.UPSTREAM_MCP_PORT || 39741);
const UPSTREAM_SECRET = process.env.UPSTREAM_MCP_SECRET || 'dev-local-secret';
const GATEWAY_TOKEN = process.env.MCP_GATEWAY_TOKEN || '';
const ALLOWED_ORIGINS = (process.env.MCP_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const AUDIT_LOG = process.env.MCP_AUDIT_LOG || '/tmp/mcp-audit.jsonl';
const RPM_LIMIT = Number(process.env.MCP_RPM_LIMIT || 240);

const buckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = buckets.get(ip) || { count: 0, resetAt: now + 60_000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 60_000;
  }
  entry.count++;
  buckets.set(ip, entry);
  return entry.count <= RPM_LIMIT;
}

function authorized(req) {
  if (!GATEWAY_TOKEN) return true;
  const actual = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from(`Bearer ${GATEWAY_TOKEN}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function logAudit(record) {
  try {
    fs.appendFileSync(AUDIT_LOG, JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n');
  } catch {}
}

const server = http.createServer((req, res) => {
  const ip = req.socket.remoteAddress || 'unknown';
  const origin = req.headers.origin;

  if (origin && ALLOWED_ORIGINS.length > 0 && !ALLOWED_ORIGINS.includes(origin)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Origin not allowed' }));
    return;
  }
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, mcp-session-id, mcp-protocol-version',
    });
    res.end();
    return;
  }

  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, upstream: `http://${UPSTREAM_HOST}:${UPSTREAM_PORT}/mcp` }));
    return;
  }

  if (!checkRateLimit(ip)) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
    return;
  }
  if (!authorized(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const t0 = Date.now();
    let rpcMethod = req.method;
    let tool = undefined;
    try {
      const parsed = JSON.parse(body.toString('utf8'));
      rpcMethod = parsed.method || rpcMethod;
      tool = parsed.params?.name;
    } catch {}

    const headers = { ...req.headers, host: `${UPSTREAM_HOST}:${UPSTREAM_PORT}` };
    if (UPSTREAM_SECRET) headers.authorization = `Bearer ${UPSTREAM_SECRET}`;

    const upstreamReq = http.request({
      hostname: UPSTREAM_HOST,
      port: UPSTREAM_PORT,
      path: req.url || '/mcp',
      method: req.method,
      headers,
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
      upstreamRes.on('end', () => {
        logAudit({ ip, method: rpcMethod, tool, status: upstreamRes.statusCode, ms: Date.now() - t0 });
      });
    });

    upstreamReq.on('error', (err) => {
      logAudit({ ip, method: rpcMethod, tool, status: 502, error: err.message, ms: Date.now() - t0 });
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Upstream MCP unreachable: ${err.message}` }));
      }
    });

    upstreamReq.end(body);
  });
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  console.error(`[mcp-gateway] Listening on http://${LISTEN_HOST}:${LISTEN_PORT}/mcp -> http://${UPSTREAM_HOST}:${UPSTREAM_PORT}/mcp`);
});
