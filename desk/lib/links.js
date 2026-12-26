// Addresses people outside this computer can open: portals, signing pages, tracked links. They are served by public.js on
// its own port; "public address" is the web address the user's tunnel or server gives that port.
import crypto from 'node:crypto';
import { one, insert, getSetting, json } from '../db.js';

export const PUBLIC_PORT = Number(process.env.PUBLIC_PORT || 5177);
export const publicUrl = () => getSetting('public_url', '') || '';
/** The public address, or this computer's own when none is set: good for signing here in person, useless in an email. */
export const base = () => publicUrl() || `http://localhost:${PUBLIC_PORT}`;
export const token = (n = 24) => crypto.randomBytes(n).toString('base64url');

export const SHARES = { gc: ['proposal', 'changes', 'billing', 'rfis', 'submittals', 'documents', 'reports'], sub: ['closeout', 'waivers', 'insurance'], supplier: ['quotes', 'orders'] };
const SHARE_OFF = new Set(['reports']); // daily reports hold our own crew notes, so sharing them is a choice
export const shareOf = (p) => ({ ...Object.fromEntries(SHARES[p.kind].map((k) => [k, !SHARE_OFF.has(k)])), ...json(p.share, {}) });

export function ensurePortal({ project_id, kind, party, email = '', supplier_id = null }) {
  const same = supplier_id ? one('SELECT * FROM portals WHERE project_id = ? AND supplier_id = ?', project_id, supplier_id) : one('SELECT * FROM portals WHERE project_id = ? AND kind = ? AND party = ? COLLATE NOCASE', project_id, kind, party);
  if (same) return same;
  return one('SELECT * FROM portals WHERE id = ?', insert('portals', { project_id, kind, party, email, supplier_id, token: token() }));
}
export const portalLink = (p) => `${base()}/p/${p.token}`;