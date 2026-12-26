// Unauthenticated endpoints: inbound webhooks, inbound email, unsubscribe, open/click tracking, web-intent
// collection, OAuth connect callbacks and the Stripe webhook. Each validates its own token or signature.
import { Router } from 'express5';
import express from 'express5';
import { h, badRequest, notFound, HttpError } from '../lib/http.ts';
import { one, run, now, parseJson, insert, newId } from '../db/index.ts';
import { verifyToken, safeEqual, hmac, encryptJson } from '../lib/crypto.ts';
import { checkRate } from '../lib/ratelimit.ts';
import { config } from '../config.ts';
import { insertRows } from '../services/tables.ts';
import { startWorkflowRun } from '../services/workflows.ts';
import { processInbound, unsubscribe, recordOpen, recordClick, saveSender } from '../services/sequencer.ts';
import { recordVisit } from '../services/signals.ts';
import { verifyStripeSignature, handleStripeEvent } from '../services/billing.ts';
import { OAUTH_MAILBOX } from '../providers/mailbox.ts';
import { audit } from '../lib/audit.ts';

export const publicRouter = Router();

function limited(key: string, n: number) {
  if (!checkRate(key, n, 60_000).ok) throw new HttpError(429, 'rate_limited', 'Too many requests');
}

// Inbound webhooks: table sources add rows; workflow triggers start runs. Optional shared secret via
// `x-loam-secret`, or an HMAC of the raw body in `x-loam-signature`.
publicRouter.post('/hooks/:token', h((req, res) => {
  const ep = one<any>('SELECT * FROM webhook_endpoints WHERE token = ?', String(req.params.token));
  if (!ep || !ep.enabled || ep.target_type === 'inbound_email') throw notFound('Webhook');
  limited(`hook:${ep.id}`, 600);
  if (ep.secret) {
    const shared = req.headers['x-loam-secret'];
    const sig = String(req.headers['x-loam-signature'] ?? '');
    const okShared = typeof shared === 'string' && safeEqual(shared, ep.secret);
    const okSig = sig && req.rawBody && safeEqual(sig.replace(/^sha256=/, ''), hmac(ep.secret, req.rawBody.toString('utf8')));
    if (!okShared && !okSig) throw new HttpError(401, 'bad_signature', 'Webhook secret or signature missing or invalid');
  }
  if (ep.request_count >= 50_000 && ep.target_type === 'table') throw new HttpError(429, 'webhook_limit', 'This webhook has reached its 50,000 submission limit; create a new one');
  run('UPDATE webhook_endpoints SET request_count = request_count + 1, last_received_at = ? WHERE id = ?', now(), ep.id);
  const body = req.body;
  const records: Record<string, any>[] = Array.isArray(body) ? body : body && typeof body === 'object' ? [body] : [];
  if (!records.length) throw badRequest('Send a JSON object or array of objects');
  res.status(202);
  if (ep.target_type === 'table') {
    const flat = records.slice(0, 1000).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v])));
    const r = insertRows(ep.workspace_id, ep.target_id, flat, { source: 'webhook', sourceRef: ep.id, byName: true, createMissingColumns: true });
    return { accepted: r.inserted, skipped_duplicates: r.skippedDuplicates, row_limit_reached: r.skippedLimit > 0 };
  }
  if (ep.target_type === 'workflow') {
    const runs = records.slice(0, 100).map((r) => startWorkflowRun(ep.workspace_id, ep.target_id, { type: 'webhook', data: { ...r, _headers: { 'user-agent': req.headers['user-agent'] ?? null } } }).id);
    return { accepted: runs.length, run_ids: runs };
  }
  throw notFound('Webhook');
}));

publicRouter.post('/hooks/inbound-email/:token', express.raw({ type: () => true, limit: '25mb' }), h(async (req, res) => {
  const ep = one<any>("SELECT * FROM webhook_endpoints WHERE token = ? AND target_type = 'inbound_email' AND enabled = 1", String(req.params.token));
  if (!ep) throw notFound('Webhook');
  limited(`inbound:${ep.id}`, 600);
  run('UPDATE webhook_endpoints SET request_count = request_count + 1, last_received_at = ? WHERE id = ?', now(), ep.id);
  let raw: Buffer | string = req.body;
  const ct = String(req.headers['content-type'] ?? '');
  if (ct.includes('json')) {
    const j = JSON.parse(Buffer.from(req.body).toString('utf8'));
    raw = j.raw ?? j['body-mime'] ?? j.email ?? '';
  }
  if (!raw || !raw.length) throw badRequest('Post the raw MIME message (or JSON {raw})');
  res.status(202);
  return processInbound(ep.workspace_id, raw, 'webhook');
}));

// ------------------------------------------------------------------------------------- unsubscribe

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;background:#f6f5f2;color:#1d1b18;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}main{background:#fff;border:1px solid #e4e0d8;border-radius:12px;padding:32px;max-width:440px;width:100%}button{font:inherit;background:#8a4b2a;color:#fff;border:0;border-radius:8px;padding:10px 18px;cursor:pointer}@media (prefers-color-scheme:dark){body{background:#151412;color:#eee}main{background:#1f1d1a;border-color:#333}}</style></head><body><main>${body}</main></body></html>`;

publicRouter.get('/u/:token', (req, res) => {
  const t = verifyToken<{ w: string; e: string }>(String(req.params.token));
  if (!t) return res.status(400).send(page('Invalid link', '<h1>Link not valid</h1><p>This unsubscribe link is invalid or has expired.</p>'));
  const email = t.e.replace(/[<>&"]/g, '');
  res.send(page('Unsubscribe', `<h1>Unsubscribe</h1><p>Stop emails to <b>${email}</b>?</p><form method="post"><button type="submit">Unsubscribe</button></form>`));
});

// Handles both the confirmation form and RFC 8058 one-click (List-Unsubscribe-Post) requests.
publicRouter.post('/u/:token', (req, res) => {
  const t = verifyToken<{ w: string; e: string; n: string | null }>(String(req.params.token));
  if (!t) return res.status(400).send(page('Invalid link', '<h1>Link not valid</h1>'));
  unsubscribe(t.w, t.e, t.n ?? null, req.body?.['List-Unsubscribe'] === 'One-Click' ? 'one_click' : 'link');
  res.send(page('Unsubscribed', `<h1>You're unsubscribed</h1><p>${t.e.replace(/[<>&"]/g, '')} won't receive further emails from this sender.</p>`));
});

// ------------------------------------------------------------------------------------- tracking

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
publicRouter.get('/t/o/:token.gif', (req, res) => {
  const t = verifyToken<{ m: string }>(String(req.params.token));
  if (t) recordOpen(t.m);
  res.set({ 'content-type': 'image/gif', 'cache-control': 'no-store' }).end(GIF);
});

publicRouter.get('/t/c/:token', (req, res) => {
  const t = verifyToken<{ m: string; u: string }>(String(req.params.token));
  if (!t || !/^https?:\/\//.test(t.u)) return res.status(400).send('Invalid link');
  recordClick(t.m, t.u);
  res.redirect(302, t.u);
});

// Web intent: a small script for the workspace's own site that reports page views.
publicRouter.get('/t/:siteKey.js', (req, res) => {
  const key = String(req.params.siteKey).replace(/[^a-z0-9_]/gi, '');
  res.set({ 'content-type': 'application/javascript', 'cache-control': 'public, max-age=3600' });
  res.send(`(function(){try{var d={u:location.href,r:document.referrer||''};navigator.sendBeacon?navigator.sendBeacon('${config.publicUrl}/t/${key}/collect',JSON.stringify(d)):fetch('${config.publicUrl}/t/${key}/collect',{method:'POST',body:JSON.stringify(d),keepalive:true,mode:'no-cors'});}catch(e){}})();`);
});

publicRouter.post('/t/:siteKey/collect', express.text({ type: () => true, limit: '8kb' }), h(async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim().replace(/^::ffff:/, '');
  limited(`collect:${ip}`, 120);
  let d: any = {};
  try {
    d = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  } catch {
    /* ignore malformed beacons */
  }
  await recordVisit(String(req.params.siteKey), { ip, url: String(d.u ?? ''), referrer: d.r, userAgent: String(req.headers['user-agent'] ?? '') });
  res.status(204).end();
}));

// ------------------------------------------------------------------------------------- OAuth connect callbacks

publicRouter.get('/oauth/mailbox/:provider/callback', h(async (req, res) => {
  const name = String(req.params.provider);
  const o = OAUTH_MAILBOX[name];
  const state = verifyToken<{ ws: string; u: string; p: string }>(String(req.query.state ?? ''));
  if (!o || !state || state.p !== name) throw badRequest('Invalid OAuth state');
  if (!one("SELECT 1 FROM memberships WHERE workspace_id = ? AND user_id = ? AND role IN ('owner','admin','editor')", state.ws, state.u)) throw badRequest('Not allowed');
  const c = o.client();
  const tokRes = await fetch(o.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code ?? ''), client_id: c.id, client_secret: c.secret, redirect_uri: `${config.publicUrl}/oauth/mailbox/${name}/callback` }) });
  const tok: any = await tokRes.json();
  if (!tok.access_token) throw badRequest(`OAuth failed: ${tok.error_description ?? tok.error ?? 'no token'}`);
  let email = '';
  if (tok.id_token) {
    try {
      email = JSON.parse(Buffer.from(String(tok.id_token).split('.')[1], 'base64url').toString()).email ?? '';
    } catch {
      /* fall through */
    }
  }
  if (!email) throw badRequest('Could not determine the mailbox address');
  const credId = newId('crd');
  insert('credentials', { id: credId, workspace_id: state.ws, provider: name, label: email, auth_type: 'oauth2', secret_enc: encryptJson({ access_token: tok.access_token, refresh_token: tok.refresh_token ?? '', expires_at: new Date(Date.now() + Number(tok.expires_in ?? 3600) * 1000).toISOString() }), meta: { email }, status: 'valid', last_verified_at: now(), created_by: state.u, created_at: now(), updated_at: now() });
  try {
    saveSender(state.ws, { email, display_name: '', provider: name, credential_id: credId });
  } catch {
    /* sender may already exist; the connection is still saved */
  }
  audit(state.ws, { type: 'user', id: state.u }, 'connection.created', { type: 'credential', id: credId }, { provider: name, via: 'oauth' });
  res.redirect('/sequencer/senders?connected=1');
}));

publicRouter.get('/oauth/connect/salesforce/callback', h(async (req, res) => {
  const state = verifyToken<{ ws: string; u: string }>(String(req.query.state ?? ''));
  if (!state) throw badRequest('Invalid OAuth state');
  if (!one("SELECT 1 FROM memberships WHERE workspace_id = ? AND user_id = ? AND role IN ('owner','admin','editor')", state.ws, state.u)) throw badRequest('Not allowed');
  const sf = config.oauth.salesforce;
  const tokRes = await fetch(`${sf.loginUrl}/services/oauth2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code ?? ''), client_id: sf.clientId, client_secret: sf.clientSecret, redirect_uri: `${config.publicUrl}/oauth/connect/salesforce/callback` }) });
  const tok: any = await tokRes.json();
  if (!tok.access_token) throw badRequest(`Salesforce OAuth failed: ${tok.error_description ?? tok.error}`);
  const credId = newId('crd');
  insert('credentials', { id: credId, workspace_id: state.ws, provider: 'salesforce', label: new URL(tok.instance_url).host, auth_type: 'oauth2', secret_enc: encryptJson({ access_token: tok.access_token, refresh_token: tok.refresh_token ?? '', instance_url: tok.instance_url }), meta: { instance_url: tok.instance_url }, status: 'unverified', created_by: state.u, created_at: now(), updated_at: now() });
  audit(state.ws, { type: 'user', id: state.u }, 'connection.created', { type: 'credential', id: credId }, { provider: 'salesforce', via: 'oauth' });
  res.redirect('/integrations?connected=salesforce');
}));

// ------------------------------------------------------------------------------------- Stripe

publicRouter.post('/billing/stripe/webhook', h((req) => {
  verifyStripeSignature(req.rawBody ?? Buffer.from(''), req.headers['stripe-signature'] as string);
  return handleStripeEvent(req.body);
}));

export { parseJson };
