// Unified company and people records: searchable/filterable/sortable lists with import, delete, custom fields and
// audience actions, and the record profile (inline-editable fields, relations, timeline, signals, agents, email).
import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useApi, fmtNum, fmtDate, ago, download } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import {
  Button, Input, Select, Textarea, Field, Switch, Seg, Badge, StatusBadge, Modal, useConfirm, useToast, useAction, Card, Empty, ErrorBox, Loading,
  FilterBuilder, Pager, Callout, Spinner, ValueText, JsonView, KV, Icon, type FG,
} from '../../ui.tsx';
import { type Entity, ENTITY_LABEL, ENTITY_ONE, isEntity, useRecordFields, useDebounced, usePost, recordName, PageHead, cellText, plural } from './shared.tsx';
import { RecordTable } from './recordtable.tsx';
import { AudienceEditor, describeFilter } from './audiences.tsx';

const EMPTY: FG = { op: 'and', rules: [] };
const PAGE = 50;

function readCols(entity: Entity): string[] {
  try {
    return JSON.parse(localStorage.getItem(`loam.records.cols.${entity}`) ?? '[]');
  } catch {
    return [];
  }
}
function writeCols(entity: Entity, cols: string[]) {
  try {
    localStorage.setItem(`loam.records.cols.${entity}`, JSON.stringify(cols));
  } catch {
    /* storage unavailable */
  }
}

export function RecordsPage() {
  const { entity } = useParams();
  if (!isEntity(entity)) return <div className="page"><h1>Page not found</h1><p className="muted mt">Records are either <Link to="/records/companies">companies</Link> or <Link to="/records/people">people</Link>.</p></div>;
  return <RecordsList key={entity} entity={entity} />;
}

function RecordsList({ entity }: { entity: Entity }) {
  const { can } = useApp();
  const nav = useNavigate();
  const fields = useRecordFields(entity);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FG>(EMPTY);
  const [showFilter, setShowFilter] = useState(false);
  const [sort, setSort] = useState<{ field?: string; dir: 'asc' | 'desc' }>({ dir: 'desc' });
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [extra, setExtra] = useState<string[]>(() => readCols(entity));
  const [modal, setModal] = useState<null | 'import' | 'fields' | 'audience' | 'add'>(null);
  const [version, setVersion] = useState(0);
  const confirm = useConfirm();
  const { run } = useAction();
  const dSearch = useDebounced(search);
  const dFilter = useDebounced(JSON.stringify(filter), 400);
  useEffect(() => setOffset(0), [dSearch, dFilter]);
  const q = usePost<any>(`/records/${entity}/query`, { filter: JSON.parse(dFilter), search: dSearch || undefined, sort: sort.field, dir: sort.dir, limit: PAGE, offset }, [version]);
  const reload = () => {
    setVersion((v) => v + 1);
    fields.reload();
  };
  const onSort = (f: string) => setSort((s) => ({ field: f, dir: s.field === f && s.dir === 'desc' ? 'asc' : 'desc' }));
  const setCols = (c: string[]) => {
    setExtra(c);
    writeCols(entity, c);
  };
  const filtered = !!dSearch || filter.rules.length > 0;
  const del = async () => {
    const ids = [...selected];
    if (!(await confirm({ title: `Delete ${ids.length} ${ids.length === 1 ? ENTITY_ONE[entity] : entity}?`, body: 'Records are removed from the workspace and from every audience. Table rows created from them are not affected. This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return;
    const r = await run(() => api.post(`/records/${entity}/delete`, { ids }), `Deleted ${plural(ids.length, 'record')}`);
    if (r) {
      setSelected(new Set());
      reload();
    }
  };
  const colOptions = fields.options.filter((o) => !['company_id', 'owner_user_id', 'created_at', 'updated_at'].includes(o.value) && !extra.includes(o.value));
  return (
    <div className="page wide">
      <PageHead title={ENTITY_LABEL[entity]} sub={<>{q.data ? `${fmtNum(q.data.total)} ${filtered ? 'matching' : 'total'}` : 'Loading…'} · Your workspace's {entity === 'companies' ? 'company' : 'people'} records, deduplicated across imports, searches, tables and CRM syncs.</>}>
        <Button icon="download" title={filter.rules.length ? 'Exports all records matching the search (filters: save as an audience and export that)' : undefined} onClick={() => download(api.url(`/records/${entity}/export${dSearch ? `?search=${encodeURIComponent(dSearch)}` : ''}`))}>Export CSV</Button>
        {can('editor') && <Button icon="gear" onClick={() => setModal('fields')}>Custom fields</Button>}
        {can('editor') && <Button icon="users" onClick={() => setModal('audience')}>Save as audience</Button>}
        {can('editor') && <Button variant="primary" icon="upload" onClick={() => setModal('import')}>Import</Button>}
      </PageHead>

      <div className="row wrap mb">
        <div style={{ width: 300, maxWidth: '100%' }}><Input sm placeholder={entity === 'companies' ? 'Search name or domain' : 'Search name, email or title'} value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search records" /></div>
        <Button size="sm" icon="filter" variant={showFilter || filter.rules.length ? undefined : 'ghost'} onClick={() => setShowFilter(!showFilter)}>Filter{filter.rules.length ? ` (${filter.rules.length})` : ''}</Button>
        {filter.rules.length > 0 && <Button size="sm" variant="ghost" onClick={() => setFilter(EMPTY)}>Clear filter</Button>}
        <div style={{ width: 190 }}>
          <Select sm value="" onChange={(e) => e.target.value && setCols([...extra, e.target.value])} placeholder="+ Add column" options={colOptions} aria-label="Add a column" />
        </div>
        {extra.map((c) => (
          <span key={c} className="chip">{c}<button type="button" onClick={() => setCols(extra.filter((x) => x !== c))} aria-label={`Remove column ${c}`} style={{ all: 'unset', cursor: 'pointer', display: 'inline-flex' }}><Icon name="x" size={12} /></button></span>
        ))}
      </div>
      {showFilter && (
        <Card className="mb">
          {fields.error ? <ErrorBox error={fields.error} onRetry={fields.reload} /> : !fields.data ? <Spinner /> : <FilterBuilder value={filter} onChange={setFilter} fields={fields.options} />}
          {filter.rules.length > 0 && <div className="tiny faint mt">{describeFilter(filter)}</div>}
        </Card>
      )}
      {selected.size > 0 && can('editor') && (
        <div className="callout info mb row wrap" style={{ alignItems: 'center' }}>
          <b>{selected.size} selected</b>
          <Button size="sm" icon="users" onClick={() => setModal('add')}>Add to audience</Button>
          <Button size="sm" variant="danger" icon="trash" onClick={del}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear selection</Button>
        </div>
      )}
      <Card pad={false}>
        {q.error ? (
          <div style={{ padding: 12 }}><ErrorBox error={q.error} onRetry={q.reload} /></div>
        ) : !q.data ? (
          <Loading />
        ) : !q.data.items.length ? (
          filtered ? (
            <Empty icon="search" title="No records match">Change the search or filter conditions.</Empty>
          ) : (
            <Empty icon={entity === 'companies' ? 'building' : 'user'} title={`No ${entity} yet`} action={can('editor') ? <div className="row wrap" style={{ justifyContent: 'center' }}><Button variant="primary" icon="upload" onClick={() => setModal('import')}>Import CSV or JSON</Button><Button icon="search" onClick={() => nav(`/find?entity=${entity}`)}>Find {entity}</Button></div> : undefined}>
              Records are created when you import lists, send search results to an audience, sync a CRM, or import here. Duplicates merge by {entity === 'companies' ? 'domain' : 'email, LinkedIn URL, or name + company'}.
            </Empty>
          )
        ) : (
          <>
            <RecordTable entity={entity} items={q.data.items} sort={sort.field} dir={sort.dir} onSort={onSort} selected={can('editor') ? selected : undefined} onSelect={can('editor') ? setSelected : undefined} extra={extra} />
            <Pager total={q.data.total} limit={PAGE} offset={offset} onChange={setOffset} />
          </>
        )}
      </Card>
      {modal === 'import' && <ImportModal entity={entity} onClose={() => setModal(null)} onDone={reload} />}
      {modal === 'fields' && <CustomFieldsModal entity={entity} fields={fields} onClose={() => setModal(null)} />}
      {modal === 'audience' && <AudienceEditor initial={{ entity, filter }} onClose={() => setModal(null)} onSaved={(a) => nav(`/audiences/${a.id}`)} />}
      {modal === 'add' && <AddToAudienceModal entity={entity} ids={[...selected]} onClose={() => setModal(null)} onDone={() => { setModal(null); setSelected(new Set()); }} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ import

function ImportModal({ entity, onClose, onDone }: { entity: Entity; onClose: () => void; onDone: () => void }) {
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [text, setText] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [audienceId, setAudienceId] = useState('');
  const [result, setResult] = useState<any>(null);
  const [parseErr, setParseErr] = useState<string | null>(null);
  const audiences = useApi<any[]>('/audiences');
  const fileRef = useRef<HTMLInputElement>(null);
  const { run, busy } = useAction();
  const onFile = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 25 * 1024 * 1024) {
      setParseErr('Files over 25 MB are not supported here; split the file or use a table import.');
      return;
    }
    const r = new FileReader();
    r.onload = () => {
      setText(String(r.result ?? ''));
      setFormat(/\.json$/i.test(f.name) ? 'json' : 'csv');
      setParseErr(null);
    };
    r.readAsText(f);
  };
  const go = async () => {
    let body: any = { overwrite, audience_id: audienceId || null };
    if (format === 'json') {
      try {
        const v = JSON.parse(text);
        const arr = Array.isArray(v) ? v : Array.isArray(v?.records) ? v.records : null;
        if (!arr || !arr.every((x: any) => x && typeof x === 'object' && !Array.isArray(x))) throw new Error('Expected a JSON array of objects');
        body.records = arr;
      } catch (e: any) {
        setParseErr(e.message);
        return;
      }
    } else body.csv = text;
    setParseErr(null);
    const r = await run(() => api.post(`/records/${entity}/import`, body));
    if (r) {
      setResult(r);
      onDone();
    }
  };
  const rows = format === 'csv' ? Math.max(0, text.split(/\r?\n/).filter((l) => l.trim()).length - 1) : null;
  return (
    <Modal title={`Import ${entity}`} size="lg" onClose={onClose} footer={result ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!text.trim()} onClick={go}>Import</Button></>}>
      {result ? (
        <Callout tone="ok">
          Imported: <b>{fmtNum(result.created)}</b> new, <b>{fmtNum(result.updated)}</b> merged into existing records{result.skipped ? <>, <b>{fmtNum(result.skipped)}</b> skipped (no {entity === 'companies' ? 'name or domain' : 'email, LinkedIn URL or name'})</> : null}.
        </Callout>
      ) : (
        <>
          <div className="row wrap between">
            <Seg value={format} onChange={setFormat} options={[{ value: 'csv', label: 'CSV' }, { value: 'json', label: 'JSON' }]} />
            <div className="row">
              <input ref={fileRef} type="file" accept=".csv,.json,.txt,text/csv,application/json" style={{ display: 'none' }} onChange={(e) => onFile(e.target.files?.[0])} />
              <Button size="sm" icon="upload" onClick={() => fileRef.current?.click()}>Choose file</Button>
            </div>
          </div>
          <Textarea code rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={format === 'csv' ? (entity === 'companies' ? 'name,domain,industry,country,employees\nAcme,acme.com,Software,US,120' : 'full_name,email,title,company_name,company_domain\nJane Doe,jane@acme.com,VP Sales,Acme,acme.com') : entity === 'companies' ? '[{"name": "Acme", "domain": "acme.com", "industry": "Software"}]' : '[{"full_name": "Jane Doe", "email": "jane@acme.com", "title": "VP Sales"}]'} />
          {parseErr && <div className="callout err small">{parseErr}</div>}
          <div className="tiny faint">
            {rows !== null && text.trim() ? `${fmtNum(rows)} data rows detected. ` : ''}
            {entity === 'companies' ? 'Records merge by domain (or website), then by name. Columns like company_name, website and employee_count are recognized; every other column becomes a data field.' : 'Records merge by email, LinkedIn URL, then name + company. A company is created or linked from company_domain, company_name or the email domain. Other columns become data fields.'} Up to 50,000 rows per import.
          </div>
          <Switch on={overwrite} onChange={setOverwrite} label={overwrite ? 'Overwrite existing values with imported ones' : 'Only fill in fields that are empty on existing records'} />
          <Field label="Also add to audience (optional)">
            <Select value={audienceId} onChange={(e) => setAudienceId(e.target.value)} placeholder="Don't add to an audience" options={(audiences.data ?? []).filter((a) => a.entity === entity).map((a) => ({ value: a.id, label: `${a.name}${a.is_dynamic ? ' (dynamic)' : ''}` }))} />
          </Field>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ custom fields

function CustomFieldsModal({ entity, fields, onClose }: { entity: Entity; fields: any; onClose: () => void }) {
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [type, setType] = useState('text');
  const { run, busy } = useAction();
  const valid = /^[a-z][a-z0-9_]*$/.test(key) && label.trim().length > 0;
  const add = async () => {
    const r = await run(() => api.post(`/records/${entity}/custom-fields`, { key, label: label.trim(), data_type: type }), 'Custom field saved');
    if (r) {
      setKey('');
      setLabel('');
      fields.reload();
    }
  };
  const custom: any[] = fields.data?.custom ?? [];
  return (
    <Modal title={`Custom ${ENTITY_ONE[entity]} fields`} onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="small muted">Custom fields appear on every {ENTITY_ONE[entity]} profile, in filters and as audience enrichment targets. Values are stored in the record's data.</div>
      {custom.length ? (
        <div className="card">
          {custom.map((c) => (
            <div key={c.key} className="list-item"><div className="grow"><b>{c.label}</b> <span className="mono faint">{c.key}</span></div><Badge>{c.data_type}</Badge></div>
          ))}
        </div>
      ) : (
        <div className="faint small">No custom fields yet.</div>
      )}
      <div className="grid cols-3">
        <Field label="Label"><Input value={label} onChange={(e) => { setLabel(e.target.value); if (!key || key === slug(label)) setKey(slug(e.target.value)); }} placeholder="Deal stage" /></Field>
        <Field label="Key" error={key && !/^[a-z][a-z0-9_]*$/.test(key) ? 'lowercase, digits, _' : null}><Input className="code" value={key} onChange={(e) => setKey(e.target.value)} placeholder="deal_stage" /></Field>
        <Field label="Type"><Select value={type} onChange={(e) => setType(e.target.value)} options={['text', 'number', 'boolean', 'date', 'url', 'email', 'json']} /></Field>
      </div>
      <div><Button variant="primary" icon="plus" loading={busy} disabled={!valid} onClick={add}>Add field</Button> <span className="tiny faint">Saving an existing key updates its label and type.</span></div>
    </Modal>
  );
}
const slug = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 60);

// ------------------------------------------------------------------------------------------------ add to audience

function AddToAudienceModal({ entity, ids, onClose, onDone }: { entity: Entity; ids: string[]; onClose: () => void; onDone: () => void }) {
  const audiences = useApi<any[]>('/audiences');
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [aid, setAid] = useState('');
  const [name, setName] = useState('');
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const list = (audiences.data ?? []).filter((a) => a.entity === entity);
  useEffect(() => {
    if (audiences.data && !list.length) setMode('new');
  }, [audiences.data]);
  const go = async () => {
    setBusy(true);
    try {
      let target = aid;
      if (mode === 'new') target = (await api.post('/audiences', { name: name.trim(), entity, filter: EMPTY, is_dynamic: false })).id;
      const r = await api.post(`/audiences/${target}/members`, { add: ids });
      toast(`Added to audience · ${fmtNum(r.members)} members`);
      onDone();
      if (mode === 'new') nav(`/audiences/${target}`);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Add ${ids.length} ${ids.length === 1 ? ENTITY_ONE[entity] : entity} to an audience`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={mode === 'new' ? !name.trim() : !aid} onClick={go}>Add</Button></>}>
      {audiences.error ? <ErrorBox error={audiences.error} onRetry={audiences.reload} /> : !audiences.data ? <Spinner /> : (
        <>
          <Seg value={mode} onChange={setMode} options={[{ value: 'existing', label: 'Existing audience' }, { value: 'new', label: 'New static list' }]} />
          {mode === 'existing' ? (
            list.length ? <Field label="Audience"><Select value={aid} onChange={(e) => setAid(e.target.value)} placeholder="Choose an audience" options={list.map((a) => ({ value: a.id, label: `${a.name} (${fmtNum(a.member_count)})${a.is_dynamic ? ' · dynamic' : ''}` }))} /></Field> : <div className="faint small">No {entity} audiences yet.</div>
          ) : (
            <Field label="List name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
          )}
          <div className="tiny faint">Manually added members stay in dynamic audiences even when they don't match the filter.</div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ profile

const CORE_EDIT: Record<Entity, string[]> = {
  companies: ['name', 'domain', 'score'],
  people: ['full_name', 'first_name', 'last_name', 'email', 'title', 'linkedin_url', 'score'],
};

export function RecordProfile() {
  const { entity: e, id } = useParams();
  const entity = isEntity(e) ? e : null;
  const r = useApi<any>(entity ? `/records/${entity}/${id}` : null);
  const fields = useRecordFields(entity);
  const { can } = useApp();
  const nav = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [audModal, setAudModal] = useState(false);
  if (!entity) return <div className="page"><h1>Page not found</h1></div>;
  if (r.error) return <div className="page"><ErrorBox error={r.error} onRetry={r.reload} /><div className="mt"><Link to={`/records/${entity}`}>← {ENTITY_LABEL[entity]}</Link></div></div>;
  if (!r.data) return <Loading />;
  const rec = r.data;
  const editable = can('editor');
  const patch = async (body: Record<string, any>) => {
    try {
      r.setData(await api.patch(`/records/${entity}/${rec.id}`, body));
      toast('Saved');
      return true;
    } catch (err: any) {
      toast(err.message, 'err');
      return false;
    }
  };
  const del = async () => {
    if (!(await confirm({ title: `Delete ${recordName(entity, rec)}?`, body: 'The record is removed from the workspace and every audience. This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api.post(`/records/${entity}/delete`, { ids: [rec.id] });
      toast('Record deleted');
      nav(`/records/${entity}`);
    } catch (err: any) {
      toast(err.message, 'err');
    }
  };
  // Data keys patch by name (so the timeline names the field); keys shadowing a core column go through `data`.
  const coreKeys: string[] = fields.data?.core ?? CORE_EDIT[entity];
  const dataPatch = (k: string, v: any) => (coreKeys.includes(k) || k === 'data' ? { data: { [k]: v } } : { [k]: v });
  const custom: any[] = fields.data?.custom ?? [];
  const dataKeys = [...new Set([...custom.map((c) => c.key), ...Object.keys(rec.data ?? {})])];
  const labelOf = (k: string) => custom.find((c) => c.key === k)?.label ?? k.replace(/_/g, ' ');
  return (
    <div className="page">
      <div className="small mb"><Link to={`/records/${entity}`}>← {ENTITY_LABEL[entity]}</Link></div>
      <PageHead
        title={<span className="row wrap"><Icon name={entity === 'companies' ? 'building' : 'user'} size={20} />{recordName(entity, rec)}{rec.score !== null && rec.score !== undefined && <Badge tone="accent">Score {fmtNum(rec.score, 1)}</Badge>}</span>}
        sub={entity === 'companies' ? [rec.domain, rec.data?.industry, rec.data?.country].filter(Boolean).join(' · ') : <>{[rec.title, rec.email].filter(Boolean).join(' · ')}{rec.company && <> · <Link to={`/records/companies/${rec.company.id}`}>{rec.company.name || rec.company.domain}</Link></>}</>}
      >
        {entity === 'companies' && rec.domain && <a className="btn" href={`https://${rec.domain}`} target="_blank" rel="noreferrer noopener"><Icon name="globe" />Website</a>}
        {rec.linkedin_url && <a className="btn" href={rec.linkedin_url} target="_blank" rel="noreferrer noopener"><Icon name="link" />LinkedIn</a>}
        {editable && <Button icon="users" onClick={() => setAudModal(true)}>Add to audience</Button>}
        {editable && <Button variant="danger" icon="trash" onClick={del}>Delete</Button>}
      </PageHead>
      <div className="grid cols-2" style={{ alignItems: 'start' }}>
        <div className="col gap-lg">
          <Card title="Fields">
            <div className="col" style={{ gap: 0 }}>
              {CORE_EDIT[entity].map((k) => <EditRow key={k} label={k.replace(/_/g, ' ')} value={rec[k]} numeric={k === 'score'} editable={editable} onSave={(v) => patch({ [k]: v })} />)}
              <EditRow label="created" value={fmtDate(rec.created_at)} editable={false} onSave={async () => false} />
              <EditRow label="updated" value={fmtDate(rec.updated_at)} editable={false} onSave={async () => false} />
            </div>
          </Card>
          <Card title="Data fields" actions={editable && <Button size="sm" icon="plus" onClick={() => setAdding(true)}>Add field</Button>}>
            {!dataKeys.length && !adding ? (
              <div className="faint small">No data fields yet. Enrichment, imports and CRM syncs write here.</div>
            ) : (
              <div className="col" style={{ gap: 0 }}>
                {dataKeys.map((k) => <EditRow key={k} label={labelOf(k)} hint={custom.some((c) => c.key === k) ? `custom · ${k}` : undefined} value={rec.data?.[k]} numeric={custom.find((c) => c.key === k)?.data_type === 'number'} editable={editable} onSave={(v) => patch(dataPatch(k, v))} />)}
              </div>
            )}
            {adding && <NewFieldRow onCancel={() => setAdding(false)} onSave={async (k, v) => { if (await patch(dataPatch(k, v))) setAdding(false); }} />}
          </Card>
          <Card title="Sources & IDs">
            <KV items={[['Sources', (rec.sources ?? []).length ? <div className="row wrap">{rec.sources.map((s: string) => <span key={s} className="chip">{s}</span>)}</div> : null], ['External IDs', Object.keys(rec.external_ids ?? {}).length ? <JsonView value={rec.external_ids} /> : null], ['Record ID', <span className="mono">{rec.id}</span>]]} />
          </Card>
        </div>
        <div className="col gap-lg">
          {entity === 'people' ? (
            <Card title="Company">
              {rec.company ? (
                <Link to={`/records/companies/${rec.company.id}`} className="row"><Icon name="building" /><span className="bold">{rec.company.name || rec.company.domain}</span>{rec.company.domain && <span className="faint small">{rec.company.domain}</span>}</Link>
              ) : (
                <div className="faint small">Not linked to a company. Importing with company_domain or a work email links it automatically.</div>
              )}
            </Card>
          ) : (
            <Card title={`People (${fmtNum(rec.people?.length ?? 0)})`} pad={false}>
              {!(rec.people ?? []).length ? <div className="faint small" style={{ padding: 16 }}>No people at this company yet.</div> : (
                <div style={{ maxHeight: 320, overflow: 'auto' }}>
                  {rec.people.map((p: any) => (
                    <Link key={p.id} to={`/records/people/${p.id}`} className="list-item click" style={{ color: 'inherit', textDecoration: 'none' }}>
                      <Icon name="user" />
                      <div className="grow"><div className="bold ellipsis">{p.full_name || p.email}</div><div className="tiny faint ellipsis">{[p.title, p.email].filter(Boolean).join(' · ')}</div></div>
                    </Link>
                  ))}
                </div>
              )}
            </Card>
          )}
          <Card title="Audiences" pad={false}>
            {!(rec.audiences ?? []).length ? <div className="faint small" style={{ padding: 16 }}>Not in any audience.</div> : rec.audiences.map((a: any) => (
              <Link key={a.id} to={`/audiences/${a.id}`} className="list-item click" style={{ color: 'inherit', textDecoration: 'none' }}><Icon name="users" /><span className="grow ellipsis">{a.name}</span></Link>
            ))}
          </Card>
          <Card title="Signals" actions={<Link to="/signals" className="small">Signals</Link>} pad={false}>
            {!(rec.signals ?? []).length ? <div className="faint small" style={{ padding: 16 }}>No signals detected for this record.</div> : rec.signals.slice(0, 20).map((s: any) => (
              <div key={s.id} className="list-item">
                <StatusBadge status={s.type} />
                <div className="grow">
                  <div className="ellipsis">{s.source_url ? <a href={s.source_url} target="_blank" rel="noreferrer noopener">{s.title}</a> : s.title}</div>
                  <div className="tiny faint">{ago(s.detected_at)} · {s.status}</div>
                </div>
              </div>
            ))}
          </Card>
          {entity === 'companies' && <AccountAgents rec={rec} />}
          {entity === 'people' && (
            <Card title="Email messages" pad={false}>
              {!(rec.messages ?? []).length ? <div className="faint small" style={{ padding: 16 }}>No campaign emails to or from {rec.email || 'this person'}.</div> : rec.messages.map((m: any) => (
                <div key={m.id} className="list-item">
                  <Icon name={m.direction === 'in' ? 'inbox' : 'send'} />
                  <div className="grow">
                    <div className="ellipsis">{m.subject || <span className="faint">(no subject)</span>}</div>
                    <div className="tiny faint">{m.direction === 'in' ? 'Received' : 'Sent'} {ago(m.sent_at ?? m.created_at)}{m.classification ? ` · ${m.classification.replace(/_/g, ' ')}` : ''}</div>
                  </div>
                  <StatusBadge status={m.status} />
                </div>
              ))}
            </Card>
          )}
          <Card title="Timeline">
            {!(rec.timeline ?? []).length ? <div className="faint small">No events yet.</div> : (
              <div className="timeline">
                {rec.timeline.map((ev: any) => (
                  <div key={ev.id} className="ev">
                    <span className={`dot ${ev.kind === 'enriched' ? 'ok' : ev.kind === 'signal' ? 'warn' : 'info'}`} style={{ marginTop: 5 }} />
                    <div>
                      <div>{ev.title}</div>
                      <div className="tiny faint">{fmtDate(ev.created_at)} · {ev.kind.replace(/_/g, ' ')}{ev.actor_type ? ` · ${ev.actor_type}` : ''}</div>
                      {ev.data && Object.keys(ev.data).length > 0 && <div className="tiny muted ellipsis" title={JSON.stringify(ev.data)}>{Object.entries(ev.data).map(([k, v]) => `${k}: ${cellText(v)}`).join(' · ')}</div>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
      {audModal && <AddToAudienceModal entity={entity} ids={[rec.id]} onClose={() => setAudModal(false)} onDone={() => { setAudModal(false); r.reload(); }} />}
    </div>
  );
}

function AccountAgents({ rec }: { rec: any }) {
  const states: any[] = rec.account_agents ?? [];
  const decisions: any[] = rec.decisions ?? [];
  return (
    <Card title="Account agents" actions={<Link to="/account-agents" className="small">Programs</Link>} pad={false}>
      {!states.length && !decisions.length ? <div className="faint small" style={{ padding: 16 }}>No account agent has reviewed this company yet.</div> : (
        <>
          {states.map((s) => (
            <div key={s.program_id} className="list-item" style={{ alignItems: 'flex-start' }}>
              <Icon name="target" />
              <div className="grow">
                <div className="row wrap"><Link to={`/account-agents/${s.program_id}`} className="bold">{s.program_name}</Link>{s.priority && <StatusBadge status={s.priority} />}<span className="tiny faint">{s.last_run_at ? `reviewed ${ago(s.last_run_at)}` : 'not run yet'}</span></div>
                {s.summary && <div className="small mt">{s.summary}</div>}
                {s.recommendation && <div className="small muted">Next: {s.recommendation}</div>}
              </div>
            </div>
          ))}
          {decisions.slice(0, 10).map((d) => (
            <div key={d.id} className="list-item" style={{ alignItems: 'flex-start' }}>
              <span className="dot info" style={{ marginTop: 6 }} />
              <div className="grow">
                <div className="row wrap"><b>{d.decision.replace(/_/g, ' ')}</b><span className="tiny faint">{ago(d.created_at)} · {d.trigger}</span></div>
                {d.rationale && <div className="small muted">{d.rationale}</div>}
                {(d.actions ?? []).length > 0 && <div className="row wrap mt">{d.actions.map((x: any, i: number) => <span key={i} className="row" style={{ gap: 4 }}><span className="chip">{String(x.type).replace(/_/g, ' ')}</span><StatusBadge status={x.status} /></span>)}</div>}
              </div>
            </div>
          ))}
        </>
      )}
    </Card>
  );
}

// Inline-editable field row: click to edit, Enter/blur to save, Escape to cancel. Objects edit as JSON.
function EditRow({ label, hint, value, editable, numeric, onSave }: { label: string; hint?: string; value: any; editable: boolean; numeric?: boolean; onSave: (v: any) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false); // guards Enter + blur double commits and blur-after-Escape
  const isObj = value !== null && typeof value === 'object';
  const start = () => {
    if (!editable) return;
    setDraft(value === null || value === undefined ? '' : isObj ? JSON.stringify(value, null, 2) : String(value));
    setErr(null);
    busy.current = false;
    setEditing(true);
  };
  const cancel = () => {
    busy.current = true;
    setEditing(false);
  };
  const commit = async () => {
    if (busy.current) return;
    let v: any = draft;
    if (isObj) {
      try {
        v = draft.trim() ? JSON.parse(draft) : null;
      } catch {
        setErr('Invalid JSON');
        return;
      }
    } else if (draft.trim() === '') v = null;
    else if (numeric || typeof value === 'number') {
      const n = Number(draft);
      if (!Number.isFinite(n)) {
        setErr('Enter a number');
        return;
      }
      v = n;
    } else if (typeof value === 'boolean') v = draft.trim().toLowerCase() === 'true';
    if (JSON.stringify(v) === JSON.stringify(value ?? null)) {
      cancel();
      return;
    }
    busy.current = true;
    setSaving(true);
    const ok = await onSave(v);
    setSaving(false);
    if (ok) setEditing(false);
    else busy.current = false;
  };
  return (
    <div className="row top" style={{ padding: '7px 0', borderBottom: '1px solid var(--border)', gap: 12 }}>
      <div className="small muted" style={{ width: 130, flex: 'none', paddingTop: editing ? 6 : 0, overflowWrap: 'anywhere' }}>
        {label}
        {hint && <div className="tiny faint">{hint}</div>}
      </div>
      <div className="grow" style={{ minWidth: 0 }}>
        {editing ? (
          <div className="col" style={{ gap: 4 }}>
            {isObj ? (
              <Textarea code rows={5} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && cancel()} />
            ) : (
              <Input sm autoFocus value={draft} disabled={saving} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') cancel(); }} onBlur={() => commit()} />
            )}
            {err && <div className="tiny" style={{ color: 'var(--err)' }}>{err}</div>}
            {isObj && <div className="row"><Button size="sm" variant="primary" loading={saving} onClick={commit}>Save</Button><Button size="sm" onClick={cancel}>Cancel</Button></div>}
          </div>
        ) : (
          <div onClick={start} style={{ cursor: editable ? 'text' : undefined, minHeight: 20, overflowWrap: 'anywhere' }} title={editable ? 'Click to edit' : undefined}>
            {isObj ? <ObjectValue value={value} /> : <ValueText value={value} max={400} />}
          </div>
        )}
      </div>
    </div>
  );
}

function ObjectValue({ value }: { value: any }) {
  const [open, setOpen] = useState(false);
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <button type="button" className="btn sm ghost" onClick={() => setOpen(!open)}>{Array.isArray(value) ? `${value.length} items` : `${Object.keys(value).length} fields`} <Icon name={open ? 'chevDown' : 'chevRight'} size={12} /></button>
      {open && <JsonView value={value} max={4000} />}
    </div>
  );
}

function NewFieldRow({ onCancel, onSave }: { onCancel: () => void; onSave: (key: string, value: any) => void }) {
  const [k, setK] = useState('');
  const [v, setV] = useState('');
  const valid = /^[A-Za-z_][A-Za-z0-9_]*$/.test(k);
  return (
    <div className="row wrap mt">
      <div style={{ width: 150 }}><Input sm className="code" autoFocus placeholder="field_key" value={k} onChange={(e) => setK(e.target.value)} /></div>
      <div className="grow" style={{ minWidth: 140 }}><Input sm placeholder="value" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && valid && onSave(k, v)} /></div>
      <Button size="sm" variant="primary" disabled={!valid} onClick={() => onSave(k, v)}>Save</Button>
      <Button size="sm" onClick={onCancel}>Cancel</Button>
    </div>
  );
}
