// Leads, lists, CSV import/export, lead timeline, notes, tasks.
import { Router } from 'express5';
import { one, all, run, insert, tx, json } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { unsubscribeLead } from '../engine/inbound.js';
import { screenLeads } from '../lib/loam.js';
import { createLead, updateLead, EMAIL_RE } from '../lib/leads.js';
import { wrap, bad, owned, pageArgs } from './util.js';

export const leads = Router();
leads.use(requireAuth);

const STD = ['email', 'first_name', 'last_name', 'company', 'title', 'website', 'linkedin', 'phone', 'location'];
const ALIASES = {
  'e-mail': 'email', 'email address': 'email', 'first name': 'first_name', firstname: 'first_name', 'last name': 'last_name',
  lastname: 'last_name', 'company name': 'company', organization: 'company', 'job title': 'title', position: 'title',
  url: 'website', domain: 'website', 'linkedin url': 'linkedin', 'linkedin profile': 'linkedin', 'phone number': 'phone', city: 'location',
};

export function normalizeLead(row) {
  const out = { custom: {} };
  for (const [rawKey, value] of Object.entries(row || {})) {
    if (value == null || value === '') continue;
    const k = rawKey.trim().toLowerCase();
    if (k === 'sios_contact_id') { out.sios_contact_id = String(value).trim(); continue; }
    const key = STD.includes(k) ? k : ALIASES[k] || (STD.includes(k.replace(/\s+/g, '_')) ? k.replace(/\s+/g, '_') : null);
    if (key) out[key] = String(value).trim();
    else if (rawKey !== 'custom') out.custom[k.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')] = String(value).trim();
  }
  if (row?.custom && typeof row.custom === 'object') Object.assign(out.custom, row.custom);
  if (out.email) out.email = out.email.toLowerCase();
  return out;
}

/** Upserts leads into the workspace. Returns ids and counts. */
export function importLeads(ws, rows, listId = null) {
  const stats = { created: 0, updated: 0, invalid: 0, blocked: 0, ids: [] };
  tx(() => {
    for (const raw of rows) {
      const l = normalizeLead(raw);
      if (!EMAIL_RE.test(l.email || '')) { stats.invalid++; continue; }
      const domain = l.email.split('@')[1];
      if (one('SELECT 1 FROM ul_blocklist WHERE workspace_id = ? AND value IN (?, ?, ?)', ws, l.email, domain, '@' + domain)) { stats.blocked++; continue; }
      const existing = one('SELECT * FROM ul_leads_view WHERE workspace_id = ? AND email = ?', ws, l.email);
      if (existing) {
        const merged = { ...json(existing.custom, {}), ...l.custom };
        // The email is what matched, and a lead's person is never re-pointed: its contact id stays as it is.
        const { email, sios_contact_id, ...fields } = l;
        updateLead(existing, { ...fields, custom: JSON.stringify(merged), ...(listId ? { list_id: listId } : {}) });
        stats.updated++; stats.ids.push(existing.id);
      } else {
        stats.ids.push(createLead(ws, { ...l, list_id: listId }));
        stats.created++;
      }
    }
  });
  return stats;
}

const withCustom = l => ({ ...l, custom: json(l.custom, {}) });

leads.get('/lists', (req, res) => res.json(all(`SELECT l.*, (SELECT COUNT(*) FROM ul_leads_view x WHERE x.list_id = l.id) leads
  FROM ul_lead_lists l WHERE workspace_id = ? ORDER BY id DESC`, req.ws)));
leads.post('/lists', wrap(async (req, res) => {
  if (!req.body.name) throw bad('List name is required');
  res.json(one('SELECT * FROM ul_lead_lists WHERE id = ?', insert('ul_lead_lists', { workspace_id: req.ws, name: req.body.name })));
}));
leads.delete('/lists/:id', (req, res) => { run('DELETE FROM ul_lead_lists WHERE id = ? AND workspace_id = ?', req.params.id, req.ws); res.json({ ok: true }); });

leads.get('/leads', (req, res) => {
  const { q, status, list_id } = req.query;
  const { limit, offset } = pageArgs(req.query);
  const where = ['workspace_id = ?'];
  const p = [req.ws];
  if (q) { where.push("(email LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR company LIKE ?)"); p.push(...Array(4).fill(`%${q}%`)); }
  if (status) { where.push('status = ?'); p.push(status); }
  if (list_id) { where.push('list_id = ?'); p.push(list_id); }
  const total = one(`SELECT COUNT(*) n FROM ul_leads_view WHERE ${where.join(' AND ')}`, ...p).n;
  const rows = all(`SELECT * FROM ul_leads_view WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`, ...p, limit, offset);
  res.json({ total, leads: rows.map(withCustom) });
});

leads.post('/leads', wrap(async (req, res) => {
  const stats = importLeads(req.ws, [req.body], req.body.list_id || null);
  if (!stats.ids.length) throw bad(stats.blocked ? 'This email is on your blocklist' : 'Enter a valid email');
  res.json(withCustom(one('SELECT * FROM ul_leads_view WHERE id = ?', stats.ids[0])));
}));

leads.post('/leads/import', wrap(async (req, res) => {
  const { rows = [], list_id, list_name, campaign_id } = req.body;
  let listId = list_id || null;
  if (!listId && list_name) listId = insert('ul_lead_lists', { workspace_id: req.ws, name: list_name });
  const stats = importLeads(req.ws, rows, listId);
  let refused = new Map();
  if (campaign_id) {
    owned(one('SELECT * FROM ul_campaigns WHERE id = ?', campaign_id), req, 'Campaign');
    refused = screenLeads(stats.ids.map(id => one('SELECT id, email FROM ul_leads_view WHERE id = ?', id)));
    for (const id of stats.ids) if (!refused.has(id)) run('INSERT OR IGNORE INTO ul_campaign_leads (campaign_id, lead_id) VALUES (?, ?)', campaign_id, id);
  }
  const { ids, ...counts } = stats;
  res.json({ ...counts, list_id: listId, skipped: refused.size, skipped_emails: [...refused.values()] });
}));

leads.get('/leads/export.csv', (req, res) => {
  const rows = all('SELECT * FROM ul_leads_view WHERE workspace_id = ? ' + (req.query.list_id ? 'AND list_id = ?' : ''), req.ws, ...(req.query.list_id ? [req.query.list_id] : []));
  const customKeys = [...new Set(rows.flatMap(r => Object.keys(json(r.custom, {}))))];
  const cols = [...STD, 'status', ...customKeys];
  const esc = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [cols.join(','), ...rows.map(r => { const c = json(r.custom, {}); return cols.map(k => esc(k in r ? r[k] : c[k])).join(','); })];
  res.setHeader('content-type', 'text/csv');
  res.setHeader('content-disposition', 'attachment; filename="leads.csv"');
  res.send(lines.join('\n'));
});

leads.get('/leads/:id', wrap(async (req, res) => {
  const l = owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.params.id), req, 'Lead');
  res.json({
    lead: withCustom(l),
    campaigns: all(`SELECT c.id, c.name, cl.status, cl.current_step FROM ul_campaign_leads cl JOIN ul_campaigns c ON c.id = cl.campaign_id WHERE cl.lead_id = ?`, l.id),
    messages: all('SELECT id, direction, subject, body_text, sent_at, opened_at, clicked_at, category, from_addr, to_addr FROM ul_messages WHERE lead_id = ? ORDER BY sent_at', l.id),
    events: all('SELECT type, meta, created_at FROM ul_events WHERE lead_id = ? ORDER BY id DESC LIMIT 100', l.id).map(e => ({ ...e, meta: json(e.meta, {}) })),
    notes: all('SELECT n.*, u.name author FROM ul_notes n LEFT JOIN ul_users u ON u.id = n.user_id WHERE lead_id = ? ORDER BY n.id DESC', l.id),
    tasks: all('SELECT * FROM ul_tasks WHERE lead_id = ? ORDER BY done, due_at', l.id),
    calls: all('SELECT * FROM ul_calls WHERE lead_id = ? ORDER BY id DESC', l.id),
    deal: one('SELECT d.*, s.name stage FROM ul_deals d LEFT JOIN ul_deal_stages s ON s.id = d.stage_id WHERE d.lead_id = ?', l.id),
  });
}));

leads.patch('/leads/:id', wrap(async (req, res) => {
  const l = owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.params.id), req, 'Lead');
  const f = { ...req.body };
  if (f.custom) f.custom = JSON.stringify(f.custom);
  if (f.status === 'unsubscribed' && l.status !== 'unsubscribed') { unsubscribeLead(req.ws, l.id, 'manual'); delete f.status; }
  updateLead(l, f);
  res.json(withCustom(one('SELECT * FROM ul_leads_view WHERE id = ?', l.id)));
}));

leads.post('/leads/delete', (req, res) => {
  for (const id of req.body.ids || []) run('DELETE FROM ul_leads WHERE id = ? AND workspace_id = ?', id, req.ws);
  res.json({ ok: true });
});

leads.post('/leads/:id/notes', wrap(async (req, res) => {
  owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.params.id), req, 'Lead');
  if (!req.body.body) throw bad('Note is empty');
  insert('ul_notes', { workspace_id: req.ws, lead_id: req.params.id, user_id: req.user.id, body: req.body.body });
  res.json({ ok: true });
}));

leads.get('/tasks', (req, res) => res.json(all(`SELECT t.*, l.email, l.first_name, l.last_name, l.company FROM ul_tasks t
  LEFT JOIN ul_leads_view l ON l.id = t.lead_id WHERE t.workspace_id = ? ORDER BY t.done, t.due_at`, req.ws)));
leads.post('/tasks', wrap(async (req, res) => {
  if (!req.body.title) throw bad('Task title is required');
  if (req.body.lead_id) owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.body.lead_id), req, 'Lead');
  insert('ul_tasks', { workspace_id: req.ws, lead_id: req.body.lead_id || null, title: req.body.title, due_at: req.body.due_at || null });
  res.json({ ok: true });
}));
leads.patch('/tasks/:id', (req, res) => {
  run('UPDATE ul_tasks SET done = ? WHERE id = ? AND workspace_id = ?', req.body.done ? 1 : 0, req.params.id, req.ws);
  res.json({ ok: true });
});
