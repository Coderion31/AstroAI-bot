'use strict';

// /AstroAI Search — поиск открытой информации по всему интернету без API-ключей.
// Источники (запрашиваются параллельно, что ответило — то и используем):
//   • DuckDuckGo HTML / Lite (веб-выдача)
//   • Mojeek (своя веб-выдача)
//   • Bing (веб-выдача, запасной)
//   • DuckDuckGo Instant Answer API (краткий ответ/определение)
//   • Википедия (ru, затем en) — справка и ссылка на статью

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const MAX_RESULTS = 5;
const MAX_MESSAGE = 3800;

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// --- Фильтр 18+ (контент для взрослых) ---
const ADULT_EXACT = new Set([
  'sex', 'sexy', 'nude', 'nudes', 'анал', 'порно', 'секс', 'эротика', 'интим',
  'проститутка', 'проститутки', 'шлюха', 'шлюхи', 'эскорт', 'онлифанс', 'хентай', 'минет'
]);
const ADULT_STEMS = [
  'порн', 'секс', 'сексуал', 'эрот', 'интим', 'проститут', 'шлюх', 'хентай', 'эскорт', 'онлифанс',
  'porn', 'nsfw', 'erotic', 'onlyfans', 'fansly', 'camgirl', 'chaturbate', 'stripchat', 'bdsm',
  'hentai', 'rule34', 'milf', 'nude'
];

function tokenize(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').split(/[^0-9a-zа-я]+/).filter(Boolean);
}

function containsAdultToken(text) {
  const str = String(text || '').toLowerCase();
  if (/\b18\s*\+|\b18\s*(?:plus|плюс)\b|для взрослых/i.test(str)) return true;
  for (const tok of tokenize(str)) {
    if (ADULT_EXACT.has(tok)) return true;
    if (ADULT_STEMS.some(stem => tok.startsWith(stem))) return true;
  }
  return false;
}

function isAdultUrl(url) {
  try {
    const u = new URL(url);
    return containsAdultToken(u.hostname) || containsAdultToken(decodeURIComponent(u.pathname || ''));
  } catch { return false; }
}

function isAdultResult(r) {
  if (!r) return false;
  return isAdultUrl(r.url) || containsAdultToken(r.title + ' ' + (r.snippet || ''));
}

function isAdultQuery(query) {
  return containsAdultToken(query);
}

function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ''; } })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&raquo;/gi, '»')
    .replace(/&laquo;/gi, '«')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&amp;/gi, '&');
}

function stripHtml(s) {
  return decodeEntities(String(s)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(s, n) {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  if (text.length <= n) return text;
  if (n <= 1) return '';
  const cut = text.slice(0, n - 1);
  const at = cut.lastIndexOf(' ');
  return (at > n * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.-]+$/, '') + '…';
}

// Сокращения, после которых точка не завершает предложение («т. е.», «г. Москва», «и т. д.»).
const SENTENCE_ABBREVIATIONS = new Set([
  'т', 'е', 'г', 'гг', 'в', 'вв', 'н', 'э', 'др', 'пр', 'см', 'напр', 'им', 'ул', 'стр',
  'рис', 'гл', 'ст', 'тыс', 'млн', 'млрд', 'св', 'проф', 'акад', 'доц', 'англ', 'рус',
  'лат', 'нем', 'фр', 'к', 'п', 'пп', 'ч', 'мин', 'сек', 'руб', 'коп', 'обл', 'р', 'о', 'у'
]);

function isSentenceEndAt(text, end) {
  const before = text.slice(0, end);
  if (!/[.!?…]["»”')\]]*$/.test(before)) return false;
  if (!/[.!?…]$/.test(before)) return true;
  if (!before.endsWith('.')) return true;
  const word = before.slice(0, -1).match(/([A-Za-zА-Яа-яЁё0-9]+)$/);
  if (!word) return false;
  const lower = word[1].toLowerCase();
  if (lower.length <= 1) return false;
  return !SENTENCE_ABBREVIATIONS.has(lower);
}

// Обрезка для показа человеку: текст заканчивается на целом предложении, а не на середине
// слова с многоточием. Если законченного предложения в лимите нет — берём первое целиком
// (если оно не раздуто), иначе аккуратно режем по границе слова и ставим точку.
function clipSentences(s, n) {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length <= n) return text;
  const limit = Math.max(1, n);
  const re = /[.!?…]+["»”')\]]*(?=\s|$)/g;
  let end = 0;
  let m;
  while ((m = re.exec(text))) {
    const pos = m.index + m[0].length;
    if (pos > limit) break;
    if (isSentenceEndAt(text, pos)) end = pos;
  }
  if (end > 0) return text.slice(0, end).trim();
  re.lastIndex = 0;
  while ((m = re.exec(text))) {
    const pos = m.index + m[0].length;
    if (!isSentenceEndAt(text, pos)) continue;
    if (pos <= limit * 1.6) return text.slice(0, pos).trim();
    break;
  }
  const cut = text.slice(0, limit);
  const at = cut.lastIndexOf(' ');
  const base = (at > limit * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:—–-]+$/, '').replace(/[.!?…]+$/, '');
  return base ? base + '.' : '';
}

// Короткая подпись без многоточия: по границе слова.
function clipWords(s, n) {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  if (text.length <= n || n <= 1) return n <= 1 && text.length > n ? '' : text;
  const cut = text.slice(0, n);
  const at = cut.lastIndexOf(' ');
  return (at > n * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.!?…—–-]+$/, '');
}

async function fetchWithTimeout(fetcher, url, options = {}, timeoutMs = 8000) {
  return fetcher(url, {
    redirect: 'follow',
    ...options,
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
}

// --- Разбор ссылок-редиректов поисковиков ---
function unwrapRedirectUrl(rawHref) {
  let u = decodeEntities(String(rawHref || '').trim());
  if (!u) return '';
  if (u.startsWith('//')) u = 'https:' + u;
  try {
    const url = new URL(u);
    // DuckDuckGo: //duckduckgo.com/l/?uddg=<encoded>
    if (/(^|\.)duckduckgo\.com$/i.test(url.hostname) && url.pathname.startsWith('/l/')) {
      const uddg = url.searchParams.get('uddg');
      if (uddg) return decodeURIComponent(uddg);
    }
    // Bing: https://www.bing.com/ck/a?...&u=a1<base64url>
    if (/(^|\.)bing\.com$/i.test(url.hostname) && url.pathname.startsWith('/ck/a')) {
      const raw = url.searchParams.get('u') || '';
      if (raw.startsWith('a1')) {
        const b64 = raw.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        try {
          const decoded = Buffer.from(b64 + '='.repeat((4 - b64.length % 4) % 4), 'base64').toString('utf8');
          if (/^https?:\/\//i.test(decoded)) return decoded;
        } catch { /* оставим как есть */ }
      }
    }
  } catch { /* не URL */ }
  return u;
}

function isGoodUrl(u) {
  return /^https?:\/\//i.test(String(u || ''));
}

function makeResult(url, title, snippet, source) {
  const cleanUrl = unwrapRedirectUrl(url);
  const cleanTitle = clip(stripHtml(title), 110);
  const cleanSnippet = clip(stripHtml(snippet), 200);
  if (!isGoodUrl(cleanUrl) || !cleanTitle) return null;
  return { url: cleanUrl, title: cleanTitle, snippet: cleanSnippet, source };
}

// --- Универсальные извлекатели из HTML ---
function extractBlocks(html, tagNames, marker) {
  const out = [];
  const re = new RegExp('<(' + tagNames + ')\\b([^>]*)>([\\s\\S]*?)<\\/\\1>', 'gi');
  let m;
  while ((m = re.exec(html))) {
    if (m[2].includes(marker)) out.push({ attrs: m[2], inner: m[3] });
  }
  return out;
}

function attrValue(attrs, name) {
  const m = String(attrs || '').match(new RegExp(name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}

function parseDdgHtml(html) {
  const links = extractBlocks(html, 'a', 'result__a');
  const snippets = extractBlocks(html, 'a', 'result__snippet');
  const divSnippets = extractBlocks(html, 'div', 'result__snippet');
  const snips = snippets.length ? snippets : divSnippets;
  const out = [];
  for (let i = 0; i < links.length; i++) {
    const href = attrValue(links[i].attrs, 'href');
    const snip = snips[i] ? snips[i].inner : '';
    const r = makeResult(href, links[i].inner, snip, 'DuckDuckGo');
    if (r) out.push(r);
  }
  return out;
}

function parseDdgLite(html) {
  const links = extractBlocks(html, 'a', 'result-link');
  const snippets = extractBlocks(html, 'td', 'result-snippet');
  const out = [];
  for (let i = 0; i < links.length; i++) {
    const href = attrValue(links[i].attrs, 'href');
    const snip = snippets[i] ? snippets[i].inner : '';
    const r = makeResult(href, links[i].inner, snip, 'DuckDuckGo');
    if (r) out.push(r);
  }
  return out;
}

function parseMojeekHtml(html) {
  const links = extractBlocks(html, 'a', 'class="ob"').concat(extractBlocks(html, 'a', "class='ob'"));
  if (!links.length) {
    // Иногда class идёт первым: class="ob " или class="ob"
    const all = extractBlocks(html, 'a', 'ob');
    for (const a of all) if (!links.some(l => l.inner === a.inner && l.attrs === a.attrs)) links.push(a);
  }
  const snippets = extractBlocks(html, 'p', 'class="s"').concat(extractBlocks(html, 'p', "class='s'"));
  const out = [];
  for (let i = 0; i < links.length; i++) {
    const href = attrValue(links[i].attrs, 'href');
    const snip = snippets[i] ? snippets[i].inner : '';
    const r = makeResult(href, links[i].inner, snip, 'Mojeek');
    if (r) out.push(r);
  }
  return out;
}

function parseBingHtml(html) {
  const blocks = html.match(/<li class="b_algo[\s\S]*?<\/li>/gi) || [];
  const out = [];
  for (const b of blocks) {
    const m = b.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!m) continue;
    const p = b.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const r = makeResult(m[1], m[2], p ? p[1] : '', 'Bing');
    if (r) out.push(r);
  }
  return out;
}

// --- Поисковые провайдеры ---
async function fetchDdg(query, fetcher) {
  const enc = encodeURIComponent(query);
  // HTML-версия (GET); kp=1 — строгий SafeSearch
  try {
    const r = await fetchWithTimeout(fetcher, 'https://html.duckduckgo.com/html/?q=' + enc + '&kl=ru-ru&kp=1', { headers: { Accept: 'text/html' } });
    if (r.ok) {
      const res = parseDdgHtml(await r.text());
      if (res.length) return res;
    } else await r.body?.cancel?.().catch(() => {});
  } catch { /* пробуем Lite */ }
  try {
    const r = await fetchWithTimeout(fetcher, 'https://lite.duckduckgo.com/lite/?q=' + enc + '&kl=ru-ru&kp=1', { headers: { Accept: 'text/html' } });
    if (r.ok) {
      const res = parseDdgLite(await r.text());
      if (res.length) return res;
    } else await r.body?.cancel?.().catch(() => {});
  } catch { /* нет выдачи */ }
  return [];
}

async function fetchMojeek(query, fetcher) {
  try {
    const r = await fetchWithTimeout(fetcher, 'https://www.mojeek.com/search?q=' + encodeURIComponent(query), { headers: { Accept: 'text/html' } });
    if (!r.ok) { await r.body?.cancel?.().catch(() => {}); return []; }
    const html = await r.text();
    if (/class=["']?captcha/i.test(html)) return [];
    return parseMojeekHtml(html);
  } catch { return []; }
}

async function fetchBing(query, fetcher) {
  try {
    const r = await fetchWithTimeout(fetcher, 'https://www.bing.com/search?q=' + encodeURIComponent(query) + '&mkt=ru-RU&setlang=ru&cc=ru&adlt=strict', { headers: { Accept: 'text/html' } });
    if (!r.ok) { await r.body?.cancel?.().catch(() => {}); return []; }
    const html = await r.text();
    if (!/<li class="b_algo/i.test(html)) return [];
    return parseBingHtml(html);
  } catch { return []; }
}

async function fetchDdgInstant(query, fetcher) {
  try {
    const r = await fetchWithTimeout(
      fetcher,
      'https://api.duckduckgo.com/?q=' + encodeURIComponent(query) + '&format=json&no_html=1&skip_disambig=1&kl=ru-ru',
      { headers: { Accept: 'application/json' } }
    );
    if (!r.ok && r.status !== 202) { await r.body?.cancel?.().catch(() => {}); return null; }
    const j = await r.json().catch(() => null);
    if (!j) return null;
    const abstract = String(j.AbstractText || j.Answer || j.Definition || '').trim();
    const heading = String(j.Heading || '').trim();
    const url = String(j.AbstractURL || j.DefinitionURL || '').trim();
    const related = [];
    const topics = Array.isArray(j.RelatedTopics) ? j.RelatedTopics : [];
    for (const t of topics) {
      if (t && typeof t === 'object' && t.Text && t.FirstURL) {
        related.push({ text: clip(t.Text, 160), url: t.FirstURL });
        if (related.length >= 3) break;
      }
    }
    if (!abstract && !heading) return null;
    return { heading, abstract, url, related };
  } catch { return null; }
}

async function searchWikipediaInLang(query, fetcher, lang) {
  try {
    const base = 'https://' + lang + '.wikipedia.org/w/api.php';
    const sr = await fetchWithTimeout(fetcher,
      base + '?action=query&list=search&srsearch=' + encodeURIComponent(query) + '&srlimit=3&format=json&utf8=1',
      { headers: { 'User-Agent': 'AstroAIBot/1.0 (Telegram; https://github.com/Coderion31/AstroAI-bot)', Accept: 'application/json' } });
    if (!sr.ok) { await sr.body?.cancel?.().catch(() => {}); return null; }
    const sj = await sr.json().catch(() => null);
    const hits = sj && sj.query && sj.query.search ? sj.query.search : [];
    if (!hits.length) return null;
    const title = hits[0].title;
    const er = await fetchWithTimeout(fetcher,
      base + '?action=query&prop=extracts&explaintext=1&exintro=1&exlimit=1&titles=' + encodeURIComponent(title) + '&format=json&utf8=1',
      { headers: { 'User-Agent': 'AstroAIBot/1.0 (Telegram; https://github.com/Coderion31/AstroAI-bot)', Accept: 'application/json' } });
    let extract = '';
    if (er.ok) {
      const ej = await er.json().catch(() => null);
      const pages = ej && ej.query && ej.query.pages ? ej.query.pages : {};
      for (const k in pages) { if (pages[k] && pages[k].extract) { extract = pages[k].extract; break; } }
    } else await er.body?.cancel?.().catch(() => {});
    return {
      lang,
      title,
      link: 'https://' + lang + '.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_')),
      extract: clipSentences(extract, 600)
    };
  } catch { return null; }
}

function mergeResults(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const r of list || []) {
      if (!r) continue;
      let key;
      try {
        const u = new URL(r.url);
        key = u.hostname.replace(/^www\./i, '') + u.pathname.replace(/\/+$/, '');
      } catch { key = r.url; }
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
      if (out.length >= MAX_RESULTS) return out;
    }
  }
  return out;
}

async function searchInternet(query, fetcher = fetch) {
  const q = String(query || '').trim();
  if (isAdultQuery(q)) {
    return { query: q, ddg: null, wiki: null, results: [], sources: [], blocked: true };
  }
  const settled = await Promise.allSettled([
    fetchDdg(q, fetcher),
    fetchMojeek(q, fetcher),
    fetchBing(q, fetcher),
    fetchDdgInstant(q, fetcher),
    searchWikipediaInLang(q, fetcher, 'ru'),
    searchWikipediaInLang(q, fetcher, 'en')
  ]);
  const val = i => (settled[i].status === 'fulfilled' ? settled[i].value : null);
  const clean = list => (list || []).filter(r => !isAdultResult(r));
  const ddg = clean(val(0));
  const mojeek = clean(val(1));
  const bing = clean(val(2));
  let instant = val(3);
  if (instant && (containsAdultToken(instant.abstract || '') || isAdultUrl(instant.url || ''))) {
    instant = null;
  }
  const wikiRu = val(4);
  const wikiEn = val(5);
  const wiki = wikiRu || wikiEn || null;
  const results = mergeResults([ddg, mojeek, bing]).filter(r => !isAdultResult(r));
  const sources = [];
  if (ddg.length) sources.push('DuckDuckGo');
  if (mojeek.length) sources.push('Mojeek');
  if (bing.length) sources.push('Bing');
  if (wiki) sources.push('Википедия');
  if (instant && instant.abstract) sources.push('DuckDuckGo Instant Answer');
  return { query: q, ddg: instant, wiki, results, sources };
}

function formatSearchMessage(data) {
  const query = clipWords(data.query, 120);
  const parts = [];
  parts.push('🔎 <b>AstroAI Search</b>\n<i>' + escapeHtml(query) + '</i>');

  // Краткая справка: Википедия (на русском предпочтительнее) или ответ DDG.
  const instant = data.ddg;
  const wiki = data.wiki;
  let summary = '';
  if (wiki && wiki.extract) summary = wiki.extract;
  else if (instant && instant.abstract) summary = instant.abstract;
  if (summary) {
    const label = wiki && wiki.extract ? (`Википедия` + (wiki.lang === 'en' ? ' (en)' : '')) : 'DuckDuckGo';
    parts.push('📖 <b>Кратко</b> <i>(' + escapeHtml(label) + ')</i>:\n' + escapeHtml(clipSentences(summary, 600)));
  } else if (instant && instant.heading) {
    parts.push('📖 <b>' + escapeHtml(clipWords(instant.heading, 100)) + '</b>');
  }

  const foundInfo = Boolean(summary) || Boolean(instant && instant.heading) ||
    Boolean(wiki && (wiki.extract || wiki.title));

  if (data.results.length) {
    const lines = ['🌐 <b>Результаты из интернета:</b>'];
    data.results.forEach((r, i) => {
      let line = (i + 1) + '. <a href="' + escapeHtml(r.url) + '">' + escapeHtml(clipWords(r.title, 100)) + '</a>';
      if (r.snippet) line += '\n' + escapeHtml(clipSentences(r.snippet, 170));
      lines.push(line);
    });
    parts.push(lines.join('\n\n'));
  } else if (!foundInfo) {
    // Плашку показываем только когда вообще ничего не нашли; если ответ уже есть —
    // не портим его сообщением, что веб-выдача пуста.
    parts.push('🌐 <b>Веб-выдача:</b> поисковики сейчас не вернули результатов.');
  }

  if (wiki) {
    parts.push('📚 <a href="' + escapeHtml(wiki.link) + '">Википедия: ' + escapeHtml(clipWords(wiki.title, 100)) + '</a>');
  }
  if (instant && instant.url) {
    parts.push('💡 <a href="' + escapeHtml(instant.url) + '">Подробнее (DuckDuckGo)</a>');
  }
  if (data.sources.length) {
    parts.push('— <i>Источники: ' + escapeHtml(data.sources.join(', ')) + '</i>');
  }
  let text = parts.join('\n\n');
  if (text.length > MAX_MESSAGE) text = clipSentences(text.replace(/<[^>]+>/g, ''), MAX_MESSAGE);
  return text;
}

module.exports = {
  searchInternet,
  formatSearchMessage,
  parseDdgHtml,
  parseDdgLite,
  parseMojeekHtml,
  parseBingHtml,
  unwrapRedirectUrl,
  escapeHtml,
  clip,
  clipSentences,
  clipWords,
  isAdultResult,
  isAdultQuery,
  containsAdultToken
};
