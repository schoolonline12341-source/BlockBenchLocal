// Zero-dependency Chrome DevTools Protocol (CDP) helper for Electron Blockbench 5.2.2+
// Works natively on Node 22+ (global WebSocket) with fallback to bundled `ws`.

export async function findBlockbenchTarget(cdpPort = Number(process.env.CDP_PORT || 9222)) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  if (!res.ok) throw new Error(`CDP HTTP list failed on port ${cdpPort}: ${res.status}`);
  const targets = await res.json();
  const page = targets.find((t) => t.type === 'page' && /blockbench|index\.html/i.test(t.title + ' ' + t.url))
    || targets.find((t) => t.type === 'page');
  if (!page || !page.webSocketDebuggerUrl) {
    throw new Error(`No Blockbench renderer page found on CDP port ${cdpPort}`);
  }
  return page;
}

export async function evalInBlockbench(expression, { cdpPort = Number(process.env.CDP_PORT || 9222), awaitPromise = true, timeoutMs = 30000 } = {}) {
  const target = await findBlockbenchTarget(cdpPort);
  const WS = globalThis.WebSocket || (await import('ws')).WebSocket;

  return new Promise((resolve, reject) => {
    const ws = new WS(target.webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error(`CDP Runtime.evaluate timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression,
          returnByValue: true,
          awaitPromise,
        },
      }));
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id !== 1) return;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (msg.error) {
        reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        return;
      }
      if (msg.result?.exceptionDetails) {
        const desc = msg.result.exceptionDetails.exception?.description
          || msg.result.exceptionDetails.text
          || 'CDP exception';
        reject(new Error(desc));
        return;
      }
      resolve(msg.result?.result?.value);
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(new Error(err?.message || 'CDP WebSocket error'));
    });
  });
}
