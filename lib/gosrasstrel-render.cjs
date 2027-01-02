"use strict";

// Генерация шуточного талона через сайт https://gosrasstrel-test.web.app/.
// Сайт рисует талон в браузере (window.GR.renderTicket), поэтому открываем его
// в headless Chromium и забираем готовый PNG из canvas.

const fs = require("node:fs");
const SITE_URL = "https://gosrasstrel-test.web.app/";
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

function localBrowserPath() {
  if (process.env.GOSRASTREL_BROWSER_PATH && fs.existsSync(process.env.GOSRASTREL_BROWSER_PATH)) {
    return process.env.GOSRASTREL_BROWSER_PATH;
  }
  const candidates = [
    process.env.PROGRAMFILES && process.env.PROGRAMFILES + "\\Google\\Chrome\\Application\\chrome.exe",
    process.env["PROGRAMFILES(X86)"] && process.env["PROGRAMFILES(X86)"] + "\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA && process.env.LOCALAPPDATA + "\\Google\\Chrome\\Application\\chrome.exe",
    process.env["PROGRAMFILES(X86)"] && process.env["PROGRAMFILES(X86)"] + "\\Microsoft\\Edge\\Application\\msedge.exe",
    process.env.PROGRAMFILES && process.env.PROGRAMFILES + "\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate)) || "";
}

async function launchBrowser() {
  const pw = require("playwright-core");
  const args = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--lang=ru-RU,ru"];
  let executablePath = "";
  if (process.platform === "linux" && !process.env.GOSRASTREL_BROWSER_PATH) {
    try {
      const chromiumMod = await import("@sparticuz/chromium");
      const sparticuz = chromiumMod.default || chromiumMod;
      executablePath = await sparticuz.executablePath();
      if (Array.isArray(sparticuz.args)) args.unshift(...sparticuz.args);
    } catch { /* попробуем локальный браузер */ }
  }
  if (!executablePath) executablePath = localBrowserPath();
  const options = { headless: true, args };
  if (executablePath) options.executablePath = executablePath;
  return pw.chromium.launch(options);
}

function cleanText(value, max) {
  return String(value || "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

async function renderTicket(input = {}) {
  const name = cleanText(input.name, 28) || "Гражданин без очереди";
  const reason = cleanText(input.reason, 120);
  const day = Math.min(31, Math.max(1, Math.trunc(Number(input.day) || 1)));
  const time = cleanText(input.time, 5) || "00:01";
  let photoDataUrl = "";
  if (input.photo && input.photo.buffer) {
    const buffer = Buffer.isBuffer(input.photo.buffer) ? input.photo.buffer : Buffer.from(input.photo.buffer);
    if (!buffer.length) throw Object.assign(new Error("PHOTO_INVALID"), { code: "PHOTO_INVALID" });
    if (buffer.length > MAX_PHOTO_BYTES) throw Object.assign(new Error("PHOTO_SIZE"), { code: "PHOTO_SIZE" });
    const mime = cleanText(input.photo.mimeType, 40) || "image/jpeg";
    if (!/^image\/(jpeg|png|webp)$/i.test(mime)) throw Object.assign(new Error("PHOTO_TYPE"), { code: "PHOTO_TYPE" });
    photoDataUrl = "data:" + mime + ";base64," + buffer.toString("base64");
  }

  const browser = await launchBrowser();
  let context = null;
  try {
    context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "ru-RU",
      timezoneId: "Europe/Moscow"
    });
    await context.route(/mc\.yandex\.ru|metrika/, route => route.abort());
    const page = await context.newPage();
    await page.goto(SITE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForFunction(
      () => window.GR && typeof window.GR.renderTicket === "function" && document.getElementById("nameInput"),
      null,
      { timeout: 20000 }
    );
    await page.evaluate(() => document.fonts && document.fonts.ready ? document.fonts.ready : null);
    const ticket = await page.evaluate(async ({ name, reason, day, time, photoDataUrl }) => {
      const GR = window.GR;
      const make = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
      const rand = () => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; };
      const randBytes = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; };
      const code = GR.newCode(randBytes);
      const num = GR.newNumber(rand);
      const personal = GR.personal(code);
      const hero = Math.floor(rand() * GR.HEROES.length);
      const date = day + " января 2027";
      const data = {
        draft: false,
        number: num.number,
        lucky: num.lucky,
        code,
        ...personal,
        hero,
        name,
        city: "",
        reason,
        date,
        time,
        ahead: GR.aheadCount(Date.now()),
        wait: personal.wait,
        window: personal.window,
        created: Date.now(),
        v: 3
      };
      let photoCanvas = null;
      if (photoDataUrl) {
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error("PHOTO_INVALID"));
          im.src = photoDataUrl;
        });
        if (!img.width || !img.height) throw new Error("PHOTO_INVALID");
        photoCanvas = GR.processPhoto(make, img, { zoom: 1, x: 0, y: -0.15, style: "doc", w: 600, h: 800 });
      }
      const canvas = GR.renderTicket(make, data, photoCanvas, "post");
      const dataUrl = canvas.toDataURL("image/png");
      if (!dataUrl || !dataUrl.startsWith("data:image/png;base64,")) throw new Error("RENDER_FAILED");
      return {
        dataUrl,
        number: data.number,
        hero: data.hero,
        heroName: (GR.HEROES[data.hero] || {}).name || "",
        reason: data.reason,
        date: data.date,
        time: data.time,
        window: data.window,
        code: data.code
      };
    }, { name, reason, day, time, photoDataUrl });

    const buffer = Buffer.from(ticket.dataUrl.split(",")[1] || "", "base64");
    if (buffer.length < 1000 || buffer.subarray(1, 4).toString("ascii") !== "PNG") {
      throw new Error("RENDER_FAILED");
    }
    const safeNumber = String(ticket.number || "talon").replace(/[^0-9A-Za-zА-Яа-я-]/g, "");
    return {
      buffer,
      filename: "gosrasstrel-" + (safeNumber || "talon") + ".png",
      number: ticket.number,
      hero: ticket.heroName,
      reason: ticket.reason,
      date: ticket.date,
      time: ticket.time,
      window: ticket.window,
      code: ticket.code
    };
  } catch (error) {
    if (error && error.code) throw error;
    const message = String(error && error.message || error || "");
    if (message.includes("PHOTO_INVALID")) throw Object.assign(new Error("PHOTO_INVALID"), { code: "PHOTO_INVALID" });
    throw error;
  } finally {
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

module.exports = { renderTicket, SITE_URL, MAX_PHOTO_BYTES };
