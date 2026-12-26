// The ways out of this office: electronic signatures, sending orders, and the private pages that
// general contractors, suppliers and subs open (served by public.js).
import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { one, all, insert, update, run, json, found, bad, nowIso, getSetting, setSetting, FILES_DIR } from '../db.js';
import { getProject } from '../lib/nexus.js';
import { announce } from '../lib/chat.js';
import * as Sign from '../lib/sign.js';
import { encrypt } from '../lib/security.js';
import { newDoc, usd, longDate } from '../lib/pdf.js';
import { sendOut, pickMailbox, EMAIL } from '../lib/post.js';
import { link } from '../lib/growthlink.js';
import { base, publicUrl, ensurePortal, portalLink, shareOf, SHARES, token, PUBLIC_PORT } from '../lib/links.js';
import { safeName } from '../lib/rfq.js';
import { aiMode, aiReady, claudeCode, ask, S } from '../lib/ai.js';
import { h, listRecords } from './job.js';

export const office = Router();
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const company = () => getSetting('company', {});
export const pdfReply = (res, name, bytes) => { res.set({ 'Content-Type': 'application/pdf', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename="${safeName(name)}.pdf"` }); res.send(bytes); };
export function storeBytes(pid, name, bytes) {
  const stored = crypto.randomUUID(); fs.writeFileSync(path.join(FILES_DIR, stored), bytes);
  return insert('files', { project_id: pid, name: safeName(name), stored_name: stored, size: bytes.length });
}

// ---------- Connections ----------
const KEYS = ['sam_key', 'places_key', 'claude_key'];
office.get('/connections', h(async () => ({ public_url: publicUrl(), public_port: PUBLIC_PORT, ai_mode: aiMode(), ai_ready: aiReady(), ai_tested: getSetting('ai_tested', false), has_claude_code: !!claudeCode(), ...Object.fromEntries(KEYS.map((k) => [`has_${k}`, !!getSetting(k, '')])) })));
office.put('/connections', h(async (req) => {
  const b = req.body;
  if ('public_url' in b) {
    const url = String(b.public_url || '').trim().replace(/\/+$/, '');
    if (url) {
      let u; try { u = new URL(url); } catch { throw bad('Enter the full address, for example https://bids.yourcompany.com'); }
      if (u.protocol !== 'https:') throw bad('The public address must start with https://, so signatures and prices are not sent in the clear');
      if (/^(localhost|127\.|10\.|192\.168\.|\[)/.test(u.hostname)) throw bad('That address only works on this computer or network');
      if (u.pathname !== '/' || u.search) throw bad('Enter the address without anything after the name');
      setSetting('public_url', u.origin);
    } else {
      if (one("SELECT 1 x FROM campaigns WHERE status = 'active' AND track = 1")) throw bad('A running campaign tracks opens through this address. Pause it or switch tracking off first');
      setSetting('public_url', '');
    }
  }
  if ('public_url' in b) link.address();
  for (const k of KEYS) if (k in b) setSetting(k, b[k] ? encrypt(String(b[k]).trim()) : '');
  if ('ai_mode' in b) { if (!['off', 'code', 'api'].includes(b.ai_mode)) throw bad('Unknown choice'); if (b.ai_mode === 'code' && !claudeCode()) throw bad('Claude Code was not found on this computer'); setSetting('ai_mode', b.ai_mode); setSetting('ai_tested', false); if (b.ai_mode === 'off') { run('UPDATE contracts SET watch = 0'); setSetting('crm_answer', false); } }
  link.key(); return { ok: true };
}));
/** Opens the public address from here and looks for this very Nexus behind it. */
export const PROBE = token(9);
office.post('/connections/check', h(async () => {
  if (!publicUrl()) throw bad('Enter the public address first');
  let r; try { r = await fetch(`${publicUrl()}/ping`, { signal: AbortSignal.timeout(12_000), redirect: 'manual' }); } catch { throw bad('Nothing answers at that address yet. Is the tunnel running?'); }
  if ((await r.text()).trim() !== PROBE) throw bad(`Something answers there, but it is not this Nexus. Point the tunnel to http://localhost:${PUBLIC_PORT}`);
  return { ok: true };
}));
/** One tiny question, to prove the connection works before a contract is sent. */
office.post('/connections/ai-test', h(async () => { setSetting('ai_tested', false); const r = await ask({ effort: 'low', system: 'Read the line and report the number in it.', text: 'The crew has 7 people.', schema: S.obj({ number: S.int }) }); if (r.number !== 7) throw bad('Claude answered, but not as expected'); setSetting('ai_tested', true); return { ok: true }; }));

// ---------- Purchase orders ----------
const getPo = (id) => { const p = found(one('SELECT * FROM purchase_orders WHERE id = ?', id), 'Purchase order'); return listRecords('purchase_orders', p.project_id).find((x) => x.id === p.id); };
export async function poPdf(po) {
  const project = await getProject(po.project_id);
  const d = await newDoc({ title: 'PURCHASE ORDER', number: po.number, project: [project.name, project.location].filter(Boolean).join(', '), to: po.vendor, contact: po.vendor_contact, date: po.ordered_on });
  if (po.quote_no) d.text(`Your quote: ${po.quote_no}`);
  d.text(`Deliver to: ${po.deliver_to || 'To be confirmed'}`); if (po.delivery_on) d.text(`Delivery date: ${longDate(po.delivery_on)}`); d.gap();
  d.table([['Item', 5], ['Quantity', 1.4, 'num'], ['Unit price', 1.5, 'num'], ['Total', 1.6, 'num']], po.lines.map((l) => [l.description, `${Number(l.qty).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${l.unit}`, usd(l.unit_price), usd(Number(l.qty) * Number(l.unit_price))]),
    [['Freight', '', '', usd(po.freight)], ['Sales tax', '', '', usd(po.tax)], ['Total', '', '', usd(po.amount)]]);
  if (po.notes) d.text(po.notes);
  return d.bytes();
}
office.get('/purchase_orders/:id/pdf', h(async (req, res) => { const po = getPo(req.params.id); pdfReply(res, po.number, await poPdf(po)); }));
const supplierPortal = (po) => { const s = one('SELECT * FROM suppliers WHERE email = ? COLLATE NOCASE', po.vendor_email); return ensurePortal({ project_id: po.project_id, kind: 'supplier', party: po.vendor, email: po.vendor_email, supplier_id: s?.id ?? null }); };
/** The email as it would go out, for the person to read and change before sending. */
office.get('/purchase_orders/:id/draft', h(async (req) => {
  const po = getPo(req.params.id); const project = await getProject(po.project_id);
  const first = po.vendor_contact.split(' · ')[0]; const name = first && !/[@\d]/.test(first) ? first.split(' ')[0] : 'there';
  const link = publicUrl() && po.vendor_email ? `\nPlease confirm the order and the delivery date here: ${portalLink(supplierPortal(po))}\n` : '\nPlease reply to confirm the order and the delivery date.\n';
  return { to: po.vendor_email, subject: `Purchase order ${po.number}, ${project.name}`, body: `Hi ${name},\n\nAttached is our purchase order ${po.number} for ${project.name}, total ${usd(po.amount)}.${po.delivery_on ? ` We need delivery by ${longDate(po.delivery_on)}.` : ''}\n${link}\nThanks,` };
}));
office.post('/purchase_orders/:id/send', h(async (req) => {
  const po = getPo(req.params.id); const { to, subject, body, mailbox_id } = req.body;
  if (po.status === 'Cancelled') throw bad('This order is cancelled');
  if (!po.vendor.trim()) throw bad('Fill in the supplier first');
  if (!po.lines.length || po.lines.some((l) => !String(l.description).trim() || !(Number(l.qty) > 0))) throw bad('Every line needs an item and a quantity');
  if (po.lines.some((l) => !(Number(l.unit_price) > 0)) && !req.body.allow_unpriced) throw bad('A line has no unit price. Fill it in before sending');
  if (!EMAIL.test(to || '')) throw bad('Enter the supplier\'s email address');
  const day = localDay(); const delivery = po.delivery_on || (po.lead_days !== null ? addDays(day, po.lead_days) : '');
  const r = await sendOut({ project_id: po.project_id, kind: 'purchase_order', ref_id: po.id, mailbox_id, to, subject, body, attachments: [{ filename: `${po.number}.pdf`, content: await poPdf({ ...po, ordered_on: po.ordered_on || day, delivery_on: delivery }), contentType: 'application/pdf' }] });
  // A rehearsal changes nothing: the supplier knows nothing about this order yet.
  if (!r.test) {
    update('purchase_orders', po.id, { vendor_email: to, sent_on: nowIso(), ordered_on: po.ordered_on || day, delivery_on: delivery, ...(po.status === 'Draft' ? { status: 'Ordered' } : {}) }, ['vendor_email', 'sent_on', 'ordered_on', 'delivery_on', 'status']);
    announce(po.project_id, `Order ${po.number} for ${usd(po.amount)} was sent to ${po.vendor}`);
  }
  return r;
}));
office.get('/projects/:pid/outbox', h((req) => all('SELECT * FROM outbox WHERE project_id = ? ORDER BY id DESC LIMIT 200', req.params.pid)));
office.post('/outbox/:id/read', h((req) => { run('UPDATE outbox SET reply_at = NULL WHERE id = ?', req.params.id); return { ok: true }; }));

// ---------- Electronic signatures, lib/sign.js ----------
const getContract = (id) => { const c = found(one('SELECT * FROM contracts WHERE id = ?', id), 'Contract'); c.sign_links = json(c.sign_links, []); return c; };
async function contractDoc(c) {
  const project = await getProject(c.project_id); const co = company();
  const file = c.file_id && one('SELECT * FROM files WHERE id = ?', c.file_id);
  const title = c.kind === 'Subcontract' ? 'SUBCONTRACT' : 'CONTRACT';
  const head = { title, number: c.number, project: [project.name, project.location].filter(Boolean).join(', ') };
  let d;
  if (file) {
    if (!/\.pdf$/i.test(file.name)) throw bad('Only a PDF can be signed electronically. Save the contract as PDF and attach that');
    try { d = await newDoc({ ...head, base: fs.readFileSync(path.join(FILES_DIR, file.stored_name)) }); } catch { throw bad('This PDF is locked or damaged, so a signature page cannot be added'); }
  } else {
    if (c.kind !== 'Subcontract') throw bad('Attach the contract as a PDF first. Nexus only writes subcontracts itself');
    if (!c.scope.trim()) throw bad('Write the scope of work first, or attach the subcontract as a PDF');
    d = await newDoc({ ...head, to: c.party });
    d.pairs([['Work', c.trade], ['Contract type', c.form], ['Contract amount', usd(c.value)], ['Retainage', `${c.retainage_pct}%`]]);
    d.heading('Scope of work').text(c.scope); if (c.notes) d.heading('Notes').text(c.notes);
  }
  const us = co.name || 'Our company'; const them = c.party.trim() && c.party.trim() !== us ? c.party.trim() : 'Other party';
  return { d, title, us, them, project };
}
office.get('/contracts/:id/pdf', h(async (req, res) => {
  const c = getContract(req.params.id); const { d, us, them } = await contractDoc(c);
  d.signatures([{ label: them, name: c.party_name, role: them }, { label: us, name: company().sender, role: us }]);
  pdfReply(res, c.number, await d.bytes());
}));
const linksOf = (id) => Sign.requestOf(id).signers.map((s) => ({ name: s.name, email: s.email, us: !!s.us, token: s.token, signed: s.state === 'signed', ...(s.state === 'refused' ? { refused: s.reason } : {}) }));
office.post('/contracts/:id/sign', h(async (req) => {
  const c = getContract(req.params.id); const b = req.body; const co = company();
  if (c.sign_state === 'sent') throw bad('This contract is already out for signature');
  if (c.status === 'Executed' || c.status === 'Cancelled') throw bad(`This contract is ${c.status.toLowerCase()}`);
  const open = json(c.review, []).filter((x) => x.state !== 'OK');
  if (open.length && !b.reviewed) throw bad(`${open.length} review points are still open`);
  const them = { name: String(b.party_name || '').trim(), email: String(b.party_email || '').trim() }; const me = { name: String(b.our_name || co.sender || '').trim(), email: String(b.our_email || '').trim() };
  if (!c.party.trim()) throw bad('Fill in who the contract is with');
  if (!them.name || !EMAIL.test(them.email)) throw bad('Enter the name and email of the person who signs for them');
  if (!me.name || !EMAIL.test(me.email)) throw bad('Enter the name and email of the person who signs for you');
  if (them.email.toLowerCase() === me.email.toLowerCase()) throw bad('Both signers have the same email address');
  if (b.send && !publicUrl()) throw bad('They cannot open a signing link yet: it needs a public web address. Set it on the Connections page, or let them sign on this computer');
  const mb = b.send ? pickMailbox(b.mailbox_id) : null;
  const doc = await contractDoc(c); const { us, title, project } = doc; const other = doc.them;
  const items = doc.d.signatures([{ label: other, name: them.name, role: other }, { label: us, name: me.name, role: us }]);
  const file = storeBytes(c.project_id, `${c.number} ${c.party}.pdf`, await doc.d.bytes());
  const id = Sign.createRequest({ subject: `${title === 'SUBCONTRACT' ? 'Subcontract' : 'Contract'} ${c.number}, ${project.name}`, file_id: file, fields: items, by: co.sender || us, people: [{ role: other, ...them }, { role: us, ...me, us: true }] });
  const links = linksOf(id);
  update('contracts', c.id, { party_name: them.name, party_email: them.email, sign_id: id, sign_links: JSON.stringify(links), sign_state: 'sent', status: 'Out for signature', sent_on: localDay() }, ['party_name', 'party_email', 'sign_id', 'sign_links', 'sign_state', 'status', 'sent_on']);
  const url = `${base()}/sign/${links.find((l) => !l.us).token}`;
  let mail = null;
  if (b.send) {
    try { mail = await sendOut({ project_id: c.project_id, kind: 'sign', ref_id: c.id, mailbox_id: mb.id, to: them.email, subject: `Please sign: ${c.number}, ${project.name}`, body: `Hi ${them.name.split(' ')[0]},\n\n${b.message?.trim() || `The ${title.toLowerCase()} for ${project.name} is ready to sign.`}\n\nRead and sign it here: ${url}\n\nThe link is personal, so please do not forward it. You get a signed copy on the same page once both of us have signed.\n\nThanks,` }); }
    catch (e) { return { url, mail_error: e.message }; }
  }
  announce(c.project_id, `${c.number} with ${c.party} is out for signature`);
  return { url, mail };
}));
/** Writes on the contract what its signature request says. Called after every signature, and when the contract is opened. */
export async function syncSign(id) {
  const c = getContract(id); if (!c.sign_id || c.sign_state !== 'sent') return c; await Sign.finish(c.sign_id); const r = Sign.requestOf(c.sign_id); if (!r?.state) return c; const links = linksOf(r.id); const f = { sign_links: JSON.stringify(links) };
  if (r.state === 'signed') Object.assign(f, { sign_state: 'signed', status: 'Executed', signed_on: localDay(new Date(r.completed_at)), signed_file_id: r.signed_file_id }); else if (r.state !== 'sent') Object.assign(f, { sign_state: r.state, status: 'In review' });
  // Two checks can run at once; only the first one that sees the end may act on it.
  const first = f.sign_state && run("UPDATE contracts SET sign_state = ? WHERE id = ? AND sign_state = 'sent'", f.sign_state, c.id).changes; if (f.sign_state && !first) return getContract(id);
  update('contracts', c.id, f, Object.keys(f)); if (first) announce(c.project_id, f.sign_state === 'signed' ? `${c.number} with ${c.party} is signed by both sides` : `${c.number}: ${c.party} did not sign (${links.find((l) => l.refused)?.refused ?? r.state})`);
  return getContract(id);
}
export const syncSigner = (requestId) => { const c = one('SELECT id FROM contracts WHERE sign_id = ?', requestId); return c && syncSign(c.id); };
/** At start: a document whose last signature was saved, but whose signed copy was not written yet. */
export async function syncAllSigns() { for (const c of all("SELECT id FROM contracts WHERE sign_state = 'sent'")) try { await syncSign(c.id); } catch (e) { console.error('[desk] signature check', e.message); } }
office.post('/contracts/:id/sync', h(async (req) => { const c = await syncSign(req.params.id); return { sign_state: c.sign_state, intact: c.sign_id ? Sign.verify(c.sign_id) : null, sign_links: c.sign_links.map((l) => ({ ...l, url: `${base()}/sign/${l.token}` })) }; }));
office.post('/contracts/:id/cancel-sign', h(async (req) => {
  const c = getContract(req.params.id);
  if (c.sign_state !== 'sent') throw bad('This contract is not out for signature');
  Sign.cancel(c.sign_id, company().sender);
  run("UPDATE contracts SET sign_state = '', sign_id = NULL, sign_links = '[]', status = 'In review' WHERE id = ?", c.id); return { ok: true };
}));

// ---------- Private pages for other companies ----------
const outPortal = (p) => ({ ...p, share: shareOf(p), options: SHARES[p.kind], url: portalLink(p), messages: all('SELECT * FROM portal_messages WHERE portal_id = ? ORDER BY id', p.id) });
const getPortal = (id) => found(one('SELECT * FROM portals WHERE id = ?', id), 'Page');
office.get('/projects/:pid/portals', h((req) => ({ public: !!publicUrl(), list: all('SELECT * FROM portals WHERE project_id = ? ORDER BY kind, party', req.params.pid).map(outPortal) })));
office.post('/projects/:pid/portals', h(async (req) => {
  const project = await getProject(req.params.pid); const { kind } = req.body; const party = String(req.body.party || '').trim(); const email = String(req.body.email || '').trim();
  if (!Object.hasOwn(SHARES, kind)) throw bad('Choose who the page is for');
  if (!party) throw bad('Enter the company name'); if (email && !EMAIL.test(email)) throw bad('Enter a valid email address');
  const s = kind === 'supplier' ? found(one('SELECT * FROM suppliers WHERE id = ?', req.body.supplier_id), 'Supplier') : null;
  const p = ensurePortal({ project_id: project.id, kind, party, email: email || s?.email || '', supplier_id: s?.id ?? null });
  if (email && email !== p.email) run('UPDATE portals SET email = ? WHERE id = ?', email, p.id);
  return outPortal(getPortal(p.id));
}));
office.patch('/portals/:id', h((req) => {
  const p = getPortal(req.params.id); const b = req.body; const f = {};
  if (b.share) f.share = JSON.stringify({ ...shareOf(p), ...Object.fromEntries(Object.entries(b.share).filter(([k]) => SHARES[p.kind].includes(k)).map(([k, v]) => [k, !!v])) });
  if ('email' in b) { if (b.email && !EMAIL.test(b.email)) throw bad('Enter a valid email address'); f.email = String(b.email); }
  if ('revoked' in b) f.revoked = !!b.revoked;
  if (b.new_link) f.token = token();
  update('portals', p.id, f, ['share', 'email', 'revoked', 'token']); return outPortal(getPortal(p.id));
}));
office.delete('/portals/:id', h((req) => { run('DELETE FROM portals WHERE id = ?', req.params.id); return { ok: true }; }));
office.post('/portals/:id/message', h((req) => {
  const p = getPortal(req.params.id); const body = String(req.body.body || '').trim(); if (!body) throw bad('Write a message first');
  insert('portal_messages', { portal_id: p.id, direction: 'out', author: company().sender || company().name || 'Us', body: body.slice(0, 5000), sent_at: nowIso(), is_read: 1 }); return outPortal(getPortal(p.id));
}));
office.post('/portals/:id/read', h((req) => { run('UPDATE portal_messages SET is_read = 1 WHERE portal_id = ?', req.params.id); return { ok: true }; }));
office.post('/portals/:id/invite', h(async (req) => {
  const p = getPortal(req.params.id); const project = await getProject(p.project_id);
  if (!publicUrl()) throw bad('They cannot open the page yet: it needs a public web address. Set it on the Connections page');
  if (p.revoked) throw bad('This page is switched off');
  const what = { gc: 'the proposal, change orders, pay applications, RFIs and submittals', sub: 'the documents we need from you', supplier: 'our quote requests and orders' }[p.kind];
  return sendOut({ project_id: p.project_id, kind: 'portal', ref_id: p.id, mailbox_id: req.body.mailbox_id, to: p.email, subject: `${project.name}: your project page`, body: `Hi,\n\nHere is your page for ${project.name}, with ${what}: ${portalLink(p)}\n\nNo account is needed. The link is private to ${p.party}, so please share it only inside your company.\n\nThanks,` });
}));