// Outbound mail, from Loam (server/outreach/lib/mailer.js). Real mailboxes use SMTP. A "test" mailbox never touches the
// network: its emails are stored so a campaign can be rehearsed, and nothing reaches a supplier.
import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import { decrypt } from './security.js';

export const PROVIDER_PRESETS = {
  gmail: { smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: 1, imap_host: 'imap.gmail.com', imap_port: 993, imap_secure: 1 },
  outlook: { smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: 0, imap_host: 'outlook.office365.com', imap_port: 993, imap_secure: 1 },
  zoho: { smtp_host: 'smtp.zoho.com', smtp_port: 465, smtp_secure: 1, imap_host: 'imap.zoho.com', imap_port: 993, imap_secure: 1 },
};
export const isTest = (mb) => mb.provider === 'test';

const transports = new Map();
function transportFor(mb) {
  if (!transports.has(mb.id)) {
    const secure = Boolean(mb.smtp_secure);
    transports.set(mb.id, nodemailer.createTransport({
      host: mb.smtp_host, port: mb.smtp_port || (secure ? 465 : 587), secure,
      // Without TLS from the start, insist on STARTTLS so the password is never sent in the clear.
      requireTLS: !secure && !['localhost', '127.0.0.1'].includes(mb.smtp_host),
      auth: mb.smtp_pass ? { user: mb.smtp_user || mb.email, pass: decrypt(mb.smtp_pass) } : undefined,
      connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000,
    }));
  }
  return transports.get(mb.id);
}
export function dropTransport(id) { transports.get(id)?.close(); transports.delete(id); }

export const newMessageId = (email) => `<${crypto.randomUUID()}@${String(email).split('@')[1] || 'nexus.local'}>`;

/** Sends one email and returns its Message-ID. */
export async function sendMail(mb, { to, subject, html, text, inReplyTo, references, attachments, headers = {} }) {
  const messageId = newMessageId(mb.email);
  if (isTest(mb)) return { messageId, test: true };
  await transportFor(mb).sendMail({
    from: mb.from_name ? { name: mb.from_name, address: mb.email } : mb.email,
    to, subject, html, text, messageId, inReplyTo, references, attachments, headers,
  });
  return { messageId };
}

export async function verifySmtp(mb) {
  if (isTest(mb)) return { ok: true };
  try { await transportFor(mb).verify(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
}
