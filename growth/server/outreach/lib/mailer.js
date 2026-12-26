// Outbound transport. Real mailboxes go through SMTP (nodemailer); "sandbox"
// mailboxes never touch the network so the whole product can be demoed offline.
import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import { decrypt } from './security.js';

export const PROVIDER_PRESETS = {
  gmail: { smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: 1, imap_host: 'imap.gmail.com', imap_port: 993, imap_secure: 1 },
  outlook: { smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: 0, imap_host: 'outlook.office365.com', imap_port: 993, imap_secure: 1 },
  zoho: { smtp_host: 'smtp.zoho.com', smtp_port: 465, smtp_secure: 1, imap_host: 'imap.zoho.com', imap_port: 993, imap_secure: 1 },
};

const transports = new Map();

function transportFor(mb) {
  const key = `${mb.id}:${mb.smtp_host}:${mb.smtp_user}`;
  if (!transports.has(key)) {
    transports.set(key, nodemailer.createTransport({
      host: mb.smtp_host, port: mb.smtp_port, secure: Boolean(mb.smtp_secure),
      auth: { user: mb.smtp_user || mb.email, pass: decrypt(mb.smtp_pass) },
      pool: true, maxConnections: 2,
    }).on('error', e => console.error('[mailer]', e.message)));
  }
  return transports.get(key);
}

export const isSandbox = mb => mb.provider === 'sandbox';

const domainOf = email => String(email).split('@')[1] || 'upscaleleads.local';
export const newMessageId = email => `<${crypto.randomUUID()}@${domainOf(email)}>`;

/** Sends one email; returns the RFC Message-ID. */
export async function sendMail(mb, { to, subject, html, text, inReplyTo, references, headers = {} }) {
  const messageId = newMessageId(mb.email);
  if (isSandbox(mb)) return { messageId, sandbox: true };
  await transportFor(mb).sendMail({
    from: mb.from_name ? { name: mb.from_name, address: mb.email } : mb.email,
    to, subject, html, text, messageId,
    inReplyTo, references, headers,
  });
  return { messageId };
}

export async function verifySmtp(mb) {
  if (isSandbox(mb)) return { ok: true };
  try { await transportFor(mb).verify(); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
}

export function closeTransports() {
  for (const t of transports.values()) t.close();
  transports.clear();
}

export function dropTransport(mbId) {
  for (const [k, t] of transports) if (k.startsWith(`${mbId}:`)) { t.close(); transports.delete(k); }
}
