// System email (verification, password reset, invitations, notifications) and the local development mail sink.
// Without SMTP_HOST, mail is delivered over real SMTP to a sink bound to 127.0.0.1 that stores messages in
// dev_mailbox; nothing leaves the machine. The sink also backs "dev_sink" sender accounts in the sequencer.
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import { config } from '../config.ts';
import { insert, newId, now } from '../db/index.ts';

let systemTransport: Transporter | null = null;

export function devSinkTransport() {
  return nodemailer.createTransport({ host: '127.0.0.1', port: config.mail.devSinkPort, secure: false, ignoreTLS: true, tls: { rejectUnauthorized: false } });
}

function transport() {
  if (systemTransport) return systemTransport;
  systemTransport = config.mail.host
    ? nodemailer.createTransport({
        host: config.mail.host,
        port: config.mail.port,
        secure: config.mail.secure,
        auth: config.mail.user ? { user: config.mail.user, pass: config.mail.pass } : undefined,
      })
    : devSinkTransport();
  return systemTransport;
}

export async function sendSystemMail(to: string, subject: string, text: string, html?: string) {
  try {
    const info = await transport().sendMail({ from: config.mail.from, to, subject, text, html: html ?? text.replace(/\n/g, '<br>') });
    return { ok: true, messageId: info.messageId as string };
  } catch (e: any) {
    console.error('[mail] system mail failed:', e?.message);
    return { ok: false, error: String(e?.message ?? e) };
  }
}

type SinkListener = (msg: { id: string; to: string; from: string; subject: string; messageId: string | null; inReplyTo: string | null; text: string; raw: string }) => void;
const sinkListeners: SinkListener[] = [];
export function onDevMail(fn: SinkListener) {
  sinkListeners.push(fn);
}

let sink: SMTPServer | null = null;
export function startDevMailSink(): Promise<void> {
  if (sink || !config.mail.devSinkEnabled) return Promise.resolve();
  sink = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    logger: false,
    size: 10 * 1024 * 1024,
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', async () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf8');
          const parsed = await simpleParser(raw);
          // Raw header lines (mailparser folds List-* headers into a combined object otherwise).
          const headers: Record<string, string> = {};
          for (const h of parsed.headerLines ?? []) headers[h.key.toLowerCase()] = h.line.slice(h.line.indexOf(':') + 1).trim();
          const row = {
            id: newId('dml'),
            envelope_from: session.envelope.mailFrom ? (session.envelope.mailFrom as any).address : '',
            envelope_to: session.envelope.rcptTo.map((r) => r.address).join(', '),
            subject: parsed.subject ?? '',
            message_id: parsed.messageId ?? null,
            in_reply_to: (parsed.inReplyTo as string) ?? null,
            headers,
            text: parsed.text ?? '',
            html: typeof parsed.html === 'string' ? parsed.html : '',
            raw: raw.slice(0, 500_000),
            received_at: now(),
          };
          insert('dev_mailbox', row);
          for (const l of sinkListeners) l({ id: row.id, to: row.envelope_to, from: row.envelope_from, subject: row.subject, messageId: row.message_id, inReplyTo: row.in_reply_to, text: row.text, raw });
          callback();
        } catch (e: any) {
          callback(e);
        }
      });
    },
  });
  return new Promise((resolve) => {
    sink!.on('error', (e: any) => {
      console.error('[mail] dev sink error:', e?.message);
    });
    sink!.listen(config.mail.devSinkPort, '127.0.0.1', () => {
      console.log(`[mail] dev mail sink listening on 127.0.0.1:${config.mail.devSinkPort}`);
      resolve();
    });
  });
}

export function stopDevMailSink() {
  return new Promise<void>((resolve) => {
    if (!sink) return resolve();
    sink.close(() => resolve());
    sink = null;
  });
}
