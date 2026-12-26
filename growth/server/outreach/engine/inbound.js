// Shared handling for replies and bounces, whether they came from IMAP or the sandbox simulator.
import { one, run, insert, nowIso } from '../db.js';
import { recordEvent, dispatch } from '../lib/events.js';
import { classifyReply } from '../lib/ai.js';
import { textToHtml } from '../lib/template.js';
import { checkDnc, pushDnc } from '../lib/loam.js';
import { HttpError } from '../routes/util.js';
import { replied } from '../../nexus.js';

const POSITIVE = ['interested', 'meeting_request', 'information_request'];

function findOriginal(mailbox, { inReplyTo, references = [], from }) {
  for (const id of [inReplyTo, ...references].filter(Boolean)) {
    const m = one("SELECT * FROM ul_messages WHERE message_id = ? AND direction = 'out'", id);
    if (m) return m;
  }
  // Fall back to the last email this mailbox sent to that address.
  return one(`SELECT m.* FROM ul_messages m JOIN ul_leads_view l ON l.id = m.lead_id
    WHERE m.mailbox_id = ? AND m.direction = 'out' AND l.email = ? ORDER BY m.sent_at DESC LIMIT 1`, mailbox.id, from);
}

export async function handleReply(mailbox, mail) {
  const original = findOriginal(mailbox, mail);
  if (!original?.lead_id) return null;
  if (mail.messageId && one('SELECT id FROM ul_messages WHERE message_id = ?', mail.messageId)) return null;

  const { category, sentiment, summary } = await classifyReply({ subject: mail.subject, body: mail.text });
  const msgId = insert('ul_messages', {
    workspace_id: original.workspace_id, campaign_id: original.campaign_id, lead_id: original.lead_id,
    mailbox_id: mailbox.id, direction: 'in', message_id: mail.messageId, in_reply_to: mail.inReplyTo || original.message_id,
    subject: mail.subject, body_text: mail.text, body_html: mail.html || textToHtml(mail.text),
    from_addr: mail.from, to_addr: mailbox.email, sent_at: mail.date || nowIso(), category,
  });
  recordEvent({ workspace_id: original.workspace_id, campaign_id: original.campaign_id, lead_id: original.lead_id,
    message_id: msgId, type: 'reply', meta: { category, sentiment, summary } });

  const campaign = original.campaign_id && one('SELECT * FROM ul_campaigns WHERE id = ?', original.campaign_id);
  if (campaign && category !== 'out_of_office' && campaign.stop_on_reply) {
    run("UPDATE ul_campaign_leads SET status = 'replied' WHERE campaign_id = ? AND lead_id = ?", campaign.id, original.lead_id);
  }
  if (category === 'do_not_contact') unsubscribeLead(original.workspace_id, original.lead_id, 'reply');
  if (POSITIVE.includes(category)) ensureDeal(original.workspace_id, original.lead_id);
  replied(original, mail, category);
  return msgId;
}

export function handleBounce(original, reason = 'bounced') {
  if (!original?.lead_id) return;
  run("UPDATE ul_leads SET status = 'bounced' WHERE id = ?", original.lead_id);
  run("UPDATE ul_campaign_leads SET status = 'bounced' WHERE lead_id = ? AND status IN ('queued','in_progress')", original.lead_id);
  recordEvent({ workspace_id: original.workspace_id, campaign_id: original.campaign_id, lead_id: original.lead_id,
    message_id: original.id, type: 'bounce', meta: { reason } });
}

function markUnsubscribed(workspaceId, lead, source) {
  run("UPDATE ul_leads SET status = 'unsubscribed' WHERE id = ?", lead.id);
  run("UPDATE ul_campaign_leads SET status = 'unsubscribed' WHERE lead_id = ? AND status IN ('queued','in_progress','replied')", lead.id);
  run('INSERT OR IGNORE INTO ul_blocklist (workspace_id, value) VALUES (?, ?)', workspaceId, lead.email);
  recordEvent({ workspace_id: workspaceId, lead_id: lead.id, type: 'unsubscribe', meta: { source } });
}

export function unsubscribeLead(workspaceId, leadId, source) {
  const lead = one('SELECT * FROM ul_leads_view WHERE id = ? AND workspace_id = ?', leadId, workspaceId);
  if (!lead) return;
  markUnsubscribed(workspaceId, lead, source);
  pushDnc(lead.email, 'unsubscribe');
}

/** Mirrors a block Loam reported. Local only: Loam already has the entry. */
export function applyLoamBlock(workspaceId, email) {
  const lead = one('SELECT * FROM ul_leads_view WHERE workspace_id = ? AND email = ?', workspaceId, email);
  if (lead) markUnsubscribed(workspaceId, lead, 'loam');
  else run('INSERT OR IGNORE INTO ul_blocklist (workspace_id, value) VALUES (?, ?)', workspaceId, email);
}

/** The Loam check for a send someone is waiting on: refuses with a clear error. */
export function assertSendAllowed(workspaceId, email) {
  const reason = checkDnc(email);
  if (reason) {
    applyLoamBlock(workspaceId, email);
    throw new HttpError(409, `Nothing was sent: ${email} is on the do-not-contact list (${reason}).`);
  }
}

export function ensureDeal(workspaceId, leadId) {
  if (one('SELECT id FROM ul_deals WHERE workspace_id = ? AND lead_id = ?', workspaceId, leadId)) return;
  const stage = one('SELECT id FROM ul_deal_stages WHERE workspace_id = ? ORDER BY position LIMIT 1', workspaceId);
  const lead = one('SELECT * FROM ul_leads_view WHERE id = ?', leadId);
  insert('ul_deals', { workspace_id: workspaceId, lead_id: leadId, stage_id: stage?.id ?? null,
    title: lead.company || [lead.first_name, lead.last_name].filter(Boolean).join(' ') || lead.email });
  dispatch(workspaceId, 'deal.stage_changed', { lead_id: leadId, stage_id: stage?.id }).catch(() => {});
}
