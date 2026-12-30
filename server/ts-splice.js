// Joins two connections to the same live MPEG-TS channel into one stream the player never notices.
// Providers end a live connection now and then (session limits, a restarted server). A new connection usually
// starts a few seconds back; everything the player already has is dropped, by the timestamp of each track.
// When the new connection counts time differently (from zero, or after a long gap), its timestamps are shifted.
// The Android app does the same in TsSplice.java – keep the two in step.

const N = 188, WRAP = 2 ** 33;
const MAX_BACK = 60 * 90000, MAX_GAP = 10 * 90000, STEP = 3600;   // 90 kHz ticks
const PATIENCE = 400;    // ms: what the player already has comes in one burst; at the speed of live it is not a repeat

/** a - b for 33-bit timestamps that wrap around. */
export const diff = (a, b) => { let d = (a - b) % WRAP; if (d > WRAP / 2) d -= WRAP; if (d < -WRAP / 2) d += WRAP; return d; };
const stamp = (b, i) => ((b[i] >> 1) & 7) * 2 ** 30 + ((b[i + 1] << 22) | ((b[i + 2] >> 1) << 15) | (b[i + 3] << 7) | (b[i + 4] >> 1));
const put = (b, i, v) => {
  b[i] = (b[i] & 0xf1) | (Math.floor(v / 2 ** 30) & 7) << 1;
  const lo = v % 2 ** 30;
  b[i + 1] = lo >> 22; b[i + 2] = ((lo >> 14) & 0xfe) | 1; b[i + 3] = lo >> 7; b[i + 4] = ((lo << 1) & 0xfe) | 1;
};
const add = (t, off) => ((t + off) % WRAP + WRAP) % WRAP;

/** Moves the clock reference and the picture's or sound's times in one packet. */
function shift(b, p, off) {
  const afc = (b[p + 3] >> 4) & 3, end = p + N;
  if (afc & 2 && b[p + 4] >= 7 && b[p + 5] & 0x10) {
    const i = p + 6, v = add(b[i] * 2 ** 25 + ((b[i + 1] << 17) | (b[i + 2] << 9) | (b[i + 3] << 1) | (b[i + 4] >> 7)), off);
    b[i] = Math.floor(v / 2 ** 25); const lo = v % 2 ** 25;
    b[i + 1] = lo >> 17; b[i + 2] = lo >> 9; b[i + 3] = lo >> 1; b[i + 4] = (b[i + 4] & 0x7f) | (lo & 1) << 7;
  }
  if (startOf(b, p) < 0) return;
  const o = p + 4 + (afc & 2 ? 1 + b[p + 4] : 0);
  put(b, o + 9, add(stamp(b, o + 9), off));
  if (b[o + 7] & 0x40 && o + 19 <= end) put(b, o + 14, add(stamp(b, o + 14), off));
}

/** Decoding time of the picture or sound that starts in this packet, or -1. */
export function startOf(b, p) {
  if (!(b[p + 1] & 0x40)) return -1;
  const afc = (b[p + 3] >> 4) & 3;
  if (!(afc & 1)) return -1;
  const o = p + 4 + (afc & 2 ? 1 + b[p + 4] : 0), end = p + N;
  if (o + 14 > end || b[o] || b[o + 1] || b[o + 2] !== 1 || !(b[o + 7] & 0x80)) return -1;
  return b[o + 7] & 0x40 && o + 19 <= end ? stamp(b, o + 14) : stamp(b, o + 9);
}

export class TsSplice {
  constructor() { this.part = Buffer.alloc(0); this.last = new Map(); this.prev = new Map(); this.wait = null; this.bad = false; this.strange = 0; this.off = 0; this.t0 = 0; }

  /** A new connection starts: from here on, only what follows the data already passed on. */
  restart() {
    this.part = Buffer.alloc(0);
    // The last picture of the old connection is probably cut in half, so it is taken again from the new one.
    if (!this.wait) for (const [pid, t] of this.prev) this.last.set(pid, t);
    this.known = new Set(this.last.keys()); this.wait = new Set(this.known); this.strange = 0; this.joined = false; this.t0 = 0; this.first = null;
  }

  /** Whole packets to pass on. Sets `bad` when the new connection carries something else than the old one. */
  push(chunk, now = Date.now()) {
    if (this.wait && !this.t0) this.t0 = now;
    this.now = now;
    const b = this.part.length ? Buffer.concat([this.part, chunk]) : chunk, out = [];
    let p = 0, from = -1;
    const cut = () => { if (from >= 0) { out.push(b.subarray(from, p)); from = -1; } };
    while (p + N <= b.length && !this.bad) {
      if (b[p] !== 0x47) { cut(); do p++; while (p < b.length && !(b[p] === 0x47 && (p + N >= b.length || b[p + N] === 0x47))); continue; }
      if (this.keep(b, p)) { if (from < 0) from = p; } else cut();
      p += N;
    }
    cut();
    this.part = Buffer.from(b.subarray(p));
    return out.length === 1 ? out[0] : Buffer.concat(out);
  }

  /** Is the repeated part arriving no faster than live? Then those are new pictures with old numbers. */
  slow(t) {
    if (this.first == null) this.first = t;
    const ms = this.now - this.t0;
    return ms > PATIENCE && diff(t, this.first) / 90 < ms * 1.5;
  }

  keep(b, p) {
    const pid = ((b[p + 1] & 0x1f) << 8) | b[p + 2], raw = startOf(b, p);
    const waiting = this.wait && this.wait.has(pid);
    if (raw < 0) { if (!waiting && this.off) shift(b, p, this.off); return !waiting; }
    let t = add(raw, this.off);
    if (waiting) {
      const last = this.last.get(pid), d = diff(t, last);
      if (!this.joined && (d < -MAX_BACK || d > MAX_GAP || d <= 0 && this.slow(t))) {
        this.off = diff(add(last, STEP), raw); t = add(raw, this.off);
      } else if (d <= 0) return false;
      this.wait.delete(pid); this.joined = true;
      if (!this.wait.size) this.wait = null;
    } else if (this.wait && !this.joined && !this.known.has(pid) && ++this.strange > 50) { this.bad = true; return false; }   // other tracks than before
    if (this.off) shift(b, p, this.off);
    if (this.last.has(pid)) this.prev.set(pid, this.last.get(pid));
    this.last.set(pid, t);
    return true;
  }
}
