// npm run test:desk. Uses a throwaway data folder, a fake Nexus API and a fake mail server: nothing real is read or sent.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-test-'));
process.env.NEXUS_DATA_DIR = dir;
const project = { id: 1, name: 'Test Clinic', location: 'Nashville, TN', bid_due: '2026-12-18', status: 'bidding' };
let estimateLines = [
  { id: 10, division: '26', description: 'A - 2x4 troffer', qty: 59, unit: 'EA', material_rate: 0, labor: 0, sub_amount: 0, total: 0, price_source: 'manual' },
  { id: 11, division: '26', description: 'Cable', qty: 1500, unit: 'LF', material_rate: 0, labor: 0, sub_amount: 0, total: 0, price_source: 'manual' }];
let apiUp = true;
const api = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
    if (!apiUp) return req.socket.destroy();
    const send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const line = req.url.match(/^\/api\/estimate\/lines\/(\d+)$/);
    if (line && req.method === 'PATCH') { Object.assign(estimateLines.find((l) => l.id === +line[1]), JSON.parse(body)); return send({ ok: true }); }
    if (line && req.method === 'DELETE') { estimateLines = estimateLines.filter((l) => l.id !== +line[1]); return send({ ok: true }); }
    if (req.url === '/api/projects/1/estimate/lines') { estimateLines.push({ id: 100 + estimateLines.length, sub_amount: 0, ...JSON.parse(body) }); return send({}); }
    if (req.url === '/api/projects/1') return send(project);
    if (req.url === '/api/projects/1/estimate') return send({ lines: estimateLines, summary: { total: 0, direct: 0 } });
    if (req.url === '/api/projects') return send([project]);
    return send({ error: 'not found' }, 404);
  });
});
/** Just enough SMTP to receive mail. Addresses starting with "gone" are refused, as a real server does. */
const mails = [];
const smtp = net.createServer((s) => {
  let data = null; let buf = '';
  s.on('error', () => {}); s.write('220 test\r\n');
  s.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data !== null) { if (l === '.') { mails.push(data); data = null; s.write('250 ok\r\n'); } else data += `${l}\n`; continue; }
      if (/^DATA/i.test(l)) { data = ''; s.write('354 go\r\n'); } else if (/^RCPT TO:<gone/i.test(l)) s.write('550 5.1.1 no such user\r\n'); else if (/^QUIT/i.test(l)) { s.write('221 bye\r\n'); s.end(); } else s.write('250 ok\r\n');
    }
  });
});

let D; let S; let I; let R; let server; let base;
const call = async (method, url, json) => { const r = await fetch(base + url, { method, headers: json ? { 'content-type': 'application/json' } : {}, body: json && JSON.stringify(json) }); return { status: r.status, body: await r.json().catch(() => null) }; };
// Wednesday, December 9, 2026, 10:00 in Chicago: inside the default send window.
const WED = Date.parse('2026-12-09T16:00:00Z');
const DAY = 86_400_000;

before(async () => {
  await new Promise((r) => api.listen(0, '127.0.0.1', r)); await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  process.env.API_PORT = String(api.address().port);
  D = await import('../db.js'); S = await import('../engine/scheduler.js'); I = await import('../engine/imap.js'); R = await import('../lib/rfq.js');
  const { rfq } = await import('../routes/rfq.js'); const { job } = await import('../routes/job.js');
  const { default: express } = await import('express');
  const app = express(); app.use(express.json()); app.use('/api/desk', rfq, job); app.use((e, _q, res, _n) => res.status(e.status || 500).json({ error: e.message }));
  server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/desk`;
});
after(() => { server.close(); api.close(); smtp.close(); server.closeAllConnections(); api.closeAllConnections(); D.db.close(); fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(), 200).unref(); });

test('replies are sorted by what the supplier wrote, not by the quoted email', async () => {
  const { classifyReply, stripQuoted } = await import('../lib/classify.js');
  const is = (body, want, extra = {}) => assert.equal(classifyReply({ body, ...extra }), want, body);
  is('Attached is our quote Q-30462, priced per spec.', 'quote');
  is('Troffers at $84.50 each, 3 weeks.', 'quote');
  is('See attached pricing.', 'quote', { attachments: ['Q1.pdf'] });
  is("We'll have a quote to you by Friday.", 'interested');
  is('Can you send the fixture schedule?', 'question');
  is('We are going to pass on this one.', 'no_bid');
  is("We don't carry this line.", 'no_bid');
  is('I am out of the office until Monday.', 'out_of_office');
  is('Please remove me from your list.', 'do_not_contact');
  is('remove', 'do_not_contact');
  is('Wrong person, please contact Dana at our Franklin branch.', 'wrong_person');
  is('Thanks, got it.', 'other');
  is('Thanks, got it.\n\nOn Wed, Dec 9, 2026 at 10:00 AM Rai <r@x.com> wrote:\n> Please quote at $5.00. Reply with "remove".', 'other');
  is('Thanks, got it.\n\nFrom: Rai\nSent: Wednesday\nTo: Pat\nSubject: Quote request\n\nAttached is our quote. Remove me.', 'other');
  assert.equal(stripQuoted('Hi\nOn Monday we ship.\nBye'), 'Hi\nOn Monday we ship.\nBye');
});

test('templates fill values without changing them', async () => {
  const { render, missingVars } = await import('../lib/template.js');
  assert.equal(render('{{first_name|there}}: {{material_list}}', { material_list: '- Box {4x4|deep} $1' }), 'there: - Box {4x4|deep} $1');
  assert.equal(render('{Hi|Hello} {{n}}', { n: 'A' }, () => 0), 'Hi A');
  assert.deepEqual(missingVars('{{bid_date}} {{first_name|there}} {{plans_note}} {{nope}}', {}), ['bid_date', 'nope']);
});

test('a full request: launch checks, sending, follow-up, reply, bounce, quote, estimate, order', async () => {
  const add = async (company, email) => (await call('POST', '/suppliers', { company, email, first_name: 'Pat', trade: 'Lighting' })).body;
  const a = await add('Alpha Supply', 'pat@alpha.example'); const b = await add('Beta Supply', 'pat@beta.example'); const g = await add('Gone Supply', 'gone@gamma.example');
  assert.equal((await call('POST', '/suppliers', { company: 'X', email: 'PAT@alpha.example' })).status, 400, 'same email twice');
  const pkg = (await call('POST', '/projects/1/packages', { name: 'Lighting', spec_section: '26 51 00' })).body;
  await call('POST', `/packages/${pkg.id}/items`, { items: estimateLines.map((l) => ({ ...l, estimate_line_id: l.id })) });
  assert.equal((await call('POST', `/packages/${pkg.id}/items`, { items: [{ description: 'again', estimate_line_id: 10 }] })).body.added, 0, 'one line, one package');
  await call('GET', '/projects/1/campaign');
  assert.equal((await call('POST', '/projects/1/campaign/vendors', { supplier_ids: [a.id, b.id, g.id], package_id: pkg.id })).body.added, 3);
  const mb = D.insert('mailboxes', { email: 'rai@us.example', from_name: 'Rai', provider: 'smtp', smtp_host: '127.0.0.1', smtp_port: smtp.address().port, smtp_secure: 0, min_gap_seconds: 0, status: 'active' });
  await call('PUT', '/projects/1/campaign/mailboxes', { mailbox_ids: [mb] });

  let check = (await call('GET', '/projects/1/campaign/preflight')).body;
  assert.ok(check.problems.some((p) => p.includes('quote_due')) && check.problems.some((p) => p.includes('our_company')), 'empty values block the launch');
  assert.equal((await call('POST', '/projects/1/campaign/status', { status: 'active', confirm_count: 3 })).status, 400);
  await call('PATCH', `/packages/${pkg.id}`, { quote_due: '2026-12-14' }); await call('PUT', '/company', { name: 'Our Company', sender: 'Rai' });
  // The stop rule compares with today's real date, so it is checked on its own below.
  await call('PATCH', '/projects/1/campaign', { rules: { stop_on_bid_date: false } });
  check = (await call('GET', '/projects/1/campaign/preflight')).body;
  assert.deepEqual(check.problems, []);
  assert.equal((await call('POST', '/projects/1/campaign/status', { status: 'active', confirm_count: 2 })).status, 409, 'the confirmed number must match');
  assert.equal(mails.length, 0);

  const cid = D.one('SELECT id FROM campaigns').id;
  D.run("UPDATE campaigns SET status = 'active', started_at = ? WHERE id = ?", new Date(WED).toISOString(), cid);
  await S.tick(Date.parse('2026-12-12T16:00:00Z')); assert.equal(mails.length, 0, 'nothing on Saturday');
  await S.tick(Date.parse('2026-12-09T23:30:00Z')); assert.equal(mails.length, 0, 'nothing in the evening');
  apiUp = false; await S.tick(WED); apiUp = true; assert.equal(mails.length, 0, 'nothing while the project cannot be read');
  await S.tick(WED);
  assert.equal(mails.length, 2);
  assert.match(mails[0], /Subject: Quote request: Lighting for Test Clinic/);
  assert.match(mails[0].replace(/=\n/g, ''), /A - 2x4 troffer: 59 EA/); assert.match(mails[0], /material list\.csv/); assert.match(mails[0].replace(/=\n/g, ''), /Fri, Dec 18/);
  assert.doesNotMatch(mails[0], /\{\{/);
  assert.equal(D.one("SELECT status FROM suppliers WHERE email LIKE 'gone%'").status, 'bounced');
  await S.tick(WED + 60_000); await S.tick(WED + DAY); assert.equal(mails.length, 2, 'no repeats before the wait is over');

  const sentA = D.one("SELECT * FROM messages WHERE to_addr = 'pat@alpha.example'");
  const raw = (o) => `From: ${o.from}\r\nTo: rai@us.example\r\nMessage-ID: ${o.id}\r\n${o.re ? `In-Reply-To: ${o.re}\r\n` : ''}Subject: ${o.subject}\r\n\r\n${o.text}`;
  const box = D.one('SELECT * FROM mailboxes WHERE id = ?', mb);
  await I.processMessage(box, raw({ from: 'sales@alpha.example', id: '<r1@alpha>', re: sentA.message_id, subject: 'Re: Quote request', text: 'Attached is our quote.' }));
  await I.processMessage(box, raw({ from: 'sales@alpha.example', id: '<r1@alpha>', re: sentA.message_id, subject: 'Re: Quote request', text: 'Attached is our quote.' }));
  await I.processMessage(box, raw({ from: 'news@other.example', id: '<n1@other>', subject: 'Newsletter', text: 'Buy now' }));
  assert.equal(D.one("SELECT COUNT(*) n FROM messages WHERE direction = 'in'").n, 1, 'one reply stored, not twice, and no other mail');
  await S.tick(WED + 2 * DAY + 60_000);
  assert.equal(mails.length, 3, 'only Beta gets the follow-up');
  assert.match(mails[2], /To: pat@beta\.example/); assert.match(mails[2], /In-Reply-To: </); assert.match(mails[2], /Subject: Re: Quote request/);

  // A pause that happens after the send list was made.
  const bVendor = D.one('SELECT * FROM vendors WHERE supplier_id = ?', b.id);
  await I.processMessage(box, raw({ from: 'pat@beta.example', id: '<o1@beta>', re: bVendor.thread_message_id, subject: 'Automatic reply: Re: Quote request', text: 'Back Monday' }));
  assert.equal(D.one('SELECT status FROM vendors WHERE id = ?', bVendor.id).status, 'in_progress', 'out of office does not stop the thread');
  await I.processMessage(box, raw({ from: 'pat@beta.example', id: '<o2@beta>', re: bVendor.thread_message_id, subject: 'Re: Quote request', text: 'Please remove me from your list' }));
  assert.equal(D.one('SELECT status FROM suppliers WHERE id = ?', b.id).status, 'do not contact');
  await S.tick(WED + 9 * DAY); assert.equal(mails.length, 3, 'nobody who opted out is written to');
  assert.equal((await call('POST', `/vendors/${bVendor.id}/reply`, { body: 'hello' })).status, 409);

  const items = R.itemsOf(pkg.id);
  await call('PUT', `/packages/${pkg.id}/quotes/${a.id}`, { prices: { [items[0].id]: 80, [items[1].id]: 1.2 }, freight: 250, lead_days: 21 });
  const cmp = (await call('PUT', `/packages/${pkg.id}/quotes/${g.id}`, { prices: { [items[0].id]: 70 } })).body;
  const [colA, colG] = cmp.columns;
  assert.equal(colA.leveled, 59 * 80 + 1500 * 1.2 + 250);
  assert.equal(colG.base, 59 * 70); assert.deepEqual(colG.missing, ['Cable']); assert.equal(colG.leveled, 59 * 70 + 1500 * 1.2, 'a missing price is filled, not zero');
  const choice = { [items[0].id]: colA.id, [items[1].id]: colA.id };
  for (let n = 0; n < 2; n++) assert.equal((await call('POST', `/packages/${pkg.id}/apply`, { choice })).body.updated, 2);
  assert.equal(estimateLines.find((l) => l.id === 10).material_rate, 80);
  assert.equal(estimateLines.filter((l) => l.price_source === 'quote-freight').length, 1, 'freight is not added twice');
  const po = (await call('POST', `/packages/${pkg.id}/purchase-orders`, { choice })).body;
  assert.equal(po.length, 1); assert.equal(po[0].amount, 59 * 80 + 1800 + 250); assert.match(po[0].number, /^PO-\d{4}-001$/);
  estimateLines.find((l) => l.id === 10).qty = 61;
  assert.equal((await call('GET', '/projects/1/changed-items')).body[0].new_qty, 61);
});

test('a campaign stops after the bid date, and a crash never sends twice', async () => {
  const c = D.one('SELECT * FROM campaigns');
  const s = D.insert('suppliers', { company: 'Late Supply', email: 'late@late.example' });
  const v = D.insert('vendors', { campaign_id: c.id, supplier_id: s, package_id: D.one('SELECT id FROM packages').id });
  D.run("UPDATE vendors SET status = 'sending' WHERE id = ?", v); S.recoverInterrupted();
  D.run("UPDATE campaigns SET status = 'active' WHERE id = ?", c.id); const before = mails.length;
  await S.tick(WED); assert.equal(mails.length, before, 'an interrupted email waits for a person');
  D.run("UPDATE vendors SET status = 'queued' WHERE id = ?", v); D.run("UPDATE campaigns SET rules = '{}' WHERE id = ?", c.id);
  await S.tick(Date.parse('2026-12-21T16:00:00Z'));
  assert.equal(mails.length, before); assert.equal(D.one('SELECT status FROM campaigns').status, 'completed'); assert.equal(D.one('SELECT reason FROM vendors WHERE id = ?', v).reason, 'Bid date passed');
});

test('passwords are stored encrypted and never returned', async () => {
  const { encrypt, decrypt } = await import('../lib/security.js');
  assert.notEqual(encrypt('pw-1'), 'pw-1'); assert.equal(decrypt(encrypt('pw-1')), 'pw-1');
  D.run('UPDATE mailboxes SET smtp_pass = ?', encrypt('pw-1'));
  assert.equal(JSON.stringify((await call('GET', '/mailboxes')).body).includes('smtp_pass'), false);
});

test('record types and columns come from a fixed list', async () => {
  assert.equal((await call('GET', '/projects/1/records/mailboxes')).status, 404);
  assert.equal((await call('GET', '/projects/1/records/constructor')).status, 404);
  const c = (await call('POST', '/projects/1/records/contracts', { party: 'GC', value: '1200.5', number: 'HACK', project_id: 99 })).body;
  assert.equal(c.project_id, 1); assert.match(c.number, /^SC-/); assert.equal(c.value, 1200.5); assert.equal(c.review.length, 9);
  assert.equal((await call('PATCH', `/records/contracts/${c.id}`, { status: 'Nope' })).status, 400);
});
