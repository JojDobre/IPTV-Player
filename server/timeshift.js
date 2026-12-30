// Rewinding live TV without the provider's archive. The relay keeps the last minutes of the channel being watched
// in temporary files; the player reads from them, live or from any earlier moment, over one connection to the
// provider. The Android app does the same in TimeShift.java – keep the two in step.
//   /api/stream?…&live=1&sid=<player>&keep=<minutes>[&back=<seconds>]
//   /api/shift?sid=<player>[&end=1]   → { on, avail, edge, start }: seconds on the channel's own clock

import { mkdirSync, openSync, writeSync, readSync, closeSync, rmSync, readdirSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOf, diff } from './ts-splice.js';

const ROOT = process.env.SHIFT_DIR || fileURLToPath(new URL('../recordings/', import.meta.url));
const DIR = join(ROOT, `.live-${process.pid}`);
const CHUNK = 16 << 20, MAX_BYTES = 12 * 2 ** 30;
const JOIN = 6;        // seconds of the past a player joining live gets, so that it starts at once
const AHEAD = 25;      // seconds sent ahead of the clock when playing the past
const LINGER = 12000;  // how long the channel is kept when nobody reads or asks

let ready = false, seq = 0;
function prepare() {
  if (ready) return;
  mkdirSync(DIR, { recursive: true });
  // What a killed server left behind.
  for (const f of readdirSync(ROOT)) {
    const m = /^\.live-(\d+)$/.exec(f);
    if (!m || +m[1] === process.pid) continue;
    try { process.kill(+m[1], 0); } catch (e) { if (e.code === 'ESRCH') rmSync(join(ROOT, f), { recursive: true, force: true }); }
  }
  process.on('exit', () => rmSync(DIR, { recursive: true, force: true }));
  for (const s of ['SIGINT', 'SIGTERM']) if (!process.listenerCount(s)) process.on(s, () => process.exit(0));
  ready = true;
}

/** The last minutes of one channel: chunk files plus an index of times. */
export class Ring {
  constructor(minutes, maxBytes = MAX_BYTES) {
    prepare();
    let free = Infinity;
    try { const s = statfsSync(DIR); free = s.bavail * s.bsize; } catch {}
    if (free < 600e6) throw new Error('no space');
    this.max = Math.min(maxBytes, free / 2); this.sec = minutes * 60;
    this.chunks = []; this.index = [];          // index: { t, off, key }, t in seconds from the first picture
    this.end = 0; this.clock = -1; this.raw = 0; this.edge = 0; this.pat = null; this.pmt = null; this.pmtPid = -1;
    this.waiters = new Set(); this.closed = false;
  }
  get first() { return this.chunks.length ? this.chunks[0].start : 0; }
  get earliest() { return this.index.length ? this.index[0].t : 0; }

  append(b) {
    if (this.closed || !b.length) return;
    this.scan(b);
    let c = this.chunks.at(-1);
    if (!c || c.len >= CHUNK) {
      c = { path: join(DIR, `${++seq}.ts`), start: this.end, len: 0 };
      c.fd = openSync(c.path, 'w+');
      this.chunks.push(c);
    }
    for (let n = 0; n < b.length;) n += writeSync(c.fd, b, n, b.length - n, c.len + n);
    c.len += b.length; this.end += b.length;
    this.trim();
    this.wake();
  }
  trim() {
    while (this.chunks.length > 2) {
      const next = this.chunks[1].start, i = this.index.findIndex(x => x.off >= next);
      if (this.end - this.first <= this.max && (i < 0 || this.edge - this.index[i].t < this.sec)) break;
      const c = this.chunks.shift();
      closeSync(c.fd); rmSync(c.path, { force: true });
      if (i > 0) this.index.splice(0, i);
    }
  }
  /** Times of the pictures (or of the sound on radio), and the tables a player needs at the start. */
  scan(b) {
    for (let p = 0; p + 188 <= b.length; p += 188) {
      const pid = ((b[p + 1] & 0x1f) << 8) | b[p + 2], start = b[p + 1] & 0x40, afc = (b[p + 3] >> 4) & 3;
      if (pid === 0 && start) {
        this.pat = Buffer.from(b.subarray(p, p + 188));
        const o = p + 4 + (afc & 2 ? 1 + b[p + 4] : 0), s = o + 1 + b[o], n = ((b[s + 1] & 15) << 8) | b[s + 2];
        for (let i = s + 8; i + 4 <= Math.min(s + n - 1, p + 188); i += 4) if (b[i] << 8 | b[i + 1]) { this.pmtPid = ((b[i + 2] & 0x1f) << 8) | b[i + 3]; break; }
      } else if (pid === this.pmtPid) {
        if (start) this.pmt = [Buffer.from(b.subarray(p, p + 188))]; else if (this.pmt && this.pmt.length < 8) this.pmt.push(Buffer.from(b.subarray(p, p + 188)));
      }
      const t = startOf(b, p);
      if (t < 0) continue;
      const sid = b[p + 4 + (afc & 2 ? 1 + b[p + 4] : 0) + 3], video = (sid & 0xf0) === 0xe0;
      if (this.clock < 0 || video && !this.video) { this.clock = pid; this.video = video; this.raw = t; }
      if (pid !== this.clock) continue;
      const d = diff(t, this.raw) / 90000;
      if (d > 0 || d < -30) { this.raw = t; if (d > 0) this.edge += Math.min(d, 60); }
      const key = !!(afc & 2 && b[p + 4] && b[p + 5] & 0x40), last = this.index.at(-1);
      if (!last || this.edge - last.t >= 0.4 || key && !last.key) this.index.push({ t: this.edge, off: this.end + p, key });
    }
  }
  /** Where to start reading for a moment: the last whole picture before it. */
  at(t) {
    let lo = 0, hi = this.index.length - 1;
    if (hi < 0) return { t: 0, off: this.first };
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.index[m].t <= t) lo = m; else hi = m - 1; }
    for (let i = lo; i >= 0 && this.index[lo].t - this.index[i].t < 8; i--) if (this.index[i].key) return this.index[i];
    return this.index[lo];
  }
  head() { return this.pat && this.pmt ? Buffer.concat([this.pat, ...this.pmt]) : Buffer.alloc(0); }
  read(off, max = 128 << 10) {
    const c = this.chunks.find(x => off < x.start + x.len);
    if (!c) return null;
    const from = Math.max(off, c.start) - c.start, b = Buffer.allocUnsafe(Math.min(max, c.len - from));
    return { b: b.subarray(0, readSync(c.fd, b, 0, b.length, from)), off: c.start + from };
  }
  /** Resolves when there is more to read (or it is over). */
  more() { return new Promise(r => this.waiters.add(r)); }
  wake() { const w = [...this.waiters]; this.waiters.clear(); w.forEach(f => f()); }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const c of this.chunks) { try { closeSync(c.fd); } catch {} rmSync(c.path, { force: true }); }
    this.chunks = [];
    this.wake();
  }
}

const sessions = new Map();     // channel → session
const bySid = new Map();        // player → { session, start }

/** One channel being watched. `run(sink)` keeps feeding it until the sink says it is destroyed. */
class Session {
  constructor(key, minutes, run) {
    this.key = key; this.ring = new Ring(minutes); this.sids = new Set(); this.readers = 0; this.touched = Date.now(); this.over = false;
    const me = this;
    const sink = {
      get destroyed() { return me.over; }, get writableEnded() { return me.over; },
      write(b) { try { me.ring.append(b); } catch { me.finish(); } return true; },
      end() { me.finish(); }, on() {}, off() {},
    };
    this.timer = setInterval(() => { if (!this.readers && Date.now() - this.touched > LINGER) this.close(); }, 2000);
    this.timer.unref?.();
    sessions.set(key, this);
    run(sink).catch(() => {}).finally(() => this.finish());
  }
  /** The provider ended for good: players read what is left, the next request starts afresh. */
  finish() {
    if (this.over) return;
    this.over = true;
    if (sessions.get(this.key) === this) sessions.delete(this.key);
    this.stop?.();
    this.ring.wake();
    if (!this.readers) this.close();
  }
  close() { clearInterval(this.timer); this.finish(); this.ring.close(); for (const s of this.sids) if (bySid.get(s)?.session === this) bySid.delete(s); }
}

/** This player now wants `key` (null = nothing): whatever only it was watching before is let go at once. */
export function claim(sid, key) {
  const old = sid && bySid.get(sid);
  if (!old || old.session.key === key) return;
  bySid.delete(sid); old.session.sids.delete(sid);
  if (!old.session.sids.size) old.session.close();
}
export const findSession = key => sessions.get(key);
/** @param stop called when the connection to the provider is no longer needed */
export function startSession(key, minutes, run, stop) { const s = new Session(key, minutes, run); s.stop = stop; return s; }

export async function serve(session, sid, back, res) {
  const { ring } = session, gone = () => res.destroyed || res.writableEnded;
  session.sids.add(sid); session.readers++;
  const me = { session, start: 0 };
  bySid.set(sid, me);
  const left = new Promise(f => res.once('close', f));
  try {
    while (!ring.index.length && !session.over && !gone() && ring.end < 500e3) await ring.more();
    const from = ring.at(back > 0 ? ring.edge - back : ring.edge - JOIN);
    let off = from.off, t0 = Date.now(), i = 0;
    me.start = from.t;
    if (!res.headersSent) res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-cache' });
    if (off > 0) res.write(ring.head());
    while (!gone()) {
      const r = ring.read(off);
      if (!r) { if (session.over) break; await Promise.race([ring.more(), left]); continue; }
      off = r.off + r.b.length;
      if (!res.write(r.b)) await new Promise(f => { const d = () => { res.off('drain', d); res.off('close', d); f(); }; res.on('drain', d); res.on('close', d); });
      // The past is on the disk whole; handed over at once it would not fit in the browser's memory.
      while (!gone() && ring.index.length) {
        const k = ring.at(1e12);
        if (off > k.off) break;
        while (i < ring.index.length - 1 && ring.index[i + 1].off <= off) i++;
        if (ring.index[i].off > off) i = 0;
        const wait = ring.index[Math.min(i, ring.index.length - 1)].t - from.t - AHEAD - (Date.now() - t0) / 1000;
        if (wait <= 0) break;
        await new Promise(f => setTimeout(f, Math.min(1000, wait * 1000)));
      }
    }
  } finally {
    session.readers--; session.touched = Date.now();
    if (session.over && !session.readers) session.close();
    if (!res.writableEnded) res.end();
  }
}

export function shiftInfo(sid, end) {
  if (end) { claim(sid, null); return { on: false }; }
  const m = bySid.get(sid);
  if (!m || m.session.over) return { on: false };
  m.session.touched = Date.now();
  const r = m.session.ring;
  return { on: true, avail: r.edge - r.earliest, edge: r.edge, start: m.start };
}
