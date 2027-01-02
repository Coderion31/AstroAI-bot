"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calcSolve } = require("../lib/calculator.js");

test("calculator solves arithmetic with operator precedence", () => {
  assert.deepEqual(calcSolve("2+2*2"), {
    ok: true,
    steps: ["2 × 2 = 4", "2 + 4 = 6"],
    answer: "6"
  });
});

test("calculator supports superscripts and roots", () => {
  assert.equal(calcSolve("5²+√144").ok, true);
  assert.equal(calcSolve("5²+√144").answer, "37");
  assert.equal(calcSolve("∛27+√16").answer, "7");
});

test("calculator rejects division by zero", () => {
  const result = calcSolve("10/0");
  assert.equal(result.ok, false);
  assert.match(result.error, /Деление на ноль/);
});
