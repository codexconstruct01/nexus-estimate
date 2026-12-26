/**
 * Formula fields: a small, safe arithmetic language for per-mark custom fields (no eval).
 *   numbers, + - * / ^, parentheses, unary minus
 *   variables: qty (signed, with repeat), net, repeat, height, depth, perimeter
 *   other number / formula fields by name in braces: {R-value} * qty
 *   functions: round(x[, places]), ceil(x), floor(x), min(a, b, …), max(a, b, …), abs(x)
 * evaluate() returns null for an empty formula, a parse error or a non-finite result.
 */
type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'ref'; v: string } | { t: 'op'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = []; let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++;
      const v = Number(src.slice(i, j)); if (!Number.isFinite(v)) throw new Error(`Bad number "${src.slice(i, j)}"`);
      out.push({ t: 'num', v }); i = j; continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i; while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j).toLowerCase() }); i = j; continue;
    }
    if (ch === '{') {
      const j = src.indexOf('}', i); if (j < 0) throw new Error('Missing }');
      out.push({ t: 'ref', v: src.slice(i + 1, j).trim().toLowerCase() }); i = j + 1; continue;
    }
    if ('+-*/^(),'.includes(ch)) { out.push({ t: 'op', v: ch }); i++; continue; }
    throw new Error(`Unexpected "${ch}"`);
  }
  return out;
}

const FUNCS: Record<string, (a: number[]) => number> = {
  round: (a) => { const p = 10 ** Math.round(a[1] ?? 0); return Math.round(a[0] * p) / p; },
  ceil: (a) => Math.ceil(a[0]), floor: (a) => Math.floor(a[0]), abs: (a) => Math.abs(a[0]),
  min: (a) => Math.min(...a), max: (a) => Math.max(...a),
};
export const FORMULA_VARS = ['qty', 'net', 'repeat', 'height', 'depth', 'perimeter'] as const;

/** Parses once; the returned function evaluates against variable / field lookups. */
export function compile(src: string): (vars: Record<string, number>, ref: (name: string) => number | null) => number {
  const toks = tokenize(src); let p = 0;
  type Node = (v: Record<string, number>, r: (n: string) => number | null) => number;
  const peek = () => toks[p]; const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
  const expect = (v: string) => { if (!isOp(v)) throw new Error(`Expected "${v}"`); p++; };
  const expr = (): Node => {
    let l = term();
    while (isOp('+') || isOp('-')) { const o = toks[p++].v; const a = l; const b = term(); l = o === '+' ? (v, r) => a(v, r) + b(v, r) : (v, r) => a(v, r) - b(v, r); }
    return l;
  };
  const term = (): Node => {
    let l = power();
    while (isOp('*') || isOp('/')) { const o = toks[p++].v; const a = l; const b = power(); l = o === '*' ? (v, r) => a(v, r) * b(v, r) : (v, r) => a(v, r) / b(v, r); }
    return l;
  };
  const power = (): Node => { const a = unary(); if (isOp('^')) { p++; const b = power(); return (v, r) => a(v, r) ** b(v, r); } return a; };
  const unary = (): Node => { if (isOp('-')) { p++; const a = unary(); return (v, r) => -a(v, r); } if (isOp('+')) { p++; return unary(); } return atom(); };
  const atom = (): Node => {
    const t = peek(); if (!t) throw new Error('Formula ends too early');
    if (t.t === 'num') { p++; return () => t.v; }
    if (t.t === 'ref') { p++; return (_v, r) => { const x = r(t.v); if (x === null) throw new Error(`No number in {${t.v}}`); return x; }; }
    if (t.t === 'id') {
      p++;
      if (isOp('(')) {
        const f = FUNCS[t.v]; if (!f) throw new Error(`Unknown function "${t.v}"`);
        p++; const args: Node[] = [];
        if (!isOp(')')) { args.push(expr()); while (isOp(',')) { p++; args.push(expr()); } }
        expect(')');
        return (v, r) => f(args.map((a) => a(v, r)));
      }
      if (!(FORMULA_VARS as readonly string[]).includes(t.v)) throw new Error(`Unknown name "${t.v}" (use ${FORMULA_VARS.join(', ')} or {Field name})`);
      return (v) => v[t.v] ?? 0;
    }
    if (t.v === '(') { p++; const e = expr(); expect(')'); return e; }
    throw new Error(`Unexpected "${t.v}"`);
  };
  const root = expr();
  if (p < toks.length) throw new Error(`Unexpected "${(toks[p] as { v: unknown }).v}"`);
  return root;
}

/** Checks a formula; returns an error message or null. */
export function formulaError(src: string): string | null {
  if (!src.trim()) return 'Enter a formula, e.g. qty * 1.1';
  try { compile(src); return null; } catch (e) { return (e as Error).message; }
}

export function evaluate(src: string, vars: Record<string, number>, ref: (name: string) => number | null): number | null {
  if (!src.trim()) return null;
  try { const x = compile(src)(vars, ref); return Number.isFinite(x) ? x : null; } catch { return null; }
}
