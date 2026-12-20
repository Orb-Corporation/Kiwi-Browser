/* Kiwi settings data panes: stored cookies and remembered site permissions. */
(function () {
  'use strict';
  var K = window.__K;
  if (!K) return;

  var PERM_LABELS = {
    microphone: 'Microphone', camera: 'Camera', geolocation: 'Location',
    notifications: 'Notifications', sensors: 'Motion & light sensors',
    clipboard: 'Clipboard', automatic_downloads: 'Automatic downloads',
    file_edit: 'File editing', autoplay: 'Autoplay', fonts: 'Local fonts',
    midi: 'MIDI devices', window_management: 'Window management', unknown: 'Other'
  };

  function esc(s) { return K.esc(s); }
  function svg(n, s) { return K.svg(n, s || 16); }

  function isOpen(c) {
    return !!(c && c.entry && K.overlayStack.indexOf(c.entry) >= 0);
  }

  function noteBox(html, warn) {
    return '<div class="note' + (warn ? ' warn' : '') + '">' + svg(warn ? 'warning' : 'shield', 17) + '<div>' + html + '</div></div>';
  }

  // ==================================================================
  // Cookies pane
  // ==================================================================
  function paneCookies() {
    return '<div class="pane">' +
      '<h3 class="pane-title">Cookies</h3>' +
      '<p class="pane-desc">Cookies stored by the normal profile. Private tabs use a separate temporary session.</p>' +
      '<div class="list-tools">' +
      '<div class="input-wrap"><input class="input sm" type="text" data-cookie-search placeholder="Filter by site or cookie name" aria-label="Filter cookies" spellcheck="false" autocomplete="off"></div>' +
      '<button class="btn small" type="button" data-cookie-refresh title="Reload the cookie list">' + svg('refresh', 14) + ' Refresh</button>' +
      '<button class="btn small danger-outline" type="button" data-cookie-clear>' + svg('trash', 14) + ' Clear all</button>' +
      '</div>' +
      '<div data-cookie-body></div>' +
      noteBox('Deleting a cookie signs you out of that site. Private-tab cookies never appear here.') +
      '</div>';
  }

  function renderCookieBody(c) {
    if (!c || c.section !== 'cookies') return;
    var body = c.layer.querySelector('[data-cookie-body]');
    if (!body) return;
    var d = c.data;
    var clearBtn = c.layer.querySelector('[data-cookie-clear]');
    var refreshBtn = c.layer.querySelector('[data-cookie-refresh]');
    if (clearBtn) clearBtn.disabled = d.cookiesLoading || !(d.cookies && d.cookies.length);
    if (refreshBtn) refreshBtn.disabled = d.cookiesLoading;

    if (d.cookiesLoading) {
      body.innerHTML = '<div class="data-loading">Reading cookies...</div>';
      return;
    }
    if (d.cookiesError) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + svg('warning', 22) + '</div>' +
        '<strong>Cookies are unavailable</strong><span>' + esc(d.cookiesError) + '</span>' +
        '<button class="btn small" type="button" data-cookie-refresh>Try again</button></div>';
      return;
    }
    var all = d.cookies || [];
    if (!all.length) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + svg('cookie', 22) + '</div>' +
        '<strong>No cookies stored</strong><span>Cookies from sites you sign in to appear here.</span></div>';
      return;
    }
    var q = d.cookieQuery.trim().toLowerCase();
    var filtered = [];
    all.forEach(function (cookie, index) {
      if (!q || String(cookie.domain || '').toLowerCase().indexOf(q) >= 0 || String(cookie.name || '').toLowerCase().indexOf(q) >= 0) {
        filtered.push({ c: cookie, i: index });
      }
    });
    if (!filtered.length) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + svg('search', 22) + '</div>' +
        '<strong>No matching cookies</strong><span>Nothing matches "' + esc(d.cookieQuery.trim()) + '".</span></div>';
      return;
    }
    var MAX = 200;
    var shown = filtered.slice(0, MAX);
    var html = '<div class="data-list">' + shown.map(function (x) {
      var ck = x.c;
      var flags = [];
      if (ck.secure) flags.push('Secure');
      if (ck.http_only) flags.push('HttpOnly');
      if (ck.same_site && ck.same_site !== 'None') flags.push('SameSite=' + ck.same_site);
      var expires = 'Session';
      if (!ck.session && ck.expires > 0 && ck.expires * 1000 < 253402300799000) {
        expires = 'Expires ' + K.fmtDate(ck.expires * 1000);
      }
      var meta = String(ck.domain || '') + (ck.path || '/') + ' \u00b7 ' + expires + (flags.length ? ' \u00b7 ' + flags.join(' \u00b7 ') : '');
      var domainLabel = String(ck.domain || '').replace(/^\./, '');
      return '<div class="data-row">' +
        '<div class="row-ico">' + esc(K.letterFor(domainLabel, 'C')) + '</div>' +
        '<div class="data-main"><div class="data-name">' + esc(ck.name || '(unnamed)') + '</div>' +
        '<div class="data-meta">' + esc(meta) + '</div>' +
        (ck.value ? '<div class="data-val" title="' + esc(ck.value) + '">' + esc(ck.value) + '</div>' : '') +
        '</div>' +
        '<button type="button" class="row-btn danger" data-cookie-del="' + x.i + '" title="Delete cookie" aria-label="Delete cookie ' + esc(ck.name || '') + '">' + svg('trash', 15) + '</button>' +
        '</div>';
    }).join('') + '</div>';
    if (filtered.length > shown.length) {
      html += '<div class="note" style="margin-top:10px">' + svg('info', 16) + '<div>Showing the first ' + shown.length + ' of ' + filtered.length +
        ' cookies. Use the filter box to narrow the list.</div></div>';
    }
    body.innerHTML = html;
  }

  function loadCookies(c) {
    if (!c) return;
    var d = c.data;
    if (d.cookiesLoading) return;
    d.cookiesLoading = true;
    d.cookiesError = '';
    if (c.section === 'cookies') renderCookieBody(c);
    K.request('cookies:list', {}).then(function (data) {
      if (!isOpen(c)) return;
      d.cookies = Array.isArray(data.cookies) ? data.cookies : [];
      d.cookiesLoading = false;
      if (c.section === 'cookies') renderCookieBody(c);
    }, function (err) {
      if (!isOpen(c)) return;
      d.cookiesLoading = false;
      d.cookiesError = err.message || 'Could not read cookies.';
      if (c.section === 'cookies') renderCookieBody(c);
    });
  }

  function onCookieClick(c, e, t) {
    if (t.closest('[data-cookie-refresh]')) {
      loadCookies(c);
      return true;
    }
    if (t.closest('[data-cookie-clear]')) {
      K.confirm({
        title: 'Clear all cookies?',
        message: 'Delete every cookie stored by the normal profile? This signs you out of most sites. Bookmarks, history and settings are kept.',
        okLabel: 'Clear all cookies', danger: true, icon: 'cookie'
      }).then(function (ok) {
        if (!ok || !isOpen(c) || c.section !== 'cookies') return;
        K.request('cookies:clear_all', {}).then(function () {
          if (!isOpen(c)) return;
          c.data.cookies = [];
          K.toast('All cookies cleared', 'success');
          loadCookies(c);
        }, function (err) {
          K.toast(err.message || 'Could not clear cookies.', 'error');
        });
      });
      return true;
    }
    var del = t.closest('[data-cookie-del]');
    if (del) {
      var idx = Number(del.getAttribute('data-cookie-del'));
      var list = c.data.cookies || [];
      var ck = list[idx];
      if (!ck) return true;
      del.disabled = true;
      K.request('cookies:delete', { name: ck.name, domain: ck.domain, path: ck.path || '/' }).then(function () {
        if (!isOpen(c)) return;
        var pos = (c.data.cookies || []).indexOf(ck);
        if (pos >= 0) c.data.cookies.splice(pos, 1);
        if (c.section === 'cookies') renderCookieBody(c);
      }, function (err) {
        del.disabled = false;
        K.toast(err.message || 'Could not delete that cookie.', 'warn');
      });
      return true;
    }
    return false;
  }

  // ==================================================================
  // Permissions pane
  // ==================================================================
  function panePermissions() {
    return '<div class="pane">' +
      '<h3 class="pane-title">Site permissions</h3>' +
      '<p class="pane-desc">Choices remembered for websites. Resetting makes a site ask again.</p>' +
      '<div class="list-tools">' +
      '<span style="flex:1"></span>' +
      '<button class="btn small" type="button" data-perm-refresh title="Reload saved permissions">' + svg('refresh', 14) + ' Refresh</button>' +
      '<button class="btn small danger-outline" type="button" data-perm-reset-all>' + svg('trash', 14) + ' Reset all</button>' +
      '</div>' +
      '<div data-perm-body></div>' +
      noteBox('When a site asks for your camera, microphone, location or notifications, Kiwi asks you to <strong>Allow</strong> or <strong>Block</strong>. Private tabs never remember choices.') +
      '</div>';
  }

  function renderPermBody(c) {
    if (!c || c.section !== 'permissions') return;
    var body = c.layer.querySelector('[data-perm-body]');
    if (!body) return;
    var d = c.data;
    var resetAll = c.layer.querySelector('[data-perm-reset-all]');
    if (resetAll) resetAll.disabled = d.permsLoading || !(d.perms && d.perms.length);
    var refreshBtn = c.layer.querySelector('[data-perm-refresh]');
    if (refreshBtn) refreshBtn.disabled = d.permsLoading;

    if (d.permsLoading) {
      body.innerHTML = '<div class="data-loading">Reading saved permissions...</div>';
      return;
    }
    if (d.permsError) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + svg('warning', 22) + '</div>' +
        '<strong>Permissions are unavailable</strong><span>' + esc(d.permsError) + '</span>' +
        '<button class="btn small" type="button" data-perm-refresh>Try again</button></div>';
      return;
    }
    var list = d.perms || [];
    if (!list.length) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + svg('lock', 22) + '</div>' +
        '<strong>No saved site permissions</strong><span>Choices you tick "Remember for this site" on appear here.</span></div>';
      return;
    }
    body.innerHTML = '<div class="data-list">' + list.map(function (p, index) {
      var label = PERM_LABELS[p.kind_key] || PERM_LABELS.unknown;
      var allowed = p.state === 'allow';
      return '<div class="data-row">' +
        '<div class="row-ico">' + esc(K.letterFor(label)) + '</div>' +
        '<div class="data-main"><div class="data-name">' + esc(label) + '</div>' +
        '<div class="data-meta">' + esc(p.origin || '') + '</div></div>' +
        '<span class="tag ' + (allowed ? 'ok' : 'warn') + '">' + (allowed ? 'Allowed' : 'Blocked') + '</span>' +
        '<button type="button" class="btn small ghost" data-perm-reset="' + index + '">Reset</button>' +
        '</div>';
    }).join('') + '</div>';
  }

  function loadPermissions(c) {
    if (!c) return;
    var d = c.data;
    if (d.permsLoading) return;
    d.permsLoading = true;
    d.permsError = '';
    if (c.section === 'permissions') renderPermBody(c);
    K.request('permissions:list', {}).then(function (data) {
      if (!isOpen(c)) return;
      d.perms = Array.isArray(data.permissions) ? data.permissions : [];
      d.permsLoading = false;
      if (c.section === 'permissions') renderPermBody(c);
    }, function (err) {
      if (!isOpen(c)) return;
      d.permsLoading = false;
      d.permsError = err.message || 'Could not read saved permissions.';
      if (c.section === 'permissions') renderPermBody(c);
    });
  }

  function onPermClick(c, e, t) {
    if (t.closest('[data-perm-refresh]')) {
      loadPermissions(c);
      return true;
    }
    var single = t.closest('[data-perm-reset]');
    if (single) {
      var idx = Number(single.getAttribute('data-perm-reset'));
      var item = (c.data.perms || [])[idx];
      if (!item) return true;
      single.disabled = true;
      K.request('permissions:reset', { kind: item.kind, origin: item.origin }).then(function () {
        if (!isOpen(c)) return;
        K.toast('Permission reset - the site will ask again.', 'info');
        loadPermissions(c);
      }, function (err) {
        single.disabled = false;
        K.toast(err.message || 'Could not reset that permission.', 'warn');
      });
      return true;
    }
    if (t.closest('[data-perm-reset-all]')) {
      var list = (c.data.perms || []).slice();
      if (!list.length) return true;
      K.confirm({
        title: 'Reset all site permissions?',
        message: 'Every remembered permission will be forgotten. Sites will ask again when they need access.',
        okLabel: 'Reset all', danger: true, icon: 'lock'
      }).then(function (ok) {
        if (!ok || !isOpen(c) || c.section !== 'permissions') return;
        var btn = c.layer.querySelector('[data-perm-reset-all]');
        if (btn) btn.disabled = true;
        Promise.all(list.map(function (p) {
          return K.request('permissions:reset', { kind: p.kind, origin: p.origin });
        })).then(function () {
          if (!isOpen(c)) return;
          K.toast('Site permissions reset', 'success');
          loadPermissions(c);
        }, function (err) {
          if (!isOpen(c)) return;
          K.toast(err.message || 'Some permissions could not be reset.', 'warn');
          loadPermissions(c);
        });
      });
      return true;
    }
    return false;
  }

  // ==================================================================
  // Extensions pane (best-effort WebView2 runtime support)
  // ==================================================================
  function paneExtensions() {
    return '<div class="pane">' +
      '<h3 class="pane-title">Extensions</h3>' +
      '<p class="pane-desc">Load unpacked browser extensions into the normal Kiwi profile. This uses WebView2 extension support when available.</p>' +
      '<div class="setting-card">' +
      '<div class="field">' +
      '<span class="set-label">Unpacked extension folder</span>' +
      '<span class="set-desc">Choose a folder that contains a manifest.json file.</span>' +
      '<div class="field-row">' +
      '<input class="input" type="text" data-ext-path placeholder="C:\\path\\to\\extension-folder" spellcheck="false" autocomplete="off" aria-label="Extension folder path">' +
      '<button class="btn small primary" type="button" data-ext-install>Install</button>' +
      '<button class="btn small" type="button" data-ext-refresh title="Reload the extension list">' + svg('refresh', 14) + ' Refresh</button>' +
      '</div></div></div>' +
      '<div data-ext-body></div>' +
      noteBox('<strong>Limitations.</strong> Kiwi can install/load unpacked extensions and enable/disable/remove them. There is no Chrome Web Store, no extension permissions UI, and support depends on the installed WebView2 runtime. Extensions can affect privacy and security.', true) +
      '</div>';
  }

  function renderExtBody(c) {
    if (!c || c.section !== 'extensions') return;
    var body = c.layer.querySelector('[data-ext-body]');
    if (!body) return;
    var d = c.data;
    if (d.extLoading) {
      body.innerHTML = '<div class="data-loading">Loading extensions...</div>';
      return;
    }
    if (d.extError) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + svg('puzzle', 22) + '</div>' +
        '<strong>Extensions unavailable</strong><span>' + esc(d.extError) + '</span>' +
        '<button class="btn small" type="button" data-ext-refresh>Try again</button></div>';
      return;
    }
    var list = d.extensions || [];
    if (!list.length) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">' + svg('puzzle', 22) + '</div>' +
        '<strong>No extensions installed</strong><span>Install an unpacked extension folder to add it to Kiwi.</span></div>';
      return;
    }
    body.innerHTML = '<div class="data-list">' + list.map(function (x) {
      return '<div class="data-item"><div class="data-ico">' + svg('puzzle', 16) + '</div>' +
        '<div class="data-main"><div class="data-name">' + esc(x.name || 'Extension') + '</div>' +
        '<div class="data-sub">' + esc(x.id || '') + ' <span class="perm-state ' + (x.enabled ? 'allow' : 'block') + '">' + (x.enabled ? 'Enabled' : 'Disabled') + '</span></div></div>' +
        '<div class="data-meta">' +
        '<button class="btn small ghost" type="button" data-ext-toggle="' + esc(x.id || '') + '" data-ext-enabled="' + (x.enabled ? '1' : '0') + '">' + (x.enabled ? 'Disable' : 'Enable') + '</button>' +
        '<button class="btn small danger" type="button" data-ext-remove="' + esc(x.id || '') + '">Remove</button>' +
        '</div></div>';
    }).join('') + '</div>';
  }

  function loadExtensions(c) {
    if (!c) return;
    c.data.extLoading = true;
    c.data.extError = '';
    renderExtBody(c);
    K.request('extensions:list', {}).then(function (data) {
      if (!isOpen(c)) return;
      c.data.extLoading = false;
      c.data.extError = '';
      c.data.extensions = data.extensions || [];
      renderExtBody(c);
    }, function (err) {
      if (!isOpen(c)) return;
      c.data.extLoading = false;
      c.data.extensions = [];
      c.data.extError = err.message || 'Extensions could not be loaded.';
      renderExtBody(c);
    });
  }

  function onExtClick(c, e, t) {
    var install = t.closest('[data-ext-install]');
    if (install) {
      var inp = c.layer.querySelector('[data-ext-path]');
      var path = inp ? inp.value.trim() : '';
      if (!path) { K.toast('Enter an unpacked extension folder path.', 'warn'); if (inp) inp.focus(); return true; }
      install.disabled = true;
      K.request('extensions:install', { path: path }).then(function () {
        if (!isOpen(c)) return;
        install.disabled = false;
        if (inp) inp.value = '';
        K.toast('Extension installed.', 'success');
        loadExtensions(c);
      }, function (err) {
        if (!isOpen(c)) return;
        install.disabled = false;
        K.toast(err.message || 'Could not install extension.', 'warn');
      });
      return true;
    }
    var refresh = t.closest('[data-ext-refresh]');
    if (refresh) { loadExtensions(c); return true; }
    var toggle = t.closest('[data-ext-toggle]');
    if (toggle) {
      var id = toggle.getAttribute('data-ext-toggle') || '';
      var enabled = toggle.getAttribute('data-ext-enabled') === '1';
      toggle.disabled = true;
      K.request('extensions:set_enabled', { id: id, enabled: !enabled }).then(function () {
        if (!isOpen(c)) return;
        K.toast(enabled ? 'Extension disabled.' : 'Extension enabled.', 'success');
        loadExtensions(c);
      }, function (err) {
        if (!isOpen(c)) return;
        toggle.disabled = false;
        K.toast(err.message || 'Could not update extension.', 'warn');
      });
      return true;
    }
    var remove = t.closest('[data-ext-remove]');
    if (remove) {
      var rid = remove.getAttribute('data-ext-remove') || '';
      K.confirm({ title: 'Remove extension?', message: 'This removes the extension from Kiwi. The original folder on disk is not deleted.', okLabel: 'Remove', danger: true, icon: 'trash' }).then(function (ok) {
        if (!ok || !isOpen(c)) return;
        remove.disabled = true;
        K.request('extensions:remove', { id: rid }).then(function () {
          if (!isOpen(c)) return;
          K.toast('Extension removed.', 'success');
          loadExtensions(c);
        }, function (err) {
          if (!isOpen(c)) return;
          remove.disabled = false;
          K.toast(err.message || 'Could not remove extension.', 'warn');
        });
      });
      return true;
    }
    return false;
  }

  // ==================================================================
  // Registration
  // ==================================================================
  var ext = K.settingsExt = K.settingsExt || { panes: {}, onOpen: {}, sync: {} };
  ext.panes.cookies = paneCookies;
  ext.panes.permissions = panePermissions;
  ext.panes.extensions = paneExtensions;
  ext.onOpen.cookies = function (c) { loadCookies(c); };
  ext.onOpen.permissions = function (c) { loadPermissions(c); };
  ext.onOpen.extensions = function (c) { loadExtensions(c); };
  ext.sync.cookies = function (c) {
    var inp = c.layer.querySelector('[data-cookie-search]');
    if (inp && document.activeElement !== inp && inp.value !== c.data.cookieQuery) inp.value = c.data.cookieQuery;
  };
  ext.onClick = function (c, e, t) {
    if (!c || !t || !t.closest) return false;
    if (c.section === 'cookies') return onCookieClick(c, e, t);
    if (c.section === 'permissions') return onPermClick(c, e, t);
    if (c.section === 'extensions') return onExtClick(c, e, t);
    return false;
  };
  ext.onInput = function (c, e, t) {
    if (!c || c.section !== 'cookies' || !t || !t.matches) return;
    if (t.matches('[data-cookie-search]')) {
      c.data.cookieQuery = t.value;
      renderCookieBody(c);
    }
  };
  ext.onPrivacyCleared = function (c) {
    if (!c) return;
    c.data.cookies = null;
    c.data.cookiesError = '';
  };
})();
