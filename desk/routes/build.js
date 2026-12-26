// After the schedule: what the field reports, what is billed, what is handed over, and the pages of the general contractor
// and supplier workspaces. Field reports, changes, billing, closeout and both dashboards.
import { Router } from 'express';
import { one, all, insert, update, run, json, found, bad, getSetting } from '../db.js';
import { nexus, getProject, getEstimate } from '../lib/nexus.js';
import { announce } from '../lib/chat.js';
import { newDoc, usd, longDate } from '../lib/pdf.js';
import { sendOut } from '../lib/post.js';
import { ensurePortal, portalLink, publicUrl } from '../lib/links.js';
import { h, round, listRecords, orderQty } from './job.js';
import { localDay, pdfReply } from './office.js';

export const build = Router();

// ---------- Pay applications ----------
const ours = (pid) => all("SELECT * FROM contracts WHERE project_id = ? AND kind = 'Our contract' AND status != 'Cancelled'", pid);
const approvedChanges = (pid) => all("SELECT * FROM change_orders WHERE project_id = ? AND status = 'Approved' ORDER BY id", pid);
/** All money is worked out here, in cents, from the saved lines. Nothing is stored twice. */
export function payTotals(app) {
  const lines = json(app.lines, []).map((l) => { const cur = round(l.sv * (Number(l.pct) || 0) / 100); const done = round(l.prev + cur); return { ...l, cur, done, pct_done: l.sv ? round((done / l.sv) * 100) : 0, left: round(l.sv - done) }; });
  const sum = (k) => round(lines.reduce((t, l) => t + l[k], 0));
  const scheduled = sum('sv'); const completed = sum('done'); const changes = round(approvedChanges(app.project_id).filter((c) => lines.some((l) => l.co === c.id)).reduce((t, c) => t + c.amount, 0));
  const contract = round(app.original + changes); const retainage = round(completed * app.retainage_pct / 100); const earned = round(completed - retainage);
  return { ...app, lines, changes, contract, scheduled, completed, this_period: sum('cur'), retainage, earned, due: round(earned - app.previous), balance: round(contract - earned), off: round(scheduled - contract) };
}
const getApp = (id) => payTotals(found(one('SELECT * FROM pay_apps WHERE id = ?', id), 'Pay application'));
const draft = (id) => { const a = getApp(id); if (a.status !== 'Draft') throw bad(`Pay application ${a.number} was already submitted, so it cannot be changed. Set it back to Draft first`); return a; };

/** A first schedule of values: the contract amount spread over the estimate's divisions by their share of the cost. */
export function scheduleOfValues(lines, amount) {
  const div = new Map();
  for (const l of lines) { if (!(l.total > 0)) continue; const d = div.get(l.division) ?? { cost: 0, lines: [] }; d.cost += l.total; d.lines.push(l.id); div.set(l.division, d); }
  const all_ = [...div].sort((a, b) => a[0].localeCompare(b[0])); const total = all_.reduce((t, [, d]) => t + d.cost, 0);
  if (!total) return [{ id: 1, name: 'Contract work', sv: round(amount), prev: 0, pct: 0, from: [] }];
  const out = all_.map(([d, x], i) => ({ id: i + 1, name: `Division ${d}`, sv: round(amount * x.cost / total), prev: 0, pct: 0, from: x.lines }));
  // Rounding differences go to the largest line, so the total is the contract to the cent.
  const big = out.reduce((a, b) => (b.sv > a.sv ? b : a)); big.sv = round(big.sv + amount - out.reduce((t, l) => t + l.sv, 0));
  return out;
}
function addChanges(pid, lines) {
  let id = Math.max(0, ...lines.map((l) => l.id)); let added = 0;
  for (const c of approvedChanges(pid)) if (!lines.some((l) => l.co === c.id)) { lines.push({ id: ++id, name: `${c.number} ${c.description}`.trim(), sv: round(c.amount), prev: 0, pct: 0, from: [], co: c.id }); added++; }
  return added;
}
const raw = (lines) => JSON.stringify(lines.map(({ id, name, sv, prev, pct, from, co }) => ({ id, name, sv, prev, pct, from: from ?? [], ...(co ? { co } : {}) })));

build.get('/projects/:pid/pay-apps', h((req) => all('SELECT * FROM pay_apps WHERE project_id = ? ORDER BY number', req.params.pid).map(payTotals)));
build.post('/projects/:pid/pay-apps', h(async (req) => {
  const pid = Number(req.params.pid); await getProject(pid);
  const last = one('SELECT * FROM pay_apps WHERE project_id = ? ORDER BY number DESC LIMIT 1', pid);
  if (last?.status === 'Draft') throw bad(`Pay application ${last.number} is still a draft. Finish that one first`);
  let row;
  if (last) {
    const t = payTotals(last); const lines = t.lines.map((l) => ({ ...l, prev: l.done, pct: 0 })); addChanges(pid, lines);
    row = { number: last.number + 1, original: last.original, retainage_pct: last.retainage_pct, previous: t.earned, lines: raw(lines) };
  } else {
    const c = ours(pid); const est = await getEstimate(pid);
    const amount = c.length ? c.reduce((t, x) => t + x.value, 0) : est.summary.total;
    if (!(amount > 0)) throw bad('Add our contract with its value first, on the Contracts page');
    const lines = scheduleOfValues(est.lines, amount); addChanges(pid, lines);
    row = { number: 1, original: round(amount), retainage_pct: c[0]?.retainage_pct ?? 10, previous: 0, lines: raw(lines) };
  }
  return getApp(insert('pay_apps', { project_id: pid, period_end: localDay(), ...row }));
}));
build.patch('/pay-apps/:id', h((req) => {
  const a = draft(req.params.id); const b = req.body; const f = {};
  if ('period_end' in b) f.period_end = String(b.period_end); if ('notes' in b) f.notes = String(b.notes);
  if ('retainage_pct' in b) { const r = Number(b.retainage_pct); if (!(r >= 0 && r <= 100)) throw bad('Retainage is between 0 and 100%'); f.retainage_pct = r; }
  if ('original' in b) { if (a.number > 1) throw bad('The original contract sum was set by the first pay application'); f.original = round(Number(b.original) || 0); }
  if (b.lines) {
    const old = new Map(a.lines.map((l) => [l.id, l])); let id = Math.max(0, ...old.keys());
    const lines = b.lines.map((l) => {
      const o = old.get(Number(l.id)); const sv = round(Number(l.sv)); const pct = Number(l.pct) || 0; const prev = o?.prev ?? 0; const name = String(l.name ?? '').trim();
      if (!name) throw bad('Every line needs a name'); if (!Number.isFinite(sv)) throw bad(`${name}: the value must be a number`);
      if (pct < 0) throw bad(`${name}: the percentage cannot be negative`);
      // A credit change order has a negative value, so the limit is checked on the absolute amounts.
      if (Math.abs(round(prev + round(sv * pct / 100))) > Math.abs(sv) + 0.005) throw bad(`${name}: more than 100% complete. ${usd(prev)} of ${usd(sv)} was billed before`);
      return { id: o?.id ?? ++id, name, sv, prev, pct, from: o?.from ?? [], co: o?.co };
    });
    for (const o of old.values()) if (!lines.some((l) => l.id === o.id) && o.prev) throw bad(`${o.name} was billed before, so it has to stay`);
    f.lines = raw(lines);
  }
  update('pay_apps', a.id, f, ['period_end', 'notes', 'retainage_pct', 'original', 'lines']); return getApp(a.id);
}));
build.post('/pay-apps/:id/changes', h((req) => { const a = draft(req.params.id); const added = addChanges(a.project_id, a.lines); run('UPDATE pay_apps SET lines = ? WHERE id = ?', raw(a.lines), a.id); return { added }; }));
/** Percent complete from the quantities in the daily reports, weighted by cost. Only for lines that come from the estimate. */
export async function installed(pid) {
  const est = await getEstimate(pid); const done = new Map();
  for (const log of listRecords('daily_logs', pid)) for (const w of log.work) if (w.line_id) done.set(Number(w.line_id), (done.get(Number(w.line_id)) || 0) + (Number(w.qty) || 0));
  return est.lines.map((l) => ({ id: l.id, division: l.division, description: l.description, qty: l.qty, unit: l.unit, total: l.total, done: round(done.get(l.id) || 0), part: l.qty > 0 ? Math.min(1, (done.get(l.id) || 0) / l.qty) : 0 }));
}
build.get('/projects/:pid/installed', h((req) => installed(Number(req.params.pid))));
build.post('/pay-apps/:id/from-field', h(async (req) => {
  const a = draft(req.params.id); const lines = new Map((await installed(a.project_id)).map((l) => [l.id, l])); let set = 0;
  for (const l of a.lines) {
    const from = (l.from || []).map((id) => lines.get(id)).filter(Boolean); const total = from.reduce((t, x) => t + x.total, 0); if (!total || l.sv <= 0) continue;
    const part = from.reduce((t, x) => t + x.part * x.total, 0) / total; const pct = Math.max(0, Math.floor((part * 100 - (l.prev / l.sv) * 100) * 100) / 100);
    if (part > 0) { l.pct = pct; set++; }
  }
  if (!set) throw bad('The daily reports have no quantities for this job yet. Add the work done on the Field reports page');
  run('UPDATE pay_apps SET lines = ? WHERE id = ?', raw(a.lines), a.id); return { set };
}));
export async function payPdf(a) {
  const project = await getProject(a.project_id);
  const d = await newDoc({ title: 'APPLICATION FOR PAYMENT', number: `No. ${a.number}`, project: [project.name, project.location].filter(Boolean).join(', '), to: ours(a.project_id)[0]?.party || project.client, date: a.submitted_on });
  if (a.period_end) d.text(`Work completed through: ${longDate(a.period_end)}`); d.gap();
  d.pairs([['1. Original contract sum', usd(a.original)], ['2. Net change by change orders', usd(a.changes)], ['3. Contract sum to date', usd(a.contract)], ['4. Total completed to date', usd(a.completed)], [`5. Retainage, ${a.retainage_pct}%`, usd(-a.retainage)],
    ['6. Total earned less retainage', usd(a.earned)], ['7. Less previous applications', usd(-a.previous)], ['8. CURRENT PAYMENT DUE', usd(a.due)], ['9. Balance to finish, including retainage', usd(a.balance)]]);
  d.heading('Continuation sheet').table([['Description of work', 3.4], ['Scheduled value', 1.5, 'num'], ['Previous', 1.4, 'num'], ['This period', 1.4, 'num'], ['Completed to date', 1.5, 'num'], ['%', 0.7, 'num'], ['Balance', 1.4, 'num']],
    a.lines.map((l) => [l.name, usd(l.sv), usd(l.prev), usd(l.cur), usd(l.done), `${Math.round(l.pct_done)}%`, usd(l.left)]), [['Total', usd(a.scheduled), usd(a.completed - a.this_period), usd(a.this_period), usd(a.completed), a.scheduled ? `${Math.round(a.completed / a.scheduled * 100)}%` : '', usd(a.scheduled - a.completed)]]);
  if (a.notes) d.text(a.notes);
  return d.bytes();
}
build.get('/pay-apps/:id/pdf', h(async (req, res) => { const a = getApp(req.params.id); pdfReply(res, `Pay application ${a.number}`, await payPdf(a)); }));
function ready(a) {
  if (Math.abs(a.off) > 0.005) throw bad(`The lines add up to ${usd(a.scheduled)}, but the contract is ${usd(a.contract)}. They must match before it can be submitted`);
  if (!a.period_end) throw bad('Set the end date of the period'); if (!(a.due > 0)) throw bad('No payment is due on this application yet');
}
build.post('/pay-apps/:id/status', h((req) => {
  const a = getApp(req.params.id); const to = req.body.status;
  if (!['Draft', 'Submitted', 'Approved', 'Paid'].includes(to)) throw bad('Unknown status');
  if (to !== 'Draft' && a.status === 'Draft') ready(a);
  if (to === 'Draft' && one("SELECT 1 x FROM invoices WHERE pay_app_id = ? AND status IN ('Sent','Paid')", a.id)) throw bad('Its invoice was sent already, so the pay application cannot go back to Draft');
  if (to === 'Draft') run("DELETE FROM invoices WHERE pay_app_id = ? AND status = 'Draft'", a.id);
  if (to === 'Draft' && one('SELECT 1 x FROM pay_apps WHERE project_id = ? AND number > ?', a.project_id, a.number)) throw bad('A later pay application builds on this one, so it cannot go back to Draft');
  update('pay_apps', a.id, { status: to, submitted_on: to === 'Draft' ? '' : a.submitted_on || localDay(), paid_on: to === 'Paid' ? localDay() : '' }, ['status', 'submitted_on', 'paid_on']);
  if (to !== a.status) announce(a.project_id, `Pay application ${a.number} (${usd(a.due)}): ${to}`);
  return getApp(a.id);
}));
build.post('/pay-apps/:id/send', h(async (req) => {
  const a = getApp(req.params.id); if (a.status === 'Draft') ready(a); const project = await getProject(a.project_id); const c = ours(a.project_id)[0];
  const party = c?.party || project.client; const link = publicUrl() && party ? `\n\nYou can also open and approve it here: ${portalLink(ensurePortal({ project_id: a.project_id, kind: 'gc', party, email: req.body.to }))}` : '';
  const r = await sendOut({ project_id: a.project_id, kind: 'pay_app', ref_id: a.id, mailbox_id: req.body.mailbox_id, to: req.body.to, subject: `Pay application ${a.number}, ${project.name}`,
    body: `Hi,\n\nAttached is our pay application ${a.number} for ${project.name}, for work through ${longDate(a.period_end)}. The current payment due is ${usd(a.due)}.${link}\n\nThanks,`, attachments: [{ filename: `Pay application ${a.number}.pdf`, content: await payPdf({ ...a, submitted_on: a.submitted_on || localDay() }), contentType: 'application/pdf' }] });
  if (!r.test && a.status === 'Draft') { update('pay_apps', a.id, { status: 'Submitted', submitted_on: localDay() }, ['status', 'submitted_on']); announce(a.project_id, `Pay application ${a.number} for ${usd(a.due)} was sent to ${req.body.to}`); }
  return r;
}));
const invoiceOf = (id) => { const i = found(one('SELECT * FROM invoices WHERE id = ?', id), 'Invoice'); const lines = json(i.lines, []); return { ...i, lines, amount: round(lines.reduce((t, l) => t + l.amount, 0)) }; };
/** One invoice per pay application, with the money as it was submitted. */
build.post('/pay-apps/:id/invoice', h(async (req) => {
  const a = getApp(req.params.id); if (a.status === 'Draft') throw bad('Submit the pay application first, so the invoice cannot change afterwards'); const old = one('SELECT id FROM invoices WHERE pay_app_id = ?', a.id); if (old) return { ...invoiceOf(old.id), existing: true };
  const project = await getProject(a.project_id); const party = ours(a.project_id)[0]?.party || project.client; if (!party) throw bad('Fill in who the contract is with first'); const held = round(a.this_period - a.due);
  const lines = [{ name: `Pay application ${a.number}, work through ${longDate(a.period_end)}`, amount: a.this_period }, ...(Math.abs(held) > 0.004 ? [{ name: held > 0 ? `Retainage held, ${a.retainage_pct}%` : 'Retainage released', amount: -held }] : [])];
  const year = new Date().getFullYear(); const n = (one("SELECT MAX(CAST(substr(number, 10) AS INTEGER)) n FROM invoices WHERE number LIKE ?", `INV-${year}-%`).n || 0) + 1; const today = localDay(); const due = new Date(`${today}T12:00:00Z`); due.setUTCDate(due.getUTCDate() + 30);
  const id = insert('invoices', { project_id: a.project_id, pay_app_id: a.id, number: `INV-${year}-${String(n).padStart(3, '0')}`, party, invoice_date: today, due: due.toISOString().slice(0, 10), lines: JSON.stringify(lines) }); return invoiceOf(id);
}));
build.get('/projects/:pid/invoices', h((req) => all('SELECT id FROM invoices WHERE project_id = ? ORDER BY id', req.params.pid).map((i) => invoiceOf(i.id))));
build.patch('/invoices/:id', h((req) => {
  const i = invoiceOf(req.params.id); const b = req.body; const f = {}; for (const k of ['party', 'invoice_date', 'due', 'notes']) if (k in b) { if (i.status !== 'Draft' && k !== 'notes') throw bad('This invoice was sent already. Set it back to Draft to change it'); f[k] = String(b[k]); }
  if ('status' in b) { if (!['Draft', 'Sent', 'Paid', 'Void'].includes(b.status)) throw bad('Unknown status'); Object.assign(f, { status: b.status, paid_on: b.status === 'Paid' ? localDay() : '', ...(b.status === 'Sent' && !i.sent_on ? { sent_on: localDay() } : {}) }); if (b.status !== i.status) announce(i.project_id, `Invoice ${i.number} (${usd(i.amount)}): ${b.status}`); }
  update('invoices', i.id, f, Object.keys(f)); return invoiceOf(i.id);
}));
async function invoicePdf(i) { const project = await getProject(i.project_id); const d = await newDoc({ title: 'INVOICE', number: i.number, project: [project.name, project.location].filter(Boolean).join(', '), to: i.party, date: i.invoice_date }); if (i.due) d.text(`Please pay by: ${longDate(i.due)}`); d.gap(); d.table([['Description', 4], ['Amount', 1.4, 'num']], i.lines.map((l) => [l.name, usd(l.amount)]), [['Total due', usd(i.amount)]]); if (i.notes) d.text(i.notes); return d.bytes(); }
build.get('/invoices/:id/pdf', h(async (req, res) => { const i = invoiceOf(req.params.id); pdfReply(res, i.number, await invoicePdf(i)); }));
build.post('/invoices/:id/send', h(async (req) => {
  const i = invoiceOf(req.params.id); if (i.status === 'Void') throw bad('This invoice is void'); const project = await getProject(i.project_id);
  const r = await sendOut({ project_id: i.project_id, kind: 'invoice', ref_id: i.id, mailbox_id: req.body.mailbox_id, to: req.body.to, subject: `Invoice ${i.number}, ${project.name}`, body: `Hi,\n\nAttached is our invoice ${i.number} for ${project.name}, ${usd(i.amount)}${i.due ? `, due ${longDate(i.due)}` : ''}.\n\nThanks,`, attachments: [{ filename: `${i.number}.pdf`, content: await invoicePdf(i), contentType: 'application/pdf' }] });
  if (!r.test && i.status === 'Draft') { run("UPDATE invoices SET status = 'Sent', sent_on = ? WHERE id = ?", localDay(), i.id); announce(i.project_id, `Invoice ${i.number} for ${usd(i.amount)} was sent to ${req.body.to}`); } return r;
}));
build.delete('/pay-apps/:id', h((req) => { const a = draft(req.params.id); if (one("SELECT 1 x FROM invoices WHERE pay_app_id = ? AND status != 'Void'", a.id)) throw bad('This pay application has an invoice. Set the invoice to Void first'); run('DELETE FROM pay_apps WHERE id = ?', a.id); return { ok: true }; }));

/** Work hours in the estimate are not stored, so the report compares what was logged with the labor money only as a total. */
build.get('/projects/:pid/daily_logs/:id/pdf', h(async (req, res) => {
  const l = found(listRecords('daily_logs', req.params.pid).find((x) => x.id === Number(req.params.id)), 'Report'); const project = await getProject(req.params.pid);
  const d = await newDoc({ title: 'DAILY REPORT', number: longDate(l.log_date), project: [project.name, project.location].filter(Boolean).join(', '), date: l.log_date });
  d.pairs([['Weather', l.weather || 'Not recorded'], ['Crew', String(l.crew)], ['Hours worked', String(l.hours)]]);
  if (l.work.length) d.heading('Work done').table([['Work', 4], ['Quantity', 1.2, 'num']], l.work.map((w) => [w.description, `${w.qty} ${w.unit || ''}`]));
  for (const [t, v] of [['Notes', l.notes], ['Delays', l.delay], ['Safety', l.safety]]) if (v) d.heading(t).text(v);
  if (l.files.length) d.heading('Photos and files').text(l.files.map((f) => f.name).join('\n')); if (l.filed_by) { d.gap(); d.text(`Filed by ${l.filed_by}`, { muted: true }); }
  pdfReply(res, `Daily report ${l.log_date}`, await d.bytes());
}));

// ---------- Closeout ----------
const PACKAGE = ['As-built drawings', 'Operation and maintenance manuals', 'Warranty letter', 'Final lien waiver', 'Attic stock and spare parts receipt', 'Training sign-off', 'Final inspection certificate'];
const FROM_SUBS = ['Warranty', 'O&M manual', 'As-builts', 'Final lien waiver'];
build.post('/projects/:pid/closeout/start', h((req) => {
  const pid = Number(req.params.pid); let added = 0;
  const add = (name, party) => { if (!one('SELECT 1 x FROM closeout_docs WHERE project_id = ? AND name = ? AND party = ?', pid, name, party)) { insert('closeout_docs', { project_id: pid, name, party }); added++; } };
  for (const n of PACKAGE) add(n, '');
  for (const c of all("SELECT DISTINCT party FROM contracts WHERE project_id = ? AND kind = 'Subcontract' AND status != 'Cancelled' AND party != ''", pid)) for (const n of FROM_SUBS) add(n, c.party);
  return { added };
}));

// ---------- General contractor workspace ----------
build.get('/gc', h(async () => {
  const projects = (await nexus('/projects')).filter((p) => ['bidding', 'won', 'active'].includes(p.status)); const today = localDay(); const soon = localDay(new Date(Date.now() + 30 * 86_400_000));
  const rows = await Promise.all(projects.map(async (p) => {
    const [inv, trades] = await Promise.all([nexus(`/projects/${p.id}/invitations`), nexus(`/projects/${p.id}/bid-trades`)]);
    const levels = await Promise.all(trades.map((t) => nexus(`/projects/${p.id}/leveling?trade=${encodeURIComponent(t)}`)));
    const cover = trades.map((t, i) => ({ trade: t, invited: inv.filter((x) => x.trade === t).length, bids: levels[i].columns.length, awarded: levels[i].columns.find((c) => c.awarded)?.company ?? '' }));
    return { id: p.id, name: p.name, client: p.client, bid_due: p.bid_due, status: p.status, trades: cover };
  }));
  const compliance = listRecords('compliance', 0).map((c) => ({ ...c, problems: [['Liability insurance', c.gl_expires], ['Workers comp', c.wc_expires]].flatMap(([n, d]) => (!d ? [`${n} not on file`] : d < today ? [`${n} expired`] : d <= soon ? [`${n} expires ${d}`] : [])) }));
  const named = new Map(projects.map((p) => [p.id, p.name]));
  return { projects: rows, compliance, owed: all("SELECT project_id, party, COUNT(*) n FROM closeout_docs WHERE party != '' AND status = 'Missing' GROUP BY project_id, party").filter((r) => named.has(r.project_id)).map((r) => ({ ...r, project: named.get(r.project_id) })),
    waivers: all("SELECT project_id, party, amount, through FROM waivers WHERE status = 'Missing' AND direction = 'From them'").filter((r) => named.has(r.project_id)).map((r) => ({ ...r, project: named.get(r.project_id) })) };
}));
/** Every sub that was awarded work or has a subcontract, ready for its insurance dates. */
build.post('/compliance/from-jobs', h(() => {
  let added = 0;
  for (const c of all("SELECT party, MAX(trade) trade, MAX(party_email) email FROM contracts WHERE kind = 'Subcontract' AND status != 'Cancelled' AND party != '' GROUP BY party COLLATE NOCASE")) if (!one('SELECT 1 x FROM compliance WHERE party = ? COLLATE NOCASE', c.party)) { insert('compliance', { party: c.party, trade: c.trade, email: c.email }); added++; }
  return { added };
}));

// ---------- Supplier workspace ----------
const getQuote = (id) => found(listRecords('sales_quotes', 0).find((q) => q.id === Number(id)), 'Quote');
async function quotePdf(q) {
  const d = await newDoc({ title: 'QUOTATION', number: q.number, project: q.job || 'Not named', to: q.customer, date: q.sent_on });
  if (q.valid_until) d.text(`Valid until: ${longDate(q.valid_until)}`); if (q.lead_days !== null) d.text(`Lead time: ${q.lead_days} days`); d.gap();
  const sum = round(q.amount - q.freight);
  d.table([['Product', 4.4], ['Quantity', 1.5, 'num'], ['Unit price', 1.4, 'num'], ['Total', 1.5, 'num']], q.lines.map((l) => [l.description, `${orderQty(l).toLocaleString('en-US')} ${l.sell_unit || l.unit || ''}`, usd(l.unit_price), usd(round(orderQty(l) * (Number(l.unit_price) || 0)))]), [['Material', '', '', usd(sum)], ['Delivery', '', '', usd(q.freight)], ['Total before tax', '', '', usd(q.amount)]]);
  if (q.notes) d.text(q.notes); return d.bytes();
}
build.get('/sales_quotes/:id/pdf', h(async (req, res) => { const q = getQuote(req.params.id); pdfReply(res, q.number, await quotePdf(q)); }));
build.post('/sales_quotes/:id/send', h(async (req) => {
  const q = getQuote(req.params.id); const co = getSetting('company', {});
  if (!q.lines.length || q.lines.some((l) => !String(l.description || '').trim() || !(orderQty(l) > 0) || !(Number(l.unit_price) > 0))) throw bad('Every line needs a product, a quantity and a price');
  const to = String(req.body.to || q.email);
  const r = await sendOut({ project_id: 0, kind: 'sales_quote', ref_id: q.id, mailbox_id: req.body.mailbox_id, to, subject: `Quote ${q.number}${q.job ? `, ${q.job}` : ''}`, body: `Hi,\n\nAttached is our quote ${q.number}${q.job ? ` for ${q.job}` : ''}, total ${usd(q.amount)} before tax.${q.valid_until ? ` It is valid until ${longDate(q.valid_until)}.` : ''}\n\nReply to this email to order or with any question.\n\nThanks,${co.sender ? '' : `\n${co.name || ''}`}`,
    attachments: [{ filename: `${q.number}.pdf`, content: await quotePdf({ ...q, sent_on: q.sent_on || localDay() }), contentType: 'application/pdf' }] });
  if (!r.test) update('sales_quotes', q.id, { email: to, sent_on: localDay(), ...(['New request', 'Draft'].includes(q.status) ? { status: 'Open' } : {}) }, ['email', 'sent_on', 'status']);
  return r;
}));
build.post('/sales_quotes/:id/delivery', h((req) => {
  const q = getQuote(req.params.id); if (q.status !== 'Won') throw bad('Mark the quote as won first');
  if (one('SELECT 1 x FROM deliveries WHERE quote_id = ?', q.id)) throw bad('This quote already has a delivery');
  insert('deliveries', { quote_id: q.id, customer: q.customer, site: q.job, material: q.lines.map((l) => `${l.description}, ${orderQty(l)} ${l.sell_unit || l.unit || ''}`.trim()).join('; ').slice(0, 1000) });
  if (q.job && !one('SELECT 1 x FROM notices WHERE job = ? AND customer = ?', q.job, q.customer)) insert('notices', { job: q.job, customer: q.customer });
  return { ok: true };
}));