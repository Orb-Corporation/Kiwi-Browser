/* Kiwi browser chrome - core.
 * Runs inside the trusted chrome webview. All privileged actions are small
 * JSON IPC commands to the Rust core; the core answers with replies and state
 * snapshots. Feature UI lives in chrome-omni.js / chrome-overlays.js /
 * chrome-panels.js / chrome-settings.js on the shared `K` namespace.
 */
(function () {
  'use strict';

  var K = window.__K = {
    state: null,
    stateListeners: [],
    eventHandlers: {},
    overlayStack: [],
    overlayMode: false,
    hooks: {}
  };

  // ==================================================================
  // Utilities & IPC
  // ==================================================================
  var $ = K.$ = function (id) { return document.getElementById(id); };

  K.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  K.mk = function (tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  K.send = function (msg) {
    try { window.ipc.postMessage(JSON.stringify(msg)); } catch (_) { /* ignore */ }
  };

  var pending = new Map();
  var ridSeq = 1;

  K.request = function (cmd, payload) {
    var rid = ridSeq++;
    var msg = { cmd: cmd, rid: rid };
    if (payload) Object.keys(payload).forEach(function (k) { msg[k] = payload[k]; });
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (pending.has(rid)) {
          pending.delete(rid);
          reject(new Error('The browser took too long to respond. Please try again.'));
        }
      }, 20000);
      pending.set(rid, { resolve: resolve, reject: reject, timer: timer });
      K.send(msg);
    });
  };

  function onReply(msg) {
    var p = pending.get(msg.rid);
    if (!p) return;
    pending.delete(msg.rid);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.data || {});
    else p.reject(new Error(msg.error || 'Something went wrong.'));
  }

  // ==================================================================
  // Icons (stroke based, 24x24)
  // ==================================================================
  var ICONS = K.ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>',
    incognito: '<path d="M4 9.5h16M6.2 9.5 8.2 4.8c.3-.7.9-1.1 1.6-1.1h4.4c.7 0 1.3.4 1.6 1.1l2 4.7"/><circle cx="8" cy="14.5" r="3"/><circle cx="16" cy="14.5" r="3"/><path d="M11 14.5h2M5 14.5a12 12 0 0 0 .6 3.4c.4.9 1.2 1.4 2.2 1.4"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5S9.6 5.9 12 3.5Z"/>',
    lock: '<rect x="5.5" y="10.5" width="13" height="9.5" rx="2.2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r=".9" fill="currentColor" stroke="none"/>',
    leaf: '<path d="M19.5 5c-7.5.3-12.3 3.9-13 9.2-.2 1.5.2 2.8.9 3.8 1 .2 2.2.2 3.2-.1 4.9-1.4 7.6-6 8.9-12.9Z"/><path d="M5.5 19.5c2-4.4 5.4-7.7 10-10"/>',
    warning: '<path d="M12 4.2 21 19.5H3L12 4.2Z"/><path d="M12 10v4.5"/><circle cx="12" cy="16.9" r=".9" fill="currentColor" stroke="none"/>',
    home: '<path d="M4 11.4 12 4.2l8 7.2"/><path d="M6.5 10.4v9h11v-9"/><path d="M10 19.4v-5h4v5"/>',
    bookmark: '<path d="M6.5 4h11a1 1 0 0 1 1 1v15l-6.5-4-6.5 4V5a1 1 0 0 1 1-1Z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.2 2"/>',
    download: '<path d="M12 4v10.5M7.8 10.6 12 14.8l4.2-4.2"/><path d="M5 18.8h14"/>',
    settings: '<circle cx="12" cy="12" r="3.1"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4.4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4.4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z"/>',
    shield: '<path d="M12 3.5 19 6v5.6c0 4.2-2.8 7.4-7 8.9-4.2-1.5-7-4.7-7-8.9V6l7-2.5Z"/><path d="m9 12 2.2 2.2 4-4.4"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m15.8 15.8 4.2 4.2"/>',
    menu: '<path d="M4.5 7.5h15M4.5 12h15M4.5 16.5h15"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.2"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6.5 14h11"/>',
    palette: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.9-.8 1.9-1.7 0-.5-.2-.8-.5-1.2-.3-.3-.5-.7-.5-1.1 0-.9.8-1.6 1.7-1.6h1.9a4 4 0 0 0 4-4c0-4-3.8-7.4-8.5-7.4Z"/><circle cx="7.8" cy="11" r=".9" fill="currentColor" stroke="none"/><circle cx="10.3" cy="7.6" r=".9" fill="currentColor" stroke="none"/><circle cx="14.4" cy="7.7" r=".9" fill="currentColor" stroke="none"/><circle cx="16.9" cy="10.8" r=".9" fill="currentColor" stroke="none"/>',
    cookie: '<path d="M20.4 12.5A8.5 8.5 0 1 1 11.5 3.6a3.2 3.2 0 0 0 4.2 4.4 3.2 3.2 0 0 0 4.7 4.5Z"/><circle cx="9" cy="10" r=".9" fill="currentColor" stroke="none"/><circle cx="8.6" cy="14.6" r=".9" fill="currentColor" stroke="none"/><circle cx="13" cy="15" r=".9" fill="currentColor" stroke="none"/><circle cx="13.2" cy="10.6" r=".9" fill="currentColor" stroke="none"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5M13.5 9.5 16 12"/>',
    folder: '<path d="M3.5 7.2c0-1 .8-1.8 1.8-1.8h4l2 2.2h7.4c1 0 1.8.8 1.8 1.8v7.4c0 1-.8 1.8-1.8 1.8H5.3c-1 0-1.8-.8-1.8-1.8V7.2Z"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2c.1.9.8 1.6 1.7 1.6h6c.9 0 1.6-.7 1.7-1.6L17.5 7"/><path d="M10 11v5.5M14 11v5.5"/>',
    edit: '<path d="M4 20h4.2L19.4 8.8a1.8 1.8 0 0 0 0-2.6l-1.6-1.6a1.8 1.8 0 0 0-2.6 0L4 15.8V20Z"/><path d="m13.8 6 4.2 4.2"/>',
    external: '<path d="M14 4.5h5.5V10M19.2 4.8 11 13"/><path d="M18 14v4.2c0 .9-.7 1.6-1.6 1.6H5.8c-.9 0-1.6-.7-1.6-1.6V7.6C4.2 6.7 4.9 6 5.8 6H10"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5V6.2c0-1-.8-1.7-1.7-1.7H6.2c-1 0-1.7.8-1.7 1.7v7.6c0 1 .8 1.7 1.7 1.7h2.3"/>',
    refresh: '<path d="M19.2 12a7.2 7.2 0 1 1-2.1-5.1"/><path d="M19.4 4.6v4.3h-4.3"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    play: '<path d="M8 5.5v13l10.5-6.5L8 5.5Z"/>',
    pause: '<path d="M8.5 5.5v13M15.5 5.5v13"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.8"/>',
    chevRight: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
    chevLeft: '<path d="m15 5.5-6.5 6.5L15 18.5"/>',
    chevDown: '<path d="m6 9.5 6 6 6-6"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.2M12 19v2.2M2.8 12H5M19 12h2.2M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6"/>',
    moon: '<path d="M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7Z"/>',
    monitor: '<rect x="3" y="4.5" width="18" height="12" height="12" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
    eye: '<path d="M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12Z"/><circle cx="12" cy="12" r="2.8"/>',
    flag: '<path d="M6 21V4.2M6 4.8c4-2 8 2 12.5 0v9.6c-4.5 2-8.5-2-12.5 0"/>',
    compass: '<circle cx="12" cy="12" r="8.5"/><path d="m15.4 8.6-2 4.8-4.8 2 2-4.8 4.8-2Z"/>',
    printer: '<path d="M7 8V4.5h10V8"/><rect x="3.5" y="8" width="17" height="8.5" rx="2"/><path d="M7 14h10v5.5H7V14Z"/>',
    code: '<path d="m8.5 7.5-5 4.5 5 4.5M15.5 7.5l5 4.5-5 4.5M13.5 5l-3 14"/>',
    arrowRight: '<path d="M4.5 12h15M13.5 6l6 6-6 6"/>',
    arrowUp: '<path d="M12 19.5v-15M6 10.5l6-6 6 6"/>',
    more: '<circle cx="5.5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
    speaker: '<path d="M4 9.5v5h3l4 3.5v-12l-4 3.5H4Z"/><path d="M14.8 9.2a4 4 0 0 1 0 5.6M17.5 6.6a7.6 7.6 0 0 1 0 10.8"/>',
    mute: '<path d="M4 9.5v5h3l4 3.5v-12l-4 3.5H4Z"/><path d="m15.5 9.5 5 5M20.5 9.5l-5 5"/>',
    sliders: '<path d="M5 7h8M17 7h2M5 17h2M11 17h8M5 12h3M12 12h7"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/><circle cx="10" cy="12" r="2"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7"/>',
    camera: '<path d="M4 8.5c0-.9.7-1.6 1.6-1.6h2.2L9.2 5h5.6l1.4 1.9h2.2c.9 0 1.6.7 1.6 1.6v9c0 .9-.7 1.6-1.6 1.6H5.6c-.9 0-1.6-.7-1.6-1.6v-9Z"/><circle cx="12" cy="12.8" r="3.2"/>',
    pin: '<path d="M12 21s6.5-5.6 6.5-10.5a6.5 6.5 0 0 0-13 0C5.5 15.4 12 21 12 21Z"/><circle cx="12" cy="10.5" r="2.3"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
    clipboard: '<rect x="5.5" y="5" width="13" height="15.5" rx="2.2"/><path d="M9 5V3.8h6V5M9 10h6M9 13.5h6M9 17h3.5"/>',
    file: '<path d="M6.5 3.5h7.2L18.5 8v12.5h-12V3.5Z"/><path d="M13.5 3.8V8.3h4.5"/>',
    puzzle: '<path d="M8.2 3.8h3.1v2.1a1.4 1.4 0 1 0 1.4 0V3.8h3.1v3.1h2.1a1.4 1.4 0 1 1 0 2.8h-2.1v2.1a1.4 1.4 0 1 0-1.4 0v2.1H8.2v-2.1a1.4 1.4 0 1 0-1.4 0v2.1H3.8v-3.1h2.1a1.4 1.4 0 1 0 0-2.8H3.8V6.9h3a1.4 1.4 0 1 0 1.4 0V3.8Z"/>'
  };

  K.svg = function (name, size, cls) {
    var body = ICONS[name] || '';
    return '<svg class="' + (cls || '') + '" viewBox="0 0 24 24" width="' + (size || 18) + '" height="' + (size || 18) +
      '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  };

  // ==================================================================
  // Formatting helpers
  // ==================================================================
  K.fmtBytes = function (n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
    return (n >= 100 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, '')) + ' ' + units[i];
  };

  K.relTime = function (ts) {
    var diff = Date.now() - ts;
    if (!isFinite(diff)) return '';
    if (diff < 45000) return 'just now';
    var m = Math.floor(diff / 60000);
    if (m < 60) return m + ' min ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
    var d = Math.floor(h / 24);
    if (d < 7) return d + (d === 1 ? ' day ago' : ' days ago');
    return K.fmtDate(ts);
  };

  K.fmtDate = function (ts) {
    try { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch (_) { return ''; }
  };

  K.fmtClock = function (ts) {
    try { return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; }
  };

  K.letterFor = function (text, fallback) {
    var m = String(text || '').replace(/^[^A-Za-z0-9\u00C0-\uFFFF]+/, '').charAt(0);
    return (m || fallback || 'K').toUpperCase();
  };

  K.providerName = function (s) {
    s = s || K.state;
    if (!s) return 'Google';
    var id = s.settings && s.settings.search_provider;
    var list = s.providers || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].name;
    return 'Google';
  };

  K.hostOf = function (url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return ''; }
  };

  // ==================================================================
  // Toast
  // ==================================================================
  var toastTimer = 0;
  K.toast = function (message, kind) {
    var el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.className = 'toast ' + (kind || 'info');
    el.hidden = false;
    clearTimeout(toastTimer);
    var ms = (kind === 'warn' || kind === 'error') ? 4600 : 2800;
    toastTimer = setTimeout(function () { el.hidden = true; }, ms);
  };

  // ==================================================================
  // Overlay engine
  // ==================================================================
  function focusEntry(entry) {
    if (!entry || !entry.layer) return;
    var target = null;
    if (entry.focusSel) target = entry.layer.querySelector(entry.focusSel);
    if (!target && entry.menu) target = entry.layer.querySelector('.menu');
    if (!target) target = entry.layer.querySelector('[data-autofocus]');
    if (!target) target = entry.layer.querySelector('.sheet, .drawer, .shortcut-card, .confirm-card, .perm-card');
    if (!target) target = entry.layer;
    try {
      if (target === entry.layer && !entry.layer.hasAttribute('tabindex')) entry.layer.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    } catch (_) { try { target.focus(); } catch (__) {} }
  }

  /* When overlay mode starts, the core resizes the chrome webview from the
   * top strip to the whole window. Until that resize reaches this document
   * the viewport is only a few dozen pixels tall, so overlay positioning has
   * to wait for the first real resize (or an already-expanded viewport). */
  var resizeWait = { pending: false, baseline: 0, queue: [], timer: 0 };

  K.whenExpanded = function (cb) {
    if (!resizeWait.pending) { cb(); return; }
    resizeWait.queue.push(cb);
  };

  function flushResizeWait() {
    if (!resizeWait.pending) return;
    resizeWait.pending = false;
    clearTimeout(resizeWait.timer);
    document.body.classList.remove('ov-resizing');
    var q = resizeWait.queue;
    resizeWait.queue = [];
    for (var i = 0; i < q.length; i++) {
      try { q[i](); } catch (err) { console.error('overlay position', err); }
    }
  }

  function cancelResizeWait() {
    resizeWait.pending = false;
    resizeWait.queue = [];
    clearTimeout(resizeWait.timer);
    document.body.classList.remove('ov-resizing');
  }

  function startResizeWait() {
    if (resizeWait.pending) return;
    resizeWait.pending = true;
    resizeWait.baseline = window.innerHeight;
    resizeWait.queue = [];
    document.body.classList.add('ov-resizing');
    resizeWait.timer = setTimeout(flushResizeWait, 90);
  }

  window.addEventListener('resize', function () {
    if (resizeWait.pending && window.innerHeight !== resizeWait.baseline && window.innerHeight > 200) {
      flushResizeWait();
    }
  });

  function viewportExpanded() {
    var stripH = $('chrome') ? $('chrome').getBoundingClientRect().height : 90;
    return window.innerHeight > stripH + 100;
  }

  K.pushOverlay = function (opts) {
    var layer = document.createElement('div');
    layer.className = 'ov ' + (opts.className || '');
    layer.innerHTML = opts.html || '';
    var entry = {
      id: opts.id || '',
      layer: layer,
      menu: !!opts.menu,
      focusSel: opts.focusSel || '',
      closeOnScrim: opts.closeOnScrim !== false,
      onEscape: opts.onEscape || null,
      onMount: opts.onMount || null,
      onClose: opts.onClose || null,
      data: {}
    };
    var scrim = layer.querySelector('.ov-scrim');
    if (scrim) {
      scrim.addEventListener('mousedown', function (e) {
        if (e.target !== scrim) return;
        e.preventDefault();
        if (!entry.closeOnScrim) return;
        K.closeOverlay(entry, true);
      });
    }
    var layerEl = $('overlayLayer');
    layerEl.appendChild(layer);
    K.overlayStack.push(entry);
    document.body.classList.add('overlay-open');
    var wasEmpty = K.overlayStack.length === 1;
    if (wasEmpty && !K.overlayMode) {
      var expanded = viewportExpanded();
      K.overlayMode = true;
      K.send({ cmd: 'overlay:set', open: true });
      if (!expanded) startResizeWait();
    }
    if (opts.onMount) {
      try { opts.onMount(layer, entry); } catch (err) { console.error('overlay mount', err); }
    }
    if (document.activeElement !== $('omnibox') || !entry.id || entry.id !== 'omnibox') {
      focusEntry(entry);
    }
    return entry;
  };

  K.topOverlay = function () {
    return K.overlayStack.length ? K.overlayStack[K.overlayStack.length - 1] : null;
  };

  K.findOverlay = function (id) {
    for (var i = K.overlayStack.length - 1; i >= 0; i--) {
      if (K.overlayStack[i].id === id) return K.overlayStack[i];
    }
    return null;
  };

  K.closeOverlay = function (entry, fromUser) {
    var idx = K.overlayStack.indexOf(entry);
    if (idx < 0) return;
    K.overlayStack.splice(idx, 1);
    if (entry.layer && entry.layer.parentNode) entry.layer.parentNode.removeChild(entry.layer);
    if (entry.onClose) {
      try { entry.onClose(!!fromUser); } catch (err) { console.error('overlay close', err); }
    }
    if (K.overlayStack.length === 0) {
      document.body.classList.remove('overlay-open');
      cancelResizeWait();
      if (K.overlayMode) {
        K.overlayMode = false;
        K.send({ cmd: 'overlay:set', open: false });
      }
      if (K.onOverlaysEmptied) K.onOverlaysEmptied();
    } else {
      focusEntry(K.topOverlay());
    }
  };

  K.closeTopOverlay = function () {
    var top = K.topOverlay();
    if (top) K.closeOverlay(top, true);
  };

  /* Remove every overlay from the DOM without telling the core. Used when
   * the core already closed overlay mode (`overlay-closed`), or when one UI
   * view replaces another while overlay mode stays on. */
  K.clearOverlaysLocal = function () {
    var old = K.overlayStack.slice();
    K.overlayStack.length = 0;
    old.forEach(function (entry) {
      if (entry.layer && entry.layer.parentNode) entry.layer.parentNode.removeChild(entry.layer);
      if (entry.onClose) {
        try { entry.onClose(false); } catch (err) { console.error('overlay close', err); }
      }
    });
    if (K.overlayStack.length === 0) {
      document.body.classList.remove('overlay-open');
      cancelResizeWait();
    }
  };

  K.replaceOverlays = function (build) {
    K.clearOverlaysLocal();
    build();
  };

  K.positionFloating = function (el, x, y, opts) {
    opts = opts || {};
    var vw = window.innerWidth, vh = window.innerHeight;
    var r = el.getBoundingClientRect();
    var w = r.width, h = r.height;
    var margin = 8;
    var px = x, py = y;
    if (opts.anchor) {
      var a = opts.anchor.getBoundingClientRect();
      if (opts.below !== false) {
        py = a.bottom + 6;
        if (py + h > vh - margin) py = Math.max(margin, a.top - h - 6);
      } else {
        py = a.top - h - 6;
        if (py < margin) py = Math.min(vh - h - margin, a.bottom + 6);
      }
      if (opts.alignRight) px = a.right - w; else px = a.left;
      if (opts.align === 'center') px = a.left + (a.width - w) / 2;
    }
    px = Math.max(margin, Math.min(px, vw - w - margin));
    py = Math.max(margin, Math.min(py, vh - h - margin));
    el.style.left = Math.round(px) + 'px';
    el.style.top = Math.round(py) + 'px';
  };

  // ==================================================================
  // State
  // ==================================================================
  function activeTab(s) {
    s = s || K.state;
    if (!s || !Array.isArray(s.tabs)) return null;
    for (var i = 0; i < s.tabs.length; i++) if (s.tabs[i].id === s.activeId) return s.tabs[i];
    return s.tabs[0] || null;
  }
  K.activeTab = activeTab;

  K.applyState = function (s) {
    if (!s) return;
    var prev = K.state;
    var prevActive = prev && prev.activeId;
    K.state = s;
    var root = document.documentElement;
    root.setAttribute('data-theme', s.theme === 'dark' ? 'dark' : 'light');
    root.setAttribute('data-accent', s.settings.accent || 'kiwi');
    root.setAttribute('data-density', s.settings.density || 'comfortable');
    document.body.classList.toggle('maximized', !!(s.window && s.window.maximized));
    document.body.classList.toggle('fullscreen', !!(s.window && s.window.fullscreen));
    document.body.classList.remove('boot');
    if (prevActive && prevActive !== s.activeId) {
      findRequested = false;
      closedLocally = false;
    }
    var actTab = activeTab(s);
    // The core confirmed the find session: from now on its state drives the bar.
    if (actTab && actTab.find && actTab.find.open) findRequested = false;
    updateChrome(s);
    detectDownloadEvents(prev, s);
    for (var i = 0; i < K.stateListeners.length; i++) {
      try { K.stateListeners[i](s, prev); } catch (err) { console.error('state listener', err); }
    }
  };

  function detectDownloadEvents(prev, s) {
    if (!prev || !Array.isArray(s.downloads)) return;
    var old = {};
    (prev.downloads || []).forEach(function (d) { old[d.id] = d; });
    var seenPrev = {};
    (prev.downloads || []).forEach(function (d) { seenPrev[d.id] = 1; });
    // Note: the snapshot is newest-first, so new downloads show up as ids that
    // were not present in the previous snapshot.
    s.downloads.forEach(function (d) {
      var o = old[d.id];
      if (!o && !prev._firstDownloads) {
        K.toast('Download started: ' + d.filename, 'info');
      } else if (o && o.state !== d.state) {
        if (d.state === 'completed') {
          if (d.danger) { /* core already warns about executable types */ }
          else K.toast('Download complete: ' + d.filename, 'success');
        } else if (d.state === 'interrupted') {
          K.toast('Download interrupted: ' + d.filename, 'warn');
        }
      }
    });
  }

  // ==================================================================
  // Chrome strip: tabs, toolbar, bookmarks bar, find bar
  // ==================================================================
  var seenTabs = null;
  var tabsSig = '';
  var drag = null;
  var pendingTabsState = null;
  var suppressTabClick = false;

  function tabIconHtml(t) {
    if (t.hasError) return K.svg('warning', 15);
    if (t.loading) return '<span class="spinner"></span>';
    if (t.favicon) return '<img src="' + K.esc(t.favicon) + '" alt="" draggable="false">';
    if (t.isPrivate) return K.svg('incognito', 16);
    if (t.internal) return K.svg('leaf', 16);
    return K.svg('globe', 15);
  }

  function renderTabs(s) {
    if (drag) { pendingTabsState = s; return; }
    var sig = s.tabs.map(function (t) {
      return [t.id, t.title, t.displayUrl, t.favicon || '', t.loading ? 1 : 0, t.hasError ? 1 : 0,
        t.isPrivate ? 1 : 0, t.asleep ? 1 : 0, t.audible ? 1 : 0, t.muted ? 1 : 0,
        t.crashed ? 1 : 0, t.internal ? 1 : 0, t.id === s.activeId ? 1 : 0].join('\u0001');
    }).join('\u0002');
    if (sig === tabsSig) return;
    tabsSig = sig;
    var wrap = $('tabs');
    var scroll = wrap.scrollLeft;
    var activeId = s.activeId;
    var activeEl = null;
    var parts = [];
    var nextSeen = {};
    s.tabs.forEach(function (t) {
      var isNew = seenTabs !== null && !seenTabs[t.id];
      nextSeen[t.id] = 1;
      var cls = 'tab' + (t.id === activeId ? ' active' : '') + (t.isPrivate ? ' private' : '') +
        (t.asleep ? ' asleep' : '') + (t.crashed ? ' crashed' : '') + (isNew ? ' entering' : '');
      var title = t.title || t.host || (t.internal ? 'Kiwi' : 'New tab');
      var tip = title + (t.displayUrl ? '\n' + t.displayUrl : '');
      parts.push('<div class="' + cls + '" role="tab" data-id="' + K.esc(t.id) + '" aria-selected="' + (t.id === activeId ? 'true' : 'false') +
        '" title="' + K.esc(tip) + '">' +
        '<span class="tab-icon" aria-hidden="true">' + tabIconHtml(t) + '</span>' +
        '<span class="tab-title">' + K.esc(title) + '</span>' +
        ((t.audible || t.muted) ? '<button class="tab-audio" type="button" title="' + (t.muted ? 'Unmute tab' : 'Mute tab') + '" aria-label="' + (t.muted ? 'Unmute tab' : 'Mute tab') + '">' + K.svg(t.muted ? 'mute' : 'speaker', 15) + '</button>' : '') +
        '<button class="tab-close" type="button" title="Close tab (Ctrl+W)" aria-label="Close tab">' + K.svg('close', 13) + '</button>' +
        '</div>');
    });
    wrap.innerHTML = parts.join('');
    wrap.scrollLeft = scroll;
    seenTabs = nextSeen;
    activeEl = wrap.querySelector('.tab.active');
    if (activeEl && activeId && document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('tab')) {
      try { activeEl.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  function hideDropLine() {
    var l = $('tabDropLine');
    if (l) l.hidden = true;
  }

  function updateDrag(x) {
    if (!drag) return;
    var wrap = $('tabs');
    var tabs = Array.prototype.slice.call(wrap.querySelectorAll('.tab:not(.dragging)'));
    var slot = 0;
    for (var i = 0; i < tabs.length; i++) {
      var r = tabs[i].getBoundingClientRect();
      if (x > r.left + r.width / 2) slot++;
    }
    slot = Math.max(0, Math.min(slot, tabs.length));
    drag.slot = slot;
    var line = $('tabDropLine');
    var strip = $('tabStrip').getBoundingClientRect();
    if (!tabs.length || slot === drag.fromIndex) {
      line.hidden = true;
      return;
    }
    var lx;
    if (slot < tabs.length) lx = tabs[slot].getBoundingClientRect().left - 2;
    else lx = tabs[tabs.length - 1].getBoundingClientRect().right;
    line.style.left = Math.round(lx - strip.left - 1) + 'px';
    line.hidden = false;
  }

  function onTabsMouseDown(e) {
    if (e.button !== 0) return;
    var tabEl = e.target.closest ? e.target.closest('.tab') : null;
    if (!tabEl || (e.target.closest && e.target.closest('button'))) return;
    var id = tabEl.getAttribute('data-id');
    var fromIndex = -1;
    K.state.tabs.forEach(function (t, i) { if (t.id === id) fromIndex = i; });
    if (fromIndex < 0) return;
    var startX = e.clientX;
    var started = false;
    function onMove(ev) {
      if (!started) {
        if (Math.abs(ev.clientX - startX) < 6) return;
        started = true;
        drag = { id: id, fromIndex: fromIndex, slot: fromIndex, el: tabEl };
        tabEl.classList.add('dragging');
      }
      updateDrag(ev.clientX);
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      if (!started) return;
      var d = drag;
      drag = null;
      suppressTabClick = true;
      setTimeout(function () { suppressTabClick = false; }, 0);
      hideDropLine();
      if (tabEl) tabEl.classList.remove('dragging');
      if (d && d.slot !== d.fromIndex) {
        K.send({ cmd: 'tab:reorder', id: d.id, toIndex: d.slot });
      }
      if (pendingTabsState) {
        var st = pendingTabsState;
        pendingTabsState = null;
        tabsSig = '';
        renderTabs(st);
      }
    }
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
  }

  function onTabsClick(e) {
    if (suppressTabClick) return;
    var closeBtn = e.target.closest ? e.target.closest('.tab-close') : null;
    var tabEl = e.target.closest ? e.target.closest('.tab') : null;
    if (!tabEl) return;
    var id = tabEl.getAttribute('data-id');
    if (closeBtn) {
      K.send({ cmd: 'tab:close', id: id });
      return;
    }
    var audioBtn = e.target.closest ? e.target.closest('.tab-audio') : null;
    if (audioBtn) {
      K.send({ cmd: 'tab:toggle_mute', id: id });
      return;
    }
    if (K.state && id === K.state.activeId) {
      K.send({ cmd: 'window:focus_page' });
      return;
    }
    K.send({ cmd: 'tab:activate', id: id });
  }

  // ---- Toolbar ----
  function renderToolbar(s) {
    var t = activeTab(s);
    var has = !!t;
    $('backBtn').disabled = !(has && t.canGoBack);
    $('fwdBtn').disabled = !(has && t.canGoForward);
    var rb = $('reloadBtn');
    rb.classList.toggle('loading', !!(has && t.loading));
    rb.title = (has && t.loading) ? 'Stop loading' : 'Reload (Ctrl+R)';
    rb.setAttribute('aria-label', rb.title);

    var icon = $('siteIcon');
    var cls = 'site-icon';
    var html;
    if (!t) { html = K.svg('search', 16); }
    else if (t.hasError) { cls += ' danger'; html = K.svg('warning', 16); }
    else if (t.isPrivate) { cls += ' private'; html = K.svg('incognito', 16); }
    else if (t.internal) { cls += ' secure'; html = K.svg('leaf', 16); }
    else if (/^https:/i.test(t.url)) { cls += ' secure'; html = K.svg('lock', 15); }
    else if (/^http:/i.test(t.url)) { cls += ' insecure'; html = K.svg('info', 15); }
    else { html = K.svg('globe', 15); }
    if (icon.getAttribute('data-cls') !== cls) { icon.className = cls; icon.setAttribute('data-cls', cls); }
    if (icon.getAttribute('data-ico') !== html) { icon.innerHTML = html; icon.setAttribute('data-ico', html); }

    var omni = $('omnibox');
    omni.placeholder = 'Search with ' + K.providerName(s) + ' or type a web address';
    if (document.activeElement !== omni) {
      var v = t ? (t.displayUrl || '') : '';
      if (omni.value !== v) omni.value = v;
    }

    var zb = $('zoomBadge');
    var zp = t ? Math.round((t.zoom || 1) * 100) : 100;
    if (has && zp !== 100) {
      zb.hidden = false;
      zb.textContent = zp + '%';
      zb.title = 'Reset zoom to 100% (Ctrl+0)';
    } else {
      zb.hidden = true;
    }

    var star = $('starBtn');
    var url = t ? t.url : '';
    var canStar = !!url && /^https?:/i.test(url);
    star.disabled = !canStar;
    var marked = false;
    if (canStar) {
      for (var i = 0; i < (s.bookmarks || []).length; i++) {
        if (s.bookmarks[i].url === url) { marked = true; break; }
      }
    }
    star.classList.toggle('on', marked);
    star.title = marked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)';
    star.setAttribute('aria-label', star.title);

    // Downloads activity badge
    var activeDl = 0;
    (s.downloads || []).forEach(function (d) { if (d.active) activeDl++; });
    var badge = $('dlBadge');
    badge.hidden = activeDl === 0;
    badge.textContent = activeDl > 9 ? '9+' : String(activeDl);
    $('downloadsBtn').classList.toggle('active-dl', activeDl > 0);
  }

  // ---- Bookmarks bar ----
  var bmBarSig = '';
  function renderBookmarksBar(s) {
    var bar = $('bookmarksBar');
    var show = !!(s.settings && s.settings.show_bookmarks_bar);
    var sig = show + '|' + (s.bookmarks || []).map(function (b) { return b.id + '\u0001' + b.title + '\u0001' + b.url; }).join('\u0002');
    if (sig === bmBarSig) return;
    bmBarSig = sig;
    bar.hidden = !show;
    if (!show) { bar.innerHTML = ''; return; }
    var items = s.bookmarks || [];
    if (!items.length) {
      bar.innerHTML = '<span class="bm-empty">' + K.svg('bookmark', 14) + ' No bookmarks yet - star a page or press Ctrl+D to keep it here.' +
        '<button class="bm-add" type="button" data-bm-open-panel="1">Open bookmark manager</button></span>';
      return;
    }
    var html = items.map(function (b) {
      var letter = K.letterFor(b.title || b.url);
      return '<button class="bm-item" type="button" data-url="' + K.esc(b.url) + '" title="' + K.esc((b.title || b.url) + '\n' + b.url) + '">' +
        '<span class="bm-badge" aria-hidden="true">' + K.esc(letter) + '</span>' +
        '<span class="bm-title">' + K.esc(b.title || b.url) + '</span></button>';
    }).join('');
    html += '<span class="bm-spacer"></span><button class="bm-manage" type="button" data-bm-manage="1" title="Manage bookmarks">Manage</button>';
    bar.innerHTML = html;
  }

  // ---- Find bar ----
  var findRequested = false;
  var closedLocally = false;
  var findPending = false;
  var findTimer = 0;

  function findVisible() {
    var t = activeTab();
    if (!t) return false;
    if (findRequested) return true;
    return !!(t.find && t.find.open && !closedLocally);
  }

  function renderFindBar(s) {
    s = s || K.state;
    var bar = $('findBar');
    var visible = findVisible();
    if (bar.hidden === visible) bar.hidden = !visible;
    if (!visible) { clearTimeout(findTimer); findPending = false; return; }
    var t = activeTab(s);
    var f = (t && t.find) || { query: '', caseSensitive: false, matches: 0, active: 0, unsupported: false };
    var input = $('findInput');
    if (document.activeElement !== input && input.value !== (f.query || '')) input.value = f.query || '';
    var caseBtn = $('findCase');
    var cs = !!f.caseSensitive;
    if (caseBtn.classList.contains('active') !== cs) {
      caseBtn.classList.toggle('active', cs);
      caseBtn.setAttribute('aria-pressed', cs ? 'true' : 'false');
    }
    var count = $('findCount');
    var text = '';
    var none = false;
    if (f.unsupported) { text = 'Not supported here'; none = true; }
    else if (!f.query) { text = ''; }
    else if (!f.matches) { text = 'No matches'; none = true; }
    else {
      var act = Math.min(Math.max(f.active || 0, 0), f.matches - 1);
      text = (act + 1) + ' of ' + f.matches;
    }
    if (count.textContent !== text) count.textContent = text;
    count.classList.toggle('none', none);
    var canNav = !f.unsupported && !!f.query && f.matches > 0;
    $('findPrev').disabled = !canNav;
    $('findNext').disabled = !canNav;
  }

  function sendFindStart(immediate) {
    clearTimeout(findTimer);
    findPending = false;
    var fire = function () {
      findPending = false;
      K.send({ cmd: 'find:start', query: $('findInput').value, caseSensitive: $('findCase').classList.contains('active') });
    };
    if (immediate) fire();
    else {
      findPending = true;
      findTimer = setTimeout(fire, 120);
    }
  }

  K.openFind = function () {
    var t = activeTab();
    if (!t) return;
    var tst = $('toast');
    if (tst) tst.hidden = true;
    closedLocally = false;
    findRequested = true;
    var f = t.find || {};
    $('findInput').value = f.query || '';
    $('findCase').classList.toggle('active', !!f.caseSensitive);
    $('findCase').setAttribute('aria-pressed', f.caseSensitive ? 'true' : 'false');
    renderFindBar(K.state);
    try { $('findInput').focus(); $('findInput').select(); } catch (_) {}
    sendFindStart(true);
  };

  K.closeFind = function () {
    if (!findVisible() && !findRequested) return;
    closedLocally = true;
    findRequested = false;
    clearTimeout(findTimer);
    findPending = false;
    renderFindBar(K.state);
    K.send({ cmd: 'find:close' });
  };

  K.isFindBarOpen = findVisible;

  function wireFindBar() {
    var input = $('findInput');
    input.addEventListener('input', function () { sendFindStart(false); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var q = input.value;
        if (!q) return;
        if (findPending) { sendFindStart(true); return; }
        K.send({ cmd: e.shiftKey ? 'find:previous' : 'find:next' });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        K.closeFind();
      }
    });
    // Keep keyboard focus in the find field when using the bar's buttons, so
    // Enter / Shift+Enter continue to mean next / previous match.
    ['findPrev', 'findNext', 'findCase'].forEach(function (id) {
      $(id).addEventListener('mousedown', function (e) { e.preventDefault(); });
    });
    $('findCase').addEventListener('click', function () {
      var on = !this.classList.contains('active');
      this.classList.toggle('active', on);
      this.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (input.value) sendFindStart(true);
    });
    $('findPrev').addEventListener('click', function () { K.send({ cmd: 'find:previous' }); });
    $('findNext').addEventListener('click', function () { K.send({ cmd: 'find:next' }); });
    $('findClose').addEventListener('click', function () { K.closeFind(); });
  }

  function updateChrome(s) {
    renderTabs(s);
    renderToolbar(s);
    renderBookmarksBar(s);
    renderFindBar(s);
  }
  K.updateChrome = updateChrome;

  // ==================================================================
  // Events from Rust
  // ==================================================================
  var EVENT_METHODS = {
    'toast': function (d) { K.toast(d.message || '', d.kind || 'info'); },
    'focus-omnibox': function () { if (K.focusOmnibox) K.focusOmnibox(); },
    'open-find': function () { K.openFind(); },
    'open-panel': function (d) { if (K.openPanel) K.openPanel(d.panel || 'bookmarks'); },
    'open-settings': function (d) { if (K.openSettings) K.openSettings(d.section || 'general'); },
    'contextmenu': function (d) { if (K.openPageMenu) K.openPageMenu(d); },
    'overlay-closed': function () {
      K.clearOverlaysLocal();
      K.overlayMode = false;
    },
    'window-blur': function () { document.body.classList.add('window-inactive'); },
    'window-focus': function () { document.body.classList.remove('window-inactive'); }
  };

  K.dispatchEvent = function (name, data) {
    if (EVENT_METHODS[name]) EVENT_METHODS[name](data || {});
    var extra = K.eventHandlers[name];
    if (extra) extra.forEach(function (fn) { try { fn(data || {}); } catch (err) { console.error('event handler', err); } });
  };

  K.recv = function (payload) {
    if (!payload || !payload.type) return;
    if (payload.type === 'state') K.applyState(payload.state);
    else if (payload.type === 'reply') onReply(payload);
    else if (payload.type === 'event') K.dispatchEvent(payload.name, payload.data);
  };
  window.__kiwi = { recv: K.recv };

  // ==================================================================
  // Keyboard
  // ==================================================================
  var CTRL_KEYS = { t: 1, w: 1, l: 1, d: 1, b: 1, h: 1, j: 1, o: 1, r: 1, f: 1, p: 1, n: 1, ',': 1, '=': 1, '+': 1, '-': 1, '0': 1, tab: 1, '1': 1, '2': 1, '3': 1, '4': 1, '5': 1, '6': 1, '7': 1, '8': 1, '9': 1, 'delete': 1 };
  var SHIFT_KEYS = { t: 1, r: 1, o: 1, n: 1, tab: 1, delete: 1 };
  var ALT_KEYS = { arrowleft: 1, arrowright: 1, home: 1, d: 1 };
  var FN_KEYS = { f3: 1, f5: 1, f11: 1, f12: 1 };

  function focusablesIn(root) {
    var sel = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
    var list = Array.prototype.slice.call(root.querySelectorAll(sel));
    return list.filter(function (el) {
      if (el.offsetParent === null && el !== document.activeElement) return false;
      if (el.disabled) return false;
      return true;
    });
  }

  function trapTab(e) {
    var top = K.topOverlay();
    if (!top) return;
    if (top.menu) { e.preventDefault(); return; }
    var list = focusablesIn(top.layer);
    if (!list.length) {
      e.preventDefault();
      focusEntry(top);
      return;
    }
    var first = list[0], last = list[list.length - 1];
    var a = document.activeElement;
    if (!top.layer.contains(a)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && (a === first || a === top.layer)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && a === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function moveMenuFocus(dir) {
    var top = K.topOverlay();
    if (!top || !top.menu) return false;
    var items = Array.prototype.slice.call(top.layer.querySelectorAll('.menu-item:not(:disabled)'));
    if (!items.length) return false;
    var idx = items.indexOf(document.activeElement);
    var next = idx < 0 ? (dir > 0 ? 0 : items.length - 1) : (idx + dir + items.length) % items.length;
    try { items[next].focus(); } catch (_) {}
    return true;
  }

  function onKeyDown(e) {
    if (e.isComposing) return;
    var key = (e.key || '').toLowerCase();
    var ctrl = e.ctrlKey || e.metaKey;
    var alt = e.altKey;
    var shift = e.shiftKey;
    var target = e.target;
    var inField = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || (target.isContentEditable && target.isContentEditable));

    // Overlay-local keys first.
    if (K.overlayStack.length) {
      if (key === 'escape' && !ctrl && !alt) {
        e.preventDefault();
        e.stopPropagation();
        var top = K.topOverlay();
        if (top && top.onEscape) top.onEscape();
        else K.closeTopOverlay();
        return;
      }
      if (top_menu_arrow(e, key, ctrl, alt)) return;
      if (key === 'tab' && !ctrl && !alt) { trapTab(e); return; }
    }

    // Escape outside overlays: close find, revert omnibox.
    if (key === 'escape' && !ctrl && !alt && !shift) {
      if (findVisible()) {
        e.preventDefault();
        e.stopPropagation();
        K.closeFind();
        return;
      }
      if (target === $('omnibox')) {
        e.preventDefault();
        e.stopPropagation();
        if (K.resetOmnibox) K.resetOmnibox(true);
        return;
      }
      return;
    }

    // Browser shortcuts.
    var handled = false;
    if (ctrl && !alt) {
      if (CTRL_KEYS[key] && (!shift || SHIFT_KEYS[key])) handled = true;
    } else if (alt && !ctrl) {
      if (ALT_KEYS[key]) handled = true;
    } else if (!ctrl && !alt && !shift) {
      if (FN_KEYS[key]) handled = true;
    }
    if (!handled) return;
    // Let editing shortcuts such as Ctrl+A / Ctrl+C work natively in fields.
    e.preventDefault();
    e.stopPropagation();
    if (K.overlayStack.length && ['h', 'j', 'o', ','].indexOf(key) < 0) {
      // Shortcuts like Ctrl+T / Ctrl+W / Ctrl+L etc. are fine while overlays
      // are open; the core closes the overlay when appropriate.
    }
    K.send({ cmd: 'shortcut', key: key, ctrl: ctrl, alt: alt, shift: shift });
  }

  function top_menu_arrow(e, key, ctrl, alt) {
    if (ctrl || alt) return false;
    if (key !== 'arrowdown' && key !== 'arrowup') return false;
    var top = K.topOverlay();
    if (!top || !top.menu) return false;
    if (moveMenuFocus(key === 'arrowdown' ? 1 : -1)) {
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    return false;
  }

  // ==================================================================
  // Wiring
  // ==================================================================
  function wireChrome() {
    var tabsEl = $('tabs');
    tabsEl.addEventListener('mousedown', onTabsMouseDown);
    tabsEl.addEventListener('click', onTabsClick);
    tabsEl.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return;
      var tabEl = e.target.closest ? e.target.closest('.tab') : null;
      if (!tabEl) return;
      e.preventDefault();
      K.send({ cmd: 'tab:close', id: tabEl.getAttribute('data-id') });
    });
    tabsEl.addEventListener('contextmenu', function (e) {
      var tabEl = e.target.closest ? e.target.closest('.tab') : null;
      if (!tabEl) return;
      e.preventDefault();
      if (K.openTabMenu) K.openTabMenu(tabEl.getAttribute('data-id'), e.clientX, e.clientY);
    });
    tabsEl.addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        tabsEl.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    tabsEl.addEventListener('dblclick', function (e) {
      if (e.target.closest && e.target.closest('.tab')) return;
      K.send({ cmd: 'window:toggle_maximize' });
    });
    $('tabStrip').addEventListener('dblclick', function (e) {
      if (e.target.closest && (e.target.closest('.tab') || e.target.closest('button') || e.target.closest('.win-controls'))) return;
      K.send({ cmd: 'window:toggle_maximize' });
    });
    $('tabStrip').addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest && (e.target.closest('.tab') || e.target.closest('button') || e.target.closest('.win-controls') || e.target.closest('.tab-drop-line'))) return;
      // Blank tab-strip area drags the window.
      if (e.clientY > 10) K.send({ cmd: 'window:drag' });
    });
    $('dragSpace').addEventListener('mousedown', function (e) {
      if (e.button === 0) K.send({ cmd: 'window:drag' });
    });
    $('dragSpace').addEventListener('dblclick', function () {
      K.send({ cmd: 'window:toggle_maximize' });
    });

    document.querySelectorAll('.rh').forEach(function (h) {
      h.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        K.send({ cmd: 'window:resize', dir: h.getAttribute('data-dir') });
      });
    });

    $('brandBtn').addEventListener('click', function () {
      if (K.toggleAppMenu) K.toggleAppMenu(this);
    });
    $('menuBtn').addEventListener('click', function () {
      if (K.toggleAppMenu) K.toggleAppMenu(this);
    });
    $('newTabBtn').addEventListener('click', function () {
      K.send({ cmd: 'tab:new', focusOmnibox: true });
    });
    $('winMin').addEventListener('click', function () { K.send({ cmd: 'window:minimize' }); });
    $('winMax').addEventListener('click', function () { K.send({ cmd: 'window:toggle_maximize' }); });
    $('winClose').addEventListener('click', function () { K.send({ cmd: 'window:close' }); });

    $('backBtn').addEventListener('click', function () { K.send({ cmd: 'nav:back' }); });
    $('fwdBtn').addEventListener('click', function () { K.send({ cmd: 'nav:forward' }); });
    $('reloadBtn').addEventListener('click', function () {
      var t = activeTab();
      if (t && t.loading) K.send({ cmd: 'nav:stop' });
      else K.send({ cmd: 'nav:reload' });
    });
    $('reloadBtn').addEventListener('contextmenu', function (e) {
      e.preventDefault();
      K.send({ cmd: 'nav:hard_reload' });
    });
    $('homeBtn').addEventListener('click', function () { K.send({ cmd: 'nav:home' }); });
    $('zoomBadge').addEventListener('click', function () { K.send({ cmd: 'nav:zoom', delta: 0 }); });
    $('siteIcon').addEventListener('click', function () {
      if (K.openSiteInfo) K.openSiteInfo(this);
    });
    $('downloadsBtn').addEventListener('click', function () {
      if (K.openPanel) K.openPanel('downloads');
    });
    $('bookmarksBtn').addEventListener('click', function () {
      if (K.openPanel) K.openPanel('bookmarks');
    });

    // Bookmarks bar (delegated)
    var bar = $('bookmarksBar');
    bar.addEventListener('click', function (e) {
      var openPanelBtn = e.target.closest ? e.target.closest('[data-bm-open-panel]') : null;
      if (openPanelBtn) { if (K.openPanel) K.openPanel('bookmarks'); return; }
      if (e.target.closest && e.target.closest('[data-bm-manage]')) { if (K.openPanel) K.openPanel('bookmarks'); return; }
      var item = e.target.closest ? e.target.closest('.bm-item') : null;
      if (item) K.send({ cmd: 'nav:open_url', url: item.getAttribute('data-url') });
    });
    bar.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return;
      var item = e.target.closest ? e.target.closest('.bm-item') : null;
      if (!item) return;
      e.preventDefault();
      K.send({ cmd: 'nav:open_url', url: item.getAttribute('data-url'), newTab: true, background: true });
    });
    bar.addEventListener('contextmenu', function (e) {
      var item = e.target.closest ? e.target.closest('.bm-item') : null;
      if (!item) return;
      e.preventDefault();
      if (K.openBookmarkMenu) K.openBookmarkMenu(item.getAttribute('data-url'), e.clientX, e.clientY);
    });

    // Toasts are status messages: never intercept clicks meant for the chrome.
    wireFindBar();

    window.addEventListener('keydown', onKeyDown, true);
    // Note: focus/blur between the chrome and page webviews must not change
    // the inactive-window look; only the core's window-blur/window-focus
    // events do that.
  }

  // ==================================================================
  // Boot
  // ==================================================================
  var lastSentHeight = -1;
  function initResize() {
    var chromeEl = $('chrome');
    function report() {
      var h = chromeEl.getBoundingClientRect().height;
      document.documentElement.style.setProperty('--strip-h', h + 'px');
      var rounded = Math.round(h * 100) / 100;
      if (Math.abs(rounded - lastSentHeight) > 0.4) {
        lastSentHeight = rounded;
        K.send({ cmd: 'chrome:set_height', height: rounded });
      }
    }
    if (window.ResizeObserver) {
      new ResizeObserver(report).observe(chromeEl);
    } else {
      setInterval(report, 400);
    }
    report();
  }

  function boot() {
    wireChrome();
    initResize();
    document.body.classList.remove('boot');
    if (K.onReady) K.onReady();
    K.send({ cmd: 'chrome:ready' });
  }

  K.ready = boot;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
