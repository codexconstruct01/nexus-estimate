// Who may call the Outreach API: a Loam session or Loam's service key (both act as the owner account here), or a
// UL API key. Sign-in itself is Loam's; this file only maps a verified caller onto Outreach's own users.
import { one, run, insert } from '../db.js';
import { sha256, hashPassword, randomToken } from './security.js';
import { config as loam } from '../../config.ts';
import { authenticate, requireUser, siosOwner as loamSiosOwner } from '../../lib/auth.ts';

export function createAccount({ email, password, name, company }) {
  const userId = insert('ul_users', { email, name, password_hash: hashPassword(password) });
  const workspaceId = insert('ul_workspaces', { name: company || `${name || email.split('@')[0]}'s workspace` });
  insert('ul_memberships', { user_id: userId, workspace_id: workspaceId, role: 'owner' });
  seedWorkspaceDefaults(workspaceId);
  return { userId, workspaceId };
}

export function seedWorkspaceDefaults(workspaceId) {
  [['Interested', '#0ea5e9'], ['Meeting booked', '#8b5cf6'], ['Proposal sent', '#f59e0b'], ['Won', '#10b981'], ['Lost', '#ef4444']]
    .forEach(([name, color], i) => insert('ul_deal_stages', { workspace_id: workspaceId, name, color, position: i }));
  run('INSERT OR IGNORE INTO ul_credits (workspace_id, prospect_credits) VALUES (?, 25)', workspaceId);
}

// The Outreach account Loam callers act as: SIOS_OWNER_EMAIL if it has an account here, otherwise the oldest
// workspace owner. Outreach keeps its own integer users and workspaces, so a Loam-only owner must not lock it out.
export function siosOwner() {
  const user = (loam.sios.ownerEmail && one('SELECT id, email, name FROM ul_users WHERE email = ?', loam.sios.ownerEmail))
    || one("SELECT u.id, u.email, u.name FROM ul_users u JOIN ul_memberships m ON m.user_id = u.id WHERE m.role = 'owner' ORDER BY u.id LIMIT 1");
  const m = user && one('SELECT workspace_id FROM ul_memberships WHERE user_id = ? ORDER BY workspace_id LIMIT 1', user.id);
  return m ? { user, workspaceId: m.workspace_id } : null;
}

function ulApiKey(req) {
  const given = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'] || req.query.api_key;
  return given && String(given).startsWith('ul_') ? String(given) : null;
}

// A fresh install has no Outreach account: the Loam owner gets one the first time anything signs in. Nobody signs in
// with its password, so it is random.
function freshInstallOwner() {
  const owner = loamSiosOwner();
  if (!owner) return null;
  createAccount({ email: owner.email, password: randomToken(), name: owner.name });
  return siosOwner();
}

// Resolves req.user and req.ws for every router below it. Loam's authenticate() also enforces its CSRF header on
// cookie writes; everything it rejects, and any other Loam credential (an lk_ key has no user), ends in a 401 here.
export function authenticateCaller(req, res, next) {
  const key = ulApiKey(req);
  if (key) {
    const row = one('SELECT * FROM ul_api_keys WHERE key_hash = ?', sha256(key));
    if (!row) return res.status(401).json({ error: 'Invalid API key' });
    run("UPDATE ul_api_keys SET last_used_at = datetime('now') WHERE id = ?", row.id);
    req.user = one('SELECT id, email, name FROM ul_users WHERE id = ?', row.user_id);
    req.ws = row.workspace_id;
    return next();
  }
  authenticate(req, res, (err) => {
    if (err) return next(err);
    requireUser(req, res, (denied) => {
      if (denied) return next(denied);
      const owner = siosOwner() ?? freshInstallOwner();
      if (!owner) return res.status(503).json({ error: 'No owner account' });
      req.user = owner.user;
      req.ws = owner.workspaceId;
      next();
    });
  });
}

// Each router still declares that it needs a caller; authenticateCaller has already decided who that is.
export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not signed in' });
  next();
}
