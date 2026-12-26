// Email accounts: connect (SMTP/IMAP or sandbox), limits, warm-up, health, done-for-you orders.
import { Router } from 'express5';
import { one, all, run, insert, update, json, nowIso } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { encrypt } from '../lib/security.js';
import { verifySmtp, dropTransport, PROVIDER_PRESETS } from '../lib/mailer.js';
import { verifyImap, pollMailbox } from '../engine/imap.js';
import { warmupStats, warmupTarget, healthScore } from '../engine/warmup.js';
import { sentToday } from '../engine/scheduler.js';
import { wrap, bad, owned, bool } from './util.js';

export const mailboxes = Router();
mailboxes.use(requireAuth);

const FIELDS = ['email', 'from_name', 'provider', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass', 'imap_host',
  'imap_port', 'imap_secure', 'imap_user', 'imap_pass', 'daily_limit', 'min_gap_minutes', 'signature', 'status', 'client_id',
  'warmup_enabled', 'warmup_daily_target', 'warmup_start_volume', 'warmup_rampup', 'warmup_reply_rate', 'tags'];

function publicMailbox(m) {
  const { smtp_pass, imap_pass, ...rest } = m;
  return {
    ...rest, tags: json(m.tags, []), has_smtp_password: Boolean(smtp_pass), has_imap_password: Boolean(imap_pass),
    sent_today: sentToday(m.id), health: healthScore(m.id), warmup_target_today: warmupTarget({ ...m, warmup_started_at: m.warmup_started_at || nowIso() }),
    campaigns: one('SELECT COUNT(*) n FROM ul_campaign_mailboxes WHERE mailbox_id = ?', m.id).n,
  };
}

function normalize(body) {
  const f = {};
  for (const k of FIELDS) if (k in body) f[k] = body[k];
  // Gmail/Outlook/Zoho: fill server settings the user left blank.
  for (const [k, v] of Object.entries(PROVIDER_PRESETS[f.provider] || {})) if (f[k] == null || f[k] === '') f[k] = v;
  for (const k of ['smtp_secure', 'imap_secure', 'warmup_enabled']) if (k in f) f[k] = bool(f[k]);
  for (const k of ['smtp_port', 'imap_port', 'daily_limit', 'min_gap_minutes', 'warmup_daily_target', 'warmup_start_volume', 'warmup_rampup', 'warmup_reply_rate'])
    if (k in f && f[k] !== '' && f[k] != null) f[k] = Number(f[k]);
  if ('tags' in f) f.tags = JSON.stringify(f.tags || []);
  for (const k of ['smtp_pass', 'imap_pass']) {
    if (k in f) { if (f[k]) f[k] = encrypt(f[k]); else delete f[k]; }
  }
  if (f.client_id === '') f.client_id = null;
  return f;
}

mailboxes.get('/mailboxes', (req, res) => {
  res.json(all('SELECT * FROM ul_mailboxes WHERE workspace_id = ? ORDER BY id DESC', req.ws).map(publicMailbox));
});

mailboxes.get('/mailboxes/presets', (req, res) => res.json(PROVIDER_PRESETS));

mailboxes.post('/mailboxes', wrap(async (req, res) => {
  const f = normalize(req.body);
  if (!/^\S+@\S+\.\S+$/.test(f.email || '')) throw bad('Enter a valid email address');
  if (one('SELECT id FROM ul_mailboxes WHERE workspace_id = ? AND email = ?', req.ws, f.email)) throw bad('This mailbox is already connected');
  if (f.provider !== 'sandbox' && !f.smtp_host) throw bad('SMTP host is required');
  if (f.provider !== 'sandbox' && !req.body.skip_verify) {
    const test = await verifySmtp({ id: 'test', ...f });
    dropTransport('test');
    if (!test.ok) throw bad(`SMTP connection failed: ${test.error}`);
    if (f.imap_host) {
      const t2 = await verifyImap(f);
      if (!t2.ok) throw bad(`IMAP connection failed: ${t2.error}`);
    }
  }
  const id = insert('ul_mailboxes', { workspace_id: req.ws, ...f, warmup_started_at: f.warmup_enabled === 0 ? null : nowIso() });
  res.json(publicMailbox(one('SELECT * FROM ul_mailboxes WHERE id = ?', id)));
}));

// Bulk connect from CSV rows (same columns as the single form).
mailboxes.post('/mailboxes/bulk', wrap(async (req, res) => {
  const results = [];
  for (const row of req.body.rows || []) {
    try {
      const f = normalize(row);
      if (!f.email) throw new Error('missing email');
      if (one('SELECT id FROM ul_mailboxes WHERE workspace_id = ? AND email = ?', req.ws, f.email)) throw new Error('already connected');
      insert('ul_mailboxes', { workspace_id: req.ws, provider: 'smtp', ...f, warmup_started_at: nowIso() });
      results.push({ email: f.email, ok: true });
    } catch (e) { results.push({ email: row.email, ok: false, error: e.message }); }
  }
  res.json({ results });
}));

mailboxes.get('/mailboxes/:id', wrap(async (req, res) => {
  const m = owned(one('SELECT * FROM ul_mailboxes WHERE id = ?', req.params.id), req, 'Mailbox');
  res.json({ ...publicMailbox(m), warmup: warmupStats(m.id) });
}));

mailboxes.patch('/mailboxes/:id', wrap(async (req, res) => {
  const m = owned(one('SELECT * FROM ul_mailboxes WHERE id = ?', req.params.id), req, 'Mailbox');
  const f = normalize(req.body);
  if (f.warmup_enabled && !m.warmup_started_at) f.warmup_started_at = nowIso();
  if (f.status === 'active') f.last_error = null;
  update('ul_mailboxes', m.id, f, [...FIELDS, 'warmup_started_at', 'last_error']);
  dropTransport(m.id);
  res.json(publicMailbox(one('SELECT * FROM ul_mailboxes WHERE id = ?', m.id)));
}));

mailboxes.post('/mailboxes/bulk-update', wrap(async (req, res) => {
  const f = normalize(req.body.fields || {});
  for (const id of req.body.ids || []) {
    if (one('SELECT id FROM ul_mailboxes WHERE id = ? AND workspace_id = ?', id, req.ws)) update('ul_mailboxes', id, f, FIELDS);
  }
  res.json({ ok: true });
}));

mailboxes.post('/mailboxes/:id/test', wrap(async (req, res) => {
  const m = owned(one('SELECT * FROM ul_mailboxes WHERE id = ?', req.params.id), req, 'Mailbox');
  const smtp = await verifySmtp(m);
  const imap = m.imap_host || m.provider === 'sandbox' ? await verifyImap(m) : { ok: false, error: 'IMAP not configured' };
  run('UPDATE ul_mailboxes SET last_error = ?, status = CASE WHEN ? THEN status ELSE ? END WHERE id = ?',
    smtp.ok ? null : smtp.error, smtp.ok ? 1 : 0, 'error', m.id);
  res.json({ smtp, imap });
}));

mailboxes.post('/mailboxes/:id/sync', wrap(async (req, res) => {
  const m = owned(one('SELECT * FROM ul_mailboxes WHERE id = ?', req.params.id), req, 'Mailbox');
  if (m.provider !== 'sandbox' && m.imap_host) await pollMailbox(m);
  res.json({ ok: true });
}));

mailboxes.delete('/mailboxes/:id', wrap(async (req, res) => {
  owned(one('SELECT * FROM ul_mailboxes WHERE id = ?', req.params.id), req, 'Mailbox');
  run('DELETE FROM ul_mailboxes WHERE id = ?', req.params.id);
  dropTransport(Number(req.params.id));
  res.json({ ok: true });
}));

// Done-for-you mailboxes: order queue fulfilled by an operator or a provider integration.
mailboxes.get('/mailbox-orders', (req, res) => res.json(all('SELECT * FROM ul_mailbox_orders WHERE workspace_id = ? ORDER BY id DESC', req.ws)
  .map(o => ({ ...o, names: json(o.names, []) }))));

mailboxes.post('/mailbox-orders', wrap(async (req, res) => {
  const { provider, domain, mailbox_count, names } = req.body;
  if (!['google', 'microsoft'].includes(provider)) throw bad('Choose Google or Microsoft');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(domain || '')) throw bad('Enter a valid domain, e.g. getacme.com');
  const count = Math.min(100, Math.max(1, Number(mailbox_count) || 1));
  const id = insert('ul_mailbox_orders', { workspace_id: req.ws, provider, domain: domain.toLowerCase(), mailbox_count: count, names: JSON.stringify(names || []) });
  res.json(one('SELECT * FROM ul_mailbox_orders WHERE id = ?', id));
}));

mailboxes.delete('/mailbox-orders/:id', (req, res) => {
  run("DELETE FROM ul_mailbox_orders WHERE id = ? AND workspace_id = ? AND status = 'pending'", req.params.id, req.ws);
  res.json({ ok: true });
});
