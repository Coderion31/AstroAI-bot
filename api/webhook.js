import { createHash } from "node:crypto";
import { getCache, waitUntil } from "@vercel/functions";
import gintModule from "../lib/gint.cjs";
import ligaudioModule from "../lib/ligaudio.cjs";
import picturesModule from "../lib/pictures.cjs";
import astroSearchModule from "../lib/astro-search.cjs";
import talkModule from "../lib/talk.cjs";
import gamesModule from "../lib/games.cjs";
import userIdModule from "../lib/user-id.cjs";
import gosrasstrelModule from "../lib/gosrasstrel.cjs";
import adminPunishModule from "../lib/admin-punish.cjs";
import modState from "../lib/mod-state.cjs";
import { isAnonymousGroupAdmin } from "../lib/anonymous-admin.cjs";
const { createModerationStore, BotStateError } = modState;

// Генерация картинки (Google Flow в headless-браузере / SANA) идёт в waitUntil —
// даём функции до 300 с (максимум Fluid Compute на Hobby).
export const config = { maxDuration: 300 };

// Генерация картинок временно выключена: команда не показывается в справке и не реагирует.
const PICTURES_ENABLED = false;

// ============================================================
// /AstroAI Calculator: безопасный калькулятор с пошаговым решением
// Собственный парсер без eval — ничего не выполняется кроме арифметики.
// ============================================================
var CALC_SUPERSCRIPTS = { "\u2070": "0", "\u00B9": "1", "\u00B2": "2", "\u00B3": "3", "\u2074": "4", "\u2075": "5", "\u2076": "6", "\u2077": "7", "\u2078": "8", "\u2079": "9" };
  var CALC_ROOT_GLYPHS = { "\u221A": 2, "\u221B": 3, "\u221C": 4 };
  var CALC_OP_GLYPHS = { "\u00D7": "*", "\u00F7": "/", "\u2212": "-" };

  function calcTokenize(src) {
    const tokens = [];
    const s = String(src);
    let i = 0;

    function pushSuperscripts() {
      // Надстрочная степень сразу после числа/скобки: 5², (2+3)², 10⁻²
      while (i < s.length && (CALC_SUPERSCRIPTS[s[i]] !== undefined || s[i] === "\u207B")) {
        tokens.push({ type: "op", value: "^" });
        if (s[i] === "\u207B") { tokens.push({ type: "op", value: "-" }); i++; }
        let p = "";
        while (i < s.length && CALC_SUPERSCRIPTS[s[i]] !== undefined) { p += CALC_SUPERSCRIPTS[s[i]]; i++; }
        if (!p) throw new Error("Неправильная надстрочная степень");
        tokens.push({ type: "num", value: parseFloat(p), raw: p });
      }
    }

    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (/[0-9.]/.test(c)) {
        if (c === "." && !/[0-9]/.test(s[i + 1] || "")) throw new Error("Точка должна быть частью числа");
        let raw = "";
        let hasDot = false;
        while (i < s.length) {
          const ch = s[i];
          if (/[0-9]/.test(ch)) { raw += ch; i++; }
          else if ((ch === "." || ch === ",") && !hasDot && /[0-9]/.test(s[i + 1] || "")) { raw += "."; hasDot = true; i++; }
          else break;
        }
        // Число сразу перед знаком корня (или перед надстрочной степенью + корнем) — степень корня: 3√27, ³√27
        let j = i;
        let sup = "";
        while (j < s.length && CALC_SUPERSCRIPTS[s[j]] !== undefined) { sup += CALC_SUPERSCRIPTS[s[j]]; j++; }
        const nextR = s[j];
        if (nextR && CALC_ROOT_GLYPHS[nextR] !== undefined) {
          const deg = sup ? parseFloat(sup) : parseFloat(raw);
          tokens.push({ type: "root", degree: deg, glyph: nextR });
          i = j + 1;
          continue;
        }
        // Обычное число; надстрочные после — степень
        tokens.push({ type: "num", value: parseFloat(raw), raw: raw });
        if (sup) i = j - sup.length; // откат, чтобы pushSuperscripts прочитал их как степень
        else i = j;
        pushSuperscripts();
        continue;
      }
      // Надстрочная цифра в начале выражения — степень корня: ³√27
      if (CALC_SUPERSCRIPTS[c] !== undefined) {
        let sup = "";
        let k = i;
        while (k < s.length && CALC_SUPERSCRIPTS[s[k]] !== undefined) { sup += CALC_SUPERSCRIPTS[s[k]]; k++; }
        const nextR = s[k];
        if (nextR && CALC_ROOT_GLYPHS[nextR] !== undefined) {
          tokens.push({ type: "root", degree: parseFloat(sup), glyph: nextR });
          i = k + 1;
          continue;
        }
        throw new Error("Надстрочная цифра без числа — используй обычное число: 2² или ³√27");
      }
      if (CALC_ROOT_GLYPHS[c] !== undefined) {
        const degree = CALC_ROOT_GLYPHS[c];
        tokens.push({ type: "id", value: degree === 2 ? "sqrt" : degree === 3 ? "cbrt" : "root4" });
        i++;
        continue;
      }
      if (c === "π" || c === "П") { tokens.push({ type: "id", value: "pi" }); i++; continue; }
      if (/[a-zA-Zа-яА-Я_]/.test(c)) {
        let j = i;
        while (j < s.length && /[a-zA-Zа-яА-Я_0-9]/.test(s[j])) j++;
        tokens.push({ type: "id", value: s.slice(i, j) });
        i = j;
        continue;
      }
      if ("+-*/^%!(),=?".indexOf(c) !== -1 || CALC_OP_GLYPHS[c] !== undefined) {
        if (c === "*" && s[i + 1] === "*") { tokens.push({ type: "op", value: "^" }); i += 2; continue; }
        const op = CALC_OP_GLYPHS[c] || c;
        if (op === "+" || op === "-" || op === "*" || op === "/" || op === "^" || op === "%" || op === "!") tokens.push({ type: "op", value: op });
        else if (op === "(") tokens.push({ type: "lparen", value: op });
        else if (op === ")") { tokens.push({ type: "rparen", value: op }); i++; pushSuperscripts(); continue; }
        else if (op === "=" || op === "?") { tokens.push({ type: "eof", value: "" }); i = s.length; continue; }
        else throw new Error("Запятая допустима только внутри числа (например 2,5)");
        i++;
        continue;
      }
      throw new Error("Непонятный символ: «" + c + "»");
    }
    tokens.push({ type: "eof", value: "" });
    return tokens;
  }

function calcParse(src) {
  const tokens = calcTokenize(src);
  let pos = 0;
  function peek() { return tokens[pos]; }
  function next() { return tokens[pos++]; }
  function eat(t) {
    const tok = next();
    if (tok.type !== t) throw new Error("Ожидалось «" + (t === "rparen" ? ")" : t === "lparen" ? "(" : t) + "»");
    return tok;
  }

  function parseExpr() {
    let left = parseTerm();
    while (peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = next().value;
      const right = parseTerm();
      left = { type: "binary", op: op, left: left, right: right };
    }
    return left;
  }
  function parseTerm() {
    let left = parsePower();
    while (peek().type === "op" && (peek().value === "*" || peek().value === "/" || peek().value === "%")) {
      const op = next().value;
      const right = parsePower();
      left = { type: "binary", op: op, left: left, right: right };
    }
    return left;
  }
  function parsePower() {
    const left = parseUnary();
    if (peek().type === "op" && peek().value === "^") {
      next();
      const right = parsePower();
      return { type: "binary", op: "^", left: left, right: right };
    }
    return left;
  }
  function parseUnary() {
    if (peek().type === "op" && peek().value === "-") {
      next();
      return { type: "neg", operand: parseUnary() };
    }
    if (peek().type === "op" && peek().value === "+") {
      next();
      return parseUnary();
    }
    return parsePostfix();
  }
  function parsePostfix() {
    let node = parseAtom();
    while (peek().type === "op" && peek().value === "!") {
      next();
      node = { type: "fact", operand: node };
    }
    // Случай «n √…» через пробел — это умножение: 3 √27 = 3 × √27.
    // (Слитное «3√27» токенизатор уже понял как кубический корень.)
    if (node.type === "num" && !(node.steps && node.steps.length)) {
      const nx = peek();
      if (nx.type === "id" && (nx.value.toLowerCase() === "sqrt" || nx.value.toLowerCase() === "cbrt" || nx.value.toLowerCase() === "root4")) {
        const deg = nx.value.toLowerCase() === "sqrt" ? 2 : nx.value.toLowerCase() === "cbrt" ? 3 : 4;
        next();
        const operand = parseRootOperand();
        const right = { type: "fn", name: deg === 2 ? "sqrt" : deg === 3 ? "cbrt" : "rootn", arg: operand, degree: deg, glyph: true };
        return { type: "binary", op: "*", left: node, right: right };
      }
    }
    return node;
  }
  // Разбор операнда корня: n√ — применяем к следующему атому (число/скобка/id-константа),
  // с поддержкой знака минус: √-4, ∛-8, √(-4)
  function parseRootOperand() {
    const t = peek();
    if (t.type === "lparen") {
      next();
      const inner = parseExpr();
      eat("rparen");
      return { type: "group", inner: inner };
    }
    if (t.type === "op" && t.value === "-") {
      next();
      const operand = parseRootOperand();
      return { type: "neg", operand: operand };
    }
    if (t.type === "num") {
      next();
      return { type: "num", value: t.value, raw: t.raw };
    }
    if (t.type === "id" && (t.value.toLowerCase() === "pi" || t.value.toLowerCase() === "e")) {
      next();
      return { type: "num", value: t.value.toLowerCase() === "pi" ? Math.PI : Math.E, raw: t.value.toLowerCase() === "pi" ? "π" : "e" };
    }
    throw new Error("После знака корня нужно число, скобку или константу (например √144 или √(2+2))");
  }
  function parseAtom() {
    const t = next();
    if (t.type === "num") return { type: "num", value: t.value, raw: t.raw };
    if (t.type === "root") {
      const operand = parseRootOperand();
      const deg = t.degree;
      return { type: "fn", name: deg === 2 ? "sqrt" : deg === 3 ? "cbrt" : "rootn", arg: operand, degree: deg, glyph: true };
    }
    if (t.type === "id") {
      const name = t.value.toLowerCase();
      if (name === "pi") return { type: "num", value: Math.PI, raw: "π" };
      if (name === "e") return { type: "num", value: Math.E, raw: "e" };
      const fns = { sqrt: "sqrt", cbrt: "cbrt", root4: "rootn", sin: "sin", cos: "cos", tan: "tan", tg: "tan", ln: "ln", log: "log", lg: "log", abs: "abs", round: "round", floor: "floor", ceil: "ceil" };
      if (fns[name]) {
        if (peek().type === "lparen") {
          eat("lparen");
          const arg = parseExpr();
          eat("rparen");
          const deg = name === "root4" ? 4 : undefined;
          return { type: "fn", name: fns[name], arg: arg, degree: deg, glyph: name === "sqrt" || name === "cbrt" || name === "root4" };
        }
        // √ без скобок — применяем к следующему атому
        if (name === "sqrt" || name === "cbrt" || name === "root4" || name === "rootn") {
          const operand = parseRootOperand();
          return { type: "fn", name: fns[name], arg: operand, degree: name === "rootn" || name === "root4" ? 4 : undefined, glyph: true };
        }
        throw new Error("Функция " + t.value + " требует скобки: " + t.value + "(…)");
      }
      throw new Error("Неизвестное имя: «" + t.value + "» (доступны: pi, e, sqrt, cbrt, sin, cos, tan, ln, log, abs, round, floor, ceil)");
    }
    if (t.type === "lparen") {
      const inner = parseExpr();
      eat("rparen");
      return { type: "group", inner: inner };
    }
    if (t.type === "eof") throw new Error("Выражение не закончено (ожидалось число или скобка)");
    throw new Error("Ожидалось число или скобка");
  }

  const root = parseExpr();
  if (peek().type !== "eof") throw new Error("Лишний символ: «" + peek().value + "»");
  return root;
}

function calcFmtNum(x) {
  if (!isFinite(x)) throw new Error("Результат не является конечным числом");
  if (Object.is(x, -0)) x = 0;
  return String(Number(x.toPrecision(12)));
}

function calcOperandStr(n) {
  return n.steps && n.steps.length ? calcFmtNum(n.v) : n.expr;
}

function calcEval(node) {
  if (node.type === "num") return { v: node.value, expr: calcFmtNum(node.value), steps: [] };
  if (node.type === "group") return calcEval(node.inner);
  if (node.type === "neg") {
    const inner = calcEval(node.operand);
    return { v: -inner.v, expr: "-" + (inner.steps.length ? "(" + inner.expr + ")" : inner.expr), steps: inner.steps };
  }
  if (node.type === "fact") {
    const inner = calcEval(node.operand);
    const n = inner.v;
    if (!Number.isInteger(n) || n < 0) throw new Error("Факториал определён только для целых неотрицательных чисел");
    if (n > 170) throw new Error("Слишком большое число для факториала");
    let r = 1;
    for (let k = 2; k <= n; k++) r *= k;
    const sub = calcOperandStr(inner);
    return { v: r, expr: sub + "!", steps: inner.steps.concat(sub + "! = " + calcFmtNum(r)) };
  }
  if (node.type === "fn") {
    const arg = calcEval(node.arg);
    const x = arg.v;
    let v;
    const name = node.name;
    if (name === "sqrt") {
      if (x < 0) throw new Error("Квадратный корень из отрицательного числа не существует");
      v = Math.sqrt(x);
    } else if (name === "cbrt") {
      v = Math.cbrt(x);
    } else if (name === "rootn") {
      const deg = node.degree || 4;
      if (!Number.isInteger(deg) || deg < 2) throw new Error("Степень корня должна быть целым числом ≥ 2");
      if (x < 0 && deg % 2 === 0) throw new Error("Корень чётной степени из отрицательного числа не существует");
      v = x < 0 ? -Math.pow(-x, 1 / deg) : Math.pow(x, 1 / deg);
    } else if (name === "sin") v = Math.sin(x * Math.PI / 180);
    else if (name === "cos") v = Math.cos(x * Math.PI / 180);
    else if (name === "tan") v = Math.tan(x * Math.PI / 180);
    else if (name === "ln") { if (x <= 0) throw new Error("Логарифм определён только для положительных чисел"); v = Math.log(x); }
    else if (name === "log") { if (x <= 0) throw new Error("Логарифм определён только для положительных чисел"); v = Math.log10(x); }
    else if (name === "abs") v = Math.abs(x);
    else if (name === "round") v = Math.round(x);
    else if (name === "floor") v = Math.floor(x);
    else if (name === "ceil") v = Math.ceil(x);
    const sub = calcOperandStr(arg);
    const displayName = node.glyph
      ? (name === "sqrt" ? "√" : name === "cbrt" ? "∛" : name === "rootn" ? ((node.degree || 4) + "√") : name)
      : name;
    const display = displayName + "(" + sub + ")";
    return { v: v, expr: display, steps: arg.steps.concat(display + " = " + calcFmtNum(v)) };
  }
  if (node.type === "binary") {
    const l = calcEval(node.left);
    const r = calcEval(node.right);
    const steps = l.steps.concat(r.steps);
    const opDisplay = { "+": " + ", "-": " - ", "*": " × ", "/": " ÷ ", "^": " ^ ", "%": " % " }[node.op] || " " + node.op + " ";
    let v;
    if (node.op === "+") v = l.v + r.v;
    else if (node.op === "-") v = l.v - r.v;
    else if (node.op === "*") v = l.v * r.v;
    else if (node.op === "/") {
      if (r.v === 0) throw new Error("Деление на ноль невозможно");
      v = l.v / r.v;
    } else if (node.op === "^") v = Math.pow(l.v, r.v);
    else if (node.op === "%") {
      if (r.v === 0) throw new Error("Деление на ноль невозможно (остаток)");
      v = l.v % r.v;
    }
    const sub = calcOperandStr(l) + opDisplay + calcOperandStr(r);
    steps.push(sub + " = " + calcFmtNum(v));
    return { v: v, expr: sub, steps: steps };
  }
  throw new Error("Внутренняя ошибка калькулятора");
}

function calcSolve(input) {
  try {
    const root = calcParse(input);
    const res = calcEval(root);
    return { ok: true, steps: res.steps, answer: calcFmtNum(res.v) };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

export default async function handler(req, res) {
  const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN || "";

  if (!TELEGRAM_TOKEN) {
    res.status(500).json({ ok: false, error: "TELEGRAM_TOKEN not set" });
    return;
  }

  if (req.method === "GET") {
    res.status(200).send("AstroAI Bot webhook is running.");
    return;
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false });
  }
  const secret = process.env.BOT_WEBHOOK_SECRET;
  // Второй допустимый секрет — производный от токена бота: sha256(TELEGRAM_TOKEN).
  // Он не хранится в коде и позволяет перерегистрировать webhook без доступа к env Vercel.
  const derivedSecret = createHash("sha256").update(TELEGRAM_TOKEN).digest("hex");
  const providedSecret = req.headers?.["x-telegram-bot-api-secret-token"];
  if (!providedSecret || (providedSecret !== secret && providedSecret !== derivedSecret)) {
    return res.status(403).json({ ok: false });
  }

  let update;
  try {
    update = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (!update || !Number.isSafeInteger(update.update_id)) {
      return res.status(400).json({ ok: false, error: "invalid update" });
    }
  } catch (e) {
    res.status(400).json({ ok: false, error: "bad json" });
    return;
  }

  const chatId =
    (update.message && update.message.chat && update.message.chat.id) ||
    update.edited_message?.chat?.id ||
    (update.callback_query && update.callback_query.message && update.callback_query.message.chat && update.callback_query.message.chat.id);

  if (!chatId) {
    res.status(200).json({ ok: true });
    return;
  }

  async function tgSend(extra) {
    const r = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ chat_id: chatId, parse_mode: "HTML" }, extra))
    });
    return r.json();
  }

  // Кэш ожидания ответа на вопрос «Название Трека?» (как в прежнем /AstroAI Music).
  function getPromptCache() {
    return getCache({ namespace: "astroai-ligaudio-prompts-" + TELEGRAM_TOKEN.split(":")[0] });
  }

  // Кэш режима и контекста /AstroAI Talk (короткая память диалога, TTL 20 минут).
  function getTalkCache() {
    return getCache({ namespace: "astroai-talk-" + TELEGRAM_TOKEN.split(":")[0] });
  }

  // Кэш активных игр /AstroAI Games (сессии «городов» и «цепочки слов», TTL 30 минут).
  function getGamesCache() {
    return getCache({ namespace: "astroai-games-" + TELEGRAM_TOKEN.split(":")[0] });
  }

  // Справочник username → ID для /AstroAI User ID (только те, кого видит бот, TTL 30 дней).
  function getUserIdCache() {
    return getCache({ namespace: "astroai-userids-" + TELEGRAM_TOKEN.split(":")[0] });
  }

  // Временные сессии шуточной записи на Госрасстрел (TTL 15 минут, без постоянного хранения).
  function getGosrasstrelCache() {
    return getCache({ namespace: "astroai-gosrasstrel-" + TELEGRAM_TOKEN.split(":")[0] });
  }

  // Временные сессии ручного наказания в /AstroAI admin (TTL 15 минут).
  function getAdminPunishCache() {
    return getCache({ namespace: "astroai-admin-punish-" + TELEGRAM_TOKEN.split(":")[0] });
  }

  async function tgTyping() {
    await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/sendChatAction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" }),
      signal: AbortSignal.timeout(2000)
    }).catch(() => null);
  }

  const gint = gintModule.createGint({
    isChatAdmin,
    async deletePrivateCommand(userId, messageId) {
      // Only called for the allowlisted user's own DM containing a legacy password.
      await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/deleteMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: userId, message_id: messageId }),
        signal: AbortSignal.timeout(2000)
      }).catch(() => null);
    },
    async sendPrivate(userId, text) {
      try {
        const response = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/sendMessage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: userId, text, protect_content: true,
            link_preview_options: { is_disabled: true } }),
          signal: AbortSignal.timeout(3000)
        });
        const result = await response.json();
        if (response.ok && result?.ok && Number.isSafeInteger(result.result?.message_id)) return result.result.message_id;
        console.warn("GINT private delivery unavailable");
      } catch {
        console.warn("GINT private delivery unavailable");
      }
      return null;
    },
    async editPrivate(userId, messageId, text, replyMarkup) {
      // The target message was sent protected; edit never changes its chat or protection.
      await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/editMessageText", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: userId, message_id: messageId, text,
          reply_markup: replyMarkup, link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(3000)
      }).catch(() => null);
    },
    async answerCallback(queryId, text) {
      await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/answerCallbackQuery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_query_id: queryId, ...(text ? { text } : {}) }),
        signal: AbortSignal.timeout(3000)
      }).catch(() => null);
    },
    onError: message => console.warn(message)
  });

  // ---------- /AstroAI Calculator <пример> : калькулятор с пошаговым решением ----------
  async function handleCalc(message) {
    const text = message && message.text ? String(message.text) : "";
    const m = text.match(/^\/astroai\s+calculator(?:\s+([\s\S]+))?$/i);
    if (!m) return null;

    const helpText =
      "🧮 <b>AstroAI Calculator</b>\n\n" +
      "Напиши пример как обычный человек — я решу и объясню шаги:\n" +
      "• <code>/AstroAI Calculator 2+2*2</code>\n" +
      "• <code>/AstroAI Calculator 5²+√144</code>\n" +
      "• <code>/AstroAI Calculator ∛27+√16</code>\n\n" +
      "<b>Просто и по-человечески:</b>\n" +
      "• Степень — надстрочно: <code>5²</code>, <code>10³</code>, <code>(2+3)²</code> (или через ^: <code>5^2</code>)\n" +
      "• Квадратный корень — <code>√144</code>\n" +
      "• Кубический — <code>∛27</code> или слитно <code>3√27</code>, четвёртый — <code>∜16</code> или <code>4√16</code>\n" +
      "• Можно и надстрочно перед знаком: <code>³√27</code>, <code>⁴√16</code>\n" +
      "• Умножение/деление — <code>×</code> <code>÷</code> или <code>*</code> <code>/</code>, минус <code>−</code> или <code>-</code>\n" +
      "• Ещё: <code>%</code>, <code>!</code> (факториал), скобки, запятые (<code>2,5</code>), функции <code>sin cos tan ln log abs</code>\n\n" +
      "Объясню решение по шагам — просто напиши пример.";

    const expr = m[1] ? m[1].trim() : "";
    if (!expr) {
      await tgSend({ text: helpText });
      return { ok: true };
    }

    const result = calcSolve(expr);
    if (!result.ok) {
      const err = String(result.error || "");
      let hint = "";
      if (err.indexOf("Непонятный символ") !== -1) {
        const ch = (err.match(/«(.)»/) || [])[1] || "?";
        hint = "Похоже, символ «" + ch + "» я не знаю. Напиши проще: степени через ^ (5^2), корень через √ (√144) или звёздочку * для умножения.";
      } else if (err.indexOf("Квадратный корень из отрицательного") !== -1) {
        hint = "Квадратный корень из отрицательного числа не считается. Если нужен кубический — напиши ∛ или 3 перед √: ∛-8 = -2.";
      } else if (err.indexOf("Деление на ноль") !== -1) {
        hint = "На ноль делить нельзя. Проверь пример.";
      } else if (err.indexOf("После знака корня") !== -1) {
        hint = "После √ напиши число или возьми в скобки: √144 или √(2+2).";
      } else if (err.indexOf("Ожидалось") !== -1 || err.indexOf("не закончено") !== -1) {
        hint = "Похоже, в примере не хватает скобки или числа.";
      } else if (err.indexOf("Неизвестное имя") !== -1) {
        hint = "Я понимаю числа и знаки + - * / ( ) ^ √; буквенные функции — только sin cos tan ln log abs. Пример: /AstroAI Calculator 2+2*2";
      }
      await tgSend({
        text: "⚠️ Не смог решить: <code>" + escapeHtml(expr) + "</code>\n\n" +
          "<b>Почему:</b> " + escapeHtml(err) +
          (hint ? "\n\n💡 " + hint : "") +
          "\n\nНапиши /AstroAI Calculator — покажу, как писать примеры."
      });
      return { ok: true };
    }

    const lines = ["🧮 <b>Решение:</b> <code>" + escapeHtml(expr) + "</code>"];
    if (result.steps && result.steps.length) {
      lines.push("");
      lines.push("📝 <b>По шагам:</b>");
      result.steps.forEach(function (s, i) {
        lines.push((i + 1) + ". <code>" + escapeHtml(s) + "</code>");
      });
    }
    lines.push("");
    lines.push("✅ <b>Ответ:</b> <code>" + escapeHtml(result.answer) + "</code>");
    await tgSend({ text: lines.join("\n") });
    return { ok: true };
  }

  // ---------- /AstroAI : приветствие и список функций ----------
  // Текст приветствия / перечня всех функций
  function astroWelcomeText() {
    return (
      "👋 <b>Привет! Я AstroAI.</b>\n\n" +
      "Нажми на команду в рамке — она скопируется целиком.\n\n" +
      "🎵 <b>Поиск музыки</b>\n" +
      "<code>/AstroAI music</code> — в личке или группе: спрошу название трека и пришлю mp3\n" +
      "Или просто напиши в личку исполнителя и название, например: <code>Виктор Цой — Группа крови</code>\n\n" +
      "💬 <b>Разговор с ИИ</b>\n" +
      "<code>/AstroAI Talk Привет! Как дела?</code>\n" +
      "Живой разговор: отвечу как собеседник, запомню контекст и помогу делом. Выйти — <code>/AstroAI Talk stop</code>.\n\n" +
      "🎮 <b>Игры</b>\n" +
      "<code>/AstroAI Games</code>\n" +
      "Города, цепочка слов и случайные слова. Выйти — <code>/AstroAI Games stop</code>.\n\n" +
      "🆔 <b>Узнать ID</b>\n" +
      "<code>/AstroAI User ID</code>\n" +
      "Покажет ID пользователя, канала или чата по юзернейму. Ответом на сообщение — ID его автора.\n\n" +
      "🧮 <b>Калькулятор</b>\n" +
      "<code>/AstroAI Calculator (8-3)*4^2</code>\n" +
      "Решит пример и объяснит решение по шагам.\n\n" +
      "🔎 <b>Поиск в интернете</b>\n" +
      "<code>/AstroAI Search Почему небо голубое?</code>\n" +
      "Найдёт короткий ответ.\n\n" +
      "🎟️ <b>Запись на Госрасстрел</b>\n" +
      "<code>/AstroAI Запись на Госрасстрел</code>\n" +
      "Пошаговая запись и талон.\n\n" +
      "🛡️ <b>Группа и админы</b>\n" +
      "<code>/AstroAI admin</code>\n" +
      "Откроет настройки модерации группы.\n\n" +
      "<code>/forward_info</code>\n" +
      "Покажет ID этого чата для FORWARD_TO_CHAT_ID (только для админов группы).\n\n" +
      "<code>/start</code> — показать это сообщение ещё раз"
    );
  }

  // ---------- /AstroAI Search <запрос> : поиск открытой информации в интернете ----------
  function searchHelpText() {
    return (
      "🔎 <b>AstroAI Search</b> — поиск по интернету\n\n" +
      "Напиши запрос после команды:\n" +
      "<code>/AstroAI Search Егор Летов</code>\n" +
      "<code>/AstroAI Search Битва при Грюнвальде</code>\n" +
      "<code>/AstroAI Search история России</code>\n\n" +
      "Ищу в поисковой выдаче (DuckDuckGo, Mojeek, Bing), Википедии и мгновенных ответах DuckDuckGo.\n" +
      "Без слова Search команда <code>/AstroAI</code> ничего не ищет."
    );
  }

  async function handleAstro(text) {
    const m = text.match(/^\/astroai(?:\s+([\s\S]+))?$/i);
    if (!m) return null;
    const raw = (m[1] ? m[1].trim() : "").replace(/[’‘`´]/g, "'");
    // /AstroAI без текста, а также start/help — поздороваться и рассказать о функциях
    if (!raw || /^(start|старт|help|помощь|справка|команды|menu|меню)$/i.test(raw)) {
      await tgSend({ text: astroWelcomeText() });
      return { ok: true };
    }
    // Поиск в интернете — только через /AstroAI Search <запрос>.
    // Голое /AstroAI <текст> — это не команда поиска: подсказываем, как правильно.
    const sm = raw.match(/^(?:search|поиск|найди|искать)(?:\s+([\s\S]+))?$/i);
    if (!sm) {
      await tgSend({
        text: "⚠️ Команда не распознана.\n\n" +
          "Поиск в интернете: <code>/AstroAI Search ваш запрос</code>\n" +
          "Все команды: <code>/AstroAI</code>"
      });
      return { ok: true };
    }
    const query = (sm[1] || "").trim();
    if (!query) {
      await tgSend({ text: searchHelpText() });
      return { ok: true };
    }

    try {
      const data = await astroSearchModule.searchInternet(query);
      if (data.blocked) {
        await tgSend({ text: "⛔ Поиск по запросам для взрослых (18+) отключён." });
        return { ok: true };
      }
      const hasAnything = (data.wiki && (data.wiki.extract || data.wiki.title)) ||
        data.results.length > 0 ||
        (data.ddg && (data.ddg.abstract || data.ddg.heading));
      if (!hasAnything) {
        await tgSend({ text: "Ничего не нашёл по запросу: <b>" + escapeHtml(astroSearchModule.clip(query, 120)) + "</b>.\nПопробуй другую формулировку." });
        return { ok: true };
      }
      const answer = astroSearchModule.formatSearchMessage(data);
      await tgSend({ text: answer, link_preview_options: { is_disabled: true } });
      return { ok: true };
    } catch (e) {
      const fallback = "Ошибка при поиске: " + escapeHtml(String(e && e.message || e));
      await tgSend({ text: fallback }).catch(function () { return null; });
      return { ok: true };
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---------- Администрирование чатов: авто-модерация мата, предупреждения, мут/бан ----------
  // Бот сам знает типовые маты/грубости (встроенный словарь) и включает модерацию автоматически.
  // Админы могут добавлять свои слова через /AstroAI admin add и отключать через /AstroAI admin off.
  // Эскалация: 1–2 предупреждения → мут 3 часа → бан 1 день → бан 7 дней → бан 30 дней → вечный.
  const MOD_PENALTIES = [
    { warn: 3, type: "mute", hours: 3, label: "мут на 3 часа" },
    { warn: 4, type: "ban", days: 1, label: "бан на 1 день" },
    { warn: 5, type: "ban", days: 7, label: "бан на 7 дней" },
    { warn: 6, type: "ban", days: 30, label: "бан на 30 дней" },
    { warn: 7, type: "ban", days: 0, label: "вечный бан" }
  ];

  const CYRILLIC_LOOKALIKES = { a: "а", b: "в", c: "с", e: "е", h: "н", k: "к", m: "м",
    o: "о", p: "р", t: "т", x: "х", y: "у" };
  const OBSCENE_WORD = /^(?:(?:на|по|не|ни|о|до)?ху(?:й|я|е|и|ю)(?:[а-я]{0,12})|(?:о|а)ху[еия][а-я]{0,12}|(?:за|на|вы|про|от|подъ|объ|у|пере|разъ|по|до|съ|расп)?(?:пизд|долбоеб|долбаеб)[а-я]{0,13}|бля(?:д[а-я]{0,12}|ть)?|(?:за|на|вы|про|отъ?|подъ|объ|у|пере|разъ|по|до|съ)?еб(?:[а-я]{0,1}|а[а-я]{0,11}|ну[а-я]{0,11}|л[а-я]{0,9}|уч[а-я]{0,9})|пздц|муд(?:ак|ач|ил)[а-я]{0,10}|г[ао]ндо[нш][а-я]{0,10}|пид[ао]р[а-я]{0,10}|шлюх[а-я]{0,10}|проститутк[а-я]{0,9}|сук(?:а|и|у|ой|ам|ами|е)?|падл(?:а|ы|у|ой)?|твар(?:ь|и|ью|ям)|сволоч(?:ь|и|ью)|гад(?:а|у|ом|ы)?|козел|осел|петух(?:а|у|и|ом|ов)?|дебил[а-я]{0,9}|идиот[а-я]{0,9}|кретин[а-я]{0,9}|имбецил[а-я]{0,9}|охрен[а-я]{0,9}|офиге[а-я]{0,9}|афуе[а-я]{0,9}|нахер|нафиг|пофиг|похер|хер(?:ня|ню|ом|а|у|ов[а-я]*)?|хрен(?:а|у|ом)?|жоп(?:а|у|е|ы|ой)|фигн(?:я|ю|е|и))$/u;
  const CENSORED_WORD = /^(?:(?:на|по)?х\*+(?:й|я|е|и|ю)(?:ня)?|х[уе]\*+(?:й|я|и)?|бл\*+д[ьия]?|п[и*]\*+зд[ауы]?|еб\*+н[а-я]*|муд\*+к|сук\*+|нах\*+р)$/u;

  function normalizeModerationText(text) {
    return text.normalize("NFKC").toLowerCase().replace(/ё/g, "е").replace(/\p{Cf}/gu, "");
  }

  function normalizeMixedWord(word) {
    return /[а-я]/u.test(word) ? word.replace(/[abcehkmoptxy]/g, letter => CYRILLIC_LOOKALIKES[letter]) : word;
  }

  function visibleWords(message) {
    const raw = message.text || message.caption || "";
    const entities = message.text ? message.entities : message.caption_entities;
    const excluded = (entities || []).filter(entity => ["url", "mention", "email", "phone_number", "code", "pre", "blockquote", "expandable_blockquote"].includes(entity.type));
    // Смещения Telegram относятся к UTF-16. Маскируем их до нормализации текста.
    let text = raw.split("");
    for (const entity of excluded) {
      text.fill(" ", entity.offset, entity.offset + entity.length);
    }
    return text.join("")
      .replace(/(?:https?:\/\/|tg:\/\/|www\.|(?:t\.me|telegram\.me|wa\.me|vk\.com)\/)\S+/gi, " ")
      .replace(/(?:@[\w]{3,}|[\w.+-]+@[\w.-]+\.[a-z]{2,})/gi, " ");
  }

  function modChatState(st, chatId) {
    st.mod = st.mod || {};
    if (!st.mod[chatId]) st.mod[chatId] = { enabled: true, words: [], users: {} };
    return st.mod[chatId];
  }

  function modUserState(cs, userId) {
    cs.users = cs.users || {};
    if (!cs.users[userId]) cs.users[userId] = { warn: 0 };
    return cs.users[userId];
  }

  async function isChatAdmin(chatId, userId) {
    try {
      // Сначала проверяем по списку админов чата (Telegram)
      const r = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/getChatAdministrators", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId }),
        signal: AbortSignal.timeout(3000)
      }).catch(function () { return null; });
      if (!r?.ok) return null;
      const j = await r.json().catch(function () { return null; });
      if (j && j.ok && Array.isArray(j.result)) {
        return j.result.some(function (a) { return a && a.user && String(a.user.id) === String(userId); });
      }
      return null;
    } catch (e) { return null; }
  }

  async function tgRestrict(chatId, userId, untilUnix) {
    return fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/restrictChatMember", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        user_id: userId,
        until_date: untilUnix,
        permissions: {
          can_send_messages: false,
          can_send_audios: false,
          can_send_documents: false,
          can_send_photos: false,
          can_send_videos: false,
          can_send_video_notes: false,
          can_send_voice_notes: false,
          can_send_polls: false,
          can_send_other_messages: false,
          can_add_web_page_previews: false
        }
      })
    }).catch(function () { return null; });
  }

  async function tgBan(chatId, userId, untilUnix) {
    return fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/banChatMember", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, user_id: userId, until_date: untilUnix })
    }).catch(function () { return null; });
  }

  // Снять мут: вернуть пользователю все права
  async function tgUnmute(chatId, userId) {
    return fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/restrictChatMember", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        user_id: userId,
        permissions: {
          can_send_messages: true,
          can_send_audios: true,
          can_send_documents: true,
          can_send_photos: true,
          can_send_videos: true,
          can_send_video_notes: true,
          can_send_voice_notes: true,
          can_send_polls: true,
          can_send_other_messages: true,
          can_add_web_page_previews: true
        }
      })
    }).catch(function () { return null; });
  }

  // Разбанить: снять бан (Telegram требует вызов unban даже после временного бана)
  async function tgUnban(chatId, userId) {
    return fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/unbanChatMember", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, user_id: userId, only_if_banned: true })
    }).catch(function () { return null; });
  }

  function modFindBadWord(text, words) {
    const normalized = normalizeModerationText(text);
    for (const token of normalized.matchAll(/[\p{L}\p{N}*]+/gu)) {
      // Сопоставляем каждое слово отдельно, сохраняя гласные и границы слов.
      const word = normalizeMixedWord(token[0]).replace(/([а-я])\1+/g, "$1");
      if (CENSORED_WORD.test(word) || OBSCENE_WORD.test(word.replace(/^\*+|\*+$/g, ""))) {
        return token[0];
      }
    }
    for (const item of words || []) {
      const word = normalizeModerationText(String(item || "").trim());
      if (word && normalized.includes(word)) return word;
    }
    return null;
  }

  async function handleAdminCommand(message) {
    const msgText = message && message.text ? String(message.text).trim() : "";
    // Стандартная форма команд: /AstroAI admin ... и /AstroAI show_build,
    // в группах Telegram добавляет имя бота: /AstroAI@ИмяБота show_build.
    const addressed = msgText.match(/^\/astroai(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i);
    if (!addressed) return null;
    const botUsername = process.env.BOT_USERNAME || "AstroAI_1324bot";
    if (addressed[1] && addressed[1].toLowerCase() !== String(botUsername).toLowerCase()) return null;
    const commandText = (addressed[2] || "").trim();
    const m = commandText.match(/^admin(?:\s+([\s\S]+))?$/i);
    const showBuild = /^show_build\s*$/i.test(commandText);
    if (!m && !showBuild) return null;
    const rest = m ? (m[1] || "").trim() : "";
    const chat = message.chat || {};
    const from = message.from || {};
    const anonAdmin = isAnonymousGroupAdmin(message);
    const adminReply = {};
    if (message.is_topic_message && Number.isSafeInteger(message.message_thread_id) && message.message_thread_id > 0) {
      adminReply.message_thread_id = message.message_thread_id;
    }
    if (Number.isSafeInteger(message.message_id) && message.message_id > 0) {
      adminReply.reply_parameters = { message_id: message.message_id, allow_sending_without_reply: true };
    }
    const adminSend = extra => tgSend(Object.assign({}, adminReply, extra));

    if (showBuild) {
      // В личке show_build доступна без проверки админа группы; в группе — только админам,
      // включая анонимных (пишущих от лица группы).
      if (chat.type !== "private" && !anonAdmin && !(await isChatAdmin(String(chat.id), from.id))) {
        await adminSend({ text: "⛔ Эта команда только для админов группы." }).catch(function () { return null; });
        return { ok: true };
      }
      const buildValue = (name, maxLength = 200) => {
        const value = String(process.env[name] || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLength);
        return escapeHtml(value || "не указано");
      };
      // Дата и время ответа на команду в конце сообщения — по Москве (UTC+3, без перевода часов).
      const mskNow = new Date(Date.now() + 3 * 3600 * 1000);
      const pad2 = n => String(n).padStart(2, "0");
      const sentAt = pad2(mskNow.getUTCDate()) + "." + pad2(mskNow.getUTCMonth() + 1) + "." + mskNow.getUTCFullYear() + ", " +
        pad2(mskNow.getUTCHours()) + ":" + pad2(mskNow.getUTCMinutes()) + ":" + pad2(mskNow.getUTCSeconds()) + " (МСК)";
      await adminSend({
        text: "🏗️ <b>Текущая сборка Vercel</b>\n" +
          "Окружение: <code>" + buildValue("VERCEL_ENV") + "</code>\n" +
          "Deployment URL: <code>" + buildValue("VERCEL_URL") + "</code>\n" +
          "Production URL: <code>" + buildValue("VERCEL_PROJECT_PRODUCTION_URL") + "</code>\n" +
          "Ветка: <code>" + buildValue("VERCEL_GIT_COMMIT_REF") + "</code>\n" +
          "Коммит: <code>" + buildValue("VERCEL_GIT_COMMIT_SHA") + "</code>\n" +
          "Автор: <code>" + buildValue("VERCEL_GIT_COMMIT_AUTHOR_NAME") + "</code>\n" +
          "Сообщение: <code>" + buildValue("VERCEL_GIT_COMMIT_MESSAGE", 300) + "</code>\n" +
          "Регион: <code>" + buildValue("VERCEL_REGION") + "</code>\n" +
          "Deployment ID: <code>" + buildValue("VERCEL_DEPLOYMENT_ID") + "</code>\n" +
          "🕒 <b>Дата и время ответа:</b> <code>" + sentAt + "</code>"
      }).catch(function () { return null; });
      return { ok: true };
    }

    // Остальные админ-команды — только в группах и только их администраторам
    if (chat.type === "private") {
      await adminSend({ text: "Эта команда работает только в группах и доступна их администраторам." }).catch(function () { return null; });
      return { ok: true };
    }
    const chatId = String(chat.id);
    if (!anonAdmin && !(await isChatAdmin(chatId, from.id))) {
      await adminSend({ text: "⛔ Эта команда только для админов группы." }).catch(function () { return null; });
      return { ok: true };
    }

    const st = await stateRead();
    const cs = modChatState(st, chatId);
    const parts = rest.split(/\s+/);
    const sub = (parts[0] || "").toLowerCase();

    if (sub === "on") {
      cs.enabled = true;
      await stateWrite(st);
      await adminSend({ text: "🛡️ Модерация включена. Проверь настройки командой /AstroAI admin list." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "off") {
      cs.enabled = false;
      await stateWrite(st);
      await adminSend({ text: "🛡️ Модерация выключена." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "ads") {
      const setting = parts[1]?.toLowerCase();
      if (setting === "on" || setting === "off") {
        cs.adsEnabled = setting === "on";
        await stateWrite(st);
      }
      const status = cs.adsEnabled === false ? "выключено" : "включено";
      await adminSend({
        text: "Распознавание рекламы " + status + (cs.enabled ? "." : ". Общая модерация чата выключена.") +
          "\nКоманды: <code>/AstroAI admin ads on</code> и <code>/AstroAI admin ads off</code>."
      }).catch(() => null);
      return { ok: true };
    }
    if (sub === "add") {
      const word = parts.slice(1).join(" ").trim().toLowerCase();
      if (!word) {
        await adminSend({ text: "Напиши слово после add: <code>/AstroAI admin add дурак</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      if (cs.words.indexOf(word) === -1) cs.words.push(word);
      await stateWrite(st);
      await adminSend({ text: "➕ Добавил слово: <code>" + escapeHtml(word) + "</code>. Сейчас в списке: " + cs.words.length }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "remove") {
      const word = parts.slice(1).join(" ").trim().toLowerCase();
      const idx = cs.words.indexOf(word);
      if (idx === -1) {
        await adminSend({ text: "Такого слова нет в списке." }).catch(function () { return null; });
        return { ok: true };
      }
      cs.words.splice(idx, 1);
      await stateWrite(st);
      await adminSend({ text: "➖ Убрал слово: <code>" + escapeHtml(word) + "</code>. Осталось: " + cs.words.length }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "list") {
      const words = cs.words.length ? cs.words.map(function (w) { return "<code>" + escapeHtml(w) + "</code>"; }).join(", ") : "— нет своих —";
      await adminSend({
        text: "🛡️ <b>Модерация " + (cs.enabled ? "включена" : "выключена") + "</b>\n\n" +
          "Бот автоматически следит за матом и грубостью (встроенный словарь).\n" +
          "Распознавание рекламы " + (cs.adsEnabled === false ? "выключено" : "включено") + ".\n" +
          "Свои слова (" + cs.words.length + "):\n" + words +
          "\n\nРеклама: предупреждение → мут 3 часа → бессрочный бан." +
          "\nЗапрещённые слова: 2 предупреждения → мут 3 ч → бан 1 д → бан 7 д → бан 30 д → вечный."
      }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "reset") {
      cs.words = [];
      cs.users = {};
      await stateWrite(st);
      await adminSend({ text: "🔄 Сбросил список слов и счётчики предупреждений." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "warn" && parts[1]) {
      const userId = /^[1-9]\d{0,15}$/.test(parts[1]) && Number.isSafeInteger(Number(parts[1])) ? parts[1] : "";
      if (userId) {
        const us = modUserState(cs, userId);
        us.warn = 0;
        us.ads = 0;
        await stateWrite(st);
        await adminSend({ text: "🔄 Обнулил предупреждения пользователю " + userId + "." }).catch(function () { return null; });
        return { ok: true };
      }
    }
    if (sub === "unmute") {
      const userId = /^[1-9]\d{0,15}$/.test(parts[1] || "") && Number.isSafeInteger(Number(parts[1])) ? parts[1] : "";
      if (!userId) {
        await adminSend({ text: "Укажи ID: <code>/AstroAI admin unmute ID</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      const r = await tgUnmute(chatId, userId);
      const ok = r && r.ok ? await r.json().catch(function () { return null; }) : null;
      if (ok && ok.ok) {
        await adminSend({ text: "🔊 Снял мут с пользователя " + userId + "." }).catch(function () { return null; });
      } else {
        await adminSend({ text: "⚠️ Не удалось снять мут (" + ((ok && ok.description) || "ошибка") + ").\nПроверь, что я админ группы." }).catch(function () { return null; });
      }
      return { ok: true };
    }
    if (sub === "unban") {
      const userId = /^[1-9]\d{0,15}$/.test(parts[1] || "") && Number.isSafeInteger(Number(parts[1])) ? parts[1] : "";
      if (!userId) {
        await adminSend({ text: "Укажи ID: <code>/AstroAI admin unban ID</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      const r = await tgUnban(chatId, userId);
      const ok = r && r.ok ? await r.json().catch(function () { return null; }) : null;
      if (ok && ok.ok) {
        const us = modUserState(cs, userId);
        us.warn = 0;
        us.ads = 0;
        await stateWrite(st);
        await adminSend({ text: "🔓 Разбанил пользователя " + userId + " и обнулил его предупреждения." }).catch(function () { return null; });
      } else {
        await adminSend({ text: "⚠️ Не удалось разбанить (" + ((ok && ok.description) || "ошибка") + ").\nВозможно, пользователь не забанен или я не админ." }).catch(function () { return null; });
      }
      return { ok: true };
    }
    if (sub === "pardon") {
      const userId = /^[1-9]\d{0,15}$/.test(parts[1] || "") && Number.isSafeInteger(Number(parts[1])) ? parts[1] : "";
      if (!userId) {
        await adminSend({ text: "Укажи ID: <code>/AstroAI admin pardon ID</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      // Снимаем и мут, и бан (оба вызова безопасны — несуществующие игнорируются), плюс обнуляем счётчик
      await tgUnmute(chatId, userId);
      await tgUnban(chatId, userId);
      const us = modUserState(cs, userId);
      us.warn = 0;
      us.ads = 0;
      await stateWrite(st);
      await adminSend({ text: "🕊️ Помилование с того света для " + userId + ": снял мут/бан и обнулил предупреждения." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "punishments" || sub === "punish") {
      const list = [];
      for (const uid in (cs.users || {})) {
        const u = cs.users[uid];
        if (u && (u.warn || u.ads)) list.push("• <code>" + escapeHtml(uid) + "</code> — реклама: " +
          (u.ads || 0) + ", запрещённые слова: " + (u.warn || 0));
      }
      await adminSend({
        text: "🛡️ <b>Наказания в этом чате</b>\n\n" +
          (list.length ? list.join("\n") : "Пока никого не наказывали.")
      }).catch(function () { return null; });
      return { ok: true };
    }

    // Подсказка
    await adminSend({
      text: "🛡️ <b>Админ-модерация</b>\n\n" +
        "Модерация автоматически распознаёт рекламу, мат и грубость.\n\n" +
        "• <code>/AstroAI admin ads on</code> — включить проверку рекламы\n" +
        "• <code>/AstroAI admin ads off</code> — выключить проверку рекламы\n" +
        "• <code>/AstroAI admin off</code> — выключить авто-модерацию\n" +
        "• <code>/AstroAI admin on</code> — включить снова\n" +
        "• <code>/AstroAI admin add слово</code> — добавить своё слово\n" +
        "• <code>/AstroAI admin remove слово</code> — убрать слово\n" +
        "• <code>/AstroAI admin list</code> — статус и список\n" +
        "• <code>/AstroAI admin punishments</code> — кто и сколько нарушал\n\n" +
        "Ручное наказание (ответом на сообщение или по ID/@username):\n" +
        "• <code>/AstroAI admin ban [ID|@username]</code> — выбрать меру: мут/бан, срок, расстрелы, казни или помилование с того света\n" +
        "• <code>/AstroAI admin mute [ID|@username]</code> — то же меню наказаний\n" +
        "• <code>/AstroAI admin punish [ID|@username]</code> — то же меню наказаний\n\n" +
        "Работа с наказаниями (по ID пользователя):\n" +
        "• <code>/AstroAI admin unmute ID</code> — снять мут\n" +
        "• <code>/AstroAI admin unban ID</code> — разбанить\n" +
        "• <code>/AstroAI admin pardon ID</code> — помилование с того света (мут+бан+предупреждения)\n" +
        "• <code>/AstroAI admin warn ID</code> — обнулить предупреждения\n" +
        "• <code>/AstroAI admin reset</code> — сбросить свои слова и счётчики\n\n" +
        "• <code>/forward_info</code> — показать ID этого чата для FORWARD_TO_CHAT_ID (только админам группы)\n\n" +
        "Реклама: 1-й раз — предупреждение, 2-й — мут 3 часа, 3-й — бессрочный бан.\n" +
        "Запрещённые слова: 1–2 — предупреждения, 3-й — мут 3 часа, дальше баны на 1, 7 и 30 дней и бессрочный."
    }).catch(function () { return null; });
    return { ok: true };
  }

  function findAdvertisement(message) {
    const raw = message.text || message.caption || "";
    const entities = message.text ? message.entities : message.caption_entities;
    const quotes = (entities || []).filter(entity => entity.type === "blockquote" || entity.type === "expandable_blockquote");
    const visible = raw.split("");
    for (const quote of quotes) visible.fill(" ", quote.offset, quote.offset + quote.length);
    const text = normalizeModerationText(visible.join(""));
    const words = " " + text.replace(/[\p{L}\p{N}]+/gu, normalizeMixedWord)
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
    const adEntities = (entities || []).filter(entity => !quotes.some(quote =>
      entity.offset >= quote.offset && entity.offset < quote.offset + quote.length));
    const entityLinks = adEntities.flatMap(entity => entity.type === "text_link" && entity.url ? [entity.url] : []);
    const linkText = [text, ...entityLinks].join(" ");
    const link = adEntities.some(entity => entity.type === "url" || entity.type === "text_link") ||
      /https?:\/\/|tg:\/\/|(?:^|[\s(])(?:www\.|(?:t\.me|telegram\.me|wa\.me|vk\.com|avito\.ru)\/)/iu.test(linkText);
    const telegramLink = /(?:t\.me|telegram\.me)\/(?:\+|joinchat\/|[a-z][a-z\d_]{3,})|tg:\/\/(?:join|resolve)\?/i.test(linkText);
    const directContact = adEntities.some(entity => ["mention", "email", "phone_number", "text_mention"].includes(entity.type)) ||
      /(?:^|[\s(])@[a-z\d_]{4,}|(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/iu.test(text) ||
      / (?:в лс|в л с|в личку|в личные сообщения|в директ|в приват|по телефону|dm me|direct message) /.test(words);
    const contact = link || directContact;
    const price = /\d[\d., \u00a0]{0,14}\s*(?:[₽$€₸]|руб(?:\.|л[а-я]*)?(?!\p{L})|р(?!\p{L})|usd\b|eur\b)|[$€₽]\s*\d/iu.test(text) ||
      / (?:цена|стоимость|оплата|зарплата) (?:от |до )?\d+ /.test(words);

    const offer = / (?:продаю|продаем|продам|продажа|куплю|скупаю|скупаем|выкупим|сдам|сдаю|сдаем|сниму|отдам|сделаю|изготовлю|доставлю|работаю на заказ|на заказ|принима(?:ю|ем) заказы|предлага(?:ю|ем) услуги|оказыва(?:ю|ем) услуги|помогу с|поможем с|услуги по|помощь с|ищем клиентов|частный мастер|доставка|аренда|распродажа|в наличии|прайс|скидк[аиу]|акция|готов(?:ый|ые) аккаунт[ыа]?|sale|for sale|buy now|price list) /.test(words);
    const directOffer = / (?:продам|продаю|продаем|скупаю|скупаем|сдам|сдаю|сдаем|сделаю|доставлю|принима(?:ю|ем) заказы|предлага(?:ю|ем) услуги|оказыва(?:ю|ем) услуги|изготовлю|бесплатная доставка) /.test(words);
    const order = / (?:за подробностями|за деталями|пишите|пиши|звоните|звони|обращайтесь|свяжитесь|оформляйте|успейте|записывайтесь|подробности|детали|связь|отклик|запись открыта|напиши(?:те)?|заказ(?:ать|ы)?|закажи(?:те)?|купи(?:ть|те)?|купить прямо сейчас|забрать|сделать заказ|в наличии|бронь|за интересом|dm me|contact us|order now|book now) /.test(words);
    const invite = / (?:подписывай(?:ся|тесь)|подпиши(?:сь|тесь)|подписка на|вступай(?:те)?|вступить|присоединяй(?:ся|тесь)|присоединиться|переходи(?:те)?|заходи(?:те)?|загляни(?:те)?|регистрируй(?:ся|тесь)|регистрироваться|приглаша(?:ю|ем)|поддержите подпиской|join|subscribe|sign up) /.test(words);
    const target = / (?:мой канал|мои каналы|наш канал|наш новый канал|мой новый канал|моя группа|наша группа|наш чат|мой чат|мой бот|наш бот|наш магазин|мой магазин|наш сайт|на канал|в канал|в группу|в наш чат|ссылка в профиле|ссылка на канал|ссылка на чат|my channel|our channel|my group|our group|our shop|the channel|the group) /.test(words);
    const launch = / (?:создал(?:а)?|открыли?|запустил(?:а|и)?|стартовал(?:а)?|новый|новая|наш новый|мой новый) (?:тг |телеграм |telegram )?(?:канал|чат|группу|группа|магазин|проект|бота|бот|сервер) /.test(words);
    const promo = / (?:промо ?код|промик|реферальная ссылка|реферальный код|партнерская ссылка|скидка по коду|promo code|referral link|discount code) /.test(words);
    const incentive = / (?:бонус(?:ы|ом)?|скидк[аиу]|получи(?:те)?|дарим|действует|активируй(?:те)?|используй(?:те)?|введи(?:те)?|применяй(?:те)?|по моему коду|по нашему коду|подарок|розыгрыш|призы|гаранти[яией]|free bonus|use code|get a bonus|claim your) /.test(words);
    const recruiting = / (?:приглашаем на работу|набираем в команду|нужны сотрудники|требуются сотрудники|набираем сотрудников|подработк[аиу]|заработ[а-я]+|пассивный доход|дополнительный доход|заработок|удаленная работа|работа удаленно|на удаленку|оплата за день|ищем курьеров|ищем менеджеров|вакансии?|инвестиции) /.test(words);
    const marketing = /(?:^|[\s[])[#[]?(?:реклама|на правах рекламы|sponsored)(?=[\]\s.:!]|$)/iu.test(text);

    // Обсуждение рекламы и запросы на рекомендацию могут содержать похожие слова.
    const discussion = /^ (?:где|у кого|как|можно ли|кто знает где|подскажите где|кто продает) (?:можно |лучше )?(?:купить|заказать|продает|найти|обменять) /.test(words) ||
      /^ (?:не |никогда не )?(?:ведитесь|переходите по подозрительным|покупайте у мошенников)|^ (?:это мошенники|внимание мошенники|осторожно мошенники|жалоба на рекламу|пример рекламы|запрещена реклама|реклама запрещена|почему это реклама) /.test(words);
    if (discussion && !directOffer && !promo) return null;

    if (promo && (incentive || invite || order || price || (contact && offer))) return "промокод или реферальное предложение";
    const promote = / (?:подписывай(?:ся|тесь)|подпиши(?:сь|тесь)|вступай(?:те)?|вступить|присоединяй(?:ся|тесь)|регистрируй(?:ся|тесь)|регистрироваться|subscribe|join|sign up) /.test(words);
    if ((promote && (telegramLink || (target && contact))) ||
        (invite && target && (contact || / (?:мой|наш|моя|наша|my|our) /u.test(words))) ||
        (invite && incentive && contact && / (?:розыгрыш|призы|подарок|бонус(?:ы)?) /.test(words)) ||
        (launch && contact && (telegramLink || incentive || order))) return "продвижение канала, группы или магазина";
    const standaloneOffer = /^ (?:продам|продаю|продаем|сдам|сдаю|сдаем|сделаю на заказ|принимаю заказы) \p{L}/u.test(words) &&
      !/ (?:когда накоплю|если куплю|если решу|может быть|пока думаю|когда нибудь) /.test(words);
    if ((offer && (price || (order && (contact || directOffer)))) || standaloneOffer ||
        (directOffer && directContact) || (marketing && (offer || (contact && (invite || incentive || order))))) return "коммерческое предложение";
    if (recruiting && (contact || price) && (order || invite || incentive || price)) return "реклама вакансии или заработка";
    if (message.forward_origin?.type === "channel" && contact && (order || invite) && (incentive || launch)) {
      return "пересланное рекламное объявление";
    }
    return null;
  }

  async function recordAdStrike(st, chatId, userId, message) {
    const reference = message.media_group_id ? "album:" + message.media_group_id : "msg:" + message.message_id;
    for (let attempt = 0; attempt < 4; attempt++) {
      const cs = modChatState(st, chatId);
      if (!cs.enabled || cs.adsEnabled === false) return null;
      const user = modUserState(cs, userId);
      const recent = user.recentAds || [];
      if (recent.includes(reference)) return { duplicate: true };
      user.ads = Math.min((user.ads || 0) + 1, 3);
      user.recentAds = [...recent.slice(-29), reference];
      try {
        await stateWrite(st);
        return { count: user.ads };
      } catch (error) {
        if (error.status !== 409 || attempt === 3) throw error;
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
        st = await stateRead();
      }
    }
  }

  async function moderateAdvertisement(st, message, reason) {
    const chatId = String(message.chat.id);
    const user = message.from;
    const result = await recordAdStrike(st, chatId, user.id, message);
    if (!result) return false;
    if (await deleteModeratedMessage(chatId, message.message_id)) {
      await gint.recordAction(message, "ad_removed");
    }
    if (result.duplicate) return true;

    const thread = message.is_topic_message ? message.message_thread_id : undefined;
    const notify = text => tgSend({ text, message_thread_id: thread }).catch(() => null);
    const mention = '<a href="tg://user?id=' + user.id + '">' + escapeHtml(user.first_name || String(user.id)) + '</a>';
    if (result.count === 1) {
      const warning = await notify("⚠️ " + mention + ", предупреждение за рекламу (" + reason + "). За повтор — мут на 3 часа.");
      if (warning?.ok) await gint.recordAction(message, "ad_warning");
      return true;
    }

    const mute = result.count === 2;
    if (mute && message.chat.type !== "supergroup") {
      const warning = await notify("⚠️ " + mention + ", второе нарушение за рекламу. Telegram позволяет выдать трёхчасовой мут в супергруппе.");
      if (warning?.ok) await gint.recordAction(message, "ad_warning");
      return true;
    }

    const action = mute
      ? await tgRestrict(chatId, user.id, Math.floor(Date.now() / 1000) + 3 * 60 * 60)
      : await tgBan(chatId, user.id, 0);
    if (!action?.ok || !(await action.json().catch(() => null))?.ok) {
      await notify("⚠️ Не удалось применить наказание за рекламу к " + mention + ". Проверь права бота на ограничение участников.");
      return true;
    }

    await gint.recordAction(message, mute ? "ad_mute" : "ad_ban");
    await notify(mute
      ? "🔇 " + mention + ", повторная реклама. Мут на 3 часа. Следующее нарушение — бессрочный бан."
      : "🚫 " + mention + ", третье нарушение за рекламу. Бан бессрочный.");
    return true;
  }

  async function deleteModeratedMessage(chatId, messageId) {
    if (!messageId) return false;
    const response = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/deleteMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId })
    }).catch(() => null);
    return Boolean(response?.ok && (await response.json().catch(() => null))?.ok);
  }

  async function runModeration(message) {
    const chat = message.chat;
    const from = message.from;
    if ((chat?.type !== "group" && chat?.type !== "supergroup") || !Number.isSafeInteger(from?.id) ||
        from.is_bot || message.sender_chat || message.is_automatic_forward || !(message.text || message.caption)) return false;

    const chatId = String(chat.id);
    const st = await stateRead();
    const cs = modChatState(st, chatId);
    if (!cs.enabled) return false;

    // Если объявление также содержит грубость, засчитываем рекламу один раз.
    const reason = cs.adsEnabled === false ? null : findAdvertisement(message);
    const bad = reason ? null : modFindBadWord(visibleWords(message), cs.words);
    if (!reason && !bad) return false;
    if ((await isChatAdmin(chatId, from.id)) !== false) return false;
    if (reason) return moderateAdvertisement(st, message, reason);

    const us = modUserState(cs, from.id);
    const reference = message.media_group_id ? "album:" + message.media_group_id : "msg:" + message.message_id;
    const recent = us.recentWords || [];
    if (recent.includes(reference)) {
      if (await deleteModeratedMessage(chatId, message.message_id)) {
        await gint.recordAction(message, "word_removed");
      }
      return true;
    }
    us.recentWords = [...recent.slice(-29), reference];
    us.warn = (us.warn || 0) + 1;
    const warnCount = us.warn;

    // Наказание по эскалации: warn 1–2 — предупреждение, 3 — мут, 4 — бан 1д, 5 — 7д, 6 — 30д, ≥7 — вечный
    let penalty = null;
    for (let i = 0; i < MOD_PENALTIES.length; i++) {
      if (warnCount >= MOD_PENALTIES[i].warn) penalty = MOD_PENALTIES[i];
    }
    const isWarningOnly = warnCount < 3; // 1–2 — только предупреждение, без мута/бана

    const firstName = from.first_name || ("Пользователь " + from.id);

    if (penalty?.type === "ban" && penalty.days === 0) us.warn = 0;
    await stateWrite(st);

    if (isWarningOnly) {
      const nextLabel = MOD_PENALTIES[0].label;
      const warning = await tgSend({
        text: "⚠️ <b>" + escapeHtml(firstName) + "</b>, это предупреждение <b>" + warnCount + "</b> за слово «" + escapeHtml(bad) + "».\n" +
          (warnCount === 1 ? "Будь внимательнее." : "Следующее нарушение — " + nextLabel + ".")
      }).catch(function () { return null; });
      if (warning?.ok) await gint.recordAction(message, "word_warning");
    } else if (penalty && penalty.type === "mute") {
      const until = Math.floor(Date.now() / 1000) + penalty.hours * 3600;
      const action = await tgRestrict(chatId, from.id, until);
      if (!action?.ok || !(await action.json()).ok) {
        await tgSend({ text: "Не удалось применить наказание. Проверь права бота в группе." });
        return true;
      }
      await gint.recordAction(message, "word_mute");
      await tgSend({
        text: "🔇 <b>" + escapeHtml(firstName) + "</b>, ты получил " + penalty.label + " за слово «" + escapeHtml(bad) + "» (нарушение №" + warnCount + ")."
      }).catch(function () { return null; });
    } else if (penalty && penalty.type === "ban") {
      const until = penalty.days > 0 ? Math.floor(Date.now() / 1000) + penalty.days * 86400 : 0; // 0 = навсегда
      const action = await tgBan(chatId, from.id, until);
      if (!action?.ok || !(await action.json()).ok) {
        await tgSend({ text: "Не удалось применить наказание. Проверь права бота в группе." });
        return true;
      }
      await gint.recordAction(message, "word_ban");
      await tgSend({
        text: "🚫 <b>" + escapeHtml(firstName) + "</b> получает " + penalty.label + " за слово «" + escapeHtml(bad) + "» (нарушение №" + warnCount + ")."
      }).catch(function () { return null; });
    }

    if (await deleteModeratedMessage(chatId, message.message_id)) {
      await gint.recordAction(message, "word_removed");
    }

    return true;
  }

  // Private, production-only moderation state; optimistic writes preserve concurrent changes.
  const moderationStore = createModerationStore();
  const stateRead = moderationStore.read;
  const stateWrite = moderationStore.write;

  // ---------- Маршрутизация ----------
  // Private GINT commands never enter the existing forwarding or Wikipedia routes.
  const gintMessage = update.edited_message || update.message;
  const gintHandled = gintMessage && await gint.handle(gintMessage, { edited: Boolean(update.edited_message) });
  // A malformed group command with free text must not bypass ordinary ad moderation.
  if (gintHandled && (gintMessage.chat?.type === "private" ||
      /^\/astroai(?:@[a-z0-9_]+)?\s+gint(?:\s+-[1-9]\d*(?:\s+[1-9]\d*)?)?(?:\s+[A-Za-z0-9_-]{32})?\s*$/i.test(
        (gintMessage.text ?? gintMessage.caption).replace(/^[\s\p{Cf}]+/u, "")))) {
    return res.status(200).json({ ok: true });
  }
  if (update.message?.new_chat_members) await gint.observeJoins(update.message);
  if (!gintHandled && !update.edited_message && update.message) await gint.observeContextSignals(update.message);
  // Справочник username → ID для /AstroAI User ID: запоминаем только тех, чьи сообщения
  // и так получает бот (писавшие в чат, участники, авторы реплаев). Ошибки не мешают работе.
  await userIdModule.observe(gintMessage, { getCache: getUserIdCache }).catch(() => null);
  let text = "";
  if (update.callback_query && await gint.handleCallback(update.callback_query)) {
    return res.status(200).json({ ok: true });
  }
  if (update.callback_query) {
    // Других кнопок у бота нет: подтверждаем нажатие, чтобы Telegram не крутил часики.
    return res.status(200).json({ ok: true });
  }
  const incomingMessage = update.edited_message || update.message;
  const moderationMessage = gintHandled && incomingMessage ? gintModule.maskGroupPassword(incomingMessage) : incomingMessage;
  const moderated = moderationMessage && await runModeration(moderationMessage).catch(error => {
    if (!(error instanceof BotStateError)) throw error;
    console.warn(error.message);
    return false;
  });
  if (moderated || gintHandled) return res.status(200).json({ ok: true });
  if (update.edited_message) return res.status(200).json({ ok: true });

  if (update.message) {
    // /AstroAI admin ban|mute|punish — ручное наказание участника с выбором меры.
    const adminPunishHandled = await adminPunishModule.handle(update.message, {
      send: tgSend,
      token: TELEGRAM_TOKEN,
      botUsername: process.env.BOT_USERNAME || "AstroAI_1324bot",
      getCache: getAdminPunishCache,
      getUserIdCache: getUserIdCache,
      isChatAdmin,
      restrict: tgRestrict,
      ban: tgBan,
      unmute: tgUnmute,
      unban: tgUnban,
      resetWarnings: async (chatIdValue, userIdValue) => {
        try {
          const st = await stateRead();
          const cs = modChatState(st, String(chatIdValue));
          const us = modUserState(cs, String(userIdValue));
          if (us.warn || us.ads) {
            us.warn = 0;
            us.ads = 0;
            await stateWrite(st);
          }
          return true;
        } catch (error) {
          if (error instanceof BotStateError) {
            console.warn(error.message);
            return false;
          }
          throw error;
        }
      }
    }).catch(error => {
      console.warn("Ручное наказание недоступно:", error && error.message || error);
      return false;
    });
    if (adminPunishHandled) {
      res.status(200).json({ ok: true });
      return;
    }
  }

  // /AstroAI Запись на Госрасстрел — шуточная пошаговая запись и талон с сайта.
  // Обрабатывается до остальных команд, чтобы ловить и текстовые ответы, и фото.
  if (update.message) {
    const gosHandled = await gosrasstrelModule.handle(update.message, {
      send: tgSend,
      token: TELEGRAM_TOKEN,
      botUsername: process.env.BOT_USERNAME || "AstroAI_1324bot",
      getCache: getGosrasstrelCache,
      waitUntil: promise => waitUntil(promise)
    }).catch(error => {
      console.warn("Госрасстрел недоступен:", error && error.message || error);
      return false;
    });
    if (gosHandled) {
      res.status(200).json({ ok: true });
      return;
    }
  }

  if (update.message && update.message.text) {
    // Админ-команды (только для админов группы)
    const adminCmd = await handleAdminCommand(update.message).catch(async error => {
      if (!(error instanceof BotStateError)) throw error;
      console.warn(error.message);
      await tgSend({
        text: error.status === 409 ? "Настройки изменились одновременно. Повтори команду." : "Настройки модерации временно недоступны.",
        message_thread_id: update.message.is_topic_message ? update.message.message_thread_id : undefined,
        reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true }
      });
      return true;
    });
    if (adminCmd) {
      res.status(200).json({ ok: true });
      return;
    }

    // /AstroAI Games — игры (города, цепочка слов, случайные слова) и ходы в активной игре.
    // Обрабатывается раньше Talk, чтобы ход в игре не ушёл в ИИ-собеседника.
    const gamesHandled = await gamesModule.handle(update.message, {
      send: tgSend,
      token: TELEGRAM_TOKEN,
      botUsername: process.env.BOT_USERNAME || "AstroAI_1324bot",
      getCache: getGamesCache,
      stopTalk: message => talkModule.stopForMessage(message, { getCache: getTalkCache })
    }).catch(error => {
      console.warn("Games недоступны:", error && error.message || error);
      return false;
    });
    if (gamesHandled) {
      res.status(200).json({ ok: true });
      return;
    }

    // /AstroAI Talk — разговор с ИИ-собеседником (ответ в waitUntil, чтобы Telegram не ждал).
    const talked = await talkModule.handle(update.message, {
      send: tgSend,
      typing: tgTyping,
      getCache: getTalkCache,
      token: TELEGRAM_TOKEN,
      botUsername: process.env.BOT_USERNAME || "AstroAI_1324bot",
      config: talkModule.configFromEnv(process.env),
      defer: promise => waitUntil(promise)
    }).catch(error => {
      console.warn("Talk недоступен:", error && error.message || error);
      return false;
    });
    if (talked) {
      res.status(200).json({ ok: true });
      return;
    }

    // /AstroAI User ID — узнать Telegram ID по @username, ответом на сообщение или свой.
    const userIdHandled = await userIdModule.handle(update.message, {
      send: tgSend,
      token: TELEGRAM_TOKEN,
      botUsername: process.env.BOT_USERNAME || "AstroAI_1324bot",
      getCache: getUserIdCache
    }).catch(error => {
      console.warn("User ID недоступен:", error && error.message || error);
      return false;
    });
    if (userIdHandled) {
      res.status(200).json({ ok: true });
      return;
    }

    const calc = await handleCalc(update.message);
    if (calc) {
      res.status(200).json({ ok: true });
      return;
    }

    // /AstroAI music [исполнитель — название] — до Википедии, иначе ушло бы в неё.
    const musicCmd = await ligaudioModule.handleCommand(update.message, {
      token: TELEGRAM_TOKEN, send: tgSend, getPromptCache, waitUntil
    }).catch(() => false);
    if (musicCmd) {
      res.status(200).json({ ok: true });
      return;
    }

    // /AstroAI Pictures — Google Flow (браузер с куками FLOW_COOKIES или API USEAPI_TOKEN),
    // запасной SANA. Ответ Telegram сразу, генерация — в waitUntil.
    if (picturesModule.command(update.message, process.env.BOT_USERNAME || "AstroAI_1324bot")) {
      if (!PICTURES_ENABLED) {
        res.status(200).json({ ok: true });
        return;
      }
      const flow = process.env.FLOW_COOKIES ? {
        cookies: process.env.FLOW_COOKIES,
        timeoutMs: 240000
      } : process.env.USEAPI_TOKEN ? {
        apiToken: process.env.USEAPI_TOKEN,
        model: process.env.FLOW_MODEL || "nano-banana-2-lite",
        aspectRatio: process.env.FLOW_ASPECT || "1:1",
        email: process.env.FLOW_EMAIL || ""
      } : null;
      waitUntil(picturesModule.handleMedia(update.message, {
        send: tgSend, token: TELEGRAM_TOKEN,
        botUsername: process.env.BOT_USERNAME || "AstroAI_1324bot",
        flow
      }).catch(() => console.warn("Pictures delivery unavailable")));
      res.status(200).json({ ok: true });
      return;
    }

    const astro = await handleAstro(update.message.text);
    if (astro) {
      res.status(200).json({ ok: true });
      return;
    }
    // КОМАНДЫ (кроме /AstroAI) обрабатываются ниже как обычно
  }

  // Ответ на вопрос «Название Трека?» — в группах и в личке (следующее сообщение
  // автора вопроса или реплай на сообщение бота).
  if (update.message && update.message.text &&
      await ligaudioModule.handleReply(update.message, { token: TELEGRAM_TOKEN, send: tgSend, getPromptCache, waitUntil })
        .catch(() => false)) {
    return res.status(200).json({ ok: true });
  }

  // --- /forward_info: показать ID этого чата для FORWARD_TO_CHAT_ID (только админы группы) ---
  const forwardInfo = update.message && update.message.text
    ? update.message.text.trim().match(/^\/forward_info(?:@([a-z0-9_]+))?$/i)
    : null;
  if (forwardInfo) {
    const botUsername = process.env.BOT_USERNAME || "AstroAI_1324bot";
    const addressed = forwardInfo[1];
    if (!addressed || addressed.toLowerCase() === botUsername.toLowerCase()) {
      const msg = update.message;
      const srcChat = msg.chat || {};
      const fields = {};
      if (msg.is_topic_message && Number.isSafeInteger(msg.message_thread_id) && msg.message_thread_id > 0) {
        fields.message_thread_id = msg.message_thread_id;
      }
      if (Number.isSafeInteger(msg.message_id) && msg.message_id > 0) {
        fields.reply_parameters = { message_id: msg.message_id, allow_sending_without_reply: true };
      }
      let infoText;
      if (srcChat.type !== "group" && srcChat.type !== "supergroup") {
        // В личке и каналах команда недоступна: ID чата видят только админы группы.
        infoText = "Эта команда работает только в группах и доступна их администраторам.";
      } else {
        const chatId = String(srcChat.id);
        // Анонимный админ пишет от имени группы: sender_chat совпадает с этим чатом.
        const anonymousAdmin = isAnonymousGroupAdmin(msg);
        const fromId = msg.from && msg.from.id;
        const allowed = anonymousAdmin ? true : await isChatAdmin(chatId, fromId);
        if (allowed === null || allowed === undefined) {
          infoText = "⚠️ Не удалось проверить права администратора. Попробуй ещё раз чуть позже.";
        } else if (!allowed) {
          infoText = "⛔ Эта команда только для админов группы.";
        } else {
          infoText = "ID этого чата: <code>" + srcChat.id + "</code>\n\n" +
            "Пропиши его в env FORWARD_TO_CHAT_ID (для канала — с минусом, например <code>-1001234567890</code>).";
        }
      }
      await tgSend(Object.assign(fields, { text: infoText })).catch(function () { return null; });
      res.status(200).json({ ok: true });
      return;
    }
  }

  if (update.message && update.message.text === "/start") {
    await tgSend({ text: astroWelcomeText() });
    return res.status(200).json({ ok: true });
  }

  // Обычный текст в личке — поиск песни и отправка аудио (дожидаемся, чтобы файл точно ушёл).
  if (update.message && update.message.text && update.message.chat?.type === "private") {
    await ligaudioModule.handleQuery(update.message, { token: TELEGRAM_TOKEN, send: tgSend })
      .catch(() => console.warn("Ligaudio delivery unavailable"));
    return res.status(200).json({ ok: true });
  }

  res.status(200).json({ ok: true });
}
