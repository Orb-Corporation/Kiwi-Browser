/* Kiwi settings sheet: shell, navigation and the main preference panes.
 * Cookies and site permissions panes are provided by chrome-settings-data.js.
 */
(function () {
  'use strict';
  var K = window.__K;
  if (!K) return;

  var SECTIONS = [
    { id: 'general', label: 'General', icon: 'sliders' },
    { id: 'appearance', label: 'Appearance', icon: 'palette' },
    { id: 'search', label: 'Search', icon: 'search' },
    { id: 'privacy', label: 'Privacy', icon: 'shield' },
    { id: 'cookies', label: 'Cookies', icon: 'cookie' },
    { id: 'permissions', label: 'Permissions', icon: 'lock' },
    { id: 'extensions', label: 'Extensions', icon: 'puzzle' },
    { id: 'downloads', label: 'Downloads', icon: 'download' },
    { id: 'about', label: 'About', icon: 'leaf' }
  ];

  var ACCENTS = [
    { id: 'kiwi', name: 'Kiwi', bg: 'linear-gradient(135deg,#a8d45c,#4f7a1a)' },
    { id: 'citrus', name: 'Citrus', bg: 'linear-gradient(135deg,#f2b86c,#c26a12)' },
    { id: 'ocean', name: 'Ocean', bg: 'linear-gradient(135deg,#7fc0e6,#1f6f9e)' },
    { id: 'berry', name: 'Berry', bg: 'linear-gradient(135deg,#e79abb,#a53a6a)' },
    { id: 'ember', name: 'Ember', bg: 'linear-gradient(135deg,#ee9a85,#b6462b)' },
    { id: 'slate', name: 'Slate', bg: 'linear-gradient(135deg,#b3bfcd,#55606e)' }
  ];

  var STYLES = [
    { id: 'paper', name: 'Paper', desc: 'Soft paper' },
    { id: 'grove', name: 'Grove', desc: 'Layered greens' },
    { id: 'sunrise', name: 'Sunrise', desc: 'Warm morning' },
    { id: 'midnight', name: 'Midnight', desc: 'Deep blue' }
  ];

  var TRACKING = [
    { id: 'none', name: 'Off', desc: 'No tracking prevention.' },
    { id: 'basic', name: 'Basic', desc: 'Blocks known harmful trackers.' },
    { id: 'balanced', name: 'Balanced', tag: 'Recommended', desc: 'Blocks trackers and cross-site tracking.' },
    { id: 'strict', name: 'Strict', desc: 'Blocks the most trackers; may break some sites.' }
  ];

  var cur = null;

  // ==================================================================
  // Small HTML builders
  // ==================================================================
  function toggleRow(label, desc, key, checked) {
    return '<div class="set-row"><div class="set-info"><span class="set-label">' + K.esc(label) + '</span>' +
      (desc ? '<span class="set-desc">' + K.esc(desc) + '</span>' : '') + '</div>' +
      '<div class="set-control"><label class="switch"><input type="checkbox" data-toggle="' + key + '"' +
      (checked ? ' checked' : '') + ' aria-label="' + K.esc(label) + '"><span class="track"><span class="thumb"></span></span></label></div></div>';
  }

  function seg(key, current, options) {
    return '<div class="seg" role="group">' + options.map(function (o) {
      var on = String(current) === String(o.value);
      return '<button type="button" data-opt="' + key + '" data-val="' + K.esc(o.value) + '" aria-pressed="' +
        (on ? 'true' : 'false') + '" class="' + (on ? 'active' : '') + '">' + K.esc(o.label) + '</button>';
    }).join('') + '</div>';
  }

  function noteBox(html, warn) {
    return '<div class="note' + (warn ? ' warn' : '') + '">' + K.svg(warn ? 'warning' : 'shield', 17) + '<div>' + html + '</div></div>';
  }

  // ==================================================================
  // Panes
  // ==================================================================
  function paneGeneral() {
    var st = K.state.settings;
    var sleepVal = String(st.sleep_minutes);
    var sleepOpts = [[5, 'After 5 minutes'], [15, 'After 15 minutes'], [30, 'After 30 minutes'], [60, 'After 1 hour'], [0, 'Never']];
    var hasSleep = sleepOpts.some(function (o) { return String(o[0]) === sleepVal; });
    var selectHtml = sleepOpts.concat(hasSleep ? [] : [[Number(sleepVal) || 0, 'After ' + sleepVal + ' minutes']]).map(function (o) {
      return '<option value="' + o[0] + '"' + (String(o[0]) === sleepVal ? ' selected' : '') + '>' + K.esc(o[1]) + '</option>';
    }).join('');
    return '<div class="pane">' +
      '<h3 class="pane-title">General</h3>' +
      '<p class="pane-desc">Start page, tabs, and general behavior.</p>' +

      '<div class="group-title">Homepage</div>' +
      '<div class="setting-card">' +
      '<div class="set-block">' +
      '<span class="set-label">Home button page</span>' +
      '<span class="set-desc">Leave empty to use the new tab page.</span>' +
      '<div class="field-row">' +
      '<input class="input" type="text" data-field="homepage" placeholder="New tab" spellcheck="false" autocomplete="off" value="' + K.esc(st.homepage || '') + '" aria-label="Homepage address">' +
      '<button class="btn primary small" type="button" data-save-field="homepage">Save</button>' +
      '<button class="btn ghost small" type="button" data-reset-field="homepage">Use new tab</button>' +
      '</div></div></div>' +

      '<div class="group-title">Tabs</div>' +
      '<div class="setting-card">' +
      '<div class="set-row"><div class="set-info"><span class="set-label">Sleep background tabs</span>' +
      '<span class="set-desc">Idle hidden tabs are suspended to free memory. Active, audible and private tabs stay loaded.</span></div>' +
      '<div class="set-control"><select class="input sm" data-select="sleep_minutes" aria-label="Sleep background tabs">' + selectHtml + '</select></div></div>' +
      toggleRow('Bookmarks bar', 'Toggle any time with Ctrl+B.', 'show_bookmarks_bar', !!st.show_bookmarks_bar) +
      '</div>' +

      '<div class="setting-card">' +
      '<div class="set-row"><div class="set-info"><span class="set-label">Keyboard shortcuts</span></div>' +
      '<div class="set-control"><button class="btn small" type="button" data-act="shortcuts">' + K.svg('keyboard', 15) + ' View shortcuts</button></div></div>' +
      '</div>' +
      '</div>';
  }

  function paneAppearance() {
    var st = K.state.settings;
    return '<div class="pane">' +
      '<h3 class="pane-title">Appearance</h3>' +
      '<p class="pane-desc">Theme, accent colour and spacing. Changes apply immediately.</p>' +

      '<div class="group-title">Theme &amp; colour</div>' +
      '<div class="setting-card">' +
      '<div class="set-row"><div class="set-info"><span class="set-label">Colour mode</span>' +
      '<span class="set-desc">System follows your Windows setting.</span></div>' +
      '<div class="set-control">' + seg('theme', st.theme, [{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]) + '</div></div>' +

      '<div class="set-row"><div class="set-info"><span class="set-label">Accent colour</span></div>' +
      '<div class="set-control"><div class="swatches">' + ACCENTS.map(function (a) {
        var on = st.accent === a.id;
        return '<button type="button" class="swatch' + (on ? ' active' : '') + '" data-opt="accent" data-val="' + a.id +
          '" style="background:' + a.bg + '" title="' + a.name + '" aria-label="' + a.name + ' accent" aria-pressed="' + on + '"></button>';
      }).join('') + '</div></div></div>' +

      '<div class="set-row"><div class="set-info"><span class="set-label">Toolbar density</span></div>' +
      '<div class="set-control">' + seg('density', st.density, [{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]) + '</div></div>' +
      '</div>' +

      '<div class="group-title">New tab background</div>' +
      '<div class="style-grid">' + STYLES.map(function (x) {
        var on = st.newtab_style === x.id;
        return '<button type="button" class="style-card' + (on ? ' active' : '') + '" data-opt="newtab_style" data-val="' + x.id + '" aria-pressed="' + on + '">' +
          '<span class="style-prev pv-' + x.id + '"></span><strong>' + x.name + '</strong><span>' + x.desc + '</span></button>';
      }).join('') + '</div>' +
      '</div>';
  }

  function paneSearch() {
    var s = K.state;
    var providers = s.providers || [];
    return '<div class="pane">' +
      '<h3 class="pane-title">Search</h3>' +
      '<p class="pane-desc">Used when you search from the address bar.</p>' +
      '<div class="provider-list" role="radiogroup" aria-label="Search engine">' + providers.map(function (p) {
        var on = s.settings.search_provider === p.id;
        return '<button type="button" class="provider-opt' + (on ? ' active' : '') + '" role="radio" aria-checked="' + on + '" data-opt="search_provider" data-val="' + K.esc(p.id) + '">' +
          '<span class="provider-radio" aria-hidden="true"></span>' +
          '<span class="provider-body"><span class="provider-name">' + K.esc(p.name) +
          (p.id === 'google' ? '<span class="tag ok">Default</span>' : '') + '</span>' +
          '<span class="provider-desc">' + K.esc(p.description) + '</span></span></button>';
      }).join('') + '</div>' +
      noteBox('<strong>Address bar suggestions are local.</strong> Suggestions come from bookmarks and history on this device. Kiwi does not send them to the search provider as you type.') +
      '</div>';
  }

  function panePrivacy() {
    var st = K.state.settings;
    return '<div class="pane">' +
      '<h3 class="pane-title">Privacy</h3>' +
      '<p class="pane-desc">Trackers, connections, and saved data. Private tabs use a temporary session on top of these settings.</p>' +

      '<div class="group-title">Tracking protection</div>' +
      '<div class="opt-grid">' + TRACKING.map(function (t) {
        var on = st.tracking_protection === t.id;
        return '<button type="button" class="opt-card' + (on ? ' active' : '') + '" data-opt="tracking_protection" data-val="' + t.id + '" aria-pressed="' + on + '">' +
          '<strong>' + t.name + (t.tag ? ' <span class="tag ok">' + t.tag + '</span>' : '') + '<span class="check">' + K.svg('check', 14) + '</span></strong>' +
          '<span>' + K.esc(t.desc) + '</span></button>';
      }).join('') + '</div>' +

      '<div class="group-title">Connections &amp; history</div>' +
      '<div class="setting-card">' +
      toggleRow('Always try HTTPS first', 'Typed addresses try https:// first and fall back to http:// if needed.', 'https_first', !!st.https_first) +
      toggleRow('Save browsing history', 'Private tabs never save history.', 'save_history', !!st.save_history) +
      toggleRow('Clear cookies when Kiwi exits', 'Applies to the normal profile.', 'clear_cookies_on_exit', !!st.clear_cookies_on_exit) +
      toggleRow('Family filter (basic)', 'Block common adult websites in normal and private tabs. This is a simple local list, not a complete parental-control system.', 'family_filter', !!st.family_filter) +
      toggleRow('Offer to save passwords', 'Allows WebView2 password save and autofill prompts. Passwords are managed by WebView2/system, not by Kiwi.', 'allow_password_autosave', !!st.allow_password_autosave) +
      '</div>' +

      '<div class="group-title">Clear browsing data</div>' +
      '<div class="setting-card">' +
      '<div class="check-list">' +
      '<label class="check-row"><input type="checkbox" data-clear="cache" checked> Cached files</label>' +
      '<label class="check-row"><input type="checkbox" data-clear="siteData" checked> Cookies &amp; site data</label>' +
      '<label class="check-row"><input type="checkbox" data-clear="history"> Browsing history</label>' +
      '</div>' +
      '<div class="field-row">' +
      '<button class="btn danger-outline small" type="button" data-act="clear-now">' + K.svg('trash', 14) + ' Clear selected...</button>' +
      '<span class="set-desc">Bookmarks, downloads and settings are kept.</span>' +
      '</div></div>' +

      noteBox('<strong>Private tabs.</strong> Private tabs use a temporary profile that is deleted when Kiwi exits. They do not save history, bookmarks, or download records.') +
      noteBox('<strong>Limitations.</strong> Tracking protection and the family filter use small built-in lists and cannot block everything. Private mode is not anonymity. Clearing site data signs you out of sites.', true) +
      noteBox('<strong>Password note.</strong> If enabled, password save/fill is handled by WebView2 on this device. Kiwi does not provide a password manager or sync.', true) +
      noteBox('<strong>Extensions.</strong> Kiwi can load unpacked extensions when your WebView2 runtime supports it. There is no store, no permissions UI, and extensions can affect privacy/security.', true) +
      '</div>';
  }

  function paneDownloads() {
    var s = K.state;
    var st = s.settings;
    return '<div class="pane">' +
      '<h3 class="pane-title">Downloads</h3>' +
      '<p class="pane-desc">Where files are saved and how risky files are handled.</p>' +

      '<div class="group-title">Save location</div>' +
      '<div class="setting-card">' +
      '<div class="set-block">' +
      '<span class="set-label">Downloads folder</span>' +
      '<span class="set-desc">Leave empty for the system Downloads folder.</span>' +
      '<div class="field-row">' +
      '<input class="input" type="text" data-field="downloads_dir" placeholder="System Downloads folder" spellcheck="false" autocomplete="off" value="' + K.esc(st.downloads_dir || '') + '" aria-label="Downloads folder path">' +
      '<button class="btn primary small" type="button" data-save-field="downloads_dir">Save</button>' +
      '<button class="btn ghost small" type="button" data-reset-field="downloads_dir">Use default</button>' +
      '</div>' +
      '<div class="set-desc">Current: <code class="path" data-effective-dir>' + K.esc(s.downloadsDir || '') + '</code></div>' +
      '<div class="field-row"><button class="btn small" type="button" data-act="open-downloads-folder">' + K.svg('folder', 14) + ' Open downloads folder</button></div>' +
      '</div></div>' +

      noteBox('<strong>Executable files are flagged.</strong> Files such as .exe, .msi, .bat, .cmd, .ps1, .js, .vbs, .scr, and .lnk are marked and ask before opening.', true) +
      noteBox('Pause and resume depend on the server. Private-tab downloads are shown for this session only and are not saved to history.') +
      '</div>';
  }

  function paneAbout() {
    var s = K.state;
    return '<div class="pane">' +
      '<div class="about-hero">' +
      '<div class="about-logo"><svg viewBox="0 0 32 32" width="42" height="42" aria-hidden="true">' +
      '<defs><linearGradient id="kgAbout" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--accent-bright)"/><stop offset="1" style="stop-color:var(--accent-deep)"/></linearGradient></defs>' +
      '<circle cx="16" cy="16" r="13.2" fill="url(#kgAbout)"/>' +
      '<ellipse cx="16" cy="16" rx="8.6" ry="6.8" fill="#f6f9ee" transform="rotate(-18 16 16)"/>' +
      '<ellipse cx="16" cy="16" rx="6.3" ry="4.8" fill="var(--accent-soft)" transform="rotate(-18 16 16)"/>' +
      '<path d="M9.4 21.2 22.3 11.4" stroke="#f6f9ee" stroke-width="1.2" stroke-linecap="round" opacity=".9"/>' +
      '<g fill="#2b2e1b"><ellipse cx="12.9" cy="15.8" rx=".72" ry="1" transform="rotate(-18 12.9 15.8)"/><ellipse cx="16" cy="14.9" rx=".72" ry="1" transform="rotate(-18 16 14.9)"/><ellipse cx="19.1" cy="14" rx=".72" ry="1" transform="rotate(-18 19.1 14)"/><ellipse cx="14.4" cy="17.8" rx=".72" ry="1" transform="rotate(-18 14.4 17.8)"/><ellipse cx="17.5" cy="16.9" rx=".72" ry="1" transform="rotate(-18 17.5 16.9)"/></g>' +
      '</svg></div>' +
      '<div><h3>Kiwi</h3><p>Version ' + K.esc(s.version || '') + ' \u00b7 Windows \u00b7 WebView2</p></div>' +
      '</div>' +

      '<div class="group-title">Runtime &amp; storage</div>' +
      '<div class="setting-card"><dl class="kv">' +
      '<dt>Version</dt><dd>' + K.esc(s.version || '') + '</dd>' +
      '<dt>Web engine</dt><dd>Microsoft Edge WebView2 ' + K.esc(s.runtimeVersion || '') + '</dd>' +
      '<dt>Platform</dt><dd>Windows</dd>' +
      '<dt>Data folder</dt><dd><code class="path">' + K.esc(s.dataDir || '') + '</code> <button class="btn small ghost" type="button" data-act="open-data-dir">Open</button></dd>' +
      '<dt>Downloads</dt><dd><code class="path">' + K.esc(s.downloadsDir || '') + '</code> <button class="btn small ghost" type="button" data-act="open-downloads-folder">Open</button></dd>' +
      '<dt>Local data</dt><dd>Settings, bookmarks, and history are stored locally and protected with Windows DPAPI for this user account.</dd>' +
      '</dl></div>' +

      '<div class="group-title">Privacy</div>' +
      noteBox('<ul><li>No Kiwi account, telemetry, or ads.</li>' +
        '<li>Private tabs use a temporary profile that is deleted on exit.</li>' +
        '<li>Search results are not modified by Kiwi.</li>' +
        '<li>Tracking protection and Family filter are basic built-in controls, not a full security suite.</li></ul>') +

      '<div class="setting-card">' +
      '<div class="set-row"><div class="set-info"><span class="set-label">Keyboard shortcuts</span></div>' +
      '<div class="set-control"><button class="btn small" type="button" data-act="shortcuts">' + K.svg('keyboard', 15) + ' View shortcuts</button></div></div>' +
      '<div class="set-row"><div class="set-info"><span class="set-label">Open-source software</span>' +
      '<span class="set-desc">wry, tao, webview2-com, windows-rs, serde, url and the Microsoft Edge WebView2 runtime.</span></div></div>' +
      '</div>' +
      '</div>';
  }

  var PANES = {
    general: paneGeneral,
    appearance: paneAppearance,
    search: paneSearch,
    privacy: panePrivacy,
    downloads: paneDownloads,
    about: paneAbout
  };

  // ==================================================================
  // Sheet lifecycle
  // ==================================================================
  function mainEl() { return cur ? cur.layer.querySelector('[data-main]') : null; }

  function switchSection(section) {
    if (!cur) return;
    var valid = SECTIONS.some(function (x) { return x.id === section; });
    if (!valid) section = 'general';
    cur.section = section;
    cur.layer.querySelectorAll('[data-nav-sec]').forEach(function (b) {
      var on = b.getAttribute('data-nav-sec') === section;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    var main = mainEl();
    if (!main) return;
    var html = '';
    if (PANES[section]) html = PANES[section]();
    else if (K.settingsExt && K.settingsExt.panes && K.settingsExt.panes[section]) html = K.settingsExt.panes[section](cur);
    main.innerHTML = html;
    main.scrollTop = 0;
    syncActivePane();
    if (K.settingsExt && K.settingsExt.onOpen && K.settingsExt.onOpen[section]) K.settingsExt.onOpen[section](cur);
  }

  function syncActivePane() {
    if (!cur || !K.state) return;
    var main = mainEl();
    if (!main) return;
    var st = K.state.settings;
    main.querySelectorAll('[data-opt]').forEach(function (el) {
      var k = el.getAttribute('data-opt');
      var v = el.getAttribute('data-val');
      var on = String(st[k]) === v;
      el.classList.toggle('active', on);
      if (el.hasAttribute('aria-pressed')) el.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (el.getAttribute('role') === 'radio') el.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    main.querySelectorAll('[data-toggle]').forEach(function (el) {
      var k = el.getAttribute('data-toggle');
      el.checked = !!st[k];
    });
    main.querySelectorAll('[data-select]').forEach(function (el) {
      var k = el.getAttribute('data-select');
      var v = String(st[k]);
      if (el.value !== v) {
        var found = false;
        for (var i = 0; i < el.options.length; i++) if (el.options[i].value === v) { found = true; break; }
        if (!found) {
          var opt = document.createElement('option');
          opt.value = v;
          opt.textContent = 'After ' + v + ' minutes';
          el.appendChild(opt);
        }
        el.value = v;
      }
    });
    main.querySelectorAll('[data-field]').forEach(function (el) {
      var k = el.getAttribute('data-field');
      if (document.activeElement !== el) el.value = st[k] || '';
    });
    main.querySelectorAll('[data-effective-dir]').forEach(function (el) {
      el.textContent = K.state.downloadsDir || '';
    });
    if (K.settingsExt && K.settingsExt.sync && K.settingsExt.sync[cur.section]) {
      K.settingsExt.sync[cur.section](cur);
    }
  }
  K.syncSettingsPane = syncActivePane;

  K.openSettings = function (section) {
    K.replaceOverlays(function () {
      var entry = null;
      entry = K.pushOverlay({
        id: 'settings',
        className: 'ov-settings',
        html: '<div class="ov-scrim"></div>' +
          '<div class="sheet" role="dialog" aria-modal="true" aria-label="Settings" tabindex="-1">' +
          '<div class="sheet-head"><h2>Settings</h2>' +
          '<span class="sheet-version">Kiwi ' + K.esc((K.state && K.state.version) || '') + '</span>' +
          '<button type="button" class="icon-close" data-set-close="1" aria-label="Close settings" title="Close (Esc)">' + K.svg('close', 16) + '</button></div>' +
          '<div class="sheet-body"><nav class="sheet-nav" data-nav aria-label="Settings sections"></nav>' +
          '<div class="sheet-main" data-main></div></div></div>',
        closeOnScrim: true,
        focusSel: '.sheet',
        onClose: function () {
          if (cur && cur.entry === entry) cur = null;
        },
        onMount: function (layer) {
          attachEvents(layer);
        }
      });
      cur = {
        entry: entry, layer: entry.layer, section: section || 'general',
        data: {
          cookies: null, cookiesLoading: false, cookiesError: '', cookieQuery: '',
          perms: null, permsLoading: false, permsError: ''
        }
      };
      entry.layer.querySelector('[data-nav]').innerHTML = SECTIONS.map(function (s) {
        return '<button type="button" class="nav-item" data-nav-sec="' + s.id + '">' + K.svg(s.icon, 17) + '<span>' + K.esc(s.label) + '</span></button>';
      }).join('');
    });
    if (!cur) return;
    switchSection(section || 'general');
  };

  // ==================================================================
  // Setting updates
  // ==================================================================
  function setSetting(key, value) {
    return K.request('settings:set', { key: key, value: value }).then(function () {
      return true;
    }, function (err) {
      K.toast(err.message || 'Could not save that setting.', 'warn');
      syncActivePane();
      return false;
    });
  }

  function saveField(key) {
    if (!cur) return;
    var input = mainEl().querySelector('[data-field="' + key + '"]');
    if (!input) return;
    var value = input.value.trim();
    K.request('settings:set', { key: key, value: value }).then(function () {
      if (key === 'homepage') K.toast('Homepage saved', 'success');
      else if (key === 'downloads_dir') {
        K.toast('Downloads folder saved', 'success');
        if (input) input.blur();
      }
      syncActivePane();
    }, function (err) {
      K.toast(err.message || 'Could not save that value.', 'warn');
      if (input && K.state) input.value = K.state.settings[key] || '';
    });
  }

  function resetField(key) {
    if (!cur) return;
    if (key === 'homepage') {
      K.request('settings:set', { key: 'homepage', value: '' }).then(function () {
        K.toast('Homepage reset to new tab', 'success');
        syncActivePane();
      }, function (err) { K.toast(err.message || 'Could not reset the homepage.', 'warn'); });
    } else if (key === 'downloads_dir') {
      K.request('settings:set', { key: 'downloads_dir', value: '' }).then(function () {
        K.toast('Using the default Downloads folder', 'success');
        syncActivePane();
      }, function (err) { K.toast(err.message || 'Could not reset the downloads folder.', 'warn'); });
    }
  }

  function chooseOption(opt) {
    var key = opt.getAttribute('data-opt');
    var val = opt.getAttribute('data-val');
    if (!key) return;
    var group = opt.parentElement;
    if (group) {
      group.querySelectorAll('[data-opt="' + key + '"]').forEach(function (b) {
        var on = b === opt;
        b.classList.toggle('active', on);
        if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', on ? 'true' : 'false');
        if (b.getAttribute('role') === 'radio') b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    var value = key === 'sleep_minutes' ? Number(val) : val;
    setSetting(key, value);
    if (key === 'theme' || key === 'accent' || key === 'density') {
      // Reflect the change on the chrome immediately; the core confirms with state.
      if (key === 'accent') document.documentElement.setAttribute('data-accent', val);
      if (key === 'density') document.documentElement.setAttribute('data-density', val);
    }
  }

  function doClearData() {
    if (!cur) return;
    var main = mainEl();
    var cache = main.querySelector('[data-clear="cache"]');
    var siteData = main.querySelector('[data-clear="siteData"]');
    var history = main.querySelector('[data-clear="history"]');
    var opts = {
      cache: !!(cache && cache.checked),
      siteData: !!(siteData && siteData.checked),
      history: !!(history && history.checked)
    };
    if (!opts.cache && !opts.siteData && !opts.history) {
      K.toast('Choose at least one kind of data to clear.', 'info');
      return;
    }
    var what = [];
    if (opts.cache) what.push('cached files');
    if (opts.siteData) what.push('cookies and site data');
    if (opts.history) what.push('browsing history');
    var message = 'Delete ' + what.join(', ') + ' from Kiwi?';
    if (opts.siteData) message += ' You may be signed out of some sites.';
    K.confirm({
      title: 'Clear browsing data?', message: message, okLabel: 'Clear data', danger: true, icon: 'trash'
    }).then(function (ok) {
      if (!ok || !cur) return;
      var btn = cur.layer.querySelector('[data-act="clear-now"]');
      if (btn) { btn.disabled = true; btn.textContent = 'Clearing...'; }
      K.request('privacy:clear', opts).then(function () {
        K.toast('Browsing data cleared', 'success');
        if (!cur) return;
        var b = cur.layer.querySelector('[data-act="clear-now"]');
        if (b) { b.disabled = false; b.innerHTML = K.svg('trash', 14) + ' Clear selected...'; }
        if (cur.section === 'privacy' && K.settingsExt && K.settingsExt.onPrivacyCleared) K.settingsExt.onPrivacyCleared(cur);
      }, function (err) {
        K.toast(err.message || 'Could not clear browsing data.', 'error');
        if (!cur) return;
        var b = cur.layer.querySelector('[data-act="clear-now"]');
        if (b) { b.disabled = false; b.innerHTML = K.svg('trash', 14) + ' Clear selected...'; }
      });
    });
  }

  // ==================================================================
  // Events (delegated on the sheet)
  // ==================================================================
  function attachEvents(layer) {
    layer.addEventListener('click', function (e) {
      if (!cur) return;
      var t = e.target;
      if (!t.closest) return;
      if (t.closest('[data-set-close]')) { K.closeOverlay(cur.entry, true); return; }
      var nav = t.closest('[data-nav-sec]');
      if (nav) { switchSection(nav.getAttribute('data-nav-sec')); return; }
      var opt = t.closest('[data-opt]');
      if (opt) { chooseOption(opt); return; }
      var save = t.closest('[data-save-field]');
      if (save) { saveField(save.getAttribute('data-save-field')); return; }
      var reset = t.closest('[data-reset-field]');
      if (reset) { resetField(reset.getAttribute('data-reset-field')); return; }
      var act = t.closest('[data-act]');
      if (act) {
        var a = act.getAttribute('data-act');
        if (a === 'shortcuts') { K.openShortcuts(true); return; }
        if (a === 'clear-now') { doClearData(); return; }
        if (a === 'open-downloads-folder') { K.send({ cmd: 'downloads:open_folder' }); return; }
        if (a === 'open-data-dir') { K.send({ cmd: 'app:open_data_dir' }); return; }
      }
      if (K.settingsExt && K.settingsExt.onClick) K.settingsExt.onClick(cur, e, t);
    });

    layer.addEventListener('change', function (e) {
      if (!cur) return;
      var t = e.target;
      if (!t.matches) return;
      if (t.matches('[data-toggle]')) {
        var key = t.getAttribute('data-toggle');
        setSetting(key, !!t.checked);
      } else if (t.matches('[data-select]')) {
        var sk = t.getAttribute('data-select');
        var v = Number(t.value);
        setSetting(sk, isNaN(v) ? 15 : v);
      } else if (K.settingsExt && K.settingsExt.onChange) {
        K.settingsExt.onChange(cur, e, t);
      }
    });

    layer.addEventListener('input', function (e) {
      if (!cur) return;
      if (K.settingsExt && K.settingsExt.onInput) K.settingsExt.onInput(cur, e, e.target);
    });

    layer.addEventListener('keydown', function (e) {
      if (!cur) return;
      var t = e.target;
      if (e.key === 'Enter' && t && t.matches && t.matches('[data-field]')) {
        e.preventDefault();
        saveField(t.getAttribute('data-field'));
        return;
      }
      if (K.settingsExt && K.settingsExt.onKeydown) K.settingsExt.onKeydown(cur, e, t);
    });
  }

  // Keep controls in sync when the core pushes new state.
  K.stateListeners.push(function () {
    if (cur) syncActivePane();
  });
})();
