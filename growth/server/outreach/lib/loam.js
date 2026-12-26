// Loam holds the SIOS do-not-contact list; Outreach runs in the same process, so it calls Loam's suppression code
// directly. The list used is the one the hub's /api/sios/dnc routes use: the SIOS owner's first workspace.
import { siosOwner } from '../../lib/auth.ts';
import { workspacesFor } from '../../services/workspaces.ts';
import { isSuppressed, addSuppressions } from '../../services/sequencer.ts';

export function loamWorkspaceId() {
  const owner = siosOwner();
  return owner ? workspacesFor(owner.id)[0]?.id ?? null : null;
}

/** The reason an address is on Loam's list, or null. With no Loam workspace there is no list to be on. */
export function checkDnc(email) {
  const ws = loamWorkspaceId();
  return ws ? isSuppressed(ws, email) : null;
}

/** Screens leads ({ id, email }) before enrolment and returns the ids Loam refuses, mapped to their email. */
export function screenLeads(leads) {
  const ws = loamWorkspaceId();
  const refused = new Map();
  if (ws) for (const l of leads) if (isSuppressed(ws, l.email)) refused.set(l.id, l.email);
  return refused;
}

/** Records a do-not-contact entry on Loam's list. */
export function pushDnc(email, reason) {
  const ws = loamWorkspaceId();
  if (ws) addSuppressions(ws, [email], reason, 'sios');
}
