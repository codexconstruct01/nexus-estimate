// Research agents: list with templates, and an editor for model, instructions, prompt, typed outputs, tools and
// limits, with a multi-row test panel (answers, confidence, sources, evidence, reasoning, step trace), publishing
// and run history.
import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useApi, fmtNum, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Textarea, Field, Checkbox, Seg, Tabs, Modal, Menu, Drawer, Badge, StatusBadge, Card, KV, Empty, ErrorBox, Loading, JsonView, Icon, TemplateInput, ValueText, useToast, useConfirm } from '../../ui.tsx';
import { invalidate, OutputFieldsEditor, ModelPicker, ToolsChecklist, AiError, Confidence, NumberInput, IDENT, AGENT_TOOLS } from './common.tsx';
import { PublishTemplateModal } from './templates.tsx';
import { duration } from './runs.tsx';

const KINDS = [
  { value: 'research', label: 'Research' },
  { value: 'classifier', label: 'Classifier' },
  { value: 'writer', label: 'Writer' },
  { value: 'scorer', label: 'Scorer' },
];

const BLANK_CONFIG = {
  instructions: '',
  prompt: 'Research the company at {{domain}} and summarize what it does.',
  inputs: [{ key: 'domain', label: 'Domain', required: true }],
  output_fields: [{ key: 'summary', type: 'string', description: 'Two-sentence summary' }],
  tools: AGENT_TOOLS.map((t) => t.id),
  max_steps: 8,
  max_pages: 8,
  effort: 'medium',
};

const modelLabel = (c: any) => (c?.provider ? `${c.provider}${c.model ? ` · ${c.model}` : ''}` : 'workspace default');

// ------------------------------------------------------------------------------------------------ list

export function AgentsPage() {
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useSearchParams();
  const list = useApi<any[]>('/agents');
  const tpls = useApi<any[]>('/agents/templates');
  const [busy, setBusy] = useState<string | null>(null);
  const [share, setShare] = useState<any>(null);
  const [q, setQ] = useState('');
  const creating = search.get('new') === '1';
  const fromTemplate = async (t: any) => {
    setBusy(t.name);
    try {
      const r = await api.post('/agents', { name: t.name, description: t.description, kind: t.kind, config: t.config });
      invalidate('/agents');
      nav(`/agents/${r.id}`);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };
  const remove = async (a: any) => {
    if (!(await confirm({ title: `Delete “${a.name}”?`, body: 'Table columns and workflow steps that use this agent will fail until they are changed.', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api.del(`/agents/${a.id}`);
      invalidate('/agents');
      toast('Agent deleted');
      list.reload();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };
  const all = list.data ?? [];
  const shown = all.filter((a) => !q || `${a.name} ${a.description} ${a.kind}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Research agents</h1>
          <div className="sub">AI agents that browse public websites, PDFs and your knowledge base, then return typed fields with sources, evidence and confidence. Use them in tables, workflows and functions.</div>
        </div>
        {can('editor') && <Button variant="primary" icon="plus" onClick={() => setSearch({ new: '1' })}>New agent</Button>}
      </div>
      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {all.length > 0 && (
        <>
          <div className="row mb" style={{ justifyContent: 'flex-end' }}>
            <div style={{ width: 260, maxWidth: '100%' }}><Input placeholder="Search agents…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          </div>
          <div className="card table-wrap mb">
            <table className="list">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Kind</th>
                  <th>Status</th>
                  <th className="hide-sm">Outputs</th>
                  <th className="hide-sm">Model</th>
                  <th className="hide-sm">Updated</th>
                  <th style={{ width: 40 }} />
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => {
                  const changed = a.published_config && JSON.stringify(a.published_config) !== JSON.stringify(a.config);
                  return (
                    <tr key={a.id} className="click" onClick={() => nav(`/agents/${a.id}`)}>
                      <td style={{ maxWidth: 360 }}>
                        <div className="bold ellipsis">{a.name}</div>
                        {a.description && <div className="tiny faint ellipsis">{a.description}</div>}
                      </td>
                      <td><Badge>{a.kind}</Badge></td>
                      <td>{a.published_config ? <span className="row" style={{ gap: 4 }}><Badge tone="ok">v{a.version}</Badge>{changed && <Badge tone="warn">draft changes</Badge>}</span> : <Badge tone="warn">draft</Badge>}</td>
                      <td className="hide-sm small">{(a.config?.output_fields ?? []).map((f: any) => f.key).join(', ') || 'answer'}</td>
                      <td className="hide-sm small">{modelLabel(a.config)}</td>
                      <td className="hide-sm small" title={fmtDate(a.updated_at)}>{ago(a.updated_at)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <Menu
                          align="right"
                          trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label={`Actions for ${a.name}`} />}
                          items={[
                            { label: 'Open', icon: 'edit', onClick: () => nav(`/agents/${a.id}`) },
                            { label: 'Test', icon: 'play', onClick: () => nav(`/agents/${a.id}?tab=test`) },
                            ...(can('admin') ? [{ label: 'Share as template', icon: 'layers', onClick: () => setShare(a) }] : []),
                            ...(can('editor') ? ['sep' as const, { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(a) }] : []),
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
                {!shown.length && <tr><td colSpan={7} className="faint small" style={{ textAlign: 'center', padding: 24 }}>No agents match.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      {list.data && !all.length && (
        <div className="card mb">
          <Empty icon="bot" title="No research agents yet" action={can('editor') ? <Button variant="primary" onClick={() => setSearch({ new: '1' })}>Create an agent</Button> : undefined}>
            Start from a template below or describe your own research task.
          </Empty>
        </div>
      )}
      <h2 className="mb mt-lg">Templates</h2>
      {tpls.error && <ErrorBox error={tpls.error} onRetry={tpls.reload} />}
      <div className="auto-cards">
        {(tpls.data ?? []).map((t) => (
          <div key={t.name} className="card auto-card">
            <div className="row">
              <span className="badge accent" style={{ padding: 5 }}><Icon name="bot" size={14} /></span>
              <div className="grow">
                <div className="bold">{t.name}</div>
                <div className="tiny faint">{t.kind}</div>
              </div>
            </div>
            <div className="desc">{t.description}</div>
            <div className="tiny faint">Inputs: {(t.config.inputs ?? []).map((i: any) => i.key).join(', ')} · returns {(t.config.output_fields ?? []).map((f: any) => f.key).join(', ')}</div>
            {can('editor') && <Button size="sm" icon="plus" loading={busy === t.name} disabled={!!busy && busy !== t.name} onClick={() => fromTemplate(t)}>Use template</Button>}
          </div>
        ))}
      </div>
      {creating && can('editor') && <CreateAgentModal templates={tpls.data ?? []} onClose={() => setSearch({}, { replace: true })} onCreated={(id) => nav(`/agents/${id}`)} />}
      {share && <PublishTemplateModal kind="agent" sourceId={share.id} defaultName={share.name} defaultDescription={share.description} onClose={() => setShare(null)} />}
    </div>
  );
}

function CreateAgentModal({ templates, onClose, onCreated }: { templates: any[]; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState('research');
  const [description, setDescription] = useState('');
  const [tpl, setTpl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const chosen = templates.find((t) => t.name === tpl);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/agents', { name: name.trim() || chosen?.name || 'Untitled agent', description: description.trim() || chosen?.description || undefined, kind: chosen && !name.trim() ? chosen.kind : kind, config: chosen?.config ?? BLANK_CONFIG });
      invalidate('/agents');
      onCreated(r.id);
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="New research agent" size="lg" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}>Create agent</Button></>}>
      <div className="grid cols-2">
        <Field label="Name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={chosen?.name ?? 'e.g. Pricing researcher'} maxLength={120} />
        </Field>
        <Field label="Kind">
          <Select value={chosen && !name.trim() ? chosen.kind : kind} options={KINDS} onChange={(e) => setKind(e.target.value)} />
        </Field>
      </div>
      <Field label="Description">
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={chosen?.description ?? 'What this agent finds'} maxLength={2000} />
      </Field>
      <Field label="Start from">
        <div className="auto-cards" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          <button type="button" className={`auto-pick ${!tpl ? 'on' : ''}`} onClick={() => setTpl('')}>
            <span className="bold">Blank</span>
            <span className="small muted">A domain input and one summary field to edit.</span>
          </button>
          {templates.map((t) => (
            <button key={t.name} type="button" className={`auto-pick ${tpl === t.name ? 'on' : ''}`} onClick={() => setTpl(t.name)}>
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

export function AgentEditorPage() {
  const { id } = useParams();
  const a = useApi<any>(`/agents/${id}`);
  if (a.error) return <div className="page"><ErrorBox error={a.error} onRetry={a.reload} /><div className="mt"><Link to="/agents">← All agents</Link></div></div>;
  if (!a.data || a.data.id !== id) return <Loading />;
  return <AgentEditor key={id} initial={a.data} reload={a.reload} runs={a.data.runs ?? []} />;
}

function promptRefs(prompt: string) {
  return [...new Set([...String(prompt ?? '').matchAll(/\{\{\s*([^}|]+?)\s*\}\}/g)].map((m) => m[1]))];
}

function AgentEditor({ initial, reload, runs }: { initial: any; reload: () => void; runs: any[] }) {
  const { can } = useApp();
  const canEdit = can('editor');
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useSearchParams();
  const tab = search.get('tab') ?? 'config';
  const [server, setServer] = useState<any>(initial);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? '');
  const [kind, setKind] = useState(initial.kind ?? 'research');
  const [config, setConfig] = useState<any>(() => structuredClone(initial.config ?? {}));
  const [busy, setBusy] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<any>(null);
  const [share, setShare] = useState(false);
  const id = server.id;
  const dirty = JSON.stringify(config) !== JSON.stringify(server.config ?? {}) || name !== server.name || description !== (server.description ?? '') || kind !== server.kind;
  const unpublished = !server.published_config || JSON.stringify(server.published_config) !== JSON.stringify(server.config);
  const set = (p: any) => setConfig((c: any) => ({ ...c, ...p }));

  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => dirty && e.preventDefault();
    window.addEventListener('beforeunload', before);
    return () => window.removeEventListener('beforeunload', before);
  }, [dirty]);

  const save = async () => {
    setSaveError(null);
    try {
      const r = await api.put(`/agents/${id}`, { name: name.trim() || server.name, description, kind, config });
      setServer((s: any) => ({ ...s, ...r }));
      invalidate('/agents');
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
  const publish = async () => {
    setBusy('publish');
    try {
      await ensureSaved();
      const r = await api.post(`/agents/${id}/publish`);
      setServer((s: any) => ({ ...s, ...r }));
      invalidate('/agents');
      toast(`Published version ${r.version}`);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete “${server.name}”?`, body: 'Table columns and workflow steps that use this agent will fail until they are changed.', confirmLabel: 'Delete agent', danger: true }))) return;
    try {
      await api.del(`/agents/${id}`);
      invalidate('/agents');
      toast('Agent deleted');
      nav('/agents');
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  const inputs: any[] = config.inputs ?? [];
  const refs = promptRefs(config.prompt);
  const inputKeys = inputs.map((i) => i.key).filter(Boolean);
  const testKeys = inputKeys.length ? inputKeys : refs.length ? refs : ['input'];
  const undeclared = refs.filter((r) => inputKeys.length && !inputKeys.includes(r));

  return (
    <div className="page wide">
      <div className="page-head">
        <div className="col" style={{ gap: 4, minWidth: 0, flex: 1 }}>
          <div className="row wrap">
            <Link to="/agents" className="btn ghost icon" aria-label="All agents"><Icon name="chevLeft" /></Link>
            <Icon name="bot" />
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} style={{ fontWeight: 600, fontSize: 16, maxWidth: 420 }} aria-label="Agent name" />
            {server.published_config ? <Badge tone="ok">v{server.version} published</Badge> : <Badge tone="warn">draft</Badge>}
            {server.published_config && unpublished && <Badge tone="warn">draft changes</Badge>}
            {dirty && <Badge tone="info">unsaved</Badge>}
          </div>
        </div>
        {canEdit && (
          <div className="row wrap">
            <Button onClick={doSave} disabled={!dirty} loading={busy === 'save'}>Save draft</Button>
            <Button variant={unpublished || dirty ? 'primary' : undefined} icon="upload" onClick={publish} loading={busy === 'publish'}>Publish</Button>
            <Menu
              align="right"
              trigger={(open) => <Button variant="ghost" iconOnly icon="more" onClick={open} aria-label="More" />}
              items={[...(can('admin') ? [{ label: 'Share as template', icon: 'layers', onClick: () => setShare(true) }] : []), { label: 'Delete agent', icon: 'trash', danger: true, onClick: remove }]}
            />
          </div>
        )}
      </div>
      {saveError && <div className="mb"><ErrorBox error={saveError} /></div>}
      <Tabs value={tab} onChange={(t) => setSearch(t === 'config' ? {} : { tab: t }, { replace: true })} tabs={[{ id: 'config', label: 'Configure' }, { id: 'test', label: 'Test' }, { id: 'runs', label: `Runs (${runs.length})` }]} />
      {tab === 'config' && (
        <fieldset className="auto-fieldset" disabled={!canEdit}>
          <div className="auto-split">
            <div className="col" style={{ gap: 12 }}>
              <Card title="Basics">
                <div className="col" style={{ gap: 10 }}>
                  <div className="grid cols-2">
                    <Field label="Kind">
                      <Select value={kind} options={KINDS} onChange={(e) => setKind(e.target.value)} />
                    </Field>
                    <Field label="Description">
                      <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
                    </Field>
                  </div>
                  <Field label="Instructions" hint="How the agent should work: preferred sources, standards, what to avoid.">
                    <Textarea rows={4} value={config.instructions ?? ''} onChange={(e) => set({ instructions: e.target.value })} placeholder="You research B2B companies from public sources. Prefer the company website; cite every fact." />
                  </Field>
                </div>
              </Card>
              <Card title="Inputs & task">
                <div className="col" style={{ gap: 10 }}>
                  <Field label="Inputs" hint="Values the caller passes in (table columns, workflow data). Reference them in the task as {{key}}.">
                    <div className="auto-rows">
                      {inputs.map((inp, i) => (
                        <div key={i} className="auto-row">
                          <div style={{ width: 140 }}><Input sm placeholder="key" value={inp.key} onChange={(e) => set({ inputs: inputs.map((x, j) => (j === i ? { ...x, key: e.target.value.replace(/\s+/g, '_') } : x)) })} style={{ borderColor: inp.key && !IDENT.test(inp.key) ? 'var(--err)' : undefined }} /></div>
                          <div className="grow"><Input sm placeholder="label" value={inp.label ?? ''} onChange={(e) => set({ inputs: inputs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} /></div>
                          <Checkbox checked={!!inp.required} onChange={(c) => set({ inputs: inputs.map((x, j) => (j === i ? { ...x, required: c || undefined } : x)) })} label={<span className="small">required</span>} />
                          <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => set({ inputs: inputs.filter((_, j) => j !== i) })} aria-label="Remove input" />
                        </div>
                      ))}
                      <div><Button size="sm" variant="ghost" icon="plus" onClick={() => set({ inputs: [...inputs, { key: `input_${inputs.length + 1}`, label: '' }] })}>Add input</Button></div>
                    </div>
                  </Field>
                  <Field label="Research task (prompt template)" hint={undeclared.length ? `Not declared as inputs: ${undeclared.join(', ')}` : 'The question the agent answers for each record.'}>
                    <TemplateInput multiline rows={5} value={config.prompt ?? ''} onChange={(v) => set({ prompt: v })} suggestions={inputKeys} placeholder="Research {{company_name}} ({{domain}}) and find …" />
                  </Field>
                </div>
              </Card>
              <Card title="Output fields">
                <div className="col" style={{ gap: 6 }}>
                  <div className="small faint">Each field is returned with sources and evidence. Use descriptions and allowed values to steer the agent. With no fields, a single “answer” is returned.</div>
                  <OutputFieldsEditor value={config.output_fields} onChange={(f) => set({ output_fields: f })} />
                </div>
              </Card>
            </div>
            <div className="col" style={{ gap: 12 }}>
              <Card title="Model">
                <ModelPicker provider={config.provider} model={config.model} onChange={(m) => set(m)} />
              </Card>
              <Card title="Tools">
                <ToolsChecklist value={config.tools} onChange={(t) => set({ tools: t })} />
              </Card>
              <Card title="Limits">
                <div className="col" style={{ gap: 10 }}>
                  <div className="grid cols-2">
                    <Field label="Max steps" hint="1–25 tool rounds">
                      <NumberInput value={config.max_steps} min={1} max={25} onChange={(n) => set({ max_steps: n })} placeholder="8" />
                    </Field>
                    <Field label="Max pages" hint="1–30 pages read">
                      <NumberInput value={config.max_pages} min={1} max={30} onChange={(n) => set({ max_pages: n })} placeholder="8" />
                    </Field>
                  </div>
                  <Field label="Effort">
                    <Seg value={config.effort ?? 'medium'} options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]} onChange={(e) => set({ effort: e })} />
                  </Field>
                </div>
              </Card>
              <Card title="Publishing">
                <div className="small muted col" style={{ gap: 6 }}>
                  <div>Tables and workflows run the <b>published</b> version{server.published_at ? ` (published ${fmtDate(server.published_at)})` : ''}. Tests run the saved draft.</div>
                  {!server.published_config && <div style={{ color: 'var(--warn)' }}>Not published yet — callers use the draft until you publish.</div>}
                </div>
              </Card>
            </div>
          </div>
        </fieldset>
      )}
      {tab === 'test' && <TestPanel agentId={id} keys={testKeys} canEdit={canEdit} dirty={dirty} ensureSaved={ensureSaved} onDone={reload} outputKeys={(config.output_fields ?? []).map((f: any) => f.key)} />}
      {tab === 'runs' && <RunsTab runs={runs} reload={reload} />}
      {share && <PublishTemplateModal kind="agent" sourceId={id} defaultName={name} defaultDescription={description} onClose={() => setShare(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ test

function TestPanel({ agentId, keys, canEdit, dirty, ensureSaved, onDone, outputKeys }: { agentId: string; keys: string[]; canEdit: boolean; dirty: boolean; ensureSaved: () => Promise<void>; onDone: () => void; outputKeys: string[] }) {
  const toast = useToast();
  const [rows, setRows] = useState<Record<string, string>[]>([{}]);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<any[] | null>(null);
  const [error, setError] = useState<any>(null);
  const run = async () => {
    const filled = rows.map((r) => Object.fromEntries(keys.map((k) => [k, (r[k] ?? '').trim()]).filter(([, v]) => v))).filter((r) => Object.keys(r).length);
    if (!filled.length) {
      toast('Fill in at least one row', 'err');
      return;
    }
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      await ensureSaved();
      setResults(await api.post(`/agents/${agentId}/test`, { inputs: filled }));
      onDone();
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col" style={{ gap: 12 }}>
      <Card title="Test inputs" actions={<span className="tiny faint">Up to 10 rows · runs the saved draft · no actions charged</span>}>
        <div className="col" style={{ gap: 8 }}>
          <div className="table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th style={{ width: 36 }}>#</th>
                  {keys.map((k) => <th key={k}>{k}</th>)}
                  <th style={{ width: 40 }} />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="faint small">{i + 1}</td>
                    {keys.map((k) => (
                      <td key={k} style={{ minWidth: 160 }}>
                        <Input sm value={r[k] ?? ''} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} placeholder={k === 'domain' ? 'example.com' : k} />
                      </td>
                    ))}
                    <td><Button size="sm" variant="ghost" iconOnly icon="x" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove row" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row wrap">
            <Button size="sm" variant="ghost" icon="plus" disabled={rows.length >= 10} onClick={() => setRows([...rows, {}])}>Add row</Button>
            <div className="grow" />
            {canEdit ? <Button variant="primary" icon="play" loading={busy} onClick={run}>{dirty ? 'Save & run test' : 'Run test'}</Button> : <span className="small faint">Editors can run tests.</span>}
          </div>
          {busy && <div className="small muted">Researching… agents read several pages per row, so this can take a minute.</div>}
        </div>
      </Card>
      {error && <AiError error={error} />}
      {results && <div className="small muted">{results.filter((r) => r.ok).length} of {results.length} rows succeeded.</div>}
      {(results ?? []).map((r, i) => <ResultCard key={i} index={i} r={r} outputKeys={outputKeys} />)}
    </div>
  );
}

function AnswerValue({ v }: { v: any }) {
  if (Array.isArray(v)) return v.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{v.map((x, i) => <li key={i}>{typeof x === 'object' ? JSON.stringify(x) : String(x)}</li>)}</ul> : <span className="faint">empty</span>;
  if (v && typeof v === 'object') return <JsonView value={v} max={2000} />;
  return <ValueText value={v} max={2000} />;
}

function ResultCard({ index, r, outputKeys }: { index: number; r: any; outputKeys: string[] }) {
  const [trace, setTrace] = useState(false);
  const title = Object.values(r.inputs ?? {}).join(' · ') || `Row ${index + 1}`;
  return (
    <Card title={<span className="row" style={{ gap: 8 }}><span className="faint">#{index + 1}</span>{title}</span>} actions={r.ok ? <Confidence value={r.confidence} /> : <StatusBadge status="failed" />}>
      {!r.ok ? (
        <AiError error={r.error} />
      ) : (
        <div className="col" style={{ gap: 12 }}>
          <KV items={Object.entries(r.answer ?? {}).sort(([a], [b]) => outputKeys.indexOf(a) - outputKeys.indexOf(b)).map(([k, v]) => [<span className="mono">{k}</span>, <AnswerValue v={v} />])} />
          {r.reasoning && (
            <div>
              <div className="label">Reasoning</div>
              <div className="small">{r.reasoning}</div>
            </div>
          )}
          <div className="grid cols-2">
            <div style={{ minWidth: 0 }}>
              <div className="label">Sources ({(r.sources ?? []).length})</div>
              {!(r.sources ?? []).length && <div className="small" style={{ color: 'var(--warn)' }}>No sources cited — confidence is capped.</div>}
              <div className="col" style={{ gap: 2 }}>
                {(r.sources ?? []).map((s: any) => (
                  <a key={s.url} href={s.url} target="_blank" rel="noreferrer noopener" className="small ellipsis" title={s.url}>{s.title || s.url}</a>
                ))}
              </div>
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="label">Evidence ({(r.evidence ?? []).length})</div>
              <div className="col" style={{ gap: 8 }}>
                {(r.evidence ?? []).map((e: any, i: number) => (
                  <div key={i} className="col" style={{ gap: 2 }}>
                    <div className="row" style={{ gap: 6 }}><Badge>{e.field}</Badge><a href={e.url} target="_blank" rel="noreferrer noopener" className="tiny ellipsis" title={e.url}>{e.url}</a></div>
                    <div className="quote">“{e.quote}”</div>
                  </div>
                ))}
                {!(r.evidence ?? []).length && <div className="small faint">No quotes returned.</div>}
              </div>
            </div>
          </div>
          <div className="row wrap small faint">
            <span>{r.provider} · {r.model}</span>
            <span>· {fmtNum(r.usage?.input)} in / {fmtNum(r.usage?.output)} out tokens</span>
            <span>· {fmtNum(r.dataCredits, 2)} data credits</span>
            <div className="grow" />
            <Button size="sm" variant="ghost" icon={trace ? 'chevDown' : 'chevRight'} onClick={() => setTrace(!trace)}>Step trace ({(r.steps ?? []).length})</Button>
          </div>
          {trace && <Trace steps={r.steps ?? []} />}
        </div>
      )}
    </Card>
  );
}

function Trace({ steps }: { steps: any[] }) {
  if (!steps.length) return <div className="small faint">No steps recorded.</div>;
  return (
    <div className="trace">
      {steps.map((s, i) => (
        <div key={i} className="tr" style={{ borderColor: s.error ? 'var(--err)' : undefined }}>
          <div className="row between">
            <span className="row" style={{ gap: 6 }}>
              <Badge tone={s.type === 'tool_call' ? 'info' : s.type === 'tool_result' ? (s.error ? 'err' : 'ok') : undefined}>{s.type.replace('_', ' ')}</Badge>
              {s.name && <span className="mono">{s.name}</span>}
            </span>
            <span className="tiny faint">{s.at ? new Date(s.at).toLocaleTimeString() : ''}</span>
          </div>
          {s.text && <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{s.text.length > 1500 ? `${s.text.slice(0, 1500)}…` : s.text}</div>}
          {s.input !== undefined && <div style={{ marginTop: 4 }}><JsonView value={s.input} max={800} /></div>}
          {s.output !== undefined && <div style={{ marginTop: 4 }}><JsonView value={typeof s.output === 'string' && s.output.length > 1200 ? `${s.output.slice(0, 1200)}…` : s.output} max={1500} /></div>}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ runs

function RunsTab({ runs, reload }: { runs: any[]; reload: () => void }) {
  const [open, setOpen] = useState<any>(null);
  return (
    <Card title="Recent runs" actions={<Button size="sm" variant="ghost" icon="refresh" onClick={reload}>Refresh</Button>} pad={false}>
      {!runs.length && <Empty icon="history" title="No runs yet">Runs from tests, tables, workflows and functions appear here.</Empty>}
      {runs.length > 0 && (
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Status</th>
                <th>Context</th>
                <th>Input</th>
                <th className="hide-sm">Confidence</th>
                <th className="hide-sm">Model</th>
                <th className="hide-sm">Duration</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} className="click" onClick={() => setOpen(r)}>
                  <td><StatusBadge status={r.status === 'success' ? 'succeeded' : r.status === 'error' ? 'failed' : r.status} label={r.status} /></td>
                  <td><Badge>{r.context}</Badge></td>
                  <td className="small ellipsis" style={{ maxWidth: 240 }}>{Object.values(r.input ?? {}).join(' · ') || <span className="faint">—</span>}</td>
                  <td className="hide-sm"><Confidence value={r.confidence} /></td>
                  <td className="hide-sm small">{r.model ?? '—'}</td>
                  <td className="hide-sm small">{duration(r.started_at, r.finished_at)}</td>
                  <td className="small" title={fmtDate(r.started_at)}>{ago(r.started_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <RunDrawer run={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function RunDrawer({ run, onClose }: { run: any; onClose: () => void }) {
  const out = run.output ?? {};
  return (
    <Drawer title={`Run ${run.id}`} onClose={onClose} wide>
      <KV
        items={[
          ['Status', <StatusBadge status={run.status === 'success' ? 'succeeded' : run.status === 'error' ? 'failed' : run.status} label={run.status} />],
          ['Context', <span>{run.context}{run.context_ref ? <span className="faint mono"> · {run.context_ref}</span> : null}</span>],
          ['Started', fmtDate(run.started_at)],
          ['Duration', duration(run.started_at, run.finished_at)],
          ['Model', run.model],
          ['Tokens', `${fmtNum(run.tokens_in)} in / ${fmtNum(run.tokens_out)} out`],
          ['Confidence', <Confidence value={run.confidence} />],
        ]}
      />
      {run.error && <AiError error={run.error} />}
      <div>
        <div className="label">Input</div>
        <JsonView value={run.input} />
      </div>
      {out.answer && (
        <div>
          <div className="label">Answer</div>
          <KV items={Object.entries(out.answer).map(([k, v]) => [<span className="mono">{k}</span>, <AnswerValue v={v} />])} />
        </div>
      )}
      {out.reasoning && (
        <div>
          <div className="label">Reasoning</div>
          <div className="small">{out.reasoning}</div>
        </div>
      )}
      {(run.sources ?? []).length > 0 && (
        <div>
          <div className="label">Sources</div>
          <div className="col" style={{ gap: 2 }}>
            {run.sources.map((s: any) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer noopener" className="small ellipsis">{s.title || s.url}</a>)}
          </div>
        </div>
      )}
      {(out.evidence ?? []).length > 0 && (
        <div className="col" style={{ gap: 8 }}>
          <div className="label">Evidence</div>
          {out.evidence.map((e: any, i: number) => (
            <div key={i} className="col" style={{ gap: 2 }}>
              <div className="row" style={{ gap: 6 }}><Badge>{e.field}</Badge><a href={e.url} target="_blank" rel="noreferrer noopener" className="tiny ellipsis">{e.url}</a></div>
              <div className="quote">“{e.quote}”</div>
            </div>
          ))}
        </div>
      )}
      <div>
        <div className="label">Step trace ({(run.steps ?? []).length})</div>
        <Trace steps={run.steps ?? []} />
      </div>
    </Drawer>
  );
}
