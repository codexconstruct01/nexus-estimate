// The client CRM: boards of jobs to win, customers with typed details, and messages. Three ideas carry it. A tag moves a deal
// to its stage, so the board follows the conversation. Claude reads what a customer writes, fills in the details that are
// switched on and sets the tags. And open quotes are never forgotten: they go cold by themselves or get one message together.
// The supplier board is not kept by hand at all: it shows where the quotes for each job's materials really stand.
import { Router } from 'express';
import { one, all, insert, update, run, tx, json, found, bad, nowIso, getSetting, setSetting } from '../db.js';
import { nexus, getProject } from '../lib/nexus.js';
import { ask, aiReady, needAi, S } from '../lib/ai.js';
import { sendOut, EMAIL } from '../lib/post.js';
import { base, publicUrl, token } from '../lib/links.js';
import { comparePackage } from './rfq.js';
import { h } from './job.js';
import { classifyReply } from '../lib/classify.js';
import { blockEmail } from '../engine/inbound.js';
import { localDay } from './office.js';

export const crm = Router();
const plus = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const slug = (s) => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

/** The set-up for a trade contractor. Made on first use; everything can be changed after that. */
const START = {
  boards: [
    { name: 'Sales', stages: [
      { name: 'New enquiry', color: '#667085', tag: 'new_enquiry', rule: 'Someone asks about any job or a price', chance: 25 },
      { name: 'Site visit booked', color: '#1f5fd6', tag: 'site_visit', rule: 'The customer agrees a day or time for us to come and look', chance: 50 },
      { name: 'Quote sent', color: '#a15c00', tag: 'quote_sent', rule: 'We sent a price. Only your team sets this one', ai_tag: 0, chance: 75, idle_days: 14, idle_to: 'Cold' },
      { name: 'Job booked', color: '#0d5a50', tag: 'job_booked', rule: 'The customer accepts our price', ai_tag: 0, chance: 90 },
      { name: 'Won', kind: 'won', color: '#12805c', chance: 100 }, { name: 'Cold', kind: 'cold', color: '#98a2b3', chance: 10 }, { name: 'Lost', kind: 'lost', color: '#c8372d', chance: 0 }] },
    { name: 'Repeat work', stages: [
      { name: 'Ask for a review', color: '#1f5fd6', tag: 'review', chance: 50 }, { name: 'Inspection due', color: '#a15c00', tag: 'inspection_due', rule: 'The customer asks for a yearly check', chance: 40 },
      { name: 'Booked again', color: '#0d5a50', tag: 'booked_again', ai_tag: 0, chance: 90 }, { name: 'Won', kind: 'won', color: '#12805c', chance: 100 }, { name: 'Lost', kind: 'lost', color: '#c8372d', chance: 0 }] }],
  fields: [
    { key: 'job_type', label: 'Job type', type: 'choice', options: ['Rewire', 'Lighting', 'Fault finding', 'Panel upgrade', 'EV charger', 'New building', 'Other'], ask: 1 },
    { key: 'property_type', label: 'Property type', type: 'choice', options: ['House', 'Apartment', 'Commercial', 'Public'] },
    { key: 'area', label: 'Town or area', type: 'text', ask: 1 }, { key: 'urgent', label: 'Urgent', type: 'yes' }, { key: 'preferred_date', label: 'Preferred date', type: 'date' }],
};
const TYPES = ['text', 'number', 'date', 'choice', 'yes'];
export function install(setup) {
  tx(() => {
    (setup.boards || []).slice(0, 10).forEach((b, bi) => {
      const name = String(b.name || '').trim().slice(0, 60); if (!name || one('SELECT 1 x FROM crm_boards WHERE name = ? COLLATE NOCASE', name)) return;
      const board = insert('crm_boards', { name, sort: bi }); const ids = new Map();
      (b.stages || []).slice(0, 20).forEach((s, i) => { const tag = slug(s.tag || ''); ids.set(s.name, insert('crm_stages', { board_id: board, name: String(s.name).slice(0, 60), color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#667085', kind: ['open', 'won', 'lost', 'cold'].includes(s.kind) ? s.kind : 'open', tag: tag && !one('SELECT 1 x FROM crm_stages WHERE tag = ?', tag) ? tag : '', rule: String(s.rule || '').slice(0, 300), ai_tag: s.ai_tag === undefined ? 1 : s.ai_tag ? 1 : 0, value: Math.max(0, Number(s.value) || 0), chance: Math.min(100, Math.max(0, Number(s.chance) || 0)), idle_days: Math.max(0, Number(s.idle_days) || 0), sort: i })); });
      for (const s of b.stages || []) if (s.idle_to && ids.has(s.idle_to)) run('UPDATE crm_stages SET idle_to = ? WHERE id = ?', ids.get(s.idle_to), ids.get(s.name));
    });
    (setup.fields || []).slice(0, 30).forEach((f, i) => { const key = slug(f.key || f.label); if (key && TYPES.includes(f.type) && !one('SELECT 1 x FROM crm_fields WHERE key = ?', key)) insert('crm_fields', { key, label: String(f.label || key).slice(0, 60), type: f.type, options: JSON.stringify((f.options || []).map((o) => String(o).slice(0, 60)).slice(0, 40)), ai: f.ai === 0 ? 0 : 1, ask: f.ask ? 1 : 0, sort: i }); });
  });
}
const ready = () => { if (!getSetting('crm_started', false)) { setSetting('crm_started', true); if (!one('SELECT 1 x FROM crm_boards')) install(START); } };
const boards = () => { ready(); return all('SELECT * FROM crm_boards ORDER BY sort, id').map((b) => ({ ...b, stages: all('SELECT * FROM crm_stages WHERE board_id = ? ORDER BY sort, id', b.id) })); };
const fields = () => all('SELECT * FROM crm_fields ORDER BY sort, key').map((f) => ({ ...f, options: json(f.options, []) }));
const outC = (c) => ({ ...c, tags: json(c.tags, []), fields: json(c.fields, {}) });
const getC = (id) => outC(found(one('SELECT * FROM crm_contacts WHERE id = ?', id), 'Customer'));
const getD = (id) => found(one('SELECT * FROM crm_deals WHERE id = ?', id), 'Deal');
const stage = (id) => found(one('SELECT * FROM crm_stages WHERE id = ?', id), 'Stage');
const log = (deal, text, by = 'You') => insert('crm_log', { deal_id: deal, at: nowIso(), by_who: by, text });
const money = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

const DEAL = `SELECT d.*, c.name contact, c.company, c.email, c.phone, c.fields, c.tags, (SELECT COUNT(*) FROM crm_messages m WHERE m.contact_id = c.id AND m.direction = 'in' AND m.is_read = 0) unread,
  (SELECT MIN(due) FROM crm_tasks t WHERE t.deal_id = d.id AND t.done = 0 AND t.due != '') next_task FROM crm_deals d JOIN crm_contacts c ON c.id = d.contact_id`;
const outD = (d) => ({ ...d, fields: json(d.fields, {}), tags: json(d.tags, []) });
crm.get('/crm', h(() => {
  const list = boards(); const deals = all(`${DEAL} ORDER BY d.moved_at DESC`).map(outD);
  return { boards: list, fields: fields(), deals, contacts: all('SELECT * FROM crm_contacts ORDER BY id DESC').map(outC), tasks: all("SELECT t.*, c.name contact, d.title deal FROM crm_tasks t LEFT JOIN crm_contacts c ON c.id = t.contact_id LEFT JOIN crm_deals d ON d.id = t.deal_id WHERE t.done = 0 ORDER BY t.due = '', t.due"),
    settings: crmSettings(), ai: aiReady() };
}));
const crmSettings = () => { let key = getSetting('crm_key', ''); if (!key) { key = token(12); setSetting('crm_key', key); } return { open: getSetting('crm_open', false), answer: getSetting('crm_answer', false), about: getSetting('crm_about', ''), url: `${base()}/ask/${key}`, public: !!publicUrl() }; };
crm.put('/crm/settings', h((req) => {
  const b = req.body; if ('about' in b) setSetting('crm_about', String(b.about).slice(0, 4000)); if ('open' in b) setSetting('crm_open', !!b.open);
  if ('answer' in b) { if (b.answer) { needAi(); if (!getSetting('crm_about', '').trim()) throw bad('First write what Claude may tell customers: what you do, where you work, your hours. It answers only from that'); } setSetting('crm_answer', !!b.answer); }
  if (b.new_link) setSetting('crm_key', token(12)); return crmSettings();
}));

// ---------- Boards, stages, fields ----------
crm.post('/crm/boards', h((req) => { const name = String(req.body.name || '').trim(); if (!name) throw bad('Name the board'); if (one('SELECT 1 x FROM crm_boards WHERE name = ? COLLATE NOCASE', name)) throw bad('A board with this name exists'); install({ boards: [{ name, stages: [{ name: 'New', color: '#667085', chance: 25 }, { name: 'In progress', color: '#1f5fd6', chance: 50 }, { name: 'Won', kind: 'won', color: '#12805c', chance: 100 }, { name: 'Lost', kind: 'lost', color: '#c8372d', chance: 0 }] }] }); return boards(); }));
/** Saves a board as drawn: new stages are added, missing ones removed if no deal stands in them. */
crm.put('/crm/boards/:id', h((req) => {
  const b = found(one('SELECT * FROM crm_boards WHERE id = ?', req.params.id), 'Board'); const list = req.body.stages || [];
  if (!list.some((s) => s.kind === 'open' || !s.kind)) throw bad('A board needs at least one open stage');
  const tags = list.map((s) => slug(s.tag || '')).filter(Boolean); if (new Set(tags).size !== tags.length) throw bad('Two stages have the same tag. A tag can move a deal to one stage only');
  for (const t of tags) { const x = one('SELECT b.name FROM crm_stages s JOIN crm_boards b ON b.id = s.board_id WHERE s.tag = ? AND s.board_id != ?', t, b.id); if (x) throw bad(`The tag "${t}" is used on the board ${x.name}`); }
  tx(() => {
    if (req.body.name?.trim()) run('UPDATE crm_boards SET name = ? WHERE id = ?', req.body.name.trim().slice(0, 60), b.id); const keep = new Set();
    for (const [i, s] of list.entries()) {
      const name = String(s.name || '').trim().slice(0, 60); if (!name) throw bad('Every stage needs a name');
      const row = { name, color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#667085', kind: ['open', 'won', 'lost', 'cold'].includes(s.kind) ? s.kind : 'open', tag: slug(s.tag || ''), rule: String(s.rule || '').slice(0, 300), ai_tag: s.ai_tag ? 1 : 0, value: Math.max(0, Number(s.value) || 0), chance: Math.min(100, Math.max(0, Math.round(Number(s.chance)) || 0)), idle_days: Math.min(365, Math.max(0, Math.round(Number(s.idle_days)) || 0)), idle_to: null, sort: i };
      const old = s.id && one('SELECT id FROM crm_stages WHERE id = ? AND board_id = ?', s.id, b.id); if (old) { update('crm_stages', old.id, row, Object.keys(row)); keep.add(old.id); } else keep.add(insert('crm_stages', { board_id: b.id, ...row }));
    }
    for (const s of all('SELECT * FROM crm_stages WHERE board_id = ?', b.id)) if (!keep.has(s.id)) { if (one('SELECT 1 x FROM crm_deals WHERE stage_id = ?', s.id)) throw bad(`Deals are still in "${s.name}". Move them first`); run('DELETE FROM crm_stages WHERE id = ?', s.id); }
    const cold = one("SELECT id FROM crm_stages WHERE board_id = ? AND kind = 'cold' ORDER BY sort LIMIT 1", b.id); if (!cold && one('SELECT 1 x FROM crm_stages WHERE board_id = ? AND idle_days > 0', b.id)) throw bad('Quiet deals need a "Cold" stage to go to. Add one, or set the days to 0');
    run("UPDATE crm_stages SET idle_to = ? WHERE board_id = ? AND idle_days > 0 AND kind = 'open'", cold?.id ?? null, b.id);
  });
  return boards();
}));
crm.delete('/crm/boards/:id', h((req) => { if (one('SELECT 1 x FROM crm_deals WHERE board_id = ?', req.params.id)) throw bad('This board still has deals'); if (one('SELECT COUNT(*) n FROM crm_boards').n < 2) throw bad('Keep at least one board'); run('DELETE FROM crm_boards WHERE id = ?', req.params.id); return boards(); }));
crm.post('/crm/fields', h((req) => { const key = slug(req.body.label); if (!key) throw bad('Name the field'); if (one('SELECT 1 x FROM crm_fields WHERE key = ?', key)) throw bad('A field with this name exists'); install({ fields: [{ ...req.body, key }] }); return fields(); }));
crm.patch('/crm/fields/:key', h((req) => { const b = req.body; const f = {}; if ('label' in b) f.label = String(b.label).slice(0, 60); if ('options' in b) f.options = JSON.stringify(b.options.map((o) => String(o).trim().slice(0, 60)).filter(Boolean)); for (const k of ['ai', 'ask']) if (k in b) f[k] = b[k] ? 1 : 0; for (const [k, v] of Object.entries(f)) run(`UPDATE crm_fields SET ${k} = ? WHERE key = ?`, v, req.params.key); return fields(); }));
crm.delete('/crm/fields/:key', h((req) => { run('DELETE FROM crm_fields WHERE key = ?', req.params.key); return fields(); }));
/** The set-up without any customers, to give to another company or keep as a backup. */
crm.get('/crm/setup.json', h((_req, res) => { const b = boards().map((x) => ({ name: x.name, stages: x.stages.map(({ id: _i, board_id: _b, sort: _s, idle_to, ...s }) => ({ ...s, idle_to: x.stages.find((y) => y.id === idle_to)?.name })) })); res.attachment('crm-setup.json').json({ boards: b, fields: fields().map(({ sort: _s, ...f }) => f) }); }));
crm.post('/crm/setup', h((req) => { if (!Array.isArray(req.body.boards)) throw bad('This is not a CRM set-up file'); install(req.body); return { ok: true }; }));

// ---------- Customers and deals ----------
/** Turns a value into what the field holds, or null when it does not fit. Claude's answers go through the same gate. */
export function fit(f, v) {
  const s = String(v ?? '').trim(); if (s === '') return null;
  if (f.type === 'choice') return f.options.find((o) => o.toLowerCase() === s.toLowerCase()) ?? null;
  if (f.type === 'number') { const n = Number(s.replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null; }
  if (f.type === 'date') return /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null;
  if (f.type === 'yes') return /^(yes|true|1)$/i.test(s) ? true : /^(no|false|0)$/i.test(s) ? false : null; return s.slice(0, 500);
}
const CONTACT = ['name', 'company', 'email', 'phone', 'address', 'source', 'notes'];
function contactFields(b, id = 0) {
  const f = Object.fromEntries(CONTACT.filter((k) => k in b).map((k) => [k, String(b[k] ?? '').trim().slice(0, k === 'notes' ? 5000 : 200)]));
  if (f.email) { if (!EMAIL.test(f.email)) throw bad('Enter a valid email address'); const x = one('SELECT id, name FROM crm_contacts WHERE email = ? AND id != ?', f.email, id); if (x) throw bad(`${f.email} belongs to ${x.name || 'another customer'}`); } return f;
}
crm.post('/crm/contacts', h((req) => { ready(); const f = contactFields(req.body); if (!f.name && !f.company) throw bad('Enter a name or a company'); return getC(insert('crm_contacts', { ...f, created_at: nowIso() })); }));
crm.patch('/crm/contacts/:id', h((req) => {
  const c = getC(req.params.id); const f = contactFields(req.body, c.id);
  if (req.body.fields) { const defs = fields(); const v = { ...c.fields }; for (const [k, x] of Object.entries(req.body.fields)) { const d = defs.find((y) => y.key === k); if (!d) continue; const val = fit(d, x); if (val === null && String(x ?? '') !== '') throw bad(`${d.label}: that value does not fit`); if (val === null) delete v[k]; else v[k] = val; } f.fields = JSON.stringify(v); }
  update('crm_contacts', c.id, f, [...CONTACT, 'fields']); return getC(c.id);
}));
crm.delete('/crm/contacts/:id', h((req) => { run('DELETE FROM crm_contacts WHERE id = ?', req.params.id); return { ok: true }; }));
crm.get('/crm/contacts/:id', h((req) => { const c = getC(req.params.id); run("UPDATE crm_messages SET is_read = 1 WHERE contact_id = ? AND direction = 'in'", c.id); return { contact: c, deals: all('SELECT * FROM crm_deals WHERE contact_id = ?', c.id), messages: all('SELECT * FROM crm_messages WHERE contact_id = ? ORDER BY at, id', c.id), tasks: all('SELECT * FROM crm_tasks WHERE contact_id = ? ORDER BY done, due', c.id) }; }));
function move(d, s, by = 'You') { if (s.id === d.stage_id) return; const was = stage(d.stage_id); run('UPDATE crm_deals SET stage_id = ?, chance = NULL, moved_at = ? WHERE id = ?', s.id, nowIso(), d.id); log(d.id, `${was.name} → ${s.name}`, by); }
function addDeal(contact, s, { title = '', value, by = 'You' } = {}) { const at = nowIso(); const id = insert('crm_deals', { contact_id: contact.id, board_id: s.board_id, stage_id: s.id, title: title || [contact.fields.job_type, contact.company || contact.name].filter(Boolean).join(', ') || 'New job', value: value ?? s.value, moved_at: at, created_at: at }); log(id, `Added in ${s.name}`, by); return id; }
crm.post('/crm/deals', h((req) => { const c = getC(req.body.contact_id); const v = req.body.value; return outD(one(`${DEAL} WHERE d.id = ?`, addDeal(c, stage(req.body.stage_id), { title: String(req.body.title || '').trim().slice(0, 200), value: v === '' || v == null ? undefined : Math.max(0, Number(v) || 0) }))); }));
crm.patch('/crm/deals/:id', h((req) => {
  const d = getD(req.params.id); const b = req.body; const f = {};
  if ('title' in b) f.title = String(b.title).slice(0, 200); if ('owner' in b) f.owner = String(b.owner).slice(0, 80); if ('close_on' in b) f.close_on = /^\d{4}-\d\d-\d\d$/.test(b.close_on) ? b.close_on : '';
  if ('value' in b) { f.value = Math.max(0, Number(b.value) || 0); if (f.value !== d.value) log(d.id, `Value ${money(d.value)} → ${money(f.value)}`); } if ('chance' in b) f.chance = b.chance === '' || b.chance === null ? null : Math.min(100, Math.max(0, Math.round(Number(b.chance)) || 0));
  update('crm_deals', d.id, f, Object.keys(f)); if (b.stage_id) { const s = stage(b.stage_id); if (s.board_id !== d.board_id) throw bad('That stage is on another board'); move(d, s); } return outD(one(`${DEAL} WHERE d.id = ?`, d.id));
}));
crm.delete('/crm/deals/:id', h((req) => { run('DELETE FROM crm_deals WHERE id = ?', req.params.id); return { ok: true }; }));
crm.get('/crm/deals/:id', h(async (req) => {
  const d = outD(found(one(`${DEAL} WHERE d.id = ?`, req.params.id), 'Deal')); let project = null; if (d.project_id) project = await getProject(d.project_id).catch(() => null);
  return { deal: d, log: all('SELECT * FROM crm_log WHERE deal_id = ? ORDER BY id DESC', d.id), tasks: all('SELECT * FROM crm_tasks WHERE deal_id = ? ORDER BY done, due', d.id), project: project && { id: project.id, name: project.name }, supplies: project ? supplies([project]) : [] };
}));
/** A deal worth estimating becomes a Nexus project, and its supplier quotes then show on the deal. */
crm.post('/crm/deals/:id/project', h(async (req) => {
  const d = getD(req.params.id); if (d.project_id && await getProject(d.project_id).catch(() => null)) return { project_id: d.project_id, existing: true }; const c = getC(d.contact_id);
  const want = Number(req.body.project_id) || 0; const p = want ? await getProject(want) : await nexus('/projects', { method: 'POST', json: { name: d.title, client: c.company || c.name, location: c.address || c.fields.area || '', bid_due: d.close_on } });
  run('UPDATE crm_deals SET project_id = ? WHERE id = ?', p.id, d.id); log(d.id, `${want ? 'Linked to' : 'Made'} the project ${p.name}`); return { project_id: p.id };
}));

// ---------- Tags move deals ----------
/** Forward only: a tag for an earlier stage never pulls a deal back. No open deal on that board: a new one is made. */
export function applyTag(contactId, tag, by = 'You') {
  const c = getC(contactId); const s = one('SELECT * FROM crm_stages WHERE tag = ?', tag); if (!c.tags.includes(tag)) run('UPDATE crm_contacts SET tags = ? WHERE id = ?', JSON.stringify([...c.tags, tag]), c.id); if (!s) return null;
  const d = one("SELECT d.*, s.sort at_sort FROM crm_deals d JOIN crm_stages s ON s.id = d.stage_id WHERE d.contact_id = ? AND d.board_id = ? AND s.kind IN ('open','cold') ORDER BY d.id DESC LIMIT 1", c.id, s.board_id);
  if (!d) return addDeal(getC(c.id), s, { by }); const cold = stage(d.stage_id).kind === 'cold'; if (cold || s.sort > d.at_sort) move(d, s, by); return d.id;
}
crm.post('/crm/contacts/:id/tags', h((req) => { const tag = slug(req.body.tag); if (!tag) throw bad('Write a tag'); applyTag(Number(req.params.id), tag); return getC(req.params.id); }));
crm.delete('/crm/contacts/:id/tags/:tag', h((req) => { const c = getC(req.params.id); run('UPDATE crm_contacts SET tags = ? WHERE id = ?', JSON.stringify(c.tags.filter((t) => t !== req.params.tag)), c.id); return getC(c.id); }));
crm.post('/crm/tasks', h((req) => { const b = req.body; const title = String(b.title || '').trim(); if (!title) throw bad('Write what to do'); const d = b.deal_id ? getD(b.deal_id) : null; insert('crm_tasks', { deal_id: d?.id ?? null, contact_id: d?.contact_id ?? b.contact_id ?? null, title: title.slice(0, 300), due: /^\d{4}-\d\d-\d\d$/.test(b.due) ? b.due : Number(b.in_days) > 0 ? plus(localDay(), Number(b.in_days)) : '' }); return { ok: true }; }));
crm.patch('/crm/tasks/:id', h((req) => { update('crm_tasks', req.params.id, { ...(req.body.title ? { title: String(req.body.title) } : {}), ...('done' in req.body ? { done: !!req.body.done } : {}), ...('due' in req.body ? { due: String(req.body.due) } : {}) }, ['title', 'done', 'due']); return { ok: true }; }));
/** Once an hour: deals nobody touched for the set number of days go to Cold. A message or a task counts as a touch. */
export function coolDown(now = Date.now()) {
  for (const s of all("SELECT * FROM crm_stages WHERE idle_days > 0 AND idle_to IS NOT NULL AND kind = 'open'")) { const before = new Date(now - s.idle_days * 86_400_000).toISOString();
    for (const d of all('SELECT * FROM crm_deals WHERE stage_id = ? AND moved_at < ? AND NOT EXISTS (SELECT 1 FROM crm_messages m WHERE m.contact_id = crm_deals.contact_id AND m.at >= ?) AND NOT EXISTS (SELECT 1 FROM crm_tasks t WHERE t.deal_id = crm_deals.id AND t.done = 0 AND t.due >= ?)', s.id, before, before, localDay(new Date(now)))) move(d, stage(s.idle_to), `${s.idle_days} days without news`); }
}

// ---------- Messages, and Claude reading them ----------
const thread = (id) => all('SELECT * FROM crm_messages WHERE contact_id = ? AND draft = 0 ORDER BY at, id', id).slice(-40);
/** Reads a conversation: details into their fields, tags on their rules, and a suggested answer. */
export async function readChat(contactId, { answer = true } = {}) {
  const c = getC(contactId); const defs = fields().filter((f) => f.ai); const tags = all("SELECT s.* FROM crm_stages s WHERE s.tag != '' AND s.ai_tag = 1 AND s.rule != ''"); const co = getSetting('company', {}); const about = getSetting('crm_about', '');
  const kind = { text: 'text', number: 'a number', date: 'a date as YYYY-MM-DD', yes: 'yes or no' };
  const r = await ask({ effort: 'low', system: `You look after the first messages of customers for ${co.name || 'a contractor'}. From the conversation, fill in the details the customer gave, choose the tags whose rule is met, and write the next answer to the customer. The answer is friendly, short and in the customer's language. It uses only the facts in ABOUT US. Never give a price, promise a time or confirm an appointment: say that the office will confirm it. If something dangerous is described, such as a burning smell or a shock, tell them to switch off the power and call us or the emergency number. Ask for at most one missing detail at a time, only from the ones marked "ask".`,
    text: `TODAY: ${localDay()}\n\nABOUT US\n${about || 'Nothing written yet. Say that someone will get back to them.'}\n\nDETAILS\n${defs.map((f) => `- ${f.key}: ${f.label}, ${f.type === 'choice' ? `exactly one of: ${f.options.join(' | ')}` : kind[f.type]}${c.fields[f.key] !== undefined ? ` (known: ${c.fields[f.key]})` : f.ask ? ' (ask)' : ''}`).join('\n')}\n\nTAGS\n${tags.map((t) => `- ${t.tag}: ${t.rule}`).join('\n')}\n\nCONVERSATION with ${c.name || 'the customer'}\n${thread(c.id).map((m) => `${m.direction === 'in' ? 'Customer' : 'Us'} (${m.at.slice(0, 16)}): ${m.body}`).join('\n\n')}`,
    schema: S.obj({ details: S.list(S.obj({ key: S.str, value: S.str })), name: S.str, phone: S.str, email: S.str, address: S.str, tags: S.list(S.str), answer: S.str }) });
  const v = { ...c.fields }; const filled = []; for (const d of r.details) { const f = defs.find((x) => x.key === d.key); const x = f && fit(f, d.value); if (x !== null && x !== undefined && v[f.key] !== x) { v[f.key] = x; filled.push(f.label); } }
  const f = { fields: JSON.stringify(v) }; for (const k of ['name', 'phone', 'address']) if (!c[k] && r[k]) f[k] = r[k].slice(0, 200); if (!c.email && EMAIL.test(r.email) && !one('SELECT 1 x FROM crm_contacts WHERE email = ?', r.email)) f.email = r.email;
  update('crm_contacts', c.id, f, Object.keys(f)); const ok = r.tags.filter((t) => tags.some((x) => x.tag === t)); for (const t of tags.filter((x) => ok.includes(x.tag)).sort((a, b) => a.sort - b.sort)) applyTag(c.id, t.tag, 'Claude');
  run('DELETE FROM crm_messages WHERE contact_id = ? AND draft = 1', c.id); if (answer && r.answer.trim()) insert('crm_messages', { contact_id: c.id, direction: 'out', channel: 'Draft', body: r.answer.trim().slice(0, 4000), at: nowIso(), is_read: 1, draft: 1 }); return { filled, tags: ok, answer: r.answer.trim() };
}
crm.post('/crm/contacts/:id/read', h(async (req) => { if (!thread(req.params.id).length) throw bad('There is no message to read yet'); return readChat(Number(req.params.id)); }));
/** Something a customer said on the phone, in a text message or anywhere else, or what we answered there. */
crm.post('/crm/contacts/:id/log', h((req) => { const c = getC(req.params.id); const body = String(req.body.body || '').trim(); if (!body) throw bad('Write the message first'); insert('crm_messages', { contact_id: c.id, direction: req.body.direction === 'out' ? 'out' : 'in', channel: String(req.body.channel || 'Note').slice(0, 30), body: body.slice(0, 10_000), at: nowIso(), is_read: 1 }); return { ok: true }; }));
crm.post('/crm/contacts/:id/send', h(async (req) => {
  const c = getC(req.params.id); const body = String(req.body.body || '').trim(); if (!body) throw bad('Write the message first'); const last = one("SELECT channel, message_id FROM crm_messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1", c.id); let test = false;
  // On the web chat the customer sees the answer on their page; otherwise it goes by email.
  if (last?.channel === 'Web chat' && c.chat) insert('crm_messages', { contact_id: c.id, direction: 'out', channel: 'Web chat', body: body.slice(0, 10_000), at: nowIso(), is_read: 1 });
  else { if (!c.email) throw bad('This customer has no email address. Call them, and write the answer down here'); const r = await sendOut({ project_id: 0, kind: 'crm', ref_id: c.id, mailbox_id: req.body.mailbox_id, to: c.email, subject: String(req.body.subject || '').trim() || `Your enquiry with ${getSetting('company', {}).name || 'us'}`, body }); test = r.test; insert('crm_messages', { contact_id: c.id, direction: 'out', channel: r.test ? 'Email (test, not sent)' : 'Email', body: body.slice(0, 10_000), at: nowIso(), is_read: 1 }); }
  run('DELETE FROM crm_messages WHERE contact_id = ? AND draft = 1', c.id); return { test };
}));
/** Mail from a known customer lands in their conversation. Called by the mail reader. */
export function fileCustomerMail({ from, body, date, messageId }) { const c = one("SELECT id FROM crm_contacts WHERE email = ? AND email != ''", from); if (!c || (messageId && one('SELECT 1 x FROM crm_messages WHERE message_id = ?', messageId))) return false; insert('crm_messages', { contact_id: c.id, direction: 'in', channel: 'Email', body: body.slice(0, 10_000), at: date, message_id: messageId }); if (classifyReply({ body }) === 'do_not_contact') blockEmail(from, 'Asked to be removed'); return true; }

/** A conversation from the enquiry page. Claude reads it when it is on, and answers by itself only when that is switched on too. */
export async function webMessage(contactId, body) {
  insert('crm_messages', { contact_id: contactId, direction: 'in', channel: 'Web chat', body, at: nowIso() }); if (!one('SELECT 1 x FROM crm_deals WHERE contact_id = ?', contactId)) applyTag(contactId, 'new_enquiry', 'Web page');
  // A cap for the day, so a stranger cannot run up a bill.
  const day = localDay(); const used = getSetting('crm_ai_used', { day: '', n: 0 }); const n = used.day === day ? used.n : 0; if (!aiReady() || n >= 200) return; setSetting('crm_ai_used', { day, n: n + 1 });
  const last = one('SELECT MAX(id) n FROM crm_messages WHERE contact_id = ? AND direction = ?', contactId, 'in').n; const r = await readChat(contactId); if (!getSetting('crm_answer', false) || !r.answer) return;
  // The customer wrote again in the meantime: that message gets its own answer.
  if (one('SELECT MAX(id) n FROM crm_messages WHERE contact_id = ? AND direction = ?', contactId, 'in').n !== last) return;
  run('DELETE FROM crm_messages WHERE contact_id = ? AND draft = 1', contactId); insert('crm_messages', { contact_id: contactId, direction: 'out', channel: 'Web chat', body: r.answer, at: nowIso(), is_read: 1 });
}
/** One message to everyone in a stage, each with their own details filled in. */
const fill = (t, c, d) => t.replace(/\{\{\s*(\w+)(?:\|([^}]*))?\s*\}\}/g, (_, k, alt) => { const v = { first_name: c.name.split(' ')[0], name: c.name, company: c.company, job: d.title, value: d.value ? money(d.value) : '', ...c.fields }[k]; return v === undefined || v === '' ? alt ?? '' : v === true ? 'yes' : String(v); });
const reach = (id) => all("SELECT d.id deal_id FROM crm_deals d JOIN crm_contacts c ON c.id = d.contact_id WHERE d.stage_id = ? AND c.email != '' AND c.email NOT IN (SELECT email FROM blocklist) GROUP BY c.id", id).map((x) => { const d = getD(x.deal_id); return { d, c: getC(d.contact_id) }; });
crm.post('/crm/stages/:id/message', h(async (req) => {
  const s = stage(req.params.id); const { subject = '', body = '', confirm } = req.body; const list = reach(s.id); if (!subject.trim() || !body.trim()) throw bad('Write a subject and a message'); if (!list.length) throw bad(`Nobody in "${s.name}" has an email address`);
  if (confirm === undefined) return { count: list.length, skipped: all('SELECT 1 x FROM crm_deals WHERE stage_id = ?', s.id).length - list.length, sample: { to: list[0].c.email, subject: fill(subject, list[0].c, list[0].d), body: fill(body, list[0].c, list[0].d) } };
  if (confirm !== list.length) throw bad(`The list changed: ${list.length} customers are in it now. Check it again`); let sent = 0; let test = false; const failed = [];
  for (const { c, d } of list) { const text = fill(body, c, d); try { const r = await sendOut({ project_id: 0, kind: 'crm', ref_id: c.id, mailbox_id: req.body.mailbox_id, to: c.email, subject: fill(subject, c, d), body: `${text}\n\nIf you would rather not hear from us, reply with "remove".` }); test = r.test; insert('crm_messages', { contact_id: c.id, direction: 'out', channel: r.test ? 'Email (test, not sent)' : 'Email', body: text, at: nowIso(), is_read: 1 }); log(d.id, 'Follow-up sent'); sent++; } catch (e) { failed.push(`${c.name || c.email}: ${e.message}`); if (failed.length > 2) break; } }
  return { sent, test, failed };
}));

// ---------- Supplier quotes, as a board ----------
export const SUPPLY = ['To ask', 'Asked', 'Quotes in', 'Ready to choose', 'Ordered'];
function supplies(projects) {
  return projects.flatMap((p) => all('SELECT * FROM packages WHERE project_id = ? ORDER BY sort, id', p.id).map((k) => {
    const v = one("SELECT COUNT(*) asked, SUM(status = 'declined') declined, SUM(status IN ('queued','in_progress')) open FROM vendors WHERE package_id = ?", k.id); const contacted = one('SELECT COUNT(*) n FROM vendors WHERE package_id = ? AND current_step > 0', k.id).n; const cmp = comparePackage(k); const best = cmp.columns.length ? cmp.columns.reduce((a, b) => (b.leveled < a.leveled ? b : a)) : null;
    const order = one("SELECT number, status FROM purchase_orders WHERE package_id = ? AND status NOT IN ('Draft','Cancelled') LIMIT 1", k.id); const n = cmp.columns.length; const today = localDay();
    const at = order ? 4 : n >= 3 || (n && !v.open) ? 3 : n ? 2 : contacted ? 1 : 0;
    const next = ['Choose suppliers and send the request', `${v.open || 0} still to answer`, `${n} quote${n === 1 ? '' : 's'}, ${v.open || 0} still to answer`, `Compare ${n} quote${n === 1 ? '' : 's'} and choose`, order ? `${order.number}: ${order.status}` : ''][at];
    return { id: k.id, project_id: p.id, project: p.name, client: p.client, name: k.name, items: cmp.rows.length, due: k.quote_due, late: at < 3 && !!k.quote_due && k.quote_due < today, asked: v.asked, quotes: n, declined: v.declined || 0, best: best && { company: best.company, total: best.leveled, complete: !best.missing.length }, stage: at, next };
  }));
}
crm.get('/crm/supplies', h(async () => ({ stages: SUPPLY, list: supplies((await nexus('/projects')).filter((p) => p.status !== 'lost')) })));
