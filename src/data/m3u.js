// M3U / M3U8 (IPTV extended) playlist parser.
// Understands #EXTM3U header attributes (url-tvg, catchup*), #EXTINF attributes, #EXTGRP,
// #EXTVLCOPT http-user-agent / http-referrer and #KODIPROP stream headers.

const ATTR = /([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"|([A-Za-z0-9_-]+)\s*=\s*([^\s,"]+)/g;

function attrs(str) {
  const out = {};
  ATTR.lastIndex = 0;
  let m;
  while ((m = ATTR.exec(str))) out[(m[1] || m[3]).toLowerCase()] = (m[2] ?? m[4] ?? '').trim();
  return out;
}

/** Split "#EXTINF:-1 tvg-id="x" group-title="A, B",Name" into its attribute part and the display name. */
function splitExtinf(line) {
  const body = line.slice(line.indexOf(':') + 1);
  let inQ = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') inQ = !inQ;
    else if (c === ',' && !inQ) return [body.slice(0, i), body.slice(i + 1).trim()];
  }
  return [body, ''];
}

const XC_LIVE = /^(https?:\/\/[^/]+)\/(?:live\/)?([^/]+)\/([^/]+)\/(\d+)(\.\w+)?$/i;
const VOD = /\/(movie|series)\//i;

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

function catchupOf(a, header, url) {
  let type = (a['catchup'] || a['catchup-type'] || header.catchup || '').toLowerCase();
  const days = parseFloat(a['catchup-days'] || a['tvg-rec'] || a['timeshift'] || header.catchupDays || '') || 0;
  const source = a['catchup-source'] || header.catchupSource || '';
  if (!type && !days) return null;
  if (type === 'disabled' || type === 'none' || type === 'off') return null;
  if (!type) type = source ? 'default' : XC_LIVE.test(url) ? 'xc' : 'shift';
  if (type === 'default' && !source && XC_LIVE.test(url)) type = 'xc';
  return { type, days: days || 3, source };
}

/**
 * @param {string} text playlist contents
 * @returns {{ header: {tvgUrls: string[]}, channels: object[], vodCount: number }}
 */
export function parseM3U(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const header = { tvgUrls: [], catchup: '', catchupDays: '', catchupSource: '' };
  const channels = [];
  const seen = new Map();
  let pending = null, vodCount = 0;
  const ids = new Set();
  // Options may come before their #EXTINF as well as after it.
  let early = null;
  const target = () => pending || (early ||= { ua: '', ref: '' });
  const dec = v => { try { return decodeURIComponent(v); } catch { return v; } };
  const header1 = (o, k, v) => { if (/^user-agent$/i.test(k)) o.ua = dec(v); else if (/^referr?er$/i.test(k)) o.ref = dec(v); };

  for (let raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) {
      const a = attrs(line.slice(7));
      for (const k of ['url-tvg', 'x-tvg-url', 'tvg-url']) if (a[k]) header.tvgUrls.push(...a[k].split(',').map(s => s.trim()).filter(Boolean));
      header.catchup = a['catchup'] || a['catchup-type'] || '';
      header.catchupDays = a['catchup-days'] || '';
      header.catchupSource = a['catchup-source'] || '';
      continue;
    }
    if (line.startsWith('#EXTINF')) {
      const [a, name] = splitExtinf(line);
      pending = { a: attrs(a), name, group: '', ua: '', ref: '', ...early };
      early = null;
      continue;
    }
    if (line.startsWith('#EXTGRP:')) { if (pending) pending.group = line.slice(8).trim(); continue; }
    if (line.startsWith('#EXTVLCOPT:')) {
      const opt = line.slice(11), o = target();
      const [k, ...v] = opt.split('=');
      if (/http-user-agent/i.test(k)) o.ua = v.join('=').trim();
      if (/http-referr?er/i.test(k)) o.ref = v.join('=').trim();
      continue;
    }
    if (line.startsWith('#KODIPROP:')) {
      const m = line.match(/stream_headers=(.*)$/i);
      if (m) for (const part of m[1].split('&')) { const [k, ...v] = part.split('='); header1(target(), k, v.join('=')); }
      continue;
    }
    if (line.startsWith('#')) continue;

    // A URL line closes the entry.
    const p = pending || { a: {}, name: '', group: '', ua: '', ref: '', ...early };
    pending = early = null;
    // Kodi style: http://…/stream|User-Agent=…&Referer=…
    const bar = line.indexOf('|'), url = bar > 0 ? line.slice(0, bar).trim() : line;
    if (bar > 0) for (const part of line.slice(bar + 1).split('&')) { const [k, ...v] = part.split('='); header1(p, k.trim(), v.join('=')); }
    if (VOD.test(url)) { vodCount++; continue; }
    const a = p.a;
    const name = p.name || a['tvg-name'] || url.split('/').pop();
    const group = a['group-title'] || p.group || 'Ostatné';
    const key = (a['tvg-id'] || '') + '|' + name + '|' + group;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    // With tens of thousands of channels two different ones can get the same short id.
    let id = 'p' + hash(key + (n > 1 ? '#' + n : ''));
    while (ids.has(id)) id += 'x';
    ids.add(id);
    channels.push({
      id,
      name,
      group,
      url,
      tvgId: a['tvg-id'] || '',
      tvgName: a['tvg-name'] || '',
      logoUrl: a['tvg-logo'] || a['logo'] || '',
      chno: parseInt(a['tvg-chno'] || a['channel-number'] || a['tvg-number'] || '', 10) || 0,
      shift: parseFloat(a['tvg-shift'] || '') || 0,
      catchup: catchupOf(a, header, url),
      ua: p.ua || a['user-agent'] || '',
      ref: p.ref || a['referer'] || a['referrer'] || '',
    });
  }
  return { header, channels, vodCount };
}

/** The provider's address however it was typed: without http://, with a slash, or a whole get.php / player_api link. */
export function xtreamServer(s) {
  s = String(s || '').trim();
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s.replace(/^\/+/, '');
  return s.replace(/[?#].*$/, '').replace(/\/(get|player_api|panel_api|xmltv|index)\.php$/i, '').replace(/\/(c|live)?\/*$/i, '').replace(/\/+$/, '');
}
/** A get.php link → { base, user, pass }, or null when the playlist is not from an Xtream Codes server. */
export function xtreamLogin(url) {
  try {
    const u = new URL(url), user = u.searchParams.get('username'), pass = u.searchParams.get('password');
    return /\/get\.php$/i.test(u.pathname) && user && pass ? { base: u.origin + u.pathname.replace(/\/get\.php$/i, ''), user, pass } : null;
  } catch { return null; }
}
/** Channels from the provider's own API (get_live_streams), in the same shape and with the same ids as from its M3U. */
export function xtreamChannels({ base, user, pass }, streams, categories) {
  const cat = new Map((categories || []).map(c => [String(c.category_id), c.category_name]));
  const q = s => String(s ?? '').replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
  const p = `${encodeURIComponent(user)}/${encodeURIComponent(pass)}`;
  const lines = (streams || []).filter(s => s && s.stream_id).map(s => `#EXTINF:-1 tvg-id="${q(s.epg_channel_id)}" tvg-name="${q(s.name)}" tvg-logo="${q(s.stream_icon)}" group-title="${q(cat.get(String(s.category_id)))}",${q(s.name)}\n${base}/live/${p}/${s.stream_id}.ts`);
  return parseM3U('#EXTM3U\n' + lines.join('\n'));
}
/** Marks the channels whose archive the provider keeps (its M3U does not say so). */
export function xtreamArchive(channels, streams, tz) {
  const days = new Map((streams || []).filter(s => s && +s.tv_archive).map(s => [String(s.stream_id), +s.tv_archive_duration || 1]));
  let n = 0;
  for (const c of channels) {
    const m = !c.catchup && XC_LIVE.exec(c.url), d = m && days.get(m[4]);
    if (d) { c.catchup = { type: 'xc', days: d, source: '' }; n++; }
    if (tz && c.catchup && c.catchup.type === 'xc') c.catchup.tz = tz;
  }
  return n;
}

/** Xtream Codes credentials → the provider's standard M3U and XMLTV links. */
export function xtreamUrls(server, user, pass) {
  const base = xtreamServer(server);
  const q = `username=${encodeURIComponent(user.trim())}&password=${encodeURIComponent(pass.trim())}`;
  return { m3u: `${base}/get.php?${q}&type=m3u_plus&output=ts`, epg: `${base}/xmltv.php?${q}` };
}
