/* Kiwi overlays: app menu, tab/bookmark/page context menus, confirm dialogs,
 * the keyboard shortcut sheet and site-permission prompts.
 */
(function () {
  'use strict';
  var K = window.__K;
  if (!K) return;

  // ==================================================================
  // Generic menu
  // ==================================================================
  function buildMenu(items) {
    return items.map(function (it) {
      if (!it) return '';
      if (it.sep) return '<div class="menu-sep" role="separator"></div>';
      if (it.heading) return '<div class="menu-heading">' + K.esc(it.heading) + '</div>';
      if (it.html) return it.html;
      return '<button type="button" class="menu-item' + (it.danger ? ' danger' : '') + '" role="menuitem" data-mi="' + K.esc(it.id) + '"' +
        (it.disabled ? ' disabled' : '') + '>' +
        '<span class="mi-label">' + K.esc(it.label) + '</span>' +
        (it.hint ? '<span class="mi-hint">' + K.esc(it.hint) + '</span>' : '') + '</button>';
    }).join('');
  }

  /* Opens a menu, replacing whatever overlay was showing. Menu actions run
   * after the menu overlay has been closed unless they open a new overlay. */
  function openMenu(opts) {
    var entry = null;
    K.replaceOverlays(function () {
      entry = K.pushOverlay({
        id: opts.id || 'menu',
        className: 'ov-menu',
        html: '<div class="ov-scrim"></div><div class="menu" role="menu" tabindex="-1">' + buildMenu(opts.items) + '</div>',
        menu: true,
        closeOnScrim: true,
        onMount: function (layer, ovEntry) {
          var menu = layer.querySelector('.menu');
          menu.addEventListener('click', function (ev) {
            var b = ev.target.closest ? ev.target.closest('.menu-item') : null;
            if (!b || b.disabled) return;
            var id = b.getAttribute('data-mi');
            var fn = opts.handlers && opts.handlers[id];
            if (fn) {
              try { fn(ovEntry); } catch (err) { console.error('menu action', err); }
            }
          });
          if (opts.onMenuMount) opts.onMenuMount(menu, ovEntry);
          var pos = function () {
            K.positionFloating(menu, opts.x || 0, opts.y || 0, {
              anchor: opts.anchor, alignRight: opts.alignRight, align: opts.align, below: opts.below
            });
          };
          pos();
          K.whenExpanded(pos);
        }
      });
    });
    return entry;
  }

  function closeThen(fn) {
    var top = K.topOverlay();
    if (top) K.closeOverlay(top, true);
    fn();
  }

  // ==================================================================
  // App menu
  // ==================================================================
  K.toggleAppMenu = function (anchor) {
    var top = K.topOverlay();
    if (top && top.id === 'app-menu') {
      if (top.data.anchor === anchor) { K.closeOverlay(top, true); return; }
      K.closeOverlay(top, true);
    }
    var s = K.state || {};
    var zoomPct = Math.round((((K.activeTab(s) || {}).zoom) || 1) * 100);
    var items = [
      { id: 'newtab', label: 'New tab', hint: 'Ctrl+T' },
      { id: 'newprivate', label: 'New private tab', hint: 'Ctrl+Shift+N' },
      { sep: true },
      { id: 'bookmarks', label: 'Bookmarks', hint: 'Ctrl+Shift+O' },
      { id: 'history', label: 'History', hint: 'Ctrl+H' },
      { id: 'downloads', label: 'Downloads', hint: 'Ctrl+J' },
      { id: 'find', label: 'Find on page', hint: 'Ctrl+F' },
      { sep: true },
      {
        html: '<div class="menu-zoom"><span class="z-label">Zoom</span>' +
          '<button type="button" data-zoom="-1" aria-label="Zoom out" title="Zoom out">−</button>' +
          '<button type="button" class="z-val" data-zoom="0" title="Reset zoom to 100%">' + zoomPct + '%</button>' +
          '<button type="button" data-zoom="1" aria-label="Zoom in" title="Zoom in">+</button></div>'
      },
      { sep: true },
      { id: 'settings', label: 'Settings', hint: 'Ctrl+,' },
      { id: 'shortcuts', label: 'Keyboard shortcuts' },
      { id: 'clear', label: 'Clear browsing data', hint: 'Ctrl+Shift+Del' },
      { sep: true },
      { id: 'about', label: 'About Kiwi' }
    ];
    var handlers = {
      newtab: function () { K.send({ cmd: 'tab:new', focusOmnibox: true }); },
      newprivate: function () { K.send({ cmd: 'tab:new', private: true, focusOmnibox: true }); },
      bookmarks: function () { K.openPanel('bookmarks'); },
      history: function () { K.openPanel('history'); },
      downloads: function () { K.openPanel('downloads'); },
      find: function (entry) {
        K.closeOverlay(entry, true);
        // Overlay mode ends and the core returns focus to the page; bring
        // keyboard focus back to the chrome so the find field receives keys.
        K.send({ cmd: 'window:focus_chrome' });
        setTimeout(function () { K.openFind(); }, 30);
      },
      settings: function () { K.openSettings('general'); },
      shortcuts: function () { K.openShortcuts(false); },
      clear: function () { K.openSettings('privacy'); },
      about: function () { K.openSettings('about'); }
    };
    var isRight = false;
    try { isRight = anchor.getBoundingClientRect().left > window.innerWidth * 0.55; } catch (_) {}
    var e = openMenu({
      id: 'app-menu', items: items, handlers: handlers, anchor: anchor, alignRight: isRight,
      onMenuMount: function (menu, entry) {
        entry.data.anchor = anchor;
        menu.addEventListener('click', function (ev) {
          var z = ev.target.closest ? ev.target.closest('[data-zoom]') : null;
          if (!z) return;
          K.send({ cmd: 'nav:zoom', delta: Number(z.getAttribute('data-zoom')) || 0 });
        });
        // Keep the open menu's zoom readout in sync with state updates.
        var zval = menu.querySelector('.z-val');
        var onState = function (st) {
          var t = K.activeTab(st);
          if (zval) zval.textContent = Math.round(((t && t.zoom) || 1) * 100) + '%';
        };
        K.stateListeners.push(onState);
        entry.onClose = function () {
          var i = K.stateListeners.indexOf(onState);
          if (i >= 0) K.stateListeners.splice(i, 1);
        };
      }
    });
    return e;
  };

  // ==================================================================
  // Tab context menu
  // ==================================================================
  K.openTabMenu = function (tabId, x, y) {
    var s = K.state;
    if (!s) return;
    var idx = -1, tab = null;
    s.tabs.forEach(function (t, i) { if (t.id === tabId) { tab = t; idx = i; } });
    if (!tab) return;
    var items = [
      { id: 'reload', label: 'Reload', icon: 'refresh' },
      { id: 'duplicate', label: 'Duplicate tab', icon: 'copy' },
      { sep: true },
      { id: 'mute', label: tab.muted ? 'Unmute tab' : 'Mute tab', icon: tab.muted ? 'speaker' : 'mute' },
      { sep: true },
      { id: 'close', label: 'Close tab', icon: 'close', hint: 'Ctrl+W' },
      { id: 'close-others', label: 'Close other tabs', icon: 'close', disabled: s.tabs.length < 2 },
      { id: 'close-right', label: 'Close tabs to the right', icon: 'close', disabled: idx >= s.tabs.length - 1 },
      { sep: true },
      { id: 'reopen', label: 'Reopen closed tab', icon: 'refresh', hint: 'Ctrl+Shift+T' }
    ];
    var handlers = {
      reload: function (entry) { closeThen(function () { K.send({ cmd: 'tab:reload', id: tabId }); }); },
      duplicate: function () { K.send({ cmd: 'tab:duplicate', id: tabId }); },
      mute: function (entry) { closeThen(function () { K.send({ cmd: 'tab:toggle_mute', id: tabId }); }); },
      close: function (entry) { closeThen(function () { K.send({ cmd: 'tab:close', id: tabId }); }); },
      'close-others': function (entry) { closeThen(function () { K.send({ cmd: 'tab:close_others', id: tabId }); }); },
      'close-right': function (entry) { closeThen(function () { K.send({ cmd: 'tab:close_right', id: tabId }); }); },
      reopen: function (entry) { closeThen(function () { K.send({ cmd: 'tab:reopen' }); }); }
    };
    openMenu({ id: 'tab-menu', items: items, handlers: handlers, x: x, y: y });
  };

  // ==================================================================
  // Bookmark context menu (bookmarks bar)
  // ==================================================================
  K.openBookmarkMenu = function (url, x, y) {
    var s = K.state;
    if (!s) return;
    var bm = null;
    (s.bookmarks || []).forEach(function (b) { if (b.url === url) bm = b; });
    if (!bm) return;
    var items = [
      { id: 'open', label: 'Open', icon: 'arrowRight' },
      { id: 'open-new', label: 'Open in new tab', icon: 'external' },
      { sep: true },
      { id: 'remove', label: 'Remove bookmark', icon: 'trash', danger: true }
    ];
    var handlers = {
      open: function () { K.send({ cmd: 'nav:open_url', url: url }); },
      'open-new': function () { K.send({ cmd: 'nav:open_url', url: url, newTab: true }); },
      remove: function (entry) { closeThen(function () { K.send({ cmd: 'bookmarks:remove', id: bm.id }); }); }
    };
    openMenu({ id: 'bm-menu', items: items, handlers: handlers, x: x, y: y });
  };

  // ==================================================================
  // Page context menu
  // ==================================================================
  function truncate(text, n) {
    text = String(text || '').replace(/\s+/g, ' ').trim();
    return text.length > n ? text.slice(0, n - 1).trimEnd() + '...' : text;
  }

  K.openPageMenu = function (d) {
    var s = K.state;
    if (!s) return;
    var tab = null;
    (s.tabs || []).forEach(function (t) { if (t.id === d.tabId) tab = t; });
    if (!tab) tab = K.activeTab(s);
    var provider = K.providerName(s);
    var items = [];
    var handlers = {};
    function ctx(action) {
      return function () {
        var msg = {
          cmd: 'context:action', action: action, tabId: d.tabId,
          linkUrl: d.linkUrl || '', imageUrl: d.imageUrl || '',
          selectionText: d.selectionText || '', editable: !!d.editable
        };
        K.send(msg);
      };
    }
    function edit(op, extra) {
      return function (entry) {
        closeThen(function () {
          var msg = { cmd: 'page:edit', op: op, tabId: d.tabId };
          if (extra) Object.keys(extra).forEach(function (k) { msg[k] = extra[k]; });
          K.send(msg);
        });
      };
    }

    if (d.linkUrl) {
      items.push({ id: 'link-new', label: 'Open link in new tab', icon: 'external' });
      items.push({ id: 'link-copy', label: 'Copy link address', icon: 'copy' });
      handlers['link-new'] = ctx('open_link_new_tab');
      handlers['link-copy'] = ctx('copy_link');
      items.push({ sep: true });
    }
    if (d.imageUrl) {
      items.push({ id: 'img-new', label: 'Open image in new tab', icon: 'external' });
      items.push({ id: 'img-copy', label: 'Copy image address', icon: 'copy' });
      handlers['img-new'] = ctx('open_image_new_tab');
      handlers['img-copy'] = ctx('copy_image');
      items.push({ sep: true });
    }
    if (d.selectionText) {
      items.push({ id: 'sel-search', label: 'Search ' + provider + ' for "' + truncate(d.selectionText, 30) + '"', icon: 'search' });
      items.push({ id: 'sel-copy', label: 'Copy', icon: 'copy' });
      handlers['sel-search'] = ctx('search_selection');
      handlers['sel-copy'] = ctx('copy_selection');
      items.push({ sep: true });
    }
    if (d.editable) {
      if (d.selectionText) {
        items.push({ id: 'ed-cut', label: 'Cut', icon: 'edit' });
        handlers['ed-cut'] = edit('cut');
        items.push({ id: 'ed-copy', label: 'Copy', icon: 'copy' });
        handlers['ed-copy'] = edit('copy', { text: d.selectionText || '' });
      }
      items.push({ id: 'ed-paste', label: 'Paste', icon: 'copy' });
      handlers['ed-paste'] = edit('paste');
      items.push({ id: 'ed-all', label: 'Select all', icon: 'check' });
      handlers['ed-all'] = edit('selectAll');
      items.push({ sep: true });
    }
    items.push({ id: 'back', label: 'Back', icon: 'chevLeft', disabled: !(tab && tab.canGoBack) });
    items.push({ id: 'forward', label: 'Forward', icon: 'chevRight', disabled: !(tab && tab.canGoForward) });
    items.push({ id: 'reload', label: 'Reload', icon: 'refresh' });
    items.push({ sep: true });
    items.push({ id: 'print', label: 'Print...', icon: 'printer' });
    items.push({ id: 'inspect', label: 'Inspect', icon: 'code' });
    handlers['back'] = ctx('back');
    handlers['forward'] = ctx('forward');
    handlers['reload'] = ctx('reload');
    handlers['print'] = ctx('print');
    handlers['inspect'] = ctx('inspect');

    openMenu({ id: 'page-menu', items: items, handlers: handlers, x: d.x || 0, y: d.y || 0 });
  };

  // ==================================================================
  // Confirm dialog
  // ==================================================================
  K.confirm = function (opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) {
        if (settled) return;
        settled = true;
        resolve(v);
      }
      var entry = K.pushOverlay({
        id: 'confirm',
        className: 'ov-confirm',
        html: '<div class="ov-scrim"></div>' +
          '<div class="confirm-card' + (opts.danger ? ' danger' : '') + '" role="alertdialog" aria-modal="true" aria-labelledby="confirmTitle">' +
          '<div class="confirm-ico">' + K.svg(opts.icon || (opts.danger ? 'warning' : 'info'), 21) + '</div>' +
          '<h3 id="confirmTitle">' + K.esc(opts.title || 'Are you sure?') + '</h3>' +
          '<p>' + K.esc(opts.message || '') + '</p>' +
          '<div class="confirm-actions">' +
          '<button type="button" class="btn ghost" data-cf="cancel"' + (opts.danger ? ' data-autofocus' : '') + '>' + K.esc(opts.cancelLabel || 'Cancel') + '</button>' +
          '<button type="button" class="btn ' + (opts.danger ? 'danger' : 'primary') + '" data-cf="ok">' + K.esc(opts.okLabel || 'OK') + '</button>' +
          '</div></div>',
        closeOnScrim: true,
        onEscape: function () { K.closeOverlay(entry, true); },
        onClose: function () { done(false); },
        onMount: function (layer) {
          layer.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('[data-cf]') : null;
            if (!b) return;
            var ok = b.getAttribute('data-cf') === 'ok';
            done(ok);
            K.closeOverlay(entry, true);
          });
        }
      });
    });
  };

  // ==================================================================
  // Site info / security panel (basic, honest)
  // ==================================================================
  K.openSiteInfo = function (anchor) {
    var s = K.state;
    var tab = K.activeTab(s);
    if (!tab) return;
    var url = tab.url || '';
    var host = '';
    try { host = new URL(url).hostname; } catch (_) { host = tab.host || url; }
    var isHttps = /^https:/i.test(url);
    var isHttp = /^http:/i.test(url);
    var isInternal = /^kiwi:|^about:/i.test(url);
    var isFile = /^file:/i.test(url);
    var title = isHttps ? 'Connection is secure' : (isHttp ? 'Not secure' : 'Site info');
    var icon = isHttps ? 'lock' : (isHttp ? 'warning' : (tab && tab.isPrivate ? 'incognito' : 'info'));
    var detail;
    if (isInternal) {
      detail = 'This is a built-in Kiwi page.';
    } else if (isFile) {
      detail = 'This page was loaded from a local file.';
    } else if (isHttps) {
      detail = 'This site uses HTTPS. Kiwi uses the system WebView2 certificate checks, but it does not show a full certificate viewer.';
    } else if (isHttp) {
      detail = 'This site does not use HTTPS. Information you send can be seen by others on the network.';
    } else {
      detail = 'Kiwi cannot show detailed security information for this page.';
    }
    var permSummary = 'No saved site permissions.';
    // show known permissions for this origin if loaded in settings state? fallback generic
    var items = [];
    items.push({ html: '<div class="menu-heading">' + K.esc(host || 'This page') + '</div>' });
    items.push({ html: '<div style="padding:8px 12px 10px;max-width:320px;font-size:12px;line-height:1.45;color:var(--ink-2);">' + K.esc(detail) + '</div>' });
    items.push({ sep: true });
    items.push({ id: 'permissions', label: 'Site permissions...', icon: 'lock' });
    items.push({ id: 'cookies', label: 'Cookies...', icon: 'cookie' });
    items.push({ id: 'settings', label: 'Privacy settings...', icon: 'shield' });
    openMenu({
      id: 'site-info-menu',
      anchor: anchor || document.getElementById('siteIcon'),
      items: items,
      handlers: {
        permissions: function () { K.openSettings('permissions'); },
        cookies: function () { K.openSettings('cookies'); },
        settings: function () { K.openSettings('privacy'); }
      }
    });
  };

  // ==================================================================
  // Keyboard shortcuts sheet
  // ==================================================================
  var SHORTCUTS = [
    ['New tab', 'Ctrl+T'],
    ['New private tab', 'Ctrl+Shift+N'],
    ['Close tab', 'Ctrl+W'],
    ['Reopen closed tab', 'Ctrl+Shift+T'],
    ['Next / previous tab', 'Ctrl+Tab / Ctrl+Shift+Tab'],
    ['Switch to tab 1-8', 'Ctrl+1 ... Ctrl+8'],
    ['Switch to last tab', 'Ctrl+9'],
    ['Focus address bar', 'Ctrl+L / Alt+D'],
    ['Reload', 'Ctrl+R / F5'],
    ['Hard reload', 'Ctrl+Shift+R'],
    ['Back / forward', 'Alt+Left / Alt+Right'],
    ['Home', 'Alt+Home'],
    ['Stop loading', 'Esc'],
    ['Find on page', 'Ctrl+F / F3'],
    ['Zoom in / out / reset', 'Ctrl++ / Ctrl+- / Ctrl+0'],
    ['Print', 'Ctrl+P'],
    ['Full screen', 'F11'],
    ['Developer tools', 'F12'],
    ['Bookmark this page', 'Ctrl+D'],
    ['Bookmarks bar', 'Ctrl+B'],
    ['Bookmark manager', 'Ctrl+Shift+O'],
    ['History', 'Ctrl+H'],
    ['Downloads', 'Ctrl+J'],
    ['Settings', 'Ctrl+,'],
    ['Clear browsing data', 'Ctrl+Shift+Delete']
  ];

  function keysHtml(spec) {
    var tokens = spec.split(' ');
    return tokens.map(function (tok) {
      if (tok === '/' || tok === '...') return '<span>' + K.esc(tok) + '</span>';
      var parts = tok.split('+').filter(Boolean);
      if (tok.slice(-1) === '+' && parts.length === 1) parts.push('+');
      return '<span class="sc-combo">' + parts.map(function (p) { return '<kbd>' + K.esc(p) + '</kbd>'; }).join('') + '</span>';
    }).join('');
  }

  function shortcutsHtml() {
    return '<div class="ov-scrim"></div>' +
      '<div class="shortcut-card" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">' +
      '<div class="shortcut-head"><h3>Keyboard shortcuts</h3>' +
      '<button type="button" class="icon-close" data-close-sheet="1" aria-label="Close">' + K.svg('close', 16) + '</button></div>' +
      '<div class="shortcut-grid">' +
      SHORTCUTS.map(function (row) {
        return '<div class="shortcut-row"><span>' + K.esc(row[0]) + '</span><span class="shortcut-keys">' + keysHtml(row[1]) + '</span></div>';
      }).join('') +
      '</div></div>';
  }

  K.openShortcuts = function (keepBelow) {
    var entry = null;
    var build = function () {
      entry = K.pushOverlay({
        id: 'shortcuts',
        className: 'ov-shortcuts',
        html: shortcutsHtml(),
        closeOnScrim: true,
        onMount: function (layer) {
          layer.addEventListener('click', function (e) {
            if (e.target.closest && e.target.closest('[data-close-sheet]')) K.closeOverlay(entry, true);
          });
        }
      });
    };
    if (keepBelow) build(); else K.replaceOverlays(build);
  };

  // ==================================================================
  // Permission prompts
  // ==================================================================
  var PERM_META = {
    microphone: { what: 'use your microphone', icon: 'mic', detail: 'The site can record audio from your microphone.' },
    camera: { what: 'use your camera', icon: 'camera', detail: 'The site can take photos or record video from your camera.' },
    geolocation: { what: 'know your location', icon: 'pin', detail: 'The site will receive an estimate of your location.' },
    notifications: { what: 'send you notifications', icon: 'bell', detail: 'The site can show notifications while Kiwi is open.' },
    sensors: { what: 'use motion and light sensors', icon: 'compass', detail: 'The site can read device motion and ambient light.' },
    clipboard: { what: 'read your clipboard', icon: 'clipboard', detail: 'The site can see text currently on your clipboard.' },
    automatic_downloads: { what: 'download multiple files', icon: 'download', detail: 'The site is asking to save several files.' },
    file_edit: { what: 'edit files you choose', icon: 'file', detail: 'The site can read and write files you select.' },
    autoplay: { what: 'play media automatically', icon: 'play', detail: 'The site is asking to start media without a click.' },
    fonts: { what: 'use local fonts', icon: 'file', detail: 'The site is asking to access fonts installed on this PC.' },
    midi: { what: 'use MIDI devices', icon: 'sliders', detail: 'The site is asking for access to MIDI music devices.' },
    window_management: { what: 'manage windows on your displays', icon: 'monitor', detail: 'The site is asking for access to windows on your screens.' },
    unknown: { what: 'use a browser feature', icon: 'shield', detail: 'This site is requesting an unrecognised permission.' }
  };

  var permEntry = null;

  function permHtml(p, count) {
    var meta = PERM_META[p.kindKey] || PERM_META.unknown;
    var host = p.origin || 'This site';
    var html = '<div class="ov-scrim"></div>' +
      '<div class="perm-card" role="alertdialog" aria-modal="true" aria-labelledby="permTitle">' +
      '<div class="confirm-ico">' + K.svg(meta.icon, 21) + '</div>' +
      '<h3 id="permTitle">Allow ' + K.esc(host) + ' to ' + K.esc(meta.what) + '?</h3>' +
      '<p>' + K.esc(meta.detail) + '</p>' +
      '<div class="perm-origin">' + K.svg('lock', 13) + '<span>' + K.esc(p.origin || '') + '</span></div>';
    if (p.canRemember) {
      html += '<label class="perm-remember"><input type="checkbox" data-perm-remember checked>' +
        '<span>Remember for this site</span></label>';
    } else {
      html += '<div class="perm-count">Private tab \u2014 this choice applies once.</div>';
    }
    html += '<div class="perm-actions">' +
      '<button type="button" class="btn ghost" data-perm="deny" data-autofocus>Block</button>' +
      '<button type="button" class="btn primary" data-perm="allow">Allow</button>' +
      '</div>';
    if (count > 1) html += '<div class="perm-count">' + (count - 1) + ' more request' + (count > 2 ? 's are' : ' is') + ' waiting</div>';
    html += '</div>';
    return html;
  }

  function handlePermClick(entry, e) {
    var p = entry.data.pending;
    if (!p) return;
    var btn = e.target.closest ? e.target.closest('[data-perm]') : null;
    if (!btn || btn.disabled) return;
    if (entry.data.respondedFor === p.id) return;
    entry.data.respondedFor = p.id;
    var decision = btn.getAttribute('data-perm') === 'allow' ? 'allow' : 'deny';
    var rememberEl = entry.layer.querySelector('[data-perm-remember]');
    var remember = !!(p.canRemember && rememberEl && rememberEl.checked);
    var buttons = entry.layer.querySelectorAll('[data-perm]');
    for (var i = 0; i < buttons.length; i++) buttons[i].disabled = true;
    K.send({ cmd: 'permissions:respond', id: p.id, decision: decision, remember: remember });
  }

  function respondDeny(entry) {
    var p = entry && entry.data && entry.data.pending;
    if (!p || entry.data.respondedFor === p.id) return;
    entry.data.respondedFor = p.id;
    var buttons = entry.layer.querySelectorAll('[data-perm]');
    for (var i = 0; i < buttons.length; i++) buttons[i].disabled = true;
    K.send({ cmd: 'permissions:respond', id: p.id, decision: 'deny', remember: false });
  }

  function syncPermission(s) {
    var p = s.pendingPermission;
    if (!p) {
      if (permEntry) {
        var old = permEntry;
        permEntry = null;
        K.closeOverlay(old, false);
      }
      return;
    }
    var count = s.pendingPermissionCount || 1;
    if (permEntry && K.overlayStack.indexOf(permEntry) >= 0) {
      if (permEntry.data.id !== p.id) {
        permEntry.data.id = p.id;
        permEntry.data.respondedFor = 0;
        permEntry.data.pending = p;
        permEntry.layer.innerHTML = permHtml(p, count);
      } else {
        permEntry.data.pending = p;
      }
      return;
    }
    var created = null;
    created = K.pushOverlay({
      id: 'permission',
      className: 'ov-perm',
      html: permHtml(p, count),
      closeOnScrim: false,
      onEscape: function () { respondDeny(created); },
      onClose: function () { if (permEntry === created) permEntry = null; },
      onMount: function (layer, entry) {
        entry.data.pending = p;
        entry.data.id = p.id;
        entry.data.respondedFor = 0;
        layer.addEventListener('click', function (e) { handlePermClick(entry, e); });
      }
    });
    permEntry = created;
  }

  K.stateListeners.push(function (s) {
    syncPermission(s);
    // Live zoom label while the app menu is open.
    var top = K.topOverlay();
    if (top && top.id === 'app-menu') {
      var z = top.layer.querySelector('.z-val');
      if (z) {
        var t = K.activeTab(s);
        z.textContent = Math.round(((t && t.zoom) || 1) * 100) + '%';
      }
    }
  });
})();
