// Does the picture keep moving when the provider drops the connection? (Many end a session after a while, e.g. after
// 15 minutes; here after 12 s.) Plays the fake Xtream channel for 32 s per case, all cases at once, and measures freezes.
//   node tools/qa/smooth.js        Needs the app's server on 8080; starts its own fake providers (ports 9011+).
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium, sleep, ok, ev, click, fails } = require('./common.js');
// [name, provider switches, longest freeze allowed in seconds, refused logins]. With reset=1 the fake provider has
// nothing stored, so a second or two of the programme is really missing.
const CASES = [
  ['nothing dropped', 'drop=0', 0.3],
  ['connection closed', 'drop=12&burst=3', 0.5],
  ['closed, next login refused once', 'drop=12&burst=3', 1.0, 1],
  ['closed, new one starts at the live edge', 'drop=12&burst=0', 1.5],
  ['timestamps start again', 'drop=12&reset=1', 4],
  ['connection goes silent', 'drop=12&hang=1&burst=8', 5],
];
(async () => {
  const procs = CASES.map((_, i) => spawn('node', [path.join(__dirname, '../fake-xtream.js'), String(9011 + i)], { stdio: 'ignore' }));
  process.on('exit', () => procs.forEach(p => p.kill()));
  await sleep(4000);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  await Promise.all(CASES.map(async ([name, q, max, refuse], i) => {
    const X = `http://127.0.0.1:${9011 + i}`;
    await fetch(`${X}/ctl?${q}`);
    const p = await (await b.newContext({ viewport: { width: 640, height: 360 } })).newPage();
    await p.addInitScript(() => localStorage.setItem('vysielac2:tour', '1'));
    await p.goto('http://localhost:8080/'); await sleep(1500);
    await ev(p, u => vysielac.importPlaylist({ name: 'x', m3u: `${u}/get.php?username=user&password=pass&type=m3u_plus&output=ts`, epg: '', ua: '' }), X);
    await click(p, '[data-act=play]');
    await p.waitForFunction(() => vysielac.engine.state === 'playing', null, { timeout: 15000 }).catch(async () => { console.log(name, await ev(p, () => [vysielac.engine.state, vysielac.channels.length, vysielac.P.open, document.querySelector('#pStatus').textContent])); });
    if (refuse) await fetch(`${X}/ctl?refuse=${refuse}`);
    const r = await ev(p, () => new Promise(done => {
      const v = vysielac.engine.v, t0 = performance.now(); let last = v.currentTime, at = t0; const gaps = [], states = new Set();
      const f = setInterval(() => {
        const n = performance.now(), t = v.currentTime; states.add(vysielac.engine.state);
        if (t !== last) { if (n - at > 250) gaps.push(+((n - at) / 1000).toFixed(2)); last = t; at = n; }
        if (n - t0 > 32000) { clearInterval(f); if (n - at > 250) gaps.push(+((n - at) / 1000).toFixed(2)); done({ gaps, states: [...states] }); }
      }, 40);
    }));
    const st = await (await fetch(`${X}/stat`)).json();
    const worst = Math.max(0, ...r.gaps);
    ok(worst <= max, name, `worst freeze ${worst} s, all ${JSON.stringify(r.gaps)}, connections ${st.live}, dropped ${st.dropped}, refused ${st.refused}, ${r.states.join('/')}`);
  }));
  await b.close(); procs.forEach(p => p.kill());
  console.log(fails() ? `${fails()} FAILED` : 'ALL OK'); process.exit(fails() ? 1 : 0);
})();
