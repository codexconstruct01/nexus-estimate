// Growth as part of Nexus: one set of mailboxes, one do-not-contact list, one daily limit, and nobody written to twice.
// Emails go to a mail server inside this test; nothing leaves the computer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-growth-'));
Object.assign(process.env, { NEXUS_DATA_DIR: dir, UL_WORKERS: '0', API_PORT: '1' });
let D, P, api, web, smtp, G, S, link; const mails = [];
let refuse = null;
const close = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(r); });
const ask = async (method, url, body, headers = {}) => { const r = await fetch(`http://127.0.0.1:${api.address().port}${url}`, { method, headers: { 'x-loam-client': 'web', cookie: ask.cookie ?? '', ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) }); const set = r.headers.getSetCookie(); if (set.length) ask.cookie = set.map((c) => c.split(';')[0]).join('; '); const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: r.status, body: data }; };
const ul = (m, p, b) => ask(m, `/api/outreach${p}`, b); const desk = (m, p, b) => ask(m, `/api/desk${p}`, b);

before(async () => {
  D = await import('../db.js'); D.setSetting('company', { name: 'Our Electric', sender: 'Sam Lee', address: '1 Main St, Franklin TN' });
  smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], allowInsecureAuth: true, onAuth: (_a, _s, cb) => cb(null, { user: 1 }), onRcptTo: (a, _s, cb) => (refuse === a.address ? cb(Object.assign(new Error('No such user'), { responseCode: 550 })) : cb()), onData: (s, _x, cb) => { simpleParser(s).then((m) => { mails.push(m); cb(); }, cb); } });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  const express = (await import('express')).default; G = await import('../growth.js'); const { growth } = await import('../routes/growth.js'); const { rfq } = await import('../routes/rfq.js'); const { pub } = await import('../public.js');
  P = await G.startGrowth(); ({ link } = await import('../lib/growthlink.js')); S = await import('../../growth/server/outreach/engine/scheduler.js');
  const app = express(); app.use(G.growthApp); app.use(express.json()); app.use('/api/desk', rfq, growth); app.use((e, _q, res, _n) => res.status(e.status || 500).json({ error: e.message }));
  api = http.createServer(app); await new Promise((r) => api.listen(0, '127.0.0.1', r)); web = http.createServer(pub); await new Promise((r) => web.listen(0, '127.0.0.1', r));
  assert.equal((await ask('POST', '/api/auth/sios')).status, 200);
});
after(async () => { await G.stopGrowth(); await Promise.all([close(api), close(web), new Promise((r) => smtp.close(r))]); P.db.closeDb?.(); setTimeout(() => process.exit(process.exitCode ?? 0), 300).unref(); });

const open = { send_days: [0, 1, 2, 3, 4, 5, 6], send_start: '00:00', send_end: '24:00', timezone: 'UTC' };
async function launch(contacts, name = 'Test') {
  const c = P.nexus.draftCampaign(P.w, { name, steps: [{ subject: 'Hello {{first_name|there}}', body: 'We do electrical work. See https://our-electric.example/work' }, { subject: '', body: 'One more time.', delay_days: 3 }] });
  const r = P.nexus.enroll(P.w, `ul_${c.id}`, contacts); const box = P.db.one('SELECT id FROM ul_mailboxes').id;
  await ul('PUT', `/campaigns/${c.id}/mailboxes`, { mailbox_ids: [box] }); await ul('PATCH', `/campaigns/${c.id}`, { ...open, track_opens: 1, track_clicks: 1 });
  assert.equal((await ul('POST', `/campaigns/${c.id}/status`, { status: 'active' })).status, 200); return { id: c.id, ...r };
}
const free = () => { P.db.run('UPDATE ul_mailboxes SET last_sent_at = NULL'); D.run('UPDATE mailboxes SET last_sent_at = NULL'); };
const sendAll = async () => { for (let i = 0; i < 5; i++) { free(); await S.tick(); } };

test('a mailbox is connected once and used by both, its password never in clear text', async () => {
  const r = await ul('POST', '/mailboxes', { email: 'sam@us.example', from_name: 'Sam', provider: 'smtp', smtp_host: '127.0.0.1', smtp_port: smtp.server.address().port, smtp_secure: 0, smtp_user: 'sam', smtp_pass: 'pw-123', daily_limit: 5, min_gap_minutes: 1, warmup_enabled: 0 });
  assert.equal(r.status, 200, JSON.stringify(r.body)); await new Promise((x) => setTimeout(x, 50));
  const mb = D.one('SELECT * FROM mailboxes'); assert.equal(mb.email, 'sam@us.example'); assert.equal(mb.id, r.body.id); assert.ok(!mb.smtp_pass.includes('pw-123'));
  const { decrypt } = await import('../lib/security.js'); assert.equal(decrypt(mb.smtp_pass), 'pw-123'); assert.ok(!JSON.stringify((await desk('GET', '/mailboxes')).body).includes('smtp_pass'));
});
test('a campaign without a public address has no dead links, and says how to stop it', async () => {
  const c = await launch([{ email: 'ann@buyer.example', merge: { first_name: 'Ann' } }, { email: 'not an address' }]); assert.deepEqual([c.enrolled, c.reasons.invalid_email], [1, 1]);
  await sendAll(); assert.equal(mails.length, 1, 'one email, not five'); const m = mails.pop();
  assert.equal(m.subject, 'Hello Ann'); assert.ok(!/localhost|127\.0\.0\.1/.test(m.html), m.html); assert.match(m.html, /reply with "remove me"/); assert.match(m.html, /Our Electric, 1 Main St/); assert.match(String(m.headers.get('list')?.unsubscribe?.mail), /sam@us\.example/);
  assert.equal(link.sentThere(1, new Date(0).toISOString()), 1); const { sentLastDay } = await import('../engine/scheduler.js'); assert.equal(sentLastDay(D.one('SELECT id FROM mailboxes').id), 1, 'the quote requests see it too');
});
test('with a public address the links work, and unsubscribing counts for quote requests as well', async () => {
  D.setSetting('public_url', 'https://bids.us.example'); link.address();
  await launch([{ email: 'tom@supply.example' }]); D.insert('suppliers', { company: 'Tom Supply', email: 'tom@supply.example' });
  await sendAll(); const m = mails.pop(); const url = /https:\/\/bids\.us\.example(\/outreach\/u\/[\w.]+)/.exec(m.html)[1]; const at = `http://127.0.0.1:${web.address().port}`;
  assert.equal((await fetch(at + /https:\/\/bids\.us\.example(\/outreach\/t\/o\/\w+\.gif)/.exec(m.html)[1])).headers.get('content-type'), 'image/gif');
  assert.match(await (await fetch(at + url)).text(), /Stop receiving/); assert.equal(link.blocked('tom@supply.example'), null, 'looking at the page changes nothing');
  assert.equal((await fetch(at + url, { method: 'POST' })).status, 200); assert.ok(link.blocked('TOM@supply.example')); G.mirror(); assert.equal(D.one("SELECT status FROM suppliers WHERE email = 'tom@supply.example'").status, 'do not contact');
  for (const p of ['/api/outreach/mailboxes', '/api/w/x/tables', '/api/auth/me', '/campaigns']) assert.equal((await fetch(at + p)).status, 404, `${p} must not be public`);
  D.setSetting('public_url', ''); link.address();
});
test('blocking a supplier in Nexus stops campaigns to it; allowing it again opens both', async () => {
  const id = D.insert('suppliers', { company: 'Bea Lighting', email: 'bea@light.example' }); await desk('POST', `/suppliers/${id}/block`);
  assert.deepEqual((await launch([{ email: 'bea@light.example' }, { email: 'cy@x.example' }], 'B')).reasons, { suppressed: 1 });
  await desk('POST', `/suppliers/${id}/unblock`); assert.equal(link.blocked('bea@light.example'), null); G.mirror(); assert.equal(D.one('SELECT status FROM suppliers WHERE id = ?', id).status, 'active');
});
test('the do-not-contact page works for both sides, for whole companies too', async () => {
  const id = D.insert('suppliers', { company: 'Gus Gear', email: 'gus@g.example' });
  await ul('POST', '/blocklist', { values: ['gus@g.example', 'rival.example'] }); assert.equal(D.one('SELECT status FROM suppliers WHERE id = ?', id).status, 'do not contact'); assert.ok(link.blocked('anyone@rival.example'));
  const list = (await ul('GET', '/blocklist')).body; for (const b of list.filter((x) => /gus|rival/.test(x.value))) await ul('DELETE', `/blocklist/${b.id}`);
  assert.equal(link.blocked('anyone@rival.example'), null); assert.equal(link.blocked('gus@g.example'), null); assert.equal(D.one('SELECT status FROM suppliers WHERE id = ?', id).status, 'active');
});
test('the daily limit counts both sides, and a crash never sends twice', async () => {
  await sendAll(); mails.length = 0; const box = D.one('SELECT id FROM mailboxes').id; const had = S.sentToday(box);
  for (let i = had; i < 5; i++) D.insert('outbox', { project_id: 1, kind: 'order', mailbox_id: box, to_addr: 'a@b.example', subject: 's', body: 'b', sent_at: new Date().toISOString() });
  await launch([{ email: 'dee@y.example' }], 'Limit'); await sendAll(); assert.equal(mails.length, 0, 'the limit of 5 is used up'); D.run('DELETE FROM outbox');
  const row = P.db.one("SELECT cl.* FROM ul_campaign_leads cl JOIN ul_leads_view l ON l.id = cl.lead_id WHERE l.email = 'dee@y.example'"); P.db.run("UPDATE ul_campaign_leads SET status = 'sending' WHERE id = ?", row.id);
  P.db.run('UPDATE ul_mailboxes SET daily_limit = 100'); await sendAll(); assert.equal(mails.length, 0, 'half-sent is left for a person');
  P.db.run("UPDATE ul_campaign_leads SET status = 'queued' WHERE id = ?", row.id); P.db.run("UPDATE ul_campaigns SET status = 'active' WHERE id = ?", row.campaign_id); refuse = 'dee@y.example'; await sendAll(); refuse = null; assert.equal(P.db.one('SELECT status FROM ul_campaign_leads WHERE id = ?', row.id).status, 'bounced');
});
test('notes in square brackets must be replaced before a campaign can start', async () => {
  D.insert('suppliers', { company: 'Eve Co', email: 'eve@z.example' }); const c = (await desk('POST', '/growth/campaign', { kind: 'suppliers' })).body; assert.ok(c.added >= 1);
  await ul('PUT', `/campaigns/${c.campaign_id}/mailboxes`, { mailbox_ids: [1] }); const r = await ul('POST', `/campaigns/${c.campaign_id}/status`, { status: 'active' }); assert.equal(r.status, 400); assert.match(r.body.error, /square brackets/);
});
test('suppliers go to a table and come back with gaps filled, never twice', async () => {
  const id = D.insert('suppliers', { company: 'Fay Electric', email: 'fay@f.example', trade: 'Gear' }); const a = (await desk('POST', '/growth/to-table', { kind: 'suppliers' })).body; assert.equal((await desk('POST', '/growth/to-table', { kind: 'suppliers' })).body.added, 0);
  const cols = P.tables.listColumns(a.table_id); const c = (n) => cols.find((x) => x.name === n).id; const row = P.tables.queryRows(a.table_id, { search: 'fay@f' }).rows[0];
  P.tables.updateCells(P.w, a.table_id, row.id, { Phone: '615 555 0100', Supplies: 'Changed' }, P.user); const more = P.tables.insertRows(P.w, a.table_id, [{ 'Company Name': 'New Co', Email: 'new@n.example' }, { 'Company Name': 'No Mail' }], { byName: true, userId: P.user }).ids;
  const r = (await desk('POST', '/growth/from-table', { kind: 'suppliers', table_id: a.table_id, row_ids: [row.id, ...more], map: { company: c('Company Name'), email: c('Email'), phone: c('Phone'), trade: c('Supplies') } })).body;
  assert.deepEqual([r.added, r.merged, r.problems], [1, 1, ['No Mail: no email address']]); const s = D.one('SELECT * FROM suppliers WHERE id = ?', id); assert.deepEqual([s.phone, s.trade], ['615 555 0100', 'Gear']);
});
