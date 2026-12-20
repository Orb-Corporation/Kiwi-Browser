/* Kiwi Start - internal new tab page.
   Data is pushed by the core via init(cfg). */
(function () {
  'use strict';

  function send(msg) {
    try { window.ipc.postMessage(JSON.stringify(msg)); } catch (_) {}
  }

  var IDEAS = [
    { title: 'Wikipedia', url: 'https://www.wikipedia.org/', host: 'wikipedia.org', letter: 'W' },
    { title: 'GitHub', url: 'https://github.com/', host: 'github.com', letter: 'G' },
    { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/', host: 'developer.mozilla.org', letter: 'M' },
    { title: 'Hacker News', url: 'https://news.ycombinator.com/', host: 'news.ycombinator.com', letter: 'H' },
    { title: 'Internet Archive', url: 'https://archive.org/', host: 'archive.org', letter: 'I' },
    { title: 'OpenStreetMap', url: 'https://www.openstreetmap.org/', host: 'openstreetmap.org', letter: 'O' }
  ];

  var $ = function (id) { return document.getElementById(id); };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function relTime(ts) {
    var diff = Date.now() - ts;
    if (!isFinite(diff) || diff < 0) return '';
    var m = Math.floor(diff / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    var d = Math.floor(h / 24);
    if (d < 7) return d + 'd ago';
    try { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch (_) { return ''; }
  }

  function updateClock() {
    var now = new Date();
    var time = '';
    var date = '';
    try { time = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); } catch (_) {}
    try { date = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }); } catch (_) {}
    $('clockText').textContent = date ? date + ' - ' + time : time;
  }

  function renderShortcuts(cfg) {
    var wrap = $('shortcutTiles');
    wrap.textContent = '';
    var items = [];
    var seen = {};
    function add(list) {
      for (var i = 0; i < list.length && items.length < 8; i++) {
        var it = list[i];
        if (!it || !it.url || seen[it.url]) continue;
        seen[it.url] = 1;
        items.push(it);
      }
    }
    add(Array.isArray(cfg.bookmarks) ? cfg.bookmarks : []);
    add(Array.isArray(cfg.topSites) ? cfg.topSites : []);
    if (!items.length) items = IDEAS.slice();
    items.forEach(function (it) {
      var btn = el('button', 'tile');
      btn.type = 'button';
      btn.title = it.url;
      var badge = el('span', 'tile-badge', (it.letter || (it.title || it.host || 'K').charAt(0) || 'K').toUpperCase());
      badge.setAttribute('aria-hidden', 'true');
      var meta = el('span', 'tile-meta');
      meta.appendChild(el('span', 'tile-title', it.title || it.host || it.url));
      meta.appendChild(el('span', 'tile-host', it.host || ''));
      btn.appendChild(badge);
      btn.appendChild(meta);
      btn.addEventListener('click', function () { send({ cmd: 'internal:open_url', url: it.url }); });
      wrap.appendChild(btn);
    });
  }

  function renderRecent(cfg) {
    var section = $('recentSection');
    var list = $('recentList');
    list.textContent = '';
    var recent = (!cfg.private && Array.isArray(cfg.recent)) ? cfg.recent : [];
    if (!recent.length) { section.hidden = true; return; }
    section.hidden = false;
    recent.forEach(function (r) {
      var btn = el('button', 'recent-item');
      btn.type = 'button';
      btn.title = r.url;
      var title = r.title || r.host || r.url;
      var letter = (title.replace(/^[^A-Za-z0-9]+/, '').charAt(0) || 'K').toUpperCase();
      var dot = el('span', 'recent-dot', letter);
      dot.setAttribute('aria-hidden', 'true');
      var text = el('span', 'recent-text');
      text.appendChild(el('span', 'recent-title', title));
      text.appendChild(el('span', 'recent-host', r.host || ''));
      btn.appendChild(dot);
      btn.appendChild(text);
      btn.appendChild(el('span', 'recent-time', relTime(r.visitedAt)));
      btn.addEventListener('click', function () { send({ cmd: 'internal:open_url', url: r.url }); });
      list.appendChild(btn);
    });
  }

  function init(cfg) {
    if (!cfg) return;
    var root = document.documentElement;
    root.setAttribute('data-theme', cfg.theme === 'dark' ? 'dark' : 'light');
    root.setAttribute('data-accent', cfg.accent || 'kiwi');
    root.setAttribute('data-style', cfg.style || 'paper');

    var providerName = (cfg.provider && cfg.provider.name) || 'Google';
    $('providerPill').textContent = providerName;
    $('searchHint').textContent = 'Search with ' + providerName + ' or enter an address.';
    $('searchInput').placeholder = 'Search with ' + providerName + ' or enter an address';
    $('privateBanner').hidden = !cfg.private;
    $('customizeBtn').hidden = cfg.canCustomize === false;

    renderShortcuts(cfg);
    renderRecent(cfg);
    updateClock();
  }

  $('searchForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var input = $('searchInput');
    var q = input.value.trim();
    if (!q) { input.focus(); return; }
    send({ cmd: 'internal:navigate', input: q });
  });
  $('searchInput').addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { this.value = ''; this.blur(); }
  });
  $('customizeBtn').addEventListener('click', function () {
    send({ cmd: 'internal:open_settings' });
  });

  window.__kiwiStart = { init: init };
  setInterval(updateClock, 20000);
  updateClock();
  send({ cmd: 'internal:ready' });
})();
