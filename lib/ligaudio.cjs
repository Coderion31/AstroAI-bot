'use strict';

// Поиск и отправка песен с web.ligaudio.ru (единственный сервис бота).
// Порт логики из Python-версии: поиск по /mp3/<запрос>, выбор лучшего
// совпадения по словам, скачивание mp3 и отправка его в Telegram как аудио.

const SITE = 'https://web.ligaudio.ru';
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
  const text = textWords.join(' ');
  let got = 0;
  for (const q of meaningful) {
    if (text.includes(q)) got += 1;
    else if (textWords.some(w => w === q || w.startsWith(q))) got += 1;
    else if (q.length >= 4 && textWords.some(w => w.startsWith(q.slice(0, 4)))) got += 0.6;
    else if (q.length >= 6 && textWords.some(w => w.startsWith(q.slice(0, 5)))) got += 0.4;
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
  await ensureCookie();
  try {
    const r = await fetch(SITE + '/mp3/' + encoded, {
      headers: Object.assign(
        { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8', Referer: SITE + '/' },
        siteCookie ? { Cookie: siteCookie } : {}
      ),
      signal: AbortSignal.timeout(25000)
    });
    if (!r.ok) {
      console.warn('лигаудио: поиск вернул HTTP ' + r.status);
      return [];
    }
    return parseResults(await r.text());
  } catch (e) {
    console.warn('лигаудио: ошибка поиска', e && e.message || e);
    return [];
  }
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

async function downloadAudio(url) {
  const r = await fetch(url, {
    headers: Object.assign(
      { 'User-Agent': UA, Referer: SITE + '/' },
      siteCookie ? { Cookie: siteCookie } : {}
    ),
    signal: AbortSignal.timeout(90000)
  });
  if (!r.ok) throw new Error('сайт вернул HTTP ' + r.status);
  const ctype = (r.headers.get('content-type') || '').toLowerCase();
  if (!ctype.includes('audio') && !ctype.includes('octet-stream')) {
    throw new Error('неожиданный тип файла: ' + (ctype || 'неизвестно'));
  }
  const clen = Number(r.headers.get('content-length') || 0);
  if (clen > MAX_AUDIO_BYTES) throw new Error('файл больше 50 МБ');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_AUDIO_BYTES) throw new Error('файл больше 50 МБ');
  if (buf.length < 1000) throw new Error('файл пустой');
  return buf;
}

function parseDuration(value) {
  const m = String(value || '').trim().match(/^(\d+):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function safeFilename(name) {
  let s = String(name || '').replace(/\.mp3\s*$/i, '');
  s = s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '');
  if (!s) s = 'track';
  return s.slice(0, 120) + '.mp3';
}

async function sendAudio(token, chatId, buffer, filename, meta, fields = {}) {
  const form = new FormData();
  form.set('chat_id', String(chatId));
  form.set('title', String(meta.title || '').slice(0, 64));
  form.set('performer', String(meta.artist || '').slice(0, 64));
  const duration = parseDuration(meta.duration);
  if (duration) form.set('duration', String(duration));
  if (fields.reply_to_message_id) form.set('reply_to_message_id', String(fields.reply_to_message_id));
  if (fields.message_thread_id) form.set('message_thread_id', String(fields.message_thread_id));
  form.set('audio', new Blob([buffer], { type: 'audio/mpeg' }), filename);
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
  if (message && message.message_id) out.reply_to_message_id = message.message_id;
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

  let best = null;
  try {
    best = await findBest(text);
  } catch (e) {
    console.warn('лигаудио: ошибка подбора', e && e.message || e);
  }
  if (!best) {
    await send(Object.assign({
      text: 'Не нашёл такую песню на web.ligaudio.ru.\nПопробуй написать иначе: «исполнитель — название» или просто название без лишних слов.'
    }, rf)).catch(() => null);
    return;
  }

  console.log('лигаудио: найдено —', best.artist, '—', best.title, '(score ' + best.score.toFixed(2) + ')');
  let buffer;
  try {
    buffer = await downloadAudio(best.url);
  } catch (e) {
    console.warn('лигаудио: не удалось скачать —', e && e.message || e);
    await send(Object.assign({
      text: 'Нашёл трек, но скачать его с сайта не получилось. Попробуй ещё раз или другую формулировку.'
    }, rf)).catch(() => null);
    return;
  }

  const filename = safeFilename(best.artist + ' - ' + best.title);
  const ok = await sendAudio(token, chatId, buffer, filename, best, rf);
  if (!ok) {
    await send(Object.assign({
      text: 'Нашёл трек, но Telegram не принял файл. Попробуй ещё раз чуть позже.'
    }, rf)).catch(() => null);
  }
}

// Обычный текст в личке — сразу ищем и присылаем песню.
async function handleQuery(message, { token, send }) {
  const text = String((message && message.text) || '').trim();
  if (!text) return;
  await runSearch(message, text, { token, send });
}

// /AstroAI music [исполнитель — название] — в личке и в группах.
// Без названия бот спрашивает «Название Трека?» и запоминает, кто спросил.
async function handleCommand(message, { token, send, getPromptCache }) {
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
async function handleReply(message, { token, send, getPromptCache }) {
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
  findBest, searchSite, parseResults, scoreResult, words, safeFilename, parseDuration, PROMPT
};
