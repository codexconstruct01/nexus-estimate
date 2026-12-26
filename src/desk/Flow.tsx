import { useCallback, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { addEdge, applyEdgeChanges, applyNodeChanges, Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type EdgeChange, type Node, type NodeChange, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { patch, put, type Campaign } from './desk';
import { Icon, type IconName } from '../takeoff/icons';
import { useAction } from './ui';

/** The drawing as the desk service stores it (desk/engine/flow.js). */
export interface FlowData { nodes: { id: string; type: Kind; x: number; y: number; d: Data }[]; edges: { from: string; port: string; to: string }[] }
type Kind = 'start' | 'email' | 'wait' | 'cond' | 'split' | 'task' | 'chat' | 'end';
interface Data { step?: number; days?: number; pct?: number; title?: string; text?: string; check?: string; n?: number; [k: string]: unknown }
const KIND: Record<Kind, { label: string; icon: IconName; tip: string; ports: string[] }> = {
  start: { label: 'Start', icon: 'flag', tip: 'Every supplier on the list starts here', ports: ['next'] }, email: { label: 'Email', icon: 'send', tip: 'One of the emails from the Emails step', ports: ['next'] }, wait: { label: 'Wait', icon: 'arc', tip: 'Days until the next step', ports: ['next'] },
  cond: { label: 'Question', icon: 'compare', tip: 'Go one way or the other', ports: ['yes', 'no'] }, split: { label: 'A or B', icon: 'sort', tip: 'Share the suppliers between two ways, to see what works better', ports: ['a', 'b'] }, task: { label: 'To-do for us', icon: 'check', tip: 'Puts a task on your list', ports: ['next'] },
  chat: { label: 'Team chat', icon: 'callout', tip: 'Posts a line in the project channel', ports: ['next'] }, end: { label: 'End', icon: 'x', tip: 'No more emails', ports: [] } };
const CHECK: Record<string, string> = { opened: 'Opened an email?', clicked: 'Clicked a link?', replied: 'Answered?', out_of_office: 'Out of office?', quotes_n: 'Package has enough quotes?', bid_near: 'Bid date close?', quoted_before: 'Quoted for us before?' };
const PORT: Record<string, string> = { next: '', yes: 'Yes', no: 'No', a: 'A', b: 'B' };
type N = Node<Data, Kind>;

const say = (t: Kind, d: Data, c: Campaign) => t === 'email' ? `Email ${(d.step ?? 0) + 1}: ${c.steps[d.step ?? 0]?.variants[0]?.subject || 'in the same thread'}` : t === 'wait' ? `${d.days} day${d.days === 1 ? '' : 's'}` : t === 'cond' ? `${CHECK[d.check ?? 'opened']}${d.check === 'quotes_n' ? ` (${d.n} or more)` : d.check === 'bid_near' ? ` (${d.n} days or less)` : ''}` : t === 'split' ? `${d.pct}% go A, ${100 - (d.pct ?? 50)}% go B` : t === 'task' ? d.title || 'Write what to do' : t === 'chat' ? d.text || 'Write the message' : KIND[t].tip;
let campaign: Campaign; // the steps shown inside the boxes; set by the one canvas on the page before it draws
function Box({ type, data, selected }: NodeProps<N>) {
  const k = KIND[type]; const here = Number(data.here) || 0;
  return <div className={`fl-node${selected ? ' on' : ''} ${type}`}>{type !== 'start' && <Handle type="target" position={Position.Top} />}<div className="fl-head"><Icon name={k.icon} size={14} />{k.label}{here > 0 && <span className="badge accent" style={{ marginLeft: 'auto' }}>{here} here</span>}</div><div className="fl-text">{say(type, data, campaign)}</div>
    {k.ports.length > 1 && <div className="fl-ports">{k.ports.map((p) => <span key={p}>{PORT[p]}</span>)}</div>}{k.ports.map((p, i) => <Handle key={p} id={p} type="source" position={Position.Bottom} style={{ left: `${((i + 0.5) / k.ports.length) * 100}%` }} title={PORT[p] || 'Next step'} />)}</div>;
}
const types = Object.fromEntries(Object.keys(KIND).map((k) => [k, Box]));

export default function Flow(p: { pid: number; campaign: Campaign; reload: () => void }) { return <ReactFlowProvider><Canvas {...p} /></ReactFlowProvider>; }

function Canvas({ pid, campaign: c, reload }: { pid: number; campaign: Campaign; reload: () => void }) {
  campaign = c;
  const start = c.flow; const act = useAction(); const rf = useReactFlow(); const wrap = useRef<HTMLDivElement>(null); const last = useRef(0);
  const here = useMemo(() => { const m = new Map<string, number>(); for (const v of c.vendors) if (v.node && v.status === 'in_progress') m.set(v.node, (m.get(v.node) ?? 0) + 1); return m; }, [c.vendors]);
  const [nodes, setNodes] = useState<N[]>(() => start.nodes.map((n) => ({ id: n.id, type: n.type, position: { x: n.x, y: n.y }, data: n.d, deletable: n.type !== 'start' })));
  const [edges, setEdges] = useState<Edge[]>(() => start.edges.map((e) => line(e.from, e.port, e.to)));
  const [dirty, setDirty] = useState(false);
  const picked = nodes.find((n) => n.selected); const shown = nodes.map((n) => ({ ...n, data: { ...n.data, here: here.get(n.id) ?? 0 } }));
  const onNodes = useCallback((ch: NodeChange<N>[]) => { setNodes((n) => applyNodeChanges(ch, n)); if (ch.some((x) => (x.type === 'position' && x.dragging) || x.type === 'remove')) setDirty(true); }, []);
  const onEdges = useCallback((ch: EdgeChange[]) => { setEdges((e) => applyEdgeChanges(ch, e)); if (ch.some((x) => x.type === 'remove')) setDirty(true); }, []);
  // An exit leads to one step, so a new line from it replaces the old one.
  const onConnect = useCallback((x: Connection) => { setEdges((e) => addEdge(line(x.source, x.sourceHandle ?? 'next', x.target), e.filter((o) => !(o.source === x.source && o.sourceHandle === x.sourceHandle)))); setDirty(true); }, []);
  const set = (d: Data) => { setNodes((ns) => ns.map((n) => (n.id === picked!.id ? { ...n, data: { ...n.data, ...d } } : n))); setDirty(true); };
  const loose = nodes.filter((n) => n.type !== 'start' && !edges.some((e) => e.target === n.id)).length;
  const free = c.steps.findIndex((_, i) => !nodes.some((n) => n.type === 'email' && n.data.step === i));
  const add = (type: Kind, at?: { x: number; y: number }) => {
    const id = `${type}${Date.now().toString(36)}${(last.current += 1)}`; const data: Data = type === 'email' ? { step: Math.max(0, free) } : type === 'wait' ? { days: 2 } : type === 'cond' ? { check: 'opened', n: 3 } : type === 'split' ? { pct: 50 } : type === 'task' ? { title: 'Call this supplier' } : type === 'chat' ? { text: 'has not answered yet' } : {};
    const from = picked && KIND[picked.type!].ports.find((q) => !edges.some((e) => e.source === picked.id && e.sourceHandle === q));
    const position = at ?? (picked ? { x: picked.position.x, y: picked.position.y + 120 } : rf.screenToFlowPosition({ x: (wrap.current?.getBoundingClientRect().left ?? 0) + 260, y: (wrap.current?.getBoundingClientRect().top ?? 0) + 120 }));
    // Under a step that already leads somewhere, the new one slots in between and everything below moves down.
    const old = !at && picked && !from ? edges.find((e) => e.source === picked.id && e.sourceHandle === KIND[picked.type!].ports[0]) : undefined; const down = old ? picked!.position.y : Infinity;
    setNodes((n) => [...n.map((x) => ({ ...x, selected: false, position: x.position.y > down ? { x: x.position.x, y: x.position.y + 120 } : x.position })), { id, type, position, data, selected: true }]);
    if (old) setEdges((e) => [...e.filter((x) => x.id !== old.id), line(old.source, old.sourceHandle ?? 'next', id), ...(KIND[type].ports.length ? [line(id, KIND[type].ports[0], old.target)] : [])]); else if (!at && picked && from) setEdges((e) => [...e, line(picked.id, from, id)]); setDirty(true);
  };
  const drop = (e: DragEvent) => { e.preventDefault(); const k = e.dataTransfer.getData('text/nexus-step') as Kind; if (k in KIND) add(k, rf.screenToFlowPosition({ x: e.clientX - 100, y: e.clientY - 20 })); };
  const flow = (): FlowData => ({ nodes: nodes.map((n) => ({ id: n.id, type: n.type!, x: n.position.x, y: n.position.y, d: n.data })), edges: edges.map((e) => ({ from: e.source, port: e.sourceHandle ?? 'next', to: e.target })) });
  const save = (on: boolean) => void act.run(async () => { await put(`/projects/${pid}/campaign/flow`, { flow: flow(), on }); setDirty(false); reload(); return on ? 'Saved. This workflow now decides what each supplier gets next.' : 'Saved. The campaign follows the plain list of emails.'; });
  return (
    <>{act.view}
      <div className="card dk-launch"><div><b>{c.flow_on ? 'The workflow runs this campaign' : 'The plain list of emails runs this campaign'}</b><span className="small muted">The stop rules always come first: an answer, a no-bid or a removed address ends the emails on every path.</span></div>{loose > 0 && <span className="small" style={{ color: 'var(--warn)' }}>{loose} step{loose > 1 ? 's are' : ' is'} not connected and will be skipped</span>}{dirty && <span className="small muted">Not saved yet</span>}
        {c.flow_on ? <><button className="btn" disabled={act.busy} onClick={() => save(false)}>Use the plain list instead</button><button className="btn primary" disabled={act.busy || !dirty} onClick={() => save(true)}>Save workflow</button></> : <><button className="btn" disabled={act.busy || !dirty} onClick={() => save(false)}>Save drawing</button><button className="btn primary" disabled={act.busy} onClick={() => save(true)}>Use this workflow</button></>}</div>
      <div className="fl-wrap">
        <aside className="card fl-side"><div className="pane-head"><h3>Add a step</h3></div><div className="fl-add">{(Object.keys(KIND) as Kind[]).filter((k) => k !== 'start').map((k) => <button key={k} className="btn" draggable title={KIND[k].tip} disabled={k === 'email' && free < 0} onDragStart={(e) => { e.dataTransfer.setData('text/nexus-step', k); e.dataTransfer.effectAllowed = 'move'; }} onClick={() => add(k)}><Icon name={KIND[k].icon} size={15} />{KIND[k].label}</button>)}</div>
          <p className="small muted" style={{ margin: 0, padding: '0 14px 12px' }}>Drag a step onto the canvas, or click to add it under the selected one. Draw a line from the dot at the bottom of a step to the next.{free < 0 && ' Every email is on the canvas; add more on the Emails step.'}</p>
          {picked && <div className="card-pad dk-col" style={{ borderTop: '1px solid var(--line-2)' }}><b>{KIND[picked.type!].label}</b>
            {picked.type === 'email' && <label className="field">Which email<select value={picked.data.step} onChange={(e) => set({ step: Number(e.target.value) })}>{c.steps.map((s, i) => <option key={i} value={i}>Email {i + 1}{s.variants[0]?.subject ? `: ${s.variants[0].subject.slice(0, 40)}` : ''}</option>)}</select></label>}
            {picked.type === 'wait' && <label className="field">Days<input type="number" min={1} max={60} value={picked.data.days} onChange={(e) => set({ days: Number(e.target.value) })} /></label>}
            {picked.type === 'split' && <label className="field">Percent that go A<input type="number" min={1} max={99} value={picked.data.pct} onChange={(e) => set({ pct: Number(e.target.value) })} /></label>}
            {picked.type === 'task' && <label className="field">What to do<input value={picked.data.title} onChange={(e) => set({ title: e.target.value })} /></label>}
            {picked.type === 'chat' && <label className="field">Message, after the supplier's name<input value={picked.data.text} onChange={(e) => set({ text: e.target.value })} /></label>}
            {picked.type === 'cond' && <><label className="field">Question<select value={picked.data.check} onChange={(e) => set({ check: e.target.value })}>{Object.entries(CHECK).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>{['quotes_n', 'bid_near'].includes(picked.data.check ?? '') && <label className="field">{picked.data.check === 'quotes_n' ? 'Quotes' : 'Days'}<input type="number" min={1} max={60} value={picked.data.n} onChange={(e) => set({ n: Number(e.target.value) })} /></label>}
              {['opened', 'clicked'].includes(picked.data.check ?? '') && !c.track && <span className="small" style={{ color: 'var(--warn)' }}>Tracking is off, so the answer is always No. Switch it on under Send.</span>}{picked.data.check === 'replied' && c.rules.stop_on_reply && <span className="small muted">Answers already stop the emails (stop rules), so this is always No.</span>}</>}
            {picked.type !== 'start' && <button className="btn sm danger" onClick={() => { setNodes((n) => n.filter((x) => x.id !== picked.id)); setEdges((e) => e.filter((x) => x.source !== picked.id && x.target !== picked.id)); setDirty(true); }}>Remove this step</button>}</div>}</aside>
        <div className="card fl-canvas" ref={wrap} onDrop={drop} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}><ReactFlow nodes={shown} edges={edges} nodeTypes={types} onNodesChange={onNodes} onEdgesChange={onEdges} onConnect={onConnect} fitView fitViewOptions={{ maxZoom: 0.9 }} minZoom={0.2} deleteKeyCode={['Delete', 'Backspace']} colorMode="system"><Background /><Controls showInteractive={false} /></ReactFlow></div>
      </div></>
  );
}
const line = (source: string, port: string, target: string): Edge => ({ id: `${source}-${port}-${target}`, source, sourceHandle: port, target, label: PORT[port] || undefined });

/** Opens and clicks, per campaign. Only with a public address, because the recipient's mail program has to reach it. */
export function TrackingCard({ pid, campaign: c, reload }: { pid: number; campaign: Campaign; reload: () => void }) {
  const act = useAction();
  return <div className="card card-pad" style={{ marginBottom: 14 }}>{act.view}<label className="row" style={{ alignItems: 'flex-start' }}><input type="checkbox" style={{ marginTop: 4 }} checked={!!c.track} disabled={act.busy || (!c.public_url && !c.track)} onChange={(e) => { const track = e.target.checked; void act.run(async () => { await patch(`/projects/${pid}/campaign`, { track }); reload(); }); }} /><span><b>Track opened emails and clicked links</b><br /><span className="small muted">{c.public_url ? 'Opens are a hint only: some mail programs load pictures by themselves, others never do. Clicks are reliable.' : <>Needs a public web address. <Link to="/connections">Set it up</Link></>}</span></span></label>
    {c.tracked.length > 0 && <table className="tbl" style={{ marginTop: 10 }}><thead><tr><th>Email</th><th className="num">Sent</th><th className="num">Opened</th><th className="num">Clicked</th></tr></thead><tbody>{c.tracked.map((t) => <tr key={t.step}><td>Email {t.step}</td><td className="num">{t.sent}</td><td className="num">{t.opened}</td><td className="num">{t.clicked}</td></tr>)}</tbody></table>}</div>;
}
