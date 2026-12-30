import { getCache, waitUntil } from "@vercel/functions";
import { clipieConfigured, createClipie } from "../lib/clipie.cjs";
import jukeboxCatalog from "../lib/jukebox-catalog.cjs";
import gintModule from "../lib/gint.cjs";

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
  if (!secret) return res.status(503).json({ ok: false });
  if (req.headers?.["x-telegram-bot-api-secret-token"] !== secret) {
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

  const gint = gintModule.createGint({
    isChatAdmin,
    async deletePrivateCommand(userId, messageId) {
      // Only called for the allowlisted user's own credential-bearing DM.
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

  // ---------- /AstroAI Pictures / Video / Edit : мультимедиа-генерация через Pollinations ----------
  // Картинки работают и без ключа (бесплатный режим, с водяным знаком).
  // Видео и редактирование требуют API-ключ (env POLLINATIONS_KEY), иначе бот честно объяснит.
  async function translateRuToEn(text) {
    try {
      const r = await fetch(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=ru&tl=en&dt=t&q=" + encodeURIComponent(text),
        { headers: { "User-Agent": "Mozilla/5.0 AstroAIBot" } }
      );
      if (!r.ok) return null;
      const j = await r.json();
      if (j && j[0] && j[0][0] && j[0][0][0]) {
        const tr = String(j[0][0][0]).trim();
        return tr || null;
      }
      return null;
    } catch (e) { return null; }
  }

  function hasPollinationsKey() {
    return !!(process.env.POLLINATIONS_KEY && String(process.env.POLLINATIONS_KEY).trim());
  }

  async function sendMediaFile(kind, blob, filename, caption) {
    const isVideo = kind === "video";
    const fd = new FormData();
    fd.append("chat_id", String(chatId));
    if (caption) fd.append("caption", caption);
    fd.append(isVideo ? "video" : "photo", blob, filename);
    const sendR = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/send" + (isVideo ? "Video" : "Photo"), {
      method: "POST",
      body: fd
    }).catch(function () { return null; });
    const sj = sendR ? await sendR.json().catch(function () { return null; }) : null;
    return sj;
  }

  function clipieMedia() {
    return createClipie({
      telegramToken: TELEGRAM_TOKEN, chatId, updateId: update.update_id,
      say: tgSend, defer: waitUntil,
      cache: getCache({ namespace: "astroai-clipie-" + TELEGRAM_TOKEN.split(":")[0] })
    });
  }

  async function handlePictures(message) {
    const msgText = message && message.text ? String(message.text) : "";
    const m = msgText.match(/^\/astroai\s+pictures?(?:\s+([\s\S]+))?$/i);
    if (!m) return null;

    const prompt = m[1] ? m[1].trim() : "";
    if (!prompt) {
      await tgSend({
        text: "🎨 <b>AstroAI Pictures</b>\n\n" +
          "Напиши, что сгенерировать, после команды:\n" +
          "• <code>/AstroAI Pictures лес зимой</code>\n" +
          "• <code>/AstroAI Pictures кот в шляпе</code>\n" +
          "• <code>/AstroAI Pictures космический корабль</code>\n\n" +
          "Могу сгенерировать почти всё — просто опиши словами."
      });
      return { ok: true };
    }

    if (clipieConfigured()) return clipieMedia().queue("image", prompt, message);
    await tgSend({ text: "🎨 Генерирую картинку…" }).catch(function () { return null; });

    // Русский запрос переводим на английский — так генератор понимает точнее
    let genPrompt = prompt;
    const en = await translateRuToEn(prompt);
    if (en) genPrompt = en;

    try {
      const MAX_TRY = 3;
      let lastErr = "";
      let blob = null;
      for (let attempt = 1; attempt <= MAX_TRY; attempt++) {
        // С ключом — качественные модели и без водяного знака; без ключа — бесплатный режим (сознательно оставляем nologo=true)
        let url;
        if (hasPollinationsKey()) {
          url = "https://gen.pollinations.ai/image/" + encodeURIComponent(genPrompt) +
            "?model=black-forest-labs/flux.1-schnell&width=1024&height=1024&seed=" + Math.floor(Math.random() * 100000) +
            "&key=" + encodeURIComponent(String(process.env.POLLINATIONS_KEY).trim());
        } else {
          url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(genPrompt) +
            "?nologo=true&width=512&height=512&seed=" + Math.floor(Math.random() * 100000);
        }
        try {
          const imgResp = await fetch(url, { headers: { "User-Agent": "AstroAIBot/1.0 (Telegram)" }, redirect: "follow" });
          if (!imgResp || !imgResp.ok) {
            lastErr = "HTTP " + (imgResp && imgResp.status || "нет ответа");
            if (attempt < MAX_TRY) { await new Promise(r => setTimeout(r, 2500)); }
            continue;
          }
          const b = await imgResp.blob();
          if (!b || b.size < 1000) {
            lastErr = "пустая картинка";
            if (attempt < MAX_TRY) { await new Promise(r => setTimeout(r, 2500)); }
            continue;
          }
          blob = b;
          break;
        } catch (e2) {
          lastErr = String(e2 && e2.message || e2);
          if (attempt < MAX_TRY) { await new Promise(r => setTimeout(r, 2500)); }
        }
      }

      if (!blob) {
        let extra = "";
        if (!hasPollinationsKey()) {
          extra = "\n\n💡 Без ключа генерация ограничена (водяной знак, очередь). Чтобы получать картинки без знака и быстрее — нужен ключ Pollinations (env POLLINATIONS_KEY).";
        }
        await tgSend({
          text: "⚠️ Не получилось сгенерировать картинку (" + lastErr + ").\n" +
            "Сервис генерации иногда занят — попробуй через минуту или напиши запрос проще." + extra
        }).catch(function () { return null; });
        return { ok: true };
      }

      const sj = await sendMediaFile("photo", blob, "image.jpg", "🎨 " + prompt);
      if (sj && sj.ok) {
        return { ok: true };
      }
      const sendErr = (sj && sj.description) || "unknown";
      await tgSend({
        text: "Картинка готова, но Telegram не смог её отправить (" + sendErr + ").\nВот ссылка: " + (hasPollinationsKey() ? "https://gen.pollinations.ai/image/" + encodeURIComponent(genPrompt) + "?model=black-forest-labs/flux.1-schnell" : "https://image.pollinations.ai/prompt/" + encodeURIComponent(genPrompt) + "?nologo=true&width=512&height=512")
      }).catch(function () { return null; });
      return { ok: true };
    } catch (e) {
      await tgSend({ text: "Ошибка генерации: " + String(e && e.message || e) }).catch(function () { return null; });
      return { ok: true };
    }
  }

  // ---------- /AstroAI Video <описание> : текст → видео ----------
  async function handleVideo(message) {
    const msgText = message && message.text ? String(message.text) : "";
    const m = msgText.match(/^\/astroai\s+video(?:\s+([\s\S]+))?$/i);
    if (!m) return null;

    const prompt = m[1] ? m[1].trim() : "";
    if (!prompt) {
      await tgSend({
        text: "🎬 <b>AstroAI Video</b>\n\n" +
          "Напиши, что снять, после команды:\n" +
          "• <code>/AstroAI Video кот идёт по снегу</code>\n" +
          "• <code>/AstroAI Video закат на море</code>\n" +
          "• <code>/AstroAI Video робот танцует</code>\n\n" +
          "Сгенерирую короткое видео по описанию."
      });
      return { ok: true };
    }

    if (clipieConfigured()) return clipieMedia().queue("video", prompt, message);
    if (!hasPollinationsKey()) {
      await tgSend({
        text: "🎬 <b>AstroAI Video</b>\n\n" +
          "Видео-генерация требует API-ключ (бесплатно без ключа Pollinations видео не генерирует).\n\n" +
          "Получи ключ на enter.pollinations.ai и добавь его в переменную <code>POLLINATIONS_KEY</code> — после этого /AstroAI Video заработает."
      });
      return { ok: true };
    }

    await tgSend({ text: "🎬 Генерирую видео (это может занять до минуты)…" }).catch(function () { return null; });

    let genPrompt = prompt;
    const en = await translateRuToEn(prompt);
    if (en) genPrompt = en;
    const key = String(process.env.POLLINATIONS_KEY).trim();

    try {
      const url = "https://gen.pollinations.ai/video/" + encodeURIComponent(genPrompt) +
        "?model=google/veo-3.1-fast&duration=4&key=" + encodeURIComponent(key);
      const vidResp = await fetch(url, { headers: { "User-Agent": "AstroAIBot/1.0 (Telegram)" }, redirect: "follow" });
      if (!vidResp || !vidResp.ok) {
        let errText = "HTTP " + (vidResp && vidResp.status || "нет ответа");
        try { const ej = await vidResp.json(); if (ej && ej.error && ej.error.message) errText = String(ej.error.message); } catch (e) {}
        await tgSend({ text: "⚠️ Не получилось сгенерировать видео (" + errText + ").\nПроверь ключ POLLINATIONS_KEY или попробуй позже." }).catch(function () { return null; });
        return { ok: true };
      }
      const blob = await vidResp.blob();
      if (!blob || blob.size < 1000) {
        await tgSend({ text: "Видео пустое — попробуй ещё раз." }).catch(function () { return null; });
        return { ok: true };
      }

      const sj = await sendMediaFile("video", blob, "video.mp4", "🎬 " + prompt);
      if (sj && sj.ok) {
        return { ok: true };
      }
      const sendErr = (sj && sj.description) || "unknown";
      // Не показываем ссылку сервиса: в ней может быть секретный POLLINATIONS_KEY.
      await tgSend({ text: "Видео готово, но Telegram не смог его отправить (" + sendErr + "). Попробуй ещё раз позже." }).catch(function () { return null; });
      return { ok: true };
    } catch (e) {
      await tgSend({ text: "Ошибка видео: " + String(e && e.message || e) }).catch(function () { return null; });
      return { ok: true };
    }
  }

  // ---------- /AstroAI Edit <что изменить> : редактирование приложенной картинки ----------
  async function handleEdit(message) {
    const msgText = message.caption || message.text || "";
    const m = msgText.match(/^\/astroai\s+edit(?:\s+([\s\S]+))?$/i);
    if (!m) return null;

    const prompt = m[1] ? m[1].trim() : "";
    if (!prompt) {
      await tgSend({
        text: "✏️ <b>AstroAI Edit</b>\n\n" +
          "Отправь <b>картинку</b> с подписью:\n" +
          "<code>/AstroAI Edit добавь луну</code>\n" +
          "или\n" +
          "<code>/AstroAI Edit убери предмет с фона</code>\n\n" +
          "Прикрепи фото к сообщению — я отредактирую его по твоей инструкции."
      });
      return { ok: true };
    }

    // Нужна приложенная картинка от пользователя
    const photo = message.photo?.at(-1) || (clipieConfigured() ? message.reply_to_message?.photo?.at(-1) : null);
    if (!photo) {
      await tgSend({
        text: "✏️ Чтобы отредактировать картинку, <b>прикрепи её к сообщению</b> вместе с командой:\n" +
          "<code>/AstroAI Edit добавь луну</code>\n\n(сейчас я вижу только текст, без фото)"
      });
      return { ok: true };
    }

    if (clipieConfigured()) return clipieMedia().queue("image", prompt, message, photo);
    if (!hasPollinationsKey()) {
      await tgSend({
        text: "✏️ Редактирование картинок требует API-ключ (бесплатно без ключа Pollinations редактирование не работает).\n\n" +
          "Получи ключ на enter.pollinations.ai и добавь его в переменную <code>POLLINATIONS_KEY</code>."
      });
      return { ok: true };
    }

    await tgSend({ text: "✏️ Редактирую картинку…" }).catch(function () { return null; });
    const key = String(process.env.POLLINATIONS_KEY).trim();

    try {
      // Скачиваем присланное фото из Telegram
      const fileR = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/getFile?file_id=" + photo.file_id)
        .catch(function () { return null; });
      const fj = fileR ? await fileR.json().catch(function () { return null; }) : null;
      if (!fj || !fj.ok || !fj.result || !fj.result.file_path) {
        await tgSend({ text: "Не смог получить приложенное фото." }).catch(function () { return null; });
        return { ok: true };
      }
      const fileUrl = "https://api.telegram.org/file/bot" + TELEGRAM_TOKEN + "/" + fj.result.file_path;
      const imgResp = await fetch(fileUrl).catch(function () { return null; });
      if (!imgResp || !imgResp.ok) {
        await tgSend({ text: "Не смог скачать фото из Telegram." }).catch(function () { return null; });
        return { ok: true };
      }
      const imgBlob = await imgResp.blob();

      // Отправляем на редактирование (image + prompt)
      const fd = new FormData();
      fd.append("image", imgBlob, "source.jpg");
      fd.append("prompt", prompt);
      const editResp = await fetch("https://gen.pollinations.ai/v1/images/edits?model=black-forest-labs/flux-3-image&key=" + encodeURIComponent(key), {
        method: "POST",
        headers: { "User-Agent": "AstroAIBot/1.0 (Telegram)" },
        body: fd
      }).catch(function () { return null; });
      if (!editResp || !editResp.ok) {
        let errText = "HTTP " + (editResp && editResp.status || "нет ответа");
        try { const ej = await editResp.json(); if (ej && ej.error && ej.error.message) errText = String(ej.error.message); } catch (e) {}
        await tgSend({ text: "⚠️ Не получилось отредактировать (" + errText + ").\nПроверь ключ POLLINATIONS_KEY или попробуй позже." }).catch(function () { return null; });
        return { ok: true };
      }

      let resultBlob;
      // OpenAI-совместимый эндпоинт может вернуть JSON с b64_json
      if ((editResp.headers.get("content-type") || "").indexOf("application/json") !== -1) {
        const jr = await editResp.json().catch(function () { return null; });
        let b64 = "";
        if (jr && jr.data && jr.data[0]) b64 = jr.data[0].b64_json || "";
        if (b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi);
          resultBlob = new Blob([bytes], { type: "image/jpeg" });
        }
      } else {
        resultBlob = await editResp.blob();
      }
      if (!resultBlob || resultBlob.size < 1000) {
        await tgSend({ text: "Результат редактирования пустой — попробуй ещё раз." }).catch(function () { return null; });
        return { ok: true };
      }

      const sj = await sendMediaFile("photo", resultBlob, "edit.jpg", "✏️ " + prompt);
      if (sj && sj.ok) {
        return { ok: true };
      }
      const sendErr = (sj && sj.description) || "unknown";
      await tgSend({ text: "Готово, но Telegram не смог отправить результат (" + sendErr + ")." }).catch(function () { return null; });
      return { ok: true };
    } catch (e) {
      await tgSend({ text: "Ошибка редактирования: " + String(e && e.message || e) }).catch(function () { return null; });
      return { ok: true };
    }
  }

  // ---------- /AstroAI <запрос> : поиск по Википедии ----------
  // Текст приветствия / перечня всех функций
  function astroWelcomeText() {
    return (
      "👋 <b>Привет! Я бот AstroAI.</b>\n\n" +
      "Нажми на команду в рамке — она скопируется целиком.\n\n" +
      "🧮 <b>Калькулятор</b>\n" +
      "<code>/AstroAI Calculator (8-3)*4^2</code>\n" +
      "Решит пример и объяснит решение по шагам.\n\n" +
      "🎨 <b>Картинка</b>\n" +
      "<code>/AstroAI Pictures кот в шляпе</code>\n" +
      "Создаст изображение по описанию.\n\n" +
      "🎬 <b>Видео</b>\n" +
      "<code>/AstroAI Video закат на море</code>\n" +
      "Создаст короткое видео.\n\n" +
      "✏️ <b>Редактирование фото</b>\n" +
      "<code>/AstroAI Edit добавь луну</code>\n" +
      "Изменит приложенное фото.\n\n" +
      "🎵 <b>Музыка</b>\n" +
      "<code>/AstroAI Music DJ PESO — MONTAGEM RELAXANTE</code>\n" +
      "Найдёт трек в Telegram.\n\n" +
      "📚 <b>Википедия</b>\n" +
      "<code>/AstroAI Почему небо голубое?</code>\n" +
      "Найдёт короткий ответ.\n\n" +
      "🛡️ <b>Группа и админы</b>\n" +
      "<code>/AstroAI admin</code>\n" +
      "Откроет настройки модерации группы.\n\n" +
      "<code>/forward_info</code>\n" +
      "Покажет ID чата для пересылки.\n\n" +
      "💬 <b>Пересылка из лички</b>\n" +
      "Напиши сообщение в личку — я перешлю его в настроенный чат.\n\n" +
      "<code>/start</code> — показать это сообщение ещё раз"
    );
  }

  async function handleAstro(text) {
    const m = text.match(/^\/astroai(?:\s+([\s\S]+))?$/i);
    if (!m) return null;
    const query = m[1] ? m[1].trim() : "";
    // /AstroAI start (или help/помощь) — поздороваться и рассказать о функциях
    if (/^(start|старт|help|помощь|справка|команды|menu|меню)$/i.test(query)) {
      await tgSend({ text: astroWelcomeText() });
      return { ok: true };
    }
    if (!query) {
      await tgSend({ text: "Напиши вопрос после команды.\nПример: <code>/AstroAI Почему небо голубое?</code>\n<code>/AstroAI help</code> — список команд." });
      return { ok: true };
    }

    try {
      // Поиск по Википедии
      const enc = encodeURIComponent(query);
      const searchRes = await fetch(
        "https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=" + enc +
        "&srlimit=3&format=json&origin=*&utf8=1",
        { headers: { "User-Agent": "AstroAIBot/1.0 (Telegram)" } }
      );
      const searchJson = await searchRes.json();
      const hits = searchJson && searchJson.query && searchJson.query.search ? searchJson.query.search : [];
      if (!hits.length) {
        await tgSend({ text: "Ничего не нашёл по запросу: " + escapeHtml(query) + ".\nПопробуй другую формулировку." });
        return { ok: true };
      }

      const topTitle = hits[0].title;
      const extractRes = await fetch(
        "https://ru.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&titles=" +
        encodeURIComponent(topTitle) + "&format=json&origin=*&utf8=1&exintro=1&exlimit=1",
        { headers: { "User-Agent": "AstroAIBot/1.0 (Telegram)" } }
      );
      const extractJson = await extractRes.json();
      const pages = extractJson && extractJson.query && extractJson.query.pages ? extractJson.query.pages : {};
      let extract = "";
      for (const k in pages) { if (pages[k] && pages[k].extract) { extract = pages[k].extract; break; } }

      // Короткий ответ, но не обрываем на полуслове — по предложениям
      const wikiLink = "https://ru.wikipedia.org/wiki/" + encodeURIComponent(topTitle.replace(/ /g, "_"));
      let answer = "<b>" + escapeHtml(topTitle) + "</b>\n";
      if (extract) {
        const clean = extract.trim().replace(/\s+/g, " ");
        // Разбиваем на предложения (сохраняя знаки препинания)
        const sentences = clean.match(/[^.!?]+[.!?]+/g) || [clean];
        let picked = "";
        for (const s of sentences) {
          const candidate = (picked ? picked + " " : "") + s.trim();
          if (candidate.length <= 320) {
            picked = candidate;
          } else {
            break;
          }
        }
        if (!picked) {
          // Очень длинное первое предложение — режем в его пределах по слову
          picked = clean.slice(0, 300).replace(/\s+\S*$/, "");
        }
        answer += escapeHtml(picked);
      } else {
        answer += escapeHtml(wikiLink);
      }

      await tgSend({ text: answer });
      return { ok: true };
    } catch (e) {
      const fallback = "Ошибка при поиске: " + String(e && e.message || e);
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
        permissions: { can_send_messages: true, can_send_media_messages: true, can_send_other_messages: true, can_add_web_page_previews: true }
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
    const msgText = message && message.text ? String(message.text) : "";
    const m = msgText.match(/^\/astroai\s+admin(?:\s+([\s\S]+))?$/i);
    if (!m) return null;
    const rest = (m[1] || "").trim();
    const chat = message.chat || {};
    const from = message.from || {};
    // Только группы и админы
    if (chat.type === "private") {
      await tgSend({ text: "Команда /AstroAI admin работает только в группах, где я админ." }).catch(function () { return null; });
      return { ok: true };
    }
    const chatId = String(chat.id);
    if (!(await isChatAdmin(chatId, from.id))) {
      await tgSend({ text: "⛔ Эта команда только для админов группы." }).catch(function () { return null; });
      return { ok: true };
    }

    const st = await stateRead();
    const cs = modChatState(st, chatId);
    const parts = rest.split(/\s+/);
    const sub = (parts[0] || "").toLowerCase();

    if (sub === "on") {
      cs.enabled = true;
      await stateWrite(st);
      await tgSend({ text: "🛡️ Модерация включена. Проверь настройки командой /AstroAI admin list." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "off") {
      cs.enabled = false;
      await stateWrite(st);
      await tgSend({ text: "🛡️ Модерация выключена." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "ads") {
      const setting = parts[1]?.toLowerCase();
      if (setting === "on" || setting === "off") {
        cs.adsEnabled = setting === "on";
        await stateWrite(st);
      }
      const status = cs.adsEnabled === false ? "выключено" : "включено";
      await tgSend({
        text: "Распознавание рекламы " + status + (cs.enabled ? "." : ". Общая модерация чата выключена.") +
          "\nКоманды: <code>/AstroAI admin ads on</code> и <code>/AstroAI admin ads off</code>."
      }).catch(() => null);
      return { ok: true };
    }
    if (sub === "add") {
      const word = parts.slice(1).join(" ").trim().toLowerCase();
      if (!word) {
        await tgSend({ text: "Напиши слово после add: <code>/AstroAI admin add дурак</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      if (cs.words.indexOf(word) === -1) cs.words.push(word);
      await stateWrite(st);
      await tgSend({ text: "➕ Добавил слово: <code>" + escapeHtml(word) + "</code>. Сейчас в списке: " + cs.words.length }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "remove") {
      const word = parts.slice(1).join(" ").trim().toLowerCase();
      const idx = cs.words.indexOf(word);
      if (idx === -1) {
        await tgSend({ text: "Такого слова нет в списке." }).catch(function () { return null; });
        return { ok: true };
      }
      cs.words.splice(idx, 1);
      await stateWrite(st);
      await tgSend({ text: "➖ Убрал слово: <code>" + escapeHtml(word) + "</code>. Осталось: " + cs.words.length }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "list") {
      const words = cs.words.length ? cs.words.map(function (w) { return "<code>" + escapeHtml(w) + "</code>"; }).join(", ") : "— нет своих —";
      await tgSend({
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
      await tgSend({ text: "🔄 Сбросил список слов и счётчики предупреждений." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "warn" && parts[1]) {
      const userId = parts[1].replace(/[^0-9-]/g, "");
      if (userId) {
        const us = modUserState(cs, userId);
        us.warn = 0;
        us.ads = 0;
        await stateWrite(st);
        await tgSend({ text: "🔄 Обнулил предупреждения пользователю " + userId + "." }).catch(function () { return null; });
        return { ok: true };
      }
    }
    if (sub === "unmute") {
      const userId = (parts[1] || "").replace(/[^0-9-]/g, "");
      if (!userId) {
        await tgSend({ text: "Укажи ID: <code>/AstroAI admin unmute ID</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      const r = await tgUnmute(chatId, userId);
      const ok = r && r.ok ? await r.json().catch(function () { return null; }) : null;
      if (ok && ok.ok) {
        await tgSend({ text: "🔊 Снял мут с пользователя " + userId + "." }).catch(function () { return null; });
      } else {
        await tgSend({ text: "⚠️ Не удалось снять мут (" + ((ok && ok.description) || "ошибка") + ").\nПроверь, что я админ группы." }).catch(function () { return null; });
      }
      return { ok: true };
    }
    if (sub === "unban") {
      const userId = (parts[1] || "").replace(/[^0-9-]/g, "");
      if (!userId) {
        await tgSend({ text: "Укажи ID: <code>/AstroAI admin unban ID</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      const r = await tgUnban(chatId, userId);
      const ok = r && r.ok ? await r.json().catch(function () { return null; }) : null;
      if (ok && ok.ok) {
        const us = modUserState(cs, userId);
        us.warn = 0;
        us.ads = 0;
        await stateWrite(st);
        await tgSend({ text: "🔓 Разбанил пользователя " + userId + " и обнулил его предупреждения." }).catch(function () { return null; });
      } else {
        await tgSend({ text: "⚠️ Не удалось разбанить (" + ((ok && ok.description) || "ошибка") + ").\nВозможно, пользователь не забанен или я не админ." }).catch(function () { return null; });
      }
      return { ok: true };
    }
    if (sub === "pardon") {
      const userId = (parts[1] || "").replace(/[^0-9-]/g, "");
      if (!userId) {
        await tgSend({ text: "Укажи ID: <code>/AstroAI admin pardon ID</code>" }).catch(function () { return null; });
        return { ok: true };
      }
      // Снимаем и мут, и бан (оба вызова безопасны — несуществующие игнорируются), плюс обнуляем счётчик
      await tgUnmute(chatId, userId);
      await tgUnban(chatId, userId);
      const us = modUserState(cs, userId);
      us.warn = 0;
      us.ads = 0;
      await stateWrite(st);
      await tgSend({ text: "🕊️ Помиловал " + userId + ": снял мут/бан и обнулил предупреждения." }).catch(function () { return null; });
      return { ok: true };
    }
    if (sub === "punishments" || sub === "punish") {
      const list = [];
      for (const uid in (cs.users || {})) {
        const u = cs.users[uid];
        if (u && (u.warn || u.ads)) list.push("• <code>" + escapeHtml(uid) + "</code> — реклама: " +
          (u.ads || 0) + ", запрещённые слова: " + (u.warn || 0));
      }
      await tgSend({
        text: "🛡️ <b>Наказания в этом чате</b>\n\n" +
          (list.length ? list.join("\n") : "Пока никого не наказывали.")
      }).catch(function () { return null; });
      return { ok: true };
    }

    // Подсказка
    await tgSend({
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
        "Работа с наказаниями (по ID пользователя):\n" +
        "• <code>/AstroAI admin unmute ID</code> — снять мут\n" +
        "• <code>/AstroAI admin unban ID</code> — разбанить\n" +
        "• <code>/AstroAI admin pardon ID</code> — полное помилование (мут+бан+предупреждения)\n" +
        "• <code>/AstroAI admin warn ID</code> — обнулить предупреждения\n" +
        "• <code>/AstroAI admin reset</code> — сбросить свои слова и счётчики\n\n" +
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

  // ---------- Состояние через GitHub Contents API ----------
  function b64enc(s) {
    const bytes = new TextEncoder().encode(s);
    let bin = "";
    bytes.forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin);
  }
  function b64dec(s) {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  const stateUrl = "https://api.github.com/repos/" +
    (process.env.STATE_REPO || "Coderion31/AstroAI-bot-state") + "/contents/state.json";
  const stateHeaders = { "User-Agent": "AstroAIBot" };
  if (process.env.GITHUB_STATE_TOKEN) stateHeaders.Authorization = "Bearer " + process.env.GITHUB_STATE_TOKEN;
  let stateSha;

  class BotStateError extends Error {
    constructor(operation, status) {
      super("Cannot " + operation + " bot state" + (status ? ": HTTP " + status : ""));
      this.status = status;
    }
  }

  async function fetchState(operation, options) {
    return fetch(stateUrl, { ...options, signal: AbortSignal.timeout(5000) }).catch(() => {
      throw new BotStateError(operation);
    });
  }

  async function stateRead() {
    const response = await fetchState("read", { headers: stateHeaders });
    if (response.status === 404) {
      stateSha = undefined;
      return {};
    }
    if (!response.ok) throw new BotStateError("read", response.status);
    try {
      const file = await response.json();
      if (!file.sha) throw new BotStateError("read");
      const data = JSON.parse(b64dec(file.content));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new BotStateError("read");
      stateSha = file.sha;
      return data;
    } catch {
      throw new BotStateError("read");
    }
  }

  async function stateWrite(obj) {
    const response = await fetchState("save", {
      method: "PUT",
      headers: { ...stateHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Update bot state",
        content: b64enc(JSON.stringify(obj)),
        sha: stateSha
      })
    });
    if (!response.ok) throw new BotStateError("save", response.status);
  }

  // ---------- /AstroAI Music ----------
  const MUSIC_PROMPT = "Название Трека?";
  const AUDIO_EXTENSION = /\.(mp3|m4a|ogg|oga|opus|wav|flac|aac)$/i;

  async function handleMusic(message) {
    const input = message.text.trim();
    const command = input.match(/^\/astroai(?:@([a-z0-9_]+))?\s+music(?:\s+([\s\S]+))?$/i);
    if (command?.[1] && command[1].toLowerCase() !== "astroai_1324bot") return true;
    if (!command && (!input || input.startsWith("/"))) return false;

    const thread = message.is_topic_message ? message.message_thread_id : undefined;
    const fields = {
      chat_id: chatId, message_thread_id: thread,
      reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true }
    };
    const botId = TELEGRAM_TOKEN.split(":")[0];
    const prompt = message.reply_to_message;
    const isPrompt = String(prompt?.from?.id) === botId && prompt.text?.toLowerCase() === MUSIC_PROMPT.toLowerCase();
    const owner = message.from?.id;
    const canAsk = Number.isSafeInteger(owner) && !message.sender_chat;
    const cache = getCache({ namespace: "astroai-music-prompts-" + botId });
    const key = "pending:" + chatId + ":" + (thread ?? 0) + ":" + owner;
    const name = (command?.[2] ?? (command ? "" : input)).trim();
    if (!command) {
      if (!canAsk || (prompt && !isPrompt)) return isPrompt;
      const session = await cache.get(key).catch(() => null);
      if (!session || (prompt && prompt.message_id !== session.promptId)) return isPrompt;
    } else if (!name) {
      if (!canAsk) {
        await tgSend({ ...fields, text: "Отправь команду со своего аккаунта или укажи название после /AstroAI Music." });
        return true;
      }
      const sent = await tgSend({
        ...fields,
        text: MUSIC_PROMPT,
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: "Исполнитель и название трека" }
      });
      if (sent?.ok && Number.isSafeInteger(sent.result?.message_id)) {
        await cache.set(key, { promptId: sent.result.message_id }, { ttl: 180 })
          .catch(() => tgSend({ ...fields, text: "Не удалось открыть запрос. Укажи название после /AstroAI Music." }));
      }
      return true;
    }

    if (canAsk) await cache.delete(key).catch(() => {});
    await sendAudioByName(name, fields);
    return true;
  }

  function musicKey(text) {
    return text.normalize("NFKC").toLowerCase().replace(/ё/g, "е")
      .replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function trackMatch(query, track) {
    const title = musicKey(track.title);
    const artist = musicKey(track.artist);
    const combined = artist ? [artist + " " + title, title + " " + artist] : [];
    if (query.artist) {
      if (query.title === title && query.artist === artist) return 3;
      if (combined.includes(query.full) || title === query.full || title === query.reversed) return 2;
      return 0;
    }
    if (combined.includes(query.full)) return 3;
    return query.full === title ? 2 : 0;
  }

  async function telegramMusicRequest(method, params) {
    const response = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(7000)
    });
    return response.json();
  }

  function trackText(value) {
    const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    return value.replace(/<[^>]*>/g, "").replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, code) => {
      if (!code.startsWith("#")) return entities[code.toLowerCase()];
      const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return point <= 0x10ffff ? String.fromCodePoint(point) : "";
    }).replace(/(?:https?:\/\/t\.me\/|@)\w+/gi, " ")
      .replace(/^[\s|•-]+|[\s|•-]+$/g, "").replace(/\s+/g, " ");
  }

  function telegramTracks(html, channel, query) {
    const results = [];
    for (const card of html.split('class="tgme_widget_message_document_wrap"').slice(1)) {
      const end = card.indexOf("</a>");
      if (end < 0 || end > 6000) continue;
      const document = card.slice(0, end);
      const post = document.match(/^\s+href="https:\/\/t\.me\/(\w{4,32})\/([1-9]\d{0,9})(?:\?single)?"/);
      if (!post || post[1].toLowerCase() !== channel.toLowerCase()) continue;
      if (!/class="tgme_widget_message_document_icon [^"]*\baudio\b[^"]*"/.test(document)) continue;
      const titleField = document.match(/class="tgme_widget_message_document_title[^"]*"[^>]*>([\s\S]*?)<\/div>/);
      const artistField = document.match(/class="tgme_widget_message_document_extra[^"]*"[^>]*>([\s\S]*?)<\/div>/);
      let title = trackText(titleField?.[1] || "").replace(AUDIO_EXTENSION, "").trim();
      let artist = trackText(artistField?.[1] || "");
      if (/^(?:<unknown>|unknown artist|неизвестный исполнитель)$/i.test(artist)) artist = "";
      if (!title || /^(audio|аудио)$/i.test(title)) continue;
      // В некоторых каналах исполнитель и название записаны в одном поле.
      const [left, right] = title.split(/\s+[-–—]\s+(.+)/s);
      if (right && (!artist || musicKey(left) === musicKey(artist) || musicKey(right) === musicKey(artist))) {
        const reversed = query.title === musicKey(left) || (artist && musicKey(right) === musicKey(artist));
        artist = reversed ? right : left;
        title = reversed ? left : right;
      }
      const messageId = Number(post[2]);
      results.push({ title, artist, channel, messageId, page: "https://t.me/" + channel + "/" + messageId });
    }
    return results;
  }

  async function searchTelegramChannel(channel, term, query) {
    const url = "https://t.me/s/" + channel + "?q=" + encodeURIComponent(term);

    const response = await fetch(url, {
      redirect: "error", headers: { Accept: "text/html" }, signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) throw new Error("Telegram search HTTP " + response.status);
    const html = await response.text();
    if (!html.includes("tgme_channel_info")) throw new Error("Channel preview unavailable");
    return telegramTracks(html, channel, query);
  }

  function telegramScore(query, track) {
    const exact = trackMatch(query, track);
    if (exact) return exact;
    // Неполные совпадения доступны только для явного выбора.
    const title = musicKey(track.title);
    const artist = musicKey(track.artist);
    if (!title) return 0;
    const words = new Set((artist + " " + title).split(" "));
    if (query.artist && !query.artist.split(" ").every(word => artist.split(" ").includes(word))) return 0;
    return query.full.split(" ").every(word => words.has(word)) ? 1 : 0;
  }

  function configuredMusicChannels(value) {
    return (value || "").split(/[\s,]+/).map(channel => channel.replace(/^@/, "").toLowerCase())
      .filter(channel => /^[a-z]\w{3,31}$/.test(channel));
  }

  async function searchPublicTelegram(query, title, source, audioChannels) {
    const defaults = ["yenglish", "linguahost", "miandandy", "miyagi_and", "brasilphonk", "brazilian_phonk", "phonk_trap", "krasherphonk"];
    const configured = configuredMusicChannels(process.env.MUSIC_TELEGRAM_CHANNELS);
    const channels = source ? [source] : [...new Set([...audioChannels, ...configured, ...defaults])].slice(0, 16);
    const pages = await Promise.allSettled(channels.map(channel => searchTelegramChannel(channel, title, query)));
    const tracks = pages.flatMap(page => page.status === "fulfilled" ? page.value : [])
      .map(track => ({ ...track, score: telegramScore(query, track) }))
      .filter(track => track.score >= 2).sort((a, b) => b.score - a.score);
    return {
      tracks: [...new Map(tracks.map(track => [track.page, track])).values()],
      available: pages.some(page => page.status === "fulfilled")
    };
  }

  async function sendApprovedTelegramAudio(tracks, audioChannels, fields) {
    const candidates = tracks.filter(track => audioChannels.has(track.channel.toLowerCase()));
    const checked = new Map();
    for (const track of candidates.slice(0, 3)) {
      if (!checked.has(track.channel)) {
        const response = await telegramMusicRequest("getChat", { chat_id: "@" + track.channel }).catch(() => null);
        const channel = response?.result;
        checked.set(track.channel, response?.ok && channel?.type === "channel" &&
          channel.username?.toLowerCase() === track.channel.toLowerCase() &&
          !channel.has_protected_content && Number.isSafeInteger(channel.id) ? channel.id : null);
      }
      const fromChatId = checked.get(track.channel);
      if (fromChatId === null) continue;
      const copied = await telegramMusicRequest("copyMessage", {
        ...fields, from_chat_id: fromChatId, message_id: track.messageId,
        caption: [track.artist, track.title].filter(Boolean).join(" — ").slice(0, 180)
      }).catch(() => null);
      if (copied?.ok) return true;
    }
    return false;
  }

  function findPublicDomainAudio(query) {
    const matches = [];
    let highest = 0;
    for (const [id, size, year, title, performers] of jukeboxCatalog) {
      const artists = performers.length ? performers : [""];
      for (const artist of artists) {
        const score = trackMatch(query, { title, artist });
        if (!score || score < highest) continue;
        if (score > highest) {
          highest = score;
          matches.length = 0;
        }
        matches.push({ id, size, year, title, artist: score >= 3 ? artist : artists[0], score });
      }
    }
    const versions = new Map();
    for (const track of matches) {
      const key = musicKey(track.title) + "|" + musicKey(track.artist);
      if (!versions.has(key)) versions.set(key, track);
    }
    return [...versions.values()].slice(0, 5);
  }

  async function sendPublicDomainAudio(track, fields) {
    if (!Number.isSafeInteger(track.id) || track.id < 1 ||
        !Number.isSafeInteger(track.size) || track.size < 3 || track.size > 10 * 1024 * 1024 ||
        track.year < 1900 || track.year > 1922) return false;
    const filename = "jukebox-" + track.id + "_1.mp3";
    const source = await fetch("https://data.labs.loc.gov/jukebox/audio/" + filename, {
      redirect: "error", signal: AbortSignal.timeout(10000)
    });
    const length = source.headers.get("content-length");
    if (source.status !== 200 || !source.body || (length !== null && Number(length) !== track.size)) {
      await source.body?.cancel();
      return false;
    }
    const bytes = new Uint8Array(track.size);
    const reader = source.body.getReader();
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > bytes.length) {
          await reader.cancel();
          return false;
        }
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    const mp3 = (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) ||
      (bytes[0] === 255 && (bytes[1] & 224) === 224);
    if (offset !== bytes.length || !mp3) return false;

    const form = new FormData();
    form.set("chat_id", String(fields.chat_id));
    if (fields.message_thread_id !== undefined) form.set("message_thread_id", String(fields.message_thread_id));
    form.set("reply_parameters", JSON.stringify(fields.reply_parameters));
    form.set("title", track.title.slice(0, 100));
    if (track.artist) form.set("performer", track.artist.slice(0, 100));
    form.set("parse_mode", "HTML");
    form.set("caption", 'Запись ' + track.year + ' года · <a href="https://www.loc.gov/item/jukebox-' +
      track.id + '/">Library of Congress, National Jukebox</a>');
    form.set("audio", new Blob([bytes], { type: "audio/mpeg" }), filename);
    const sent = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/sendAudio", {
      method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(20000)
    });
    return sent.ok && Boolean((await sent.json()).ok);
  }

  async function sendAudioByName(input, fields) {
    const source = input.match(/^@([a-zA-Z]\w{3,31})(?:\s+|$)/);
    const name = input.slice(source?.[0].length || 0).trim();
    const [artist, title] = name.split(/(?:\s+-\s+|\s*[–—]\s*)(.+)/s);
    const query = {
      title: musicKey(title || name),
      artist: title ? musicKey(artist) : "",
      full: musicKey(name),
      reversed: title ? musicKey(title + " " + artist) : ""
    };
    const say = text => tgSend({ ...fields, text });
    if (!query.title || name.length > 200 || (input.startsWith("@") && !source)) {
      return say("Укажи название трека и, если знаешь, исполнителя. До 200 символов.");
    }
    const audioChannels = new Set(configuredMusicChannels(process.env.MUSIC_AUDIO_CHANNELS));
    const visible = await searchPublicTelegram(query, title || name, source?.[1]?.toLowerCase(), audioChannels);
    const best = visible.tracks.filter(track => track.score === visible.tracks[0]?.score);
    const versions = new Set(best.map(track => musicKey(track.artist) + "|" + musicKey(track.title)));
    if (versions.size === 1 && await sendApprovedTelegramAudio(best, audioChannels, fields)) return;

    const archive = source ? [] : findPublicDomainAudio(query);
    const track = archive[0];
    const sameVersion = track && versions.size === 1 &&
      versions.has(musicKey(track.artist) + "|" + musicKey(track.title));
    if (archive.length === 1 && (track.score >= 3 || !best.length || sameVersion)) {
      if (await sendPublicDomainAudio(track, fields).catch(() => false)) return;
    }
    if (!best.length) {
      if (archive.length > 1) {
        return say("В открытом архиве есть несколько записей с таким названием. Уточни исполнителя:\n" +
          archive.map(item => escapeHtml(item.artist || "исполнитель не указан")).join("\n"));
      }
      if (track) {
        return say('Запись есть в архиве, но аудиофайл сейчас не удалось отправить. <a href="https://www.loc.gov/item/jukebox-' +
          track.id + '/">Открыть запись в Library of Congress</a>.');
      }
      return say(visible.available
        ? "Точного совпадения в Telegram и открытом архиве не нашёл. Уточни исполнителя или название."
        : "Telegram сейчас недоступен, а в открытом архиве точного совпадения нет.");
    }

    const links = best.slice(0, 5).map(track => {
      const label = [track.artist, track.title].filter(Boolean).join(" — ");
      return '<a href="' + track.page + '">' + escapeHtml(label.slice(0, 100)) + '</a>';
    });
    const heading = versions.size > 1
      ? "Нашёл несколько совпадений. Уточни исполнителя:"
      : "Нашёл публикацию в Telegram:";
    return tgSend({
      ...fields, text: heading + "\n" + links.join("\n"),
      link_preview_options: { is_disabled: true }
    });
  }

  // ---------- Маршрутизация ----------
  // Private GINT commands never enter the existing forwarding or Wikipedia routes.
  const gintMessage = update.edited_message || update.message;
  const gintHandled = gintMessage && await gint.handle(gintMessage, { edited: Boolean(update.edited_message) });
  // A malformed group command with free text must not bypass ordinary ad moderation.
  if (gintHandled && (gintMessage.chat?.type === "private" ||
      /^\/astroai(?:@[a-z0-9_]+)?\s+gint(?:\s+-\d+(?:\s+\d+)?)?(?:\s+[A-Za-z0-9_-]{1,128})?\s*$/i.test(
        (gintMessage.text ?? gintMessage.caption).replace(/^[\s\p{Cf}]+/u, "")))) {
    return res.status(200).json({ ok: true });
  }
  if (update.message?.new_chat_members) await gint.observeJoins(update.message);
  if (!gintHandled && !update.edited_message && update.message) await gint.observeContextSignals(update.message);
  let text = "";
  if (update.callback_query && await gint.handleCallback(update.callback_query)) {
    return res.status(200).json({ ok: true });
  }
  if (update.callback_query?.data?.startsWith("clp:")) {
    await clipieMedia().callback(update.callback_query);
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
  if (update.message?.caption && await handleEdit(update.message)) {
    return res.status(200).json({ ok: true });
  }
  if (update.message && update.message.text) {
    // Админ-команды (только для админов группы)
    const adminCmd = await handleAdminCommand(update.message).catch(async error => {
      if (!(error instanceof BotStateError)) throw error;
      console.warn(error.message);
      await tgSend({
        text: "Настройки модерации временно недоступны.",
        message_thread_id: update.message.is_topic_message ? update.message.message_thread_id : undefined,
        reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true }
      });
      return true;
    });
    if (adminCmd) {
      res.status(200).json({ ok: true });
      return;
    }

    if (/^\/astroai\s+clipie\s*$/i.test(update.message.text)) {
      await tgSend({
        text: clipieConfigured()
          ? "Clipie подключён. Команды: /AstroAI Pictures, /AstroAI Video и /AstroAI Edit."
          : "Для Clipie ещё нужен действующий ключ в настройках бота."
      });
      return res.status(200).json({ ok: true });
    }

    // Режим музыки — проверяем раньше, чтобы /AstroAI Music не ушёл в Wikipedia
    const music = await handleMusic(update.message);
    if (music) {
      res.status(200).json({ ok: true });
      return;
    }

    const calc = await handleCalc(update.message);
    if (calc) {
      res.status(200).json({ ok: true });
      return;
    }

    const pictures = await handlePictures(update.message);
    if (pictures) {
      res.status(200).json({ ok: true });
      return;
    }

    const video = await handleVideo(update.message);
    if (video) {
      res.status(200).json({ ok: true });
      return;
    }

    const edit = await handleEdit(update.message);
    if (edit) {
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

  // --- Пересылка личных сообщений в группу/канал ---
  if (
    update.message &&
    update.message.text &&
    update.message.chat &&
    update.message.chat.type === "private"
  ) {
    const msgText = update.message.text;
    const isCommand = msgText.replace(/^[\s\p{Cf}]+/u, "").startsWith("/");
    if (!isCommand) {
      const FORWARD_TO = (process.env.FORWARD_TO_CHAT_ID || "").trim();
      if (!FORWARD_TO) {
        // Цель не задана — подсказываем, как её узнать и поставить
        await tgSend({
          text: "Чтобы я пересылал твои сообщения в группу/канал, задай ID чата.\n\n" +
            "1. Добавь меня администратором в группу/канал.\n" +
            "2. Отправь /forward_info в нужной группе — я покажу её ID.\n" +
            "3. Укажи этот ID в переменной FORWARD_TO_CHAT_ID."
        }).catch(function () { return null; });
        res.status(200).json({ ok: true });
        return;
      }
      // Шлём обычным сообщением в цель
      const r = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: FORWARD_TO,
          text: msgText
        })
      }).catch(function () { return null; });
      const sent = r && r.ok && await r.json().catch(() => null);
      if (!sent?.ok) {
        await tgSend({ text: "Не удалось переслать сообщение. Проверь настройки чата назначения." });
      }
      res.status(200).json({ ok: true, forwarded: Boolean(sent?.ok) });
      return;
    }
  }

  // --- /forward_info: показать ID чата, откуда последний апдейт (кроме лички) ---
  if (update.message && update.message.text && update.message.text === "/forward_info") {
    // id исходящего чата отправителя (группа/канал), если это не личка
    const srcChat = update.message.chat;
    let infoText = "Отправь эту команду из группы/канала, куда должна идти пересылка.\n\n";
    if (srcChat && srcChat.type !== "private") {
      infoText = "ID этого чата: <code>" + srcChat.id + "</code>\n\n" +
        "Пропиши его в env FORWARD_TO_CHAT_ID (для канала — с минусом, например <code>-1001234567890</code>).";
    } else {
      infoText += "Пока вижу только личку — команду нужно писать прямо в группе/канале.";
    }
    await tgSend({ text: infoText }).catch(function () { return null; });
    res.status(200).json({ ok: true });
    return;
  }

  if (update.message && update.message.text === "/start") {
    await tgSend({ text: astroWelcomeText() });
    return res.status(200).json({ ok: true });

  } else if (update.message && update.message.text && update.message.chat?.type === "private") {
    text = astroWelcomeText();
  } else {
    res.status(200).json({ ok: true });
    return;
  }

  try {
    const r = await fetch("https://api.telegram.org/bot" + TELEGRAM_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML"
      })
    });
    const j = await r.json();
    res.status(200).json({ ok: true, sent: j.ok });
  } catch (e) {
    res.status(502).json({ ok: false, error: String(e && e.message || e) });
  }
}
