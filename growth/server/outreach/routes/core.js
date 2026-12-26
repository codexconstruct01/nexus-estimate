// Client portal, workspace settings, white-label clients, API keys, webhooks, blocklist.
import { Router } from 'express5';
import { one, all, run, insert, update, json } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { hashPassword, randomToken, sha256 } from '../lib/security.js';
import { WEBHOOK_EVENTS, dispatch } from '../lib/events.js';
import { pushDnc } from '../lib/loam.js';
import { hooks } from '../../nexus.js';
import { config } from '../config.js';
import { dialerProvider } from '../adapters/dialer.js';
import { wrap, bad, owned } from './util.js';

export const portal = Router();

// Read-only client portal (white-label): campaign stats for one client.
portal.get('/portal/:token', wrap(async (req, res) => {
  const c = one('SELECT * FROM ul_clients WHERE portal_token = ?', req.params.token);
  if (!c) return res.status(404).json({ error: 'Portal not found' });
  const ws = one('SELECT * FROM ul_workspaces WHERE id = ?', c.workspace_id);
  const campaigns = all('SELECT id, name, status, created_at FROM ul_campaigns WHERE client_id = ? ORDER BY id DESC', c.id).map(k => ({
    ...k,
    ...Object.fromEntries(['sent', 'open', 'click', 'reply', 'bounce'].map(t =>
      [t, one('SELECT COUNT(*) n FROM ul_events WHERE campaign_id = ? AND type = ?', k.id, t).n])),
  }));
  res.json({
    client: { name: c.name },
    brand: { name: c.brand_name || ws.brand_name || ws.name, color: c.brand_color || ws.brand_color, logo: c.brand_logo_url || ws.brand_logo_url },
    campaigns,
  });
}));

export const core = Router();
core.use(requireAuth);

core.get('/me', (req, res) => {
  const ws = one('SELECT * FROM ul_workspaces WHERE id = ?', req.ws);
  const credits = one('SELECT * FROM ul_credits WHERE workspace_id = ?', req.ws) || {};
  res.json({
    user: req.user, workspace: ws, credits,
    workspaces: all('SELECT w.id, w.name FROM ul_workspaces w JOIN ul_memberships m ON m.workspace_id = w.id WHERE m.user_id = ?', req.user.id),
    features: { ai: config.aiEnabled, ai_model: config.aiModel, dialer: dialerProvider(), public_url: config.publicUrl },
  });
});

core.patch('/workspace', wrap(async (req, res) => {
  update('ul_workspaces', req.ws, req.body, ['name', 'brand_name', 'brand_color', 'brand_logo_url', 'custom_domain']);
  res.json(one('SELECT * FROM ul_workspaces WHERE id = ?', req.ws));
}));

// Team members
core.get('/members', (req, res) => res.json(all(`SELECT u.id, u.email, u.name, m.role FROM ul_users u
  JOIN ul_memberships m ON m.user_id = u.id WHERE m.workspace_id = ?`, req.ws)));

core.post('/members', wrap(async (req, res) => {
  const { email, name, role = 'member', password } = req.body;
  let u = one('SELECT * FROM ul_users WHERE email = ?', email);
  let tempPassword;
  if (!u) {
    tempPassword = password || randomToken(9);
    u ={ id: insert('ul_users', { email, name, password_hash: hashPassword(tempPassword) }) };
  }
  run('INSERT OR IGNORE INTO ul_memberships (user_id, workspace_id, role) VALUES (?, ?, ?)', u.id, req.ws, role);
  res.json({ ok: true, temp_password: tempPassword });
}));

core.delete('/members/:id', (req, res) => {
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: 'You cannot remove yourself' });
  run('DELETE FROM ul_memberships WHERE user_id = ? AND workspace_id = ?', req.params.id, req.ws);
  res.json({ ok: true });
});

// White-label clients (agency mode)
core.get('/clients', (req, res) => res.json(all(`SELECT c.*,
  (SELECT COUNT(*) FROM ul_campaigns k WHERE k.client_id = c.id) campaigns,
  (SELECT COUNT(*) FROM ul_mailboxes m WHERE m.client_id = c.id) mailboxes
  FROM ul_clients c WHERE workspace_id = ? ORDER BY name`, req.ws)));

core.post('/clients', wrap(async (req, res) => {
  if (!req.body.name) throw bad('Client name is required');
  const id = insert('ul_clients', { workspace_id: req.ws, name: req.body.name, email: req.body.email || null,
    brand_name: req.body.brand_name || null, brand_color: req.body.brand_color || null, portal_token: randomToken(16) });
  res.json(one('SELECT * FROM ul_clients WHERE id = ?', id));
}));

core.patch('/clients/:id', wrap(async (req, res) => {
  owned(one('SELECT * FROM ul_clients WHERE id = ?', req.params.id), req, 'Client');
  update('ul_clients', req.params.id, req.body, ['name', 'email', 'brand_name', 'brand_color', 'brand_logo_url']);
  res.json(one('SELECT * FROM ul_clients WHERE id = ?', req.params.id));
}));

core.delete('/clients/:id', wrap(async (req, res) => {
  owned(one('SELECT * FROM ul_clients WHERE id = ?', req.params.id), req, 'Client');
  run('DELETE FROM ul_clients WHERE id = ?', req.params.id);
  res.json({ ok: true });
}));

// API keys
core.get('/api-keys', (req, res) => res.json(all('SELECT id, name, prefix, created_at, last_used_at FROM ul_api_keys WHERE workspace_id = ? ORDER BY id DESC', req.ws)));
core.post('/api-keys', (req, res) => {
  const key = `ul_${randomToken(24)}`;
  insert('ul_api_keys', { workspace_id: req.ws, user_id: req.user.id, name: req.body.name || 'API key', key_hash: sha256(key), prefix: key.slice(0, 10) });
  res.json({ key });
});
core.delete('/api-keys/:id', (req, res) => { run('DELETE FROM ul_api_keys WHERE id = ? AND workspace_id = ?', req.params.id, req.ws); res.json({ ok: true }); });

// Webhooks
core.get('/webhooks', (req, res) => res.json({
  events: WEBHOOK_EVENTS,
  webhooks: all('SELECT * FROM ul_webhooks WHERE workspace_id = ? ORDER BY id DESC', req.ws).map(w => ({
    ...w, events: json(w.events, ['*']),
    recent: all('SELECT event, status_code, error, created_at FROM ul_webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 5', w.id),
  })),
}));
core.post('/webhooks', wrap(async (req, res) => {
  if (!/^https?:\/\//.test(req.body.url || '')) throw bad('Webhook URL must start with http(s)://');
  const id = insert('ul_webhooks', { workspace_id: req.ws, url: req.body.url, events: JSON.stringify(req.body.events?.length ? req.body.events : ['*']), secret: randomToken(18) });
  res.json(one('SELECT * FROM ul_webhooks WHERE id = ?', id));
}));
core.post('/webhooks/:id/test', wrap(async (req, res) => {
  owned(one('SELECT * FROM ul_webhooks WHERE id = ?', req.params.id), req, 'Webhook');
  await dispatch(req.ws, 'test', { hello: 'from Upscale Leads' });
  res.json(one('SELECT * FROM ul_webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 1', req.params.id));
}));
core.patch('/webhooks/:id', wrap(async (req, res) => {
  owned(one('SELECT * FROM ul_webhooks WHERE id = ?', req.params.id), req, 'Webhook');
  const f = { ...req.body };
  if (f.events) f.events = JSON.stringify(f.events);
  update('ul_webhooks', req.params.id, f, ['url', 'events', 'active']);
  res.json({ ok: true });
}));
core.delete('/webhooks/:id', (req, res) => { run('DELETE FROM ul_webhooks WHERE id = ? AND workspace_id = ?', req.params.id, req.ws); res.json({ ok: true }); });

// Global blocklist (emails or domains)
core.get('/blocklist', (req, res) => res.json(all('SELECT * FROM ul_blocklist WHERE workspace_id = ? ORDER BY id DESC', req.ws)));
core.post('/blocklist', (req, res) => {
  const values = [].concat(req.body.values || req.body.value || []).map(v => String(v).trim().toLowerCase()).filter(Boolean);
  for (const v of values) run('INSERT OR IGNORE INTO ul_blocklist (workspace_id, value) VALUES (?, ?)', req.ws, v);
  for (const v of values) pushDnc(v.includes('@') ? v : `@${v}`, 'Set by you');
  hooks.listChanged();
  res.json({ added: values.length });
});
core.delete('/blocklist/:id', (req, res) => { const b = one('SELECT value FROM ul_blocklist WHERE id = ? AND workspace_id = ?', req.params.id, req.ws); if (b) hooks.allow(b.value); run('DELETE FROM ul_blocklist WHERE id = ? AND workspace_id = ?', req.params.id, req.ws); res.json({ ok: true }); });
