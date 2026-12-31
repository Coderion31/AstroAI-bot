'use strict';

// /AstroAI Pictures — генерация картинок.
// Если компьютер пользователя в сети (по адресу PC_IMAGE_URL или из файла
// pc-bridge.json отвечает мост pc_bridge.py), генерация идёт через него:
// мост сам генерирует SD Turbo на ПК и присылает фото в Telegram. Иначе —
// бесплатный SANA (Pollinations), как было раньше. Видео и Edit не подключены.

const { createHash } = require('node:crypto');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PROMPT = 500;
const CLASSIC = 'https://image.pollinations.ai/prompt/';
const PC_BRIDGE_FILE = 'https://raw.githubusercontent.com/Coderion31/AstroAI-bot/main/pc-bridge.json';
const PC_BRIDGE_HEADERS = { 'bypass-tunnel-reminder': '1', 'User-Agent': 'AstroAI-bot/1.0' };

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function command(message, botUsername = 'AstroAI_1324bot') {
  const match = String(message?.text ?? message?.caption ?? '').trim()
    .match(/^\/astroai(?:@([a-z0-9_]+))?\s+(pictures?|video|edit)(?:\s+([\s\S]+))?$/i);
  if (!match || (match[1] && match[1].toLowerCase() !== String(botUsername).toLowerCase())) return null;
  return { kind: match[2].toLowerCase().replace(/^picture$/, 'pictures'), prompt: (match[3] || '').trim() };
}

function replyFields(message) {
  return {
    ...(message.is_topic_message && Number.isSafeInteger(message.message_thread_id) && message.message_thread_id > 0
      ? { message_thread_id: message.message_thread_id } : {}),
    ...(Number.isSafeInteger(message.message_id) && message.message_id > 0
      ? { reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } } : {})
  };
}

function retrySeconds(value, now = Date.now()) {
  const raw = String(value || '').trim();
  const delay = /^\d+$/.test(raw) ? Number(raw) : Math.ceil((Date.parse(raw) - now) / 1000);
  return Number.isFinite(delay) ? Math.max(45, Math.ceil(delay)) : 45;
}

function pngBlob(bytes) {
  const ok = bytes.length > 32 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.subarray(12, 16).toString('ascii') === 'IHDR' &&
    bytes.subarray(-8, -4).toString('ascii') === 'IEND';
  if (!ok) throw new Error('signature');
  return { blob: new Blob([bytes], { type: 'image/png' }), filename: 'image.png' };
}

async function readImage(response) {
  const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png'].includes(mime)) throw new Error('mime');
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_IMAGE_BYTES)) throw new Error('size');
  if (!response.body) throw new Error('body');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_IMAGE_BYTES) throw new Error('size');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks, length);
  const jpeg = mime === 'image/jpeg' && length > 16 &&
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) &&
    bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]));
  if (jpeg) return { blob: new Blob([bytes], { type: mime }), filename: 'image.jpg' };
  if (mime === 'image/png') {
    const ok = length > 32 &&
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.subarray(12, 16).toString('ascii') === 'IHDR' &&
      bytes.subarray(-8, -4).toString('ascii') === 'IEND';
    if (ok) return { blob: new Blob([bytes], { type: mime }), filename: 'image.png' };
  }
  throw new Error('signature');
}

async function generateClassic(prompt, fetcher = fetch) {
  const url = new URL(CLASSIC + encodeURIComponent(prompt));
  url.search = new URLSearchParams({ width: '768', height: '768' }).toString();
  const response = await fetcher(url.href, {
    method: 'GET', headers: { Accept: 'image/png, image/jpeg' },
    redirect: 'error', signal: AbortSignal.timeout(25000)
  });
  if (response.status === 429) {
    await response.body?.cancel().catch(() => {});
    return { wait: retrySeconds(response.headers.get('retry-after')) };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { unavailable: true };
  }
  return readImage(response);
}

// Адрес моста ПК: из PC_IMAGE_URL (если задан в env) или из файла pc-bridge.json
// в репозитории (его обновляет туннель на ПК при каждом запуске).
async function discoverPcUrl(fetcher = fetch) {
  try {
    const r = await fetcher(PC_BRIDGE_FILE + '?ts=' + Date.now(), {
      cache: 'no-store', headers: { 'User-Agent': 'AstroAI-bot/1.0' }, signal: AbortSignal.timeout(4000)
    });
    if (!r.ok) return '';
    const j = await r.json();
    const url = j && typeof j.url === 'string' ? j.url.trim() : '';
    return /^https:\/\/[a-z0-9.-]+$/i.test(url) ? url : '';
  } catch { return ''; }
}

// Заявка на генерацию через мост ПК: POST /generate с ключом sha256(bot_token).
// Мост отвечает 202 и дальше сам генерирует SD Turbo и присылает фото в чат.
async function requestPcBridge(prompt, message, pcUrl, token, fetcher = fetch) {
  const base = String(pcUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('pc url not set');
  const key = createHash('sha256').update(String(token)).digest('hex');
  const payload = { prompt, chat_id: message.chat.id };
  if (Number.isSafeInteger(message.message_id)) payload.message_id = message.message_id;
  if (message.is_topic_message && Number.isSafeInteger(message.message_thread_id)) payload.message_thread_id = message.message_thread_id;
  const r = await fetcher(base + '/generate', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json', 'X-Bridge-Key': key }, PC_BRIDGE_HEADERS),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error('bridge http ' + r.status);
  const j = await r.json().catch(() => null);
  if (!j || j.ok !== true) throw new Error('bridge refused');
  return true;
}

async function sendPhoto(fetcher, token, message, result, prompt, fields) {
  const form = new FormData();
  form.set('chat_id', String(message.chat.id));
  const caption = '🎨 ' + prompt;
  form.set('caption', caption.length <= 1024 ? caption : caption.slice(0, 1023).replace(/[\uD800-\uDBFF]$/, '') + '…');
  if (fields.message_thread_id) form.set('message_thread_id', String(fields.message_thread_id));
  if (fields.reply_parameters) form.set('reply_parameters', JSON.stringify(fields.reply_parameters));
  form.set('photo', result.blob, result.filename);
  try {
    const response = await fetcher('https://api.telegram.org/bot' + token + '/sendPhoto', {
      method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    return response.ok && data?.ok === true;
  } catch {
    return false;
  }
}

async function handleMedia(message, { send, token, fetcher = fetch, botUsername, pcUrl, logger = console }) {
  const parsed = command(message, botUsername);
  if (!parsed) return false;
  const { kind, prompt } = parsed;
  const fields = replyFields(message);
  const say = async text => send({ ...fields, text });
  if (kind === 'video' || kind === 'edit') {
    await say(kind === 'video'
      ? '🎬 Бесплатный видеогенератор пока не подключён. Команда не запускает платную генерацию.'
      : '✏️ Бесплатный редактор изображений пока не подключён. Фото не скачивается и не отправляется сервисам.');
    return true;
  }
  if (!prompt) {
    await say(
      '🎨 <b>AstroAI Pictures</b>\n\n' +
      '<code>/AstroAI Pictures кот в шляпе</code>\n\n' +
      'Генерирую SD Turbo на моём компьютере, если он в сети; иначе — бесплатный SANA (до 768×768). ' +
      'Описание передаётся генератору; не отправляй личные данные.'
    );
    return true;
  }
  if ([...prompt].length > MAX_PROMPT) {
    await say('🎨 Сократи описание до 500 символов.');
    return true;
  }
  await say('🎨 Генерирую картинку… Это может занять до пары минут.').catch(() => {});

  // 1) Компьютер пользователя (SD Turbo), если он в сети: мост сам сгенерирует и пришлёт фото.
  let pc = (pcUrl || '').trim();
  if (!pc) pc = await discoverPcUrl(fetcher);
  if (pc) {
    try {
      await requestPcBridge(prompt, message, pc, token, fetcher);
      return true;
    } catch (e) {
      logger.warn('Pictures: SD Turbo на ПК недоступен (' + (e && e.message || e) + ') — пробую SANA');
    }
  }
  // 2) Запасной бесплатный SANA.
  let result;
  try {
    result = await generateClassic(prompt, fetcher);
  } catch {
    await say('⚠️ Генератор недоступен или вернул неверное изображение. Попробуй позже; автоматических повторов нет.');
    return true;
  }
  if (result.wait !== undefined) {
    await say('⏳ Лимит бесплатного генератора. Повтори команду не раньше чем через ' + result.wait + ' сек.');
    return true;
  }
  if (result.unavailable) {
    await say('⚠️ Компьютер с SD Turbo не в сети, и бесплатный генератор временно недоступен. Попробуй позже. Платная генерация не запускалась.');
    return true;
  }
  const sent = await sendPhoto(fetcher, token, message, result, prompt, fields);
  if (!sent) {
    await say('⚠️ Генератор вернул изображение, но Telegram не смог его отправить. Попробуй позже.');
  }
  return true;
}

module.exports = { command, handleMedia, generateClassic, discoverPcUrl, requestPcBridge, readImage, retrySeconds };
