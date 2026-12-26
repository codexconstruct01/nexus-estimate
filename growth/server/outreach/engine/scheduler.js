// Campaign sending engine: picks due leads, rotates mailboxes within their
// limits, renders the step and sends it. Runs on an interval from index.js.
import crypto from 'node:crypto';
import { all, one, run, insert, json } from '../db.js';
import { config } from '../config.js';
import { signId } from '../lib/security.js';
import { sendMail } from '../lib/mailer.js';
import { leadVars, render, pickVariant, toHtmlBody, addTracking, htmlToText } from '../lib/template.js';
import { recordEvent, dispatch } from '../lib/events.js';
import { applyLoamBlock, handleBounce } from './inbound.js';
import { checkDnc } from '../lib/loam.js';
import { hooks } from '../../nexus.js';

const startOfUtcDay = () => new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').toISOString();

/** Local weekday (0=Sun) and minutes since midnight in a timezone. */
export function localClock(tz, date = new Date()) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date);
  } catch {
    return localClock('UTC', date);
  }
  const get = t => parts.find(p => p.type === t)?.value;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

const toMinutes = hhmm => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0); };

export function inSendWindow(c, date = new Date()) {
  const { day, minutes } = localClock(c.timezone, date);
  return json(c.send_days, [1, 2, 3, 4, 5]).includes(day) && minutes >= toMinutes(c.send_start) && minutes < toMinutes(c.send_end);
}

export function sentToday(mailboxId) {
  return one("SELECT COUNT(*) n FROM ul_messages WHERE mailbox_id = ? AND direction = 'out' AND sent_at >= ?", mailboxId, startOfUtcDay()).n + hooks.alsoSent(mailboxId);
}

function mailboxAvailable(mb, now) {
  if (!mb || mb.status !== 'active') return false;
  if (sentToday(mb.id) >= mb.daily_limit) return false;
  if (mb.provider === 'sandbox') return true;
  const last = Math.max(Date.parse(mb.last_sent_at ?? 0) || 0, Date.parse(hooks.lastSent(mb.id) ?? 0) || 0);
  if (now - last < mb.min_gap_minutes * 60_000) return false;
  return true;
}

/** Inbox rotation: least-used available mailbox in the campaign. */
function pickMailbox(campaignId, preferredId, now) {
  const boxes = all(`SELECT m.* FROM ul_mailboxes m JOIN ul_campaign_mailboxes cm ON cm.mailbox_id = m.id WHERE cm.campaign_id = ?`, campaignId);
  // Follow-ups stay on the mailbox that started the thread.
  if (preferredId) {
    const p = boxes.find(b => b.id === preferredId);
    if (p) return mailboxAvailable(p, now) ? p : null;
  }
  return boxes.filter(b => mailboxAvailable(b, now)).sort((a, b) => sentToday(a.id) - sentToday(b.id))[0] || null;
}

function isBlocked(workspaceId, email) {
  const domain = email.split('@')[1];
  return Boolean(one('SELECT 1 FROM ul_blocklist WHERE workspace_id = ? AND (value = ? OR value = ? OR value = ?)',
    workspaceId, email, domain, '@' + domain));
}

export async function sendStep(campaign, cl, now = Date.now()) {
  const lead = one('SELECT * FROM ul_leads_view WHERE id = ?', cl.lead_id);
  const steps = all('SELECT * FROM ul_campaign_steps WHERE campaign_id = ? ORDER BY position', campaign.id);
  const step = steps[cl.current_step];
  if (!step) { run("UPDATE ul_campaign_leads SET status = 'completed' WHERE id = ?", cl.id); return 'completed'; }
  if (lead.status !== 'active' || isBlocked(campaign.workspace_id, lead.email)) {
    run("UPDATE ul_campaign_leads SET status = 'stopped' WHERE id = ?", cl.id); return 'skipped';
  }
  const mb = pickMailbox(campaign.id, cl.mailbox_id, now);
  if (!mb) return 'no_mailbox';

  const variant = pickVariant(json(step.variants, []));
  if (!variant) return 'no_variant';

  // Loam has the last word.
  if (checkDnc(lead.email)) { applyLoamBlock(campaign.workspace_id, lead.email); return 'skipped'; }

  const vars = { ...leadVars(lead), sender_name: mb.from_name || mb.email.split('@')[0], sender_email: mb.email };
  const isFollowUp = cl.current_step > 0 && cl.thread_message_id;
  let subject = render(variant.subject, vars).trim();
  if (!subject && isFollowUp) subject = cl.thread_subject?.startsWith('Re:') ? cl.thread_subject : `Re: ${cl.thread_subject || ''}`;
  let body = render(variant.body, vars);
  if (mb.signature) body += `\n\n${mb.signature}`;

  const trackingId = crypto.randomBytes(10).toString('hex');
  let html = toHtmlBody(body);
  html = addTracking(html, trackingId, {
    opens: campaign.track_opens && !campaign.plain_text, clicks: campaign.track_clicks && !campaign.plain_text,
    unsubscribe: campaign.unsubscribe_link,
  });
  const text = htmlToText(html.replace(/<img[^>]+>/g, ''));

  // Claimed before the mail leaves: after a crash this contact is stopped, never written to twice.
  if (!run("UPDATE ul_campaign_leads SET status = 'sending' WHERE id = ? AND status = ?", cl.id, cl.status).changes) return 'skipped';
  let messageId;
  try {
    ({ messageId } = await sendMail(mb, {
      to: lead.email, subject, html: campaign.plain_text ? undefined : html, text,
      inReplyTo: isFollowUp ? cl.thread_message_id : undefined,
      references: isFollowUp ? cl.thread_message_id : undefined,
      headers: campaign.unsubscribe_link && hooks.isPublic() ? { 'List-Unsubscribe': `<${config.publicUrl}/u/${signId(trackingId)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : { 'List-Unsubscribe': `<mailto:${mb.email}?subject=remove>` },
    }));
  } catch (e) {
    run("UPDATE ul_mailboxes SET last_error = ?, status = CASE WHEN ? THEN 'error' ELSE status END WHERE id = ?",
      e.message, /auth|login|credential|535/i.test(e.message) ? 1 : 0, mb.id);
    if (e.responseCode >= 550 && e.responseCode <= 553 && /RCPT/i.test(e.command || '')) { run('UPDATE ul_campaign_leads SET status = ? WHERE id = ?', cl.status, cl.id); handleBounce({ id: null, workspace_id: campaign.workspace_id, campaign_id: campaign.id, lead_id: lead.id }, e.message); return 'bounced'; }
    // Tried again in an hour, at the same step.
    run("UPDATE ul_campaign_leads SET status = 'in_progress', next_send_at = ? WHERE id = ?", new Date(now + 3_600_000).toISOString(), cl.id);
    return 'error';
  }

  const sentAt = new Date(now).toISOString();
  const msgId = insert('ul_messages', {
    workspace_id: campaign.workspace_id, campaign_id: campaign.id, lead_id: lead.id, mailbox_id: mb.id,
    step_id: step.id, variant_id: variant.id, direction: 'out', message_id: messageId,
    in_reply_to: isFollowUp ? cl.thread_message_id : null, subject, body_html: html, body_text: text,
    from_addr: mb.email, to_addr: lead.email, sent_at: sentAt, tracking_id: trackingId, is_read: 1,
  });
  run('UPDATE ul_mailboxes SET last_sent_at = ?, last_error = NULL WHERE id = ?', sentAt, mb.id);
  run('INSERT INTO ul_credits (workspace_id, emails_sent_total) VALUES (?, 1) ON CONFLICT(workspace_id) DO UPDATE SET emails_sent_total = emails_sent_total + 1', campaign.workspace_id);
  // Lead-finder credits accrue with sending volume: one per three emails.
  run('UPDATE ul_credits SET prospect_credits = prospect_credits + 1 WHERE workspace_id = ? AND emails_sent_total % 3 = 0', campaign.workspace_id);

  const next = steps[cl.current_step + 1];
  run(`UPDATE ul_campaign_leads SET status = ?, current_step = current_step + 1, next_send_at = ?, mailbox_id = ?,
       thread_message_id = COALESCE(thread_message_id, ?), thread_subject = COALESCE(thread_subject, ?) WHERE id = ?`,
    next ? 'in_progress' : 'completed', next ? new Date(now + next.delay_days * 86_400_000).toISOString() : null,
    mb.id, messageId, subject, cl.id);
  recordEvent({ workspace_id: campaign.workspace_id, campaign_id: campaign.id, lead_id: lead.id, message_id: msgId,
    type: 'sent', meta: { step: cl.current_step + 1, variant: variant.id, mailbox: mb.email } });
  return 'sent';
}

let running = false;
export async function tick(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    for (const c of all("SELECT * FROM ul_campaigns WHERE status = 'active'")) {
      if (!inSendWindow(c, new Date(now))) continue;
      const startedToday = one(`SELECT COUNT(*) n FROM ul_events WHERE campaign_id = ? AND type = 'sent'
        AND json_extract(meta, '$.step') = 1 AND created_at >= ?`, c.id, startOfUtcDay().replace('T', ' ').slice(0, 19)).n;
      const nowIsoStr = new Date(now).toISOString();
      const followUps = all(`SELECT * FROM ul_campaign_leads WHERE campaign_id = ? AND status = 'in_progress'
        AND next_send_at <= ? ORDER BY next_send_at LIMIT 50`, c.id, nowIsoStr);
      const fresh = all(`SELECT * FROM ul_campaign_leads WHERE campaign_id = ? AND status = 'queued'
        ORDER BY id LIMIT ?`, c.id, Math.max(0, Math.min(50, c.max_new_leads_per_day - startedToday)));
      for (const cl of [...followUps, ...fresh]) {
        const r = await sendStep(c, cl, now);
        if (r === 'no_mailbox') break;
      }
      const left = one("SELECT COUNT(*) n FROM ul_campaign_leads WHERE campaign_id = ? AND status IN ('queued','in_progress')", c.id).n;
      if (left === 0 && one('SELECT COUNT(*) n FROM ul_campaign_leads WHERE campaign_id = ?', c.id).n > 0) {
        run("UPDATE ul_campaigns SET status = 'completed' WHERE id = ?", c.id);
        dispatch(c.workspace_id, 'campaign.completed', { campaign_id: c.id }).catch(() => {});
      }
    }
  } catch (e) {
    console.error('[scheduler]', e);
  } finally {
    running = false;
  }
}
