// The chat's own calls. Who is writing comes as `me`, the id the window got for the name the user goes by in Nexus.
import { Router } from 'express';
import { one, all, run, insert, update, json, found, bad, nowIso } from '../db.js';
import { getProject } from '../lib/nexus.js';
import { base, publicUrl, token } from '../lib/links.js';
import * as C from '../lib/chat.js';
import { h, upload, keepFile } from './job.js';

export const chat = Router();
const who = (v) => found(one('SELECT * FROM chat_people WHERE id = ?', Number(v) || 0), 'Person');
export const channelOf = (id, p) => { const c = one('SELECT * FROM chat_channels WHERE id = ?', id); return found(C.mayRead(c, p.id) ? c : null, 'Channel'); };
const own = (id, p) => { const m = found(one('SELECT * FROM chat_messages WHERE id = ? AND deleted = 0', id), 'Message'); channelOf(m.channel_id, p); return m; };
const seen = (p) => run('UPDATE chat_people SET last_seen = ? WHERE id = ?', nowIso(), p.id);

chat.post('/chat/me', h((req) => { const p = C.person(req.body.name); if (!p) throw bad('Write your name first'); seen(p); return { id: p.id, name: p.name }; }));
chat.get('/chat', h((req) => { const p = who(req.query.me); seen(p); return { public: !!publicUrl(), channels: C.channelsFor(p), people: all('SELECT id, name, token, last_seen FROM chat_people ORDER BY name').map(({ token: t, ...x }) => ({ ...x, url: `${base()}/team/${t}` })) }; }));
chat.get('/chat/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }); res.flushHeaders(); res.write('retry: 2000\n\n');
  const stop = C.listen((id) => res.write(`data: ${id}\n\n`)); const beat = setInterval(() => res.write(': here\n\n'), 25_000); req.on('close', () => { stop(); clearInterval(beat); });
});
chat.post('/chat/people', h((req) => { const name = String(req.body.name || '').trim(); if (!name) throw bad('Write a name'); if (one('SELECT 1 x FROM chat_people WHERE name = ? COLLATE NOCASE', name)) throw bad(`${name} is already in the team`); C.person(name); C.changed(0); return { ok: true }; }));
/** A new key for someone's phone link; the old link stops working at once. */
chat.post('/chat/people/:id/new-link', h((req) => { const p = who(req.params.id); run('UPDATE chat_people SET token = ? WHERE id = ?', token(), p.id); return { ok: true }; }));
chat.post('/chat/channels', h((req) => { const name = C.slug(req.body.name); if (!name) throw bad('Name the channel'); if (one('SELECT 1 x FROM chat_channels WHERE name = ?', name)) throw bad(`#${name} exists already`); const id = insert('chat_channels', { name, topic: String(req.body.topic || '').slice(0, 200), created_at: nowIso() }); C.changed(id); return { id }; }));
chat.patch('/chat/channels/:id', h((req) => {
  const c = channelOf(req.params.id, who(req.body.me)); const f = {}; if (c.kind === 'dm') throw bad('A direct conversation has no settings'); if ('topic' in req.body) f.topic = String(req.body.topic).slice(0, 200);
  if ('name' in req.body) { const n = C.slug(req.body.name); if (!n) throw bad('Name the channel'); if (one('SELECT 1 x FROM chat_channels WHERE name = ? AND id != ?', n, c.id)) throw bad(`#${n} exists already`); if (c.name === 'general') throw bad('#general keeps its name'); f.name = n; }
  if (req.body.archived) { if (c.name === 'general' || c.project_id) throw bad('This channel stays'); f.archived = 1; } update('chat_channels', c.id, f, ['topic', 'name', 'archived']); C.changed(c.id); return { ok: true };
}));
chat.post('/chat/dm', h((req) => { const p = who(req.body.me); const o = who(req.body.other); if (p.id === o.id) throw bad('That is you'); return { id: C.direct(p.id, o.id).id }; }));
chat.post('/projects/:pid/chat', h(async (req) => ({ id: C.projectChannel(await getProject(req.params.pid)).id })));
chat.get('/chat/channels/:id/messages', h((req) => {
  const p = who(req.query.me); const c = channelOf(req.params.id, p); const before = Number(req.query.before) || 0; const list = C.messages(c.id, before);
  if (!before) { const top = one('SELECT MAX(id) n FROM chat_messages WHERE channel_id = ?', c.id).n; if (top) C.markRead(p.id, c.id, top); } return { messages: list, more: list.length === 60, pinned: before ? [] : C.pinned(c.id) };
}));
chat.get('/chat/messages/:id/thread', h((req) => { const m = own(req.params.id, who(req.query.me)); return C.thread(m.parent_id ?? m.id); }));
chat.post('/chat/channels/:id/messages', upload.single('file'), h((req) => {
  const p = who(req.body.me); const c = channelOf(req.params.id, p); const body = String(req.body.body || '').trim(); if (!body && !req.file) throw bad('Write a message first'); const parent = Number(req.body.parent_id) || null; if (parent && !one('SELECT 1 x FROM chat_messages WHERE id = ? AND channel_id = ? AND parent_id IS NULL', parent, c.id)) throw bad('That message is gone');
  const id = C.post(c.id, p.id, body, parent); if (req.file) { insert('attachments', { kind: 'chat', ref_id: id, file_id: keepFile(req.file, c.project_id ?? 0), source: p.name }); C.changed(c.id); } return { id };
}));
chat.patch('/chat/messages/:id', h((req) => { const p = who(req.body.me); const m = own(req.params.id, p); if (m.person_id !== p.id) throw bad('You can only change your own messages'); const body = String(req.body.body || '').trim(); if (!body) throw bad('Write something, or delete the message'); run('UPDATE chat_messages SET body = ?, edited_at = ? WHERE id = ?', body.slice(0, 8000), nowIso(), m.id); C.changed(m.channel_id); return { ok: true }; }));
chat.delete('/chat/messages/:id', h((req) => { const p = who(req.query.me); const m = own(req.params.id, p); if (m.person_id !== p.id) throw bad('You can only delete your own messages'); run("UPDATE chat_messages SET deleted = 1, body = '', pinned = 0 WHERE id = ?", m.id); run("DELETE FROM attachments WHERE kind = 'chat' AND ref_id = ?", m.id); C.changed(m.channel_id); return { ok: true }; }));
chat.post('/chat/messages/:id/react', h((req) => {
  const p = who(req.body.me); const m = own(req.params.id, p); const e = String(req.body.emoji || ''); if (!/^\p{Extended_Pictographic}/u.test(e) || e.length > 12) throw bad('Choose an emoji'); const r = json(m.reactions, {}); const list = r[e] ?? []; r[e] = list.includes(p.id) ? list.filter((x) => x !== p.id) : [...list, p.id]; if (!r[e].length) delete r[e];
  run('UPDATE chat_messages SET reactions = ? WHERE id = ?', JSON.stringify(r), m.id); C.changed(m.channel_id); return { ok: true };
}));
chat.post('/chat/messages/:id/pin', h((req) => { const m = own(req.params.id, who(req.body.me)); run('UPDATE chat_messages SET pinned = 1 - pinned WHERE id = ?', m.id); C.changed(m.channel_id); return { ok: true }; }));
chat.get('/chat/search', h((req) => { const q = String(req.query.q || '').trim(); return q.length < 2 ? [] : C.find(who(req.query.me), q); }));
