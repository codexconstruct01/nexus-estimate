// Suppliers, mailboxes, material packages, the quote request campaign, replies and quotes.
// Campaign, inbox and mailbox routes follow Loam's (server/outreach/routes), reduced to one company on one computer.
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { one, all, run, insert, update, tx, json, nowIso, found, bad, HttpError, getSetting, setSetting, FILES_DIR } from '../db.js';
import { sendMail, isTest, newMessageId } from '../lib/mailer.js';
import { CATEGORIES } from '../lib/classify.js';
import { render, textToHtml, missingVars } from '../lib/template.js';
import { ensureCampaign, rulesOf, DEFAULT_RULES, stepsOf, itemsOf, newVariant, varsFor, signatureFor, FOOTER, listCsv, safeName, VARIABLES } from '../lib/rfq.js';
import { recordReply, applyCategory, blockEmail, stopVendor, checkTradeRule } from '../engine/inbound.js';
import { sentLastDay, tick, inSendWindow, pastBidDate, moveOn } from '../engine/scheduler.js';
import { cleanFlow, flowFromSteps, flowOf, nextOf } from '../engine/flow.js';
import { publicUrl } from '../lib/links.js';
import { announce } from '../lib/chat.js';
import { link } from '../lib/growthlink.js';
import { nexus, getProject, getEstimate } from '../lib/nexus.js';

export const rfq = Router();
const h = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).then((out) => { if (out !== undefined && !res.headersSent) res.json(out); }).catch(next);
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;
const round = (n) => Math.round(n * 100) / 100;

// ---------- Company ----------
rfq.get('/company', h(() => getSetting('company', { name: '', sender: '', title: '', phone: '', address: '' })));
rfq.put('/company', h((req) => {
  const b = req.body;
  setSetting('company', Object.fromEntries(['name', 'sender', 'title', 'phone', 'address'].map((k) => [k, String(b[k] ?? '').trim().slice(0, 300)])));
  return getSetting('company');
}));

// ---------- Suppliers ----------
const SUPPLIER = ['company', 'trade', 'first_name', 'last_name', 'title', 'email', 'phone', 'location', 'website', 'notes'];
const cleanSupplier = (b) => Object.fromEntries(SUPPLIER.filter((k) => k in b).map((k) => [k, String(b[k] ?? '').trim()]));
rfq.get('/suppliers', h(() => all(`SELECT s.*, (SELECT COUNT(*) FROM quotes q WHERE q.supplier_id = s.id) quotes,
  (SELECT COUNT(*) FROM vendors v WHERE v.supplier_id = s.id AND v.current_step > 0) asked FROM suppliers s ORDER BY s.trade, s.company`)));
rfq.post('/suppliers', h((req) => {
  const s = cleanSupplier(req.body);
  if (!s.company) throw bad('Enter the company name');
  if (!EMAIL.test(s.email || '')) throw bad('Enter a valid email address');
  if (one('SELECT 1 x FROM suppliers WHERE email = ?', s.email)) throw bad(`${s.email} is already in your supplier list`);
  const blocked = one('SELECT 1 x FROM blocklist WHERE email = ?', s.email);
  return one('SELECT * FROM suppliers WHERE id = ?', insert('suppliers', { ...s, status: blocked ? 'do not contact' : 'active' }));
}));
rfq.patch('/suppliers/:id', h((req) => {
  const s = found(one('SELECT * FROM suppliers WHERE id = ?', req.params.id), 'Supplier');
  const f = cleanSupplier(req.body);
  if ('email' in f && f.email.toLowerCase() !== s.email.toLowerCase()) {
    if (!EMAIL.test(f.email)) throw bad('Enter a valid email address');
    if (one('SELECT 1 x FROM suppliers WHERE email = ? AND id != ?', f.email, s.id)) throw bad(`${f.email} is already in your supplier list`);
    // A corrected address starts clean, unless that address asked not to be contacted.
    f.status = one('SELECT 1 x FROM blocklist WHERE email = ?', f.email) ? 'do not contact' : 'active';
  }
  update('suppliers', s.id, f, [...SUPPLIER, 'status']);
  return one('SELECT * FROM suppliers WHERE id = ?', s.id);
}));
rfq.post('/suppliers/:id/block', h((req) => { blockEmail(found(one('SELECT * FROM suppliers WHERE id = ?', req.params.id), 'Supplier').email, 'Set by you'); return { ok: true }; }));
rfq.post('/suppliers/:id/unblock', h((req) => {
  const s = found(one('SELECT * FROM suppliers WHERE id = ?', req.params.id), 'Supplier');
  run('DELETE FROM blocklist WHERE email = ?', s.email); link.allow(s.email); run("UPDATE suppliers SET status = 'active' WHERE id = ?", s.id); return { ok: true };
}));
rfq.delete('/suppliers/:id', h((req) => {
  const n = one('SELECT COUNT(*) n FROM quotes WHERE supplier_id = ?', req.params.id).n + one('SELECT COUNT(*) n FROM vendors WHERE supplier_id = ? AND current_step > 0', req.params.id).n;
  if (n) throw bad('This supplier has emails or quotes on a project, so it is kept as a record. Mark it "do not contact" instead.');
  run('DELETE FROM suppliers WHERE id = ?', req.params.id); return { ok: true };
}));
/** CSV rows already mapped to our fields. Says what happened to every row that was not added. */
rfq.post('/suppliers/import', h((req) => {
  const out = { added: 0, merged: 0, problems: [] };
  tx(() => {
    (req.body.rows || []).forEach((row, i) => {
      const s = cleanSupplier(row);
      const label = s.company || s.email || `row ${i + 1}`;
      if (!EMAIL.test(s.email || '')) { out.problems.push(`${label}: ${s.email ? 'the email address is not valid' : 'no email address'}`); return; }
      if (!s.company) { out.problems.push(`${label}: no company name`); return; }
      const old = one('SELECT * FROM suppliers WHERE email = ?', s.email);
      if (old) {
        // A supplier already in the list only gets its gaps filled.
        update('suppliers', old.id, Object.fromEntries(Object.entries(s).filter(([k, v]) => v && !old[k])), SUPPLIER);
        out.merged++;
      } else { insert('suppliers', { ...s, status: one('SELECT 1 x FROM blocklist WHERE email = ?', s.email) ? 'do not contact' : 'active' }); out.added++; }
    });
  });
  return out;
}));

// ---------- Mailboxes ----------
/** Connected and changed on Growth's Mailboxes page; desk/growth.js keeps this list the same. */
const publicBox = ({ smtp_pass, imap_pass, ...m }) => ({ ...m, has_password: Boolean(smtp_pass), has_imap_password: Boolean(imap_pass), sent_today: sentLastDay(m.id) });
rfq.get('/mailboxes', h(() => all('SELECT * FROM mailboxes ORDER BY id').map(publicBox)));

// ---------- Packages and their material lists ----------
const getPackage = (id) => found(one('SELECT * FROM packages WHERE id = ?', id), 'Package');
rfq.get('/projects/:pid/packages', h((req) => all('SELECT * FROM packages WHERE project_id = ? ORDER BY sort, id', req.params.pid).map((p) => ({ ...p, items: itemsOf(p.id) }))));
rfq.post('/projects/:pid/packages', h((req) => {
  const b = req.body;
  if (!String(b.name || '').trim()) throw bad('Name the package, for example "Lighting fixtures"');
  return one('SELECT * FROM packages WHERE id = ?', insert('packages', { project_id: Number(req.params.pid), name: String(b.name).trim(), spec_section: b.spec_section || '', quote_due: b.quote_due || '' }));
}));
rfq.patch('/packages/:id', h((req) => { const p = getPackage(req.params.id); update('packages', p.id, req.body, ['name', 'spec_section', 'quote_due']); return getPackage(p.id); }));
rfq.delete('/packages/:id', h((req) => {
  if (one('SELECT 1 x FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.package_id = ? AND m.test = 0', req.params.id)) throw bad('Suppliers have already been emailed about this package, so it is kept with its replies.');
  run('DELETE FROM packages WHERE id = ?', req.params.id); return { ok: true };
}));
rfq.post('/packages/:id/items', h((req) => {
  const p = getPackage(req.params.id); let added = 0;
  tx(() => {
    for (const i of req.body.items || []) {
      if (!String(i.description || '').trim()) continue;
      // An estimate line belongs to one package only, or two suppliers' prices would fight over the same rate.
      if (i.estimate_line_id && one('SELECT 1 x FROM items i JOIN packages p ON p.id = i.package_id WHERE p.project_id = ? AND i.estimate_line_id = ?', p.project_id, i.estimate_line_id)) continue;
      insert('items', { package_id: p.id, description: String(i.description).trim(), qty: Number(i.qty) || 0, unit: i.unit || 'EA', estimate_line_id: i.estimate_line_id || null }); added++;
    }
  });
  return { added, items: itemsOf(p.id) };
}));
rfq.patch('/items/:id', h((req) => { update('items', req.params.id, req.body, ['description', 'qty', 'unit']); return one('SELECT * FROM items WHERE id = ?', req.params.id); }));
rfq.delete('/items/:id', h((req) => { run('DELETE FROM items WHERE id = ?', req.params.id); return { ok: true }; }));
rfq.get('/packages/:id/list.csv', h((req, res) => { const p = getPackage(req.params.id); res.type('text/csv').attachment(`${safeName(p.name)} - material list.csv`).send(listCsv(p)); }));
/** Compares the lists with the estimate, and on POST brings the quantities up to date. */
async function changedItems(pid) {
  const lines = new Map((await getEstimate(pid)).lines.map((l) => [l.id, l]));
  return all('SELECT i.*, p.name package FROM items i JOIN packages p ON p.id = i.package_id WHERE p.project_id = ? AND i.estimate_line_id IS NOT NULL', pid)
    .map((i) => ({ ...i, line: lines.get(i.estimate_line_id) })).filter((i) => !i.line || Math.abs(i.line.qty - i.qty) > 0.005 || i.line.unit !== i.unit)
    .map(({ line, ...i }) => ({ id: i.id, package: i.package, description: i.description, qty: i.qty, unit: i.unit, new_qty: line?.qty ?? null, new_unit: line?.unit ?? null }));
}
rfq.get('/projects/:pid/changed-items', h((req) => changedItems(req.params.pid)));
rfq.post('/projects/:pid/changed-items', h(async (req) => {
  const list = await changedItems(req.params.pid);
  tx(() => { for (const i of list) if (i.new_qty !== null) run('UPDATE items SET qty = ?, unit = ? WHERE id = ?', i.new_qty, i.new_unit, i.id); else run('UPDATE items SET estimate_line_id = NULL WHERE id = ?', i.id); });
  return { updated: list.length };
}));

// ---------- Campaign ----------
const VENDOR_SQL = `SELECT v.*, s.company, s.first_name, s.last_name, s.title, s.email, s.phone, s.location, s.status supplier_status, p.name package, p.spec_section,
  (SELECT category FROM messages m WHERE m.vendor_id = v.id AND m.direction = 'in' ORDER BY m.sent_at DESC, m.id DESC LIMIT 1) category,
  (SELECT COUNT(*) FROM messages m WHERE m.vendor_id = v.id AND m.direction = 'in' AND m.is_read = 0) unread,
  (SELECT MAX(sent_at) FROM messages m WHERE m.vendor_id = v.id) last_activity,
  EXISTS (SELECT 1 FROM quotes q WHERE q.package_id = v.package_id AND q.supplier_id = v.supplier_id) has_quote
  FROM vendors v JOIN suppliers s ON s.id = v.supplier_id JOIN packages p ON p.id = v.package_id`;
const getVendor = (id) => found(one(`${VENDOR_SQL} WHERE v.id = ?`, id), 'Supplier request');
const testRun = (cid) => one('SELECT COUNT(*) n FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.campaign_id = ? AND m.test = 1', cid).n;

rfq.get('/projects/:pid/campaign', h(async (req) => {
  const project = await getProject(req.params.pid);
  const c = ensureCampaign(project.id);
  const steps = stepsOf(c.id);
  const perVariant = all(`SELECT step, variant_id, COUNT(*) sent, SUM(EXISTS (SELECT 1 FROM messages r WHERE r.direction = 'in' AND r.vendor_id = m.vendor_id AND r.sent_at >= m.sent_at
    AND NOT EXISTS (SELECT 1 FROM messages n WHERE n.vendor_id = m.vendor_id AND n.direction = 'out' AND n.step > m.step AND n.sent_at <= r.sent_at))) replied
    FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.campaign_id = ? AND m.direction = 'out' AND m.step IS NOT NULL GROUP BY step, variant_id`, c.id);
  const tracked = all(`SELECT m.step, COUNT(*) sent, SUM(m.opened_at IS NOT NULL OR m.clicked_at IS NOT NULL) opened, SUM(m.clicked_at IS NOT NULL) clicked FROM messages m JOIN vendors v ON v.id = m.vendor_id
    WHERE v.campaign_id = ? AND m.track IS NOT NULL GROUP BY m.step`, c.id);
  return { ...c, flow: json(c.flow, null) ?? flowFromSteps(steps), public_url: publicUrl(), tracked, send_days: json(c.send_days, []), rules: rulesOf(c), steps, vendors: all(`${VENDOR_SQL} WHERE v.campaign_id = ? ORDER BY p.sort, p.id, s.company`, c.id),
    mailbox_ids: all('SELECT mailbox_id id FROM campaign_mailboxes WHERE campaign_id = ?', c.id).map((r) => r.id), test_messages: testRun(c.id),
    in_window: inSendWindow(c), past_bid_date: pastBidDate(c, project, Date.now()), variables: VARIABLES, results: perVariant,
    tasks: all('SELECT * FROM tasks WHERE project_id = ? AND done = 0 ORDER BY id DESC', project.id) };
}));
rfq.patch('/projects/:pid/campaign', h((req) => {
  const c = ensureCampaign(Number(req.params.pid));
  const f = { ...req.body };
  if (f.track && !publicUrl()) throw bad('Tracking needs a public web address. Set it on the Connections page');
  if (f.timezone) { try { new Intl.DateTimeFormat('en-US', { timeZone: f.timezone }); } catch { throw bad('Unknown time zone'); } }
  if (f.send_days) f.send_days = JSON.stringify([...new Set(f.send_days)].filter((d) => d >= 0 && d <= 6));
  if (f.plans_url && !/^https?:\/\/\S+$/.test(f.plans_url)) throw bad('The plans link must start with http:// or https://');
  for (const k of ['send_start', 'send_end']) if (k in f && !/^([01]\d|2[0-3]):[0-5]\d$/.test(f[k])) throw bad('Enter the time as HH:MM');
  if ('max_new_per_day' in f) f.max_new_per_day = Math.max(1, Math.round(Number(f.max_new_per_day)) || 50);
  if (f.rules) f.rules = JSON.stringify({ ...rulesOf(c), ...Object.fromEntries(Object.entries(f.rules).filter(([k]) => k in DEFAULT_RULES)) });
  update('campaigns', c.id, f, ['timezone', 'send_days', 'send_start', 'send_end', 'max_new_per_day', 'plans_url', 'attach_list', 'rules', 'track']);
  if (f.rules) { const now = one('SELECT * FROM campaigns WHERE id = ?', c.id); for (const p of all('SELECT id FROM packages WHERE project_id = ?', c.project_id)) checkTradeRule(now, p.id); }
  return { ok: true };
}));
rfq.put('/projects/:pid/campaign/steps', h((req) => {
  const c = ensureCampaign(Number(req.params.pid));
  const steps = req.body.steps || [];
  if (!steps.length) throw bad('Keep at least one email');
  if (steps.length > 6) throw bad('Six emails is the most a supplier should get');
  const sent = one('SELECT COALESCE(MAX(current_step), 0) n FROM vendors WHERE campaign_id = ?', c.id).n;
  // The canvas points at emails by their place in this list.
  if (c.flow_on) cleanFlow(json(c.flow, null), steps.length);
  if (steps.length < sent) throw bad(`Email ${sent} has already gone out, so it cannot be removed`);
  tx(() => {
    run('DELETE FROM campaign_steps WHERE campaign_id = ?', c.id);
    steps.forEach((s, i) => {
      const variants = (s.variants || []).map((v) => ({ ...newVariant(), id: v.id || newVariant().id, subject: String(v.subject ?? ''), body: String(v.body ?? '') }));
      if (!variants.length || variants.some((v) => !v.body.trim())) throw bad(`Email ${i + 1} has no text`);
      if (i === 0 && variants.some((v) => !v.subject.trim())) throw bad('The first email needs a subject');
      insert('campaign_steps', { campaign_id: c.id, position: i, delay_days: i ? Math.max(1, Math.round(Number(s.delay_days)) || 1) : 0, variants: JSON.stringify(variants) });
    });
    // Suppliers who finished the old, shorter sequence are not written to again because an email was added later.
  });
  return stepsOf(c.id);
}));
/** Saves the drawing and whether it runs the campaign. Suppliers already under way keep their place. */
rfq.put('/projects/:pid/campaign/flow', h((req) => {
  const c = ensureCampaign(Number(req.params.pid)); const steps = stepsOf(c.id); const on = !!req.body.on;
  const flow = req.body.flow ? cleanFlow(req.body.flow, steps.length) : null;
  if (on && !flow) throw bad('Draw the workflow first');
  const moving = all("SELECT id, node, current_step FROM vendors WHERE campaign_id = ? AND status IN ('queued','in_progress','sending') AND (node IS NOT NULL OR current_step > 0)", c.id);
  if (c.flow_on && !on && moving.length) throw bad(`${moving.length} supplier${moving.length > 1 ? 's are' : ' is'} in the middle of the workflow. Let them finish or stop them first`);
  const place = [];
  if (on) for (const v of moving) {
    if (v.node === '' || (v.node && flow.nodes.some((n) => n.id === v.node))) continue;
    if (v.node) throw bad('Suppliers are waiting at a step you removed. Put it back, or stop those suppliers first');
    const last = flow.nodes.find((n) => n.type === 'email' && n.d.step === v.current_step - 1);
    if (!last) throw bad(`Email ${v.current_step} has already gone out to some suppliers, so it has to be on the canvas`);
    place.push([nextOf(flow, last.id) ?? '', v.id]);
  }
  tx(() => { run('UPDATE campaigns SET flow = ?, flow_on = ? WHERE id = ?', flow && JSON.stringify(flow), on, c.id); for (const p of place) run('UPDATE vendors SET node = ? WHERE id = ?', ...p); });
  return { ok: true };
}));
rfq.put('/projects/:pid/campaign/mailboxes', h((req) => {
  const c = ensureCampaign(Number(req.params.pid));
  const boxes = (req.body.mailbox_ids || []).map((id) => found(one('SELECT * FROM mailboxes WHERE id = ?', id), 'Mailbox'));
  if (boxes.some(isTest) && boxes.some((b) => !isTest(b))) throw bad('Use either test mailboxes or real ones, not both');
  if (c.status === 'active' && !boxes.length) throw bad('Pause the campaign before removing its last mailbox');
  if (c.status === 'active' && testRun(c.id) && boxes.some((b) => !isTest(b))) throw bad('Pause and clear the test run before switching to a real mailbox');
  tx(() => { run('DELETE FROM campaign_mailboxes WHERE campaign_id = ?', c.id); for (const b of boxes) run('INSERT INTO campaign_mailboxes VALUES (?, ?)', c.id, b.id); });
  return { ok: true };
}));
rfq.post('/projects/:pid/campaign/vendors', h((req) => {
  const c = ensureCampaign(Number(req.params.pid));
  const p = getPackage(req.body.package_id);
  if (p.project_id !== c.project_id) throw bad('That package belongs to another project');
  let added = 0; const skipped = [];
  tx(() => {
    for (const id of req.body.supplier_ids || []) {
      const s = one('SELECT * FROM suppliers WHERE id = ?', id);
      if (!s) continue;
      if (s.status !== 'active' || one('SELECT 1 x FROM blocklist WHERE email = ?', s.email)) { skipped.push(`${s.company} (${s.status})`); continue; }
      added += Number(run('INSERT OR IGNORE INTO vendors (campaign_id, supplier_id, package_id) VALUES (?, ?, ?)', c.id, id, p.id).changes);
    }
  });
  return { added, skipped };
}));
rfq.delete('/vendors/:id', h((req) => {
  if (one('SELECT 1 x FROM messages WHERE vendor_id = ? AND test = 0', req.params.id)) throw bad('This supplier has been emailed, so the thread is kept. Use Stop instead.');
  run('DELETE FROM vendors WHERE id = ?', req.params.id); return { ok: true };
}));
rfq.post('/vendors/:id/stop', h((req) => { stopVendor(req.params.id, 'stopped', 'Stopped by you'); return getVendor(req.params.id); }));
/** True while emails are left for this supplier, on the list or on the canvas. */
const hasMore = (v) => (flowOf(one('SELECT * FROM campaigns WHERE id = ?', v.campaign_id)) ? v.node !== '' : v.current_step < stepsOf(v.campaign_id).length);
rfq.post('/vendors/:id/resume', h((req) => {
  const v = getVendor(req.params.id);
  if (v.supplier_status !== 'active') throw bad(`This supplier is marked "${v.supplier_status}"`);
  const more = hasMore(v);
  run('UPDATE vendors SET status = ?, reason = \'\', attempts = 0, next_send_at = ? WHERE id = ?', more ? (v.current_step ? 'in_progress' : 'queued') : 'completed', more && v.current_step ? nowIso() : null, v.id);
  return getVendor(v.id);
}));

/** What stands between this campaign and its first email. `problems` block the launch, `notes` do not. */
async function preflight(pid) {
  const project = await getProject(pid);
  const c = ensureCampaign(project.id);
  const problems = []; const notes = [];
  const boxes = all('SELECT m.* FROM mailboxes m JOIN campaign_mailboxes cm ON cm.mailbox_id = m.id WHERE cm.campaign_id = ?', c.id);
  const vendors = all("SELECT v.*, s.company FROM vendors v JOIN suppliers s ON s.id = v.supplier_id WHERE v.campaign_id = ? AND v.status IN ('queued','in_progress')", c.id);
  const real = boxes.filter((b) => !isTest(b));
  if (!boxes.length) problems.push('Choose a mailbox to send from');
  else if (!boxes.some((b) => b.status === 'active')) problems.push('The chosen mailbox is paused or has an error');
  if (!vendors.length) problems.push('Add at least one supplier who has not been asked yet');
  if (real.length && testRun(c.id)) problems.push('Clear the test run first, so every supplier gets the real emails from the start');
  if (pastBidDate(c, project, Date.now())) problems.push('The bid date has passed. Change it in project Settings, or turn off that stop rule');
  for (const pkg of all(`SELECT * FROM packages WHERE id IN (SELECT package_id FROM vendors WHERE campaign_id = ? AND status IN ('queued','in_progress'))`, c.id)) {
    if (!itemsOf(pkg.id).length) problems.push(`"${pkg.name}" has no materials on its list`);
    if (pkg.quote_due && project.bid_due && pkg.quote_due > project.bid_due) notes.push(`Quotes for "${pkg.name}" are due after the bid date`);
  }
  const missing = new Map();
  for (const v of vendors) {
    const vars = varsFor({ supplier: one('SELECT * FROM suppliers WHERE id = ?', v.supplier_id), pkg: getPackage(v.package_id), project, campaign: c, mailbox: boxes[0] });
    for (const s of stepsOf(c.id)) for (const t of s.variants) for (const name of missingVars(`${t.subject}\n${t.body}`, vars)) missing.set(name, (missing.get(name) ?? new Set()).add(v.company));
  }
  const FIX = { bid_date: 'set the bid due date in project Settings', quote_due: 'set the quote due date on the package', our_company: 'fill in your company on the Email setup page',
    sender_name: 'fill in your name on the Email setup page', material_list: 'add materials to the package' };
  for (const [name, who] of missing) problems.push(VARIABLES.includes(name) ? `{{${name}}} is empty for ${who.size} supplier${who.size > 1 ? 's' : ''}: ${FIX[name] || 'fill it in, or give it a fallback like {{first_name|there}}'}` : `The emails use {{${name}}}, which does not exist`);
  if (real.some((b) => !b.imap_host)) notes.push('A mailbox has no incoming mail server, so its replies will not stop the follow-ups');
  if (!inSendWindow(c)) notes.push('Outside the sending hours now: the first email waits for the next window');
  return { problems: [...new Set(problems)], notes, test: boxes.length > 0 && !real.length, count: vendors.length, from: boxes.map((b) => b.email) };
}
rfq.get('/projects/:pid/campaign/preflight', h((req) => preflight(req.params.pid)));
rfq.post('/projects/:pid/campaign/status', h(async (req) => {
  const c = ensureCampaign(Number(req.params.pid));
  const { status } = req.body;
  if (!['active', 'paused'].includes(status)) throw bad('Unknown status');
  if (status === 'active') {
    const check = await preflight(c.project_id);
    if (check.problems.length) throw bad(check.problems.join('. '));
    // The page shows who gets an email and asks; this makes sure it asked about the list as it is now.
    if (!check.test && req.body.confirm_count !== check.count) throw new HttpError(409, `The list changed: ${check.count} suppliers would be emailed. Check it and launch again.`);
  }
  run("UPDATE campaigns SET status = ?, started_at = COALESCE(started_at, CASE WHEN ? = 'active' THEN ? END) WHERE id = ?", status, status, nowIso(), c.id);
  if (status === 'active') void tick();
  return { ok: true };
}));
/** Test mailboxes only: sends every step now, so the whole sequence can be read without waiting days. */
rfq.post('/projects/:pid/campaign/rehearse', h(async (req) => {
  const c = ensureCampaign(Number(req.params.pid));
  const check = await preflight(c.project_id);
  if (!check.test) throw bad('A rehearsal needs a test mailbox');
  if (check.problems.length) throw bad(check.problems.join('. '));
  const project = await getProject(c.project_id);
  let sent = 0;
  for (const v of all("SELECT * FROM vendors WHERE campaign_id = ? AND status IN ('queued','in_progress')", c.id)) if (await moveOn(c, v, project, Date.now(), { skipWaits: true }) === 'sent') sent++;
  return { sent };
}));
rfq.post('/projects/:pid/campaign/clear-test', h((req) => {
  const c = ensureCampaign(Number(req.params.pid));
  if (c.status === 'active') throw bad('Pause the campaign first');
  tx(() => {
    const ids = all('SELECT DISTINCT m.vendor_id id FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.campaign_id = ? AND m.test = 1', c.id).map((r) => r.id);
    for (const id of ids) {
      run('DELETE FROM messages WHERE vendor_id = ? AND test = 1', id); run('DELETE FROM tasks WHERE vendor_id = ?', id);
      run("UPDATE vendors SET status = 'queued', reason = '', current_step = 0, attempts = 0, next_send_at = NULL, mailbox_id = NULL, thread_message_id = NULL, thread_subject = NULL, node = NULL WHERE id = ?", id);
    }
    run("UPDATE campaigns SET status = 'draft', started_at = NULL WHERE id = ?", c.id);
  });
  return { ok: true };
}));
rfq.post('/projects/:pid/campaign/preview', h(async (req) => {
  const project = await getProject(req.params.pid);
  const c = ensureCampaign(project.id);
  const v = getVendor(req.body.vendor_id);
  if (v.campaign_id !== c.id) throw bad('That supplier belongs to another project');
  const mailbox = one('SELECT m.* FROM mailboxes m JOIN campaign_mailboxes cm ON cm.mailbox_id = m.id WHERE cm.campaign_id = ? LIMIT 1', c.id);
  const vars = varsFor({ supplier: one('SELECT * FROM suppliers WHERE id = ?', v.supplier_id), pkg: getPackage(v.package_id), project, campaign: c, mailbox });
  return (req.body.steps || []).map((s) => {
    const t = s.variants[0];
    return { subject: render(t.subject, vars), body: `${render(t.body, vars).replace(/\n{3,}/g, '\n\n').trim()}\n\n${signatureFor(mailbox)}\n\n${FOOTER}`, missing: missingVars(`${t.subject}\n${t.body}`, vars) };
  });
}));

// ---------- Replies ----------
rfq.get('/inbox', h(async (req) => {
  const names = new Map((await nexus('/projects')).map((p) => [p.id, p.name]));
  const pid = Number(req.query.project_id) || 0;
  return { categories: CATEGORIES, threads: all(`${VENDOR_SQL.replace('SELECT v.*,', `SELECT v.*, c.project_id, (SELECT substr(body, 1, 220) FROM messages m WHERE m.vendor_id = v.id AND m.direction = 'in' ORDER BY m.sent_at DESC, m.id DESC LIMIT 1) snippet,
    (SELECT MAX(sent_at) FROM messages m WHERE m.vendor_id = v.id AND m.direction = 'in') replied_at, EXISTS (SELECT 1 FROM messages m WHERE m.vendor_id = v.id AND m.test = 1) test,`)}
    JOIN campaigns c ON c.id = v.campaign_id WHERE (? = 0 OR c.project_id = ?) AND EXISTS (SELECT 1 FROM messages m WHERE m.vendor_id = v.id AND m.direction = 'in') ORDER BY replied_at DESC LIMIT 500`, pid, pid)
    .filter((t) => names.has(t.project_id)).map((t) => ({ ...t, project: names.get(t.project_id) })) };
}));
rfq.get('/vendors/:id/thread', h((req) => {
  const vendor = getVendor(req.params.id);
  const files = all('SELECT f.id, f.name, f.size, f.message_id FROM files f JOIN messages m ON m.id = f.message_id WHERE m.vendor_id = ?', vendor.id);
  return { vendor, project_id: one('SELECT project_id p FROM campaigns WHERE id = ?', vendor.campaign_id).p, messages: all('SELECT * FROM messages WHERE vendor_id = ? ORDER BY sent_at, id', vendor.id).map((m) => ({ ...m, files: files.filter((f) => f.message_id === m.id) })) };
}));
rfq.post('/vendors/:id/read', h((req) => { run("UPDATE messages SET is_read = 1 WHERE vendor_id = ? AND direction = 'in'", req.params.id); return { ok: true }; }));
rfq.post('/vendors/:id/reply', h(async (req) => {
  const v = getVendor(req.params.id);
  const body = String(req.body.body || '').trim();
  if (!body) throw bad('Write a reply first');
  const last = found(one("SELECT * FROM messages WHERE vendor_id = ? AND kind = 'email' ORDER BY sent_at DESC, id DESC LIMIT 1", v.id), 'Email thread');
  const mb = found(one('SELECT * FROM mailboxes WHERE id = ?', last.mailbox_id ?? v.mailbox_id), 'The mailbox of this thread');
  if (v.supplier_status === 'do not contact') throw new HttpError(409, `Nothing was sent: ${v.email} asked not to be contacted.`);
  const pkg = getPackage(v.package_id);
  const sig = signatureFor(mb);
  const text = sig ? `${body}\n\n${sig}` : body;
  const subject = `Re: ${String(v.thread_subject || last.subject).replace(/^Re:\s*/i, '')}`;
  const refs = all("SELECT message_id m FROM messages WHERE vendor_id = ? AND message_id IS NOT NULL ORDER BY sent_at", v.id).map((r) => r.m);
  const { messageId } = await sendMail(mb, { to: v.email, subject, text, html: textToHtml(text), inReplyTo: last.message_id || undefined, references: refs.join(' ') || undefined,
    attachments: req.body.attach_list ? [{ filename: `${safeName(pkg.name)} - material list.csv`, content: listCsv(pkg), contentType: 'text/csv' }] : undefined });
  insert('messages', { vendor_id: v.id, mailbox_id: mb.id, direction: 'out', message_id: messageId, in_reply_to: last.message_id, subject, body: text, from_addr: mb.email, to_addr: v.email, sent_at: nowIso(), is_read: 1, test: isTest(mb) });
  run('UPDATE tasks SET done = 1 WHERE vendor_id = ? AND kind = \'question\'', v.id);
  return { ok: true, test: isTest(mb) };
}));
/** An answer that came by phone or to another address, or a practice reply on a test run. */
rfq.post('/vendors/:id/log', h((req) => {
  const v = getVendor(req.params.id);
  const { text = '', category, practice } = req.body;
  if (!String(text).trim()) throw bad('Write down what they said');
  if (category && !CATEGORIES.includes(category)) throw bad('Unknown category');
  const lastOut = one("SELECT * FROM messages WHERE vendor_id = ? AND direction = 'out' ORDER BY sent_at DESC, id DESC LIMIT 1", v.id);
  if (practice && !lastOut?.test) throw bad('Practice replies only work on a test run');
  recordReply(v.id, { from: v.email, subject: lastOut ? `Re: ${lastOut.subject.replace(/^Re:\s*/i, '')}` : '', text: String(text), category, mailboxId: practice ? lastOut.mailbox_id : null,
    messageId: practice ? newMessageId(v.email) : null, inReplyTo: practice ? lastOut.message_id : null, kind: practice ? 'email' : 'note', test: practice ? 1 : 0 });
  return getVendor(v.id);
}));
rfq.patch('/messages/:id', h((req) => {
  const m = found(one("SELECT * FROM messages WHERE id = ? AND direction = 'in'", req.params.id), 'Reply');
  if (!CATEGORIES.includes(req.body.category)) throw bad('Unknown category');
  run('UPDATE messages SET category = ? WHERE id = ?', req.body.category, m.id);
  const v = getVendor(m.vendor_id);
  // A corrected category also corrects what the first guess did to the follow-ups.
  if (['declined', 'replied'].includes(v.status)) {
    const more = hasMore(v);
    run('UPDATE vendors SET status = ?, reason = \'\', next_send_at = ? WHERE id = ?', more ? 'in_progress' : 'completed', more ? nowIso() : null, v.id);
    if (!more && req.body.category !== 'out_of_office') run('UPDATE vendors SET status = ?, reason = ? WHERE id = ?', req.body.category === 'no_bid' ? 'declined' : 'replied', req.body.category === 'no_bid' ? 'No bid' : 'Replied', v.id);
  }
  applyCategory(m.vendor_id, req.body.category);
  return { ok: true };
}));
rfq.patch('/tasks/:id', h((req) => { run('UPDATE tasks SET done = ? WHERE id = ?', req.body.done ? 1 : 0, req.params.id); return { ok: true }; }));
rfq.get('/files/:id', h((req, res) => {
  const f = found(one('SELECT * FROM files WHERE id = ?', req.params.id), 'File');
  const full = path.join(FILES_DIR, f.stored_name);
  if (!fs.existsSync(full)) throw new HttpError(404, 'The file is missing from the data folder');
  // Always a download, never opened in the app's own origin: suppliers decide what is inside.
  res.set({ 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' }).attachment(f.name);
  res.sendFile(full, { headers: { 'Content-Type': 'application/octet-stream' } });
}));

// ---------- Quotes ----------
const priceOf = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
/** Quotes of one package side by side. A missing price is never counted as zero: it is shown and filled with the others' average. */
export function comparePackage(pkg) {
  const items = itemsOf(pkg.id);
  const quotes = all('SELECT q.*, s.company FROM quotes q JOIN suppliers s ON s.id = q.supplier_id WHERE q.package_id = ? ORDER BY s.company', pkg.id).map((q) => ({ ...q, prices: json(q.prices, {}) }));
  const rows = items.map((i) => {
    const prices = quotes.map((q) => priceOf(q.prices[i.id]));
    const got = prices.filter((p) => p !== null);
    return { ...i, prices, low: got.length ? Math.min(...got) : null, average: got.length ? got.reduce((a, b) => a + b, 0) / got.length : null };
  });
  const columns = quotes.map((q, n) => {
    const base = rows.reduce((t, r) => t + (r.prices[n] ?? 0) * r.qty, 0);
    const missing = rows.filter((r) => r.prices[n] === null).map((r) => r.description);
    const plug = rows.reduce((t, r) => t + (r.prices[n] === null ? (r.average ?? 0) * r.qty : 0), 0);
    return { ...q, base: round(base), missing, leveled: round(base + plug + q.freight) };
  });
  const unpriced = rows.filter((r) => r.low === null).map((r) => r.description);
  return { package: pkg, rows, columns, unpriced, split_total: round(rows.reduce((t, r) => t + (r.low ?? 0) * r.qty, 0)) };
}
rfq.get('/projects/:pid/quotes', h((req) => all('SELECT * FROM packages WHERE project_id = ? ORDER BY sort, id', req.params.pid).map(comparePackage)));
rfq.put('/packages/:id/quotes/:sid', h((req) => saveQuote(getPackage(req.params.id), found(one('SELECT * FROM suppliers WHERE id = ?', req.params.sid), 'Supplier'), req.body)));
/** A quote typed in by us, or by the supplier on their own page (`source` is then 'portal'). */
export function saveQuote(p, s, b, source = '') {
  const ids = new Set(itemsOf(p.id).map((i) => String(i.id)));
  const prices = {};
  for (const [k, v] of Object.entries(b.prices || {})) {
    if (!ids.has(k) || v === '' || v === null) continue;
    if (priceOf(v) === null) throw bad('A unit price must be a number of zero or more');
    prices[k] = Number(v);
  }
  if (!Object.keys(prices).length) throw bad('Enter at least one unit price');
  const row = { quote_no: b.quote_no || '', received_on: b.received_on || '', valid_until: b.valid_until || '', lead_days: b.lead_days === '' || b.lead_days == null ? null : Math.max(0, Math.round(Number(b.lead_days)) || 0),
    freight: Math.max(0, Number(b.freight) || 0), exclusions: String(b.exclusions || '').slice(0, 4000), prices: JSON.stringify(prices), source };
  const old = one('SELECT id FROM quotes WHERE package_id = ? AND supplier_id = ?', p.id, s.id);
  if (old) update('quotes', old.id, row, Object.keys(row)); else insert('quotes', { package_id: p.id, supplier_id: s.id, ...row });
  // A quote in hand ends the follow-ups for that supplier on that package.
  for (const v of all('SELECT id, campaign_id FROM vendors WHERE package_id = ? AND supplier_id = ?', p.id, s.id)) stopVendor(v.id, 'replied', 'Quote received');
  const c = one('SELECT * FROM campaigns WHERE project_id = ?', p.project_id);
  if (c) checkTradeRule(c, p.id);
  const cmp = comparePackage(p);
  announce(p.project_id, `Quote from ${s.company} for ${p.name}: $${cmp.columns.find((q) => q.supplier_id === s.id).base.toLocaleString('en-US')}`);
  return cmp;
}
rfq.delete('/quotes/:id', h((req) => { run('DELETE FROM quotes WHERE id = ?', req.params.id); return { ok: true }; }));

/** Puts chosen prices into the estimate: the material rate of each linked line, and freight as its own line. */
rfq.post('/packages/:id/apply', h(async (req) => {
  const p = getPackage(req.params.id);
  const cmp = comparePackage(p);
  const choice = req.body.choice || {}; // item id -> quote id
  const est = await getEstimate(p.project_id);
  const lines = new Map(est.lines.map((l) => [l.id, l]));
  const plan = []; const skipped = []; const used = new Set();
  for (const r of cmp.rows) {
    const n = cmp.columns.findIndex((c) => c.id === Number(choice[r.id]));
    if (n < 0) continue;
    if (r.prices[n] === null) { skipped.push(`${r.description}: ${cmp.columns[n].company} did not price it`); continue; }
    const line = r.estimate_line_id && lines.get(r.estimate_line_id);
    if (!line) { skipped.push(`${r.description}: not linked to an estimate line`); continue; }
    if (line.unit !== r.unit) { skipped.push(`${r.description}: the estimate now uses ${line.unit}, the quote is per ${r.unit}`); continue; }
    plan.push({ line, price: r.prices[n] }); used.add(cmp.columns[n]);
  }
  if (!plan.length) throw bad(skipped.length ? `Nothing was changed. ${skipped.join('. ')}` : 'Choose a supplier first');
  for (const { line, price } of plan) await nexus(`/estimate/lines/${line.id}`, { method: 'PATCH', json: { material_rate: price, price_source: 'quote' } });
  const label = `Freight, ${p.name}: `;
  for (const l of est.lines) if (l.price_source === 'quote-freight' && l.description.startsWith(label)) await nexus(`/estimate/lines/${l.id}`, { method: 'DELETE' });
  for (const q of used) if (q.freight > 0) await nexus(`/projects/${p.project_id}/estimate/lines`, { method: 'POST', json: { division: plan[0].line.division, description: label + q.company, qty: 1, unit: 'LS', material_rate: q.freight, price_source: 'quote-freight' } });
  return { updated: plan.length, freight: round([...used].reduce((t, q) => t + q.freight, 0)), skipped };
}));
