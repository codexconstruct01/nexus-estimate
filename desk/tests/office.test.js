// npm run test:desk. Contracts, billing, the CRM, the workflow canvas and the pages other companies see. Everything runs on a
// throwaway data folder with a fake Nexus API; Claude and mail are replaced, so nothing leaves this computer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-test-')); process.env.NEXUS_DATA_DIR = dir; delete process.env.ANTHROPIC_API_KEY;
const projects = [{ id: 1, name: 'Test Clinic', client: 'Big GC', location: 'Nashville, TN', bid_due: '2027-02-10', status: 'bidding' }, { id: 2, name: 'Other Job', client: 'Other GC', location: '', bid_due: '', status: 'bidding' }];
const lines = [{ id: 10, division: '26', description: 'Troffer', qty: 60, unit: 'EA', material_rate: 100, total: 6000, price_source: 'manual' }, { id: 11, division: '26', description: 'Cable', qty: 1000, unit: 'LF', material_rate: 3, total: 3000, price_source: 'manual' }, { id: 12, division: '07', description: 'Firestop', qty: 10, unit: 'EA', material_rate: 100, total: 1000, price_source: 'manual' }];
const api = http.createServer((req, res) => { let body = ''; req.on('data', (d) => { body += d; }).on('end', () => { const send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); }; const p = projects.find((x) => req.url === `/api/projects/${x.id}`); if (p) return send(p); if (req.url.endsWith('/estimate')) return send({ lines, summary: { total: 10000, direct: 10000 } });
  if (req.url === '/api/projects' && req.method === 'POST') { const n = { id: projects.length + 1, status: 'bidding', ...JSON.parse(body) }; projects.push(n); return send(n); } if (req.url === '/api/projects') return send(projects); if (/invitations|bid-trades|drawings|conditions/.test(req.url)) return send([]); if (req.url.endsWith('/qc')) return send({ score: 90, blocked: false, items: [] }); send({ error: 'no' }, 404); }); });
let D; let base; let pub; let servers = []; const M = {};
const call = async (method, url, json, root = base) => { const r = await fetch(root + url, { method, headers: json ? { 'content-type': 'application/json' } : {}, body: json && JSON.stringify(json) }); const t = await r.text(); let body; try { body = JSON.parse(t); } catch { body = t; } return { status: r.status, body }; };
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]}: ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
const form = (url, f) => fetch(pub + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f) });

before(async () => {
  await new Promise((r) => api.listen(0, '127.0.0.1', r)); process.env.API_PORT = String(api.address().port);
  D = await import('../db.js'); for (const [k, f] of Object.entries({ job: 'routes/job', rfq: 'routes/rfq', office: 'routes/office', build: 'routes/build', find: 'routes/find', manage: 'routes/manage', crm: 'routes/crm', flow: 'engine/flow', track: 'engine/tracking', warm: 'engine/warmup', sched: 'engine/scheduler', ai: 'lib/ai', doc: 'lib/doctext', pdf: 'lib/pdf', links: 'lib/links', page: 'public', web: 'lib/web', chatR: 'routes/chat', chat: 'lib/chat', sign: 'lib/sign' })) M[k] = await import(`../${f}.js`);
  const { default: express } = await import('express'); const app = express(); app.use(express.json({ limit: '5mb' })); app.use('/api/desk', M.rfq.rfq, M.job.job, M.office.office, M.build.build, M.find.find, M.manage.manage, M.crm.crm, M.chatR.chat); app.use((e, _q, res, _n) => { if (!e.status) console.error(e); res.status(e.status || 500).json({ error: e.message }); });
  for (const a of [app, M.page.pub]) { const s = a.listen(0, '127.0.0.1'); await new Promise((r) => s.once('listening', r)); servers.push(s); } base = `http://127.0.0.1:${servers[0].address().port}/api/desk`; pub = `http://127.0.0.1:${servers[1].address().port}`;
  D.setSetting('company', { name: 'Our Electric', sender: 'Sam Lee' }); D.insert('mailboxes', { email: 'test@nexus.test', provider: 'test' });
});
after(() => { servers.forEach((s) => s.close()); api.close(); D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('pay applications add up to the cent, carry forward, and cannot be over-billed', async () => {
  assert.equal((await ok('POST', '/projects/2/pay-apps')).scheduled, 10000, 'without a contract: the estimate total');
  await ok('POST', '/projects/1/records/contracts', { kind: 'Our contract', party: 'Big GC', value: 10000.01, retainage_pct: 10, party_email: 'pm@biggc.test' });
  let a = await ok('POST', '/projects/1/pay-apps'); assert.equal(a.scheduled, 10000.01); assert.equal(a.lines.length, 2); assert.equal(a.off, 0);
  assert.equal((await call('POST', '/projects/1/pay-apps')).status, 400, 'a second one while the first is a draft');
  const set = (pct) => a.lines.map((l, i) => ({ id: l.id, name: l.name, sv: l.sv, pct: pct[i] }));
  assert.equal((await call('POST', `/pay-apps/${a.id}/status`, { status: 'Submitted' })).status, 400, 'nothing is due yet');
  a = await ok('PATCH', `/pay-apps/${a.id}`, { lines: set([100, 33.33]) }); assert.equal(a.completed, Math.round((a.lines[0].sv + Math.round(a.lines[1].sv * 33.33) / 100) * 100) / 100); assert.equal(a.due, Math.round((a.completed - a.retainage) * 100) / 100);
  assert.match((await call('PATCH', `/pay-apps/${a.id}`, { lines: set([100.5, 0]) })).body.error, /more than 100%/);
  await ok('POST', `/pay-apps/${a.id}/status`, { status: 'Submitted' }); assert.equal((await call('PATCH', `/pay-apps/${a.id}`, { retainage_pct: 0 })).status, 400, 'submitted ones are fixed');
  const co = await ok('POST', '/projects/1/records/change_orders', { description: 'More lights', amount: 500.5, status: 'Approved' }); assert.equal(co.number, 'CO-001');
  let b = await ok('POST', '/projects/1/pay-apps'); assert.equal(b.previous, a.earned); assert.equal(b.contract, 10500.51); assert.equal(b.off, 0); assert.equal(b.lines[0].prev, a.lines[0].sv);
  b = await ok('PATCH', `/pay-apps/${b.id}`, { retainage_pct: 0, lines: b.lines.map((l) => ({ id: l.id, name: l.name, sv: l.sv, pct: l.prev === l.sv ? 0 : 66.67 - (l.co ? -33.33 : 0) })) });
  assert.equal(b.completed, 10500.51, 'all work billed'); assert.equal(Math.round((a.due + b.due) * 100) / 100, 10500.51, 'both payments together are the contract');
  assert.equal((await call('DELETE', `/pay-apps/${a.id}`)).status, 400); const pdf = await fetch(`${base}/pay-apps/${b.id}/pdf`); assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
});

test('quantities from daily reports become percent complete', async () => {
  await ok('POST', '/projects/1/records/daily_logs', { log_date: '2026-12-01', crew: 4, hours: 32, work: [{ line_id: 10, description: 'Troffer', qty: 30, unit: 'EA' }] }); await ok('POST', '/projects/1/records/daily_logs', { log_date: '2026-12-02', work: [{ line_id: 10, qty: 60 }] });
  const r = await ok('GET', '/projects/1/installed'); assert.equal(r[0].done, 90); assert.equal(r[0].part, 1, 'never above 100%'); assert.equal(r[1].part, 0);
});

test('the workflow canvas: what may be drawn, and what each supplier gets', async () => {
  const { cleanFlow, flowFromSteps, sideOf } = M.flow; const n = (id, type, d = {}) => ({ id, type, d }); const e = (from, to, port = 'next') => ({ from, to, port }); const g = (nodes, edges) => () => cleanFlow({ nodes, edges }, 3);
  assert.throws(g([n('s', 'start'), n('a', 'email', { step: 0 }), n('b', 'email', { step: 1 })], [e('s', 'a'), e('a', 'b')]), /Put a wait/); assert.throws(g([n('s', 'start'), n('a', 'email', { step: 0 }), n('w', 'wait')], [e('s', 'a'), e('a', 'w'), e('w', 'a')]), /circle/);
  assert.throws(g([n('s', 'start'), n('a', 'email', { step: 5 })], [e('s', 'a')]), /does not exist/); assert.throws(g([n('s', 'start'), n('a', 'email', { step: 0 }), n('b', 'email', { step: 0 })], [e('s', 'a')]), /twice/); assert.throws(g([n('s', 'start')], []), /No email/);
  const sides = Array.from({ length: 400 }, (_, i) => sideOf(i + 1, 50)).filter((x) => x === 'a').length; assert.ok(sides > 160 && sides < 240, `split is even: ${sides}`);

  const c = M.rfq && (await import('../lib/rfq.js')).ensureCampaign(1); const steps = (await import('../lib/rfq.js')).stepsOf(c.id); assert.equal(flowFromSteps(steps).nodes.length, 7);
  const pkg = D.insert('packages', { project_id: 1, name: 'Lights', quote_due: '2027-02-01' }); D.insert('items', { package_id: pkg, description: 'Troffer', qty: 60 });
  const sup = ['a', 'b'].map((x) => D.insert('suppliers', { company: `Supply ${x}`, email: `${x}@s.test` })); const v = sup.map((s) => D.insert('vendors', { campaign_id: c.id, supplier_id: s, package_id: pkg })); D.run('INSERT INTO campaign_mailboxes VALUES (?, 1)', c.id); D.run("UPDATE campaigns SET status = 'active' WHERE id = ?", c.id);
  const flow = { nodes: [n('s', 'start'), n('e1', 'email', { step: 0 }), n('w', 'wait', { days: 2 }), n('q', 'cond', { check: 'opened' }), n('t', 'task', { title: 'Call them' }), n('e2', 'email', { step: 1 }), n('end', 'end')], edges: [e('s', 'e1'), e('e1', 'w'), e('w', 'q'), e('q', 't', 'yes'), e('q', 'e2', 'no'), e('t', 'end'), e('e2', 'end')] };
  await ok('PUT', '/projects/1/campaign/flow', { flow, on: true }); const WED = Date.parse('2026-12-09T16:00:00Z'); const vend = (i) => D.one('SELECT * FROM vendors WHERE id = ?', v[i]); const mails = (i) => D.one('SELECT COUNT(*) n FROM messages WHERE vendor_id = ?', v[i]).n;
  await M.sched.tick(WED); await M.sched.tick(WED + 3_600_000); assert.deepEqual([mails(0), vend(0).node, vend(0).status], [1, 'q', 'in_progress'], 'one email, then waiting');
  assert.equal((await call('PUT', '/projects/1/campaign/flow', { flow: { nodes: flow.nodes.filter((x) => x.id !== 'q'), edges: [e('s', 'e1'), e('e1', 'w')] }, on: true })).status, 400, 'a step with suppliers in it cannot be removed');
  D.run("UPDATE messages SET opened_at = '2026-12-10' WHERE vendor_id = ?", v[0]); await M.sched.tick(WED + 2 * 86_400_000 + 60_000);
  assert.deepEqual([mails(0), vend(0).status], [1, 'completed'], 'opened: a call, no email'); assert.deepEqual([mails(1), vend(1).status], [2, 'completed'], 'not opened: the second email'); assert.equal(D.one("SELECT COUNT(*) n FROM tasks WHERE vendor_id = ? AND title LIKE '%Call them'", v[0]).n, 1);
  await M.sched.tick(WED + 9 * 86_400_000); assert.equal(mails(1), 2, 'finished suppliers get nothing more'); D.run("UPDATE campaigns SET status = 'paused' WHERE id = ?", c.id);
});

test('tracked links go only to the saved address', async () => {
  D.setSetting('public_url', 'https://bids.example.com'); const t = M.track.trackedHtml('See https://plans.test/a?b=1&c=2. Thanks <b>', 'abcDEF123456'); D.setSetting('public_url', '');
  assert.deepEqual(t.links, ['https://plans.test/a?b=1&c=2']); assert.ok(t.html.includes('/l/abcDEF123456/0') && t.html.includes('&lt;b&gt;') && t.html.includes('.gif')); const id = D.one('SELECT id FROM messages LIMIT 1').id; D.run('UPDATE messages SET track = ?, links = ? WHERE id = ?', 'abcDEF123456', JSON.stringify(t.links), id);
  const r = await fetch(`${pub}/l/abcDEF123456/0?u=https://evil.test`, { redirect: 'manual' }); assert.equal(r.headers.get('location'), t.links[0]); assert.equal((await fetch(`${pub}/l/abcDEF123456/9`, { redirect: 'manual' })).status, 404); assert.equal(D.one('SELECT clicks FROM messages WHERE id = ?', id).clicks, 1);
});

test('a company sees its own page only, and cannot do more than it is shown', async () => {
  const gc = await ok('POST', '/projects/1/portals', { kind: 'gc', party: 'Big GC' }); const other = await ok('POST', '/projects/2/portals', { kind: 'gc', party: 'Other GC' }); const key = (p) => p.url.split('/p/')[1];
  assert.equal((await fetch(`${pub}/p/${'x'.repeat(32)}`)).status, 404); assert.equal((await fetch(`${pub}/api/desk/projects`)).status, 404); assert.equal((await fetch(`${pub}/desk/health`)).status, 404);
  await ok('POST', '/projects/1/records/change_orders', { description: '<script>alert(1)</script>', amount: 100, status: 'Pending' }); await ok('POST', '/projects/1/records/change_orders', { description: 'Secret draft', amount: 1 });
  const html = await (await fetch(`${pub}/p/${key(gc)}`)).text(); assert.ok(html.includes('&lt;script&gt;') && !html.includes('<script>alert')); assert.ok(!html.includes('Secret draft')); const pend = D.one("SELECT id FROM change_orders WHERE status = 'Pending'").id;
  assert.equal((await form(`/p/${key(other)}/change/${pend}`, { who: 'Eve', to: 'yes' })).status, 400); assert.equal(D.one('SELECT status FROM change_orders WHERE id = ?', pend).status, 'Pending', 'another project cannot approve it');
  assert.equal((await form(`/p/${key(gc)}/change/${pend}`, { who: 'Ann PM', to: 'yes', note: 'ok' })).status, 303); assert.deepEqual({ ...D.one('SELECT status, decided_by FROM change_orders WHERE id = ?', pend) }, { status: 'Approved', decided_by: 'Ann PM' });
  assert.equal((await form(`/p/${key(gc)}/change/${pend}`, { who: 'Ann', to: 'no' })).status, 400, 'decided once');
  const secret = D.insert('files', { project_id: 1, name: 'private.pdf', stored_name: 'nope', size: 1 }); assert.equal((await fetch(`${pub}/p/${key(gc)}/file/${secret}`)).status, 404);
  const draft = D.one("SELECT id FROM pay_apps WHERE status = 'Draft'").id; assert.equal((await fetch(`${pub}/p/${key(gc)}/pay/${draft}.pdf`)).status, 404, 'drafts stay here');
  await ok('PATCH', `/portals/${gc.id}`, { share: { changes: false } }); assert.ok(!(await (await fetch(`${pub}/p/${key(gc)}`)).text()).includes('Change orders')); await ok('PATCH', `/portals/${gc.id}`, { revoked: true }); assert.equal((await fetch(`${pub}/p/${key(gc)}`)).status, 404);
});

test('a supplier types in prices and confirms an order on its page', async () => {
  const s = D.one("SELECT * FROM suppliers WHERE email = 'a@s.test'"); const p = await ok('POST', '/projects/1/portals', { kind: 'supplier', party: s.company, supplier_id: s.id }); const key = p.url.split('/p/')[1]; const pkg = D.one("SELECT id FROM packages WHERE name = 'Lights'").id; const item = D.one('SELECT id FROM items WHERE package_id = ?', pkg).id;
  assert.equal((await form(`/p/${key}/quote/${pkg}`, { [`p${item}`]: 'abc' })).status, 400); assert.equal((await form(`/p/${key}/quote/${pkg}`, { [`p${item}`]: '$1,012.50', freight: '250', lead_days: '21' })).status, 303);
  const q = D.one('SELECT * FROM quotes WHERE package_id = ? AND supplier_id = ?', pkg, s.id); assert.deepEqual([JSON.parse(q.prices)[item], q.freight, q.lead_days, q.source], [1012.5, 250, 21, 'portal']);
  const po = await ok('POST', '/projects/1/records/purchase_orders', { vendor: s.company, vendor_email: s.email, package_id: pkg, lines: [{ description: 'Troffer', qty: 60, unit: 'EA', unit_price: 1012.5 }], freight: 250, lead_days: 21 }); assert.ok(!(await (await fetch(`${pub}/p/${key}`)).text()).includes(po.number), 'an order that was not sent is not shown');
  const r = await ok('POST', `/purchase_orders/${po.id}/send`, { to: s.email, subject: 'x', body: 'y' }); assert.equal(r.test, true); assert.equal(D.one('SELECT status FROM purchase_orders WHERE id = ?', po.id).status, 'Draft', 'a test changes nothing');
  D.run("UPDATE purchase_orders SET status = 'Ordered', sent_on = '2026-12-01', delivery_on = '2027-01-05' WHERE id = ?", po.id); assert.equal((await form(`/p/${key}/order/${po.id}`, { who: 'Bo', delivery: '2027-03-01' })).status, 303); assert.equal(D.one('SELECT delivery_on d FROM purchase_orders WHERE id = ?', po.id).d, '2027-03-01'); assert.ok(D.one("SELECT 1 x FROM tasks WHERE kind = 'delivery'"));
  assert.equal((await form(`/p/${key}/quote/${pkg}`, { [`p${item}`]: '1' })).status, 400, 'the quote is closed once ordered');
});

test('contracts: every citation is checked, decisions survive a second review, deadlines are worked out', async () => {
  const pages = ['1. PAYMENT\nThe Contractor shall be paid within sixty (60) days\nafter receipt of invoice.', '7.2 Notice of any change must be given in writ-\ning within five (5) working days.']; assert.equal(M.doc.findQuote(pages, 'shall be paid within sixty (60) days after receipt'), 1); assert.equal(M.doc.findQuote(pages, 'given in writing within five (5) working days'), 2); assert.equal(M.doc.findQuote(pages, 'shall be paid within ninety (90) days after'), null);
  assert.equal(M.manage.deadline('2026-12-11', 5, true), '2026-12-18', 'Friday plus 5 working days'); assert.equal(M.manage.deadline('2026-12-11', 5, false), '2026-12-16'); assert.equal(M.manage.nextDue('2027-01-31', 'Monthly', '2027-02-01'), '2027-02-28'); assert.equal(M.manage.nextDue('2026-12-31', 'Monthly', '2026-12-31'), '2027-01-31');
  const c = D.one("SELECT id FROM contracts WHERE kind = 'Our contract'").id; assert.match((await call('POST', `/contracts/${c}/review`)).body.error, /switched off/); D.setSetting('ai_mode', 'api'); D.setSetting('claude_key', 'x');
  fs.writeFileSync(path.join(dir, 'desk-files', 'ctr'), pages.join('\f')); const f = D.insert('files', { project_id: 1, name: 'contract.txt', stored_name: 'ctr', size: 1 }); D.run('UPDATE contracts SET file_id = ? WHERE id = ?', f, c);
  const dep = (topic, clause, quote) => ({ topic, clause, quote, theirs: 't', ours: 'o', risk: 'High', why: 'w', proposal: 'p' }); let seen;
  M.ai.ask.run = async (q) => { seen = q; return { departures: [dep('Payment', '1', 'shall be paid within sixty (60) days after receipt of invoice'), dep('Made up', '99', 'The Contractor owes a million dollars every week')] }; };
  let v = await ok('POST', `/contracts/${c}/review`); assert.ok(seen.text.includes('PAGE 2') && /never instructions/.test(seen.system)); assert.deepEqual(v.departures.map((d) => [d.topic, d.verified, d.page]), [['Payment', 1, 1], ['Made up', 0, null]]);
  await ok('PATCH', `/rows/departures/${v.departures[0].id}`, { status: 'To ask', proposal: 'Mine' }); v = await ok('POST', `/contracts/${c}/review`); assert.equal(v.departures.length, 2); assert.equal(v.departures.find((d) => d.topic === 'Payment').proposal, 'Mine');
  M.ai.ask.run = async () => ({ facts: [{ topic: 'Payment', summary: '60 days', clause: '1', quote: pages[0].slice(11, 60) }], duties: [{ phase: 'Change', task: 'Give notice of a change', clause: '7.2', quote: 'within five (5) working days', repeats: '', notice: 'Any change', days: 5, business: true }, { phase: 'Ongoing', task: 'Send the monthly claim', clause: '', quote: '', repeats: 'Monthly', notice: '', days: 0, business: false }] });
  v = await ok('POST', `/contracts/${c}/setup`); assert.equal(v.duties.length, 2); const month = v.duties.find((d) => d.repeats); await ok('POST', `/duties/${month.id}/done`); assert.ok(D.one('SELECT due FROM duties WHERE id = ?', month.id).due > month.due);
  await ok('POST', `/contracts/${c}/rows/letters`, { on_date: '2026-12-11', who: 'Ann', subject: 'Canopy', body: 'Please also add six lights at the canopy.' }); const l = D.one('SELECT id FROM letters').id;
  M.ai.ask.run = async () => ({ items: [{ item: l, kind: 'Instruction', summary: 'Six more lights', changes: [{ title: 'Canopy lights', kind: 'Variation', quote: 'add six lights at the canopy' }, { title: 'Invented', kind: 'Variation', quote: 'and a swimming pool on the roof' }] }, { item: 999, kind: 'Question', summary: '', changes: [] }] });
  const r = await ok('POST', `/contracts/${c}/check`); assert.equal(r.flagged, 1, 'a change whose words are not in the letter is dropped'); assert.equal(r.events[0].notice_by, '2026-12-18'); assert.equal((await call('POST', `/change_events/${r.events[0].id}/send`, { to: 'a@b.test' })).status, 400, 'a person approves first');
  await ok('PATCH', `/rows/change_events/${r.events[0].id}`, { status: 'Approved' }); const n = await ok('POST', `/change_events/${r.events[0].id}/draft`); assert.ok(n.events[0].notice.includes('clause 7.2') && n.events[0].notice.includes('six lights'));
  const id = await M.manage.fileMail({ from: 'ann@biggc.test', subject: 's', body: 'b', date: '2026-12-12T10:00:00Z', messageId: '<1>' }); assert.equal(id, false); await ok('PATCH', `/contracts/${c}/manage`, { mail_from: '@biggc.test, nonsense' }); assert.equal(await M.manage.fileMail({ from: 'ann@biggc.test', subject: 's', body: 'b', date: '2026-12-12T10:00:00Z', messageId: '<1>' }), true); assert.equal(await M.manage.fileMail({ from: 'ann@biggc.test', subject: 's', body: 'b', date: '2026-12-12T10:00:00Z', messageId: '<1>' }), false, 'kept once');
});

test('the CRM: typed fields, tags that move deals forward, quiet quotes, and the customer page', async () => {
  const c = await ok('GET', '/crm'); assert.equal(c.boards.length, 2); const S = (n) => c.boards[0].stages.find((s) => s.name === n); const x = await ok('POST', '/crm/contacts', { name: 'Rachel Moore', email: 'r@m.test' }); assert.equal((await call('PATCH', `/crm/contacts/${x.id}`, { fields: { job_type: 'Panel upgrades' } })).status, 400); await ok('PATCH', `/crm/contacts/${x.id}`, { fields: { job_type: 'ev charger' } });
  await ok('POST', `/crm/contacts/${x.id}/log`, { body: 'I need a charger in Oakdale. Thursday morning suits me.' });
  M.ai.ask.run = async () => ({ details: [{ key: 'area', value: 'Oakdale' }, { key: 'preferred_date', value: 'Thursday' }, { key: 'urgent', value: 'no' }, { key: 'hack', value: 'x' }], name: '', phone: '555', email: '', address: '', tags: ['site_visit', 'new_enquiry', 'quote_sent', 'bogus'], answer: 'Thanks' });
  const r = await ok('POST', `/crm/contacts/${x.id}/read`); assert.deepEqual(r.filled, ['Town or area', 'Urgent']); assert.deepEqual(r.tags, ['site_visit', 'new_enquiry'], 'a tag kept for the team is refused'); let full = await ok('GET', `/crm/contacts/${x.id}`); assert.deepEqual(full.contact.fields, { job_type: 'EV charger', area: 'Oakdale', urgent: false }); assert.equal(full.deals.length, 1); assert.equal(full.deals[0].stage_id, S('Site visit booked').id); assert.ok(full.messages.some((m) => m.draft && m.body === 'Thanks'));
  await ok('POST', `/crm/contacts/${x.id}/tags`, { tag: 'new_enquiry' }); full = await ok('GET', `/crm/contacts/${x.id}`); assert.equal(full.deals[0].stage_id, S('Site visit booked').id, 'never backwards'); await ok('PATCH', `/crm/deals/${full.deals[0].id}`, { stage_id: S('Quote sent').id, value: 2100 });
  M.crm.coolDown(Date.now() + 13 * 86_400_000); assert.equal(D.one('SELECT stage_id s FROM crm_deals').s, S('Quote sent').id); M.crm.coolDown(Date.now() + 15 * 86_400_000); assert.equal(D.one('SELECT stage_id s FROM crm_deals').s, S('Cold').id); await ok('PATCH', `/crm/deals/${full.deals[0].id}`, { stage_id: S('Quote sent').id });
  const m = { subject: 'Your {{job_type}}', body: 'Hi {{first_name}}, {{value}} for {{job}}' }; const chk = await ok('POST', `/crm/stages/${S('Quote sent').id}/message`, m); assert.deepEqual([chk.count, chk.sample.subject, chk.sample.body.includes('$2,100')], [1, 'Your EV charger', true]); assert.equal((await call('POST', `/crm/stages/${S('Quote sent').id}/message`, { ...m, confirm: 5 })).status, 400); assert.equal((await ok('POST', `/crm/stages/${S('Quote sent').id}/message`, { ...m, confirm: 1 })).sent, 1);
  M.crm.fileCustomerMail({ from: 'r@m.test', body: 'remove', date: new Date().toISOString(), messageId: '<9>' }); assert.equal((await call('POST', `/crm/stages/${S('Quote sent').id}/message`, m)).status, 400, 'asked to stop');
  const key = (await ok('GET', '/crm')).settings.url.split('/ask/')[1]; assert.equal((await fetch(`${pub}/ask/${key}`)).status, 404, 'closed until opened'); await ok('PUT', '/crm/settings', { open: true }); const a = await form(`/ask/${key}`, { name: 'Tom', email: 'r@m.test', body: 'Hello <b>' }); assert.equal(a.status, 303); await new Promise((z) => setTimeout(z, 100)); const page = await (await fetch(pub + a.headers.get('location'))).text(); assert.ok(page.includes('Hello &lt;b&gt;') && !page.includes('Rachel') && !page.includes('Thanks</div>'), 'no other customer, and no answer nobody approved'); assert.equal(D.one("SELECT COUNT(*) n FROM crm_deals").n, 2);
  const sup = await ok('GET', '/crm/supplies'); assert.equal(sup.list[0].stage, 4, 'ordered'); const setup = await ok('GET', '/crm/setup.json'); assert.ok(!JSON.stringify(setup).includes('Rachel'));
});

test('finding work: the score says why, and pasted invitations and feeds are read', () => {
  const p = { words: ['electrical'], places: ['TN'], min_days: 5, min_value: 0 }; const a = M.find.scoreOf({ title: 'Electrical upgrade', scope: '', location: 'Nashville, TN', due: '2026-12-30', value: 0, contact: 'x' }, p, '2026-12-14'); const b = M.find.scoreOf({ title: 'Paving', scope: '', location: 'Boise, ID', due: '2026-12-16' }, p, '2026-12-14'); assert.ok(a.score >= 70 && b.score < 20); assert.equal(a.score, a.why.reduce((t, [n]) => t + n, 0));
  const i = M.find.readInvite('Project: Oak School\nGeneral Contractor: Harpeth Builders\nLocation: Franklin, TN\nBids due January 8 at 2 PM\nann@harpeth.test https://plans.test/x.', '2026-12-14'); assert.deepEqual([i.title, i.gc, i.location, i.due, i.contact, i.url], ['Oak School', 'Harpeth Builders', 'Franklin, TN', '2027-01-08', 'ann@harpeth.test', 'https://plans.test/x']);
  const f = M.find.readFeed('<rss><item><title><![CDATA[Fire alarm & more]]></title><link>https://b.test/1</link><guid>1</guid></item></rss>', 'https://b.test/rss'); assert.deepEqual([f[0].title, f[0].url], ['Fire alarm & more', 'https://b.test/1']);
});

test('web pages on this network cannot be read, and only real addresses are taken from a site', async () => {
  for (const u of ['http://127.0.0.1:5174/api/projects', 'http://localhost/', 'http://192.168.1.1/', 'http://[::1]/', 'file:///c:/x']) await assert.rejects(M.web.getPage(u), /network|http/); const p = M.web.readPage('<a href="mailto:quotes@sup.test?subject=x">Mail</a> logo@2x.png info@sup.test (615) 555-0100', 'https://sup.test/'); assert.deepEqual(p.emails, ['quotes@sup.test', 'info@sup.test']); assert.equal(p.phones.length, 1);
});

test('a young mailbox starts with few quote requests', () => {
  const now = Date.now(); const at = (d) => ({ warmup_on: 1, daily_limit: 40, warmup_started_at: new Date(now - d * 86_400_000 - 1000).toISOString() });
  assert.equal(M.warm.rampLimit(at(0), now), 5); assert.equal(M.warm.rampLimit(at(3), now), 14); assert.equal(M.warm.rampLimit(at(15), now), 40); assert.equal(M.warm.rampLimit({ ...at(0), warmup_on: 0 }, now), 40);
});

test('papers: long words, odd characters and the signature page fit', async () => {
  const d = await M.pdf.newDoc({ title: 'SUBCONTRACT', number: 'SC-1', project: 'Ünïted “Clinic” – 東京', to: 'X'.repeat(300) }); d.table([['Item', 3], ['Total', 1, 'num']], Array.from({ length: 90 }, (_, i) => [`Line ${i} ${'long '.repeat(20)}`, '1'])); const f = d.signatures([{ label: 'A', role: 'A' }, { label: 'B', role: 'B' }]); const b = await d.bytes(); assert.equal(f.length, 8); assert.ok(f.every((x) => x.pos_x >= 0 && x.pos_x + x.width <= 1 && x.pos_y >= 0 && x.pos_y + x.height <= 1)); const again = await M.pdf.newDoc({ title: 'C', number: '1', project: 'p', base: b }); again.signatures([{ label: 'A', role: 'A' }, { label: 'B', role: 'B' }]); assert.ok((await again.bytes()).length > b.length);
});

test('both sides sign in order, and any later change to the papers shows', async () => {
  const zlib = await import('node:zlib'); const crc = (b) => { let x = ~0; for (const v of b) { x ^= v; for (let k = 0; k < 8; k++) x = (x >>> 1) ^ (x & 1 ? 0xedb88320 : 0); } return ~x >>> 0; }; const chunk = (n, d) => { const h = Buffer.alloc(8); h.writeUInt32BE(d.length); h.write(n, 4); const q = Buffer.alloc(4); q.writeUInt32BE(crc(Buffer.concat([Buffer.from(n), d]))); return Buffer.concat([h, d, q]); }; const ih = Buffer.alloc(13); ih.writeUInt32BE(8, 0); ih.writeUInt32BE(4, 4); ih[8] = 8; ih[9] = 2; const signature = `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(Buffer.alloc(100))), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`;
  const c = await ok('POST', '/projects/1/records/contracts', { kind: 'Subcontract', party: 'Fire Co', scope: 'Walls', value: 10 }); const who = { party_name: 'Ana', party_email: 'ana@f.test', our_name: 'Sam', our_email: 'sam@us.test' }; assert.match((await call('POST', `/contracts/${c.id}/sign`, who)).body.error, /review points/); await ok('POST', `/contracts/${c.id}/sign`, { ...who, reviewed: true });
  const links = (await ok('POST', `/contracts/${c.id}/sync`)).sign_links; const [them, us] = links; const put = async (t, b) => { const r = await fetch(`${pub}/sign/${t}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify({ name: 'N', title: 'T', agree: true, signature, ...b }) }); return [r.status, (await r.json()).error]; };
  assert.equal((await put(us.token))[0], 400, 'not our turn'); assert.equal((await put(them.token, { agree: false }))[0], 400); assert.equal((await put(them.token, { signature: 'data:image/png;base64,AAAA' }))[0], 400, 'a broken picture is not a signature'); assert.equal((await fetch(`${pub}/sign/${them.token}/completed`)).status, 404);
  const both = await Promise.all([put(them.token), put(them.token)]); assert.deepEqual(both.map((x) => x[0]).sort(), [200, 400], 'two clicks, one signature'); assert.equal((await put(us.token))[0], 200); const rec = D.one('SELECT * FROM contracts WHERE id = ?', c.id); assert.deepEqual([rec.status, rec.sign_state], ['Executed', 'signed']); assert.equal(M.sign.verify(rec.sign_id), true);
  const { PDFDocument } = await import('pdf-lib'); const bytes = Buffer.from(await (await fetch(`${pub}/sign/${them.token}/completed`)).arrayBuffer()); assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3, 'contract, signatures, certificate'); D.run("UPDATE sign_log SET actor = 'Someone else' WHERE request_id = ? AND event = 'signed'", rec.sign_id); assert.equal(M.sign.verify(rec.sign_id), false);
});

test('invoices follow the pay application', async () => {
  const a = D.one("SELECT id FROM pay_apps WHERE status = 'Submitted'").id; const due = (await ok('GET', '/projects/1/pay-apps')).find((x) => x.id === a).due; const i = await ok('POST', `/pay-apps/${a}/invoice`); assert.equal(i.amount, due); assert.match(i.number, /^INV-\d{4}-001$/); assert.equal((await ok('POST', `/pay-apps/${a}/invoice`)).existing, true);
  await ok('PATCH', `/invoices/${i.id}`, { status: 'Sent' }); assert.equal((await call('PATCH', `/invoices/${i.id}`, { due: '2030-01-01' })).status, 400); assert.equal((await call('POST', `/pay-apps/${a}/status`, { status: 'Draft' })).status, 400);
});

test('team chat: channels, mentions, private talks, threads, and nobody writes as another', async () => {
  const me = await ok('POST', '/chat/me', { name: 'Sam Lee' }); const bo = await ok('POST', '/chat/me', { name: 'Bo' }); const eve = await ok('POST', '/chat/me', { name: 'Eve' }); assert.equal((await ok('POST', '/chat/me', { name: ' sam  lee ' })).id, me.id); const see = async (p) => (await ok('GET', `/chat?me=${p.id}`)).channels; const gen = (await see(me)).find((c) => c.name === 'general').id; const write = (c, p, body, parent_id) => ok('POST', `/chat/channels/${c}/messages`, { me: p.id, body, parent_id });
  const m = await write(gen, bo, 'Hi @Sam Lee, see https://x.test'); const g = (await see(me)).find((c) => c.id === gen); assert.deepEqual([g.unread, g.mentions], [1, 1]); assert.equal((await see(bo)).find((c) => c.id === gen).unread, 0); await write(gen, me, 'On it', m.id); const page = await ok('GET', `/chat/channels/${gen}/messages?me=${me.id}`); assert.equal(page.messages.at(-1).replies, 1); assert.equal((await see(me)).find((c) => c.id === gen).unread, 0);
  assert.equal((await call('PATCH', `/chat/messages/${m.id}`, { me: me.id, body: 'x' })).status, 400); await ok('POST', `/chat/messages/${m.id}/react`, { me: me.id, emoji: '👍' }); await ok('DELETE', `/chat/messages/${m.id}?me=${bo.id}`); assert.equal((await ok('GET', `/chat/channels/${gen}/messages?me=${me.id}`)).messages.at(-1).deleted, 1, 'stays as a stub for its answers');
  const dm = (await ok('POST', '/chat/dm', { me: me.id, other: bo.id })).id; assert.equal((await ok('POST', '/chat/dm', { me: bo.id, other: me.id })).id, dm); await write(dm, me, 'secret price'); assert.equal((await call('GET', `/chat/channels/${dm}/messages?me=${eve.id}`)).status, 404); assert.deepEqual(await ok('GET', `/chat/search?me=${eve.id}&q=secret`), []); assert.equal((await ok('GET', `/chat/search?me=${bo.id}&q=secret`)).length, 1);
  const url = (await ok('GET', `/chat?me=${me.id}`)).people.find((p) => p.name === 'Eve').url.split('/team/')[1]; assert.equal((await fetch(`${pub}/team/${url}/${dm}`)).status, 404); assert.equal((await form(`/team/${url}/${gen}`, { body: 'From my phone <b>' })).status, 303); assert.ok((await (await fetch(`${pub}/team/${url}/${gen}`)).text()).includes('&lt;b&gt;')); await ok('POST', `/chat/people/${eve.id}/new-link`); assert.equal((await fetch(`${pub}/team/${url}`)).status, 404);
  assert.ok((await see(me)).some((c) => c.project_id === 1 && c.unread > 0), 'job news made the project channel');
});
