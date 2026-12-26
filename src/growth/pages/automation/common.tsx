// Shared building blocks for the automation area: cached catalog loaders, entity pickers, AI error handling,
// output-field and mapping editors, JSON input and provider/operation/model pickers.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getWorkspace } from '../../api.ts';
import { Button, Input, Select, Field, Callout, ErrorBox, Badge, TemplateInput, Checkbox, Spinner } from '../../ui.tsx';
import './automation.css';

// ------------------------------------------------------------------------------------------------ cached loads

type Entry = { data?: any; error?: any; promise?: Promise<any>; at: number };
const cache = new Map<string, Entry>();
const subscribers = new Map<string, Set<() => void>>();

function fetchShared(key: string, path: string, force: boolean) {
  const c = cache.get(key);
  if (!force && c?.promise) return c.promise;
  if (!force && c?.data !== undefined && Date.now() - c.at < 60_000) return Promise.resolve(c.data);
  const promise = api.get(path).then(
    (data) => {
      cache.set(key, { data, at: Date.now() });
      subscribers.get(key)?.forEach((f) => f());
      return data;
    },
    (error) => {
      cache.set(key, { error, at: Date.now() });
      subscribers.get(key)?.forEach((f) => f());
      throw error;
    },
  );
  cache.set(key, { ...(c ?? { at: 0 }), promise });
  return promise;
}

// Shared GET with a short-lived per-workspace cache (pickers on many nodes reuse one request).
export function useShared<T = any>(path: string | null) {
  const key = path ? `${getWorkspace()}|${path}` : '';
  const [, force] = useState(0);
  useEffect(() => {
    if (!key) return;
    const set = subscribers.get(key) ?? new Set();
    const f = () => force((n) => n + 1);
    set.add(f);
    subscribers.set(key, set);
    fetchShared(key, path!, false).catch(() => {});
    return () => {
      set.delete(f);
    };
  }, [key]);
  const c = key ? cache.get(key) : undefined;
  const reload = useCallback(() => (key ? fetchShared(key, path!, true).catch(() => {}) : Promise.resolve()), [key]);
  return { data: (c?.data ?? null) as T | null, error: c?.error ?? null, loading: !!key && c?.data === undefined && !c?.error, reload };
}

// After a mutation: refetch entries that are on screen (keeping their data meanwhile), drop the rest.
export function invalidate(prefix: string) {
  const ws = getWorkspace();
  for (const k of [...cache.keys()]) {
    if (!k.startsWith(`${ws}|${prefix}`)) continue;
    if (subscribers.get(k)?.size) fetchShared(k, k.slice(ws.length + 1), true).catch(() => {});
    else cache.delete(k);
  }
}

export function useProviders() {
  const r = useShared<any>('/providers');
  const providers: any[] = r.data?.providers ?? [];
  const models: Record<string, { id: string; label: string; default?: boolean }[]> = r.data?.ai_models ?? {};
  return { ...r, providers, models };
}

// ------------------------------------------------------------------------------------------------ AI errors

export function isAiMissing(err: any) {
  const m = String(err?.message ?? err ?? '');
  return /No AI model|AI models|AI model provider/i.test(m) || (err?.status === 424 && /anthropic|openai|google|\bAI\b/i.test(m));
}

// Error display that turns "no AI model connected" into a clear call to action.
export function AiError({ error, onRetry }: { error: any; onRetry?: () => void }) {
  if (!error) return null;
  if (isAiMissing(error)) {
    return (
      <Callout tone="warn">
        <div className="bold">No AI model connected</div>
        <div className="small">{String(error?.message ?? error)}</div>
        <div className="mt"><Link to="/integrations?category=ai">Connect Anthropic, OpenAI or Google →</Link></div>
      </Callout>
    );
  }
  return <ErrorBox error={typeof error === 'string' ? { message: error } : error} onRetry={onRetry} />;
}

// ------------------------------------------------------------------------------------------------ small inputs

// JSON textarea: keeps the raw text locally and reports parsed values only when valid.
export function JsonInput({ value, onChange, rows = 6, placeholder, disabled }: { value: any; onChange: (v: any) => void; rows?: number; placeholder?: string; disabled?: boolean }) {
  const [text, setText] = useState(() => (value === undefined ? '' : JSON.stringify(value, null, 2)));
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="col" style={{ gap: 4 }}>
      <textarea
        className="textarea code"
        rows={rows}
        value={text}
        placeholder={placeholder ?? '{ }'}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          if (!e.target.value.trim()) {
            setErr(null);
            onChange({});
            return;
          }
          try {
            onChange(JSON.parse(e.target.value));
            setErr(null);
          } catch (x: any) {
            setErr(x.message);
          }
        }}
      />
      {err && <div className="small" style={{ color: 'var(--err)' }}>Invalid JSON: {err}</div>}
    </div>
  );
}

export function NumberInput({ value, onChange, min, max, step, placeholder, sm }: { value: number | undefined | null; onChange: (v: number | undefined) => void; min?: number; max?: number; step?: number; placeholder?: string; sm?: boolean }) {
  return (
    <Input
      sm={sm}
      type="number"
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
    />
  );
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, '_$1');
export const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

// Editable map of key → template value (inputs mapping, record values, CRM properties, merge fields).
export function MapEditor({ value, onChange, suggestions, keyOptions, keyPlaceholder = 'key', valuePlaceholder = 'value or {{reference}}', addLabel = 'Add field' }: { value: Record<string, any> | undefined; onChange: (v: Record<string, any>) => void; suggestions: string[]; keyOptions?: string[]; keyPlaceholder?: string; valuePlaceholder?: string; addLabel?: string }) {
  const [rows, setRows] = useState(() => Object.entries(value ?? {}).map(([k, v]) => ({ k, v: typeof v === 'string' ? v : JSON.stringify(v) })));
  const listId = useMemo(() => `keys-${Math.random().toString(36).slice(2)}`, []);
  const push = (next: { k: string; v: string }[]) => {
    setRows(next);
    onChange(Object.fromEntries(next.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v])));
  };
  const unused = (keyOptions ?? []).filter((k) => !rows.some((r) => r.k === k));
  return (
    <div className="auto-rows">
      {rows.map((r, i) => (
        <div key={i} className="auto-row">
          <div style={{ width: '34%', minWidth: 110 }}>
            <Input sm placeholder={keyPlaceholder} value={r.k} list={keyOptions?.length ? listId : undefined} onChange={(e) => push(rows.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))} />
          </div>
          <div className="grow">
            <TemplateInput value={r.v} onChange={(v) => push(rows.map((x, j) => (j === i ? { ...x, v } : x)))} suggestions={suggestions} placeholder={valuePlaceholder} />
          </div>
          <Button size="sm" variant="ghost" iconOnly icon="x" aria-label="Remove field" onClick={() => push(rows.filter((_, j) => j !== i))} />
        </div>
      ))}
      {!!keyOptions?.length && (
        <datalist id={listId}>
          {keyOptions.map((k) => <option key={k} value={k} />)}
        </datalist>
      )}
      <div className="row wrap">
        <Button size="sm" variant="ghost" icon="plus" onClick={() => push([...rows, { k: '', v: '' }])}>{addLabel}</Button>
        {unused.length > 0 && unused.length <= 12 && (
          <Button size="sm" variant="ghost" onClick={() => push([...rows, ...unused.map((k) => ({ k, v: '' }))])}>Add all {unused.length} suggested</Button>
        )}
      </div>
    </div>
  );
}

// Typed output fields (agents, AI JSON output).
export interface OutField {
  key: string;
  type: string;
  description?: string;
  enum?: string[];
}
export function OutputFieldsEditor({ value, onChange, types = ['string', 'number', 'boolean', 'array', 'object'] }: { value: OutField[] | undefined; onChange: (v: OutField[]) => void; types?: string[] }) {
  const rows = value ?? [];
  const set = (i: number, patch: Partial<OutField>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="auto-rows">
      {rows.map((f, i) => (
        <div key={i} className="auto-row">
          <div style={{ width: 130 }}>
            <Input sm placeholder="key" value={f.key} onChange={(e) => set(i, { key: e.target.value.replace(/\s+/g, '_') })} style={{ borderColor: f.key && !IDENT.test(f.key) ? 'var(--err)' : undefined }} />
          </div>
          <div style={{ width: 96 }}>
            <Select sm value={f.type} options={types} onChange={(e) => set(i, { type: e.target.value })} />
          </div>
          <div className="grow">
            <Input sm placeholder="description (helps the model)" value={f.description ?? ''} onChange={(e) => set(i, { description: e.target.value || undefined })} />
          </div>
          {f.type === 'string' && (
            <div style={{ width: 150 }}>
              <Input sm placeholder="allowed: a, b, c" value={(f.enum ?? []).join(', ')} onChange={(e) => set(i, { enum: e.target.value.trim() ? e.target.value.split(',').map((s) => s.trim()).filter(Boolean) : undefined })} />
            </div>
          )}
          <Button size="sm" variant="ghost" iconOnly icon="x" aria-label="Remove field" onClick={() => onChange(rows.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div>
        <Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...rows, { key: `field_${rows.length + 1}`, type: 'string' }])}>Add output field</Button>
      </div>
      {rows.some((f) => f.key && !IDENT.test(f.key)) && <div className="small" style={{ color: 'var(--err)' }}>Keys must be simple identifiers (letters, digits, underscores).</div>}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ pickers

export function TableSelect({ value, onChange, placeholder = 'Choose a table…' }: { value: string | undefined; onChange: (id: string) => void; placeholder?: string }) {
  const tree = useShared<any>('/tree');
  const opts = (tree.data?.workbooks ?? []).flatMap((w: any) => w.tables.map((t: any) => ({ value: t.id, label: `${w.name} / ${t.name}` })));
  if (value && !opts.some((o: any) => o.value === value)) opts.unshift({ value, label: tree.loading ? 'Loading…' : `${value} (not found)` });
  return (
    <div className="col" style={{ gap: 4 }}>
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} options={opts} placeholder={placeholder} />
      {tree.data && !opts.length && <div className="hint small faint">No tables yet. <Link to="/tables?new=1">Create a table</Link></div>}
    </div>
  );
}

// Columns of one table (id, name, kind, data_type).
export function useColumns(tableId: string | undefined | null) {
  const t = useShared<any>(tableId ? `/tables/${tableId}` : null);
  return { columns: (t.data?.columns ?? []) as any[], loading: t.loading, error: t.error, table: t.data };
}

export function ColumnSelect({ tableId, value, onChange, placeholder = 'Choose a column…', by = 'id' }: { tableId: string | undefined; value: string | undefined; onChange: (v: string) => void; placeholder?: string; by?: 'id' | 'name' }) {
  const { columns } = useColumns(tableId);
  return <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} options={columns.map((c) => ({ value: by === 'id' ? c.id : c.name, label: `${c.name} · ${c.kind}` }))} placeholder={tableId ? placeholder : 'Choose a table first'} disabled={!tableId} />;
}

// Generic picker over a list endpoint.
export function EntitySelect({ path, value, onChange, toOption, placeholder = 'Choose…', filter, empty }: { path: string; value: string | undefined | null; onChange: (v: string) => void; toOption: (r: any) => { value: string; label: string }; placeholder?: string; filter?: (r: any) => boolean; empty?: React.ReactNode }) {
  const r = useShared<any>(path);
  const list: any[] = Array.isArray(r.data) ? r.data : r.data?.items ?? r.data?.members ?? [];
  const opts = list.filter(filter ?? (() => true)).map(toOption);
  if (value && !opts.some((o) => o.value === value)) opts.unshift({ value, label: r.loading ? 'Loading…' : `${value} (not found)` });
  return (
    <div className="col" style={{ gap: 4 }}>
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} options={opts} placeholder={placeholder} />
      {r.error && <div className="small" style={{ color: 'var(--err)' }}>{r.error.message}</div>}
      {r.data && !opts.length && empty && <div className="hint small faint">{empty}</div>}
    </div>
  );
}

// Connections for providers with a capability (crm, messaging).
export function ConnectionSelect({ capability, value, onChange, providerId }: { capability?: 'crm' | 'messaging'; value: string | undefined | null; onChange: (v: string) => void; providerId?: string }) {
  const { providers } = useProviders();
  const conns = useShared<any[]>('/connections');
  const ok = new Set(providers.filter((p) => (providerId ? p.id === providerId : capability ? p.capabilities?.[capability] : true)).map((p) => p.id));
  const name = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
  const list = (conns.data ?? []).filter((c) => ok.has(c.provider));
  const opts = list.map((c) => ({ value: c.id, label: `${name(c.provider)} · ${c.label || c.id}${c.status === 'invalid' ? ' (invalid)' : ''}` }));
  if (value && !opts.some((o) => o.value === value)) opts.unshift({ value, label: conns.loading ? 'Loading…' : `${value} (removed)` });
  return (
    <div className="col" style={{ gap: 4 }}>
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} options={opts} placeholder={providerId ? 'Default connection' : 'Choose a connection…'} />
      {conns.data && !list.length && (
        <div className="hint small faint">
          No {capability === 'crm' ? 'CRM' : capability === 'messaging' ? 'Slack or Teams' : ''} connection yet. <Link to={`/integrations${capability === 'crm' ? '?category=crm' : capability === 'messaging' ? '?category=messaging' : ''}`}>Connect one</Link>
        </div>
      )}
    </div>
  );
}

const AVAIL_LABEL: Record<string, string> = { keyless: 'no key needed', connected: 'connected', platform: 'platform key', not_configured: 'not connected' };

// Provider + operation picker with input mapping (enrichment steps and waterfall steps).
export function ProviderOperation({ config, onChange, suggestions, kinds = ['enrich', 'search', 'verify', 'action'], showInputs = true, showConnection = true }: { config: any; onChange: (patch: any) => void; suggestions: string[]; kinds?: string[]; showInputs?: boolean; showConnection?: boolean }) {
  const { providers, loading, error } = useProviders();
  // The saved provider/operation always stay selectable, even outside the suggested kinds.
  const usable = providers.filter((p) => p.id === config.provider || p.operations?.some((o: any) => kinds.includes(o.kind)));
  const p = providers.find((x) => x.id === config.provider);
  const ops = (p?.operations ?? []).filter((o: any) => o.id === config.operation || kinds.includes(o.kind));
  const op = ops.find((o: any) => o.id === config.operation);
  if (loading) return <Spinner />;
  if (error) return <ErrorBox error={error} />;
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="grid cols-2">
        <Field label="Provider">
          <Select
            value={config.provider ?? ''}
            placeholder="Choose a provider…"
            options={usable.map((x) => ({ value: x.id, label: `${x.name} — ${AVAIL_LABEL[x.availability] ?? x.availability}` }))}
            onChange={(e) => {
              const np = providers.find((x) => x.id === e.target.value);
              const first = (np?.operations ?? []).find((o: any) => kinds.includes(o.kind));
              onChange({ provider: e.target.value, operation: first?.id ?? '', inputs: {}, credential_id: undefined });
            }}
          />
        </Field>
        <Field label="Operation">
          <Select value={config.operation ?? ''} placeholder="Choose…" options={ops.map((o: any) => ({ value: o.id, label: o.label }))} onChange={(e) => onChange({ operation: e.target.value })} disabled={!p} />
        </Field>
      </div>
      {p && p.availability === 'not_configured' && (
        <Callout tone="warn">{p.name} is not connected. <Link to={`/integrations?provider=${p.id}`}>Add an API key</Link> to run this step.</Callout>
      )}
      {op && (
        <div className="small muted">
          {op.description} <span className="faint">· {op.credits ? `${op.credits} data credit${op.credits === 1 ? '' : 's'} with platform key` : 'no data credits'} · returns {op.outputs.map((o: any) => o.key).slice(0, 8).join(', ')}{op.outputs.length > 8 ? '…' : ''}</span>
        </div>
      )}
      {showInputs && op && (
        <div className="col" style={{ gap: 8 }}>
          {op.inputs.map((i: any) => (
            <Field key={i.key} label={<>{i.label}{i.required ? ' *' : ''} <span className="faint mono">{i.key}</span></>} hint={i.description}>
              <TemplateInput value={config.inputs?.[i.key] ?? ''} onChange={(v) => onChange({ inputs: { ...(config.inputs ?? {}), [i.key]: v } })} suggestions={suggestions} placeholder={`{{…}} for ${i.label.toLowerCase()}`} />
            </Field>
          ))}
        </div>
      )}
      {showConnection && p && p.auth?.type !== 'none' && (
        <Field label="Connection" hint="Leave on default to use the newest valid connection (or the platform key).">
          <ConnectionSelect providerId={p.id} value={config.credential_id} onChange={(v) => onChange({ credential_id: v || undefined })} />
        </Field>
      )}
    </div>
  );
}

export function outputsOf(providers: any[], providerId?: string, opId?: string): string[] {
  const op = providers.find((p) => p.id === providerId)?.operations?.find((o: any) => o.id === opId);
  return (op?.outputs ?? []).map((o: any) => o.key);
}

// AI provider + model picker (workspace default when blank).
export function ModelPicker({ provider, model, onChange }: { provider?: string | null; model?: string | null; onChange: (v: { provider: string | null; model: string | null }) => void }) {
  const { providers, models } = useProviders();
  const ai = ['anthropic', 'openai', 'google'];
  const avail = (id: string) => providers.find((p) => p.id === id)?.availability ?? 'not_configured';
  const anyConnected = ai.some((id) => avail(id) !== 'not_configured');
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="grid cols-2">
        <Field label="AI provider">
          <Select
            value={provider ?? ''}
            placeholder="Workspace default"
            options={ai.map((id) => ({ value: id, label: `${providers.find((p) => p.id === id)?.name ?? id}${avail(id) === 'not_configured' ? ' — not connected' : ''}` }))}
            onChange={(e) => onChange({ provider: e.target.value || null, model: null })}
          />
        </Field>
        <Field label="Model">
          <Select value={model ?? ''} placeholder="Default model" options={(provider ? models[provider] ?? [] : []).map((m) => ({ value: m.id, label: `${m.label}${m.default ? ' (default)' : ''}` }))} onChange={(e) => onChange({ provider: provider ?? null, model: e.target.value || null })} disabled={!provider} />
        </Field>
      </div>
      {providers.length > 0 && !anyConnected && (
        <Callout tone="warn">No AI model is connected. <Link to="/integrations?category=ai">Connect Anthropic, OpenAI or Google</Link> to run AI steps.</Callout>
      )}
      {provider && avail(provider) === 'not_configured' && anyConnected && <div className="small" style={{ color: 'var(--warn)' }}>{provider} is not connected; runs will fail until it is.</div>}
    </div>
  );
}

export const AGENT_TOOLS: { id: string; label: string; hint: string }[] = [
  { id: 'web_search', label: 'Web search', hint: 'Tavily, Brave or Serper when connected; Wikipedia otherwise' },
  { id: 'fetch_page', label: 'Read pages & PDFs', hint: 'Fetch public web pages and PDFs' },
  { id: 'company_profile', label: 'Company profile', hint: 'Structured profile from a company website' },
  { id: 'knowledge', label: 'Knowledge base', hint: 'Your ICP, personas and playbooks' },
];

export function ToolsChecklist({ value, onChange }: { value: string[] | undefined; onChange: (v: string[]) => void }) {
  const on = value?.length ? value : AGENT_TOOLS.map((t) => t.id);
  return (
    <div className="col" style={{ gap: 6 }}>
      {AGENT_TOOLS.map((t) => (
        <div key={t.id}>
          <Checkbox checked={on.includes(t.id)} onChange={(c) => onChange(c ? [...on, t.id] : on.filter((x) => x !== t.id))} label={<span>{t.label} <span className="faint small">— {t.hint}</span></span>} />
        </div>
      ))}
      {value?.length === 0 && <div className="tiny faint">No tools selected means all tools are available.</div>}
    </div>
  );
}

// Confidence 0..1 as a small bar.
export function Confidence({ value }: { value: number | null | undefined }) {
  if (value === null || value === undefined) return <span className="faint">—</span>;
  const pct = Math.round(Number(value) * 100);
  const color = pct >= 70 ? 'var(--ok)' : pct >= 40 ? 'var(--warn)' : 'var(--err)';
  return (
    <span className="row" style={{ gap: 6, display: 'inline-flex' }} title={`Confidence ${pct}%`}>
      <span className="conf-bar"><div style={{ width: `${pct}%`, background: color }} /></span>
      <span className="small bold">{pct}%</span>
    </span>
  );
}

export function Section({ title, hint, actions, children }: { title: string; hint?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="row between wrap">
        <div>
          <div className="bold">{title}</div>
          {hint && <div className="small faint">{hint}</div>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export { Badge };
