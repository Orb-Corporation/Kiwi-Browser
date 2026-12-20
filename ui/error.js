/* Internal error page. Configuration is pushed by the Rust core. */
(function () {
  'use strict';
  function send(msg) {
    try { window.ipc.postMessage(JSON.stringify(msg)); } catch (_) {}
  }
  function friendlyTitle(cfg) {
    if (cfg.code === 13) return 'Couldn\u2019t find that address';
    if (cfg.code === 7) return 'The connection timed out';
    if (cfg.code === 6 || cfg.code === 12 || cfg.code === 11 || cfg.code === 10 || cfg.code === 9) return 'Couldn\u2019t reach this site';
    if (cfg.code >= 1 && cfg.code <= 5) return 'This connection isn\u2019t secure';
    if (cfg.code === 15) return 'Too many redirects';
    return 'Page didn\u2019t load';
  }
  function init(cfg) {
    if (!cfg) return;
    var root = document.documentElement;
    root.setAttribute('data-theme', cfg.theme === 'dark' ? 'dark' : 'light');
    root.setAttribute('data-accent', cfg.accent || 'kiwi');
    var host = cfg.title || '';
    document.getElementById('hostLabel').textContent = host ? 'Couldn\u2019t load ' + host : 'Kiwi couldn\u2019t load this page';
    document.getElementById('errTitle').textContent = friendlyTitle(cfg);
    document.getElementById('errMsg').textContent = cfg.message || 'Something went wrong while loading this page.';
    document.getElementById('errUrl').textContent = cfg.url || '\u2014';
    var code = document.getElementById('errCode');
    if (cfg.code) {
      code.hidden = false;
      code.textContent = 'Error ' + cfg.code;
    } else {
      code.hidden = true;
    }
    document.title = friendlyTitle(cfg) + ' \u2014 Kiwi';
  }
  function retry() { send({ cmd: 'internal:retry' }); }
  document.getElementById('retryBtn').addEventListener('click', retry);
  document.getElementById('homeBtn').addEventListener('click', function () { send({ cmd: 'internal:home' }); });
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) { e.preventDefault(); retry(); }
  });
  window.__kiwiError = { init: init };
  send({ cmd: 'internal:ready' });
})();
