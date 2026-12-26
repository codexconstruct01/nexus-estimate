// Filter groups (AND/OR, nestable) used by table views, audiences/segments, workflow conditions and waterfall
// validation. The same AST compiles to SQL (over JSON columns) and evaluates in JS.
import { z } from 'zod';

export const CMPS = [
  'eq', 'neq', 'contains', 'not_contains', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte',
  'empty', 'not_empty', 'in', 'not_in', 'between', 'regex', 'is_true', 'is_false', 'before', 'after', 'within_days',
] as const;
export type Cmp = (typeof CMPS)[number];

export interface FilterRule {
  field: string;
  cmp: Cmp;
  value?: any;
}
export interface FilterGroup {
  op: 'and' | 'or';
  rules: (FilterRule | FilterGroup)[];
}

export const filterRuleSchema = z.object({ field: z.string().min(1), cmp: z.enum(CMPS), value: z.any().optional() });
export const filterGroupSchema: z.ZodType<FilterGroup> = z.lazy(() =>
  z.object({ op: z.enum(['and', 'or']), rules: z.array(z.union([filterRuleSchema, filterGroupSchema])).max(100) }),
) as any;

const isGroup = (r: any): r is FilterGroup => r && Array.isArray(r.rules);

export function isEmptyFilter(g?: FilterGroup | null) {
  return !g || !g.rules?.length;
}

// --------------------------------------------------------------------- JS evaluation

function blank(v: any) {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
}
function str(v: any) {
  return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
}
function num(v: any) {
  return typeof v === 'number' ? v : Number(String(v ?? '').replace(/[$,%\s]/g, ''));
}

export function matchRule(rule: FilterRule, get: (field: string) => any): boolean {
  const v = get(rule.field);
  const x = rule.value;
  switch (rule.cmp) {
    case 'eq': return str(v).toLowerCase() === str(x).toLowerCase();
    case 'neq': return str(v).toLowerCase() !== str(x).toLowerCase();
    case 'contains': return str(v).toLowerCase().includes(str(x).toLowerCase());
    case 'not_contains': return !str(v).toLowerCase().includes(str(x).toLowerCase());
    case 'starts_with': return str(v).toLowerCase().startsWith(str(x).toLowerCase());
    case 'ends_with': return str(v).toLowerCase().endsWith(str(x).toLowerCase());
    case 'gt': return !blank(v) && num(v) > num(x);
    case 'gte': return !blank(v) && num(v) >= num(x);
    case 'lt': return !blank(v) && num(v) < num(x);
    case 'lte': return !blank(v) && num(v) <= num(x);
    case 'between': return !blank(v) && num(v) >= num(x?.[0]) && num(v) <= num(x?.[1]);
    case 'empty': return blank(v);
    case 'not_empty': return !blank(v);
    case 'in': return (Array.isArray(x) ? x : [x]).map((e) => str(e).toLowerCase()).includes(str(v).toLowerCase());
    case 'not_in': return !(Array.isArray(x) ? x : [x]).map((e) => str(e).toLowerCase()).includes(str(v).toLowerCase());
    case 'regex': try { return String(x).length <= 300 && new RegExp(String(x), 'i').test(str(v)); } catch { return false; }
    case 'is_true': return v === true || v === 1 || str(v).toLowerCase() === 'true';
    case 'is_false': return !(v === true || v === 1 || str(v).toLowerCase() === 'true');
    case 'before': return !blank(v) && Date.parse(str(v)) < Date.parse(str(x));
    case 'after': return !blank(v) && Date.parse(str(v)) > Date.parse(str(x));
    case 'within_days': return !blank(v) && Date.now() - Date.parse(str(v)) <= num(x) * 86400_000 && Date.parse(str(v)) <= Date.now() + 86400_000;
  }
  return false;
}

export function matchGroup(g: FilterGroup | null | undefined, get: (field: string) => any): boolean {
  if (isEmptyFilter(g)) return true;
  const results = g!.rules.map((r) => (isGroup(r) ? matchGroup(r, get) : matchRule(r, get)));
  return g!.op === 'or' ? results.some(Boolean) : results.every(Boolean);
}

// --------------------------------------------------------------------- SQL compilation

// fieldSql maps a filter field to a SQL expression (e.g. json_extract(data, '$."col_x"')) or null if unknown.
export function compileGroup(g: FilterGroup | null | undefined, fieldSql: (field: string) => string | null): { sql: string; params: any[] } {
  if (isEmptyFilter(g)) return { sql: '1=1', params: [] };
  const params: any[] = [];
  const parts: string[] = [];
  for (const r of g!.rules) {
    if (isGroup(r)) {
      const sub = compileGroup(r, fieldSql);
      parts.push(`(${sub.sql})`);
      params.push(...sub.params);
      continue;
    }
    const f = fieldSql(r.field);
    if (!f) {
      parts.push('0=1');
      continue;
    }
    const t = `COALESCE(CAST(${f} AS TEXT), '')`;
    const n = `CAST(${f} AS REAL)`;
    const x = r.value;
    switch (r.cmp) {
      case 'eq': parts.push(`LOWER(${t}) = LOWER(?)`); params.push(str(x)); break;
      case 'neq': parts.push(`LOWER(${t}) <> LOWER(?)`); params.push(str(x)); break;
      case 'contains': parts.push(`INSTR(LOWER(${t}), LOWER(?)) > 0`); params.push(str(x)); break;
      case 'not_contains': parts.push(`INSTR(LOWER(${t}), LOWER(?)) = 0`); params.push(str(x)); break;
      case 'starts_with': parts.push(`LOWER(${t}) LIKE LOWER(?) ESCAPE '\\'`); params.push(likeEscape(str(x)) + '%'); break;
      case 'ends_with': parts.push(`LOWER(${t}) LIKE LOWER(?) ESCAPE '\\'`); params.push('%' + likeEscape(str(x))); break;
      case 'gt': parts.push(`(${t} <> '' AND ${n} > ?)`); params.push(num(x)); break;
      case 'gte': parts.push(`(${t} <> '' AND ${n} >= ?)`); params.push(num(x)); break;
      case 'lt': parts.push(`(${t} <> '' AND ${n} < ?)`); params.push(num(x)); break;
      case 'lte': parts.push(`(${t} <> '' AND ${n} <= ?)`); params.push(num(x)); break;
      case 'between': parts.push(`(${t} <> '' AND ${n} BETWEEN ? AND ?)`); params.push(num(x?.[0]), num(x?.[1])); break;
      case 'empty': parts.push(`(${t} = '' OR ${t} = '[]')`); break;
      case 'not_empty': parts.push(`(${t} <> '' AND ${t} <> '[]')`); break;
      case 'in':
      case 'not_in': {
        const arr = (Array.isArray(x) ? x : [x]).map((e) => str(e).toLowerCase());
        if (!arr.length) { parts.push(r.cmp === 'in' ? '0=1' : '1=1'); break; }
        parts.push(`LOWER(${t}) ${r.cmp === 'in' ? 'IN' : 'NOT IN'} (${arr.map(() => '?').join(',')})`);
        params.push(...arr);
        break;
      }
      case 'regex': parts.push(`${t} REGEXP ?`); params.push(String(x)); break;
      case 'is_true': parts.push(`(${t} IN ('1','true'))`); break;
      case 'is_false': parts.push(`(${t} NOT IN ('1','true'))`); break;
      case 'before': parts.push(`(${t} <> '' AND ${t} < ?)`); params.push(str(x)); break;
      case 'after': parts.push(`(${t} <> '' AND ${t} > ?)`); params.push(str(x)); break;
      case 'within_days': parts.push(`(${t} <> '' AND ${t} >= ?)`); params.push(new Date(Date.now() - num(x) * 86400_000).toISOString()); break;
    }
  }
  return { sql: parts.join(g!.op === 'or' ? ' OR ' : ' AND '), params };
}

function likeEscape(s: string) {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

export function describeGroup(g: FilterGroup | null | undefined, label: (f: string) => string = (f) => f): string {
  if (isEmptyFilter(g)) return 'All records';
  return g!.rules
    .map((r) => (isGroup(r) ? `(${describeGroup(r, label)})` : `${label(r.field)} ${r.cmp.replace(/_/g, ' ')}${r.value !== undefined ? ` ${Array.isArray(r.value) ? r.value.join('–') : r.value}` : ''}`))
    .join(g!.op === 'or' ? ' OR ' : ' AND ');
}
