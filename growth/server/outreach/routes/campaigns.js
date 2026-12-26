// Campaigns: sequence steps with A/B variants, schedule, mailboxes, leads, analytics.
import { Router } from 'express5';
import crypto from 'node:crypto';
import { one, all, run, insert, update, tx, json, nowIso } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { leadVars, render, toHtmlBody } from '../lib/template.js';
import { sendMail } from '../lib/mailer.js';
import { screenLeads } from '../lib/loam.js';
import { assertSendAllowed } from '../engine/inbound.js';
import { wrap, bad, owned, bool, pageArgs } from './util.js';

export const campaigns = Router();
campaigns.use(requireAuth);

const SETTINGS = ['name', 'timezone', 'send_days', 'send_start', 'send_end', 'max_new_leads_per_day', 'stop_on_reply',
  'track_opens', 'track_clicks', 'plain_text', 'unsubscribe_link', 'ai_categorize', 'client_id'];

const count = (sql, ...p) => one(sql, ...p).n;

export function campaignStats(id) {
  const ev = t => count('SELECT COUNT(DISTINCT lead_id) n FROM ul_events WHERE campaign_id = ? AND type = ?', id, t);
  const leadsTotal = count('SELECT COUNT(*) n FROM ul_campaign_leads WHERE campaign_id = ?', id);
  const contacted = ev('sent');
  const s = {
    leads: leadsTotal, contacted,
    sent: count("SELECT COUNT(*) n FROM ul_events WHERE campaign_id = ? AND type = 'sent'", id),
    opened: ev('open'), clicked: ev('click'), replied: ev('reply'), bounced: ev('bounce'), unsubscribed: ev('unsubscribe'),
    positive: count(`SELECT COUNT(DISTINCT lead_id) n FROM ul_messages WHERE campaign_id = ? AND direction = 'in'
      AND category IN ('interested','meeting_request','information_request')`, id),
    completed: count("SELECT COUNT(*) n FROM ul_campaign_leads WHERE campaign_id = ? AND status = 'completed'", id),
    in_progress: count("SELECT COUNT(*) n FROM ul_campaign_leads WHERE campaign_id = ? AND status IN ('queued','in_progress')", id),
  };
  const pct = n => (contacted ? Math.round((n / contacted) * 1000) / 10 : 0);
  return { ...s, open_rate: pct(s.opened), click_rate: pct(s.clicked), reply_rate: pct(s.replied), bounce_rate: pct(s.bounced), positive_rate: pct(s.positive) };
}

const hydrate = c => ({ ...c, send_days: json(c.send_days, [1, 2, 3, 4, 5]) });
const getCampaign = req => owned(one('SELECT * FROM ul_campaigns WHERE id = ?', req.params.id), req, 'Campaign');
const steps = id => all('SELECT * FROM ul_campaign_steps WHERE campaign_id = ? ORDER BY position', id).map(s => ({ ...s, variants: json(s.variants, []) }));

campaigns.get('/campaigns', (req, res) => {
  const rows = all(`SELECT c.*, cl.name client_name FROM ul_campaigns c LEFT JOIN ul_clients cl ON cl.id = c.client_id
    WHERE c.workspace_id = ? ${req.query.client_id ? 'AND c.client_id = ?' : ''} ORDER BY c.id DESC`, req.ws, ...(req.query.client_id ? [req.query.client_id] : []));
  res.json(rows.map(c => ({ ...hydrate(c), stats: campaignStats(c.id),
    steps: count('SELECT COUNT(*) n FROM ul_campaign_steps WHERE campaign_id = ?', c.id),
    mailboxes: count('SELECT COUNT(*) n FROM ul_campaign_mailboxes WHERE campaign_id = ?', c.id) })));
});

const newVariant = (subject = '', body = '') => ({ id: crypto.randomBytes(4).toString('hex'), subject, body, weight: 1, enabled: true });

campaigns.post('/campaigns', wrap(async (req, res) => {
  const id = insert('ul_campaigns', { workspace_id: req.ws, name: req.body.name || 'Untitled campaign', client_id: req.body.client_id || null,
    timezone: req.body.timezone || 'UTC' });
  insert('ul_campaign_steps', { campaign_id: id, position: 0, delay_days: 0, variants: JSON.stringify([newVariant('Quick question, {{first_name|there}}',
    'Hi {{first_name|there}},\n\n[Write in one or two sentences why you contact {{company|them}} and what you do.]\n\nWorth a quick chat next week?\n\n{{sender_name}}')]) });
  insert('ul_campaign_steps', { campaign_id: id, position: 1, delay_days: 3, variants: JSON.stringify([newVariant('',
    'Hi {{first_name|there}}, just floating this back to the top of your inbox. Any thoughts?\n\n{{sender_name}}')]) });
  res.json(hydrate(one('SELECT * FROM ul_campaigns WHERE id = ?', id)));
}));

campaigns.get('/campaigns/:id', wrap(async (req, res) => {
  const c = getCampaign(req);
  res.json({
    ...hydrate(c), steps: steps(c.id), stats: campaignStats(c.id),
    mailbox_ids: all('SELECT mailbox_id FROM ul_campaign_mailboxes WHERE campaign_id = ?', c.id).map(r => r.mailbox_id),
  });
}));

campaigns.patch('/campaigns/:id', wrap(async (req, res) => {
  const c = getCampaign(req);
  const f = { ...req.body };
  if (f.send_days) f.send_days = JSON.stringify(f.send_days);
  for (const k of ['stop_on_reply', 'track_opens', 'track_clicks', 'plain_text', 'unsubscribe_link', 'ai_categorize']) if (k in f) f[k] = bool(f[k]);
  if (f.client_id === '') f.client_id = null;
  update('ul_campaigns', c.id, f, SETTINGS);
  res.json(hydrate(one('SELECT * FROM ul_campaigns WHERE id = ?', c.id)));
}));

campaigns.put('/campaigns/:id/steps', wrap(async (req, res) => {
  const c = getCampaign(req);
  const input = req.body.steps || [];
  if (!input.length) throw bad('A campaign needs at least one step');
  tx(() => {
    run('DELETE FROM ul_campaign_steps WHERE campaign_id = ?', c.id);
    input.forEach((s, i) => {
      const variants = (s.variants || []).map(v => ({ ...newVariant(), ...v, id: v.id || newVariant().id }));
      if (!variants.length) throw bad(`Step ${i + 1} has no email`);
      if (i === 0 && !variants.every(v => v.subject?.trim())) throw bad('The first email needs a subject line');
      insert('ul_campaign_steps', { campaign_id: c.id, position: i, delay_days: i === 0 ? 0 : Math.max(0, Number(s.delay_days) || 0), variants: JSON.stringify(variants) });
    });
  });
  res.json(steps(c.id));
}));

campaigns.put('/campaigns/:id/mailboxes', wrap(async (req, res) => {
  const c = getCampaign(req);
  tx(() => {
    run('DELETE FROM ul_campaign_mailboxes WHERE campaign_id = ?', c.id);
    for (const id of req.body.mailbox_ids || []) {
      if (one('SELECT id FROM ul_mailboxes WHERE id = ? AND workspace_id = ?', id, req.ws)) run('INSERT INTO ul_campaign_mailboxes VALUES (?, ?)', c.id, id);
    }
  });
  res.json({ ok: true });
}));

campaigns.get('/campaigns/:id/leads', wrap(async (req, res) => {
  const c = getCampaign(req);
  const { limit, offset } = pageArgs(req.query);
  const filter = req.query.status ? 'AND cl.status = ?' : '';
  const p = req.query.status ? [req.query.status] : [];
  res.json({
    total: count(`SELECT COUNT(*) n FROM ul_campaign_leads cl WHERE campaign_id = ? ${filter}`, c.id, ...p),
    leads: all(`SELECT cl.*, l.email, l.first_name, l.last_name, l.company, l.sios_contact_id, m.email mailbox_email,
      (SELECT COUNT(*) FROM ul_messages x WHERE x.lead_id = l.id AND x.campaign_id = cl.campaign_id AND x.opened_at IS NOT NULL) opens,
      (SELECT category FROM ul_messages x WHERE x.lead_id = l.id AND x.campaign_id = cl.campaign_id AND x.direction = 'in' ORDER BY id DESC LIMIT 1) reply_category
      FROM ul_campaign_leads cl JOIN ul_leads_view l ON l.id = cl.lead_id LEFT JOIN ul_mailboxes m ON m.id = cl.mailbox_id
      WHERE cl.campaign_id = ? ${filter} ORDER BY cl.id LIMIT ? OFFSET ?`, c.id, ...p, limit, offset),
  });
}));

campaigns.post('/campaigns/:id/leads', wrap(async (req, res) => {
  const c = getCampaign(req);
  let ids = req.body.lead_ids || [];
  if (req.body.list_id) ids = ids.concat(all('SELECT id FROM ul_leads_view WHERE list_id = ? AND workspace_id = ?', req.body.list_id, req.ws).map(r => r.id));
  const refused = screenLeads(ids.map(id => one('SELECT id, email FROM ul_leads_view WHERE id = ? AND workspace_id = ?', id, req.ws)).filter(Boolean));
  let added = 0, skipped = 0;
  tx(() => {
    for (const id of ids) {
      const lead = one("SELECT id FROM ul_leads_view WHERE id = ? AND workspace_id = ? AND status = 'active'", id, req.ws);
      // Skip leads already active in another campaign unless explicitly allowed.
      const busy = !req.body.allow_duplicates && one(`SELECT 1 FROM ul_campaign_leads WHERE lead_id = ? AND campaign_id != ?
        AND status IN ('queued','in_progress')`, id, c.id);
      if (!lead || busy || refused.has(lead.id)) { skipped++; continue; }
      added += Number(run('INSERT OR IGNORE INTO ul_campaign_leads (campaign_id, lead_id) VALUES (?, ?)', c.id, id).changes);
    }
  });
  res.json({ added, skipped, skipped_emails: [...refused.values()] });
}));

campaigns.post('/campaigns/:id/leads/remove', wrap(async (req, res) => {
  const c = getCampaign(req);
  for (const id of req.body.lead_ids || []) run('DELETE FROM ul_campaign_leads WHERE campaign_id = ? AND lead_id = ?', c.id, id);
  res.json({ ok: true });
}));

campaigns.post('/campaigns/:id/status', wrap(async (req, res) => {
  const c = getCampaign(req);
  const { status } = req.body;
  if (!['active', 'paused', 'draft'].includes(status)) throw bad('Invalid status');
  if (status === 'active') {
    const problems = [];
    if (!count('SELECT COUNT(*) n FROM ul_campaign_mailboxes WHERE campaign_id = ?', c.id)) problems.push('add at least one sending mailbox');
    if (!count('SELECT COUNT(*) n FROM ul_campaign_leads WHERE campaign_id = ?', c.id)) problems.push('add leads');
    if (!count('SELECT COUNT(*) n FROM ul_campaign_steps WHERE campaign_id = ?', c.id)) problems.push('write at least one email');
    if (steps(c.id).some(s => s.variants.some(v => v.enabled !== false && /\[[A-Z][^\]]{8,}\]/.test(`${v.subject} ${v.body}`)))) problems.push('replace the notes in [square brackets] with your own text');
    if (problems.length) throw bad(`Before launching: ${problems.join(', ')}`);
  }
  run('UPDATE ul_campaigns SET status = ?, started_at = COALESCE(started_at, CASE WHEN ? = \'active\' THEN ? END) WHERE id = ?', status, status, nowIso(), c.id);
  res.json(hydrate(one('SELECT * FROM ul_campaigns WHERE id = ?', c.id)));
}));

campaigns.post('/campaigns/:id/duplicate', wrap(async (req, res) => {
  const c = getCampaign(req);
  const { id: _, status, started_at, created_at, ...rest } = c;
  const newId = insert('ul_campaigns', { ...rest, name: `${c.name} (copy)` });
  for (const s of all('SELECT * FROM ul_campaign_steps WHERE campaign_id = ?', c.id)) insert('ul_campaign_steps', { campaign_id: newId, position: s.position, delay_days: s.delay_days, variants: s.variants });
  for (const m of all('SELECT * FROM ul_campaign_mailboxes WHERE campaign_id = ?', c.id)) run('INSERT INTO ul_campaign_mailboxes VALUES (?, ?)', newId, m.mailbox_id);
  res.json({ id: newId });
}));

campaigns.delete('/campaigns/:id', wrap(async (req, res) => {
  getCampaign(req);
  run('DELETE FROM ul_campaigns WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

campaigns.get('/campaigns/:id/analytics', wrap(async (req, res) => {
  const c = getCampaign(req);
  const perVariant = all(`SELECT step_id, variant_id, COUNT(*) sent, SUM(opened_at IS NOT NULL) opened, SUM(clicked_at IS NOT NULL) clicked,
    SUM(EXISTS (SELECT 1 FROM ul_messages r WHERE r.direction = 'in' AND r.in_reply_to = m.message_id)) replied
    FROM ul_messages m WHERE campaign_id = ? AND direction = 'out' GROUP BY step_id, variant_id`, c.id);
  const st = steps(c.id).map((s, i) => ({
    step: i + 1, delay_days: s.delay_days,
    variants: s.variants.map((v, j) => ({ label: String.fromCharCode(65 + j), subject: v.subject, ...(perVariant.find(p => p.step_id === s.id && p.variant_id === v.id) || { sent: 0, opened: 0, clicked: 0, replied: 0 }) })),
  }));
  const daily = all(`SELECT substr(created_at, 1, 10) day, SUM(type='sent') sent, SUM(type='open') opened, SUM(type='click') clicked,
    SUM(type='reply') replied, SUM(type='bounce') bounced FROM ul_events WHERE campaign_id = ? AND created_at >= datetime('now','-30 days')
    GROUP BY day ORDER BY day`, c.id);
  const categories = all(`SELECT category, COUNT(*) n FROM ul_messages WHERE campaign_id = ? AND direction = 'in' GROUP BY category`, c.id);
  const mailboxes = all(`SELECT mb.email, COUNT(m.id) sent, SUM(m.opened_at IS NOT NULL) opened FROM ul_messages m JOIN ul_mailboxes mb ON mb.id = m.mailbox_id
    WHERE m.campaign_id = ? AND m.direction = 'out' GROUP BY mb.id ORDER BY sent DESC`, c.id);
  res.json({ stats: campaignStats(c.id), steps: st, daily, categories, mailboxes });
}));

// Preview a step rendered for a real lead, and send a test to yourself.
campaigns.post('/campaigns/:id/preview', wrap(async (req, res) => {
  const c = getCampaign(req);
  const lead = req.body.lead_id ? owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.body.lead_id), req, 'Lead')
    : one('SELECT l.* FROM ul_campaign_leads cl JOIN ul_leads_view l ON l.id = cl.lead_id WHERE cl.campaign_id = ? LIMIT 1', c.id)
    || { email: 'jane@example.com', first_name: 'Jane', last_name: 'Doe', company: 'Acme Inc', title: 'Head of Sales' };
  const vars = { ...leadVars(lead), sender_name: 'You' };
  res.json({ lead, subject: render(req.body.subject || '', vars), html: toHtmlBody(render(req.body.body || '', vars)) });
}));

campaigns.post('/campaigns/:id/test-email', wrap(async (req, res) => {
  getCampaign(req);
  const mb = owned(one('SELECT * FROM ul_mailboxes WHERE id = ?', req.body.mailbox_id), req, 'Mailbox');
  const vars = { first_name: 'Test', company: 'Your Company', sender_name: mb.from_name || mb.email };
  const to = req.body.to || req.user.email;
  for (const addr of String(to).split(/[,;]/).map(a => a.trim()).filter(Boolean)) assertSendAllowed(req.ws, addr);
  await sendMail(mb, { to, subject: `[TEST] ${render(req.body.subject || '(no subject)', vars)}`, html: toHtmlBody(render(req.body.body || '', vars)) });
  res.json({ ok: true, sandbox: mb.provider === 'sandbox' });
}));
