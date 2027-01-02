"use strict";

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

module.exports = { calcSolve };
