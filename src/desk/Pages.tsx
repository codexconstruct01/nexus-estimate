import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAsync } from '../useAsync';
import { del, desk, patch, post, put, type Company, type Mailbox, type Supplier } from './desk';
import { Replies } from './Thread';
import { FinderDialog } from './Office';
import { Dialog, useAction } from './ui';

export function InboxPage() {
  return <><div className="page-head"><div><h1>Supplier replies</h1><p>Answers to your quote requests, from every project and mailbox.</p></div></div><Replies /></>;
}

// ---------- Suppliers ----------
const FIELDS = [['company', 'Company'], ['trade', 'What they supply'], ['first_name', 'First name'], ['last_name', 'Last name'], ['title', 'Job title'], ['email', 'Email'], ['phone', 'Phone'], ['location', 'Location'], ['website', 'Website'], ['notes', 'Notes']] as const;
type Draft = Partial<Supplier>;

export function SuppliersPage() {
  const list = useAsync(() => desk<Supplier[]>('/suppliers'), []);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Draft | null>(null);
  const [csv, setCsv] = useState<string[][] | null>(null);
  const [finding, setFinding] = useState(false);
  const act = useAction();
  const form = useAction();
  const shown = (list.data ?? []).filter((s) => Object.values(s).join(' ').toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <div className="page-head"><div><h1>Suppliers</h1><p>Who you ask for material prices. Subcontractors have their own page.</p></div>
        <div className="row"><GrowthButtons kind="suppliers" count={list.data?.length ?? 0} act={act} /><button className="btn" onClick={() => setFinding(true)}>Find suppliers</button><label className="btn">Import CSV<input type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void f.text().then((t) => setCsv(parseCsv(t))); }} /></label><button className="btn primary" onClick={() => setEdit({})}>+ Add supplier</button></div></div>
      {list.error && <div className="error">{list.error}</div>}{act.view}
      <div className="card">
        <div className="pane-head"><input placeholder="Search" aria-label="Search suppliers" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, maxWidth: 320 }} /><span className="muted small">{shown.length} suppliers</span></div>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Company</th><th>Supplies</th><th>Contact</th><th>Location</th><th className="num">Asked</th><th className="num">Quotes</th><th>Status</th><th /></tr></thead><tbody>
          {shown.map((s) => <tr key={s.id}><td><button className="dk-link" onClick={() => setEdit(s)}>{s.company}</button></td><td>{s.trade}</td><td>{[s.first_name, s.last_name].filter(Boolean).join(' ')}<div className="small muted">{[s.email, s.phone].filter(Boolean).join(' · ')}</div></td><td>{s.location}</td><td className="num">{s.asked}</td><td className="num">{s.quotes}</td>
            <td><span className={`badge ${s.status === 'active' ? 'ok' : 'danger'}`}>{s.status === 'active' ? 'Active' : s.status === 'bounced' ? 'Address bounced' : 'Do not contact'}</span></td>
            <td className="num"><div className="row" style={{ justifyContent: 'flex-end' }}>
              {s.status === 'active' ? <button className="btn sm" onClick={() => void act.run(async () => { await post(`/suppliers/${s.id}/block`); void list.reload(); })}>Do not contact</button>
                : <button className="btn sm" onClick={() => { if (confirm(s.status === 'bounced' ? `Try ${s.email} again? Emails to it came back.` : `Allow emails to ${s.email} again? Only do this if they agreed to it.`)) void act.run(async () => { await post(`/suppliers/${s.id}/unblock`); void list.reload(); }); }}>Allow again</button>}
              <button className="btn sm danger" onClick={() => { if (confirm(`Delete ${s.company}?`)) void act.run(async () => { await del(`/suppliers/${s.id}`); void list.reload(); }); }}>Delete</button></div></td></tr>)}
          {list.data && !shown.length && <tr><td colSpan={8} className="empty">{list.data.length ? 'Nothing matches.' : 'No suppliers yet. Add one, or import a CSV file with at least a company name and an email address.'}</td></tr>}
        </tbody></table></div>
      </div>
      {edit && <Dialog title={edit.id ? 'Edit supplier' : 'Add supplier'} onClose={() => setEdit(null)} footer={<button className="btn primary" disabled={form.busy} onClick={() => void form.run(async () => { if (edit.id) await patch(`/suppliers/${edit.id}`, edit); else await post('/suppliers', edit); setEdit(null); void list.reload(); })}>Save</button>}>
        {form.view}<div className="dk-form">{FIELDS.map(([k, l]) => <label key={k} className={`field${k === 'notes' ? ' full' : ''}`}>{l}<input type={k === 'email' ? 'email' : 'text'} value={edit[k] ?? ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></label>)}</div></Dialog>}
      {finding && <FinderDialog where="" onClose={() => setFinding(false)} onAdded={() => void list.reload()} />}
      {csv && <ImportDialog rows={csv} onClose={() => setCsv(null)} onDone={(msg) => { setCsv(null); void list.reload(); void act.run(async () => msg); }} />}
    </>
  );
}

/** CSV with quoted fields, doubled quotes, and commas, semicolons or tabs between the columns. */
function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, ''); const head = t.slice(0, t.search(/\r?\n|$/));
  const sep = [',', ';', '\t'].reduce((a, b) => (head.split(b).length > head.split(a).length ? b : a));
  const rows: string[][] = [[]]; let cell = ''; let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) { if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; } else if (ch === '"' && !cell) quoted = true;
    else if (ch === sep) { rows[rows.length - 1].push(cell.trim()); cell = ''; } else if (ch === '\n') { rows[rows.length - 1].push(cell.trim()); cell = ''; rows.push([]); } else if (ch !== '\r') cell += ch;
  }
  rows[rows.length - 1].push(cell.trim());
  return rows.filter((r) => r.some(Boolean));
}
const GUESS: [RegExp, string][] = [[/first|^given/i, 'first_name'], [/last|surname|family/i, 'last_name'], [/e-?mail/i, 'email'], [/company|supplier|vendor|business|organi[sz]ation/i, 'company'], [/trade|suppl(y|ies)|categor|product/i, 'trade'],
  [/title|role|position/i, 'title'], [/phone|mobile|tel/i, 'phone'], [/city|location|address/i, 'location'], [/web|url|domain/i, 'website'], [/note|comment/i, 'notes'], [/contact|name/i, 'full_name']];

function ImportDialog({ rows, onClose, onDone }: { rows: string[][]; onClose: () => void; onDone: (msg: string) => void }) {
  const [head, ...body] = rows;
  const [map, setMap] = useState<string[]>(() => { const used = new Set<string>(); return (head ?? []).map((h) => { const g = GUESS.find(([re, k]) => re.test(h) && !used.has(k))?.[1] ?? ''; if (g) used.add(g); return g; }); });
  const [problems, setProblems] = useState<{ msg: string; list: string[] } | null>(null);
  const act = useAction();
  const save = () => act.run(async () => {
    const data = body.map((r) => {
      const o: Record<string, string> = {};
      map.forEach((k, i) => { if (k && r[i]) o[k] = r[i]; });
      if (o.full_name) { const [f, ...l] = o.full_name.split(/\s+/); o.first_name ??= f; o.last_name ??= l.join(' '); delete o.full_name; }
      return o;
    });
    const r = await post<{ added: number; merged: number; problems: string[] }>('/suppliers/import', { rows: data });
    const msg = `${r.added} added, ${r.merged} already in your list.`;
    if (r.problems.length) setProblems({ msg, list: r.problems }); else onDone(msg);
  });
  if (problems) return <Dialog title="Imported" onClose={() => onDone(problems.msg)} footer={<button className="btn primary" onClick={() => onDone(problems.msg)}>Done</button>}><p style={{ marginTop: 0 }}>{problems.msg} {problems.list.length} row{problems.list.length > 1 ? 's were' : ' was'} left out:</p><ul>{problems.list.slice(0, 100).map((p, i) => <li key={i}>{p}</li>)}</ul></Dialog>;
  return (
    <Dialog wide title={`Import ${body.length} rows`} onClose={onClose} footer={<button className="btn primary" disabled={act.busy || !map.includes('email') || !map.includes('company') || !body.length} onClick={() => void save()}>Import</button>}>
      {act.view}<p style={{ marginTop: 0 }}>Say what each column is. Company and email are needed. Rows with the same email are merged.</p>
      <div className="table-wrap"><table className="tbl"><thead><tr>{(head ?? []).map((h, i) => <th key={i}>{h || `Column ${i + 1}`}<br /><select aria-label={`Column ${h}`} value={map[i]} onChange={(e) => setMap(map.map((m, j) => (j === i ? e.target.value : m === e.target.value ? '' : m)))}><option value="">Skip</option>{FIELDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="full_name">Full name</option></select></th>)}</tr></thead>
        <tbody>{body.slice(0, 5).map((r, i) => <tr key={i}>{(head ?? []).map((_, j) => <td key={j}>{r[j]}</td>)}</tr>)}</tbody></table></div>
    </Dialog>
  );
}

// ---------- Company details ----------
export function EmailSetupPage() {
  const boxes = useAsync(() => desk<Mailbox[]>('/mailboxes'), []);
  const co = useAsync(() => desk<Company>('/company'), []);
  const live = (boxes.data ?? []).filter((b) => b.status === 'active');
  return (
    <>
      <div className="page-head"><div><h1>Company details</h1><p>Who your emails, orders and contracts come from.</p></div></div>
      {co.error && <div className="error">{co.error}</div>}
      <div className="dk-two">
        {co.data && <CompanyForm data={co.data} />}
        <div className="card card-pad" style={{ display: 'grid', gap: 12, alignContent: 'start' }}><h3>Mailboxes</h3>
          <p className="small muted" style={{ margin: 0 }}>{live.length ? `Sending from ${live.map((b) => b.email).join(', ')}.` : 'No mailbox is connected yet. Campaigns, quote requests, orders and notices all send from the same mailboxes.'}</p>
          {boxes.data?.filter((b) => b.last_error).map((b) => <p key={b.id} className="small" style={{ margin: 0, color: 'var(--danger)' }}>{b.email}: {b.last_error}</p>)}
          <div><Link className="btn" to="/mailboxes">Open Mailboxes</Link></div></div>
      </div>
    </>
  );
}

function CompanyForm({ data }: { data: Company }) {
  const [f, setF] = useState(data);
  const act = useAction();
  const field = (k: keyof Company, l: string) => <label className="field">{l}<input value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return <div className="card card-pad" style={{ display: 'grid', gap: 12 }}><h3>Your company</h3><p className="small muted" style={{ margin: 0 }}>Used in the emails, the signature, purchase orders and subcontracts.</p>{act.view}
    {field('name', 'Company name')}{field('sender', 'Your name')}{field('title', 'Job title')}{field('phone', 'Phone')}{field('address', 'Postal address')}
    <div><button className="btn primary" disabled={act.busy} onClick={() => void act.run(async () => { await put('/company', f); return 'Saved.'; })}>Save</button></div></div>;
}

/** Sends a list to Growth: into its table, to have gaps looked up, or into a draft campaign. */
export function GrowthButtons({ kind, count, act }: { kind: 'suppliers' | 'clients'; count: number; act: ReturnType<typeof useAction> }) {
  const go = useNavigate();
  return <><button className="btn" disabled={!count || act.busy} title="Open the list as a table, where columns can look up websites, phone numbers and more" onClick={() => void act.run(async () => { const r = await post<{ table_id: string }>('/growth/to-table', { kind }); go(`/tables/${r.table_id}`); })}>Enrich in a table</button>
    <button className="btn" disabled={!count || act.busy} title="Starts as a draft. Nothing is sent until you launch it" onClick={() => void act.run(async () => { const r = await post<{ to: string }>('/growth/campaign', { kind }); go(r.to); })}>Email campaign</button></>;
}
