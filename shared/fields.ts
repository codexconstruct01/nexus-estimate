/**
 * Custom fields ("columns") a project adds to its marks: R-value, material, install crew, a cost formula…
 * Values live on each mark as { [fieldId]: value }. Shared by the drawer and the Excel export.
 */
import { evaluate } from './formula.ts';

export type FieldType = 'text' | 'number' | 'choice' | 'date' | 'check' | 'formula';
export const FIELD_TYPES: { id: FieldType; name: string }[] = [
  { id: 'text', name: 'Text' }, { id: 'number', name: 'Number' }, { id: 'choice', name: 'Choice list' },
  { id: 'date', name: 'Date' }, { id: 'check', name: 'Checkbox' }, { id: 'formula', name: 'Formula' },
];
export interface MarkField {
  id: number; project_id: number; name: string; type: FieldType; sort: number;
  /** choices (choice), formula (formula), unit / decimals (number, formula). */
  options: { choices?: string[]; formula?: string; unit?: string; decimals?: number };
}
export type FieldValues = Record<string, string | number | boolean>;

export interface FieldContext { qty: number; net: number; repeat: number; height: number; depth: number; perimeter: number }

/** Value of one field on a mark (formulas are computed; other number fields can be referenced by name). */
export function fieldValue(f: MarkField, values: FieldValues, all: MarkField[], ctx: FieldContext, depth = 0): string | number | boolean | null {
  if (f.type !== 'formula') { const v = values[String(f.id)]; return v === undefined || v === '' ? null : v; }
  const byName = new Map(all.map((x) => [x.name.trim().toLowerCase(), x]));
  const ref = (name: string): number | null => {
    const g = byName.get(name); if (!g || g.id === f.id || depth > 6) return null;
    const v = fieldValue(g, values, all, ctx, depth + 1);
    const n = typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : v === null ? null : Number(v);
    return n === null || !Number.isFinite(n) ? null : n;
  };
  return evaluate(f.options.formula ?? '', { ...ctx }, ref);
}

export function fieldText(f: MarkField, v: string | number | boolean | null): string {
  if (v === null || v === undefined || v === '') return '';
  if (f.type === 'check') return v ? 'Yes' : 'No';
  if (f.type === 'number' || f.type === 'formula') {
    const n = Number(v); if (!Number.isFinite(n)) return '';
    const d = f.options.decimals ?? 2;
    return `${n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: d })}${f.options.unit ? ` ${f.options.unit}` : ''}`;
  }
  return String(v);
}
