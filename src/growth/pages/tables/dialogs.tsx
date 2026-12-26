// Table dialogs and drawers: cell detail, run (estimate → confirm → progress), import with mapping, dedupe,
// find & replace, schedule, webhook source, run history, settings, extract fields and column errors.
import React, { useEffect, useMemo, useState } from 'react';
import { api, useApi, fmtNum, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Field, Modal, Drawer, Switch, Badge, StatusBadge, JsonView, KV, Callout, Seg, Spinner, CopyButton, Checkbox, useAction, useToast, ErrorBox } from '../../ui.tsx';
import { KIND_META } from './columns.tsx';

// ------------------------------------------------------------------------------------------------ cell detail

export function CellDrawer({ table, row, col, onClose }: { table: any; row: any; col: any; onClose: () => void }) {
  const { data, reload } = useApi<any>(`/tables/${table.id}/rows/${row.id}/cells/${col.id}`);
  const { can } = useApp();
  const { run, busy } = useAction();
  const meta = data?.meta;
  const last = data?.history?.[0];
  return (
    <Drawer
      title={`${col.name} · row ${row.id.slice(-6)}`}
      onClose={onClose}
      wide
      actions={can('editor') && col.kind !== 'input' && col.kind !== 'formula' ? <Button size="sm" icon="play" loading={busy} onClick={() => run(() => api.post(`/tables/${table.id}/runs`, { column_ids: [col.id], scope: { type: 'rows', row_ids: [row.id], force: true }, confirm: true }).then(() => setTimeout(reload, 1500)), 'Cell queued')}>Re-run cell</Button> : undefined}
    >
      {!data ? <Spinner /> : (
        <>
          <KV items={[
            ['Column', <><span className={`kind kind-${col.kind}`} style={{ padding: '0 5px', borderRadius: 4, marginRight: 6 }}>{KIND_META[col.kind]?.short}</span>{KIND_META[col.kind]?.label}</>],
            ['Status', meta?.s ? <StatusBadge status={meta.s} /> : <span className="faint">not run</span>],
            ...(meta?.e ? [['Message', <span style={{ color: meta.s === 'error' ? 'var(--err)' : undefined }}>{meta.e}</span>] as [any, any]] : []),
            ...(meta?.p ? [['Provider', meta.p] as [any, any]] : []),
            ...(meta?.c !== undefined ? [['Credits', `${meta.c ?? 0} data · ${meta.a ?? 0} action${meta.a === 1 ? '' : 's'}`] as [any, any]] : []),
            ...(meta?.t ? [['Updated', fmtDate(meta.t)] as [any, any]] : []),
            ...(meta?.stale ? [['Stale', 'The column configuration changed after this ran'] as [any, any]] : []),
          ]} />
          <div>
            <div className="row between mb"><b>Value</b>{data.value !== null && data.value !== undefined && <CopyButton text={typeof data.value === 'object' ? JSON.stringify(data.value, null, 2) : String(data.value)} />}</div>
            {data.value === null || data.value === undefined ? <span className="faint">Empty</span> : typeof data.value === 'object' ? <JsonView value={data.value} /> : <pre>{String(data.value)}</pre>}
          </div>
          {last?.attempts?.length > 0 && (
            <div>
              <b>Waterfall attempts</b>
              <div className="table-wrap card mt">
                <table className="list">
                  <thead><tr><th>#</th><th>Provider</th><th>Result</th><th>Value</th><th>Validation</th><th>Credits</th><th>Note</th></tr></thead>
                  <tbody>
                    {last.attempts.map((a: any, i: number) => (
                      <tr key={i}>
                        <td>{i + 1}</td>
                        <td className="nowrap">{a.provider}<div className="tiny faint">{a.operation}</div></td>
                        <td><StatusBadge status={a.status === 'found' ? 'success' : a.status} label={a.status.replace('_', ' ')} /></td>
                        <td className="mono small">{a.value !== undefined ? String(a.value) : '—'}</td>
                        <td>{a.validation ?? '—'}</td>
                        <td>{a.data_credits ?? 0}{a.refunded ? <span className="tiny faint"> (−{a.refunded} refunded)</span> : ''}</td>
                        <td className="small muted">{a.reason ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {last?.output?.detail?.evidence?.length > 0 && (
            <div>
              <b>Evidence</b>
              <div className="col mt">
                {last.output.detail.evidence.map((e: any, i: number) => (
                  <div key={i} className="card pad small"><b>{e.field}</b>: “{e.quote}” — <a href={e.url} target="_blank" rel="noreferrer noopener">{e.url}</a></div>
                ))}
              </div>
              {last.output.detail.reasoning && <div className="small muted mt">{last.output.detail.reasoning}</div>}
            </div>
          )}
          {last?.output?.sources?.length > 0 && (
            <div><b>Sources</b><ul className="small">{last.output.sources.map((s: string) => <li key={s}><a href={s} target="_blank" rel="noreferrer noopener">{s}</a></li>)}</ul></div>
          )}
          <div>
            <b>Run history</b>
            {!data.history.length ? <div className="faint small mt">No runs yet</div> : (
              <div className="card mt">
                {data.history.map((h: any) => (
                  <details key={h.id} className="list-item" style={{ display: 'block' }}>
                    <summary className="row" style={{ cursor: 'pointer' }}>
                      <StatusBadge status={h.status} />
                      <span className="small">{fmtDate(h.created_at)}</span>
                      <span className="tiny faint">{h.provider ?? ''} · {h.data_credits} cr · {h.action_credits} act</span>
                    </summary>
                    {h.error && <Callout tone="err">{h.error}</Callout>}
                    {h.input && Object.keys(h.input).length > 0 && <><div className="tiny faint mt">Input</div><JsonView value={h.input} /></>}
                    {h.output && <><div className="tiny faint mt">Output</div><JsonView value={h.output} max={4000} /></>}
                  </details>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}

// ------------------------------------------------------------------------------------------------ run

export function RunDialog({ table, columnIds, rowIds, filter, onClose, onStarted }: { table: any; columnIds: string[]; rowIds: string[] | null; filter: any; onClose: () => void; onStarted: (run: any) => void }) {
  const runnable = table.columns.filter((c: any) => !['input', 'formula', 'field'].includes(c.kind));
  const [cols, setCols] = useState<string[]>(columnIds);
  const [scope, setScope] = useState<string>(rowIds ? 'rows' : 'all');
  const [n, setN] = useState(10);
  const [force, setForce] = useState(false);
  const [est, setEst] = useState<any>(null);
  const [needConfirm, setNeedConfirm] = useState<any>(null);
  const [err, setErr] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const scopeBody = () => (scope === 'rows' ? { type: 'rows', row_ids: rowIds, force } : scope === 'first_n' ? { type: 'first_n', n, force } : scope === 'view' ? { type: 'filter', filter, force } : { type: scope, force });
  useEffect(() => {
    if (!cols.length) return setEst(null);
    const t = setTimeout(() => api.post(`/tables/${table.id}/runs/estimate`, { column_ids: cols, scope: scopeBody() }).then(setEst).catch(setErr), 150);
    return () => clearTimeout(t);
  }, [cols.join(), scope, n, force]);
  const start = async (confirm = false) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post(`/tables/${table.id}/runs`, { column_ids: cols, scope: scopeBody(), confirm });
      onStarted(r.run);
    } catch (e: any) {
      if (e.code === 'confirmation_required') setNeedConfirm(e.details);
      else setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Run columns" onClose={onClose} size="lg" footer={<><Button onClick={onClose}>Cancel</Button>{needConfirm ? <Button variant="primary" loading={busy} onClick={() => start(true)}>Confirm and run</Button> : <Button variant="primary" icon="play" loading={busy} disabled={!est?.cells} onClick={() => start(false)}>Run {est ? fmtNum(est.cells) : ''} cells</Button>}</>}>
      <Field label="Columns">
        <div className="col" style={{ gap: 4 }}>
          {runnable.map((c: any) => (
            <Checkbox key={c.id} checked={cols.includes(c.id)} onChange={(v) => setCols(v ? [...cols, c.id] : cols.filter((x) => x !== c.id))} label={<><span className={`kind kind-${c.kind}`} style={{ padding: '0 5px', borderRadius: 4 }}>{KIND_META[c.kind]?.short}</span> {c.name}</>} />
          ))}
        </div>
      </Field>
      <Field label="Rows">
        <Seg value={scope} onChange={setScope} options={[...(rowIds ? [{ value: 'rows', label: `${rowIds.length} selected` }] : []), { value: 'all', label: 'All rows' }, ...(filter ? [{ value: 'view', label: 'Filtered rows' }] : []), { value: 'first_n', label: 'First N' }, { value: 'empty', label: 'Empty cells' }, { value: 'errored', label: 'Errored cells' }]} />
        {scope === 'first_n' && <Input type="number" min={1} value={n} onChange={(e) => setN(Number(e.target.value) || 1)} style={{ width: 120, marginTop: 6 }} />}
      </Field>
      <Checkbox checked={force} onChange={setForce} label="Re-run cells that already have results (otherwise only new, empty, errored or stale cells run)" />
      {est && (
        <div className="card">
          <table className="list">
            <thead><tr><th>Column</th><th>Cells</th><th>Data credits (max)</th><th>Actions</th><th>Source</th></tr></thead>
            <tbody>
              {est.per_column.map((p: any) => (
                <tr key={p.column_id}><td>{p.column}</td><td>{fmtNum(p.cells)}</td><td>{fmtNum(p.data_max, 2)}</td><td>{fmtNum(p.actions)}</td><td><StatusBadge status={p.availability} /></td></tr>
              ))}
              <tr><td className="bold">Total</td><td className="bold">{fmtNum(est.cells)}</td><td className="bold">≤ {fmtNum(est.data_max, 2)}</td><td className="bold">{fmtNum(est.actions)}</td><td /></tr>
            </tbody>
          </table>
        </div>
      )}
      {est?.per_column.some((p: any) => p.availability === 'not_configured') && <Callout tone="warn">Some columns use a provider that isn't connected; those cells will fail with “Not connected”.</Callout>}
      <div className="tiny faint">Data credits are charged only when data is found (or per attempt for verifiers); using your own API keys costs no data credits. Each executed call uses one action.</div>
      {needConfirm && <Callout tone="warn">This run may use up to <b>{needConfirm.data_max}</b> data credits, above your confirmation threshold of {needConfirm.confirm_threshold}. Confirm to proceed.</Callout>}
      <ErrorBox error={err} />
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ import

export function ImportDialog({ table, onClose, onDone }: { table: any; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dedupe, setDedupe] = useState('');
  const [result, setResult] = useState<any>(null);
  const { run, busy } = useAction();
  const fmt = file && /\.xlsx$/i.test(file.name) ? 'xlsx' : 'csv';
  const ctype = fmt === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv';
  const inputs = table.columns.filter((c: any) => c.kind === 'input');
  const pick = (f: File | null) => {
    setFile(f);
    setResult(null);
    if (!f) return;
    run(async () => {
      const p = await api.upload(`/import/preview?format=${/\.xlsx$/i.test(f.name) ? 'xlsx' : 'csv'}`, f, /\.xlsx$/i.test(f.name) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv');
      setPreview(p);
      setMapping(Object.fromEntries(p.headers.map((h: string) => [h, inputs.find((c: any) => c.name.toLowerCase() === h.toLowerCase())?.id ?? '__new__'])));
    });
  };
  return (
    <Modal title="Import rows" onClose={onClose} size="lg" footer={<><Button onClick={onClose}>{result ? 'Close' : 'Cancel'}</Button>{!result && <Button variant="primary" icon="upload" loading={busy} disabled={!file || !preview} onClick={() => run(async () => { const r = await api.upload(`/tables/${table.id}/import?format=${fmt}&create_columns=true&mapping=${encodeURIComponent(JSON.stringify(mapping))}${dedupe ? `&dedupe_column_id=${dedupe}` : ''}`, file!, ctype); setResult(r); onDone(); })}>Import {preview ? fmtNum(preview.rows) : ''} rows</Button>}</>}>
      <input type="file" accept=".csv,.xlsx,text/csv" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
      {preview && !result && (
        <>
          <div className="small muted">{fmtNum(preview.rows)} rows · {preview.headers.length} columns. Map each file column to a table column, create a new one, or skip it.</div>
          <div className="card" style={{ maxHeight: 300, overflow: 'auto' }}>
            <table className="list">
              <thead><tr><th>File column</th><th>Sample</th><th>Goes to</th></tr></thead>
              <tbody>
                {preview.headers.map((h: string) => (
                  <tr key={h}>
                    <td className="bold">{h}</td>
                    <td className="small muted ellipsis" style={{ maxWidth: 220 }}>{preview.sample.map((s: any) => s[h]).filter(Boolean).slice(0, 2).join(' · ')}</td>
                    <td><Select sm value={mapping[h]} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })} options={[{ value: '__new__', label: `+ New column “${h}”` }, { value: '__skip__', label: 'Skip' }, ...inputs.map((c: any) => ({ value: c.id, label: c.name }))]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Field label="Skip rows that duplicate an existing value in" hint="Optional dedupe on import"><Select value={dedupe} onChange={(e) => setDedupe(e.target.value)} options={[{ value: '', label: "Don't dedupe" }, ...inputs.map((c: any) => ({ value: c.id, label: c.name }))]} /></Field>
        </>
      )}
      {result && <Callout tone="ok">Imported {fmtNum(result.inserted)} of {fmtNum(result.parsed)} rows.{result.skippedDuplicates ? ` ${result.skippedDuplicates} duplicates skipped.` : ''}{result.skippedLimit ? ` ${result.skippedLimit} rows over the ${fmtNum(result.rowLimit)}-row limit were not imported.` : ''}{result.errors?.length ? ` ${result.errors.length} rows failed validation (first: ${result.errors[0].error}).` : ''}</Callout>}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ dedupe / find & replace

export function DedupeDialog({ table, onClose, onDone }: { table: any; onClose: () => void; onDone: () => void }) {
  const [cols, setCols] = useState<string[]>([]);
  const [keep, setKeep] = useState<'first' | 'last'>('first');
  const [preview, setPreview] = useState<any>(null);
  const { run, busy } = useAction();
  useEffect(() => {
    setPreview(null);
    if (cols.length) api.post(`/tables/${table.id}/dedupe`, { column_ids: cols, preview: true }).then(setPreview).catch(() => {});
  }, [cols.join()]);
  return (
    <Modal title="Remove duplicate rows" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger-solid" loading={busy} disabled={!preview?.duplicateRows} onClick={() => run(async () => { const r = await api.post(`/tables/${table.id}/dedupe`, { column_ids: cols, keep, preview: false }); onDone(); onClose(); return r; }, 'Duplicates removed (undo available)')}>Remove {preview?.duplicateRows ?? 0} rows</Button></>}>
      <Field label="Rows are duplicates when these columns match (case-insensitive)">
        <div className="col" style={{ gap: 4 }}>{table.columns.map((c: any) => <Checkbox key={c.id} checked={cols.includes(c.id)} onChange={(v) => setCols(v ? [...cols, c.id] : cols.filter((x) => x !== c.id))} label={c.name} />)}</div>
      </Field>
      <Field label="Keep"><Seg value={keep} onChange={setKeep} options={[{ value: 'first', label: 'First occurrence' }, { value: 'last', label: 'Last occurrence' }]} /></Field>
      {preview && <Callout tone={preview.duplicateRows ? 'warn' : 'ok'}>{preview.duplicateRows ? `${preview.groups} duplicate groups · ${preview.duplicateRows} rows would be removed` : 'No duplicates found'}</Callout>}
      {preview?.sample?.length > 0 && <div className="small muted">e.g. {preview.sample.slice(0, 3).map((s: any) => s.key.join(' / ')).join(' · ')}</div>}
    </Modal>
  );
}

export function FindReplaceDialog({ table, onClose, onDone }: { table: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ find: '', replace: '', column_ids: [] as string[], match_case: false, whole_cell: false });
  const [preview, setPreview] = useState<any>(null);
  const { run, busy } = useAction();
  const inputs = table.columns.filter((c: any) => c.kind === 'input');
  return (
    <Modal title="Find and replace" onClose={onClose} size="lg" footer={<><Button onClick={onClose}>Close</Button><Button loading={busy} disabled={!f.find} onClick={() => run(async () => setPreview(await api.post(`/tables/${table.id}/find-replace`, { ...f, preview: true })))}>Preview</Button><Button variant="primary" loading={busy} disabled={!f.find || !preview?.matches} onClick={() => run(async () => { const r = await api.post(`/tables/${table.id}/find-replace`, { ...f, preview: false }); onDone(); setPreview(r); }, 'Replaced (undo available)')}>Replace all</Button></>}>
      <div className="grid cols-2">
        <Field label="Find"><Input autoFocus value={f.find} onChange={(e) => setF({ ...f, find: e.target.value })} /></Field>
        <Field label="Replace with"><Input value={f.replace} onChange={(e) => setF({ ...f, replace: e.target.value })} /></Field>
      </div>
      <div className="row wrap"><Checkbox checked={f.match_case} onChange={(v) => setF({ ...f, match_case: v })} label="Match case" /><Checkbox checked={f.whole_cell} onChange={(v) => setF({ ...f, whole_cell: v })} label="Whole cell" /></div>
      <Field label="In columns (default: all input columns)"><div className="row wrap">{inputs.map((c: any) => <Checkbox key={c.id} checked={f.column_ids.includes(c.id)} onChange={(v) => setF({ ...f, column_ids: v ? [...f.column_ids, c.id] : f.column_ids.filter((x) => x !== c.id) })} label={c.name} />)}</div></Field>
      {preview && (
        <div className="col">
          <Callout tone={preview.matches ? 'info' : 'ok'}>{preview.applied ? `Replaced ${preview.matches} values in ${preview.rows} rows` : `${preview.matches} matches in ${preview.rows} rows`}</Callout>
          {preview.sample.slice(0, 8).map((s: any, i: number) => <div key={i} className="small mono">{String(s.before)} → {String(s.after)}</div>)}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ schedule / webhook / settings

const CRON_PRESETS = [
  { value: '0 * * * *', label: 'Every hour' },
  { value: '0 9 * * *', label: 'Daily at 09:00' },
  { value: '0 9 * * 1', label: 'Weekly on Monday 09:00' },
  { value: '0 9 1 * *', label: 'Monthly on the 1st' },
];

export function ScheduleDialog({ table, onClose, onDone }: { table: any; onClose: () => void; onDone: () => void }) {
  const s = table.schedule;
  const p = s ? JSON.parse(s.payload ?? '{}') : {};
  const [cron, setCron] = useState(s?.cron ?? '0 9 * * *');
  const [tz, setTz] = useState(s?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC');
  const [cols, setCols] = useState<string[]>(p.columnIds ?? []);
  const [scope, setScope] = useState(p.scope?.type ?? 'empty');
  const [enabled, setEnabled] = useState(s ? !!s.enabled : true);
  const { run, busy } = useAction();
  const runnable = table.columns.filter((c: any) => !['input', 'formula', 'field'].includes(c.kind));
  return (
    <Modal title="Scheduled runs" onClose={onClose} footer={<>{s && <Button variant="danger" onClick={() => run(async () => { await api.del(`/tables/${table.id}/schedule`); onDone(); onClose(); }, 'Schedule removed')}>Remove</Button>}<Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => run(async () => { await api.put(`/tables/${table.id}/schedule`, { cron, timezone: tz, column_ids: cols.length ? cols : undefined, scope: { type: scope, force: scope === 'all' }, enabled }); onDone(); onClose(); }, 'Schedule saved')}>Save</Button></>}>
      <Field label="When" hint="Standard 5-field cron (minute hour day month weekday)"><div className="row"><Select value={CRON_PRESETS.some((c) => c.value === cron) ? cron : ''} onChange={(e) => e.target.value && setCron(e.target.value)} options={[{ value: '', label: 'Custom' }, ...CRON_PRESETS]} style={{ width: 220 }} /><Input className="code" value={cron} onChange={(e) => setCron(e.target.value)} /></div></Field>
      <Field label="Timezone"><Input value={tz} onChange={(e) => setTz(e.target.value)} /></Field>
      <Field label="Columns (default: all computed columns)"><div className="col" style={{ gap: 4 }}>{runnable.map((c: any) => <Checkbox key={c.id} checked={cols.includes(c.id)} onChange={(v) => setCols(v ? [...cols, c.id] : cols.filter((x) => x !== c.id))} label={c.name} />)}</div></Field>
      <Field label="Rows"><Seg value={scope} onChange={setScope} options={[{ value: 'empty', label: 'Empty cells' }, { value: 'errored', label: 'Errored cells' }, { value: 'all', label: 'All rows (refresh)' }]} /></Field>
      <Switch on={enabled} onChange={setEnabled} label="Enabled" />
      {s?.next_run_at && <div className="small muted">Next run {fmtDate(s.next_run_at)}{s.last_run_at ? ` · last ran ${ago(s.last_run_at)}` : ''}</div>}
    </Modal>
  );
}

export function WebhookDialog({ table, onClose, onDone }: { table: any; onClose: () => void; onDone: () => void }) {
  const [created, setCreated] = useState<any>(null);
  const { run, busy } = useAction();
  const origin = window.location.origin;
  return (
    <Modal title="Webhook source" onClose={onClose} size="lg" footer={<Button onClick={onClose}>Done</Button>}>
      <div className="small muted">POST JSON objects (or arrays) to a webhook URL and each becomes a row. Keys map to columns by name; unknown keys create new columns. Each webhook accepts up to 50,000 submissions.</div>
      {(table.webhooks ?? []).map((w: any) => (
        <div key={w.id} className="card pad col">
          <div className="row between"><b className="mono small ellipsis">{origin}/hooks/{w.token}</b><CopyButton text={`${origin}/hooks/${w.token}`} /></div>
          <div className="tiny faint">{fmtNum(w.request_count)} requests · last {ago(w.last_received_at)}</div>
          <div><Button size="sm" variant="danger" onClick={() => run(async () => { await api.del(`/tables/${table.id}/webhooks/${w.id}`); onDone(); }, 'Webhook deleted')}>Delete</Button></div>
        </div>
      ))}
      {created && <Callout tone="ok">Webhook created. Try: <code>curl -X POST {origin}/hooks/{created.token} -H "content-type: application/json" -d '{"{"}"Domain":"example.com"{"}"}'</code></Callout>}
      <div><Button variant="primary" icon="plus" loading={busy} onClick={() => run(async () => { setCreated(await api.post(`/tables/${table.id}/webhooks`)); onDone(); })}>New webhook URL</Button></div>
    </Modal>
  );
}

export function SettingsDialog({ table, onClose, onDone }: { table: any; onClose: () => void; onDone: () => void }) {
  const [s, setS] = useState({ name: table.name, description: table.description ?? '', auto_run: table.settings?.auto_run !== false, row_limit: table.settings?.row_limit ?? '', dedupe_column_id: table.settings?.dedupe_column_id ?? '' });
  const { run, busy } = useAction();
  return (
    <Modal title="Table settings" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => run(async () => { await api.patch(`/tables/${table.id}`, { name: s.name, description: s.description, settings: { auto_run: s.auto_run, row_limit: s.row_limit === '' ? null : Number(s.row_limit), dedupe_column_id: s.dedupe_column_id || null } }); onDone(); onClose(); }, 'Settings saved')}>Save</Button></>}>
      <Field label="Name"><Input value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
      <Field label="Description"><Input value={s.description} onChange={(e) => setS({ ...s, description: e.target.value })} /></Field>
      <Switch on={s.auto_run} onChange={(v) => setS({ ...s, auto_run: v })} label="Auto-run (master switch for columns set to auto-run)" />
      <Field label="Row limit" hint="Rows beyond this are rejected (your plan's limit also applies)"><Input type="number" min={1} value={s.row_limit} onChange={(e) => setS({ ...s, row_limit: e.target.value })} /></Field>
      <Field label="Always skip new rows that duplicate this column"><Select value={s.dedupe_column_id} onChange={(e) => setS({ ...s, dedupe_column_id: e.target.value })} options={[{ value: '', label: 'Off' }, ...table.columns.map((c: any) => ({ value: c.id, label: c.name }))]} /></Field>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ runs / fields / errors

export function RunsDrawer({ table, onClose }: { table: any; onClose: () => void }) {
  const { data } = useApi<any[]>(`/tables/${table.id}/runs`);
  const names = Object.fromEntries(table.columns.map((c: any) => [c.id, c.name]));
  return (
    <Drawer title="Run history" onClose={onClose}>
      {!data ? <Spinner /> : !data.length ? <div className="faint">No runs yet.</div> : (
        <div className="card">
          {data.map((r) => (
            <div key={r.id} className="list-item" style={{ alignItems: 'flex-start' }}>
              <StatusBadge status={r.status} />
              <div className="grow">
                <div className="small bold">{r.column_ids.map((c: string) => names[c] ?? c).join(', ')}</div>
                <div className="tiny faint">{fmtDate(r.created_at)} · {r.trigger} · {r.done} done · {r.failed} failed · {r.skipped} skipped of {r.total} · {fmtNum(r.spent_credits, 2)} data credits</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Drawer>
  );
}

function flattenKeys(v: any, prefix = '', out: { path: string; sample: any }[] = []) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (k.startsWith('_') && k !== '_confidence') continue;
    const p = prefix ? `${prefix}.${k}` : k;
    if (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length <= 12 && prefix.split('.').length < 2) flattenKeys(x, p, out);
    out.push({ path: p, sample: x });
  }
  return out;
}

export function FieldsDialog({ table, col, sample, onClose, onDone }: { table: any; col: any; sample: any; onClose: () => void; onDone: () => void }) {
  const keys = useMemo(() => flattenKeys(sample), [sample]);
  const existing = new Set(table.columns.filter((c: any) => c.parent_column_id === col.id).map((c: any) => c.config.path));
  const [picked, setPicked] = useState<Record<string, string>>({});
  const { run, busy } = useAction();
  const toast = useToast();
  return (
    <Modal title={`Add fields from “${col.name}” as columns`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!Object.keys(picked).length} onClick={() => run(async () => { await api.post(`/tables/${table.id}/columns/${col.id}/fields`, { fields: Object.entries(picked).map(([path, name]) => ({ path, name })) }); onDone(); onClose(); toast('Columns added'); })}>Add {Object.keys(picked).length} columns</Button></>}>
      {!keys.length ? <Callout>Run the column first; fields appear once a cell has a result.</Callout> : (
        <div className="col" style={{ gap: 4, maxHeight: 380, overflow: 'auto' }}>
          {keys.map((k) => (
            <div key={k.path} className="row">
              <Checkbox checked={k.path in picked || existing.has(k.path)} onChange={(v) => { if (existing.has(k.path)) return; const n = { ...picked }; if (v) n[k.path] = `${col.name} – ${k.path.split('.').pop()!.replace(/_/g, ' ')}`; else delete n[k.path]; setPicked(n); }} label={<span className="mono small">{k.path}</span>} />
              <span className="tiny faint ellipsis grow">{typeof k.sample === 'object' ? JSON.stringify(k.sample)?.slice(0, 60) : String(k.sample).slice(0, 60)}</span>
              {k.path in picked && <Input sm value={picked[k.path]} onChange={(e) => setPicked({ ...picked, [k.path]: e.target.value })} style={{ width: 200 }} />}
              {existing.has(k.path) && <Badge>added</Badge>}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function ErrorsDialog({ table, col, onClose, onRetry }: { table: any; col: any; onClose: () => void; onRetry: (rowIds: string[]) => void }) {
  const { data } = useApi<any[]>(`/tables/${table.id}/columns/${col.id}/errors`);
  return (
    <Modal title={`Errors in “${col.name}”`} onClose={onClose} size="lg" footer={<Button onClick={onClose}>Close</Button>}>
      {!data ? <Spinner /> : !data.length ? <Callout tone="ok">No errors in this column.</Callout> : data.map((g) => (
        <div key={g.error} className="card pad col">
          <div className="row between"><b className="small" style={{ color: 'var(--err)' }}>{g.error}</b><Badge tone="err">{g.count} rows</Badge></div>
          {/not connected|API key|Integrations/i.test(g.error) && <div className="small muted">Connect the provider under <a href="/integrations">Integrations</a>, then retry.</div>}
          {/credit|budget/i.test(g.error) && <div className="small muted">Raise the budget, then retry.</div>}
          <div><Button size="sm" icon="refresh" onClick={() => onRetry(g.row_ids)}>Retry these rows</Button></div>
        </div>
      ))}
    </Modal>
  );
}
