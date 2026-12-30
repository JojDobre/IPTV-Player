import test from 'node:test';
import assert from 'node:assert/strict';
import { TsSplice } from '../server/ts-splice.js';

const WRAP = 2 ** 33, V = 0x100, A = 0x101;
/** One 188-byte packet: the start of a picture/sound with a timestamp, or a continuation. */
export function pkt(pid, t, tag = 0) {
  const b = Buffer.alloc(188, tag); b[0] = 0x47; b[1] = (t == null ? 0 : 0x40) | pid >> 8; b[2] = pid & 255; b[3] = 0x10;
  if (t != null) {
    t = ((t % WRAP) + WRAP) % WRAP;
    b.set([0, 0, 1, pid === V ? 0xe0 : 0xc0, 0, 0, 0x80, 0x80, 5], 4);
    b[13] = 0x21 | (Math.floor(t / 2 ** 30) & 7) << 1; b[14] = (t >> 22) & 255; b[15] = ((t >> 14) & 0xfe) | 1; b[16] = (t >> 7) & 255; b[17] = ((t << 1) & 0xfe) | 1;
    if (t >= 2 ** 31) { const lo = t % 2 ** 30; b[14] = lo >> 22; b[15] = ((lo >> 14) & 0xfe) | 1; b[16] = (lo >> 7) & 255; b[17] = ((lo << 1) & 0xfe) | 1; }
  }
  return b;
}
const read = b => { const out = []; for (let p = 0; p < b.length; p += 188) if (b[p + 1] & 0x40) out.push([((b[p + 1] & 31) << 8) | b[p + 2], ((b[p + 13] >> 1) & 7) * 2 ** 30 + ((b[p + 14] << 22) | ((b[p + 15] >> 1) << 15) | (b[p + 16] << 7) | (b[p + 17] >> 1)), b[p + 100]]); return out; };
/** n pictures of 40 ms (each two packets) and sound, from timestamp t. */
const run = (t, n, tag) => Buffer.concat(Array.from({ length: n }, (_, i) => [pkt(V, t + i * 3600, tag), pkt(V, null, tag), pkt(A, t + i * 3600 + 100, tag)]).flat());
const times = (l, pid) => l.filter(x => x[0] === pid).map(x => x[1]);

for (const [name, t0] of [['', 900000], [' across the 33-bit wrap', WRAP - 50 * 3600]]) {
  test('splice: the repeated start of a new connection is dropped' + name, () => {
    const s = new TsSplice();
    const a = s.push(run(t0, 100, 1), 0); s.restart();
    const b = s.push(run(t0 + 40 * 3600, 100, 2), 1000);
    const v = times(read(Buffer.concat([a, b])), V);
    // the last picture of the old connection may be cut, so it comes once more, whole
    assert.deepEqual(v.slice(99, 102), [t0 + 99 * 3600, t0 + 99 * 3600, t0 + 100 * 3600].map(x => x % WRAP));
    assert.equal(v.at(-1), (t0 + 139 * 3600) % WRAP);
    assert.equal(s.bad, false);
  });
}
test('splice: a connection counting from zero continues the clock', () => {
  const s = new TsSplice(), t0 = 5e8;
  s.push(run(t0, 100, 1), 0); s.restart();
  const v = times(read(s.push(run(0, 50, 2), 1000)), V);
  assert.equal(v.length, 50); assert.equal(v[0], t0 + 98 * 3600 + 3600); assert.equal(v[49] - v[0], 49 * 3600);
});
test('splice: small numbers at the speed of live are not taken for a repeat', () => {
  const s = new TsSplice();
  s.push(run(126000, 300, 1), 0); s.restart();
  let out = [], now = 1000;
  for (let i = 0; i < 50; i++, now += 40) out.push(s.push(run(126000 + i * 3600, 1, 2), now));
  const v = times(read(Buffer.concat(out)), V);
  assert.ok(v.length > 35, `${v.length} of 50 pictures`); assert.ok(v[0] >= 126000 + 298 * 3600);
});
test('splice: cut packets and rubbish between connections do not break it', () => {
  const s = new TsSplice(), all = run(9e5, 60, 1);
  const a = s.push(all.subarray(0, all.length - 77), 0); s.restart();
  const src = Buffer.concat([Buffer.from('noise'), run(9e5 + 50 * 3600, 60, 2)]), out = [a];
  for (let i = 0; i < src.length; i += 1000) out.push(s.push(src.subarray(i, i + 1000), 1000));
  const r = Buffer.concat(out);
  assert.equal(r.length % 188, 0); for (let p = 0; p < r.length; p += 188) assert.equal(r[p], 0x47);
  assert.equal(times(read(r), V).at(-1), 9e5 + 109 * 3600);
});
test('splice: a different programme is refused', () => {
  const s = new TsSplice(); s.push(run(9e5, 20, 1), 0); s.restart();
  s.push(Buffer.concat(Array.from({ length: 80 }, (_, i) => pkt(0x200, i * 3600))), 1000);
  assert.equal(s.bad, true);
});
