import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startServer } from './server.mjs';
import {
  connectChrome, connectPage, listTargets, sleep, waitFor,
  check, eq, ok,
  waitChrome, state, waitState, waitOverlay, waitNoOverlay,
  click, key, typeInto, clickToggle, rectOf, mouseClickAt,
  overlayIds, closeCdp,
} from './lib.mjs';

const ROOT = process.cwd();
const DATA_NAME = 'kiwi-test3';
const DATA_DIR = path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', DATA_NAME);
const DL_DIR = path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'kiwi-e2e-downloads-persist');
const PORT = 9222;

function runRestart({ fresh = false } = {}) {
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(ROOT, 'tests', 'e2e', 'restart.ps1'),
    '-DataName', DATA_NAME,
    '-Port', String(PORT),
  ];
  if (fresh) args.push('-Fresh');
  const r = spawnSync('powershell', args, { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) {
    throw new Error(`restart.ps1 failed (status=${r.status})\nstdout=${r.stdout}\nstderr=${r.stderr}`);
  }
  return (r.stdout || '').trim();
}

async function waitCdpDown(port = PORT, timeout = 10000) {
  await waitFor(async () => {
    try {
      await listTargets(port);
      return false;
    } catch {
      return true;
    }
  }, timeout, 150);
}

async function gracefulClose(chrome) {
  try {
    await chrome.evaluate(`window.__K.send({ cmd: 'window:close' })`);
  } catch (_) {}
  closeCdp(chrome);
  await waitCdpDown(PORT, 12000);
  // Give file flush / session cleanup a moment.
  await sleep(800);
}

async function waitAppReady(c) {
  await waitChrome(c, `!!(window.__K && window.__K.state)`, 10000, 'state ready');
  await waitState(c, `(() => { const t = s.tabs.find(t => t.id === s.activeId); return !!t && (t.displayUrl === 'kiwi://start' || /^https?:/.test(t.url) || t.displayUrl === 'about:blank') && !t.loading; })()`, 10000, 'active tab ready');
  await sleep(150);
}

async function openSettings(c, section) {
  // Prefer direct API (more reliable than keyboard when focus is uncertain).
  const sec = section || 'general';
  await c.evaluate(`window.__K.openSettings(${JSON.stringify(sec)})`);
  await waitOverlay(c, 'settings');
  await waitChrome(c, `document.querySelector('[data-nav-sec="${sec}"]').classList.contains('active') && !!document.querySelector('[data-main] .pane')`, 4000, 'settings section ' + sec);
}
async function escOverlay(c) {
  await key(c, 'Escape', { wait: 100 });
  await waitNoOverlay(c);
}
async function focusOmnibox(c) {
  await click(c, '#omnibox');
  await waitOverlay(c, 'omnibox');
}
async function omniGo(c, text) {
  if (!(await c.evaluate(`!!window.__K.findOverlay('omnibox')`))) await focusOmnibox(c);
  await typeInto(c, '#omnibox', text);
  await sleep(80);
  await key(c, 'Enter', { wait: 120 });
}
async function waitLoaded(c, url, title, timeout = 9000) {
  await waitState(c, `(() => {
    const t = s.tabs.find(t => t.id === s.activeId);
    return !!t && t.url === ${JSON.stringify(url)} && t.title === ${JSON.stringify(title)} && !t.loading;
  })()`, timeout, 'loaded ' + title);
}
async function listHistory(c, query = '') {
  return await c.evaluate(`window.__K.request('history:list', { query: ${JSON.stringify(query)}, limit: 200 })`);
}
async function listCookies(c) {
  return await c.evaluate(`window.__K.request('cookies:list', {})`);
}

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log('   FAIL - ' + name + ': ' + e.message);
    throw e;
  }
}

const srv = await startServer();
const BASE = srv.base;
fs.rmSync(DL_DIR, { recursive: true, force: true });
fs.mkdirSync(DL_DIR, { recursive: true });

let chrome;
try {
  await step('phase 1: fresh start, set state', async () => {
    console.log(runRestart({ fresh: true }));
    chrome = await connectChrome(PORT);
    await waitAppReady(chrome);
    const st0 = await state(chrome);
    eq(st0.tabs.length, 1, 'fresh starts with one tab');
    eq(st0.bookmarks.length, 0, 'fresh has no bookmarks');

    // Settings to persist.
    await openSettings(chrome, 'appearance');
    await click(chrome, '[data-opt="theme"][data-val="dark"]', { wait: 120 });
    await click(chrome, '[data-opt="accent"][data-val="ocean"]', { wait: 120 });
    await click(chrome, '[data-opt="density"][data-val="compact"]', { wait: 120 });
    await click(chrome, '[data-opt="newtab_style"][data-val="grove"]', { wait: 120 });
    await waitState(chrome, `s.settings.theme === 'dark' && s.settings.accent === 'ocean' && s.settings.density === 'compact' && s.settings.newtab_style === 'grove'`, 4000, 'appearance saved');

    await click(chrome, '[data-nav-sec="search"]', { wait: 100 });
    await click(chrome, '[data-opt="search_provider"][data-val="duckduckgo"]', { wait: 120 });
    await waitState(chrome, `s.settings.search_provider === 'duckduckgo'`, 3000, 'provider saved');

    await click(chrome, '[data-nav-sec="privacy"]', { wait: 100 });
    await click(chrome, '[data-opt="tracking_protection"][data-val="strict"]', { wait: 120 });
    // ensure https_first is on (default) and clear_cookies_on_exit off (default)
    await waitState(chrome, `s.settings.tracking_protection === 'strict'`, 3000, 'tracking saved');

    await click(chrome, '[data-nav-sec="general"]', { wait: 100 });
    await typeInto(chrome, '[data-field="homepage"]', BASE + '/page2');
    await click(chrome, '[data-save-field="homepage"]', { wait: 160 });
    await waitState(chrome, `s.settings.homepage === ${JSON.stringify(BASE + '/page2')}`, 3000, 'homepage saved');
    await click(chrome, '[data-nav-sec="downloads"]', { wait: 100 });
    await typeInto(chrome, '[data-field="downloads_dir"]', DL_DIR);
    await click(chrome, '[data-save-field="downloads_dir"]', { wait: 160 });
    await waitState(chrome, `s.settings.downloads_dir === ${JSON.stringify(DL_DIR)}`, 3000, 'downloads dir saved');
    await escOverlay(chrome);

    // Show bookmarks bar via shortcut command.
    await chrome.evaluate(`window.__K.send({ cmd: 'shortcut', key: 'b', ctrl: true, alt: false, shift: false })`);
    await waitState(chrome, `s.settings.show_bookmarks_bar === true`, 3000, 'bookmarks bar saved');

    // Bookmark.
    await omniGo(chrome, BASE + '/page1');
    await waitLoaded(chrome, BASE + '/page1', 'Kiwi Test One');
    await click(chrome, '#starBtn', { wait: 160 });
    await waitState(chrome, `s.bookmarks.length === 1 && s.bookmarks[0].url === ${JSON.stringify(BASE + '/page1')}`, 4000, 'bookmark added');

    // History + cookie in normal profile.
    await omniGo(chrome, BASE + '/page2?persist=1');
    await waitLoaded(chrome, BASE + '/page2?persist=1', 'Kiwi Test Two');
    await omniGo(chrome, BASE + '/setcookie?name=normal_keep&value=1');
    await waitLoaded(chrome, BASE + '/setcookie?name=normal_keep&value=1', 'Cookie set');
    const ck = await listCookies(chrome);
    check((ck.cookies || []).some(c => c.name === 'normal_keep'), 'normal cookie set before restart');

    // Download record.
    await omniGo(chrome, BASE + '/page1');
    await waitLoaded(chrome, BASE + '/page1', 'Kiwi Test One');
    const pg = await connectPage('/page1', 9000, PORT);
    await waitFor(async () => await pg.evaluate(`!!document.getElementById('dl-small')`), 4000, 100);
    const r = await rectOf(pg, '#dl-small');
    await mouseClickAt(pg, r.x, r.y);
    await waitState(chrome, `s.downloads.some(d => d.filename === 'small.txt' && d.state === 'completed')`, 8000, 'download completed');
    pg.close();
    const st = await state(chrome);
    const dl = st.downloads.find(d => d.filename === 'small.txt');
    check(dl && fs.existsSync(dl.path), 'downloaded file exists on disk');

    // Private tab + private-session dir exists during session.
    const privDir = path.join(DATA_DIR, 'private-sessions');
    await key(chrome, 'n', { ctrl: true, shift: true, wait: 120 });
    await waitState(chrome, `s.tabs.some(t => t.isPrivate && t.active)`, 5000, 'private tab open');
    await waitOverlay(chrome, 'omnibox');
    await escOverlay(chrome);
    await omniGo(chrome, BASE + '/setcookie?name=priv_tmp&value=1');
    await waitLoaded(chrome, BASE + '/setcookie?name=priv_tmp&value=1', 'Cookie set');
    check(fs.existsSync(privDir) && fs.readdirSync(privDir).length > 0, 'private session dir exists during session');
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `!s.tabs.some(t => t.isPrivate)`, 4000, 'private tab closed');

    const st1 = await state(chrome);
    check(st1.tabs.every(t => !t.isPrivate), 'no private tabs remain');
    ok('state prepared for persistence check');
  });

  await step('phase 2: graceful exit cleans private session dir', async () => {
    const privDir = path.join(DATA_DIR, 'private-sessions');
    // capture current session dir names
    const before = fs.existsSync(privDir) ? fs.readdirSync(privDir) : [];
    check(before.length > 0, 'private session dir present before exit');
    await gracefulClose(chrome);
    chrome = null;
    // After graceful exit, engine removes its private_dir. The sessions root may remain but should not contain the old session.
    const after = fs.existsSync(privDir) ? fs.readdirSync(privDir) : [];
    // It may be empty or missing entirely.
    check(after.length === 0 || !after.some(n => before.includes(n)), 'private session data cleaned on graceful exit (before=' + before.join(',') + ' after=' + after.join(',') + ')');
    ok('private session dir cleaned on exit');
  });

  await step('phase 3: restart without fresh keeps state', async () => {
    console.log(runRestart({ fresh: false }));
    chrome = await connectChrome(PORT);
    await waitAppReady(chrome);
    const st = await state(chrome);

    eq(st.settings.theme, 'dark', 'theme persisted');
    eq(st.settings.accent, 'ocean', 'accent persisted');
    eq(st.settings.density, 'compact', 'density persisted');
    eq(st.settings.newtab_style, 'grove', 'newtab style persisted');
    eq(st.settings.search_provider, 'duckduckgo', 'search provider persisted');
    eq(st.settings.tracking_protection, 'strict', 'tracking protection persisted');
    eq(st.settings.show_bookmarks_bar, true, 'bookmarks bar persisted');
    eq(st.settings.homepage, BASE + '/page2', 'homepage persisted');
    eq(st.settings.downloads_dir, DL_DIR, 'downloads dir persisted');

    eq(st.bookmarks.length, 1, 'bookmark count persisted');
    eq(st.bookmarks[0].url, BASE + '/page1', 'bookmark URL persisted');
    eq(st.bookmarks[0].title, 'Kiwi Test One', 'bookmark title persisted');

    const hist = await listHistory(chrome, 'persist=1');
    check((hist.entries || []).some(e => e.url.includes('/page2?persist=1')), 'history entry persisted');

    const ck = await listCookies(chrome);
    check((ck.cookies || []).some(c => c.name === 'normal_keep'), 'normal cookie persisted across restart');
    check(!(ck.cookies || []).some(c => c.name === 'priv_tmp'), 'private cookie not present after restart');

    const dl = st.downloads.find(d => d.filename === 'small.txt');
    check(!!dl, 'download record persisted');
    eq(dl.state, 'completed', 'download state persisted');
    check(fs.existsSync(dl.path), 'downloaded file still exists');
    check(!st.tabs.some(t => t.isPrivate), 'no private tabs restored');
    ok('settings/bookmarks/history/downloads/cookies persisted');
  });

  await step('phase 4: clear_cookies_on_exit clears cookies but keeps other data', async () => {
    await openSettings(chrome, 'privacy');
    await clickToggle(chrome, 'clear_cookies_on_exit');
    await waitState(chrome, `s.settings.clear_cookies_on_exit === true`, 3000, 'clear_cookies_on_exit enabled');
    await escOverlay(chrome);

    // Add a cookie that should be cleared on exit.
    await omniGo(chrome, BASE + '/setcookie?name=bye_cookie&value=1');
    await waitLoaded(chrome, BASE + '/setcookie?name=bye_cookie&value=1', 'Cookie set');
    const ck = await listCookies(chrome);
    check((ck.cookies || []).some(c => c.name === 'bye_cookie'), 'bye_cookie set');

    await gracefulClose(chrome);
    chrome = null;
    console.log(runRestart({ fresh: false }));
    chrome = await connectChrome(PORT);
    await waitAppReady(chrome);

    const st = await state(chrome);
    eq(st.settings.clear_cookies_on_exit, true, 'clear_cookies_on_exit setting persisted');
    eq(st.settings.theme, 'dark', 'theme still persisted');
    eq(st.bookmarks.length, 1, 'bookmark still persisted');

    const ck2 = await listCookies(chrome);
    check(!(ck2.cookies || []).some(c => c.name === 'bye_cookie'), 'bye_cookie cleared on exit');
    check(!(ck2.cookies || []).some(c => c.name === 'normal_keep'), 'old normal cookie cleared on exit');
    ok('cookies cleared on exit while other data remains');
  });

  console.log('\nT3 PASSED (' + results.length + ' steps)');
} catch (e) {
  console.log('\nT3 FAILED: ' + e.message);
  process.exitCode = 1;
} finally {
  try { if (chrome) await gracefulClose(chrome); } catch (_) { try { closeCdp(chrome); } catch {} }
  try { await srv.close(); } catch (_) {}
  setTimeout(() => process.exit(process.exitCode || 0), 150);
}
