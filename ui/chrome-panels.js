/* Kiwi side drawers: bookmarks manager, history and downloads. */
(function () {
  'use strict';
  var K = window.__K;
  if (!K) return;

  var cur = null; // the open drawer, if any

  function createDrawer(name, title, focusSel) {
    var entry = null;
    entry = K.pushOverlay({
      id: 'panel-' + name,
      className: 'ov-panel',
      html: '<div class="ov-scrim"></div>' +
        '<aside class="drawer" role="dialog" aria-modal="true" aria-label="' + K.esc(title) + '">' +
        '<div class="drawer-head"><h2>' + K.esc(title) + '</h2>' +
        '<span class="count-pill" data-count hidden></span>' +
        '<button type="button" class="icon-close" data-panel-close="1" aria-label="Close" title="Close">' + K.svg('close', 16) + '</button></div>' +
        '<div class="drawer-tools" data-tools></div>' +
        '<div class="drawer-body" data-body></div>' +
        '<div class="drawer-foot" data-foot></div>' +
        '</aside>',
      closeOnScrim: true,
      focusSel: focusSel || '',
      onClose: function () {
        if (cur && cur.entry === entry) {
          if (cur.timer) clearTimeout(cur.timer);
          cur = null;
        }
      },
      onMount: function (layer) {
        layer.addEventListener('click', function (e) {
          if (e.target.closest && e.target.closest('[data-panel-close]')) K.closeOverlay(entry, true);
        });
      }
    });
    return entry;
  }

  function part(layer, name) { return layer.querySelector('[data-' + name + ']'); }

  // ==================================================================
  // Bookmarks
  // ==================================================================
  function openBookmarks() {
    K.replaceOverlays(function () {
      var entry = createDrawer('bookmarks', 'Bookmarks', '[data-bm-search]');
      cur = {
        name: 'bookmarks', entry: entry, layer: entry.layer, query: '', adding: false,
        editingId: null, addError: '', addTitle: '', addUrl: '', bmSig: '', wired: false
      };
    });
    if (!cur || cur.name !== 'bookmarks') return;
    wireBookmarks();
    part(cur.layer, 'tools').innerHTML =
      '<div class="input-wrap"><input class="input sm" type="text" data-bm-search placeholder="Search bookmarks" aria-label="Search bookmarks" spellcheck="false" autocomplete="off"></div>' +
      '<button class="btn small primary" type="button" data-bm-add-toggle title="Add a bookmark by address">' + K.svg('plus', 14) + ' Add</button>';
    part(cur.layer, 'foot').innerHTML = '<span>Bookmarks are stored encrypted on this PC.</span><span data-bm-foot-count></span>';
    renderBookmarks();
  }

  function bookmarkMatches(b, q) {
    if (!q) return true;
    return (b.title || '').toLowerCase().indexOf(q) >= 0 || (b.url || '').toLowerCase().indexOf(q) >= 0;
  }

  function renderBookmarks() {
    if (!cur || cur.name !== 'bookmarks') return;
    var s = K.state || {};
    var all = s.bookmarks || [];
    var q = cur.query.trim().toLowerCase();
    var list = all.filter(function (b) { return bookmarkMatches(b, q); });
    var body = part(cur.layer, 'body');
    var count = part(cur.layer, 'count');
    count.hidden = all.length === 0;
    count.textContent = q ? (list.length + ' of ' + all.length) : String(all.length);
    var fc = cur.layer.querySelector('[data-bm-foot-count]');
    if (fc) fc.textContent = all.length ? (all.length + (all.length === 1 ? ' bookmark' : ' bookmarks')) : '';

    var html = '';
    if (cur.adding) {
      html += '<form class="add-form" data-bm-form novalidate>' +
        '<div class="field-row"><input class="input sm" type="text" data-bm-title placeholder="Title (optional)" spellcheck="false" autocomplete="off" value="' + K.esc(cur.addTitle) + '"></div>' +
        '<div class="field-row"><input class="input sm" type="text" data-bm-url placeholder="https://example.com" spellcheck="false" autocomplete="off" value="' + K.esc(cur.addUrl) + '"></div>' +
        '<div class="field-row" style="justify-content:flex-end">' +
        '<button type="button" class="btn small ghost" data-bm-cancel>Cancel</button>' +
        '<button type="submit" class="btn small primary">Save bookmark</button></div>' +
        '<div class="form-err" data-bm-err style="color:var(--danger);font-size:12px;' + (cur.addError ? '' : 'display:none') + '">' + K.esc(cur.addError) + '</div>' +
        '</form>';
    }
    if (!list.length) {
      if (!all.length) {
        html += '<div class="empty"><div class="empty-ico">' + K.svg('bookmark', 22) + '</div>' +
          '<strong>No bookmarks yet</strong><span>Star any page or press Ctrl+D to keep it here.</span></div>';
      } else {
        html += '<div class="empty"><div class="empty-ico">' + K.svg('search', 22) + '</div>' +
          '<strong>No matching bookmarks</strong><span>Nothing matches "' + K.esc(cur.query.trim()) + '".</span></div>';
      }
    } else {
      list.forEach(function (b) {
        var letter = K.letterFor(b.title || b.url);
        if (cur.editingId === b.id) {
          html += '<div class="row" data-bm-id="' + K.esc(b.id) + '">' +
            '<span class="row-ico">' + K.esc(letter) + '</span>' +
            '<div class="row-edit"><input class="input sm" type="text" data-bm-edit-input value="' + K.esc(b.title || '') + '" aria-label="Bookmark name" spellcheck="false">' +
            '<button type="button" class="row-btn accent" data-bm-edit-save title="Save name" aria-label="Save name">' + K.svg('check', 15) + '</button>' +
            '<button type="button" class="row-btn" data-bm-edit-cancel title="Cancel" aria-label="Cancel">' + K.svg('close', 14) + '</button></div>' +
            '</div>';
        } else {
          html += '<div class="row" data-bm-id="' + K.esc(b.id) + '" data-bm-url="' + K.esc(b.url) + '" data-bm-title="' + K.esc(b.title || '') + '">' +
            '<button class="row-open" type="button" data-bm-open="1" title="' + K.esc(b.url) + '">' +
            '<span class="row-ico">' + K.esc(letter) + '</span>' +
            '<span class="row-main"><span class="row-title">' + K.esc(b.title || b.url) + '</span>' +
            '<span class="row-sub">' + K.esc(b.url) + '</span></span></button>' +
            '<span class="row-actions">' +
            '<button type="button" class="row-btn" data-bm-new="1" title="Open in new tab" aria-label="Open in new tab">' + K.svg('external', 15) + '</button>' +
            '<button type="button" class="row-btn" data-bm-edit="1" title="Rename" aria-label="Rename">' + K.svg('edit', 15) + '</button>' +
            '<button type="button" class="row-btn danger" data-bm-remove="1" title="Remove bookmark" aria-label="Remove bookmark">' + K.svg('trash', 15) + '</button>' +
            '</span></div>';
        }
      });
    }
    body.innerHTML = html;
    cur.bmSig = (all || []).map(function (b) { return b.id + '\u0001' + b.title + '\u0001' + b.url; }).join('\u0002');
  }

  function wireBookmarks() {
    if (!cur || cur.wired) return;
    cur.wired = true;
    var layer = cur.layer;
    var body = part(layer, 'body');
    var tools = part(layer, 'tools');

    tools.addEventListener('input', function (e) {
      if (e.target.matches && e.target.matches('[data-bm-search]')) {
        cur.query = e.target.value;
        renderBookmarks();
      }
    });
    tools.addEventListener('click', function (e) {
      if (!e.target.closest || !e.target.closest('[data-bm-add-toggle]')) return;
      cur.adding = !cur.adding;
      cur.addError = '';
      cur.addTitle = '';
      cur.addUrl = '';
      renderBookmarks();
      if (cur.adding) {
        var t = body.querySelector('[data-bm-title]');
        if (t) { try { t.focus(); } catch (_) {} }
      }
    });
    body.addEventListener('input', function (e) {
      if (!cur) return;
      if (e.target.matches && e.target.matches('[data-bm-title]')) cur.addTitle = e.target.value;
      else if (e.target.matches && e.target.matches('[data-bm-url]')) cur.addUrl = e.target.value;
    });
    body.addEventListener('submit', function (e) {
      if (!e.target.matches || !e.target.matches('[data-bm-form]')) return;
      e.preventDefault();
      if (!cur) return;
      var title = cur.addTitle.trim();
      var url = cur.addUrl.trim();
      var errEl = body.querySelector('[data-bm-err]');
      function showErr(msg) {
        cur.addError = msg;
        if (errEl) { errEl.textContent = msg; errEl.style.display = ''; }
      }
      if (!url) { showErr('Enter a web address such as https://example.com'); return; }
      K.request('bookmarks:add', { title: title, url: url }).then(function () {
        if (!cur || cur.name !== 'bookmarks') return;
        cur.adding = false; cur.addError = ''; cur.addTitle = ''; cur.addUrl = '';
        renderBookmarks();
      }, function (err) {
        showErr(err.message || 'Could not add the bookmark.');
      });
    });
    body.addEventListener('keydown', function (e) {
      var t = e.target;
      if (!t || !t.matches) return;
      if (t.matches('[data-bm-edit-input]')) {
        if (e.key === 'Enter') { e.preventDefault(); saveBookmarkEdit(t); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cur.editingId = null; renderBookmarks(); }
      }
    });
    body.addEventListener('click', function (e) {
      if (!cur) return;
      var t = e.target;
      var row = t.closest ? t.closest('[data-bm-id]') : null;
      if (t.closest && t.closest('[data-bm-cancel]')) {
        cur.adding = false; cur.addError = '';
        renderBookmarks();
        return;
      }
      if (t.closest && t.closest('[data-bm-edit-save]')) {
        saveBookmarkEdit(row && row.querySelector('[data-bm-edit-input]'));
        return;
      }
      if (t.closest && t.closest('[data-bm-edit-cancel]')) {
        cur.editingId = null;
        renderBookmarks();
        return;
      }
      if (!row) return;
      var id = row.getAttribute('data-bm-id');
      var url = row.getAttribute('data-bm-url');
      if (t.closest('[data-bm-open]')) {
        K.send({ cmd: 'nav:open_url', url: url });
      } else if (t.closest('[data-bm-new]')) {
        K.send({ cmd: 'nav:open_url', url: url, newTab: true });
      } else if (t.closest('[data-bm-edit]')) {
        cur.editingId = id;
        renderBookmarks();
        var inp = body.querySelector('[data-bm-edit-input]');
        if (inp) { try { inp.focus(); inp.select(); } catch (_) {} }
      } else if (t.closest('[data-bm-remove]')) {
        K.request('bookmarks:remove', { id: id }).catch(function (err) { K.toast(err.message || 'Could not remove the bookmark.', 'warn'); });
      }
    });
    body.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return;
      var openBtn = e.target.closest ? e.target.closest('[data-bm-open]') : null;
      if (!openBtn) return;
      e.preventDefault();
      var row = openBtn.closest('[data-bm-id]');
      if (!row) return;
      K.send({ cmd: 'nav:open_url', url: row.getAttribute('data-bm-url'), newTab: true, background: true });
    });
  }

  function saveBookmarkEdit(input) {
    if (!cur || !input) return;
    var row = input.closest('[data-bm-id]');
    if (!row) return;
    var id = row.getAttribute('data-bm-id');
    var title = input.value.trim();
    if (!title) { K.toast('The bookmark name cannot be empty.', 'warn'); try { input.focus(); } catch (_) {} return; }
    K.request('bookmarks:update', { id: id, title: title }).then(function () {
      if (!cur || cur.name !== 'bookmarks') return;
      cur.editingId = null;
      renderBookmarks();
    }, function (err) {
      K.toast(err.message || 'Could not rename the bookmark.', 'warn');
    });
  }

  // ==================================================================
  // History
  // ==================================================================
  var DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function dayLabel(ts) {
    var d = new Date(ts);
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (day === today) return 'Today';
    if (day === today - 86400000) return 'Yesterday';
    var label = DAY_NAMES[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate();
    if (d.getFullYear() !== now.getFullYear()) label += ', ' + d.getFullYear();
    return label;
  }

  function openHistory() {
    K.replaceOverlays(function () {
      var entry = createDrawer('history', 'History', '[data-hist-search]');
      cur = {
        name: 'history', entry: entry, layer: entry.layer, query: '', entries: [], total: 0,
        loading: true, loaded: false, error: '', seq: 0, timer: 0, wired: false
      };
    });
    if (!cur || cur.name !== 'history') return;
    wireHistory();
    part(cur.layer, 'tools').innerHTML =
      '<div class="input-wrap"><input class="input sm" type="text" data-hist-search placeholder="Search history" aria-label="Search history" spellcheck="false" autocomplete="off"></div>' +
      '<button class="btn small ghost" type="button" data-hist-refresh title="Refresh" aria-label="Refresh history">' + K.svg('refresh', 14) + '</button>' +
      '<button class="btn small ghost" type="button" data-hist-clear title="Clear all history">' + K.svg('trash', 14) + ' Clear</button>';
    part(cur.layer, 'foot').innerHTML = '<span>Private tabs do not save history.</span>';
    loadHistory();
  }

  function loadHistory() {
    if (!cur || cur.name !== 'history') return;
    var seq = ++cur.seq;
    cur.loading = true;
    cur.error = '';
    if (!cur.loaded) renderHistory();
    K.request('history:list', { query: cur.query, limit: 400 }).then(function (data) {
      if (!cur || cur.name !== 'history' || seq !== cur.seq) return;
      cur.loading = false;
      cur.loaded = true;
      cur.entries = Array.isArray(data.entries) ? data.entries : [];
      cur.total = Number(data.total) || cur.entries.length;
      renderHistory();
    }, function (err) {
      if (!cur || cur.name !== 'history' || seq !== cur.seq) return;
      cur.loading = false;
      cur.loaded = true;
      cur.error = err.message || 'Could not load history.';
      renderHistory();
    });
  }

  function renderHistory() {
    if (!cur || cur.name !== 'history') return;
    var body = part(cur.layer, 'body');
    var count = part(cur.layer, 'count');
    var q = cur.query.trim();
    count.hidden = !cur.loaded || (cur.total === 0 && !q);
    if (cur.loaded) count.textContent = cur.total ? String(cur.total) : '';
    var clearBtn = part(cur.layer, 'tools').querySelector('[data-hist-clear]');
    if (clearBtn) clearBtn.disabled = !cur.loaded || (cur.total === 0 && cur.entries.length === 0);

    if (cur.loading && !cur.loaded) {
      body.innerHTML = '<div class="data-loading">Loading...</div>';
      return;
    }
    if (cur.error) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + K.svg('warning', 22) + '</div>' +
        '<strong>History is unavailable</strong><span>' + K.esc(cur.error) + '</span>' +
        '<button class="btn small" type="button" data-hist-retry>Try again</button></div>';
      return;
    }
    if (!cur.entries.length) {
      if (q) {
        body.innerHTML = '<div class="empty"><div class="empty-ico">' + K.svg('search', 22) + '</div>' +
          '<strong>No matching history</strong><span>Nothing matches "' + K.esc(q) + '".</span></div>';
      } else {
        body.innerHTML = '<div class="empty"><div class="empty-ico">' + K.svg('clock', 22) + '</div>' +
          '<strong>No history yet</strong><span>Pages you visit appear here. Private tabs do not save history.</span></div>';
      }
      return;
    }
    var html = '';
    var lastDay = '';
    cur.entries.forEach(function (h) {
      var day = dayLabel(h.visited_at);
      if (day !== lastDay) {
        html += '<div class="group-title" style="margin:12px 4px 4px">' + K.esc(day) + '</div>';
        lastDay = day;
      }
      var letter = K.letterFor(h.title || K.hostOf(h.url) || h.url);
      var host = K.hostOf(h.url) || h.url;
      html += '<div class="row" data-hist-id="' + K.esc(h.id) + '" data-hist-url="' + K.esc(h.url) + '">' +
        '<button class="row-open" type="button" data-hist-open="1" title="' + K.esc(h.url) + '">' +
        '<span class="row-ico">' + K.esc(letter) + '</span>' +
        '<span class="row-main"><span class="row-title">' + K.esc(h.title || host) + '</span>' +
        '<span class="row-sub">' + K.esc(host) + ' - ' + K.esc(K.fmtClock(h.visited_at)) + '</span></span></button>' +
        '<span class="row-actions">' +
        '<button type="button" class="row-btn" data-hist-new="1" title="Open in new tab" aria-label="Open in new tab">' + K.svg('external', 15) + '</button>' +
        '<button type="button" class="row-btn danger" data-hist-remove="1" title="Remove from history" aria-label="Remove from history">' + K.svg('close', 14) + '</button>' +
        '</span></div>';
    });
    body.innerHTML = html;
  }

  function wireHistory() {
    if (!cur || cur.wired) return;
    cur.wired = true;
    var layer = cur.layer;
    var tools = part(layer, 'tools');
    var body = part(layer, 'body');
    tools.addEventListener('input', function (e) {
      if (!e.target.matches || !e.target.matches('[data-hist-search]')) return;
      cur.query = e.target.value;
      clearTimeout(cur.timer);
      cur.timer = setTimeout(loadHistory, 160);
    });
    tools.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-hist-refresh]')) loadHistory();
      else if (e.target.closest && e.target.closest('[data-hist-clear]')) {
        K.confirm({
          title: 'Clear history?',
          message: 'Delete all saved history entries on this PC? Bookmarks and downloads are not affected.',
          okLabel: 'Clear', danger: true, icon: 'trash'
        }).then(function (ok) {
          if (!ok || !cur || cur.name !== 'history') return;
          K.request('history:clear', {}).then(function () {
            if (!cur || cur.name !== 'history') return;
            cur.query = '';
            var inp = tools.querySelector('[data-hist-search]');
            if (inp) inp.value = '';
            loadHistory();
          }).catch(function (err) { K.toast(err.message || 'Could not clear history.', 'error'); });
        });
      }
    });
    body.addEventListener('click', function (e) {
      if (!cur) return;
      if (e.target.closest && e.target.closest('[data-hist-retry]')) { loadHistory(); return; }
      var row = e.target.closest ? e.target.closest('[data-hist-id]') : null;
      if (!row) return;
      var id = row.getAttribute('data-hist-id');
      var url = row.getAttribute('data-hist-url');
      if (e.target.closest('[data-hist-open]')) {
        K.send({ cmd: 'nav:open_url', url: url });
      } else if (e.target.closest('[data-hist-new]')) {
        K.send({ cmd: 'nav:open_url', url: url, newTab: true });
      } else if (e.target.closest('[data-hist-remove]')) {
        K.request('history:delete', { id: id }).then(function () {
          if (cur && cur.name === 'history') loadHistory();
        }, function (err) { K.toast(err.message || 'Could not remove the entry.', 'warn'); });
      }
    });
    body.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return;
      var openBtn = e.target.closest ? e.target.closest('[data-hist-open]') : null;
      if (!openBtn) return;
      e.preventDefault();
      var row = openBtn.closest('[data-hist-id]');
      if (row) K.send({ cmd: 'nav:open_url', url: row.getAttribute('data-hist-url'), newTab: true, background: true });
    });
  }

  // ==================================================================
  // Downloads
  // ==================================================================
  function openDownloads() {
    K.replaceOverlays(function () {
      var entry = createDrawer('downloads', 'Downloads', '');
      cur = {
        name: 'downloads', entry: entry, layer: entry.layer, rows: new Map(), wired: false, emptyShown: false
      };
    });
    if (!cur || cur.name !== 'downloads') return;
    wireDownloads();
    part(cur.layer, 'tools').innerHTML =
      '<button class="btn small" type="button" data-dl-folder title="Open the downloads folder">' + K.svg('folder', 14) + ' Open folder</button>' +
      '<button class="btn small ghost" type="button" data-dl-clear title="Remove finished downloads from this list">Clear finished</button>';
    paramFoot(cur);
    syncDownloads(K.state);
  }

  function paramFoot(c) {
    var dir = (K.state && K.state.downloadsDir) || '';
    part(c.layer, 'foot').innerHTML = '<span class="foot-path" title="' + K.esc(dir) + '">Saved to <code class="path">' + K.esc(dir) + '</code></span>';
  }

  function dlActionsSig(d) {
    return [d.state, d.danger ? 1 : 0, d.canResume ? 1 : 0, d.active ? 1 : 0].join('|');
  }

  function dlActionsHtml(d) {
    var h = '';
    if (d.state === 'in_progress') {
      h += '<button class="btn small ghost" type="button" data-dl-action="pause">' + K.svg('pause', 13) + ' Pause</button>';
      h += '<button class="btn small ghost" type="button" data-dl-action="cancel">Cancel</button>';
    } else if (d.state === 'paused') {
      h += '<button class="btn small primary" type="button" data-dl-action="resume">' + K.svg('play', 13) + ' Resume</button>';
      h += '<button class="btn small ghost" type="button" data-dl-action="cancel">Cancel</button>';
    } else if (d.state === 'completed') {
      h += '<button class="btn small primary" type="button" data-dl-action="open">Open</button>';
      h += '<button class="btn small ghost" type="button" data-dl-action="show">Show in folder</button>';
      h += '<button class="btn small ghost" type="button" data-dl-action="remove">Remove</button>';
    } else if (d.state === 'interrupted') {
      h += '<button class="btn small ghost" type="button" data-dl-action="show">Show in folder</button>';
      h += '<button class="btn small ghost" type="button" data-dl-action="remove">Remove</button>';
    } else {
      h += '<button class="btn small ghost" type="button" data-dl-action="remove">Remove</button>';
    }
    return h;
  }

  function dlStatusHtml(d) {
    var parts = [];
    if (d.isPrivate) parts.push('<span class="tag priv">Private</span>');
    if (d.state === 'in_progress') {
      if (d.total > 0) {
        var pct = Math.min(100, Math.floor((d.received / d.total) * 100));
        parts.push(K.esc(pct + '% - ' + K.fmtBytes(d.received) + ' of ' + K.fmtBytes(d.total)));
      } else {
        parts.push(K.esc(K.fmtBytes(d.received) + ' downloaded'));
      }
    } else if (d.state === 'paused') {
      var ptext = 'Paused - ' + K.fmtBytes(d.received) + (d.total > 0 ? ' of ' + K.fmtBytes(d.total) : '');
      parts.push(K.esc(ptext));
    } else if (d.state === 'completed') {
      var size = K.fmtBytes(d.total || d.received);
      var when = d.finishedAt ? ' - ' + K.fmtClock(d.finishedAt) : '';
      parts.push(K.esc('Completed - ' + size + when));
    } else if (d.state === 'interrupted') {
      var reason = d.interruptReason ? ' - ' + d.interruptReason : '';
      parts.push('<span class="err">Interrupted</span>' + K.esc(reason + ' - ' + K.fmtBytes(d.received) + (d.total > 0 ? ' of ' + K.fmtBytes(d.total) : '')));
    } else {
      parts.push(K.esc('Cancelled'));
    }
    if (d.danger) {
      if (d.state === 'completed') parts.push('<span class="tag warn">Executable - open only if trusted</span>');
      else parts.push('<span class="tag warn">Executable</span>');
    }
    return parts.join('');
  }

  function buildDlRow(d) {
    var el = document.createElement('div');
    el.className = 'dl-row';
    el.setAttribute('data-dl-id', String(d.id));
    el.innerHTML = '<div class="dl-check"></div>' +
      '<div class="dl-main"><div class="dl-name"></div><div class="dl-status"></div>' +
      '<div class="dl-progress"><div class="dl-bar"></div></div>' +
      '<div class="dl-actions"></div></div>';
    return {
      el: el,
      icon: el.querySelector('.dl-check'),
      name: el.querySelector('.dl-name'),
      status: el.querySelector('.dl-status'),
      prog: el.querySelector('.dl-progress'),
      bar: el.querySelector('.dl-bar'),
      actions: el.querySelector('.dl-actions'),
      actionsSig: null,
      iconKey: ''
    };
  }

  function updateDlRow(row, d) {
    var iconKey = d.state + '|' + (d.danger ? 1 : 0);
    if (row.iconKey !== iconKey) {
      row.iconKey = iconKey;
      row.icon.className = 'dl-check' + (d.danger ? ' warn' : '') + (d.state === 'cancelled' ? ' err' : '');
      var ico = 'download';
      if (d.state === 'completed') ico = d.danger ? 'warning' : 'check';
      else if (d.state === 'interrupted') ico = 'warning';
      else if (d.state === 'cancelled') ico = 'close';
      else if (d.state === 'paused') ico = 'pause';
      row.icon.innerHTML = K.svg(ico, 17);
    }
    if (row.name.textContent !== d.filename) row.name.textContent = d.filename;
    row.name.title = d.filename;
    var st = dlStatusHtml(d);
    if (row.status.innerHTML !== st) row.status.innerHTML = st;
    var active = d.state === 'in_progress' || d.state === 'paused';
    row.prog.hidden = !active;
    if (active) {
      var indeterminate = d.state === 'in_progress' && !(d.total > 0);
      row.bar.classList.toggle('indeterminate', indeterminate);
      var pct = d.total > 0 ? Math.min(100, Math.max(0, (d.received / d.total) * 100)) : 0;
      row.bar.style.width = indeterminate ? '35%' : pct.toFixed(1) + '%';
    }
    var sig = dlActionsSig(d);
    if (row.actionsSig !== sig) {
      row.actionsSig = sig;
      row.actions.innerHTML = dlActionsHtml(d);
    }
  }

  function syncDownloads(s) {
    if (!cur || cur.name !== 'downloads' || !s) return;
    var listEl = part(cur.layer, 'body');
    var downloads = Array.isArray(s.downloads) ? s.downloads : [];
    var count = part(cur.layer, 'count');
    count.hidden = downloads.length === 0;
    count.textContent = String(downloads.length);
    var clearBtn = part(cur.layer, 'tools').querySelector('[data-dl-clear]');
    var hasFinished = downloads.some(function (d) { return !d.active; });
    if (clearBtn) clearBtn.disabled = !hasFinished;

    if (!downloads.length) {
      cur.rows.clear();
      cur.emptyShown = true;
      listEl.className = 'drawer-body';
      listEl.innerHTML = '<div class="empty"><div class="empty-ico">' + K.svg('download', 22) + '</div>' +
        '<strong>No downloads yet</strong><span>Files you download appear here.</span></div>';
      return;
    }
    if (cur.emptyShown) {
      listEl.innerHTML = '';
      listEl.className = 'drawer-body';
      cur.rows.clear();
      cur.emptyShown = false;
    }
    var seen = {};
    downloads.forEach(function (d, index) {
      seen[d.id] = 1;
      var row = cur.rows.get(d.id);
      if (!row) {
        row = buildDlRow(d);
        cur.rows.set(d.id, row);
      }
      updateDlRow(row, d);
      var at = listEl.children[index];
      if (at !== row.el) listEl.insertBefore(row.el, at || null);
    });
    var stale = [];
    cur.rows.forEach(function (row, id) { if (!seen[id]) stale.push(id); });
    stale.forEach(function (id) {
      var row = cur.rows.get(id);
      if (row && row.el.parentNode) row.el.parentNode.removeChild(row.el);
      cur.rows.delete(id);
    });
  }

  function wireDownloads() {
    if (!cur || cur.wired) return;
    cur.wired = true;
    var layer = cur.layer;
    var tools = part(layer, 'tools');
    var body = part(layer, 'body');
    tools.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-dl-folder]')) K.send({ cmd: 'downloads:open_folder' });
      else if (e.target.closest && e.target.closest('[data-dl-clear]')) K.send({ cmd: 'downloads:clear_finished' });
    });
    body.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-dl-action]') : null;
      if (!btn || btn.disabled) return;
      var rowEl = btn.closest('[data-dl-id]');
      if (!rowEl) return;
      var id = Number(rowEl.getAttribute('data-dl-id'));
      var action = btn.getAttribute('data-dl-action');
      var list = (K.state && K.state.downloads) || [];
      var d = null;
      list.forEach(function (x) { if (x.id === id) d = x; });
      if (!d) return;
      if (action === 'open') {
        if (d.danger) {
          K.confirm({
            title: 'Open this file?',
            message: '"' + d.filename + '" can run code on your PC. Open it only if you trust the source.',
            okLabel: 'Open anyway', danger: true, icon: 'warning'
          }).then(function (ok) {
            if (ok) K.send({ cmd: 'downloads:open', id: id });
          });
        } else {
          K.send({ cmd: 'downloads:open', id: id });
        }
        return;
      }
      if (action === 'show') K.send({ cmd: 'downloads:show', id: id });
      else if (action === 'remove') K.send({ cmd: 'downloads:remove', id: id });
      else if (action === 'pause') K.send({ cmd: 'downloads:pause', id: id });
      else if (action === 'resume') K.send({ cmd: 'downloads:resume', id: id });
      else if (action === 'cancel') K.send({ cmd: 'downloads:cancel', id: id });
    });
  }

  // ==================================================================
  // Entry point & state sync
  // ==================================================================
  K.openPanel = function (name) {
    if (name === 'history') openHistory();
    else if (name === 'downloads') openDownloads();
    else openBookmarks();
  };

  K.stateListeners.push(function (s) {
    if (!cur) return;
    if (cur.name === 'bookmarks') {
      var sig = (s.bookmarks || []).map(function (b) { return b.id + '\u0001' + b.title + '\u0001' + b.url; }).join('\u0002');
      if (sig !== cur.bmSig) {
        renderBookmarks();
        return;
      }
      var count = part(cur.layer, 'count');
      var all = s.bookmarks || [];
      var q = cur.query.trim().toLowerCase();
      var list = all.filter(function (b) { return bookmarkMatches(b, q); });
      count.hidden = all.length === 0;
      count.textContent = q ? (list.length + ' of ' + all.length) : String(all.length);
      var fc = cur.layer.querySelector('[data-bm-foot-count]');
      if (fc) fc.textContent = all.length ? (all.length + (all.length === 1 ? ' bookmark' : ' bookmarks')) : '';
    } else if (cur.name === 'downloads') {
      syncDownloads(s);
    }
  });
})();
