// The steps around the bid: site walk, proposals sent, contracts, submittals, purchase orders, documents, and the hand-over
// to scheduling. Site walks, proposals, contracts, submittals, purchasing and documents.
import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { one, all, insert, update, run, json, found, bad, getSetting, FILES_DIR } from '../db.js';
import { nexus, getProject, getEstimate } from '../lib/nexus.js';
import { safeName, toCsv, rulesOf } from '../lib/rfq.js';
import { comparePackage } from './rfq.js';
import { announce, channelsFor, person } from '../lib/chat.js';
import { rescore } from './find.js';

export const job = Router();
export const h = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).then((out) => { if (out !== undefined && !res.headersSent) res.json(out); }).catch(next);
export const round = (n) => Math.round(n * 100) / 100;

const REVIEW = ['Scope exhibit matches our proposal', 'Price, alternates and allowances match', 'Insurance limits we carry', 'Retainage and when it drops', 'Payment terms (pay-when-paid)',
  'Liquidated damages', 'Indemnity wording', 'Change order notice period', 'Schedule and working hours'].map((item) => ({ item, state: 'To check', note: '' }));

/** table: its fields, the JSON ones, allowed statuses, and how new records are numbered. */
export const TABLES = {
  site_walks: { fields: ['walk_date', 'walked_by', 'status', 'notes', 'adders'], json: ['notes', 'adders'], status: ['Scheduled', 'Complete', 'Not needed'] },
  submissions: { fields: ['sent_to', 'contact', 'amount', 'status', 'sent_on', 'notes'], json: [], status: ['Draft', 'Sent', 'Opened', 'Accepted', 'Lost'], prefix: 'P' },
  contracts: { fields: ['kind', 'party', 'trade', 'form', 'value', 'retainage_pct', 'status', 'sent_on', 'signed_on', 'scope', 'review', 'notes', 'party_name', 'party_email'], json: ['review', 'sign_links'], status: ['Drafting', 'In review', 'Out for signature', 'Executed', 'Cancelled'], prefix: 'SC', init: { review: REVIEW } },
  submittals: { fields: ['number', 'description', 'spec_section', 'rev', 'ball', 'submitted_on', 'due', 'status', 'package_id', 'notes'], json: [], status: ['Not submitted', 'Under review', 'Approved', 'Approved as noted', 'Revise and resubmit'] },
  purchase_orders: { fields: ['vendor', 'vendor_contact', 'vendor_email', 'package_id', 'quote_no', 'lines', 'freight', 'tax', 'lead_days', 'ordered_on', 'delivery_on', 'deliver_to', 'status', 'notes'], json: ['lines'], status: ['Draft', 'Ordered', 'Partially received', 'Received', 'Backordered', 'Cancelled'], prefix: 'PO' },
  documents: { fields: ['kind', 'number', 'title', 'rev', 'doc_date', 'issued_for', 'changes', 'priced'], json: [], status: null },
  change_orders: { fields: ['description', 'reason', 'amount', 'submitted_on', 'status', 'decided_by', 'decided_on', 'notes'], json: [], status: ['Draft', 'Pending', 'Approved', 'Rejected'], own: 'CO' },
  rfis: { fields: ['subject', 'question', 'assigned_to', 'due', 'answer', 'answered_by', 'status'], json: [], status: ['Draft', 'Open', 'Answered', 'Closed'], own: 'RFI', files: true },
  daily_logs: { fields: ['log_date', 'weather', 'crew', 'hours', 'notes', 'delay', 'safety', 'filed_by', 'work'], json: ['work'], status: null, files: true },
  waivers: { fields: ['party', 'direction', 'kind', 'through', 'amount', 'status', 'received_on'], json: [], status: ['Missing', 'Received', 'Sent', 'Not required'], files: true },
  punch: { fields: ['item', 'area', 'trade', 'who', 'due', 'status'], json: [], status: ['Open', 'Done'] },
  closeout_docs: { fields: ['name', 'party', 'status', 'expires', 'notes'], json: [], status: ['Missing', 'To check', 'Received', 'Not required'], files: true },
  // Company records, not tied to one project: project_id is 0.
  compliance: { fields: ['party', 'trade', 'email', 'gl_expires', 'wc_expires', 'license', 'license_expires', 'w9', 'notes'], json: [], status: null, files: true, company: true },
  opportunities: { fields: ['title', 'gc', 'owner', 'location', 'scope', 'value', 'due', 'contact', 'source', 'url', 'status', 'notes'], json: ['why'], status: ['New', 'Bidding', 'Declined'], company: true },
  customers: { fields: ['name', 'kind', 'contact', 'email', 'phone', 'credit_limit', 'balance', 'notes'], json: [], status: null, company: true },
  sales_quotes: { fields: ['customer', 'email', 'job', 'due', 'lines', 'freight', 'valid_until', 'lead_days', 'sent_on', 'status', 'notes'], json: ['lines'], status: ['New request', 'Draft', 'Open', 'Won', 'Lost'], prefix: 'Q', company: true },
  deliveries: { fields: ['quote_id', 'deliver_on', 'time_window', 'customer', 'site', 'material', 'truck', 'status'], json: [], status: ['Planned', 'Confirmed', 'Delivered', 'Backordered', 'Cancelled'], company: true },
  notices: { fields: ['job', 'customer', 'gc', 'owner', 'first_delivery', 'deadline', 'status'], json: [], status: ['Not filed', 'Filed', 'Not required'], company: true },
};
const NUMERIC = new Set(['amount', 'value', 'retainage_pct', 'rev', 'freight', 'tax', 'lead_days', 'package_id', 'crew', 'hours', 'credit_limit', 'balance', 'quote_id']);
const spec = (name) => found(Object.hasOwn(TABLES, name) ? TABLES[name] : null, 'Record type');

const out = (name, row) => { for (const k of TABLES[name].json) row[k] = json(row[k], k === 'notes' ? {} : []); if (name === 'purchase_orders') row.amount = poTotal(row); if (name === 'sales_quotes') row.amount = quoteTotal(row); if (TABLES[name].files) row.files = filesOf(name, row.id); return row; };
export const filesOf = (kind, id) => all('SELECT a.id attachment_id, f.id, f.name, f.size, a.source FROM attachments a JOIN files f ON f.id = a.file_id WHERE a.kind = ? AND a.ref_id = ? ORDER BY a.id', kind, id);
/** How many units to sell for a measured quantity: waste added, divided by what one unit covers, rounded up. */
export const orderQty = (l) => { const cover = Number(l.cover) || 0; const q = (Number(l.qty) || 0) * (1 + (Number(l.waste) || 0) / 100); return cover > 0 ? Math.ceil(q / cover - 1e-9) : round(q); };
const quoteTotal = (q) => round(q.lines.reduce((t, l) => t + round(orderQty(l) * (Number(l.unit_price) || 0)), 0) + q.freight);
const poTotal = (po) => round(po.lines.reduce((t, l) => t + round((Number(l.qty) || 0) * (Number(l.unit_price) || 0)), 0) + po.freight + po.tax);
function clean(name, body) {
  const t = TABLES[name]; const f = {};
  for (const k of t.fields) {
    if (!(k in body)) continue;
    let v = body[k];
    if (t.json.includes(k)) v = JSON.stringify(v ?? []);
    else if (NUMERIC.has(k)) {
      if (v === '' || v === null) v = ['lead_days', 'package_id', 'quote_id'].includes(k) ? null : 0;
      else { v = Number(v); if (!Number.isFinite(v)) throw bad(`${k.replace(/_/g, ' ')} must be a number`); }
    } else v = String(v ?? '');
    f[k] = v;
  }
  if (t.status && 'status' in f && !t.status.includes(f.status)) throw bad('Unknown status');
  return f;
}
function nextNumber(name, prefix) {
  const head = `${prefix}-${new Date().getFullYear()}-`;
  const top = one(`SELECT MAX(CAST(substr(number, ?) AS INTEGER)) n FROM ${name} WHERE number LIKE ?`, head.length + 1, `${head}%`).n || 0;
  return head + String(top + 1).padStart(3, '0');
}
export function createRecord(name, pid, body) {
  const t = spec(name);
  const f = clean(name, { ...t.init, ...body });
  if (t.prefix) f.number = nextNumber(name, t.prefix);
  if (t.own) f.number = `${t.own}-${String((one(`SELECT MAX(CAST(substr(number, ?) AS INTEGER)) n FROM ${name} WHERE project_id = ?`, t.own.length + 2, pid).n || 0) + 1).padStart(3, '0')}`;
  if (name === 'submittals' && !f.number) {
    const s = f.spec_section || 'GEN';
    f.number = `${s}-${String(one('SELECT COUNT(*) n FROM submittals WHERE project_id = ? AND spec_section = ?', pid, f.spec_section || '').n + 1).padStart(2, '0')}`;
  }
  return out(name, one(`SELECT * FROM ${name} WHERE id = ?`, insert(name, { project_id: pid, ...f })));
}
export const listRecords = (name, pid) => all(`SELECT * FROM ${name} WHERE project_id = ? ORDER BY id`, pid).map((r) => out(name, r));

job.get('/projects/:pid/records/:name', h((req) => {
  spec(req.params.name);
  if (req.params.name === 'documents') return all('SELECT d.*, f.name file_name FROM documents d LEFT JOIN files f ON f.id = d.file_id WHERE d.project_id = ? ORDER BY d.doc_date DESC, d.id DESC', req.params.pid);
  return listRecords(req.params.name, req.params.pid);
}));
job.post('/projects/:pid/records/:name', h(async (req) => { const t = spec(req.params.name); if (t.company ? req.params.pid !== '0' : req.params.pid === '0') throw bad('This record belongs to another list'); if (!t.company) await getProject(req.params.pid); const r = createRecord(req.params.name, Number(req.params.pid), req.body); if (req.params.name === 'opportunities') rescore(r.id); return r; }));
job.patch('/records/:name/:id', h((req) => {
  const t = spec(req.params.name); const { name, id } = req.params;
  const old = found(one(`SELECT * FROM ${name} WHERE id = ?`, id), 'Record');
  const f = clean(name, req.body);
  update(name, id, f, t.fields);
  if (NEWS[name] && f.status && f.status !== old.status) announce(old.project_id, NEWS[name]({ ...old, ...f }));
  if (name === 'opportunities' && !['status', 'notes'].some((k) => k in f)) rescore(Number(id));
  return out(name, one(`SELECT * FROM ${name} WHERE id = ?`, id));
}));
/** What the team chat hears about when a status changes. */
const NEWS = {
  contracts: (r) => `${r.number} with ${r.party || 'no name yet'}: ${r.status}`, purchase_orders: (r) => `Order ${r.number}, ${r.vendor || 'no supplier yet'}: ${r.status}`,
  change_orders: (r) => `${r.number} ${r.description}: ${r.status}`, rfis: (r) => `${r.number} ${r.subject}: ${r.status}`, submittals: (r) => `Submittal ${r.number}: ${r.status}`,
};
job.delete('/records/:name/:id', h((req) => { spec(req.params.name); run('DELETE FROM attachments WHERE kind = ? AND ref_id = ?', req.params.name, req.params.id); run(`DELETE FROM ${req.params.name} WHERE id = ?`, req.params.id); return { ok: true }; }));

export const upload = multer({ storage: multer.diskStorage({ destination: FILES_DIR, filename: (_q, _f, cb) => cb(null, crypto.randomUUID()) }), limits: { fileSize: 200 * 1024 * 1024, files: 1 } });
/** Saves one uploaded file. Browsers send the name as UTF-8 bytes; multer reads them as latin1. */
export const keepFile = (f, pid) => insert('files', { project_id: pid, name: safeName(Buffer.from(f.originalname, 'latin1').toString('utf8')), stored_name: path.basename(f.path), size: f.size });
job.post('/records/:name/:id/file', upload.single('file'), h((req) => {
  const { name, id } = req.params;
  const row = spec(name).files || name === 'contracts' ? one(`SELECT project_id FROM ${name} WHERE id = ?`, id) : null;
  if (!req.file || !row) { if (req.file) fs.rmSync(req.file.path, { force: true }); throw bad(req.file ? 'Record not found' : 'Choose a file'); }
  const fid = keepFile(req.file, row.project_id);
  if (name === 'contracts') run('UPDATE contracts SET file_id = ? WHERE id = ?', fid, id); else insert('attachments', { kind: name, ref_id: Number(id), file_id: fid });
  if (name === 'closeout_docs') run("UPDATE closeout_docs SET status = 'Received' WHERE id = ? AND status IN ('Missing','To check')", id);
  if (name === 'waivers') run("UPDATE waivers SET status = 'Received', received_on = date('now','localtime') WHERE id = ? AND status = 'Missing'", id);
  return { ok: true };
}));
job.delete('/attachments/:id', h((req) => { run('DELETE FROM attachments WHERE id = ?', req.params.id); return { ok: true }; }));
job.post('/documents/:id/file', upload.single('file'), h((req) => {
  if (!req.file) throw bad('Choose a file');
  const d = one('SELECT * FROM documents WHERE id = ?', req.params.id);
  if (!d) { fs.rmSync(req.file.path, { force: true }); throw bad('Document not found'); }
  // Browsers send the name as UTF-8 bytes; multer reads them as latin1.
  const name = safeName(Buffer.from(req.file.originalname, 'latin1').toString('utf8'));
  run('UPDATE documents SET file_id = ? WHERE id = ?', insert('files', { project_id: d.project_id, name, stored_name: path.basename(req.file.path), size: req.file.size }), d.id);
  return { ok: true };
}));

/** Site walk costs become estimate lines. Sending them again replaces the earlier ones. */
job.post('/site_walks/:id/to-estimate', h(async (req) => {
  const w = out('site_walks', found(one('SELECT * FROM site_walks WHERE id = ?', req.params.id), 'Site walk'));
  const adders = w.adders.filter((a) => a.item?.trim() && Number(a.amount) > 0);
  const est = await getEstimate(w.project_id);
  for (const l of est.lines) if (l.price_source === 'site-walk') await nexus(`/estimate/lines/${l.id}`, { method: 'DELETE' });
  for (const a of adders) await nexus(`/projects/${w.project_id}/estimate/lines`, { method: 'POST', json: { division: '01', description: `Site condition: ${a.item.trim()}`, qty: 1, unit: 'LS', equipment_rate: Number(a.amount), price_source: 'site-walk' } });
  return { added: adders.length };
}));

/** Purchase orders from the chosen quotes: one per supplier, with only the items taken from that supplier. */
job.post('/packages/:id/purchase-orders', h(async (req) => {
  const pkg = found(one('SELECT * FROM packages WHERE id = ?', req.params.id), 'Package');
  const project = await getProject(pkg.project_id);
  const cmp = comparePackage(pkg); const choice = req.body.choice || {};
  const made = [];
  cmp.columns.forEach((q, n) => {
    const lines = cmp.rows.filter((r) => Number(choice[r.id]) === q.id && r.prices[n] !== null).map((r) => ({ description: r.description, qty: r.qty, unit: r.unit, unit_price: r.prices[n] }));
    if (!lines.length) return;
    const s = one('SELECT * FROM suppliers WHERE id = ?', q.supplier_id);
    made.push(createRecord('purchase_orders', pkg.project_id, { vendor: q.company, vendor_email: s.email, vendor_contact: [`${s.first_name} ${s.last_name}`.trim(), s.email, s.phone].filter(Boolean).join(' · '), package_id: pkg.id, quote_no: q.quote_no,
      lines, freight: q.freight, tax: 0, lead_days: q.lead_days, deliver_to: project.location || '' }));
  });
  if (!made.length) throw bad('Choose a supplier who priced these items');
  return made;
}));

/** One submittal per material package that has none yet. */
job.post('/projects/:pid/submittals/from-packages', h((req) => {
  const pid = Number(req.params.pid); let added = 0;
  for (const p of all('SELECT * FROM packages WHERE project_id = ? AND id NOT IN (SELECT package_id FROM submittals WHERE project_id = ? AND package_id IS NOT NULL)', pid, pid)) {
    createRecord('submittals', pid, { description: `${p.name}: product data`, spec_section: p.spec_section, package_id: p.id }); added++;
  }
  return { added };
}));

/** Subs awarded on Subs & Leveling, so each can be given a subcontract. */
async function awards(pid) {
  const trades = await nexus(`/projects/${pid}/bid-trades`);
  const levels = await Promise.all(trades.map((t) => nexus(`/projects/${pid}/leveling?trade=${encodeURIComponent(t)}`)));
  return levels.flatMap((l) => l.columns.filter((c) => c.awarded).map((c) => ({ trade: l.trade, company: c.company, value: c.adjusted, submitted: c.base })));
}
job.get('/projects/:pid/awards', h((req) => awards(req.params.pid)));

/** Where the bid and the job stand, step by step. Every state comes from saved records, none is typed in. */
async function summary(pid) {
  const [project, est, qc, conditions, drawings, invitations, sub_awards] = await Promise.all([getProject(pid), getEstimate(pid), nexus(`/projects/${pid}/qc`), nexus(`/projects/${pid}/conditions`),
    nexus(`/projects/${pid}/drawings`), nexus(`/projects/${pid}/invitations`), awards(pid)]);
  const n = (sql, ...p) => one(sql, pid, ...p).n;
  const R = Object.fromEntries(Object.keys(TABLES).filter((t) => !TABLES[t].company).map((t) => [t, listRecords(t, pid)]));
  const pays = all('SELECT number, status FROM pay_apps WHERE project_id = ? ORDER BY number', pid); const closing = [...R.punch.map((x) => x.status === 'Done'), ...R.closeout_docs.filter((x) => x.status !== 'Not required').map((x) => x.status === 'Received')];
  const packages = all('SELECT * FROM packages WHERE project_id = ?', pid).map((p) => ({ ...p, quotes: one('SELECT COUNT(*) n FROM quotes WHERE package_id = ?', p.id).n, asked: one('SELECT COUNT(*) n FROM vendors WHERE package_id = ?', p.id).n }));
  const campaign = one('SELECT * FROM campaigns WHERE project_id = ?', pid);
  const measured = conditions.filter((c) => c.measurements > 0).length;
  const unpriced = est.lines.filter((l) => l.total <= 0).length;
  const quoted = packages.filter((p) => p.quotes > 0).length;
  const live = (a) => a.filter((r) => r.status !== 'Cancelled');
  const contracts = live(R.contracts); const pos = live(R.purchase_orders);
  const ours = contracts.filter((c) => c.kind === 'Our contract'); const subs = contracts.filter((c) => c.kind === 'Subcontract');
  const approved = R.submittals.filter((s) => s.status.startsWith('Approved')).length;
  const placed = pos.filter((p) => p.status !== 'Draft').length;
  const walk = R.site_walks.at(-1);
  const missingSubs = sub_awards.filter((a) => !subs.some((c) => c.party === a.company && c.trade === a.trade));
  const trades = [...new Set(invitations.map((i) => i.trade))];
  const step = (key, label, state, detail, tab) => ({ key, label, state, detail, tab });
  const s = (cond, part) => (cond ? 'done' : part ? 'started' : 'todo');
  return {
    project, total: est.summary.total, direct: est.summary.direct, qc, packages, unread: n("SELECT COUNT(*) n FROM messages m JOIN vendors v ON v.id = m.vendor_id JOIN campaigns c ON c.id = v.campaign_id WHERE c.project_id = ? AND m.direction = 'in' AND m.is_read = 0"),
    tasks: all('SELECT * FROM tasks WHERE project_id = ? AND done = 0 ORDER BY id DESC LIMIT 20', pid), campaign: campaign && { status: campaign.status, rules: rulesOf(campaign) }, missing_subcontracts: missingSubs,
    stages: [
      { name: 'Bid', steps: [
        step('site', 'Site walk', s(['Complete', 'Not needed'].includes(walk?.status), walk), walk ? [walk.status, walk.walk_date, walk.walked_by && `by ${walk.walked_by}`].filter(Boolean).join(' · ') : 'Not planned yet', 'site'),
        step('takeoff', 'Takeoff', s(measured > 0 && measured === conditions.length, drawings.length), drawings.length ? `${drawings.length} drawing file${drawings.length > 1 ? 's' : ''} · ${measured} of ${conditions.length} labels measured` : 'Upload the drawings to start', 'takeoff'),
        step('estimate', 'Estimate', s(est.lines.length && !unpriced, est.lines.length), est.lines.length ? `${est.lines.length} lines${unpriced ? ` · ${unpriced} without a price` : ', all priced'}` : 'Pull quantities from the takeoff', 'estimate'),
        step('quotes', 'Supplier quotes', s(packages.length && quoted === packages.length, packages.length), packages.length ? `${quoted} of ${packages.length} packages have a quote` : 'Group the materials and ask suppliers', 'quotes'),
        step('bids', 'Subs and leveling', s(trades.length && trades.every((t) => sub_awards.some((a) => a.trade === t)), trades.length), trades.length ? `${sub_awards.length} of ${trades.length} trades awarded` : 'No subs invited. Skip this if you self-perform', 'bids'),
        step('qc', 'QC checks', s(!qc.blocked, est.lines.length), qc.blocked ? `${qc.items.filter((i) => i.severity === 'critical').length} critical item(s) to fix` : `Score ${qc.score}`, 'qc'),
        step('proposal', 'Proposal', s(R.submissions.some((x) => x.status !== 'Draft'), R.submissions.length), R.submissions.length ? R.submissions.map((x) => `${x.sent_to || x.number}: ${x.status}`).join(' · ') : 'Not sent yet', 'proposal')] },
      { name: 'Award', steps: [
        step('contract', 'Our contract', s(ours.some((c) => c.status === 'Executed'), ours.length), ours.length ? ours.map((c) => `${c.number}: ${c.status}`).join(' · ') : 'Add it when the job is won', 'contracts'),
        step('subcontracts', 'Subcontracts', s(sub_awards.length && !missingSubs.length && subs.every((c) => c.status === 'Executed'), subs.length), sub_awards.length || subs.length ? `${subs.filter((c) => c.status === 'Executed').length} signed of ${Math.max(subs.length, sub_awards.length)}` : 'No subs awarded', 'contracts')] },
      { name: 'Prepare', steps: [
        step('submittals', 'Submittals', s(R.submittals.length && approved === R.submittals.length, R.submittals.length), R.submittals.length ? `${approved} of ${R.submittals.length} approved` : 'None listed', 'submittals'),
        step('purchasing', 'Purchasing', s(pos.length && placed === pos.length, pos.length), pos.length ? `${placed} of ${pos.length} orders placed` : 'No purchase orders', 'purchasing'),
        step('documents', 'Documents', s(R.documents.length && R.documents.every((d) => d.priced !== 'To check'), R.documents.length), R.documents.length ? `${R.documents.length} logged · ${R.documents.filter((d) => d.priced === 'To check').length} still to check` : 'Log addenda and bulletins', 'documents')] },
      { name: 'Build', steps: [
        step('field', 'Field reports', s(false, R.daily_logs.length), R.daily_logs.length ? `${R.daily_logs.length} daily report${R.daily_logs.length > 1 ? 's' : ''}, last ${R.daily_logs.map((l) => l.log_date).sort().at(-1)}` : 'No daily reports yet', 'field'),
        step('changes', 'Changes and RFIs', s((R.change_orders.length || R.rfis.length) && !R.change_orders.some((c) => ['Draft', 'Pending'].includes(c.status)) && !R.rfis.some((r) => ['Draft', 'Open'].includes(r.status)), R.change_orders.length || R.rfis.length), `${R.change_orders.filter((c) => c.status === 'Pending').length} changes waiting · ${R.rfis.filter((r) => r.status === 'Open').length} open RFIs`, 'changes')] },
      { name: 'Get paid', steps: [step('billing', 'Billing', s(pays.length && pays.every((p) => p.status === 'Paid'), pays.length), pays.length ? `Pay application ${pays.at(-1).number}: ${pays.at(-1).status}` : 'No pay application yet', 'billing')] },
      { name: 'Hand over', steps: [step('closeout', 'Closeout', s(closing.length && closing.every((x) => x), closing.length), closing.length ? `${closing.filter(Boolean).length} of ${closing.length} items done` : 'Punch list and closeout documents', 'closeout')] },
    ], records: R,
  };
}
job.get('/projects/:pid/summary', h(async (req) => { const { records, ...rest } = await summary(req.params.pid); return { ...rest, has_records: Object.values(records).some((r) => r.length) }; }));

/** Sidebar counts for one project, and what needs a person across all of them. */
job.get('/nav', h(async (req) => {
  const pid = Number(req.query.project_id) || 0;
  const projects = await nexus('/projects');
  const name = new Map(projects.map((p) => [p.id, p.name]));
  const d = new Date(); const now = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const n = (sql) => one(sql, pid).n;
  const attention = [];
  const add = (level, project_id, title, to) => { if (project_id === null || name.has(project_id)) attention.push({ level, project_id, project: name.get(project_id) ?? '', title, to: project_id === null ? to : `/projects/${project_id}/${to}` }); };
  const s = (k) => (k === 1 ? '' : 's');
  for (const m of all("SELECT email, last_error FROM mailboxes WHERE status = 'error' OR last_error IS NOT NULL")) add('red', null, `Mailbox ${m.email} is not working`, '/email-setup');
  for (const p of projects.filter((x) => x.status === 'bidding' && x.bid_due)) {
    const left = Math.round((Date.parse(p.bid_due) - Date.parse(now)) / 86_400_000);
    if (left < 0) add('red', p.id, `Bid date passed ${-left} day${s(-left)} ago. Set the result`, 'overview');
    else if (left <= 3) add('red', p.id, left === 0 ? 'Bid is due today' : `Bid is due in ${left} day${s(left)}`, 'overview');
  }
  for (const r of all("SELECT project_id, number FROM purchase_orders WHERE delivery_on != '' AND delivery_on < ? AND status NOT IN ('Draft','Received','Cancelled')", now)) add('red', r.project_id, `Delivery for ${r.number} is late`, 'purchasing');
  for (const r of all("SELECT project_id, number FROM submittals WHERE due != '' AND due < ? AND status NOT LIKE 'Approved%'", now)) add('red', r.project_id, `Submittal ${r.number} is overdue`, 'submittals');
  const unread = all("SELECT c.project_id, COUNT(DISTINCT v.id) n FROM messages m JOIN vendors v ON v.id = m.vendor_id JOIN campaigns c ON c.id = v.campaign_id WHERE m.direction = 'in' AND m.is_read = 0 GROUP BY c.project_id").filter((r) => name.has(r.project_id));
  for (const r of unread) add('amber', r.project_id, `${r.n} unread supplier repl${r.n === 1 ? 'y' : 'ies'}`, 'quotes?step=replies');
  for (const r of all('SELECT project_id, COUNT(*) n, MIN(title) t FROM tasks WHERE done = 0 GROUP BY project_id')) add('amber', r.project_id, r.n === 1 ? r.t : `${r.n} things to do for supplier quotes`, 'quotes?step=results');
  for (const r of all("SELECT project_id, COUNT(*) n FROM documents WHERE priced = 'To check' GROUP BY project_id")) add('amber', r.project_id, `${r.n} document${s(r.n)} not checked against the takeoff`, 'documents');
  for (const r of all("SELECT project_id, number, party, sign_links FROM contracts WHERE sign_state = 'sent'")) { const l = json(r.sign_links, []); if (l.some((x) => !x.us && x.signed) && l.some((x) => x.us && !x.signed)) add('red', r.project_id, `${r.party} signed ${r.number}. Your signature is next`, 'contracts'); }
  for (const r of all("SELECT project_id, title, notice_by, contract_id FROM change_events WHERE status IN ('AI flagged','Approved') AND notice_by != ''")) { const left = Math.round((Date.parse(r.notice_by) - Date.parse(now)) / 86_400_000); if (left <= 7) add('red', r.project_id, left < 0 ? `Notice for "${r.title}" is ${-left} day${s(-left)} late` : `Notice for "${r.title}" is due ${left === 0 ? 'today' : `in ${left} day${s(left)}`}`, `contracts?manage=${r.contract_id}&step=changes`); }
  for (const r of all("SELECT project_id, contract_id, COUNT(*) n FROM change_events WHERE status = 'AI flagged' GROUP BY contract_id")) add('amber', r.project_id, `${r.n} possible change${s(r.n)} to approve or reject`, `contracts?manage=${r.contract_id}&step=changes`);
  for (const r of all("SELECT c.project_id, d.contract_id, COUNT(*) n, MIN(d.task) t FROM duties d JOIN contracts c ON c.id = d.contract_id WHERE d.due != '' AND d.due <= ? AND d.done_on = '' AND c.status != 'Cancelled' GROUP BY d.contract_id", now)) add('amber', r.project_id, r.n === 1 ? r.t : `${r.n} contract tasks are due`, `contracts?manage=${r.contract_id}&step=setup`);
  for (const r of all("SELECT project_id, number, subject FROM rfis WHERE status = 'Open' AND due != '' AND due < ?", now)) add('red', r.project_id, `${r.number} ${r.subject}: the answer is overdue`, 'changes');
  for (const r of all("SELECT p.project_id, p.party, COUNT(*) n FROM portal_messages m JOIN portals p ON p.id = m.portal_id WHERE m.direction = 'in' AND m.is_read = 0 GROUP BY p.id")) add('amber', r.project_id, `${r.party} wrote on their project page`, 'sharing');
  for (const r of all("SELECT project_id, to_addr, subject FROM outbox WHERE reply_at IS NOT NULL AND project_id > 0")) add('amber', r.project_id, `${r.to_addr} answered "${r.subject}"`, 'sharing');
  for (const r of all("SELECT party, gl_expires, wc_expires FROM compliance WHERE (gl_expires != '' AND gl_expires < ?) OR (wc_expires != '' AND wc_expires < ?)", now, now)) add('red', null, `Insurance of ${r.party} has expired`, '/compliance');
  for (const r of all("SELECT job, deadline FROM notices WHERE status = 'Not filed' AND deadline != ''")) { const left = Math.round((Date.parse(r.deadline) - Date.parse(now)) / 86_400_000); if (left <= 14) add('red', null, `Preliminary notice for ${r.job} ${left < 0 ? 'is overdue' : `is due in ${left} day${s(left)}`}`, '/supply?tab=notices'); }
  const crmNew = one("SELECT COUNT(DISTINCT contact_id) n FROM crm_messages WHERE direction = 'in' AND is_read = 0").n; if (crmNew) add('amber', null, `${crmNew} customer${s(crmNew)} wrote to you`, '/crm?tab=messages');
  for (const r of all("SELECT t.title, c.name FROM crm_tasks t LEFT JOIN crm_contacts c ON c.id = t.contact_id WHERE t.done = 0 AND t.due != '' AND t.due <= ? LIMIT 10", now)) add('amber', null, `${r.title}${r.name ? `, ${r.name}` : ''}`, '/crm?tab=tasks');
  const found_ = one("SELECT COUNT(*) n FROM opportunities WHERE status = 'New' AND score >= 60").n; if (found_) add('grey', null, `${found_} good job${s(found_)} to bid, not looked at yet`, '/find-work');
  for (const r of all("SELECT project_id, number, party FROM contracts WHERE status = 'Out for signature'")) add('grey', r.project_id, `${r.number} with ${r.party || 'no name'} is out for signature`, 'contracts');
  return { unread: unread.reduce((t, r) => t + r.n, 0), attention, counts: {
    quotes: n('SELECT COUNT(*) n FROM packages WHERE project_id = ?'), contracts: n("SELECT COUNT(*) n FROM contracts WHERE project_id = ? AND status NOT IN ('Executed','Cancelled')"),
    submittals: n("SELECT COUNT(*) n FROM submittals WHERE project_id = ? AND status NOT LIKE 'Approved%'"), purchasing: n("SELECT COUNT(*) n FROM purchase_orders WHERE project_id = ? AND status NOT IN ('Received','Cancelled')"),
    documents: n("SELECT COUNT(*) n FROM documents WHERE project_id = ? AND priced = 'To check'"), changes: n("SELECT (SELECT COUNT(*) FROM change_orders WHERE project_id = ?1 AND status = 'Pending') + (SELECT COUNT(*) FROM rfis WHERE project_id = ?1 AND status = 'Open') n"),
    closeout: n("SELECT COUNT(*) n FROM punch WHERE project_id = ? AND status = 'Open'"), sharing: n("SELECT COUNT(*) n FROM portal_messages m JOIN portals p ON p.id = m.portal_id WHERE p.project_id = ? AND m.direction = 'in' AND m.is_read = 0"), crm: crmNew, chat: req.query.me ? channelsFor(person(req.query.me)).reduce((t, c) => t + c.mentions, 0) : 0 } };
}));

/** Everything a scheduler needs, and what is still open. Stops here: no dates are invented and no schedule is made. */
async function handoff(pid) {
  const sum = await summary(pid); const { records: R, project } = sum;
  const est = await getEstimate(pid);
  const open = [];
  if (project.status !== 'won') open.push('The project is not marked Won on the dashboard');
  const ours = R.contracts.filter((c) => c.kind === 'Our contract' && c.status !== 'Cancelled');
  if (!ours.some((c) => c.status === 'Executed')) open.push('Our contract is not signed');
  for (const a of sum.missing_subcontracts) open.push(`${a.company} (${a.trade}) was awarded but has no subcontract`);
  for (const c of R.contracts) if (c.kind === 'Subcontract' && !['Executed', 'Cancelled'].includes(c.status)) open.push(`Subcontract ${c.number}, ${c.party}: ${c.status}`);
  for (const x of R.submittals) if (!x.status.startsWith('Approved')) open.push(`Submittal ${x.number}: ${x.status}`);
  for (const p of sum.packages) if (!R.purchase_orders.some((o) => o.package_id === p.id && !['Draft', 'Cancelled'].includes(o.status))) open.push(`${p.name}: nothing ordered`);
  for (const o of R.purchase_orders) if (!['Draft', 'Cancelled', 'Received'].includes(o.status) && !o.delivery_on) open.push(`Order ${o.number}, ${o.vendor}: no delivery date`);
  for (const d of R.documents) if (d.priced === 'To check') open.push(`${d.kind} ${d.number}: changes not checked`);
  const rows = [];
  for (const l of est.lines.filter((x) => x.qty > 0 && x.price_source !== 'quote-freight')) rows.push({ type: l.sub_amount > 0 ? 'Subcontract work' : 'Work quantity', name: l.description, division: l.division, qty: l.qty, unit: l.unit, labor_cost: l.labor, lead_days: null, date: '', status: '' });
  for (const x of R.submittals) rows.push({ type: 'Submittal', name: `${x.number} ${x.description}`, division: x.spec_section.slice(0, 2), qty: null, unit: '', labor_cost: null, lead_days: null, date: x.due, status: x.status });
  for (const o of R.purchase_orders.filter((p) => p.status !== 'Cancelled')) rows.push({ type: 'Delivery', name: `${o.number} ${o.vendor}`, division: '', qty: null, unit: '', labor_cost: null, lead_days: o.lead_days, date: o.delivery_on, status: o.status });
  return { project: project.name, open, rows };
}
job.get('/projects/:pid/handoff', h((req) => handoff(req.params.pid)));
job.get('/projects/:pid/handoff.csv', h(async (req, res) => {
  const d = await handoff(req.params.pid);
  res.type('text/csv').attachment(`${safeName(d.project)} - schedule inputs.csv`).send(toCsv([['Type', 'Name', 'Division', 'Quantity', 'Unit', 'Labor cost', 'Lead time (days)', 'Date', 'Status'], ...d.rows.map((r) => [r.type, r.name, r.division, r.qty, r.unit, r.labor_cost, r.lead_days, r.date, r.status])]));
}));
job.get('/print-header', h(() => getSetting('company', {})));
