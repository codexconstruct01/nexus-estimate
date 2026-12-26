// Reusable functions: list, and an editor for typed inputs, ordered steps (formula, enrichment, waterfall, AI,
// agent, HTTP, nested function) with run conditions, outputs, tests with per-step results, publishing with notes,
// version history and dependents.
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useApi, fmtNum, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Textarea, Field, Switch, Checkbox, Modal, Menu, Badge, StatusBadge, Card, Empty, ErrorBox, Loading, JsonView, Icon, TemplateInput, Callout, useToast, useConfirm } from '../../ui.tsx';
import { useShared, useProviders, invalidate, IDENT, AiError } from './common.tsx';
import { EnrichForm, WaterfallForm, AiForm, AgentForm, HttpForm, FunctionCallForm } from './forms.tsx';
import { PublishTemplateModal } from './templates.tsx';

const STEP_TYPES = [
  { value: 'formula', label: 'Formula', icon: 'code' },
  { value: 'enrichment', label: 'Enrichment', icon: 'sparkle' },
  { value: 'waterfall', label: 'Waterfall', icon: 'waterfall' },
  { value: 'ai', label: 'AI prompt', icon: 'sparkle' },
  { value: 'agent', label: 'Research agent', icon: 'bot' },
  { value: 'http', label: 'HTTP request', icon: 'globe' },
  { value: 'function', label: 'Function', icon: 'fn' },
];
const INPUT_TYPES = ['text', 'number', 'boolean', 'email', 'url', 'json', 'array'];

const STEP_DEFAULTS: Record<string, any> = {
  formula: { expression: '' },
  enrichment: { inputs: {} },
  waterfall: { target: 'work_email', steps: [] },
  ai: { prompt: '', output: 'text' },
  agent: { prompt: '', output_fields: [{ key: 'answer', type: 'string' }] },
  http: { method: 'GET', url: '' },
  function: { version: 'latest', inputs: {} },
};

const BLANK_DRAFT = { inputs: [{ key: 'domain', label: 'Domain', type: 'text', required: true }], steps: [], outputs: [{ key: 'domain', value: '{{inputs.domain}}' }] };

// ------------------------------------------------------------------------------------------------ list

export function FunctionsPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useSearchParams();
  const list = useApi<any[]>('/functions');
  const [q, setQ] = useState('');
  const [share, setShare] = useState<any>(null);
  const creating = search.get('new') === '1';
  const remove = async (f: any) => {
    if (!(await confirm({ title: `Delete “${f.name}”?`, body: 'All versions are deleted. Deleting is blocked while table columns or workflows use the function.', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api.del(`/functions/${f.id}`);
      invalidate('/functions');
      toast('Function deleted');
      list.reload();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };
  const all = list.data ?? [];
  const shown = all.filter((f) => !q || `${f.name} ${f.description}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Functions</h1>
          <div className="sub">Reusable, versioned pipelines with typed inputs and outputs. Use them as table columns or workflow steps; callers on “latest” pick up each published version.</div>
        </div>
        {can('editor') && <Button variant="primary" icon="plus" onClick={() => setSearch({ new: '1' })}>New function</Button>}
      </div>
      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {list.data && !all.length && (
        <div className="card">
          <Empty icon="fn" title="No functions yet" action={can('editor') ? <Button variant="primary" onClick={() => setSearch({ new: '1' })}>Create a function</Button> : undefined}>
            Package a multi-step enrichment (normalize → look up → research) once and reuse it across tables and workflows.
          </Empty>
        </div>
      )}
      {all.length > 0 && (
        <>
          <div className="row mb" style={{ justifyContent: 'flex-end' }}>
            <div style={{ width: 260, maxWidth: '100%' }}><Input placeholder="Search functions…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          </div>
          <div className="card table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th>Function</th>
                  <th>Version</th>
                  <th className="hide-sm">Inputs</th>
                  <th className="hide-sm">Steps</th>
                  <th className="hide-sm">Outputs</th>
                  <th className="hide-sm">Updated</th>
                  <th style={{ width: 40 }} />
                </tr>
              </thead>
              <tbody>
                {shown.map((f) => (
                  <tr key={f.id} className="click" onClick={() => nav(`/functions/${f.id}`)}>
                    <td style={{ maxWidth: 380 }}>
                      <div className="bold ellipsis">{f.name}</div>
                      {f.description && <div className="tiny faint ellipsis">{f.description}</div>}
                    </td>
                    <td>{f.published_version ? <Badge tone="ok">v{f.published_version}</Badge> : <Badge tone="warn">unpublished</Badge>}</td>
                    <td className="hide-sm small">{(f.draft?.inputs ?? []).map((i: any) => i.key).join(', ') || <span className="faint">none</span>}</td>
                    <td className="hide-sm small">{fmtNum((f.draft?.steps ?? []).length)}</td>
                    <td className="hide-sm small">{(f.draft?.outputs ?? []).map((o: any) => o.key).join(', ')}</td>
                    <td className="hide-sm small" title={fmtDate(f.updated_at)}>{ago(f.updated_at)}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <Menu
                        align="right"
                        trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label={`Actions for ${f.name}`} />}
                        items={[
                          { label: 'Open', icon: 'edit', onClick: () => nav(`/functions/${f.id}`) },
                          ...(can('admin') ? [{ label: 'Share as template', icon: 'layers', onClick: () => setShare(f) }] : []),
                          ...(can('editor') ? ['sep' as const, { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(f) }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={7} className="faint small" style={{ textAlign: 'center', padding: 24 }}>No functions match.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      {creating && can('editor') && <CreateFunctionModal onClose={() => setSearch({}, { replace: true })} onCreated={(id) => nav(`/functions/${id}`)} />}
      {share && <PublishTemplateModal kind="function" sourceId={share.id} defaultName={share.name} defaultDescription={share.description} onClose={() => setShare(null)} />}
    </div>
  );
}

function CreateFunctionModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const tpls = useShared<any>('/templates');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tpl, setTpl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const list: any[] = tpls.data?.functions ?? [];
  const chosen = list.find((t) => t.id === tpl);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      let id: string;
      if (tpl) {
        id = (await api.post('/templates/install', { kind: 'function', id: tpl })).id;
        if (name.trim() || description.trim()) await api.put(`/functions/${id}`, { ...(name.trim() ? { name: name.trim() } : {}), ...(description.trim() ? { description: description.trim() } : {}) });
      } else {
        id = (await api.post('/functions', { name: name.trim() || 'Untitled function', description: description.trim() || undefined, draft: BLANK_DRAFT })).id;
      }
      invalidate('/functions');
      onCreated(id);
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="New function" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}>Create function</Button></>}>
      <Field label="Name">
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={chosen?.name ?? 'e.g. Domain → company basics'} maxLength={120} />
      </Field>
      <Field label="Description">
        <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
      </Field>
      <Field label="Start from">
        <div className="col" style={{ gap: 6 }}>
          <button type="button" className={`auto-pick ${!tpl ? 'on' : ''}`} onClick={() => setTpl('')}>
            <span className="bold">Blank</span>
            <span className="small muted">One input (domain) and one output; add steps in the editor.</span>
          </button>
          {list.map((t) => (
            <button key={t.id} type="button" className={`auto-pick ${tpl === t.id ? 'on' : ''}`} onClick={() => setTpl(t.id)}>
              <span className="bold">{t.name}</span>
              <span className="small muted">{t.description}</span>
            </button>
          ))}
        </div>
      </Field>
      {error && <ErrorBox error={error} />}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ editor

export function FunctionEditorPage() {
  const { id } = useParams();
  const f = useApi<any>(`/functions/${id}`);
  if (f.error) return <div className="page"><ErrorBox error={f.error} onRetry={f.reload} /><div className="mt"><Link to="/functions">← All functions</Link></div></div>;
  if (!f.data || f.data.id !== id) return <Loading />;
  return <FunctionEditor key={id} initial={f.data} reload={f.reload} />;
}

function stepSuggestions(draft: any, upto: number, providers: any[], agents: any[], functions: any[]) {
  const out: string[] = [];
  for (const i of draft.inputs ?? []) if (i.key) out.push(`inputs.${i.key}`, i.key);
  for (const s of (draft.steps ?? []).slice(0, upto)) {
    if (!s.id) continue;
    out.push(`steps.${s.id}`);
    const c = s.config ?? {};
    let keys: string[] = [];
    if (s.type === 'enrichment') keys = (providers.find((p) => p.id === c.provider)?.operations?.find((o: any) => o.id === c.operation)?.outputs ?? []).map((o: any) => o.key);
    if (s.type === 'ai' && c.output === 'json') keys = (c.fields ?? []).map((x: any) => x.key);
    if (s.type === 'agent') {
      const a = c.agent_id ? agents.find((x) => x.id === c.agent_id) : null;
      keys = [...(((a ? (a.published_config ?? a.config)?.output_fields : c.output_fields) ?? []).map((x: any) => x.key)), '_confidence', '_sources'];
    }
    if (s.type === 'http') keys = (c.extract ?? []).map((x: any) => x.key);
    if (s.type === 'function') keys = (functions.find((x) => x.id === c.function_id)?.draft?.outputs ?? []).map((o: any) => o.key);
    for (const k of keys) if (k) out.push(`steps.${s.id}.${k}`);
  }
  return [...new Set(out)];
}

function FunctionEditor({ initial, reload }: { initial: any; reload: () => void }) {
  const { can } = useApp();
  const canEdit = can('editor');
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [server, setServer] = useState<any>(initial);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? '');
  const [draft, setDraft] = useState<any>(() => ({ inputs: initial.draft?.inputs ?? [], steps: initial.draft?.steps ?? [], outputs: initial.draft?.outputs ?? [] }));
  const [busy, setBusy] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<any>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [testVersion, setTestVersion] = useState<string>('draft');
  const { providers } = useProviders();
  const agents = useShared<any[]>('/agents');
  const functions = useShared<any[]>('/functions');
  const id = server.id;
  const dirty = JSON.stringify(draft) !== JSON.stringify({ inputs: server.draft?.inputs ?? [], steps: server.draft?.steps ?? [], outputs: server.draft?.outputs ?? [] }) || name !== server.name || description !== (server.description ?? '');

  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => dirty && e.preventDefault();
    window.addEventListener('beforeunload', before);
    return () => window.removeEventListener('beforeunload', before);
  }, [dirty]);

  const save = async () => {
    setSaveError(null);
    try {
      const r = await api.put(`/functions/${id}`, { name: name.trim() || server.name, description, draft });
      setServer((s: any) => ({ ...s, ...r }));
      invalidate('/functions');
      return r;
    } catch (e: any) {
      setSaveError(e);
      throw e;
    }
  };
  const doSave = async () => {
    setBusy('save');
    try {
      await save();
      toast('Draft saved');
    } catch {
      /* shown inline */
    } finally {
      setBusy(null);
    }
  };
  const ensureSaved = async () => {
    if (dirty) await save();
  };
  const refresh = async () => {
    const r = await api.get(`/functions/${id}`);
    setServer(r);
    return r;
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete “${server.name}”?`, body: 'All versions are deleted. Deleting is blocked while columns or workflows use the function.', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api.del(`/functions/${id}`);
      invalidate('/functions');
      toast('Function deleted');
      nav('/functions');
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  // Stable React keys per step (ids are editable, so they cannot be keys).
  const [keys, setKeys] = useState<string[]>(() => (initial.draft?.steps ?? []).map((_: any, i: number) => `k${i}`));
  const newKey = () => `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const setInputs = (inputs: any[]) => setDraft((d: any) => ({ ...d, inputs }));
  const setSteps = (steps: any[]) => setDraft((d: any) => ({ ...d, steps }));
  const setOutputs = (outputs: any[]) => setDraft((d: any) => ({ ...d, outputs }));
  const addStep = (type: string) => {
    const taken = new Set(draft.steps.map((s: any) => s.id));
    let n = draft.steps.length + 1;
    while (taken.has(`${type}_${n}`)) n++;
    setSteps([...draft.steps, { id: `${type}_${n}`, type, config: structuredClone(STEP_DEFAULTS[type] ?? {}) }]);
    setKeys((k) => [...k, newKey()]);
  };
  const reorder = <T,>(arr: T[], i: number, d: number) => {
    const next = [...arr];
    const [s] = next.splice(i, 1);
    next.splice(i + d, 0, s);
    return next;
  };
  const moveStep = (i: number, d: number) => {
    setSteps(reorder(draft.steps, i, d));
    setKeys((k) => reorder(k, i, d));
  };
  const removeStep = (i: number) => {
    setSteps(draft.steps.filter((_: any, j: number) => j !== i));
    setKeys((k) => k.filter((_, j) => j !== i));
  };
  const outSuggest = useMemo(() => stepSuggestions(draft, draft.steps.length, providers, agents.data ?? [], functions.data ?? []), [draft, providers, agents.data, functions.data]);

  return (
    <div className="page wide">
      <div className="page-head">
        <div className="col" style={{ gap: 4, minWidth: 0, flex: 1 }}>
          <div className="row wrap">
            <Link to="/functions" className="btn ghost icon" aria-label="All functions"><Icon name="chevLeft" /></Link>
            <Icon name="fn" />
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} style={{ fontWeight: 600, fontSize: 16, maxWidth: 420 }} aria-label="Function name" />
            {server.published_version ? <Badge tone="ok">v{server.published_version} live</Badge> : <Badge tone="warn">unpublished</Badge>}
            {dirty && <Badge tone="info">unsaved</Badge>}
          </div>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} disabled={!canEdit} placeholder="Description" style={{ maxWidth: 720 }} aria-label="Description" />
        </div>
        {canEdit && (
          <div className="row wrap">
            <Button onClick={doSave} disabled={!dirty} loading={busy === 'save'}>Save draft</Button>
            <Button variant="primary" icon="upload" onClick={() => setPublishOpen(true)}>Publish</Button>
            <Menu align="right" trigger={(open) => <Button variant="ghost" iconOnly icon="more" onClick={open} aria-label="More" />} items={[{ label: 'Delete function', icon: 'trash', danger: true, onClick: remove }]} />
          </div>
        )}
      </div>
      {saveError && <div className="mb"><ErrorBox error={saveError} /></div>}
      <div className="auto-split">
        <fieldset className="auto-fieldset" disabled={!canEdit} style={{ gap: 12 }}>
          <Card title="Inputs" actions={<span className="tiny faint">Reference as {'{{inputs.key}}'} or {'{{key}}'}</span>}>
            <InputsEditor value={draft.inputs} onChange={setInputs} />
          </Card>
          <Card title={`Steps (${draft.steps.length})`} actions={canEdit ? <Menu align="right" trigger={(open) => <Button size="sm" icon="plus" onClick={open}>Add step</Button>} items={STEP_TYPES.map((t) => ({ label: t.label, icon: t.icon, onClick: () => addStep(t.value) }))} /> : undefined}>
            <div className="col" style={{ gap: 10 }}>
              {!draft.steps.length && <div className="small faint">Steps run in order. Each step's value is available to later steps and outputs as {'{{steps.<id>}}'}.</div>}
              {draft.steps.map((s: any, i: number) => (
                <StepEditor
                  key={keys[i] ?? i}
                  step={s}
                  index={i}
                  count={draft.steps.length}
                  selfId={id}
                  duplicateId={draft.steps.some((x: any, j: number) => j !== i && x.id === s.id)}
                  suggestions={stepSuggestions(draft, i, providers, agents.data ?? [], functions.data ?? [])}
                  onChange={(p) => setSteps(draft.steps.map((x: any, j: number) => (j === i ? { ...x, ...p } : x)))}
                  onMove={(d) => moveStep(i, d)}
                  onRemove={() => removeStep(i)}
                />
              ))}
            </div>
          </Card>
          <Card title="Outputs" actions={<span className="tiny faint">Template ({'{{steps.x.y}}'}) or formula</span>}>
            <OutputsEditor value={draft.outputs} onChange={setOutputs} suggestions={outSuggest} />
          </Card>
        </fieldset>
        <div className="col" style={{ gap: 12 }}>
          <TestCard fn={server} draft={draft} version={testVersion} onVersion={setTestVersion} ensureSaved={ensureSaved} canEdit={canEdit} />
          <Card title="Versions" pad={false}>
            {!server.versions?.length && <div className="small faint" style={{ padding: 14 }}>Not published yet. Publishing creates an immutable version; pinned callers keep their version.</div>}
            {(server.versions ?? []).map((v: any) => (
              <div key={v.id} className="list-item">
                <div className="grow">
                  <div className="row"><b>v{v.version}</b>{v.version === server.published_version && <Badge tone="ok">latest</Badge>}</div>
                  {v.notes && <div className="small muted">{v.notes}</div>}
                  <div className="tiny faint">{fmtDate(v.created_at)}</div>
                </div>
                {canEdit && <Button size="sm" variant="ghost" icon="play" onClick={() => setTestVersion(String(v.version))}>Test</Button>}
              </div>
            ))}
          </Card>
          <DependentsCard deps={server.dependents} />
        </div>
      </div>
      {publishOpen && (
        <PublishFunctionModal
          fn={server}
          dirty={dirty}
          onClose={() => setPublishOpen(false)}
          onPublish={async (notes) => {
            await ensureSaved();
            const r = await api.post(`/functions/${id}/publish`, { notes });
            await refresh();
            invalidate('/functions');
            toast(`Published version ${r.version}`);
            setPublishOpen(false);
          }}
        />
      )}
    </div>
  );
}

function InputsEditor({ value, onChange }: { value: any[]; onChange: (v: any[]) => void }) {
  const set = (i: number, p: any) => onChange(value.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="auto-rows">
      {value.map((inp, i) => (
        <div key={i} className="auto-row">
          <div style={{ width: 130 }}><Input sm placeholder="key" value={inp.key} onChange={(e) => set(i, { key: e.target.value.replace(/\s+/g, '_') })} style={{ borderColor: inp.key && !IDENT.test(inp.key) ? 'var(--err)' : undefined }} /></div>
          <div style={{ width: 140 }}><Input sm placeholder="label" value={inp.label ?? ''} onChange={(e) => set(i, { label: e.target.value || undefined })} /></div>
          <div style={{ width: 96 }}><Select sm value={inp.type ?? 'text'} options={INPUT_TYPES} onChange={(e) => set(i, { type: e.target.value })} /></div>
          <div className="grow"><Input sm placeholder="description" value={inp.description ?? ''} onChange={(e) => set(i, { description: e.target.value || undefined })} /></div>
          <Checkbox checked={!!inp.required} onChange={(c) => set(i, { required: c || undefined })} label={<span className="small">required</span>} />
          <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove input" />
        </div>
      ))}
      <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...value, { key: `input_${value.length + 1}`, type: 'text' }])}>Add input</Button></div>
    </div>
  );
}

function OutputsEditor({ value, onChange, suggestions }: { value: any[]; onChange: (v: any[]) => void; suggestions: string[] }) {
  const set = (i: number, p: any) => onChange(value.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="auto-rows">
      {value.map((o, i) => (
        <div key={i} className="auto-step">
          <div className="sb" style={{ gap: 8 }}>
            <div className="auto-row">
              <div style={{ width: 140 }}><Input sm placeholder="key" value={o.key} onChange={(e) => set(i, { key: e.target.value.replace(/\s+/g, '_') })} /></div>
              <div className="grow"><Input sm placeholder="label" value={o.label ?? ''} onChange={(e) => set(i, { label: e.target.value || undefined })} /></div>
              <div style={{ width: 96 }}><Select sm value={o.type ?? 'text'} options={INPUT_TYPES} onChange={(e) => set(i, { type: e.target.value })} /></div>
              <Button size="sm" variant="ghost" iconOnly icon="x" disabled={value.length <= 1} onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove output" title={value.length <= 1 ? 'A function needs at least one output' : 'Remove output'} />
            </div>
            <TemplateInput code value={o.value ?? ''} onChange={(v) => set(i, { value: v })} suggestions={suggestions} placeholder="{{steps.site.name}} or LOWER(inputs.domain)" />
          </div>
        </div>
      ))}
      <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...value, { key: `output_${value.length + 1}`, value: '' }])}>Add output</Button></div>
    </div>
  );
}

function StepEditor({ step, index, count, selfId, duplicateId, suggestions, onChange, onMove, onRemove }: { step: any; index: number; count: number; selfId: string; duplicateId: boolean; suggestions: string[]; onChange: (p: any) => void; onMove: (d: number) => void; onRemove: () => void }) {
  const [open, setOpen] = useState(true);
  const cfg = step.config ?? {};
  const setCfg = (p: any) => onChange({ config: { ...cfg, ...p } });
  const fp = { config: cfg, onChange: setCfg, suggestions };
  const t = STEP_TYPES.find((x) => x.value === step.type);
  const idErr = !IDENT.test(step.id ?? '') ? 'Use letters, digits and underscores' : duplicateId ? 'Duplicate step id' : null;
  return (
    <div className="auto-step">
      <div className="sh">
        <span className="badge">{index + 1}</span>
        <Button size="sm" variant="ghost" iconOnly icon={open ? 'chevDown' : 'chevRight'} onClick={() => setOpen(!open)} aria-label={open ? 'Collapse step' : 'Expand step'} />
        <Icon name={t?.icon ?? 'bolt'} size={14} />
        <div style={{ width: 140 }}><Input sm className="code" value={step.id} onChange={(e) => onChange({ id: e.target.value })} style={{ borderColor: idErr ? 'var(--err)' : undefined }} title={idErr ?? 'Step id'} aria-label="Step id" /></div>
        <div className="grow" style={{ minWidth: 120 }}><Input sm placeholder={t?.label ?? 'Label'} value={step.label ?? ''} onChange={(e) => onChange({ label: e.target.value || undefined })} aria-label="Step label" /></div>
        <div style={{ width: 130 }}><Select sm value={step.type} options={STEP_TYPES.map((x) => ({ value: x.value, label: x.label }))} onChange={(e) => onChange({ type: e.target.value, config: structuredClone(STEP_DEFAULTS[e.target.value] ?? {}) })} aria-label="Step type" /></div>
        <Button size="sm" variant="ghost" iconOnly icon="chevDown" style={{ transform: 'rotate(180deg)' }} disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move up" />
        <Button size="sm" variant="ghost" iconOnly icon="chevDown" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move down" />
        <Button size="sm" variant="ghost" iconOnly icon="trash" onClick={onRemove} aria-label="Remove step" />
      </div>
      {idErr && <div className="small" style={{ color: 'var(--err)', padding: '4px 12px 0' }}>{idErr}</div>}
      {open && (
        <div className="sb">
          {step.type === 'formula' && (
            <Field label="Formula" hint="e.g. DOMAIN(inputs.domain) or {{inputs.first_name}} + ' ' + {{inputs.last_name}}">
              <TemplateInput code multiline rows={2} value={cfg.expression ?? ''} onChange={(v) => setCfg({ expression: v })} suggestions={suggestions} />
            </Field>
          )}
          {step.type === 'enrichment' && <EnrichForm {...fp} />}
          {step.type === 'waterfall' && <WaterfallForm {...fp} />}
          {step.type === 'ai' && <AiForm {...fp} />}
          {step.type === 'agent' && <AgentForm {...fp} />}
          {step.type === 'http' && <HttpForm {...fp} />}
          {step.type === 'function' && <FunctionCallForm {...fp} excludeId={selfId} />}
          <div className="grid cols-2">
            <Field label="Only run when" hint="Optional formula; skipped steps return null.">
              <TemplateInput code value={step.run_if ?? ''} onChange={(v) => onChange({ run_if: v || null })} suggestions={suggestions} placeholder="!!steps.clean" />
            </Field>
            <div style={{ alignSelf: 'end', paddingBottom: 18 }}>
              <Switch on={!!step.continue_on_error} onChange={(v) => onChange({ continue_on_error: v || undefined })} label={<span className="small">Continue if this step fails</span>} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function coerce(v: string, type?: string) {
  if (v === '') return undefined;
  if (type === 'number') return Number.isFinite(Number(v)) ? Number(v) : v;
  if (type === 'json' || type === 'array') {
    try {
      return JSON.parse(v);
    } catch {
      return type === 'array' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v;
    }
  }
  return v;
}

function TestCard({ fn, draft, version, onVersion, ensureSaved, canEdit }: { fn: any; draft: any; version: string; onVersion: (v: string) => void; ensureSaved: () => Promise<void>; canEdit: boolean }) {
  const [vals, setVals] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<any>(null);
  const inputs: any[] = draft.inputs ?? [];
  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      if (version === 'draft') await ensureSaved();
      const payload: Record<string, any> = {};
      for (const i of inputs) {
        const v = i.type === 'boolean' ? !!vals[i.key] : coerce(String(vals[i.key] ?? ''), i.type);
        if (v !== undefined) payload[i.key] = v;
      }
      setResult(await api.post(`/functions/${fn.id}/test`, { inputs: payload, version: version === 'draft' || version === 'latest' ? version : Number(version) }));
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Test" actions={<Select sm value={version} onChange={(e) => onVersion(e.target.value)} options={[{ value: 'draft', label: 'Draft' }, ...(fn.published_version ? [{ value: 'latest', label: `Latest (v${fn.published_version})` }] : []), ...(fn.versions ?? []).map((v: any) => ({ value: String(v.version), label: `v${v.version}` }))]} style={{ width: 130 }} aria-label="Version to test" />}>
      <div className="col" style={{ gap: 10 }}>
        {!inputs.length && <div className="small faint">This function has no inputs.</div>}
        {inputs.map((i) => (
          <Field key={i.key} label={<>{i.label || i.key}{i.required ? ' *' : ''} <span className="faint mono">{i.key}</span></>} hint={i.description}>
            {i.type === 'boolean' ? (
              <Checkbox checked={!!vals[i.key]} onChange={(c) => setVals({ ...vals, [i.key]: c })} label="true" />
            ) : (
              <Input value={vals[i.key] ?? ''} onChange={(e) => setVals({ ...vals, [i.key]: e.target.value })} placeholder={i.type === 'json' ? '{ }' : i.type === 'array' ? 'a, b, c or JSON array' : i.type} />
            )}
          </Field>
        ))}
        {canEdit ? <Button variant="primary" icon="play" loading={busy} onClick={run}>Run test{version === 'draft' ? ' (saves draft)' : ''}</Button> : <div className="small faint">Editors can run tests.</div>}
        <div className="tiny faint">Tests perform real lookups and spend credits like a normal run.</div>
        {error && <AiError error={error} />}
        {result && <FunctionResult result={result} />}
      </div>
    </Card>
  );
}

function FunctionResult({ result }: { result: any }) {
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row wrap">
        <StatusBadge status={result.ok ? 'succeeded' : 'failed'} />
        {result.ok && <span className="small muted">{fmtNum(result.dataCredits, 2)} data credits · {fmtNum(result.actionCredits)} actions</span>}
      </div>
      {!result.ok && <AiError error={result.error} />}
      {result.ok && (
        <div>
          <div className="label">Outputs</div>
          <JsonView value={result.outputs} max={10000} />
        </div>
      )}
      {(result.steps ?? []).length > 0 && (
        <div className="col" style={{ gap: 6 }}>
          <div className="label">Steps</div>
          {result.steps.map((s: any, i: number) => <StepResult key={i} s={s} />)}
        </div>
      )}
    </div>
  );
}

function StepResult({ s }: { s: any }) {
  const [open, setOpen] = useState(s.status === 'error');
  return (
    <div className="step-row">
      <div className="sh" onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevDown' : 'chevRight'} size={14} />
        <StatusBadge status={s.status === 'success' ? 'succeeded' : s.status} label={s.status.replace(/_/g, ' ')} />
        <span className="bold mono small grow">{s.id}</span>
        <span className="tiny faint">{s.type}{s.provider ? ` · ${s.provider}` : ''}</span>
        <span className="tiny faint">{fmtNum(s.data_credits, 2)} dc · {fmtNum(s.action_credits)} act</span>
      </div>
      {open && (
        <div className="sb">
          {s.error && <AiError error={s.error} />}
          {s.value !== undefined && <JsonView value={s.value} max={6000} />}
        </div>
      )}
    </div>
  );
}

function DependentsCard({ deps }: { deps: any }) {
  const cols: any[] = deps?.columns ?? [];
  const wfs: any[] = deps?.workflows ?? [];
  return (
    <Card title={`Used by (${cols.length + wfs.length})`} pad={false}>
      {!cols.length && !wfs.length && <div className="small faint" style={{ padding: 14 }}>No table columns or workflows use this function yet.</div>}
      {cols.map((c) => (
        <div key={c.column_id} className="list-item">
          <Icon name="table" />
          <div className="grow">
            <Link to={`/tables/${c.table_id}`} className="bold">{c.table}</Link> <span className="muted">→ {c.column}</span>
          </div>
          <Badge tone={c.version === 'latest' ? 'info' : undefined}>{c.version === 'latest' ? 'latest' : `pinned v${c.version}`}</Badge>
        </div>
      ))}
      {wfs.map((w) => (
        <div key={w.id} className="list-item">
          <Icon name="flow" />
          <div className="grow"><Link to={`/workflows/${w.id}`} className="bold">{w.name}</Link></div>
          <Badge>workflow</Badge>
        </div>
      ))}
    </Card>
  );
}

function PublishFunctionModal({ fn, dirty, onClose, onPublish }: { fn: any; dirty: boolean; onClose: () => void; onPublish: (notes: string) => Promise<void> }) {
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const cols: any[] = fn.dependents?.columns ?? [];
  const latest = cols.filter((c) => c.version === 'latest');
  const pinned = cols.filter((c) => c.version !== 'latest');
  const wfs: any[] = fn.dependents?.workflows ?? [];
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onPublish(notes);
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Publish version ${(fn.versions?.[0]?.version ?? 0) + 1}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon="upload" loading={busy} onClick={go}>{dirty ? 'Save & publish' : 'Publish'}</Button></>}>
      <Field label="Release notes">
        <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What changed in this version" maxLength={2000} />
      </Field>
      <div className="col" style={{ gap: 6 }}>
        <div className="label">Impact</div>
        {!cols.length && !wfs.length && <div className="small muted">Nothing uses this function yet.</div>}
        {latest.length > 0 && <div className="small">{latest.length} column{latest.length === 1 ? '' : 's'} on “latest” will start using this version: {latest.map((c) => `${c.table} → ${c.column}`).join(', ')}.</div>}
        {pinned.length > 0 && <div className="small muted">{pinned.length} pinned column{pinned.length === 1 ? '' : 's'} keep their version.</div>}
        {wfs.length > 0 && <div className="small">Workflows: {wfs.map((w) => w.name).join(', ')} (steps on “latest” use the new version on their next run).</div>}
        <div className="small faint">Publishing is rejected if it removes an output that a “latest” column extracts into a field.</div>
      </div>
      {error && <Callout tone="err"><div className="bold">Publishing was blocked</div><div className="small">{error.message}</div></Callout>}
    </Modal>
  );
}
