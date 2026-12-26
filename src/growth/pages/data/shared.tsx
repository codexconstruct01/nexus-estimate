// Shared helpers for the data & admin pages: record fields, POST-backed queries, debouncing, dates and money.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi } from '../../api.ts';
import { Badge, Seg } from '../../ui.tsx';

export type Entity = 'companies' | 'people';
export const ENTITY_LABEL: Record<Entity, string> = { companies: 'Companies', people: 'People' };
export const ENTITY_ONE: Record<Entity, string> = { companies: 'company', people: 'person' };
export const isEntity = (v: any): v is Entity => v === 'companies' || v === 'people';

export function recordName(entity: Entity, r: any) {
  if (!r) return '';
  return entity === 'companies' ? r.name || r.domain || '(unnamed company)' : r.full_name || r.email || r.linkedin_url || '(unnamed person)';
}

// Filterable/sortable fields for an entity: core columns, custom fields, observed data keys and company.* for people.
export function fieldOptions(f: any): { value: string; label: string }[] {
  if (!f) return [];
  const out: { value: string; label: string }[] = [];
  const seen = new Set<string>();
  const add = (value: string, label: string) => {
    if (seen.has(value)) return;
    seen.add(value);
    out.push({ value, label });
  };
  for (const k of f.core ?? []) add(k, k.replace(/_/g, ' '));
  for (const c of f.custom ?? []) add(c.key, `${c.label} (custom)`);
  for (const d of f.data ?? []) add(d.key, d.key);
  for (const k of f.company ?? []) add(k, k.replace('company.', 'company › '));
  return out;
}

export function fieldKeys(f: any): string[] {
  return fieldOptions(f).map((o) => o.value);
}

export function useRecordFields(entity: Entity | null) {
  const f = useApi<any>(entity ? `/records/${entity}/fields` : null);
  return { ...f, options: fieldOptions(f.data), keys: fieldKeys(f.data) };
}

export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// POST-backed data hook (record queries, previews) with the same shape as useApi; `deps` force a reload.
export function usePost<T = any>(path: string | null, body: any, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<any>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const key = JSON.stringify(body ?? {});
  const depKey = JSON.stringify(deps);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    setLoading(true);
    try {
      const r = await api.post<T>(path, JSON.parse(key));
      if (n === seq.current) {
        setData(r);
        setError(null);
      }
    } catch (e: any) {
      if (n === seq.current) setError(e);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [path, key, depKey]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, loading, reload: load };
}

// Collects record ids matching a filter (paged, capped) for snapshotting into static lists.
export async function collectIds(entity: Entity, body: Record<string, any>, cap = 10_000) {
  const ids: string[] = [];
  for (let offset = 0; offset < cap; offset += 1000) {
    const r = await api.post(`/records/${entity}/query`, { ...body, limit: Math.min(1000, cap - offset), offset });
    ids.push(...r.items.map((i: any) => i.id));
    if (offset + 1000 >= r.total) break;
  }
  return ids;
}

// Workspace connections whose provider supports a capability (crm, ads, warehouse, messaging).
export function useCapabilityConnections(cap: 'ads' | 'warehouse' | 'crm' | 'messaging') {
  const providers = useApi<any>('/providers');
  const conns = useApi<any[]>('/connections');
  const ids = new Map<string, any>((providers.data?.providers ?? []).filter((p: any) => p.capabilities?.[cap]).map((p: any) => [p.id, p]));
  const list = (conns.data ?? []).filter((c) => ids.has(c.provider));
  return { loading: !providers.data || !conns.data, error: providers.error || conns.error, list, providers: ids, reload: () => { providers.reload(); conns.reload(); } };
}

// Provider availability → badge label.
export const AVAIL_LABEL: Record<string, string> = { keyless: 'No key needed', connected: 'Connected', platform: 'Platform key', not_configured: 'Not connected' };

// Default {{field}} references for provider inputs, by record entity (resolved by the audience enrichment job).
const INPUT_GUESS: Record<Entity, Record<string, string>> = {
  people: { first_name: 'first_name', last_name: 'last_name', full_name: 'full_name', name: 'full_name', email: 'email', linkedin_url: 'linkedin_url', job_title: 'title', title: 'title', domain: 'company.domain', company_domain: 'company.domain', url: 'company.domain', company_name: 'company.name', company: 'company.name' },
  companies: { domain: 'domain', company_domain: 'domain', url: 'domain', website: 'domain', name: 'name', company_name: 'name', query: 'name' },
};
export function guessInputs(entity: Entity, inputs: { key: string }[] = []) {
  return Object.fromEntries(inputs.filter((i) => INPUT_GUESS[entity][i.key]).map((i) => [i.key, `{{${INPUT_GUESS[entity][i.key]}}}`]));
}

// ------------------------------------------------------------------------------------------------ dates & money

export const dayStr = (d: Date) => d.toISOString().slice(0, 10);
export const daysAgo = (n: number) => dayStr(new Date(Date.now() - n * 86400_000));
export const shortDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

// Rows keyed by `day` → one row per calendar day in [from, to] with missing keys as 0.
export function fillDays(rows: any[], from: string, to: string, keys: string[], dayKey = 'day') {
  const byDay = new Map(rows.map((r) => [String(r[dayKey]).slice(0, 10), r]));
  const out: Record<string, any>[] = [];
  const start = new Date(`${from.slice(0, 10)}T00:00:00Z`);
  const end = new Date(`${to.slice(0, 10)}T00:00:00Z`);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) return rows.map((r) => ({ ...r, x: r[dayKey] }));
  for (let d = start; d <= end && out.length < 400; d = new Date(d.getTime() + 86400_000)) {
    const k = dayStr(d);
    const r = byDay.get(k) ?? {};
    out.push({ x: k, ...Object.fromEntries(keys.map((key) => [key, Number(r[key]) || 0])) });
  }
  return out;
}

// Pivots [{day, bucket, spent}] into [{day, data, actions}].
export function pivotBuckets(rows: any[], valueKey = 'spent') {
  const m = new Map<string, any>();
  for (const r of rows) {
    const e = m.get(r.day) ?? { day: r.day, data: 0, actions: 0 };
    e[r.bucket] = (e[r.bucket] ?? 0) + (Number(r[valueKey]) || 0);
    m.set(r.day, e);
  }
  return [...m.values()];
}

export function fmtMoney(cents: number | null | undefined, currency = 'usd') {
  if (cents === null || cents === undefined) return '—';
  return (cents / 100).toLocaleString(undefined, { style: 'currency', currency: currency.toUpperCase() });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;

export const pct = (v: any) => (v === null || v === undefined ? '—' : `${Math.round(Number(v) * 10) / 10}%`);

// ------------------------------------------------------------------------------------------------ small components

export function RangePicker({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const today = dayStr(new Date());
  const preset = to === today ? [7, 30, 90].find((n) => from === daysAgo(n)) : undefined;
  return (
    <div className="row wrap">
      <Seg value={preset ? String(preset) : 'custom'} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: 'custom', label: 'Custom' }]} onChange={(v) => v !== 'custom' && onChange(daysAgo(Number(v)), today)} />
      <input className="input sm" type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to)} style={{ width: 140 }} />
      <span className="small muted">to</span>
      <input className="input sm" type="date" aria-label="To" value={to} min={from} max={today} onChange={(e) => e.target.value && onChange(from, e.target.value)} style={{ width: 140 }} />
    </div>
  );
}

export function EntityBadge({ entity }: { entity: Entity }) {
  return <Badge tone={entity === 'companies' ? 'info' : 'violet'}>{entity === 'companies' ? 'Companies' : 'People'}</Badge>;
}

export function RecordLink({ entity, r }: { entity: Entity; r: any }) {
  if (!r?.id) return <span className="faint">—</span>;
  return <Link to={`/records/${entity}/${r.id}`} onClick={(e) => e.stopPropagation()}>{recordName(entity, r)}</Link>;
}

// Field value as plain text for table cells.
export function cellText(v: any): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function PageHead({ title, sub, children }: { title: React.ReactNode; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div style={{ minWidth: 0 }}>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {children && <div className="row wrap">{children}</div>}
    </div>
  );
}
