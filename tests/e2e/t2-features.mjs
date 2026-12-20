// E2E test 2: bookmarks, history, private tabs, cookies, permissions,
// downloads (pause/resume, dangerous files), page context menu and settings.
// Usage: node tests/e2e/t2-features.mjs  (expects a freshly launched app on CDP 9222,
// launched with a fresh profile, e.g. tests/e2e/restart.ps1 -Fresh -DataName kiwi-test2)
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './server.mjs';
import {
  connectChrome, connectPage, waitFor, sleep,
  check, eq, ok,
  waitChrome, state, waitState, waitOverlay, waitNoOverlay,
  click, rightClick, mouseClickAt, rectOf, key, typeInto, clickToggle,
  overlayIds, closeCdp,
} from './lib.mjs';

const srv = await startServer();
const BASE = srv.base;
const DL_DIR = path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'kiwi-e2e-downloads');
fs.rmSync(DL_DIR, { recursive: true, force: true });
fs.mkdirSync(DL_DIR, { recursive: true });

const chrome = await connectChrome();
console.log('Test server at ' + BASE + ' (downloads -> ' + DL_DIR + ')');
const errors = [];
chrome.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
});

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log('   FAIL - ' + name + ': ' + e.message);
    try {
      const diag = await chrome.evaluate(`JSON.stringify({
        ae: document.activeElement && (document.activeElement.id || document.activeElement.tagName),
        ov: window.__K.overlayStack.map(e => e.id), h: innerHeight,
        toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent,
        tabs: window.__K.state.tabs.map(t => ({ u: t.displayUrl.replace(${JSON.stringify(BASE)}, ''), a: t.active, l: t.loading, p: t.isPrivate, e: t.hasError })),
        pendingPermission: window.__K.state.pendingPermission,
        downloads: window.__K.state.downloads.map(d => ({ n: d.filename, s: d.state, r: d.received, t: d.total, d: d.danger })),
        bookmarks: window.__K.state.bookmarks.map(b => b.title + '|' + b.url.replace(${JSON.stringify(BASE)}, ''))
      })`);
      console.log('     [diag] ' + diag);
    } catch (de) { console.log('     [diag unavailable] ' + de.message); }
    throw e;
  }
}

const activeTab = () => chrome.evaluate('window.__K.activeTab()');
const tabs = async () => (await state(chrome)).tabs;

async function focusOmnibox() {
  await click(chrome, '#omnibox');
  await waitOverlay(chrome, 'omnibox');
}
async function omniGo(text) {
  if (!(await chrome.evaluate(`!!window.__K.findOverlay('omnibox')`))) await focusOmnibox();
  await typeInto(chrome, '#omnibox', text);
  await sleep(80);
  await key(chrome, 'Enter', { wait: 120 });
}
async function waitLoaded(url, title, timeout = 9000) {
  await waitState(chrome, `(() => {
    const t = s.tabs.find(t => t.id === s.activeId);
    return !!t && t.url === ${JSON.stringify(url)} && t.title === ${JSON.stringify(title)} && !t.loading;
  })()`, timeout, 'loaded ' + title);
}
async function openSettings(section) {
  await key(chrome, ',', { ctrl: true, wait: 150 });
  await waitOverlay(chrome, 'settings');
  if (section && section !== 'general') {
    await click(chrome, `[data-nav-sec="${section}"]`, { wait: 100 });
    await waitChrome(chrome, `document.querySelector('[data-nav-sec="${section}"]').classList.contains('active') && !!document.querySelector('[data-main] .pane')`, 3000, 'settings section ' + section);
  }
}
async function escOverlay() {
  await key(chrome, 'Escape', { wait: 100 });
  await waitNoOverlay(chrome);
}
async function pageClick(p, selector, wait = 90) {
  const r = await rectOf(p, selector);
  if (!r) throw new Error('page element not found: ' + selector);
  await mouseClickAt(p, r.x, r.y);
  await sleep(wait);
}
async function listHistory(query = '') {
  return await chrome.evaluate(`window.__K.request('history:list', { query: ${JSON.stringify(query)}, limit: 200 })`);
}

try {
  await step('initial state (fresh profile)', async () => {
    await waitChrome(chrome, `!!(window.__K && window.__K.state)`);
    const st = await state(chrome);
    eq(st.tabs.length, 1, 'one starting tab');
    eq(st.tabs[0].displayUrl, 'kiwi://start', 'start tab');
    eq(st.bookmarks.length, 0, 'no bookmarks yet');
    eq(st.downloads.length, 0, 'no downloads yet');
    eq(st.settings.search_provider, 'google', 'default provider is Google');
    eq(st.settings.theme, 'system', 'default theme follows system');
    eq(await overlayIds(chrome), [], 'no overlays');
    ok('fresh profile starts clean');
  });

  await step('navigate to fixture page and set downloads folder in Settings', async () => {
    await omniGo(BASE + '/page1');
    await waitLoaded(BASE + '/page1', 'Kiwi Test One');
    await openSettings('general');
    const sections = await chrome.evaluate(`Array.from(document.querySelectorAll('[data-nav-sec]')).map(b => b.getAttribute('data-nav-sec'))`);
    eq(sections, ['general', 'appearance', 'search', 'privacy', 'cookies', 'permissions', 'extensions', 'downloads', 'about'], 'all settings sections present');
    await click(chrome, '[data-nav-sec="downloads"]', { wait: 90 });
    await waitChrome(chrome, `!!document.querySelector('[data-main] [data-field="downloads_dir"]')`, 3000, 'downloads pane');
    await typeInto(chrome, '[data-field="downloads_dir"]', DL_DIR);
    await click(chrome, '[data-save-field="downloads_dir"]', { wait: 160 });
    await waitState(chrome, `s.settings.downloads_dir === ${JSON.stringify(DL_DIR)} && s.downloadsDir === ${JSON.stringify(DL_DIR)}`, 5000, 'downloads dir saved');
    const shown = await chrome.evaluate(`document.querySelector('[data-effective-dir]').textContent`);
    eq(shown, DL_DIR, 'current downloads folder shown in pane');
    await escOverlay();
    ok('settings sheet opens with all sections and saves downloads folder');
  });

  await step('bookmarks: star, bookmarks bar, manager add/filter/rename/remove', async () => {
    // Star the current page.
    check(await chrome.evaluate(`!document.getElementById('starBtn').classList.contains('on')`), 'star not marked before bookmarking');
    await click(chrome, '#starBtn', { wait: 140 });
    await waitState(chrome, `s.bookmarks.length === 1 && s.bookmarks[0].url === ${JSON.stringify(BASE + '/page1')} && s.bookmarks[0].title === 'Kiwi Test One'`, 4000, 'bookmark added');
    check(await chrome.evaluate(`document.getElementById('starBtn').classList.contains('on')`), 'star marked after bookmarking');
    ok('star button adds the current page');

    // Toggle bookmarks bar with Ctrl+B.
    check(await chrome.evaluate(`document.getElementById('bookmarksBar').hidden`), 'bookmarks bar starts hidden');
    await key(chrome, 'b', { ctrl: true, wait: 120 });
    await waitState(chrome, `s.settings.show_bookmarks_bar === true`, 3000, 'bookmarks bar setting');
    await waitChrome(chrome, `!document.getElementById('bookmarksBar').hidden && document.querySelector('#bookmarksBar .bm-title') && document.querySelector('#bookmarksBar .bm-title').textContent === 'Kiwi Test One'`, 4000, 'bookmarks bar item');
    ok('Ctrl+B shows the bookmarks bar with the new bookmark');

    // Bookmark context menu on the bookmarks bar.
    await rightClick(chrome, '#bookmarksBar .bm-item');
    await waitOverlay(chrome, 'bm-menu');
    const bmMenu = await chrome.evaluate(`Array.from(document.querySelectorAll('.menu-item .mi-label')).map(e => e.textContent)`);
    check(bmMenu.includes('Open in new tab') && bmMenu.includes('Remove bookmark'), 'bookmark menu items: ' + bmMenu.join(', '));
    await escOverlay();
    ok('bookmarks bar context menu opens with expected actions');

    // Bookmarks manager via Ctrl+Shift+O.
    await key(chrome, 'o', { ctrl: true, shift: true, wait: 140 });
    await waitOverlay(chrome, 'panel-bookmarks');
    await waitChrome(chrome, `document.querySelectorAll('.row[data-bm-id]').length === 1 && document.querySelector('.row[data-bm-id] .row-title').textContent === 'Kiwi Test One'`, 4000, 'bookmark row');

    // Rename the bookmark.
    await click(chrome, '.row[data-bm-id] [data-bm-edit]', { wait: 100 });
    await waitChrome(chrome, `!!document.querySelector('[data-bm-edit-input]')`, 2000, 'rename input');
    await typeInto(chrome, '[data-bm-edit-input]', 'Kiwi One Renamed');
    await key(chrome, 'Enter', { wait: 160 });
    await waitState(chrome, `s.bookmarks.length === 1 && s.bookmarks[0].title === 'Kiwi One Renamed'`, 4000, 'bookmark renamed');
    await waitChrome(chrome, `document.querySelector('.row[data-bm-id] .row-title').textContent === 'Kiwi One Renamed'`, 3000, 'renamed row');

    // Add a second bookmark via the Add form.
    await click(chrome, '[data-bm-add-toggle]', { wait: 100 });
    await waitChrome(chrome, `!!document.querySelector('[data-bm-form]')`, 2000, 'add form');
    await typeInto(chrome, '[data-bm-title]', 'Second Bookmark');
    await typeInto(chrome, '[data-bm-url]', BASE + '/page2');
    await click(chrome, '[data-bm-form] button[type="submit"]', { wait: 180 });
    await waitState(chrome, `s.bookmarks.length === 2 && s.bookmarks.some(b => b.title === 'Second Bookmark' && b.url === ${JSON.stringify(BASE + '/page2')})`, 5000, 'second bookmark saved');
    await waitChrome(chrome, `document.querySelectorAll('.row[data-bm-id]').length === 2`, 3000, 'two bookmark rows');

    // Filter bookmarks.
    await typeInto(chrome, '[data-bm-search]', 'Second');
    await waitChrome(chrome, `document.querySelectorAll('.row[data-bm-id]').length === 1 && document.querySelector('.row[data-bm-id] .row-title').textContent === 'Second Bookmark'`, 3000, 'bookmark filter');
    await typeInto(chrome, '[data-bm-search]', '');
    await sleep(100);

    // Remove the second bookmark.
    await click(chrome, '.row[data-bm-id][data-bm-title="Second Bookmark"] [data-bm-remove]', { wait: 200 });
    await waitState(chrome, `s.bookmarks.length === 1 && s.bookmarks[0].title === 'Kiwi One Renamed'`, 4000, 'second bookmark removed');
    await waitChrome(chrome, `document.querySelectorAll('.row[data-bm-id]').length === 1`, 3000, 'one bookmark row');
    await escOverlay();
    ok('bookmark manager renames, adds, filters and removes bookmarks');
  });

  await step('history: visits listed, filter and delete', async () => {
    await omniGo(BASE + '/page2?from=hist');
    await waitLoaded(BASE + '/page2?from=hist', 'Kiwi Test Two');
    await omniGo(BASE + '/page3?q=history');
    await waitLoaded(BASE + '/page3?q=history', 'Page Three history');
    await key(chrome, 'h', { ctrl: true, wait: 140 });
    await waitOverlay(chrome, 'panel-history');
    await waitChrome(chrome, `document.querySelectorAll('[data-hist-url]').length >= 3`, 5000, 'history rows');
    const urls = await chrome.evaluate(`Array.from(document.querySelectorAll('[data-hist-url]')).map(r => r.getAttribute('data-hist-url'))`);
    check(urls.some(u => u.endsWith('/page3?q=history')) && urls.some(u => u.endsWith('/page2?from=hist')) && urls.some(u => u.endsWith('/page1')), 'history contains visited pages: ' + urls.join(', '));

    await typeInto(chrome, '[data-hist-search]', 'Page Three');
    await waitChrome(chrome, `document.querySelectorAll('[data-hist-url]').length === 1 && document.querySelector('[data-hist-url]').getAttribute('data-hist-url').includes('/page3?q=history')`, 5000, 'filtered history');
    await typeInto(chrome, '[data-hist-search]', '');
    await sleep(250);
    await waitChrome(chrome, `document.querySelectorAll('[data-hist-url]').length >= 3`, 4000, 'history unfiltered');

    await click(chrome, '[data-hist-url*="/page3?q=history"] [data-hist-remove]', { wait: 220 });
    await waitChrome(chrome, `!Array.from(document.querySelectorAll('[data-hist-url]')).some(r => r.getAttribute('data-hist-url').includes('/page3?q=history'))`, 4000, 'history row removed');
    const after = await listHistory('history');
    check(!after.entries.some(e => e.url.includes('/page3?q=history')), 'deleted visit removed from store');
    await escOverlay();
    ok('history lists visits, filters them and deletes an entry');
  });

  await step('private tab: separate cookie session and no history', async () => {
    // Normal tab stores a cookie in the normal session first.
    const normalSet = BASE + '/setcookie?name=normal_ck&value=choco';
    await omniGo(normalSet);
    await waitLoaded(normalSet, 'Cookie set');
    const ckBefore = await chrome.evaluate(`window.__K.request('cookies:list', {})`);
    check((ckBefore.cookies || []).some(c => c.name === 'normal_ck'), 'normal cookie stored before private tab');

    await key(chrome, 'n', { ctrl: true, shift: true, wait: 120 });
    await waitState(chrome, `s.tabs.length === 2 && s.tabs[1].isPrivate === true && s.tabs[1].active === true`, 5000, 'private tab open');
    await waitOverlay(chrome, 'omnibox');
    await escOverlay();

    // The private session cannot see the normal cookie.
    const privEcho = BASE + '/cookieecho?priv=1';
    await omniGo(privEcho);
    await waitLoaded(privEcho, 'Cookie echo none');
    const privSet = BASE + '/setcookie?name=priv_ck&value=secret&tag=privvisit';
    await omniGo(privSet);
    await waitLoaded(privSet, 'Cookie set');
    await omniGo(BASE + '/cookieecho?priv=2');
    await waitState(chrome, `(() => { const t = s.tabs.find(t => t.id === s.activeId); return !!t && t.url === ${JSON.stringify(BASE + '/cookieecho?priv=2')} && t.title === 'Cookie echo priv_ck=secret'; })()`, 7000, 'private cookie visible only inside private tab');
    const histPriv = await listHistory('privvisit');
    eq(histPriv.entries.length, 0, 'private visit not in history');
    const histPriv2 = await listHistory('cookieecho');
    eq(histPriv2.entries.length, 0, 'private cookieecho visits not in history');
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].isPrivate === false`, 4000, 'private tab closed');
    await waitNoOverlay(chrome).catch(() => {});

    const ck = await chrome.evaluate(`window.__K.request('cookies:list', {})`);
    check(!(ck.cookies || []).some(c => c.name === 'priv_ck'), 'private cookie absent from normal cookie jar');
    check((ck.cookies || []).some(c => c.name === 'normal_ck'), 'normal cookie still in normal jar');
    // Normal tab sees its own cookie and none from the private session.
    await omniGo(BASE + '/cookieecho?normal=1');
    await waitLoaded(BASE + '/cookieecho?normal=1', 'Cookie echo normal_ck=choco');
    ok('private tab runs in an isolated session and leaves no history');
  });

  await step('cookies: settings pane lists, deletes and clears site cookies', async () => {
    await omniGo(BASE + '/setcookie?name=kiwi_test&value=choco');
    await waitLoaded(BASE + '/setcookie?name=kiwi_test&value=choco', 'Cookie set');
    const cp = await connectPage('/setcookie?name=kiwi_test');
    await waitFor(async () => (await cp.evaluate('document.cookie')).includes('kiwi_test=choco'), 4000, 100);

    await openSettings('cookies');
    await waitChrome(chrome, `!!document.querySelector('[data-cookie-body] [data-cookie-del]')`, 7000, 'cookie rows loaded');
    const listText = await chrome.evaluate(`document.querySelector('[data-cookie-body]').textContent`);
    check(listText.includes('kiwi_test') && listText.includes('choco') && listText.includes('127.0.0.1'), 'cookie row shows name, value and domain');

    await typeInto(chrome, '[data-cookie-search]', 'zzz_nomatch');
    await waitChrome(chrome, `document.querySelector('[data-cookie-body]').textContent.includes('No matching cookies')`, 2500, 'cookie filter no match');
    await typeInto(chrome, '[data-cookie-search]', 'kiwi_test');
    await sleep(100);
    await waitChrome(chrome, `document.querySelectorAll('[data-cookie-body] .data-row').length === 1 && document.querySelector('[data-cookie-body] .data-row').textContent.includes('kiwi_test')`, 2500, 'cookie filter match');

    await click(chrome, '[data-cookie-body] [data-cookie-del]', { wait: 220 });
    await waitChrome(chrome, `document.querySelector('[data-cookie-body]').textContent.includes('No cookies stored') || !document.querySelector('[data-cookie-body] [data-cookie-del]')`, 5000, 'cookie deleted from pane');
    check(!(await cp.evaluate('document.cookie')).includes('kiwi_test'), 'deleted cookie gone from page');

    // Add two cookies from the page, refresh the pane and clear all.
    await cp.evaluate(`(() => { document.cookie = 'kiwi_one=1; path=/'; document.cookie = 'kiwi_two=2; path=/'; return document.cookie; })()`);
    await typeInto(chrome, '[data-cookie-search]', '');
    await click(chrome, '[data-cookie-refresh]', { wait: 180 });
    await waitChrome(chrome, `document.querySelectorAll('[data-cookie-body] .data-row').length >= 2`, 6000, 'refreshed cookies');
    await click(chrome, '[data-cookie-clear]', { wait: 120 });
    await waitOverlay(chrome, 'confirm');
    await click(chrome, '[data-cf="ok"]', { wait: 180 });
    await waitChrome(chrome, `document.querySelector('[data-cookie-body]').textContent.includes('No cookies stored')`, 6000, 'all cookies cleared');
    await waitFor(async () => {
      const c = await cp.evaluate('document.cookie');
      return !c.includes('kiwi_one') && !c.includes('kiwi_two');
    }, 4000, 100);
    cp.close();
    await escOverlay();
    ok('cookies pane lists, filters, deletes and clears all cookies');
  });

  await step('permissions: notification prompt, remember, reset and block', async () => {
    await omniGo(BASE + '/permission');
    await waitLoaded(BASE + '/permission', 'Permission test');
    const pp = await connectPage('/permission');
    await waitFor(async () => await pp.evaluate(`!!document.getElementById('ask')`), 4000, 100);
    await pageClick(pp, '#ask');
    await waitState(chrome, `!!s.pendingPermission && s.pendingPermission.kindKey === 'notifications'`, 6000, 'permission request queued');
    await waitOverlay(chrome, 'permission');
    const prompt = await chrome.evaluate(`document.querySelector('.perm-card').textContent`);
    check(/notifications/i.test(prompt) && prompt.includes('127.0.0.1'), 'prompt names origin and notifications: ' + prompt.slice(0, 120));

    // Allow and remember.
    await click(chrome, '[data-perm="allow"]', { wait: 180 });
    await waitState(chrome, `!s.pendingPermission`, 4000, 'permission resolved');
    await waitFor(async () => (await pp.evaluate(`document.getElementById('res').textContent`)) === 'result:granted', 5000, 100);
    await waitChrome(chrome, `!window.__K.findOverlay('permission')`, 3000, 'permission overlay closed');

    // Saved in Settings > Permissions.
    await openSettings('permissions');
    await waitChrome(chrome, `!!document.querySelector('[data-perm-body] .data-row')`, 6000, 'saved permission row');
    const rowText = await chrome.evaluate(`document.querySelector('[data-perm-body] .data-row').textContent`);
    check(rowText.includes('Notifications') && rowText.includes('Allowed') && rowText.includes('127.0.0.1'), 'remembered permission listed: ' + rowText);

    // Reset it.
    await click(chrome, '[data-perm-body] [data-perm-reset]', { wait: 180 });
    await waitChrome(chrome, `document.querySelector('[data-perm-body]').textContent.includes('No saved site permissions')`, 6000, 'permission reset');
    await escOverlay();

    // Ask again; prompt must appear and Block resolves denied.
    await pageClick(pp, '#ask');
    await waitState(chrome, `!!s.pendingPermission && s.pendingPermission.kindKey === 'notifications'`, 6000, 'permission asked again after reset');
    await waitOverlay(chrome, 'permission');
    // Do not remember the block.
    await chrome.evaluate(`(() => { const r = document.querySelector('[data-perm-remember]'); if (r && r.checked) r.click(); })()`);
    await click(chrome, '[data-perm="deny"]', { wait: 180 });
    await waitState(chrome, `!s.pendingPermission`, 4000, 'block resolved');
    await waitFor(async () => (await pp.evaluate(`document.getElementById('res').textContent`)) === 'result:denied', 5000, 100);
    await waitChrome(chrome, `!window.__K.findOverlay('permission')`, 3000, 'permission overlay closed after deny');
    pp.close();
    ok('notification permission prompts, remembers, resets and blocks');
  });

  await step('downloads: small file, pause/resume, executable warning, clear finished', async () => {
    await omniGo(BASE + '/page1');
    await waitLoaded(BASE + '/page1', 'Kiwi Test One');
    const pg = await connectPage('/page1');
    await waitFor(async () => await pg.evaluate(`!!document.getElementById('dl-small')`), 4000, 100);

    // Small file completes immediately.
    await pageClick(pg, '#dl-small');
    await waitState(chrome, `(() => { const d = s.downloads.find(d => d.filename === 'small.txt'); return !!d && d.state === 'completed' && d.danger === false; })()`, 8000, 'small download completed');
    // Clicking a download link must keep the page open in the tab.
    await waitState(chrome, `(() => { const t = s.tabs.find(t => t.id === s.activeId); return !!t && t.url === ${JSON.stringify(BASE + '/page1')} && t.title === 'Kiwi Test One' && !t.loading && !t.hasError; })()`, 4000, 'download click keeps page URL and title');
    let st = await state(chrome);
    const small = st.downloads.find(d => d.filename === 'small.txt');
    check(small.path.startsWith(DL_DIR), 'small.txt saved in configured folder: ' + small.path);
    check(fs.existsSync(small.path) && fs.readFileSync(small.path, 'utf8').includes('Kiwi test download file'), 'small.txt written with expected content');

    await key(chrome, 'j', { ctrl: true, wait: 140 });
    await waitOverlay(chrome, 'panel-downloads');
    await waitChrome(chrome, `!!document.querySelector('.dl-row[data-dl-id="${small.id}"]')`, 3000, 'small download row');
    const smallRow = await chrome.evaluate(`document.querySelector('.dl-row[data-dl-id="${small.id}"]').textContent`);
    check(/Completed/.test(smallRow) && /small\.txt/.test(smallRow), 'downloads row shows completed small.txt');
    await escOverlay();

    // Slow file: pause, verify stalled, resume to completion.
    await pageClick(pg, '#dl-big');
    await waitState(chrome, `(() => { const d = s.downloads.find(d => d.filename === 'big.bin'); return !!d && d.state === 'in_progress' && d.total === 1200000; })()`, 6000, 'big download started');
    const bigId = (await state(chrome)).downloads.find(d => d.filename === 'big.bin').id;
    await key(chrome, 'j', { ctrl: true, wait: 90 });
    await waitOverlay(chrome, 'panel-downloads');
    await click(chrome, `.dl-row[data-dl-id="${bigId}"] [data-dl-action="pause"]`, { wait: 150 });
    await waitState(chrome, `(() => { const d = s.downloads.find(d => d.filename === 'big.bin'); return !!d && d.state === 'paused'; })()`, 5000, 'big download paused');
    const p1 = (await state(chrome)).downloads.find(d => d.filename === 'big.bin');
    await sleep(450);
    const p2 = (await state(chrome)).downloads.find(d => d.filename === 'big.bin');
    eq(p2.received, p1.received, 'paused download received no more bytes');

    await click(chrome, `.dl-row[data-dl-id="${bigId}"] [data-dl-action="resume"]`, { wait: 130 });
    await waitState(chrome, `(() => { const d = s.downloads.find(d => d.filename === 'big.bin'); return !!d && d.state === 'completed'; })()`, 15000, 'big download completed after resume');
    const big = (await state(chrome)).downloads.find(d => d.filename === 'big.bin');
    eq(big.total, 1200000, 'big.bin total matches server size');
    check(fs.existsSync(big.path) && fs.statSync(big.path).size === 1200000, 'big.bin saved at full size');
    await escOverlay();

    // Executable is flagged and asks before opening.
    await pageClick(pg, '#dl-exe');
    await waitState(chrome, `(() => { const d = s.downloads.find(d => d.filename === 'tool.exe'); return !!d && d.state === 'completed' && d.danger === true; })()`, 8000, 'exe download completed and flagged');
    const exe = (await state(chrome)).downloads.find(d => d.filename === 'tool.exe');
    check(fs.existsSync(exe.path) && fs.statSync(exe.path).size > 0, 'tool.exe saved but marked dangerous');
    await key(chrome, 'j', { ctrl: true, wait: 120 });
    await waitOverlay(chrome, 'panel-downloads');
    await waitChrome(chrome, `!!document.querySelector('.dl-row[data-dl-id="${exe.id}"]')`, 3000, 'exe row');
    const exeRow = await chrome.evaluate(`document.querySelector('.dl-row[data-dl-id="${exe.id}"]').textContent`);
    check(/Executable/.test(exeRow) && /open only if trusted/i.test(exeRow), 'executable warning visible: ' + exeRow);
    await click(chrome, `.dl-row[data-dl-id="${exe.id}"] [data-dl-action="open"]`, { wait: 120 });
    await waitOverlay(chrome, 'confirm');
    const confirmText = await chrome.evaluate(`document.querySelector('.confirm-card').textContent`);
    check(/Open this file\?/.test(confirmText) && /can run code/.test(confirmText), 'dangerous open asks for confirmation: ' + confirmText);
    await click(chrome, '[data-cf="cancel"]', { wait: 120 });
    await waitChrome(chrome, `!window.__K.findOverlay('confirm')`, 3000, 'danger confirm cancelled');

    // Clear finished rows; files stay on disk.
    await click(chrome, '[data-dl-clear]', { wait: 200 });
    await waitState(chrome, `s.downloads.length === 0`, 4000, 'download list cleared');
    await waitChrome(chrome, `document.querySelector('.drawer [data-body]').textContent.includes('No downloads yet')`, 3000, 'empty downloads drawer');
    check(fs.existsSync(small.path) && fs.existsSync(big.path) && fs.existsSync(exe.path), 'clearing the list keeps downloaded files');
    await escOverlay();
    pg.close();
    ok('downloads complete, pause/resume, flag executables and clear finished');
  });

  await step('page context menu: open link in new tab', async () => {
    const pg = await connectPage('/page1');
    await waitFor(async () => await pg.evaluate(`!!document.getElementById('link2')`), 4000, 100);
    const r = await rectOf(pg, '#link2');
    await mouseClickAt(pg, r.x, r.y, { right: true });
    await waitOverlay(chrome, 'page-menu');
    const items = await chrome.evaluate(`Array.from(document.querySelectorAll('.menu-item[data-mi]')).map(b => b.getAttribute('data-mi'))`);
    check(items.includes('link-new') && items.includes('back') && items.includes('reload'), 'page menu items: ' + items.join(', '));
    await click(chrome, '.menu-item[data-mi="link-new"]', { wait: 200 });
    await waitState(chrome, `s.tabs.length === 2 && s.tabs[1].active === true && s.tabs[1].url === ${JSON.stringify(BASE + '/page2')} && s.tabs[1].title === 'Kiwi Test Two' && !s.tabs[1].loading`, 9000, 'link opened in new tab');
    await waitNoOverlay(chrome).catch(() => {});
    pg.close();
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].active === true`, 4000, 'new tab closed');
    await waitNoOverlay(chrome).catch(() => {});
    ok('page link context menu opens link in a new tab');
  });

  await step('settings: custom homepage and reset to Kiwi Start', async () => {
    await openSettings('general');
    await typeInto(chrome, '[data-field="homepage"]', BASE + '/page2');
    await click(chrome, '[data-save-field="homepage"]', { wait: 160 });
    await waitState(chrome, `s.settings.homepage === ${JSON.stringify(BASE + '/page2')}`, 3000, 'homepage saved');
    await escOverlay();
    await click(chrome, '#homeBtn', { wait: 120 });
    await waitLoaded(BASE + '/page2', 'Kiwi Test Two');

    await openSettings('general');
    await click(chrome, '[data-reset-field="homepage"]', { wait: 160 });
    await waitState(chrome, `s.settings.homepage === ''`, 3000, 'homepage reset');
    await escOverlay();
    await click(chrome, '#homeBtn', { wait: 120 });
    await waitState(chrome, `(() => { const t = s.tabs.find(t => t.id === s.activeId); return !!t && t.displayUrl === 'kiwi://start' && !t.loading; })()`, 9000, 'home back to Kiwi Start');
    ok('custom homepage opens with Home and resets to Kiwi Start');
  });

  await step('settings: appearance updates chrome and Kiwi Start live', async () => {
    await openSettings('general');
    await click(chrome, '[data-nav-sec="appearance"]', { wait: 90 });
    await waitChrome(chrome, `!!document.querySelector('[data-main] [data-opt="theme"][data-val="dark"]')`, 2500, 'appearance pane');

    await click(chrome, '[data-opt="theme"][data-val="dark"]', { wait: 150 });
    await waitState(chrome, `s.settings.theme === 'dark'`, 3000, 'theme dark');
    await waitChrome(chrome, `document.documentElement.getAttribute('data-theme') === 'dark'`, 3000, 'chrome theme dark');

    await click(chrome, '[data-opt="accent"][data-val="ocean"]', { wait: 150 });
    await waitState(chrome, `s.settings.accent === 'ocean'`, 3000, 'accent ocean');
    await waitChrome(chrome, `document.documentElement.getAttribute('data-accent') === 'ocean'`, 3000, 'chrome accent ocean');

    await click(chrome, '[data-opt="density"][data-val="compact"]', { wait: 150 });
    await waitState(chrome, `s.settings.density === 'compact'`, 3000, 'density compact');
    await waitChrome(chrome, `document.documentElement.getAttribute('data-density') === 'compact'`, 3000, 'chrome density compact');

    await click(chrome, '[data-opt="newtab_style"][data-val="grove"]', { wait: 150 });
    await waitState(chrome, `s.settings.newtab_style === 'grove'`, 3000, 'newtab style grove');
    check(await chrome.evaluate(`document.querySelector('[data-opt="newtab_style"][data-val="grove"]').classList.contains('active')`), 'grove style card active');
    await escOverlay();

    const np = await connectPage('kiwi.ui/newtab');
    await waitFor(async () => {
      const r = await np.evaluate(`({ style: document.documentElement.getAttribute('data-style'), theme: document.documentElement.getAttribute('data-theme'), accent: document.documentElement.getAttribute('data-accent') })`);
      return r.style === 'grove' && r.theme === 'dark' && r.accent === 'ocean';
    }, 4000, 100);
    np.close();
    ok('theme, accent, density and Kiwi Start style apply live');
  });

  await step('settings: search provider change applies to new searches', async () => {
    await openSettings('general');
    await click(chrome, '[data-nav-sec="search"]', { wait: 90 });
    await waitChrome(chrome, `document.querySelectorAll('[data-opt="search_provider"]').length >= 5`, 2500, 'providers list');
    await click(chrome, '[data-opt="search_provider"][data-val="duckduckgo"]', { wait: 150 });
    await waitState(chrome, `s.settings.search_provider === 'duckduckgo'`, 3000, 'provider duckduckgo');
    await escOverlay();

    await key(chrome, 't', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 2 && s.tabs[1].active === true && s.tabs[1].displayUrl === 'kiwi://start'`, 4000, 'new tab');
    await waitOverlay(chrome, 'omnibox');
    await typeInto(chrome, '#omnibox', 'kiwi bird facts');
    await sleep(80);
    await key(chrome, 'Enter', { wait: 120 });
    await waitState(chrome, `(() => { const t = s.tabs.find(t => t.id === s.activeId); return !!t && /^https:\\/\\/duckduckgo\\.com\\/\\?q=kiwi/.test(t.url); })()`, 8000, 'search went to DuckDuckGo');
    await waitNoOverlay(chrome).catch(() => {});
    await click(chrome, '#homeBtn', { wait: 140 });
    await waitState(chrome, `(() => { const t = s.tabs.find(t => t.id === s.activeId); return !!t && t.displayUrl === 'kiwi://start' && !t.loading; })()`, 10000, 'back to start');
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 1`, 4000, 'extra tab closed');
    await waitNoOverlay(chrome).catch(() => {});

    await openSettings('general');
    await click(chrome, '[data-nav-sec="search"]', { wait: 90 });
    await click(chrome, '[data-opt="search_provider"][data-val="google"]', { wait: 150 });
    await waitState(chrome, `s.settings.search_provider === 'google'`, 3000, 'provider restored');
    await escOverlay();
    ok('changing the search engine changes new searches and can be reverted');
  });

  await step('settings: privacy toggles, save-history off, clear history', async () => {
    await openSettings('general');
    // Sleep timer lives on the General pane.
    await waitChrome(chrome, `!!document.querySelector('[data-select="sleep_minutes"]')`, 2500, 'sleep select');
    await chrome.evaluate(`(() => { const el = document.querySelector('[data-select="sleep_minutes"]'); el.value = '30'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitState(chrome, `s.settings.sleep_minutes === 30`, 3000, 'sleep minutes 30');

    await click(chrome, '[data-nav-sec="privacy"]', { wait: 90 });
    await waitChrome(chrome, `!!document.querySelector('[data-opt="tracking_protection"][data-val="strict"]')`, 2500, 'privacy pane');

    await click(chrome, '[data-opt="tracking_protection"][data-val="strict"]', { wait: 150 });
    await waitState(chrome, `s.settings.tracking_protection === 'strict'`, 3000, 'tracking strict');
    check(await chrome.evaluate(`document.querySelector('[data-opt="tracking_protection"][data-val="strict"]').getAttribute('aria-pressed') === 'true'`), 'strict card marked active');

    await clickToggle(chrome, 'https_first');
    await waitChrome(chrome, `document.querySelector('[data-toggle="https_first"]').checked === false`, 2500, 'https_first toggled off');
    await clickToggle(chrome, 'https_first');
    await waitChrome(chrome, `document.querySelector('[data-toggle="https_first"]').checked === true`, 2500, 'https_first toggled on');

    await clickToggle(chrome, 'save_history');
    await waitState(chrome, `s.settings.save_history === false`, 3000, 'save history off');
    await escOverlay();

    await omniGo(BASE + '/page3?q=nosave');
    await waitLoaded(BASE + '/page3?q=nosave', 'Page Three nosave');
    const hNo = await listHistory('nosave');
    eq(hNo.entries.length, 0, 'visit not saved while Save browsing history is off');

    await openSettings('general');
    await click(chrome, '[data-nav-sec="privacy"]', { wait: 90 });
    await waitChrome(chrome, `!!document.querySelector('[data-toggle="save_history"]')`, 2500, 'privacy pane again');
    check(await chrome.evaluate(`document.querySelector('[data-toggle="save_history"]').checked === false`), 'toggle reflects saved off state');
    await clickToggle(chrome, 'save_history');
    await waitState(chrome, `s.settings.save_history === true`, 3000, 'save history back on');

    // Clear only browsing history via the privacy pane.
    await chrome.evaluate(`(() => {
      const set = (sel, val) => { const el = document.querySelector(sel); if (el && el.checked !== val) el.click(); };
      set('[data-clear="cache"]', false);
      set('[data-clear="siteData"]', false);
      set('[data-clear="history"]', true);
    })()`);
    await click(chrome, '[data-act="clear-now"]', { wait: 120 });
    await waitOverlay(chrome, 'confirm');
    const confirmText = await chrome.evaluate(`document.querySelector('.confirm-card').textContent`);
    check(/browsing history/i.test(confirmText) && !/cached files/i.test(confirmText) && !/cookies/i.test(confirmText), 'confirm mentions only browsing history: ' + confirmText);
    await click(chrome, '[data-cf="ok"]', { wait: 180 });
    await waitFor(async () => (await listHistory('')).total === 0, 6000, 120);
    await escOverlay();
    const st = await state(chrome);
    eq(st.bookmarks.length, 1, 'bookmarks kept when clearing history');
    check(st.downloads.length === 0, 'downloads list unaffected');
    ok('privacy toggles work; history can be paused and cleared via the UI');
  });

  await step('no runtime errors in chrome console', async () => {
    eq(errors, [], 'console/runtime errors');
    ok('zero chrome console errors');
  });

  console.log('\nT2 PASSED (' + results.length + ' steps)');
} catch (e) {
  console.log('\nT2 FAILED: ' + e.message);
  console.log('Console errors:', errors);
  process.exitCode = 1;
} finally {
  try { await srv.close(); } catch (_) {}
  closeCdp(chrome);
  setTimeout(() => process.exit(process.exitCode || 0), 150);
}
