// Workflow run history and run detail: per-step status, input/output, logs and errors, run controls, live updates.
import React, { useEffect, useRef, useState } from 'react';
import { api, useApi, useEvents, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Seg, StatusBadge, Badge, JsonView, Empty, ErrorBox, Loading, Spinner, Tabs, Icon, useToast, useConfirm } from '../../ui.tsx';

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'running', label: 'Running' },
  { value: 'succeeded', label: 'Succeeded' },
  { value: 'failed', label: 'Failed' },
  { value: 'paused', label: 'Paused' },
  { value: 'cancelled', label: 'Cancelled' },
];

export function duration(a?: string | null, b?: string | null) {
  if (!a) return '—';
  const ms = (b ? new Date(b).getTime() : Date.now()) - new Date(a).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
  return `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`;
}

// Live reloads for one workflow channel, debounced so bursts of step events cause one fetch.
function useRunEvents(workflowId: string, onList: () => void, onRun: (runId: string) => void) {
  const pending = useRef<{ list: boolean; runs: Set<string>; t: any }>({ list: false, runs: new Set(), t: null });
  useEvents([`workflow:${workflowId}`], (type, p) => {
    const d = p?.data ?? {};
    const st = pending.current;
    if (type === 'run') st.list = true;
    const rid = d.run_id ?? d.id;
    if (rid) st.runs.add(rid);
    clearTimeout(st.t);
    st.t = setTimeout(() => {
      if (st.list) onList();
      st.runs.forEach((r) => onRun(r));
      st.list = false;
      st.runs = new Set();
    }, 300);
  });
}

export function RunsPanel({ workflowId, runId, onSelect }: { workflowId: string; runId: string | null; onSelect: (id: string | null) => void }) {
  const [status, setStatus] = useState('');
  const list = useApi<any[]>(`/workflows/${workflowId}/runs?limit=100${status ? `&status=${status}` : ''}`);
  const [bump, setBump] = useState(0);
  useRunEvents(
    workflowId,
    () => list.reload(),
    (rid) => rid === runId && setBump((n) => n + 1),
  );
  // Running rows show elapsed time; refresh them while anything is in progress.
  const live = (list.data ?? []).some((r) => ['running', 'waiting'].includes(r.status));
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => list.reload(), 15_000);
    return () => clearInterval(t);
  }, [live, list.reload]);
  return (
    <div className="runs-layout">
      <div className="runs-list">
        <div style={{ padding: 10, borderBottom: '1px solid var(--border)', overflowX: 'auto' }}>
          <Seg value={status} options={FILTERS} onChange={setStatus} />
        </div>
        {list.error && <div style={{ padding: 10 }}><ErrorBox error={list.error} onRetry={list.reload} /></div>}
        {list.loading && !list.data && <Loading />}
        {list.data && !list.data.length && (
          <Empty icon="history" title={status ? `No ${status} runs` : 'No runs yet'}>Start a test run from the editor, or publish and activate the workflow so its trigger can start runs.</Empty>
        )}
        {(list.data ?? []).map((r) => (
          <div key={r.id} className={`run-item ${r.id === runId ? 'on' : ''}`} onClick={() => onSelect(r.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onSelect(r.id)}>
            <div className="row between">
              <div className="row" style={{ gap: 6 }}>
                <StatusBadge status={r.status} />
                {r.is_test ? <Badge tone="violet">test</Badge> : <span className="tiny faint">v{r.version}</span>}
              </div>
              <span className="tiny faint" title={fmtDate(r.started_at)}>{ago(r.started_at)}</span>
            </div>
            <div className="row between tiny faint">
              <span>{String(r.trigger_type).replace(/_/g, ' ')}</span>
              <span>{duration(r.started_at, r.finished_at)}</span>
            </div>
            {r.error && <div className="tiny ellipsis" style={{ color: 'var(--err)' }} title={r.error}>{r.error}</div>}
          </div>
        ))}
      </div>
      <div className="runs-detail">
        {runId ? <RunDetail key={runId} runId={runId} bump={bump} onChanged={() => list.reload()} onClose={() => onSelect(null)} /> : <Empty icon="history" title="Select a run">Pick a run to see each step's input, output, logs and errors.</Empty>}
      </div>
    </div>
  );
}

export function RunDetail({ runId, bump = 0, onChanged, onClose }: { runId: string; bump?: number; onChanged?: () => void; onClose?: () => void }) {
  const { can } = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const r = useApi<any>(`/workflow-runs/${runId}`, [bump]);
  const [tab, setTab] = useState('steps');
  const [busy, setBusy] = useState<string | null>(null);
  const run = r.data;
  // In-progress runs refresh periodically too, in case an event was missed.
  useEffect(() => {
    if (!run || !['running', 'waiting'].includes(run.status)) return;
    const t = setInterval(() => r.reload(), 10_000);
    return () => clearInterval(t);
  }, [run?.status, r.reload]);
  if (r.error) return <ErrorBox error={r.error} onRetry={r.reload} />;
  if (!run) return <Loading />;
  const act = async (action: string) => {
    if (action === 'cancel' && !(await confirm({ title: 'Cancel this run?', body: 'Queued and waiting steps are skipped. Steps already running finish.', confirmLabel: 'Cancel run', danger: true }))) return;
    setBusy(action);
    try {
      const next = await api.post(`/workflow-runs/${runId}/${action}`);
      r.setData(next);
      toast(action === 'retry' ? 'Retrying failed steps' : `Run ${action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : 'resumed'}`);
      onChanged?.();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };
  const nodes: any[] = run.graph?.nodes ?? [];
  const nodeOf = (id: string) => nodes.find((n) => n.id === id);
  const editor = can('editor');
  // Retry re-queues failed, unhandled steps; a run ended by a Stop step has none to retry.
  const retryable = run.steps.some((s: any) => s.status === 'failed' && !s.handled);
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row between wrap top">
        <div className="col" style={{ gap: 4 }}>
          <div className="row wrap">
            <h2 className="mono" style={{ fontSize: 14 }}>{run.id}</h2>
            <StatusBadge status={run.status} />
            {run.is_test ? <Badge tone="violet">test · draft graph</Badge> : <Badge>v{run.version}</Badge>}
            {run.status === 'running' && <Spinner />}
          </div>
          <div className="small muted">
            {String(run.trigger_type).replace(/_/g, ' ')} trigger · started {fmtDate(run.started_at)} · {run.finished_at ? `took ${duration(run.started_at, run.finished_at)}` : `running for ${duration(run.started_at)}`}
            {run.parent_run_id && <> · child of <span className="mono">{run.parent_run_id}</span></>}
          </div>
        </div>
        <div className="row wrap">
          {editor && run.status === 'running' && <Button size="sm" icon="pause" loading={busy === 'pause'} onClick={() => act('pause')}>Pause</Button>}
          {editor && run.status === 'paused' && <Button size="sm" icon="play" loading={busy === 'resume'} onClick={() => act('resume')}>Resume</Button>}
          {editor && run.status === 'failed' && retryable && <Button size="sm" icon="refresh" variant="primary" loading={busy === 'retry'} onClick={() => act('retry')}>Retry failed steps</Button>}
          {editor && ['running', 'paused', 'waiting'].includes(run.status) && <Button size="sm" variant="danger" icon="stop" loading={busy === 'cancel'} onClick={() => act('cancel')}>Cancel</Button>}
          <Button size="sm" variant="ghost" icon="refresh" onClick={() => r.reload()} aria-label="Refresh run" />
          {onClose && <Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label="Close run" />}
        </div>
      </div>
      {run.error && (
        <div className="callout err">
          <Icon name="warn" />
          <div className="grow">
            <div className="bold">Run failed</div>
            <div className="small" style={{ overflowWrap: 'anywhere' }}>{run.error}</div>
            {run.status === 'failed' && !retryable && <div className="tiny faint">Ended by a Stop step; there are no failed steps to retry. Start a new run instead.</div>}
          </div>
        </div>
      )}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'steps', label: `Steps (${run.steps.length})` }, { id: 'trigger', label: 'Trigger data' }, { id: 'context', label: 'Context' }]} />
      {tab === 'steps' && (
        <div className="col" style={{ gap: 8 }}>
          {run.steps.map((s: any) => <StepRow key={s.id} step={s} node={nodeOf(s.node_id)} />)}
          {!run.steps.length && <div className="faint small">No steps recorded.</div>}
        </div>
      )}
      {tab === 'trigger' && <JsonView value={run.trigger_data} max={20000} />}
      {tab === 'context' && (
        <div className="col">
          <div className="small faint">The data each step could reference: trigger, steps.&lt;id&gt; outputs, and vars.</div>
          <JsonView value={run.context} max={30000} />
        </div>
      )}
    </div>
  );
}

function StepRow({ step, node }: { step: any; node: any }) {
  const [open, setOpen] = useState(step.status === 'failed');
  const label = node?.data?.label || step.node_id;
  return (
    <div className="step-row" style={{ borderColor: step.status === 'failed' && !step.handled ? 'var(--err)' : undefined }}>
      <div className="sh" onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevDown' : 'chevRight'} size={14} />
        <StatusBadge status={step.status} />
        <div className="grow" style={{ minWidth: 120 }}>
          <span className="bold">{label}</span> <span className="tiny faint mono">{step.node_type} · {step.node_id}</span>
        </div>
        {step.attempt > 1 && <Badge tone="warn">attempt {step.attempt}</Badge>}
        {step.status === 'failed' && step.handled ? <Badge tone="info" title="Routed to an error path or continue-on-error">handled</Badge> : null}
        <span className="tiny faint">{duration(step.started_at, step.finished_at)}</span>
      </div>
      {open && (
        <div className="sb">
          {step.error && <div className="callout err small" style={{ overflowWrap: 'anywhere' }}><Icon name="warn" /><div className="grow">{step.error}</div></div>}
          {step.logs?.length > 0 && (
            <div>
              <div className="label">Logs</div>
              <div className="logs">{step.logs.join('\n')}</div>
            </div>
          )}
          <div className="grid cols-2">
            <div style={{ minWidth: 0 }}>
              <div className="label">Input</div>
              {step.input !== null && step.input !== undefined ? <JsonView value={step.input} /> : <div className="small faint">Resolved inputs are not recorded for this step. Settings used:</div>}
              {(step.input === null || step.input === undefined) && node && <JsonView value={node.data?.config ?? {}} max={3000} />}
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="label">Output</div>
              {step.output !== null && step.output !== undefined ? <JsonView value={step.output} /> : <div className="small faint">{['queued', 'running', 'waiting'].includes(step.status) ? 'Not finished yet.' : 'No output.'}</div>}
            </div>
          </div>
          <div className="tiny faint">Queued {fmtDate(step.created_at)}{step.started_at ? ` · started ${fmtDate(step.started_at)}` : ''}{step.finished_at ? ` · finished ${fmtDate(step.finished_at)}` : ''}</div>
        </div>
      )}
    </div>
  );
}
