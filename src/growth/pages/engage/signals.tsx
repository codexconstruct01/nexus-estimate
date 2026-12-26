// Signals: the event feed (filter, acknowledge/action/dismiss), monitors (status, enable, run now, create/edit)
// and web intent (allowed hosts, tracking snippet, identified-company stats).
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, useApi, useEvents, fmtNum, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Field, Textarea, Switch, Checkbox, Tabs, Menu, Card, Stat, Callout, Badge, StatusBadge, Empty, ErrorBox, Loading, JsonView, Pager, CopyButton, useAction, useConfirm } from '../../ui.tsx';
import { intervalLabel, recordLink, useCoalesced, splitValues } from './common.tsx';
import { MonitorForm, unmetRequirement } from './monitor_form.tsx';

const TABS = [
  { id: 'feed', label: 'Feed' },
  { id: 'monitors', label: 'Monitors' },
  { id: 'web-intent', label: 'Web intent' },
];

// Event types the monitors emit (custom monitors add their own event_type).
const EVENT_TYPES = ['new_job_posting', 'hiring_surge', 'funding', 'acquisition', 'leadership_change', 'expansion', 'layoffs', 'product_launch', 'partnership', 'news', 'sec_filing', 'website_change', 'tech_added', 'tech_removed', 'headcount_growth', 'headcount_decline', 'job_change', 'promotion', 'new_hire', 'website_visit', 'custom'];
const EVENT_STATUSES = ['new', 'acknowledged', 'actioned', 'dismissed'];

export function Signals() {
  const [sp, setSp] = useSearchParams();
  const tab = TABS.some((t) => t.id === sp.get('tab')) ? sp.get('tab')! : 'feed';
  const types = useApi<Record<string, any>>('/signals/types');
  const providers = useApi<any>('/providers');
  const monitors = useApi<any[]>('/signals/monitors');
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Signals</h1>
          <div className="sub">Buying signals from monitors that watch your accounts and people — hiring, news, funding, filings, website and tech changes, headcount, job changes — plus visits to your own site.</div>
        </div>
      </div>
      <Tabs tabs={TABS.map((t) => ({ ...t, label: t.id === 'monitors' && monitors.data ? `Monitors (${monitors.data.length})` : t.label }))} value={tab} onChange={(t) => setSp({ tab: t }, { replace: true })} />
      {tab === 'feed' && <Feed monitors={monitors.data ?? []} initialMonitor={sp.get('monitor') ?? ''} />}
      {tab === 'monitors' && <Monitors monitors={monitors} types={types} providers={providers} onViewSignals={(id) => setSp({ tab: 'feed', monitor: id }, { replace: true })} />}
      {tab === 'web-intent' && <WebIntent providers={providers.data?.providers ?? []} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ feed

function Feed({ monitors, initialMonitor }: { monitors: any[]; initialMonitor: string }) {
  const { can } = useApp();
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [monitorId, setMonitorId] = useState(initialMonitor);
  const [offset, setOffset] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const LIMIT = 50;
  const q = new URLSearchParams({ limit: String(LIMIT), offset: String(offset), ...(type ? { type } : {}), ...(status ? { status } : {}), ...(monitorId ? { monitor_id: monitorId } : {}) }).toString();
  const list = useApi<{ items: any[]; total: number }>(`/signals/events?${q}`);
  const refresh = useCoalesced(list.reload);
  useEvents(['signals'], refresh);
  const { run } = useAction();
  const [busyId, setBusyId] = useState<string | null>(null);
  const eventTypes = useMemo(() => [...new Set([...EVENT_TYPES, ...monitors.map((m) => m.config?.event_type).filter(Boolean)])], [monitors]);
  const setFilter = (fn: () => void) => {
    fn();
    setOffset(0);
  };
  const setEventStatus = async (e: any, s: string) => {
    setBusyId(e.id);
    const r = await run(() => api.post(`/signals/events/${e.id}/status`, { status: s }));
    setBusyId(null);
    if (r) list.setData((d) => (d ? { ...d, items: d.items.map((x) => (x.id === e.id ? { ...x, status: s } : x)) } : d));
  };
  const items = list.data?.items ?? [];
  const filtered = !!(type || status || monitorId);
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row wrap">
        <Select sm style={{ width: 190 }} value={type} onChange={(e) => setFilter(() => setType(e.target.value))} placeholder="All signal types" options={eventTypes.map((t) => ({ value: t, label: t.replace(/_/g, ' ') }))} />
        <Select sm style={{ width: 160 }} value={status} onChange={(e) => setFilter(() => setStatus(e.target.value))} placeholder="Any status" options={EVENT_STATUSES} />
        <Select sm style={{ width: 200 }} value={monitorId} onChange={(e) => setFilter(() => setMonitorId(e.target.value))} placeholder="All monitors" options={monitors.map((m) => ({ value: m.id, label: m.name }))} />
        {filtered && <Button size="sm" variant="ghost" onClick={() => setFilter(() => { setType(''); setStatus(''); setMonitorId(''); })}>Clear</Button>}
        <span className="grow" />
        <span className="small muted">{list.data ? `${fmtNum(list.data.total)} signal${list.data.total === 1 ? '' : 's'}` : ''}</span>
        <Button size="sm" variant="ghost" icon="refresh" onClick={list.reload} aria-label="Refresh" />
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Loading />
      ) : !items.length && !list.error ? (
        <div className="card">
          <Empty icon="signal" title={filtered ? 'No signals match these filters' : 'No signals yet'}>
            {!filtered && 'Create a monitor to watch your accounts. The first check records a baseline; signals appear when something changes.'}
          </Empty>
        </div>
      ) : (
        items.length > 0 && (
          <div className="card">
            {items.map((e) => {
              const link = recordLink(e.entity_type, e.entity_id);
              const open = openId === e.id;
              return (
                <div key={e.id} className="list-item" style={{ alignItems: 'flex-start', flexWrap: 'wrap', opacity: e.status === 'dismissed' ? 0.65 : 1 }}>
                  <div className="grow" style={{ minWidth: 220 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <Badge tone="accent">{String(e.type).replace(/_/g, ' ')}</Badge>
                      <StatusBadge status={e.status} />
                      <span className="tiny faint">{ago(e.detected_at)}{e.monitor_name ? ` · ${e.monitor_name}` : e.monitor_id ? '' : ' · web intent'}</span>
                    </div>
                    <div className="bold mt" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{e.title}</div>
                    <div className="row wrap small" style={{ gap: 10 }}>
                      {link && <Link to={link}>{e.entity_name ?? e.entity_domain ?? 'Open record'}</Link>}
                      {e.entity_domain && <span className="faint">{e.entity_domain}</span>}
                      {e.source_url && <a href={e.source_url} target="_blank" rel="noreferrer noopener">Source ↗</a>}
                      <button type="button" className="btn ghost sm" onClick={() => setOpenId(open ? null : e.id)}>{open ? 'Hide details' : 'Details'}</button>
                    </div>
                    {open && (
                      <div className="mt">
                        <div className="tiny faint mb">Detected {fmtDate(e.detected_at)}</div>
                        <JsonView value={e.data} />
                      </div>
                    )}
                  </div>
                  {can('editor') && (
                    <div className="row wrap">
                      {e.status !== 'acknowledged' && e.status !== 'actioned' && <Button size="sm" icon="check" disabled={busyId === e.id} onClick={() => setEventStatus(e, 'acknowledged')}>Acknowledge</Button>}
                      <Menu
                        align="right"
                        trigger={(o) => <Button size="sm" iconOnly icon="more" onClick={o} disabled={busyId === e.id} aria-label="More" />}
                        items={[
                          { label: 'Mark actioned', icon: 'bolt', disabled: e.status === 'actioned', onClick: () => setEventStatus(e, 'actioned') },
                          { label: 'Dismiss', icon: 'x', disabled: e.status === 'dismissed', onClick: () => setEventStatus(e, 'dismissed') },
                          { label: 'Mark as new', icon: 'undo', disabled: e.status === 'new', onClick: () => setEventStatus(e, 'new') },
                        ]}
                      />
                    </div>
                  )}
                </div>
              );
            })}
            <Pager total={list.data?.total ?? 0} limit={LIMIT} offset={offset} onChange={setOffset} />
          </div>
        )
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ monitors

function Monitors({ monitors, types, providers, onViewSignals }: { monitors: ReturnType<typeof useApi<any[]>>; types: ReturnType<typeof useApi<Record<string, any>>>; providers: ReturnType<typeof useApi<any>>; onViewSignals: (monitorId: string) => void }) {
  const { can } = useApp();
  const confirm = useConfirm();
  const { run } = useAction();
  const [editing, setEditing] = useState<any | 'new' | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const prov: any[] = providers.data?.providers ?? [];
  const T = types.data ?? {};
  const audiences = useApi<any[]>('/audiences');
  const tree = useApi<any>('/tree');
  const refresh = useCoalesced(monitors.reload, 3000);
  useEvents(['signals'], refresh);
  const targetLabel = (m: any) => {
    if (m.target_type === 'audience') return `Audience: ${audiences.data?.find((a) => a.id === m.target_id)?.name ?? m.target_id}`;
    if (m.target_type === 'table') {
      const t = (tree.data?.workbooks ?? []).flatMap((w: any) => w.tables).find((x: any) => x.id === m.target_id);
      return `Table: ${t?.name ?? m.target_id}`;
    }
    return m.target_type === 'people' ? 'All people' : 'All companies';
  };
  const body = (m: any, p: any = {}) => ({ name: m.name, type: m.type, target_type: m.target_type, target_id: m.target_id, config: m.config, actions: m.actions, interval_minutes: m.interval_minutes, enabled: !!m.enabled, ...p });
  const toggle = async (m: any) => {
    setBusyId(m.id);
    const r = await run(() => api.put(`/signals/monitors/${m.id}`, body(m, { enabled: !m.enabled })), m.enabled ? 'Monitor disabled' : 'Monitor enabled');
    setBusyId(null);
    if (r) monitors.reload();
  };
  const runNow = async (m: any) => {
    setBusyId(m.id);
    const r = await run(() => api.post(`/signals/monitors/${m.id}/run`), 'Check queued — results appear in the feed');
    setBusyId(null);
    if (r) setTimeout(monitors.reload, 1500);
  };
  const remove = async (m: any) => {
    if (!(await confirm({ title: `Delete ${m.name}?`, body: 'Its past signals stay in the feed. Snapshots are discarded, so a new monitor starts from a fresh baseline.', confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => api.del(`/signals/monitors/${m.id}`), 'Monitor deleted')) monitors.reload();
  };
  const rows = monitors.data ?? [];
  const err = monitors.error ?? types.error ?? providers.error;
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row wrap between">
        <span className="small muted">Each check of one account costs 1 action credit. Provider-backed types also use that provider's credits.</span>
        {can('editor') && <Button variant="primary" icon="plus" disabled={!types.data} onClick={() => setEditing('new')}>New monitor</Button>}
      </div>
      <ErrorBox error={err} onRetry={() => { monitors.reload(); types.reload(); providers.reload(); }} />
      {(monitors.loading && !monitors.data) || (types.loading && !types.data) ? (
        <Loading />
      ) : !rows.length && !monitors.error ? (
        <div className="card">
          <Empty icon="signal" title="No monitors yet" action={can('editor') && types.data ? <Button variant="primary" onClick={() => setEditing('new')}>Create a monitor</Button> : undefined}>
            Watch an audience, all your records or a table for {Object.values(T).slice(0, 6).map((t: any) => t.label.toLowerCase()).join(', ')} and more.
          </Empty>
        </div>
      ) : (
        rows.length > 0 && (
          <div className="card table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th>Monitor</th>
                  <th className="hide-sm">Watching</th>
                  <th>Last run</th>
                  <th className="right">Signals</th>
                  <th>Enabled</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const unmet = unmetRequirement(T, prov, m.type, m.config);
                  return (
                    <tr key={m.id}>
                      <td>
                        <div className="bold">{m.name}</div>
                        <div className="tiny faint">{T[m.type]?.label ?? m.type} · {intervalLabel(m.interval_minutes)}</div>
                        {unmet && <div className="tiny" style={{ color: 'var(--warn)' }}>Requires {unmet}</div>}
                      </td>
                      <td className="hide-sm small muted">{targetLabel(m)}</td>
                      <td>
                        {m.last_run_at ? (
                          <>
                            <div className="row" style={{ gap: 6 }}>
                              <StatusBadge status={m.last_status} />
                              <span className="tiny faint nowrap">{ago(m.last_run_at)}</span>
                            </div>
                            {m.last_error && <div className="tiny" style={{ color: 'var(--err)', maxWidth: 280, overflowWrap: 'anywhere' }}>{m.last_error}</div>}
                          </>
                        ) : (
                          <span className="small faint">Never</span>
                        )}
                      </td>
                      <td className="right">
                        <div>{fmtNum(m.event_count)}</div>
                        {m.last_event_at && <div className="tiny faint nowrap">{ago(m.last_event_at)}</div>}
                      </td>
                      <td><Switch on={!!m.enabled} disabled={!can('editor') || busyId === m.id} onChange={() => toggle(m)} /></td>
                      <td className="right">
                        {can('editor') && (
                          <div className="row" style={{ justifyContent: 'flex-end' }}>
                            <Button size="sm" icon="play" disabled={!m.enabled || busyId === m.id} title={m.enabled ? undefined : 'Enable the monitor to run it'} onClick={() => runNow(m)}>Run now</Button>
                            <Menu align="right" trigger={(o) => <Button size="sm" iconOnly icon="more" onClick={o} aria-label="More" />} items={[{ label: 'Edit', icon: 'edit', onClick: () => setEditing(m) }, { label: 'View signals', icon: 'signal', onClick: () => onViewSignals(m.id) }, 'sep', { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(m) }]} />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}
      {editing && types.data && <MonitorForm monitor={editing === 'new' ? null : editing} types={types.data} providers={prov} aiModels={providers.data?.ai_models ?? {}} onClose={() => setEditing(null)} onSaved={monitors.reload} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ web intent

function WebIntent({ providers }: { providers: any[] }) {
  const { can } = useApp();
  const wi = useApi<any>('/signals/web-intent');
  const [hosts, setHosts] = useState('');
  const [createCompanies, setCreateCompanies] = useState(false);
  const { run, busy } = useAction();
  const s = wi.data?.settings;
  useEffect(() => {
    if (s) {
      setHosts((s.allowed_hosts ?? []).join('\n'));
      setCreateCompanies(!!s.create_companies);
    }
  }, [wi.data]);
  const list = splitValues(hosts).map((h) => h.replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase()).filter((h) => h.length >= 3);
  const ipinfo = providers.find((p) => p.id === 'ipinfo');
  const save = async () => {
    if (await run(() => api.post('/signals/web-intent', { allowed_hosts: [...new Set(list)].slice(0, 20), create_companies: createCompanies }), s ? 'Web intent updated' : 'Web intent enabled')) wi.reload();
  };
  if (wi.loading && !wi.data) return <Loading />;
  if (wi.error && !wi.data) return <ErrorBox error={wi.error} onRetry={wi.reload} />;
  const stats = wi.data?.stats;
  return (
    <div className="col" style={{ gap: 12 }}>
      {ipinfo && ipinfo.availability === 'not_configured' && (
        <Callout tone="warn">
          Visits are recorded, but companies are only identified with an IP-to-company provider. <Link to="/integrations">Connect IPinfo</Link> to turn visits into signals.
        </Callout>
      )}
      <div className="grid cols-2">
        <Card title={s ? 'Tracking settings' : 'Enable web intent'}>
          <div className="col" style={{ gap: 10 }}>
            <div className="small muted">Add the snippet to your own website. Visits from allowed hosts are resolved to companies; each identified company produces at most one “website visit” signal per day. IPs are stored only as a salted hash and network prefix; bots are ignored.</div>
            <Field label="Allowed hosts" hint="Your site's hostnames, one per line (subdomains are included). Up to 20.">
              <Textarea rows={3} value={hosts} disabled={!can('admin')} onChange={(e) => setHosts(e.target.value)} placeholder={'yourcompany.com\nwww.yourcompany.com'} />
            </Field>
            {can('admin') ? <Checkbox checked={createCompanies} onChange={setCreateCompanies} label="Create company records for identified visitors that aren't in your records yet" /> : s && <div className="small muted">New company records for unknown visitors: {s.create_companies ? 'on' : 'off'}</div>}
            {can('admin') ? (
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <Button variant="primary" loading={busy} disabled={!list.length} onClick={save}>{s ? 'Save' : 'Enable web intent'}</Button>
              </div>
            ) : (
              <div className="tiny faint">Only admins can change web intent settings.</div>
            )}
          </div>
        </Card>
        <Card title="Tracking snippet">
          {wi.data?.snippet ? (
            <div className="col">
              <pre className="small">{wi.data.snippet}</pre>
              <div className="row between wrap">
                <span className="tiny faint">Paste before {'</body>'} on every page. Site key {s?.site_key}</span>
                <CopyButton text={wi.data.snippet} label="Copy snippet" />
              </div>
            </div>
          ) : (
            <div className="small muted">Enable web intent to get your snippet.</div>
          )}
        </Card>
      </div>
      {s && stats && (
        <>
          <div className="grid cols-3">
            <Stat label="Visits (30 days)" value={fmtNum(stats.visits)} />
            <Stat label="Identified visits" value={fmtNum(stats.identified)} sub={stats.visits ? `${Math.round((stats.identified / stats.visits) * 100)}% of visits` : undefined} />
            <Stat label="Companies identified" value={fmtNum(stats.companies?.length)} sub={stats.companies?.length >= 50 ? 'top 50 shown' : undefined} />
          </div>
          <Card title="Identified companies (30 days)" pad={false}>
            {!stats.companies?.length ? (
              <div className="small faint" style={{ padding: 16 }}>No companies identified yet.</div>
            ) : (
              <div className="table-wrap">
                <table className="list">
                  <thead>
                    <tr><th>Company domain</th><th className="right">Visits</th><th>Last visit</th></tr>
                  </thead>
                  <tbody>
                    {stats.companies.map((c: any) => (
                      <tr key={c.domain}>
                        <td><a href={`https://${c.domain}`} target="_blank" rel="noreferrer noopener">{c.domain}</a></td>
                        <td className="right">{fmtNum(c.visits)}</td>
                        <td className="small muted">{ago(c.last_visit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <div className="small muted">Web intent signals appear in the <Link to="/signals?tab=feed">Feed</Link> as “website visit”.</div>
        </>
      )}
    </div>
  );
}
