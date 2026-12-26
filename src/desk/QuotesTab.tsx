import { lazy, Suspense, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, money, num, type Estimate, type Project } from '../api';
import { useAsync } from '../useAsync';
import { day, del, desk, patch, post, put, vendorState, when, type Campaign, type Mailbox, type Package, type Preflight, type Rules, type Step, type Supplier, type Vendor } from './desk';
import { Replies, Thread } from './Thread';
import CompareQuotes from './CompareQuotes';
import { Cell, Dialog, Stats, useAction } from './ui';

// The drawing library is large, so it loads only when the workflow is opened.
const Flow = lazy(() => import('./Flow')); const TrackingCard = lazy(() => import('./Flow').then((m) => ({ default: m.TrackingCard })));

const STEPS = [['materials', 'Materials'], ['vendors', 'Suppliers'], ['emails', 'Emails'], ['workflow', 'Workflow'], ['rules', 'Stop rules'], ['send', 'Send'], ['replies', 'Replies'], ['quotes', 'Quotes'], ['results', 'Results']] as const;
type StepKey = (typeof STEPS)[number][0];
interface Ctx { project: Project; packages: Package[]; campaign: Campaign; reload: () => void }

/** Supplier quotes for one project: from the material list to prices in the estimate. */
export default function QuotesTab({ project }: { project: Project }) {
  const pid = project.id;
  const [params, setParams] = useSearchParams();
  const packages = useAsync(() => desk<Package[]>(`/projects/${pid}/packages`), [pid]);
  const campaign = useAsync(() => desk<Campaign>(`/projects/${pid}/campaign`), [pid]);
  const error = packages.error || campaign.error;
  if (error) return <div className="error">{error}</div>;
  if (!packages.data || !campaign.data) return <div className="empty">Loading…</div>;
  const c = campaign.data;
  const ctx: Ctx = { project, packages: packages.data, campaign: c, reload: () => { void packages.reload(); void campaign.reload(); } };
  const items = packages.data.reduce((t, p) => t + p.items.length, 0);
  const done: Record<StepKey, boolean> = {
    materials: items > 0, vendors: c.vendors.length > 0, emails: c.vendors.length > 0 && c.steps.length > 0, workflow: c.flow_on > 0, rules: c.status !== 'draft', send: c.status !== 'draft',
    replies: c.vendors.some((v) => v.category), quotes: c.vendors.some((v) => v.has_quote), results: false,
  };
  const first: StepKey = !items ? 'materials' : !c.vendors.length ? 'vendors' : c.status === 'draft' ? 'send' : 'results';
  const step = (STEPS.find(([k]) => k === params.get('step'))?.[0] ?? first) as StepKey;
  return (
    <>
      <nav className="dk-steps" aria-label="Quote request steps">
        {STEPS.map(([k, label], i) => <button key={k} aria-current={k === step ? 'step' : undefined} onClick={() => setParams({ step: k }, { replace: true })}><i className={done[k] ? 'done' : ''}>{done[k] ? '✓' : i + 1}</i>{label}</button>)}
      </nav>
      {c.test_messages > 0 && step !== 'send' && <div className="dk-warn">Test run: the emails here were not delivered to anyone.</div>}
      {step === 'materials' && <Materials {...ctx} />}
      {step === 'vendors' && <Vendors {...ctx} />}
      {step === 'emails' && <Emails {...ctx} />}
      {step === 'workflow' && <Suspense fallback={<div className="empty">Loading…</div>}><Flow key={c.steps.length} pid={pid} campaign={c} reload={ctx.reload} /></Suspense>}
      {step === 'rules' && <RulesStep {...ctx} />}
      {step === 'send' && <Send {...ctx} />}
      {step === 'replies' && <Replies pid={pid} />}
      {step === 'quotes' && <CompareQuotes pid={pid} vendors={c.vendors} onChanged={ctx.reload} />}
      {step === 'results' && <Results {...ctx} />}
    </>
  );
}

// ---------- 1. Materials ----------
function Materials({ project, packages, reload }: Ctx) {
  const [name, setName] = useState('');
  const [adding, setAdding] = useState<Package | null>(null);
  const changed = useAsync(() => desk<{ id: number; description: string; qty: number; unit: string; new_qty: number | null; new_unit: string | null }[]>(`/projects/${project.id}/changed-items`), [project.id, packages]);
  const act = useAction();
  const save = (fn: () => Promise<unknown>) => void act.run(async () => { await fn(); reload(); });
  return (
    <>
      {act.view}
      {!!changed.data?.length && <div className="dk-warn"><span style={{ flex: 1 }}>{changed.data.length} item{changed.data.length > 1 ? 's' : ''} no longer match the estimate, for example {changed.data[0].description}: {num(changed.data[0].qty, 1)} here, {changed.data[0].new_qty === null ? 'removed from the estimate' : `${num(changed.data[0].new_qty, 1)} ${changed.data[0].new_unit} there`}.</span>
        <button className="btn sm" disabled={act.busy} onClick={() => save(() => post(`/projects/${project.id}/changed-items`))}>Update the lists</button></div>}
      <div className="row" style={{ marginBottom: 14 }}>
        <input style={{ flex: 1, maxWidth: 360 }} placeholder="New package, for example Lighting fixtures" aria-label="New package name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary" disabled={!name.trim() || act.busy} onClick={() => save(async () => { await post(`/projects/${project.id}/packages`, { name }); setName(''); })}>Add package</button>
      </div>
      {!packages.length && <div className="card empty">A package is what one kind of supplier prices together, such as lighting, gear or insulation. Add one, then fill it from the estimate.</div>}
      {packages.map((p) => (
        <section key={p.id} className="card" style={{ marginBottom: 14 }}>
          <div className="pane-head" style={{ flexWrap: 'wrap' }}>
            <label className="field" style={{ flex: 2, minWidth: 180 }}>Package<Cell label="Package name" value={p.name} onSave={(v) => save(() => patch(`/packages/${p.id}`, { name: v }))} /></label>
            <label className="field" style={{ width: 130 }}>Spec section<Cell label="Spec section" placeholder="26 51 00" value={p.spec_section} onSave={(v) => save(() => patch(`/packages/${p.id}`, { spec_section: v }))} /></label>
            <label className="field">Quotes due<input type="date" value={p.quote_due} onChange={(e) => { const v = e.target.value; save(() => patch(`/packages/${p.id}`, { quote_due: v })); }} /></label>
            <button className="btn" onClick={() => setAdding(p)}>Add from estimate</button>
            <button className="btn" onClick={() => save(() => post(`/packages/${p.id}/items`, { items: [{ description: 'New item', qty: 1, unit: 'EA' }] }))}>+ Item</button>
            {p.items.length > 0 && <a className="btn" href={`/api/desk/packages/${p.id}/list.csv`}>Excel list</a>}
            <button className="btn danger" onClick={() => { if (confirm(`Delete the package "${p.name}"?`)) save(() => del(`/packages/${p.id}`)); }}>Delete</button>
          </div>
          {p.items.length > 0 ? (
            <div className="table-wrap" style={{ maxHeight: 360 }}><table className="tbl">
              <thead><tr><th>Material</th><th className="num" style={{ width: 110 }}>Quantity</th><th style={{ width: 80 }}>Unit</th><th style={{ width: 110 }}>Estimate</th><th style={{ width: 40 }} /></tr></thead>
              <tbody>{p.items.map((i) => (
                <tr key={i.id}><td><Cell label="Material" value={i.description} onSave={(v) => save(() => patch(`/items/${i.id}`, { description: v }))} /></td>
                  <td><Cell label="Quantity" type="number" className="num" value={i.qty} onSave={(v) => save(() => patch(`/items/${i.id}`, { qty: Number(v) || 0 }))} /></td>
                  <td><Cell label="Unit" value={i.unit} onSave={(v) => save(() => patch(`/items/${i.id}`, { unit: v }))} /></td>
                  <td>{i.estimate_line_id ? <span className="badge ok">Linked</span> : <span className="badge">Not linked</span>}</td>
                  <td><button className="btn icon sm" aria-label={`Remove ${i.description}`} onClick={() => save(() => del(`/items/${i.id}`))}>×</button></td></tr>))}</tbody>
            </table></div>
          ) : <div className="empty">No materials yet.</div>}
          {p.items.length > 0 && <div className="small muted" style={{ padding: '8px 12px' }}>Suppliers read these descriptions. Our own marking notes are left out when you add from the estimate; check the rest.</div>}
        </section>
      ))}
      {adding && <PickLines pkg={adding} packages={packages} pid={project.id} onClose={() => setAdding(null)} onDone={() => { setAdding(null); reload(); }} />}
    </>
  );
}

/** An estimate line as a supplier should read it: without our label group in front or our own marking notes. */
const forSupplier = (d: string) => d.replace(/^[^—]{1,40} — /, '').replace(/\s*\((?:[^()]*:\s*)?(?:mark|count|no symbol)\b[^()]*\)/gi, '').trim() || d;

function PickLines({ pkg, packages, pid, onClose, onDone }: { pkg: Package; packages: Package[]; pid: number; onClose: () => void; onDone: () => void }) {
  const est = useAsync(() => api<Estimate>(`/projects/${pid}/estimate`), [pid]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [q, setQ] = useState('');
  const act = useAction();
  const taken = new Map(packages.flatMap((p) => p.items.filter((i) => i.estimate_line_id).map((i) => [i.estimate_line_id!, p.name] as const)));
  // Labor, subcontract and lump-sum cost lines are not something a supplier can price.
  const lines = (est.data?.lines ?? []).filter((l) => l.qty > 0 && !l.sub_amount && !/^(HR|HRS|MH|DAY|LS)$/i.test(l.unit) && !['site-walk', 'quote-freight', 'sub-bid'].includes(l.price_source));
  const shown = lines.filter((l) => l.description.toLowerCase().includes(q.toLowerCase()));
  const free = shown.filter((l) => !taken.has(l.id));
  const all = free.length > 0 && free.every((l) => picked.has(l.id));
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Dialog wide title={`Add materials to ${pkg.name}`} onClose={onClose} footer={<><span className="small muted" style={{ flex: 1 }}>Prices from quotes go back to these same estimate lines.</span>
      <button className="btn primary" disabled={!picked.size || act.busy} onClick={() => void act.run(async () => { await post(`/packages/${pkg.id}/items`, { items: lines.filter((l) => picked.has(l.id)).map((l) => ({ description: forSupplier(l.description), qty: l.qty, unit: l.unit, estimate_line_id: l.id })) }); onDone(); })}>Add {picked.size || ''}</button></>}>
      {act.view}{est.error && <div className="error">{est.error}</div>}
      <input placeholder="Search the estimate" aria-label="Search the estimate" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', marginBottom: 10 }} />
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th style={{ width: 36 }}><input type="checkbox" aria-label="Select all shown" checked={all} disabled={!free.length} onChange={() => setPicked((p) => { const n = new Set(p); for (const l of free) if (all) n.delete(l.id); else n.add(l.id); return n; })} /></th><th>Estimate line</th><th className="num">Quantity</th><th>Unit</th><th className="num">Material rate</th></tr></thead>
        <tbody>{shown.map((l) => { const t = taken.get(l.id); return <tr key={l.id}><td><input type="checkbox" aria-label={l.description} disabled={!!t} checked={picked.has(l.id)} onChange={() => toggle(l.id)} /></td><td>{l.description}{t && <span className="small muted"> · already in {t}</span>}</td><td className="num">{num(l.qty, l.qty % 1 ? 1 : 0)}</td><td>{l.unit}</td><td className="num">{l.material_rate ? money(l.material_rate, 2) : <span className="muted">Not priced</span>}</td></tr>; })}
          {est.data && !shown.length && <tr><td colSpan={5} className="empty">{lines.length ? 'Nothing matches.' : 'The estimate has no material lines yet. Pull quantities from the takeoff on the Estimate tab first.'}</td></tr>}</tbody>
      </table></div>
    </Dialog>
  );
}

// ---------- 2. Suppliers ----------
function Vendors({ project, packages, campaign, reload }: Ctx) {
  const [adding, setAdding] = useState<Package | null>(null);
  const [open, setOpen] = useState<Vendor | null>(null);
  const act = useAction();
  if (!packages.length) return <div className="card empty">Add a material package first.</div>;
  return (
    <>
      {act.view}
      {packages.map((p) => {
        const vs = campaign.vendors.filter((v) => v.package_id === p.id);
        return (
          <section key={p.id} className="card" style={{ marginBottom: 14 }}>
            <div className="pane-head"><h3 style={{ flex: 1 }}>{p.name} <span className="muted small">{vs.length} supplier{vs.length === 1 ? '' : 's'}</span></h3><button className="btn" onClick={() => setAdding(p)}>Add suppliers</button></div>
            {vs.length > 0 ? <div className="table-wrap"><table className="tbl"><thead><tr><th>Supplier</th><th>Status</th><th>Emails</th><th>Last activity</th><th /></tr></thead><tbody>
              {vs.map((v) => { const [l, b] = vendorState(v); return (
                <tr key={v.id}><td><button className="dk-link" onClick={() => setOpen(v)}>{v.company}</button><div className="small muted">{[[v.first_name, v.last_name].filter(Boolean).join(' '), v.email].filter(Boolean).join(' · ')}</div></td>
                  <td><span className={`badge ${b}`}>{l}</span>{v.reason && v.reason !== l && <div className="small muted">{v.reason}</div>}</td>
                  <td>{v.current_step} of {campaign.steps.length}{v.status === 'in_progress' && v.next_send_at && <div className="small muted">next {when(v.next_send_at)}</div>}</td><td className="small muted">{when(v.last_activity)}</td>
                  <td className="num">{v.current_step === 0 && <button className="btn sm" onClick={() => void act.run(async () => { await del(`/vendors/${v.id}`); reload(); })}>Remove</button>}</td></tr>); })}
            </tbody></table></div> : <div className="empty">Nobody asked yet. Three quotes per package gives you something to compare.</div>}
          </section>);
      })}
      {adding && <PickSuppliers pkg={adding} pid={project.id} have={campaign.vendors.filter((v) => v.package_id === adding.id).map((v) => v.supplier_id)} onClose={() => setAdding(null)}
        onDone={(msg) => { setAdding(null); reload(); void act.run(async () => msg); }} />}
      {open && <Dialog wide title={`${open.company}, ${open.package}`} onClose={() => setOpen(null)}><Thread vendorId={open.id} onChanged={reload} /></Dialog>}
    </>
  );
}

function PickSuppliers({ pkg, pid, have, onClose, onDone }: { pkg: Package; pid: number; have: number[]; onClose: () => void; onDone: (msg: string) => void }) {
  const list = useAsync(() => desk<Supplier[]>('/suppliers'), []);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [trade, setTrade] = useState('');
  const [q, setQ] = useState('');
  const act = useAction();
  const all = (list.data ?? []).filter((s) => !have.includes(s.id));
  const shown = all.filter((s) => (!trade || s.trade === trade) && `${s.company} ${s.first_name} ${s.last_name} ${s.email} ${s.location} ${s.trade}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dialog wide title={`Suppliers for ${pkg.name}`} onClose={onClose} footer={<><Link to="/suppliers" style={{ flex: 1 }}>Add or import suppliers</Link>
      <button className="btn primary" disabled={!picked.size || act.busy} onClick={() => void act.run(async () => { const r = await post<{ added: number; skipped: string[] }>(`/projects/${pid}/campaign/vendors`, { supplier_ids: [...picked], package_id: pkg.id }); onDone(`${r.added} added.${r.skipped.length ? ` Not added: ${r.skipped.join(', ')}.` : ''}`); })}>Add {picked.size || ''}</button></>}>
      {act.view}{list.error && <div className="error">{list.error}</div>}
      <div className="row" style={{ marginBottom: 10 }}><input style={{ flex: 1 }} placeholder="Search" aria-label="Search suppliers" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Trade" value={trade} onChange={(e) => setTrade(e.target.value)}><option value="">All trades</option>{[...new Set(all.map((s) => s.trade).filter(Boolean))].map((t) => <option key={t}>{t}</option>)}</select></div>
      <div className="table-wrap"><table className="tbl"><tbody>
        {shown.map((s) => <tr key={s.id}><td style={{ width: 36 }}><input id={`sup-${s.id}`} type="checkbox" disabled={s.status !== 'active'} checked={picked.has(s.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n; })} /></td>
          <td><label htmlFor={`sup-${s.id}`}><b>{s.company}</b><div className="small muted">{[[s.first_name, s.last_name].filter(Boolean).join(' '), s.email].filter(Boolean).join(' · ')}</div></label></td><td>{s.trade}</td><td className="small muted">{s.location}</td><td className="small muted">{s.status !== 'active' ? s.status : s.quotes ? `${s.quotes} past quote${s.quotes > 1 ? 's' : ''}` : ''}</td></tr>)}
        {list.data && !shown.length && <tr><td className="empty">{all.length ? 'Nothing matches.' : 'Your supplier list is empty. Add suppliers first, with the link below.'}</td></tr>}
      </tbody></table></div>
    </Dialog>
  );
}

// ---------- 3. Emails ----------
const stepName = (i: number, n: number) => (i === 0 ? 'Quote request' : i === n - 1 && n > 2 ? 'Last call' : 'Follow-up');
function Emails({ project, campaign, reload }: Ctx) {
  const [steps, setSteps] = useState<Step[]>(campaign.steps);
  const [viewAs, setViewAs] = useState(campaign.vendors[0]?.id ?? 0);
  const [plans, setPlans] = useState(campaign.plans_url);
  const act = useAction();
  const dirty = JSON.stringify(steps) !== JSON.stringify(campaign.steps) || plans !== campaign.plans_url;
  const preview = useAsync(() => (viewAs ? post<{ subject: string; body: string; missing: string[] }[]>(`/projects/${project.id}/campaign/preview`, { vendor_id: viewAs, steps }) : Promise.resolve([])), [viewAs, steps, campaign]);
  const edit = (i: number, f: Partial<Step>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...f } : s)));
  const editV = (i: number, vi: number, f: { subject?: string; body?: string }) => edit(i, { variants: steps[i].variants.map((v, j) => (j === vi ? { ...v, ...f } : v)) });
  return (
    <div className="dk-two even">
      <div>
        {act.view}
        <div className="card card-pad dk-form" style={{ marginBottom: 14 }}>
          <label className="field full">Link to drawings and specs<input type="url" placeholder="https://" value={plans} onChange={(e) => setPlans(e.target.value)} /></label>
          <label className="row small full"><input type="checkbox" checked={!!campaign.attach_list} onChange={(e) => { const v = e.target.checked; void act.run(async () => { await patch(`/projects/${project.id}/campaign`, { attach_list: v }); reload(); }); }} />Attach the material list as a spreadsheet to the first email</label>
        </div>
        <div className="card">
          {steps.map((s, i) => (
            <div key={i} className="dk-email">
              <div className="row"><h3 style={{ flex: 1 }}>Email {i + 1}: {stepName(i, steps.length)}</h3>
                {i > 0 && campaign.flow_on > 0 && <span className="small muted">Sent when the workflow says so</span>}
                {i > 0 && !campaign.flow_on && <label className="row small">Send after <input type="number" min={1} max={30} style={{ width: 60 }} value={s.delay_days} onChange={(e) => edit(i, { delay_days: Number(e.target.value) })} /> days without a reply</label>}
                {i > 0 && <button className="btn sm" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Remove</button>}</div>
              {s.variants.map((v, vi) => (
                <div key={v.id} style={{ display: 'grid', gap: 6 }}>
                  {s.variants.length > 1 && <div className="row small muted"><span style={{ flex: 1 }}>Version {'AB'[vi]}, sent to about half</span><button className="btn sm" onClick={() => edit(i, { variants: s.variants.filter((_, j) => j !== vi) })}>Remove version</button></div>}
                  <label className="field">Subject<input value={v.subject} placeholder={i ? 'Leave empty to stay in the same email thread' : ''} onChange={(e) => editV(i, vi, { subject: e.target.value })} /></label>
                  <label className="field">Text<textarea rows={i ? 8 : 16} value={v.body} onChange={(e) => editV(i, vi, { body: e.target.value })} /></label>
                </div>))}
              {s.variants.length < 2 && <div><button className="btn sm" onClick={() => edit(i, { variants: [...s.variants, { ...s.variants[0], id: Math.random().toString(16).slice(2, 10) }] })}>Try a second version</button></div>}
            </div>))}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" disabled={steps.length >= 6} onClick={() => setSteps([...steps, { delay_days: 3, variants: [{ id: Math.random().toString(16).slice(2, 10), subject: '', body: 'Hi {{first_name|there}},\n\n\n\nThanks,' }] }])}>+ Follow-up</button><span className="spacer" />
          {dirty && <span className="small muted">Not saved yet</span>}
          <button className="btn primary" disabled={!dirty || act.busy} onClick={() => void act.run(async () => { await patch(`/projects/${project.id}/campaign`, { plans_url: plans }); await put(`/projects/${project.id}/campaign/steps`, { steps }); reload(); return 'Emails saved.'; })}>Save emails</button>
        </div>
        <p className="small muted">Filled in for each supplier: {campaign.variables.map((v) => `{{${v}}}`).join(' ')}. Add a fallback after a bar, as in {'{{first_name|there}}'}.</p>
      </div>
      <div>
        <div className="row" style={{ marginBottom: 10 }}><label className="row" style={{ flex: 1 }}>Preview as <select style={{ flex: 1 }} value={viewAs} onChange={(e) => setViewAs(Number(e.target.value))}>{campaign.vendors.map((v) => <option key={v.id} value={v.id}>{v.company}, {v.package}</option>)}{!campaign.vendors.length && <option value={0}>Add a supplier to see a preview</option>}</select></label></div>
        {preview.error && <div className="error">{preview.error}</div>}
        {preview.data?.map((m, i) => (
          <div key={i} className="dk-mail"><div className="dk-mail-head"><span>Email {i + 1}{i > 0 && `, ${steps[i]?.delay_days} days later`}</span><b>{m.subject || 'Re: the first subject'}</b></div>
            {m.missing.length > 0 && <div className="error" style={{ margin: 10 }}>Empty: {m.missing.map((x) => `{{${x}}}`).join(', ')}. The Send step says where to fill it in.</div>}
            <div className="dk-mail-body">{m.body}</div></div>))}
      </div>
    </div>
  );
}

// ---------- 4. Stop rules ----------
function RulesStep({ project, campaign, reload }: Ctx) {
  const act = useAction();
  const r = campaign.rules;
  const set = (f: Partial<Rules>) => void act.run(async () => { await patch(`/projects/${project.id}/campaign`, { rules: f }); reload(); });
  const n = (k: 'ooo_days' | 'bounce_limit_pct' | 'trade_quotes_n', label: string) => <input key={r[k]} type="number" min={1} aria-label={label} defaultValue={r[k]} onBlur={(e) => { const v = Math.max(1, Number(e.target.value) || 1); if (v !== r[k]) set({ [k]: v }); }} />;
  const row = (k: keyof Rules, title: string, detail: React.ReactNode) => (
    <div className="dk-check"><input type="checkbox" id={`rule-${k}`} checked={!!r[k]} disabled={act.busy} onChange={(e) => set({ [k]: e.target.checked })} /><div><label htmlFor={`rule-${k}`}><b>{title}</b></label><div className="small muted">{detail}</div></div></div>);
  return (
    <>{act.view}<div className="card" style={{ maxWidth: 760 }}>
      {row('stop_on_reply', 'Stop when the supplier replies', 'Any answer in the thread, or one you log from a call. A quote you enter stops it too.')}
      {row('stop_on_no_bid', 'Stop on a no-bid', 'The supplier is marked as declined for this package only.')}
      {row('pause_on_ooo', 'Wait when they are out of office', <>The next email waits at least {n('ooo_days', 'Days to wait')} days.</>)}
      {row('stop_on_bounce', 'Pause the mailbox when too many emails bounce', <>Above {n('bounce_limit_pct', 'Bounce limit in percent')}% after 20 emails. A bounced address is never written to again.</>)}
      {row('trade_quotes', 'Stop asking when a package has enough quotes', <>After {n('trade_quotes_n', 'Number of quotes')} quotes, the other suppliers get no more follow-ups.</>)}
      {row('stop_on_bid_date', `Stop after the bid date${project.bid_due ? ` (${day(project.bid_due)})` : ''}`, project.bid_due ? 'Nothing goes out after that day.' : 'This project has no bid date yet. Set it on the Settings tab.')}
      {row('call_task', 'Remind me to call after the last email', 'A day after the last email without an answer, the call shows on the Results step.')}
    </div><p className="small muted">Suppliers who ask to be removed are never emailed again, on any project. That cannot be switched off.</p></>
  );
}

// ---------- 5. Send ----------
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ZONES = [['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'], ['America/Phoenix', 'Arizona'], ['America/Los_Angeles', 'Pacific']];
function Send({ project, campaign: c, reload }: Ctx) {
  const boxes = useAsync(() => desk<Mailbox[]>('/mailboxes'), []);
  const check = useAsync(() => desk<Preflight>(`/projects/${project.id}/campaign/preflight`), [project, c]);
  const [asking, setAsking] = useState(false);
  const act = useAction();
  const save = (f: Record<string, unknown>) => void act.run(async () => { await patch(`/projects/${project.id}/campaign`, f); reload(); });
  const p = check.data;
  const live = c.status === 'active';
  const status = (s: string, confirm_count?: number) => act.run(async () => { await post(`/projects/${project.id}/campaign/status`, { status: s, confirm_count }); setAsking(false); reload(); });
  return (
    <>
      {act.view}
      <div className="card dk-launch">
        <div><b>{live ? `Running${p?.test ? ' as a test' : ''}` : c.status === 'paused' ? 'Paused' : c.status === 'completed' ? 'Finished' : 'Not started'}</b>
          <span className="small muted">{live ? (c.in_window ? 'Emails go out one at a time, with a gap between them.' : `Waiting for the sending hours, ${c.send_start} to ${c.send_end}.`) : c.status === 'paused' ? 'Nothing goes out while it is paused.' : p ? `${p.count} supplier request${p.count === 1 ? '' : 's'} ready.` : ''}</span></div>
        {p?.test && !live && <button className="btn" disabled={act.busy || p.problems.length > 0} onClick={() => void act.run(async () => { const r = await post<{ sent: number }>(`/projects/${project.id}/campaign/rehearse`); reload(); return `${r.sent} test emails written. Open the Suppliers step to read them.`; })}>Write the next test email now</button>}
        {c.test_messages > 0 && !live && <button className="btn" disabled={act.busy} onClick={() => { if (confirm('Clear the test run? Its emails and practice replies are deleted, and every supplier starts from the first email.')) void act.run(async () => { await post(`/projects/${project.id}/campaign/clear-test`); reload(); return 'Test run cleared.'; }); }}>Clear test run</button>}
        {live ? <button className="btn" disabled={act.busy} onClick={() => void status('paused')}>Pause</button>
          : <button className="btn primary" disabled={act.busy || !p || p.problems.length > 0} onClick={() => (p?.test ? void status('active') : setAsking(true))}>{p?.test ? 'Start test run' : c.status === 'paused' ? 'Resume' : 'Review and launch'}</button>}
      </div>
      {check.error && <div className="error">{check.error}</div>}
      {!live && !!p?.problems.length && <div className="card" style={{ marginBottom: 14 }}><div className="pane-head"><h3>To do before launching</h3></div>{p.problems.map((x) => <div key={x} className="dk-check"><span className="badge danger">To do</span><div>{x}</div></div>)}</div>}
      {!!p?.notes.length && <div className="dk-warn">{p.notes.join('. ')}.</div>}
      <Suspense fallback={null}><TrackingCard pid={project.id} campaign={c} reload={reload} /></Suspense>
      <div className="dk-two">
        <div className="card">
          <div className="pane-head"><h3 style={{ flex: 1 }}>Send from</h3><Link to="/mailboxes">Email setup</Link></div>
          {boxes.data?.map((b) => <div key={b.id} className="dk-check"><input type="checkbox" id={`mb-${b.id}`} checked={c.mailbox_ids.includes(b.id)} onChange={(e) => { const ids = e.target.checked ? [...c.mailbox_ids, b.id] : c.mailbox_ids.filter((x) => x !== b.id); void act.run(async () => { await put(`/projects/${project.id}/campaign/mailboxes`, { mailbox_ids: ids }); reload(); }); }} />
            <div><label htmlFor={`mb-${b.id}`}><b>{b.email}</b> {b.provider === 'test' ? <span className="badge">Test, sends nothing</span> : <span className={`badge ${b.status === 'active' ? 'ok' : 'danger'}`}>{b.status === 'active' ? 'Connected' : b.status}</span>}</label>
              <div className="small muted">{b.sent_today} of {b.daily_limit} emails in the last 24 hours{b.last_error && ` · ${b.last_error}`}</div></div></div>)}
          {boxes.data?.length === 0 && <div className="empty">No mailbox yet. <Link to="/mailboxes">Connect yours, or add a test mailbox</Link> to try this without sending anything.</div>}
        </div>
        <div className="card card-pad dk-form">
          <div className="full" style={{ fontWeight: 600 }}>Sending hours</div>
          <div className="row full">{DAYS.map((d, i) => <button key={d} className={`btn sm${c.send_days.includes(i) ? ' on' : ''}`} aria-pressed={c.send_days.includes(i)} disabled={act.busy} onClick={() => save({ send_days: c.send_days.includes(i) ? c.send_days.filter((x) => x !== i) : [...c.send_days, i] })}>{d}</button>)}</div>
          <label className="field">From<input type="time" defaultValue={c.send_start} onBlur={(e) => e.target.value && e.target.value !== c.send_start && save({ send_start: e.target.value })} /></label>
          <label className="field">To<input type="time" defaultValue={c.send_end} onBlur={(e) => e.target.value && e.target.value !== c.send_end && save({ send_end: e.target.value })} /></label>
          <label className="field">Time zone<select value={c.timezone} onChange={(e) => save({ timezone: e.target.value })}>{ZONES.map(([z, l]) => <option key={z} value={z}>{l}</option>)}</select></label>
          <label className="field">New suppliers per day<input type="number" min={1} defaultValue={c.max_new_per_day} onBlur={(e) => Number(e.target.value) !== c.max_new_per_day && save({ max_new_per_day: e.target.value })} /></label>
        </div>
      </div>
      {asking && p && (
        <Dialog title="Send real emails?" onClose={() => setAsking(false)} footer={<><button className="btn" onClick={() => setAsking(false)}>Cancel</button><button className="btn primary" disabled={act.busy} onClick={() => void status('active', p.count)}>Email {p.count} supplier{p.count === 1 ? '' : 's'}</button></>}>
          {act.view}
          <p style={{ marginTop: 0 }}>These suppliers get the quote request from <b>{p.from.join(', ')}</b>, {c.flow_on ? 'then what your workflow says' : `then up to ${c.steps.length - 1} follow-up${c.steps.length === 2 ? '' : 's'} if they don't answer`}.</p>
          <div className="table-wrap"><table className="tbl"><tbody>{c.vendors.filter((v) => ['queued', 'in_progress'].includes(v.status)).map((v) => <tr key={v.id}><td>{v.company}</td><td className="small">{v.email}</td><td className="small muted">{v.package}</td></tr>)}</tbody></table></div>
        </Dialog>)}
    </>
  );
}

// ---------- 8. Results ----------
function Results({ packages, campaign: c, reload }: Ctx) {
  const [open, setOpen] = useState<Vendor | null>(null);
  const act = useAction();
  const asked = c.vendors.filter((v) => v.current_step > 0);
  const replied = asked.filter((v) => v.category && v.category !== 'out_of_office');
  const quoted = c.vendors.filter((v) => v.has_quote || v.category === 'quote');
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');
  const next = c.vendors.filter((v) => v.status === 'in_progress' && v.next_send_at).map((v) => v.next_send_at!).sort()[0];
  return (
    <>
      {act.view}
      <Stats items={[['Suppliers emailed', asked.length, `${c.vendors.length - asked.length} not asked yet`], ['Emails sent', c.results.reduce((t, r) => t + r.sent, 0), `${c.steps.length}-step sequence`], ['Replied', pct(replied.length, asked.length), `${replied.length} suppliers`], ['Quotes', quoted.length, `${packages.filter((p) => quoted.some((v) => v.package_id === p.id)).length} of ${packages.length} packages`], ['Bounced', c.vendors.filter((v) => v.status === 'bounced').length, 'Check the address']]} />
      <div className="dk-two">
        <div className="card">
          <div className="pane-head"><h3>Quote coverage</h3><span className="muted small">Each square is one supplier. Click it to read the emails.</span></div>
          {packages.map((p) => { const vs = c.vendors.filter((v) => v.package_id === p.id); return (
            <div key={p.id} className="dk-cover"><div><b>{p.name}</b><div className="small muted">{[p.spec_section && `Spec ${p.spec_section}`, p.quote_due && `due ${day(p.quote_due)}`].filter(Boolean).join(' · ')}</div></div>
              <div className="dk-dots">{vs.map((v) => { const [l, , d] = vendorState(v); return <button key={v.id} className={`dk-dot ${d}`} title={`${v.company}: ${l}`} aria-label={`${v.company}: ${l}`} onClick={() => setOpen(v)} />; })}{!vs.length && <span className="small muted">No suppliers</span>}</div>
              <b>{quoted.filter((v) => v.package_id === p.id).length}<span className="small muted"> of {vs.length} quoted</span></b></div>); })}
          {!packages.length && <div className="empty">No packages yet.</div>}
          <div className="dk-legend">{([['ok', 'Quote'], ['accent', 'Will quote or replied'], ['warn', 'Question'], ['bad', 'No bid or problem'], ['mute', 'No reply yet'], ['new', 'Not asked'], ['out', 'Bounced or opted out']] as const).map(([d, l]) => <span key={d}><i className={`dk-dot ${d}`} />{l}</span>)}</div>
        </div>
        <div className="dk-col">
          <div className="card"><div className="pane-head"><h3>To do</h3></div>
            {c.tasks.map((t) => <div key={t.id} className="dk-check"><input type="checkbox" aria-label={`Done: ${t.title}`} disabled={act.busy} onChange={() => void act.run(async () => { await patch(`/tasks/${t.id}`, { done: true }); reload(); })} /><div>{t.vendor_id ? <button className="dk-link" onClick={() => setOpen(c.vendors.find((v) => v.id === t.vendor_id) ?? null)}>{t.title}</button> : t.title}</div></div>)}
            {!c.tasks.length && <div className="empty">Nothing waiting for you.</div>}</div>
          <div className="card"><div className="pane-head"><h3>Which email gets answers</h3></div>
            <table className="tbl"><thead><tr><th>Email</th><th className="num">Sent</th><th className="num">Answered</th></tr></thead><tbody>
              {c.steps.flatMap((s, i) => s.variants.map((v, vi) => { const r = c.results.find((x) => x.step === i + 1 && x.variant_id === v.id); return <tr key={v.id}><td>{i + 1}. {stepName(i, c.steps.length)}{s.variants.length > 1 && `, version ${'AB'[vi]}`}</td><td className="num">{r?.sent ?? 0}</td><td className="num">{r ? `${r.replied} (${pct(r.replied, r.sent)})` : '–'}</td></tr>; }))}</tbody></table>
            {next && c.status === 'active' && <div className="small muted" style={{ padding: '10px 14px' }}>Next follow-up: {when(next)}.</div>}</div>
        </div>
      </div>
      {open && <Dialog wide title={`${open.company}, ${open.package}`} onClose={() => setOpen(null)}><Thread vendorId={open.id} onChanged={reload} /></Dialog>}
    </>
  );
}
