// Analytics overview, AI writer, deliverability tools, lead finder, dialer.
import { Router } from 'express5';
import { one, all, run, insert, json } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { writeEmail, suggestReply, classifyReply } from '../lib/ai.js';
import { spamCheck } from '../lib/template.js';
import { checkDomain } from '../lib/deliverability.js';
import { placeCall, dialerProvider } from '../adapters/dialer.js';
import { recordEvent } from '../lib/events.js';
import { importLeads } from './leads.js';
import { healthScore } from '../engine/warmup.js';
import { wrap, bad, owned, pageArgs } from './util.js';

export const tools = Router();
tools.use(requireAuth);

tools.get('/analytics/overview', (req, res) => {
  const days = Math.min(180, Number(req.query.days) || 30);
  const since = `-${days} days`;
  const cnt = (type, distinct = false) => one(`SELECT COUNT(${distinct ? 'DISTINCT lead_id' : '*'}) n FROM ul_events
    WHERE workspace_id = ? AND type = ? AND created_at >= datetime('now', ?)`, req.ws, type, since).n;
  const contacted = cnt('sent', true);
  const totals = { sent: cnt('sent'), contacted, opened: cnt('open', true), clicked: cnt('click', true), replied: cnt('reply', true), bounced: cnt('bounce', true), unsubscribed: cnt('unsubscribe', true) };
  const positive = one(`SELECT COUNT(DISTINCT lead_id) n FROM ul_messages WHERE workspace_id = ? AND direction = 'in'
    AND category IN ('interested','meeting_request','information_request') AND sent_at >= datetime('now', ?)`, req.ws, since).n;
  const rate = n => (contacted ? Math.round((n / contacted) * 1000) / 10 : 0);
  res.json({
    totals: { ...totals, positive, open_rate: rate(totals.opened), reply_rate: rate(totals.replied), bounce_rate: rate(totals.bounced), positive_rate: rate(positive) },
    daily: all(`SELECT substr(created_at,1,10) day, SUM(type='sent') sent, SUM(type='open') opened, SUM(type='reply') replied, SUM(type='bounce') bounced
      FROM ul_events WHERE workspace_id = ? AND created_at >= datetime('now', ?) GROUP BY day ORDER BY day`, req.ws, since),
    categories: all(`SELECT category, COUNT(*) n FROM ul_messages WHERE workspace_id = ? AND direction = 'in' AND sent_at >= datetime('now', ?) GROUP BY category ORDER BY n DESC`, req.ws, since),
    campaigns: all("SELECT status, COUNT(*) n FROM ul_campaigns WHERE workspace_id = ? GROUP BY status", req.ws),
    mailboxes: all('SELECT id, email, status, warmup_enabled FROM ul_mailboxes WHERE workspace_id = ?', req.ws).map(m => ({ ...m, health: healthScore(m.id) })),
    pipeline: all(`SELECT s.name, s.color, COUNT(d.id) deals, COALESCE(SUM(d.value),0) value FROM ul_deal_stages s
      LEFT JOIN ul_deals d ON d.stage_id = s.id WHERE s.workspace_id = ? GROUP BY s.id ORDER BY s.position`, req.ws),
    tasks_due: one("SELECT COUNT(*) n FROM ul_tasks WHERE workspace_id = ? AND done = 0 AND due_at <= datetime('now', '+1 day')", req.ws).n,
  });
});

// ---- AI ----
tools.post('/ai/write', wrap(async (req, res) => res.json(await writeEmail(req.body))));
tools.post('/ai/reply', wrap(async (req, res) => {
  const lead = owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.body.lead_id), req, 'Lead');
  const thread = all('SELECT direction, body_text FROM ul_messages WHERE lead_id = ? ORDER BY sent_at', lead.id);
  res.json(await suggestReply({ thread, goal: req.body.goal }));
}));
tools.post('/ai/classify', wrap(async (req, res) => res.json(await classifyReply(req.body))));

// ---- Deliverability ----
tools.post('/tools/spam-check', (req, res) => res.json(spamCheck(req.body.subject, req.body.body)));
tools.post('/tools/domain-check', wrap(async (req, res) => {
  if (!req.body.domain) throw bad('Enter a domain or email');
  res.json(await checkDomain(req.body.domain));
}));

// ---- Lead finder (prospect database) ----
const PROSPECT_FILTERS = { title: 'title LIKE ?', company: 'company LIKE ?', industry: 'industry = ?', country: 'country = ?',
  seniority: 'seniority = ?', department: 'department = ?' };

function prospectQuery(q) {
  const where = ['1=1'], p = [];
  for (const [k, clause] of Object.entries(PROSPECT_FILTERS)) {
    if (!q[k]) continue;
    where.push(clause); p.push(clause.includes('LIKE') ? `%${q[k]}%` : q[k]);
  }
  if (q.min_employees) where.push('employees >= ?'), p.push(Number(q.min_employees));
  if (q.max_employees) where.push('employees <= ?'), p.push(Number(q.max_employees));
  if (q.signal) where.push('signals LIKE ?'), p.push(`%${q.signal}%`);
  if (q.verified_only === '1' || q.verified_only === true) where.push('email_verified = 1');
  return { sql: where.join(' AND '), p };
}

tools.get('/prospects/facets', (req, res) => {
  const f = col => all(`SELECT ${col} v, COUNT(*) n FROM ul_prospects GROUP BY ${col} ORDER BY n DESC LIMIT 40`).map(r => r.v);
  res.json({ industry: f('industry'), country: f('country'), seniority: f('seniority'), department: f('department'),
    signals: ['hiring_sales', 'recent_funding', 'new_executive', 'tech_change', 'website_visit', 'expanding'] });
});

tools.get('/prospects', (req, res) => {
  const { sql, p } = prospectQuery(req.query);
  const { limit, offset } = pageArgs(req.query);
  res.json({
    total: one(`SELECT COUNT(*) n FROM ul_prospects WHERE ${sql}`, ...p).n,
    credits: one('SELECT prospect_credits FROM ul_credits WHERE workspace_id = ?', req.ws)?.prospect_credits ?? 0,
    // Emails stay masked until a credit is spent to export the prospect.
    prospects: all(`SELECT * FROM ul_prospects WHERE ${sql} ORDER BY id LIMIT ? OFFSET ?`, ...p, limit, offset).map(r => ({
      ...r, email: r.email.replace(/^(.).*(@.*)$/, '$1•••••$2'), phone: r.phone ? r.phone.slice(0, -4) + '••••' : null, signals: json(r.signals, []),
    })),
  });
});

tools.post('/prospects/export', wrap(async (req, res) => {
  const ids = (req.body.ids || []).slice(0, 1000);
  const credits = one('SELECT prospect_credits FROM ul_credits WHERE workspace_id = ?', req.ws)?.prospect_credits ?? 0;
  if (ids.length > credits) throw bad(`Not enough credits: ${ids.length} needed, ${credits} available. You earn 1 credit per 3 emails sent.`);
  const rows = ids.map(id => one('SELECT * FROM ul_prospects WHERE id = ?', id)).filter(Boolean);
  let listId = req.body.list_id || null;
  if (!listId) listId = insert('ul_lead_lists', { workspace_id: req.ws, name: req.body.list_name || `Lead finder ${new Date().toISOString().slice(0, 10)}` });
  const stats = importLeads(req.ws, rows.map(r => ({ email: r.email, first_name: r.first_name, last_name: r.last_name, company: r.company,
    title: r.title, website: r.domain, phone: r.phone, location: `${r.city}, ${r.country}`, industry: r.industry, seniority: r.seniority })), listId);
  run('UPDATE ul_credits SET prospect_credits = prospect_credits - ? WHERE workspace_id = ?', stats.created, req.ws);
  res.json({ list_id: listId, created: stats.created, updated: stats.updated, credits_used: stats.created });
}));

// ---- Dialer ----
tools.get('/calls', (req, res) => res.json({
  provider: dialerProvider(),
  calls: all(`SELECT c.*, l.first_name, l.last_name, l.company, l.email FROM ul_calls c LEFT JOIN ul_leads_view l ON l.id = c.lead_id
    WHERE c.workspace_id = ? ORDER BY c.id DESC LIMIT 200`, req.ws),
  queue: all(`SELECT id, first_name, last_name, company, title, phone, email, sios_contact_id FROM ul_leads_view WHERE workspace_id = ? AND phone IS NOT NULL AND phone != ''
    AND status = 'active' AND id NOT IN (SELECT lead_id FROM ul_calls WHERE lead_id IS NOT NULL AND created_at >= datetime('now','-1 day')) LIMIT 100`, req.ws),
}));

tools.post('/calls', wrap(async (req, res) => {
  const lead = owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.body.lead_id), req, 'Lead');
  if (!lead.phone) throw bad('This lead has no phone number');
  const r = await placeCall({ to: lead.phone, bridgeTo: req.body.bridge_to });
  const id = insert('ul_calls', { workspace_id: req.ws, lead_id: lead.id, phone: lead.phone, status: r.status, duration: r.duration || 0,
    disposition: r.disposition || null, provider: r.provider });
  if (r.status === 'completed') recordEvent({ workspace_id: req.ws, lead_id: lead.id, type: 'call.completed', meta: { call_id: id, disposition: r.disposition } });
  res.json(one('SELECT * FROM ul_calls WHERE id = ?', id));
}));

tools.patch('/calls/:id', wrap(async (req, res) => {
  const c = owned(one('SELECT * FROM ul_calls WHERE id = ?', req.params.id), req, 'Call');
  const f = ['disposition', 'notes', 'transcript', 'summary'].filter(k => k in req.body);
  for (const k of f) run(`UPDATE ul_calls SET ${k} = ? WHERE id = ?`, req.body[k], c.id);
  res.json(one('SELECT * FROM ul_calls WHERE id = ?', c.id));
}));
