// Rewinding live TV on a channel without an archive, a long pause, and the backup source.
//   node tools/qa/shift.js        Needs the app's server on 8080; starts its own fake providers (ports 9021+).
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium, sleep, ok, ev, fails } = require('./common.js');
const stat = async n => (await fetch(`http://127.0.0.1:${n}/stat`)).json();
const ctl = (n, q) => fetch(`http://127.0.0.1:${n}/ctl?${q}`);
const list = n => `http://127.0.0.1:${n}/get.php?username=user&password=pass&type=m3u_plus&output=ts`;
const st = p => ev(p, () => ({ s: vysielac.engine.state, off: +vysielac.P.offset.toFixed(1), behind: vysielac.engine.behind(), avail: vysielac.engine.avail(), t: vysielac.engine.v.currentTime, mode: vysielac.P.mode, toast: document.querySelector('#toast').textContent, via: vysielac.engine.via0 }));
(async () => {
  const procs = [9021, 9022, 9023, 9024, 9025].map(n => spawn('node', [path.join(__dirname, '../fake-xtream.js'), String(n)], { stdio: 'ignore' }));
  process.on('exit', () => procs.forEach(p => p.kill()));
  await sleep(4000);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const open = async (lists, set = {}) => {
    const p = await (await b.newContext({ viewport: { width: 900, height: 506 } })).newPage();
    p.on('pageerror', e => ok(false, 'page error', e.message));
    await p.addInitScript(set => { localStorage.setItem('vysielac2:tour', '1'); localStorage.setItem('vysielac2:settings3', JSON.stringify({ ui: 'sk', ...set })); }, set);
    await p.goto('http://localhost:8080/'); await sleep(1200);
    for (const [i, u] of lists.entries()) await ev(p, ([u, i]) => vysielac.importPlaylist({ name: 'Zdroj ' + (i + 1), m3u: u, epg: '', ua: '' }), [u, i]);
    return p;
  };
  const playing = (p, ms = 15000) => p.waitForFunction(() => vysielac.engine.state === 'playing', null, { timeout: ms }).then(() => true, () => false);
  const tune = (p, n) => ev(p, n => { const c = vysielac.channels.find(c => c.name === n); document.querySelector('[data-act=play]').dataset.ch = c.id; document.querySelector('[data-act=play]').click(); return !!c; }, n);
  const key = async (p, k, n = 1) => { for (let i = 0; i < n; i++) await p.keyboard.press(k); };

  const rewind = async () => {
    const p = await open([list(9021)]);
    await tune(p, 'XC Kanál 20');
    ok(await playing(p), 'live plays');
    await sleep(24000);
    let a = await st(p);
    ok(a.avail > 20, 'the past is kept', JSON.stringify(a));
    ok(a.off < 3, 'live is live', a.off);
    // The provider's archive does not exist here: Media keys jump 30 s, the seek bar smaller steps; three quick ones are one jump.
    await ev(p, () => { for (let i = 0; i < 3; i++) document.querySelector('[data-act=p-rew]').click(); });
    await sleep(600); ok(await playing(p), 'plays after the jump'); await sleep(2500);
    a = await st(p);
    ok(a.mode === 'live' && a.off > 15 && a.off < 32, 'went back as far as there is', JSON.stringify(a));
    ok((await stat(9021)).live === 1, 'one connection to the provider', JSON.stringify(await stat(9021)));
    const t = a.off; await sleep(4000); a = await st(p);
    ok(Math.abs(a.off - t) < 1.5, 'the delay stays the same while playing', `${t} → ${a.off}`);
    await ev(p, () => document.querySelector('[data-act=p-live]').click()); await sleep(600); await playing(p); await sleep(2500);
    a = await st(p); ok(a.off < 3, 'back to live', JSON.stringify(a));
    ok((await stat(9021)).live === 1, 'still the same connection');
  };
  const pause = async () => {
    const p = await open([list(9024)]);
    await tune(p, 'XC Kanál 20'); await playing(p); await sleep(5000);
    await ev(p, () => document.querySelector('[data-act=p-pause]').click()); await sleep(42000);
    await ev(p, () => document.querySelector('[data-act=p-pause]').click()); await sleep(600); ok(await playing(p), 'plays after a long pause'); await sleep(2500);
    let a = await st(p); ok(a.off > 38 && a.off < 52, 'continues where it was paused', JSON.stringify(a));
    await key(p, 'Escape', 1); await sleep(300); await key(p, 'Escape', 1); await sleep(1500);
    ok((await stat(9024)).open === 0, 'the provider is let go when the player closes', JSON.stringify((await stat(9024)).open));
  };
  const off = async () => {
    let a;
    const q = await open([list(9025)], { keep: '0' });
    await tune(q, 'XC Kanál 21'); await playing(q); await sleep(4000);
    a = await st(q); ok(a.avail == null && a.s === 'playing', 'off: nothing is kept', JSON.stringify(a));
  };
  const backup = async () => {
    const p = await open([list(9022), list(9023)]);
    await ctl(9022, 'refuse=99');
    const t0 = Date.now(); await tune(p, 'XC Kanál 5'); await sleep(500);
    ok(await playing(p, 20000), 'backup: plays from the other playlist', `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    let a = await st(p); ok(/záložný zdroj: Zdroj 2/.test(a.toast), 'says so', a.toast);
    ok(await ev(p, () => vysielac.P.ch === vysielac.channels.find(c => c.name === 'XC Kanál 5').id), 'the channel stays the same one');
    await ctl(9023, 'refuse=99&drop=1'); await sleep(1000);
    const q = await open([list(9022), list(9023)]);
    await tune(q, 'XC Kanál 6');
    await q.waitForFunction(() => !document.querySelector('#pRetry').hidden && !document.querySelector('#pStatus').hidden, null, { timeout: 30000 }).catch(() => {});
    a = await st(q); ok(a.s === 'error', 'all sources down: the error is shown', JSON.stringify(a));
    await ctl(9022, 'refuse=0'); await ev(q, () => document.querySelector('#pRetry').click()); await sleep(500);
    ok(await playing(q), 'try again starts from the first source');
    const r = await open([list(9022), list(9023)], { backup: 'off' });
    await ctl(9022, 'refuse=99'); await ctl(9023, 'refuse=0&drop=0'); await tune(r, 'XC Kanál 7');
    await r.waitForFunction(() => vysielac.engine.state === 'error', null, { timeout: 30000 }).catch(() => {});
    a = await st(r); ok(a.s === 'error', 'switched off: no backup', JSON.stringify(a));
  };
  await Promise.all([rewind(), pause(), off(), backup()]);
  await b.close(); procs.forEach(p => p.kill());
  console.log(fails() ? `${fails()} FAILED` : 'ALL OK'); process.exit(fails() ? 1 : 0);
})();
