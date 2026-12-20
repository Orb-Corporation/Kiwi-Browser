// E2E test 1: first run, app menu, omnibox navigation vs search, history
// navigation, tabs, zoom, find-in-page, error page, loading/stop and shortcuts.
// Usage: node tests/e2e/t1-nav.mjs   (expects a freshly launched app on CDP 9222)
import { startServer } from './server.mjs';
import {
  connectChrome, connectPage, waitFor, sleep,
  check, eq, section, ok,
  waitChrome, state, waitState, waitOverlay, waitNoOverlay, waitStrip,
  click, rightClick, mouseClickAt, rectOf, key, typeInto, overlayIds, closeCdp,
} from './lib.mjs';

const srv = await startServer();
const BASE = srv.base;
const chrome = await connectChrome();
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
        tabs: window.__K.state.tabs.map(t => ({ u: t.displayUrl.replace(${JSON.stringify(BASE)}, ''), l: t.loading, a: t.active, b: t.canGoBack, f: t.canGoForward, e: t.hasError, title: t.title })),
        find: window.__K.activeTab() && window.__K.activeTab().find,
        findUi: { hidden: document.getElementById('findBar').hidden, cnt: document.getElementById('findCount').textContent }
      })`);
      console.log('     [diag] ' + diag);
    } catch (de) { console.log('     [diag unavailable] ' + de.message); }
    throw e;
  }
}
const activeTab = () => chrome.evaluate('window.__K.activeTab()');
const tabs = async () => (await state(chrome)).tabs;
const clickPage = async (p, selector, opts) => {
  const r = await rectOf(p, selector);
  if (!r) throw new Error('page element not found: ' + selector);
  await mouseClickAt(p, r.x, r.y, opts);
  await sleep(90);
};

async function focusOmnibox() {
  await click(chrome, '#omnibox');
  await waitOverlay(chrome, 'omnibox');
}
async function omniGo(text, opts = {}) {
  if (!(await chrome.evaluate(`!!window.__K.findOverlay('omnibox')`))) await focusOmnibox();
  await typeInto(chrome, '#omnibox', text);
  await sleep(80);
  if (opts.expectFirst) {
    const first = await chrome.evaluate(`(() => { const d = document.querySelector('.omni-drop'); return d ? Array.from(d.querySelectorAll('.omni-row')).map(r => r.textContent) : []; })()`);
    check(first.length > 0, 'suggestions rendered for ' + text);
  }
  await key(chrome, 'Enter', { alt: !!opts.alt, wait: 120 });
}

try {
  console.log('Test server at ' + BASE);

  await step('initial state (fresh profile)', async () => {
    await waitChrome(chrome, `!!(window.__K && window.__K.state)`);
    const st = await state(chrome);
    check(st.tabs.length === 1, 'one starting tab');
    eq(st.tabs[0].displayUrl, 'kiwi://start', 'start tab display URL');
    check(st.tabs[0].active || st.activeId === st.tabs[0].id, 'first tab active');
    eq(st.settings.search_provider, 'google', 'default search provider is Google');
    check(Array.isArray(st.providers) && st.providers.length >= 5, 'providers list present');
    eq(await overlayIds(chrome), [], 'no overlays open at start');
    ok('one Kiwi Start tab, Google default, no overlays');
  });

  await step('app menu opens, is compact, closes with Escape', async () => {
    await click(chrome, '#menuBtn');
    const ov = await waitOverlay(chrome, 'app-menu');
    const info = await chrome.evaluate(`(() => {
      const menu = document.querySelector('.menu');
      const r = menu.getBoundingClientRect();
      const items = Array.from(menu.querySelectorAll('.menu-item')).map(b => b.querySelector('.mi-label').textContent);
      const icons = menu.querySelectorAll('.mi-icon, .menu-item svg').length;
      const cs = getComputedStyle(menu);
      return { items, icons, left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight,
        radius: cs.borderRadius, shadow: cs.boxShadow, anim: cs.animationName, zval: menu.querySelector('.z-val').textContent };
    })()`);
    eq(info.items, ['New tab', 'New private tab', 'Bookmarks', 'History', 'Downloads', 'Find on page', 'Settings', 'Keyboard shortcuts', 'Clear browsing data', 'About Kiwi'], 'app menu entries');
    eq(info.icons, 0, 'app menu has no icon clutter');
    eq(info.anim, 'none', 'menu has no entrance animation');
    eq(info.zval, '100%', 'zoom readout');
    check(info.right <= info.vw - 6 && info.right > info.vw - 40, 'menu right-aligned near menu button');
    check(info.top >= 84 && info.top < 120, 'menu anchored below the toolbar');
    check(info.left > info.vw * 0.5, 'menu anchored on the right side');
    // ArrowDown moves focus into the items; Escape closes.
    const before = await chrome.evaluate('document.activeElement.className');
    await key(chrome, 'ArrowDown');
    const after = await chrome.evaluate('document.activeElement.className');
    check(/menu-item/.test(after), 'ArrowDown focuses first menu item (was ' + before + ', now ' + after + ')');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    await waitStrip(chrome);
    ok('flat menu anchored at button, no icons/animations, keyboard navigable');
  });

  await step('omnibox: URL direct navigation', async () => {
    await focusOmnibox();
    const sug = await chrome.evaluate(`(() => Array.from(document.querySelectorAll('.omni-drop .omni-row .or-title')).map(x => x.textContent))()`);
    check(Array.isArray(sug), 'dropdown present');
    check(await chrome.evaluate(`!!window.__K.findOverlay('omnibox')`), 'omnibox overlay active');
    await typeInto(chrome, '#omnibox', BASE + '/page1');
    const rows = await chrome.evaluate(`Array.from(document.querySelectorAll('.omni-drop .omni-row')).map(r => ({ t: r.querySelector('.or-title').textContent, tag: r.querySelector('.or-tag') ? r.querySelector('.or-tag').textContent : '' }))`);
    check(rows.length >= 2 && rows[0].tag === 'Open', 'URL candidate first: ' + JSON.stringify(rows[0]));
    check(rows.some((r) => r.tag === 'Search'), 'search alternative offered');
    await key(chrome, 'Enter', { wait: 150 });
    await waitNoOverlay(chrome);
    await waitState(chrome, `s.tabs.some(t => t.displayUrl === ${JSON.stringify(BASE + '/page1')})`);
    await waitState(chrome, `s.tabs.some(t => t.displayUrl === ${JSON.stringify(BASE + '/page1')} && t.title === 'Kiwi Test One' && !t.loading)`, 9000);
    const t = await activeTab();
    check(/^http:\/\/127\.0\.0\.1:\d+\/page1$/.test(t.url), 'tab URL is ' + t.url);
    eq(t.internal, false, 'web page is not internal');
    check(await chrome.evaluate(`document.getElementById('omnibox').value === ${JSON.stringify(BASE + '/page1')}`), 'omnibox shows page URL');
    const p = await connectPage('/page1');
    eq(await p.evaluate(`document.getElementById('h1').textContent`), 'Kiwi Test One', 'page title heading');
    p.close();
    ok('typed URL navigated directly to ' + t.displayUrl);
  });

  await step('page links + back / forward / home toolbar buttons', async () => {
    let p = await connectPage('/page1');
    await clickPage(p, '#link2');
    await waitState(chrome, `s.tabs.some(t => t.displayUrl === ${JSON.stringify(BASE + '/page2')} && t.title === 'Kiwi Test Two' && !t.loading)`, 9000);
    p.close();
    let t = await activeTab();
    check(t.canGoBack === true && t.canGoForward === false, 'after link: canGoBack only');
    const backDisabled = await chrome.evaluate(`document.getElementById('backBtn').disabled`);
    check(backDisabled === false, 'back button enabled');
    await click(chrome, '#backBtn');
    await waitState(chrome, `s.tabs.some(t => t.displayUrl === ${JSON.stringify(BASE + '/page1')} && t.title === 'Kiwi Test One' && !t.loading && t.canGoForward === true)`, 9000);
    t = await activeTab();
    check(t.canGoForward === true, 'forward enabled after going back');
    await click(chrome, '#fwdBtn');
    await waitState(chrome, `s.tabs.some(t => t.displayUrl === ${JSON.stringify(BASE + '/page2')} && t.title === 'Kiwi Test Two' && !t.loading && t.canGoBack === true && t.canGoForward === false)`, 9000);
    await click(chrome, '#homeBtn');
    await waitState(chrome, `s.tabs.some(t => t.url === 'kiwi://ui/newtab.html' && t.active)`, 9000);
    const st = await state(chrome);
    const newtab = st.tabs.find((x) => x.id === st.activeId);
    eq(newtab.displayUrl, 'kiwi://start', 'home button opens Kiwi Start');
    await waitState(chrome, `s.tabs.find(t => t.id === s.activeId).displayUrl === 'kiwi://start' && !s.tabs.find(t => t.id === s.activeId).loading`, 9000);
    ok('link navigation, back, forward and home work');
  });

  await step('omnibox: search query stays a search', async () => {
    await omniGo('kiwi bird facts', { expectFirst: true });
    await waitNoOverlay(chrome);
    await waitState(chrome, `s.tabs.some(t => t.active && t.url.startsWith('https://www.google.com/search?q=kiwi%20bird%20facts'))`, 8000);
    const t = await activeTab();
    check(t.url.includes('google.com/search?q=kiwi%20bird%20facts'), 'Google search URL built with encoded query: ' + t.url);
    // Back home so we do not depend on external network.
    await click(chrome, '#homeBtn');
    await waitState(chrome, `s.tabs.find(t => t.id === s.activeId).displayUrl === 'kiwi://start' && !s.tabs.find(t => t.id === s.activeId).loading`, 9000);
    ok('query went to Google search URL (not treated as a host)');
  });

  await step('omnibox: bare host with path opens as URL', async () => {
    await omniGo('example.com/path');
    await waitState(chrome, `s.tabs.some(t => t.active && t.url === 'https://example.com/path')`, 6000);
    const t = await activeTab();
    eq(t.url, 'https://example.com/path', 'bare host resolved to https URL');
    await click(chrome, '#homeBtn');
    await waitState(chrome, `s.tabs.find(t => t.id === s.activeId).displayUrl === 'kiwi://start' && !s.tabs.find(t => t.id === s.activeId).loading`, 9000);
    ok('bare host https://example.com/path opened directly');
  });

  await step('new tab button focuses omnibox with suggestions', async () => {
    await click(chrome, '#newTabBtn');
    await waitState(chrome, `s.tabs.length === 2`);
    await waitOverlay(chrome, 'omnibox');
    eq(await chrome.evaluate('document.activeElement.id'), 'omnibox', 'omnibox focused for new tab');
    const t = await activeTab();
    eq(t.displayUrl, 'kiwi://start', 'new tab starts on Kiwi Start');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    ok('new tab opened and omnibox focused');
  });

  await step('navigate second tab, switch tabs in strip', async () => {
    await omniGo(BASE + '/page2');
    await waitState(chrome, `s.tabs.filter(t => t.displayUrl === ${JSON.stringify(BASE + '/page2')}).length === 1 && s.tabs.filter(t => t.displayUrl === ${JSON.stringify(BASE + '/page2')})[0].title === 'Kiwi Test Two' && !s.tabs.filter(t => t.displayUrl === ${JSON.stringify(BASE + '/page2')})[0].loading`, 9000);
    let list = await tabs();
    eq(list.length, 2, 'two tabs');
    eq(list[0].displayUrl, 'kiwi://start', 'first tab still on start');
    eq(list[1].displayUrl, BASE + '/page2', 'second tab on page2');
    eq(list[1].active, true, 'second tab active');
    // Click the first tab in the strip.
    const r = await chrome.evaluate(`(() => { const el = document.querySelectorAll('#tabs .tab')[0]; const b = el.getBoundingClientRect(); return { x: b.left + 40, y: b.top + b.height / 2 }; })()`);
    await mouseClickAt(chrome, r.x, r.y);
    await waitState(chrome, `s.tabs[0].active === true && s.activeId === s.tabs[0].id`);
    await waitChrome(chrome, `window.__K.activeTab().displayUrl === 'kiwi://start'`, 4000);
    list = await tabs();
    eq(list[0].active, true, 'first tab active after strip click');
    ok('strip click switches tabs');
  });

  await step('tab context menu: duplicate, mute, close others/right, reopen', async () => {
    // Activate the page2 tab again via right-click (context click also activates? no, just opens menu).
    const tabSel = '#tabs .tab:nth-child(2)';
    await click(chrome, tabSel, { wait: 140 }); // make active
    await waitState(chrome, `s.tabs[1] && s.tabs[1].active === true`);
    await rightClick(chrome, tabSel);
    await waitOverlay(chrome, 'tab-menu');
    const items = await chrome.evaluate(`Array.from(document.querySelectorAll('.menu .menu-item')).map(b => ({ id: b.getAttribute('data-mi'), label: b.textContent }))`);
    check(items.some((i) => i.id === 'duplicate') && items.some((i) => i.id === 'close-right' && i.label.includes('Close tabs to the right')) && items.some((i) => i.id === 'close-right') && items.some((i) => i.id === 'close-others' && i.label.includes('Close other tabs')), 'tab menu has expected actions');
    check(items.find((i) => i.id === 'close-right').label === 'Close tabs to the right', 'close-right label');
    await click(chrome, '.menu-item[data-mi="duplicate"]');
    await waitState(chrome, `s.tabs.length === 3 && s.tabs[2].active === true`);
    await waitNoOverlay(chrome);
    await waitState(chrome, `s.tabs[2].title === 'Kiwi Test Two' && s.tabs[2].displayUrl === ${JSON.stringify(BASE + '/page2')} && !s.tabs[2].loading`, 9000);
    let list = await tabs();
    eq(list.map((t) => t.displayUrl.replace(BASE, '')), ['kiwi://start', '/page2', '/page2'], 'duplicate tab inserted to the right and activated');
    ok('duplicate tab from context menu');

    // Mute toggle via context menu
    await rightClick(chrome, '#tabs .tab:nth-child(3)');
    await waitOverlay(chrome, 'tab-menu');
    await click(chrome, '.menu-item[data-mi="mute"]');
    await waitState(chrome, `s.tabs[2].muted === true`);
    await waitNoOverlay(chrome);
    await rightClick(chrome, '#tabs .tab:nth-child(3)');
    await waitOverlay(chrome, 'tab-menu');
    const muteLabel = await chrome.evaluate(`document.querySelector('.menu-item[data-mi="mute"] .mi-label').textContent`);
    eq(muteLabel, 'Unmute tab', 'mute item flips to Unmute tab');
    await click(chrome, '.menu-item[data-mi="mute"]');
    await waitState(chrome, `s.tabs[2].muted === false`);
    await waitNoOverlay(chrome);
    ok('mute / unmute from tab menu');

    // Close others from the first tab's menu.
    await rightClick(chrome, '#tabs .tab:nth-child(1)');
    await waitOverlay(chrome, 'tab-menu');
    await click(chrome, '.menu-item[data-mi="close-others"]');
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].active === true`);
    await waitNoOverlay(chrome);
    eq((await tabs())[0].displayUrl, 'kiwi://start', 'close others kept the first tab');
    ok('close other tabs');

    // Reopen closed tab (Ctrl+Shift+T on chrome target).
    await key(chrome, 't', { ctrl: true, shift: true });
    await waitState(chrome, `s.tabs.length === 2 && s.tabs[1].active === true`);
    await waitNoOverlay(chrome).catch(() => {});
    eq((await tabs())[1].displayUrl, BASE + '/page2', 'reopened closed tab is page2');
    ok('reopen closed tab');

    // Ctrl+T opens a third tab; close-right from first tab leaves one tab.
    await key(chrome, 't', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 3`);
    await waitOverlay(chrome, 'omnibox');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    await rightClick(chrome, '#tabs .tab:nth-child(1)');
    await waitOverlay(chrome, 'tab-menu');
    await click(chrome, '.menu-item[data-mi="close-right"]');
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].displayUrl === 'kiwi://start'`);
    await waitNoOverlay(chrome);
    ok('close tabs to the right');

    // Ctrl+W closes the active tab; keep a spare tab so the window stays open.
    await key(chrome, 't', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 2`);
    await waitOverlay(chrome, 'omnibox');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 1`);
    eq((await tabs())[0].displayUrl, 'kiwi://start', 'Ctrl+W closed the new tab');
    ok('Ctrl+W closes active tab');
  });

  await step('tab drag reorder', async () => {
    // Build 3 tabs: start (existing), page1, page2.
    await omniGo(BASE + '/page1');
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].displayUrl === ${JSON.stringify(BASE + '/page1')} && s.tabs[0].title === 'Kiwi Test One' && !s.tabs[0].loading`, 9000);
    // New tab via Ctrl+T then navigate page2.
    await key(chrome, 't', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 2`);
    await omniGo(BASE + '/page2');
    await waitState(chrome, `s.tabs.length === 2 && s.tabs[1].displayUrl === ${JSON.stringify(BASE + '/page2')} && !s.tabs[1].loading && s.tabs[1].title === 'Kiwi Test Two'`, 9000);
    // New tab (empty) via button, keep as third.
    await click(chrome, '#newTabBtn');
    await waitState(chrome, `s.tabs.length === 3 && s.tabs[2].displayUrl === 'kiwi://start'`);
    await waitOverlay(chrome, 'omnibox');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    // Drag tab 3 to the far left.
    const pos = await chrome.evaluate(`(() => {
      const strip = document.getElementById('tabStrip').getBoundingClientRect();
      const t3 = document.querySelectorAll('#tabs .tab')[2].getBoundingClientRect();
      const t1 = document.querySelectorAll('#tabs .tab')[0].getBoundingClientRect();
      return { sx: t3.left + 34, sy: t3.top + t3.height / 2, ex: t1.left + 6, ey: t3.top + t3.height / 2 };
    })()`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.sx, y: pos.sy });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.sx, y: pos.sy, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      const x = pos.sx + ((pos.ex - pos.sx) * i) / 8;
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: pos.sy, button: 'left', buttons: 1 });
      await sleep(25);
    }
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.ex, y: pos.ey, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(200);
    await waitState(chrome, `s.tabs[0].displayUrl === 'kiwi://start' && s.tabs[1].displayUrl === ${JSON.stringify(BASE + '/page1')} && s.tabs[2].displayUrl === ${JSON.stringify(BASE + '/page2')}`, 5000);
    const list = await tabs();
    eq(list.map((t) => t.displayUrl), ['kiwi://start', BASE + '/page1', BASE + '/page2'], 'tabs reordered by drag');
    check(list[0].active === true, 'dragged tab stays active');
    ok('drag reordered the active tab from index 2 to 0');
    // Clean up: close the two extra tabs from the left one using context menu close-right.
    await rightClick(chrome, '#tabs .tab:nth-child(1)');
    await waitOverlay(chrome, 'tab-menu');
    await click(chrome, '.menu-item[data-mi="close-right"]');
    await waitState(chrome, `s.tabs.length === 1`);
    await waitNoOverlay(chrome);
  });

  await step('zoom: menu buttons, badge, keyboard shortcuts', async () => {
    await omniGo(BASE + '/page1');
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].displayUrl === ${JSON.stringify(BASE + '/page1')} && !s.tabs[0].loading`, 9000);
    await click(chrome, '#menuBtn');
    await waitOverlay(chrome, 'app-menu');
    await click(chrome, '.menu-zoom [data-zoom="1"]');
    await waitState(chrome, `s.tabs[0].zoom > 1.05 && s.tabs[0].zoom < 1.2`);
    const valAfter = await chrome.evaluate(`document.querySelector('.menu-zoom .z-val').textContent`);
    check(/110%|110 %/.test(valAfter), 'open menu zoom readout updates: ' + valAfter);
    await click(chrome, '.menu-zoom [data-zoom="0"]');
    await waitState(chrome, `Math.abs(s.tabs[0].zoom - 1) < 0.001`);
    await click(chrome, '.menu-zoom [data-zoom="-1"]');
    await waitState(chrome, `s.tabs[0].zoom < 0.95 && s.tabs[0].zoom > 0.8`);
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    const badge = await chrome.evaluate(`(() => { const b = document.getElementById('zoomBadge'); return { hidden: b.hidden, text: b.textContent }; })()`);
    check(badge.hidden === false && badge.text === '90%', 'zoom badge shows 90%: ' + JSON.stringify(badge));
    await click(chrome, '#zoomBadge');
    await waitState(chrome, `Math.abs(s.tabs[0].zoom - 1) < 0.001`);
    check(await chrome.evaluate(`document.getElementById('zoomBadge').hidden === true`), 'badge hidden at 100%');
    // Page-forwarded zoom shortcuts (bridge.js -> page-shortcut -> core).
    const p = await connectPage('/page1');
    await p.send('Runtime.enable');
    await key(p, '-', { ctrl: true });
    await waitState(chrome, `s.tabs[0].zoom < 0.95`);
    await key(p, '0', { ctrl: true });
    await waitState(chrome, `Math.abs(s.tabs[0].zoom - 1) < 0.001`);
    p.close();
    ok('menu zoom, badge reset and Ctrl+- / Ctrl+0 shortcuts work');
  });

  await step('find in page', async () => {
    // Ctrl+F from the chrome strip.
    await key(chrome, 'f', { ctrl: true, wait: 150 });
    await waitChrome(chrome, `(() => { const b = document.getElementById('findBar'); return !b.hidden && document.activeElement && document.activeElement.id === 'findInput'; })()`, 5000, 'find bar opens');
    await typeInto(chrome, '#findInput', 'kiwi');
    await waitState(chrome, `s.tabs[0].find && s.tabs[0].find.open === true && s.tabs[0].find.query === 'kiwi' && s.tabs[0].find.matches >= 8`, 5000);
    const f1 = await activeTab().then((t) => t.find);
    check(f1.matches >= 8, 'multiple kiwi matches: ' + f1.matches);
    eq(f1.unsupported, false, 'find supported on web page');
    let cnt = await chrome.evaluate(`document.getElementById('findCount').textContent`);
    eq(cnt, `1 of ${f1.matches}`, 'find counter initial');
    await click(chrome, '#findNext');
    await waitState(chrome, `s.tabs[0].find.active === 1`);
    cnt = await chrome.evaluate(`document.getElementById('findCount').textContent`);
    eq(cnt, `2 of ${f1.matches}`, 'find counter after Next');
    await click(chrome, '#findPrev');
    await waitState(chrome, `s.tabs[0].find.active === 0`);
    await key(chrome, 'Enter');
    await waitState(chrome, `s.tabs[0].find.active === 1`);
    // Case-sensitive.
    await click(chrome, '#findCase');
    await waitState(chrome, `s.tabs[0].find.caseSensitive === true && s.tabs[0].find.matches < ${f1.matches} && s.tabs[0].find.matches >= 3`, 5000);
    cnt = await chrome.evaluate(`document.getElementById('findCount').textContent`);
    check(/of \d+$/.test(cnt) && !cnt.startsWith('1 of ' + f1.matches), 'case-sensitive count ' + cnt);
    const csMatches = (await activeTab()).find.matches;
    // Close with Escape inside the find field.
    await click(chrome, '#findInput', { wait: 40 });
    await key(chrome, 'Escape', { wait: 120 });
    await waitChrome(chrome, `document.getElementById('findBar').hidden === true`, 4000, 'find bar hidden after Esc');
    await waitState(chrome, `!s.tabs[0].find || s.tabs[0].find.open === false`, 4000);
    ok('find bar: matches=' + f1.matches + ', case-sensitive=' + csMatches + ', navigation and Esc close work');

    // Reopen with Ctrl+F, then close via Escape forwarded from the page (bridge.js).
    await key(chrome, 'f', { ctrl: true, wait: 150 });
    await waitChrome(chrome, `!document.getElementById('findBar').hidden`, 5000, 'find bar reopens');
    await waitState(chrome, `s.tabs[0].find && s.tabs[0].find.open === true && s.tabs[0].find.query === 'kiwi'`, 5000);
    const p = await connectPage('/page1');
    await key(p, 'Escape', { wait: 180 });
    await waitChrome(chrome, `document.getElementById('findBar').hidden === true`, 5000, 'Esc from page closes find');
    await waitState(chrome, `!s.tabs[0].find || s.tabs[0].find.open === false`, 5000);
    p.close();
    ok('Ctrl+F reopens with last query; Escape forwarded from the page closes it');
  });

  await step('slow page: loading state + stop button', async () => {
    // Open new tab to keep page1 handy.
    await key(chrome, 't', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 2`);
    await waitOverlay(chrome, 'omnibox');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    await omniGo(BASE + '/slow?ms=3500');
    await waitState(chrome, `s.tabs[1].loading === true`, 4000, 'slow tab loading');
    const rb = await chrome.evaluate(`document.getElementById('reloadBtn').classList.contains('loading')`);
    check(rb === true, 'reload button shows stop state while loading');
    await click(chrome, '#reloadBtn', { wait: 150 });
    await waitState(chrome, `s.tabs[1].loading === false`, 4000, 'stopped loading');
    await sleep(500);
    const t = await activeTab();
    check(t.title !== 'Slow page', 'stopped page did not finish loading (title=' + t.title + ')');
    // Close this tab (back to page1).
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].displayUrl === ${JSON.stringify(BASE + '/page1')}`);
    await waitNoOverlay(chrome).catch(() => {});
    ok('loading indicator and stop worked');
  });

  await step('error page for unreachable site + Try again', async () => {
    await key(chrome, 't', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 2`);
    await waitOverlay(chrome, 'omnibox');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    await omniGo('http://127.0.0.1:1/');
    await waitState(chrome, `s.tabs[1].hasError === true`, 12000, 'error page tab');
    const t = await activeTab();
    const errUrl = t.url;
    check(t.hasError === true, 'tab flagged hasError');
    // Kiwi keeps the failed address in the tab/omnibox and renders the
    // bundled error page inside the tab.
    check(errUrl.includes('127.0.0.1:1'), 'tab keeps the failed URL: ' + t.displayUrl);
    const p = await connectPage('/error.html');
    await waitFor(async () => {
      const v = await p.evaluate(`document.getElementById('errUrl') ? document.getElementById('errUrl').textContent : ''`);
      return typeof v === 'string' && v.includes('127.0.0.1:1');
    }, 5000, 100);
    const title = await p.evaluate(`document.getElementById('errTitle').textContent`);
    check(/find that address|reach this site|didn/i.test(title), 'friendly error title: ' + title);
    const urlText = await p.evaluate(`document.getElementById('errUrl').textContent`);
    check(urlText.includes('127.0.0.1:1'), 'error page shows failed URL: ' + urlText);
    // Try again button.
    await clickPage(p, '#retryBtn');
    await sleep(700);
    await waitState(chrome, `s.tabs[1].hasError === true`, 8000, 'still error after retry');
    p.close();
    const sidebarError = await chrome.evaluate(`document.getElementById('siteIcon').classList.contains('danger')`);
    check(sidebarError === true, 'omnibox site icon shows danger state');
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 1`);
    await waitNoOverlay(chrome).catch(() => {});
    ok('error page rendered with retry; site icon marked danger');
  });

  await step('shortcuts: Ctrl+T, Ctrl+L (from page), Escape', async () => {
    const p = await connectPage('/page1');
    // Ctrl+L forwarded from page -> omnibox focused with overlay.
    await key(p, 'l', { ctrl: true, wait: 200 });
    await waitOverlay(chrome, 'omnibox');
    eq(await chrome.evaluate('document.activeElement.id'), 'omnibox', 'Ctrl+L focused omnibox');
    check(await chrome.evaluate(`document.getElementById('omnibox').value === ${JSON.stringify(BASE + '/page1')}`), 'omnibox shows current URL');
    // Typing+Escape restores URL.
    await typeInto(chrome, '#omnibox', 'not a real address');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    eq(await chrome.evaluate(`document.getElementById('omnibox').value`), BASE + '/page1', 'Escape reverted omnibox text');
    // Ctrl+T via page shortcut forwarding.
    await key(p, 't', { ctrl: true, wait: 200 });
    await waitState(chrome, `s.tabs.length === 2 && s.tabs[1].active === true`);
    await waitOverlay(chrome, 'omnibox');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    // Ctrl+Shift+N private tab quick check (full private test in t3).
    await key(p, 'n', { ctrl: true, shift: true, wait: 200 });
    await waitState(chrome, `s.tabs.length === 3 && s.tabs[2].isPrivate === true && s.tabs[2].active === true`, 5000);
    await waitOverlay(chrome, 'omnibox');
    await key(chrome, 'Escape');
    await waitNoOverlay(chrome);
    p.close();
    // Close the two extra tabs back to page1.
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 2`);
    await waitNoOverlay(chrome).catch(() => {});
    await key(chrome, 'w', { ctrl: true });
    await waitState(chrome, `s.tabs.length === 1 && s.tabs[0].displayUrl === ${JSON.stringify(BASE + '/page1')}`);
    await waitNoOverlay(chrome).catch(() => {});
    ok('Ctrl+L, Ctrl+T, Ctrl+Shift+N and Escape behave');
  });

  await step('no runtime errors in chrome console', async () => {
    eq(errors, [], 'console/runtime errors');
    ok('zero chrome console errors/warnings of type error');
  });

  console.log('\nT1 PASSED (' + results.length + ' steps)');
} catch (e) {
  console.log('\nT1 FAILED: ' + e.message);
  console.log('Console errors:', errors);
  process.exitCode = 1;
} finally {
  try { await srv.close(); } catch (_) {}
  closeCdp(chrome);
  // Exit even if a step failed before closing a page CDP socket.
  setTimeout(() => process.exit(process.exitCode || 0), 150);
}
