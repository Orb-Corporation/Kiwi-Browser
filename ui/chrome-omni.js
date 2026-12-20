/* Kiwi omnibox: focus handling, local suggestions (address / search /
 * bookmarks / history) and the dropdown overlay. Suggestions are computed
 * locally - nothing is sent to a search engine until you press Enter.
 */
(function () {
  'use strict';
  var K = window.__K;
  if (!K) return;

  var omni = K.$('omnibox');
  var wrap = K.$('omniboxWrap');
  var overlayEntry = null;
  var entries = [];
  var selIndex = 0;
  var selTouched = false;
  var dirty = false;
  var historyCache = [];
  var historyLoadedAt = 0;
  var historyLoading = false;
  var blurTimer = 0;
  // After the dropdown closes (navigation, Escape, core overlay close), ignore
  // stray focus events caused by WebView2 focus hand-off between webviews.
  var suppressFocusOpen = 0;

  // ==================================================================
  // Value helpers
  // ==================================================================
  function currentTab() { return K.activeTab(); }

  function syncValue(force) {
    if (!force && document.activeElement === omni) return;
    var t = currentTab();
    var v = t ? (t.displayUrl || '') : '';
    if (omni.value !== v) omni.value = v;
  }

  function hasOverlay() { return !!overlayEntry; }

  // ==================================================================
  // Classification & suggestions
  // ==================================================================
  function looksLikeUrl(text) {
    if (!text || /\s/.test(text)) return false;
    if (/^https?:\/\//i.test(text)) {
      try { new URL(text); return true; } catch (_) { return false; }
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return false; // other schemes → search
    if (/^\[[0-9a-f:.]+\]/i.test(text)) return true;      // IPv6
    var host = text.split(/[\/?#]/)[0].replace(/:\d+$/, '');
    if (!host) return false;
    if (/^localhost$/i.test(host)) return true;
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) return true;
    return /^[^.]+(\.[^.]+)+$/.test(host) && !host.startsWith('.') && !host.endsWith('.') && !/\.\./.test(host);
  }

  function directUrl(text) {
    return /^https?:\/\//i.test(text) ? text : 'https://' + text;
  }

  function score(text, url, q) {
    if (!q) return 1;
    var t = String(text || '').toLowerCase();
    var u = String(url || '').toLowerCase();
    if (t.indexOf(q) === 0) return 5;
    if (t.indexOf(q) > 0) return 4;
    if (t.indexOf(q) >= 0) return 3;
    if (u.indexOf(q) >= 0) return 2;
    return 0;
  }

  function buildEntries() {
    var s = K.state;
    if (!s) return [];
    var raw = omni.value.trim();
    var active = dirty || selTouched;
    var q = active ? raw : '';
    var ql = q.toLowerCase();
    var out = [];
    var seen = {};
    var provider = K.providerName(s);

    if (active && q) {
      if (looksLikeUrl(q)) {
        var u = directUrl(q);
        out.push({ kind: 'url', title: q, sub: 'Open address', url: u, tag: 'Open' });
        seen[u.replace(/\/$/, '')] = 1;
      }
      out.push({ kind: 'search', title: q, sub: 'Search with ' + provider, query: q, tag: 'Search' });
    }

    var bmHits = (s.bookmarks || []).map(function (b) {
      return { b: b, sc: score(b.title, b.url, ql) };
    }).filter(function (x) { return x.sc > 0; }).sort(function (a, b) { return b.sc - a.sc; });

    var histHits = historyCache.map(function (h) {
      return { h: h, sc: score(h.title, h.url, ql) };
    }).filter(function (x) { return x.sc > 0; }).sort(function (a, b) {
      return b.sc - a.sc || (b.h.visited_at || 0) - (a.h.visited_at || 0);
    });

    function pushBookmark(b) {
      var key = String(b.url || '').replace(/\/$/, '');
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ kind: 'bookmark', title: b.title || b.url, sub: b.url, url: b.url, tag: 'Bookmark' });
    }
    function pushHistory(h) {
      var key = String(h.url || '').replace(/\/$/, '');
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ kind: 'history', title: h.title || h.url, sub: h.url, url: h.url, tag: 'History' });
    }

    if (ql) {
      bmHits.slice(0, 3).forEach(function (x) { pushBookmark(x.b); });
      histHits.slice(0, 6).forEach(function (x) { pushHistory(x.h); });
    } else {
      // Empty / untyped search field: show recent history, then bookmarks.
      histHits.slice(0, 6).forEach(function (x) { pushHistory(x.h); });
      bmHits.slice(0, 4).forEach(function (x) { pushBookmark(x.b); });
    }
    return out.slice(0, 11);
  }

  // ==================================================================
  // Dropdown overlay
  // ==================================================================
  function positionDrop() {
    if (!overlayEntry) return;
    var drop = overlayEntry.layer.querySelector('.omni-drop');
    if (!drop) return;
    var r = wrap.getBoundingClientRect();
    var vw = window.innerWidth;
    var width = Math.max(300, Math.min(r.width, vw - 16));
    var left = Math.max(8, Math.min(r.left, vw - width - 8));
    drop.style.left = Math.round(left) + 'px';
    drop.style.top = Math.round(r.bottom + 6) + 'px';
    drop.style.width = Math.round(width) + 'px';
  }

  function openDropdown() {
    if (overlayEntry) { positionDrop(); return; }
    overlayEntry = K.pushOverlay({
      id: 'omnibox',
      className: 'ov-omni',
      html: '<div class="ov-scrim"></div><div class="omni-drop" role="listbox" aria-label="Address suggestions"></div>',
      closeOnScrim: true,
      onEscape: function () { resetOmnibox(true); },
      onClose: function () {
        suppressFocusOpen = performance.now() + 500;
        overlayEntry = null;
        dirty = false;
        selTouched = false;
        entries = [];
      },
      onMount: function (layer, entry) {
        var drop = layer.querySelector('.omni-drop');
        drop.addEventListener('mousedown', function (e) {
          // Keep focus in the omnibox so clicks on suggestions don't blur it.
          if (e.target.closest && e.target.closest('.omni-row')) e.preventDefault();
        });
        drop.addEventListener('click', function (e) {
          var row = e.target.closest ? e.target.closest('.omni-row') : null;
          if (!row) return;
          var idx = Number(row.getAttribute('data-idx'));
          if (!entries[idx]) return;
          selIndex = idx;
          activateRow(entries[idx], e.altKey);
        });
        drop.addEventListener('mousemove', function (e) {
          var row = e.target.closest ? e.target.closest('.omni-row') : null;
          if (!row) return;
          var idx = Number(row.getAttribute('data-idx'));
          if (idx !== selIndex) {
            selIndex = idx;
            selTouched = true;
            paintSelection(false);
          }
        });
      }
    });
    positionDrop();
    K.whenExpanded(positionDrop);
  }

  function rowHtml(r, i) {
    var ico = r.kind === 'url' ? K.svg('arrowRight', 15)
      : r.kind === 'search' ? K.svg('search', 15)
      : r.kind === 'bookmark' ? K.svg('bookmark', 15)
      : K.svg('clock', 15);
    return '<div class="omni-row' + (i === selIndex ? ' sel' : '') + '" role="option" data-idx="' + i +
      '" aria-selected="' + (i === selIndex ? 'true' : 'false') + '">' +
      '<span class="or-ico">' + ico + '</span>' +
      '<span class="or-text"><span class="or-title">' + K.esc(r.title) + '</span>' +
      '<span class="or-sub">' + K.esc(r.sub || '') + '</span></span>' +
      (r.tag ? '<span class="or-tag">' + K.esc(r.tag) + '</span>' : '') + '</div>';
  }

  function renderDrop() {
    if (!overlayEntry) return;
    var drop = overlayEntry.layer.querySelector('.omni-drop');
    if (!drop) return;
    if (!entries.length) {
      drop.innerHTML = '<div class="omni-empty">Start typing to search or enter a web address.</div>';
    } else {
      var html = entries.map(rowHtml).join('');
      html += '<div class="omni-foot"><span><kbd>Enter</kbd> open</span><span><kbd>Alt</kbd>+<kbd>Enter</kbd> new tab</span>' +
        '<span><kbd>Esc</kbd> dismiss</span></div>';
      drop.innerHTML = html;
    }
    var sel = drop.querySelector('.omni-row.sel');
    if (sel && sel.scrollIntoView) {
      try { sel.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    }
  }

  function paintSelection(scroll) {
    if (!overlayEntry) return;
    var drop = overlayEntry.layer.querySelector('.omni-drop');
    if (!drop) return;
    var rows = drop.querySelectorAll('.omni-row');
    for (var i = 0; i < rows.length; i++) {
      var on = i === selIndex;
      rows[i].classList.toggle('sel', on);
      rows[i].setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && scroll && rows[i].scrollIntoView) {
        try { rows[i].scrollIntoView({ block: 'nearest' }); } catch (_) {}
      }
    }
  }

  function updateSuggestions() {
    entries = buildEntries();
    if (!entries.length) selIndex = 0;
    else if (selIndex >= entries.length) selIndex = entries.length - 1;
    if (selIndex < 0) selIndex = 0;
    renderDrop();
  }

  // ==================================================================
  // History cache
  // ==================================================================
  function ensureHistory(force) {
    if (!force && (historyLoading || Date.now() - historyLoadedAt < 4000)) return;
    if (historyLoading) return;
    historyLoading = true;
    K.request('history:list', { query: '', limit: 500 }).then(function (data) {
      historyLoading = false;
      historyCache = Array.isArray(data.entries) ? data.entries : [];
      historyLoadedAt = Date.now();
      if (overlayEntry) updateSuggestions();
    }, function () {
      historyLoading = false;
    });
  }

  // ==================================================================
  // Actions
  // ==================================================================
  function activateRow(row, newTab) {
    if (!row) return;
    suppressFocusOpen = performance.now() + 500;
    if (row.kind === 'search') {
      K.send({ cmd: 'nav:search', query: row.query, newTab: !!newTab });
    } else {
      K.send({ cmd: 'nav:open_url', url: row.url, newTab: !!newTab });
    }
  }

  function choose(altKey) {
    suppressFocusOpen = performance.now() + 500;
    var text = omni.value.trim();
    var row = entries[selIndex];
    if (row && (dirty || selTouched)) {
      activateRow(row, altKey);
    } else {
      K.send({ cmd: 'nav:go', input: text, newTab: !!altKey });
    }
    dirty = false;
    selTouched = false;
  }

  function resetOmnibox(focusPage) {
    var hadOverlay = !!overlayEntry;
    dirty = false;
    selTouched = false;
    if (overlayEntry) K.closeOverlay(overlayEntry, true);
    syncValue();
    try { omni.blur(); } catch (_) {}
    if (focusPage && !hadOverlay) K.send({ cmd: 'window:focus_page' });
  }
  K.resetOmnibox = resetOmnibox;

  // ==================================================================
  // Omnibox events
  // ==================================================================
  omni.addEventListener('mousedown', function () {
    // A real click may immediately reopen the dropdown after a close.
    suppressFocusOpen = 0;
  });

  omni.addEventListener('click', function () {
    if (overlayEntry) return;
    suppressFocusOpen = 0;
    if (!dirty) syncValue(true);
    openDropdown();
    ensureHistory(false);
    updateSuggestions();
    positionDrop();
  });

  omni.addEventListener('focus', function () {
    clearTimeout(blurTimer);
    if (!overlayEntry && performance.now() < suppressFocusOpen) return;
    if (overlayEntry) {
      // Refocus while the dropdown is already open: keep the typed text and
      // the current suggestion selection untouched.
      positionDrop();
      return;
    }
    dirty = false;
    selTouched = false;
    selIndex = 0;
    setTimeout(function () {
      if (document.activeElement === omni && !dirty) {
        try { omni.select(); } catch (_) {}
      }
    }, 0);
    openDropdown();
    ensureHistory(false);
    updateSuggestions();
    positionDrop();
  });

  omni.addEventListener('blur', function () {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(function () {
      if (document.activeElement === omni) return;
      if (overlayEntry) {
        var drop = overlayEntry.layer.querySelector('.omni-drop');
        if (drop && drop.contains(document.activeElement)) return;
        // WebView2 can drop DOM focus to <body> while handing focus between
        // webviews (e.g. when the chrome strip expands into overlay mode).
        // That is not the user dismissing the address bar: take focus back.
        if (!document.activeElement || document.activeElement === document.body) {
          try { omni.focus({ preventScroll: true }); } catch (_) { try { omni.focus(); } catch (__) {} }
          return;
        }
        dirty = false;
        K.closeOverlay(overlayEntry, true);
      }
      dirty = false;
      selTouched = false;
      syncValue();
    }, 10);
  });

  // Clicking anywhere in the chrome outside the address bar and its dropdown
  // dismisses the dropdown (clicks on the scrim are handled by the overlay).
  document.addEventListener('mousedown', function (e) {
    if (!overlayEntry) return;
    var t = e.target;
    if (!t || !t.closest) return;
    if (wrap.contains(t)) return;
    if (overlayEntry.layer && overlayEntry.layer.contains(t)) return;
    // Focusable controls take focus themselves and dismiss the dropdown via
    // blur; only blank chrome areas need an explicit dismissal here.
    var ctl = t.closest('button, a[href], input, select, textarea, [tabindex]');
    if (ctl && !ctl.disabled) return;
    resetOmnibox(false);
  }, true);

  omni.addEventListener('input', function () {
    dirty = true;
    selTouched = false;
    selIndex = 0;
    if (!overlayEntry) openDropdown();
    updateSuggestions();
  });

  omni.addEventListener('keydown', function (e) {
    var key = e.key;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (!overlayEntry) { openDropdown(); updateSuggestions(); }
      if (!entries.length) { e.preventDefault(); return; }
      var dir = key === 'ArrowDown' ? 1 : -1;
      if (!selTouched && !dirty && selIndex === 0 && dir === 1) {
        // First ArrowDown from untouched recents moves to the first row.
      }
      selIndex = (selIndex + dir + entries.length) % entries.length;
      selTouched = true;
      e.preventDefault();
      paintSelection(true);
    } else if (key === 'Enter') {
      e.preventDefault();
      choose(e.altKey);
    } else if (key === 'Tab' && overlayEntry) {
      // Tab dismisses the dropdown without blocking focus traversal.
      if (overlayEntry) {
        dirty = false;
        selTouched = false;
        K.closeOverlay(overlayEntry, true);
      }
    }
  });

  // Star button in the omnibox.
  K.$('starBtn').addEventListener('click', function () {
    var t = K.activeTab();
    if (!t || !/^https?:/i.test(t.url)) return;
    K.send({ cmd: 'bookmarks:toggle', url: t.url, title: t.title });
  });

  // ==================================================================
  // Integration with core
  // ==================================================================
  K.focusOmnibox = function () {
    // Always show the active tab's address when the core asks for focus
    // (Ctrl+L, new tab, etc.), even if the input still holds stale DOM focus
    // from an earlier navigation.
    dirty = false;
    selTouched = false;
    selIndex = 0;
    syncValue(true);
    try {
      omni.focus();
      omni.select();
    } catch (_) {}
    if (document.activeElement === omni) {
      if (!overlayEntry) {
        openDropdown();
        ensureHistory(false);
        updateSuggestions();
        positionDrop();
      }
    }
  };

  K.stateListeners.push(function (s) {
    if (overlayEntry) {
      // Keep the dropdown's active state in sync when background info arrives.
      updateSuggestions();
    } else {
      syncValue();
    }
  });

  K.onOverlaysEmptied = function () {
    if (document.activeElement !== omni) syncValue();
  };

  window.addEventListener('resize', function () {
    if (overlayEntry) positionDrop();
  });
})();
