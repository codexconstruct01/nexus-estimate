// Mailbox connections used by sequencer sender accounts: generic SMTP/IMAP, and Gmail / Microsoft 365 via OAuth2
// (XOAUTH2 for SMTP and IMAP). OAuth access tokens are refreshed with the stored refresh token when they expire.
import nodemailer from 'nodemailer';
import { config } from '../config.ts';
import type { ProviderDef, ProviderCtx } from './types.ts';
import { ProviderError } from './types.ts';

export const OAUTH_MAILBOX: Record<string, { authorize: string; token: string; scope: string; client: () => { id: string; secret: string } }> = {
  gmail: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'https://mail.google.com/ openid email',
    client: () => ({ id: config.oauth.google.clientId, secret: config.oauth.google.clientSecret }),
  },
  microsoft365: {
    authorize: `https://login.microsoftonline.com/${config.oauth.microsoft.tenant}/oauth2/v2.0/authorize`,
    token: `https://login.microsoftonline.com/${config.oauth.microsoft.tenant}/oauth2/v2.0/token`,
    scope: 'offline_access openid email https://outlook.office.com/SMTP.Send https://outlook.office.com/IMAP.AccessAsUser.All',
    client: () => ({ id: config.oauth.microsoft.clientId, secret: config.oauth.microsoft.clientSecret }),
  },
};

// Returns a valid access token, refreshing (and persisting) it when expired.
export async function freshAccessToken(provider: 'gmail' | 'microsoft365', secret: Record<string, string>, save?: (s: Record<string, string>) => void) {
  if (secret.access_token && secret.expires_at && Date.parse(secret.expires_at) - 60_000 > Date.now()) return secret.access_token;
  if (!secret.refresh_token) {
    if (secret.access_token) return secret.access_token;
    throw new ProviderError('The mailbox connection has no refresh token; reconnect it', { status: 401 });
  }
  const o = OAUTH_MAILBOX[provider];
  const c = o.client();
  if (!c.id || !c.secret) throw new ProviderError(`${provider} OAuth client is not configured on this server`, { status: 424 });
  const res = await fetch(o.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: secret.refresh_token, client_id: c.id, client_secret: c.secret }) });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new ProviderError(`Token refresh failed: ${j.error_description ?? j.error ?? res.status}`, { status: 401 });
  const next = { ...secret, access_token: j.access_token, expires_at: new Date(Date.now() + Number(j.expires_in ?? 3600) * 1000).toISOString(), ...(j.refresh_token ? { refresh_token: j.refresh_token } : {}) };
  save?.(next);
  return next.access_token;
}

async function verifySmtp(ctx: ProviderCtx) {
  const s = ctx.secret;
  const t = nodemailer.createTransport({ host: s.smtp_host, port: Number(s.smtp_port ?? 587), secure: String(s.smtp_secure) === 'true' || Number(s.smtp_port) === 465, auth: { user: s.username, pass: s.password } });
  await t.verify();
  return { ok: true, detail: `SMTP login to ${s.smtp_host} succeeded` };
}

export const mailboxProviders: ProviderDef[] = [
  {
    id: 'smtp',
    name: 'SMTP / IMAP mailbox',
    categories: ['messaging'],
    description: 'Any mailbox reachable over SMTP (sending) and IMAP (reply and bounce detection).',
    auth: {
      type: 'custom',
      fields: [
        { key: 'smtp_host', label: 'SMTP host', placeholder: 'smtp.example.com' },
        { key: 'smtp_port', label: 'SMTP port', placeholder: '587' },
        { key: 'smtp_secure', label: 'Use TLS on connect (true for port 465)', optional: true },
        { key: 'username', label: 'Username' },
        { key: 'password', label: 'Password or app password', secret: true },
        { key: 'imap_host', label: 'IMAP host (for replies)', optional: true, placeholder: 'imap.example.com' },
        { key: 'imap_port', label: 'IMAP port', optional: true, placeholder: '993' },
      ],
    },
    rateLimit: { perMinute: 60, concurrency: 2 },
    operations: [],
    test: verifySmtp,
  },
  {
    id: 'gmail',
    name: 'Gmail / Google Workspace',
    categories: ['messaging'],
    description: 'Send and detect replies through a Google mailbox using OAuth (XOAUTH2).',
    auth: { type: 'oauth2', fields: [{ key: 'access_token', label: 'Access token', secret: true }, { key: 'refresh_token', label: 'Refresh token', secret: true, optional: true }], oauth: { authorizeUrl: OAUTH_MAILBOX.gmail.authorize, tokenUrl: OAUTH_MAILBOX.gmail.token, scopes: ['https://mail.google.com/'], clientEnv: 'GOOGLE_CLIENT_ID' } },
    rateLimit: { perMinute: 60, concurrency: 2 },
    operations: [],
    notes: 'Requires GOOGLE_CLIENT_ID/SECRET with the Gmail scope approved for your OAuth app.',
    async test(ctx) {
      const token = await freshAccessToken('gmail', ctx.secret, ctx.saveSecret);
      const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${token}` } });
      const j: any = await r.json();
      return { ok: r.ok, detail: r.ok ? `Connected as ${j.email}` : 'Token rejected', meta: { email: j.email } };
    },
  },
  {
    id: 'microsoft365',
    name: 'Microsoft 365 / Outlook',
    categories: ['messaging'],
    description: 'Send and detect replies through an Exchange Online mailbox using OAuth (XOAUTH2).',
    auth: { type: 'oauth2', fields: [{ key: 'access_token', label: 'Access token', secret: true }, { key: 'refresh_token', label: 'Refresh token', secret: true, optional: true }], oauth: { authorizeUrl: OAUTH_MAILBOX.microsoft365.authorize, tokenUrl: OAUTH_MAILBOX.microsoft365.token, scopes: ['SMTP.Send', 'IMAP.AccessAsUser.All'], clientEnv: 'MICROSOFT_CLIENT_ID' } },
    rateLimit: { perMinute: 30, concurrency: 2 },
    operations: [],
    notes: 'Requires MICROSOFT_CLIENT_ID/SECRET and SMTP AUTH enabled for the mailbox.',
    async test(ctx) {
      const token = await freshAccessToken('microsoft365', ctx.secret, ctx.saveSecret);
      return { ok: !!token, detail: 'Access token is valid' };
    },
  },
];
