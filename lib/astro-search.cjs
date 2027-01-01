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
// Справка из Википедии: кратко, но не обрывок — 3–5 предложений, до ~700 знаков,
// всегда с окончанием на целом предложении по смыслу.
const WIKI_EXTRACT_MIN_SENTENCES = 3;
const WIKI_EXTRACT_MAX = 750;
const WIKI_EXTRACT_MAX_SENTENCES = 5;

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
  'лат', 'нем', 'фр', 'к', 'п', 'пп', 'ч', 'мин', 'сек', 'руб', 'коп', 'обл', 'р', 'о', 'у',
  'корс', 'итал', 'исп', 'греч', 'порт', 'польск', 'укр', 'франц', 'швед', 'норв', 'дат',
  'фин', 'тур', 'араб', 'яп', 'кит', 'пер', 'ред', 'сост', 'сбор', 'изд', 'табл', 'илл',
  'прим', 'примеч', 'ок', 'ср', 'мл', 'ед', 'экз', 'тт', 'сокращ', 'брит', 'амер'
]);

// Сокращение перед точкой в конце «предложения»: «фр.», «т. д.», «г.».
function endsWithAbbreviation(text) {
  const str = String(text || '');
  if (/№\s*\d+\.$/.test(str)) return true;
  const m = str.match(/(?:^|[\s(«"])([а-яёa-z]{1,5})\.$/iu);
  if (!m) return false;
  const w = m[1].toLowerCase();
  return w.length === 1 || SENTENCE_ABBREVIATIONS.has(w);
}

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

// «…Директива № 21.» — точка после номера не завершает предложение.
function isNumberedPoint(text, end) {
  return /№\s*\d+\.$/.test(text.slice(0, end));
}

// «…Прадед поэта был сержантом гвардии.» — предложение, продолжающее рассказ о
// родственниках/происхождении: разбиение его не режет отдельно от основной фразы.
const TANGENT_START = /^(?:Дед|Дедушка|Бабушка|Прадед|Прабабка|Прапрадед|Отец|Мать|Сын|Дочь|Брат|Сестра|Жена|Муж|Супруг|Супруга|Происхождение|Родители|Предки|Дядя|Тётя|Тетя|Род)(?![а-яёa-z])/i;

// Обрезка для показа человеку: текст заканчивается на целом предложении, а не на середине
// слова с многоточием. Если законченного предложения в лимите нет — берём первое целиком
// (если оно не раздуто), иначе аккуратно режем по границе слова и ставим точку.
// minChars — минимальная длина: текст не короче неё, даже если предложение одно длинное.
function clipSentences(s, n, { minChars = 0 } = {}) {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  const limit = Math.max(1, n);
  if (!text || text.length <= limit) return text;
  const min = Math.max(0, Math.min(Math.floor(minChars) || 0, limit));
  const re = /[.!?…]+["»”')\]]*(?=\s|$)/g;
  let end = 0;
  let m;
  while ((m = re.exec(text))) {
    const pos = m.index + m[0].length;
    if (pos > limit) break;
    if (isSentenceEndAt(text, pos) && !isNumberedPoint(text, pos)) end = pos;
  }
  if (end >= min && end > 0) return text.slice(0, end).trim();
  if (end > 0 && end < min) {
    // Законченных предложений до лимита меньше, чем нужно, — добавляем следующее целиком,
    // чтобы справка не обрывалась на первых строчках.
    re.lastIndex = end;
    while ((m = re.exec(text))) {
      const pos = m.index + m[0].length;
      if (isNumberedPoint(text, pos)) continue;
      if (pos <= limit) { end = pos; continue; }
      if (pos <= limit * 1.5 && isSentenceEndAt(text, pos)) return text.slice(0, pos).trim();
      break;
    }
    return text.slice(0, end).trim();
  }
  re.lastIndex = 0;
  while ((m = re.exec(text))) {
    const pos = m.index + m[0].length;
    if (!isSentenceEndAt(text, pos) || isNumberedPoint(text, pos)) continue;
    if (pos <= limit * 1.6) return text.slice(0, pos).trim();
    break;
  }
  const hard = Math.max(limit, min);
  const cut = text.slice(0, hard);
  const at = cut.lastIndexOf(' ');
  const base = (at > hard * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:—–-]+$/, '').replace(/[.!?…]+$/, '');
  return base ? base + '.' : '';
}

// Похоже ли найденное в Википедии на ответ по запросу: совпадает хотя бы одно
// значимое слово запроса (первые 4–5 букв слова, ё→е).
function isRelevantToQuery(text, query) {
  const norm = str => String(str || '').toLowerCase().replace(/ё/g, 'е').replace(/[^0-9a-zа-я]+/g, ' ').trim();
  const qWords = norm(query).split(/\s+/).filter(w => w.length >= 2);
  if (!qWords.length) return true;
  const target = norm(text);
  if (!target) return false;
  return qWords.some(w => target.includes(w.slice(0, Math.max(3, Math.min(5, w.length)))));
}

// Язык запроса и ответа: если запрос по-русски, а Википедия отдала английский текст —
// подмену не показываем.
function queryScript(query) {
  const q = String(query || '');
  const cyr = (q.match(/[а-яё]/gi) || []).length;
  const lat = (q.match(/[a-z]/gi) || []).length;
  if (cyr > lat) return 'cyr';
  if (lat > cyr) return 'lat';
  return 'any';
}
function textScript(text) {
  const t = String(text || '');
  const cyr = (t.match(/[а-яё]/gi) || []).length;
  const lat = (t.match(/[a-z]/gi) || []).length;
  if (cyr > lat * 1.5 && cyr > 20) return 'cyr';
  if (lat > cyr * 1.5 && lat > 20) return 'lat';
  return 'any';
}
function languageMatchesQuery(text, query) {
  const qs = queryScript(query);
  if (qs === 'any') return true;
  return textScript(text) === qs;
}

// Убирает из вики-выгрузки служебные заголовки разделов: «== Биография ==»,
// «=== Происхождение ===» — оставляем только чистый текст.
function stripWikiSections(text) {
  return String(text || '')
    .split('\n')
    .filter(line => !/^\s*={2,}[^=].*={2,}\s*$/.test(line))
    .join('\n')
    .replace(/={2,}/g, ' ');
}

// Разбивает текст на законченные предложения (учитывает сокращения).
function splitSentences(s) {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  if (!text) return [];
  const out = [];
  const re = /[.!?…]+["»”')\]]*(?=\s|$)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    if (!isSentenceEndAt(text, end) || isNumberedPoint(text, end)) continue;
    const piece = text.slice(last, end).trim();
    if (piece) out.push(piece);
    last = end;
  }
  const tail = text.slice(last).trim();
  if (tail) out.push(tail);
  return mergeBrokenSentences(out);
}

function sentenceCount(s) {
  return splitSentences(s).length;
}

// Признак обрывка: короткое «предложение» не с начала текста (кусок формулы, дата,
// остаток фразы) или
//  - начинается со строчной буквы;
//  - не начинается с заглавной буквы/цифры/кавычки;
//  - слишком короткое (меньше 20 знаков) — почти всегда остаток разрезанной фразы.
function looksLikeFragment(sentence, index) {
  const t = String(sentence || '').trim();
  if (!t) return true;
  if (index > 0 && t.length < 20) return true;
  if (index > 0 && /^[a-zа-яё0-9)\]»”"']/.test(t)) return true;
  if (index > 0 && !/^[A-ZА-ЯЁ0-9«"']/.test(t)) return true;
  if (index > 0 && /[\d,]\s*$/.test(t.slice(0, -1))) return true;
  // «…), корс.» / «…), итал.» — продолжение перечисления после скобки.
  if (index > 0 && /^[\s,;)]/.test(t)) return true;
  if (index > 0 && t.endsWith("),") ) return true;
  return false;
}

// Убирает «хвосты» — короткие предложения, похожие на оставшуюся часть разрезанной фразы
// (например, «СССР.» после точки в «сражении на территории СССР.»).
function stripDanglingTail(sentences) {
  const out = sentences.slice();
  const looksSplit = s => s.length < 30 && /^[A-ZА-ЯЁ0-9]/.test(s) && !/[.!?…]$/.test(s);
  while (out.length > 1) {
    const last = out[out.length - 1].trim();
    if (looksSplit(last)) { out.pop(); continue; }
    break;
  }
  return out;
}

// Склеивает «обрывки»: предложение, которое начинается со строчной буквы или выглядит
// незаконченным (перечисление языков в скобках), присоединяем к предыдущему.
function mergeBrokenSentences(sentences) {
  const out = [];
  const balance = str => (str.match(/[(\[«"]/g) || []).length - (str.match(/[)\]»"]/g) || []).length;
  const list = sentences.slice();
  // Точку в конце «№ 21.», «см.», «г.», «т. д.» и т. п. разбиение восприняло как конец
  // предложения: склеиваем кусок с предыдущим ДО проверки на «продолжение фразы».
  // «Директива № 21.»: разбиение не считает такую точку концом предложения, поэтому
  // первый фрагмент обычно уже содержит продолжение — отдельно ничего склеивать не нужно.
  // Здесь только склеиваем то, что явно начинается с продолжения фразы.
  for (const piece of list) {
    const t = String(piece || "").trim();
    if (!t) continue;
    const prev = out.length ? out[out.length - 1] : "";
    const startsLower = /^[a-zа-яё0-9)\]»”"']/.test(t);
    if (out.length && (startsLower || balance(prev) > 0)) {
      out[out.length - 1] = prev + " " + t;
      continue;
    }
    out.push(t);
  }
  return out;
}

// Собирает краткую справку: от minSentences до maxSentences целых предложений,
// но не больше maxChars; всегда заканчивается на целом предложении. Слишком длинное
// первое предложение режется по границе слова с точкой.
function pickSentences(s, minSentences, maxChars, maxSentences = 0) {
  const list = splitSentences(s);
  if (!list.length) return '';
  const hardLimit = maxChars * 1.15;
  // Берём предложения по порядку; первое «обрывком» не считаем — иначе авторы
  // капсом в первой фразе («Солнце» → «Со́лнце») выбросили бы весь первый абзац.
  // Битые куски посреди текста (начинаются со строчной буквы, без заглавной, слишком
  // короткие) приклеиваем к предыдущему предложению как продолжение.
  const kept = [];
  for (let idx = 0; idx < list.length; idx += 1) {
    const t = String(list[idx] || "").trim();
    if (!t) continue;
    const shortPieceAfterTag = /\([^)]*\.\)\s*$/.test(kept[kept.length - 1] || "") && t.length < 30;
    const fragment = kept.length > 0 && (t.length < 20 || /^[a-zа-яё0-9)\]»”"']/.test(t) ||
      !/^[A-ZА-ЯЁ0-9«"']/.test(t) || /[\d,]\s*$/.test(t.slice(0, -1)) || shortPieceAfterTag);
    if (fragment) kept[kept.length - 1] = kept[kept.length - 1] + " " + t;
    else kept.push(t);
  }
  const clean = stripDanglingTail(kept);
  if (!clean.length) clean.push(list[0]);
  const finalList = clean;
  const limitCount = maxSentences > 0 ? maxSentences : 0;
  let result = '';
  let count = 0;
  for (const sentence of finalList) {
    if (limitCount > 0 && count >= limitCount) break;
    // Факты про родственников («Дед, Лев Александрович…», «Прадед…», «Происхождение…»)
    // в краткую справку не берём: если основное уже есть — заканчиваем на нём.
    if (result && TANGENT_START.test(sentence.trim())) {
      if (count >= Math.min(minSentences, 2)) break;
      continue;
    }
    const next = result ? result + ' ' + sentence : sentence;
    if (next.length <= maxChars) {
      result = next;
      count += 1;
      continue;
    }
    if (count < minSentences) {
      // Ещё не набрали минимум: если следующее предложение влезает в небольшой запас
      // (до ~15% сверх лимита) — берём целиком, иначе режем по границе слова с точкой.
      if (count > 0 && next.length <= hardLimit) {
        result = next;
        count += 1;
        continue;
      }
      const cut = clipSentences(sentence, maxChars, { minChars: Math.min(maxChars, 300) });
      if (cut && !result) result = cut;
      break;
    }
    break;
  }
  return result;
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
    // Берём вступление статьи: минимум 5 предложений, затем — до целого предложения
    // в пределах WIKI_EXTRACT_MAX знаков.
    const er = await fetchWithTimeout(fetcher,
      base + '?action=query&prop=extracts&explaintext=1&exintro=1&exlimit=1&titles=' + encodeURIComponent(title) + '&format=json&utf8=1',
      { headers: { 'User-Agent': 'AstroAIBot/1.0 (Telegram; https://github.com/Coderion31/AstroAI-bot)', Accept: 'application/json' } });
    let extract = '';
    let fullExtract = '';
    if (er.ok) {
      const ej = await er.json().catch(() => null);
      const pages = ej && ej.query && ej.query.pages ? ej.query.pages : {};
      for (const k in pages) { if (pages[k] && pages[k].extract) { fullExtract = pages[k].extract; break; } }
    } else await er.body?.cancel?.().catch(() => {});
    // Вступление кончается первым заголовком раздела («== Биография ==» и т. п.) —
    // эти служебные строки в ответ не показываем.
    fullExtract = stripWikiSections(fullExtract);
    let sentences = pickSentences(fullExtract, WIKI_EXTRACT_MIN_SENTENCES, WIKI_EXTRACT_MAX, WIKI_EXTRACT_MAX_SENTENCES);
    // Во вступлении мало текста (или разбор оказался не тем, что спросили) — запрашиваем
    // статью целиком и добираем предложения из неё. Ориентир — размер самого вступления:
    // у больших статей вступление бывает в 1–2 предложения, но вправо ответ уже есть.
    const introLen = fullExtract.length;
    const needsWhole = introLen < 300 || sentenceCount(fullExtract) < 1 ||
      !isRelevantToQuery(sentences, query) || !languageMatchesQuery(sentences, query);
    if (needsWhole) {
      const fr = await fetchWithTimeout(fetcher,
        base + '?action=query&prop=extracts&explaintext=1&exlimit=1&titles=' + encodeURIComponent(title) + '&format=json&utf8=1',
        { headers: { 'User-Agent': 'AstroAIBot/1.0 (Telegram; https://github.com/Coderion31/AstroAI-bot)', Accept: 'application/json' } });
      if (fr.ok) {
        const fj = await fr.json().catch(() => null);
        const pages = fj && fj.query && fj.query.pages ? fj.query.pages : {};
        let whole = '';
        for (const k in pages) { if (pages[k] && pages[k].extract) { whole = pages[k].extract; break; } }
        whole = stripWikiSections(whole);
        const extended = pickSentences(whole, WIKI_EXTRACT_MIN_SENTENCES, WIKI_EXTRACT_MAX, WIKI_EXTRACT_MAX_SENTENCES);
        const better = extended.length > sentences.length &&
          (isRelevantToQuery(extended, query) || !isRelevantToQuery(sentences, query)) &&
          (languageMatchesQuery(extended, query) || !languageMatchesQuery(sentences, query));
        if (better) sentences = extended;
      } else await fr.body?.cancel?.().catch(() => {});
    }
    if (!sentences || !isRelevantToQuery(sentences, query) && sentences.length < 60) return null;
    extract = sentences;
    // Если после чистки осталось одно предложение, а из статьи целиком можно набрать
    // больше — берём оттуда (вступление бывает коротким или плохо делится на предложения).
    if (sentenceCount(extract) < 2) {
      const fr2 = await fetchWithTimeout(fetcher,
        base + '?action=query&prop=extracts&explaintext=1&exlimit=1&titles=' + encodeURIComponent(title) + '&format=json&utf8=1',
        { headers: { 'User-Agent': 'AstroAIBot/1.0 (Telegram; https://github.com/Coderion31/AstroAI-bot)', Accept: 'application/json' } });
      if (fr2.ok) {
        const fj2 = await fr2.json().catch(() => null);
        const pages2 = fj2 && fj2.query && fj2.query.pages ? fj2.query.pages : {};
        let whole2 = '';
        for (const k in pages2) { if (pages2[k] && pages2[k].extract) { whole2 = pages2[k].extract; break; } }
        const extended2 = pickSentences(stripWikiSections(whole2), WIKI_EXTRACT_MIN_SENTENCES, WIKI_EXTRACT_MAX, WIKI_EXTRACT_MAX_SENTENCES);
        if (extended2.length > extract.length && sentenceCount(extended2) >= 2 &&
            isRelevantToQuery(extended2, query) && languageMatchesQuery(extended2, query)) {
          extract = extended2;
        }
      } else await fr2.body?.cancel?.().catch(() => {});
    }
    return {
      lang,
      title,
      link: 'https://' + lang + '.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_')),
      extract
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
  // Русская Википедия важнее; английская — только если русской нет или она не по теме.
  const relevantWiki = w => w && isRelevantToQuery(w.title + ' ' + w.extract, q);
  const wikiRu = val(4);
  const wikiEn = val(5);
  // Если текст не по теме запроса (например, поиск подобрал статью-омоним), справку не берём:
  // лучше только ссылка на Википедию, чем чужая статья.
  const pickWiki = (w) => {
    if (!w) return null;
    if (!w.extract) return Boolean(w.title) ? w : null;
    return relevantWiki(w) ? w : null;
  };
  const safeRu = pickWiki(wikiRu);
  const safeEn = pickWiki(wikiEn);
  const sameLang = (w, script) => Boolean(w) && (script === 'any' || !w.extract || textScript(w.extract) === script);
  const nativeWiki = safeRu && sameLang(safeRu, queryScript(q)) ? safeRu : (safeEn && sameLang(safeEn, queryScript(q)) ? safeEn : null);
  // Если русская статья нерелевантна, английскую (другой язык) не подсовываем:
  // при отсутствии тематической русской берём русскую ссылку, а не статью про другое.
  const wiki = nativeWiki || safeRu || wikiRu || safeEn || wikiEn || null;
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
  // Справка из Википедии — только если она действительно относится к запросу
  // (бывает, что поиск подбирает статью с похожим названием вроде «Гравитация (фильм)»).
  // Одно короткое предложение (<120 знаков) тоже не показываем — это не справка.
  const wikiExtract = wiki && wiki.extract ? wiki.extract : "";
  const wikiOk = Boolean(wikiExtract) && isRelevantToQuery((wiki.title || "") + " " + wikiExtract + " " + (data.query || ""), data.query) &&
    (splitSentences(wikiExtract).length >= 2 || wikiExtract.length >= 120);
  const wikiSummary = wikiOk ? wikiExtract : "";
  if (wikiSummary) summary = wikiSummary;
  else if (instant && instant.abstract) summary = instant.abstract;
  if (summary) {
    const label = wikiSummary ? (`Википедия` + (wiki.lang === 'en' ? ' (en)' : '')) : 'DuckDuckGo';
    const summaryText = wikiSummary
      ? pickSentences(summary, WIKI_EXTRACT_MIN_SENTENCES, WIKI_EXTRACT_MAX, WIKI_EXTRACT_MAX_SENTENCES)
      : clipSentences(summary, 600, { minChars: 200 });
    parts.push('📖 <b>Кратко</b> <i>(' + escapeHtml(label) + ')</i>:\n' + escapeHtml(summaryText));
  } else if (instant && instant.heading) {
    parts.push('📖 <b>' + escapeHtml(clipWords(instant.heading, 100)) + '</b>');
  }

  // Список «Результаты из интернета» и плашка «Веб-выдача» в ответ не выводятся:
  // остаётся только краткая справка, ссылка на источник и строка источников.
  if (wiki) {
    parts.push('📚 <a href="' + escapeHtml(wiki.link) + '">Википедия: ' + escapeHtml(clipWords(wiki.title, 100)) + '</a>');
  }
  if (instant && instant.url) {
    parts.push('💡 <a href="' + escapeHtml(instant.url) + '">Подробнее (DuckDuckGo)</a>');
  }
  const sources = buildSourcesLine(data, Boolean(data.results.length));
  if (sources) {
    parts.push('— <i>Источники: ' + escapeHtml(sources) + '</i>');
  }
  let text = parts.join('\n\n');
  if (text.length > MAX_MESSAGE) text = clipSentences(text.replace(/<[^>]+>/g, ''), MAX_MESSAGE);
  return text;
}

// Строка «Источники»: сначала sources из поиска, плюс «Поиск в интернете»
// (DuckDuckGo / Mojeek / Bing), если веб-выдача вообще что-то нашла, но её вывод в ответе скрыт.
function buildSourcesLine(data, webResultsHidden) {
  const list = Array.isArray(data.sources) ? data.sources.slice() : [];
  if (webResultsHidden && !list.some(s => /^(DuckDuckGo|Mojeek|Bing)$/i.test(s))) list.push('Поиск в интернете');
  return list.join(', ');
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
  splitSentences,
  pickSentences,
  stripWikiSections,
  isRelevantToQuery,
  WIKI_EXTRACT_MIN_SENTENCES,
  WIKI_EXTRACT_MAX,
  WIKI_EXTRACT_MAX_SENTENCES,
  buildSourcesLine,
  isAdultResult,
  isAdultQuery,
  containsAdultToken
};
