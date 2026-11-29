#!/usr/bin/env node
// Optional DevTools TCP forwarder (127.0.0.1:9222 -> 0.0.0.0:9223) for SSH tunnel / chrome://inspect debugging.
import net from 'node:net';

const LISTEN_HOST = process.env.DEVTOOLS_BIND || '127.0.0.1';
const LISTEN_PORT = Number(process.env.DEVTOOLS_PROXY_PORT || 9223);
const TARGET_PORT = Number(process.env.CDP_PORT || 9222);

const server = net.createServer((client) => {
  const upstream = net.connect({ host: '127.0.0.1', port: TARGET_PORT });
  client.pipe(upstream);
  upstream.pipe(client);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  console.error(`[devtools-proxy] Forwarding ${LISTEN_HOST}:${LISTEN_PORT} -> 127.0.0.1:${TARGET_PORT}`);
});
