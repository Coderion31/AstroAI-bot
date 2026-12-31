'use strict';

// Google Flow в headless-Chromium на Vercel: бот «как человек» работает в
// flow.google.com с куками аккаунта пользователя (env FLOW_COOKIES):
// открывает Flow, вводит промпт, жмёт генерацию и забирает готовую картинку.
// Всё в одной серверной функции (вызывается из waitUntil).

const FLOW_URL = 'https://flow.google.com/';
const COMPOSER = "div.ProseMirror, [contenteditable='true'], [role='textbox']";
const SUBMIT_BTN = "button.generate-icon-button, button[aria-label*='Start generation'], button[aria-label*='Почати створення'], button[aria-label*='Start creating'], button[aria-label*='Generate'], button[aria-label*='Сгенерировать'], button[aria-label*='Створити'], button:has-text('arrow_forward'), button[type='submit']";
const CLOSE_BTN = "button:has-text('Почати'), button:has-text('Start'), button:has-text('Начать'), button:has-text('Got it'), button:has-text('Понятно'), button:has-text('Зрозуміло'), button[aria-label='Закрити'], button[aria-label='Close'], button[aria-label='Закрыть']";
const NEW_PROJECT_BTN = "button:has-text('Новый проект'), button:has-text('Новий проєкт'), button:has-text('New project'), button:has-text('Start Creating'), button:has-text('Начать создание')";

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

function flowError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function pick(obj, ...keys) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function normalizeCookie(c) {
  if (!c || typeof c !== 'object') return null;
  const name = String(c.name ?? '').trim();
  const value = c.value === undefined || c.value === null ? '' : String(c.value);
  if (!name || name.length + value.length > 4096) return null;
  let domain = String(pick(c, 'domain') ?? '.google.com').trim() || '.google.com';
  const pathValue = String(pick(c, 'path') ?? '/').trim() || '/';
  let expires = pick(c, 'expirationDate', 'expires', 'expiration');
  if (typeof expires === 'string' && /^\d+(\.\d+)?$/.test(expires)) expires = Number(expires);
  expires = typeof expires === 'number' && Number.isFinite(expires) && expires > 0 ? Math.floor(expires) : -1;
  const httpOnly = Boolean(pick(c, 'httpOnly')) || String(pick(c, 'httpOnly')) === 'true';
  let secure = pick(c, 'secure');
  secure = secure === undefined ? true : Boolean(secure) || String(secure) === 'true';
  if (name.startsWith('__Secure-') || name.startsWith('__Host-')) secure = true;
  const ss = String(pick(c, 'sameSite') || '').toLowerCase();
  let sameSite = 'Lax';
  if (ss === 'strict') sameSite = 'Strict';
  else if (ss === 'no_restriction' || ss === 'none') sameSite = secure ? 'None' : 'Lax';
  if (sameSite === 'None' && !secure) sameSite = 'Lax';
  return { name, value, domain, path: pathValue, expires, httpOnly, secure, sameSite };
}

function dedupeCookies(list) {
  const map = new Map();
  for (const c of list) map.set(c.name + '|' + c.domain + '|' + c.path, c);
  return [...map.values()];
}

// Принимает: JSON-массив (Cookie-Editor / EditThisCookie), JSON-объект {name: value},
// Netscape cookies.txt или строку заголовка Cookie "a=b; c=d".
function parseCookies(input) {
  const raw = typeof input === 'string' ? input.replace(/^\uFEFF/, '').trim() : input;
  if (!raw) return [];
  const out = [];
  if (Array.isArray(raw)) {
    for (const c of raw) {
      const n = normalizeCookie(c);
      if (n) out.push(n);
    }
    return dedupeCookies(out);
  }
  if (typeof raw === 'object') {
    const list = Array.isArray(raw.cookies) ? raw.cookies : null;
    if (list) return parseCookies(list);
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' || typeof v === 'number') {
        const n = normalizeCookie({ name: k, value: String(v), domain: '.google.com' });
        if (n) out.push(n);
      }
    }
    return dedupeCookies(out);
  }
  const text = String(raw);
  if (text.startsWith('[') || text.startsWith('{')) {
    try { return parseCookies(JSON.parse(text)); } catch { /* не JSON — пробуем другие форматы */ }
  }
  if (text.includes('\t') && /\n/.test(text)) {
    for (let line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let httpOnly = false;
      if (line.startsWith('#HttpOnly_')) { httpOnly = true; line = line.slice('#HttpOnly_'.length); }
      else if (line.startsWith('#')) continue;
      const p = line.split('\t');
      if (p.length < 7) continue;
      const n = normalizeCookie({
        name: p[5], value: p[6], domain: p[0], path: p[2],
        secure: p[3].toUpperCase() === 'TRUE', expires: Number(p[4]) || -1, httpOnly
      });
      if (n) out.push(n);
    }
    if (out.length) return dedupeCookies(out);
  }
  for (const part of text.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const n = normalizeCookie({ name: part.slice(0, idx).trim(), value: part.slice(idx + 1).trim(), domain: '.google.com' });
    if (n) out.push(n);
  }
  return dedupeCookies(out);
}

function isPng(b) {
  return b.length > 32 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a &&
    b.subarray(12, 16).toString('ascii') === 'IHDR' && b.subarray(-8, -4).toString('ascii') === 'IEND';
}

function isJpeg(b) {
  return b.length > 16 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff &&
    b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
}

// Приводит байты к PNG/JPEG (Telegram не всегда принимает WEBP как фото).
async function ensureSupportedImage(raw, page) {
  if (!raw || !raw.length) return null;
  if (isPng(raw) || isJpeg(raw)) return raw;
  if (raw.length > 32 && raw[0] === 0x52 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x46) {
    const b64 = raw.toString('base64');
    const dataUrl = await page.evaluate(async (b64) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const blob = new Blob([arr], { type: 'image/webp' });
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        return c.toDataURL('image/png');
      } finally { URL.revokeObjectURL(url); }
    }, b64).catch(() => null);
    if (dataUrl && dataUrl.includes(',')) {
      const out = Buffer.from(dataUrl.split(',')[1], 'base64');
      if (isPng(out) || isJpeg(out)) return out;
    }
  }
  return null;
}

async function generateFlowBrowser(prompt, flow) {
  const cookies = parseCookies(flow.cookies);
  if (!cookies.length) throw flowError('AUTH', 'FLOW_COOKIES: не удалось разобрать куки');
  const timeoutMs = Math.max(60000, Number(flow.timeoutMs) || 240000);
  const deadline = Date.now() + timeoutMs;
  const remain = (min, cap = Infinity) => Math.max(min, Math.min(cap, deadline - Date.now()));

  const pw = require('playwright-core');
  const chromiumMod = await import('@sparticuz/chromium');
  const sparticuz = chromiumMod.default || chromiumMod;
  const executablePath = await sparticuz.executablePath();
  const browser = await pw.chromium.launch({
    executablePath,
    args: [...(sparticuz.args || []), '--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage', '--lang=ru-RU,ru'],
    headless: true,
    ignoreDefaultArgs: ['--enable-automation']
  });

  try {
    const context = await browser.newContext({
      userAgent: UA,
      viewport: { width: 1440, height: 900 },
      locale: 'ru-RU',
      timezoneId: 'Europe/Moscow',
      extraHTTPHeaders: {
        'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
        'sec-ch-ua': '"Chromium";v="143", "Not A(Brand";v="24", "Google Chrome";v="143"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"'
      }
    });
    await context.addCookies(cookies);
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      if (!window.chrome) window.chrome = {};
      window.chrome.runtime = window.chrome.runtime || {};
    });
    const page = await context.newPage();

    const ensureAuthed = () => {
      const u = page.url();
      if (u.includes('accounts.google.com') || u.includes('flow.google.com/about')) {
        throw flowError('AUTH', 'Flow: Google требует вход (куки не приняты или истекли)');
      }
    };

    let quotaHit = false;
    const captured = [];
    page.on('response', (resp) => {
      (async () => {
        try {
          const url = resp.url();
          if (resp.status() === 429) { quotaHit = true; return; }
          if (resp.status() === 200 && (url.includes('flow-content.google/image') || url.includes('flow.google.com/asb'))) {
            const body = await resp.body().catch(() => null);
            if (body && body.length > 20000) captured.push({ url, body });
          }
        } catch { /* ответ мог быть прерван */ }
      })();
    });

    await page.goto(FLOW_URL, { waitUntil: 'domcontentloaded', timeout: Math.min(45000, remain(10000)) });
    await page.waitForTimeout(2500);
    ensureAuthed();

    const composer = page.locator(COMPOSER).first();
    let hasComposer = await composer.isVisible().catch(() => false);
    if (!hasComposer) {
      for (let i = 0; i < 2; i++) {
        const btn = page.locator(CLOSE_BTN).first();
        if (await btn.count().catch(() => 0)) {
          await btn.click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(900);
        }
      }
      hasComposer = await composer.isVisible().catch(() => false);
    }
    if (!hasComposer) {
      const prj = page.locator("a[href*='/project/']").first();
      if (await prj.count().catch(() => 0)) {
        const href = await prj.getAttribute('href').catch(() => '') || '';
        const clean = href.split('/tools')[0];
        if (clean) {
          const target = clean.startsWith('http') ? clean : 'https://flow.google.com' + clean;
          await page.goto(target, { waitUntil: 'domcontentloaded', timeout: Math.min(35000, remain(10000)) });
          await page.waitForTimeout(3500);
        }
      } else {
        const newPrj = page.locator(NEW_PROJECT_BTN).first();
        if (await newPrj.count().catch(() => 0)) {
          await newPrj.click({ timeout: 4000 }).catch(() => {});
          await page.waitForTimeout(4000);
        }
      }
      const modal = page.locator(CLOSE_BTN).first();
      if (await modal.count().catch(() => 0)) {
        await modal.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(900);
      }
    }
    ensureAuthed();

    await composer.waitFor({ state: 'visible', timeout: Math.min(15000, remain(5000)) }).catch(() => {});
    if (!(await composer.count().catch(() => 0))) {
      throw flowError('AUTH', 'Flow: поле ввода не найдено — вероятно, куки не подошли или нужен вход');
    }

    // Ввод промпта «по-человечески»: клик, очистка, посимвольный набор с задержкой.
    await composer.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(350 + Math.floor(Math.random() * 350));
    await page.keyboard.press('Control+A').catch(() => {});
    await page.keyboard.press('Backspace').catch(() => {});
    await page.keyboard.type(prompt, { delay: 30 + Math.floor(Math.random() * 30) });
    await page.waitForTimeout(800 + Math.floor(Math.random() * 400));

    const initialSrcs = await page.evaluate(() => Array.from(document.querySelectorAll('img'))
      .filter(i => i.src && (i.src.includes('flow-content.google') || i.src.includes('/asb/')))
      .map(i => i.src)).catch(() => []);
    const initialList = Array.isArray(initialSrcs) ? initialSrcs : [];
    const initialSet = new Set(initialList);
    captured.length = 0;

    const submit = page.locator(SUBMIT_BTN).first();
    if (await submit.count().catch(() => 0)) {
      const cls = await submit.getAttribute('class').catch(() => '') || '';
      const dis = await submit.getAttribute('disabled').catch(() => null);
      if (cls.includes('mat-button-disabled') || dis !== null) {
        await page.keyboard.press('Enter');
      } else {
        await page.waitForTimeout(250 + Math.floor(Math.random() * 450));
        await submit.click({ timeout: 3000 }).catch(async () => { await page.keyboard.press('Enter'); });
      }
    } else {
      await page.keyboard.press('Enter');
    }
    await page.waitForTimeout(2000);
    if (quotaHit) throw flowError('QUOTA', 'Flow: лимит запросов (HTTP 429)');

    let bytes = null;
    while (Date.now() < deadline - 8000) {
      await page.waitForTimeout(3000);
      if (quotaHit) throw flowError('QUOTA', 'Flow: лимит запросов (HTTP 429)');

      // Способ 1: перехват ответа с картинкой из сети.
      const fresh = captured.find(c => !initialSet.has(c.url));
      if (fresh) {
        await page.waitForTimeout(700);
        bytes = await ensureSupportedImage(fresh.body, page);
        if (bytes) break;
      }

      // Способ 2: новые картинки в DOM (экспорт через canvas или fetch со страницы).
      const items = await page.evaluate(async (initial) => {
        const set = new Set(initial);
        const imgs = Array.from(document.querySelectorAll('img'))
          .filter(i => i.complete && i.naturalWidth > 200 && i.src &&
            (i.src.includes('flow-content.google') || i.src.includes('/asb/')) && !set.has(i.src));
        const out = [];
        for (const img of imgs.slice(0, 4)) {
          let dataUrl = null;
          try {
            const c = document.createElement('canvas');
            c.width = img.naturalWidth;
            c.height = img.naturalHeight;
            c.getContext('2d').drawImage(img, 0, 0);
            dataUrl = c.toDataURL('image/png');
          } catch { /* canvas может быть испорчен CORS */ }
          if (!dataUrl) {
            try {
              const r = await fetch(img.src, { credentials: 'include' });
              if (r.ok) {
                const b = await r.blob();
                dataUrl = await new Promise(res => {
                  const fr = new FileReader();
                  fr.onloadend = () => res(fr.result);
                  fr.readAsDataURL(b);
                });
              }
            } catch { /* игнорируем */ }
          }
          if (dataUrl && typeof dataUrl === 'string' && dataUrl.includes(',')) out.push({ src: img.src, dataUrl });
        }
        return out;
      }, initialList).catch(() => []);
      if (Array.isArray(items) && items.length) {
        const raw = Buffer.from(String(items[0].dataUrl).split(',')[1] || '', 'base64');
        bytes = await ensureSupportedImage(raw, page);
        if (bytes) break;
      }
    }
    if (!bytes) throw flowError('TIMEOUT', 'Flow: картинка не появилась за отведённое время');

    const mime = isPng(bytes) ? 'image/png' : 'image/jpeg';
    return { bytes, mime, filename: mime === 'image/png' ? 'image.png' : 'image.jpg' };
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { parseCookies, generateFlowBrowser };
