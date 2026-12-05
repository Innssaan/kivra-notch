// Calculator for the Tools page. Parses the expression itself (never eval) so typed text can't run code.
// Supports + − × ÷ * / % ^, parentheses, unary minus, and both "," and "." as the decimal mark.

type Tok = { k: "num"; v: number } | { k: "op"; v: string } | { k: "(" } | { k: ")" };

function tokenize(src: string): Tok[] | null {
  const s = src.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/,/g, ".").replace(/\s+/g, "");
  const out: Tok[] = [];
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (/[0-9.]/.test(c)) {
      const m = /^\d*\.?\d+(?:e[+-]?\d+)?|^\d+\.?/i.exec(s.slice(i));
      if (!m) return null;
      out.push({ k: "num", v: Number(m[0]) });
      i += m[0].length;
    } else if ("+-*/%^".includes(c)) {
      out.push({ k: "op", v: c });
      i++;
    } else if (c === "(" || c === ")") {
      out.push({ k: c });
      i++;
    } else return null;
  }
  return out;
}

/** Value of the expression, or null when it is incomplete or invalid. */
export function calc(src: string): number | null {
  const toks = tokenize(src);
  if (!toks || !toks.length) return null;
  let i = 0;
  const peek = () => toks[i];

  // expr := term (("+"|"-") term)*
  const expr = (): number | null => {
    let a = term();
    while (a !== null && peek()?.k === "op" && "+-".includes((peek() as { v: string }).v)) {
      const op = (toks[i++] as { v: string }).v;
      const b = term();
      if (b === null) return null;
      a = op === "+" ? a + b : a - b;
    }
    return a;
  };
  // term := unary (("*"|"/"|"%") unary)*
  const term = (): number | null => {
    let a = unary();
    while (a !== null && peek()?.k === "op" && "*/%".includes((peek() as { v: string }).v)) {
      const op = (toks[i++] as { v: string }).v;
      const b = unary();
      if (b === null) return null;
      a = op === "*" ? a * b : op === "/" ? a / b : a % b;
    }
    return a;
  };
  // unary := ("-"|"+") unary | power   — so -3^2 = -(3^2), as in math
  const unary = (): number | null => {
    const t = peek();
    if (t?.k === "op" && (t.v === "-" || t.v === "+")) {
      i++;
      const v = unary();
      return v === null ? null : t.v === "-" ? -v : v;
    }
    return power();
  };
  // power := atom ("^" unary)?   (right-associative; allows 2^-1)
  const power = (): number | null => {
    const a = atom();
    if (a !== null && peek()?.k === "op" && (peek() as { v: string }).v === "^") {
      i++;
      const b = unary();
      return b === null ? null : a ** b;
    }
    return a;
  };
  const atom = (): number | null => {
    const t = toks[i++];
    if (!t) return null;
    if (t.k === "num") return t.v;
    if (t.k === "(") {
      const v = expr();
      if (toks[i++]?.k !== ")") return null;
      return v;
    }
    return null;
  };

  const v = expr();
  return i === toks.length && v !== null && Number.isFinite(v) ? v : null;
}

/** Formats a result without float noise (0.1+0.2 → 0.3), using the user's locale. */
export function formatNumber(v: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }).format(Number(v.toPrecision(12)));
}
