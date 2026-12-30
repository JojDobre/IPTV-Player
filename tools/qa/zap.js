// The "zap" look with a remote: the list never starts a stream, OK plays full screen, Left/Right bring the list back.
const { chromium, devices, sleep, ok, setup, ev, click, addPlaylist, fails } = require('./common');
const UA = 'Mozilla/5.0 (Linux; Android 12; BRAVIA 4K Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const SET = JSON.stringify({ look: 'zap' });
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const run = async (w, h) => {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, userAgent: UA, locale: 'en-US' });
    await ctx.addInitScript(s => { localStorage.setItem('vysielac2:tour', '1'); if (!localStorage.getItem('vysielac2:settings3')) localStorage.setItem('vysielac2:settings3', s); }, SET);
    const p = await ctx.newPage(), errs = await setup(p), say = (c, m, x) => ok(c, `${w}x${h}: ${m}`, x);
    await addPlaylist(p); await click(p, '.nav-item[data-screen=home]'); await sleep(500);
    let streams = 0, tok = await ev(p, () => vysielac.engine.token); // how many times a channel was started or stopped
    const key = async (k, d = 330) => { await p.keyboard.press(k); await sleep(d); };
    const st = async () => { const r = await st0(); streams += r.tok - tok; tok = r.tok; return r; };
    const st0 = () => ev(p, () => { const q = s => document.querySelector(s), f = q('.focus'), P = vysielac.P, r = e => { const x = e.getBoundingClientRect(); return [x.left, x.top, x.width, x.height].map(Math.round); };
      return { ch: f && f.classList.contains('z-row') ? f.dataset.ch : null, nav: !!(f && f.closest('#topnav')), open: P.open, mini: !!P.mini, playing: P.ch, dock: document.body.classList.contains('dock'), sec: q('.z-head b')?.textContent, info: q('.z-info .sh-ch span')?.textContent,
        pic: q('#zPic') && r(q('#zPic')), pl: q('#player').hidden ? null : r(q('#player')), i: f ? [...f.parentNode.children].indexOf(f) : -1, cols: vysielac.engine.state, tok: vysielac.engine.token }; });
    for (let i = 0; i < 3 && !(await st()).ch; i++) await key('ArrowDown');
    for (let i = 0; i < 6 && (await st()).sec !== 'All channels'; i++) await key('ArrowRight');
    let a = await st(); say(a.sec === 'All channels' && a.i === 0, 'Right goes to the next category', JSON.stringify(a));
    streams = 0;
    await key('ArrowDown'); a = await st(); say(a.i === 1 && a.info, 'Down goes to the next channel and shows its programme', a.info);
    await key('ArrowDown'); await key('ArrowUp'); await key('ArrowUp'); await sleep(1200); a = await st();
    say(a.i === 0 && !a.open && streams === 0, 'going through the list starts nothing', `${streams} streams`);
    await key('Enter', 3500); a = await st(); const first = a.playing;
    say(a.open && !a.mini && a.pl[2] === w && a.pl[3] === h && streams > 0, 'OK plays full screen', JSON.stringify(a));
    await key('ArrowDown', 1500); a = await st(); say(a.playing !== first && !a.mini, 'Down in the player changes the channel'); await key('ArrowUp', 3000);
    await st(); const n = streams, live = await ev(p, () => vysielac.engine.state);
    await key('ArrowLeft', 700); a = await st();
    say(a.mini && a.dock && a.ch === a.playing && a.pic.join() === a.pl.join(), 'Left shrinks the picture next to the list, on its channel', JSON.stringify(a));
    await sleep(1500); await st(); say(streams === n && (await ev(p, () => vysielac.engine.state)) === live, 'the stream goes on, not started again', `${n} → ${streams}, ${live}`);
    await p.screenshot({ path: `zap-dock-${w}.png` });
    await key('ArrowDown'); await key('ArrowDown'); await sleep(900); a = await st(); say(a.playing === first && a.ch !== first && streams === n, 'other channels in the list do not touch the picture');
    await key('ArrowUp'); await key('ArrowUp'); await key('Enter', 700); a = await st(); say(a.open && !a.mini && a.playing === first && streams === n, 'OK on the playing channel only enlarges it');
    await key('ArrowRight', 700); a = await st(); say(a.dock, 'Right brings the list back too');
    await key('ArrowDown'); await key('Enter', 2500); a = await st(); say(!a.mini && a.playing !== first && streams > n, 'OK on another channel switches to it');
    await key('ArrowLeft', 600); await click(p, '.nav-item[data-screen=guide]'); await sleep(500); a = await st(); say(a.mini && !a.dock && a.pl[2] < w / 2, 'elsewhere the picture is a small window', JSON.stringify(a.pl));
    await key('Escape', 500); a = await st(); say(a.dock && a.ch, 'Back home: beside the list again', JSON.stringify(a));
    await key('Escape'); a = await st(); say(a.nav && a.dock, 'Back goes to the menu'); await key('ArrowDown'); a = await st(); say(a.nav, 'Down stays in the menu'); await key('ArrowRight'); a = await st(); say(!!a.ch, 'Right returns to the list');
    await key('Escape'); await key('Escape', 600); a = await st(); say(!a.open && !a.dock, 'Back on the menu stops the picture');
   
    say(!errs.length, 'no errors', errs.join(' | ')); await ctx.close();
  };
  const phone = async () => {
    const ctx = await b.newContext({ ...devices['Pixel 7'], locale: 'en-US' }); await ctx.addInitScript(s => { localStorage.setItem('vysielac2:tour', '1'); localStorage.setItem('vysielac2:settings3', s); }, SET);
    const p = await ctx.newPage(), errs = await setup(p, 'http://localhost:8080/?demo'); await sleep(400);
    const n = await p.locator('.z-row').count(); ok(n > 3, 'phone: channels as a list', n); await p.locator('.z-chips .chip').nth(2).tap(); await sleep(400);
    ok(await ev(p, () => document.querySelectorAll('.z-chips .on').length === 1 && document.documentElement.scrollWidth <= innerWidth), 'phone: a category from the chips'); await p.screenshot({ path: 'zap-phone.png' });
    await p.locator('.z-row').first().tap(); await sleep(800); ok(await ev(p, () => vysielac.P.open && !vysielac.P.mini), 'phone: a tap plays'); ok(!errs.length, 'phone: no errors', errs.join(' | ')); await ctx.close();
  };
  await Promise.all([run(1920, 1080), run(1280, 720), phone()]);
  console.log(fails() ? `${fails()} FAILED` : 'ALL OK'); await b.close();
})();
