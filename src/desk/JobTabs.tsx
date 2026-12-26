import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, money, num, type Estimate, type Project } from '../api';
import { useAsync } from '../useAsync';
import { day, desk, post, today, type Company, type Package } from './desk';
import ManageContract from './Manage';
import { DateCell, Pick, SendDialog, useRecords, type Mail } from './records';
import { SignCard, type SignLink } from './Sign';
import { Cell, Dialog, PageActions, Stats } from './ui';

// ---------- Site walk ----------
interface Walk { id: number; walk_date: string; walked_by: string; status: string; notes: Record<string, string>; adders: { item: string; amount: number | string }[] }
const QUESTIONS = ['Site access and staging', 'Highest working height', 'Temporary power', 'Existing work to remove', 'Moisture or damage', 'Work hours', 'Safety orientation', 'Parking and deliveries', 'Other notes'];
export function SiteTab({ pid }: { pid: number }) {
  const r = useRecords<Walk>(pid, 'site_walks');
  const w = r.rows[r.rows.length - 1];
  if (!r.loaded) return r.view ?? <div className="empty">Loading…</div>;
  if (!w) return <>{r.view}<div className="card empty"><p>Walk the site before pricing, so access, height and working hours are in the number.</p><button className="btn primary" disabled={r.act.busy} onClick={() => void r.add()}>Plan the site walk</button></div></>;
  const adders = w.adders; const total = adders.reduce((t, a) => t + (Number(a.amount) || 0), 0);
  const setAdder = (i: number, f: object) => r.save(w.id, (x) => ({ adders: x.adders.map((a, j) => (j === i ? { ...a, ...f } : a)) }));
  return (
    <>{r.view}<div className="dk-two">
      <div className="card"><div className="pane-head" style={{ flexWrap: 'wrap' }}><h3 style={{ flex: 1 }}>Site walk</h3><DateCell label="Date" value={w.walk_date} onSave={(v) => r.save(w.id, { walk_date: v })} /><Cell label="Walked by" placeholder="Walked by" value={w.walked_by} onSave={(v) => r.save(w.id, { walked_by: v })} /><Pick label="Status" value={w.status} options={['Scheduled', 'Complete', 'Not needed']} onChange={(v) => r.save(w.id, { status: v })} /></div>
        <div className="card-pad" style={{ display: 'grid', gap: 10 }}>{QUESTIONS.map((q) => <label key={q} className="field">{q}<textarea key={w.notes[q] ?? ''} rows={q === 'Other notes' ? 4 : 1} defaultValue={w.notes[q] ?? ''} onBlur={(e) => { if (e.target.value !== (w.notes[q] ?? '')) { const v = e.target.value; r.save(w.id, (x) => ({ notes: { ...x.notes, [q]: v } })); } }} /></label>)}</div></div>
      <div className="card"><div className="pane-head"><h3 style={{ flex: 1 }}>Costs found on site</h3><button className="btn sm" onClick={() => r.save(w.id, (x) => ({ adders: [...x.adders, { item: '', amount: '' }] }))}>+ Cost</button></div>
        <table className="tbl"><tbody>{adders.map((a, i) => <tr key={i}><td><Cell label="Cost item" placeholder="40 ft boom lift, 3 weeks" value={a.item} onSave={(v) => setAdder(i, { item: v })} /></td><td style={{ width: 110 }}><Cell label="Amount" type="number" className="num" value={a.amount} onSave={(v) => setAdder(i, { amount: Number(v) || 0 })} /></td><td style={{ width: 40 }}><button className="btn icon sm" aria-label={`Remove ${a.item}`} onClick={() => r.save(w.id, (x) => ({ adders: x.adders.filter((_, j) => j !== i) }))}>×</button></td></tr>)}
          {!adders.length && <tr><td className="empty">Lifts, dewatering, removal, night work. Add what the drawings do not show.</td></tr>}</tbody></table>
        <div className="row" style={{ padding: 12, borderTop: '1px solid var(--border)' }}><b style={{ flex: 1 }}>{money(total)}</b><button className="btn primary" disabled={r.act.busy} onClick={() => void r.act.run(async () => { const x = await post<{ added: number }>(`/site_walks/${w.id}/to-estimate`); return x.added ? `${x.added} cost line${x.added > 1 ? 's' : ''} now in the estimate, replacing earlier ones from the site walk.` : 'The estimate has no site walk costs now.'; })}>Send to estimate</button></div></div>
    </div></>
  );
}

// ---------- Proposals sent ----------
interface Submission { id: number; number: string; sent_to: string; contact: string; amount: number; status: string; sent_on: string; notes: string }
const PROPOSAL = ['Draft', 'Sent', 'Opened', 'Accepted', 'Lost'] as const;
/** One takeoff can go to several general contractors, each with its own price and answer. */
export function ProposalLog({ project }: { project: Project }) {
  const r = useRecords<Submission>(project.id, 'submissions');
  const add = () => r.act.run(async () => { const est = await api<Estimate>(`/projects/${project.id}/estimate`); await post(`/projects/${project.id}/records/submissions`, { sent_to: r.rows.length ? '' : project.client, amount: est.summary.total }); await r.reload(); });
  return (
    <section className="card no-print" style={{ marginBottom: 14 }}>
      <div className="pane-head"><h3 style={{ flex: 1 }}>Who gets this proposal</h3><button className="btn" disabled={r.act.busy} onClick={() => void add()}>+ Recipient</button></div>{r.view}
      {r.rows.length > 0 ? <div className="table-wrap"><table className="tbl"><thead><tr><th>Number</th><th>General contractor or owner</th><th>Contact</th><th className="num">Price</th><th>Sent</th><th>Status</th><th /></tr></thead><tbody>
        {r.rows.map((x) => <tr key={x.id}><td>{x.number}</td><td><Cell label="Sent to" placeholder="Company" value={x.sent_to} onSave={(v) => r.save(x.id, { sent_to: v })} /></td><td><Cell label="Contact" value={x.contact} onSave={(v) => r.save(x.id, { contact: v })} /></td><td><Cell label="Price" type="number" className="num" value={x.amount} onSave={(v) => r.save(x.id, { amount: v })} /></td><td><DateCell label="Sent on" value={x.sent_on} onSave={(v) => r.save(x.id, { sent_on: v })} /></td>
          <td><Pick label="Status" value={x.status} options={PROPOSAL} onChange={(v) => r.save(x.id, { status: v, ...(v === 'Sent' && !x.sent_on ? { sent_on: today() } : {}) })} /></td><td><button className="btn icon sm" aria-label={`Delete ${x.number}`} onClick={() => r.remove(x.id, x.number)}>×</button></td></tr>)}
      </tbody></table></div> : <div className="empty">Log each general contractor you send it to. The price is copied from the estimate when you add them.</div>}
    </section>
  );
}

// ---------- Contracts ----------
interface Contract { id: number; number: string; kind: string; party: string; trade: string; form: string; value: number; retainage_pct: number; status: string; sent_on: string; signed_on: string; scope: string; review: { item: string; state: string; note: string }[]; notes: string; party_name: string; party_email: string; file_id: number | null; sign_state: string; sign_links: SignLink[]; signed_file_id: number | null }
const CONTRACT = ['Drafting', 'In review', 'Out for signature', 'Executed', 'Cancelled'] as const;
export function ContractsTab({ project }: { project: Project }) {
  const r = useRecords<Contract>(project.id, 'contracts');
  const awards = useAsync(() => desk<{ trade: string; company: string; value: number; submitted: number }[]>(`/projects/${project.id}/awards`), [project.id]);
  const [params, setParams] = useSearchParams(); const managed = Number(params.get('manage')) || 0;
  const [openId, setOpenId] = useState<number | null>(null);
  const [paper, setPaper] = useState<Contract | null>(null);
  const live = r.rows.filter((c) => c.status !== 'Cancelled');
  const waiting = (awards.data ?? []).filter((a) => !live.some((c) => c.kind === 'Subcontract' && c.party === a.company && c.trade === a.trade));
  const cur = r.rows.find((c) => c.id === openId);
  const sum = (a: Contract[]) => a.reduce((t, c) => t + c.value, 0);
  const ours = live.filter((c) => c.kind === 'Our contract'); const subs = live.filter((c) => c.kind === 'Subcontract');
  const addOurs = () => r.act.run(async () => { const est = await api<Estimate>(`/projects/${project.id}/estimate`); await post(`/projects/${project.id}/records/contracts`, { kind: 'Our contract', party: project.client, value: est.summary.total }); await r.reload(); });
  const open = (c: Contract) => c.review.filter((x) => x.state !== 'OK').length;
  if (managed) return <ManageContract key={managed} id={managed} step={params.get('step') ?? 'review'} setStep={(k) => setParams({ manage: String(managed), step: k }, { replace: true })} onBack={() => { setParams({}); void r.reload(); }} />;
  if (paper) return <Paper title="SUBCONTRACT" number={paper.number} project={project} to={paper.party} onBack={() => setPaper(null)}>
    <p><b>Work:</b> {paper.trade}</p><p style={{ whiteSpace: 'pre-wrap' }}>{paper.scope || 'Scope of work not written yet.'}</p>
    <table><tbody><tr><td>Contract type</td><td className="num">{paper.form}</td></tr><tr><td>Contract amount</td><td className="num">{money(paper.value, 2)}</td></tr><tr><td>Retainage</td><td className="num">{paper.retainage_pct}%</td></tr></tbody></table>
    {paper.notes && <p style={{ whiteSpace: 'pre-wrap' }}>{paper.notes}</p>}<p>The terms and conditions agreed between the parties are attached to this document.</p></Paper>;
  return (
    <>
      <PageActions><button className="btn" onClick={() => void r.add({ kind: 'Subcontract' })}>+ Subcontract</button><button className="btn primary" onClick={() => void addOurs()}>+ Our contract</button></PageActions>{r.view}{awards.error && <div className="error">{awards.error}</div>}
      {waiting.map((a) => <div key={a.trade + a.company} className="dk-warn"><span style={{ flex: 1 }}>{a.company} was awarded {a.trade} and has no subcontract yet.{a.value !== a.submitted && ` Their own bid was ${money(a.submitted)}; ${money(a.value)} includes allowances for scope they left out.`}</span><button className="btn sm" disabled={r.act.busy} onClick={() => void r.add({ kind: 'Subcontract', party: a.company, trade: a.trade, value: a.submitted })}>Draft at {money(a.submitted)}</button></div>)}
      {r.rows.length > 0 && <Stats items={[['Our contract', money(sum(ours)), ours.map((c) => c.status).join(', ') || 'Not added'], ['Subcontracts', money(sum(subs)), `${subs.filter((c) => c.status === 'Executed').length} of ${subs.length} signed`], ['Our retainage', money(ours.reduce((t, c) => t + c.value * c.retainage_pct / 100, 0)), 'Held back until the end'], ['Review points open', live.filter((c) => c.status !== 'Executed').reduce((t, c) => t + open(c), 0), 'On unsigned contracts']]} />}
      <div className="dk-two" style={cur ? undefined : { gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <div className="card table-wrap"><table className="tbl"><thead><tr><th>Number</th><th>With</th><th className="num">Value</th><th>Status</th><th>Signed</th><th /></tr></thead><tbody>
          {r.rows.map((c) => <tr key={c.id}><td><button className="dk-link dk-nowrap" onClick={() => setOpenId(c.id === openId ? null : c.id)}>{c.number}</button><div className="small muted">{c.kind}</div></td><td>{c.party || <span className="muted">No name yet</span>}<div className="small muted">{c.trade}</div></td><td className="num">{money(c.value)}</td>
            <td><Pick label="Status" value={c.status} options={CONTRACT} onChange={(v) => r.save(c.id, { status: v, ...(v === 'Executed' && !c.signed_on ? { signed_on: today() } : {}), ...(v === 'Out for signature' && !c.sent_on ? { sent_on: today() } : {}) })} />{open(c) > 0 && c.status !== 'Executed' && <div className="small muted">{open(c)} points to review</div>}</td><td><DateCell label="Signed on" value={c.signed_on} onSave={(v) => r.save(c.id, { signed_on: v })} /></td><td className="num"><button className="btn sm" onClick={() => setParams({ manage: String(c.id), step: c.status === 'Executed' ? 'setup' : 'review' })}>Manage</button></td></tr>)}
          {!r.rows.length && <tr><td colSpan={6} className="empty">Add your contract with the owner or general contractor when you win the job. Subs you award on Subs and leveling are offered here.</td></tr>}
        </tbody></table></div>
        {cur && <div className="card" key={cur.id}><div className="pane-head"><h3 style={{ flex: 1 }}>{cur.number}</h3><button className="btn sm primary" onClick={() => setParams({ manage: String(cur.id), step: 'review' })}>Manage</button>{cur.kind === 'Subcontract' && <button className="btn sm" onClick={() => setPaper(cur)}>Print</button>}<button className="btn sm danger" onClick={() => r.remove(cur.id, cur.number)}>Delete</button></div>
          <div className="card-pad dk-form">
            <label className="field">With<Cell label="With" value={cur.party} onSave={(v) => r.save(cur.id, { party: v })} /></label><label className="field">Trade<Cell label="Trade" value={cur.trade} onSave={(v) => r.save(cur.id, { trade: v })} /></label><label className="field">Their contact<Cell label="Their contact" value={cur.party_name} onSave={(v) => r.save(cur.id, { party_name: v })} /></label><label className="field">Their email<Cell label="Their email" type="email" value={cur.party_email} onSave={(v) => r.save(cur.id, { party_email: v })} /></label>
            <label className="field">Type<Pick label="Type" value={cur.form} options={['Lump sum', 'Unit price', 'Cost plus', 'Time and material']} onChange={(v) => r.save(cur.id, { form: v })} /></label>
            <label className="field">Value, $<Cell label="Value" type="number" value={cur.value} onSave={(v) => r.save(cur.id, { value: v })} /></label><label className="field">Retainage, %<Cell label="Retainage" type="number" value={cur.retainage_pct} onSave={(v) => r.save(cur.id, { retainage_pct: v })} /></label>
            <label className="field full">Scope<textarea key={cur.scope} rows={5} defaultValue={cur.scope} onBlur={(e) => e.target.value !== cur.scope && r.save(cur.id, { scope: e.target.value })} /></label>
            <label className="field full">Notes<textarea key={cur.notes} rows={2} defaultValue={cur.notes} onBlur={(e) => e.target.value !== cur.notes && r.save(cur.id, { notes: e.target.value })} /></label></div>
          <SignCard c={cur} openPoints={open(cur)} save={() => {}} reload={r.reload} />
          <div className="pane-head" style={{ borderTop: '1px solid var(--border)' }}><h3>Review before signing</h3></div>
          {cur.review.map((x, i) => { const set = (f: object) => r.save(cur.id, (c) => ({ review: c.review.map((y, j) => (j === i ? { ...y, ...f } : y)) })); return <div key={x.item} className="dk-check"><div>{x.item}<Cell label={`Note on ${x.item}`} placeholder="Note" value={x.note} onSave={(v) => set({ note: v })} /></div><Pick label={x.item} value={x.state} options={['To check', 'OK', 'Negotiate', 'Legal review']} onChange={(v) => set({ state: v })} /></div>; })}</div>}
      </div>
    </>
  );
}

/** A document on paper, with the app around it hidden when printed. */
function Paper({ title, number, project, to, contact, onBack, children }: { title: string; number: string; project: Project; to: string; contact?: string; onBack: () => void; children: ReactNode }) {
  const co = useAsync(() => desk<Company>('/company'), []);
  return (
    <><div className="row no-print" style={{ marginBottom: 12 }}><button className="btn" onClick={onBack}>Back</button><button className="btn primary" onClick={() => window.print()}>Print or save as PDF</button>{co.data && !co.data.name && <span className="small muted">Your company name is empty. <Link to="/email-setup">Fill it in</Link></span>}</div>
      <div className="card dk-paper"><div style={{ display: 'flex', justifyContent: 'space-between', gap: 20 }}><div><div style={{ fontSize: 22, fontWeight: 700 }}>{title}</div><div>{number}</div></div><div style={{ textAlign: 'right' }}><b>{co.data?.name}</b><br />{co.data?.address}<br />{co.data?.phone}</div></div>
        <hr style={{ margin: '16px 0', border: 0, borderTop: '2px solid #111' }} /><p><b>To:</b> {to}{contact && <><br />{contact}</>}<br /><b>Project:</b> {project.name}{project.location && `, ${project.location}`}<br /><b>Date:</b> {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</p>
        {children}<div className="sign"><div>{co.data?.name || 'Buyer'}</div><div>{to || 'Seller'}</div></div></div></>
  );
}

// ---------- Submittals ----------
interface Submittal { id: number; number: string; description: string; spec_section: string; rev: number; ball: string; submitted_on: string; due: string; status: string }
const SUBMITTAL = ['Not submitted', 'Under review', 'Approved', 'Approved as noted', 'Revise and resubmit'] as const;
export function SubmittalsTab({ pid }: { pid: number }) {
  const r = useRecords<Submittal>(pid, 'submittals');
  const late = r.rows.filter((s) => s.due && s.due < today() && !s.status.startsWith('Approved'));
  // Status decides who has it next, and a resubmission is a new revision.
  const setStatus = (s: Submittal, v: string) => r.save(s.id, { status: v, ball: v === 'Under review' ? 'Architect' : v.startsWith('Approved') ? 'Done' : 'Us', ...(v === 'Under review' ? { submitted_on: today(), rev: s.status === 'Revise and resubmit' ? s.rev + 1 : s.rev } : {}) });
  return (
    <><PageActions><button className="btn" disabled={r.act.busy} onClick={() => void r.act.run(async () => { const x = await post<{ added: number }>(`/projects/${pid}/submittals/from-packages`); await r.reload(); return x.added ? `${x.added} added.` : 'Every material package already has a submittal.'; })}>Add from material packages</button><button className="btn primary" onClick={() => void r.add()}>+ Submittal</button></PageActions>{r.view}
      {r.rows.length > 0 && <Stats items={[['Approved', `${r.rows.filter((s) => s.status.startsWith('Approved')).length} of ${r.rows.length}`], ['With us', r.rows.filter((s) => s.ball === 'Us').length, 'To send or correct'], ['Under review', r.rows.filter((s) => s.status === 'Under review').length], ['Late', late.length, late.map((s) => s.number).slice(0, 2).join(', ')]]} />}
      <div className="card table-wrap"><table className="tbl" style={{ minWidth: 980 }}><thead><tr><th>Number</th><th style={{ minWidth: 240 }}>Description</th><th>Spec</th><th className="num">Rev</th><th>Submitted</th><th>With</th><th>Due back</th><th>Status</th><th /></tr></thead><tbody>
        {r.rows.map((s) => <tr key={s.id}><td><Cell label="Number" value={s.number} onSave={(v) => r.save(s.id, { number: v })} /></td><td><Cell label="Description" placeholder="Product data, shop drawings, samples" value={s.description} onSave={(v) => r.save(s.id, { description: v })} /></td><td><Cell label="Spec section" value={s.spec_section} onSave={(v) => r.save(s.id, { spec_section: v })} /></td><td><Cell label="Revision" type="number" className="num" value={s.rev} onSave={(v) => r.save(s.id, { rev: v })} /></td><td><DateCell label="Submitted" value={s.submitted_on} onSave={(v) => r.save(s.id, { submitted_on: v })} /></td><td><Cell label="With" value={s.ball} onSave={(v) => r.save(s.id, { ball: v })} /></td>
          <td className={late.includes(s) ? 'gap-cell' : ''}><DateCell label="Due back" value={s.due} onSave={(v) => r.save(s.id, { due: v })} /></td><td><Pick label="Status" value={s.status} options={SUBMITTAL} onChange={(v) => setStatus(s, v)} /></td><td><button className="btn icon sm" aria-label={`Delete ${s.number}`} onClick={() => r.remove(s.id, s.number)}>×</button></td></tr>)}
        {!r.rows.length && <tr><td colSpan={9} className="empty">No submittals yet. Start from your material packages, then add shop drawings and samples.</td></tr>}</tbody></table></div></>
  );
}

// ---------- Purchasing ----------
interface PoLine { description: string; qty: number | string; unit: string; unit_price: number | string }
interface Po { id: number; number: string; vendor: string; vendor_contact: string; package_id: number | null; quote_no: string; lines: PoLine[]; freight: number; tax: number; lead_days: number | null; ordered_on: string; delivery_on: string; deliver_to: string; status: string; notes: string; amount: number; vendor_email: string; sent_on: string; confirmed_on: string; confirmed_by: string }
const PO = ['Draft', 'Ordered', 'Partially received', 'Received', 'Backordered', 'Cancelled'] as const;
const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export function PurchasingTab({ project }: { project: Project }) {
  const r = useRecords<Po>(project.id, 'purchase_orders');
  const pk = useAsync(() => desk<Package[]>(`/projects/${project.id}/packages`), [project.id]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [paper, setPaper] = useState(false);
  const [sending, setSending] = useState<Po | null>(null);
  const cur = r.rows.find((p) => p.id === openId);
  const live = r.rows.filter((p) => p.status !== 'Cancelled'); const placed = live.filter((p) => p.status !== 'Draft');
  const late = placed.filter((p) => p.delivery_on && p.delivery_on < today() && p.status !== 'Received');
  const setStatus = (p: Po, v: string) => r.save(p.id, { status: v, ...(v === 'Ordered' && !p.ordered_on ? { ordered_on: today(), ...(p.lead_days !== null && !p.delivery_on ? { delivery_on: addDays(today(), p.lead_days) } : {}) } : {}) });
  if (paper && cur) return <Paper title="PURCHASE ORDER" number={cur.number} project={project} to={cur.vendor} contact={cur.vendor_contact} onBack={() => setPaper(false)}>
    <p>{cur.quote_no && <><b>Your quote:</b> {cur.quote_no}<br /></>}<b>Deliver to:</b> {cur.deliver_to || 'To be confirmed'}{cur.delivery_on && <><br /><b>Delivery:</b> {day(cur.delivery_on)}</>}</p>
    <table><thead><tr><th>Item</th><th className="num">Quantity</th><th className="num">Unit price</th><th className="num">Total</th></tr></thead><tbody>{cur.lines.map((l, i) => <tr key={i}><td>{l.description}</td><td className="num">{num(Number(l.qty), 2)} {l.unit}</td><td className="num">{money(Number(l.unit_price), 2)}</td><td className="num">{money(Number(l.qty) * Number(l.unit_price), 2)}</td></tr>)}<tr><td colSpan={3}>Freight</td><td className="num">{money(cur.freight, 2)}</td></tr><tr><td colSpan={3}>Sales tax</td><td className="num">{money(cur.tax, 2)}</td></tr><tr><td colSpan={3}><b>Total</b></td><td className="num"><b>{money(cur.amount, 2)}</b></td></tr></tbody></table>{cur.notes && <p style={{ whiteSpace: 'pre-wrap' }}>{cur.notes}</p>}</Paper>;
  const line = (i: number, f: object) => cur && r.save(cur.id, (p) => ({ lines: p.lines.map((l, j) => (j === i ? { ...l, ...f } : l)) }));
  const changedQty = (p: Po) => { const items = pk.data?.find((x) => x.id === p.package_id)?.items; return p.status === 'Draft' && items ? p.lines.filter((l) => { const i = items.find((x) => x.description === l.description); return i && Math.abs(i.qty - Number(l.qty)) > 0.005; }).length : 0; };
  return (
    <><PageActions><Link className="btn" to={`/projects/${project.id}/quotes?step=quotes`}>Make from quotes</Link><button className="btn primary" onClick={() => void r.add({ deliver_to: project.location, lines: [{ description: '', qty: 1, unit: 'EA', unit_price: 0 }] })}>+ Purchase order</button></PageActions>{r.view}
      {r.rows.length > 0 && <Stats items={[['Ordered', money(placed.reduce((t, p) => t + p.amount, 0)), `${placed.length} orders`], ['Still drafts', money(live.filter((p) => p.status === 'Draft').reduce((t, p) => t + p.amount, 0)), `${live.length - placed.length} not placed`], ['Backordered', live.filter((p) => p.status === 'Backordered').length], ['Late', late.length, late.map((p) => p.number).slice(0, 2).join(', ')]]} />}
      <div className="card table-wrap"><table className="tbl" style={{ minWidth: 820 }}><thead><tr><th>Order</th><th>Supplier</th><th className="num">Amount</th><th className="num">Lead time</th><th>Ordered</th><th>Delivery</th><th>Status</th><th /></tr></thead><tbody>
        {r.rows.map((p) => <tr key={p.id}><td><button className="dk-link" onClick={() => setOpenId(p.id)}>{p.number}</button></td><td>{p.vendor || <span className="muted">No supplier yet</span>}<div className="small muted">{p.lines.length} item{p.lines.length === 1 ? '' : 's'}{changedQty(p) > 0 && <span style={{ color: 'var(--warn)' }}> · {changedQty(p)} quantities changed since</span>}{p.confirmed_by ? ` · confirmed by ${p.confirmed_by}` : p.sent_on ? ' · sent, not confirmed yet' : ''}</div></td><td className="num">{money(p.amount)}</td><td className="num">{p.lead_days === null ? '' : `${p.lead_days} days`}</td><td><DateCell label="Ordered" value={p.ordered_on} onSave={(v) => r.save(p.id, { ordered_on: v })} /></td><td className={late.includes(p) ? 'gap-cell' : ''}><DateCell label="Delivery" value={p.delivery_on} onSave={(v) => r.save(p.id, { delivery_on: v })} /></td><td><Pick label="Status" value={p.status} options={PO} onChange={(v) => setStatus(p, v)} /></td><td><button className="btn icon sm" aria-label={`Delete ${p.number}`} onClick={() => r.remove(p.id, p.number)}>×</button></td></tr>)}
        {!r.rows.length && <tr><td colSpan={8} className="empty">No orders yet. Choose prices on the Quotes step and draft the order from there.</td></tr>}</tbody></table></div>
      <p className="small muted">Open an order to send it to the supplier as a PDF. You read the email before it goes.</p>
      {cur && !paper && <Dialog wide title={cur.number} onClose={() => setOpenId(null)} footer={<><b style={{ flex: 1 }}>Total {money(cur.amount, 2)}</b><a className="btn" href={`/api/desk/purchase_orders/${cur.id}/pdf`} target="_blank" rel="noreferrer">PDF</a><button className="btn" onClick={() => setPaper(true)}>Print</button><button className="btn" onClick={() => setOpenId(null)}>Done</button><button className="btn primary" disabled={r.act.busy || cur.status === 'Cancelled'} onClick={() => setSending(cur)}>{cur.sent_on ? 'Send again' : 'Send to supplier'}</button></>}>{r.view}
        <div className="dk-form" style={{ marginBottom: 14 }}>{([['vendor', 'Supplier', 'text'], ['vendor_contact', 'Contact', 'text'], ['vendor_email', 'Email', 'email'], ['quote_no', 'Quote number', 'text'], ['deliver_to', 'Deliver to', 'text'], ['freight', 'Freight, $', 'number'], ['tax', 'Sales tax, $', 'number'], ['lead_days', 'Lead time, days', 'number']] as const).map(([k, l, t]) => <label key={k} className="field">{l}<Cell label={l} type={t} value={cur[k]} onSave={(v) => r.save(cur.id, { [k]: v })} /></label>)}<label className="field full">Notes on the order<Cell label="Notes" value={cur.notes} onSave={(v) => r.save(cur.id, { notes: v })} /></label></div>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Item</th><th className="num">Quantity</th><th>Unit</th><th className="num">Unit price</th><th /></tr></thead><tbody>{cur.lines.map((l, i) => <tr key={i}><td><Cell label="Item" value={l.description} onSave={(v) => line(i, { description: v })} /></td><td><Cell label="Quantity" type="number" className="num" value={l.qty} onSave={(v) => line(i, { qty: Number(v) || 0 })} /></td><td><Cell label="Unit" value={l.unit} onSave={(v) => line(i, { unit: v })} /></td><td><Cell label="Unit price" type="number" className="num" value={l.unit_price} onSave={(v) => line(i, { unit_price: Number(v) || 0 })} /></td><td><button className="btn icon sm" aria-label={`Remove ${l.description}`} onClick={() => r.save(cur.id, (p) => ({ lines: p.lines.filter((_, j) => j !== i) }))}>×</button></td></tr>)}</tbody></table></div>
        <button className="btn sm" style={{ marginTop: 8 }} onClick={() => r.save(cur.id, (p) => ({ lines: [...p.lines, { description: '', qty: 1, unit: 'EA', unit_price: 0 }] }))}>+ Item</button></Dialog>}
      {sending && <SendDialog title={`Send ${sending.number}`} draft={() => desk<Mail>(`/purchase_orders/${sending.id}/draft`)} note={`The order for ${money(sending.amount, 2)} is attached as a PDF, and is then marked as Ordered.`} send={(m) => post(`/purchase_orders/${sending.id}/send`, m)} onClose={() => setSending(null)} onSent={(m) => { setSending(null); setOpenId(null); void r.act.run(async () => { await r.reload(); return m; }); }} />}</>
  );
}

// ---------- Documents ----------
interface Doc { id: number; kind: string; number: string; title: string; rev: string; doc_date: string; issued_for: string; changes: string; priced: string; file_id: number | null; file_name: string | null }
const KINDS = ['Addendum', 'Bulletin', 'Drawing revision', 'Specification', 'RFI answer', 'Permit', 'Other'] as const;
export function DocumentsTab({ pid }: { pid: number }) {
  const r = useRecords<Doc>(pid, 'documents');
  const toCheck = r.rows.filter((d) => d.priced === 'To check').length;
  const attach = (id: number, f: File) => void r.act.run(async () => { const body = new FormData(); body.append('file', f); await desk(`/documents/${id}/file`, { method: 'POST', body }); await r.reload(); return `${f.name} attached.`; });
  return (
    <><PageActions><button className="btn primary" onClick={() => void r.add({ doc_date: today() })}>+ Document</button></PageActions>{r.view}
      {toCheck > 0 && <div className="dk-warn">{toCheck} document{toCheck > 1 ? 's have' : ' has'} changes nobody has compared with the takeoff yet.</div>}
      <div className="card table-wrap"><table className="tbl" style={{ minWidth: 1000 }}><thead><tr><th>Type</th><th style={{ width: 90 }}>Number</th><th>Title</th><th>Date</th><th style={{ minWidth: 260 }}>What changed</th><th>Takeoff and price</th><th>File</th><th /></tr></thead><tbody>
        {r.rows.map((d) => <tr key={d.id}><td><Pick label="Type" value={d.kind} options={KINDS} onChange={(v) => r.save(d.id, { kind: v })} /></td><td><Cell label="Number" value={d.number} onSave={(v) => r.save(d.id, { number: v })} /></td><td><Cell label="Title" value={d.title} onSave={(v) => r.save(d.id, { title: v })} /></td><td><DateCell label="Date" value={d.doc_date} onSave={(v) => r.save(d.id, { doc_date: v })} /></td><td><textarea key={d.changes} rows={2} aria-label="What changed" defaultValue={d.changes} onBlur={(e) => e.target.value !== d.changes && r.save(d.id, { changes: e.target.value })} /></td>
          <td><Pick label="Takeoff and price" value={d.priced} options={['To check', 'Updated', 'No change', 'Change order']} onChange={(v) => r.save(d.id, { priced: v })} /></td>
          <td>{d.file_id && <a className="small" href={`/api/desk/files/${d.file_id}`}>{d.file_name}</a>} <label className="btn sm">{d.file_id ? 'Replace' : 'Attach'}<input type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) attach(d.id, f); }} /></label></td><td><button className="btn icon sm" aria-label={`Delete ${d.title || d.kind}`} onClick={() => r.remove(d.id, d.title || `this ${d.kind.toLowerCase()}`)}>×</button></td></tr>)}
        {!r.rows.length && <tr><td colSpan={8} className="empty">Log addenda, bulletins and revised drawings here, and mark each one once the takeoff and price include it. The drawings themselves are uploaded on the Takeoff tab.</td></tr>}</tbody></table></div></>
  );
}
