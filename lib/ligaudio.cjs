'use strict';

// Поиск и отправка песен с web.ligaudio.ru (единственный сервис бота).
// Порт логики из Python-версии: поиск по /mp3/<запрос>, выбор лучшего
// совпадения по словам, скачивание mp3 и отправка его в Telegram как аудио.

const SITE = 'https://web.ligaudio.ru';
const PROXY_BASE = 'https://web-ligaudio-ru.translate.goog';
const PROXY_QUERY = '?_x_tr_sl=auto&_x_tr_tl=ru&_x_tr_hl=ru';
let directBlockedUntil = 0;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_AUDIO_BYTES = 49 * 1024 * 1024;
const ACCEPT_SCORE = 0.75;
const PROMPT = 'Название Трека?';
const PROMPT_TTL = 180;
const LOOKALIKES = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };
const STOP_WORDS = new Set([
  'найди', 'найти', 'скачай', 'скачать', 'включи', 'включить',
  'песню', 'песня', 'песни', 'трек', 'музыку', 'музыка',
  'пожалуйста', 'плиз', 'мне', 'эту', 'этот'
]);

let siteCookie = '';

function decodeHtml(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(value) {
  return decodeHtml(String(value || '').replace(/<[^>]+>/g, '')).trim();
}

// Страница JS-проверки anti-bot (HTTP 498) вместо выдачи.
function isChallengePage(text) {
  const head = String(text || '').slice(0, 3000);
  return /<title>\s*Проверка/i.test(head) || /Проверка…/.test(head);
}

// Ссылки в проксированной выдаче обёрнуты в translate.google.com/website?…&u=<url>
// или ведут на <host>-ru.translate.goog — разворачиваем в прямой адрес.
function unwrapProxyUrl(href) {
  let h = decodeHtml(String(href || '').trim());
  if (!h) return h;
  if (h.startsWith('//')) h = 'https:' + h;
  try {
    const u = new URL(h);
    const host = u.hostname.toLowerCase();
    if (host === 'translate.google.com' || host.endsWith('.translate.goog')) {
      const target = u.searchParams.get('u');
      if (target) return target;
      if (host.endsWith('.translate.goog')) {
    const orig = host
      .slice(0, -'.translate.goog'.length)
      .replace(/--/g, '\0')
      .replace(/-/g, '.')
      .replace(/\0/g, '-');
  return 'https://' + orig + u.pathname + (u.search || '');
}

    }
  } catch { /* оставляем как есть */ }
  return h;
}

function words(value, lookalike = true) {
  let s = String(value || '').toLowerCase().replace(/ё/g, 'е');
  if (lookalike) s = s.replace(/[abcehkmoptxy]/g, ch => LOOKALIKES[ch]);
  s = s.replace(/[^0-9a-zа-я]+/g, ' ').trim();
  return s ? s.split(/\s+/) : [];
}

function normText(value) {
  return words(value, true).join(' ');
}

function scoreTokens(queryTokens, textWords) {
  const meaningful = queryTokens.filter(q => q.length >= 2);
  if (!meaningful.length) return 0;

  let got = 0;
  for (const q of meaningful) {
    if (textWords.some(w => w === q || w.startsWith(q))) got += 1;
    else if (q.length >= 6 && textWords.some(w => w.startsWith(q.slice(0, 5)))) got += 0.7;
    else if (q.length >= 4 && textWords.some(w => w.startsWith(q.slice(0, 4)))) got += 0.5;
  }
  return got / meaningful.length;
}


function scoreResult(plainTokens, mappedTokens, title, artist) {
  const text = title + ' ' + artist;
  return Math.max(
    scoreTokens(plainTokens, words(text, false)),
    scoreTokens(mappedTokens, words(text, true))
  );
}

function parseResults(page) {
  const results = [];
  const blocks = String(page || '').split('<div class="item"').slice(1);
  for (const block of blocks) {
    const down = block.match(/<a[^>]*class="down"[^>]*>/);
    if (!down) continue;
    const hrefMatch = down[0].match(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    if (!hrefMatch) continue;
    let href = decodeHtml(hrefMatch[1] != null ? hrefMatch[1] : hrefMatch[2]);
    if (!href) continue;
    href = unwrapProxyUrl(href);
    if (href.startsWith('//')) href = 'https:' + href;
    else if (href.startsWith('/')) href = SITE + href;

    const titleMatch = block.match(/<span class="title"[^>]*>([^<]*)<\/span>/);
    const artistMatch = block.match(/<span class="autor"[^>]*>([\s\S]*?)<\/span>/);
    const durMatch = block.match(/<span class="d">\s*([^<]+?)\s*<\/span>/);
    const title = titleMatch ? stripTags(titleMatch[1]) : '';
    const artist = artistMatch ? stripTags(artistMatch[1]) : '';
    const duration = durMatch ? durMatch[1].trim() : '';
    if (!title && !artist) continue;
    results.push({
      title: title || 'Без названия',
      artist: artist || 'Неизвестный исполнитель',
      duration,
      url: href
    });
  }
  return results;
}

async function ensureCookie() {
  if (siteCookie) return;
  try {
    const r = await fetch(SITE + '/', {
      headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' },
      signal: AbortSignal.timeout(15000)
    });
    const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    const parts = cookies.map(c => String(c).split(';')[0]).filter(Boolean);
    if (parts.length) siteCookie = parts.join('; ');
  } catch {
    // без cookie поиск тоже работает, поэтому ошибку просто игнорируем
  }
}

async function searchSite(query) {
  const q = String(query || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q) return [];
  // Сайт ищет по пробелам, закодированным как «+» (обычные %20 дают пустую выдачу).
  const encoded = q.split(' ').map(encodeURIComponent).join('+');

  // 1) Напрямую (работает с обычных IP). Если IP в блоке (HTTP 498 / JS-проверка),
  // запоминаем это и дальше сразу идём через прокси.
  if (Date.now() >= directBlockedUntil) {
    await ensureCookie();
    try {
      const r = await fetch(SITE + '/mp3/' + encoded, {
        headers: Object.assign(
          { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8', Referer: SITE + '/' },
          siteCookie ? { Cookie: siteCookie } : {}
        ),
        signal: AbortSignal.timeout(25000)
      });
      if (r.ok) {
        const text = await r.text();
        if (!isChallengePage(text)) return parseResults(text);
        directBlockedUntil = Date.now() + 10 * 60 * 1000;
      } else {
        console.warn('лигаудио: поиск вернул HTTP ' + r.status);
        if ([403, 429, 498].includes(r.status)) directBlockedUntil = Date.now() + 10 * 60 * 1000;
        await r.body?.cancel?.().catch(() => {});
      }
    } catch (e) {
      console.warn('лигаудио: ошибка поиска', e && e.message || e);
    }
  }

  // С прокси Google Translate выдача приходит без ссылок на скачивание, поэтому
  // при блокировке IP сразу возвращаем пусто — runSearch переключится на SoundCloud.
  return [];
}

async function findBest(userText) {
  const rawWords = words(userText, false);
  let ws = rawWords.filter(w => !STOP_WORDS.has(w));
  if (!ws.length) ws = rawWords;
  if (!ws.length) return null;

  const plainTokens = ws.slice(0, 12);
  const mappedTokens = plainTokens.map(w => w.replace(/[abcehkmoptxy]/g, ch => LOOKALIKES[ch]));
  const tried = new Set();
  const collected = new Map();

  async function attempt(query) {
    const key = normText(query);
    if (!key || tried.has(key)) return;
    tried.add(key);
    for (const item of await searchSite(query)) {
      item.score = scoreResult(plainTokens, mappedTokens, item.title, item.artist);
      const prev = collected.get(item.url);
      if (!prev || item.score > prev.score) collected.set(item.url, item);
    }
  }

  function bestItem() {
    let best = null;
    for (const item of collected.values()) {
      if (!best || item.score > best.score) best = item;
    }
    return best;
  }

  await attempt(plainTokens.join(' '));
  let best = bestItem();
  if (best && best.score >= ACCEPT_SCORE) return best;

  // Запасной вариант: ищем по отдельным словам (самым длинным).
  const sorted = [...new Set(plainTokens)].sort((a, b) => b.length - a.length).slice(0, 2);
  for (const token of sorted) {
    if (token.length < 3) continue;
    await attempt(token);
    best = bestItem();
    if (best && best.score >= ACCEPT_SCORE) break;
  }

  best = bestItem();
  if (!best || best.score < ACCEPT_SCORE) return null;
  return best;
}

function translateHostUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname.endsWith('.translate.goog')) return url;
    const host = u.hostname.replace(/\./g, '-') + '-ru.translate.goog';
    return 'https://' + host + u.pathname + (u.search || '');
  } catch { return ''; }
}

function looksLikeMp3(buf) {
  return Boolean(buf) && buf.length > 4 &&
    ((buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0));
}

async function downloadAudio(url) {
  // 1) Прямое скачивание; 2) через translate-хост; 3) через translate.google.com/website.
  const attempts = [url];
  const th = translateHostUrl(url);
  if (th && th !== url) attempts.push(th);
  attempts.push('https://translate.google.com/website?sl=auto&tl=ru&hl=ru&u=' + encodeURIComponent(url));

  let lastErr = null;
  for (const attemptUrl of attempts) {
    const isProxy = attemptUrl !== url;
    try {
      const r = await fetch(attemptUrl, {
        headers: isProxy
          ? { 'User-Agent': UA, Accept: '*/*' }
          : Object.assign({ 'User-Agent': UA, Referer: SITE + '/' }, siteCookie ? { Cookie: siteCookie } : {}),
        signal: AbortSignal.timeout(90000)
      });
      if (!r.ok) {
        lastErr = new Error('сайт вернул HTTP ' + r.status);
        await r.body?.cancel?.().catch(() => {});
        continue;
      }
      const ctype = (r.headers.get('content-type') || '').toLowerCase();
      const clen = Number(r.headers.get('content-length') || 0);
      if (clen > MAX_AUDIO_BYTES) throw new Error('файл больше 50 МБ');
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_AUDIO_BYTES) throw new Error('файл больше 50 МБ');
      const audioType = ctype.includes('audio') || ctype.includes('octet-stream') || ctype.includes('binary');
      if (buf.length >= 1000 && (audioType || looksLikeMp3(buf))) return buf;
      lastErr = new Error('неожиданный тип файла: ' + (ctype || 'неизвестно'));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('не удалось скачать файл');
}

function parseDuration(value) {
  const m = String(value || '').trim().match(/^(\d+):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function safeFilename(name, ext = '.mp3') {
  let s = String(name || '').replace(/\.(mp3|m4a)\s*$/i, '');
  s = s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '');
  if (!s) s = 'track';
  return s.slice(0, 120) + ext;
}

async function sendAudio(token, chatId, buffer, filename, meta, fields = {}, mimeType = 'audio/mpeg') {
  const form = new FormData();
  form.set('chat_id', String(chatId));
  form.set('title', String(meta.title || '').slice(0, 64));
  form.set('performer', String(meta.artist || '').slice(0, 64));
  const duration = parseDuration(meta.duration);
  if (duration) form.set('duration', String(duration));
  if (fields.reply_to_message_id) form.set('reply_to_message_id', String(fields.reply_to_message_id));
  if (fields.reply_parameters) form.set('reply_parameters', JSON.stringify(fields.reply_parameters));
  if (fields.message_thread_id) form.set('message_thread_id', String(fields.message_thread_id));
  form.set('audio', new Blob([buffer], { type: mimeType }), filename);
  try {
    const r = await fetch('https://api.telegram.org/bot' + token + '/sendAudio', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(180000)
    });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) {
      console.warn('лигаудио: sendAudio не удался —', (j && j.description) || r.status);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('лигаудио: sendAudio ошибка сети', e && e.message || e);
    return false;
  }
}

function botIdFromToken(token) {
  return String(token || '').split(':')[0];
}

function genuineRequester(message) {
  if (require("./anonymous-admin.cjs").isAnonymousGroupAdmin(message)) return true;
  const id = message && message.from ? message.from.id : null;
  return Number.isSafeInteger(id) && id > 0 && !message.from.is_bot &&
    !message.sender_chat && !message.forward_origin && !message.forward_date &&
    !message.forward_from && !message.forward_from_chat && !message.is_automatic_forward && !message.via_bot;
}

function threadOf(message) {
  return message && message.is_topic_message && message.message_thread_id ? message.message_thread_id : null;
}

function sendFields(message) {
  const out = { chat_id: message.chat.id };
  const thread = threadOf(message);
  if (thread) out.message_thread_id = thread;
  return out;
}

// Куда отвечать на сообщение пользователя: ответ на само сообщение и в тот же топик.
function replyFields(message, extra = {}) {
  const out = Object.assign({}, extra);
  if (message && Number.isSafeInteger(message.message_id) && message.message_id > 0) {
    out.reply_parameters = { message_id: message.message_id, allow_sending_without_reply: true };
  }
  const thread = threadOf(message);
  if (thread) out.message_thread_id = thread;
  return out;
}

function pendingKey(message) {
  return 'pending:' + message.chat.id + ':' + (threadOf(message) || 0) + ':' + message.from.id;
}

function safeCache(getter) {
  try { return getter ? getter() : null; } catch { return null; }
}

async function runSearch(message, query, { token, send }) {
  const chatId = message && message.chat ? message.chat.id : null;
  const rf = replyFields(message);
  const text = String(query || '').trim();
  if (!chatId || !text) return;

  if (text.length > 300) {
    await send(Object.assign({ text: 'Слишком длинный запрос — напиши только исполнителя и название песни.' }, rf))
      .catch(() => null);
    return;
  }

  // 1) Поиск по сайтам: rus.hitmos.fm, zaycev.net, promodj.me, ru.monfons.com, mp3xa.me.
  try {
    const sitesMod = require('./music-sites.cjs');
    const trace = [];
    const site = await sitesMod.findSiteTrack(text, { words, scoreResult, stopWords: STOP_WORDS, trace });
    if (site) {
      console.log('сайты: найдено —', site.source, '—', site.meta.artist, '—', site.meta.title, '(score ' + Number(site.score || 0).toFixed(2) + ')', '|', trace.join(' ; '));
      const siteFilename = safeFilename(site.meta.artist + ' - ' + site.meta.title, site.ext || '.mp3');
      const siteOk = await sendAudio(token, chatId, site.buffer, siteFilename, site.meta, rf, site.mime || 'audio/mpeg');
      if (!siteOk) {
        await send(Object.assign({
          text: 'Нашёл трек, но Telegram не принял файл. Попробуй ещё раз чуть позже.'
        }, rf)).catch(() => null);
      }
      return;
    }
  } catch (e) {
    console.warn('сайты: ошибка поиска', e && e.message || e);
  }

  // 2) Старый источник — lightaudio.ru / web.ligaudio.ru: там есть свежие треки,
  // которых ещё нет на пяти сайтах (например, DJ PESO — MONTAGEM RELAXANTE).
  try {
    const best = await findBest(text);
    if (best) {
      const rawWords = words(text, false);
      let ws = rawWords.filter(w => !STOP_WORDS.has(w));
      if (!ws.length) ws = rawWords;
      const plainTokens = ws.slice(0, 12);
      const mappedTokens = plainTokens.map(w => w.replace(/[abcehkmoptxy]/g, ch => LOOKALIKES[ch]));
      const fullScore = scoreResult(plainTokens, mappedTokens, best.title, best.artist);
      if (fullScore >= 0.999) {
        const buffer = await downloadAudio(best.url);
        const filename = safeFilename(best.artist + ' - ' + best.title);
        const ok = await sendAudio(token, chatId, buffer, filename, best, rf);
        if (!ok) {
          await send(Object.assign({ text: 'Нашёл трек, но Telegram не принял файл. Попробуй ещё раз чуть позже.' }, rf)).catch(() => null);
        }
        return;
      }
    }
  } catch (e) {
    console.warn('лигаудио: ошибка', e && e.message || e);
  }

  // 3) Запасной источник — SoundCloud (если сайты и lightaudio ничего не дали).
  try {
    const scMod = require('./soundcloud.cjs');
    const sc = await scMod.findSoundCloudTrack(text, { words, scoreResult, stopWords: STOP_WORDS });
    if (sc) {
      const scFilename = safeFilename(sc.meta.artist + ' - ' + sc.meta.title, sc.ext);
      const scOk = await sendAudio(token, chatId, sc.buffer, scFilename, sc.meta, rf, sc.mime);
      if (!scOk) {
        await send(Object.assign({ text: 'Нашёл трек, но Telegram не принял файл. Попробуй ещё раз чуть позже.' }, rf)).catch(() => null);
      }
      return;
    }
  } catch (e) {
    console.warn('саундклауд: ошибка', e && e.message || e);
  }

  await send(Object.assign({
    text: 'Не нашёл такую песню.\nПопробуй написать иначе: «исполнитель — название» или просто название без лишних слов.'
  }, rf)).catch(() => null);
}

// Обычный текст в личке — сразу ищем и присылаем песню.
async function handleQuery(message, { token, send }) {
  const text = String((message && message.text) || '').trim();
  if (!text) return;
  await runSearch(message, text, { token, send });
}

// /AstroAI music [исполнитель — название] — в личке и в группах.
// Без названия бот спрашивает «Название Трека?» и запоминает, кто спросил.
async function handleCommand(message, { token, send, getPromptCache, waitUntil }) {
  if (typeof (message && message.text) !== 'string' || !message.chat) return false;
  const input = message.text.trim();
  const m = input.match(/^\/astroai(?:@[a-z0-9_]+)?\s+music(?:\s+([\s\S]+))?$/i);
  if (!m) return false;
  if (!genuineRequester(message)) return true;
  const query = (m[1] || '').trim();
  if (query) {
    await runSearch(message, query, { token, send });
    return true;
  }
  const fields = Object.assign(sendFields(message), replyFields(message), {
    text: PROMPT,
    reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Исполнитель и название трека' }
  });
  const sent = await send(fields).catch(() => null);
  if (sent && sent.ok && sent.result && Number.isSafeInteger(sent.result.message_id)) {
    const cache = safeCache(getPromptCache);
    if (cache) {
      await cache.set(pendingKey(message), { promptId: sent.result.message_id }, { ttl: PROMPT_TTL })
        .catch(() => null);
    }
  }
  return true;
}

// Ответ на вопрос «Название Трека?»: в группе — реплай на вопрос или сохранённая
// сессия ожидания (тот же чат, тема и автор), в личке — просто следующее сообщение.
async function handleReply(message, { token, send, getPromptCache, waitUntil }) {
  if (typeof (message && message.text) !== 'string' || !message.chat) return false;
  const input = message.text.trim();
  if (!input || input.startsWith('/')) return false;
  if (!genuineRequester(message)) return false;
  const prompt = message.reply_to_message;
  const isPrompt = Boolean(prompt) &&
    String(prompt.from && prompt.from.id) === botIdFromToken(token) &&
    String(prompt.text || '').trim().toLowerCase() === PROMPT.toLowerCase();
  const cache = safeCache(getPromptCache);
  let session = null;
  if (!isPrompt && cache) {
    try { session = await cache.get(pendingKey(message)); } catch { session = null; }
  }
  let pending = isPrompt;
  if (!pending && session && typeof session === 'object') {
    if (prompt && prompt.message_id !== session.promptId) return false;
    pending = true;
  }
  if (!pending) return false;
  if (cache) await cache.delete(pendingKey(message)).catch(() => null);
  await runSearch(message, input, { token, send });
  return true;
}

const handlePrivateQuery = handleQuery;

module.exports = {
  handleCommand, handleReply, handleQuery, handlePrivateQuery,
  findBest, searchSite, downloadAudio, parseResults, scoreResult, words, safeFilename, parseDuration, PROMPT, isChallengePage, STOP_WORDS
};
