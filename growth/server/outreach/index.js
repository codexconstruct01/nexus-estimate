// Outreach (UpscaleLeads) mounted inside Loam: the public tracking and unsubscribe pages, and the app and REST API.
// app.ts mounts both ahead of Loam's body parsers and session check, because this API takes its own 25 MB limit and
// the recipient-facing pages are hit by mail clients and signed-in browsers alike, with no CSRF header.
import express, { Router } from 'express5';
import { one } from './db.js';
import { portal, core } from './routes/core.js';
import { mailboxes } from './routes/mailboxes.js';
import { leads } from './routes/leads.js';
import { campaigns } from './routes/campaigns.js';
import { inbox } from './routes/inbox.js';
import { tools } from './routes/tools.js';
import { authenticateCaller } from './lib/auth.js';
import { recordOpen, recordClick } from './engine/tracking.js';
import { unsubscribeLead } from './engine/inbound.js';
import { verifySignedId } from './lib/security.js';
import { escapeHtml } from './lib/template.js';
import { outreachDown } from './move.js';

function errorHandler(err, req, res, next) {
  if (!err.status) console.error(err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong' });
}

// ---- Public tracking endpoints (hit by recipients' mail clients), mounted at /outreach ----
export const outreachPublic = Router();

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
outreachPublic.get('/t/o/:id.gif', (req, res) => {
  try { recordOpen(req.params.id); } catch {}
  res.set({ 'content-type': 'image/gif', 'cache-control': 'no-store, max-age=0' }).send(PIXEL);
});
outreachPublic.get('/t/c/:id', (req, res) => {
  const url = String(req.query.u || '');
  if (!/^https?:\/\//i.test(url)) return res.status(400).send('Bad link');
  try { recordClick(req.params.id, url); } catch {}
  res.redirect(302, url);
});

const unsubPage = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><body style="font-family:system-ui;max-width:480px;margin:80px auto;padding:0 16px;color:#1e293b">
<h2>${title}</h2>${body}</body>`;

// While Outreach is down the tables are empty: don't call a good link expired, or tell someone they were unsubscribed.
outreachPublic.use('/u', (req, res, next) => (outreachDown()
  ? res.status(503).send(unsubPage('Temporarily unavailable', '<p>We could not process this right now. Please try the link again later.</p>'))
  : next()));

function unsubscribeTarget(token) {
  const tid = verifySignedId(token);
  return tid && one('SELECT * FROM ul_messages WHERE tracking_id = ?', tid);
}
outreachPublic.get('/u/:token', (req, res) => {
  const m = unsubscribeTarget(req.params.token);
  if (!m) return res.status(404).send(unsubPage('Link expired', '<p>This unsubscribe link is not valid.</p>'));
  res.send(unsubPage('Unsubscribe', `<p>Stop receiving emails at <b>${escapeHtml(m.to_addr)}</b>?</p>
    <form method="post"><button style="padding:10px 18px;border-radius:8px;border:0;background:#4f46e5;color:#fff;font-size:15px">Unsubscribe</button></form>`));
});
// POST handles both the button above and RFC 8058 one-click unsubscribe.
outreachPublic.post('/u/:token', express.urlencoded({ extended: false }), (req, res) => {
  const m = unsubscribeTarget(req.params.token);
  if (m?.lead_id) unsubscribeLead(m.workspace_id, m.lead_id, 'link');
  res.send(unsubPage('You are unsubscribed', '<p>You will not receive further emails from this sender.</p>'));
});
outreachPublic.use(errorHandler);

// ---- App API and public REST API share one router, mounted at /api/outreach/v1 and /api/outreach ----
export const outreachApi = Router();
outreachApi.use((req, res, next) => (outreachDown()
  ? res.status(503).json({ error: 'Outreach is unavailable: moving its data into this server failed. The server log has the reason.' })
  : next()));
outreachApi.use(express.json({ limit: '25mb' }), (req, _res, next) => {
  // Express 5 leaves req.body undefined when there was no body; the routers read fields off it directly.
  req.body ??= {};
  next();
});
// The client portal is the one public path: it serves campaign stats by token and never acts as the owner.
outreachApi.use(portal);
// UL's own sign-in is gone: nothing here mints a session, and these paths stay 404s rather than reading as "sign in".
outreachApi.use((req, _res, next) => next(/^\/(auth|sios)(\/|$)/i.test(req.path) ? Object.assign(new Error('Unknown endpoint'), { status: 404 }) : undefined));
outreachApi.use(authenticateCaller);
outreachApi.use(core, mailboxes, leads, campaigns, inbox, tools);
outreachApi.use((req, res) => res.status(404).json({ error: 'Unknown endpoint' }));
outreachApi.use(errorHandler);
