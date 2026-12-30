import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pkt } from './ts-splice.test.js';

process.env.SHIFT_DIR = mkdtempSync(join(tmpdir(), 'shift-'));
const { Ring } = await import('../server/timeshift.js');
const { handleApi } = await import('../server/proxy.js');
after(() => rmSync(process.env.SHIFT_DIR, { recursive: true, force: true }));
const V = 0x100;
const second = (n, key = true) => { const l = []; for (let i = 0; i < 25; i++) { const b = pkt(V, 90000 * n + i * 3600, n % 250); l.push(b, pkt(V, null, n % 250)); } if (key) { const k = pkt(V, null); k[1] |= 0; } return Buffer.concat(l); };

test('ring: finds a moment, forgets what is too old', () => {
  const r = new Ring(1);
  for (let n = 0; n < 30; n++) r.append(second(n));
  assert.ok(Math.abs(r.edge - 29.96) < 0.01);
  const at = r.at(10.1);
  assert.ok(at.t > 9.5 && at.t <= 10.1);
  assert.equal(r.read(at.off).b[0], 0x47);
  assert.equal(r.read(at.off).b[50], 9);
  r.max = 1; r.chunks.forEach(() => 0);
  for (let i = 0; i < 4; i++) { r.chunks.at(-1).len = Math.max(r.chunks.at(-1).len, 16 << 20); r.end = r.chunks.at(-1).start + r.chunks.at(-1).len; r.append(second(30 + i)); }
  assert.equal(r.chunks.length, 2);
  assert.ok(r.earliest > 30);
  assert.ok(r.index[0].off >= r.first);
  r.close();
});

test('relay: one connection for live and the past, let go when another channel starts', async () => {
  let conns = 0, open = 0, n = 0;
  const up = http.createServer((q, s) => { conns++; open++; s.on('close', () => { open--; clearInterval(t); }); s.writeHead(200, { 'content-type': 'video/mp2t' }); const t = setInterval(() => s.write(second(n++)), 20); }).listen(0);
  const relay = http.createServer((q, s) => { handleApi(q, s); }).listen(0);
  await new Promise(r => setTimeout(r, 50));
  const R = `http://127.0.0.1:${relay.address().port}/api/`, U = encodeURIComponent(`http://127.0.0.1:${up.address().port}/a.ts`);
  const get = async (x, ms) => { const c = new AbortController(), r = await fetch(`${R}stream?url=${U}&live=1&sid=t1&keep=5${x}`, { signal: c.signal }), rd = r.body.getReader(), l = []; const end = Date.now() + ms; while (Date.now() < end) l.push(Buffer.from((await rd.read()).value)); c.abort(); return Buffer.concat(l); };
  await get('', 1200);
  const i = await (await fetch(R + 'shift?sid=t1')).json();
  assert.ok(i.on && i.avail > 30, JSON.stringify(i));
  const b = await get('&back=20', 200);
  const j = await (await fetch(R + 'shift?sid=t1')).json();
  assert.ok(j.edge - j.start >= 19 && j.edge - j.start < 40, JSON.stringify(j));
  assert.ok(b.length > 25 * 376 * 10);
  assert.equal(conns, 1);
  assert.ok(readdirSync(process.env.SHIFT_DIR).length);
  await fetch(R + 'shift?sid=t1&end=1');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(open, 0);
  up.close(); relay.close(); up.closeAllConnections(); relay.closeAllConnections();
});
