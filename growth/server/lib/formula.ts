// Sandboxed formula language: a JavaScript expression subset with {{Column}} references, arrow functions,
// template literals and a whitelisted standard library. Expressions are parsed to an AST and interpreted;
// nothing is passed to eval/Function/vm, prototype members are unreachable and every evaluation has a step budget.

export class FormulaError extends Error {
  pos?: number;
  constructor(message: string, pos?: number) {
    super(message);
    this.pos = pos;
  }
}

type Tok =
  | { t: 'num'; v: number; p: number }
  | { t: 'str'; v: string; p: number }
  | { t: 'tpl'; parts: (string | Node)[]; p: number }
  | { t: 'id'; v: string; p: number }
  | { t: 'ref'; v: string; p: number }
  | { t: 'op'; v: string; p: number }
  | { t: 'eof'; p: number };

export type Node =
  | { k: 'lit'; v: any }
  | { k: 'ref'; name: string }
  | { k: 'id'; name: string }
  | { k: 'tpl'; parts: (string | Node)[] }
  | { k: 'arr'; items: Node[] }
  | { k: 'obj'; props: [string | Node, Node][] }
  | { k: 'un'; op: string; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'cond'; c: Node; a: Node; b: Node }
  | { k: 'mem'; o: Node; p: Node; opt: boolean; computed: boolean }
  | { k: 'call'; f: Node; args: Node[]; opt: boolean }
  | { k: 'fn'; params: string[]; body: Node };

const OPS = ['===', '!==', '**', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '=>', '...', '+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '.', ',', '(', ')', '[', ']', '{', '}'];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '{' && src[i + 1] === '{') {
      const end = src.indexOf('}}', i + 2);
      if (end < 0) throw new FormulaError('Unclosed {{ column reference', i);
      out.push({ t: 'ref', v: src.slice(i + 2, end).trim(), p: i });
      i = end + 2;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = src.slice(i).match(/^(?:0[xX][0-9a-fA-F]+|\d*\.?\d+(?:[eE][+-]?\d+)?)/)!;
      out.push({ t: 'num', v: Number(m[0]), p: i });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') {
          const n = src[j + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new FormulaError('Unterminated string', i);
      out.push({ t: 'str', v: s, p: i });
      i = j + 1;
      continue;
    }
    if (c === '`') {
      const parts: (string | Node)[] = [];
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') {
          s += src[j + 1] === 'n' ? '\n' : src[j + 1];
          j += 2;
        } else if (src[j] === '$' && src[j + 1] === '{') {
          if (s) parts.push(s);
          s = '';
          let depth = 1;
          let k = j + 2;
          while (k < src.length && depth) {
            if (src[k] === '{') depth++;
            else if (src[k] === '}') depth--;
            if (depth) k++;
          }
          parts.push(parse(src.slice(j + 2, k)));
          j = k + 1;
        } else s += src[j++];
      }
      if (s) parts.push(s);
      out.push({ t: 'tpl', parts, p: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = src.slice(i).match(/^[A-Za-z_$][A-Za-z0-9_$]*/)!;
      out.push({ t: 'id', v: m[0], p: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new FormulaError(`Unexpected character '${c}'`, i);
    out.push({ t: 'op', v: op, p: i });
    i += op.length;
  }
  out.push({ t: 'eof', p: src.length });
  return out;
}

const BIN_PREC: Record<string, number> = {
  '??': 1, '||': 2, '&&': 3,
  '==': 4, '!=': 4, '===': 4, '!==': 4,
  '<': 5, '<=': 5, '>': 5, '>=': 5,
  '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '**': 8,
};

export function parse(src: string): Node {
  const toks = tokenize(src);
  let pos = 0;
  const peek = () => toks[pos];
  const next = () => toks[pos++];
  const isOp = (v: string, t = peek()) => t.t === 'op' && t.v === v;
  const expect = (v: string) => {
    const t = next();
    if (t.t !== 'op' || t.v !== v) throw new FormulaError(`Expected '${v}'`, t.p);
  };

  // Detects `(a, b) =>` or `x =>` at the current position.
  function tryArrow(): Node | null {
    const t = peek();
    if (t.t === 'id' && isOp('=>', toks[pos + 1])) {
      pos += 2;
      return { k: 'fn', params: [t.v], body: expr() };
    }
    if (isOp('(')) {
      let j = pos + 1;
      const params: string[] = [];
      while (toks[j].t === 'id' || isOp(',', toks[j])) {
        if (toks[j].t === 'id') params.push((toks[j] as any).v);
        j++;
      }
      if (isOp(')', toks[j]) && isOp('=>', toks[j + 1])) {
        pos = j + 2;
        return { k: 'fn', params, body: expr() };
      }
    }
    return null;
  }

  function expr(): Node {
    const arrow = tryArrow();
    if (arrow) return arrow;
    const c = binary(0);
    if (isOp('?')) {
      next();
      const a = expr();
      expect(':');
      const b = expr();
      return { k: 'cond', c, a, b };
    }
    return c;
  }

  function binary(minPrec: number): Node {
    let left = unary();
    for (;;) {
      const t = peek();
      if (t.t !== 'op' || !(t.v in BIN_PREC)) break;
      const prec = BIN_PREC[t.v];
      if (prec < minPrec) break;
      next();
      const right = binary(t.v === '**' ? prec : prec + 1);
      left = { k: 'bin', op: t.v, a: left, b: right };
    }
    return left;
  }

  function unary(): Node {
    const t = peek();
    if (t.t === 'op' && (t.v === '!' || t.v === '-' || t.v === '+')) {
      next();
      return { k: 'un', op: t.v, a: unary() };
    }
    if (t.t === 'id' && t.v === 'typeof') {
      next();
      return { k: 'un', op: 'typeof', a: unary() };
    }
    return postfix(primary());
  }

  function args(): Node[] {
    const out: Node[] = [];
    if (isOp(')')) {
      next();
      return out;
    }
    for (;;) {
      out.push(expr());
      if (isOp(',')) {
        next();
        continue;
      }
      expect(')');
      return out;
    }
  }

  function postfix(n: Node): Node {
    for (;;) {
      if (isOp('.')) {
        next();
        const t = next();
        if (t.t !== 'id') throw new FormulaError('Expected property name', t.p);
        n = { k: 'mem', o: n, p: { k: 'lit', v: t.v }, opt: false, computed: false };
      } else if (isOp('?.')) {
        next();
        if (isOp('(')) {
          next();
          n = { k: 'call', f: n, args: args(), opt: true };
        } else if (isOp('[')) {
          next();
          const p = expr();
          expect(']');
          n = { k: 'mem', o: n, p, opt: true, computed: true };
        } else {
          const t = next();
          if (t.t !== 'id') throw new FormulaError('Expected property name', t.p);
          n = { k: 'mem', o: n, p: { k: 'lit', v: t.v }, opt: true, computed: false };
        }
      } else if (isOp('[')) {
        next();
        const p = expr();
        expect(']');
        n = { k: 'mem', o: n, p, opt: false, computed: true };
      } else if (isOp('(')) {
        next();
        n = { k: 'call', f: n, args: args(), opt: false };
      } else return n;
    }
  }

  function primary(): Node {
    const t = next();
    switch (t.t) {
      case 'num':
        return { k: 'lit', v: t.v };
      case 'str':
        return { k: 'lit', v: t.v };
      case 'tpl':
        return { k: 'tpl', parts: t.parts };
      case 'ref':
        return { k: 'ref', name: t.v };
      case 'id':
        if (t.v === 'true') return { k: 'lit', v: true };
        if (t.v === 'false') return { k: 'lit', v: false };
        if (t.v === 'null') return { k: 'lit', v: null };
        if (t.v === 'undefined') return { k: 'lit', v: undefined };
        return { k: 'id', name: t.v };
      case 'op':
        if (t.v === '(') {
          const e = expr();
          expect(')');
          return e;
        }
        if (t.v === '[') {
          const items: Node[] = [];
          while (!isOp(']')) {
            items.push(expr());
            if (isOp(',')) next();
            else break;
          }
          expect(']');
          return { k: 'arr', items };
        }
        if (t.v === '{') {
          const props: [string | Node, Node][] = [];
          while (!isOp('}')) {
            const kt = next();
            let key: string | Node;
            if (kt.t === 'id' || kt.t === 'str') key = kt.v;
            else if (kt.t === 'num') key = String(kt.v);
            else if (kt.t === 'op' && kt.v === '[') {
              key = expr();
              expect(']');
            } else throw new FormulaError('Expected object key', kt.p);
            if (isOp(':')) {
              next();
              props.push([key, expr()]);
            } else if (typeof key === 'string') props.push([key, { k: 'id', name: key }]);
            else throw new FormulaError("Expected ':'", peek().p);
            if (isOp(',')) next();
            else break;
          }
          expect('}');
          return { k: 'obj', props };
        }
        throw new FormulaError(`Unexpected '${t.v}'`, t.p);
      default:
        throw new FormulaError('Unexpected end of formula', t.p);
    }
  }

  const tree = expr();
  if (peek().t !== 'eof') throw new FormulaError('Unexpected input after expression', peek().p);
  return tree;
}

export function references(src: string): string[] {
  const out = new Set<string>();
  const walk = (n: any) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.k === 'ref') out.add(n.name);
    for (const v of Object.values(n)) if (typeof v === 'object') walk(v);
  };
  walk(parse(src));
  return [...out];
}

// ------------------------------------------------------------------------- standard library

const BLOCKED = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'caller', 'callee', 'arguments']);
const STRING_METHODS = new Set(['toLowerCase', 'toUpperCase', 'trim', 'trimStart', 'trimEnd', 'split', 'slice', 'substring', 'substr', 'replace', 'replaceAll', 'includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'padStart', 'padEnd', 'repeat', 'charAt', 'at', 'concat', 'match', 'search', 'normalize', 'localeCompare', 'toString']);
const ARRAY_METHODS = new Set(['map', 'filter', 'find', 'findIndex', 'findLast', 'some', 'every', 'reduce', 'slice', 'concat', 'join', 'includes', 'indexOf', 'flat', 'flatMap', 'at', 'toSorted', 'toReversed', 'sort', 'reverse', 'forEach', 'keys', 'values', 'entries', 'toString']);
const NUMBER_METHODS = new Set(['toFixed', 'toString', 'toLocaleString', 'toPrecision']);

function toNum(v: any): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Number(v.replace(/[$,%\s]/g, ''));
  return Number(v);
}
function blank(v: any) {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && v && !Array.isArray(v) && Object.keys(v).length === 0);
}
function safeRegex(pattern: string, flags = '') {
  if (String(pattern).length > 300) throw new FormulaError('Regex pattern too long');
  return new RegExp(pattern, flags.replace(/[^gimsuy]/g, ''));
}
function getPath(obj: any, path: string | (string | number)[]): any {
  const parts = Array.isArray(path) ? path : String(path).replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (BLOCKED.has(String(p))) return undefined;
    cur = typeof cur === 'object' ? (Object.hasOwn(cur, p) ? cur[p] : undefined) : typeof cur === 'string' && p === 'length' ? cur.length : undefined;
  }
  return cur;
}
function words(s: any): string[] {
  return String(s ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}
function dateOf(v: any): Date {
  const d = v instanceof Date ? v : new Date(typeof v === 'number' ? v : String(v));
  if (isNaN(d.getTime())) throw new FormulaError(`Invalid date: ${v}`);
  return d;
}
const UNIT_MS: Record<string, number> = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
function addTo(d: Date, n: number, unit: string): Date {
  const u = unit.replace(/s$/, '');
  const out = new Date(d);
  if (u === 'month') out.setUTCMonth(out.getUTCMonth() + n);
  else if (u === 'year') out.setUTCFullYear(out.getUTCFullYear() + n);
  else out.setTime(out.getTime() + n * (UNIT_MS[u] ?? UNIT_MS.day));
  return out;
}
function formatDate(v: any, fmt = 'YYYY-MM-DD'): string {
  const d = dateOf(v);
  const pad = (n: number, l = 2) => String(n).padStart(l, '0');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return fmt
    .replace('YYYY', String(d.getUTCFullYear()))
    .replace('MMM', months[d.getUTCMonth()])
    .replace('MM', pad(d.getUTCMonth() + 1))
    .replace('DD', pad(d.getUTCDate()))
    .replace('HH', pad(d.getUTCHours()))
    .replace('mm', pad(d.getUTCMinutes()))
    .replace('ss', pad(d.getUTCSeconds()));
}
function domainOf(v: any): string | null {
  if (!v) return null;
  let s = String(v).trim().toLowerCase();
  if (s.includes('@') && !s.includes('/')) return s.split('@').pop() || null;
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}
function nameParts(full: any) {
  const parts = String(full ?? '')
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/,.*$/, '')
    .trim()
    .split(/\s+/)
    .filter((p) => !/^(mr|mrs|ms|dr|prof)\.?$/i.test(p));
  return { first: parts[0] ?? '', last: parts.length > 1 ? parts[parts.length - 1] : '' };
}

const lodash = {
  get: (o: any, p: any, d?: any) => getPath(o, p) ?? d,
  uniq: (a: any[]) => [...new Set(a ?? [])],
  uniqBy: (a: any[], f: any) => {
    const seen = new Set();
    return (a ?? []).filter((x) => {
      const k = typeof f === 'function' ? f(x) : getPath(x, f);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  },
  flatten: (a: any[]) => (a ?? []).flat(),
  flattenDeep: (a: any[]) => (a ?? []).flat(Infinity),
  compact: (a: any[]) => (a ?? []).filter(Boolean),
  chunk: (a: any[], n = 1) => {
    const out: any[] = [];
    for (let i = 0; i < (a ?? []).length; i += Math.max(1, n)) out.push(a.slice(i, i + n));
    return out;
  },
  sortBy: (a: any[], f: any) => [...(a ?? [])].sort((x, y) => {
    const kx = typeof f === 'function' ? f(x) : getPath(x, f);
    const ky = typeof f === 'function' ? f(y) : getPath(y, f);
    return kx < ky ? -1 : kx > ky ? 1 : 0;
  }),
  groupBy: (a: any[], f: any) => {
    const out: Record<string, any[]> = {};
    for (const x of a ?? []) (out[String(typeof f === 'function' ? f(x) : getPath(x, f))] ??= []).push(x);
    return out;
  },
  countBy: (a: any[], f: any) => {
    const out: Record<string, number> = {};
    for (const x of a ?? []) {
      const k = String(typeof f === 'function' ? f(x) : getPath(x, f));
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  },
  pick: (o: any, keys: string[]) => Object.fromEntries((keys ?? []).filter((k) => o && Object.hasOwn(o, k)).map((k) => [k, o[k]])),
  omit: (o: any, keys: string[]) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => !(keys ?? []).includes(k))),
  sum: (a: any[]) => (a ?? []).reduce((s, x) => s + toNum(x), 0),
  sumBy: (a: any[], f: any) => (a ?? []).reduce((s, x) => s + toNum(typeof f === 'function' ? f(x) : getPath(x, f)), 0),
  mean: (a: any[]) => ((a ?? []).length ? lodash.sum(a) / a.length : NaN),
  max: (a: any[]) => (a?.length ? Math.max(...a.map(toNum)) : undefined),
  min: (a: any[]) => (a?.length ? Math.min(...a.map(toNum)) : undefined),
  first: (a: any[]) => a?.[0],
  last: (a: any[]) => a?.[a.length - 1],
  take: (a: any[], n = 1) => (a ?? []).slice(0, n),
  isEmpty: blank,
  isNil: (v: any) => v === null || v === undefined,
  capitalize: (s: any) => String(s ?? '').charAt(0).toUpperCase() + String(s ?? '').slice(1).toLowerCase(),
  camelCase: (s: any) => words(s).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join(''),
  kebabCase: (s: any) => words(s).map((w) => w.toLowerCase()).join('-'),
  snakeCase: (s: any) => words(s).map((w) => w.toLowerCase()).join('_'),
  startCase: (s: any) => words(s).map((w) => w[0].toUpperCase() + w.slice(1)).join(' '),
  truncate: (s: any, opts: any = {}) => {
    const len = opts.length ?? 30;
    const str = String(s ?? '');
    return str.length > len ? str.slice(0, len - 3) + (opts.omission ?? '...') : str;
  },
  round: (n: any, p = 0) => Math.round(toNum(n) * 10 ** p) / 10 ** p,
  clamp: (n: any, lo: number, hi: number) => Math.min(Math.max(toNum(n), lo), hi),
  range: (a: number, b?: number) => {
    const [s, e] = b === undefined ? [0, a] : [a, b];
    return Array.from({ length: Math.max(0, Math.min(e - s, 10_000)) }, (_, i) => s + i);
  },
  keys: (o: any) => Object.keys(o ?? {}),
  values: (o: any) => Object.values(o ?? {}),
  includes: (c: any, v: any) => (Array.isArray(c) || typeof c === 'string' ? c.includes(v) : Object.values(c ?? {}).includes(v)),
  intersection: (a: any[], b: any[]) => (a ?? []).filter((x) => (b ?? []).includes(x)),
  difference: (a: any[], b: any[]) => (a ?? []).filter((x) => !(b ?? []).includes(x)),
};

export const FUNCTIONS: Record<string, (...a: any[]) => any> = {
  IF: (c, a, b) => (c ? a : b),
  AND: (...a) => a.every(Boolean),
  OR: (...a) => a.some(Boolean),
  NOT: (a) => !a,
  ISBLANK: blank,
  COALESCE: (...a) => a.find((x) => !blank(x)) ?? null,
  LOWER: (s) => String(s ?? '').toLowerCase(),
  UPPER: (s) => String(s ?? '').toUpperCase(),
  PROPER: (s) => String(s ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
  TRIM: (s) => String(s ?? '').trim(),
  LEN: (s) => (Array.isArray(s) ? s.length : String(s ?? '').length),
  CONCAT: (...a) => a.map((x) => x ?? '').join(''),
  JOIN: (a, sep = ', ') => (Array.isArray(a) ? a.filter((x) => !blank(x)).join(sep) : String(a ?? '')),
  SPLIT: (s, sep = ',') => String(s ?? '').split(sep).map((x) => x.trim()).filter(Boolean),
  LEFT: (s, n = 1) => String(s ?? '').slice(0, n),
  RIGHT: (s, n = 1) => String(s ?? '').slice(-n),
  CONTAINS: (s, sub) => String(s ?? '').toLowerCase().includes(String(sub ?? '').toLowerCase()),
  STARTS_WITH: (s, p) => String(s ?? '').toLowerCase().startsWith(String(p ?? '').toLowerCase()),
  ENDS_WITH: (s, p) => String(s ?? '').toLowerCase().endsWith(String(p ?? '').toLowerCase()),
  REPLACE: (s, a, b) => String(s ?? '').split(String(a)).join(String(b ?? '')),
  REGEX_MATCH: (s, p, flags = 'i') => {
    const m = String(s ?? '').slice(0, 100_000).match(safeRegex(p, flags.replace('g', '')));
    return m ? (m[1] ?? m[0]) : null;
  },
  REGEX_MATCH_ALL: (s, p, flags = 'gi') => String(s ?? '').slice(0, 100_000).match(safeRegex(p, flags.includes('g') ? flags : flags + 'g')) ?? [],
  REGEX_TEST: (s, p, flags = 'i') => safeRegex(p, flags).test(String(s ?? '').slice(0, 100_000)),
  REGEX_REPLACE: (s, p, r, flags = 'g') => String(s ?? '').slice(0, 100_000).replace(safeRegex(p, flags), String(r ?? '')),
  NUMBER: (v) => toNum(v),
  ROUND: (n, p = 0) => lodash.round(n, p),
  FLOOR: (n) => Math.floor(toNum(n)),
  CEIL: (n) => Math.ceil(toNum(n)),
  ABS: (n) => Math.abs(toNum(n)),
  SUM: (...a) => a.flat().reduce((s, x) => s + (blank(x) ? 0 : toNum(x)), 0),
  AVG: (...a) => {
    const v = a.flat().filter((x) => !blank(x)).map(toNum);
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
  },
  MIN: (...a) => Math.min(...a.flat().filter((x) => !blank(x)).map(toNum)),
  MAX: (...a) => Math.max(...a.flat().filter((x) => !blank(x)).map(toNum)),
  COUNT: (a) => (Array.isArray(a) ? a.filter((x) => !blank(x)).length : blank(a) ? 0 : 1),
  BETWEEN: (n, lo, hi) => toNum(n) >= toNum(lo) && toNum(n) <= toNum(hi),
  NOW: () => new Date().toISOString(),
  TODAY: () => new Date().toISOString().slice(0, 10),
  DATE: (v) => dateOf(v).toISOString(),
  DATE_ADD: (v, n, unit = 'day') => addTo(dateOf(v), toNum(n), unit).toISOString(),
  DATE_DIFF: (a, b, unit = 'day') => {
    const u = String(unit).replace(/s$/, '');
    const ms = dateOf(b).getTime() - dateOf(a).getTime();
    if (u === 'month') return (dateOf(b).getUTCFullYear() - dateOf(a).getUTCFullYear()) * 12 + dateOf(b).getUTCMonth() - dateOf(a).getUTCMonth();
    if (u === 'year') return dateOf(b).getUTCFullYear() - dateOf(a).getUTCFullYear();
    return Math.floor(ms / (UNIT_MS[u] ?? UNIT_MS.day));
  },
  FORMAT_DATE: (v, fmt) => formatDate(v, fmt),
  DOMAIN: domainOf,
  EMAIL_DOMAIN: (e) => (String(e ?? '').includes('@') ? String(e).split('@').pop()!.toLowerCase() : null),
  URL_HOST: domainOf,
  NORMALIZE_URL: (u) => {
    const d = domainOf(u);
    return d ? `https://${d}` : null;
  },
  FIRST_NAME: (full) => nameParts(full).first,
  LAST_NAME: (full) => nameParts(full).last,
  SLUG: (s) => lodash.kebabCase(s),
  JSON_GET: (o, p, d = null) => getPath(typeof o === 'string' ? JSON.parse(o) : o, p) ?? d,
  JSON_PARSE: (s) => JSON.parse(String(s)),
  JSON_STRINGIFY: (v) => JSON.stringify(v),
  IS_EMAIL: (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s ?? '')),
  IS_URL: (s) => !!domainOf(s) && /\./.test(String(s ?? '')),
  PERSONAL_EMAIL: (e) => /@(gmail|yahoo|hotmail|outlook|aol|icloud|me|live|msn|proton(mail)?|gmx|yandex|mail)\./i.test(String(e ?? '')),
  SCORE: (...pairs) => {
    // SCORE(cond1, pts1, cond2, pts2, ...) → sum of points for true conditions
    let s = 0;
    for (let i = 0; i + 1 < pairs.length; i += 2) if (pairs[i]) s += toNum(pairs[i + 1]);
    return s;
  },
  SWITCH: (v, ...cases) => {
    for (let i = 0; i + 1 < cases.length; i += 2) if (v === cases[i]) return cases[i + 1];
    return cases.length % 2 ? cases[cases.length - 1] : null;
  },
};

const GLOBALS: Record<string, any> = {
  Math: Object.fromEntries(['abs', 'ceil', 'floor', 'round', 'max', 'min', 'pow', 'sqrt', 'log', 'log10', 'log2', 'exp', 'sign', 'trunc', 'random', 'cbrt', 'hypot'].map((k) => [k, (Math as any)[k]]).concat([['PI', Math.PI], ['E', Math.E]])),
  JSON: { parse: (s: string) => JSON.parse(String(s)), stringify: (v: any, _r?: any, sp?: any) => JSON.stringify(v, null, sp) },
  Object: {
    keys: (o: any) => Object.keys(o ?? {}),
    values: (o: any) => Object.values(o ?? {}),
    entries: (o: any) => Object.entries(o ?? {}),
    fromEntries: (e: any) => Object.fromEntries(e ?? []),
    assign: (...o: any[]) => Object.assign({}, ...o),
  },
  Array: { isArray: Array.isArray, from: (v: any, f?: any) => Array.from(v ?? [], f).slice(0, 100_000) },
  Number: Object.assign((v: any) => toNum(v), { isFinite: Number.isFinite, isInteger: Number.isInteger, isNaN: Number.isNaN, parseFloat, parseInt }),
  String: (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)),
  Boolean: (v: any) => Boolean(v),
  parseInt: (v: any, r?: number) => parseInt(v, r),
  parseFloat: (v: any) => parseFloat(v),
  isNaN: (v: any) => isNaN(v),
  encodeURIComponent,
  decodeURIComponent,
  _: lodash,
  ...FUNCTIONS,
};

// ------------------------------------------------------------------------- evaluator

export interface EvalScope {
  ref(name: string): any; // resolves {{Column}} references
  vars?: Record<string, any>;
}

const MAX_STEPS = 250_000;

class Fn {
  params: string[];
  body: Node;
  env: Map<string, any>;
  constructor(params: string[], body: Node, env: Map<string, any>) {
    this.params = params;
    this.body = body;
    this.env = env;
  }
}

export function evaluate(src: string | Node, scope: EvalScope): any {
  const tree = typeof src === 'string' ? parse(src) : src;
  let steps = 0;
  const callFn = (f: any, args: any[]) => {
    if (f instanceof Fn) {
      const env = new Map(f.env);
      f.params.forEach((p, i) => env.set(p, args[i]));
      return ev(f.body, env);
    }
    if (typeof f === 'function') return f(...args.map(unwrap));
    throw new FormulaError('Value is not a function');
  };
  // Closures passed to native methods (e.g. [].map) must be real functions.
  const unwrap = (v: any): any => (v instanceof Fn ? (...a: any[]) => callFn(v, a) : v);

  function member(obj: any, prop: any): any {
    if (obj === null || obj === undefined) throw new FormulaError(`Cannot read '${prop}' of ${obj}`);
    const key = String(prop);
    if (BLOCKED.has(key)) throw new FormulaError(`Property '${key}' is not accessible`);
    if (typeof obj === 'string') {
      if (key === 'length') return obj.length;
      if (/^\d+$/.test(key)) return obj[Number(key)];
      if (STRING_METHODS.has(key)) return (...a: any[]) => {
        // match/search compile their string argument to a RegExp; apply the same pattern-length cap.
        if ((key === 'match' || key === 'search') && typeof a[0] === 'string') a[0] = safeRegex(a[0]);
        return (String.prototype as any)[key].apply(obj, a);
      };
      return undefined;
    }
    if (Array.isArray(obj)) {
      if (key === 'length') return obj.length;
      if (/^-?\d+$/.test(key)) return obj[Number(key)];
      if (ARRAY_METHODS.has(key)) {
        return (...a: any[]) => {
          if (key === 'sort' || key === 'reverse') return (Array.prototype as any)[key].apply([...obj], a);
          const r = (Array.prototype as any)[key].apply(obj, a);
          if (Array.isArray(r) && r.length > 100_000) throw new FormulaError('Array too large');
          return r;
        };
      }
      return undefined;
    }
    if (typeof obj === 'number') return NUMBER_METHODS.has(key) ? (...a: any[]) => (Number.prototype as any)[key].apply(obj, a) : undefined;
    if (obj instanceof RegExp) return key === 'test' ? (s: string) => obj.test(String(s)) : key === 'source' ? obj.source : undefined;
    if (typeof obj === 'object' || typeof obj === 'function') return Object.hasOwn(obj, key) ? obj[key] : undefined;
    return undefined;
  }

  function ev(n: Node, env: Map<string, any>): any {
    if (++steps > MAX_STEPS) throw new FormulaError('Formula exceeded its evaluation budget');
    switch (n.k) {
      case 'lit':
        return n.v;
      case 'ref':
        return scope.ref(n.name);
      case 'id':
        if (env.has(n.name)) return env.get(n.name);
        if (scope.vars && Object.hasOwn(scope.vars, n.name)) return scope.vars[n.name];
        if (Object.hasOwn(GLOBALS, n.name)) return GLOBALS[n.name];
        throw new FormulaError(`Unknown name '${n.name}'`);
      case 'tpl':
        return n.parts.map((p) => (typeof p === 'string' ? p : stringify(ev(p, env)))).join('');
      case 'arr':
        return n.items.map((i) => ev(i, env));
      case 'obj': {
        const o: Record<string, any> = {};
        for (const [k, v] of n.props) {
          const key = typeof k === 'string' ? k : String(ev(k, env));
          if (BLOCKED.has(key)) throw new FormulaError(`Key '${key}' is not allowed`);
          o[key] = ev(v, env);
        }
        return o;
      }
      case 'un': {
        const a = ev(n.a, env);
        if (n.op === '!') return !a;
        if (n.op === '-') return -toNum(a);
        if (n.op === '+') return toNum(a);
        if (n.op === 'typeof') return Array.isArray(a) ? 'array' : a === null ? 'null' : typeof a;
        break;
      }
      case 'bin': {
        if (n.op === '&&') return ev(n.a, env) && ev(n.b, env);
        if (n.op === '||') return ev(n.a, env) || ev(n.b, env);
        if (n.op === '??') return ev(n.a, env) ?? ev(n.b, env);
        const a = ev(n.a, env);
        const b = ev(n.b, env);
        switch (n.op) {
          case '+': {
            const r = typeof a === 'number' && typeof b === 'number' ? a + b : a + b;
            if (typeof r === 'string' && r.length > 1_000_000) throw new FormulaError('String too large');
            return r;
          }
          case '-': return toNum(a) - toNum(b);
          case '*': return toNum(a) * toNum(b);
          case '/': return toNum(a) / toNum(b);
          case '%': return toNum(a) % toNum(b);
          case '**': return toNum(a) ** toNum(b);
          // Loose equality is evaluated as strict except null/undefined, matching common spreadsheet intent.
          case '==': return a === b || (a == null && b == null) || (typeof a !== typeof b && String(a) === String(b));
          case '!=': return !(a === b || (a == null && b == null) || (typeof a !== typeof b && String(a) === String(b)));
          case '===': return a === b;
          case '!==': return a !== b;
          case '<': return a < b;
          case '<=': return a <= b;
          case '>': return a > b;
          case '>=': return a >= b;
        }
        break;
      }
      case 'cond':
        return ev(n.c, env) ? ev(n.a, env) : ev(n.b, env);
      case 'mem': {
        const o = ev(n.o, env);
        if (n.opt && (o === null || o === undefined)) return undefined;
        return member(o, n.computed ? ev(n.p, env) : (n.p as any).v);
      }
      case 'call': {
        let fn: any;
        if (n.f.k === 'mem') {
          const o = ev(n.f.o, env);
          if ((n.f.opt || n.opt) && (o === null || o === undefined)) return undefined;
          fn = member(o, n.f.computed ? ev(n.f.p, env) : (n.f.p as any).v);
        } else fn = ev(n.f, env);
        if (n.opt && (fn === null || fn === undefined)) return undefined;
        if (fn === undefined) throw new FormulaError('Function is not available');
        return callFn(fn, n.args.map((a) => ev(a, env)));
      }
      case 'fn':
        return new Fn(n.params, n.body, env);
    }
    throw new FormulaError('Unsupported expression');
  }
  const out = ev(tree, new Map());
  if (out instanceof Fn) throw new FormulaError('A formula must return a value, not a function');
  return out instanceof RegExp ? out.source : out;
}

export function stringify(v: any): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// Replaces {{key}} placeholders in free text (prompts, URLs, email bodies). `{{key|fallback}}` supplies a default.
export function renderTemplate(text: string, resolve: (key: string) => any): string {
  return String(text ?? '').replace(/\{\{\s*([^}|]+?)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (_, key, fallback) => {
    const v = resolve(key);
    if (v === null || v === undefined || v === '') return fallback ?? '';
    return stringify(v);
  });
}

export function templateKeys(text: string): string[] {
  return [...String(text ?? '').matchAll(/\{\{\s*([^}|]+?)\s*(?:\|[^}]*)?\}\}/g)].map((m) => m[1]);
}

export { getPath, domainOf, nameParts };
