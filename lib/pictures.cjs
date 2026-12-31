'use strict';

// /AstroAI Pictures — генерация картинок.
// Основной генератор — Google Flow: режим 1 — headless-браузер на Vercel с куками
// аккаунта (env FLOW_COOKIES, lib/flow-browser.cjs); режим 2 — REST API useapi.net
// (env USEAPI_TOKEN). Если Flow не настроен или недоступен — запасной бесплатный
// SANA (Pollinations). Видео и Edit не подключены.

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PROMPT = 500;
const CLASSIC = 'https://image.pollinations.ai/prompt/';
const FLOW_API = 'https://api.useapi.net/v1/google-flow/images';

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

function blobFromBytes(bytes) {
  const png = bytes.length > 32 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.subarray(12, 16).toString('ascii') === 'IHDR' &&
    bytes.subarray(-8, -4).toString('ascii') === 'IEND';
  if (png) return { blob: new Blob([bytes], { type: 'image/png' }), filename: 'image.png' };
  const jpeg = bytes.length > 16 &&
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) &&
    bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]));
  if (jpeg) return { blob: new Blob([bytes], { type: 'image/jpeg' }), filename: 'image.jpg' };
  throw new Error('signature');
}

// Генерация через Google Flow (REST API useapi.net): POST /images, модель Nano Banana.
// Ответ приходит после генерации (10–20 с) с готовой ссылкой fifeUrl (или encodedImage).
async function generateFlow(prompt, flow, fetcher = fetch) {
  const body = {
    prompt,
    model: flow.model || 'nano-banana-2-lite',
    aspectRatio: flow.aspectRatio || '1:1',
    count: 1
  };
  if (flow.email) body.email = flow.email;
  const r = await fetcher(FLOW_API, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + flow.apiToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(50000)
  });
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    const detail = j && (j.error || j.message) ? ': ' + String(j.error || j.message).slice(0, 200) : '';
    throw new Error('flow http ' + r.status + detail);
  }
  const j = await r.json();
  const item = Array.isArray(j.media) && j.media[0] ? j.media[0] : null;
  const gen = item && item.image && item.image.generatedImage ? item.image.generatedImage : {};
  if (gen.fifeUrl) {
    const img = await fetcher(gen.fifeUrl, {
      method: 'GET', headers: { Accept: 'image/png, image/jpeg, image/*' },
      signal: AbortSignal.timeout(20000)
    });
    if (!img.ok) {
      await img.body?.cancel().catch(() => {});
      throw new Error('flow download ' + img.status);
    }
    return readImage(img);
  }
  const encoded = gen.encodedImage || (item && item.encodedImage) || j.encodedImage;
  if (typeof encoded === 'string' && encoded) {
    const raw = encoded.replace(/^data:image\/[a-z+]+;base64,/i, '');
    return blobFromBytes(Buffer.from(raw, 'base64'));
  }
  throw new Error('flow: no image in response');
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

async function handleMedia(message, { send, token, fetcher = fetch, botUsername, flow, generateFlowBrowser: flowBrowserImpl }) {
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
      (flow && (flow.cookies || flow.apiToken)
        ? 'Рисую через Google Flow. '
        : 'Рисую бесплатным SANA (до 768×768). ') +
      'Описание передаётся генератору; не отправляй личные данные.'
    );
    return true;
  }
  if ([...prompt].length > MAX_PROMPT) {
    await say('🎨 Сократи описание до 500 символов.');
    return true;
  }
  await say('🎨 Генерирую картинку… Это может занять до пары минут.').catch(() => {});

  // 1) Google Flow: браузер с куками аккаунта (FLOW_COOKIES) или API useapi.net (USEAPI_TOKEN).
  if (flow && (flow.cookies || flow.apiToken)) {
    try {
      let flowResult;
      if (flow.cookies) {
        const impl = flowBrowserImpl || (async (p, f) => {
          const mod = require('./flow-browser.cjs');
          const r = await mod.generateFlowBrowser(p, f);
          return { blob: new Blob([r.bytes], { type: r.mime }), filename: r.filename };
        });
        flowResult = await impl(prompt, flow);
      } else {
        flowResult = await generateFlow(prompt, flow, fetcher);
      }
      const flowSent = await sendPhoto(fetcher, token, message, flowResult, prompt, fields);
      if (!flowSent) await say('⚠️ Генератор вернул изображение, но Telegram не смог его отправить. Попробуй позже.');
      return true;
    } catch (e) {
      console.warn('Pictures: Google Flow недоступен (' + ((e && e.message) || e) + ') — пробую SANA');
      if (e && e.code === 'AUTH') await say('⚠️ Google Flow: сессия не принята (нужен вход) — рисую через запасной генератор.').catch(() => {});
      else if (e && e.code === 'QUOTA') await say('⚠️ Google Flow: исчерпан лимит — рисую через запасной генератор.').catch(() => {});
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
    await say('⚠️ Бесплатный генератор временно недоступен. Попробуй позже. Платная генерация не запускалась.');
    return true;
  }
  const sent = await sendPhoto(fetcher, token, message, result, prompt, fields);
  if (!sent) {
    await say('⚠️ Генератор вернул изображение, но Telegram не смог его отправить. Попробуй позже.');
  }
  return true;
}

module.exports = { command, handleMedia, generateClassic, generateFlow, readImage, retrySeconds };
