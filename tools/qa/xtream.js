// Playlists added by Xtream Codes login: the form (several ways of writing the server), a provider that refuses
// get.php, a wrong password, the archive, and the same login sent from a phone (QR pairing).
// Needs: node tools/fake-xtream.js (port 9002) and the app's server on 8080.
const { chromium, sleep, ok, setup, ev, click, fails } = require('./common.js');
const X = 'http://127.0.0.1:9002';
const ctl = q => fetch(`${X}/ctl?${q}`), stat = async () => (await fetch(`${X}/stat`)).json();
const DONE = /Program načítaný|Guide loaded|nepodarilo|ould not/i;
async function fresh(b) {
  const c = await b.newContext({ viewport: { width: 1280, height: 720 }, locale: 'sk-SK' });
  const p = await c.newPage(); const errs = await setup(p);
  for (let i = 0; i < 10 && await p.$('#dialog .tour'); i++) { await p.keyboard.press('Escape'); await sleep(150); }
  return { c, p, errs };
}
async function login(p, server, user = 'user', pass = 'pass') {
  await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=playlist]'); await sleep(150); await sleep(200);
  await click(p, '[data-act=playlist]'); await sleep(200);
  await click(p, '[data-act=pltype][data-v=xt]'); await sleep(100);
  await p.fill('#xtServer', server); await p.fill('#xtUser', user); await p.fill('#xtPass', pass);
  await click(p, '[data-act=save-playlist]');
  await p.waitForFunction(re => new RegExp(re, 'i').test(document.querySelector('#libStatusTxt')?.textContent || ''), DONE.source, { timeout: 30000 }).catch(() => {});
  return ev(p, () => ({ n: vysielac.channels.length, st: document.querySelector('#libStatusTxt')?.textContent, arch: vysielac.channels.filter(c => c.catchup).length, id: vysielac.channels[0]?.id }));
}
(async () => {
  const b = await chromium.launch();
  await ctl('m3u=1&drop=0&hang=0&refuse=0&burst=3&reset=0');
  let ids;
  await Promise.all([['full address', X], ['no http://', '127.0.0.1:9002'], ['trailing slash', X + '/'], ['whole get.php link pasted', `${X}/get.php?username=user&password=pass&type=m3u_plus`], ['player_api link pasted', X + '/player_api.php'], ['spaces', `  ${X}  `]].map(async ([name, s]) => {
    const { c, p, errs } = await fresh(b), r = await login(p, s);
    ok(r.n === 30, `login: ${name}`, r.n + ' · ' + r.st);
    if (name === 'full address') {
      ids = r.id;
      ok(r.arch === 10, 'the archive the provider has is known', r.arch);
      // archive playback
      await ev(p, () => { const c = vysielac.channels[0]; c.click; });
      await click(p, '.nav-item[data-screen=guide]'); await sleep(500);
      const past = await ev(p, () => { const e = [...document.querySelectorAll('#gScroll .prog.past')].find(e => e.dataset.ch === vysielac.channels[0].id); if (e) e.click(); return e && +e.dataset.start; });
      await sleep(4000);
      const st = await ev(p, () => ({ mode: vysielac.P.mode, state: vysielac.engine.state, t: vysielac.engine.v.currentTime }));
      const ts = (await stat()).timeshift.pop();
      ok(st.mode === 'archive' && st.state === 'playing' && st.t > 0.5, 'archive plays', JSON.stringify(st));
      const ny = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' }).format(past || 0).replace(' ', ':').replace(/:(\d\d)$/, '-$1');
      ok(ts && ts.start === ny, "archive start is in the provider's own time zone", `${ts && ts.start} / ${ny}`);
    }
    ok(!errs.length, `  no errors: ${name}`, errs[0] || '');
    await c.close();
  }));
  { // wrong password: a clear message, and the form still has what was typed
    const { c, p } = await fresh(b), r = await login(p, X, 'user', 'zle');
    ok(r.n === 0 && /odmietol|refused/.test(r.st), 'wrong password is reported', r.st);
    await click(p, '[data-act=playlist]'); await sleep(200);
    const f = await ev(p, () => [document.querySelector('#xtServer').value, document.querySelector('#xtUser').value, document.querySelector('#plXt').hidden]);
    ok(f[0] === X && f[1] === 'user' && f[2] === false, 'the form keeps what was typed after a failure', JSON.stringify(f));
    await c.close();
  }
  { // get.php switched off by the provider
    await ctl('m3u=0');
    const { c, p } = await fresh(b), r = await login(p, X);
    ok(r.n === 30 && r.arch === 10, 'provider without get.php works through player_api', r.n + ' · ' + r.st);
    ok(r.id === ids, 'channel ids are the same both ways (favourites survive)', `${r.id} ${ids}`);
    await ctl('m3u=1'); await c.close();
  }
  { // from the phone
    const { c, p } = await fresh(b);
    await click(p, '[data-act=pair]'); await p.waitForSelector('.pair-url');
    const url = new URL(await p.textContent('.pair-url')); url.hostname = '127.0.0.1';
    const ph = await c.newPage(); await ph.goto(url.href);
    await click(ph, '.seg [data-v=xt]');
    await ph.fill('#server', '127.0.0.1:9002'); await ph.fill('#user', 'user'); await ph.fill('#pass', 'pass');
    await ph.evaluate(() => (document.querySelector('form') ? document.querySelector('form').requestSubmit() : document.querySelector('button.send,#send').click()));
    await p.bringToFront();
    await p.waitForFunction(() => vysielac.channels.length === 30, null, { timeout: 15000 }).catch(() => {});
    ok(await ev(p, () => vysielac.channels.length) === 30, 'Xtream login sent from the phone', await ph.textContent('#msg'));
    await c.close();
  }
  await b.close();
  console.log(fails() ? `${fails()} FAILED` : 'ALL OK'); process.exit(fails() ? 1 : 0);
})();
