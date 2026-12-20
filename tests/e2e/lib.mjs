// Shared helpers for Kiwi end-to-end tests (CDP, real mouse/keyboard, asserts).
import { connect, connectChrome, connectNewtab, listTargets, sleep, waitFor } from './cdp.mjs';
export { connect, connectChrome, connectNewtab, listTargets, sleep, waitFor };

export function check(cond, msg) {
  if (!cond) throw new Error('CHECK FAILED: ' + msg);
  return true;
}

export function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`CHECK FAILED: ${msg}\n  expected: ${b}\n  actual:   ${a}`);
  return true;
}

export function section(name) { console.log('\n== ' + name); }
export function ok(msg) { console.log('   ok - ' + msg); }

// ---------------------------------------------------------------------------
// Chrome evaluation helpers
// ---------------------------------------------------------------------------
export async function waitChrome(c, expr, timeout = 6000, label) {
  try {
    return await waitFor(async () => await c.evaluate(expr), timeout, 80);
  } catch (e) {
    throw new Error('waitChrome failed (' + (label || expr) + '): ' + e.message);
  }
}

export async function state(c) {
  return await c.evaluate('window.__K.state');
}

export async function waitState(c, predExpr, timeout = 6000, label) {
  // predExpr receives `s` (state) and should return truthy.
  return waitChrome(c, `(() => { const s = window.__K && window.__K.state; return !!s && (${predExpr}); })()`, timeout, label || predExpr);
}

export async function overlayIds(c) {
  return await c.evaluate('window.__K.overlayStack.map(e => e.id)');
}

export async function waitOverlay(c, id, timeout = 6000) {
  const res = await waitChrome(c, `(() => {
    const K = window.__K; if (!K) return false;
    const top = K.findOverlay(${JSON.stringify(id)});
    if (!top) return false;
    if (window.innerHeight < 250) return false;
    return { h: window.innerHeight, w: window.innerWidth, focus: document.activeElement ? (document.activeElement.tagName + '.' + document.activeElement.className) : '' };
  })()`, timeout, 'overlay ' + id);
  await sleep(60);
  return res;
}

export async function waitNoOverlay(c, timeout = 6000) {
  await waitChrome(c, `(() => { const K = window.__K; return K && K.overlayStack.length === 0 && !document.body.classList.contains('overlay-open') && window.innerHeight < 260; })()`, timeout, 'overlays closed');
  await sleep(80);
}

export async function waitStrip(c, timeout = 6000) {
  await waitChrome(c, `(() => { const K = window.__K; const h = document.getElementById('chrome').getBoundingClientRect().height; return K && K.overlayStack.length === 0 && Math.abs(window.innerHeight - h) < 1.5; })()`, timeout, 'chrome strip size');
  await sleep(80);
}

// ---------------------------------------------------------------------------
// Mouse
// ---------------------------------------------------------------------------
export async function rectOf(c, selector) {
  return await c.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return { zero: true, left: r.left, top: r.top };
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  })()`);
}

export async function mouseClickAt(c, x, y, opts = {}) {
  const button = opts.button || 'left';
  const buttons = button === 'left' ? 1 : button === 'right' ? 2 : 4;
  const isRight = !!opts.right || button === 'right';
  // CDP-injected presses can be swallowed when the target webview was just
  // in the background (only the release arrives, so no click event fires).
  // Arm a mousedown detector and retry until the press actually lands.
  for (let attempt = 0; attempt < 4; attempt++) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await sleep(35);
    try {
      await c.evaluate(`(() => {
        if (!window.__kiwiInputHook) {
          window.__kiwiInputHook = true;
          window.addEventListener('mousedown', () => { window.__kiwiMd = (window.__kiwiMd || 0) + 1; }, true);
          window.addEventListener('click', () => { window.__kiwiClick = (window.__kiwiClick || 0) + 1; }, true);
          window.addEventListener('contextmenu', () => { window.__kiwiCtx = (window.__kiwiCtx || 0) + 1; }, true);
        }
        window.__kiwiMd = 0;
        window.__kiwiClick = 0;
        window.__kiwiCtx = 0;
      })()`);
    } catch (_) {}
    if (isRight) {
      await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
      await sleep(25);
      await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', buttons: 0, clickCount: 1 });
    } else {
      await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount: 1 });
      await sleep(25);
      await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 });
    }
    let last = null;
    if (!opts.noRetry) {
      await sleep(45);
      let md = 1, click = 1, ctx = 1, at = '', ae = '';
      try {
        const res = await c.evaluate(`window.__kiwiInputHook ? { md: window.__kiwiMd || 0, click: window.__kiwiClick || 0, ctx: window.__kiwiCtx || 0, at: (() => { const el = document.elementFromPoint(${x}, ${y}); return el ? (el.id || el.className || el.tagName) : ''; })(), ae: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : '' } : { md: 1, click: 1, ctx: 1, at: '', ae: '' }`);
        md = res.md; click = res.click; ctx = res.ctx; at = res.at; ae = res.ae;
      } catch (_) {
        // Context navigated away: the input landed.
      }
      last = { md, click, ctx, at, ae };
      const landed = isRight ? (md > 0 && (ctx > 0 || !!opts.allowNoCtx)) : (md > 0 && click > 0);
      if (landed) return;
      await sleep(70);
    } else {
      return;
    }
  }
  throw new Error(`mouseClickAt: ${button} input not delivered at ${x},${y} ` + JSON.stringify(last));
}

export async function click(c, selector, opts = {}) {
  const r = await rectOf(c, selector);
  if (!r) throw new Error('click: element not found: ' + selector);
  if (r.width === 0 && r.height === 0) throw new Error('click: zero-sized element: ' + selector);
  await mouseClickAt(c, r.x, r.y, opts);
  await sleep(opts.wait == null ? 90 : opts.wait);
  return r;
}

export async function rightClick(c, selector) {
  return click(c, selector, { right: true });
}

export async function hover(c, selector) {
  const r = await rectOf(c, selector);
  if (!r) throw new Error('hover: element not found: ' + selector);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y, button: 'none', buttons: 0 });
  await sleep(60);
  return r;
}

// ---------------------------------------------------------------- switches
export async function clickToggle(c, key) {
  const r = await c.evaluate(`(() => {
    const inp = document.querySelector('[data-toggle="${key}"]');
    if (!inp) return null;
    const track = inp.closest('.switch').querySelector('.track');
    const b = track.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  })()`);
  if (!r) throw new Error('toggle not found: ' + key);
  await mouseClickAt(c, r.x, r.y);
  await sleep(120);
}

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------
const SPECIAL = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Escape: { code: 'Escape', vk: 27 },
  Tab: { code: 'Tab', vk: 9 },
  Backspace: { code: 'Backspace', vk: 8 },
  Delete: { code: 'Delete', vk: 46 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  ' ': { code: 'Space', vk: 32, text: ' ' },
  F1: { code: 'F1', vk: 112 }, F2: { code: 'F2', vk: 113 }, F3: { code: 'F3', vk: 114 },
  F4: { code: 'F4', vk: 115 }, F5: { code: 'F5', vk: 116 }, F6: { code: 'F6', vk: 117 },
  F11: { code: 'F11', vk: 122 }, F12: { code: 'F12', vk: 123 },
  ',': { code: 'Comma', vk: 188 }, '.': { code: 'Period', vk: 190 }, '/': { code: 'Slash', vk: 191 },
  '-': { code: 'Minus', vk: 189 }, '=': { code: 'Equal', vk: 187 }, '+': { code: 'Equal', vk: 187 },
};

function keyInfo(key, opts) {
  if (SPECIAL[key]) return { ...SPECIAL[key], key: key === ' ' ? ' ' : key };
  if (key.length === 1) {
    const up = key.toUpperCase();
    if (/[A-Z]/.test(up)) return { key: opts.shift ? up : key.toLowerCase(), code: 'Key' + up, vk: up.charCodeAt(0) };
    if (/[0-9]/.test(key)) return { key, code: 'Digit' + key, vk: key.charCodeAt(0) };
  }
  return { key, code: key, vk: 0 };
}

export async function key(c, k, opts = {}) {
  const mods = (opts.alt ? 1 : 0) | (opts.ctrl ? 2 : 0) | (opts.meta ? 4 : 0) | (opts.shift ? 8 : 0);
  const info = keyInfo(k, opts);
  const withText = info.text && mods === 0;
  const base = { modifiers: mods, key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk };
  await c.send('Input.dispatchKeyEvent', withText ? { type: 'keyDown', ...base, text: info.text, unmodifiedText: info.text } : { type: 'rawKeyDown', ...base });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(opts.wait == null ? 70 : opts.wait);
}

export async function typeText(c, text) {
  if (text) await c.send('Input.insertText', { text });
}

export async function typeInto(c, selector, text) {
  if (!text) {
    await c.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('typeInto: missing ' + ${JSON.stringify(selector)});
      el.focus();
      el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);
    return;
  }
  await c.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('typeInto: missing ' + ${JSON.stringify(selector)});
    el.focus();
    try { el.select(); } catch (_) {}
  })()`);
  await sleep(30);
  await c.send('Input.insertText', { text });
  await sleep(70);
}

// ---------------------------------------------------------------------------
// Pages (child webviews)
// ---------------------------------------------------------------------------
export async function findPageTarget(matcher, timeout = 9000, port = 9222) {
  const match = typeof matcher === 'string' ? (t) => t.url.includes(matcher) : matcher;
  let found = null;
  await waitFor(async () => {
    const ts = await listTargets(port);
    found = ts.find((t) => t.type === 'page' && !t.url.startsWith('http://kiwi.ui/index') && match(t)) || null;
    return found;
  }, timeout, 140);
  return found;
}

export async function connectPage(matcher, timeout = 9000, port = 9222) {
  const t = await findPageTarget(matcher, timeout, port);
  const p = await connect(t.webSocketDebuggerUrl);
  await p.send('Runtime.enable');
  p.target = t;
  return p;
}

export async function waitPageUrl(matcher, timeout = 9000, port = 9222) {
  const t = await findPageTarget(matcher, timeout, port);
  return t.url;
}

export async function closeCdp(...clients) {
  for (const c of clients) { try { c.close(); } catch (_) {} }
}
