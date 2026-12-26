// Users, workspaces, memberships, invitations, API keys and stored credentials.
import { one, all, run, insert, update, newId, now, tx, parseJson } from '../db/index.ts';
import { badRequest, conflict, forbidden, notFound, planLimit } from '../lib/http.ts';
import { hashPassword, randomToken, sha256, encryptJson, decryptJson, maskSecret } from '../lib/crypto.ts';
import { grantPlanCredits, getPlan } from '../lib/credits.ts';
import { audit } from '../lib/audit.ts';
import { sendSystemMail } from '../lib/mailer.ts';
import { config } from '../config.ts';
import type { Role } from '../lib/auth.ts';
import { getProvider, makeCtx } from '../providers/registry.ts';

export function slugify(s: string) {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'workspace'
  );
}

export function createUser(email: string, name: string, password: string | null, verified = false) {
  const e = email.trim().toLowerCase();
  if (one('SELECT 1 FROM users WHERE email = ?', e)) throw conflict('An account with this email already exists');
  const u = insert('users', {
    id: newId('usr'),
    email: e,
    name: name.trim(),
    password_hash: password ? hashPassword(password) : null,
    email_verified_at: verified ? now() : null,
    is_platform_admin: 0,
    settings: {},
    created_at: now(),
    updated_at: now(),
  });
  return u;
}

export function createWorkspace(name: string, ownerId: string, planId = 'free') {
  return tx(() => {
    let slug = slugify(name);
    if (one('SELECT 1 FROM workspaces WHERE slug = ?', slug)) slug = `${slug}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const id = newId('ws');
    insert('workspaces', {
      id,
      name,
      slug,
      plan_id: planId,
      data_credits: 0,
      action_credits: 0,
      settings: { timezone: 'UTC', enrichment_reuse_days: 30, data_retention_days: null, ai_provider: null },
      created_by: ownerId,
      created_at: now(),
      updated_at: now(),
    });
    insert('memberships', { id: newId('mem'), workspace_id: id, user_id: ownerId, role: 'owner', created_at: now() });
    const start = new Date();
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 1);
    insert('subscriptions', { id: newId('sub'), workspace_id: id, plan_id: planId, status: 'active', period_start: start.toISOString(), period_end: end.toISOString(), cancel_at_period_end: 0, created_at: now(), updated_at: now() });
    grantPlanCredits(id, planId, ownerId);
    audit(id, { type: 'user', id: ownerId }, 'workspace.created', { type: 'workspace', id }, { name });
    return one<any>('SELECT * FROM workspaces WHERE id = ?', id);
  });
}

export function workspacesFor(userId: string) {
  return all<any>(
    `SELECT w.id, w.name, w.slug, w.plan_id, w.data_credits, w.action_credits, m.role FROM workspaces w
     JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = ? AND w.deleted_at IS NULL ORDER BY w.created_at`,
    userId,
  );
}

export function workspaceDetail(id: string) {
  const w = one<any>('SELECT * FROM workspaces WHERE id = ?', id);
  if (!w) throw notFound('Workspace');
  return { ...w, settings: parseJson(w.settings, {}), plan: getPlan(w.plan_id), subscription: one<any>('SELECT * FROM subscriptions WHERE workspace_id = ?', id) };
}

export function updateWorkspaceSettings(id: string, patch: { name?: string; settings?: Record<string, any> }) {
  const w = workspaceDetail(id);
  update('workspaces', id, { name: patch.name, settings: patch.settings ? JSON.stringify({ ...w.settings, ...patch.settings }) : undefined, updated_at: now() });
  return workspaceDetail(id);
}

export function members(workspaceId: string) {
  return all<any>(
    `SELECT m.id, m.role, m.team, m.created_at, u.id AS user_id, u.email, u.name, u.last_login_at FROM memberships m
     JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at`,
    workspaceId,
  );
}

export function changeRole(workspaceId: string, actorRole: Role, membershipId: string, role: Role) {
  const m = one<any>('SELECT * FROM memberships WHERE id = ? AND workspace_id = ?', membershipId, workspaceId);
  if (!m) throw notFound('Member');
  if (m.role === 'owner' && role !== 'owner') {
    const owners = one<any>("SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND role = 'owner'", workspaceId)!.n;
    if (owners <= 1) throw badRequest('A workspace must keep at least one owner');
  }
  if ((role === 'owner' || m.role === 'owner' || m.role === 'admin') && actorRole !== 'owner') throw forbidden('Only owners can change owner or admin roles');
  run('UPDATE memberships SET role = ? WHERE id = ?', role, membershipId);
  return one<any>('SELECT * FROM memberships WHERE id = ?', membershipId);
}

export function removeMember(workspaceId: string, actorRole: Role, membershipId: string) {
  const m = one<any>('SELECT * FROM memberships WHERE id = ? AND workspace_id = ?', membershipId, workspaceId);
  if (!m) throw notFound('Member');
  if (m.role === 'owner') {
    const owners = one<any>("SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND role = 'owner'", workspaceId)!.n;
    if (owners <= 1) throw badRequest('Cannot remove the last owner');
    if (actorRole !== 'owner') throw forbidden('Only owners can remove owners');
  }
  if (m.role === 'admin' && actorRole !== 'owner') throw forbidden('Only owners can remove admins');
  run('DELETE FROM memberships WHERE id = ?', membershipId);
  return m;
}

export async function invite(workspaceId: string, email: string, role: Exclude<Role, 'owner'>, invitedBy: string) {
  const e = email.trim().toLowerCase();
  const ws = workspaceDetail(workspaceId);
  const seats = one<any>('SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ?', workspaceId)!.n + one<any>('SELECT COUNT(*) AS n FROM invitations WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?', workspaceId, now())!.n;
  if (seats >= ws.plan.seats) throw planLimit(`Your ${ws.plan.name} plan includes ${ws.plan.seats} seats`);
  if (one('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.email = ?', workspaceId, e)) throw conflict(`${e} is already a member`);
  run("UPDATE invitations SET revoked_at = ? WHERE workspace_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL", now(), workspaceId, e);
  const token = randomToken(24);
  const inv = insert('invitations', { id: newId('inv'), workspace_id: workspaceId, email: e, role, token_hash: sha256(token), invited_by: invitedBy, created_at: now(), expires_at: new Date(Date.now() + 7 * 86400_000).toISOString() });
  const inviter = one<any>('SELECT name, email FROM users WHERE id = ?', invitedBy);
  const link = `${config.publicUrl}/invite/${token}`;
  const mail = await sendSystemMail(e, `${inviter?.name || inviter?.email} invited you to ${ws.name} on Loam`, `You've been invited to join ${ws.name} as ${role}.\n\nAccept the invitation: ${link}\n\nThis link expires in 7 days.`);
  return { invitation: { ...inv, token_hash: undefined }, link, mailed: mail.ok };
}

export function invitationByToken(token: string) {
  const inv = one<any>('SELECT i.*, w.name AS workspace_name FROM invitations i JOIN workspaces w ON w.id = i.workspace_id WHERE i.token_hash = ?', sha256(token));
  if (!inv || inv.revoked_at || inv.accepted_at || inv.expires_at < now()) return null;
  return inv;
}

export function acceptInvitation(token: string, userId: string) {
  const inv = invitationByToken(token);
  if (!inv) throw badRequest('This invitation is invalid or has expired');
  const u = one<any>('SELECT email FROM users WHERE id = ?', userId)!;
  if (u.email.toLowerCase() !== inv.email.toLowerCase()) throw forbidden(`This invitation was sent to ${inv.email}. Sign in with that address to accept it.`);
  tx(() => {
    if (!one('SELECT 1 FROM memberships WHERE workspace_id = ? AND user_id = ?', inv.workspace_id, userId)) {
      insert('memberships', { id: newId('mem'), workspace_id: inv.workspace_id, user_id: userId, role: inv.role, created_at: now() });
    }
    run('UPDATE invitations SET accepted_at = ? WHERE id = ?', now(), inv.id);
    // Accepting an emailed invitation proves control of the address.
    run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', now(), userId);
  });
  audit(inv.workspace_id, { type: 'user', id: userId }, 'member.joined', { type: 'user', id: userId }, { role: inv.role });
  return { workspace_id: inv.workspace_id, role: inv.role };
}

export function listInvitations(workspaceId: string) {
  return all<any>('SELECT id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at FROM invitations WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
}

// ---------------------------------------------------------------------------------------- API keys

export function createApiKey(workspaceId: string, name: string, role: Exclude<Role, 'owner'>, userId: string) {
  const secret = `lk_${randomToken(30)}`;
  const k = insert('api_keys', { id: newId('key'), workspace_id: workspaceId, name, prefix: secret.slice(0, 10), key_hash: sha256(secret), role, created_by: userId, created_at: now() });
  return { ...k, key_hash: undefined, secret };
}

export function listApiKeys(workspaceId: string) {
  return all<any>('SELECT id, name, prefix, role, created_by, created_at, last_used_at, revoked_at FROM api_keys WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
}

export function revokeApiKey(workspaceId: string, id: string) {
  if (!run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL', now(), id, workspaceId).changes) throw notFound('API key');
}

// ---------------------------------------------------------------------------------------- credentials

export function listCredentials(workspaceId: string) {
  return all<any>('SELECT * FROM credentials WHERE workspace_id = ? ORDER BY provider, created_at', workspaceId).map(publicCredential);
}

export function publicCredential(c: any) {
  let preview: Record<string, string> = {};
  try {
    const s = decryptJson<Record<string, string>>(c.secret_enc);
    preview = Object.fromEntries(Object.entries(s).filter(([k]) => !['refresh_token'].includes(k)).map(([k, v]) => [k, maskSecret(String(v))]));
  } catch {
    preview = {};
  }
  return { id: c.id, provider: c.provider, label: c.label, auth_type: c.auth_type, status: c.status, meta: parseJson(c.meta, {}), last_verified_at: c.last_verified_at, last_error: c.last_error, created_by: c.created_by, created_at: c.created_at, updated_at: c.updated_at, preview };
}

export function saveCredential(workspaceId: string, data: { provider: string; label?: string; secret: Record<string, string>; meta?: Record<string, any>; id?: string }, userId: string | null) {
  const provider = getProvider(data.provider, workspaceId);
  if (!provider) throw badRequest(`Unknown provider ${data.provider}`);
  for (const f of provider.auth.fields ?? []) {
    if (!f.optional && !data.secret[f.key] && !data.id) throw badRequest(`${f.label} is required`);
  }
  const clean = Object.fromEntries(Object.entries(data.secret).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([k, v]) => [k, String(v).trim()]));
  if (data.id) {
    const c = one<any>('SELECT * FROM credentials WHERE id = ? AND workspace_id = ?', data.id, workspaceId);
    if (!c) throw notFound('Connection');
    const merged = { ...decryptJson(c.secret_enc), ...clean };
    update('credentials', data.id, { label: data.label ?? c.label, secret_enc: encryptJson(merged), meta: data.meta ? JSON.stringify(data.meta) : undefined, status: 'unverified', last_error: null, updated_at: now() });
    return publicCredential(one('SELECT * FROM credentials WHERE id = ?', data.id));
  }
  const c = insert('credentials', {
    id: newId('crd'),
    workspace_id: workspaceId,
    provider: provider.id,
    label: data.label ?? `${provider.name}`,
    auth_type: provider.auth.type,
    secret_enc: encryptJson(clean),
    meta: data.meta ?? {},
    status: 'unverified',
    created_by: userId,
    created_at: now(),
    updated_at: now(),
  });
  return publicCredential(c);
}

// Validates a stored credential with the provider's cheapest authenticated call.
export async function testCredential(workspaceId: string, id: string) {
  const c = one<any>('SELECT * FROM credentials WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!c) throw notFound('Connection');
  const provider = getProvider(c.provider, workspaceId);
  if (!provider) throw badRequest('Provider no longer exists');
  if (!provider.test) {
    update('credentials', id, { status: 'unverified', last_error: 'This provider has no credential check; it will be validated on first use', updated_at: now() });
    return { ok: null, detail: 'No validation endpoint for this provider; the key will be checked on first use.' };
  }
  const ctx = makeCtx(workspaceId, provider, { secret: decryptJson(c.secret_enc), keySource: 'workspace', credentialId: id, meta: parseJson(c.meta, {}) });
  try {
    const r = await provider.test(ctx);
    update('credentials', id, { status: r.ok ? 'valid' : 'invalid', last_verified_at: now(), last_error: r.ok ? null : r.detail, meta: r.meta ? JSON.stringify({ ...parseJson(c.meta, {}), ...r.meta }) : undefined, updated_at: now() });
    return r;
  } catch (e: any) {
    update('credentials', id, { status: 'invalid', last_verified_at: now(), last_error: String(e?.message ?? e).slice(0, 500), updated_at: now() });
    return { ok: false, detail: String(e?.message ?? e) };
  }
}

export function deleteCredential(workspaceId: string, id: string) {
  if (!run('DELETE FROM credentials WHERE id = ? AND workspace_id = ?', id, workspaceId).changes) throw notFound('Connection');
}
