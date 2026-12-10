// Automatic check of the site, to run before each commit:
//   node tests/verifier.mjs [data folder]
// It checks that the two version numbers match and that the data follow their format (tests/donnees.mjs), then opens both logbooks in a hidden Chrome, with a copy of the data
// (the real data folder is never written), goes through every tab, the rank panel, the album and the whole recap,
// checks that the film goes on by itself and that the site can make the recap's MP4 video and PDF book, and fails on the smallest JavaScript error.
// Needs Node 22 or later and Google Chrome. No package to install.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifierDonnees } from './donnees.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = resolve(process.argv[2] || join(SITE, 'demo'));   // the example logbooks, unless another data folder is given
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 8790 + Math.floor(Math.random() * 100), DEBUG = PORT + 200;
const problems = [];
const fail = m => { problems.push(m); console.log('  ✗ ' + m); };
const ok = m => console.log('  ✓ ' + m);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 1. Versions and syntax
console.log('Site files');
const meta = (readFileSync(join(SITE, 'index.html'), 'utf8').match(/name="app-version" content="([^"]+)"/) || [])[1];
const file = readFileSync(join(SITE, 'version.txt'), 'utf8').trim();
meta === file ? ok(`version ${meta} is the same in index.html and version.txt`) : fail(`different version: index.html = ${meta}, version.txt = ${file}`);
for (const f of ['app.js', 'airports.js', 'world.js']) {
  try { execFileSync(process.execPath, ['--check', join(SITE, f)], { stdio: 'pipe' }); ok(`${f} has no syntax error`); }
  catch (e) { fail(`${f}: ${String(e.stderr).split('\n').slice(0, 4).join(' ')}`); }
}

// The installed app (Android): its description file and icons
try {
  const m = JSON.parse(readFileSync(join(SITE, 'manifest.webmanifest'), 'utf8'));
  const missing = (m.icons || []).map(i => i.src).filter(f => !existsSync(join(SITE, f)));
  const sizes = (m.icons || []).map(i => i.sizes);
  if (missing.length) fail(`manifest.webmanifest: missing icons (${missing.join(', ')})`);
  else if (!m.name || !m.start_url || m.display !== 'standalone' || !sizes.includes('192x192') || !sizes.includes('512x512')) fail('manifest.webmanifest is incomplete (name, start_url, display standalone, icons 192 and 512)');
  else ok('installable app: manifest.webmanifest and icons');
  execFileSync(process.execPath, ['--check', join(SITE, 'sw.js')], { stdio: 'pipe' });
  const shell = readFileSync(join(SITE, 'sw.js'), 'utf8').match(/const SHELL = \[([\s\S]*?)\];/)[1].match(/'([^']+)'/g).map(x => x.slice(1, -1)).filter(f => f !== './');
  const lost = shell.filter(f => !existsSync(join(SITE, f)));
  lost.length ? fail(`sw.js: files kept for offline use not found (${lost.join(', ')})`) : ok(`sw.js has no error, ${shell.length} files kept for offline use`);
} catch (e) { fail(`installable app: ${String(e.stderr || e.message).split('\n')[0]}`); }

// 1b. The format of the data (docs/GUIDE.md, section 5)
console.log('Data format');
{
  const { errors, warnings, counts } = verifierDonnees(DATA);
  for (const w of warnings) console.log('  ? ' + w);
  for (const e of errors) fail(e);
  if (!errors.length) ok(`correct format (${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', ')})`);
}
{
  // The example logbooks of the demo mode (demo/), public: same format, and nothing private
  const { errors, counts } = verifierDonnees(join(SITE, 'demo'));
  for (const e of errors) fail('demo: ' + e);
  if (!errors.length) ok(`demo logbooks have the correct format (${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', ')})`);
}

// 2. A copy of the data, the test server and a hidden Chrome
const tmp = mkdtempSync(join(tmpdir(), 'carnet-test-'));
const copy = join(tmp, 'data');
// The travelers of the data folder (config.json), and their files
const TRAVELERS = existsSync(join(DATA, 'config.json')) ? JSON.parse(readFileSync(join(DATA, 'config.json'), 'utf8')).travelers || [] : [];
for (const f of ['config.json', 'album.json', ...TRAVELERS.map(t => t.file)]) if (existsSync(join(DATA, f))) cpSync(join(DATA, f), join(copy, f));
const server = spawn('python3', ['-I', join(SITE, 'tests', 'fake_github.py'), SITE, copy, String(PORT)], { stdio: 'ignore' });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${join(tmp, 'chrome')}`,
  '--no-first-run', '--no-default-browser-check',
  // SANS_CDN=1: the public servers for libraries and fonts are blocked, to prove that the site does not depend on them
  ...(process.env.SANS_CDN ? ['--host-resolver-rules=MAP cdnjs.cloudflare.com 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP fonts.googleapis.com 127.0.0.1, MAP fonts.gstatic.com 127.0.0.1, MAP unpkg.com 127.0.0.1'] : []), '--window-size=1100,900', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const stop = () => { try { chrome.kill(); } catch (e) {} try { server.kill(); } catch (e) {} try { rmSync(tmp, { recursive: true, force: true }); } catch (e) {} };

let ws, seq = 0;
const pending = new Map(), errors = [];
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function evaluate(expr, timeout = 120000) {
  const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }), sleep(timeout).then(() => ({ timeout: true }))]);
  if (r.timeout) throw new Error('timed out');
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

try {
  let target;
  for (let k = 0; k < 50 && !target; k++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(t => t.type === 'page'); } catch (e) {}
  }
  if (!target) throw new Error('Chrome does not respond');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id).res(m.result || m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.split('\n').slice(0, 3).join(' ') || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console: ' + m.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  };
  await send('Runtime.enable'); await send('Page.enable');
  // Before the page: the test key, and the GitHub API sent to the test server
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('carnet_config', JSON.stringify({ branch: 'main', owner: 'test', repo: 'data', token: 'test-token' }));
    const _f = window.fetch; window.fetch = (u, o) => _f(typeof u === 'string' && u.startsWith('https://api.github.com') ? u.replace('https://api.github.com', '/__gh') : u, o);` });

  for (const book of TRAVELERS.map(t => t.id)) {
    console.log(`Logbook ${book}`);
    const before = errors.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/#${book}/passport` });
    // Wait for the data
    let n = 0;
    for (let k = 0; k < 60 && !n; k++) { await sleep(500); try { n = await evaluate(`typeof flights !== 'undefined' && carnet === '${book}' ? flights.length : 0`); } catch (e) {} }
    n ? ok(`${n} flights loaded`) : fail('the flights do not load');
    try {
      const r = await evaluate(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const out = [];
        if (typeof pgcClose === 'function') pgcClose();
        for (const v of [...document.querySelectorAll('.nav-tab')].map(t => t.dataset.view)) {
          showView(v); await wait(700); if (typeof pgcClose === 'function') pgcClose();
          const el = document.getElementById('view-' + v) || document.querySelector('.view.active');
          out.push(v + ':' + (el ? el.innerText.trim().length : -1));
        }
        openRankPanel(); await wait(400); closeModal('stat-popup-modal');
        await openAlbum(); await wait(500); out.push('album:' + document.querySelectorAll('#stat-popup-body .al-trip').length); closeModal('stat-popup-modal');
        for (const Y of recapYears()) {
          await openRecap(Y); await wait(300);
          if (RC) {
            const total = RC.slides.length; for (let i = 1; i < total; i++) { recapGo(i); await wait(150); } out.push('recap ' + Y + ':' + total);
            // The film must go on by itself: after 12 s, it is past the first screens
            recapFilm(); await wait(12000); out.push('film:' + (RC.i >= 2 ? RC.i : 0));
            closeRecap();
          }
        }
        // The video maker: the first 3 screens must give a playable MP4 of the right length
        await openRecap(); await wait(300);
        const blob = await recapMakeFilm({ limit: 3, silent: true });
        closeRecap();
        if (blob) {
          const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(blob);
          const dur = await new Promise(r => { v.onloadedmetadata = () => r(v.duration); v.onerror = () => r(0); setTimeout(() => r(0), 5000); });
          out.push('video:' + (dur > 10 ? dur.toFixed(1) + 's' : 0));
        } else out.push('video:0');
        // The book maker: its first 3 pages must give a PDF
        await openRecap(); await wait(300);
        const book = await recapMakeBook({ limit: 3, silent: true });
        closeRecap();
        out.push('book:' + (book && book.size > 50000 ? Math.round(book.size / 1024) + 'KB' : 0));
        return out;
      })()`);
      const empty = r.filter(x => /:(0|-1)$/.test(x) && !/album/.test(x));
      empty.length ? fail('empty: ' + empty.join(', ')) : ok('tabs, rank, album and recap: ' + r.join(' · '));
    } catch (e) { fail('run interrupted: ' + e.message); }
    const mine = errors.slice(before);
    mine.length ? mine.forEach(e => fail('JavaScript error: ' + e)) : ok('no JavaScript error');
  }
} catch (e) { fail(e.message); }
finally { try { ws?.close(); } catch (e) {} stop(); }

console.log(problems.length ? `\n${problems.length} problem(s).` : '\nAll good.');
process.exit(problems.length ? 1 : 0);
