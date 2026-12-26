// Sends what is due, inside the send window and each mailbox's limits. From Loam (server/outreach/engine/scheduler.js).
// Changed here: a row is marked "sending" before the mail leaves, so a crash can never send the same email twice; a failed
// address is retried three times, not forever; and nothing is sent when the project cannot be read or its bid date has passed.
import { all, one, run, insert, json } from '../db.js';
import { sendMail, isTest } from '../lib/mailer.js';
import { render, pickVariant, textToHtml } from '../lib/template.js';
import { varsFor, signatureFor, FOOTER, stepsOf, rulesOf, listCsv, safeName } from '../lib/rfq.js';
import { getProject } from '../lib/nexus.js';
import { callTasks, recordBounce } from './inbound.js';
import { advance, flowOf } from './flow.js';
import { rampLimit } from './warmup.js';
import { trackedHtml } from './tracking.js';
import { publicUrl, token } from '../lib/links.js';
import { link } from '../lib/growthlink.js';

/** Local date, weekday (0 = Sunday) and minutes since midnight in a time zone. */
export function localClock(tz, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return { ymd: `${get('year')}-${get('month')}-${get('day')}`, day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday').slice(0, 3)), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}
const toMinutes = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
export function inSendWindow(c, date = new Date()) {
  const { day, minutes } = localClock(c.timezone, date);
  return json(c.send_days, [1, 2, 3, 4, 5]).includes(day) && minutes >= toMinutes(c.send_start) && minutes < toMinutes(c.send_end);
}

const dayAgo = (now) => new Date(now - 86_400_000).toISOString();
/** Emails this desk sent in the last 24 hours: mail providers count a rolling day, not a calendar one. */
export const sentHere = (mailboxId, now = Date.now()) => one("SELECT COUNT(*) n FROM messages WHERE mailbox_id = ? AND direction = 'out' AND sent_at >= ?", mailboxId, dayAgo(now)).n
  + one('SELECT COUNT(*) n FROM outbox WHERE mailbox_id = ? AND sent_at >= ?', mailboxId, dayAgo(now)).n;
/** The same, with what Growth's campaigns sent from this mailbox. */
export const sentLastDay = (mailboxId, now = Date.now()) => sentHere(mailboxId, now) + link.sentThere(mailboxId, dayAgo(now));

function available(mb, now) {
  if (!mb || mb.status !== 'active' || sentLastDay(mb.id, now) >= rampLimit(mb, now)) return false;
  // Test mailboxes have nobody to be polite to, so a rehearsal does not take hours.
  const last = Math.max(Date.parse(mb.last_sent_at ?? 0) || 0, Date.parse(link.lastSent(mb.id) ?? 0) || 0);
  return isTest(mb) || now - last >= mb.min_gap_seconds * 1000;
}
/** The least-used free mailbox; follow-ups stay on the one that started the thread. */
function pickMailbox(campaignId, preferredId, now) {
  const boxes = all('SELECT m.* FROM mailboxes m JOIN campaign_mailboxes cm ON cm.mailbox_id = m.id WHERE cm.campaign_id = ?', campaignId);
  if (preferredId) {
    const p = boxes.find((b) => b.id === preferredId);
    if (p) return available(p, now) ? p : null;
  }
  return boxes.filter((b) => available(b, now)).sort((a, b) => sentLastDay(a.id, now) - sentLastDay(b.id, now))[0] || null;
}

/** `flow` is set when the workflow canvas decides: { step: which email, next: the step after it }. */
export async function sendStep(campaign, vendor, project, now = Date.now(), flow = null) {
  const steps = stepsOf(campaign.id);
  const at = flow ? flow.step : vendor.current_step;
  const step = steps[at];
  if (!step) { run("UPDATE vendors SET status = 'completed', next_send_at = NULL WHERE id = ?", vendor.id); return 'completed'; }
  const supplier = one('SELECT * FROM suppliers WHERE id = ?', vendor.supplier_id);
  if (supplier.status !== 'active' || link.blocked(supplier.email)) {
    run("UPDATE vendors SET status = 'stopped', reason = ?, next_send_at = NULL WHERE id = ?", `Supplier is ${supplier.status === 'active' ? 'on the do-not-contact list' : supplier.status}`, vendor.id);
    return 'skipped';
  }
  const mb = pickMailbox(campaign.id, vendor.mailbox_id, now);
  if (!mb) return 'no_mailbox';
  const variant = pickVariant(step.variants);
  if (!variant) return 'no_variant';

  const pkg = one('SELECT * FROM packages WHERE id = ?', vendor.package_id);
  const vars = varsFor({ supplier, pkg, project, campaign, mailbox: mb });
  const followUp = (flow || vendor.current_step > 0) && vendor.thread_message_id;
  let subject = render(variant.subject, vars).replace(/\s+/g, ' ').trim();
  if (!subject) subject = followUp ? `Re: ${String(vendor.thread_subject || '').replace(/^Re:\s*/i, '')}` : `Quote request: ${pkg.name}`;
  const sig = signatureFor(mb);
  const body = `${render(variant.body, vars).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()}\n\n${sig ? `${sig}\n\n` : ''}${FOOTER}`;

  // Claimed before anything leaves. Found in this state after a crash, the row goes to a person, not back in the queue.
  if (!run("UPDATE vendors SET status = 'sending' WHERE id = ? AND status = ?", vendor.id, vendor.status).changes) return 'skipped';
  // Nothing is tracked on a test run: no email leaves, so nobody can open it.
  const track = campaign.track && publicUrl() && !isTest(mb) ? token(12) : null;
  const tracked = track ? trackedHtml(body, track) : null;
  const oneClick = track ? { 'List-Unsubscribe': `<mailto:${mb.email}?subject=remove>, <${publicUrl()}/u/${track}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : { 'List-Unsubscribe': `<mailto:${mb.email}?subject=remove>` };
  let messageId;
  try {
    ({ messageId } = await sendMail(mb, {
      to: supplier.email, subject, text: body, html: tracked?.html ?? textToHtml(body),
      inReplyTo: followUp ? vendor.thread_message_id : undefined, references: followUp ? vendor.thread_message_id : undefined,
      attachments: !followUp && vendor.current_step === 0 && campaign.attach_list ? [{ filename: `${safeName(pkg.name)} - material list.csv`, content: listCsv(pkg), contentType: 'text/csv' }] : undefined,
      headers: oneClick,
    }));
  } catch (e) {
    const recipientRefused = e.responseCode >= 550 && e.responseCode <= 553 && /RCPT/i.test(e.command || '');
    const login = /EAUTH/.test(e.code || '') || e.responseCode === 535;
    run('UPDATE mailboxes SET last_error = ?, status = CASE WHEN ? THEN \'error\' ELSE status END WHERE id = ?', e.message, login, mb.id);
    link.trouble(mb.id, e.message, login);
    if (recipientRefused) {
      run('UPDATE vendors SET status = ?, mailbox_id = ? WHERE id = ?', vendor.status, mb.id, vendor.id);
      recordBounce({ vendor_id: vendor.id, mailbox_id: mb.id }, e.message);
      return 'bounced';
    }
    const attempts = vendor.attempts + (login ? 0 : 1);
    if (attempts >= 3) run("UPDATE vendors SET status = 'error', reason = ?, attempts = ? WHERE id = ?", e.message.slice(0, 200), attempts, vendor.id);
    else run('UPDATE vendors SET status = ?, attempts = ?, next_send_at = ? WHERE id = ?', vendor.status, attempts, new Date(now + 15 * 60_000).toISOString(), vendor.id);
    return 'error';
  }

  const sentAt = new Date(now).toISOString();
  insert('messages', { vendor_id: vendor.id, mailbox_id: mb.id, step: at + 1, variant_id: variant.id, direction: 'out', track, links: JSON.stringify(tracked?.links ?? []), message_id: messageId,
    in_reply_to: followUp ? vendor.thread_message_id : null, subject, body, from_addr: mb.email, to_addr: supplier.email, sent_at: sentAt, is_read: 1, test: isTest(mb) });
  run('UPDATE mailboxes SET last_sent_at = ?, last_error = NULL WHERE id = ?', sentAt, mb.id);
  if (flow) {
    run(`UPDATE vendors SET status = 'in_progress', reason = '', attempts = 0, current_step = current_step + 1, next_send_at = ?, node = ?, mailbox_id = ?,
      thread_message_id = COALESCE(thread_message_id, ?), thread_subject = COALESCE(thread_subject, ?) WHERE id = ?`, sentAt, flow.next ?? '', mb.id, messageId, subject, vendor.id);
    return 'sent';
  }
  const next = steps[vendor.current_step + 1];
  run(`UPDATE vendors SET status = ?, reason = '', attempts = 0, current_step = current_step + 1, next_send_at = ?, mailbox_id = ?,
    thread_message_id = COALESCE(thread_message_id, ?), thread_subject = COALESCE(thread_subject, ?) WHERE id = ?`,
  next ? 'in_progress' : 'completed', next ? new Date(now + next.delay_days * 86_400_000).toISOString() : null, mb.id, messageId, subject, vendor.id);
  return 'sent';
}

/** Rows left in "sending" by a crash: the email may or may not have left, so a person decides. Run once at start. */
export const recoverInterrupted = () => run("UPDATE vendors SET status = 'error', reason = 'Nexus closed while this email was being sent. Check your Sent folder before resuming.' WHERE status = 'sending'");

export const pastBidDate = (c, project, now) => Boolean(rulesOf(c).stop_on_bid_date && project.bid_due && localClock(c.timezone, new Date(now)).ymd > project.bid_due);

/** Sends the next email of one supplier, by the straight list or by the workflow canvas. */
export function moveOn(c, v, project, now = Date.now(), opt) {
  if (!flowOf(c)) return sendStep(c, v, project, now);
  return advance(c, v.id, project, now, (step, next) => sendStep(c, one('SELECT * FROM vendors WHERE id = ?', v.id), project, now, { step, next }), opt);
}

let running = false;
export async function tick(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    for (const c of all("SELECT * FROM campaigns WHERE status = 'active'")) {
      let project;
      try { project = await getProject(c.project_id); } catch (e) {
        // Deleted project: stop for good. API down: try again next time.
        if (e.status === 404) run("UPDATE campaigns SET status = 'paused' WHERE id = ?", c.id);
        continue;
      }
      if (pastBidDate(c, project, now)) {
        run("UPDATE vendors SET status = 'stopped', reason = 'Bid date passed', next_send_at = NULL WHERE campaign_id = ? AND status IN ('queued','in_progress')", c.id);
        run("UPDATE campaigns SET status = 'completed' WHERE id = ?", c.id);
        continue;
      }
      if (!inSendWindow(c, new Date(now))) continue;
      const iso = new Date(now).toISOString();
      const started = one("SELECT COUNT(*) n FROM (SELECT MIN(m.sent_at) first FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.campaign_id = ? AND m.direction = 'out' GROUP BY v.id) WHERE first >= ?", c.id, dayAgo(now)).n;
      const due = [
        ...all("SELECT id FROM vendors WHERE campaign_id = ? AND status = 'in_progress' AND next_send_at <= ? ORDER BY next_send_at LIMIT 50", c.id, iso),
        ...all("SELECT id FROM vendors WHERE campaign_id = ? AND status = 'queued' AND (next_send_at IS NULL OR next_send_at <= ?) ORDER BY id LIMIT ?", c.id, iso, Math.max(0, Math.min(50, c.max_new_per_day - started))),
      ];
      for (const { id } of due) {
        // Read again each time: the user may have paused the campaign, or a reply may have stopped this vendor, since the list was made.
        if (one('SELECT status FROM campaigns WHERE id = ?', c.id)?.status !== 'active') break;
        const v = one("SELECT * FROM vendors WHERE id = ? AND status IN ('queued','in_progress')", id);
        if (v) await moveOn(c, v, project, now);
      }
    }
    callTasks();
  } catch (e) { console.error('[desk] scheduler', e); } finally { running = false; }
}
