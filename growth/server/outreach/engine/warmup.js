// Warm-up network: every warm-up-enabled mailbox on this install trades
// natural-looking emails with the others. Receivers rescue them from spam,
// mark them read/important and reply to a share, building sender reputation.
import crypto from 'node:crypto';
import { all, one, run, insert, nowIso } from '../db.js';
import { sendMail, isSandbox } from '../lib/mailer.js';

const SUBJECTS = ['Quick catch-up', 'Notes from this week', 'Following up on our chat', 'Idea for the next quarter',
  'Lunch next week?', 'Draft for review', 'Thoughts on the proposal', 'Updated timeline', 'Weekend plans', 'Small favour',
  'Recap from the call', 'Article you might like', 'Team offsite', 'Question about the report', 'Coffee on Friday?'];
const BODIES = [
  'Hope your week is going well. I went through the notes and everything looks good on my side. Let me know if anything changes.',
  'Just wanted to share a quick update - the timeline is on track and we should have the next draft ready by Thursday.',
  'Thanks again for the help last time. Would you have ten minutes later this week to go over a couple of details?',
  'I came across this idea and thought of you. Curious what you think when you get a moment.',
  'Are you around next week? It would be great to catch up properly and compare notes.',
  'Attached the summary in my head, at least - happy to write it up properly if useful. Let me know.',
];
const REPLIES = ['Thanks, this is helpful!', 'Sounds good to me - talk soon.', 'Appreciate the update, all clear.',
  'Great, I will take a look today.', 'Yes, that works. Thanks for sending.'];
const pick = a => a[Math.floor(Math.random() * a.length)];

const startOfUtcDay = () => new Date().toISOString().slice(0, 10);
const daysSince = iso => Math.max(0, Math.floor((Date.now() - Date.parse(iso || nowIso())) / 86_400_000));

export function warmupTarget(mb) {
  return Math.min(mb.warmup_daily_target, mb.warmup_start_volume + mb.warmup_rampup * daysSince(mb.warmup_started_at));
}

export function warmupSentToday(mbId) {
  return one('SELECT COUNT(*) n FROM ul_warmup_messages WHERE from_mailbox_id = ? AND sent_at >= ?', mbId, startOfUtcDay()).n;
}

/** Inbox-placement rate over the last 14 days, 0-100, or null with no data. */
export function healthScore(mbId) {
  const r = one(`SELECT SUM(landed = 'inbox') inbox, COUNT(landed) total FROM ul_warmup_messages
    WHERE from_mailbox_id = ? AND sent_at >= datetime('now', '-14 days')`, mbId);
  return r.total ? Math.round((r.inbox / r.total) * 100) : null;
}

export function warmupStats(mbId) {
  return {
    sent_today: warmupSentToday(mbId),
    sent_14d: one("SELECT COUNT(*) n FROM ul_warmup_messages WHERE from_mailbox_id = ? AND sent_at >= datetime('now','-14 days')", mbId).n,
    received_14d: one("SELECT COUNT(*) n FROM ul_warmup_messages WHERE to_mailbox_id = ? AND sent_at >= datetime('now','-14 days')", mbId).n,
    spam_14d: one("SELECT COUNT(*) n FROM ul_warmup_messages WHERE from_mailbox_id = ? AND landed = 'spam' AND sent_at >= datetime('now','-14 days')", mbId).n,
    health: healthScore(mbId),
    daily: all(`SELECT substr(sent_at,1,10) day, COUNT(*) sent, SUM(landed='inbox') inbox, SUM(landed='spam') spam
      FROM ul_warmup_messages WHERE from_mailbox_id = ? AND sent_at >= datetime('now','-14 days') GROUP BY day ORDER BY day`, mbId),
  };
}

async function sendOne(from, pool) {
  // Sandbox mailboxes only warm with each other; real ones only with real ones.
  const peers = pool.filter(p => p.id !== from.id && isSandbox(p) === isSandbox(from));
  if (!peers.length) return false;
  const to = pick(peers);
  const tag = crypto.randomBytes(6).toString('hex');
  const { messageId } = await sendMail(from, {
    to: to.email, subject: `${pick(SUBJECTS)} ${tag.slice(0, 4).toUpperCase()}`, text: pick(BODIES),
    html: `<p>${pick(BODIES)}</p><p>${(from.from_name || '').split(' ')[0] || ''}</p>`,
    headers: { 'X-UL-Warmup': tag },
  });
  insert('ul_warmup_messages', { from_mailbox_id: from.id, to_mailbox_id: to.id, tag, message_id: messageId, sent_at: nowIso() });
  if (isSandbox(to)) {
    // Simulated placement improves as the sender ages in the pool.
    const p = 0.72 + 0.25 * Math.min(1, daysSince(from.warmup_started_at) / 14);
    await receiveWarmup(to, tag, Math.random() < p ? 'inbox' : 'spam');
  }
  return true;
}

/** Called by the IMAP poller (or the sandbox) when a warm-up email lands. */
export async function receiveWarmup(receiver, tag, folder, parsed) {
  if (tag.startsWith('re-')) return; // replies to our own warm-ups need no further action
  const w = one('SELECT * FROM ul_warmup_messages WHERE tag = ?', tag);
  if (!w || w.landed) return;
  run('UPDATE ul_warmup_messages SET landed = ? WHERE id = ?', folder, w.id);
  if (Math.random() * 100 < receiver.warmup_reply_rate) {
    run('UPDATE ul_warmup_messages SET replied = 1 WHERE id = ?', w.id);
    const sender = one('SELECT * FROM ul_mailboxes WHERE id = ?', w.from_mailbox_id);
    if (sender && !isSandbox(receiver)) {
      await sendMail(receiver, {
        to: sender.email, subject: `Re: ${parsed?.subject || 'our chat'}`, text: pick(REPLIES),
        inReplyTo: w.message_id, references: w.message_id, headers: { 'X-UL-Warmup': `re-${tag}` },
      }).catch(() => {});
    }
  }
}

let running = false;
export async function warmupTick() {
  if (running) return;
  running = true;
  try {
    const pool = all("SELECT * FROM ul_mailboxes WHERE warmup_enabled = 1 AND status = 'active' AND provider != 'sandbox'");
    for (const mb of pool) {
      if (!mb.warmup_started_at) run('UPDATE ul_mailboxes SET warmup_started_at = ? WHERE id = ?', (mb.warmup_started_at = nowIso()), mb.id);
      const remaining = warmupTarget(mb) - warmupSentToday(mb.id);
      if (remaining <= 0) continue;
      // Spread sends across the day: at most a couple per tick.
      const n = Math.min(remaining, Math.random() < 0.5 ? 1 : 2);
      for (let i = 0; i < n; i++) {
        try { if (!(await sendOne(mb, pool))) break; }
        catch (e) { run('UPDATE ul_mailboxes SET last_error = ? WHERE id = ?', `Warm-up: ${e.message}`, mb.id); break; }
      }
    }
  } finally {
    running = false;
  }
}
