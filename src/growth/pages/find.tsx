// Find leads: search companies, people and jobs across public registries and connected providers, with
// source-aware filters, custom ICP criteria, exclusions, saved searches, and export to tables or audiences.
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { PageRoute } from '../main.tsx';
import { api, useApi, fmtNum, ago } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Button, Input, Select, Field, Textarea, Seg, Badge, StatusBadge, Card, Modal, Callout, ErrorBox, Loading, Empty, Checkbox, TemplateInput, ValueText, useAction, useToast, Icon } from '../ui.tsx';

type Entity = 'companies' | 'people' | 'jobs';

const FILTERS: { key: string; label: string; kind: 'text' | 'list' | 'number' | 'bool'; hint?: string; placeholder?: string }[] = [
  { key: 'keywords', label: 'Keywords', kind: 'text', placeholder: 'e.g. construction' },
  { key: 'names', label: 'Company names', kind: 'list', placeholder: 'Acme Corp, Globex' },
  { key: 'domains', label: 'Company domains', kind: 'list', placeholder: 'acme.com, globex.com' },
  { key: 'countries', label: 'Countries', kind: 'list', placeholder: 'US, Canada', hint: 'ISO codes or names' },
  { key: 'states', label: 'States / regions', kind: 'list', placeholder: 'Texas, CA' },
  { key: 'cities', label: 'Cities', kind: 'list', placeholder: 'Austin, Houston' },
  { key: 'industries', label: 'Industries', kind: 'list', placeholder: 'construction, software' },
  { key: 'sic_codes', label: 'SIC codes', kind: 'list', placeholder: '1531, 1540' },
  { key: 'headcount_min', label: 'Employees ≥', kind: 'number' },
  { key: 'headcount_max', label: 'Employees ≤', kind: 'number' },
  { key: 'revenue_min', label: 'Revenue ≥ (USD)', kind: 'number' },
  { key: 'revenue_max', label: 'Revenue ≤ (USD)', kind: 'number' },
  { key: 'founded_after', label: 'Founded after (year)', kind: 'number' },
  { key: 'founded_before', label: 'Founded before (year)', kind: 'number' },
  { key: 'technologies', label: 'Technologies used', kind: 'list', placeholder: 'HubSpot, Salesforce' },
  { key: 'funding_stages', label: 'Funding stages', kind: 'list', placeholder: 'seed, series_a' },
  { key: 'job_titles', label: 'Job titles', kind: 'list', placeholder: 'VP Sales, Head of Growth' },
  { key: 'seniorities', label: 'Seniority', kind: 'list', placeholder: 'owner, c_suite, vp, director, manager' },
  { key: 'departments', label: 'Departments', kind: 'list', placeholder: 'sales, engineering' },
  { key: 'roles', label: 'Roles', kind: 'list', placeholder: 'founder, ceo, chair, director' },
  { key: 'hiring', label: 'Currently hiring', kind: 'bool' },
];

const AVAIL_TONE: Record<string, any> = { keyless: 'info', connected: 'ok', platform: 'violet', not_configured: undefined };
const AVAIL_LABEL: Record<string, string> = { keyless: 'Free · public data', connected: 'Your API key', platform: 'Platform credits', not_configured: 'Not connected' };

function Find() {
  const [q] = useSearchParams();
  const nav = useNavigate();
  const { can } = useApp();
  const toast = useToast();
  const { run, busy } = useAction();
  const sources = useApi<any>('/discovery/sources');
  const saved = useApi<any[]>('/discovery/saved');
  const [entity, setEntity] = useState<Entity>((q.get('entity') as Entity) || 'companies');
  const [source, setSource] = useState('');
  const [f, setF] = useState<Record<string, any>>({ limit: 25 });
  const [icp, setIcp] = useState('');
  const [exclude, setExclude] = useState('');
  const [excludeTable, setExcludeTable] = useState('');
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<any>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const tree = useApi<any>('/tree');
  const list = sources.data?.[entity] ?? [];
  const src = list.find((s: any) => s.source === source) ?? null;
  useEffect(() => {
    if (!sources.data) return;
    const first = list.find((s: any) => s.availability !== 'not_configured') ?? list[0];
    setSource(first?.source ?? '');
    setResult(null);
    setSel(new Set());
  }, [entity, sources.data]);
  const supports = new Set<string>(src?.supports ?? []);
  const tables = (tree.data?.workbooks ?? []).flatMap((w: any) => w.tables.map((t: any) => ({ value: t.id, label: `${w.name} / ${t.name}` })));

  const body = (page = 1) => {
    const filters: Record<string, any> = { limit: Number(f.limit) || 25, page };
    for (const d of FILTERS) {
      if (!supports.has(d.key)) continue;
      const v = f[d.key];
      if (v === undefined || v === '' || v === null) continue;
      if (d.kind === 'list') {
        const arr = String(v).split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
        if (arr.length) filters[d.key] = arr;
      } else if (d.kind === 'number') filters[d.key] = Number(v);
      else if (d.kind === 'bool') filters[d.key] = !!v;
      else filters[d.key] = String(v);
    }
    return { entity, source, filters, icp_formula: icp || null, exclude_domains: exclude ? exclude.split(/[\s,]+/).filter(Boolean) : undefined, exclude_table_id: excludeTable || null };
  };

  const search = async (page = 1) => {
    setErr(null);
    await run(async () => {
      try {
        const r = await api.post('/discovery/search', body(page));
        setResult({ ...r, page });
        setSel(new Set(r.records.map((_: any, i: number) => i)));
      } catch (e: any) {
        setErr(e);
        setResult(null);
      }
    });
  };

  const cols = result?.columns ?? [];
  const records = result?.records ?? [];
  const chosen = records.filter((_: any, i: number) => sel.has(i));
  return (
    <div className="page wide">
      <div className="page-head">
        <div>
          <h1>Find companies</h1>
          <div className="sub">Search companies, people and job postings. Public registries work without keys; connect providers like Apollo or People Data Labs for contact data. Results are never synthesized — every record comes from the selected source.</div>
        </div>
        <Seg value={entity} onChange={(v) => setEntity(v)} options={[{ value: 'companies', label: 'Companies' }, { value: 'people', label: 'People' }, { value: 'jobs', label: 'Jobs' }]} />
      </div>
      {sources.loading && !sources.data ? <Loading /> : (
        <div className="split">
          <div className="col">
            <Card title="Source">
              <div className="col" style={{ gap: 6 }}>
                {list.map((s: any) => (
                  <label key={s.source} className="card pad" style={{ padding: 10, cursor: 'pointer', borderColor: s.source === source ? 'var(--accent)' : undefined, opacity: s.availability === 'not_configured' ? 0.75 : 1 }}>
                    <div className="row between">
                      <span className="row"><input type="radio" checked={s.source === source} onChange={() => { setSource(s.source); setResult(null); }} /> <b>{s.name}</b></span>
                      <Badge tone={AVAIL_TONE[s.availability]}>{AVAIL_LABEL[s.availability]}</Badge>
                    </div>
                    <div className="tiny faint" style={{ marginTop: 4 }}>{s.label}{s.credits_per_record && s.availability === 'platform' ? ` · ${s.credits_per_record} credits/record` : ''}</div>
                    {s.availability === 'not_configured' && <a className="tiny" href={`/integrations/${s.source}`}>Connect {s.name}</a>}
                  </label>
                ))}
                {!list.length && <div className="faint small">No sources for {entity}.</div>}
              </div>
            </Card>
            {src && (
              <Card title="Filters" actions={<Button size="sm" variant="ghost" onClick={() => { setF({ limit: 25 }); setIcp(''); setExclude(''); setExcludeTable(''); }}>Reset</Button>}>
                <div className="col">
                  {FILTERS.filter((d) => supports.has(d.key)).map((d) => (
                    <Field key={d.key} label={d.label} hint={d.hint}>
                      {d.kind === 'bool' ? <Checkbox checked={!!f[d.key]} onChange={(v) => setF({ ...f, [d.key]: v })} label="Yes" /> : d.kind === 'number' ? <Input type="number" value={f[d.key] ?? ''} onChange={(e) => setF({ ...f, [d.key]: e.target.value })} /> : <Input value={f[d.key] ?? ''} placeholder={d.placeholder} onChange={(e) => setF({ ...f, [d.key]: e.target.value })} />}
                    </Field>
                  ))}
                  {supports.has('limit') && <Field label="Max results"><Input type="number" min={1} max={1000} value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value })} /></Field>}
                  <Field label="Custom ICP criteria (formula)" hint="Keeps results where the formula is true, e.g. {{employees}} >= 20 && CONTAINS({{name}}, 'build')">
                    <TemplateInput code value={icp} onChange={setIcp} suggestions={cols.map((c: any) => c.key).concat(['name', 'domain', 'employees', 'industry', 'state', 'city', 'title', 'company_name'])} />
                  </Field>
                  <Field label="Exclude domains" hint="Skip these companies (space or comma separated)"><Textarea rows={2} value={exclude} onChange={(e) => setExclude(e.target.value)} /></Field>
                  <Field label="Exclude records already in table"><Select value={excludeTable} onChange={(e) => setExcludeTable(e.target.value)} options={[{ value: '', label: 'None' }, ...tables]} /></Field>
                  <Button variant="primary" icon="search" loading={busy} disabled={!can('editor') || src.availability === 'not_configured'} onClick={() => search(1)}>Search {src.name}</Button>
                  {can('editor') && <Button icon="book" onClick={() => setSaveOpen(true)}>Save search</Button>}
                </div>
              </Card>
            )}
            <Card title="Saved searches" pad={false}>
              {(saved.data ?? []).filter((s) => s.entity === entity).map((s) => (
                <div key={s.id} className="list-item">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="bold ellipsis">{s.name}</div>
                    <div className="tiny faint">{s.source} · {s.last_run_at ? `${fmtNum(s.last_result_count)} results ${ago(s.last_run_at)}` : 'never run'}</div>
                  </div>
                  <Button size="sm" icon="play" onClick={() => run(async () => { const r = await api.post(`/discovery/saved/${s.id}/run`); setSource(s.source); setResult({ ...r, page: 1 }); setSel(new Set(r.records.map((_: any, i: number) => i))); saved.reload(); })}>Run</Button>
                  {can('editor') && <Button size="sm" variant="ghost" iconOnly icon="trash" onClick={() => run(() => api.del(`/discovery/saved/${s.id}`).then(saved.reload))} aria-label="Delete saved search" />}
                </div>
              ))}
              {!(saved.data ?? []).some((s) => s.entity === entity) && <div className="faint small" style={{ padding: 12 }}>No saved {entity} searches.</div>}
            </Card>
          </div>
          <div className="col" style={{ minWidth: 0 }}>
            <ErrorBox error={err} />
            {!result ? (
              <div className="card"><Empty icon="search" title={`Search ${entity}`}>{src ? `Set filters and search ${src.name}.` : 'Choose a source.'} {src?.notes && <div className="mt">{src.notes}</div>}</Empty></div>
            ) : (
              <Card
                title={<>{fmtNum(records.length)} results{result.total ? <span className="faint small"> of {fmtNum(result.total)}</span> : null}</>}
                actions={
                  <>
                    {result.dataCredits > 0 && <Badge tone="violet">{result.dataCredits} credits used</Badge>}
                    {result.nextPage && <Button size="sm" icon="chevRight" onClick={() => search(result.nextPage)}>Next page</Button>}
                    {can('editor') && <Button size="sm" variant="primary" icon="table" disabled={!chosen.length} onClick={() => setExportOpen(true)}>Add {chosen.length} to…</Button>}
                  </>
                }
                pad={false}
              >
                {result.notes?.length > 0 && <div style={{ padding: '8px 16px' }} className="col">{result.notes.map((n: string, i: number) => <div key={i} className="tiny faint"><Icon name="info" size={12} /> {n}</div>)}</div>}
                {!records.length ? <Empty icon="search" title="No matches">Try broader filters or another source.</Empty> : (
                  <div className="table-wrap" style={{ maxHeight: 'calc(100vh - 260px)' }}>
                    <table className="list">
                      <thead>
                        <tr>
                          <th style={{ width: 30 }}><input type="checkbox" checked={sel.size === records.length} onChange={(e) => setSel(e.target.checked ? new Set(records.map((_: any, i: number) => i)) : new Set())} aria-label="Select all" /></th>
                          {cols.filter((c: any) => records.some((r: any) => r[c.key] !== null && r[c.key] !== undefined && r[c.key] !== '')).map((c: any) => <th key={c.key}>{c.name}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {records.map((r: any, i: number) => (
                          <tr key={i}>
                            <td><input type="checkbox" checked={sel.has(i)} onChange={(e) => { const n = new Set(sel); e.target.checked ? n.add(i) : n.delete(i); setSel(n); }} aria-label={`Select result ${i + 1}`} /></td>
                            {cols.filter((c: any) => records.some((x: any) => x[c.key] !== null && x[c.key] !== undefined && x[c.key] !== '')).map((c: any) => <td key={c.key} className="small" style={{ maxWidth: 260 }}><ValueText value={r[c.key]} max={80} /></td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
      {exportOpen && <ExportDialog entity={entity} source={source} records={chosen} tables={tables} onClose={() => setExportOpen(false)} onDone={(r) => { setExportOpen(false); if (r.table_id) nav(`/tables/${r.table_id}`); else toast(`Saved ${r.created} new and ${r.updated} updated records`); }} />}
      {saveOpen && <SaveDialog onClose={() => setSaveOpen(false)} onSave={(name) => run(async () => { await api.post('/discovery/saved', { ...body(1), name }); setSaveOpen(false); saved.reload(); }, 'Search saved')} />}
    </div>
  );
}

function SaveDialog({ onClose, onSave }: { onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState('');
  return (
    <Modal title="Save search" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name} onClick={() => onSave(name)}>Save</Button></>}>
      <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
    </Modal>
  );
}

function ExportDialog({ entity, source, records, tables, onClose, onDone }: { entity: Entity; source: string; records: any[]; tables: any[]; onClose: () => void; onDone: (r: any) => void }) {
  const [dest, setDest] = useState<'new' | 'existing' | 'audience'>('new');
  const [name, setName] = useState('');
  const [tableId, setTableId] = useState('');
  const audiences = useApi<any[]>('/audiences');
  const [audienceId, setAudienceId] = useState('');
  const { run, busy } = useAction();
  const go = () =>
    run(async () => {
      const r = await api.post('/discovery/export', dest === 'audience' ? { entity, source, records, destination: 'audience', audience_id: audienceId || null } : { entity, source, records, destination: 'table', table_id: dest === 'existing' ? tableId : null, table_name: name || undefined });
      onDone(r);
    });
  return (
    <Modal title={`Add ${records.length} ${entity}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={(dest === 'existing' && !tableId)} onClick={go}>Add</Button></>}>
      <Seg value={dest} onChange={setDest} options={[{ value: 'new', label: 'New table' }, { value: 'existing', label: 'Existing table' }, ...(entity !== 'jobs' ? [{ value: 'audience' as const, label: 'Records / audience' }] : [])]} />
      {dest === 'new' && <Field label="Table name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={`${entity[0].toUpperCase()}${entity.slice(1)} – ${new Date().toISOString().slice(0, 10)}`} /></Field>}
      {dest === 'existing' && <Field label="Table" hint="Missing columns are added; rows already in the table (same domain / LinkedIn URL) are skipped."><Select value={tableId} onChange={(e) => setTableId(e.target.value)} placeholder="Choose…" options={tables} /></Field>}
      {dest === 'audience' && (
        <Field label="Also add to audience (optional)" hint="Records are merged into your company/people records by domain, email or LinkedIn URL.">
          <Select value={audienceId} onChange={(e) => setAudienceId(e.target.value)} options={[{ value: '', label: 'Just save as records' }, ...(audiences.data ?? []).filter((a) => a.entity === entity).map((a) => ({ value: a.id, label: a.name }))]} />
        </Field>
      )}
    </Modal>
  );
}

export const routes: PageRoute[] = [{ path: '/find', element: <Find /> }];
