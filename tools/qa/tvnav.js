// Remote control in every screen.   node tools/qa/tvnav.js [look]
const LOOK = process.argv[2] || 'classic';
const { chromium, sleep, ok, setup, ev, click, fails } = require('./common');
const UA = 'Mozilla/5.0 (Linux; Android 12; BRAVIA 4K Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
(async () => {
  const b = await chromium.launch();
  for (const [w, h] of process.argv[3] ? [process.argv[3].split('x').map(Number)] : [[1920, 1080], [1280, 720]]) {
    console.log(`# ${w}x${h}`);
    const ctx = await b.newContext({ viewport: { width: w, height: h }, userAgent: UA, locale: 'en-US' });
    await ctx.addInitScript(l => { localStorage.setItem('vysielac2:tour', '1'); localStorage.setItem('vysielac2:settings3', JSON.stringify({ look: l })); }, LOOK);
    const p = await ctx.newPage(); const errs = await setup(p, 'http://localhost:8080/?demo'); await sleep(600);
    const key = async (k, d = 280) => { await p.keyboard.press(k); await sleep(d); };
    const where = () => ev(p, () => { const c = document.querySelector('.focus'); if (!c) return null; const r = c.getBoundingClientRect();
      const row = c.closest('.sec, #hero, #pills, .set-row, .set-group, #topnav, .chips, .welcome');
      return { act: c.dataset.act, row: row ? (row.id || row.querySelector('h3,b,.lbl b')?.textContent || row.className).slice(0, 40) : '?', top: Math.round(r.top + scrollY), docTop: Math.round(c.getBoundingClientRect().top + (document.querySelector('#s-' + vysielac.S.screen)?.scrollTop || 0)), left: Math.round(r.left), nav: !!c.closest('#topnav') }; });
    // ---- home: down through every row
    for (let i = 0; i < 5 && !(await where()); i++) await key('ArrowDown', 500);
    let prev = await where(), rows = [prev.row], sideways = 0, stuck = 0;
    for (let i = 0; i < 40; i++) {
      await key('ArrowDown');
      const cur = await where();
      if (!cur || cur.docTop === prev.docTop && cur.row === prev.row && cur.left === prev.left) { stuck++; if (stuck > 1) break; continue; }
      if (cur.docTop <= prev.docTop + 2 && !(cur.row === prev.row && Math.abs(cur.left - prev.left) < 4)) { sideways++; console.log('    sideways/up:', JSON.stringify(prev), '→', JSON.stringify(cur)); }
      if (cur.row !== rows[rows.length - 1]) rows.push(cur.row);
      prev = cur;
    }
    const secCount = await ev(p, () => document.querySelectorAll('#sections .sec').length);
    if (LOOK !== 'zap') {   // there home is one list of channels (tools/qa/zap.js)
    ok(sideways === 0, 'home: Down always goes to a lower row', sideways);
    ok(rows.filter(r => r !== 'hero' && r !== 'pills').length >= secCount, 'home: Down reaches every category', `${rows.length} rows: ${rows.join(' | ')}`);
    // ---- right stays in the row, up never enters the top menu
    await click(p, '.nav-item[data-screen=home]'); await sleep(400); await key('Escape'); await key(['stage', 'zap'].includes(LOOK) ? 'ArrowRight' : 'ArrowDown'); await key('ArrowDown'); await key('ArrowDown');
    const r0 = await where(); let leftRow = 0;
    for (let i = 0; i < 6; i++) { await key('ArrowRight'); const c = await where(); if (Math.abs(c.docTop - r0.docTop) > 4) leftRow++; }
    ok(leftRow === 0, 'home: Right stays in the same row', leftRow);
    let navHit = false; for (let i = 0; i < 12; i++) { await key('ArrowUp'); if ((await where()).nav) navHit = true; }
    ok(!navHit, 'home: Up never goes into the top menu');
    }
    await key('Escape'); ok((await where()).nav, 'Back goes to the top menu');
    await key(['stage', 'zap'].includes(LOOK) ? 'ArrowRight' : 'ArrowDown'); ok(!(await where()).nav, 'Down from the top menu goes back to the content');
    // ---- settings: the signpost, then every page of it: Down visits the rows in order, Back returns to the tile
    await key('Escape'); await click(p, '.nav-item[data-screen=settings]'); await sleep(400);
    const tiles = await ev(p, () => [...document.querySelectorAll('.set-tile')].map(x => x.dataset.id));
    const at = () => ev(p, () => document.querySelector('.focus')?.dataset.id || document.querySelector('.focus')?.className);
    ok(await at() === tiles[0], 'settings: starts on the first tile', await at());
    await key('ArrowRight'); ok(await at() === tiles[1], 'settings: Right goes to the next tile', await at());
    await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown'); ok(tiles.slice(-3).includes(await at()), 'settings: Down reaches the last row of tiles', await at());
    for (const id of tiles) {
      await ev(p, id => document.querySelector(`.set-tile[data-id=${id}]`).click(), id); await sleep(150);
      const total = await ev(p, () => [...document.querySelectorAll('#settings .set-row')].filter(r => r.querySelector('.f')).length);
      const row = () => ev(p, () => { const f = document.querySelector('.focus'), r = f && f.closest('.set-row'); return r ? [...document.querySelectorAll('#settings .set-row')].indexOf(r) : -1; });
      const seen = new Set([await row()]); let last = [...seen][0], back = 0;
      for (let i = 0; i < total + 3; i++) { await key('ArrowDown', 60); const r = await row(); if (r < last) back++; seen.add(r); last = r; }
      ok(!back && seen.size === total && !seen.has(-1), `settings/${id}: Down visits every row in order`, `${seen.size} of ${total}`);
      const x0 = await ev(p, () => document.querySelector('.focus').getBoundingClientRect().left); await key('ArrowLeft'); ok(await row() === last, `settings/${id}: Left stays in the row`);
      for (let i = 0; i < total + 3; i++) await key('ArrowUp', 50); ok(await ev(p, () => document.querySelector('.focus').id) === 'setBack', `settings/${id}: Up ends on Back`);
      await key('Escape', 200); ok(await at() === id, `settings/${id}: Back returns to its tile`, await at());
    }
    // ---- the stage look: channels are a list next to a column of categories
    if (LOOK === 'stage') {
      const f = () => ev(p, () => { const c = document.querySelector('.focus'); return c.closest('#chChips') ? 'chip:' + c.dataset.v : c.dataset.ch ? 'ch:' + [...document.querySelectorAll('#chGrid .card')].indexOf(c) : c.dataset.screen; });
      await click(p, '.nav-item[data-screen=channels]'); await sleep(400); await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown'); ok(await f() === 'ch:3' || await f() === 'ch:2', 'channels: Down goes through the list', await f());
      const at = await f(); await key('ArrowLeft'); ok(await f() === 'chip:all', 'channels: Left goes to the categories', await f()); await key('ArrowRight'); ok(await f() === at, 'channels: Right returns to the same channel', await f());
      await key('ArrowLeft'); const n = await ev(p, () => document.querySelectorAll('#chChips .chip').length); for (let i = 0; i < n + 3; i++) await key('ArrowDown', 60); ok(/^chip:/.test(await f()), 'channels: Down stays in the categories', await f());
      await key('Enter'); ok(/^chip:/.test(await f()), 'channels: OK picks a category', await f()); await key('ArrowRight'); ok(/^ch:/.test(await f()), 'channels: and Right goes to its channels', await f());
      await key('Escape'); await key('Escape'); await key('ArrowDown'); ok(['channels', 'guide'].includes(await f()), 'menu: Down moves in the menu', await f());
    }
    console.log('  errors', errs.length ? errs : 'none');
    await ctx.close();
  }
  console.log(fails() ? `FAILS: ${fails()}` : 'ALL OK'); await b.close();
})();
