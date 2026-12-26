// Audit trail + in-app notifications + record timeline helpers.
import { insert, newId, now, all, one, run } from '../db/index.ts';
import { publish } from './events.ts';

export function audit(
  workspaceId: string | null,
  actor: { type: string; id: string | null },
  action: string,
  target?: { type: string; id: string } | null,
  data: Record<string, unknown> = {},
  ip?: string,
) {
  insert('audit_logs', {
    id: newId('aud'),
    workspace_id: workspaceId,
    actor_type: actor.type,
    actor_id: actor.id,
    action,
    target_type: target?.type ?? null,
    target_id: target?.id ?? null,
    data,
    ip: ip ?? null,
    created_at: now(),
  });
}

export function notify(
  workspaceId: string,
  n: { userId?: string | null; kind: string; title: string; body?: string; link?: string; data?: Record<string, unknown> },
) {
  const row = {
    id: newId('ntf'),
    workspace_id: workspaceId,
    user_id: n.userId ?? null,
    kind: n.kind,
    title: n.title,
    body: n.body ?? '',
    link: n.link ?? null,
    data: n.data ?? {},
    read_by: [],
    created_at: now(),
  };
  insert('notifications', row);
  publish(workspaceId, { channel: 'notifications', type: 'notification', data: row });
  return row;
}

export function listNotifications(workspaceId: string, userId: string, limit = 50) {
  return all<any>(
    `SELECT * FROM notifications WHERE workspace_id = ? AND (user_id IS NULL OR user_id = ?) ORDER BY created_at DESC LIMIT ?`,
    workspaceId,
    userId,
    limit,
  ).map((n) => {
    const readBy: string[] = JSON.parse(n.read_by);
    return { ...n, data: JSON.parse(n.data), read: readBy.includes(userId), read_by: undefined };
  });
}

export function markNotificationsRead(workspaceId: string, userId: string, ids: string[] | 'all') {
  const rows =
    ids === 'all'
      ? all<any>('SELECT id, read_by FROM notifications WHERE workspace_id = ? AND (user_id IS NULL OR user_id = ?)', workspaceId, userId)
      : ids.map((id) => one<any>('SELECT id, read_by FROM notifications WHERE id = ? AND workspace_id = ?', id, workspaceId)).filter(Boolean);
  for (const r of rows) {
    const readBy: string[] = JSON.parse(r.read_by);
    if (!readBy.includes(userId)) {
      readBy.push(userId);
      run('UPDATE notifications SET read_by = ? WHERE id = ?', JSON.stringify(readBy), r.id);
    }
  }
}

export function recordEvent(
  workspaceId: string,
  entity: { type: 'company' | 'person'; id: string },
  kind: string,
  title: string,
  data: Record<string, unknown> = {},
  actorRef?: { type: string; id: string | null },
) {
  insert('record_events', {
    id: newId('rev'),
    workspace_id: workspaceId,
    entity_type: entity.type,
    entity_id: entity.id,
    kind,
    title,
    data,
    actor_type: actorRef?.type ?? null,
    actor_id: actorRef?.id ?? null,
    created_at: now(),
  });
}
