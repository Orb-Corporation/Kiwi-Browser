// Local HTTP fixture server for Kiwi end-to-end tests.
// Run standalone (`node tests/e2e/server.mjs`) or import startServer().
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function page(title, body, extraHead = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:15px "Segoe UI",sans-serif;margin:36px;line-height:1.5;background:#f7f7f2;color:#1c241c}
a{color:#3b6b12} input{font:inherit;padding:5px 8px} .card{max-width:760px;margin:0 auto;background:#fff;border:1px solid #d8ddd0;border-radius:10px;padding:22px 26px}
button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #aab4a4;background:#fff;cursor:pointer}</style>${extraHead}</head>
<body><div class="card">${body}</div></body></html>`;
}

export async function startServer(port = 0) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const send = (status, type, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      res.end(body);
    };

    if (path === '/') {
      return send(302, 'text/plain', '', { Location: '/page1' });
    }

    if (path === '/page1') {
      const body = `<h1 id="h1">Kiwi Test One</h1>
<p id="text">The kiwi is a small flightless bird from New Zealand. Kiwi fruit is green and fuzzy. A kiwi keeps its nest hidden. KIWI starts with K. There are many kiwi facts here: kiwi, Kiwi, and more kiwi.</p>
<p><a id="link2" href="/page2">Go to page two</a> · <a id="link3" href="/page3?q=hello%20kiwi">Go to page three</a> · <a id="setcookie" href="/setcookie">Set a test cookie</a></p>
<p><label for="edit">Text box:</label> <input id="edit" type="text" value="hello kiwi world" size="34"></p>
<p id="dl-links">
  <a id="dl-small" href="/download?file=small.txt">Download small.txt</a> ·
  <a id="dl-big" href="/download?file=big.bin&size=1200000&chunk=40000&delay=80">Download big.bin (slow)</a> ·
  <a id="dl-exe" href="/download?file=tool.exe">Download tool.exe</a> ·
  <a id="dl-unknown" href="/download?file=unknown.bin&chunked=1">Download unknown.bin (chunked)</a>
</p>
<p><a id="perm-link" href="/permission">Open permission test page</a> · <a id="slow-link" href="/slow?ms=4000">Slow page</a> · <a id="missing-link" href="/missing-page-404">Missing page</a></p>`;
      return send(200, 'text/html; charset=utf-8', page('Kiwi Test One', body));
    }

    if (path === '/page2') {
      const body = `<h1 id="h1">Kiwi Test Two</h1>
<p id="text">This is the second test page. It has a link back to the first page.</p>
<p><a id="link1" href="/page1">Back to page one</a></p>`;
      return send(200, 'text/html; charset=utf-8', page('Kiwi Test Two', body));
    }

    if (path === '/page3') {
      const q = url.searchParams.get('q') || '';
      const body = `<h1 id="h1">Page Three</h1><p id="q">Query: ${esc(q)}</p><p><a id="link1" href="/page1">Back to page one</a></p>`;
      return send(200, 'text/html; charset=utf-8', page('Page Three ' + q, body));
    }

    if (path === '/setcookie') {
      const name = url.searchParams.get('name') || 'kiwi_test';
      const value = url.searchParams.get('value') || 'choco';
      const body = `<h1 id="h1">Cookie set</h1><p id="text">This page stored a cookie named ${esc(name)} in the current profile.</p><p><a href="/page1">Back to page one</a></p>`;
      return send(200, 'text/html; charset=utf-8', page('Cookie set', body), {
        'Set-Cookie': `${name}=${value}; Path=/; Max-Age=3600; SameSite=Lax`,
      });
    }

    if (path === '/cookieecho') {
      const body = `<h1 id="h1">Cookie echo</h1>
<p>The title of this page is set from the cookies visible to its session.</p>
<script>
document.title = 'Cookie echo ' + (document.cookie || 'none');
</script>`;
      return send(200, 'text/html; charset=utf-8', page('Cookie echo', body));
    }

    if (path === '/permission') {
      const body = `<h1 id="h1">Permission test</h1>
<p>The button below asks the browser for notification permission.</p>
<p><button id="ask" type="button">Ask for notifications</button></p>
<p id="res">No result yet.</p>
<script>
document.getElementById('ask').addEventListener('click', function () {
  var out = document.getElementById('res');
  try {
    Notification.requestPermission().then(function (r) { out.textContent = 'result:' + r; document.title = 'Permission result: ' + r; })
      .catch(function (e) { out.textContent = 'error:' + e; });
  } catch (e) { out.textContent = 'error:' + e; }
});
</script>`;
      return send(200, 'text/html; charset=utf-8', page('Permission test', body));
    }

    if (path === '/slow') {
      const ms = Math.min(15000, Number(url.searchParams.get('ms')) || 2000);
      const body = `<h1 id="h1">Slow page loaded</h1><p id="text">This page took ${ms} ms to arrive.</p><p><a href="/page1">Back</a></p>`;
      const timer = setTimeout(() => { try { send(200, 'text/html; charset=utf-8', page('Slow page', body)); } catch (_) {} }, ms);
      req.on('close', () => clearTimeout(timer));
      return;
    }

    if (path === '/download') {
      const file = (url.searchParams.get('file') || 'file.bin').replace(/[^A-Za-z0-9._-]/g, '_');
      const chunked = url.searchParams.get('chunked') === '1';
      const size = Math.min(20 * 1024 * 1024, Number(url.searchParams.get('size')) || (file === 'small.txt' ? 120 : 2048));
      const chunk = Math.max(1024, Number(url.searchParams.get('chunk')) || 40000);
      const delay = Math.min(1000, Number(url.searchParams.get('delay')) || 0);
      const headers = {
        'Content-Disposition': `attachment; filename="${file}"`,
        'Content-Type': file.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      };
      let start = 0;
      let status = 200;
      const range = req.headers.range;
      if (range && !chunked) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (m) {
          start = Math.min(size, Number(m[1]));
          status = 206;
          headers['Content-Range'] = `bytes ${start}-${size - 1}/${size}`;
        }
      }
      headers['Content-Length'] = String(size - start);
      if (chunked) delete headers['Content-Length'];
      res.writeHead(status, headers);
      if (req.method === 'HEAD') return res.end();

      const makeChunk = (offset, len) => {
        if (file === 'small.txt') {
          const line = 'Kiwi test download file. Small enough to finish right away.\n';
          return Buffer.from(line.repeat(4).slice(offset, offset + len));
        }
        const buf = Buffer.alloc(len);
        for (let i = 0; i < len; i++) buf[i] = (offset + i) % 251;
        return buf;
      };

      if (delay <= 0) {
        // Send in a few pieces so progress events fire.
        let pos = start;
        const step = file === 'small.txt' ? (size - start || 1) : Math.min(chunk, 32768);
        const pump = () => {
          if (res.writableEnded || res.destroyed) return;
          if (pos >= size) return res.end();
          const len = Math.min(step, size - pos);
          res.write(makeChunk(pos, len));
          pos += len;
          if (pos >= size) return res.end();
          setTimeout(pump, 5);
        };
        pump();
        return;
      }

      let pos = start;
      let closed = false;
      let timer = null;
      req.on('close', () => { closed = true; if (timer) clearTimeout(timer); });
      res.on('close', () => { closed = true; if (timer) clearTimeout(timer); });
      const pump = () => {
        if (closed || res.writableEnded || res.destroyed) return;
        if (pos >= size) { try { res.end(); } catch (_) {} return; }
        const len = Math.min(chunk, size - pos);
        try { res.write(makeChunk(pos, len)); } catch (_) { closed = true; return; }
        pos += len;
        timer = setTimeout(pump, delay);
      };
      pump();
      return;
    }

    if (path === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }

    const body = `<h1 id="h1">Not found</h1><p id="text">No test page at ${esc(path)}.</p><p><a href="/page1">Back to page one</a></p>`;
    return send(404, 'text/html; charset=utf-8', page('Not found', body));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  return {
    server,
    port: actualPort,
    base: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try {
        server.close(finish);
        if (server.closeAllConnections) server.closeAllConnections();
      } catch (_) { finish(); }
      setTimeout(finish, 500).unref();
    }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await startServer(Number(process.env.KIWI_TEST_PORT) || 8765);
  console.log('Kiwi test server listening on ' + s.base);
}
