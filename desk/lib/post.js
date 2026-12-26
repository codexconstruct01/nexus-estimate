// Single emails a person sends from Nexus: orders, signature requests, pay applications. Campaign mail is in engine/scheduler.js.
import { one, insert, run, nowIso, bad, found } from '../db.js';
import { sendMail, isTest } from './mailer.js';
import { textToHtml } from './template.js';
import { signatureFor } from './rfq.js';
import { link } from './growthlink.js';

export const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;
export function pickMailbox(id) {
  const mb = id ? found(one('SELECT * FROM mailboxes WHERE id = ?', id), 'Mailbox') : one("SELECT * FROM mailboxes WHERE status = 'active' ORDER BY provider = 'test', id LIMIT 1");
  if (!mb) throw bad('Connect a mailbox on the Mailboxes page first');
  if (mb.status !== 'active') throw bad(`The mailbox ${mb.email} is ${mb.status}. Check it on the Mailboxes page`);
  return mb;
}
/** Sends one email and keeps a copy. With a test mailbox nothing leaves this computer and `test` is true. */
export async function sendOut({ project_id, kind, ref_id = null, mailbox_id, to, subject, body, attachments }) {
  to = String(to || '').trim();
  if (!EMAIL.test(to)) throw bad('Enter a valid email address to send to');
  if (!String(subject || '').trim() || !String(body || '').trim()) throw bad('The email needs a subject and a text');
  if (['crm', 'sales_quote'].includes(kind) && link.blocked(to)) throw bad(`${to} asked not to be contacted`);
  const mb = pickMailbox(mailbox_id);
  const sig = signatureFor(mb); const text = sig ? `${body.trim()}\n\n${sig}` : body.trim();
  let messageId;
  try { ({ messageId } = await sendMail(mb, { to, subject: subject.replace(/\s+/g, ' ').trim(), text, html: textToHtml(text), attachments })); } catch (e) { throw bad(`The email was not sent: ${e.message}`); }
  const at = nowIso();
  insert('outbox', { project_id, kind, ref_id, mailbox_id: mb.id, to_addr: to, subject, body: text, message_id: messageId, sent_at: at, test: isTest(mb) });
  run('UPDATE mailboxes SET last_sent_at = ? WHERE id = ?', at, mb.id);
  return { test: isTest(mb), from: mb.email };
}