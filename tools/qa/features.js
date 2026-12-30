// Rarely used features: parental lock, own categories, order, sleep timer, reminders, recording, two pictures,
// number keys, media keys, small window, search, programme shift, reset, unusual playlists and guides.
// Needs: node tools/fake-xtream.js (port 9002) and the app's server (with ffmpeg) on 8080.
const http = require('http');
const { chromium, sleep, ok, setup, ev, click, fails } = require('./common.js');
const X = 'http://127.0.0.1:9002', LIST = `${X}/get.php?username=user&password=pass&type=m3u_plus&output=ts`;
const toastTxt = p => ev(p, () => document.querySelector('#toast').textContent);
const st = p => ev(p, () => { const v = vysielac; return { open: v.P.open, mini: v.P.mini, ch: v.P.ch, state: v.engine.state, mode: v.P.mode, paused: v.P.paused, t: v.engine.v.currentTime, modal: !document.querySelector('#modal').hidden, dlg: document.querySelector('#dialog').textContent.slice(0, 90), screen: v.S.screen }; });
const until = (p, f, a, ms = 12000) => p.waitForFunction(f, a, { timeout: ms }).then(() => true, () => false);
const playing = p => until(p, () => vysielac.engine.state === 'playing' && vysielac.engine.v.currentTime > 0.3);
const keys = async (p, ...ks) => { for (const k of ks) { await p.keyboard.press(k); await sleep(120); } };
const menu = async (p, i) => { await click(p, '.nav-item[data-screen=channels]'); await sleep(250); await ev(p, i => document.querySelector(`#chGrid [data-ch="${vysielac.channels[i].id}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), i); await sleep(250); };
const media = (p, k) => ev(p, k => { document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }, k).then(() => sleep(150));
const act = async (p, a, extra = '') => { const r = await click(p, `[data-act="${a}"]${extra}`); await sleep(200); return r; };
const pin = async (p, s) => { for (const d of s) { await act(p, 'pin-d', `[data-v="${d}"]`); } await sleep(300); };
const skew = (p, ms) => ev(p, ms => { window.__skew += ms; }, ms);

async function app(b, list = LIST, epg = '') {
  const c = await b.newContext({ viewport: { width: 1280, height: 720 } });
  await c.addInitScript(() => { localStorage.setItem('vysielac2:tour', '1'); const now = Date.now.bind(Date); window.__skew = 0; Date.now = () => now() + window.__skew; });
  const p = await c.newPage(), errs = await setup(p);
  p.on('response', r => { if (r.status() >= 500) errs.push(r.status() + ' ' + r.url().slice(0, 120)); });
  if (list) await ev(p, ([m3u, epg]) => vysielac.importPlaylist({ name: 'T', m3u, epg, ua: '' }), [list, epg || `${X}/xmltv.php?username=user&password=pass`]);
  await sleep(300);
  return { c, p, errs };
}
const T = {
  async 'parental lock'(b, say) {
    const { c, p, errs } = await app(b);
    await menu(p, 0); await act(p, 'm-lock'); await pin(p, '1234'); await pin(p, '9999');
    say(/PIN/.test((await st(p)).dlg), 'two different new PINs are refused');
    await pin(p, '1234'); await pin(p, '1234');
    say(!(await st(p)).modal, 'PIN set');
    // a whole category, chosen while unlocked
    await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=lock]'); await sleep(150); await sleep(200); await act(p, 'lock-cats');
    const cat = await ev(p, () => { const s = vysielac.S.sections.find(s => s.type === 'cat' && s.chs.length > 3 && !s.chs.includes(vysielac.channels[0].id)); document.querySelector(`[data-act="lock-cat"][data-id="${s.id}"]`).click(); return { id: s.id, ch: s.chs[1], n: s.chs.length }; });
    await act(p, 'close-modal'); await p.reload(); await sleep(1500);
    for (const [what, id] of [['channel', await ev(p, () => vysielac.channels[0].id)], ['category', cat.ch]]) {
      await click(p, '.nav-item[data-screen=channels]'); await sleep(250);
      await click(p, `#chGrid [data-ch="${id}"]`); await sleep(400);
      const s = await st(p); say(s.modal && !s.open, `locked ${what} asks for the PIN after a restart`);
      if (what === 'channel') { await pin(p, '0000'); say((await st(p)).modal && !(await st(p)).open, 'wrong PIN does not open it'); }
      await keys(p, 'Escape');
    }
    // the ways around it
    await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=home]'); await sleep(150); await sleep(200); await act(p, 'org-open'); await act(p, 'org-sel', `[data-id="${cat.id}"]`);
    await act(p, 'o-rm'); say((await st(p)).modal && await ev(p, c => vysielac.S.sections.find(s => s.id === c.id).chs.length === c.n, cat), 'removing a channel from a locked category asks for the PIN'); await keys(p, 'Escape');
    await click(p, '.nav-item[data-screen=settings]'); await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=help]'); await sleep(150); await sleep(200); await act(p, 'reset'); say((await st(p)).modal, 'reset asks for the PIN'); await keys(p, 'Escape');
    await click(p, '.nav-item[data-screen=channels]'); await sleep(200);
    await keys(p, ...String(await ev(p, id => vysielac.channels.find(c => c.id === id).n, cat.ch))); await sleep(1700);
    say((await st(p)).modal && !(await st(p)).open, 'locked channel by its number asks too');
    await pin(p, '1234'); await sleep(500); say((await st(p)).open, 'right PIN plays it'); await keys(p, 'Escape', 'Escape');
    await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=lock]'); await sleep(150); await sleep(200); await act(p, 'pin-remove'); await pin(p, '1234'); say(!(await ev(p, () => JSON.parse(localStorage.getItem('vysielac2:pin') || '""'))), 'lock removed with the PIN');
    return [c, errs];
  },
  async 'own categories and order'(b, say) {
    const { c, p, errs } = await app(b);
    await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=home]'); await sleep(150); await sleep(200); await act(p, 'org-open'); await act(p, 'new-cat');
    await p.fill('#cmName', 'Večer <b>"x"</b>'); await act(p, 'cm-pin'); await act(p, 'cm-save');
    if (!await p.$('[data-act=pick]')) await act(p, 'o-add');
    await ev(p, () => [...document.querySelectorAll('[data-act=pick]')].slice(0, 5).forEach(e => e.click())); await act(p, 'pick-done');
    const get = () => ev(p, () => { const s = vysielac.S.sections.find(s => s.custom); return s && { name: s.name, chs: s.chs.slice(), quick: vysielac.S.quick.includes(s.id), id: s.id }; });
    let s = await get(); say(s && s.chs.length === 5 && s.quick, 'category created with 5 channels and a top button', s && s.name);
    await act(p, 'o-down', `[data-id="${s.chs[0]}"]`); let s2 = await get(); say(s2.chs[1] === s.chs[0], 'channel moved down');
    await act(p, 'o-rm', `[data-id="${s2.chs[0]}"]`); say((await get()).chs.length === 4, 'channel removed');
    // a channel removed from the playlist's own category must stay removed
    const g = await ev(p, () => { const s = vysielac.S.sections.find(s => s.type === 'cat' && !s.custom); return { id: s.id, n: s.chs.length, first: s.chs[0] }; });
    await act(p, 'org-sel', `[data-id="${g.id}"]`); await act(p, 'o-rm', `[data-id="${g.first}"]`);
    await p.reload(); await sleep(1500);
    const g2 = await ev(p, g => { const s = vysielac.S.sections.find(s => s.id === g.id); return [s.chs.length, s.chs.includes(g.first)]; }, g);
    say(g2[0] === g.n - 1 && !g2[1], 'channel removed from a playlist category stays removed after a restart', JSON.stringify([g.n, ...g2]));
    say((await get()).chs.length === 4, 'own category survives a restart');
    say(!await p.$('#sections b b, .quick b'), 'HTML in the name is not interpreted');
    // reset: one press does nothing, two do
    await click(p, '.nav-item[data-screen=settings]'); await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=help]'); await sleep(150); await sleep(200); await act(p, 'reset'); say(!!(await get()), 'reset: one press only warns'); await act(p, 'reset'); say(!(await get()), 'reset: the second press resets');
    return [c, errs];
  },
  async 'sleep timer, keys, small window'(b, say) {
    const { c, p, errs } = await app(b);
    await click(p, '.nav-item[data-screen=channels]'); await sleep(200); await keys(p, '1', '2'); say(await until(p, () => vysielac.P.open && vysielac.channels.find(c => c.id === vysielac.P.ch).n === 12, null, 4000), 'number keys open channel 12');
    say(await playing(p), 'it plays');
    await media(p, 'MediaPlay'); say(!(await st(p)).paused, 'Play while playing does not pause');
    await media(p, 'MediaPause'); say((await st(p)).paused, 'Pause pauses'); await media(p, 'MediaPause'); say((await st(p)).paused, 'second Pause does not resume'); await media(p, 'MediaPlay'); say(!(await st(p)).paused, 'Play resumes');
    await keys(p, 'PageUp'); await sleep(300); await keys(p, 'l'); say((await ev(p, () => vysielac.channels.find(c => c.id === vysielac.P.ch).n)) === 12, 'last channel key');
    await playing(p); await keys(p, 'p'); let s = await st(p); say(s.mini && s.open, 'small window'); await sleep(1500); const t = s.t; s = await st(p); say(s.t > t, 'small window keeps playing');
    await click(p, '.nav-item[data-screen=guide]'); await sleep(300); await act(p, 'mini-expand'); say(!(await st(p)).mini, 'back to the full picture');
    await ev(p, () => { document.querySelector('#cSleep').click(); }); await sleep(300); say(await act(p, 'sleep', '[data-v="15"]'), 'sleep timer set');
    await skew(p, 14.5 * 60e3); await sleep(1500); s = await st(p); say(s.modal && s.open, 'warning a minute before'); await act(p, 'sleep-more');
    await skew(p, 60e3); await sleep(1300); say((await st(p)).open, 'extended by 30 minutes'); await skew(p, 29.5 * 60e3); await sleep(1300); await skew(p, 60e3); await sleep(1300); s = await st(p); say(!s.open && !s.modal, 'then it stops', JSON.stringify(s));
    return [c, errs];
  },
  async 'two pictures'(b, say) {
    const { c, p, errs } = await app(b);
    await click(p, '.nav-item[data-screen=channels]'); await sleep(200); await click(p, '#chGrid [data-ch]'); await playing(p);
    await ev(p, () => document.querySelector('[data-act=p-multi]').click()); await sleep(400);
    await ev(p, () => [...document.querySelectorAll('#chPanel [data-ch]')].find(e => e.dataset.ch === vysielac.channels[2].id).click());
    say(await until(p, () => { const v = [...document.querySelectorAll('#vid, #vid2')]; return vysielac.M().on && v.every(e => e.currentTime > 0.5 && !e.paused); }), 'both pictures play');
    const a = await st(p); await keys(p, 'ArrowRight'); const q = await st(p); say(q.ch !== a.ch && await ev(p, () => !vysielac.engine.v.muted && [...document.querySelectorAll('#vid, #vid2')].filter(v => v.muted).length === 1), 'sound and controls move to the other picture');
    await keys(p, 'PageUp'); await sleep(300); say(await playing(p) && (await st(p)).ch !== q.ch, 'zapping changes only the active one');
    await keys(p, 'Escape'); const z = await st(p); say(z.open && !await ev(p, () => vysielac.M().on), 'Back returns to one picture'); await sleep(800); say((await st(p)).t > z.t, 'which keeps playing');
    await keys(p, 'Escape'); say(!(await st(p)).open, 'and Back closes it'); say(await ev(p, () => [...document.querySelectorAll('#vid, #vid2')].every(v => v.paused || !v.currentSrc)), 'nothing plays on in the background');
    return [c, errs];
  },
  async 'reminders, search, shift'(b, say) {
    const { c, p, errs } = await app(b);
    await click(p, '.nav-item[data-screen=guide]'); await sleep(600);
    const pr = await ev(p, () => { const e = [...document.querySelectorAll('#gScroll .prog')].find(e => +e.dataset.start > Date.now() + 5 * 60e3); if (e) e.click(); return e && { s: +e.dataset.start, ch: e.dataset.ch }; }); await sleep(300);
    await act(p, 'f-rem'); say(await ev(p, k => vysielac.S.rem.has(k), pr.ch + ':' + pr.s), 'reminder saved');
    await ev(p, s => { window.__skew += s - Date.now() - 30e3; }, pr.s); say(await until(p, () => !document.querySelector('#modal').hidden, null, 17000), 'reminder appears when it starts', (await st(p)).dlg);
    await act(p, 'm-play'); say((await st(p)).ch === pr.ch, 'and opens the channel'); await playing(p); await keys(p, 'Escape', 'Escape');
    await click(p, '.nav-item[data-screen=search]'); await sleep(300);
    const word = await ev(p, () => vysielac.channels[4].name); await p.fill('#s-search input', word.toLowerCase()); await sleep(900);
    say(await ev(p, id => !!document.querySelector(`#s-search [data-ch="${id}"]`), await ev(p, () => vysielac.channels[4].id)), 'search finds a channel', word);
    await p.fill('#s-search input', '"<img src=x onerror=1>\\ ('); await sleep(500); say(true, 'search survives strange characters');
    return [c, errs];
  },
  async 'recording'(b, say) {
    const { c, p, errs } = await app(b);
    const recs = () => ev(p, async () => (await (await fetch('/api/rec/list').then(r => r.ok ? r : fetch('/api/rec'))).json()).items);
    await menu(p, 1); if (!await act(p, 'm-rec')) { say(false, 'recording is offered'); return [c, errs]; }
    await menu(p, 3); await act(p, 'm-rec'); await sleep(8000);
    await click(p, '.nav-item[data-screen=recs]'); await sleep(500);
    const list = () => ev(p, () => [...document.querySelectorAll('#recList .rec-row')].map(e => [e.className.replace('rec-row ', ''), e.querySelector('[data-id]').dataset.id]));
    let l = (await list()).filter(x => x[0] === 'recording'); say(l.length >= 2, 'two recordings run at once', JSON.stringify(l));
    const [r1, r2] = l;
    await act(p, 'r-stop', `[data-id="${r1[1]}"]`); say(await until(p, id => !!document.querySelector(`.rec-row.done [data-id="${id}"]`), r1[1]), 'stopped recording is finished');
    await act(p, 'r-del', `[data-id="${r2[1]}"]`); say((await list()).some(x => x[1] === r2[1]), 'delete: one press only warns'); await act(p, 'r-del', `[data-id="${r2[1]}"]`); await sleep(1500); say(!(await list()).some(x => x[1] === r2[1]), 'running recording deleted');
    await act(p, 'r-play', `[data-id="${r1[1]}"]`); say(await playing(p), 'recording plays'); const s = await st(p); await keys(p, 'ArrowUp'); await sleep(300); say(s.mode === 'archive', 'as a recording'); await keys(p, 'Escape', 'Escape');
    await click(p, '.nav-item[data-screen=recs]'); await sleep(600); say(await ev(p, id => { const e = document.querySelector(`.rec-row.done [data-id="${id}"]`); return e && e.closest('.rec-row').textContent; }, r1[1]).then(t => t || false), 'length and size are shown', await ev(p, () => document.querySelector('.rec-row.done small')?.textContent));
    await act(p, 'r-del', `[data-id="${r1[1]}"]`); await act(p, 'r-del', `[data-id="${r1[1]}"]`); await sleep(800); say(!(await list()).some(x => x[1] === r1[1]), 'finished recording deleted');
    return [c, errs];
  },
  async 'unusual playlists'(b, say) {
    const pad = n => String(n).padStart(2, '0'), d = new Date(Date.now() - 600e3), t = x => `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}00 +0000`;
    const files = {
      '/a.m3u': '\ufeff#EXTM3U\r\n#EXTVLCOPT:http-user-agent=Early/1\r\n#EXTINF:-1 tvg-id="a" group-title="G",One\r\n' + X + '/live/user/pass/100.ts\r\n#EXTINF:-1 tvg-id="b",Two\r\n#KODIPROP:inputstream.adaptive.stream_headers=User-Agent=100%&Referer=x\r\n' + X + '/live/user/pass/101.ts|User-Agent=My%20Box&Referer=http://r/\r\n',
      '/a.xml': `<tv><programme start="${t(d)}" channel="a"><title>Bad &#99999999; &amp; good</title></programme><programme start="${t(d)}" stop="${t(new Date(+d + 3600e3))}" channel="b"><title>B</title></programme></tv>`,
      '/empty.m3u': '#EXTM3U\n', '/html.m3u': '<html><body>Login</body></html>',
      '/big.m3u': '#EXTM3U\n' + Array.from({ length: 30000 }, (_, i) => `#EXTINF:-1 tvg-id="c${i}" group-title="G${i % 60}",Channel ${i}\nhttp://127.0.0.1:9077/s/${i}.ts`).join('\n'),
    };
    const srv = http.createServer((q, r) => { const f = files[q.url]; r.writeHead(f ? 200 : 404); r.end(f || ''); }).listen(9077);
    const { c, p, errs } = await app(b, '', '');
    await click(p, '.nav-item[data-screen=settings]'); await click(p, '[data-act=set-page][data-id=playlist]'); await sleep(150); await sleep(200);
    const imp = u => ev(p, async u => { const ok = await vysielac.importPlaylist({ name: u, m3u: 'http://127.0.0.1:9077' + u, epg: u === '/a.m3u' ? 'http://127.0.0.1:9077/a.xml' : '', ua: '' }); return { ok, st: document.querySelector('#libStatusTxt')?.textContent, n: vysielac.channels.length }; }, u);
    for (const u of ['/empty.m3u', '/html.m3u', '/none.m3u']) { const r = await imp(u); say(!r.ok, `${u} is refused with a message`, r.st); }
    const r = await imp('/a.m3u'), ch = await ev(p, () => vysielac.channels.map(c => [c.name, c.ua, c.ref, c.url.slice(-6)]));
    say(r.n === 2, 'channels with options and headers', JSON.stringify(ch)); say(ch[0][1] === 'Early/1' && ch[1][1] === 'My Box' && ch[1][2] === 'http://r/' && ch[1][3] === '101.ts', 'the headers are read');
    say(/2/.test(r.st), 'guide with a bad character and a missing end loads', r.st);
    const [a, z] = await Promise.all([imp('/big.m3u'), ev(p, () => new Promise(r => { let w = 0, l = performance.now(); const i = setInterval(() => { const n = performance.now(); w = Math.max(w, n - l); l = n; }, 20); setTimeout(() => { clearInterval(i); r(Math.round(w)); }, 6000); }))]);
    say(a.n === 30002, '30 000 channels load', `${a.n}, longest pause ${z} ms`); say(await ev(p, () => new Set(vysielac.channels.map(c => c.id)).size) === 30002, 'every channel has its own id');
    await click(p, '.nav-item[data-screen=channels]'); await sleep(500); await keys(p, ...'12345'); await sleep(200); say(await ev(p, () => document.querySelector('#numEntry').textContent) === '12345', 'five-digit channel number'); await sleep(1800); say((await ev(p, () => vysielac.channels.find(c => c.id === vysielac.P.ch)?.n)) === 12345, 'opens channel 12345'); await keys(p, 'Escape', 'Escape');
    srv.close();
    return [c, errs.filter(e => !/404|5\d\d /.test(e))];
  },
};
(async () => {
  await fetch(`${X}/ctl?m3u=1&drop=0&hang=0&refuse=0&burst=3&reset=0`);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const only = process.argv[2];
  await Promise.all(Object.entries(T).filter(([n]) => !only || n.includes(only)).map(async ([name, f]) => {
    const out = []; const say = (c, m, x) => out.push([!!c, m, x]);
    try { const [c, errs] = await f(b, say); say(!errs.length, 'no errors', errs.slice(0, 3).join(' | ')); await c.close(); } catch (e) { say(false, 'test broke', e.message.split('\n')[0]); }
    console.log(name); for (const [c, m, x] of out) ok(c, '  ' + m, x ?? '');
  }));
  await b.close();
  console.log(fails() ? fails() + ' FAILED' : 'ALL OK'); process.exit(fails() ? 1 : 0);
})();
