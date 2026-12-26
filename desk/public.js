// The only part of Nexus that other people can reach: private project pages, signing pages and tracked links, on a port of
// its own. Every page needs a long random key from its address. There is no list, no search and no way from here into the
// rest of Nexus: the app itself (desk/server.js and the Nexus API) keeps answering this computer only.
// Pages are plain HTML made here, so they work on any phone. Everything another person typed is escaped.
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { one, all, insert, update, run, json, nowIso, getSetting, FILES_DIR } from './db.js';
import { getProject } from './lib/nexus.js';
import { escapeHtml as e } from './lib/template.js';
import { shareOf, PUBLIC_PORT } from './lib/links.js';
import { announce, channelsFor, messages, mayRead, post } from './lib/chat.js';
import * as Sign from './lib/sign.js';
import { usd, longDate } from './lib/pdf.js';
import { itemsOf } from './lib/rfq.js';
import { blockEmail } from './engine/inbound.js';
import { recordOpen, recordClick } from './engine/tracking.js';
import { saveQuote } from './routes/rfq.js';
import { upload, keepFile, listRecords } from './routes/job.js';
import { PROBE, poPdf, pdfReply, syncSigner, localDay } from './routes/office.js';
import { payPdf, payTotals } from './routes/build.js';
import { webMessage } from './routes/crm.js';
import { token } from './lib/links.js';
import { growthPublic, growthHooks } from './growth.js';

export const pub = express();
pub.disable('x-powered-by');
/** The visitor's address as the tunnel reports it. Used to slow down guessing and as a note on signatures, not as proof. */
const ipOf = (req) => String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '').trim().slice(0, 60);
const hits = new Map(); setInterval(() => hits.clear(), 60_000).unref();
pub.use((req, res, next) => {
  const ip = ipOf(req); const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
  res.locals.nonce = crypto.randomBytes(16).toString('base64');
  res.set({ 'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'nonce-${res.locals.nonce}'; connect-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'`,
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  if (n > 240) return res.status(429).send('Too many requests. Wait a minute and try again.');
  next();
});
// Opens, clicks and unsubscribing of Growth's campaigns, and data that other programs send into a table.
pub.use('/outreach', growthPublic);
pub.use(growthHooks);
pub.use(express.urlencoded({ extended: false, limit: '1mb' }));
pub.use(express.json({ limit: '3mb' }));

const CSS = `:root{--ink:#101828;--mut:#667085;--line:#e4e7ec;--bg:#f7f8fa;--side:#0d5a50;--blue:#1f5fd6}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
header{background:var(--side);color:#fff;padding:16px 20px}header div,main{max-width:980px;margin:0 auto}header b{font-size:18px;display:block}header span{opacity:.8;font-size:13.5px}main{padding:20px}section{background:#fff;border:1px solid var(--line);border-radius:8px;margin-bottom:18px;overflow:hidden}
h2{font-size:16px;margin:0;padding:13px 16px;border-bottom:1px solid var(--line)}.p{padding:14px 16px}.row{padding:12px 16px;border-bottom:1px solid var(--line);display:flex;gap:12px;align-items:center;flex-wrap:wrap}.row:last-child{border:0}.g{flex:1;min-width:200px}small,.m{color:var(--mut);font-size:13px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12.5px;color:var(--mut);font-weight:600}.n{text-align:right}.scroll{overflow-x:auto}
input,textarea,select{font:inherit;padding:8px 10px;border:1px solid #cdd3dc;border-radius:6px;width:100%;background:#fff;color:var(--ink)}label{display:grid;gap:4px;font-size:13px;color:var(--mut)}.f{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}.full{grid-column:1/-1}
button,.b{font:inherit;font-weight:600;border:1px solid #cdd3dc;background:#fff;color:var(--ink);border-radius:6px;padding:8px 14px;cursor:pointer;text-decoration:none;display:inline-block}button.go,.b.go{background:var(--blue);border-color:var(--blue);color:#fff}button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--blue);outline-offset:2px}a{color:var(--blue)}
.ok{background:#e7f5ef;color:#0c6346;padding:12px 16px;border-radius:8px;margin-bottom:18px}.bad{background:#fdeeec;color:#a3271e;padding:12px 16px;border-radius:8px;margin-bottom:18px}.tag{border:1px solid var(--line);border-radius:99px;padding:1px 9px;font-size:12.5px;white-space:nowrap}canvas{border:1px solid #cdd3dc;border-radius:6px;width:100%;height:170px;touch-action:none;background:#fff;display:block}iframe{width:100%;height:70vh;border:0;display:block}`;
const page = (title, sub, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(title)}</title><style>${CSS}</style></head><body><header><div><b>${e(title)}</b><span>${e(sub)}</span></div></header><main>${body}</main></body></html>`;
const us = () => getSetting('company', {}).name || 'The contractor';
const gone = (res, status = 404) => res.status(status).send(page('This link does not work', '', '<section><p class="p">The link is incomplete, was replaced by a new one, or was switched off. Please ask the person who sent it for a new link.</p></section>'));
const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

pub.get('/ping', (_req, res) => res.type('text/plain').send(PROBE));
pub.get('/robots.txt', (_req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));

// ---------- Tracked links ----------
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
pub.get('/o/:id.gif', (req, res) => { recordOpen(req.params.id); res.type('image/gif').send(PIXEL); });
pub.get('/l/:id/:n', (req, res) => { const url = recordClick(req.params.id, Number(req.params.n)); if (!url) return gone(res); res.redirect(302, url); });
const mailOf = (track) => one('SELECT s.email FROM messages m JOIN vendors v ON v.id = m.vendor_id JOIN suppliers s ON s.id = v.supplier_id WHERE m.track = ?', track);
pub.get('/u/:id', (req, res) => { const m = mailOf(req.params.id); if (!m) return gone(res); res.send(page('Stop these emails', us(), `<section><form class="p" method="post"><p>No more quote requests to <b>${e(m.email)}</b>?</p><button class="go">Yes, stop them</button></form></section>`)); });
// Mail programs send this same request from their own "unsubscribe" button.
pub.post('/u/:id', (req, res) => { const m = mailOf(req.params.id); if (!m) return gone(res); blockEmail(m.email, 'Used the unsubscribe link'); res.send(page('Done', us(), '<section><p class="p">You will not get quote requests from us any more.</p></section>')); });

// ---------- Project pages ----------
const FILE_OK = /\.(pdf|docx?|xlsx?|csv|txt|jpe?g|png|heic|webp|zip|dwg|dxf|rvt)$/i;
function portalOf(req) { const t = String(req.params.token); const p = /^[\w-]{20,60}$/.test(t) ? one('SELECT * FROM portals WHERE token = ? AND revoked = 0', t) : null; if (p) { p.s = shareOf(p); p.url = `/p/${p.token}`; } return p; }
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const tag = (t) => `<span class="tag">${e(t)}</span>`;
const fileLinks = (p, files) => files.map((f) => `<a href="${p.url}/file/${f.id}">${e(f.name)}</a>`).join(', ');
const nameField = '<label>Your name<input name="who" required maxlength="80" autocomplete="name"></label>';

/** What each kind of page shows. Each entry also decides which files and records this company may touch. */
function records(p) {
  const pid = p.project_id; const L = (n) => listRecords(n, pid);
  if (p.kind === 'gc') return {
    proposal: p.s.proposal ? L('submissions').filter((x) => same(x.sent_to, p.party) && x.status !== 'Draft') : [], changes: p.s.changes ? L('change_orders').filter((x) => x.status !== 'Draft') : [],
    billing: p.s.billing ? all("SELECT * FROM pay_apps WHERE project_id = ? AND status != 'Draft' ORDER BY number DESC", pid).map(payTotals) : [], rfis: p.s.rfis ? L('rfis').filter((x) => x.status !== 'Draft') : [],
    submittals: p.s.submittals ? L('submittals').filter((x) => x.status !== 'Not submitted') : [], reports: p.s.reports ? L('daily_logs').reverse() : [], contracts: L('contracts').filter((x) => same(x.party, p.party)),
    documents: p.s.documents ? all('SELECT d.*, f.name file_name FROM documents d JOIN files f ON f.id = d.file_id WHERE d.project_id = ? ORDER BY d.id DESC', pid) : [] };
  if (p.kind === 'sub') return { closeout: p.s.closeout ? L('closeout_docs').filter((x) => same(x.party, p.party) && x.status !== 'Not required') : [], waivers: p.s.waivers ? L('waivers').filter((x) => same(x.party, p.party) && x.direction === 'From them' && x.status !== 'Not required') : [],
    insurance: p.s.insurance ? listRecords('compliance', 0).filter((x) => same(x.party, p.party)) : [], contracts: L('contracts').filter((x) => same(x.party, p.party)) };
  return { packages: p.s.quotes && p.supplier_id ? all('SELECT * FROM packages WHERE project_id = ? AND id IN (SELECT package_id FROM vendors WHERE supplier_id = ?)', pid, p.supplier_id) : [],
    orders: p.s.orders ? L('purchase_orders').filter((x) => x.sent_on && (p.email ? same(x.vendor_email, p.email) : same(x.vendor, p.party))) : [] };
}
const allowedFiles = (p, R) => new Set([...(R.documents ?? []).map((d) => d.file_id), ...(R.contracts ?? []).map((c) => c.signed_file_id), ...['rfis', 'reports', 'closeout', 'waivers', 'insurance'].flatMap((k) => (R[k] ?? []).flatMap((r) => r.files.map((f) => f.id)))].filter(Boolean));
const signBox = (p, R) => (R.contracts ?? []).filter((c) => c.sign_state).map((c) => { const l = c.sign_links.find((x) => !x.us); return `<div class="row"><div class="g"><b>${e(c.number)}</b> ${e(c.trade)}<br><small>${c.sign_state === 'signed' ? `Signed by both sides ${e(longDate(c.signed_on))}` : l?.signed ? 'You have signed. Waiting for our signature' : 'Ready for your signature'}</small></div>${c.sign_state === 'signed' ? `<a class="b" href="${p.url}/file/${c.signed_file_id}">Signed copy</a>` : l && !l.signed && c.sign_state === 'sent' ? `<a class="b go" href="/sign/${e(l.token)}">Read and sign</a>` : ''}</div>`; }).join('');
const decide = (p, what, id, yes, no) => `<form class="row" method="post" action="${p.url}/${what}/${id}" style="border:0;padding:0;width:100%"><input class="g" name="who" required maxlength="80" placeholder="Your name" aria-label="Your name"><input class="g" name="note" maxlength="500" placeholder="Comment, if any" aria-label="Comment"><button name="to" value="yes" class="go">${yes}</button><button name="to" value="no">${no}</button></form>`;
const uploader = (p, kind, id, label) => `<form method="post" enctype="multipart/form-data" action="${p.url}/upload/${kind}/${id}" class="row" style="border:0;padding:0"><input class="g" type="file" name="file" required aria-label="${e(label)}"><button>Send file</button></form>`;
const sec = (title, body) => (body ? `<section><h2>${title}</h2>${body}</section>` : '');

const VIEW = {
  gc(p, R) {
    return sec('Contract', signBox(p, R))
      + sec('Proposal', R.proposal.map((x) => `<div class="row"><div class="g"><b>${e(x.number)}</b><br><small>${e(longDate(x.sent_on))}</small></div><b>${usd(x.amount)}</b>${tag(x.status)}</div>`).join(''))
      + sec('Change orders', R.changes.map((c) => `<div class="row"><div class="g"><b>${e(c.number)}</b> ${e(c.description)}<br><small>${e([c.reason, c.decided_by && `${c.status} by ${c.decided_by}`].filter(Boolean).join(' · '))}</small></div><b>${usd(c.amount)}</b>${tag(c.status)}${c.status === 'Pending' ? decide(p, 'change', c.id, 'Approve', 'Reject') : ''}</div>`).join(''))
      + sec('Pay applications', R.billing.map((a) => `<div class="row"><div class="g"><b>No. ${a.number}</b> through ${e(longDate(a.period_end))}<br><small>${e(a.decided_by && `Approved by ${a.decided_by}`)}</small></div><b>${usd(a.due)}</b>${tag(a.status)}<a class="b" href="${p.url}/pay/${a.id}.pdf">Open PDF</a>${a.status === 'Submitted' ? decide(p, 'pay', a.id, 'Approve', 'Send back') : ''}</div>`).join(''))
      + sec('Questions for you (RFIs)', R.rfis.map((r) => `<div class="row"><div class="g"><b>${e(r.number)}</b> ${e(r.subject)}<br>${e(r.question).replace(/\n/g, '<br>')}${r.files.length ? `<br><small>${fileLinks(p, r.files)}</small>` : ''}${r.answer ? `<br><small>Answer${r.answered_by ? ` from ${e(r.answered_by)}` : ''}: ${e(r.answer)}</small>` : ''}</div>${r.due && r.status === 'Open' ? `<small>Needed by ${e(longDate(r.due))}</small>` : ''}${tag(r.status)}${r.status === 'Open' ? `<form method="post" action="${p.url}/rfi/${r.id}" class="f" style="width:100%"><label class="full">Your answer<textarea name="answer" rows="3" required maxlength="5000"></textarea></label>${nameField}<div style="align-self:end"><button class="go">Send answer</button></div></form>` : ''}</div>`).join(''))
      + sec('Submittals', R.submittals.map((s) => `<div class="row"><div class="g"><b>${e(s.number)}</b> ${e(s.description)}<br><small>Revision ${s.rev}${s.due ? `, due back ${e(longDate(s.due))}` : ''}</small></div>${tag(s.status)}</div>`).join(''))
      + sec('Daily reports', R.reports.slice(0, 30).map((l) => `<div class="row"><div class="g"><b>${e(longDate(l.log_date))}</b> ${e(l.weather)}<br>${e(l.notes)}<br><small>${l.crew} workers, ${l.hours} hours${l.files.length ? ` · ${fileLinks(p, l.files)}` : ''}</small></div></div>`).join(''))
      + sec('Documents', R.documents.map((d) => `<div class="row"><div class="g"><a href="${p.url}/file/${d.file_id}">${e([d.kind, d.number, d.title].filter(Boolean).join(' '))}</a></div><small>${e(longDate(d.doc_date))}</small></div>`).join(''));
  },
  sub(p, R) {
    const owed = (kind, rows, title) => rows.map((r) => `<div class="row"><div class="g"><b>${e(title(r))}</b>${r.files.length ? `<br><small>Received: ${fileLinks(p, r.files)}</small>` : ''}</div>${r.status ? tag(r.status === 'To check' ? 'Sent, being checked' : r.status) : ''}${r.status === 'Received' ? '' : uploader(p, kind, r.id, title(r))}</div>`).join('');
    return sec('Contract', signBox(p, R)) + sec('Insurance and licence', owed('compliance', R.insurance, (c) => `Certificate of insurance${c.gl_expires ? `, ours expires ${longDate(c.gl_expires)}` : ''}`))
      + sec('Lien waivers', owed('waivers', R.waivers, (w) => `${w.kind}${w.through ? `, through ${longDate(w.through)}` : ''}${w.amount ? `, ${usd(w.amount)}` : ''}`)) + sec('Closeout documents', owed('closeout_docs', R.closeout, (c) => c.name));
  },
  supplier(p, R) {
    return R.packages.map((k) => {
      const q = one('SELECT * FROM quotes WHERE package_id = ? AND supplier_id = ?', k.id, p.supplier_id); const pr = json(q?.prices, {}); const items = itemsOf(k.id); if (!items.length) return '';
      const used = one("SELECT 1 x FROM purchase_orders WHERE package_id = ? AND status != 'Cancelled'", k.id);
      return `<section><h2>Quote: ${e(k.name)}</h2><form method="post" action="${p.url}/quote/${k.id}"><div class="p m">${[k.spec_section && `Spec section ${e(k.spec_section)}`, k.quote_due && `Please answer by ${e(longDate(k.quote_due))}`, 'Leave a price empty if you do not carry the item.'].filter(Boolean).join(' · ')}</div>
      <div class="scroll"><table><thead><tr><th>Item</th><th class="n">Quantity</th><th style="width:150px">Unit price, $</th></tr></thead><tbody>${items.map((i) => `<tr><td>${e(i.description)}</td><td class="n">${Number(i.qty).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${e(i.unit)}</td><td><input name="p${i.id}" inputmode="decimal" value="${e(pr[i.id] ?? '')}" aria-label="Unit price, ${e(i.description)}" ${used ? 'disabled' : ''}></td></tr>`).join('')}</tbody></table></div>
      <div class="p f"><label>Your quote number<input name="quote_no" value="${e(q?.quote_no)}" maxlength="60"></label><label>Lead time, days<input name="lead_days" type="number" min="0" max="999" value="${e(q?.lead_days ?? '')}"></label><label>Freight to the job, $<input name="freight" inputmode="decimal" value="${e(q?.freight || '')}"></label><label>Price valid until<input name="valid_until" type="date" value="${e(q?.valid_until)}"></label><label class="full">Exclusions, substitutions, notes<textarea name="exclusions" rows="3" maxlength="4000">${e(q?.exclusions)}</textarea></label>
      <div class="full">${used ? '<small>An order was made from this package, so the quote is closed.</small>' : `<button class="go">${q ? 'Update the quote' : 'Send the quote'}</button> ${q ? `<small>We have your quote from ${e(longDate(q.received_on))}.</small>` : ''}`}</div></div></form></section>`;
    }).join('') + sec('Purchase orders', R.orders.map((o) => `<div class="row"><div class="g"><b>${e(o.number)}</b><br><small>${o.delivery_on ? `Delivery ${e(longDate(o.delivery_on))}` : 'Delivery date open'}${o.confirmed_by ? ` · confirmed by ${e(o.confirmed_by)}` : ''}</small></div><b>${usd(o.amount)}</b>${tag(o.status)}<a class="b" href="${p.url}/order/${o.id}.pdf">Open PDF</a>${!o.confirmed_on && o.status === 'Ordered' ? `<form method="post" action="${p.url}/order/${o.id}" class="f" style="width:100%">${nameField}<label>Delivery date you can keep<input type="date" name="delivery" required value="${e(o.delivery_on)}"></label><div style="align-self:end"><button class="go">Confirm the order</button></div></form>` : ''}</div>`).join(''));
  },
};
const DONE = { quote: 'Thank you. We have your quote.', order: 'Thank you. The order is confirmed.', answer: 'Thank you. Your answer was sent.', file: 'Thank you. The file arrived.', msg: 'Your message was sent.', yes: 'Approved. Thank you.', no: 'Your answer was sent.' };
async function show(req, res, problem = '') {
  const p = portalOf(req); if (!p) return gone(res);
  const project = await getProject(p.project_id); const R = records(p);
  run('UPDATE portals SET last_seen = ? WHERE id = ?', nowIso(), p.id);
  const msgs = all('SELECT * FROM portal_messages WHERE portal_id = ? ORDER BY id', p.id); const body = VIEW[p.kind](p, R);
  res.status(problem ? 400 : 200).send(page(project.name, `${[project.location, `For ${p.party}`, `from ${us()}`].filter(Boolean).join(' · ')}`, `${problem ? `<div class="bad" role="alert">${e(problem)}</div>` : Object.hasOwn(DONE, req.query.done ?? '') ? `<div class="ok" role="status">${DONE[req.query.done]}</div>` : ''}${body || '<section><p class="p">Nothing is waiting for you here right now.</p></section>'}
  <section><h2>Messages</h2>${msgs.map((m) => `<div class="row"><div class="g"><small>${e(m.author)}, ${e(new Date(m.sent_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}</small><br>${e(m.body).replace(/\n/g, '<br>')}</div></div>`).join('')}<form class="p f" method="post" action="${p.url}/message"><label class="full">Write to ${e(us())}<textarea name="body" rows="3" required maxlength="5000"></textarea></label>${nameField}<div style="align-self:end"><button class="go">Send</button></div></form></section>`));
}
pub.get('/p/:token', wrap((req, res) => show(req, res)));
const back = (res, p, done) => res.redirect(303, `${p.url}?done=${done}`);
const who = (req) => String(req.body?.who || '').trim().slice(0, 80);
const act = (fn) => wrap(async (req, res) => { const p = portalOf(req); if (!p) { if (req.file) fs.rmSync(req.file.path, { force: true }); return gone(res); } const r = await fn(p, req, res); if (r?.problem) return show(req, res, r.problem); if (r) back(res, p, r); });
const pick = (rows, id) => (rows ?? []).find((r) => r.id === Number(id));

pub.post('/p/:token/message', act((p, req) => {
  const body = String(req.body.body || '').trim().slice(0, 5000); if (!body || !who(req)) return { problem: 'Fill in your name and a message.' };
  if (one('SELECT COUNT(*) n FROM portal_messages WHERE portal_id = ? AND is_read = 0', p.id).n >= 50) return { problem: 'We have not read your earlier messages yet. Please call us.' };
  insert('portal_messages', { portal_id: p.id, direction: 'in', author: `${who(req)}, ${p.party}`, body, sent_at: nowIso() }); announce(p.project_id, `${who(req)} (${p.party}) wrote: ${body.slice(0, 500)}`); return 'msg';
}));
pub.post('/p/:token/quote/:id', act((p, req) => {
  const k = pick(records(p).packages, req.params.id); if (!k) return { problem: 'This quote request is closed.' };
  if (one("SELECT 1 x FROM purchase_orders WHERE package_id = ? AND status != 'Cancelled'", k.id)) return { problem: 'An order was already made from this package, so the quote cannot change.' };
  const n = (v) => String(v ?? '').replace(/[$,\s]/g, ''); const prices = {}; const bad = [];
  for (const i of itemsOf(k.id)) { const v = n(req.body[`p${i.id}`]); if (v === '') continue; if (!(Number(v) >= 0) || Number(v) > 1e7) bad.push(i.description); else prices[i.id] = Number(v); }
  if (bad.length) return { problem: `Check the price of: ${bad.join(', ')}` }; if (!Object.keys(prices).length) return { problem: 'Fill in at least one unit price.' };
  const freight = n(req.body.freight); if (freight && !(Number(freight) >= 0)) return { problem: 'Freight must be a number.' };
  const date = /^\d{4}-\d\d-\d\d$/.test(req.body.valid_until || '') ? req.body.valid_until : '';
  saveQuote(k, one('SELECT * FROM suppliers WHERE id = ?', p.supplier_id), { prices, quote_no: String(req.body.quote_no || '').slice(0, 60), lead_days: req.body.lead_days, freight, exclusions: req.body.exclusions, valid_until: date, received_on: localDay() }, 'portal'); return 'quote';
}));
pub.post('/p/:token/order/:id', act((p, req) => {
  const o = pick(records(p).orders, req.params.id); const date = String(req.body.delivery || ''); if (!o || o.confirmed_on || o.status !== 'Ordered') return { problem: 'This order can no longer be confirmed here.' };
  if (!who(req) || !/^\d{4}-\d\d-\d\d$/.test(date) || date < localDay()) return { problem: 'Fill in your name and a delivery date from today on.' };
  update('purchase_orders', o.id, { confirmed_on: localDay(), confirmed_by: who(req), delivery_on: date }, ['confirmed_on', 'confirmed_by', 'delivery_on']); const moved = o.delivery_on && date > o.delivery_on;
  if (moved) insert('tasks', { project_id: p.project_id, kind: 'delivery', title: `${p.party} moved delivery of ${o.number} from ${o.delivery_on} to ${date}` });
  announce(p.project_id, `${p.party} confirmed ${o.number}, delivery ${date}${moved ? ` (we asked for ${o.delivery_on})` : ''}`); return 'order';
}));
pub.post('/p/:token/change/:id', act((p, req) => {
  const c = pick(records(p).changes, req.params.id); if (!c || c.status !== 'Pending') return { problem: 'This change order was already decided.' }; if (!who(req)) return { problem: 'Fill in your name.' };
  const yes = req.body.to === 'yes'; const note = String(req.body.note || '').trim().slice(0, 500);
  update('change_orders', c.id, { status: yes ? 'Approved' : 'Rejected', decided_by: who(req), decided_on: localDay(), notes: note ? `${c.notes ? `${c.notes}\n` : ''}${who(req)}: ${note}` : c.notes }, ['status', 'decided_by', 'decided_on', 'notes']);
  announce(p.project_id, `${who(req)} (${p.party}) ${yes ? 'approved' : 'rejected'} ${c.number} ${c.description}, ${usd(c.amount)}`); return yes ? 'yes' : 'no';
}));
pub.post('/p/:token/pay/:id', act((p, req) => {
  const a = pick(records(p).billing, req.params.id); if (!a || a.status !== 'Submitted') return { problem: 'This pay application was already decided.' }; if (!who(req)) return { problem: 'Fill in your name.' };
  const yes = req.body.to === 'yes'; const note = String(req.body.note || '').trim().slice(0, 500);
  if (yes) update('pay_apps', a.id, { status: 'Approved', decided_by: who(req) }, ['status', 'decided_by']); else insert('tasks', { project_id: p.project_id, kind: 'pay', title: `${p.party} sent back pay application ${a.number}${note ? `: ${note}` : ''}` });
  if (yes && note) insert('portal_messages', { portal_id: p.id, direction: 'in', author: `${who(req)}, ${p.party}`, body: `Pay application ${a.number}: ${note}`, sent_at: nowIso() });
  announce(p.project_id, `${who(req)} (${p.party}) ${yes ? 'approved' : 'sent back'} pay application ${a.number}${note ? `: ${note}` : ''}`); return yes ? 'yes' : 'no';
}));
pub.post('/p/:token/rfi/:id', act((p, req) => {
  const r = pick(records(p).rfis, req.params.id); const answer = String(req.body.answer || '').trim().slice(0, 5000); if (!r || r.status !== 'Open') return { problem: 'This question was already answered.' }; if (!answer || !who(req)) return { problem: 'Fill in your name and the answer.' };
  update('rfis', r.id, { answer, answered_by: who(req), status: 'Answered' }, ['answer', 'answered_by', 'status']); announce(p.project_id, `${who(req)} (${p.party}) answered ${r.number} ${r.subject}`); return 'answer';
}));
const TO = { closeout_docs: 'closeout', waivers: 'waivers', compliance: 'insurance' };
// The key is checked before a single byte of the file is stored.
pub.post('/p/:token/upload/:kind/:id', (req, res, next) => { const p = portalOf(req); if (!p) return gone(res); if (Number(req.headers['content-length'] || 0) > 26 * 1024 * 1024) return res.status(413).send(page('The file is too large', '', '<section><p class="p">Files can be up to 25 MB. Go back and choose a smaller one.</p></section>')); next(); }, upload.single('file'), act((p, req) => {
  const drop = (problem) => { if (req.file) fs.rmSync(req.file.path, { force: true }); return { problem }; };
  const row = Object.hasOwn(TO, req.params.kind) ? pick(records(p)[TO[req.params.kind]], req.params.id) : null; if (!req.file || !row) return drop('Choose a file first.');
  if (!FILE_OK.test(req.file.originalname)) return drop('Please send a PDF, an image, or a Word or Excel file.'); if (req.file.size > 25 * 1024 * 1024) return drop('Files can be up to 25 MB.'); if (row.files.length >= 10) return drop('Ten files are already here. Please send the rest by email.');
  insert('attachments', { kind: req.params.kind, ref_id: row.id, file_id: keepFile(req.file, p.project_id), source: p.party });
  if (req.params.kind === 'closeout_docs') run("UPDATE closeout_docs SET status = 'To check' WHERE id = ?", row.id); if (req.params.kind === 'waivers') run("UPDATE waivers SET status = 'Received', received_on = ? WHERE id = ?", localDay(), row.id);
  if (req.params.kind === 'compliance') insert('tasks', { project_id: p.project_id, kind: 'insurance', title: `${p.party} sent an insurance certificate. Check it and fill in the new dates` });
  announce(p.project_id, `${p.party} sent a file: ${req.file.originalname.slice(0, 120)}`); return 'file';
}));
pub.get('/p/:token/file/:id', wrap((req, res) => {
  const p = portalOf(req); if (!p) return gone(res); const id = Number(req.params.id); const f = allowedFiles(p, records(p)).has(id) ? one('SELECT * FROM files WHERE id = ?', id) : null; const full = f && path.join(FILES_DIR, f.stored_name);
  if (!f || !fs.existsSync(full)) return gone(res); res.attachment(f.name).set('Content-Type', 'application/octet-stream'); res.sendFile(full, { headers: { 'Content-Type': 'application/octet-stream' } });
}));
pub.get('/p/:token/order/:id.pdf', wrap(async (req, res) => { const p = portalOf(req); const o = p && pick(records(p).orders, req.params.id); if (!o) return gone(res); pdfReply(res, o.number, await poPdf(o)); }));
pub.get('/p/:token/pay/:id.pdf', wrap(async (req, res) => { const p = portalOf(req); const a = p && pick(records(p).billing, req.params.id); if (!a) return gone(res); pdfReply(res, `Pay application ${a.number}`, await payPdf(a)); }));

// ---------- Enquiries from customers, into the CRM ----------
const openKey = (req) => getSetting('crm_open', false) && req.params.key === getSetting('crm_key', '');
const asker = (req) => (openKey(req) && /^[\w-]{16,60}$/.test(req.params.chat) ? one('SELECT * FROM crm_contacts WHERE chat = ?', req.params.chat) : null);
const busy = new Set();
pub.get('/ask/:key', (req, res) => { if (!openKey(req)) return gone(res); res.send(page(us(), 'Ask us about your job', `<section><h2>What do you need?</h2><form class="p f" method="post"><label class="full">Tell us about the job<textarea name="body" rows="5" required maxlength="3000"></textarea></label><label>Your name<input name="name" required maxlength="80" autocomplete="name"></label><label>Phone<input name="phone" maxlength="40" autocomplete="tel"></label><label>Email<input name="email" type="email" maxlength="120" autocomplete="email"></label><div class="full"><button class="go">Send</button></div><small class="full">We use this to answer you and to prepare a quote.</small></form></section>`)); });
pub.post('/ask/:key', (req, res) => {
  if (!openKey(req)) return gone(res); const b = req.body; const t = (k, n) => String(b[k] || '').trim().slice(0, n); if (!t('body', 3000) || !t('name', 80) || !(t('phone', 40) || t('email', 120))) return res.status(400).send(page(us(), '', '<section><p class="p">Please go back and fill in the job, your name, and a phone number or email address.</p></section>'));
  if (one("SELECT COUNT(*) n FROM crm_contacts WHERE source = 'Web page' AND created_at >= ?", new Date(Date.now() - 86_400_000).toISOString()).n >= 100) return res.status(429).send(page(us(), '', '<section><p class="p">We got many requests today. Please call us.</p></section>'));
  // An address that is already known is not merged here: anyone could type it. It is kept as a note for a person to check.
  const email = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/.test(t('email', 120)) ? t('email', 120) : ''; const known = email && one('SELECT name FROM crm_contacts WHERE email = ?', email); const chat = token(18);
  const id = insert('crm_contacts', { name: t('name', 80), phone: t('phone', 40), email: known ? '' : email, notes: known ? `Gave the address ${email}, which belongs to ${known.name}. Check if it is the same person.` : '', source: 'Web page', chat, created_at: nowIso() });
  busy.add(id); webMessage(id, t('body', 3000)).catch((x) => console.error('[desk] enquiry', x.message)).finally(() => busy.delete(id)); res.redirect(303, `/ask/${req.params.key}/${chat}`);
});
pub.get('/ask/:key/:chat', (req, res) => {
  const c = asker(req); if (!c) return gone(res); const msgs = all("SELECT * FROM crm_messages WHERE contact_id = ? AND draft = 0 AND channel = 'Web chat' ORDER BY at, id", c.id); const wait = busy.has(c.id) && getSetting('crm_answer', false); if (wait) res.set('Refresh', '4');
  res.send(page(us(), `Your enquiry, ${c.name}`, `<section><h2>Conversation</h2>${msgs.map((m) => `<div class="row"><div class="g"><small>${m.direction === 'in' ? 'You' : e(us())}</small><br>${e(m.body).replace(/\n/g, '<br>')}</div></div>`).join('')}${wait ? '<div class="row"><small role="status">Writing an answer…</small></div>' : msgs.at(-1)?.direction === 'in' ? '<div class="row"><small>Thank you. We will get back to you. You can also keep this page and look again later.</small></div>' : ''}<form class="p f" method="post"><label class="full">Write more<textarea name="body" rows="3" required maxlength="3000"></textarea></label><div class="full"><button class="go">Send</button></div></form></section>`));
});
pub.post('/ask/:key/:chat', (req, res) => {
  const c = asker(req); const body = String(req.body.body || '').trim().slice(0, 3000); if (!c) return gone(res); const n = one("SELECT COUNT(*) n FROM crm_messages WHERE contact_id = ? AND direction = 'in'", c.id).n;
  if (body && n < 40 && !busy.has(c.id)) { busy.add(c.id); webMessage(c.id, body).catch((x) => console.error('[desk] enquiry', x.message)).finally(() => busy.delete(c.id)); } else if (body && n < 40) insert('crm_messages', { contact_id: c.id, direction: 'in', channel: 'Web chat', body, at: nowIso() });
  res.redirect(303, `/ask/${req.params.key}/${req.params.chat}`);
});

// ---------- Signing ----------
const metaOf = (req) => ({ ip: ipOf(req), agent: String(req.headers['user-agent'] || '') });
const FORM_JS = `(()=>{const c=document.querySelector('canvas'),x=c.getContext('2d');let on=false,drawn=false,typed=true;const n=document.getElementById('name');
const size=()=>{const r=c.getBoundingClientRect(),k=window.devicePixelRatio||1;c.width=r.width*k;c.height=r.height*k;x.setTransform(k,0,0,k,0,0);x.lineWidth=2.2;x.lineCap='round';x.strokeStyle='#0b1a3a';x.fillStyle='#0b1a3a'};
const write=()=>{if(!typed)return;const r=c.getBoundingClientRect();x.clearRect(0,0,r.width,r.height);let s=54;do{x.font='italic '+s+'px "Segoe Script","Brush Script MT","Snell Roundhand",cursive';s-=2}while(x.measureText(n.value).width>r.width-30&&s>14);x.textBaseline='middle';x.fillText(n.value,15,r.height/2);drawn=!!n.value.trim()};
size();write();n.addEventListener('input',write);const at=e=>{const r=c.getBoundingClientRect();return[e.clientX-r.left,e.clientY-r.top]};
c.addEventListener('pointerdown',e=>{if(typed){x.clearRect(0,0,9999,9999);typed=false}on=true;drawn=true;c.setPointerCapture(e.pointerId);x.beginPath();x.moveTo(...at(e))});c.addEventListener('pointermove',e=>{if(on){x.lineTo(...at(e));x.stroke()}});for(const t of['pointerup','pointercancel'])c.addEventListener(t,()=>{on=false});
document.getElementById('clear').onclick=()=>{typed=true;write()};const say=(t)=>{const m=document.getElementById('msg');m.textContent=t;m.hidden=false;m.scrollIntoView({block:'center'})};
const send=async(url,body)=>{const b=[...document.querySelectorAll('button')];b.forEach(q=>q.disabled=true);try{const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.error);location.reload()}catch(e){say(e.message||'It did not work. Try again.');b.forEach(q=>q.disabled=false)}};
document.getElementById('f').onsubmit=e=>{e.preventDefault();if(!drawn)return say('Draw or type your signature first.');send(location.pathname,{name:n.value,title:document.getElementById('title').value,agree:document.getElementById('agree').checked,signature:c.toDataURL('image/png')})};
document.getElementById('no').onclick=()=>{const r=prompt('Why are you not signing? This is sent to the other side.');if(r!==null)send(location.pathname+'/refuse',{reason:r})}})()`;
pub.get('/sign/:token', wrap(async (req, res) => {
  const t = req.params.token; const x = Sign.byToken(t); if (!x) return gone(res); const { r, me } = x; const head = (b) => page(r.subject, `${me.name}, ${me.role}`, b);
  const doc = (u, label) => `<section><div class="row"><b class="g">${label}</b><a class="b" href="${u}" target="_blank" rel="noopener">Open the document</a></div><iframe src="${u}" title="${label}"></iframe></section>`;
  if (r.state === 'signed') return res.send(head(`<div class="ok">Signed by everyone on ${e(new Date(r.completed_at).toLocaleDateString('en-US', { dateStyle: 'long' }))}. Keep a copy for your records.</div>${doc(`/sign/${t}/completed`, 'Signed document')}`));
  if (r.state !== 'sent') return res.send(head(`<div class="bad">This document was ${r.state === 'refused' ? 'declined' : 'withdrawn'}, so it can no longer be signed.</div>`));
  if (me.state === 'signed') return res.send(head(`<div class="ok">You have signed. The document is now with ${e(r.signers.filter((s) => s.state !== 'signed').map((s) => s.name).join(', '))}. Open this link again later for the signed copy.</div>${doc(`/sign/${t}/document`, 'Document')}`));
  if (me.state !== 'sent') return res.send(head(`<div class="ok">It is not your turn yet. ${e(r.signers.find((s) => s.state === 'sent')?.name ?? 'The other side')} signs first.</div>`));
  Sign.opened(x, metaOf(req));
  res.send(head(`${doc(`/sign/${t}/document`, 'Read this first')}<section><h2>Sign</h2><form id="f" class="p f"><div id="msg" class="bad full" role="alert" hidden></div><label>Full name<input id="name" required maxlength="80" value="${e(me.name)}" autocomplete="name"></label><label>Title<input id="title" required maxlength="80" autocomplete="organization-title"></label>
    <div class="full"><small>Your signature. It is written from your name, or draw your own in the box.</small><canvas aria-label="Signature"></canvas><button type="button" id="clear" style="margin-top:8px">Use my typed name</button></div>
    <label class="full" style="display:flex;gap:10px;align-items:flex-start;color:var(--ink);font-size:14px"><input id="agree" type="checkbox" required style="width:auto;margin-top:4px"> I have read the document, I may sign for ${e(me.role)}, and I agree to sign electronically.</label><div class="full"><button class="go">Sign the document</button> <button type="button" id="no">I will not sign</button></div></form></section><script nonce="${res.locals.nonce}">${FORM_JS}</script>`));
}));
for (const kind of ['document', 'completed']) pub.get(`/sign/:token/${kind}`, (req, res) => { const x = Sign.byToken(req.params.token); if (!x || (kind === 'completed' && x.r.state !== 'signed')) return gone(res); pdfReply(res, x.r.subject, Sign.documentOf(x.r, kind === 'completed')); });
const answer = (fn) => async (req, res) => { const x = Sign.byToken(req.params.token); if (!x) return res.status(404).json({ error: 'This link does not work any more.' }); try { await fn(x, req.body || {}, req); await syncSigner(x.r.id); res.json({ ok: true }); } catch (err) { if (!err.status) console.error('[desk] signing', err); res.status(400).json({ error: err.status ? err.message : 'It did not work. Try again.' }); } };
pub.post('/sign/:token', answer((x, b, req) => {
  const name = String(b.name || '').trim().slice(0, 80); const title = String(b.title || '').trim().slice(0, 80); if (b.agree !== true) throw Object.assign(new Error('Tick the box to agree first.'), { status: 400 }); if (!name || !title) throw Object.assign(new Error('Fill in your name and title.'), { status: 400 });
  return Sign.sign(x, { name, title, signature: b.signature, date: localDay() }, metaOf(req));
}));
pub.post('/sign/:token/refuse', answer((x, b, req) => Sign.refuse(x, String(b.reason || '').trim().slice(0, 1000), metaOf(req))));

// ---------- Team chat on a phone, one private link per person ----------
const mate = (req) => (/^[\w-]{20,60}$/.test(req.params.token) ? one('SELECT * FROM chat_people WHERE token = ?', req.params.token) : null);
const room = (c, p) => (c.kind === 'dm' ? one('SELECT name FROM chat_people WHERE id = ?', json(c.members, []).find((x) => x !== p.id))?.name ?? 'Direct message' : `# ${c.name}`);
pub.get('/team/:token', (req, res) => { const p = mate(req); if (!p) return gone(res); run('UPDATE chat_people SET last_seen = ? WHERE id = ?', nowIso(), p.id); res.send(page('Team chat', `${us()}, signed in as ${p.name}`, `<section>${channelsFor(p).sort((a, b) => b.unread - a.unread || String(b.last_at || '').localeCompare(String(a.last_at || ''))).map((c) => `<a class="row" style="color:inherit;text-decoration:none" href="/team/${p.token}/${c.id}"><span class="g"><b>${e(room(c, p))}</b><br><small>${e(c.kind === 'dm' ? '' : c.topic)}</small></span>${c.unread ? tag(`${c.unread} new`) : ''}</a>`).join('')}</section>`)); });
const open = (req) => { const p = mate(req); const c = p && one('SELECT * FROM chat_channels WHERE id = ? AND archived = 0', Number(req.params.id)); return p && mayRead(c, p.id) ? { p, c } : null; };
pub.get('/team/:token/:id', (req, res) => {
  const x = open(req); if (!x) return gone(res); const list = messages(x.c.id, 0, 40); const top = one('SELECT MAX(id) n FROM chat_messages WHERE channel_id = ?', x.c.id).n; if (top) run('INSERT INTO chat_reads (person_id, channel_id, last_id) VALUES (?, ?, ?) ON CONFLICT (person_id, channel_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)', x.p.id, x.c.id, top);
  res.send(page(room(x.c, x.p), x.p.name, `<p><a href="/team/${x.p.token}">All conversations</a></p><section>${list.map((m) => `<div class="row"><div class="g"><small>${e(m.author ?? 'Nexus')}, ${e(new Date(m.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}</small><br>${m.deleted ? '<small>Deleted</small>' : e(m.body).replace(/\n/g, '<br>')}${m.files.length ? `<br><small>File: ${e(m.files.map((f) => f.name).join(', '))}</small>` : ''}${m.replies ? `<br><small>${m.replies} answer${m.replies > 1 ? 's' : ''}</small>` : ''}</div></div>`).join('') || '<p class="p m">No messages yet.</p>'}<form class="p f" method="post"><label class="full">Message<textarea name="body" rows="3" required maxlength="5000"></textarea></label><div class="full"><button class="go">Send</button> <a class="b" href="">Load new</a></div></form></section>`));
});
pub.post('/team/:token/:id', (req, res) => { const x = open(req); if (!x) return gone(res); const body = String(req.body.body || '').trim().slice(0, 5000); if (body) post(x.c.id, x.p.id, body); res.redirect(303, `/team/${x.p.token}/${x.c.id}`); });

pub.use((_req, res) => gone(res));
pub.use((err, _req, res, _next) => { const s = err.status || 500; if (s >= 500 && s !== 503) console.error('[desk] public page', err); if (res.headersSent) return res.end(); res.status(s === 503 ? 503 : s >= 500 ? 500 : 400).send(page(s === 503 ? 'Please try again later' : 'That did not work', '', `<section><p class="p">${s === 503 ? 'The project page is not available right now.' : 'Go back and try again. If it keeps happening, please call us.'}</p></section>`)); });

export const startPublic = () => pub.listen(PUBLIC_PORT, '127.0.0.1', () => console.log(`Nexus pages for other companies on http://localhost:${PUBLIC_PORT} (this computer only until a public address is set)`))
  .on('error', (err) => console.error(`[desk] pages for other companies are off: ${err.message}`));
