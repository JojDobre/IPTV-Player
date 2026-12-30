// Background work: downloading and parsing the playlist and the EPG, so the UI never stutters.
import { parseM3U, xtreamLogin, xtreamChannels, xtreamArchive } from './m3u.js';
import { XmltvParser, nameKey } from './xmltv.js';
import { idbSet } from './db.js';

const enc = encodeURIComponent;
// o.relay is the relay's base address (the worker cannot know it: in the Android app it is not this page's origin).
const via = (url, o) => (o.relay ? `${o.relay}/api/fetch?url=${enc(url)}${o.ua ? `&ua=${enc(o.ua)}` : ''}` : url);

async function open(url, o, signal) {
  let r;
  try { r = await fetch(via(url, o), { signal }); } catch (e) { throw new Error('Nepodarilo sa spojiť so serverom poskytovateľa.'); }
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.text()).slice(0, 200); } catch {}
    throw new Error(r.status === 401 || r.status === 403 ? 'Server odmietol prístup (skontroluj meno, heslo alebo platnosť predplatného).'
      : r.status === 404 ? 'Adresa neexistuje (404).' : msg || `Server vrátil chybu ${r.status}.`);
  }
  return r;
}

/** Bytes of a response as a stream of text, un-gzipping when the file is .gz (detected by magic bytes). */
async function textStream(r, onBytes) {
  const reader = r.body.getReader();
  let first = await reader.read();
  const head = first.value || new Uint8Array(0);
  let seen = head.length;
  onBytes(seen);
  const raw = new ReadableStream({
    start(c) { if (head.length) c.enqueue(head); if (first.done) c.close(); },
    async pull(c) { const { value, done } = await reader.read(); if (done) return c.close(); seen += value.length; onBytes(seen); c.enqueue(value); },
    cancel() { reader.cancel(); },
  });
  const gz = head[0] === 0x1f && head[1] === 0x8b;
  return (gz ? raw.pipeThrough(new DecompressionStream('gzip')) : raw).pipeThrough(new TextDecoderStream());
}

/** The playlist; for an Xtream Codes login also what its own API knows (archive, time zone) or, without get.php, all of it. */
async function m3u(msg, post) {
  const x = xtreamLogin(msg.url);
  let res, err;
  try { res = await m3uFile(msg, post); } catch (e) { if (!x) throw e; err = e; }
  if (!x) return res;
  const api = async a => {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 60000);
    try { return await (await open(`${x.base}/player_api.php?username=${enc(x.user)}&password=${enc(x.pass)}${a ? '&action=' + a : ''}`, msg, c.signal)).json(); } finally { clearTimeout(t); }
  };
  try {
    const me = await api('');
    if (me && me.user_info && +me.user_info.auth === 0) throw new Error('Server odmietol prístup (skontroluj meno, heslo alebo platnosť predplatného).');
    const streams = await api('get_live_streams');
    if (!Array.isArray(streams)) throw new Error('player_api');
    if (!res || !res.channels.length) res = xtreamChannels(x, streams, await api('get_live_categories').catch(() => []));
    xtreamArchive(res.channels, streams, me && me.server_info && me.server_info.timezone);
  } catch (e) {
    if (!res) throw err;   // neither way worked: the playlist's own error says it best
  }
  return res;
}
async function m3uFile(msg, post) {
  const r = await open(msg.url, msg);
  const total = +r.headers.get('content-length') || 0;
  const s = await textStream(r, b => post({ progress: { bytes: b, total } }));
  let text = '';
  const rd = s.getReader();
  for (;;) { const { value, done } = await rd.read(); if (done) break; text += value; }
  if (!/#EXTM3U|#EXTINF/i.test(text.slice(0, 4096))) throw new Error('Toto nie je M3U playlist. Skontroluj adresu.');
  return parseM3U(text);
}

/** One question to a provider's Xtream API. */
async function xapi({ x, ua, relay, action, params }) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 90000);
  try {
    const more = Object.entries(params || {}).map(([k, v]) => `&${k}=${enc(v)}`).join('');
    return await (await open(`${x.base}/player_api.php?username=${enc(x.user)}&password=${enc(x.pass)}&action=${action}${more}`, { ua, relay }, c.signal)).json();
  } finally { clearTimeout(t); }
}
const yearOf = v => (/\b(19|20)\d\d\b/.exec(String(v || '')) || [''])[0];
/** Films and series of all the accounts, cut down to what the lists show. */
async function vod(msg, post) {
  const out = { sig: msg.sig, at: Date.now(), movie: { cats: [], items: [] }, series: { cats: [], items: [] } };
  let failed = 0;
  for (const a of msg.accounts) for (const kind of ['movie', 'series']) {
    const M = kind === 'movie', ask = action => xapi({ ...a, relay: msg.relay, action });
    try {
      const list = await ask(M ? 'get_vod_streams' : 'get_series');
      if (!Array.isArray(list) || !list.length) continue;
      const cats = await ask(M ? 'get_vod_categories' : 'get_series_categories').catch(() => []);
      // The same category in two accounts is one.
      const ids = new Map();
      for (const c of Array.isArray(cats) ? cats : []) {
        const name = String(c.category_name || '').trim(); if (!name) continue;
        let i = out[kind].cats.indexOf(name); if (i < 0) i = out[kind].cats.push(name) - 1;
        ids.set(String(c.category_id), i);
      }
      for (const v of list) {
        const id = M ? v.stream_id : v.series_id; if (!id) continue;
        const n = String(v.name || v.title || '').trim();
        out[kind].items.push({ i: id, s: a.id, n, p: v.stream_icon || v.cover || '', r: +(+v.rating || 0).toFixed(1), y: yearOf(v.year || v.releaseDate || v.release_date) || yearOf(n), c: ids.get(String(v.category_id)) ?? -1, e: v.container_extension || 'mp4', a: +(v.added || v.last_modified) || 0 });
      }
      post({ progress: { items: out.movie.items.length + out.series.items.length } });
    } catch { failed++; }
  }
  if (failed && failed === msg.accounts.length * 2) throw new Error('Nepodarilo sa spojiť so serverom poskytovateľa.');
  if (!failed) await idbSet('vod', out);
  return out;
}

async function epg(msg, post) {
  const now = Date.now();
  const from = now - (msg.pastDays || 8) * 86400000, to = now + 4 * 86400000;
  const byTvg = new Map(), byName = new Map();
  for (const c of msg.channels) {
    if (c.tvgId) { const k = c.tvgId.toLowerCase(); (byTvg.get(k) || byTvg.set(k, []).get(k)).push(c.id); }
    for (const n of [c.tvgName, c.name]) if (n) { const k = nameKey(n); if (k) (byName.get(k) || byName.set(k, []).get(k)).push(c.id); }
  }
  const epgToIds = new Map();
  const resolve = (epgId, names = []) => {
    let ids = byTvg.get(epgId.toLowerCase());
    if (!ids) for (const n of [...names, epgId]) { ids = byName.get(nameKey(n)); if (ids) break; }
    return ids || null;
  };
  const programmes = {}, map = {};
  let count = 0, bytes = 0, lastPost = 0;
  const parser = new XmltvParser({
    onChannel(c) { if (!epgToIds.has(c.id)) epgToIds.set(c.id, resolve(c.id, c.names)); },
    onProgramme(p) {
      // The end is optional in XMLTV; the next programme's start fills it in below.
      if (!(p.start < to && (p.stop > from || !(p.stop > 0) && p.start > from))) return;
      if (!epgToIds.has(p.channel)) epgToIds.set(p.channel, resolve(p.channel));
      const ids = epgToIds.get(p.channel);
      if (!ids) return;
      const key = p.channel;
      (programmes[key] ||= []).push([p.start, p.stop, p.title, p.desc.length > 500 ? p.desc.slice(0, 497) + '…' : p.desc, p.category]);
      for (const id of ids) if (!map[id]) map[id] = key;
      count++;
    },
  });
  for (const url of msg.urls) {
    let r;
    try { r = await open(url, msg); } catch (e) { if (msg.urls.length === 1) throw e; post({ warn: `${url}: ${e.message}` }); continue; }
    // With several guides, one that breaks off half-way does not spoil the others. (A single one keeps the last good copy.)
    try {
      const total = +r.headers.get('content-length') || 0;
      const base = bytes;
      const s = await textStream(r, b => { bytes = base + b; if (bytes - lastPost > 2e6) { lastPost = bytes; post({ progress: { bytes, total: total ? base + total : 0, programmes: count } }); } });
      const rd = s.getReader();
      for (;;) { const { value, done } = await rd.read(); if (done) break; parser.push(value); }
    } catch (e) { if (msg.urls.length === 1) throw e; post({ warn: `${url}: ${e.message}` }); }
    parser.buf = '';
  }
  for (const k in programmes) {
    const l = programmes[k].sort((a, b) => a[0] - b[0]);
    l.forEach((p, i) => { if (!(p[1] > 0)) p[1] = l[i + 1] && l[i + 1][0] > p[0] ? l[i + 1][0] : p[0] + 3600e3; });
    const out = [];
    for (const p of l) { const last = out[out.length - 1]; if (last && p[0] < last[1]) { if (p[0] === last[0]) continue; last[1] = p[0]; } out.push(p); }
    programmes[k] = out;
  }
  // Everything goes into one binary block (JSON per channel + an index of byte ranges). Storing and handing a
  // single ArrayBuffer to the page is a plain memory copy; the page parses a channel only when it shows it.
  const te = new TextEncoder(), parts = [], index = {};
  let size = 0;
  for (const k in programmes) { const b = te.encode(JSON.stringify(programmes[k])); index[k] = [size, b.length]; parts.push(b); size += b.length; }
  const blob = new Uint8Array(size);
  let o = 0;
  for (const b of parts) { blob.set(b, o); o += b.length; }
  const epg = { v: 2, map, index, buf: blob.buffer };
  await idbSet('epg', epg);
  return { epg, count, matched: Object.keys(map).length, transfer: [blob.buffer] };
}

self.onmessage = async e => {
  const { id, type } = e.data;
  const post = (m, transfer) => self.postMessage({ id, ...m }, transfer || []);
  try {
    const result = type === 'm3u' ? await m3u(e.data, post) : type === 'vod' ? await vod(e.data, post) : type === 'xapi' ? await xapi(e.data) : await epg(e.data, post);
    const transfer = result && result.transfer; if (transfer) delete result.transfer;
    post({ done: true, result }, transfer);
  } catch (err) {
    post({ error: err.message || String(err) });
  }
};
