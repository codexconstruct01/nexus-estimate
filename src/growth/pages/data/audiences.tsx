// Audiences: list, create/edit (filter builder, "describe it" AI filter, live preview), and the audience page with
// members, analytics, refresh, manual membership, CSV/table/warehouse/ads exports and bulk enrichment.
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useApi, useEvents, fmtNum, fmtDate, ago, download } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import {
  Button, Input, Select, Textarea, Field, Switch, Seg, Tabs, Badge, Modal, Menu, useConfirm, useToast, useAction, Card, Stat, Empty, ErrorBox, Loading,
  FilterBuilder, TemplateInput, Pager, ChartCard, HBars, BarChart, Callout, Spinner, CMP_LABELS, type FG,
} from '../../ui.tsx';
import { type Entity, useRecordFields, useDebounced, usePost, collectIds, recordName, EntityBadge, PageHead, AVAIL_LABEL, guessInputs, fillDays, dayStr, shortDay, useCapabilityConnections, plural } from './shared.tsx';
import { RecordTable } from './recordtable.tsx';

const EMPTY: FG = { op: 'and', rules: [] };

export function describeFilter(g: any): string {
  if (!g?.rules?.length) return 'All records';
  return g.rules
    .map((r: any) => (r.rules ? `(${describeFilter(r)})` : `${r.field} ${CMP_LABELS[r.cmp] ?? r.cmp}${['empty', 'not_empty', 'is_true', 'is_false'].includes(r.cmp) ? '' : ` ${Array.isArray(r.value) ? r.value.join(r.cmp === 'between' ? '–' : ', ') : `“${r.value ?? ''}”`}`}`))
    .join(g.op === 'or' ? ' or ' : ' and ');
}

// ------------------------------------------------------------------------------------------------ list

export function AudiencesPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const list = useApi<any[]>('/audiences');
  const [q, setQ] = useState('');
  const [entity, setEntity] = useState<'all' | Entity>('all');
  const confirm = useConfirm();
  const { run } = useAction();
  const creating = params.get('new') === '1';
  const closeNew = () => {
    const p = new URLSearchParams(params);
    p.delete('new');
    setParams(p, { replace: true });
  };
  const items = (list.data ?? []).filter((a) => (entity === 'all' || a.entity === entity) && (!q || a.name.toLowerCase().includes(q.toLowerCase())));
  const refresh = async (a: any) => {
    const r = await run(() => api.post(`/audiences/${a.id}/refresh`));
    if (r) list.reload();
  };
  const remove = async (a: any) => {
    if (!(await confirm({ title: `Delete “${a.name}”?`, body: 'The audience and its membership are deleted. Records stay in your workspace. Workflows, campaigns or syncs that use this audience stop receiving members.', confirmLabel: 'Delete audience', danger: true }))) return;
    if (await run(() => api.del(`/audiences/${a.id}`), 'Audience deleted')) list.reload();
  };
  return (
    <div className="page">
      <PageHead title="Audiences" sub="Dynamic segments that update as your company and people records change, and static lists you curate by hand.">
        {can('editor') && <Button variant="primary" icon="plus" onClick={() => setParams({ new: '1' })}>New audience</Button>}
      </PageHead>
      <div className="row wrap mb">
        <div style={{ width: 260, maxWidth: '100%' }}><Input sm placeholder="Search audiences" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search audiences" /></div>
        <Seg value={entity} onChange={setEntity} options={[{ value: 'all', label: 'All' }, { value: 'companies', label: 'Companies' }, { value: 'people', label: 'People' }]} />
      </div>
      {list.error ? (
        <ErrorBox error={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Loading />
      ) : !list.data.length ? (
        <Card>
          <Empty icon="users" title="No audiences yet" action={can('editor') ? <Button variant="primary" onClick={() => setParams({ new: '1' })}>Create an audience</Button> : undefined}>
            Describe who you want in plain language or build AND/OR filters over your records. Use audiences to trigger workflows, enroll campaigns, sync to ads and CRMs, or bulk-enrich.
          </Empty>
        </Card>
      ) : (
        <Card pad={false}>
          <div className="table-wrap">
            <table className="list">
              <thead>
                <tr><th>Name</th><th>Records</th><th>Type</th><th className="right">Members</th><th>Refreshed</th><th>Updated</th><th /></tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id} className="click" onClick={() => nav(`/audiences/${a.id}`)}>
                    <td style={{ maxWidth: 320 }}>
                      <div className="bold ellipsis">{a.name}</div>
                      <div className="tiny faint ellipsis">{a.description || describeFilter(a.filter)}</div>
                    </td>
                    <td><EntityBadge entity={a.entity} /></td>
                    <td>{a.is_dynamic ? <Badge tone="ok">Dynamic</Badge> : <Badge>Static</Badge>}</td>
                    <td className="right bold">{fmtNum(a.member_count)}</td>
                    <td className="faint nowrap">{ago(a.refreshed_at)}</td>
                    <td className="faint nowrap">{ago(a.updated_at)}</td>
                    <td onClick={(e) => e.stopPropagation()} className="right">
                      {can('editor') && (
                        <Menu align="right" trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label="Audience actions" />} items={[{ label: 'Refresh membership', icon: 'refresh', onClick: () => refresh(a) }, { label: 'Export CSV', icon: 'download', onClick: () => download(api.url(`/audiences/${a.id}/export`)) }, 'sep', { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(a) }]} />
                      )}
                    </td>
                  </tr>
                ))}
                {!items.length && <tr><td colSpan={7} className="faint small">No audiences match.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {creating && can('editor') && <AudienceEditor onClose={closeNew} onSaved={(a) => nav(`/audiences/${a.id}`)} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ editor

export function AudienceEditor({ audience, initial, onClose, onSaved }: { audience?: any; initial?: { entity?: Entity; filter?: FG; name?: string }; onClose: () => void; onSaved: (a: any) => void }) {
  const [name, setName] = useState<string>(audience?.name ?? initial?.name ?? '');
  const [description, setDescription] = useState<string>(audience?.description ?? '');
  const [entity, setEntity] = useState<Entity>(audience?.entity ?? initial?.entity ?? 'companies');
  const [dynamic, setDynamic] = useState<boolean>(audience ? !!audience.is_dynamic : true);
  const [filter, setFilter] = useState<FG>(audience?.filter ?? initial?.filter ?? EMPTY);
  const [seed, setSeed] = useState(true);
  const [describe, setDescribe] = useState('');
  const [ai, setAi] = useState<{ loading?: boolean; error?: any; explanation?: string; invalid?: boolean }>({});
  const [preview, setPreview] = useState<{ data: any; error: any; loading: boolean }>({ data: null, error: null, loading: true });
  const [saving, setSaving] = useState(false);
  const fields = useRecordFields(entity);
  const toast = useToast();
  const pk = useDebounced(JSON.stringify({ entity, filter }), 450);
  useEffect(() => {
    let alive = true;
    setPreview((p) => ({ ...p, loading: true }));
    api
      .post('/audiences/preview', JSON.parse(pk))
      .then((r) => alive && setPreview({ data: r, error: null, loading: false }))
      .catch((e) => alive && setPreview({ data: null, error: e, loading: false }));
    return () => {
      alive = false;
    };
  }, [pk]);
  const generate = async () => {
    setAi({ loading: true });
    try {
      const r = await api.post('/audiences/ai-filter', { entity, description: describe });
      if (r.filter) setFilter(r.filter);
      setAi({ explanation: r.explanation, invalid: !r.filter });
      if (!name.trim()) setName(describe.slice(0, 80));
    } catch (e: any) {
      setAi({ error: e });
    }
  };
  const save = async () => {
    setSaving(true);
    try {
      const body = { name: name.trim(), description, entity, filter, is_dynamic: dynamic };
      const a = audience ? await api.put(`/audiences/${audience.id}`, body) : await api.post('/audiences', body);
      if (!audience && !dynamic && seed) {
        const ids = await collectIds(entity, { filter });
        if (ids.length) await api.post(`/audiences/${a.id}/members`, { add: ids });
      }
      toast(audience ? 'Audience saved' : 'Audience created');
      onSaved(a);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setSaving(false);
    }
  };
  const total = preview.data?.total;
  return (
    <Modal
      title={audience ? `Edit ${audience.name}` : 'New audience'}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} disabled={!name.trim()} onClick={save}>{audience ? 'Save' : 'Create audience'}</Button>
        </>
      }
    >
      <div className="grid cols-2">
        <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mid-market SaaS in the US" maxLength={120} /></Field>
        <Field label="Records" hint={audience ? 'An audience cannot switch between companies and people.' : undefined}>
          {audience ? <div><EntityBadge entity={entity} /></div> : <Seg value={entity} onChange={(v) => { setEntity(v); setFilter(EMPTY); }} options={[{ value: 'companies', label: 'Companies' }, { value: 'people', label: 'People' }]} />}
        </Field>
      </div>
      <Field label="Description (optional)"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} /></Field>
      <Switch on={dynamic} onChange={setDynamic} label={dynamic ? 'Dynamic — membership updates automatically as records change' : 'Static list — members only change when added or removed by hand'} />

      <Card title={<span className="row"><span>Describe it</span><Badge tone="accent">AI</Badge></span>}>
        <div className="col">
          <Textarea rows={2} value={describe} onChange={(e) => setDescribe(e.target.value)} placeholder={entity === 'companies' ? 'e.g. Software companies in the US or Canada with 50–500 employees' : 'e.g. VPs and directors of sales at companies with more than 200 employees'} />
          <div className="row wrap">
            <Button icon="sparkle" loading={ai.loading} disabled={describe.trim().length < 3} onClick={generate}>Generate filter</Button>
            <span className="tiny faint">Uses your connected AI model and replaces the filter below.</span>
          </div>
          {ai.error && (
            <div className="col">
              <ErrorBox error={ai.error} />
              {ai.error.status === 424 && <div className="small"><Link to="/integrations?category=ai">Connect an AI model</Link> to describe audiences in plain language.</div>}
            </div>
          )}
          {ai.explanation && <Callout tone={ai.invalid ? 'warn' : 'info'}>{ai.explanation}</Callout>}
        </div>
      </Card>

      <Field label={dynamic ? 'Filter' : 'Filter (used to seed the list)'}>
        {fields.error ? <ErrorBox error={fields.error} onRetry={fields.reload} /> : !fields.data ? <Spinner /> : <FilterBuilder value={filter} onChange={setFilter} fields={fields.options} />}
      </Field>
      {!audience && !dynamic && <Switch on={seed} onChange={setSeed} label={`Add the ${total === undefined ? '' : fmtNum(total) + ' '}records matching the filter now`} />}

      <Card title={<span className="row">Preview {preview.loading && <Spinner />}</span>} actions={total !== undefined && <span className="small"><b>{fmtNum(total)}</b> matching {entity === 'companies' ? 'companies' : 'people'}</span>} pad={false}>
        {preview.error ? (
          <div style={{ padding: 12 }}><ErrorBox error={preview.error} /></div>
        ) : !preview.data ? (
          <div style={{ padding: 12 }}><Spinner /></div>
        ) : !preview.data.sample.length ? (
          <div className="faint small" style={{ padding: 12 }}>No records match this filter yet.</div>
        ) : (
          preview.data.sample.slice(0, 8).map((r: any) => (
            <div key={r.id} className="list-item">
              <div className="grow">
                <div className="ellipsis bold">{recordName(entity, r)}</div>
                <div className="tiny faint ellipsis">{entity === 'companies' ? [r.domain, r.data?.industry, r.data?.country].filter(Boolean).join(' · ') : [r.title, r.company?.name, r.email].filter(Boolean).join(' · ')}</div>
              </div>
            </div>
          ))
        )}
      </Card>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ detail

export function AudienceDetail() {
  const { id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const a = useApi<any>(`/audiences/${id}`);
  const [tab, setTab] = useState('members');
  const [modal, setModal] = useState<null | 'edit' | 'enrich' | 'ads' | 'warehouse' | 'table'>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const { run, busy } = useAction();
  useEvents([`audience:${id}`], () => a.reload());
  if (a.error) return <div className="page"><ErrorBox error={a.error} onRetry={a.reload} /><div className="mt"><Link to="/audiences">← All audiences</Link></div></div>;
  if (!a.data) return <Loading />;
  const aud = a.data;
  const entity = aud.entity as Entity;
  const refresh = async () => {
    const r = await run(() => api.post(`/audiences/${aud.id}/refresh`));
    if (r) {
      a.reload();
      toast(`Refreshed: ${fmtNum(r.members)} members${aud.is_dynamic ? ` (+${fmtNum(r.added)} added, −${fmtNum(r.removed)} removed)` : ''}`);
    }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete “${aud.name}”?`, body: 'Records stay in your workspace; only the audience and its membership are deleted.', confirmLabel: 'Delete audience', danger: true }))) return;
    if (await run(() => api.del(`/audiences/${aud.id}`), 'Audience deleted')) nav('/audiences');
  };
  return (
    <div className="page">
      <div className="small mb"><Link to="/audiences">← Audiences</Link></div>
      <PageHead
        title={<span className="row wrap">{aud.name} <EntityBadge entity={entity} /> {aud.is_dynamic ? <Badge tone="ok">Dynamic</Badge> : <Badge>Static</Badge>}</span>}
        sub={<>{aud.description ? `${aud.description} · ` : ''}{fmtNum(aud.member_count)} member{aud.member_count === 1 ? '' : 's'} · refreshed {ago(aud.refreshed_at)}</>}
      >
        {can('editor') && <Button icon="refresh" loading={busy} onClick={refresh}>Refresh</Button>}
        <Button icon="download" onClick={() => download(api.url(`/audiences/${aud.id}/export`))}>Export CSV</Button>
        {can('editor') && (
          <>
            <Button icon="sparkle" variant="primary" onClick={() => setModal('enrich')} disabled={!aud.member_count}>Enrich</Button>
            <Menu
              align="right"
              trigger={(open) => <Button iconOnly icon="more" onClick={open} aria-label="More actions" />}
              items={[
                { label: 'Edit audience', icon: 'edit', onClick: () => setModal('edit') },
                { label: 'Copy to a new table', icon: 'table', onClick: () => setModal('table') },
                { label: 'Sync to ad platform', icon: 'target', onClick: () => setModal('ads') },
                { label: 'Export to warehouse', icon: 'layers', onClick: () => setModal('warehouse') },
                'sep',
                { label: 'Delete audience', icon: 'trash', danger: true, onClick: remove },
              ]}
            />
          </>
        )}
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'members', label: `Members (${fmtNum(aud.member_count)})` }, { id: 'analytics', label: 'Analytics' }, { id: 'definition', label: 'Definition' }]} />
      {tab === 'members' && <Members aud={aud} onChanged={a.reload} />}
      {tab === 'analytics' && <Analytics aud={aud} />}
      {tab === 'definition' && (
        <Card title="Definition" actions={can('editor') && <Button size="sm" icon="edit" onClick={() => setModal('edit')}>Edit filter</Button>}>
          <div className="col">
            <div>{aud.is_dynamic ? 'Members are every record matching:' : 'Static list. Its filter is not applied automatically; members are added and removed by hand, by imports and by CRM syncs.'}</div>
            <div className="callout"><span className="mono">{describeFilter(aud.filter)}</span></div>
            <div className="small faint">Created {fmtDate(aud.created_at)} · updated {fmtDate(aud.updated_at)}</div>
          </div>
        </Card>
      )}
      {modal === 'edit' && <AudienceEditor audience={aud} onClose={() => setModal(null)} onSaved={() => { setModal(null); a.reload(); }} />}
      {modal === 'enrich' && <EnrichModal aud={aud} onClose={() => setModal(null)} />}
      {modal === 'ads' && <AdsSyncModal aud={aud} onClose={() => setModal(null)} />}
      {modal === 'warehouse' && <WarehouseModal aud={aud} onClose={() => setModal(null)} />}
      {modal === 'table' && <CopyToTableModal aud={aud} onClose={() => setModal(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ members

function Members({ aud, onChanged }: { aud: any; onChanged: () => void }) {
  const { can } = useApp();
  const entity = aud.entity as Entity;
  const [search, setSearch] = useState('');
  const dq = useDebounced(search);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<{ field?: string; dir: 'asc' | 'desc' }>({ dir: 'desc' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const confirm = useConfirm();
  const { run } = useAction();
  useEffect(() => setOffset(0), [dq]);
  const q = usePost<any>(`/records/${entity}/query`, { audience_id: aud.id, search: dq || undefined, limit: 50, offset, sort: sort.field, dir: sort.dir }, [aud.member_count, aud.refreshed_at]);
  const onSort = (f: string) => setSort((s) => ({ field: f, dir: s.field === f && s.dir === 'desc' ? 'asc' : 'desc' }));
  const removeSel = async () => {
    const ids = [...selected];
    if (!(await confirm({ title: `Remove ${ids.length} member${ids.length === 1 ? '' : 's'}?`, body: aud.is_dynamic ? 'This is a dynamic audience: records that still match its filter are added back when membership refreshes (immediately after this change). Edit the filter to exclude them permanently.' : 'The records stay in your workspace.', confirmLabel: 'Remove' }))) return;
    const r = await run(() => api.post(`/audiences/${aud.id}/members`, { remove: ids }), 'Members updated');
    if (r) {
      setSelected(new Set());
      onChanged();
    }
  };
  return (
    <Card pad={false}>
      <div className="row wrap between" style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
        <div style={{ width: 280, maxWidth: '100%' }}><Input sm placeholder={entity === 'companies' ? 'Search name or domain' : 'Search name, email or title'} value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search members" /></div>
        <div className="row wrap">
          {selected.size > 0 && can('editor') && <Button size="sm" variant="danger" icon="x" onClick={removeSel}>Remove {selected.size}</Button>}
          {can('editor') && <Button size="sm" icon="plus" onClick={() => setAdding(true)}>Add members</Button>}
        </div>
      </div>
      {q.error ? (
        <div style={{ padding: 12 }}><ErrorBox error={q.error} onRetry={q.reload} /></div>
      ) : !q.data ? (
        <Loading />
      ) : !q.data.items.length ? (
        <Empty icon="users" title={dq ? 'No members match' : 'No members yet'}>
          {dq ? 'Try a different search.' : aud.is_dynamic ? 'No records match the filter yet. Import records, find leads, or edit the filter.' : 'Add records by hand, import a CSV into this list, or point a CRM sync at it.'}
        </Empty>
      ) : (
        <>
          <RecordTable entity={entity} items={q.data.items} sort={sort.field} dir={sort.dir} onSort={onSort} selected={can('editor') ? selected : undefined} onSelect={can('editor') ? setSelected : undefined} />
          <Pager total={q.data.total} limit={50} offset={offset} onChange={setOffset} />
        </>
      )}
      {adding && <AddMembersModal aud={aud} onClose={() => setAdding(false)} onDone={() => { setAdding(false); onChanged(); }} />}
    </Card>
  );
}

function AddMembersModal({ aud, onClose, onDone }: { aud: any; onClose: () => void; onDone: () => void }) {
  const entity = aud.entity as Entity;
  const [search, setSearch] = useState('');
  const dq = useDebounced(search);
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { run, busy } = useAction();
  useEffect(() => setOffset(0), [dq]);
  const q = usePost<any>(`/records/${entity}/query`, { search: dq || undefined, limit: 25, offset });
  const add = async () => {
    const r = await run(() => api.post(`/audiences/${aud.id}/members`, { add: [...picked] }));
    if (r) onDone();
  };
  return (
    <Modal title={`Add ${entity === 'companies' ? 'companies' : 'people'} to ${aud.name}`} size="lg" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!picked.size} onClick={add}>Add {picked.size || ''}</Button></>}>
      <Input autoFocus placeholder="Search records" value={search} onChange={(e) => setSearch(e.target.value)} />
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : !q.data ? <Spinner /> : !q.data.items.length ? (
        <div className="faint small">No records found. <Link to={`/records/${entity}`}>Import records</Link> first.</div>
      ) : (
        <div className="card">
          {q.data.items.map((r: any) => (
            <label key={r.id} className="list-item click" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={picked.has(r.id)} onChange={() => setPicked((p) => { const n = new Set(p); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n; })} />
              <div className="grow">
                <div className="ellipsis bold">{recordName(entity, r)}</div>
                <div className="tiny faint ellipsis">{entity === 'companies' ? [r.domain, r.data?.industry].filter(Boolean).join(' · ') : [r.title, r.company?.name, r.email].filter(Boolean).join(' · ')}</div>
              </div>
            </label>
          ))}
          <Pager total={q.data.total} limit={25} offset={offset} onChange={setOffset} />
        </div>
      )}
      <div className="tiny faint">Records already in the audience are kept as they are. Manually added members stay in dynamic audiences even if they stop matching the filter.</div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ analytics

function Analytics({ aud }: { aud: any }) {
  const an = aud.analytics ?? {};
  const entity = aud.entity as Entity;
  const coverage = Object.entries(an.coverage ?? {}).map(([k, v]) => ({ label: k.replace(/_/g, ' '), value: Number(v) || 0 }));
  const dims: [string, string][] = entity === 'companies' ? [['by_industry', 'Industry'], ['by_country', 'Country'], ['by_size', 'Employee count']] : [['by_title', 'Title'], ['by_seniority', 'Seniority'], ['by_company', 'Company']];
  const growthRows: any[] = an.growth ?? [];
  const first = growthRows[0]?.day;
  const today = dayStr(new Date());
  const spanDays = first ? (Date.parse(today) - Date.parse(first)) / 86400_000 : 0;
  const growth = first && spanDays <= 120 ? fillDays(growthRows, first, today, ['n']) : growthRows.map((g) => ({ x: g.day, n: g.n }));
  let acc = 0;
  const growthTable = growthRows.map((g) => [g.day, fmtNum(g.n), fmtNum((acc += g.n))]);
  if (!an.total) return <Card><Empty icon="chart" title="No members to analyze">Analytics appear once the audience has members.</Empty></Card>;
  return (
    <div className="col gap-lg">
      <div className="grid cols-4">
        <Stat label="Members" value={fmtNum(an.total)} />
        <Stat label="Average score" value={an.score?.avg ?? '—'} sub={`${fmtNum(an.score?.scored)} scored`} />
        {coverage.slice(0, 2).map((c) => <Stat key={c.label} label={`With ${c.label}`} value={`${c.value}%`} />)}
      </div>
      <div className="grid cols-2">
        <ChartCard title="Field coverage" table={{ columns: ['Field', '% of members'], rows: coverage.map((c) => [c.label, `${c.value}%`]) }}>
          <HBars items={coverage} max={100} format={(v) => `${v}%`} />
        </ChartCard>
        <ChartCard title="Members by date added" table={{ columns: ['Day', 'Added', 'Cumulative'], rows: growthTable }}>
          <BarChart data={growth} series={[{ key: 'n', label: 'Added' }]} xFormat={shortDay} />
          <div className="tiny faint mt">Current members by the day they joined; removed members are not shown.</div>
        </ChartCard>
        {dims.map(([k, label]) => {
          const rows: any[] = an[k] ?? [];
          return (
            <ChartCard key={k} title={`By ${label.toLowerCase()}`} table={{ columns: [label, 'Members'], rows: rows.map((r) => [r.key, fmtNum(r.n)]) }}>
              <HBars items={rows.map((r) => ({ label: r.key, value: r.n, sub: `${Math.round((r.n / an.total) * 100)}%` }))} />
            </ChartCard>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ copy to table

function CopyToTableModal({ aud, onClose }: { aud: any; onClose: () => void }) {
  const [name, setName] = useState(aud.name);
  const nav = useNavigate();
  const { run, busy } = useAction();
  const go = async () => {
    const r = await run(() => api.post(`/audiences/${aud.id}/to-table`, { table_name: name }), 'Copied to a new table');
    if (r?.table_id) nav(`/tables/${r.table_id}`);
  };
  return (
    <Modal title="Copy members to a new table" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={go}>Create table</Button></>}>
      <Field label="Table name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
      <div className="small muted">Copies all {fmtNum(aud.member_count)} members into a new table, where you can add enrichment, AI and formula columns. The table is a snapshot; it does not follow future audience changes.</div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ ads & warehouse

function AdsSyncModal({ aud, onClose }: { aud: any; onClose: () => void }) {
  const c = useCapabilityConnections('ads');
  const [cred, setCred] = useState('');
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [name, setName] = useState(aud.name);
  const [adId, setAdId] = useState('');
  const [result, setResult] = useState<any>(null);
  const { run, busy } = useAction();
  const go = async () => {
    const r = await run(() => api.post('/integrations/ads/sync', { audience_id: aud.id, credential_id: cred, ad_audience_id: mode === 'existing' ? adId.trim() : null, ad_audience_name: name }));
    if (r) setResult(r);
  };
  return (
    <Modal title="Sync to an ad platform" onClose={onClose} footer={result ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!cred || (mode === 'existing' ? !adId.trim() : !name.trim())} onClick={go}>Sync {plural(aud.member_count, 'member')}</Button></>}>
      {c.error ? <ErrorBox error={c.error} /> : c.loading ? <Spinner /> : !c.list.length ? (
        <Empty icon="target" title="No ad platform connected" action={<Link to="/integrations?category=ads" className="btn">Connect LinkedIn, Meta or Google Ads</Link>}>Matched audiences are uploaded as hashed emails and phone numbers.</Empty>
      ) : result ? (
        <div className="col">
          <Callout tone="ok">Sent {fmtNum(result.sent)} members to ad audience <span className="mono">{result.ad_audience_id}</span>; the platform accepted {fmtNum(result.accepted)}.</Callout>
          {result.skipped_no_identifier > 0 && <div className="small muted">{fmtNum(result.skipped_no_identifier)} members were skipped because they have no email or phone.</div>}
          {(result.warnings ?? []).map((w: string) => <Callout key={w} tone="warn">{w}</Callout>)}
        </div>
      ) : (
        <>
          {aud.entity === 'companies' && <Callout tone="warn">Ad platforms match people by hashed email or phone. Company records carry neither, so every member of this audience would be skipped — use a people audience instead.</Callout>}
          <Field label="Ad account connection">
            <Select value={cred} onChange={(e) => setCred(e.target.value)} placeholder="Choose a connection" options={c.list.map((x) => ({ value: x.id, label: `${c.providers.get(x.provider)?.name ?? x.provider} · ${x.label}${x.status === 'invalid' ? ' (invalid)' : ''}` }))} />
          </Field>
          <Seg value={mode} onChange={setMode} options={[{ value: 'new', label: 'Create a new ad audience' }, { value: 'existing', label: 'Add to an existing one' }]} />
          {mode === 'new' ? <Field label="Ad audience name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field> : <Field label="Ad audience ID" hint="The audience/segment ID from the ad platform."><Input value={adId} onChange={(e) => setAdId(e.target.value)} /></Field>}
          <div className="tiny faint">Emails and phone numbers are normalized and SHA-256 hashed before upload. Platforms need a minimum number of matches before they serve an audience.</div>
        </>
      )}
    </Modal>
  );
}

function WarehouseModal({ aud, onClose }: { aud: any; onClose: () => void }) {
  const c = useCapabilityConnections('warehouse');
  const [cred, setCred] = useState('');
  const [table, setTable] = useState(`loam_${aud.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`.slice(0, 60));
  const [result, setResult] = useState<any>(null);
  const { run, busy } = useAction();
  const go = async () => {
    const r = await run(() => api.post('/integrations/warehouse/export', { credential_id: cred, destination_table: table.trim(), source: { type: 'audience', id: aud.id } }));
    if (r) setResult(r);
  };
  return (
    <Modal title="Export to a warehouse" onClose={onClose} footer={result ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!cred || !/^[A-Za-z0-9_.$`"-]+$/.test(table.trim())} onClick={go}>Export</Button></>}>
      {c.error ? <ErrorBox error={c.error} /> : c.loading ? <Spinner /> : !c.list.length ? (
        <Empty icon="layers" title="No warehouse connected" action={<Link to="/integrations?category=warehouse" className="btn">Connect Snowflake, BigQuery or Databricks</Link>} />
      ) : result ? (
        <Callout tone="ok">Inserted {fmtNum(result.inserted)} rows into <span className="mono">{table}</span>.</Callout>
      ) : (
        <>
          <Field label="Warehouse connection"><Select value={cred} onChange={(e) => setCred(e.target.value)} placeholder="Choose a connection" options={c.list.map((x) => ({ value: x.id, label: `${c.providers.get(x.provider)?.name ?? x.provider} · ${x.label}` }))} /></Field>
          <Field label="Destination table" hint="Letters, digits, _ . $ - only. Qualify with schema/dataset if needed (e.g. analytics.loam_accounts).">
            <Input className="code" value={table} onChange={(e) => setTable(e.target.value)} />
          </Field>
          <div className="tiny faint">Exports up to every member's core fields and data fields as columns (nested values as JSON text).</div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ bulk enrichment

type Kind = 'enrichment' | 'waterfall' | 'ai' | 'agent';
const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function EnrichModal({ aud, onClose }: { aud: any; onClose: () => void }) {
  const entity = aud.entity as Entity;
  const providers = useApi<any>('/providers');
  const conns = useApi<any[]>('/connections');
  const fields = useRecordFields(entity);
  const suggestions = fields.keys;
  const [kind, setKind] = useState<Kind>('enrichment');
  const [targetField, setTargetField] = useState('');
  const [valuePath, setValuePath] = useState('');
  // enrichment
  const [provider, setProvider] = useState('');
  const [operation, setOperation] = useState('');
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [credId, setCredId] = useState('');
  // waterfall
  const targets = useApi<any[]>(kind === 'waterfall' ? '/waterfalls/targets' : null);
  const [wfTarget, setWfTarget] = useState('');
  const [wf, setWf] = useState<any>(null);
  const [wfErr, setWfErr] = useState<any>(null);
  // ai
  const [aiProvider, setAiProvider] = useState('');
  const [model, setModel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [output, setOutput] = useState<'text' | 'json'>('text');
  const [jsonKeys, setJsonKeys] = useState('');
  // agent
  const agents = useApi<any[]>(kind === 'agent' ? '/agents' : null);
  const [agentId, setAgentId] = useState('');
  const [agentInputs, setAgentInputs] = useState<Record<string, string>>({});
  const [agentPrompt, setAgentPrompt] = useState('');
  const [agentKeys, setAgentKeys] = useState('summary');
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const all: any[] = providers.data?.providers ?? [];
  const enrichProviders = all.filter((p) => p.operations.some((o: any) => ['enrich', 'verify', 'search'].includes(o.kind)) && !p.categories.includes('ai'));
  const prov = all.find((p) => p.id === provider);
  const op = prov?.operations.find((o: any) => o.id === operation);
  const provConns = (conns.data ?? []).filter((c) => c.provider === provider);
  const agent = (agents.data ?? []).find((x) => x.id === agentId);
  const agentDef = agent ? agent.published_config ?? agent.config : null;
  const aiModels: Record<string, any[]> = providers.data?.ai_models ?? {};
  const aiConnected = all.filter((p) => p.categories.includes('ai') && p.availability !== 'not_configured').map((p) => p.id);

  const pickOp = (pid: string, oid: string) => {
    setProvider(pid);
    setOperation(oid);
    setCredId('');
    const o = all.find((p) => p.id === pid)?.operations.find((x: any) => x.id === oid);
    setInputs(guessInputs(entity, o?.inputs));
    const out = o?.outputs?.[0]?.key ?? '';
    setValuePath(out);
    if (out && IDENT.test(out)) setTargetField(out);
  };
  const loadPreset = async (t: string) => {
    setWfTarget(t);
    setWf(null);
    setWfErr(null);
    if (!t) return;
    try {
      const p = await api.get(`/waterfalls/preset?target=${encodeURIComponent(t)}`);
      p.steps = p.steps.map((s: any) => {
        const o = all.find((x) => x.id === s.provider)?.operations.find((x: any) => x.id === s.operation);
        return { ...s, inputs: { ...guessInputs(entity, o?.inputs), ...s.inputs }, enabled: s.availability !== 'not_configured' };
      });
      setWf(p);
      setTargetField(t);
      setValuePath('');
    } catch (e) {
      setWfErr(e);
    }
  };
  useEffect(() => {
    if (agentDef) setAgentInputs(guessInputs(entity, agentDef.inputs ?? []));
  }, [agentId, agents.data]);

  const config = useMemo(() => {
    if (kind === 'enrichment') return op ? { provider, operation, inputs, ...(credId ? { credential_id: credId } : {}) } : null;
    if (kind === 'waterfall') return wf ? { target: wf.target, steps: wf.steps.map(({ provider_name, availability, credits, ...s }: any) => s), validation: wf.validation ?? null } : null;
    if (kind === 'ai') {
      const keys = jsonKeys.split(',').map((s) => s.trim()).filter(Boolean);
      return prompt.trim() ? { ...(aiProvider ? { provider: aiProvider } : {}), ...(model ? { model } : {}), prompt, output, ...(output === 'json' ? { fields: keys.map((k) => ({ key: k, type: 'string' })) } : {}) } : null;
    }
    if (agentId) return { agent_id: agentId, inputs: agentInputs };
    const keys = agentKeys.split(',').map((s) => s.trim()).filter(Boolean);
    return agentPrompt.trim() && keys.length ? { prompt: agentPrompt, output_fields: keys.map((k) => ({ key: k, type: 'string' })), inputs: {} } : null;
  }, [kind, op, provider, operation, inputs, credId, wf, aiProvider, model, prompt, output, jsonKeys, agentId, agentInputs, agentPrompt, agentKeys]);

  const valid = !!config && IDENT.test(targetField) && (kind !== 'waterfall' || wf?.steps.some((s: any) => s.enabled)) && (kind !== 'ai' || output === 'text' || jsonKeys.trim());
  const submit = async () => {
    const credits = kind === 'enrichment' && op ? op.credits : null;
    const ok = await confirm({
      title: `Enrich ${entity === 'companies' ? plural(aud.member_count, 'company', 'companies') : plural(aud.member_count, 'person', 'people')}?`,
      body: (
        <div className="col">
          <div>Runs in the background as one job per member and writes the result into the <b className="mono">{targetField}</b> field of each record.</div>
          <div>Each record uses 1 action{credits ? `, plus up to ${credits} data credits when a platform key is used (${fmtNum(credits * aud.member_count)} total at most)` : kind === 'waterfall' ? ', plus data credits for the winning provider when it runs on a platform key' : kind !== 'enrichment' ? ', plus AI data credits when a platform AI key is used' : ''}.</div>
        </div>
      ),
      confirmLabel: 'Start enrichment',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.post(`/audiences/${aud.id}/enrich`, { kind, config, target_field: targetField, value_path: valuePath.trim() || null });
      toast(`Queued ${plural(r.queued, 'record')} — results appear on each record as they finish`);
      onClose();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Bulk-enrich ${aud.name}`} size="lg" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon="sparkle" loading={busy} disabled={!valid} onClick={submit}>Enrich {plural(aud.member_count, 'record')}</Button></>}>
      <Seg value={kind} onChange={(v) => { setKind(v); setTargetField(''); setValuePath(''); }} options={[{ value: 'enrichment', label: 'Provider' }, { value: 'waterfall', label: 'Waterfall' }, { value: 'ai', label: 'AI prompt' }, { value: 'agent', label: 'Research agent' }]} />
      {providers.error ? <ErrorBox error={providers.error} onRetry={providers.reload} /> : !providers.data ? <Spinner /> : (
        <>
          {kind === 'enrichment' && (
            <>
              <Field label="Provider and operation">
                <Select
                  value={provider && operation ? `${provider}::${operation}` : ''}
                  placeholder="Choose an operation"
                  onChange={(e) => { const [p, o] = e.target.value.split('::'); pickOp(p ?? '', o ?? ''); }}
                  options={enrichProviders.flatMap((p) => p.operations.filter((o: any) => ['enrich', 'verify', 'search'].includes(o.kind)).map((o: any) => ({ value: `${p.id}::${o.id}`, label: `${p.name} — ${o.label} (${AVAIL_LABEL[p.availability] ?? p.availability}${o.credits ? `, ${o.credits} cr` : ''})` })))}
                />
              </Field>
              {prov && prov.availability === 'not_configured' && <Callout tone="warn">{prov.name} is not connected. <Link to={`/integrations/${prov.id}`}>Connect it</Link> or these jobs will fail.</Callout>}
              {op && (
                <>
                  <div className="small muted">{op.description}</div>
                  {provConns.length > 1 && <Field label="Connection"><Select value={credId} onChange={(e) => setCredId(e.target.value)} placeholder="Default (most recently verified)" options={provConns.map((c) => ({ value: c.id, label: `${c.label} (${c.status})` }))} /></Field>}
                  {op.inputs.map((i: any) => (
                    <Field key={i.key} label={<>{i.label}{i.required ? ' *' : ''} <span className="faint mono">{i.key}</span></>}>
                      <TemplateInput value={inputs[i.key] ?? ''} onChange={(v) => setInputs((x) => ({ ...x, [i.key]: v }))} suggestions={suggestions} placeholder={`{{${entity === 'companies' ? 'domain' : 'email'}}}`} />
                    </Field>
                  ))}
                </>
              )}
            </>
          )}
          {kind === 'waterfall' && (
            <>
              <Field label="Find">
                {targets.error ? <ErrorBox error={targets.error} /> : !targets.data ? <Spinner /> : (
                  <Select value={wfTarget} onChange={(e) => loadPreset(e.target.value)} placeholder="Choose what to find" options={targets.data.filter((t) => t.entity === entity).map((t) => ({ value: t.id, label: t.label }))} />
                )}
              </Field>
              {wfErr && <ErrorBox error={wfErr} />}
              {wf && (
                <div className="col">
                  <div className="small muted">Providers are tried in order until one returns a value{wf.validation ? ` that passes ${wf.validation.provider} validation (${wf.validation.strategy})` : ''}. Only the winning provider costs data credits.</div>
                  {!wf.steps.length && <Callout tone="warn">No provider offers this field yet.</Callout>}
                  {wf.steps.map((s: any, i: number) => {
                    const o = all.find((x) => x.id === s.provider)?.operations.find((x: any) => x.id === s.operation);
                    const setStep = (patch: any) => setWf((w: any) => ({ ...w, steps: w.steps.map((x: any, j: number) => (j === i ? { ...x, ...patch } : x)) }));
                    return (
                      <div key={`${s.provider}:${s.operation}`} className="card" style={{ padding: 10, opacity: s.enabled ? 1 : 0.6 }}>
                        <div className="row wrap between">
                          <label className="check"><input type="checkbox" checked={s.enabled} onChange={(e) => setStep({ enabled: e.target.checked })} /> <b>{i + 1}. {s.provider_name}</b> <span className="small muted">{o?.label ?? s.operation}</span></label>
                          <span className="row"><Badge tone={s.availability === 'not_configured' ? undefined : 'ok'}>{AVAIL_LABEL[s.availability] ?? s.availability}</Badge><span className="tiny faint">{s.credits} cr</span></span>
                        </div>
                        {s.enabled && (o?.inputs ?? []).map((inp: any) => (
                          <div key={inp.key} className="row mt" style={{ alignItems: 'flex-start' }}>
                            <span className="small mono" style={{ width: 110, paddingTop: 6 }}>{inp.key}</span>
                            <div className="grow"><TemplateInput value={s.inputs?.[inp.key] ?? ''} onChange={(v) => setStep({ inputs: { ...s.inputs, [inp.key]: v } })} suggestions={suggestions} /></div>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
          {kind === 'ai' && (
            <>
              {!aiConnected.length && <Callout tone="warn">No AI model is connected. <Link to="/integrations?category=ai">Connect Anthropic, OpenAI or Google</Link> first.</Callout>}
              <div className="grid cols-2">
                <Field label="Model provider"><Select value={aiProvider} onChange={(e) => { setAiProvider(e.target.value); setModel(''); }} options={[{ value: '', label: 'Workspace default' }, ...Object.keys(aiModels).map((k) => ({ value: k, label: `${k}${aiConnected.includes(k) ? '' : ' (not connected)'}` }))]} /></Field>
                <Field label="Model"><Select value={model} onChange={(e) => setModel(e.target.value)} disabled={!aiProvider} options={[{ value: '', label: 'Default model' }, ...(aiModels[aiProvider] ?? []).map((m: any) => ({ value: m.id, label: m.label }))]} /></Field>
              </div>
              <Field label="Prompt" hint="Reference record fields with {{field}}; for people, {{company.name}} and other company.* fields work too.">
                <TemplateInput multiline rows={5} value={prompt} onChange={setPrompt} suggestions={suggestions} placeholder={entity === 'companies' ? 'In one sentence, what does {{name}} ({{domain}}) sell and to whom?' : 'Write a one-line personalized opener for {{full_name}}, {{title}} at {{company.name}}.'} />
              </Field>
              <Seg value={output} onChange={setOutput} options={[{ value: 'text', label: 'Text answer' }, { value: 'json', label: 'Structured (JSON fields)' }]} />
              {output === 'json' && <Field label="Output keys" hint="Comma-separated, e.g. category, confidence. Use “Value path” to store just one key."><Input value={jsonKeys} onChange={(e) => setJsonKeys(e.target.value)} placeholder="category, reason" /></Field>}
            </>
          )}
          {kind === 'agent' && (
            <>
              <Field label="Agent">
                {agents.error ? <ErrorBox error={agents.error} /> : !agents.data ? <Spinner /> : (
                  <Select value={agentId} onChange={(e) => setAgentId(e.target.value)} options={[{ value: '', label: 'Inline research prompt' }, ...agents.data.map((x) => ({ value: x.id, label: x.name }))]} />
                )}
              </Field>
              {agentId && agentDef ? (
                <>
                  {agent?.description && <div className="small muted">{agent.description}</div>}
                  {(agentDef.inputs ?? []).map((i: any) => (
                    <Field key={i.key} label={<>{i.label}{i.required ? ' *' : ''} <span className="faint mono">{i.key}</span></>}>
                      <TemplateInput value={agentInputs[i.key] ?? ''} onChange={(v) => setAgentInputs((x) => ({ ...x, [i.key]: v }))} suggestions={suggestions} />
                    </Field>
                  ))}
                  {!(agentDef.inputs ?? []).length && <div className="small faint">This agent takes no inputs.</div>}
                </>
              ) : (
                <>
                  <Field label="Research task"><TemplateInput multiline rows={4} value={agentPrompt} onChange={setAgentPrompt} suggestions={suggestions} placeholder={entity === 'companies' ? 'Find out whether {{name}} ({{domain}}) sells to enterprises and what their pricing model is.' : 'Find recent public talks or posts by {{full_name}} ({{title}} at {{company.name}}).'} /></Field>
                  <Field label="Answer fields" hint="Comma-separated keys the agent must fill, e.g. summary, pricing_model."><Input value={agentKeys} onChange={(e) => setAgentKeys(e.target.value)} /></Field>
                </>
              )}
              <div className="tiny faint">Agents browse the web and your knowledge base; answers include confidence and sources.</div>
            </>
          )}
          <hr />
          <div className="grid cols-2">
            <Field label="Write into field" error={targetField && !IDENT.test(targetField) ? 'Letters, digits and underscores; must not start with a digit' : null} hint="Stored in each record's data; overwrites the current value when a result is found.">
              <Input className="code" value={targetField} onChange={(e) => setTargetField(e.target.value)} placeholder="e.g. work_email" list="enrich-target-fields" />
              <datalist id="enrich-target-fields">{(fields.data?.data ?? []).map((d: any) => <option key={d.key} value={d.key} />)}{(fields.data?.custom ?? []).map((d: any) => <option key={d.key} value={d.key} />)}</datalist>
            </Field>
            <Field label="Value path (optional)" hint={kind === 'enrichment' && op ? `Pick one output (${op.outputs.map((o: any) => o.key).join(', ')}) or leave blank to store the whole result.` : 'Leave blank to store the whole result.'}>
              <Input className="code" value={valuePath} onChange={(e) => setValuePath(e.target.value)} list="enrich-value-paths" placeholder={kind === 'waterfall' ? '' : 'e.g. email'} />
              <datalist id="enrich-value-paths">{(op?.outputs ?? []).map((o: any) => <option key={o.key} value={o.key} />)}</datalist>
            </Field>
          </div>
        </>
      )}
    </Modal>
  );
}
