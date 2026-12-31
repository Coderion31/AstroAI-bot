'use strict';

// Запасной источник музыки — SoundCloud (когда web.ligaudio.ru блокирует IP Vercel
// страницей JS-проверки HTTP 498). Ищем трек через публичный web-API SoundCloud,
// получаем HLS-поток (AAC mp4), скачиваем init + сегменты и склеиваем в m4a.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_AUDIO_BYTES = 49 * 1024 * 1024;
const FALLBACK_CLIENT_ID = 'wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t';
const ACCEPT_SCORE = 0.999;

let cachedClientId = '';
let clientIdFetchedAt = 0;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function decodeHtml(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0*39;|&#x0*27;/gi, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

async function fetchText(url, fetcher, timeoutMs = 20000, headers = {}) {
  const r = await fetcher(url, {
    headers: Object.assign({ 'User-Agent': UA, Accept: '*/*', 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' }, headers),
    signal: AbortSignal.timeout(timeoutMs)
  });
  return r;
}

async function getClientId(fetcher = fetch, { force = false } = {}) {
  // Обычно берём известный веб-клиент; скрейпим JS-бандлы только если он перестал работать.
  if (!force) {
    if (!cachedClientId) cachedClientId = FALLBACK_CLIENT_ID;
    return cachedClientId;
  }
  try {
    const r = await fetchText('https://soundcloud.com/search?q=test', fetcher, 20000, { Accept: 'text/html' });
    if (r.ok) {
      const html = await r.text();
      const scripts = [...html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map(m => m[1]);
      const results = await Promise.all(scripts.slice(0, 14).map(async (u) => {
        try {
          const jr = await fetchText(u, fetcher, 15000, { Accept: 'application/javascript' });
          if (!jr.ok) { await jr.body?.cancel?.().catch(() => {}); return ''; }
          const js = await jr.text();
          const m = js.match(/client_id\s*[:=]\s*["']([a-zA-Z0-9]{32})["']/);
          return m ? m[1] : '';
        } catch { return ''; }
      }));
      const found = results.find(Boolean);
      if (found) { cachedClientId = found; clientIdFetchedAt = Date.now(); return found; }
    } else await r.body?.cancel?.().catch(() => {});
  } catch { /* остаётся запасной */ }
  if (!cachedClientId) cachedClientId = FALLBACK_CLIENT_ID;
  clientIdFetchedAt = Date.now();
  return cachedClientId;
}

function toSeconds(duration) {
  const ms = Number(duration);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.round(ms / 1000);
}

function formatDuration(seconds) {
  if (!seconds) return '';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m + ':' + String(s).padStart(2, '0');
}

function rankTracks(tracks, queryTokens, mappedTokens, scoreResult) {
  const out = [];
  for (const t of tracks || []) {
    if (!t || t.streamable === false) continue;
    const durSec = toSeconds(t.duration);
    if (!durSec || durSec < 20 || durSec > 15 * 60) continue;
    const artist = (t.publisher_metadata && t.publisher_metadata.artist) || (t.user && (t.user.full_name || t.user.username)) || '';
    const title = String(t.title || '');
    if (!title) continue;
    const score = scoreResult(queryTokens, mappedTokens, title, artist);
    out.push({ track: t, score, artist, title, durSec });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function hasLegacyHls(track) {
  const trs = (track && track.media && track.media.transcodings) || [];
  return trs.some(x => x && x.format && x.format.protocol === 'hls' && String(x.format.mime_type || '').includes('mp4'));
}

function pickBestTrack(tracks, queryTokens, mappedTokens, scoreResult) {
  const ranked = rankTracks(tracks, queryTokens, mappedTokens, scoreResult);
  const best = ranked.find(c => c.score >= ACCEPT_SCORE);
  return best ? { track: best.track, score: best.score, artist: best.artist, title: best.title } : null;
}

async function getTrackDetails(trackId, clientId, fetcher) {
  try {
    const r = await fetchText('https://api-v2.soundcloud.com/tracks/' + encodeURIComponent(trackId) + '?client_id=' + encodeURIComponent(clientId), fetcher, 20000, { Accept: 'application/json' });
    if (r.status === 401 || r.status === 403) return { needNewClient: true };
    if (!r.ok) { await r.body?.cancel?.().catch(() => {}); return null; }
    return await r.json();
  } catch { return null; }
}

async function resolveHls(track, clientId, fetcher) {
  const tj = track.details;
  const authz = tj.track_authorization || '';
  const transcodings = (tj.media && Array.isArray(tj.media.transcodings)) ? tj.media.transcodings : [];
  const ordered = transcodings.slice().sort((a, b) => {
    const scorePreset = p => { const v = String((p) || ''); if (v.includes('256')) return 0; if (v.includes('160')) return 1; if (v.includes('128')) return 2; return 3; };
    const pa = String((a.format && a.format.mime_type) || '');
    const pb = String((b.format && b.format.mime_type) || '');
    const hlsA = (a.format && a.format.protocol) === 'hls' ? 0 : 1;
    const hlsB = (b.format && b.format.protocol) === 'hls' ? 0 : 1;
    if (hlsA !== hlsB) return hlsA - hlsB;
    if (hlsA === 0 && hlsB === 0) {
      const mp4A = pa.includes('mp4') ? 0 : 1;
      const mp4B = pb.includes('mp4') ? 0 : 1;
      if (mp4A !== mp4B) return mp4A - mp4B;
      return scorePreset(a.preset) - scorePreset(b.preset);
    }
    return 0;
  });
  const pick = ordered.find(x => x && x.format && x.format.protocol === 'hls' && String(x.format.mime_type || '').includes('mp4'));
  if (!pick) return null;
  const sep = pick.url.includes('?') ? '&' : '?';
  const streamRes = await fetchText(pick.url + sep + 'client_id=' + encodeURIComponent(clientId) + '&track_authorization=' + encodeURIComponent(authz), fetcher, 20000, { Accept: 'application/json' });
  if (!streamRes.ok) { await streamRes.body?.cancel?.().catch(() => {}); return null; }
  const streamJson = await streamRes.json().catch(() => null);
  const m3u8 = streamJson && streamJson.url ? String(streamJson.url) : '';
  if (!m3u8) return null;
  const plRes = await fetchText(m3u8, fetcher, 25000, { Accept: 'application/vnd.apple.mpegurl,*/*' });
  if (!plRes.ok) { await plRes.body?.cancel?.().catch(() => {}); return null; }
  const playlist = await plRes.text();
  let initUrl = '';
  const segUrls = [];
  for (const line of playlist.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    if (s.startsWith('#EXT-X-MAP')) {
      const m = s.match(/URI="([^"]+)"/);
      if (m) initUrl = m[1];
    } else if (!s.startsWith('#')) segUrls.push(s);
  }
  if (!segUrls.length) return null;
  return { initUrl, segUrls };
}

async function downloadAll(urls, fetcher, limit = 6, timeoutMs = 30000) {
  const out = new Array(urls.length);
  let next = 0;
  let failed = null;
  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= urls.length) return;
      if (failed) return;
      try {
        const r = await fetchText(urls[idx], fetcher, timeoutMs);
        if (!r.ok) { await r.body?.cancel?.().catch(() => {}); throw new Error('HTTP ' + r.status); }
        out[idx] = Buffer.from(await r.arrayBuffer());
      } catch (e) { failed = e; return; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, urls.length) }, worker));
  if (failed) throw failed;
  return out;
}

async function downloadTrackAudio(trackDetails, clientId, fetcher) {
  const hls = await resolveHls({ details: trackDetails }, clientId, fetcher);
  if (!hls) return null;
  const urls = [hls.initUrl, ...hls.segUrls].filter(Boolean);
  const parts = await downloadAll(urls, fetcher, 10, 30000);
  const buffer = Buffer.concat(parts);
  if (buffer.length < 5000 || buffer.length > MAX_AUDIO_BYTES) return null;
  return buffer;
}

async function findSoundCloudTrack(query, { words, scoreResult, stopWords, fetcher = fetch, trace }) {
  const mark = (step, extra) => { if (trace) trace.push(step + (extra !== undefined ? ':' + JSON.stringify(extra) : '')); };
  const rawWords = words(query, false);
  let ws = rawWords.filter(w => !(stopWords && stopWords.has(w)));
  if (!ws.length) ws = rawWords;
  if (!ws.length) return null;
  const plainTokens = ws.slice(0, 12);
  const lookalikes = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };
  const mappedTokens = plainTokens.map(w => w.replace(/[abcehkmoptxy]/g, ch => lookalikes[ch]));
  const queries = [String(query || '').trim()];
  const baseQuery = String(query || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (baseQuery && !queries.some(q => q.toLowerCase() === baseQuery.toLowerCase())) queries.push(baseQuery);
  let clientId = await getClientId(fetcher);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mark('search-start', { attempt, clientId: clientId.slice(0, 6) });
      let needNewClient = false;
      const allTracks = [];
      const seenTrackIds = new Set();
      for (const q of queries) {
        const r = await fetchText('https://api-v2.soundcloud.com/search/tracks?q=' + encodeURIComponent(q) + '&client_id=' + encodeURIComponent(clientId) + '&limit=50', fetcher, 20000, { Accept: 'application/json' });
        if (r.status === 401 || r.status === 403) { await r.body?.cancel?.().catch(() => {}); mark('search-unauth', r.status); clientId = await getClientId(fetcher, { force: true }); needNewClient = true; break; }
        if (!r.ok) { mark('search-bad-status', r.status); await r.body?.cancel?.().catch(() => {}); continue; }
        const j = await r.json();
        const tracks = j && Array.isArray(j.collection) ? j.collection : [];
        mark('search-ok', { q, n: tracks.length });
        for (const t of tracks) {
          if (!t || seenTrackIds.has(t.id)) continue;
          seenTrackIds.add(t.id);
          allTracks.push(t);
        }
      }
      if (needNewClient) continue;
      const ranked = rankTracks(allTracks, plainTokens, mappedTokens, scoreResult);
      const best = ranked.find(c => c.score >= ACCEPT_SCORE);
      mark('pick', best ? best.score : null);
      if (!best) return null;

      // Официальные загрузки с 2026 года часто только в зашифрованном HLS (cbc/ctr-encrypted-hls),
      // который наш плеер скачать не может. Поэтому сначала собираем кандидатов с обычным hls:
      // приоритет — тот же трек той же длительности (копия/реаплоад), затем остальные подходящие.
      const ordered = [];
      if (hasLegacyHls(best.track)) ordered.push({ cand: best, metaFrom: best });
      const legacy = ranked.filter(c => hasLegacyHls(c.track));
      const close = legacy.find(c => c !== best && Math.abs(c.durSec - best.durSec) <= 3 && c.score >= 0.5);
      if (close) ordered.push({ cand: close, metaFrom: best });
      for (const c of legacy) {
        if (c.score >= ACCEPT_SCORE && !ordered.some(o => o.cand === c)) ordered.push({ cand: c, metaFrom: c });
      }
      mark('hls-candidates', ordered.length);
      if (!ordered.length) return null;

      for (const entry of ordered.slice(0, 5)) {
        const cand = entry.cand;
        const details = await getTrackDetails(cand.track.id, clientId, fetcher);
        if (!details) { mark('details-null', cand.track.id); continue; }
        if (details.needNewClient) { mark('details-unauth'); clientId = await getClientId(fetcher, { force: true }); continue; }
        mark('details-ok', cand.track.id);
        const buffer = await downloadTrackAudio(details, clientId, fetcher);
        mark('download', buffer ? buffer.length : null);
        if (!buffer) continue;
        const durSec = toSeconds(details.duration || cand.track.duration || cand.durSec);
        const useMeta = entry.metaFrom === cand;
        return {
          buffer,
          mime: 'audio/mp4',
          ext: '.m4a',
          meta: {
            title: useMeta ? (details.title || cand.title) : entry.metaFrom.title,
            artist: useMeta
              ? ((details.publisher_metadata && details.publisher_metadata.artist) || cand.artist || (details.user && details.user.username) || '')
              : entry.metaFrom.artist,
            duration: formatDuration(durSec)
          }
        };
      }
      return null;
    } catch (e) {
      mark('error', String(e && e.message || e));
      return null;
    }
  }
  return null;
}

module.exports = { findSoundCloudTrack, getClientId, pickBestTrack, toSeconds, formatDuration };
