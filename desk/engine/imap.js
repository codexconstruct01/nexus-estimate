// Reads replies and bounces from each connected mailbox. From Loam (server/outreach/engine/imap.js), without warm-up.
// Only mail that answers one of our quote requests is stored; everything else in the mailbox is left alone and unread.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { all, one, run, insert, nowIso, FILES_DIR } from '../db.js';
import { decrypt } from '../lib/security.js';
import { safeName } from '../lib/rfq.js';
import { stripQuoted } from '../lib/classify.js';
import { announce } from '../lib/chat.js';
import { findThread, recordReply, recordBounce, campaignOf } from './inbound.js';

export function imapClient(mb) {
  const client = new ImapFlow({
    host: mb.imap_host, port: mb.imap_port || 993, secure: Boolean(mb.imap_secure ?? 1),
    auth: { user: mb.imap_user || mb.smtp_user || mb.email, pass: decrypt(mb.imap_pass || mb.smtp_pass) }, logger: false, socketTimeout: 60_000,
  });
  // An 'error' event with no listener would be an uncaught exception.
  client.on('error', () => {});
  return client;
}
export async function verifyImap(mb) {
  if (mb.provider === 'test') return { ok: true };
  const c = imapClient(mb);
  try { await c.connect(); await c.logout(); return { ok: true }; } catch (e) { return { ok: false, error: e.responseText || e.message }; }
}

const isBounce = (p) => /mailer-daemon|postmaster/i.test(p.from?.text || '') || /delivery status notification|undeliverable|delivery has failed|returned mail|failure notice/i.test(p.subject || '');
function bouncedOriginal(mb, p) {
  const raw = `${p.text || ''}\n${(p.attachments || []).map((a) => a.content?.toString('utf8') || '').join('\n')}`;
  // "Delayed" notices are not bounces: the server is still trying.
  if (/^action:\s*(delayed|relayed|delivered)/im.test(raw) && !/^action:\s*failed/im.test(raw)) return null;
  for (const id of raw.match(/<[^<>\s]+@[^<>\s]+>/g) || []) {
    const m = one("SELECT * FROM messages WHERE message_id = ? AND direction = 'out' AND test = 0", id);
    if (m) return m;
  }
  const rcpt = raw.match(/(?:Final-Recipient|Original-Recipient):\s*rfc822;\s*([^\s]+)/i)?.[1];
  return rcpt && findThread(mb.id, { from: rcpt });
}

/** Other registers that want to see each email: contracts and the CRM, added by server.js. They keep only what is theirs. */
export const alsoGets = [];
const MAX_FILE = 25 * 1024 * 1024;
export async function processMessage(mb, source) {
  const p = await simpleParser(source);
  if (isBounce(p)) { const o = bouncedOriginal(mb, p); if (o) recordBounce(o, p.subject || 'Bounced'); return; }
  const from = p.from?.value?.[0]?.address?.toLowerCase() || '';
  if (from === mb.email.toLowerCase()) return;
  if (p.headers?.get('x-ul-warmup')) return; // our own warm-up mail, read by Growth
  // An answer to an order, a signature request or another single email: kept with it and shown as something to read.
  const refs = [p.inReplyTo, ...(p.references ? [].concat(p.references) : [])].filter(Boolean);
  for (const id of refs) {
    const o = one('SELECT * FROM outbox WHERE message_id = ? AND test = 0', id);
    if (o) { run('UPDATE outbox SET reply = ?, reply_at = ? WHERE id = ?', `From ${from}: ${stripQuoted(p.text || '').slice(0, 4000)}`, nowIso(), o.id); announce(o.project_id, `${from} answered "${o.subject}"`); return; }
  }
  // Letters from a client go into the contract's register, mail from a customer into their conversation.
  const letter = { from, subject: p.subject || '', body: stripQuoted(p.text || ''), date: p.date && p.date.getTime() <= Date.now() ? p.date.toISOString() : nowIso(), messageId: p.messageId || null };
  if (from) for (const take of alsoGets) await take(letter);
  const thread = findThread(mb.id, { inReplyTo: p.inReplyTo, references: p.references ? [].concat(p.references) : [], from });
  if (!thread) return;
  const files = (p.attachments || []).filter((a) => a.filename && a.contentDisposition !== 'inline' && a.size <= MAX_FILE);
  const id = recordReply(thread.vendor_id, { from, subject: p.subject || '', text: p.text || '', messageId: p.messageId || null, inReplyTo: p.inReplyTo || null,
    date: p.date && p.date.getTime() <= Date.now() ? p.date.toISOString() : nowIso(), mailboxId: mb.id, attachments: files.map((a) => a.filename) });
  if (!id) return;
  for (const a of files) {
    const stored = crypto.randomUUID();
    fs.writeFileSync(path.join(FILES_DIR, stored), a.content);
    insert('files', { project_id: campaignOf(thread.vendor_id).project_id, message_id: id, name: safeName(a.filename), stored_name: stored, size: a.size });
  }
}

export async function pollMailbox(mb) {
  const client = imapClient(mb);
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      let last = mb.imap_last_uid;
      if (last == null) {
        // First connect: start from now instead of importing years of mail.
        last = Math.max(0, (client.mailbox.uidNext || 1) - 1);
      } else {
        for await (const msg of client.fetch({ uid: `${last + 1}:*` }, { uid: true, source: true }, { uid: true })) {
          if (msg.uid <= last) continue;
          try { await processMessage(mb, msg.source); } catch (e) { console.error('[desk] could not read an email', e.message); }
          last = msg.uid;
        }
      }
      run('UPDATE mailboxes SET imap_last_uid = ?, last_checked_at = ? WHERE id = ?', last, nowIso(), mb.id);
    } finally { lock.release(); }
    if (/^IMAP:/.test(mb.last_error || '')) run('UPDATE mailboxes SET last_error = NULL WHERE id = ?', mb.id);
  } catch (e) {
    run('UPDATE mailboxes SET last_error = ? WHERE id = ?', `IMAP: ${e.responseText || e.message}`, mb.id);
  } finally { await client.logout().catch(() => {}); }
}

let running = false;
export async function pollAll() {
  if (running) return;
  running = true;
  try {
    for (const mb of all("SELECT * FROM mailboxes WHERE provider != 'test' AND COALESCE(imap_host, '') != ''")) await pollMailbox(mb);
  } finally { running = false; }
}
