// Films and series of an Xtream account.   node tools/qa/vod.js   (app on 8080; starts its own fake provider, 9031)
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium, devices, sleep, ok, ev, click, fails } = require('./common.js');
const SHOT = process.env.SHOTS, LOOK = process.env.LOOK ? { look: process.env.LOOK } : {};
(async () => {
  const pr = spawn('node', [path.join(__dirname, '../fake-xtream.js'), '9031'], { stdio: 'ignore' }); process.on('exit', () => pr.kill());
  await sleep(2500);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const open = async (opt, set = {}) => {
    const p = await (await b.newContext(opt)).newPage(); p.on('pageerror', e => ok(false, 'page error', e.message));
    await p.addInitScript(set => { if (!localStorage.getItem('vysielac2:tour')) { localStorage.setItem('vysielac2:tour', '1'); localStorage.setItem('vysielac2:settings3', JSON.stringify({ ui: 'sk', ...set })); } }, { ...set, ...LOOK });
    await p.goto('http://localhost:8080/'); await sleep(1000);
    ok(!await p.isVisible('#navVod'), 'no films without an account');
    await ev(p, () => vysielac.importPlaylist({ name: 'x', m3u: 'http://127.0.0.1:9031/get.php?username=user&password=pass&type=m3u_plus&output=ts', epg: '', ua: '' }));
    await click(p, '#navVod'); await p.waitForSelector('#vodGrid .vcard'); await sleep(500);
    return p;
  };
  const shot = (p, n) => (SHOT ? p.screenshot({ path: `${SHOT}/vod-${n}.png` }) : 0);
  const playing = p => p.waitForFunction(() => vysielac.engine.state === 'playing' && !vysielac.engine.v.paused, null, { timeout: 20000 }).then(() => true, () => false);
  const pos = p => ev(p, () => [vysielac.engine.pos(), vysielac.engine.dur()]);
  const pc = async () => {
    const p = await open({ viewport: { width: 1366, height: 768 } });
    ok(/260 filmov/.test(await p.textContent('#vodCount')), 'all films listed'); await shot(p, 'list');
    await click(p, '#vodCats .chip:nth-child(3)'); ok(/65 filmov/.test(await p.textContent('#vodCount')), 'a category');
    await click(p, '[data-act=v-sort]'); await sleep(200); ok(await p.textContent('.v-sort') === 'Podľa abecedy', 'sorting');
    await click(p, '#vodCats .chip'); await click(p, '[data-act=v-sort]'); await click(p, '[data-act=v-sort]');
    await click(p, '#vodGrid .vcard'); await p.waitForSelector('.v-plot'); await shot(p, 'title');
    await click(p, '[data-act=v-play]'); ok(await playing(p), 'mp4 plays'); await sleep(1500); await shot(p, 'player');
    let [t, d] = await pos(p); ok(Math.abs(d - 180) < 1 && t > 0.5, 'length and position', `${t} / ${d}`);
    await p.keyboard.press('Escape'); await sleep(200);
    for (let i = 0; i < 4; i++) await p.keyboard.press('ArrowRight'); await sleep(800); [t] = await pos(p); ok(t > 118 && t < 128, '→ jumps ahead', t);
    ok(await ev(p, () => { const r = document.querySelector('#seek .track').getBoundingClientRect(); document.querySelector('#seek').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top })); return true; })); await sleep(1500);
    [t] = await pos(p); ok(Math.abs(t - 91) < 4, 'the seek bar', t);
    await ev(p, () => document.querySelector('[data-act=p-close]').click()); await sleep(400);
    ok(/Pokračovať/.test(await p.textContent('#title .btn.primary')), 'offers to continue'); await click(p, '#title .btn.primary'); await playing(p); await sleep(800);
    [t] = await pos(p); ok(t > 84 && t < 95, 'continues where it stopped', t);
    await ev(p, () => vysielac.engine.seekTo(178)); await sleep(5000); ok(!await ev(p, () => vysielac.P.open), 'closes at the end'); ok(await p.textContent('#title .btn.primary') === 'Prehrať', 'watched to the end');
    await p.keyboard.press('Backspace'); await sleep(300); ok(await ev(p, () => vysielac.S.screen) === 'vod', 'Back returns to the list');
    // AC-3 in MKV: converted, still seekable
    await ev(p, () => { const v = vysielac.vod.movie.items.find(v => v.e === 'mkv'); const c = document.querySelector('#vodGrid .vcard'); c.dataset.id = `${v.s}:movie:${v.i}`; c.click(); }); await p.waitForSelector('.v-plot');
    await click(p, '[data-act=v-play]'); ok(await playing(p), 'mkv with AC-3 plays'); ok(await ev(p, () => vysielac.engine.src.remux) === 'audio', 'with converted sound');
    await sleep(1000); await ev(p, () => document.querySelector('[data-act=p-ff]').click()); await ev(p, () => document.querySelector('[data-act=p-ff]').click()); await sleep(800); await playing(p); await sleep(1500);
    [t, d] = await pos(p); ok(t > 60 && t < 70 && Math.abs(d - 180) < 1, 'jumps in a converted film', `${t} / ${d}`);
    await ev(p, () => document.querySelector('[data-act=p-close]').click()); await sleep(300);
    // Live TV afterwards is live TV
    await click(p, '[data-screen=channels]'); await sleep(200); await click(p, '#chGrid .card'); ok(await playing(p), 'a channel plays after a film');
    ok(await ev(p, () => vysielac.P.mode === 'live' && !document.querySelector('#player').classList.contains('vod')), 'in live mode'); await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
    await click(p, '[data-screen=search]'); await p.fill('#q', 'maják'); await sleep(700); ok(await p.$('#results .vcard'), 'search finds films');
  };
  const series = async () => {
    const p = await open({ viewport: { width: 1920, height: 1080 } }, { look: 'simple' });
    await click(p, '[data-act=v-kind][data-v=series]'); await sleep(200); ok(/40 seriálov/.test(await p.textContent('#vodCount')), 'series');
    await click(p, '#vodGrid .vcard'); await p.waitForSelector('.v-epi'); await shot(p, 'series');
    // by remote from the primary button down to the third episode
    await ev(p, () => document.activeElement.blur()); for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown']) { await p.keyboard.press(k); await sleep(120); }
    ok(/^3/.test(await ev(p, () => document.querySelector('.focus .v-en')?.textContent || document.querySelector('.focus')?.outerHTML)), 'remote: down through the episodes', await ev(p, () => document.querySelector('.focus')?.textContent));
    await p.keyboard.press('Enter'); ok(await playing(p), 'an episode plays'); await sleep(6000);
    await p.keyboard.press('PageUp'); await sleep(800); await playing(p); ok(await ev(p, () => vysielac.P.vod.ep.n) === 4, 'next episode by Channel +');
    await ev(p, () => vysielac.engine.seekTo(178.5)); await sleep(5000); ok(await playing(p) && await ev(p, () => vysielac.P.vod.ep.n) === 5, 'the next one starts by itself');
    await ev(p, () => document.querySelector('[data-act=v-eps]').click()); await sleep(400); await shot(p, 'eps'); ok(await p.isVisible('#sheet .v-epi.cur'), 'episodes in the player');
    await sleep(5000); await p.keyboard.press('Escape'); await sleep(300); await ev(p, () => document.querySelector('[data-act=p-close]').click()); await sleep(500);
    ok(/S1 E5/.test(await p.textContent('#title .btn.primary')), 'continue with episode 5', await p.textContent('#title .btn.primary'));
    await p.reload(); await sleep(1500); await click(p, '#navVod'); await sleep(600); await click(p, '[data-act=v-kind][data-v=series]'); await sleep(300); ok(await p.$('#vodGo .vcard'), 'continue watching after a restart'); await shot(p, 'go');
  };
  const phone = async () => {
    const p = await open({ ...devices['Pixel 7'] }); await shot(p, 'phone');
    ok(await ev(p, () => document.documentElement.scrollWidth <= innerWidth), 'phone: nothing sticks out');
    await click(p, '#vodGrid .vcard'); await p.waitForSelector('.v-plot'); await shot(p, 'phone-title'); await click(p, '[data-act=v-play]'); ok(await playing(p), 'phone: plays'); await sleep(800); await shot(p, 'phone-player');
    // the lock hides adult categories
    await ev(p, () => document.querySelector('[data-act=p-close]').click()); ok(await ev(p, () => /XXX/.test(document.querySelector('#vodCats').textContent)), 'adult category without a PIN');
    await ev(p, () => { let h = 2166136261; for (const c of 'vysielac:1234') { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } localStorage.setItem('vysielac2:pin', JSON.stringify('p' + (h >>> 0).toString(36))); });
    await click(p, '#navVod'); await sleep(400); ok(await ev(p, () => !/XXX/.test(document.querySelector('#vodCats').textContent)), 'hidden with a PIN'); ok(/195 filmov/.test(await p.textContent('#vodCount')), 'its films too', await p.textContent('#vodCount'));
  };
  await Promise.all([pc(), series(), phone()].map(x => x.catch(e => ok(false, 'crashed', e.message))));
  await b.close(); pr.kill();
  console.log(fails() ? `${fails()} FAILED` : 'ALL OK'); process.exit(fails() ? 1 : 0);
})();
