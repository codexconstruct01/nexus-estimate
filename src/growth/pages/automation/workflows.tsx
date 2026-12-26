// Workflow list: status, version, run counts, failures and last run; create (blank or from a template), duplicate,
// activate/pause, delete and share as template.
import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, useApi, fmtNum, ago, fmtDate } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Field, Modal, Menu, Badge, StatusBadge, Empty, ErrorBox, Loading, Icon, Seg, useToast, useConfirm } from '../../ui.tsx';
import { useShared, invalidate } from './common.tsx';
import { PublishTemplateModal } from './templates.tsx';
import { TYPE_ICON } from './wf-model.ts';

export function WorkflowsPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useSearchParams();
  const list = useApi<any[]>('/workflows');
  const types = useShared<Record<string, any>>('/workflows/node-types');
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState<any>(null);
  const creating = search.get('new') === '1';

  const act = async (key: string, fn: () => Promise<any>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      invalidate('/workflows');
      toast(ok);
      list.reload();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };
  const duplicate = (w: any) => act(`dup:${w.id}`, () => api.post('/workflows', { name: `${w.name} (copy)`.slice(0, 120), description: w.description, graph: w.graph, settings: w.settings?.max_concurrent_runs !== undefined ? { max_concurrent_runs: w.settings.max_concurrent_runs } : undefined }), 'Workflow duplicated');
  const setStatus = (w: any, status: string) => act(`st:${w.id}`, () => api.post(`/workflows/${w.id}/status`, { status }), status === 'active' ? `“${w.name}” is active` : `“${w.name}” paused`);
  const remove = async (w: any) => {
    if (!(await confirm({ title: `Delete “${w.name}”?`, body: 'The workflow, its versions, schedule, webhook and run history are deleted.', confirmLabel: 'Delete', danger: true }))) return;
    act(`del:${w.id}`, () => api.del(`/workflows/${w.id}`), 'Workflow deleted');
  };

  const all = list.data ?? [];
  const shown = all.filter((w) => (filter === 'all' || w.status === filter) && (!q || `${w.name} ${w.description}`.toLowerCase().includes(q.toLowerCase())));
  const triggerOf = (w: any) => (w.graph?.nodes ?? []).find((n: any) => String(n.type).startsWith('trigger.'))?.type;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Workflows</h1>
          <div className="sub">Automate GTM processes: react to webhooks, schedules, new rows, audience changes, signals and CRM events, then enrich, research, score, branch and act.</div>
        </div>
        {can('editor') && <Button variant="primary" icon="plus" onClick={() => setSearch({ new: '1' })}>New workflow</Button>}
      </div>
      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {list.data && !all.length && (
        <div className="card">
          <Empty icon="flow" title="No workflows yet" action={can('editor') ? <Button variant="primary" onClick={() => setSearch({ new: '1' })}>Create a workflow</Button> : undefined}>
            Start blank or from a template such as “Inbound lead → enrich → score → CRM”.
          </Empty>
        </div>
      )}
      {all.length > 0 && (
        <>
          <div className="row wrap mb between">
            <Seg value={filter} onChange={setFilter} options={[{ value: 'all', label: `All (${all.length})` }, { value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' }, { value: 'draft', label: 'Draft' }]} />
            <div style={{ width: 260, maxWidth: '100%' }}><Input placeholder="Search workflows…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          </div>
          <div className="card table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th>Workflow</th>
                  <th>Status</th>
                  <th className="hide-sm">Trigger</th>
                  <th className="hide-sm">Version</th>
                  <th className="right">Runs</th>
                  <th className="right">Failed</th>
                  <th className="hide-sm">Last run</th>
                  <th style={{ width: 40 }} />
                </tr>
              </thead>
              <tbody>
                {shown.map((w) => {
                  const tt = triggerOf(w);
                  return (
                    <tr key={w.id} className="click" onClick={() => nav(`/workflows/${w.id}`)}>
                      <td style={{ maxWidth: 380 }}>
                        <div className="bold ellipsis">{w.name}</div>
                        {w.description && <div className="tiny faint ellipsis">{w.description}</div>}
                      </td>
                      <td><StatusBadge status={w.status} /></td>
                      <td className="hide-sm small">{tt ? <span className="row" style={{ gap: 6 }}><Icon name={TYPE_ICON[tt] ?? 'bolt'} size={14} />{types.data?.[tt]?.label ?? tt}</span> : <span className="faint">none</span>}</td>
                      <td className="hide-sm">{w.version ? <Badge>v{w.version}</Badge> : <Badge tone="warn">unpublished</Badge>}</td>
                      <td className="right">{fmtNum(w.run_count)}</td>
                      <td className="right">{w.failed_count ? <span style={{ color: 'var(--err)' }} className="bold">{fmtNum(w.failed_count)}</span> : <span className="faint">0</span>}</td>
                      <td className="hide-sm small" title={w.last_run_at ? fmtDate(w.last_run_at) : undefined}>{w.last_run_at ? ago(w.last_run_at) : <span className="faint">never</span>}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <Menu
                          align="right"
                          trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label={`Actions for ${w.name}`} loading={!!busy && busy.endsWith(w.id)} />}
                          items={[
                            { label: 'Open editor', icon: 'edit', onClick: () => nav(`/workflows/${w.id}`) },
                            { label: 'Run history', icon: 'history', onClick: () => nav(`/workflows/${w.id}?tab=runs`) },
                            ...(can('editor')
                              ? [
                                  w.status === 'active'
                                    ? { label: 'Pause', icon: 'pause', onClick: () => setStatus(w, 'paused') }
                                    : { label: w.version ? 'Activate' : 'Activate (publish first)', icon: 'bolt', disabled: !w.version, onClick: () => setStatus(w, 'active') },
                                  { label: 'Duplicate', icon: 'copy', onClick: () => duplicate(w) },
                                  ...(can('admin') ? [{ label: 'Share as template', icon: 'layers', onClick: () => setShare(w) }] : []),
                                  'sep' as const,
                                  { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(w) },
                                ]
                              : []),
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
                {!shown.length && (
                  <tr><td colSpan={8} className="faint small" style={{ textAlign: 'center', padding: 24 }}>No workflows match.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      {creating && can('editor') && <CreateWorkflowModal onClose={() => setSearch({}, { replace: true })} onCreated={(id) => nav(`/workflows/${id}`)} />}
      {share && <PublishTemplateModal kind="workflow" sourceId={share.id} defaultName={share.name} defaultDescription={share.description} onClose={() => setShare(null)} />}
    </div>
  );
}

function CreateWorkflowModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const tpls = useApi<any[]>('/workflows/templates');
  const types = useShared<Record<string, any>>('/workflows/node-types');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tpl, setTpl] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const chosen = (tpls.data ?? []).find((t) => t.id === tpl);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/workflows', { name: name.trim() || chosen?.name || 'Untitled workflow', ...(description.trim() ? { description: description.trim() } : {}), ...(tpl ? { template_id: tpl } : {}) });
      invalidate('/workflows');
      onCreated(r.id);
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="New workflow"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={submit}>Create workflow</Button>
        </>
      }
    >
      <div className="grid cols-2">
        <Field label="Name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={chosen?.name ?? 'e.g. Inbound lead routing'} maxLength={120} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </Field>
        <Field label="Description">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={chosen ? 'From template' : 'Optional'} maxLength={2000} />
        </Field>
      </div>
      <Field label="Start from">
        <div className="auto-cards" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          <button type="button" className={`auto-pick ${!tpl ? 'on' : ''}`} onClick={() => setTpl('')}>
            <span className="row bold"><Icon name="plus" size={14} /> Blank</span>
            <span className="small muted">A manual trigger; add steps from the palette.</span>
          </button>
          {(tpls.data ?? []).map((t) => (
            <button key={t.id} type="button" className={`auto-pick ${tpl === t.id ? 'on' : ''}`} onClick={() => setTpl(t.id)}>
              <span className="row between"><span className="bold">{t.name}</span><Badge>{t.category}</Badge></span>
              <span className="small muted">{t.description}</span>
              <span className="tiny faint">{t.graph.nodes.map((n: any) => types.data?.[n.type]?.label ?? n.type).join(' → ')}</span>
            </button>
          ))}
        </div>
        {tpls.loading && <Loading />}
        {tpls.error && <ErrorBox error={tpls.error} onRetry={tpls.reload} />}
      </Field>
      {chosen && <div className="small faint">Templates arrive as a draft. Pick connections (CRM, Slack, tables) in the steps marked “needs setup”, then publish.</div>}
      {error && <ErrorBox error={error} />}
    </Modal>
  );
}
