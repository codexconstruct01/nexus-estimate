// Workspace administration: settings, members, invitations, API keys, audit log, notifications, connections
// (credentials), the provider catalog, custom providers, knowledge base, global search and the realtime stream.
import { Router } from 'express5';
import { z } from 'zod';
import { h, parse, route, badRequest, notFound, paging } from '../lib/http.ts';
import { workspace, actor, requireUser, type Role } from '../lib/auth.ts';
import { audit, listNotifications, markNotificationsRead } from '../lib/audit.ts';
import { subscribe } from '../lib/events.ts';
import { one, all, insert, update, run, newId, now, parseJson } from '../db/index.ts';
import { balances } from '../lib/credits.ts';
import {
  workspaceDetail, updateWorkspaceSettings, members, changeRole, removeMember, invite, listInvitations, createApiKey, listApiKeys, revokeApiKey,
  listCredentials, saveCredential, testCredential, deleteCredential, createWorkspace,
} from '../services/workspaces.ts';
import { listProviders, providerSummary, listCustomProviders, getProvider } from '../providers/registry.ts';
import { customProviderSchema } from '../providers/custom.ts';
import { MODELS } from '../providers/ai.ts';
import { searchIndex, indexEntity, removeFromIndex } from '../services/search.ts';

export const workspaceRouter = Router({ mergeParams: true });
const P = '/api/w/{ws}';
const tag = (t: string) => ({ tag: t, prefix: P });

route(workspaceRouter, 'get', '', { ...tag('Workspace'), summary: 'Workspace details, plan and balances' }, workspace('viewer'), h((req) => ({ ...workspaceDetail(req.ws!.id), role: req.ws!.role, balances: balances(req.ws!.id) })));

const settingsBody = z.object({
  name: z.string().min(1).max(120).optional(),
  settings: z
    .object({
      timezone: z.string().max(64).optional(),
      enrichment_reuse_days: z.union([z.literal(0), z.literal(7), z.literal(30), z.literal(60), z.literal(90)]).optional(),
      data_retention_days: z.number().int().min(1).max(3650).nullable().optional(),
      monthly_data_budget: z.number().min(0).nullable().optional(),
      monthly_action_budget: z.number().min(0).nullable().optional(),
      ai_provider: z.enum(['anthropic', 'openai', 'google']).nullable().optional(),
      company_address: z.string().max(300).optional(),
      notify_on_run_complete: z.boolean().optional(),
      slack_credential_id: z.string().nullable().optional(),
      slack_channel: z.string().max(100).optional(),
      disabled_providers: z.array(z.string().max(60)).max(200).optional(),
    })
    .optional(),
});
route(workspaceRouter, 'patch', '', { ...tag('Workspace'), summary: 'Update workspace name and settings', body: settingsBody, minRole: 'admin' }, workspace('admin'), h((req) => {
  const b = parse(settingsBody, req.body);
  const w = updateWorkspaceSettings(req.ws!.id, b);
  audit(req.ws!.id, actor(req), 'workspace.updated', { type: 'workspace', id: req.ws!.id }, b, req.ip);
  return w;
}));

route(workspaceRouter, 'delete', '', { ...tag('Workspace'), summary: 'Delete the workspace (owner only)', minRole: 'owner' }, workspace('owner'), h((req) => {
  if (req.body?.confirm !== req.ws!.name) throw badRequest('Type the workspace name to confirm deletion');
  run('UPDATE workspaces SET deleted_at = ? WHERE id = ?', now(), req.ws!.id);
  audit(req.ws!.id, actor(req), 'workspace.deleted', { type: 'workspace', id: req.ws!.id }, {}, req.ip);
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- members & invitations

route(workspaceRouter, 'get', '/members', { ...tag('Members'), summary: 'List members' }, workspace('viewer'), h((req) => ({ members: members(req.ws!.id), invitations: req.ws!.role === 'viewer' ? [] : listInvitations(req.ws!.id) })));

const inviteBody = z.object({ email: z.string().email(), role: z.enum(['admin', 'editor', 'viewer']) });
route(workspaceRouter, 'post', '/invitations', { ...tag('Members'), summary: 'Invite a user by email', body: inviteBody, minRole: 'admin' }, workspace('admin'), requireUser, h(async (req, res) => {
  const b = parse(inviteBody, req.body);
  if (b.role === 'admin' && req.ws!.role !== 'owner') throw badRequest('Only owners can invite admins');
  const r = await invite(req.ws!.id, b.email, b.role, req.auth!.userId!);
  audit(req.ws!.id, actor(req), 'member.invited', { type: 'invitation', id: r.invitation.id }, { email: b.email, role: b.role }, req.ip);
  res.status(201);
  return r;
}));

route(workspaceRouter, 'delete', '/invitations/:id', { ...tag('Members'), summary: 'Revoke an invitation', minRole: 'admin' }, workspace('admin'), h((req) => {
  if (!run('UPDATE invitations SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL', now(), req.params.id, req.ws!.id).changes) throw notFound('Invitation');
  audit(req.ws!.id, actor(req), 'member.invitation_revoked', { type: 'invitation', id: String(req.params.id) }, {}, req.ip);
  return { ok: true };
}));

route(workspaceRouter, 'patch', '/members/:id', { ...tag('Members'), summary: 'Change a member role', body: z.object({ role: z.enum(['owner', 'admin', 'editor', 'viewer']) }), minRole: 'admin' }, workspace('admin'), h((req) => {
  const role = parse(z.object({ role: z.enum(['owner', 'admin', 'editor', 'viewer']) }), req.body).role as Role;
  const m = changeRole(req.ws!.id, req.ws!.role, String(req.params.id), role);
  audit(req.ws!.id, actor(req), 'member.role_changed', { type: 'membership', id: m.id }, { role }, req.ip);
  return m;
}));

route(workspaceRouter, 'delete', '/members/:id', { ...tag('Members'), summary: 'Remove a member', minRole: 'admin' }, workspace('admin'), h((req) => {
  const m = removeMember(req.ws!.id, req.ws!.role, String(req.params.id));
  audit(req.ws!.id, actor(req), 'member.removed', { type: 'user', id: m.user_id }, {}, req.ip);
  return { ok: true };
}));

route(workspaceRouter, 'post', '/leave', { ...tag('Members'), summary: 'Leave this workspace' }, workspace('viewer'), requireUser, h((req) => {
  const m = one<any>('SELECT id FROM memberships WHERE workspace_id = ? AND user_id = ?', req.ws!.id, req.auth!.userId);
  removeMember(req.ws!.id, 'owner', m.id);
  return { ok: true };
}));

route(workspaceRouter, 'post', '/workspaces', { ...tag('Workspace'), summary: 'Create another workspace', body: z.object({ name: z.string().min(1).max(120) }) }, workspace('viewer'), requireUser, h((req, res) => {
  const name = parse(z.object({ name: z.string().min(1).max(120) }), req.body).name;
  res.status(201);
  return createWorkspace(name, req.auth!.userId!);
}));

// ----------------------------------------------------------------------------------- API keys

route(workspaceRouter, 'get', '/api-keys', { ...tag('API keys'), summary: 'List API keys', minRole: 'admin' }, workspace('admin'), h((req) => listApiKeys(req.ws!.id)));

const keyBody = z.object({ name: z.string().min(1).max(80), role: z.enum(['admin', 'editor', 'viewer']).default('editor') });
route(workspaceRouter, 'post', '/api-keys', { ...tag('API keys'), summary: 'Create an API key (secret shown once)', body: keyBody, minRole: 'admin' }, workspace('admin'), requireUser, h((req, res) => {
  const b = parse(keyBody, req.body);
  const k = createApiKey(req.ws!.id, b.name, b.role, req.auth!.userId!);
  audit(req.ws!.id, actor(req), 'api_key.created', { type: 'api_key', id: k.id }, { name: b.name, role: b.role }, req.ip);
  res.status(201);
  return k;
}));

route(workspaceRouter, 'delete', '/api-keys/:id', { ...tag('API keys'), summary: 'Revoke an API key', minRole: 'admin' }, workspace('admin'), h((req) => {
  revokeApiKey(req.ws!.id, String(req.params.id));
  audit(req.ws!.id, actor(req), 'api_key.revoked', { type: 'api_key', id: String(req.params.id) }, {}, req.ip);
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- audit & notifications

route(workspaceRouter, 'get', '/audit-logs', { ...tag('Audit'), summary: 'Audit log (filter by action, actor, target)', minRole: 'admin' }, workspace('admin'), h((req) => {
  const { limit, offset } = paging(req.query, 100);
  const where = ['workspace_id = ?'];
  const params: any[] = [req.ws!.id];
  if (req.query.action) {
    where.push('action LIKE ?');
    params.push(`${req.query.action}%`);
  }
  if (req.query.actor_id) {
    where.push('actor_id = ?');
    params.push(req.query.actor_id);
  }
  if (req.query.target_id) {
    where.push('target_id = ?');
    params.push(req.query.target_id);
  }
  const rows = all<any>(`SELECT a.*, u.email AS actor_email FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE ${where.map((w) => 'a.' + w).join(' AND ')} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  return { items: rows.map((r) => ({ ...r, data: parseJson(r.data, {}) })), total: one<any>(`SELECT COUNT(*) AS n FROM audit_logs WHERE ${where.join(' AND ')}`, ...params)!.n };
}));

route(workspaceRouter, 'get', '/notifications', { ...tag('Notifications'), summary: 'Notifications for the current user' }, workspace('viewer'), requireUser, h((req) => {
  const items = listNotifications(req.ws!.id, req.auth!.userId!, 100);
  return { items, unread: items.filter((i) => !i.read).length };
}));

route(workspaceRouter, 'post', '/notifications/read', { ...tag('Notifications'), summary: 'Mark notifications read', body: z.object({ ids: z.union([z.array(z.string()), z.literal('all')]) }) }, workspace('viewer'), requireUser, h((req) => {
  markNotificationsRead(req.ws!.id, req.auth!.userId!, req.body?.ids === 'all' ? 'all' : (req.body?.ids ?? []));
  return { ok: true };
}));

route(workspaceRouter, 'get', '/activity', { ...tag('Notifications'), summary: 'Workspace activity feed (total in x-total-count)' }, workspace('viewer'), h((req, res) => {
  const { limit, offset } = paging(req.query, 50);
  res.setHeader('x-total-count', String(one<any>('SELECT COUNT(*) AS n FROM audit_logs WHERE workspace_id = ?', req.ws!.id)!.n));
  return all<any>(
    `SELECT a.id, a.action, a.target_type, a.target_id, a.data, a.created_at, a.actor_type, u.name AS actor_name, u.email AS actor_email
     FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE a.workspace_id = ? ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
    req.ws!.id,
    limit,
    offset,
  ).map((r) => ({ ...r, data: parseJson(r.data, {}) }));
}));

// ----------------------------------------------------------------------------------- providers & connections

route(workspaceRouter, 'get', '/providers', { ...tag('Integrations'), summary: 'Provider catalog with availability for this workspace' }, workspace('viewer'), h((req) => {
  const builtIn = listProviders().map((p) => providerSummary(req.ws!.id, p));
  const custom = listCustomProviders(req.ws!.id).map((p) => providerSummary(req.ws!.id, p));
  return { providers: [...builtIn, ...custom], ai_models: MODELS };
}));

route(workspaceRouter, 'get', '/providers/:id', { ...tag('Integrations'), summary: 'One provider with operations and connection status' }, workspace('viewer'), h((req) => {
  const p = getProvider(String(req.params.id), req.ws!.id);
  if (!p) throw notFound('Provider');
  return { ...providerSummary(req.ws!.id, p), connections: listCredentials(req.ws!.id).filter((c) => c.provider === p.id) };
}));

route(workspaceRouter, 'get', '/connections', { ...tag('Integrations'), summary: 'Stored connections (secrets masked)' }, workspace('viewer'), h((req) => listCredentials(req.ws!.id)));

const connBody = z.object({ provider: z.string(), label: z.string().max(120).optional(), secret: z.record(z.string(), z.string()), meta: z.record(z.string(), z.any()).optional(), test: z.boolean().optional() });
route(workspaceRouter, 'post', '/connections', { ...tag('Integrations'), summary: 'Add a connection (API key or credentials)', body: connBody, minRole: 'editor' }, workspace('editor'), h(async (req, res) => {
  const b = parse(connBody, req.body);
  const c = saveCredential(req.ws!.id, b, req.auth!.userId);
  audit(req.ws!.id, actor(req), 'connection.created', { type: 'credential', id: c.id }, { provider: b.provider }, req.ip);
  const test = b.test === false ? null : await testCredential(req.ws!.id, c.id);
  res.status(201);
  return { connection: listCredentials(req.ws!.id).find((x) => x.id === c.id), test };
}));

route(workspaceRouter, 'patch', '/connections/:id', { ...tag('Integrations'), summary: 'Update a connection', body: connBody.partial(), minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const existing = one<any>('SELECT provider FROM credentials WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id);
  if (!existing) throw notFound('Connection');
  const b = parse(connBody.partial(), req.body);
  saveCredential(req.ws!.id, { provider: existing.provider, label: b.label, secret: b.secret ?? {}, meta: b.meta, id: String(req.params.id) }, req.auth!.userId);
  audit(req.ws!.id, actor(req), 'connection.updated', { type: 'credential', id: String(req.params.id) }, {}, req.ip);
  return { connection: listCredentials(req.ws!.id).find((x) => x.id === req.params.id), test: await testCredential(req.ws!.id, String(req.params.id)) };
}));

route(workspaceRouter, 'post', '/connections/:id/test', { ...tag('Integrations'), summary: 'Validate a connection with the provider', minRole: 'editor' }, workspace('editor'), h(async (req) => ({ test: await testCredential(req.ws!.id, String(req.params.id)), connection: listCredentials(req.ws!.id).find((x) => x.id === req.params.id) })));

route(workspaceRouter, 'delete', '/connections/:id', { ...tag('Integrations'), summary: 'Delete a connection', minRole: 'editor' }, workspace('editor'), h((req) => {
  const c = one<any>('SELECT created_by FROM credentials WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id);
  if (!c) throw notFound('Connection');
  // Editors may remove their own connections; removing someone else's requires admin.
  if (c.created_by !== req.auth!.userId && !['admin', 'owner'].includes(req.ws!.role)) throw badRequest('Only admins can delete connections created by others');
  deleteCredential(req.ws!.id, String(req.params.id));
  audit(req.ws!.id, actor(req), 'connection.deleted', { type: 'credential', id: String(req.params.id) }, {}, req.ip);
  return { ok: true };
}));

route(workspaceRouter, 'get', '/provider-usage', { ...tag('Integrations'), summary: 'Provider call log and per-provider stats' }, workspace('viewer'), h((req) => {
  const since = String(req.query.since ?? new Date(Date.now() - 30 * 86400_000).toISOString());
  return {
    stats: all<any>(
      `SELECT provider, COUNT(*) AS calls, SUM(status = 'found') AS found, SUM(status = 'not_found') AS not_found, SUM(status = 'error') AS errors, SUM(status = 'rate_limited') AS rate_limited,
       ROUND(SUM(data_credits), 2) AS data_credits, CAST(AVG(latency_ms) AS INTEGER) AS avg_latency_ms FROM provider_calls WHERE workspace_id = ? AND created_at >= ? GROUP BY provider ORDER BY calls DESC`,
      req.ws!.id,
      since,
    ),
    recent: all<any>('SELECT * FROM provider_calls WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100', req.ws!.id),
  };
}));

// Custom HTTP providers (integration SDK).
route(workspaceRouter, 'get', '/custom-providers', { ...tag('Integrations'), summary: 'List custom HTTP providers' }, workspace('viewer'), h((req) => all<any>('SELECT * FROM custom_providers WHERE workspace_id = ? ORDER BY name', req.ws!.id).map((r) => ({ ...r, definition: parseJson(r.definition, {}) }))));

const cpBody = z.object({ name: z.string().min(1).max(80), definition: customProviderSchema });
route(workspaceRouter, 'post', '/custom-providers', { ...tag('Integrations'), summary: 'Create a custom HTTP provider', body: cpBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(cpBody, req.body);
  const row = insert('custom_providers', { id: newId('cpv'), workspace_id: req.ws!.id, name: b.name, definition: b.definition, created_by: req.auth!.userId, created_at: now(), updated_at: now() });
  audit(req.ws!.id, actor(req), 'custom_provider.created', { type: 'custom_provider', id: row.id }, { name: b.name }, req.ip);
  res.status(201);
  return row;
}));

route(workspaceRouter, 'put', '/custom-providers/:id', { ...tag('Integrations'), summary: 'Update a custom provider', body: cpBody, minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(cpBody, req.body);
  if (!run('UPDATE custom_providers SET name = ?, definition = ?, updated_at = ? WHERE id = ? AND workspace_id = ?', b.name, JSON.stringify(b.definition), now(), String(req.params.id), req.ws!.id).changes) throw notFound('Custom provider');
  audit(req.ws!.id, actor(req), 'custom_provider.updated', { type: 'custom_provider', id: String(req.params.id) }, { name: b.name }, req.ip);
  const row = one<any>('SELECT * FROM custom_providers WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id)!;
  return { ...row, definition: parseJson(row.definition, {}) };
}));

route(workspaceRouter, 'delete', '/custom-providers/:id', { ...tag('Integrations'), summary: 'Delete a custom provider', minRole: 'editor' }, workspace('editor'), h((req) => {
  if (!run('DELETE FROM custom_providers WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id).changes) throw notFound('Custom provider');
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- knowledge base

route(workspaceRouter, 'get', '/knowledge', { ...tag('Knowledge'), summary: 'Workspace knowledge base (ICP, personas, methodologies)' }, workspace('viewer'), h((req) => all<any>('SELECT * FROM knowledge_docs WHERE workspace_id = ? ORDER BY updated_at DESC', req.ws!.id).map((d) => ({ ...d, tags: parseJson(d.tags, []) }))));

const kbBody = z.object({ title: z.string().min(1).max(200), kind: z.enum(['note', 'methodology', 'icp', 'persona', 'playbook']).default('note'), content: z.string().max(100_000), tags: z.array(z.string()).max(20).default([]) });
route(workspaceRouter, 'post', '/knowledge', { ...tag('Knowledge'), summary: 'Add a knowledge document', body: kbBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(kbBody, req.body);
  const d = insert('knowledge_docs', { id: newId('kdc'), workspace_id: req.ws!.id, ...b, created_by: req.auth!.userId, created_at: now(), updated_at: now() });
  indexEntity(req.ws!.id, 'knowledge', d.id, b.title, b.content, `/settings/knowledge?doc=${d.id}`);
  res.status(201);
  return d;
}));

route(workspaceRouter, 'put', '/knowledge/:id', { ...tag('Knowledge'), summary: 'Update a knowledge document', body: kbBody, minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(kbBody, req.body);
  if (!run('UPDATE knowledge_docs SET title = ?, kind = ?, content = ?, tags = ?, updated_at = ? WHERE id = ? AND workspace_id = ?', b.title, b.kind, b.content, JSON.stringify(b.tags), now(), req.params.id, req.ws!.id).changes) throw notFound('Document');
  indexEntity(req.ws!.id, 'knowledge', String(req.params.id), b.title, b.content, `/settings/knowledge?doc=${req.params.id}`);
  return one('SELECT * FROM knowledge_docs WHERE id = ?', req.params.id);
}));

route(workspaceRouter, 'delete', '/knowledge/:id', { ...tag('Knowledge'), summary: 'Delete a knowledge document', minRole: 'editor' }, workspace('editor'), h((req) => {
  if (!run('DELETE FROM knowledge_docs WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id).changes) throw notFound('Document');
  removeFromIndex(req.ws!.id, 'knowledge', String(req.params.id));
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- search & realtime

route(workspaceRouter, 'get', '/search', { ...tag('Search'), summary: 'Global search across tables, workflows, agents, audiences, records and docs' }, workspace('viewer'), h((req) => searchIndex(req.ws!.id, String(req.query.q ?? ''), Math.min(Number(req.query.limit) || 20, 50))));

route(workspaceRouter, 'get', '/events', { ...tag('Realtime'), summary: 'Server-sent events stream (cell updates, run progress, notifications, credits)' }, workspace('viewer'), (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write(`event: hello\ndata: {"ok":true}\n\n`);
  const channels = String(req.query.channels ?? '').split(',').filter(Boolean);
  const off = subscribe(req.ws!.id, (ev) => {
    if (channels.length && !channels.some((c) => ev.channel === c || (c.endsWith('*') && ev.channel.startsWith(c.slice(0, -1))))) return;
    if (ev.channel === 'notifications' && (ev.data as any)?.user_id && (ev.data as any).user_id !== req.auth?.userId) return;
    res.write(`event: ${ev.type}\ndata: ${JSON.stringify({ channel: ev.channel, ...((ev.data as any) && typeof ev.data === 'object' ? { data: ev.data } : {}) })}\n\n`);
  });
  const ping = setInterval(() => res.write(`: ping\n\n`), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    off();
  });
});
