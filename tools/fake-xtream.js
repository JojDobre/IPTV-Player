// Development only: a fake Xtream Codes provider with the bad habits of real ones.
//   node tools/fake-xtream.js [port]            login: user / pass
// /get.php (M3U), /player_api.php, /xmltv.php, /live/u/p/<id>.ts (MPEG-TS), /timeshift/…
// Switches (GET /ctl?name=value): m3u=0 get.php refused · drop=<s> live connections closed after that many seconds
// (0 = never) · hang=1 instead of closing, the connection just goes silent · refuse=<n> the next n live requests
// get 403 (the old connection still counts) · burst=<s> how much of the past a new connection starts with ·
// reset=1 timestamps restart with each connection. /stat tells what was asked for.
import http from 'node:http';
import { spawn } from 'node:child_process';

const PORT = +(process.argv[2] || 9002), B = `http://127.0.0.1:${PORT}`;
const ctl = { m3u: 1, drop: 0, hang: 0, refuse: 0, burst: 3, reset: 0 };
const stat = { live: 0, refused: 0, dropped: 0, timeshift: [], paths: [] };

// One encoder for everybody, like a real channel: its last seconds are kept for the start burst.
const enc = extra => ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=f=500:r=48000',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...extra, '-f', 'mpegts', '-flush_packets', '1', 'pipe:1'];
const ring = [], clients = new Set();
let part = Buffer.alloc(0);
const ff = spawn('ffmpeg', enc([]), { stdio: ['ignore', 'pipe', 'inherit'] });
ff.stdout.on('data', d => {
  part = Buffer.concat([part, d]);
  const n = part.length - part.length % 188, b = part.subarray(0, n); part = part.subarray(n);
  if (!n) return;
  const now = Date.now();
  ring.push({ t: now, b }); while (ring[0].t < now - 20000) ring.shift();
  for (const c of clients) c.write(b);
});
process.on('exit', () => ff.kill()); process.on('SIGTERM', () => process.exit()); process.on('SIGINT', () => process.exit());

const CATS = ['Slovensko', 'Šport', 'Filmy'];
const chans = Array.from({ length: 30 }, (_, i) => ({ num: i + 1, name: `XC Kanál ${i + 1}`, stream_type: 'live', stream_id: 100 + i, stream_icon: '', epg_channel_id: `xc${i + 1}`, category_id: String(i % 3 + 1), tv_archive: i < 10 ? 1 : 0, tv_archive_duration: i < 10 ? 3 : 0 }));
const m3u = () => '#EXTM3U\n' + chans.map(c => `#EXTINF:-1 tvg-id="${c.epg_channel_id}" tvg-name="${c.name}" tvg-logo="" group-title="${CATS[c.category_id - 1]}",${c.name}\n${B}/live/user/pass/${c.stream_id}.ts\n`).join('')
  + `#EXTINF:-1 group-title="VOD",Film\n${B}/movie/user/pass/9.mkv\n`;
const p2 = n => String(n).padStart(2, '0');
const xt = d => { d = new Date(d); return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}00 +0000`; };
const xmltv = () => { const h0 = Math.floor(Date.now() / 1800e3) * 1800e3; let x = '<?xml version="1.0"?><tv>';
  for (const c of chans) for (let k = -10; k < 10; k++) x += `<programme start="${xt(h0 + k * 1800e3)}" stop="${xt(h0 + (k + 1) * 1800e3)}" channel="${c.epg_channel_id}"><title>XC ${c.num}/${k}</title></programme>`;
  return x + '</tv>'; };

http.createServer((req, res) => {
  const u = new URL(req.url, B), q = u.searchParams;
  const json = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/ctl') { for (const [k, v] of q) ctl[k] = +v; return json(ctl); }
  if (u.pathname === '/stat') return json({ ...stat, open: clients.size });
  stat.paths.push(u.pathname + (q.get('action') ? '?' + q.get('action') : '')); if (stat.paths.length > 60) stat.paths.shift();
  const okAuth = q.get('username') === 'user' && q.get('password') === 'pass';
  if (u.pathname === '/get.php') {
    if (!okAuth || !ctl.m3u) { res.writeHead(okAuth ? 403 : 401); return res.end(); }
    res.writeHead(200, { 'content-type': 'audio/x-mpegurl' }); return res.end(m3u());
  }
  if (u.pathname === '/xmltv.php') { if (!okAuth) { res.writeHead(401); return res.end(); } res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(xmltv()); }
  if (u.pathname === '/player_api.php') {
    if (!okAuth) return json({ user_info: { auth: 0 } });
    const a = q.get('action');
    if (a === 'get_live_categories') return json(CATS.map((n, i) => ({ category_id: String(i + 1), category_name: n, parent_id: 0 })));
    if (a === 'get_live_streams') return json(chans);
    return json({ user_info: { auth: 1, status: 'Active', exp_date: String(Math.floor(Date.now() / 1000) + 86400 * 30), max_connections: '1' }, server_info: { url: '127.0.0.1', port: String(PORT), server_protocol: 'http', timezone: 'America/New_York' } });
  }
  let m = /^\/live\/user\/pass\/(\d+)\.ts$/.exec(u.pathname);
  if (m) {
    if (ctl.refuse > 0) { ctl.refuse--; stat.refused++; res.writeHead(403); return res.end(); }
    stat.live++;
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    if (ctl.reset) {
      const own = spawn('ffmpeg', enc([])); own.stdout.pipe(res, { end: false });
      const end = () => { own.kill('SIGKILL'); clients.delete(res); };
      res.on('close', end);
      if (ctl.drop) setTimeout(() => { stat.dropped++; end(); res.end(); }, ctl.drop * 1000);
      return;
    }
    const from = Date.now() - ctl.burst * 1000;
    for (const x of ring) if (x.t >= from) res.write(x.b);
    clients.add(res); res.on('close', () => clients.delete(res));
    if (ctl.drop) setTimeout(() => { clients.delete(res); stat.dropped++; if (!ctl.hang) res.end(); }, ctl.drop * 1000);
    return;
  }
  m = /^\/timeshift\/user\/pass\/(\d+)\/([\d:-]+)\/(\d+)\.ts$/.exec(u.pathname);
  if (m) {
    stat.timeshift.push({ minutes: +m[1], start: m[2], id: +m[3] });
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    const a = spawn('ffmpeg', enc(['-t', '60']).filter(x => x !== '-re')); a.stdout.pipe(res); res.on('close', () => a.kill('SIGKILL'));
    return;
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log(`fake Xtream on ${B}  user/pass`));
