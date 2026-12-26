// IMAP poller: pulls replies, bounces and warm-up mail for every connected mailbox.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { all, one, run } from '../db.js';
import { decrypt } from '../lib/security.js';
import { handleReply, handleBounce } from './inbound.js';
import { receiveWarmup } from './warmup.js';

export function imapClient(mb) {
  const client = new ImapFlow({
    host: mb.imap_host, port: mb.imap_port || 993, secure: Boolean(mb.imap_secure ?? 1),
    auth: { user: mb.imap_user || mb.smtp_user || mb.email, pass: decrypt(mb.imap_pass || mb.smtp_pass) },
    logger: false, socketTimeout: 60_000,
  });
  // An 'error' event with no listener would be an uncaught exception.
  client.on('error', () => {});
  return client;
}

export async function verifyImap(mb) {
  if (mb.provider === 'sandbox') return { ok: true };
  const c = imapClient(mb);
  try { await c.connect(); await c.logout(); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
}

const isBounce = p => /mailer-daemon|postmaster/i.test(p.from?.text || '') ||
  /delivery status notification|undeliverable|delivery has failed|returned mail|failure notice/i.test(p.subject || '');

function bouncedOriginal(mb, p) {
  const raw = `${p.text || ''}\n${(p.attachments || []).map(a => a.content?.toString('utf8') || '').join('\n')}`;
  for (const id of raw.match(/<[^<>\s]+@[^<>\s]+>/g) || []) {
    const m = one("SELECT * FROM ul_messages WHERE message_id = ? AND direction = 'out'", id);
    if (m) return m;
  }
  const rcpt = raw.match(/(?:Final-Recipient|Original-Recipient):\s*rfc822;\s*([^\s]+)/i)?.[1];
  return rcpt && one(`SELECT m.* FROM ul_messages m WHERE m.mailbox_id = ? AND m.direction = 'out' AND m.to_addr = ?
    ORDER BY m.sent_at DESC LIMIT 1`, mb.id, rcpt);
}

async function processMessage(mb, source, folder) {
  const p = await simpleParser(source);
  const warmTag = p.headers.get('x-ul-warmup');
  if (warmTag) return { warmup: String(warmTag), parsed: p };
  if (folder !== 'inbox') return {};
  if (isBounce(p)) { handleBounce(bouncedOriginal(mb, p), p.subject); return {}; }
  const refs = p.references ? [].concat(p.references) : [];
  await handleReply(mb, {
    from: p.from?.value?.[0]?.address?.toLowerCase(), subject: p.subject, text: p.text || '', html: p.html || null,
    messageId: p.messageId, inReplyTo: p.inReplyTo, references: refs, date: p.date?.toISOString(),
  });
  return {};
}

async function pollFolder(client, mb, path, column, folder) {
  const lock = await client.getMailboxLock(path);
  try {
    let last = mb[column];
    if (!last) {
      // First connect: start from "now" instead of importing years of history.
      last = Math.max(0, (client.mailbox.uidNext || 1) - 1);
      run(`UPDATE ul_mailboxes SET ${column} = ? WHERE id = ?`, last, mb.id);
      return;
    }
    const warmups = [];
    for await (const msg of client.fetch({ uid: `${last + 1}:*` }, { uid: true, source: true }, { uid: true })) {
      if (msg.uid <= last) continue;
      const r = await processMessage(mb, msg.source, folder);
      if (r.warmup) {
        await receiveWarmup(mb, r.warmup, folder === 'spam' ? 'spam' : 'inbox', r.parsed);
        warmups.push(msg.uid);
      }
      last = Math.max(last, msg.uid);
    }
    // After the loop: imapflow deadlocks if another IMAP command runs inside a fetch.
    if (warmups.length) await client.messageFlagsAdd(warmups.join(','), ['\\Seen', '\\Flagged'], { uid: true });
    // Rescue warm-up mail from spam - this is what trains providers to trust the sender.
    if (warmups.length && folder === 'spam') await client.messageMove(warmups.join(','), 'INBOX', { uid: true });
    run(`UPDATE ul_mailboxes SET ${column} = ? WHERE id = ?`, last, mb.id);
  } finally {
    lock.release();
  }
}

export async function pollMailbox(mb) {
  const client = imapClient(mb);
  try {
    await client.connect();
    await pollFolder(client, mb, 'INBOX', 'imap_last_uid', 'inbox');
    const spam = (await client.list()).find(f => f.specialUse === '\\Junk' || /^(spam|junk|junk e-?mail|\[gmail\]\/spam)$/i.test(f.path));
    if (spam) await pollFolder(client, one('SELECT * FROM ul_mailboxes WHERE id = ?', mb.id), spam.path, 'imap_spam_last_uid', 'spam');
    if (/imap/i.test(mb.last_error || '')) run("UPDATE ul_mailboxes SET status = CASE status WHEN 'error' THEN 'active' ELSE status END, last_error = NULL WHERE id = ?", mb.id);
  } catch (e) {
    run('UPDATE ul_mailboxes SET last_error = ? WHERE id = ?', `IMAP: ${e.message}`, mb.id);
  } finally {
    await client.logout().catch(() => {});
  }
}

let running = false;
export async function pollAll() {
  if (running) return;
  running = true;
  try {
    const boxes = all("SELECT * FROM ul_mailboxes WHERE provider != 'sandbox' AND imap_host IS NOT NULL AND imap_host != '' AND status != 'paused'");
    for (const mb of boxes) await pollMailbox(mb);
  } finally {
    running = false;
  }
}
