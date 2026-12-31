'use strict';

// Поиск музыки на пяти сайтах: rus.hitmos.fm, zaycev.net, promodj.me,
// ru.monfons.com, mp3xa.me. Каждый адаптер возвращает список треков
// {title, artist, duration, url|id}; общий поиск выбирает лучший по совпадению
// слов запроса, скачивает mp3 и возвращает буфер для отправки в Telegram.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_AUDIO_BYTES = 49 * 1024 * 1024;
const ACCEPT_SCORE = 0.75;
const LOOKALIKES = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };

function decodeHtml(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(value) {
  return decodeHtml(String(value || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

function formatDuration(seconds) {
  const s = Math.round(Number(seconds));
  if (!Number.isFinite(s) || s <= 0) return '';
  const m = Math.floor(s / 60);
  return m + ':' + String(s % 60).padStart(2, '0');
}

function durationToSeconds(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (/^\d+(?:[.,]\d+)?$/.test(s)) {
    const n = Number(s.replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }
  const m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?/);
  if (!m) return null;
  if (m[3] !== undefined) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number(m[1]) * 60 + Number(m[2]);
}

function looksLikeMp3(buf) {
  return Boolean(buf) && buf.length > 4 &&
    ((buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0));
}

function fetchHeaders(extra = {}) {
  return Object.assign({ 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' }, extra);
}

async function fetchText(url, { fetcher = fetch, timeoutMs = 20000, headers = {} } = {}) {
  const r = await fetcher(url, { headers: fetchHeaders(headers), signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) {
    await r.body?.cancel?.().catch(() => {});
    throw new Error('HTTP ' + r.status);
  }
  return await r.text();
}

// --- HITMOS (rus.hitmos.fm) ---
function extractBalancedArray(text, startIdx) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return '';
}

async function searchHitmos(query, { fetcher = fetch } = {}) {
  const url = 'https://rus.hitmos.fm/search?q=' + encodeURIComponent(query);
  const raw = await fetchText(url, { fetcher, timeoutMs: 15000 });
  const text = raw.replace(/\\\\/g, '\\').replace(/\\"/g, '"');
  const srcIdx = text.indexOf('"source":{"type":"search"');
  const searchFrom = srcIdx > 0 ? srcIdx : 0;
  const listIdx = text.indexOf('"list":[', searchFrom);
  if (listIdx < 0) return [];
  const arrText = extractBalancedArray(text, listIdx + '"list":'.length);
  if (!arrText) return [];
  let list;
  try { list = JSON.parse(arrText); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list
    .filter(t => t && (t.title || t.artist) && (t.download || t.play))
    .map(t => ({
      title: String(t.title || '').trim(),
      artist: String(t.artist || '').trim(),
      duration: formatDuration(t.duration),
      url: String(t.download || t.play || '').trim()
    }))
    .filter(t => /^https?:\/\//.test(t.url));
}

// --- PROMODJ (promodj.me) ---
async function searchPromodj(query, { fetcher = fetch } = {}) {
  const url = 'https://promodj.me/search/?q=' + encodeURIComponent(query).replace(/%20/g, '+');
  const html = await fetchText(url, { fetcher, timeoutMs: 15000 });
  const m = html.match(/data-page="([^"]+)"/);
  if (!m) return [];
  let page;
  try { page = JSON.parse(decodeHtml(m[1])); } catch { return []; }
  const tracks = (page && page.props && Array.isArray(page.props.result_tracks)) ? page.props.result_tracks : [];
  return tracks
    .filter(t => t && t.name && t.play && (!t.audio_status || t.audio_status.available !== false))
    .map(t => ({
      title: String(t.name || '').trim(),
      artist: String(t.performers || '').trim(),
      duration: formatDuration(t.duration),
      url: String(t.play || '').trim()
    }))
    .filter(t => /^https?:\/\//.test(t.url));
}

// --- MONFONS (ru.monfons.com) ---
async function searchMonfons(query, { fetcher = fetch } = {}) {
  const url = 'https://ru.monfons.com/search/' + encodeURIComponent(query);
  const html = await fetchText(url, { fetcher, timeoutMs: 15000 });
  const results = [];
  const re = /data-musmeta=(['"])([\s\S]*?)\1/g;
  let m;
  while ((m = re.exec(html))) {
    let j;
    try { j = JSON.parse(decodeHtml(m[2])); } catch { continue; }
    if (!j || !j.url) continue;
    let href = String(j.url).trim();
    if (href.startsWith('//')) href = 'https:' + href;
    else if (href.startsWith('/')) href = 'https://ru.monfons.com' + href;
    if (!/^https?:\/\//.test(href)) continue;
    results.push({
      title: String(j.title || '').trim(),
      artist: String(j.artist || '').trim(),
      duration: formatDuration(j.duration || j.time || 0),
      url: href
    });
  }
  return results;
}

// --- MP3XA (mp3xa.me) ---
async function searchMp3xa(query, { fetcher = fetch } = {}) {
  const url = 'https://mp3xa.me/search/?story=' + encodeURIComponent(query);
  let html;
  try {
    html = await fetchText(url, { fetcher, timeoutMs: 15000 });
  } catch (e) {
    // С IP Vercel сайт отвечает 403 — берём ту же выдачу через Google Translate-прокси.
    // Ссылки data-url там ведут на cdnproxy3.mp3xa.me и с Vercel скачиваются.
    const proxyUrl = 'https://mp3xa-me.translate.goog/search/?story=' +
      encodeURIComponent(query).replace(/%20/g, '+') +
      '&_x_tr_sl=auto&_x_tr_tl=ru&_x_tr_hl=ru';
    html = await fetchText(proxyUrl, { fetcher, timeoutMs: 25000 });
  }
  const blocks = html.split(/<div class="plyr-item"/).slice(1);
  const results = [];
  for (const block of blocks) {
    const urlMatch = block.match(/data-url="([^"]+)"/);
    if (!urlMatch) continue;
    const titleMatch = block.match(/<div class="song_name">\s*<a[^>]*>([\s\S]*?)<\/a>/);
    const artistMatch = block.match(/<div class="name">\s*<a[^>]*>([\s\S]*?)<\/a>/);
    const durMatch = block.match(/<span class="duration">([^<]+)<\/span>/);
    const href = decodeHtml(urlMatch[1]).trim();
    if (!/^https?:\/\//.test(href)) continue;
    results.push({
      title: titleMatch ? stripTags(titleMatch[1]) : '',
      artist: artistMatch ? stripTags(artistMatch[1]) : '',
      duration: durMatch ? durMatch[1].trim() : '',
      url: href
    });
  }
  return results;
}

// --- ZAYCEV (zaycev.net) ---
async function searchZaycev(query, { fetcher = fetch } = {}) {
  const url = 'https://zaycev.net/search?query_search=' + encodeURIComponent(query) + '&type=track';
  const html = await fetchText(url, { fetcher, timeoutMs: 15000 });
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return [];
  let data;
  try { data = JSON.parse(m[1]); } catch { return []; }
  const info = data && data.props && data.props.initialReduxState && data.props.initialReduxState.playlist && data.props.initialReduxState.playlist.info;
  if (!info || typeof info !== 'object') return [];
  const results = [];
  for (const [id, item] of Object.entries(info)) {
    if (!item || !item.track || !id) continue;
    if (item.playbackEnabled === false || item.downloadEnabled === false) continue;
    results.push({
      id: String(id),
      title: String(item.track || '').trim(),
      artist: String(item.artistName || '').trim(),
      duration: String(item.duration || '').trim(),
      url: ''
    });
  }
  return results;
}

// --- ZVU4IT (zvu4it.org) ---
async function searchZvu4it(query, { fetcher = fetch } = {}) {
  const url = 'https://zvu4it.org/tracks/' + encodeURIComponent(query);
  const html = await fetchText(url, { fetcher, timeoutMs: 15000 });
  const blocks = html.split('<div class="f-table">').slice(1);
  const results = [];
  for (const block of blocks) {
    const linkMatch = block.match(/<a class="mp3" href="([^"]+)"/);
    if (!linkMatch) continue;
    let href = decodeHtml(linkMatch[1]).trim();
    if (href.startsWith('//')) href = 'https:' + href;
    else if (href.startsWith('/')) href = 'https://zvu4it.org' + href;
    if (!/^https?:\/\//.test(href)) continue;
    const artistMatch = block.match(/<div class="artist-name">\s*<a[^>]*>([\s\S]*?)<\/a>/);
    const titleMatch = block.match(/<div class="track-name">([\s\S]*?)<\/div>/);
    const durMatch = block.match(/<div class="time-text">([^<]+)<\/div>/);
    results.push({
      title: titleMatch ? stripTags(titleMatch[1]) : '',
      artist: artistMatch ? stripTags(artistMatch[1]) : '',
      duration: durMatch ? durMatch[1].trim() : '',
      url: href
    });
  }
  return results;
}

// --- MP3DEER (mp3deer.cc) ---
function mp3deerSlug(query) {
  return String(query || '').toLowerCase().trim()
    .replace(/[ё]/g, 'е')
    .replace(/[^0-9a-zа-я]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function fetchMp3deerHtml(slug, fetcher) {
  const path = '/mp3/' + encodeURIComponent(slug);
  try {
    return await fetchText('https://mp3deer.cc' + path, { fetcher, timeoutMs: 15000 });
  } catch (e) {
    // С IP Vercel mp3deer.cc отвечает 403 — берём страницу через Google Translate-прокси.
    const proxyUrl = 'https://mp3deer-cc.translate.goog' + path + '?_x_tr_sl=auto&_x_tr_tl=ru&_x_tr_hl=ru';
    return await fetchText(proxyUrl, { fetcher, timeoutMs: 25000 });
  }
}

async function mp3deerGetJson(pathQuery, fetcher) {
  const headers = fetchHeaders({ Accept: 'application/json, text/plain, */*', Referer: 'https://mp3deer.cc/' });
  try {
    const r = await fetcher('https://mp3deer.cc' + pathQuery, { headers, signal: AbortSignal.timeout(15000) });
    if (r.ok) {
      const j = await r.json().catch(() => null);
      if (j) return j;
    } else {
      await r.body?.cancel?.().catch(() => {});
    }
  } catch { /* пробуем прокси */ }
  const sep = pathQuery.includes('?') ? '&' : '?';
  const proxyUrl = 'https://mp3deer-cc.translate.goog' + pathQuery + sep + '_x_tr_sl=auto&_x_tr_tl=ru&_x_tr_hl=ru';
  const pr = await fetcher(proxyUrl, { headers: fetchHeaders({ Accept: '*/*' }), signal: AbortSignal.timeout(25000) });
  if (!pr.ok) {
    await pr.body?.cancel?.().catch(() => {});
    throw new Error('mp3deer proxy HTTP ' + pr.status);
  }
  const j = await pr.json().catch(() => null);
  if (!j) throw new Error('mp3deer: некорректный ответ');
  return j;
}

async function searchMp3deer(query, { fetcher = fetch } = {}) {
  const slug = mp3deerSlug(query);
  if (!slug) return [];
  const html = await fetchMp3deerHtml(slug, fetcher);
  const blocks = html.split(/<div class="row m-0 result-card">/).slice(1);
  const results = [];
  for (const block of blocks) {
    const idMatch = block.match(/data-id="([^"]+)"/);
    if (!idMatch) continue;
    const pTitle = block.match(/<p class="h5[^"]*"[^>]*>([\s\S]*?)<\/p>/);
    const dataTitle = block.match(/data-title="([^"]+)"/);
    let display = pTitle ? stripTags(pTitle[1]) : (dataTitle ? decodeHtml(dataTitle[1]) : '');
    display = display.replace(/\.mp3$/i, '').trim();
    if (!display) continue;
    const durMatch = block.match(/data-duration="([^"]+)"/) || block.match(/bi-clock"><\/i>\s*([^<]+)/);
    const duration = durMatch ? durMatch[1].trim() : '';
    let artist = '';
    let title = display;
    const sep = display.indexOf(' - ');
    if (sep > 0) {
      artist = display.slice(0, sep).trim();
      title = display.slice(sep + 3).trim();
    }
    results.push({
      id: String(idMatch[1]),
      title,
      artist,
      duration,
      url: ''
    });
  }
  return results;
}

async function resolveMp3deerDownloadUrl(id, { fetcher = fetch } = {}) {
  const cfg = await mp3deerGetJson('/api/dl_token.php?id=' + encodeURIComponent(id), fetcher);
  if (!cfg || !cfg.balancer || !cfg.vid || !cfg.token) throw new Error('mp3deer: нет данных для скачивания');
  let basePath = String(cfg.balancer);
  if (/^https?:\/\//i.test(basePath)) {
    try {
      const u = new URL(basePath);
      basePath = u.pathname + u.search;
    } catch { /* оставляем как есть */ }
  }
  if (!basePath.startsWith('/')) basePath = '/' + basePath;
  const firstParams = new URLSearchParams({
    mp3_id: String(cfg.vid),
    token: String(cfg.token),
    ts: String(cfg.ts),
    fr: String(cfg.fr || '')
  });
  let taskId = '';
  for (let i = 0; i < 12; i++) {
    const qs = taskId
      ? new URLSearchParams({ task_id: taskId, fr: String(cfg.fr || '') })
      : firstParams;
    const data = await mp3deerGetJson(basePath + '?' + qs.toString(), fetcher);
    if (data && data.task_id) taskId = String(data.task_id);
    if (data && data.error) throw new Error('mp3deer: ' + data.error);
    if (data && data.file) return String(data.file);
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error('mp3deer: файл не готов');
}

// --- YOUTUBE (поиск видео, аудио качаем через API mp3deer) ---
function collectVideoRenderers(root) {
  const out = [];
  const stack = [root];
  let guard = 0;
  while (stack.length && guard++ < 200000) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
      continue;
    }
    if (node.videoRenderer) out.push(node.videoRenderer);
    for (const key of Object.keys(node)) stack.push(node[key]);
  }
  return out;
}

function obfuscateMp3deerId(videoId) {
  const key = 'M7pRw3qK';
  let raw = '';
  for (let i = 0; i < videoId.length; i++) {
    raw += String.fromCharCode(videoId.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  }
  return Buffer.from(raw, 'latin1').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function searchYoutube(query, { fetcher = fetch } = {}) {
  const url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query);
  const html = await fetchText(url, { fetcher, timeoutMs: 30000, headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
  const m = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!m) return [];
  let data;
  try { data = JSON.parse(m[1]); } catch { return []; }
  const vids = collectVideoRenderers(data);
  const results = [];
  for (const v of vids) {
    const id = v && v.videoId;
    if (!id) continue;
    const title = v.title && v.title.runs ? v.title.runs.map(r => r.text || '').join('')
      : (v.title && v.title.simpleText) || '';
    if (!title) continue;
    const owner = v.ownerText && v.ownerText.runs ? v.ownerText.runs.map(r => r.text || '').join('')
      : (v.longBylineText && v.longBylineText.runs ? v.longBylineText.runs.map(r => r.text || '').join('') : '');
    const length = (v.lengthText && v.lengthText.simpleText) || '';
    results.push({
      id,
      title: title.trim(),
      artist: owner.replace(/\s*-\s*Topic\s*$/i, '').trim(),
      duration: length.trim(),
      url: ''
    });
  }
  return results;
}

async function resolveZaycevDownloadUrl(id, { fetcher = fetch } = {}) {
  const headers = fetchHeaders({
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    Origin: 'https://zaycev.net',
    Referer: 'https://zaycev.net/pages/'
  });
  const r = await fetcher('https://zaycev.net/api/external/track/filezmeta', {
    method: 'POST',
    headers,
    body: JSON.stringify({ trackIds: [Number(id)], subscription: false }),
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) {
    await r.body?.cancel?.().catch(() => {});
    throw new Error('filezmeta HTTP ' + r.status);
  }
  const j = await r.json().catch(() => null);
  const tracks = j && Array.isArray(j.tracks) ? j.tracks : [];
  const t = tracks.find(x => String(x && x.id) === String(id)) || tracks[0];
  if (!t || !t.download) throw new Error('нет ссылки на скачивание zaycev');
  const r2 = await fetcher('https://zaycev.net/api/external/track/download/' + encodeURIComponent(t.download), {
    headers: fetchHeaders({ Accept: '*/*', Referer: 'https://zaycev.net/' }),
    signal: AbortSignal.timeout(15000)
  });
  if (!r2.ok) {
    await r2.body?.cancel?.().catch(() => {});
    throw new Error('download resolve HTTP ' + r2.status);
  }
  const dlUrl = (await r2.text()).trim();
  if (!/^https?:\/\//.test(dlUrl)) throw new Error('zaycev вернул не ссылку');
  return dlUrl;
}

async function downloadBuffer(url, { fetcher = fetch, referer = '', timeoutMs = 90000 } = {}) {
  const headers = fetchHeaders({ Accept: '*/*' });
  if (referer) headers.Referer = referer;
  const r = await fetcher(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) {
    await r.body?.cancel?.().catch(() => {});
    throw new Error('HTTP ' + r.status);
  }
  const ctype = (r.headers.get('content-type') || '').toLowerCase();
  const clen = Number(r.headers.get('content-length') || 0);
  if (clen > MAX_AUDIO_BYTES) {
    await r.body?.cancel?.().catch(() => {});
    throw new Error('файл больше 50 МБ');
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_AUDIO_BYTES) throw new Error('файл больше 50 МБ');
  const audioType = ctype.includes('audio') || ctype.includes('octet-stream') || ctype.includes('binary');
  if (buf.length < 1000 || !(audioType || looksLikeMp3(buf))) {
    throw new Error('неожиданный тип файла: ' + (ctype || 'неизвестно'));
  }
  return buf;
}

const ADAPTERS = [
  {
    id: 'hitmos',
    search: searchHitmos,
    referer: 'https://rus.hitmos.fm/'
  },
  {
    id: 'mp3xa',
    search: searchMp3xa,
    referer: 'https://mp3xa.me/'
  },
  {
    id: 'monfons',
    search: searchMonfons,
    referer: 'https://ru.monfons.com/'
  },
  {
    id: 'promodj',
    search: searchPromodj,
    referer: 'https://promodj.me/'
  },
  {
    id: 'zaycev',
    search: searchZaycev,
    referer: 'https://zaycev.net/'
  },
  {
    id: 'zvu4it',
    search: searchZvu4it,
    referer: 'https://zvu4it.org/'
  },
  {
    id: 'mp3deer',
    search: searchMp3deer,
    referer: 'https://mp3deer.cc/'
  },
  {
    id: 'youtube',
    search: searchYoutube,
    referer: 'https://mp3deer.cc/'
  }
];

async function downloadCandidate(adapter, item, fetcher) {
  let url = item.url;
  if (adapter.id === 'zaycev') {
    url = await resolveZaycevDownloadUrl(item.id, { fetcher });
  } else if (adapter.id === 'mp3deer') {
    url = await resolveMp3deerDownloadUrl(item.id, { fetcher });
  } else if (adapter.id === 'youtube') {
    url = await resolveMp3deerDownloadUrl(obfuscateMp3deerId(item.id), { fetcher });
  }
  if (!url) throw new Error('нет ссылки на аудио');
  return await downloadBuffer(url, { fetcher, referer: adapter.referer, timeoutMs: 90000 });
}

function foldText(value) {
  return String(value || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/g, 'е');
}

function foldWords(value) {
  return foldText(value).replace(/[^0-9a-zа-я]+/g, ' ').trim().split(/\s+/).filter(Boolean);
}

async function findSiteTrack(query, { words, scoreResult, stopWords, fetcher = fetch, trace } = {}) {
  const mark = (step, extra) => { if (trace) trace.push(step + (extra !== undefined ? ':' + JSON.stringify(extra) : '')); };
  const rawWords = words(query, false);
  let ws = rawWords.filter(w => !(stopWords && stopWords.has(w)));
  if (!ws.length) ws = rawWords;
  if (!ws.length) return null;
  const plainTokens = ws.slice(0, 12);
  const mappedTokens = plainTokens.map(w => w.replace(/[abcehkmoptxy]/g, ch => LOOKALIKES[ch]));

  const searched = await Promise.all(ADAPTERS.map(async (adapter) => {
    try {
      const items = await adapter.search(query, { fetcher });
      mark(adapter.id, items.length);
      return items.map(item => Object.assign({}, item, { site: adapter.id }));
    } catch (e) {
      mark(adapter.id + ':error', String(e && e.message || e).slice(0, 120));
      return [];
    }
  }));

  const candidates = [];
  for (const list of searched) {
    for (const item of list) {
      const title = String(item.title || '');
      const artist = String(item.artist || '');
      if (!title && !artist) continue;
      const durSec = durationToSeconds(item.duration);
      if (durSec !== null && (durSec < 15 || durSec > 20 * 60)) continue;
      const score = scoreResult(plainTokens, mappedTokens, title, artist);
      // Не отправляем «почти похожий» трек: должны совпасть ВСЕ значимые слова запроса.
      if (score < 0.999) continue;
      // При равном совпадении выше ставим трек с меньшим числом лишних слов
      // (оригинал, а не ремикс/версия с кучей приписок).
      const artistScore = scoreResult(plainTokens, mappedTokens, artist, '');
      const textWords = foldWords(title + ' ' + artist);
      const meaningful = plainTokens.filter(q => q.length >= 2);
      const extraWords = textWords.filter(w => !meaningful.some(q => w === q || w.startsWith(q) || q.startsWith(w) && w.length >= 4)).length;
      candidates.push(Object.assign({}, item, { score, artistScore, extraWords }));
    }
  }
  candidates.sort((a, b) => (b.score - a.score) || (a.extraWords - b.extraWords) || (b.artistScore - a.artistScore));
  mark('candidates', candidates.length);

  for (const cand of candidates.slice(0, 8)) {
    const adapter = ADAPTERS.find(a => a.id === cand.site);
    if (!adapter) continue;
    try {
      mark('try', cand.site + ':' + cand.score);
      const buffer = await downloadCandidate(adapter, cand, fetcher);
      mark('downloaded', cand.site + ':' + buffer.length);
      return {
        buffer,
        mime: 'audio/mpeg',
        ext: '.mp3',
        source: cand.site,
        score: cand.score,
        meta: {
          title: cand.title,
          artist: cand.artist,
          duration: cand.duration || ''
        }
      };
    } catch (e) {
      mark('download-error', cand.site + ':' + String(e && e.message || e).slice(0, 120));
    }
  }
  return null;
}

module.exports = {
  findSiteTrack,
  searchHitmos,
  searchZaycev,
  searchPromodj,
  searchMonfons,
  searchMp3xa,
  searchZvu4it,
  searchMp3deer,
  searchYoutube,
  obfuscateMp3deerId,
  resolveZaycevDownloadUrl,
  resolveMp3deerDownloadUrl,
  downloadBuffer
};
