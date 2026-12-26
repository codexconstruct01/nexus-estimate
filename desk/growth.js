// Growth inside Nexus: tables that fill themselves in, finding companies, and email campaigns (growth/server, the user's own
// Loam and UpscaleLeads code). It runs in this same service, with its data in data/growth. This file starts it, gives it one
// workspace, and keeps what both sides share in one place: mailboxes, the do-not-contact list and the sending limits.
import path from 'node:path';
import { all, one, run, bad, DATA_DIR, getSetting } from './db.js';
import { decrypt, encrypt } from './lib/security.js';
import { dropTransport } from './lib/mailer.js';
import { base, publicUrl } from './lib/links.js';
import { link } from './lib/growthlink.js';
import { sentHere } from './engine/scheduler.js';
import { blockEmail } from './engine/inbound.js';

const OWNER = 'owner@nexus.local';
// A key of the user's own. One that a running Claude session left in the environment is not theirs to spend here.
const OWN_KEY = process.env.CLAUDECODE ? '' : process.env.ANTHROPIC_API_KEY || '';
let parts;
export async function startGrowth() {
  const dir = path.join(DATA_DIR, 'growth');
  for (const k of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete process.env[k];
  // Growth reads its settings from the environment when it loads.
  Object.assign(process.env, { LOAM_SKIP_ENV_FILE: '1', LOAM_DATA_DIR: dir, LOAM_DB_PATH: path.join(dir, 'growth.db'), UL_DATA_DIR: dir, LOAM_PUBLIC_URL: base(), LOAM_DEV_SMTP: '0', LOAM_SIGNUP_MODE: 'invite_only', LOAM_CONTACT_EMAIL: 'contact@example.org', SIOS_LOCAL_OPEN: '1', SIOS_OWNER_EMAIL: OWNER });
  useKey();
  const G = (f) => import(`../growth/server/${f}`);
  const db = await G('db/index.ts'); db.openDb(); (await G('db/migrate.ts')).migrate();
  const ws = await G('services/workspaces.ts'); let u = db.one('SELECT * FROM users WHERE email = ?', OWNER); if (!u) u = ws.createUser(OWNER, getSetting('company', {}).sender || 'Owner', null, true);
  db.run('UPDATE users SET is_platform_admin = 1 WHERE id = ?', u.id); let w = ws.workspacesFor(u.id)[0]; if (!w) { ws.createWorkspace(getSetting('company', {}).name || 'Our company', u.id, 'enterprise'); w = ws.workspacesFor(u.id)[0]; }
  // There is nobody to bill: the credit counters of a hosted Growth never run out here.
  db.run('UPDATE workspaces SET data_credits = 1000000000, action_credits = 1000000000 WHERE id = ?', w.id);
  const { hooks } = await G('nexus.js'); const seq = await G('services/sequencer.ts');
  Object.assign(hooks, { alsoSent: (id) => sentHere(id), lastSent: (id) => one('SELECT last_sent_at t FROM mailboxes WHERE id = ?', id)?.t ?? null, isPublic: () => !!publicUrl(), sender: () => { const c = getSetting('company', {}); return [c.name, c.address].filter(Boolean).join(', '); } });
  const [{ createApp }, outreach, oc, security, auth, tables, nexus, leads, runtime] = await Promise.all(['app.ts', 'outreach/index.js', 'outreach/config.js', 'outreach/lib/security.js', 'outreach/lib/auth.js', 'services/tables.ts', 'nexus.js', 'outreach/lib/leads.js', 'runtime.ts'].map(G));
  if (!auth.siosOwner()) auth.createAccount({ email: OWNER, password: security.randomToken(), name: u.name, company: getSetting('company', {}).name || 'Our company' });
  // An email that was on its way when Nexus stopped may have left. That contact is stopped, so nobody gets it twice.
  db.run("UPDATE ul_campaign_leads SET status = 'stopped' WHERE status = 'sending'");
  parts = { db, w: w.id, user: u.id, ul: auth.siosOwner().workspaceId, oc, app: createApp(), pub: outreach.outreachPublic, security, tables, nexus, leads, runtime };
  Object.assign(link, {
    ready: true, parts, mirror,
    blocked: (email) => { const r = seq.isSuppressed(parts.w, email); return r ? String(r) : one('SELECT 1 x FROM blocklist WHERE email = ?', email) ? 'asked not to be contacted' : null; },
    block: (email, reason) => { const e = email.trim().toLowerCase(); seq.addSuppressions(parts.w, [e], reason || 'Nexus', 'manual'); db.run('INSERT OR IGNORE INTO ul_blocklist (workspace_id, value) VALUES (?, ?)', parts.ul, e); },
    allow: (email) => { const e = email.trim().toLowerCase(); db.run('DELETE FROM suppressions WHERE workspace_id = ? AND value IN (?, ?)', parts.w, e, `@${e}`); db.run('DELETE FROM ul_blocklist WHERE workspace_id = ? AND value = ?', parts.ul, e); db.run("UPDATE ul_leads SET status = 'active' WHERE workspace_id = ? AND status IN ('unsubscribed', 'bounced') AND person_id IN (SELECT id FROM people WHERE LOWER(email) = ?)", parts.ul, e); },
    trouble: (id, message, stop) => db.run("UPDATE ul_mailboxes SET last_error = ?, status = CASE WHEN ? THEN 'error' ELSE status END WHERE id = ?", message, stop ? 1 : 0, id),
    sentThere: (id, since) => db.one("SELECT COUNT(*) n FROM ul_messages WHERE mailbox_id = ? AND direction = 'out' AND sent_at >= ?", id, since).n,
    lastSent: (id) => db.one('SELECT last_sent_at t FROM ul_mailboxes WHERE id = ?', id)?.t ?? null,
    address: () => { oc.config.publicUrl = `${base()}/outreach`; }, key: useKey,
  });
  // Mailboxes connected before Growth moved in come along once.
  if (!db.one('SELECT 1 x FROM ul_mailboxes WHERE workspace_id = ?', parts.ul)) for (const m of all('SELECT * FROM mailboxes')) {
    const keys = { id: m.id, workspace_id: parts.ul, ...Object.fromEntries(SAME.map((k) => [k, m[k]])), provider: m.provider === 'test' ? 'sandbox' : m.provider, smtp_pass: m.smtp_pass ? security.encrypt(decrypt(m.smtp_pass)) : null, imap_pass: m.imap_pass ? security.encrypt(decrypt(m.imap_pass)) : null, min_gap_minutes: Math.max(1, Math.round(m.min_gap_seconds / 60)), warmup_enabled: m.warmup_on, warmup_started_at: m.warmup_started_at };
    db.run(`INSERT INTO ul_mailboxes (${Object.keys(keys).join(',')}) VALUES (${Object.keys(keys).map(() => '?').join(',')})`, ...Object.values(keys));
  }
  Object.assign(hooks, { listChanged: mirror, allow: (v) => { link.allow(v); run('DELETE FROM blocklist WHERE email = ?', v); run("UPDATE suppliers SET status = 'active' WHERE email = ? AND status = 'do not contact'", v); } });
  useKey(); mirror(); setInterval(mirror, 60_000).unref();
  // Last, so nothing is sent before the shared limits and the do-not-contact list are in place.
  await runtime.startRuntime({ worker: true, scheduler: true, mailSink: false });
  console.log('Growth (tables, find companies, campaigns) is part of the desk and ready'); return parts;
}
/** The Claude key saved under Connections also serves Growth's AI columns, agents and reply sorting. Off means off. */
export function useKey() { const key = getSetting('ai_mode', 'off') === 'api' ? decrypt(getSetting('claude_key', '')) || OWN_KEY : ''; if (key) process.env.ANTHROPIC_API_KEY = key; else delete process.env.ANTHROPIC_API_KEY; if (parts) parts.oc.config.aiEnabled = !!key; }

const SAME = ['email', 'from_name', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'imap_host', 'imap_port', 'imap_secure', 'imap_user', 'daily_limit', 'signature', 'status', 'last_error'];
/** Mailboxes are connected once, on the Mailboxes page. Quote requests, orders and notices use the same ones, by the same id. */
export function mirror() {
  if (!parts) return; const seen = new Set();
  for (const m of parts.db.all('SELECT * FROM ul_mailboxes WHERE workspace_id = ?', parts.ul)) {
    seen.add(m.id); const row = Object.fromEntries(SAME.map((k) => [k, m[k] ?? (['from_name', 'signature'].includes(k) ? '' : null)]));
    Object.assign(row, { provider: m.provider === 'sandbox' ? 'test' : m.provider, min_gap_seconds: Math.max(30, Math.round((m.min_gap_minutes ?? 2) * 60)), warmup_on: m.warmup_enabled && m.provider !== 'sandbox' ? 1 : 0, warmup_started_at: m.warmup_started_at });
    if (!['active', 'paused', 'error'].includes(row.status)) row.status = 'paused';
    const old = one('SELECT * FROM mailboxes WHERE id = ?', m.id);
    for (const k of ['smtp_pass', 'imap_pass']) { const plain = m[k] ? parts.security.decrypt(m[k]) : null; row[k] = old?.[k] && plain && decrypt(old[k]) === plain ? old[k] : plain ? encrypt(plain) : null; }
    const keys = Object.keys(row);
    if (!old) run(`INSERT INTO mailboxes (id, ${keys.join(',')}) VALUES (?, ${keys.map(() => '?').join(',')})`, m.id, ...keys.map((k) => row[k]));
    else if (keys.some((k) => row[k] !== old[k])) { run(`UPDATE mailboxes SET ${keys.map((k) => `${k} = ?`).join(',')} WHERE id = ?`, ...keys.map((k) => row[k]), m.id); dropTransport(m.id); }
  }
  for (const m of all('SELECT id FROM mailboxes')) if (!seen.has(m.id)) { run('DELETE FROM mailboxes WHERE id = ?', m.id); dropTransport(m.id); }
  // Somebody who unsubscribed from a campaign gets no quote requests either.
  for (const s of parts.db.all('SELECT value, reason FROM suppressions WHERE workspace_id = ?', parts.w)) if (/^[^@\s]+@/.test(s.value) && !one('SELECT 1 x FROM blocklist WHERE email = ?', s.value)) blockEmail(s.value, s.reason || 'Asked not to be contacted');
}

const OURS = /^\/api\/(w|auth|outreach|docs)(\/|$)/;
/** Everything Growth answers itself. Other addresses go on to the desk. */
export const growthApp = (req, res, next) => {
  if (!OURS.test(req.path)) return next();
  if (!parts) return res.status(503).json({ error: { code: 'starting', message: 'Growth is still starting. Try again in a moment.' } });
  const gone = req.method === 'DELETE' && /\/mailboxes\/(\d+)$/.exec(req.path);
  if (gone && one("SELECT 1 x FROM vendors v JOIN campaigns c ON c.id = v.campaign_id WHERE v.mailbox_id = ? AND v.status = 'in_progress' AND c.status = 'active'", gone[1])) return next(bad('A running quote request is sending follow-ups from this mailbox. Pause it first.'));
  if (req.method !== 'GET' && /mailboxes/.test(req.path)) res.on('finish', mirror);
  parts.app(req, res, next);
};
/** Opens, clicks and unsubscribing for Growth's campaigns, for the public pages. */
export const growthPublic = (req, res, next) => (parts ? parts.pub(req, res, next) : next());
/** Other programs may send rows into a table through its secret address, and nothing else. */
export const growthHooks = (req, res, next) => (parts && req.method === 'POST' && /^\/hooks\/[\w-]+$/.test(req.path) ? parts.app(req, res, next) : next());
export const stopGrowth = () => parts?.runtime.stopRuntime();
