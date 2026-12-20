// Minimal Chrome DevTools Protocol client for Kiwi end-to-end tests.
// Uses Node 24's built-in WebSocket and fetch; no external dependencies.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function listTargets(port = 9222) {
  const r = await fetch(`http://127.0.0.1:${port}/json`);
  return await r.json();
}

export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket error')), { once: true });
  });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
    } else {
      for (const fn of listeners) fn(msg);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      pending.set(i, { resolve, reject });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expr, opts = {}) => {
    const r = await send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: opts.awaitPromise !== false,
      userGesture: opts.userGesture !== false,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && r.exceptionDetails.exception.description;
      throw new Error('JS exception: ' + (d || r.exceptionDetails.text));
    }
    return r.result ? r.result.value : undefined;
  };
  return {
    ws,
    send,
    evaluate,
    target: null,
    on: (fn) => listeners.push(fn),
    close: () => {
      try { ws.close(); } catch (_) {}
    },
  };
}

export async function connectTo(predicate, port = 9222) {
  const targets = await listTargets(port);
  const t = targets.find(predicate);
  if (!t) {
    throw new Error('Target not found. Have: ' + JSON.stringify(targets.map((x) => ({ url: x.url, title: x.title }))));
  }
  const c = await connect(t.webSocketDebuggerUrl);
  c.target = t;
  return c;
}

export async function connectChrome(port = 9222) {
  const c = await connectTo((t) => t.url.startsWith('http://kiwi.ui/index'), port);
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  return c;
}

export async function connectNewtab(port = 9222) {
  return connectTo((t) => t.url.startsWith('http://kiwi.ui/newtab'), port);
}

export async function waitFor(fn, timeoutMs = 8000, stepMs = 100) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
      last = v;
    } catch (e) {
      last = e && e.message;
    }
    await sleep(stepMs);
  }
  throw new Error('waitFor timed out; last=' + JSON.stringify(last));
}
