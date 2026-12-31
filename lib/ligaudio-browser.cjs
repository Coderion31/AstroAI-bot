'use strict';

// Запасной доступ к web.ligaudio.ru через headless Chromium на Vercel.
// С датацентровых IP сайт отвечает HTTP 498 со страницей JS-проверки «Проверка…»;
// реальный браузер проходит проверку и получает куки, после чего можно искать
// треки и скачивать mp3.

const SITE = 'https://web.ligaudio.ru';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

function isChallengePage(html, title) {
  const head = String(html || '').slice(0, 3000);
  return /<title>\s*Проверка/i.test(head) || /Проверка…/.test(head) || /Checking your browser|Just a moment/i.test(title || '');
}

async function createBrowserClient({ parseResults }) {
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
  const context = await browser.newContext({
    userAgent: UA,
    locale: 'ru-RU',
    viewport: { width: 1366, height: 850 },
    extraHTTPHeaders: { 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' }
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    if (!window.chrome) window.chrome = {};
    window.chrome.runtime = window.chrome.runtime || {};
  });
  const page = await context.newPage();

  let started = false;
  async function waitChallengePassed(maxMs) {
    const until = Date.now() + maxMs;
    while (Date.now() < until) {
      await page.waitForTimeout(600);
      const html = await page.content().catch(() => '');
      const title = await page.title().catch(() => '');
      if (!isChallengePage(html, title)) return true;
    }
    return false;
  }

  async function ensureStarted() {
    if (started) return;
    await page.goto(SITE + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitChallengePassed(20000);
    started = true;
  }

  async function searchSite(query) {
    const q = String(query || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!q) return [];
    await ensureStarted();
    const encoded = q.split(' ').map(encodeURIComponent).join('+');
    await page.goto(SITE + '/mp3/' + encoded, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const until = Date.now() + 20000;
    let html = '';
    while (Date.now() < until) {
      await page.waitForTimeout(700);
      html = await page.content().catch(() => '');
      if (html.includes('class="item"') || html.includes('class="down"')) break;
      const title = await page.title().catch(() => '');
      if (!isChallengePage(html, title)) {
        // Проверка пройдена, но выдачи может не быть — подождём немного ещё
      }
    }
    html = await page.content().catch(() => '');
    if (isChallengePage(html, await page.title().catch(() => ''))) {
      const title = await page.title().catch(() => '');
      const txt = await page.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');
      const scripts = await page.evaluate(() => Array.from(document.scripts).map(s => s.src || (s.textContent || '').slice(0, 600))).catch(() => []);
      throw new Error('лигаудио: JS-проверка не пройдена в браузере (title=' + title + '; text=' + String(txt).replace(/\s+/g, ' ').slice(0, 300) + '; scripts=' + JSON.stringify(scripts).slice(0, 1200) + ')');
    }
    return typeof parseResults === 'function' ? parseResults(html) : [];
  }

  async function download(url) {
    await ensureStarted();
    const cookies = await context.cookies();
    const cookieHeader = cookies.map(c => c.name + '=' + c.value).join('; ');
    const headers = { 'User-Agent': UA, Referer: SITE + '/', Cookie: cookieHeader };
    // 1) Обычный fetch с куками, полученными браузером
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(90000) });
      if (r.ok) {
        const ctype = (r.headers.get('content-type') || '').toLowerCase();
        if (ctype.includes('audio') || ctype.includes('octet-stream')) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length >= 1000) return buf;
        } else await r.body?.cancel?.().catch(() => {});
      }
    } catch { /* пробуем через страницу */ }
    // 2) Скачивание из самой страницы (с её куками и заголовками)
    const b64 = await page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: 'include' });
      if (!r.ok) return null;
      const ab = await r.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(bin);
    }, url).catch(() => null);
    if (b64) return Buffer.from(b64, 'base64');
    throw new Error('лигаудио: браузер не смог скачать файл');
  }

  async function close() {
    await browser.close().catch(() => {});
  }

  return { searchSite, download, close };
}

module.exports = { createBrowserClient, isChallengePage };
