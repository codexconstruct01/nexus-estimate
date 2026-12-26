// Authentication (cookie sessions + workspace API keys) and role-based workspace authorization.
import type { Request, Response, NextFunction } from 'express5';
import { one, run, insert, newId, now, parseJson } from '../db/index.ts';
import { config } from '../config.ts';
import { randomToken, safeEqual, sha256 } from './crypto.ts';
import { HttpError, forbidden, unauthorized, notFound } from './http.ts';
import { checkRate } from './ratelimit.ts';

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };

export function roleAtLeast(role: Role | undefined, min: Role): boolean {
  return !!role && RANK[role] >= RANK[min];
}

export interface AuthContext {
  kind: 'session' | 'api_key';
  userId: string | null;
  user?: { id: string; email: string; name: string; is_platform_admin: number; email_verified_at: string | null };
  sessionId?: string;
  service?: boolean; // authenticated with SIOS_SERVICE_KEY, acting as the SIOS owner account
  apiKey?: { id: string; workspace_id: string; role: Role; name: string };
}

export interface WorkspaceContext {
  id: string;
  name: string;
  slug: string;
  plan_id: string;
  settings: Record<string, any>;
  role: Role;
}

export const SESSION_COOKIE = 'loam_session';

export function createSession(res: Response, userId: string, req: Request) {
  const token = randomToken(32);
  const ts = now();
  insert('sessions', {
    id: sha256(token),
    user_id: userId,
    ip: req.ip ?? null,
    user_agent: String(req.headers['user-agent'] ?? '').slice(0, 300),
    created_at: ts,
    last_seen_at: ts,
    expires_at: new Date(Date.now() + config.sessionDays * 86400_000).toISOString(),
  });
  run('UPDATE users SET last_login_at = ? WHERE id = ?', ts, userId);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    // Behind the SIOS proxy one instance is reached over https and directly on 127.0.0.1, so follow the request.
    secure: config.sios.proxyKey ? req.secure : config.publicUrl.startsWith('https://'),
    maxAge: config.sessionDays * 86400_000,
    path: '/',
  });
  return token;
}

export function destroySession(req: Request, res: Response) {
  if (req.auth?.sessionId) run('DELETE FROM sessions WHERE id = ?', req.auth.sessionId);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

interface SiosOwner {
  id: string;
  email: string;
  name: string;
  is_platform_admin: number;
  email_verified_at: string | null;
}

// The account SIOS single sign-on acts as: SIOS_OWNER_EMAIL when set, otherwise the oldest platform admin, otherwise
// the owner of the oldest workspace.
export function siosOwner(): SiosOwner | undefined {
  const cols = 'u.id, u.email, u.name, u.is_platform_admin, u.email_verified_at';
  if (config.sios.ownerEmail) return one<SiosOwner>(`SELECT ${cols} FROM users u WHERE u.email = ? AND u.disabled_at IS NULL`, config.sios.ownerEmail);
  return (
    one<SiosOwner>(`SELECT ${cols} FROM users u WHERE u.is_platform_admin = 1 AND u.disabled_at IS NULL ORDER BY u.created_at, u.id LIMIT 1`) ??
    one<SiosOwner>(
      `SELECT ${cols} FROM users u JOIN memberships m ON m.user_id = u.id JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.role = 'owner' AND w.deleted_at IS NULL AND u.disabled_at IS NULL ORDER BY w.created_at, u.id LIMIT 1`,
    )
  );
}

export const noSiosOwner = () => new HttpError(503, 'sios_owner_missing', 'No account is available for SIOS sign-on');

// Resolves the caller from a session cookie, `Authorization: Bearer lk_...` or the SIOS service key. Does not reject
// anonymous calls.
export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const authz = req.headers.authorization;
  if (authz?.startsWith('Bearer ')) {
    const key = authz.slice(7).trim();
    if (config.sios.serviceKey && safeEqual(key, config.sios.serviceKey)) {
      const owner = siosOwner();
      if (!owner) return next(noSiosOwner());
      const rl = checkRate('api:sios', config.rateLimitPerMinute, 60_000);
      if (!rl.ok) return next(new HttpError(429, 'rate_limited', `Rate limit exceeded; retry in ${Math.ceil(rl.retryMs / 1000)}s`));
      req.auth = { kind: 'session', userId: owner.id, user: owner, service: true };
      return next();
    }
    const row = one<any>('SELECT id, workspace_id, role, name FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL', sha256(key));
    if (!row) return next(unauthorized('Invalid API key'));
    const rl = checkRate(`api:${row.id}`, config.rateLimitPerMinute, 60_000);
    if (!rl.ok) return next(new HttpError(429, 'rate_limited', `Rate limit exceeded; retry in ${Math.ceil(rl.retryMs / 1000)}s`));
    run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), row.id);
    req.auth = { kind: 'api_key', userId: null, apiKey: row };
    return next();
  }
  const token = readCookie(req, SESSION_COOKIE);
  if (token) {
    const sid = sha256(token);
    const s = one<any>(
      `SELECT s.id, s.expires_at, s.last_seen_at, u.id AS uid, u.email, u.name, u.is_platform_admin, u.email_verified_at, u.disabled_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
      sid,
    );
    if (s && s.expires_at > now() && !s.disabled_at) {
      // Cookie-authenticated writes must carry the client header; browsers cannot add it cross-site without CORS.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-loam-client'] !== 'web') {
        return next(new HttpError(403, 'csrf', 'Missing X-Loam-Client header'));
      }
      if (Date.now() - Date.parse(s.last_seen_at) > 5 * 60_000) run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now(), sid);
      req.auth = {
        kind: 'session',
        userId: s.uid,
        sessionId: sid,
        user: { id: s.uid, email: s.email, name: s.name, is_platform_admin: s.is_platform_admin, email_verified_at: s.email_verified_at },
      };
    }
  }
  next();
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth?.userId) return next(unauthorized());
  if (config.requireEmailVerification && !req.auth.service && !req.auth.user?.email_verified_at) {
    return next(new HttpError(403, 'email_unverified', 'Verify your email address to continue'));
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) return next(unauthorized());
  next();
}

// Loads the workspace named by :ws (id or slug) and enforces the minimum role for this route.
export function workspace(minRole: Role = 'viewer') {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(unauthorized());
    const ref = req.params.ws;
    const ws = one<any>('SELECT * FROM workspaces WHERE (id = ? OR slug = ?) AND deleted_at IS NULL', ref, ref);
    if (!ws) return next(notFound('Workspace'));
    let role: Role | undefined;
    if (req.auth.kind === 'api_key') {
      if (req.auth.apiKey!.workspace_id !== ws.id) return next(forbidden('API key does not belong to this workspace'));
      role = req.auth.apiKey!.role;
    } else {
      role = one<{ role: Role }>('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?', ws.id, req.auth.userId)?.role;
      if (!role) return next(notFound('Workspace'));
      // The hub has admin rights in every workspace the owner belongs to, like the admin API key it replaces.
      if (req.auth.service && !roleAtLeast(role, 'admin')) role = 'admin';
    }
    if (!roleAtLeast(role, minRole)) return next(forbidden(`This action requires the ${minRole} role`));
    req.ws = { id: ws.id, name: ws.name, slug: ws.slug, plan_id: ws.plan_id, settings: parseJson(ws.settings, {}), role };
    next();
  };
}

export function actor(req: Request): { type: string; id: string | null } {
  if (req.auth?.kind === 'api_key') return { type: 'api_key', id: req.auth.apiKey!.id };
  return { type: 'user', id: req.auth?.userId ?? null };
}

export function issueAuthToken(userId: string | null, kind: string, ttlMinutes: number, data: Record<string, unknown> = {}) {
  const token = randomToken(24);
  insert('auth_tokens', {
    id: newId('atk'),
    user_id: userId,
    kind,
    token_hash: sha256(token),
    data,
    expires_at: new Date(Date.now() + ttlMinutes * 60_000).toISOString(),
    created_at: now(),
  });
  return token;
}

export function consumeAuthToken(token: string, kind: string) {
  const row = one<any>('SELECT * FROM auth_tokens WHERE token_hash = ? AND kind = ?', sha256(token), kind);
  if (!row || row.used_at || row.expires_at < now()) return null;
  run('UPDATE auth_tokens SET used_at = ? WHERE id = ?', now(), row.id);
  return { ...row, data: parseJson(row.data, {}) };
}
