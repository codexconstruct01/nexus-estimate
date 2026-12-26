import { fmtFeet } from '../../shared/geometry';

export { fmtFeet };

/**
 * Safe arithmetic evaluator (no eval / Function). Recursive descent over a token list.
 * Supports + - * / x ÷ ×, parentheses, unary minus, decimals, fractions (1/2),
 * mixed numbers (3 1/2) and feet-inches literals (12', 12'6", 12'-6 1/2", 6").
 * Any feet/inch literal makes the result a length in feet. Trailing sf / lf is ignored.
 *
 * Self-check examples (expression -> value, feet):
 *   evaluate("2+3*4")          -> 14, false
 *   evaluate("(2+3)*4")        -> 20, false
 *   evaluate("3 1/2 * 2")      -> 7, false
 *   evaluate("1/2 + 1/4")      -> 0.75, false
 *   evaluate("12'6\"")         -> 12.5, true
 *   evaluate("12'-6 1/2\"")    -> 12.5417, true
 *   evaluate("6\" * 4")        -> 2, true
 *   evaluate("10' x 3")        -> 30, true
 *   evaluate("-(4-6)")         -> 2, false
 *   evaluate("100 sf")         -> 100, false
 *   evaluate("1/0")            -> { error: "Division by zero" }
 *   evaluate("2 +")            -> { error: ... }
 */
export type CalcResult = { value: number; feet: boolean } | { error: string };

type Tok =
  | { t: 'num'; v: number; feet: boolean }
  | { t: 'op'; v: '+' | '-' | '*' | '/' }
  | { t: 'lp' } | { t: 'rp' };

class CalcError extends Error {}

function tokenize(src: string): Tok[] {
  const s = src.replace(/[×]/g, '*').replace(/÷/g, '/').replace(/[−–—]/g, '-').replace(/[′’]/g, "'").replace(/[″”“]/g, '"')
    .replace(/\b(sf|lf|ft|sqft)\b/gi, ' ').replace(/,/g, '');
  const out: Tok[] = [];
  let i = 0;
  const isD = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
  const readNum = (): number | null => {
    const st = i;
    while (isD(s[i])) i++;
    if (s[i] === '.') { i++; while (isD(s[i])) i++; }
    if (i === st || s.slice(st, i) === '.') return null;
    return Number(s.slice(st, i));
  };
  const skipWs = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
  // Optional fraction "a/b" directly following (after whitespace) a whole number; returns fraction value or null.
  const tryFraction = (): number | null => {
    const save = i;
    skipWs();
    const a = readNum();
    if (a !== null && s[i] === '/') {
      i++;
      const b = readNum();
      if (b !== null) { if (b === 0) throw new CalcError('Division by zero'); return a / b; }
    }
    i = save;
    return null;
  };
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '(') { out.push({ t: 'lp' }); i++; continue; }
    if (c === ')') { out.push({ t: 'rp' }); i++; continue; }
    if (c === '+' || c === '-' || c === '*' || c === '/') { out.push({ t: 'op', v: c }); i++; continue; }
    if ((c === 'x' || c === 'X')) { out.push({ t: 'op', v: '*' }); i++; continue; }
    if (isD(c) || c === '.') {
      let n = readNum();
      if (n === null) throw new CalcError(`Unexpected "${c}"`);
      // Fraction directly: 1/2 is left to the parser as division (same result); mixed: "3 1/2".
      const save = i;
      skipWs();
      if (i > save && isD(s[i])) {
        const fr = tryFraction();
        if (fr !== null) n += fr; else i = save;
      } else i = save;
      let feet = false;
      let total = n;
      skipWs();
      if (s[i] === "'") {
        feet = true; i++;
        // optional inches part: 6", -6", 6 1/2"
        const save2 = i;
        skipWs();
        if (s[i] === '-') { i++; skipWs(); }
        if (isD(s[i]) || s[i] === '.') {
          let inch = readNum();
          if (inch !== null) {
            const fr = tryFraction();
            if (fr !== null) inch += fr;
            else {
              // "6/8" style fraction of an inch without whole part
              const sv = i; skipWs();
              if (s[i] === '/') { i = sv; }
            }
            skipWs();
            if (s[i] === '"') { i++; total = n + inch / 12; }
            else i = save2; // not inches: leave for next token
          } else i = save2;
        } else i = save2;
      } else if (s[i] === '"') {
        feet = true; i++; total = n / 12;
      }
      out.push({ t: 'num', v: total, feet });
      continue;
    }
    throw new CalcError(`Unexpected "${c}"`);
  }
  return out;
}

export function evaluate(expr: string): CalcResult {
  try {
    if (!expr.trim()) return { error: 'Enter an expression' };
    const toks = tokenize(expr);
    let p = 0;
    let feet = false;
    const peek = () => toks[p];
    const expr_ = (): number => {
      let v = term();
      for (;;) {
        const t = peek();
        if (t && t.t === 'op' && (t.v === '+' || t.v === '-')) { p++; const r = term(); v = t.v === '+' ? v + r : v - r; } else return v;
      }
    };
    const term = (): number => {
      let v = unary();
      for (;;) {
        const t = peek();
        if (t && t.t === 'op' && (t.v === '*' || t.v === '/')) {
          p++; const r = unary();
          if (t.v === '/') { if (r === 0) throw new CalcError('Division by zero'); v /= r; } else v *= r;
        } else return v;
      }
    };
    const unary = (): number => {
      const t = peek();
      if (t && t.t === 'op' && (t.v === '-' || t.v === '+')) { p++; const v = unary(); return t.v === '-' ? -v : v; }
      return atom();
    };
    const atom = (): number => {
      const t = peek();
      if (!t) throw new CalcError('Expression ends too early');
      if (t.t === 'num') { p++; if (t.feet) feet = true; return t.v; }
      if (t.t === 'lp') {
        p++; const v = expr_();
        if (peek()?.t !== 'rp') throw new CalcError('Missing closing parenthesis');
        p++; return v;
      }
      throw new CalcError('Unexpected symbol');
    };
    const value = expr_();
    if (p < toks.length) throw new CalcError('Unexpected symbol');
    if (!Number.isFinite(value)) throw new CalcError('Result is not a number');
    return { value, feet };
  } catch (e) {
    return { error: e instanceof CalcError ? e.message : 'Could not read that expression' };
  }
}
