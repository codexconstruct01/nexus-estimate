// Replies and bounces, from IMAP, typed in by a person, or practised on a test mailbox.
// From Loam (server/outreach/engine/inbound.js), with the campaign's stop rules applied here.
import { one, all, run, insert, nowIso, tx } from '../db.js';
import { classifyReply } from '../lib/classify.js';
import { rulesOf } from '../lib/rfq.js';
import { announce } from '../lib/chat.js';
import { link } from '../lib/growthlink.js';

const LIVE = "('queued','in_progress','paused')";

export const campaignOf = (vendorId) => one('SELECT c.* FROM campaigns c JOIN vendors v ON v.campaign_id = c.id WHERE v.id = ?', vendorId);
export const stopVendor = (id, status, reason) => run(`UPDATE vendors SET status = ?, reason = ?, next_send_at = NULL WHERE id = ? AND status IN ${LIVE}`, status, reason, id);

function addTask(projectId, vendorId, kind, title) {
  if (!one('SELECT 1 x FROM tasks WHERE vendor_id = ? AND kind = ? AND done = 0', vendorId, kind)) insert('tasks', { project_id: projectId, vendor_id: vendorId, kind, title });
}

export function blockEmail(email, reason) {
  if (run('INSERT OR IGNORE INTO blocklist (email, reason) VALUES (?, ?)', email, reason).changes) link.block(email, reason);
  run("UPDATE suppliers SET status = 'do not contact' WHERE email = ?", email);
  run(`UPDATE vendors SET status = 'stopped', reason = 'Asked not to be contacted', next_send_at = NULL WHERE status IN ${LIVE} AND supplier_id IN (SELECT id FROM suppliers WHERE email = ?)`, email);
}

/** Applies what a category means for the follow-ups. Also used when a person corrects the category. */
export function applyCategory(vendorId, category) {
  const v = one('SELECT v.*, s.company, s.email, p.name package FROM vendors v JOIN suppliers s ON s.id = v.supplier_id JOIN packages p ON p.id = v.package_id WHERE v.id = ?', vendorId);
  const c = campaignOf(vendorId);
  const r = rulesOf(c);
  if (category === 'do_not_contact') return blockEmail(v.email, 'Asked to be removed');
  if (category === 'out_of_office') {
    if (r.pause_on_ooo && ['queued', 'in_progress'].includes(v.status) && v.current_step > 0) {
      const back = new Date(Date.now() + r.ooo_days * 86_400_000).toISOString();
      run('UPDATE vendors SET next_send_at = MAX(COALESCE(next_send_at, ?), ?), reason = ? WHERE id = ?', back, back, 'Out of office', vendorId);
    }
    return;
  }
  if (category === 'no_bid') { if (r.stop_on_no_bid) stopVendor(vendorId, 'declined', 'No bid'); return; }
  if (category === 'wrong_person') addTask(c.project_id, vendorId, 'contact', `${v.company}: add the right contact for ${v.package}`);
  if (category === 'question') addTask(c.project_id, vendorId, 'question', `${v.company}: answer their question about ${v.package}`);
  if (r.stop_on_reply) stopVendor(vendorId, 'replied', 'Replied');
  if (category === 'quote' && r.trade_quotes) checkTradeRule(c, v.package_id);
}

/** "Stop asking once a package has N quotes": counts entered quotes and replies marked as a quote, per supplier. */
export function checkTradeRule(c, packageId) {
  const r = rulesOf(c);
  if (!r.trade_quotes) return;
  const n = one(`SELECT COUNT(*) n FROM (SELECT supplier_id FROM quotes WHERE package_id = ? UNION
    SELECT v.supplier_id FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.package_id = ? AND m.direction = 'in' AND m.category = 'quote')`, packageId, packageId).n;
  if (n >= r.trade_quotes_n) run(`UPDATE vendors SET status = 'stopped', reason = ?, next_send_at = NULL WHERE campaign_id = ? AND package_id = ? AND status IN ${LIVE}`, `Enough quotes (${n})`, c.id, packageId);
}

/** The vendor thread an incoming email answers. */
export function findThread(mailboxId, { inReplyTo, references = [], from }) {
  for (const id of [inReplyTo, ...references].filter(Boolean)) {
    const m = one("SELECT * FROM messages WHERE message_id = ? AND direction = 'out' AND test = 0", id);
    if (m) return m;
  }
  // No thread headers: the last email this mailbox sent to that address.
  return from && one("SELECT * FROM messages WHERE mailbox_id = ? AND direction = 'out' AND test = 0 AND lower(to_addr) = lower(?) ORDER BY sent_at DESC LIMIT 1", mailboxId, from);
}

/** Stores a reply on a vendor thread and applies the stop rules. Returns the message id, or null for one already stored. */
export function recordReply(vendorId, { from = '', subject = '', text = '', messageId = null, inReplyTo = null, date, mailboxId = null, kind = 'email', test = 0, category, attachments = [] }) {
  if (messageId && one('SELECT 1 x FROM messages WHERE message_id = ?', messageId)) return null;
  return tx(() => {
    const cat = category || classifyReply({ subject, body: text, attachments });
    const id = insert('messages', { vendor_id: vendorId, mailbox_id: mailboxId, direction: 'in', kind, message_id: messageId, in_reply_to: inReplyTo, subject, body: text,
      from_addr: from, sent_at: date || nowIso(), category: cat, test });
    applyCategory(vendorId, cat);
    if (!test) {
      const v = one('SELECT s.company, p.name package FROM vendors v JOIN suppliers s ON s.id = v.supplier_id JOIN packages p ON p.id = v.package_id WHERE v.id = ?', vendorId);
      announce(campaignOf(vendorId).project_id, `${v.company} answered about ${v.package} (${cat.replace(/_/g, ' ')})`);
    }
    return id;
  });
}

export function recordBounce(original, reason) {
  const v = original && one('SELECT v.*, s.company FROM vendors v JOIN suppliers s ON s.id = v.supplier_id WHERE v.id = ?', original.vendor_id);
  if (!v) return;
  const c = campaignOf(v.id);
  const r = rulesOf(c);
  run("UPDATE suppliers SET status = 'bounced' WHERE id = ?", v.supplier_id);
  run("UPDATE vendors SET status = 'bounced', reason = ?, next_send_at = NULL WHERE supplier_id = ? AND status IN ('queued','in_progress','paused','completed','sending')", String(reason).slice(0, 200), v.supplier_id);
  if (!r.stop_on_bounce || !original.mailbox_id) return;
  const sent = one("SELECT COUNT(*) n FROM messages WHERE mailbox_id = ? AND direction = 'out'", original.mailbox_id).n;
  const bounced = one("SELECT COUNT(DISTINCT v.id) n FROM vendors v WHERE v.mailbox_id = ? AND v.status = 'bounced'", original.mailbox_id).n;
  // A few bounces in a small run say nothing; from 20 emails on, a high rate means the list is bad.
  if (sent >= 20 && (bounced / sent) * 100 > r.bounce_limit_pct) run("UPDATE mailboxes SET status = 'paused', last_error = ? WHERE id = ?", `Paused: ${bounced} of ${sent} emails bounced`, original.mailbox_id);
}

/** After the last email without an answer: a call task for the estimator. */
export function callTasks() {
  for (const v of all(`SELECT v.id, v.campaign_id, s.company, s.phone, p.name package FROM vendors v JOIN suppliers s ON s.id = v.supplier_id JOIN packages p ON p.id = v.package_id
    WHERE v.status = 'completed' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.vendor_id = v.id AND m.direction = 'in')
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.vendor_id = v.id AND t.kind = 'call')
      AND (SELECT MAX(sent_at) FROM messages m WHERE m.vendor_id = v.id) < ?`, new Date(Date.now() - 86_400_000).toISOString())) {
    const c = one('SELECT * FROM campaigns WHERE id = ?', v.campaign_id);
    if (rulesOf(c).call_task) insert('tasks', { project_id: c.project_id, vendor_id: v.id, kind: 'call', title: `Call ${v.company}${v.phone ? ` (${v.phone})` : ''}: no answer on ${v.package}` });
  }
}
