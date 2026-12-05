import { test } from "node:test";
import assert from "node:assert/strict";
import { calc, formatNumber } from "./calc.ts";

test("calc: precedence, parentheses, unary, power", () => {
  assert.equal(calc("2+3*4"), 14);
  assert.equal(calc("(2+3)*4"), 20);
  assert.equal(calc("-3^2"), -9);
  assert.equal(calc("2^3^2"), 512); // right-associative
  assert.equal(calc("10 % 4"), 2);
  assert.equal(calc("12 × 3 ÷ 4 − 1"), 8);
  assert.equal(calc("1,5*2"), 3); // Indonesian decimal comma
  assert.equal(calc("--4"), 4);
  assert.equal(calc("2^-1"), 0.5);
});

test("calc: invalid or incomplete input gives null, never runs code", () => {
  for (const bad of ["", "2+", "(1+2", "1+2)", "alert(1)", "2**", "1/0", "abc", "1..2"]) {
    assert.equal(calc(bad), null, bad);
  }
});

test("formatNumber hides float noise", () => {
  assert.equal(formatNumber(calc("0.1+0.2")!, "en"), "0.3");
  assert.equal(formatNumber(1234567.5, "id"), "1.234.567,5");
});
