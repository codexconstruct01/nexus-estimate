// Team chat, part of Nexus: channels, direct messages, threads, reactions and files, kept in desk.db. The shape of it comes
// from NexusChat (SIOS Team/nexuschat); the data and the screen are Nexus' own, and no other program has to run.
import crypto from 'node:crypto';
import { one, all, run, insert, json, nowIso, tx } from '../db.js';
import { getProject } from './nexus.js';

const listeners = new Set();
/** Tells every open chat window that a channel changed. The window then loads what is new. */
export function changed(channelId) { for (const l of listeners) l(channelId); }
export const listen = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
/** A channel name nobody uses yet. */
export function freeName(want) { const base = slug(want) || 'channel'; let n = base; for (let i = 2; one('SELECT 1 x FROM chat_channels WHERE name = ?', n); i++) n = `${base}-${i}`; return n; }
export function general() { return one("SELECT * FROM chat_channels WHERE name = 'general'") ?? one('SELECT * FROM chat_channels WHERE id = ?', insert('chat_channels', { name: 'general', topic: 'Everyone, everything', created_at: nowIso() })); }
/** The channel of a project, made the first time it is needed. */
export function projectChannel(p) {
  return one('SELECT * FROM chat_channels WHERE project_id = ?', p.id) ?? one('SELECT * FROM chat_channels WHERE id = ?', insert('chat_channels', { name: freeName(p.name), topic: p.name.slice(0, 200), project_id: p.id, created_at: nowIso() }));
}
export function post(channelId, personId, body, parentId = null) {
  const id = insert('chat_messages', { channel_id: channelId, person_id: personId, body: String(body).slice(0, 8000), parent_id: parentId, at: nowIso() });
  // Whoever writes has read everything up to here.
  if (personId) markRead(personId, channelId, id); changed(channelId); return id;
}
export const markRead = (personId, channelId, id) => run('INSERT INTO chat_reads (person_id, channel_id, last_id) VALUES (?, ?, ?) ON CONFLICT (person_id, channel_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)', personId, channelId, id);
/** Job news in the project's channel, signed "Nexus". Never in the way of the work that caused it. */
export function announce(projectId, text) { if (!projectId) return; getProject(projectId).then((p) => post(projectChannel(p).id, null, text)).catch(() => {}); }

export function person(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60); if (!n) return null;
  return one('SELECT * FROM chat_people WHERE name = ? COLLATE NOCASE', n) ?? one('SELECT * FROM chat_people WHERE id = ?', insert('chat_people', { name: n, token: crypto.randomBytes(24).toString('base64url') }));
}
export const mayRead = (c, personId) => c && (c.kind === 'channel' || json(c.members, []).includes(personId));
export function direct(a, b) {
  const pair = JSON.stringify([a, b].sort((x, y) => x - y)); return tx(() => one("SELECT * FROM chat_channels WHERE kind = 'dm' AND members = ?", pair) ?? one('SELECT * FROM chat_channels WHERE id = ?', insert('chat_channels', { name: `dm:${pair}`, kind: 'dm', members: pair, created_at: nowIso() })));
}
/** Every conversation one person can open, with what is new in it. */
export function channelsFor(p) {
  general(); const at = new RegExp(`@${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])|@(everyone|all)\\b`, 'iu');
  return all(`SELECT c.*, (SELECT MAX(at) FROM chat_messages m WHERE m.channel_id = c.id AND m.deleted = 0) last_at, COALESCE((SELECT last_id FROM chat_reads r WHERE r.channel_id = c.id AND r.person_id = ?), 0) seen FROM chat_channels c WHERE c.archived = 0 ORDER BY c.name`, p.id).filter((c) => mayRead(c, p.id)).map(({ seen, ...c }) => {
    const fresh = all('SELECT body FROM chat_messages WHERE channel_id = ? AND id > ? AND deleted = 0 AND COALESCE(person_id, 0) != ? LIMIT 200', c.id, seen, p.id); return { ...c, members: json(c.members, []), unread: fresh.length, mentions: c.kind === 'dm' ? fresh.length : fresh.filter((m) => at.test(m.body)).length };
  });
}
export function shape(rows) { return rows.map((m) => ({ ...m, body: m.deleted ? '' : m.body, reactions: m.deleted ? {} : json(m.reactions, {}), files: m.deleted ? [] : all("SELECT f.id, f.name, f.size FROM attachments a JOIN files f ON f.id = a.file_id WHERE a.kind = 'chat' AND a.ref_id = ?", m.id) })); }
const MSG = `SELECT m.*, p.name author, (SELECT COUNT(*) FROM chat_messages r WHERE r.parent_id = m.id AND r.deleted = 0) replies, (SELECT MAX(at) FROM chat_messages r WHERE r.parent_id = m.id AND r.deleted = 0) last_reply FROM chat_messages m LEFT JOIN chat_people p ON p.id = m.person_id`;
/** The newest messages, oldest first. A deleted one stays only while answers hang on it. */
export function messages(channelId, before = 0, limit = 60) { return shape(all(`${MSG} WHERE m.channel_id = ? AND m.parent_id IS NULL AND (? = 0 OR m.id < ?) AND (m.deleted = 0 OR EXISTS (SELECT 1 FROM chat_messages r WHERE r.parent_id = m.id AND r.deleted = 0)) ORDER BY m.id DESC LIMIT ?`, channelId, before, before, limit).reverse()); }
export const thread = (id) => shape(all(`${MSG} WHERE m.id = ? OR (m.parent_id = ? AND m.deleted = 0) ORDER BY m.id`, id, id));
export const pinned = (channelId) => shape(all(`${MSG} WHERE m.channel_id = ? AND m.pinned = 1 AND m.deleted = 0 ORDER BY m.id DESC`, channelId));
export const find = (p, q) => shape(all(`${MSG.replace('p.name author', 'p.name author, c.name channel')} JOIN chat_channels c ON c.id = m.channel_id WHERE m.deleted = 0 AND c.archived = 0 AND (c.kind = 'channel' OR EXISTS (SELECT 1 FROM json_each(c.members) WHERE value = ?)) AND instr(lower(m.body), lower(?)) > 0 ORDER BY m.id DESC LIMIT 60`, p.id, q));
