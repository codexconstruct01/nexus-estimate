// CRM syncs: list with run-now and last status, and the sync builder (connection, direction, object, target
// audience/table, local↔remote field mapping with per-field direction and write rules, schedule, matching).
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi, fmtNum, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Field, Switch, Seg, Badge, StatusBadge, Modal, Menu, useConfirm, useAction, Card, Empty, ErrorBox, Loading, Callout, Spinner } from '../../ui.tsx';
import { type Entity, useRecordFields, useCapabilityConnections } from './shared.tsx';

const DIRECTION_LABEL: Record<string, string> = { import: 'Import from CRM', export: 'Export to CRM', two_way: 'Two-way' };
const TARGET_LABEL: Record<string, string> = { audience_people: 'People', audience_companies: 'Companies', table: 'Table' };
const SCHEDULES = [
  { value: '', label: 'Manual only' },
  { value: '0 * * * *', label: 'Every hour' },
  { value: '0 */6 * * *', label: 'Every 6 hours' },
  { value: '0 6 * * *', label: 'Daily at 06:00' },
  { value: '0 6 * * 1', label: 'Weekly, Monday 06:00' },
];
const CORE_LOCAL: Record<Entity, string[]> = { people: ['email', 'full_name', 'first_name', 'last_name', 'title', 'linkedin_url'], companies: ['name', 'domain'] };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function SyncsTab() {
  const { can } = useApp();
  const syncs = useApi<any[]>('/integrations/syncs');
  const crm = useCapabilityConnections('crm');
  const audiences = useApi<any[]>('/audiences');
  const tree = useApi<any>('/tree');
  const [edit, setEdit] = useState<any>(null);
  const confirm = useConfirm();
  const { run } = useAction();
  const tables = (tree.data?.workbooks ?? []).flatMap((w: any) => w.tables.map((t: any) => ({ ...t, workbook: w.name })));
  const targetName = (s: any) => (s.target_type === 'table' ? tables.find((t: any) => t.id === s.target_id)?.name : (audiences.data ?? []).find((a) => a.id === s.target_id)?.name) ?? (s.target_id ? s.target_id : s.target_type === 'table' ? '—' : `All ${TARGET_LABEL[s.target_type].toLowerCase()}`);
  const runNow = async (s: any) => {
    if (await run(() => api.post(`/integrations/syncs/${s.id}/run`), 'Sync queued')) {
      setTimeout(syncs.reload, 2500);
      setTimeout(syncs.reload, 8000);
    }
  };
  const toggle = async (s: any) => {
    const body = { name: s.name, credential_id: s.credential_id, direction: s.direction, object: s.object, target_type: s.target_type, target_id: s.target_id, mapping: s.mapping, options: s.options, enabled: !s.enabled };
    if (await run(() => api.put(`/integrations/syncs/${s.id}`, body), s.enabled ? 'Sync paused' : 'Sync enabled')) syncs.reload();
  };
  const remove = async (s: any) => {
    if (!(await confirm({ title: `Delete “${s.name}”?`, body: 'Its schedule is removed. Records already imported or exported are not changed.', confirmLabel: 'Delete sync', danger: true }))) return;
    if (await run(() => api.del(`/integrations/syncs/${s.id}`), 'Sync deleted')) syncs.reload();
  };
  return (
    <Card pad={false} title="CRM syncs" actions={<><Button size="sm" variant="ghost" icon="refresh" onClick={syncs.reload}>Refresh</Button>{can('editor') && <Button size="sm" variant="primary" icon="plus" onClick={() => setEdit({})} disabled={!crm.list.length}>New sync</Button>}</>}>
      {!crm.loading && !crm.list.length && (
        <div style={{ padding: 12 }}><Callout tone="info">Connect HubSpot, Salesforce, Pipedrive or Close to import contacts and companies, or write enriched fields back. <Link to="/integrations?category=crm">Connect a CRM</Link></Callout></div>
      )}
      {syncs.error ? <div style={{ padding: 12 }}><ErrorBox error={syncs.error} onRetry={syncs.reload} /></div> : !syncs.data ? <Loading /> : !syncs.data.length ? (
        <Empty icon="refresh" title="No syncs yet">Syncs run on a schedule or on demand. Imports deduplicate into your records; exports match CRM records and respect per-field write rules.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="list">
            <thead><tr><th>Sync</th><th>Direction</th><th>Target</th><th>Schedule</th><th>Last run</th><th>Result</th><th /></tr></thead>
            <tbody>
              {syncs.data.map((s) => {
                const st = s.last_stats ?? {};
                return (
                  <tr key={s.id}>
                    <td style={{ maxWidth: 240 }}>
                      <div className="bold ellipsis">{s.name}</div>
                      <div className="tiny faint">{crm.providers.get(s.provider)?.name ?? s.provider} · {s.object}{!s.enabled ? ' · paused' : ''}</div>
                    </td>
                    <td><Badge tone={s.direction === 'export' ? 'warn' : s.direction === 'two_way' ? 'violet' : 'info'}>{DIRECTION_LABEL[s.direction] ?? s.direction}</Badge></td>
                    <td className="small">{TARGET_LABEL[s.target_type]}: {targetName(s)}</td>
                    <td className="small mono">{s.options?.schedule || <span className="faint">manual</span>}</td>
                    <td className="nowrap"><StatusBadge status={s.last_status ?? 'never run'} /><div className="tiny faint">{s.last_run_at ? ago(s.last_run_at) : ''}</div></td>
                    <td className="tiny" style={{ maxWidth: 260 }}>
                      {st.error ? <span style={{ color: 'var(--err)' }} title={st.error}>{String(st.error).slice(0, 120)}</span> : s.last_run_at ? ['created', 'updated', 'imported', 'skipped', 'errors'].filter((k) => st[k]).map((k) => `${fmtNum(st[k])} ${k}`).join(' · ') || 'no changes' : ''}
                    </td>
                    <td className="right nowrap">
                      {can('editor') && (
                        <>
                          <Button size="sm" icon="play" onClick={() => runNow(s)} disabled={!s.enabled || s.last_status === 'running'}>Run</Button>
                          <Menu align="right" trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label="Sync actions" />} items={[{ label: 'Edit', icon: 'edit', onClick: () => setEdit(s) }, { label: s.enabled ? 'Pause' : 'Enable', icon: s.enabled ? 'pause' : 'play', onClick: () => toggle(s) }, 'sep', { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(s) }]} />
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {edit && <SyncEditor sync={edit.id ? edit : null} crm={crm} audiences={audiences.data ?? []} tables={tables} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); syncs.reload(); }} />}
    </Card>
  );
}

function SyncEditor({ sync, crm, audiences, tables, onClose, onSaved }: { sync: any | null; crm: any; audiences: any[]; tables: any[]; onClose: () => void; onSaved: () => void }) {
  const tz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();
  const [name, setName] = useState<string>(sync?.name ?? '');
  const [cred, setCred] = useState<string>(sync?.credential_id ?? crm.list[0]?.id ?? '');
  const [direction, setDirection] = useState<'import' | 'export' | 'two_way'>(sync?.direction ?? 'import');
  const [object, setObject] = useState<string>(sync?.object ?? 'contacts');
  const [targetType, setTargetType] = useState<string>(sync?.target_type ?? 'audience_people');
  const [targetId, setTargetId] = useState<string>(sync?.target_id ?? '');
  const [mapping, setMapping] = useState<any[]>(sync?.mapping ?? []);
  const [schedule, setSchedule] = useState<string>(sync?.options?.schedule ?? '');
  const [timezone, setTimezone] = useState<string>(sync?.options?.timezone ?? tz);
  const [createNew, setCreateNew] = useState<boolean>(sync?.options?.create_new !== false);
  const [matchLocal, setMatchLocal] = useState<string>(sync?.options?.match_local ?? '');
  const [matchRemote, setMatchRemote] = useState<string>(sync?.options?.match_remote ?? '');
  const [maxPages, setMaxPages] = useState<string>(sync?.options?.max_pages ? String(sync.options.max_pages) : '');
  const [enabled, setEnabled] = useState<boolean>(sync ? !!sync.enabled : true);
  const { run, busy } = useAction();
  const entity: Entity | null = targetType === 'audience_people' ? 'people' : targetType === 'audience_companies' ? 'companies' : null;
  const fields = useRecordFields(entity);
  const remote = useApi<any[]>(cred && object ? `/integrations/connections/${cred}/fields?object=${encodeURIComponent(object)}` : null);
  const table = useApi<any>(targetType === 'table' && targetId ? `/tables/${targetId}` : null);
  const localKeys: string[] = entity ? [...new Set([...CORE_LOCAL[entity], ...fields.keys.filter((k) => !k.startsWith('company.') && !['company_id', 'owner_user_id', 'created_at', 'updated_at'].includes(k))])] : (table.data?.columns ?? []).map((c: any) => c.name);
  const remoteFields: any[] = remote.data ?? [];
  const defaultDir = direction === 'import' ? 'in' : direction === 'export' ? 'out' : 'both';
  const setRow = (i: number, patch: any) => setMapping((m) => m.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  useEffect(() => {
    if (sync) return;
    setTargetType(object === 'companies' ? 'audience_companies' : object === 'deals' ? 'table' : 'audience_people');
    setTargetId('');
  }, [object]);
  const suggest = () => {
    const have = new Set(mapping.map((m) => `${m.local}→${m.remote}`));
    const add: any[] = [];
    for (const l of localKeys) {
      const r = remoteFields.find((f) => norm(f.key) === norm(l) || norm(f.label ?? '') === norm(l));
      if (r && !have.has(`${l}→${r.key}`) && !mapping.some((m) => m.local === l)) add.push({ local: l, remote: r.key, direction: defaultDir, write_rule: 'if_empty' });
    }
    setMapping((m) => [...m, ...add]);
  };
  const save = async () => {
    const rows = mapping.filter((m) => m.local.trim() && m.remote.trim()).map((m) => ({ local: m.local.trim(), remote: m.remote.trim(), direction: m.direction, ...(m.direction !== 'in' ? { write_rule: m.write_rule ?? 'always' } : {}) }));
    const options: any = { ...(schedule.trim() ? { schedule: schedule.trim(), timezone: timezone.trim() || 'UTC' } : {}), create_new: createNew, ...(matchLocal.trim() ? { match_local: matchLocal.trim() } : {}), ...(matchRemote.trim() ? { match_remote: matchRemote.trim() } : {}), ...(maxPages ? { max_pages: Math.max(1, Math.min(500, Number(maxPages) || 50)) } : {}) };
    const body = { name: name.trim(), credential_id: cred, direction, object, target_type: targetType, target_id: targetId || null, mapping: rows, options, enabled };
    const r = await run(() => (sync ? api.put(`/integrations/syncs/${sync.id}`, body) : api.post('/integrations/syncs', body)), sync ? 'Sync saved' : 'Sync created');
    if (r) onSaved();
  };
  const exportsSomething = direction !== 'import';
  const outbound = mapping.filter((m) => m.direction !== 'in' && m.write_rule !== 'never' && m.local && m.remote).length;
  const valid = name.trim() && cred && (targetType !== 'table' || targetId) && (!exportsSomething || outbound > 0);
  return (
    <Modal title={sync ? `Edit ${sync.name}` : 'New CRM sync'} size="xl" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!valid} onClick={save}>{sync ? 'Save sync' : 'Create sync'}</Button></>}>
      <div className="grid cols-3">
        <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="HubSpot contacts → People" maxLength={120} /></Field>
        <Field label="Connection" hint={sync ? 'The connection of an existing sync cannot be changed.' : undefined}>
          <Select value={cred} disabled={!!sync} onChange={(e) => setCred(e.target.value)} placeholder="Choose a CRM connection" options={crm.list.map((c: any) => ({ value: c.id, label: `${crm.providers.get(c.provider)?.name ?? c.provider} · ${c.label}${c.status === 'invalid' ? ' (invalid)' : ''}` }))} />
        </Field>
        <Field label="CRM object" hint="Supported objects differ per CRM; unsupported ones are rejected on save.">
          <Select value={object} onChange={(e) => setObject(e.target.value)} options={[{ value: 'contacts', label: 'Contacts' }, { value: 'leads', label: 'Leads' }, { value: 'companies', label: 'Companies / accounts' }, { value: 'deals', label: 'Deals / opportunities' }]} />
        </Field>
      </div>
      <Field label="Direction">
        <Seg value={direction} onChange={setDirection} options={[{ value: 'import', label: 'Import (CRM → Nexus)' }, { value: 'export', label: 'Export (Nexus → CRM)' }, { value: 'two_way', label: 'Two-way' }]} />
      </Field>
      <div className="grid cols-2">
        <Field label={direction === 'import' ? 'Import into' : direction === 'export' ? 'Export from' : 'Sync with'}>
          <Select value={targetType} onChange={(e) => { setTargetType(e.target.value); setTargetId(''); }} options={[{ value: 'audience_people', label: 'People records' }, { value: 'audience_companies', label: 'Company records' }, { value: 'table', label: 'A table' }]} />
        </Field>
        {targetType === 'table' ? (
          <Field label="Table">
            <Select value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder="Choose a table" options={tables.map((t) => ({ value: t.id, label: `${t.workbook} / ${t.name}` }))} />
          </Field>
        ) : (
          <Field label="Audience (optional)" hint={direction === 'import' ? 'Imported records are also added to this audience.' : 'Only members of this audience are exported.'}>
            <Select value={targetId} onChange={(e) => setTargetId(e.target.value)} options={[{ value: '', label: `All ${entity === 'companies' ? 'company' : 'people'} records` }, ...audiences.filter((a) => a.entity === entity).map((a) => ({ value: a.id, label: `${a.name} (${fmtNum(a.member_count)})` }))]} />
          </Field>
        )}
      </div>

      <Card title="Field mapping" actions={<><Button size="sm" variant="ghost" icon="sparkle" onClick={suggest} disabled={!remoteFields.length || !localKeys.length}>Suggest</Button><Button size="sm" icon="plus" onClick={() => setMapping((m) => [...m, { local: '', remote: '', direction: defaultDir, write_rule: 'if_empty' }])}>Add field</Button></>}>
        <div className="col">
          {remote.error ? <ErrorBox error={remote.error} onRetry={remote.reload} /> : remote.loading ? <div className="small faint row"><Spinner /> Loading CRM fields…</div> : cred && <div className="tiny faint">{fmtNum(remoteFields.length)} {object} fields available from the CRM.</div>}
          {direction === 'import' && !mapping.length && <div className="small muted">Without a mapping, every CRM property is imported as-is.</div>}
          {mapping.map((m, i) => (
            <div key={i} className="row wrap" style={{ gap: 6 }}>
              <div style={{ flex: '1 1 160px' }}><Input sm placeholder="Nexus field" value={m.local} list="sync-local" onChange={(e) => setRow(i, { local: e.target.value })} aria-label="Nexus field" /></div>
              <div style={{ width: 130 }}><Select sm value={m.direction} onChange={(e) => setRow(i, { direction: e.target.value })} aria-label="Direction" options={[{ value: 'in', label: '← from CRM' }, { value: 'out', label: '→ to CRM' }, { value: 'both', label: '↔ both ways' }]} /></div>
              <div style={{ flex: '1 1 160px' }}><Input sm placeholder="CRM property" value={m.remote} list="sync-remote" onChange={(e) => setRow(i, { remote: e.target.value })} aria-label="CRM property" /></div>
              <div style={{ width: 160 }}>
                {m.direction !== 'in' ? <Select sm value={m.write_rule ?? 'always'} onChange={(e) => setRow(i, { write_rule: e.target.value })} aria-label="Write rule" options={[{ value: 'always', label: 'Always overwrite' }, { value: 'if_empty', label: 'Only if CRM is empty' }, { value: 'never', label: 'Never write' }]} /> : <span className="tiny faint">read only</span>}
              </div>
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setMapping((x) => x.filter((_, j) => j !== i))} aria-label="Remove mapping" />
            </div>
          ))}
          <datalist id="sync-local">{localKeys.map((k) => <option key={k} value={k} />)}</datalist>
          <datalist id="sync-remote">{remoteFields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</datalist>
          {exportsSomething && !outbound && <Callout tone="warn">Map at least one field to write to the CRM (direction → or ↔, rule other than “never”).</Callout>}
          {direction !== 'export' && mapping.some((m) => m.direction === 'out') && <div className="tiny faint">“→ to CRM” rows are ignored on import.</div>}
        </div>
      </Card>

      <div className="grid cols-3">
        <Field label="Schedule (cron)" hint="Leave empty to run only when you click Run.">
          <div className="col" style={{ gap: 4 }}>
            <Select sm value={SCHEDULES.some((s) => s.value === schedule) ? schedule : 'custom'} onChange={(e) => e.target.value !== 'custom' && setSchedule(e.target.value)} options={[...SCHEDULES, { value: 'custom', label: 'Custom cron…' }]} />
            <Input sm className="code" value={schedule} onChange={(e) => setSchedule(e.target.value)} placeholder="m h dom mon dow" />
          </div>
        </Field>
        <Field label="Timezone"><Input value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="UTC" /></Field>
        {direction !== 'export' ? <Field label="Max pages per run" hint="100 records per page; default 50."><Input type="number" min={1} max={500} value={maxPages} onChange={(e) => setMaxPages(e.target.value)} placeholder="50" /></Field> : <div />}
      </div>
      {exportsSomething && (
        <div className="grid cols-3">
          <Field label="Match on Nexus field" hint={`Default: ${object === 'companies' ? 'domain' : 'email'}`}><Input value={matchLocal} list="sync-local" onChange={(e) => setMatchLocal(e.target.value)} placeholder={object === 'companies' ? 'domain' : 'email'} /></Field>
          <Field label="…against CRM property" hint={`Default: ${object === 'companies' ? 'domain' : 'email'}`}><Input value={matchRemote} list="sync-remote" onChange={(e) => setMatchRemote(e.target.value)} placeholder={object === 'companies' ? 'domain' : 'email'} /></Field>
          <Field label="Unmatched records"><Switch on={createNew} onChange={setCreateNew} label={createNew ? 'Create them in the CRM' : 'Skip them'} /></Field>
        </div>
      )}
      <Switch on={enabled} onChange={setEnabled} label={enabled ? 'Enabled' : 'Paused (schedule does not run)'} />
      {sync?.last_run_at && <div className="tiny faint">Last run {fmtDate(sync.last_run_at)} · <StatusBadge status={sync.last_status} /></div>}
    </Modal>
  );
}
