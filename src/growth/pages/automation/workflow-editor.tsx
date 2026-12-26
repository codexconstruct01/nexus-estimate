// Workflow editor: drag-and-drop canvas (React Flow), node palette, per-node configuration, draft/publish/activate,
// test runs with live step status, single-step tests, versions, and the runs tab.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ReactFlow, Background, Controls, MiniMap, Handle, Position, addEdge, applyNodeChanges, applyEdgeChanges, useReactFlow, ReactFlowProvider, type Edge, type Connection, type NodeChange, type EdgeChange, type NodeProps } from '@xyflow/react';
import { api, useApi, useEvents, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Textarea, Field, Switch, Tabs, Badge, StatusBadge, Icon, Menu, Modal, Callout, ErrorBox, Loading, JsonView, Spinner, useToast, useConfirm } from '../../ui.tsx';
import { useShared, useProviders, useColumns, invalidate, JsonInput, NumberInput } from './common.tsx';
import { NodeConfigForm } from './node-forms.tsx';
import { RunsPanel, duration } from './runs.tsx';
import { PublishTemplateModal } from './templates.tsx';
import { CATEGORIES, TYPE_ICON, isTrigger, sourceHandles, defaultConfig, needsSetup, toFlowNodes, toFlowEdges, toGraph, graphKey, edgeStyle, uniqueNodeId, renameRefs, suggestionsFor, type WfNode, type NodeMeta } from './wf-model.ts';

interface Meta {
  types: Record<string, NodeMeta>;
  statuses: Record<string, string>;
}
const MetaCtx = createContext<Meta>({ types: {}, statuses: {} });

// ------------------------------------------------------------------------------------------------ node view

function WfNodeView({ id, data }: NodeProps<WfNode>) {
  const { types, statuses } = useContext(MetaCtx);
  const meta = types[data.wfType] ?? { label: data.wfType, category: 'flow' as const };
  const handles = sourceHandles(data.wfType, data.config);
  const issue = needsSetup(data.wfType, data.config);
  const st = statuses[id];
  return (
    <div className="wf-node">
      {!isTrigger(data.wfType) && <Handle type="target" position={Position.Top} />}
      <div className="nh">
        <span className={`ic cat-${meta.category}`}><Icon name={TYPE_ICON[data.wfType] ?? 'bolt'} size={14} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="bold ellipsis">{data.label || meta.label}</div>
          <div className="nt ellipsis">{meta.label} · {id}</div>
        </div>
      </div>
      {(issue || st || (data.retry?.max_attempts ?? 1) > 1 || data.continue_on_error) && (
        <div className="nf">
          {st && <StatusBadge status={st} />}
          {issue && <Badge tone="warn" title={issue}>needs setup</Badge>}
          {(data.retry?.max_attempts ?? 1) > 1 && <Badge title="Retries on failure">retry ×{data.retry!.max_attempts}</Badge>}
          {data.continue_on_error && <Badge tone="info">continue on error</Badge>}
        </div>
      )}
      {handles.length > 1 && (
        <div className="handles">
          {handles.map((h) => <span key={h.id ?? 'out'} style={{ color: h.id === 'error' ? 'var(--err)' : undefined }}>{h.label || 'next'}</span>)}
        </div>
      )}
      {handles.map((h, i) => (
        <Handle key={h.id ?? 'out'} type="source" position={Position.Bottom} id={h.id ?? undefined} className={h.cls} style={{ left: `${((i + 0.5) / handles.length) * 100}%` }} title={h.label || 'next step'} />
      ))}
    </div>
  );
}

const nodeTypes = { loam: WfNodeView };

// ------------------------------------------------------------------------------------------------ page

export function WorkflowEditorPage() {
  const { id } = useParams();
  const wf = useApi<any>(`/workflows/${id}`);
  const types = useApi<Record<string, NodeMeta>>('/workflows/node-types');
  if (wf.error) return <div className="page"><ErrorBox error={wf.error} onRetry={wf.reload} /><div className="mt"><Link to="/workflows">← All workflows</Link></div></div>;
  if (types.error) return <div className="page"><ErrorBox error={types.error} onRetry={types.reload} /></div>;
  if (!wf.data || !types.data || wf.data.id !== id) return <Loading />;
  return (
    <ReactFlowProvider>
      <Editor key={id} initial={wf.data} types={types.data} />
    </ReactFlowProvider>
  );
}

function Editor({ initial, types }: { initial: any; types: Record<string, NodeMeta> }) {
  const { can } = useApp();
  const canEdit = can('editor');
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const rf = useReactFlow();
  const [search, setSearch] = useSearchParams();
  const [server, setServer] = useState<any>(initial);
  const [nodes, setNodes] = useState<WfNode[]>(() => toFlowNodes(initial.graph));
  const [edges, setEdges] = useState<Edge[]>(() => toFlowEdges(initial.graph));
  const [name, setName] = useState<string>(initial.name);
  const [description, setDescription] = useState<string>(initial.description ?? '');
  const [maxConc, setMaxConc] = useState<number | undefined>(initial.settings?.max_concurrent_runs);
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [testRunId, setTestRunId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const id = server.id;

  const tab = search.get('run') || search.get('tab') === 'runs' ? 'runs' : 'editor';
  const runId = search.get('run');

  // Suggestion context: providers, agents, functions and the watched table's columns.
  const { providers } = useProviders();
  const agents = useShared<any[]>('/agents');
  const functions = useShared<any[]>('/functions');
  const trig = nodes.find((n) => isTrigger(n.data.wfType));
  const trigCols = useColumns(trig?.data.wfType === 'trigger.row_added' ? trig.data.config.table_id : null);
  const sctx = useMemo(() => ({ providers, agents: agents.data ?? [], functions: functions.data ?? [], triggerColumns: trigCols.columns.map((c) => c.name) }), [providers, agents.data, functions.data, trigCols.columns]);

  const graph = useMemo(() => toGraph(nodes, edges), [nodes, edges]);
  const dirty = graphKey(graph) !== graphKey(server.graph) || name !== server.name || description !== (server.description ?? '') || (maxConc ?? null) !== (server.settings?.max_concurrent_runs ?? null);
  const unpublished = !server.published_graph || graphKey(server.graph, false) !== graphKey(server.published_graph, false);

  // Test-run overlay: latest step status per node.
  const testRun = useApi<any>(testRunId ? `/workflow-runs/${testRunId}` : null);
  useEvents([`workflow:${id}`], (_t, p) => {
    const rid = p?.data?.run_id ?? p?.data?.id;
    if (testRunId && rid === testRunId) testRun.reload();
  });
  const statuses = useMemo(() => {
    const out: Record<string, string> = {};
    for (const s of testRun.data?.steps ?? []) out[s.node_id] = s.status;
    return out;
  }, [testRun.data]);

  const displayNodes = useMemo(
    () => nodes.map((n) => ({ ...n, className: ['loam-node', needsSetup(n.data.wfType, n.data.config) ? 'needs-setup' : '', statuses[n.id] ? `st-${statuses[n.id]}` : ''].filter(Boolean).join(' ') })),
    [nodes, statuses],
  );

  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', before);
    return () => window.removeEventListener('beforeunload', before);
  }, [dirty]);

  // ---------------------------------------------------------------------------------------- persistence

  const save = useCallback(async () => {
    const body: any = { name: name.trim() || server.name, description, graph: toGraph(nodes, edges) };
    if (maxConc !== undefined) body.settings = { max_concurrent_runs: maxConc };
    const r = await api.put(`/workflows/${id}`, body);
    setServer(r);
    invalidate('/workflows');
    return r;
  }, [name, description, nodes, edges, maxConc, id, server.name]);

  const doSave = async () => {
    setBusy('save');
    try {
      await save();
      toast('Draft saved');
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };

  const ensureSaved = async () => {
    if (dirty) await save();
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (canEdit && dirty && !busy) doSave();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const publish = async (): Promise<any | null> => {
    setBusy('publish');
    setPublishError(null);
    try {
      await ensureSaved();
      const r = await api.post(`/workflows/${id}/publish`);
      setServer(r);
      invalidate('/workflows');
      toast(`Published version ${r.version}`);
      return r;
    } catch (e: any) {
      setPublishError(e.message);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const setStatus = async (status: 'active' | 'paused' | 'draft') => {
    if (status === 'active' && (dirty || unpublished)) {
      const ok = await confirm({ title: server.published_graph ? 'Publish changes first?' : 'Publish and activate?', body: server.published_graph ? 'The draft has changes that are not published. Live runs use the published version. Publish the draft and activate?' : 'A workflow must be published before it can run. Publish the draft and activate it?', confirmLabel: 'Publish & activate' });
      if (!ok) return;
      const p = await publish();
      if (!p) return;
    }
    setBusy('status');
    try {
      const r = await api.post(`/workflows/${id}/status`, { status });
      setServer(r);
      invalidate('/workflows');
      toast(status === 'active' ? 'Workflow active' : status === 'paused' ? 'Workflow paused; new runs are held' : 'Workflow returned to draft');
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };

  const duplicate = async () => {
    setBusy('dup');
    try {
      const r = await api.post('/workflows', { name: `${name} (copy)`, description, graph: toGraph(nodes, edges), settings: maxConc !== undefined ? { max_concurrent_runs: maxConc } : undefined });
      invalidate('/workflows');
      toast('Workflow duplicated');
      nav(`/workflows/${r.id}`);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: `Delete “${server.name}”?`, body: 'The workflow, its versions, schedule, webhook and run history are deleted.', confirmLabel: 'Delete workflow', danger: true }))) return;
    try {
      await api.del(`/workflows/${id}`);
      invalidate('/workflows');
      toast('Workflow deleted');
      nav('/workflows');
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  // ---------------------------------------------------------------------------------------- graph editing

  const onNodesChange = useCallback((ch: NodeChange<WfNode>[]) => setNodes((ns) => applyNodeChanges(ch, ns)), []);
  const onEdgesChange = useCallback((ch: EdgeChange[]) => setEdges((es) => applyEdgeChanges(ch, es)), []);
  const typeOf = (nid: string | null) => nodes.find((n) => n.id === nid)?.data.wfType ?? '';
  const isValidConnection = (c: Connection | Edge) => c.source !== c.target && !isTrigger(typeOf(c.target)) && !edges.some((e) => e.source === c.source && e.target === c.target && (e.sourceHandle ?? null) === (c.sourceHandle ?? null));
  // Memoized: React Flow re-fires selection listeners whenever this handler's identity changes.
  const onSelectionChange = useCallback(({ nodes: s }: { nodes: WfNode[] }) => {
    if (s.length === 1) setSel(s[0].id);
  }, []);
  const onConnect = useCallback((c: Connection) => setEdges((es) => addEdge({ ...c, id: `e_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...edgeStyle(c.sourceHandle) }, es)), []);

  const viewportCenter = () => {
    const r = wrap.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return rf.screenToFlowPosition({ x: r.left + r.width / 2 - 100, y: r.top + r.height / 3 });
  };

  const addNode = async (type: string, at?: { x: number; y: number }) => {
    if (!canEdit) return;
    const existing = nodes.find((n) => isTrigger(n.data.wfType));
    if (isTrigger(type) && existing) {
      if (existing.data.wfType === type) {
        setSel(existing.id);
        return;
      }
      if (!(await confirm({ title: 'Replace the trigger?', body: `A workflow has exactly one trigger. Replace “${types[existing.data.wfType]?.label ?? existing.data.wfType}” with “${types[type]?.label ?? type}”? Its settings are reset; connections are kept.`, confirmLabel: 'Replace trigger' }))) return;
      setNodes((ns) => ns.map((n) => (n.id === existing.id ? { ...n, data: { wfType: type, config: defaultConfig(type) } } : n)));
      setSel(existing.id);
      return;
    }
    const nid = uniqueNodeId(type, new Set(nodes.map((n) => n.id)));
    const from = !at && sel ? nodes.find((n) => n.id === sel) : null;
    const position = at ?? (from ? { x: from.position.x, y: from.position.y + 150 } : viewportCenter());
    const node: WfNode = { id: nid, type: 'loam', position, selected: true, data: { wfType: type, config: defaultConfig(type) } };
    setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), node]);
    // Clicking a palette item with a single-output step selected chains the new step after it.
    if (from && !isTrigger(type) && sourceHandles(from.data.wfType, from.data.config).some((h) => h.id === null)) {
      setEdges((es) => addEdge({ id: `e_${Date.now().toString(36)}`, source: from.id, target: nid, sourceHandle: null, targetHandle: null, ...edgeStyle(null) }, es));
    }
    setSel(nid);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData('application/loam-node');
    if (!type || !types[type]) return;
    addNode(type, rf.screenToFlowPosition({ x: e.clientX - 100, y: e.clientY - 20 }));
  };

  const updateData = (nid: string, patch: Partial<WfNode['data']>) => setNodes((ns) => ns.map((n) => (n.id === nid ? { ...n, data: { ...n.data, ...patch } } : n)));
  const updateConfig = (nid: string, patch: any) => setNodes((ns) => ns.map((n) => (n.id === nid ? { ...n, data: { ...n.data, config: { ...n.data.config, ...patch } } } : n)));
  const deleteNode = (nid: string) => {
    setNodes((ns) => ns.filter((n) => n.id !== nid));
    setEdges((es) => es.filter((e) => e.source !== nid && e.target !== nid));
    setSel(null);
  };
  const duplicateNode = (nid: string) => {
    const n = nodes.find((x) => x.id === nid);
    if (!n || isTrigger(n.data.wfType)) return;
    const copyId = uniqueNodeId(n.data.wfType, new Set(nodes.map((x) => x.id)));
    setNodes((ns) => [...ns.map((x) => ({ ...x, selected: false })), { ...n, id: copyId, selected: true, position: { x: n.position.x + 40, y: n.position.y + 60 }, data: JSON.parse(JSON.stringify(n.data)) }]);
    setSel(copyId);
  };
  const renameNode = (from: string, to: string): string | null => {
    if (from === to) return null;
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(to)) return 'Use 1–60 letters, digits, underscores or dashes';
    if (nodes.some((n) => n.id === to)) return 'Another step already uses that id';
    setNodes((ns) => ns.map((n) => (n.id === from ? { ...n, id: to } : { ...n, data: { ...n.data, config: renameRefs(n.data.config, from, to) } })));
    setEdges((es) => es.map((e) => ({ ...e, source: e.source === from ? to : e.source, target: e.target === from ? to : e.target })));
    setSel(to);
    return null;
  };

  const selected = nodes.find((n) => n.id === sel) ?? null;
  const suggestions = useMemo(() => suggestionsFor(sel, nodes, edges, sctx), [sel, nodes, edges, sctx]);
  const triggerSample = trig ? (trig.data.wfType === 'trigger.schedule' ? trig.data.config.payload : trig.data.config.sample) ?? {} : {};

  const setTab = (t: string) => setSearch(t === 'runs' ? { tab: 'runs' } : {}, { replace: true });

  return (
    <MetaCtx.Provider value={{ types, statuses }}>
      <div className="wf-page">
        <div className="wf-bar">
          <div className="title">
            <Link to="/workflows" className="btn ghost icon" aria-label="All workflows" title="All workflows"><Icon name="chevLeft" /></Link>
            <Icon name="flow" />
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} aria-label="Workflow name" />
            <StatusBadge status={server.status} />
            <Badge tone={server.version ? undefined : 'warn'}>{server.version ? `v${server.version}` : 'unpublished'}</Badge>
            {server.version > 0 && unpublished && <Badge tone="warn" title="The draft differs from the published version">draft changes</Badge>}
            {dirty && <Badge tone="info">unsaved</Badge>}
          </div>
          {canEdit && (
            <div className="row wrap">
              <Button size="sm" icon="play" onClick={() => setTestOpen(true)}>Test run</Button>
              <Button size="sm" onClick={doSave} disabled={!dirty} loading={busy === 'save'}>Save draft</Button>
              <Button size="sm" variant={unpublished ? 'primary' : undefined} icon="upload" onClick={publish} loading={busy === 'publish'}>Publish</Button>
              {server.status === 'active' ? (
                <Button size="sm" icon="pause" onClick={() => setStatus('paused')} loading={busy === 'status'}>Pause</Button>
              ) : (
                <Button size="sm" icon="bolt" onClick={() => setStatus('active')} loading={busy === 'status'}>Activate</Button>
              )}
              <Menu
                align="right"
                trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label="More actions" />}
                items={[
                  { label: 'Duplicate workflow', icon: 'copy', onClick: duplicate, disabled: busy === 'dup' },
                  ...(server.status !== 'draft' ? [{ label: 'Return to draft (stop triggers)', icon: 'stop', onClick: () => setStatus('draft') }] : []),
                  ...(can('admin') ? [{ label: 'Share as template', icon: 'layers', onClick: () => setShareOpen(true) }] : []),
                  'sep' as const,
                  { label: 'Delete workflow', icon: 'trash', danger: true, onClick: remove },
                ]}
              />
            </div>
          )}
        </div>
        {publishError && (
          <div style={{ padding: '8px 12px', background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
            <div className="callout err">
              <Icon name="warn" />
              <div className="grow"><div className="bold">Publish failed</div><div className="small">{publishError}</div></div>
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setPublishError(null)} aria-label="Dismiss" />
            </div>
          </div>
        )}
        {testRunId && tab === 'editor' && (
          <div className="row wrap small" style={{ padding: '6px 12px', background: 'var(--info-soft)', borderBottom: '1px solid var(--border)' }}>
            <Icon name="play" size={14} />
            <span>Test run</span>
            {testRun.data ? <StatusBadge status={testRun.data.status} /> : <Spinner />}
            {testRun.data?.status === 'running' && <Spinner />}
            {testRun.data?.error && <span className="ellipsis" style={{ color: 'var(--err)', maxWidth: 420 }}>{testRun.data.error}</span>}
            <div className="grow" />
            <Button size="sm" variant="ghost" onClick={() => setSearch({ run: testRunId })}>View details</Button>
            <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setTestRunId(null)} aria-label="Clear test run" />
          </div>
        )}
        <div className="wf-tabs">
          <Tabs value={tab} onChange={setTab} tabs={[{ id: 'editor', label: 'Editor' }, { id: 'runs', label: 'Runs' }]} />
        </div>
        {tab === 'runs' ? (
          <div style={{ flex: 1, minHeight: 0 }}>
            <RunsPanel workflowId={id} runId={runId} onSelect={(rid) => setSearch(rid ? { run: rid } : { tab: 'runs' }, { replace: true })} />
          </div>
        ) : (
          <div className="wf-body">
            <Palette types={types} canEdit={canEdit} hasTrigger={!!trig} onAdd={(t) => addNode(t)} />
            <div className="wf-canvas" ref={wrap} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }} onDrop={onDrop}>
              <ReactFlow
                nodes={displayNodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                isValidConnection={isValidConnection}
                onNodeClick={(_e, n) => setSel(n.id)}
                onPaneClick={() => setSel(null)}
                onSelectionChange={onSelectionChange}
                nodesDraggable={canEdit}
                nodesConnectable={canEdit}
                edgesFocusable={canEdit}
                deleteKeyCode={canEdit ? ['Backspace', 'Delete'] : null}
                fitView
                fitViewOptions={{ padding: 0.25, maxZoom: 1.1 }}
                minZoom={0.2}
                defaultEdgeOptions={{ type: 'smoothstep' }}
                proOptions={{ hideAttribution: true }}
              >
                <Background gap={18} size={1} color="var(--border)" />
                <Controls showInteractive={false} />
                <MiniMap pannable zoomable className="hide-sm" nodeColor="var(--border-strong)" maskColor="rgba(0,0,0,0.06)" />
              </ReactFlow>
              {!nodes.length && (
                <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
                  <div className="muted small">Add a trigger from the palette to start.</div>
                </div>
              )}
            </div>
            <aside className="wf-panel">
              {selected ? (
                <NodePanel
                  key={selected.id}
                  node={selected}
                  meta={types[selected.data.wfType]}
                  workflow={server}
                  canEdit={canEdit}
                  suggestions={suggestions}
                  onData={(p) => updateData(selected.id, p)}
                  onConfig={(p) => updateConfig(selected.id, p)}
                  onDelete={() => deleteNode(selected.id)}
                  onDuplicate={() => duplicateNode(selected.id)}
                  onRename={(to) => renameNode(selected.id, to)}
                  onClose={() => setSel(null)}
                  ensureSaved={ensureSaved}
                  defaultContext={testRun.data?.context ?? { trigger: triggerSample, steps: {}, vars: {} }}
                />
              ) : (
                <WorkflowPanel
                  server={server}
                  canEdit={canEdit}
                  name={name}
                  description={description}
                  maxConc={maxConc}
                  onDescription={setDescription}
                  onMaxConc={setMaxConc}
                  nodes={nodes}
                  types={types}
                  onSelect={setSel}
                  onTest={() => setTestOpen(true)}
                  onOpenRuns={() => setTab('runs')}
                />
              )}
            </aside>
          </div>
        )}
      </div>
      {testOpen && (
        <TestRunModal
          initial={triggerSample}
          dirty={dirty}
          onClose={() => setTestOpen(false)}
          onRun={async (data) => {
            await ensureSaved();
            const r = await api.post(`/workflows/${id}/run`, { data, test: true });
            setTestRunId(r.id);
            setTestOpen(false);
            toast('Test run started');
          }}
        />
      )}
      {shareOpen && <PublishTemplateModal kind="workflow" sourceId={id} defaultName={name} defaultDescription={description} onClose={() => setShareOpen(false)} />}
    </MetaCtx.Provider>
  );
}

// ------------------------------------------------------------------------------------------------ palette

function Palette({ types, canEdit, hasTrigger, onAdd }: { types: Record<string, NodeMeta>; canEdit: boolean; hasTrigger: boolean; onAdd: (t: string) => void }) {
  const [q, setQ] = useState('');
  const entries = Object.entries(types).filter(([t, m]) => !q || m.label.toLowerCase().includes(q.toLowerCase()) || t.includes(q.toLowerCase()));
  return (
    <div className="wf-palette" aria-label="Step palette">
      <div style={{ padding: '2px 2px 4px', width: '100%' }}>
        <Input sm placeholder="Search steps…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {!canEdit && <div className="tiny faint" style={{ padding: 6 }}>View only — editors can change workflows.</div>}
      {CATEGORIES.map((c) => {
        const items = entries.filter(([, m]) => m.category === c.id);
        if (!items.length) return null;
        return (
          <React.Fragment key={c.id}>
            <div className="grp">{c.label}{c.id === 'trigger' && hasTrigger ? ' · replaces current' : ''}</div>
            {items.map(([t, m]) => (
              // A div rather than a button: Firefox does not start HTML5 drags from <button>.
              <div
                key={t}
                role="button"
                tabIndex={canEdit ? 0 : -1}
                aria-disabled={!canEdit}
                className="item"
                draggable={canEdit}
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/loam-node', t);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => canEdit && onAdd(t)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && canEdit && (e.preventDefault(), onAdd(t))}
                title="Click to add (after the selected step) or drag onto the canvas"
              >
                <span className={`badge cat-${m.category}`} style={{ padding: 3 }}><Icon name={TYPE_ICON[t] ?? 'bolt'} size={12} /></span>
                <span className="ellipsis">{m.label}</span>
              </div>
            ))}
          </React.Fragment>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ workflow panel

function WorkflowPanel({ server, canEdit, description, maxConc, onDescription, onMaxConc, nodes, types, onSelect, onTest, onOpenRuns }: { server: any; canEdit: boolean; name: string; description: string; maxConc: number | undefined; onDescription: (v: string) => void; onMaxConc: (v: number | undefined) => void; nodes: WfNode[]; types: Record<string, NodeMeta>; onSelect: (id: string) => void; onTest: () => void; onOpenRuns: () => void }) {
  const issues = nodes.map((n) => ({ n, issue: needsSetup(n.data.wfType, n.data.config) })).filter((x) => x.issue);
  const triggers = nodes.filter((n) => isTrigger(n.data.wfType));
  return (
    <>
      <div className="head">
        <Icon name="flow" />
        <div className="bold grow">Workflow</div>
        <Button size="sm" variant="ghost" icon="history" onClick={onOpenRuns}>Runs</Button>
      </div>
      <div className="body">
        <fieldset disabled={!canEdit}>
          <Field label="Description">
            <Textarea rows={3} value={description} onChange={(e) => onDescription(e.target.value)} placeholder="What this workflow does" />
          </Field>
          <Field label="Max concurrent runs" hint="0 or blank means unlimited. Extra runs wait and start as others finish.">
            <NumberInput value={maxConc} min={0} max={1000} onChange={onMaxConc} placeholder="Unlimited" />
          </Field>
        </fieldset>
        {triggers.length !== 1 && <Callout tone="warn">{triggers.length ? 'Only one trigger is allowed.' : 'Add a trigger from the palette.'}</Callout>}
        {issues.length > 0 && (
          <div className="col" style={{ gap: 4 }}>
            <div className="label">Needs setup</div>
            {issues.map(({ n, issue }) => (
              <button key={n.id} className="auto-pick" onClick={() => onSelect(n.id)}>
                <span className="small bold">{n.data.label || types[n.data.wfType]?.label} <span className="faint mono tiny">{n.id}</span></span>
                <span className="tiny" style={{ color: 'var(--warn)' }}>{issue}</span>
              </button>
            ))}
          </div>
        )}
        {canEdit && <Button icon="play" onClick={onTest}>Test run with sample data</Button>}
        <div className="col" style={{ gap: 6 }}>
          <div className="label">Status</div>
          <div className="small">
            <StatusBadge status={server.status} /> {server.status === 'active' ? 'Triggers start runs on the published version.' : server.status === 'paused' ? 'Runs started while paused are held until you activate.' : 'Triggers are off.'}
          </div>
          {server.webhook && (
            <div className="small muted">Webhook: {server.webhook.request_count} requests · last {server.webhook.last_received_at ? ago(server.webhook.last_received_at) : 'never'}</div>
          )}
        </div>
        <div className="col" style={{ gap: 6 }}>
          <div className="label">Versions</div>
          {!server.versions?.length && <div className="small faint">Not published yet. Publishing validates the draft and snapshots it as a new version; running work stays on the version it started with.</div>}
          {(server.versions ?? []).map((v: any) => (
            <div key={v.id} className="row between small">
              <span><b>v{v.version}</b>{v.version === server.version && <Badge tone="ok">live</Badge>}</span>
              <span className="faint">{fmtDate(v.created_at)}</span>
            </div>
          ))}
        </div>
        <div className="tiny faint">
          Drag steps from the palette, connect the bottom handle of one step to the top of the next. If / else has true and false handles, Branch has one per case plus default, and steps have a red error handle for failure paths. Press Delete to remove the selection. Ctrl S saves.
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ node panel

function NodePanel({ node, meta, workflow, canEdit, suggestions, onData, onConfig, onDelete, onDuplicate, onRename, onClose, ensureSaved, defaultContext }: { node: WfNode; meta?: NodeMeta; workflow: any; canEdit: boolean; suggestions: string[]; onData: (p: any) => void; onConfig: (p: any) => void; onDelete: () => void; onDuplicate: () => void; onRename: (to: string) => string | null; onClose: () => void; ensureSaved: () => Promise<void>; defaultContext: any }) {
  const trigger = isTrigger(node.data.wfType);
  const [tab, setTab] = useState('setup');
  const issue = needsSetup(node.data.wfType, node.data.config);
  return (
    <>
      <div className="head">
        <span className={`badge cat-${meta?.category ?? 'flow'}`} style={{ padding: 4 }}><Icon name={TYPE_ICON[node.data.wfType] ?? 'bolt'} size={14} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="bold ellipsis">{node.data.label || meta?.label || node.data.wfType}</div>
          <div className="tiny faint mono ellipsis">{node.data.wfType} · {node.id}</div>
        </div>
        {canEdit && !trigger && <Button size="sm" variant="ghost" iconOnly icon="copy" onClick={onDuplicate} aria-label="Duplicate step" title="Duplicate step" />}
        {canEdit && <Button size="sm" variant="ghost" iconOnly icon="trash" onClick={onDelete} aria-label="Delete step" title="Delete step" />}
        <Button size="sm" variant="ghost" iconOnly icon="x" onClick={onClose} aria-label="Close panel" />
      </div>
      <div style={{ paddingTop: 8 }}>
        <Tabs value={tab} onChange={setTab} tabs={[{ id: 'setup', label: 'Setup' }, { id: 'settings', label: 'Settings' }, ...(trigger ? [] : [{ id: 'test', label: 'Test step' }])]} />
      </div>
      <div className="body" style={{ paddingTop: 0 }}>
        {tab === 'setup' && (
          <fieldset disabled={!canEdit}>
            <Field label="Label">
              <Input value={node.data.label ?? ''} placeholder={meta?.label} onChange={(e) => onData({ label: e.target.value || undefined })} />
            </Field>
            {issue && <Callout tone="warn">{issue}</Callout>}
            <NodeConfigForm nodeId={node.id} type={node.data.wfType} config={node.data.config} onChange={onConfig} suggestions={suggestions} workflow={workflow} />
          </fieldset>
        )}
        {tab === 'settings' && <NodeSettings node={node} canEdit={canEdit} onData={onData} onRename={onRename} trigger={trigger} />}
        {tab === 'test' && <StepTest node={node} workflowId={workflow.id} canEdit={canEdit} ensureSaved={ensureSaved} defaultContext={defaultContext} />}
      </div>
    </>
  );
}

function NodeSettings({ node, canEdit, onData, onRename, trigger }: { node: WfNode; canEdit: boolean; onData: (p: any) => void; onRename: (to: string) => string | null; trigger: boolean }) {
  const [nid, setNid] = useState(node.id);
  const [err, setErr] = useState<string | null>(null);
  const retry = node.data.retry ?? {};
  return (
    <fieldset disabled={!canEdit}>
      <Field label="Step id" hint="Other steps reference this step's output as {{steps.<id>.field}}. Renaming updates references in this workflow." error={err}>
        <div className="row">
          <Input className="code" value={nid} onChange={(e) => setNid(e.target.value)} />
          <Button size="sm" disabled={nid === node.id} onClick={() => setErr(onRename(nid.trim()))}>Rename</Button>
        </div>
      </Field>
      {!trigger && (
        <>
          <div className="grid cols-2">
            <Field label="Attempts" hint="1 = no retries">
              <NumberInput value={retry.max_attempts} min={1} max={10} placeholder="1" onChange={(n) => onData({ retry: { ...retry, max_attempts: n } })} />
            </Field>
            <Field label="Backoff (seconds)" hint="Doubles after each attempt">
              <NumberInput value={retry.backoff_seconds} min={1} max={3600} placeholder="30" onChange={(n) => onData({ retry: { ...retry, backoff_seconds: n } })} />
            </Field>
          </div>
          <Switch on={!!node.data.continue_on_error} onChange={(v) => onData({ continue_on_error: v || undefined })} label={<span className="small">Continue on error — follow the normal path even if this step fails</span>} />
          <div className="small faint">To handle failures differently, connect the red <b>error</b> handle to another step. Failures routed to an error path or continued do not fail the run.</div>
        </>
      )}
    </fieldset>
  );
}

function StepTest({ node, workflowId, canEdit, ensureSaved, defaultContext }: { node: WfNode; workflowId: string; canEdit: boolean; ensureSaved: () => Promise<void>; defaultContext: any }) {
  const [ctx, setCtx] = useState<any>(() => ({ trigger: defaultContext?.trigger ?? {}, steps: defaultContext?.steps ?? {}, vars: defaultContext?.vars ?? {} }));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<any>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      await ensureSaved();
      setResult(await api.post(`/workflows/${workflowId}/nodes/${encodeURIComponent(node.id)}/test`, ctx));
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col" style={{ gap: 10 }}>
      <Callout tone="warn">Runs this one step for real against the sample context (it can write to tables and CRMs, send messages and spend credits). The draft is saved first.</Callout>
      <Field label="Sample context" hint="trigger: the trigger payload · steps: outputs of earlier steps by id · vars: values set by Transform/Score. Prefilled from the latest test run when there is one.">
        <JsonInput value={ctx} onChange={setCtx} rows={10} />
      </Field>
      {canEdit ? <Button variant="primary" icon="play" loading={busy} onClick={run}>Test this step</Button> : <div className="small faint">Editors can test steps.</div>}
      {error && <ErrorBox error={error} />}
      {result && (
        <div className="col" style={{ gap: 8 }}>
          <div className="row">
            <StatusBadge status={result.ok ? 'succeeded' : 'failed'} />
            {result.handle && <Badge tone="violet">next: {result.handle}</Badge>}
          </div>
          {result.error && <div className="callout err small" style={{ overflowWrap: 'anywhere' }}><Icon name="warn" /><div className="grow">{result.error}</div></div>}
          {result.logs?.length > 0 && <div className="logs">{result.logs.join('\n')}</div>}
          {result.ok && (
            <div>
              <div className="label">Output</div>
              <JsonView value={result.output} max={12000} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ test run

function TestRunModal({ initial, dirty, onClose, onRun }: { initial: any; dirty: boolean; onClose: () => void; onRun: (data: any) => Promise<void> }) {
  const [data, setData] = useState<any>(initial ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRun(data && typeof data === 'object' && !Array.isArray(data) ? data : {});
    } catch (e: any) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Test run"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="play" loading={busy} onClick={go}>{dirty ? 'Save draft & run' : 'Run test'}</Button>
        </>
      }
    >
      <div className="small muted">Runs the current draft end to end with this payload as the trigger data. Steps perform their real actions; test runs are labelled in the run history. Step status shows live on the canvas.</div>
      <Field label="Trigger payload (JSON object)">
        <JsonInput value={data} onChange={setData} rows={12} />
      </Field>
      {error && <ErrorBox error={error} />}
    </Modal>
  );
}

export { duration };
