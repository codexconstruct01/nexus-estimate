// Master inbox (all replies across campaigns and mailboxes) and the deal pipeline CRM.
import { Router } from 'express5';
import { one, all, run, insert, update, nowIso } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { sendMail } from '../lib/mailer.js';
import { textToHtml } from '../lib/template.js';
import { dispatch, recordEvent } from '../lib/events.js';
import { CATEGORIES } from '../lib/ai.js';
import { unsubscribeLead, ensureDeal, assertSendAllowed } from '../engine/inbound.js';
import { wrap, bad, owned, pageArgs } from './util.js';

export const inbox = Router();
inbox.use(requireAuth);

inbox.get('/inbox', (req, res) => {
  const { category, campaign_id, mailbox_id, client_id, q, view = 'inbox' } = req.query;
  const { limit, offset } = pageArgs(req.query);
  const where = ["m.workspace_id = ?", "m.direction = 'in'"];
  const p = [req.ws];
  if (view === 'archived') where.push('m.is_archived = 1');
  else where.push('m.is_archived = 0');
  if (view === 'unread') where.push('m.is_read = 0');
  if (view === 'snoozed') where.push('m.snooze_until > ?'), p.push(nowIso());
  else where.push('(m.snooze_until IS NULL OR m.snooze_until <= ?)'), p.push(nowIso());
  if (view === 'mine') where.push('m.assigned_to = ?'), p.push(req.user.id);
  if (category) where.push('m.category = ?'), p.push(category);
  if (campaign_id) where.push('m.campaign_id = ?'), p.push(campaign_id);
  if (mailbox_id) where.push('m.mailbox_id = ?'), p.push(mailbox_id);
  if (client_id) where.push('c.client_id = ?'), p.push(client_id);
  if (q) where.push('(m.subject LIKE ? OR m.body_text LIKE ? OR l.email LIKE ? OR l.company LIKE ?)'), p.push(...Array(4).fill(`%${q}%`));
  // One row per lead thread: the latest inbound message.
  const sql = `FROM ul_messages m JOIN ul_leads_view l ON l.id = m.lead_id LEFT JOIN ul_campaigns c ON c.id = m.campaign_id
    LEFT JOIN ul_mailboxes mb ON mb.id = m.mailbox_id WHERE ${where.join(' AND ')}
    AND m.id = (SELECT MAX(id) FROM ul_messages x WHERE x.lead_id = m.lead_id AND x.direction = 'in')`;
  res.json({
    total: one(`SELECT COUNT(*) n ${sql}`, ...p).n,
    categories: CATEGORIES,
    counts: Object.fromEntries(all(`SELECT category, COUNT(DISTINCT lead_id) n FROM ul_messages WHERE workspace_id = ? AND direction = 'in' AND is_archived = 0 GROUP BY category`, req.ws).map(r => [r.category, r.n])),
    unread: one("SELECT COUNT(DISTINCT lead_id) n FROM ul_messages WHERE workspace_id = ? AND direction = 'in' AND is_read = 0 AND is_archived = 0", req.ws).n,
    threads: all(`SELECT m.id, m.lead_id, m.subject, substr(m.body_text, 1, 180) snippet, m.sent_at, m.category, m.is_read, m.assigned_to,
      m.snooze_until, l.email, l.first_name, l.last_name, l.company, l.sios_contact_id, c.name campaign_name, c.id campaign_id, mb.email mailbox_email
      ${sql} ORDER BY m.sent_at DESC LIMIT ? OFFSET ?`, ...p, limit, offset),
  });
});

inbox.get('/inbox/thread/:leadId', wrap(async (req, res) => {
  const lead = owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.params.leadId), req, 'Lead');
  const messages = all(`SELECT m.*, mb.email mailbox_email FROM ul_messages m LEFT JOIN ul_mailboxes mb ON mb.id = m.mailbox_id
    WHERE m.lead_id = ? ORDER BY m.sent_at`, lead.id);
  run("UPDATE ul_messages SET is_read = 1 WHERE lead_id = ? AND direction = 'in'", lead.id);
  res.json({
    lead, messages,
    notes: all('SELECT n.*, u.name author FROM ul_notes n LEFT JOIN ul_users u ON u.id = n.user_id WHERE lead_id = ? ORDER BY n.id DESC', lead.id),
    deal: one('SELECT * FROM ul_deals WHERE lead_id = ?', lead.id),
    members: all('SELECT u.id, u.name, u.email FROM ul_users u JOIN ul_memberships m ON m.user_id = u.id WHERE m.workspace_id = ?', req.ws),
  });
}));

inbox.post('/inbox/thread/:leadId/reply', wrap(async (req, res) => {
  const lead = owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.params.leadId), req, 'Lead');
  const last = one('SELECT * FROM ul_messages WHERE lead_id = ? ORDER BY sent_at DESC LIMIT 1', lead.id);
  if (!last) throw bad('No conversation to reply to');
  const mb = owned(one('SELECT * FROM ul_mailboxes WHERE id = ?', req.body.mailbox_id || last.mailbox_id), req, 'Mailbox');
  if (!req.body.body?.trim()) throw bad('Reply is empty');
  assertSendAllowed(req.ws, lead.email);
  const subject = last.subject?.startsWith('Re:') ? last.subject : `Re: ${last.subject || ''}`;
  const html = textToHtml(req.body.body) + (mb.signature ? `<br><br>${textToHtml(mb.signature)}` : '');
  const refs = all('SELECT message_id FROM ul_messages WHERE lead_id = ? AND message_id IS NOT NULL ORDER BY sent_at', lead.id).map(r => r.message_id);
  const { messageId } = await sendMail(mb, { to: lead.email, subject, html, text: req.body.body, inReplyTo: last.message_id, references: refs.join(' ') });
  insert('ul_messages', { workspace_id: req.ws, campaign_id: last.campaign_id, lead_id: lead.id, mailbox_id: mb.id, direction: 'out',
    message_id: messageId, in_reply_to: last.message_id, subject, body_html: html, body_text: req.body.body, from_addr: mb.email,
    to_addr: lead.email, sent_at: nowIso(), is_read: 1 });
  recordEvent({ workspace_id: req.ws, campaign_id: last.campaign_id, lead_id: lead.id, type: 'manual_reply', meta: { by: req.user.email } });
  res.json({ ok: true });
}));

// Bulk / single thread actions: category, read, archive, assign, snooze, unsubscribe.
inbox.post('/inbox/actions', wrap(async (req, res) => {
  const { lead_ids = [], action, value } = req.body;
  for (const leadId of lead_ids) {
    const lead = one('SELECT * FROM ul_leads_view WHERE id = ? AND workspace_id = ?', leadId, req.ws);
    if (!lead) continue;
    const latest = one("SELECT id FROM ul_messages WHERE lead_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1", leadId);
    switch (action) {
      case 'category':
        if (!CATEGORIES.includes(value)) throw bad('Unknown category');
        if (latest) run('UPDATE ul_messages SET category = ? WHERE id = ?', value, latest.id);
        if (['interested', 'meeting_request', 'information_request'].includes(value)) ensureDeal(req.ws, leadId);
        dispatch(req.ws, 'lead.category_updated', { lead_id: leadId, category: value }).catch(() => {});
        break;
      case 'read': run("UPDATE ul_messages SET is_read = ? WHERE lead_id = ? AND direction = 'in'", value ? 1 : 0, leadId); break;
      case 'archive': run("UPDATE ul_messages SET is_archived = ? WHERE lead_id = ? AND direction = 'in'", value ? 1 : 0, leadId); break;
      case 'assign': run("UPDATE ul_messages SET assigned_to = ? WHERE lead_id = ? AND direction = 'in'", value || null, leadId); break;
      case 'snooze': run("UPDATE ul_messages SET snooze_until = ? WHERE lead_id = ? AND direction = 'in'", value || null, leadId); break;
      case 'unsubscribe': unsubscribeLead(req.ws, leadId, 'inbox'); break;
      case 'stop': run("UPDATE ul_campaign_leads SET status = 'stopped' WHERE lead_id = ? AND status IN ('queued','in_progress')", leadId); break;
      default: throw bad('Unknown action');
    }
  }
  res.json({ ok: true });
}));

// ---- CRM pipeline ----
inbox.get('/crm', (req, res) => {
  const stages = all('SELECT * FROM ul_deal_stages WHERE workspace_id = ? ORDER BY position', req.ws);
  const deals = all(`SELECT d.*, l.email, l.first_name, l.last_name, l.company, l.title lead_title, l.sios_contact_id,
    (SELECT category FROM ul_messages m WHERE m.lead_id = d.lead_id AND m.direction = 'in' ORDER BY id DESC LIMIT 1) category,
    (SELECT MAX(sent_at) FROM ul_messages m WHERE m.lead_id = d.lead_id) last_activity
    FROM ul_deals d JOIN ul_leads_view l ON l.id = d.lead_id WHERE d.workspace_id = ? ORDER BY d.position, d.updated_at DESC`, req.ws);
  res.json({ stages, deals });
});

inbox.post('/crm/deals', wrap(async (req, res) => {
  owned(one('SELECT * FROM ul_leads_view WHERE id = ?', req.body.lead_id), req, 'Lead');
  ensureDeal(req.ws, req.body.lead_id);
  res.json(one('SELECT * FROM ul_deals WHERE lead_id = ?', req.body.lead_id));
}));

inbox.patch('/crm/deals/:id', wrap(async (req, res) => {
  const d = owned(one('SELECT * FROM ul_deals WHERE id = ?', req.params.id), req, 'Deal');
  if (req.body.stage_id && req.body.stage_id !== d.stage_id) {
    owned(one('SELECT * FROM ul_deal_stages WHERE id = ?', req.body.stage_id), req, 'Stage');
    dispatch(req.ws, 'deal.stage_changed', { deal_id: d.id, lead_id: d.lead_id, from: d.stage_id, to: req.body.stage_id }).catch(() => {});
  }
  update('ul_deals', d.id, { ...req.body, updated_at: nowIso() }, ['stage_id', 'title', 'value', 'position', 'updated_at']);
  res.json(one('SELECT * FROM ul_deals WHERE id = ?', d.id));
}));

inbox.delete('/crm/deals/:id', (req, res) => { run('DELETE FROM ul_deals WHERE id = ? AND workspace_id = ?', req.params.id, req.ws); res.json({ ok: true }); });

inbox.put('/crm/stages', wrap(async (req, res) => {
  const incoming = req.body.stages || [];
  const keep = new Set();
  incoming.forEach((s, i) => {
    if (s.id && one('SELECT id FROM ul_deal_stages WHERE id = ? AND workspace_id = ?', s.id, req.ws)) {
      run('UPDATE ul_deal_stages SET name = ?, color = ?, position = ? WHERE id = ?', s.name, s.color || '#64748b', i, s.id); keep.add(Number(s.id));
    } else keep.add(insert('ul_deal_stages', { workspace_id: req.ws, name: s.name, color: s.color || '#64748b', position: i }));
  });
  for (const s of all('SELECT id FROM ul_deal_stages WHERE workspace_id = ?', req.ws)) if (!keep.has(s.id)) run('DELETE FROM ul_deal_stages WHERE id = ?', s.id);
  res.json(all('SELECT * FROM ul_deal_stages WHERE workspace_id = ? ORDER BY position', req.ws));
}));
