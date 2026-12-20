/* Kiwi page bridge.
 * Injected into every page webview before page scripts run. It forwards a
 * small, fixed set of browser gestures (shortcuts, context menu, edge resize)
 * to the trusted Rust core. It never exposes privileged browser commands.
 */
(function () {
  'use strict';
  if (window.top !== window) return;
  if (window.__kiwiBridge) return;
  window.__kiwiBridge = true;

  var IS_INTERNAL = location.protocol === 'http:' && location.hostname === 'kiwi.ui';
  var IS_INTERNAL_ALT = location.protocol === 'kiwi:' && location.hostname === 'ui';
  var INTERNAL = IS_INTERNAL || IS_INTERNAL_ALT;

  function send(msg) {
    try {
      if (window.ipc && window.ipc.postMessage) {
        window.ipc.postMessage(JSON.stringify(msg));
      }
    } catch (_) { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // Keyboard shortcuts
  // ------------------------------------------------------------------
  var CTRL_KEYS = {
    t: 1, w: 1, l: 1, d: 1, b: 1, h: 1, j: 1, o: 1, r: 1, f: 1, p: 1, n: 1,
    ',': 1, '=': 1, '+': 1, '-': 1, '0': 1, tab: 1, '1': 1, '2': 1, '3': 1,
    '4': 1, '5': 1, '6': 1, '7': 1, '8': 1, '9': 1, delete: 1
  };
  var SHIFT_KEYS = { t: 1, r: 1, o: 1, n: 1, tab: 1, delete: 1 };
  var ALT_KEYS = { arrowleft: 1, arrowright: 1, home: 1, d: 1 };
  var FN_KEYS = { f3: 1, f5: 1, f11: 1, f12: 1 };

  window.addEventListener('keydown', function (e) {
    var key = (e.key || '').toLowerCase();
    var ctrl = e.ctrlKey || e.metaKey;
    var alt = e.altKey;
    var shift = e.shiftKey;
    // Escape is forwarded without being consumed so the core can close an
    // active find session while the page still handles Escape normally.
    if (key === 'escape' && !ctrl && !alt && !shift) {
      send({ cmd: 'page-shortcut', key: 'escape', ctrl: false, alt: false, shift: false });
      return;
    }
    var handled = false;
    if (ctrl && !alt) {
      if (CTRL_KEYS[key] && (!shift || SHIFT_KEYS[key])) handled = true;
      // Ctrl+Shift+T / R / O / N / Tab / Delete already in SHIFT_KEYS.
    } else if (alt && !ctrl) {
      if (ALT_KEYS[key]) handled = true;
    } else if (!ctrl && !alt && !shift) {
      if (FN_KEYS[key]) handled = true;
    }
    if (!handled) return;
    e.preventDefault();
    e.stopPropagation();
    send({ cmd: 'page-shortcut', key: key, ctrl: ctrl, alt: alt, shift: shift });
  }, true);

  // ------------------------------------------------------------------
  // Context menu (web pages only; internal pages are handled by chrome)
  // ------------------------------------------------------------------
  if (!INTERNAL) {
    window.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      var t = e.target;
      if (t && t.nodeType === 3) t = t.parentElement;
      var link = t && t.closest ? t.closest('a[href]') : null;
      var img = t && t.closest ? t.closest('img[src]') : null;
      var editable = false;
      if (t && t.closest) {
        editable = !!t.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
      }
      var selection = '';
      try { selection = String(window.getSelection ? window.getSelection() : ''); } catch (_) {}
      if (selection.length > 4000) selection = selection.slice(0, 4000);
      send({
        cmd: 'page-context',
        x: Math.round(e.clientX),
        y: Math.round(e.clientY),
        linkUrl: link ? link.href : '',
        linkText: link ? (link.innerText || '').trim().slice(0, 200) : '',
        imageUrl: img ? img.currentSrc || img.src : '',
        selectionText: selection,
        editable: editable,
        pageUrl: location.href
      });
    }, false);
  }

  // ------------------------------------------------------------------
  // Window-edge resize from page regions (left/right/bottom edges)
  // ------------------------------------------------------------------
  var resizeDir = '';
  function detectDir(e) {
    var w = window.innerWidth, h = window.innerHeight;
    var m = 5;
    var left = e.clientX <= m, right = e.clientX >= w - m;
    var bottom = e.clientY >= h - m;
    if (!left && !right && !bottom) return '';
    if (left && bottom) return 'SouthWest';
    if (right && bottom) return 'SouthEast';
    if (left) return 'West';
    if (right) return 'East';
    return 'South';
  }
  var cursorMap = {
    West: 'ew-resize', East: 'ew-resize', South: 'ns-resize',
    SouthWest: 'nesw-resize', SouthEast: 'nwse-resize'
  };
  var htmlEl = document.documentElement;
  var lastCursor = '';
  window.addEventListener('mousemove', function (e) {
    if (INTERNAL || e.buttons) return;
    var d = detectDir(e);
    if (d !== resizeDir) {
      resizeDir = d;
      var c = d ? cursorMap[d] : '';
      if (c !== lastCursor) {
        lastCursor = c;
        htmlEl.style.cursor = c;
      }
    }
  }, true);
  window.addEventListener('mouseout', function (e) {
    if (!e.relatedTarget) {
      resizeDir = '';
      if (lastCursor) { lastCursor = ''; htmlEl.style.cursor = ''; }
    }
  }, true);
  window.addEventListener('mousedown', function (e) {
    if (INTERNAL || e.button !== 0) return;
    var d = detectDir(e);
    if (d) {
      e.preventDefault();
      e.stopPropagation();
      resizeDir = '';
      if (lastCursor) { lastCursor = ''; htmlEl.style.cursor = ''; }
      send({ cmd: 'page-resize', dir: d });
    }
  }, true);

  // ------------------------------------------------------------------
  // Editing helpers invoked from the trusted chrome via evaluate_script
  // ------------------------------------------------------------------
  function activeEditable() {
    var el = document.activeElement;
    if (!el) return null;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      var type = (el.getAttribute('type') || '').toLowerCase();
      if (el.tagName === 'INPUT' && ['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'image', 'range', 'color'].indexOf(type) >= 0) return null;
      return el;
    }
    if (el.isContentEditable) return el;
    return null;
  }
  window.__kiwiPage = {
    insertText: function (text) {
      text = String(text == null ? '' : text);
      var el = activeEditable();
      if (!el) return;
      try { el.focus(); } catch (_) {}
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        var start = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
        var end = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.value.length;
        var ok = false;
        try {
          el.setRangeText(text, start, end, 'end');
          ok = true;
        } catch (_) {}
        if (!ok) {
          el.value = el.value.slice(0, start) + text + el.value.slice(end);
          el.selectionStart = el.selectionEnd = start + text.length;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      try { document.execCommand('insertText', false, text); } catch (_) {}
    },
    selectAll: function () {
      var el = activeEditable();
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
        try { el.focus(); el.select(); return; } catch (_) {}
      }
      try {
        var range = document.createRange();
        range.selectNodeContents(document.body);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (_) {}
    },
    deleteSelection: function () {
      try { document.execCommand('delete'); } catch (_) {}
    },
    cutSelection: function () {
      var sel = '';
      try { sel = String(window.getSelection ? window.getSelection() : ''); } catch (_) {}
      var el = activeEditable();
      if ((!sel || !sel.length) && el && typeof el.selectionStart === 'number' && el.selectionEnd > el.selectionStart) {
        sel = el.value.slice(el.selectionStart, el.selectionEnd);
      }
      if (!sel) return;
      var done = function () {
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
          var s = el.selectionStart, e = el.selectionEnd;
          if (typeof s === 'number' && e > s) {
            try { el.setRangeText('', s, e, 'end'); } catch (_) { el.value = el.value.slice(0, s) + el.value.slice(e); }
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        } else {
          window.__kiwiPage.deleteSelection();
        }
      };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(sel).then(done, done);
        } else { done(); }
      } catch (_) { done(); }
    }
  };
})();
