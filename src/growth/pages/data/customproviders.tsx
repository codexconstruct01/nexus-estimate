// Custom HTTP providers (the no-code integration SDK): list, and a builder matching customProviderSchema — base URL,
// auth scheme, rate limit and operations (method, path/query/header/body templates, inputs, JSON-path outputs).
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Textarea, Field, Badge, Modal, useConfirm, useToast, useAction, Card, Empty, ErrorBox, Loading, KeyValueEditor, JsonView, Checkbox, Icon, Callout } from '../../ui.tsx';

type KVRow = { key: string; value: string };
interface OpDraft {
  id: string;
  label: string;
  description: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query: KVRow[];
  headers: KVRow[];
  body: string;
  inputs: { key: string; label: string; required: boolean }[];
  outputs: { key: string; label: string; path: string }[];
  found_when: string;
  provides: string;
}
const KEY = /^[a-zA-Z0-9_]+$/;
const OP_ID = /^[a-z0-9_]+$/;

const blankOp = (): OpDraft => ({ id: 'lookup', label: 'Lookup', description: '', method: 'GET', path: 'v1/lookup', query: [{ key: 'domain', value: '{{domain}}' }], headers: [], body: '', inputs: [{ key: 'domain', label: 'Domain', required: true }], outputs: [{ key: 'name', label: 'Name', path: 'data.name' }], found_when: '', provides: '' });

const toRows = (o: Record<string, string> | undefined): KVRow[] => Object.entries(o ?? {}).map(([key, value]) => ({ key, value }));
const fromRows = (rows: KVRow[]) => {
  const out = Object.fromEntries(rows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value]));
  return Object.keys(out).length ? out : undefined;
};

function draftFrom(def: any): OpDraft[] {
  return (def?.operations ?? []).map((o: any) => ({ id: o.id, label: o.label, description: o.description ?? '', method: o.method, path: o.path, query: toRows(o.query), headers: toRows(o.headers), body: o.body ?? '', inputs: (o.inputs ?? []).map((i: any) => ({ key: i.key, label: i.label, required: !!i.required })), outputs: (o.outputs ?? []).map((x: any) => ({ key: x.key, label: x.label, path: x.path })), found_when: o.found_when ?? '', provides: (o.provides ?? []).join(', ') }));
}

export function CustomProvidersTab() {
  const { can } = useApp();
  const list = useApi<any[]>('/custom-providers');
  const [edit, setEdit] = useState<any>(null);
  const confirm = useConfirm();
  const { run } = useAction();
  const remove = async (p: any) => {
    if (!(await confirm({ title: `Delete ${p.name}?`, body: 'Columns, waterfalls and workflow steps that call this provider will fail until they are changed.', confirmLabel: 'Delete provider', danger: true }))) return;
    if (await run(() => api.del(`/custom-providers/${p.id}`), 'Provider deleted')) list.reload();
  };
  return (
    <Card pad={false} title="Custom HTTP providers" actions={can('editor') && <Button size="sm" variant="primary" icon="plus" onClick={() => setEdit({})}>New provider</Button>}>
      {list.error ? <div style={{ padding: 12 }}><ErrorBox error={list.error} onRetry={list.reload} /></div> : !list.data ? <Loading /> : !list.data.length ? (
        <Empty icon="code" title="No custom providers" action={can('editor') ? <Button variant="primary" onClick={() => setEdit({})}>Build a provider</Button> : undefined}>
          Wrap any JSON API — an internal service or a vendor without a built-in integration — and use it in enrichment columns, waterfalls, functions and workflows. Requests go through the same SSRF guard as HTTP columns.
        </Empty>
      ) : (
        list.data.map((p) => (
          <div key={p.id} className="list-item" style={{ alignItems: 'flex-start' }}>
            <Icon name="code" />
            <div className="grow">
              <div className="row wrap"><Link to={`/integrations/${p.id}`} className="bold">{p.name}</Link><Badge>{p.definition?.auth?.type ?? 'none'} auth</Badge><span className="tiny faint">{(p.definition?.operations ?? []).length} operation{(p.definition?.operations ?? []).length === 1 ? '' : 's'} · updated {ago(p.updated_at)}</span></div>
              <div className="tiny faint mono" style={{ overflowWrap: 'anywhere' }}>{p.definition?.base_url}</div>
              {p.definition?.description && <div className="small muted">{p.definition.description}</div>}
            </div>
            {can('editor') && (
              <div className="row">
                <Button size="sm" icon="edit" onClick={() => setEdit(p)}>Edit</Button>
                <Button size="sm" variant="ghost" iconOnly icon="trash" onClick={() => remove(p)} aria-label="Delete provider" />
              </div>
            )}
          </div>
        ))
      )}
      {edit && <CustomProviderEditor provider={edit.id ? edit : null} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload(); }} />}
    </Card>
  );
}

function CustomProviderEditor({ provider, onClose, onSaved }: { provider: any | null; onClose: () => void; onSaved: () => void }) {
  const def = provider?.definition ?? {};
  const [name, setName] = useState<string>(provider?.name ?? '');
  const [baseUrl, setBaseUrl] = useState<string>(def.base_url ?? 'https://api.example.com/');
  const [description, setDescription] = useState<string>(def.description ?? '');
  const [authType, setAuthType] = useState<string>(def.auth?.type ?? 'bearer');
  const [headerName, setHeaderName] = useState<string>(def.auth?.header_name ?? 'x-api-key');
  const [queryParam, setQueryParam] = useState<string>(def.auth?.query_param ?? 'api_key');
  const [rate, setRate] = useState<string>(def.rate_limit_per_minute ? String(def.rate_limit_per_minute) : '60');
  const [ops, setOps] = useState<OpDraft[]>(() => (provider ? draftFrom(def) : [blankOp()]));
  const [showJson, setShowJson] = useState(false);
  const [error, setError] = useState<any>(null);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const setOp = (i: number, patch: Partial<OpDraft>) => setOps((o) => o.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const definition = {
    base_url: baseUrl.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    auth: { type: authType, ...(authType === 'header' ? { header_name: headerName.trim() || 'x-api-key' } : {}), ...(authType === 'query' ? { query_param: queryParam.trim() || 'api_key' } : {}) },
    ...(rate ? { rate_limit_per_minute: Math.max(1, Math.min(6000, Math.round(Number(rate)) || 60)) } : {}),
    operations: ops.map((o) => ({
      id: o.id.trim(),
      label: o.label.trim(),
      ...(o.description.trim() ? { description: o.description.trim() } : {}),
      method: o.method,
      path: o.path.trim(),
      ...(fromRows(o.query) ? { query: fromRows(o.query) } : {}),
      ...(fromRows(o.headers) ? { headers: fromRows(o.headers) } : {}),
      ...(o.method !== 'GET' && o.body.trim() ? { body: o.body } : {}),
      inputs: o.inputs.filter((i) => i.key.trim()).map((i) => ({ key: i.key.trim(), label: i.label.trim() || i.key.trim(), ...(i.required ? { required: true } : {}) })),
      outputs: o.outputs.filter((x) => x.key.trim()).map((x) => ({ key: x.key.trim(), label: x.label.trim() || x.key.trim(), path: x.path.trim() })),
      ...(o.found_when.trim() ? { found_when: o.found_when.trim() } : {}),
      ...(o.provides.trim() ? { provides: o.provides.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    })),
  };
  const problems: string[] = [];
  try {
    new URL(baseUrl.trim());
  } catch {
    problems.push('Base URL must be a full URL (https://…)');
  }
  if (!name.trim()) problems.push('Give the provider a name');
  if (!ops.length) problems.push('Add at least one operation');
  const ids = new Set<string>();
  ops.forEach((o, i) => {
    const n = `Operation ${i + 1}`;
    if (!OP_ID.test(o.id.trim())) problems.push(`${n}: id must be lowercase letters, digits and _`);
    if (ids.has(o.id.trim())) problems.push(`${n}: duplicate id “${o.id}”`);
    ids.add(o.id.trim());
    if (!o.label.trim()) problems.push(`${n}: label is required`);
    if (o.inputs.some((x) => x.key.trim() && !KEY.test(x.key.trim()))) problems.push(`${n}: input keys must be letters, digits and _`);
    if (o.outputs.some((x) => x.key.trim() && !KEY.test(x.key.trim()))) problems.push(`${n}: output keys must be letters, digits and _`);
    if (o.outputs.some((x) => x.key.trim() && !x.path.trim())) problems.push(`${n}: every output needs a JSON path`);
  });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), definition };
      const r = provider ? await api.put(`/custom-providers/${provider.id}`, body) : await api.post('/custom-providers', body);
      toast(provider ? 'Provider saved' : `Provider created${authType !== 'none' ? ' — connect a key on its page' : ''}`);
      onSaved();
      return r;
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={provider ? `Edit ${provider.name}` : 'New custom provider'} size="xl" onClose={onClose} footer={<><Button variant="ghost" icon="code" onClick={() => setShowJson(!showJson)}>{showJson ? 'Hide JSON' : 'View JSON'}</Button><span className="grow" /><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={problems.length > 0} onClick={save}>{provider ? 'Save provider' : 'Create provider'}</Button></>}>
      <div className="grid cols-3">
        <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Internal account API" /></Field>
        <Field label="Base URL" hint="Operation paths are resolved against this."><Input className="code" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></Field>
        <Field label="Rate limit (requests/minute)"><Input type="number" min={1} max={6000} value={rate} onChange={(e) => setRate(e.target.value)} /></Field>
      </div>
      <Field label="Description (optional)"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
      <div className="grid cols-3">
        <Field label="Authentication">
          <Select value={authType} onChange={(e) => setAuthType(e.target.value)} options={[{ value: 'none', label: 'None' }, { value: 'bearer', label: 'Bearer token (Authorization header)' }, { value: 'header', label: 'API key in a header' }, { value: 'query', label: 'API key in the query string' }, { value: 'basic', label: 'Basic auth (username + password)' }]} />
        </Field>
        {authType === 'header' && <Field label="Header name"><Input className="code" value={headerName} onChange={(e) => setHeaderName(e.target.value)} maxLength={100} /></Field>}
        {authType === 'query' && <Field label="Query parameter"><Input className="code" value={queryParam} onChange={(e) => setQueryParam(e.target.value)} maxLength={100} /></Field>}
        {authType !== 'none' && <div className="small muted" style={{ alignSelf: 'end' }}>The key itself is added as a connection on the provider page after saving; it is never stored in the definition.</div>}
      </div>

      {ops.map((o, i) => (
        <Card key={i} title={<span className="row">Operation {i + 1}: <span className="mono">{o.id || '…'}</span></span>} actions={ops.length > 1 && <Button size="sm" variant="ghost" icon="trash" onClick={() => setOps((x) => x.filter((_, j) => j !== i))}>Remove</Button>}>
          <div className="col">
            <div className="grid cols-3">
              <Field label="ID"><Input className="code" value={o.id} onChange={(e) => setOp(i, { id: e.target.value })} maxLength={60} /></Field>
              <Field label="Label"><Input value={o.label} onChange={(e) => setOp(i, { label: e.target.value })} maxLength={100} /></Field>
              <Field label="Description"><Input value={o.description} onChange={(e) => setOp(i, { description: e.target.value })} maxLength={500} /></Field>
            </div>
            <div className="row wrap" style={{ alignItems: 'flex-end' }}>
              <div style={{ width: 110 }}><Field label="Method"><Select value={o.method} onChange={(e) => setOp(i, { method: e.target.value as OpDraft['method'] })} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE']} /></Field></div>
              <div className="grow" style={{ minWidth: 200 }}><Field label="Path" hint="Relative to the base URL. Use {{input_key}} for URL-encoded inputs."><Input className="code" value={o.path} onChange={(e) => setOp(i, { path: e.target.value })} maxLength={500} /></Field></div>
            </div>
            <div className="tiny faint">GET operations run as enrichment (cacheable); other methods run as actions.</div>
            <div className="grid cols-2">
              <Field label="Query parameters"><KeyValueEditor value={o.query} onChange={(v) => setOp(i, { query: v })} keyPlaceholder="param" valuePlaceholder="{{input}} or literal" /></Field>
              <Field label="Headers"><KeyValueEditor value={o.headers} onChange={(v) => setOp(i, { headers: v })} keyPlaceholder="header" valuePlaceholder="value" /></Field>
            </div>
            {o.method !== 'GET' && <Field label="JSON body template" hint="Inputs are inserted JSON-escaped, e.g. {&quot;email&quot;: &quot;{{email}}&quot;}."><Textarea code rows={4} value={o.body} onChange={(e) => setOp(i, { body: e.target.value })} /></Field>}
            <div className="grid cols-2">
              <Field label="Inputs">
                <div className="col" style={{ gap: 6 }}>
                  {o.inputs.map((inp, k) => (
                    <div key={k} className="row">
                      <Input sm className="code" placeholder="key" value={inp.key} onChange={(e) => setOp(i, { inputs: o.inputs.map((x, j) => (j === k ? { ...x, key: e.target.value } : x)) })} style={{ width: '35%' }} />
                      <div className="grow"><Input sm placeholder="Label" value={inp.label} onChange={(e) => setOp(i, { inputs: o.inputs.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} /></div>
                      <Checkbox checked={inp.required} onChange={(v) => setOp(i, { inputs: o.inputs.map((x, j) => (j === k ? { ...x, required: v } : x)) })} label={<span className="tiny">req.</span>} />
                      <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setOp(i, { inputs: o.inputs.filter((_, j) => j !== k) })} aria-label="Remove input" />
                    </div>
                  ))}
                  <div><Button size="sm" variant="ghost" icon="plus" onClick={() => setOp(i, { inputs: [...o.inputs, { key: '', label: '', required: false }] })}>Add input</Button></div>
                </div>
              </Field>
              <Field label="Outputs (JSON paths into the response)">
                <div className="col" style={{ gap: 6 }}>
                  {o.outputs.map((out, k) => (
                    <div key={k} className="row">
                      <Input sm className="code" placeholder="key" value={out.key} onChange={(e) => setOp(i, { outputs: o.outputs.map((x, j) => (j === k ? { ...x, key: e.target.value } : x)) })} style={{ width: '28%' }} />
                      <Input sm placeholder="Label" value={out.label} onChange={(e) => setOp(i, { outputs: o.outputs.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} style={{ width: '30%' }} />
                      <div className="grow"><Input sm className="code" placeholder="data.items[0].email" value={out.path} onChange={(e) => setOp(i, { outputs: o.outputs.map((x, j) => (j === k ? { ...x, path: e.target.value } : x)) })} /></div>
                      <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setOp(i, { outputs: o.outputs.filter((_, j) => j !== k) })} aria-label="Remove output" />
                    </div>
                  ))}
                  <div><Button size="sm" variant="ghost" icon="plus" onClick={() => setOp(i, { outputs: [...o.outputs, { key: '', label: '', path: '' }] })}>Add output</Button></div>
                </div>
              </Field>
            </div>
            <div className="grid cols-2">
              <Field label="Found when (optional JSON path)" hint="Result counts as found only if this path is non-empty; default: any output has a value. HTTP 404 is always “not found”."><Input className="code" value={o.found_when} onChange={(e) => setOp(i, { found_when: e.target.value })} maxLength={200} /></Field>
              <Field label="Provides (optional)" hint="Comma-separated semantic outputs for waterfalls, e.g. work_email, phone."><Input className="code" value={o.provides} onChange={(e) => setOp(i, { provides: e.target.value })} /></Field>
            </div>
          </div>
        </Card>
      ))}
      <div><Button icon="plus" onClick={() => setOps((x) => [...x, { ...blankOp(), id: `operation_${x.length + 1}`, label: `Operation ${x.length + 1}` }])} disabled={ops.length >= 30}>Add operation</Button></div>
      {problems.length > 0 && <Callout tone="warn"><div className="col" style={{ gap: 2 }}>{problems.slice(0, 6).map((p) => <div key={p}>{p}</div>)}</div></Callout>}
      {error && <ErrorBox error={error} />}
      {error?.details && <JsonView value={error.details} max={3000} />}
      {showJson && <JsonView value={{ name, definition }} max={20000} />}
    </Modal>
  );
}
