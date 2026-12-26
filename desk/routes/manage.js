// Contract management from first draft to handover, in five steps: review against our own standard terms, a plain-English
// setup with a to-do list, day-to-day document control, changes with their notice deadlines, and closeout. The same steps
// work for our contract with the client and for subcontracts. Claude prepares; every item waits for a person.
import { Router } from 'express';
import path from 'node:path';
import { one, all, insert, update, run, tx, json, found, bad, getSetting, setSetting, FILES_DIR } from '../db.js';
import { getProject } from '../lib/nexus.js';
import { ask, needAi, aiReady, S } from '../lib/ai.js';
import { readPages, findQuote } from '../lib/doctext.js';
import { newDoc, longDate, usd } from '../lib/pdf.js';
import { sendOut } from '../lib/post.js';
import { announce } from '../lib/chat.js';
import { toCsv, safeName } from '../lib/rfq.js';
import { h, createRecord, listRecords } from './job.js';
import { localDay, pdfReply, storeBytes } from './office.js';

export const manage = Router();
const plus = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export function deadline(day, n, business) { if (!business) return plus(day, n); let d = day; for (let left = n; left > 0;) { d = plus(d, 1); if (![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) left--; } return d; }
export function nextDue(due, repeats, today) {
  const step = (d) => { if (repeats === 'Weekly') return plus(d, 7); const x = new Date(`${d}T12:00:00Z`); const wasLast = plus(d, 1).slice(8) === '01'; const y = x.getUTCFullYear(); const m = x.getUTCMonth() + 1; const last = new Date(Date.UTC(y, m + 1, 0, 12)).getUTCDate(); return new Date(Date.UTC(y, m, wasLast ? last : Math.min(x.getUTCDate(), last), 12)).toISOString().slice(0, 10); };
  let d = due || today; do d = step(d); while (d <= today); return d;
}

/** Our own acceptable terms. A starting point to be changed by the company, and the only yardstick the review uses. */
export const STANDARDS = [
  ['Payment', 'Payment within 30 days of the invoice or pay application', 'Up to 45 days', 'Pay-if-paid: no payment to us unless the client is paid'], ['Retainage', 'At most 10%, cut to 5% at half completion, released within 30 days of our completion', '10% until our completion', 'Held until final completion of the whole project'],
  ['Changes and variations', 'Paid for every change ordered in writing or by email, notice within 14 days', 'Notice within 7 days', 'Notice shorter than 5 days, or changes without extra pay'], ['Delay and extension of time', 'More time and cost for delays we did not cause', 'More time only', 'No extension of time'],
  ['Liquidated damages', 'None, or limited to 5% of the contract', 'Limited to 10% of the contract', 'No upper limit'], ['Indemnity', 'Only for damage we cause, in proportion', 'Shared fault', 'We also cover damage caused by others'],
  ['Liability limit', 'Limited to the contract value', 'Limited to our insurance cover', 'Unlimited liability'], ['Insurance', 'Limits we already carry', 'A higher limit paid for by the client', 'Cover we cannot buy'], ['Termination', 'Paid for work done and material ordered, 7 days to fix a default', 'Paid for work done', 'Termination without payment for work done'],
  ['Warranty', 'One year from our completion', 'One year from substantial completion', 'More than two years'], ['Disputes', 'Talks first, then mediation, in our state', 'Arbitration', 'Courts in another state'], ['Scope', 'Only the drawings and specs we priced, listed by date', 'Work reasonably implied by them', '"All work necessary" without limits']].map(([topic, want, fallback, never]) => ({ topic, want, fallback, never }));
const standards = () => getSetting('standards', null) ?? STANDARDS;
manage.get('/standards', h(() => ({ list: standards(), own: !!getSetting('standards', null) })));
manage.put('/standards', h((req) => {
  const list = (req.body.list || []).map((s) => ({ topic: String(s.topic || '').trim().slice(0, 80), want: String(s.want || '').trim().slice(0, 600), fallback: String(s.fallback || '').trim().slice(0, 600), never: String(s.never || '').trim().slice(0, 600) })).filter((s) => s.topic);
  if (!list.length) throw bad('Keep at least one term'); setSetting('standards', list); return { list, own: true };
}));

const getC = (id) => found(one('SELECT * FROM contracts WHERE id = ?', id), 'Contract');
const pagesOf = (id) => json(one('SELECT pages FROM contract_texts WHERE contract_id = ?', id)?.pages, []);
async function text(c) {
  const f = c.signed_file_id ?? c.file_id; const file = f && one('SELECT * FROM files WHERE id = ?', f); if (!file) throw bad('Attach the contract file first');
  const old = one('SELECT * FROM contract_texts WHERE contract_id = ?', c.id); if (old && old.name === `${file.id}:${file.name}`) return json(old.pages, []);
  const pages = await readPages(path.join(FILES_DIR, file.stored_name), file.name);
  run('INSERT INTO contract_texts (contract_id, name, pages, read_at) VALUES (?, ?, ?, ?) ON CONFLICT (contract_id) DO UPDATE SET name = excluded.name, pages = excluded.pages, read_at = excluded.read_at', c.id, `${file.id}:${file.name}`, JSON.stringify(pages), new Date().toISOString()); return pages;
}
const numbered = (pages) => pages.map((p, i) => `===== PAGE ${i + 1} =====\n${p}`).join('\n\n');
const cite = { clause: { ...S.str, description: 'Clause number as printed, for example 7.2. Empty when there is none' }, quote: { ...S.str, description: 'The exact words from the contract this rests on, copied letter for letter, one to three sentences' } };
/** Every citation is looked up in the document. One that is not there stays visible as "not found", never silently trusted. */
const proof = (pages, quote) => { const page = findQuote(pages, quote); return { page, verified: page !== null }; };

function view(id) {
  const c = getC(id); const t = one('SELECT name, read_at FROM contract_texts WHERE contract_id = ?', id); const file = one('SELECT id, name FROM files WHERE id = ?', c.signed_file_id ?? c.file_id);
  return { contract: { id: c.id, number: c.number, kind: c.kind, party: c.party, status: c.status, project_id: c.project_id, mail_from: c.mail_from, watch: c.watch, party_email: c.party_email, value: c.value }, file: file ?? null, read_at: t?.read_at ?? null, pages: pagesOf(id).length, ai: aiReady(),
    departures: all("SELECT * FROM departures WHERE contract_id = ? ORDER BY CASE risk WHEN 'High' THEN 0 WHEN 'Medium' THEN 1 ELSE 2 END, id", id), facts: all('SELECT * FROM contract_facts WHERE contract_id = ? ORDER BY id', id), duties: all("SELECT * FROM duties WHERE contract_id = ? ORDER BY done_on != '', due = '', due, id", id),
    letters: all('SELECT * FROM letters WHERE contract_id = ? ORDER BY on_date DESC, id DESC LIMIT 300', id), events: all("SELECT e.*, l.subject letter_subject, l.who letter_who FROM change_events e LEFT JOIN letters l ON l.id = e.letter_id WHERE e.contract_id = ? ORDER BY e.notice_by = '', e.notice_by, e.id DESC", id) };
}
manage.get('/contracts/:id/manage', h((req) => view(req.params.id)));
manage.patch('/contracts/:id/manage', h((req) => {
  const c = getC(req.params.id); const f = {};
  if ('mail_from' in req.body) f.mail_from = String(req.body.mail_from).split(/[\s,;]+/).map((s) => s.trim().toLowerCase().replace(/^@/, '')).filter((s) => /\.[a-z]{2,}$/.test(s)).join(', ');
  if ('watch' in req.body) { if (req.body.watch) needAi(); f.watch = !!req.body.watch; } update('contracts', c.id, f, ['mail_from', 'watch']); return view(c.id);
}));
manage.get('/contracts/:id/page/:n', h((req) => ({ text: found(pagesOf(req.params.id)[Number(req.params.n) - 1], 'Page') })));

// ---------- 1. Review ----------
manage.post('/contracts/:id/review', h(async (req) => {
  const c = getC(req.params.id); needAi(); const pages = await text(c); const terms = standards(); const ours = c.kind === 'Our contract';
  const r = await ask({ system: `You review construction contracts for ${ours ? 'the contractor who is asked to sign this contract' : 'the contractor who issues this subcontract, and who wants to know where it differs from its own standard terms'}. Compare the contract with the contractor's standard terms, one term at a time. List every clause that is worse for the contractor than its standard term, and important risks the standard terms do not mention. Also list a standard term the contract does not cover at all, with an empty quote. Do not list clauses that meet the standard. Write short, plain English. "proposal" is the replacement wording to ask for, ready to send. Risk is High when the clause meets a "never accept" line or could cost more than the job's profit.`,
    text: `OUR STANDARD TERMS\n${terms.map((t) => `- ${t.topic}\n  We want: ${t.want}\n  We can live with: ${t.fallback}\n  Never accept: ${t.never}`).join('\n')}\n\nTHE CONTRACT\n${numbered(pages)}`,
    schema: S.obj({ departures: S.list(S.obj({ topic: S.str, ...cite, theirs: { ...S.str, description: 'What the contract says, in one plain sentence' }, ours: { ...S.str, description: 'Our standard for this, in one sentence' }, risk: S.pick('High', 'Medium', 'Low'), why: { ...S.str, description: 'What it could cost us, in one sentence' }, proposal: S.str })) }) });
  tx(() => {
    // A second review replaces what nobody has touched yet and keeps every decision.
    run("DELETE FROM departures WHERE contract_id = ? AND source = 'AI' AND status = 'AI flagged'", c.id);
    for (const d of r.departures) { const p = proof(pages, d.quote); if (!one('SELECT 1 x FROM departures WHERE contract_id = ? AND topic = ? COLLATE NOCASE AND clause = ?', c.id, d.topic, d.clause)) insert('departures', { contract_id: c.id, topic: d.topic, clause: d.clause, quote: d.quote, theirs: d.theirs, ours: d.ours, risk: d.risk, why: d.why, proposal: d.proposal, ...p, source: 'AI' }); }
  });
  announce(c.project_id, `${c.number} was reviewed: ${r.departures.length} points to look at`); return view(c.id);
}));
const ROWS = {
  departures: { fields: ['topic', 'clause', 'theirs', 'ours', 'risk', 'why', 'proposal', 'answer', 'status'], init: { status: 'To ask' }, check: { status: ['AI flagged', 'To ask', 'Agreed', 'Accepted as is', 'Dropped'], risk: ['High', 'Medium', 'Low'] } },
  contract_facts: { fields: ['topic', 'summary', 'clause'], init: { topic: 'New topic' }, check: {} },
  duties: { fields: ['phase', 'task', 'clause', 'repeats', 'due', 'done_on', 'notice', 'days', 'business'], init: {}, check: { phase: ['Setup', 'Ongoing', 'Change', 'Closeout'], repeats: ['', 'Weekly', 'Monthly'] } },
  letters: { fields: ['on_date', 'who', 'channel', 'subject', 'body', 'kind'], init: {}, check: {} },
  change_events: { fields: ['title', 'kind', 'event_date', 'notice_by', 'status', 'notice'], init: { status: 'Approved' }, check: { status: ['AI flagged', 'Approved', 'Rejected', 'Notice sent'], kind: ['Variation', 'Extension of time'] } },
};
const rowsOf = (n) => found(Object.hasOwn(ROWS, n) ? ROWS[n] : null, 'List');
const tidy = (n, b) => { const r = rowsOf(n); const f = {}; for (const k of r.fields) if (k in b) { f[k] = k === 'days' ? (b[k] === '' || b[k] === null ? null : Math.max(0, Math.round(Number(b[k])) || 0)) : k === 'business' ? !!b[k] : String(b[k] ?? '').slice(0, 20_000); if (r.check[k] && !r.check[k].includes(f[k])) throw bad('That value is not possible here'); } return f; };
/** The last day to give notice: the shortest limit for this kind of change that the contract names. Empty when it names none. */
export function noticeBy(contractId, kind, day) {
  const n = all("SELECT * FROM duties WHERE contract_id = ? AND days IS NOT NULL AND days > 0 AND notice IN (?, 'Any change')", contractId, kind).map((d) => deadline(day, d.days, d.business)).sort(); return day && n.length ? n[0] : '';
}
manage.post('/contracts/:id/rows/:name', h((req) => {
  const c = getC(req.params.id); const n = req.params.name; const f = { ...rowsOf(n).init, ...tidy(n, req.body) }; const base = { contract_id: c.id };
  if (n === 'letters' || n === 'change_events') base.project_id = c.project_id; if (n === 'letters') f.on_date ||= localDay(); if (n === 'change_events') { f.event_date ||= localDay(); f.notice_by ||= noticeBy(c.id, f.kind ?? 'Variation', f.event_date); }
  insert(n, { ...base, ...f }); return view(c.id);
}));
manage.patch('/rows/:name/:id', h((req) => {
  const n = req.params.name; const f = tidy(n, req.body); const old = found(one(`SELECT * FROM ${n} WHERE id = ?`, req.params.id), 'Row');
  if (n === 'change_events' && ('event_date' in f || 'kind' in f) && !('notice_by' in f)) f.notice_by = noticeBy(old.contract_id, f.kind ?? old.kind, f.event_date ?? old.event_date);
  update(n, old.id, f, Object.keys(f)); return view(old.contract_id);
}));
manage.delete('/rows/:name/:id', h((req) => { rowsOf(req.params.name); const o = found(one(`SELECT * FROM ${req.params.name} WHERE id = ?`, req.params.id), 'Row'); run(`DELETE FROM ${req.params.name} WHERE id = ?`, o.id); return view(o.contract_id); }));
const asked = (id) => all("SELECT * FROM departures WHERE contract_id = ? AND status IN ('To ask','Agreed') ORDER BY id", id);
async function departurePdf(c) {
  const rows = asked(c.id); if (!rows.length) throw bad('Mark the points you want to raise as "To ask" first'); const project = await getProject(c.project_id);
  const d = await newDoc({ title: 'CONTRACT DEPARTURES', number: c.number, project: [project.name, project.location].filter(Boolean).join(', '), to: c.party }); d.text('We have read the proposed contract and ask for the following changes before we sign.'); d.gap();
  d.table([['Clause', 0.8], ['Contract says', 2.4], ['Change we ask for', 3], ['Status', 0.9]], rows.map((r) => [[r.clause, r.page && `p. ${r.page}`].filter(Boolean).join(', ') || r.topic, `${r.topic}: ${r.theirs}`, r.proposal, r.status === 'Agreed' ? 'Agreed' : 'Open'])); return d.bytes();
}
manage.get('/contracts/:id/departures.pdf', h(async (req, res) => { const c = getC(req.params.id); pdfReply(res, `${c.number} departures`, await departurePdf(c)); }));
manage.get('/contracts/:id/departures.csv', h((req, res) => { const c = getC(req.params.id); res.type('text/csv').attachment(`${safeName(c.number)} departures.csv`).send(toCsv([['Topic', 'Clause', 'Page', 'Risk', 'Contract says', 'Our standard', 'Why it matters', 'Change we ask for', 'Their answer', 'Status', 'Exact words'], ...all('SELECT * FROM departures WHERE contract_id = ? ORDER BY id', c.id).map((r) => [r.topic, r.clause, r.page, r.risk, r.theirs, r.ours, r.why, r.proposal, r.answer, r.status, r.quote])])); }));
manage.post('/contracts/:id/departures/send', h(async (req) => {
  const c = getC(req.params.id); const project = await getProject(c.project_id); const n = asked(c.id).length;
  return sendOut({ project_id: c.project_id, kind: 'departures', ref_id: c.id, mailbox_id: req.body.mailbox_id, to: req.body.to, subject: `Contract ${c.number}, ${project.name}: changes we ask for`, body: `Hi,\n\nThank you for the contract for ${project.name}. We have ${n} point${n === 1 ? '' : 's'} we would like to change before we sign. They are in the attached list, each with the wording we suggest.\n\nCould you go through them and tell us what works for you?\n\nThanks,`, attachments: [{ filename: `${c.number} departures.pdf`, content: await departurePdf(c), contentType: 'application/pdf' }] });
}));

// ---------- 2. Setup ----------
const TOPICS = ['Contract amount', 'Scope of work', 'What is not included', 'Start and completion dates', 'Payment terms', 'Retainage', 'Changes', 'Delays and extension of time', 'Liquidated damages', 'Insurance', 'Warranty', 'Suspension and termination', 'Disputes', 'Who to send notices to'];
manage.post('/contracts/:id/setup', h(async (req) => {
  const c = getC(req.params.id); needAi(); const pages = await text(c);
  const r = await ask({ system: 'You turn a signed construction contract into something a site team understands in ten minutes. First, a plain-English summary: one or two short sentences for each topic the contract covers. Second, a to-do list of what the contract makes the contractor do, in the order of the job. Phase is Setup for things to do once before or at the start, Ongoing for reports, claims and other repeating work, Change for what to do when something changes or is delayed, and Closeout for handover. Every deadline for giving notice of a change, a claim or a delay must be in the list with its number of days. Each task starts with a verb and is one sentence.',
    text: `TOPICS FOR THE SUMMARY (add others that matter): ${TOPICS.join(', ')}\n\nTHE CONTRACT\n${numbered(pages)}`,
    schema: S.obj({ facts: S.list(S.obj({ topic: S.str, summary: S.str, ...cite })), duties: S.list(S.obj({ phase: S.pick('Setup', 'Ongoing', 'Change', 'Closeout'), task: S.str, ...cite, repeats: S.pick('', 'Weekly', 'Monthly'), notice: { ...S.pick('', 'Variation', 'Extension of time', 'Any change'), description: 'What the notice is for, when this task is giving notice' }, days: { ...S.int, description: 'Days allowed for a notice, otherwise 0' }, business: { ...S.bool, description: 'True when the contract counts working days' } })) }) });
  const today = localDay();
  tx(() => {
    run("DELETE FROM contract_facts WHERE contract_id = ? AND source = 'AI'", c.id); run("DELETE FROM duties WHERE contract_id = ? AND source = 'AI' AND done_on = ''", c.id);
    for (const f of r.facts) insert('contract_facts', { contract_id: c.id, ...f, ...proof(pages, f.quote), source: 'AI' });
    for (const d of r.duties) if (!one('SELECT 1 x FROM duties WHERE contract_id = ? AND task = ?', c.id, d.task)) insert('duties', { contract_id: c.id, ...d, days: d.notice && d.days > 0 ? d.days : null, due: d.repeats ? nextDue('', d.repeats, today) : '', ...proof(pages, d.quote), source: 'AI' });
  });
  announce(c.project_id, `${c.number}: the contract summary and to-do list are ready`); return view(c.id);
}));
manage.post('/duties/:id/done', h((req) => {
  const d = found(one('SELECT * FROM duties WHERE id = ?', req.params.id), 'Task'); const today = localDay();
  if (d.repeats) run('UPDATE duties SET due = ?, done_on = \'\' WHERE id = ?', nextDue(d.due, d.repeats, today), d.id); else run('UPDATE duties SET done_on = ? WHERE id = ?', d.done_on ? '' : today, d.id); return view(d.contract_id);
}));
manage.get('/contracts/:id/summary.pdf', h(async (req, res) => {
  const v = view(req.params.id); if (!v.facts.length) throw bad('There is no summary yet'); const project = await getProject(v.contract.project_id);
  const ref = (x) => [x.clause, x.page && `p. ${x.page}`].filter(Boolean).join(', '); const d = await newDoc({ title: 'CONTRACT IN PLAIN ENGLISH', number: v.contract.number, project: project.name, to: v.contract.party });
  d.table([['Topic', 1.5], ['What it says', 4.5], ['Clause', 1]], v.facts.map((f) => [f.topic, f.summary, ref(f)])); for (const p of ['Setup', 'Ongoing', 'Change', 'Closeout']) { const rows = v.duties.filter((x) => x.phase === p); if (rows.length) d.heading(p).table([['Task', 5], ['When', 1.3], ['Clause', 1]], rows.map((x) => [x.task, x.days ? `${x.days} ${x.business ? 'working ' : ''}days` : x.repeats || x.due, ref(x)])); }
  d.gap().text('This is a summary for the team. The signed contract decides.', { muted: true }); pdfReply(res, `${v.contract.number} summary`, await d.bytes());
}));

// ---------- 3. Day to day: letters, and 4. Changes ----------
/** Keeps one letter once. `source_id` is the email's own id. */
export function keepLetter(f) { if (f.source_id && one('SELECT 1 x FROM letters WHERE source_id = ?', f.source_id)) return null; return insert('letters', f); }
/** Mail from an address or domain written on a contract goes into that contract's register. With several, the project named in it wins. */
export async function fileMail({ from, subject, body, date, messageId }) {
  const domain = from.split('@')[1]; const hits = all("SELECT * FROM contracts WHERE mail_from != '' AND status != 'Cancelled' ORDER BY id DESC").filter((c) => c.mail_from.split(', ').some((m) => m === from || m === domain)); if (!hits.length) return false;
  let c = hits[0];
  if (hits.length > 1) { const words = `${subject} ${body}`.toLowerCase(); for (const x of hits) { const p = await getProject(x.project_id).catch(() => null); if (p && (words.includes(x.number.toLowerCase()) || words.includes(p.name.toLowerCase().replace(/\s*[-(].*$/, '')))) { c = x; break; } } }
  return !!keepLetter({ project_id: c.project_id, contract_id: c.id, on_date: date.slice(0, 10), who: from, channel: 'Email', subject, body: body.slice(0, 20_000), source_id: messageId });
}
export async function checkLetters(c) {
  const list = all('SELECT * FROM letters WHERE contract_id = ? AND checked = 0 ORDER BY on_date, id LIMIT 40', c.id); if (!list.length) return 0;
  const scope = all("SELECT topic, summary FROM contract_facts WHERE contract_id = ?", c.id).map((f) => `- ${f.topic}: ${f.summary}`).join('\n') || c.scope || 'Not written down yet';
  const r = await ask({ effort: 'medium', system: `You are the document controller on a construction job. The contractor has a contract with ${c.party || 'the client'}. For every letter, email or meeting note, say what kind it is and sum it up in one plain sentence. Then flag anything in it that may change the contractor's work, cost or time and is not already in the contract: extra or different work (Variation), or something that holds the work up (Extension of time). Flag when in doubt; a person decides. Ignore small talk and work that is clearly in the contract.`,
    text: `WHAT THE CONTRACT COVERS\n${scope}\n\n${list.map((l) => `===== ITEM ${l.id} =====\nDate: ${l.on_date}\nFrom: ${l.who}\nKind: ${l.channel}\nSubject: ${l.subject}\n\n${l.body}`).join('\n\n')}`,
    schema: S.obj({ items: S.list(S.obj({ item: S.int, kind: S.pick('Instruction', 'Question', 'Approval', 'Delay', 'Payment', 'Information'), summary: S.str, changes: S.list(S.obj({ title: { ...S.str, description: 'Short name of the change' }, kind: S.pick('Variation', 'Extension of time'), quote: { ...S.str, description: 'The exact words that show it, copied letter for letter' } })) })) }) });
  let flagged = 0;
  tx(() => {
    for (const i of r.items) { const l = list.find((x) => x.id === i.item); if (!l) continue; run('UPDATE letters SET kind = ?, summary = ?, checked = 1 WHERE id = ?', i.kind, i.summary.slice(0, 1000), l.id);
      for (const e of i.changes) { if (findQuote([`${l.subject}\n${l.body}`], e.quote) === null) continue; insert('change_events', { project_id: c.project_id, contract_id: c.id, letter_id: l.id, title: e.title.slice(0, 300), kind: e.kind, quote: e.quote, event_date: l.on_date, notice_by: noticeBy(c.id, e.kind, l.on_date), source: 'AI' }); flagged++; } }
  });
  if (flagged) announce(c.project_id, `${flagged} possible change${flagged > 1 ? 's' : ''} found in the letters on ${c.number}. Approve or reject ${flagged > 1 ? 'them' : 'it'} under Contracts`); return flagged;
}
manage.post('/contracts/:id/check', h(async (req) => { const c = getC(req.params.id); needAi(); if (!one('SELECT 1 x FROM letters WHERE contract_id = ? AND checked = 0', c.id)) throw bad('Every letter was checked already'); const flagged = await checkLetters(c); return { flagged, ...view(c.id) }; }));
let controlling = false;
/** Once an hour: new letters on the contracts the user chose to have watched. */
export async function documentControl() { if (controlling || !aiReady()) return; controlling = true; try { for (const c of all("SELECT * FROM contracts WHERE watch = 1 AND status != 'Cancelled'")) await checkLetters(c); } catch (e) { console.error('[desk] document control', e.message); } finally { controlling = false; } }

const getE = (id) => found(one('SELECT * FROM change_events WHERE id = ?', id), 'Change');
/** A notice from a fixed template, so it always has what a notice needs. The person reads it before it goes. */
manage.post('/change_events/:id/draft', h(async (req) => {
  const e = getE(req.params.id); const c = getC(e.contract_id); const project = await getProject(c.project_id); const l = e.letter_id && one('SELECT * FROM letters WHERE id = ?', e.letter_id);
  const duty = one("SELECT * FROM duties WHERE contract_id = ? AND days > 0 AND notice IN (?, 'Any change') ORDER BY days LIMIT 1", c.id, e.kind); const eot = e.kind === 'Extension of time';
  const t = `Hi${c.party_name ? ` ${c.party_name.split(' ')[0]}` : ''},\n\nThis is our notice of ${eot ? 'a delay and our claim for an extension of time' : 'a variation'} under contract ${c.number}${duty?.clause ? `, clause ${duty.clause}` : ''}, for ${project.name}.\n\nWhat happened: ${e.title}\nDate: ${longDate(e.event_date)}${l ? `\nBased on: ${l.channel.toLowerCase()} from ${l.who || 'you'} on ${longDate(l.on_date)}${l.subject ? `, "${l.subject}"` : ''}` : ''}${e.quote ? `\nYour words: "${e.quote}"` : ''}\n\n${eot ? 'This affects our completion date. We will send the number of days and the reasons as soon as we have worked them out.' : 'This is not part of our contract price. We will send the price and the effect on time as soon as we have worked them out.'}\n\nPlease confirm in writing how you want us to go on. We keep all our rights under the contract.\n\nThanks,`;
  run('UPDATE change_events SET notice = ? WHERE id = ?', t, e.id); return view(c.id);
}));
manage.post('/change_events/:id/send', h(async (req) => {
  const e = getE(req.params.id); const c = getC(e.contract_id); if (!['Approved', 'Notice sent'].includes(e.status)) throw bad('Approve this change first'); if (!e.notice.trim()) throw bad('Write the notice first'); const project = await getProject(c.project_id);
  const d = await newDoc({ title: e.kind === 'Extension of time' ? 'NOTICE OF DELAY' : 'NOTICE OF VARIATION', number: c.number, project: project.name, to: c.party }); d.text(e.notice); const pdf = await d.bytes();
  const r = await sendOut({ project_id: c.project_id, kind: 'notice', ref_id: e.id, mailbox_id: req.body.mailbox_id, to: req.body.to, subject: `${e.kind === 'Extension of time' ? 'Notice of delay' : 'Notice of variation'}, ${project.name}: ${e.title}`, body: e.notice, attachments: [{ filename: `Notice ${c.number}.pdf`, content: pdf, contentType: 'application/pdf' }] });
  if (!r.test) {
    const change = e.change_id ?? createRecord('change_orders', c.project_id, { description: e.title, reason: e.kind, notes: `From ${c.number}. Notice sent ${localDay()}` }).id;
    run("UPDATE change_events SET status = 'Notice sent', sent_on = ?, change_id = ? WHERE id = ?", localDay(), change, e.id); keepLetter({ project_id: c.project_id, contract_id: c.id, on_date: localDay(), who: 'Us', channel: 'Email', subject: `Notice: ${e.title}`, body: e.notice, kind: 'Instruction', summary: 'Our notice', checked: 1, source_id: `notice:${e.id}:${Date.now()}` });
    storeBytes(c.project_id, `Notice ${c.number} ${e.title}.pdf`, pdf); announce(c.project_id, `Notice sent for "${e.title}" on ${c.number}`);
  }
  return { ...r, view: view(c.id) };
}));

/** The weekly or monthly report to the client, put together from what is already recorded. Nothing in it is invented. */
manage.get('/contracts/:id/report', h(async (req) => {
  const c = getC(req.params.id); const project = await getProject(c.project_id); const to = localDay(); const days = Math.min(62, Math.max(1, Number(req.query.days) || 7)); const from = plus(to, 1 - days); const pid = c.project_id; const within = (d) => d >= from && d <= to;
  const logs = listRecords('daily_logs', pid).filter((l) => within(l.log_date)); const work = new Map(); for (const l of logs) for (const w of l.work) { const k = `${w.description}|${w.unit || ''}`; work.set(k, (work.get(k) || 0) + (Number(w.qty) || 0)); }
  const rf = listRecords('rfis', pid).filter((x) => x.status === 'Open'); const co = listRecords('change_orders', pid).filter((x) => x.status === 'Pending'); const sub = listRecords('submittals', pid).filter((x) => x.status === 'Under review'); const pay = one('SELECT number, status FROM pay_apps WHERE project_id = ? ORDER BY number DESC LIMIT 1', pid); const del = listRecords('purchase_orders', pid).filter((x) => x.delivery_on > to && x.delivery_on <= plus(to, 14) && !['Draft', 'Cancelled', 'Received'].includes(x.status));
  const sec = (t, rows, none) => `${t}\n${rows.length ? rows.map((r) => `- ${r}`).join('\n') : `- ${none}`}`;
  return { subject: `${days > 10 ? 'Monthly' : 'Weekly'} report, ${project.name}, ${longDate(to)}`, to: c.party_email, body: [`Hi${c.party_name ? ` ${c.party_name.split(' ')[0]}` : ''},\n\nHere is our report for ${project.name}, ${longDate(from)} to ${longDate(to)}.`, sec('Work done', [...work].map(([k, q]) => `${k.split('|')[0]}: ${q.toLocaleString('en-US')} ${k.split('|')[1]}`.trim()), 'No quantities were recorded'), `People on site\n- ${logs.length} days with a report, ${logs.reduce((t, l) => t + l.hours, 0)} hours in total`,
    sec('Delays', logs.filter((l) => l.delay).map((l) => `${longDate(l.log_date)}: ${l.delay}`), 'None recorded'), sec('Safety', logs.filter((l) => l.safety).map((l) => l.safety), 'Nothing to report'), sec('We are waiting for', [...rf.map((r) => `Answer to ${r.number} ${r.subject}${r.due ? `, needed by ${longDate(r.due)}` : ''}`), ...co.map((x) => `Decision on ${x.number} ${x.description}, ${usd(x.amount)}`), ...sub.map((s) => `Submittal ${s.number} ${s.description}`)], 'Nothing'), sec('Deliveries in the next two weeks', del.map((x) => `${longDate(x.delivery_on)}: ${x.vendor}`), 'None planned'), ...(pay ? [`Billing\n- Pay application ${pay.number}: ${pay.status}`] : []), 'Thanks,'].join('\n\n') };
}));
manage.post('/contracts/:id/report', h((req) => { const c = getC(req.params.id); return sendOut({ project_id: c.project_id, kind: 'report', ref_id: c.id, mailbox_id: req.body.mailbox_id, to: req.body.to, subject: req.body.subject, body: req.body.body }); }));
/** 5. Closeout: what the contract asks for at the end joins the project's closeout list. */
manage.post('/contracts/:id/closeout', h((req) => { const c = getC(req.params.id); let added = 0; const party = c.kind === 'Subcontract' ? c.party : ''; for (const d of all("SELECT * FROM duties WHERE contract_id = ? AND phase = 'Closeout'", c.id)) if (!one('SELECT 1 x FROM closeout_docs WHERE project_id = ? AND name = ? AND party = ?', c.project_id, d.task, party)) { insert('closeout_docs', { project_id: c.project_id, name: d.task, party, notes: d.clause && `Clause ${d.clause}` }); added++; } return { added }; }));
