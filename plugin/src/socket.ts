// WebSocket bridge client: dials out to the MCP server (which hosts the WS
// server). Outbound browser WebSocket needs no Blockbench permissions.
import { getHandler, CommandError, listExternalTools, onExternalToolsChange } from './registry';
import { resolveBridgeWebSocketUrl } from './compat';

export const PLUGIN_VERSION = '1.11.1-local.2';

let ws: WebSocket | null = null;
let reconnectTimer: any = null;
let stopped = false;
let queue: Promise<void> = Promise.resolve();
let stateListeners: Array<(state: string) => void> = [];

export function onConnectionStateChange(fn: (state: string) => void) {
  stateListeners.push(fn);
}

function emitState() {
  const s = connectionState();
  for (const fn of stateListeners) {
    try { fn(s); } catch {}
  }
}

export function connectionState(): string {
  if (!ws) return 'disconnected';
  return ['connecting', 'connected', 'closing', 'disconnected'][ws.readyState] || 'unknown';
}

export function currentBridgeUrl(): string {
  return resolveBridgeWebSocketUrl(getPort());
}

function getPort(): number {
  try {
    return Settings.get('mcp_bridge_port') || 8188;
  } catch {
    return 8188;
  }
}

async function handleMessage(raw: string) {
  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (!msg || !msg.id || !msg.command) return;
  const send = (payload: any) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
  };
  const handler = getHandler(msg.command);
  if (!handler) {
    send({ id: msg.id, ok: false, error: `Unknown command "${msg.command}"` });
    return;
  }
  try {
    const result = await handler(msg.params || {});
    send({ id: msg.id, ok: true, result: result ?? { done: true } });
  } catch (err: any) {
    const message = err instanceof CommandError
      ? err.message
      // No stack: its frames point into the bundle, useless to the model. The console keeps it.
      : `Blockbench error in ${msg.command}: ${err?.message || err}`;
    console.error('[MCP]', err);
    send({ id: msg.id, ok: false, error: message });
  }
}

export function connect() {
  if (stopped) return;
  clearTimeout(reconnectTimer);
  const url = currentBridgeUrl();
  try {
    ws = new WebSocket(url);
    emitState();
  } catch (err) {
    scheduleReconnect();
    return;
  }
  ws.onopen = () => {
    console.log(`[MCP] Connected to MCP bridge at ${url}`);
    emitState();
    ws!.send(JSON.stringify({
      event: 'hello',
      blockbench_version: Blockbench.version,
      plugin_version: PLUGIN_VERSION,
      tools: listExternalTools(),
    }));
  };
  ws.onmessage = (event: { data: unknown }) => {
    // Serialize command handling — one command at a time, in order.
    const data = String(event.data);
    queue = queue.then(() => handleMessage(data)).catch(() => {});
  };
  ws.onclose = () => {
    ws = null;
    emitState();
    scheduleReconnect();
  };
  ws.onerror = () => { /* onclose fires next */ };
}

onExternalToolsChange(() => {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event: 'tools', tools: listExternalTools() }));
});

function scheduleReconnect() {
  if (stopped) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, 2500);
}

export function restart() {
  if (ws) {
    ws.onclose = null;
    try { ws.close(); } catch {}
    ws = null;
  }
  stopped = false;
  connect();
}

export function shutdown() {
  stopped = true;
  clearTimeout(reconnectTimer);
  if (ws) {
    ws.onclose = null;
    try { ws.close(); } catch {}
    ws = null;
  }
}
