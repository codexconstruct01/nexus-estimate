// Registration, login, sessions, email verification, password reset, invitations and OAuth sign-in.
import { Router, type Request } from 'express5';
import { z } from 'zod';
import { h, parse, route, badRequest, unauthorized, HttpError } from '../lib/http.ts';
import { createSession, destroySession, requireUser, issueAuthToken, consumeAuthToken, siosOwner, noSiosOwner } from '../lib/auth.ts';
import { one, run, now, insert, newId, tx } from '../db/index.ts';
import { verifyPassword, hashPassword, signToken, verifyToken, safeEqual } from '../lib/crypto.ts';
import { checkRate } from '../lib/ratelimit.ts';
import { sendSystemMail } from '../lib/mailer.ts';
import { audit } from '../lib/audit.ts';
import { config } from '../config.ts';
import { createUser, createWorkspace, workspacesFor, invitationByToken, acceptInvitation } from '../services/workspaces.ts';
import { upsertPerson } from '../services/audiences.ts';
import { isSuppressed, addSuppressions } from '../services/sequencer.ts';

export const authRouter = Router();
const T = { tag: 'Auth', prefix: '/api/auth' };

const password = z.string().min(10, 'Password must be at least 10 characters').max(200);

function limit(key: string, n = 10) {
  const r = checkRate(key, n, 15 * 60_000);
  if (!r.ok) throw new HttpError(429, 'rate_limited', 'Too many attempts. Try again later.');
}

async function sendVerification(user: { id: string; email: string; name: string }) {
  const token = issueAuthToken(user.id, 'verify_email', 60 * 48);
  const link = `${config.publicUrl}/verify-email?token=${token}`;
  return sendSystemMail(user.email, 'Verify your email for Loam', `Hi ${user.name || 'there'},\n\nConfirm your email address: ${link}\n\nThis link expires in 48 hours.`);
}

function me(userId: string) {
  const u = one<any>('SELECT id, email, name, email_verified_at, is_platform_admin, settings, created_at FROM users WHERE id = ?', userId);
  return { user: { ...u, settings: JSON.parse(u.settings) }, workspaces: workspacesFor(userId) };
}

const registerBody = z.object({ email: z.string().email(), name: z.string().min(1).max(120), password, workspace_name: z.string().min(1).max(120).optional(), invite_token: z.string().optional() });
route(authRouter, 'post', '/register', { ...T, summary: 'Create an account (and a workspace unless joining by invitation)', body: registerBody }, h(async (req, res) => {
  limit(`register:${req.ip}`, 20);
  const b = parse(registerBody, req.body);
  const inv = b.invite_token ? invitationByToken(b.invite_token) : null;
  if (config.signupMode === 'invite_only' && !inv) throw badRequest('Sign-up is by invitation only');
  const user = createUser(b.email, b.name, b.password, false);
  let workspaceId: string;
  if (inv) workspaceId = acceptInvitation(b.invite_token!, user.id).workspace_id;
  else workspaceId = createWorkspace(b.workspace_name ?? `${b.name.split(' ')[0]}'s workspace`, user.id).id;
  const mail = inv ? { ok: true } : await sendVerification(user as any);
  createSession(res, user.id, req);
  audit(workspaceId, { type: 'user', id: user.id }, 'user.registered', { type: 'user', id: user.id }, {}, req.ip);
  res.status(201);
  return { ...me(user.id), verification_email_sent: mail.ok };
}));

const loginBody = z.object({ email: z.string().email(), password: z.string().min(1) });
route(authRouter, 'post', '/login', { ...T, summary: 'Sign in with email and password', body: loginBody }, h((req, res) => {
  const b = parse(loginBody, req.body);
  limit(`login:${req.ip}:${b.email.toLowerCase()}`);
  const u = one<any>('SELECT * FROM users WHERE email = ?', b.email.trim().toLowerCase());
  if (!u || !verifyPassword(b.password, u.password_hash)) throw unauthorized('Incorrect email or password');
  if (u.disabled_at) throw unauthorized('This account is disabled');
  createSession(res, u.id, req);
  return me(u.id);
}));

// Caddy injects X-SIOS-Proxy-Key once the hub has confirmed the browser is signed in. With SIOS_LOCAL_OPEN the hub runs
// on this computer only (the app listens on 127.0.0.1), so a direct request is enough; anything through a proxy is not.
route(authRouter, 'post', '/sios', { ...T, summary: 'Sign in as the SIOS owner through the SIOS proxy' }, h((req, res) => {
  const local = process.env.SIOS_LOCAL_OPEN === '1' && req.headers['x-forwarded-for'] === undefined;
  if (!local && (!config.sios.proxyKey || !safeEqual(String(req.headers['x-sios-proxy-key'] ?? ''), config.sios.proxyKey))) throw unauthorized();
  const owner = siosOwner();
  if (!owner) throw noSiosOwner();
  createSession(res, owner.id, req);
  return me(owner.id);
}));

route(authRouter, 'post', '/logout', { ...T, summary: 'Sign out' }, h((req, res) => {
  destroySession(req, res);
  return { ok: true };
}));

route(authRouter, 'get', '/me', { ...T, summary: 'Current user and workspaces' }, requireUser, h((req) => me(req.auth!.userId!)));

const profileBody = z.object({ name: z.string().min(1).max(120).optional(), settings: z.record(z.string(), z.any()).optional(), current_password: z.string().optional(), new_password: password.optional() });
route(authRouter, 'patch', '/me', { ...T, summary: 'Update profile, preferences or password', body: profileBody }, requireUser, h((req) => {
  const b = parse(profileBody, req.body);
  const u = one<any>('SELECT * FROM users WHERE id = ?', req.auth!.userId);
  if (b.new_password) {
    if (u.password_hash && !verifyPassword(b.current_password ?? '', u.password_hash)) throw badRequest('Current password is incorrect');
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.new_password), u.id);
    run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', u.id, req.auth!.sessionId ?? '');
  }
  run('UPDATE users SET name = COALESCE(?, name), settings = ?, updated_at = ? WHERE id = ?', b.name ?? null, JSON.stringify({ ...JSON.parse(u.settings), ...(b.settings ?? {}) }), now(), u.id);
  return me(u.id);
}));

route(authRouter, 'post', '/verify-email/resend', { ...T, summary: 'Resend the verification email' }, requireUser, h(async (req) => {
  limit(`verify:${req.auth!.userId}`, 5);
  const u = one<any>('SELECT id, email, name, email_verified_at FROM users WHERE id = ?', req.auth!.userId);
  if (u.email_verified_at) return { ok: true, already_verified: true };
  const r = await sendVerification(u);
  return { ok: r.ok };
}));

route(authRouter, 'post', '/verify-email', { ...T, summary: 'Confirm an email address with the emailed token', body: z.object({ token: z.string() }) }, h((req) => {
  const t = consumeAuthToken(String(req.body?.token ?? ''), 'verify_email');
  if (!t) throw badRequest('This verification link is invalid or has expired');
  run('UPDATE users SET email_verified_at = ? WHERE id = ?', now(), t.user_id);
  return { ok: true };
}));

route(authRouter, 'post', '/forgot-password', { ...T, summary: 'Email a password reset link', body: z.object({ email: z.string().email() }) }, h(async (req) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  limit(`forgot:${req.ip}`, 10);
  const u = one<any>('SELECT id, email, name FROM users WHERE email = ?', email);
  if (u) {
    const token = issueAuthToken(u.id, 'reset_password', 60);
    await sendSystemMail(u.email, 'Reset your Loam password', `Reset your password: ${config.publicUrl}/reset-password?token=${token}\n\nThis link expires in 60 minutes. If you did not request it, ignore this email.`);
  }
  // Same response whether or not the account exists.
  return { ok: true };
}));

route(authRouter, 'post', '/reset-password', { ...T, summary: 'Set a new password with a reset token', body: z.object({ token: z.string(), password }) }, h((req, res) => {
  const b = parse(z.object({ token: z.string(), password }), req.body);
  const t = consumeAuthToken(b.token, 'reset_password');
  if (!t) throw badRequest('This reset link is invalid or has expired');
  run('UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?', hashPassword(b.password), now(), now(), t.user_id);
  run('DELETE FROM sessions WHERE user_id = ?', t.user_id);
  createSession(res, t.user_id, req);
  return me(t.user_id);
}));

route(authRouter, 'get', '/invitations/:token', { ...T, summary: 'Inspect an invitation' }, h((req) => {
  const inv = invitationByToken(String(req.params.token));
  if (!inv) throw badRequest('This invitation is invalid or has expired');
  return { email: inv.email, role: inv.role, workspace_name: inv.workspace_name, expires_at: inv.expires_at, has_account: !!one('SELECT 1 FROM users WHERE email = ?', inv.email) };
}));

route(authRouter, 'post', '/invitations/:token/accept', { ...T, summary: 'Accept an invitation as the signed-in user' }, requireUser, h((req) => acceptInvitation(String(req.params.token), req.auth!.userId!)));

// ------------------------------------------------------------------------------------------------ OAuth sign-in

interface OAuthCfg {
  authorize: string;
  token: string;
  scope: string;
  clientId: string;
  clientSecret: string;
  profile(accessToken: string, idToken?: string): Promise<{ id: string; email: string; name: string; verified: boolean }>;
}

function oauthProviders(): Record<string, OAuthCfg> {
  const ms = config.oauth.microsoft;
  return {
    google: {
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: 'https://oauth2.googleapis.com/token',
      scope: 'openid email profile',
      clientId: config.oauth.google.clientId,
      clientSecret: config.oauth.google.clientSecret,
      async profile(at) {
        const r = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${at}` } })).json();
        return { id: r.sub, email: r.email, name: r.name ?? '', verified: !!r.email_verified };
      },
    },
    microsoft: {
      authorize: `https://login.microsoftonline.com/${ms.tenant}/oauth2/v2.0/authorize`,
      token: `https://login.microsoftonline.com/${ms.tenant}/oauth2/v2.0/token`,
      scope: 'openid email profile User.Read',
      clientId: ms.clientId,
      clientSecret: ms.clientSecret,
      async profile(at) {
        const r = await (await fetch('https://graph.microsoft.com/v1.0/me', { headers: { authorization: `Bearer ${at}` } })).json();
        return { id: r.id, email: r.mail ?? r.userPrincipalName, name: r.displayName ?? '', verified: true };
      },
    },
    github: {
      authorize: 'https://github.com/login/oauth/authorize',
      token: 'https://github.com/login/oauth/access_token',
      scope: 'read:user user:email',
      clientId: config.oauth.github.clientId,
      clientSecret: config.oauth.github.clientSecret,
      async profile(at) {
        const h = { authorization: `Bearer ${at}`, 'user-agent': 'Loam' };
        const u = await (await fetch('https://api.github.com/user', { headers: h })).json();
        const emails = await (await fetch('https://api.github.com/user/emails', { headers: h })).json();
        const primary = Array.isArray(emails) ? emails.find((e: any) => e.primary && e.verified) : null;
        return { id: String(u.id), email: primary?.email ?? u.email, name: u.name ?? u.login, verified: !!primary };
      },
    },
  };
}

route(authRouter, 'get', '/oauth/providers', { ...T, summary: 'OAuth sign-in providers configured on this server' }, h(() => {
  return Object.entries(oauthProviders()).map(([id, p]) => ({ id, enabled: !!(p.clientId && p.clientSecret) }));
}));

route(authRouter, 'get', '/oauth/:provider/start', { ...T, summary: 'Begin OAuth sign-in' }, h((req, res) => {
  const p = oauthProviders()[String(req.params.provider)];
  if (!p) throw badRequest('Unknown OAuth provider');
  if (!p.clientId || !p.clientSecret) throw new HttpError(424, 'oauth_not_configured', `${req.params.provider} sign-in is not configured on this server (set ${String(req.params.provider).toUpperCase()}_CLIENT_ID and _CLIENT_SECRET)`);
  const state = signToken({ p: req.params.provider, invite: req.query.invite ?? null }, 600);
  const u = new URL(p.authorize);
  u.searchParams.set('client_id', p.clientId);
  u.searchParams.set('redirect_uri', `${config.publicUrl}/api/auth/oauth/${req.params.provider}/callback`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', p.scope);
  u.searchParams.set('state', state);
  res.redirect(u.toString());
}));

route(authRouter, 'get', '/oauth/:provider/callback', { ...T, summary: 'OAuth sign-in callback' }, h(async (req, res) => {
  const name = String(req.params.provider);
  const p = oauthProviders()[name];
  const state = verifyToken<{ p: string; invite: string | null }>(String(req.query.state ?? ''));
  if (!p || !state || state.p !== name) throw badRequest('Invalid OAuth state');
  if (req.query.error) throw badRequest(`Sign-in was cancelled: ${req.query.error}`);
  const tokenRes = await fetch(p.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code ?? ''), client_id: p.clientId, client_secret: p.clientSecret, redirect_uri: `${config.publicUrl}/api/auth/oauth/${name}/callback` }),
  });
  const tok = await tokenRes.json();
  if (!tok.access_token) throw badRequest('OAuth token exchange failed');
  const prof = await p.profile(tok.access_token, tok.id_token);
  if (!prof.email || !prof.verified) throw badRequest('Your account email is not verified with the provider');
  let link = one<any>('SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?', name, prof.id);
  let userId = link?.user_id;
  if (!userId) {
    const existing = one<any>('SELECT id FROM users WHERE email = ?', prof.email.toLowerCase());
    userId = existing?.id ?? createUser(prof.email, prof.name, null, true).id;
    if (!existing) {
      if (state.invite && invitationByToken(state.invite)) acceptInvitation(state.invite, userId);
      else if (config.signupMode === 'invite_only') throw badRequest('Sign-up is by invitation only');
      else createWorkspace(`${prof.name.split(' ')[0] || 'My'}'s workspace`, userId);
    }
    insert('oauth_accounts', { id: newId('oac'), user_id: userId, provider: name, provider_user_id: prof.id, email: prof.email, created_at: now() });
    run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', now(), userId);
  }
  createSession(res, userId, req);
  res.redirect('/');
}));

// ------------------------------------------------------------------------------------------------ SIOS Hub

export const siosRouter = Router();

route(siosRouter, 'get', '/context', { tag: 'Auth', prefix: '/api/sios', summary: 'Owner and workspaces the SIOS Hub should use (service key only)' }, h((req) => {
  if (!req.auth?.service) throw unauthorized();
  const workspaces = workspacesFor(req.auth.userId!);
  return {
    ok: true,
    owner: { id: req.auth.userId, email: req.auth.user!.email },
    workspace: workspaces[0]?.slug ?? null,
    workspaces: workspaces.map((w) => ({ id: w.id, slug: w.slug, name: w.name, role: w.role })),
  };
}));

// Contacts and the do-not-contact list act on the same workspace /context reports.
function siosWorkspaceId(req: Request): string {
  if (!req.auth?.service) throw unauthorized();
  const ws = workspacesFor(req.auth.userId!)[0];
  if (!ws) throw new HttpError(503, 'sios_workspace_missing', 'The SIOS owner has no workspace');
  return ws.id;
}

const S = { tag: 'Auth', prefix: '/api/sios' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const detail = z.string().max(300).nullish();
const contactsBody = z.object({ contacts: z.array(z.object({ email: z.string().max(320), first_name: detail, last_name: detail, company: detail, title: detail })).max(10_000) });
const dncQuery = z.object({ email: z.string().trim().max(320).regex(EMAIL, 'Expected an email address') });
const dncBody = z.object({ email: z.string().trim().max(320).regex(/^[^\s@]*@[^\s@]+$/, 'Expected an email address or @domain'), reason: z.enum(['unsubscribe', 'bounce', 'complaint', 'manual']) });

route(siosRouter, 'post', '/contacts', { ...S, summary: 'Find or create people by email and return their contact ids, in request order (service key only)', body: contactsBody }, h((req) => {
  const ws = siosWorkspaceId(req);
  const b = parse(contactsBody, req.body);
  return {
    // An unusable address keeps its slot with a null id, so one bad row cannot sink a batch or shift the order.
    contacts: tx(() =>
      b.contacts.map((c) => {
        const email = c.email.trim().toLowerCase();
        return { email, contact_id: EMAIL.test(email) ? upsertPerson(ws, { ...c, email }, 'sios', { emailOnly: true })!.id : null };
      }),
    ),
  };
}));

route(siosRouter, 'get', '/dnc/check', { ...S, summary: 'Whether an email or its @domain is on the do-not-contact list (service key only)', query: dncQuery }, h((req) => {
  const ws = siosWorkspaceId(req);
  return { blocked: isSuppressed(ws, parse(dncQuery, req.query).email) };
}));

route(siosRouter, 'post', '/dnc', { ...S, summary: 'Add an email or @domain to the do-not-contact list (service key only)', body: dncBody }, h((req) => {
  const ws = siosWorkspaceId(req);
  const b = parse(dncBody, req.body);
  return { ok: true, added: addSuppressions(ws, [b.email], b.reason, 'sios').added === 1 };
}));
