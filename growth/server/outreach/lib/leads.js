// A lead is a Loam person as one Outreach workspace sees it: email, names, title, LinkedIn and company live on the people
// row (company through companies), everything else on ul_leads. Reads use the ul_leads_view view; every write comes
// through here, because it can touch all three tables and find-or-create logic doesn't belong in triggers.
import { one, run, insert, update, tx, json, nowIso } from '../db.js';
import { newId } from '../../db/index.ts';
import { upsertCompany, markDirty, OUTREACH_SOURCE } from '../../services/audiences.ts';
import { indexEntity } from '../../services/search.ts';
import { loamWorkspaceId } from './loam.js';
import { bad, HttpError } from '../routes/util.js';

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const fullName = (first, last) => [first, last].filter(Boolean).join(' ');
const blank = v => v == null || v === '';

// Fields of a lead stored on the people row, and the column each one is called there.
const PERSON_FIELDS = { email: 'email', first_name: 'first_name', last_name: 'last_name', title: 'title', linkedin: 'linkedin_url' };
const LEAD_FIELDS = ['website', 'phone', 'location', 'custom', 'status', 'list_id'];

/** The Loam workspace that holds this Outreach workspace's people. A workspace made before Loam had one links on first use. */
export function loamWorkspaceOf(ws) {
  const linked = one('SELECT loam_workspace_id id FROM ul_workspaces WHERE id = ?', ws)?.id;
  if (linked) return linked;
  const loamWs = loamWorkspaceId();
  if (!loamWs) throw new HttpError(503, 'There is no Loam workspace to keep leads in yet');
  run('UPDATE ul_workspaces SET loam_workspace_id = ? WHERE id = ?', loamWs, ws);
  return loamWs;
}

function companyIdByName(loamWs, name) {
  const clean = String(name ?? '').trim();
  if (!clean) return null;
  // Any company with this name will do, including one Loam already knows by its domain.
  const found = one('SELECT id FROM companies WHERE workspace_id = ? AND LOWER(name) = LOWER(?) ORDER BY domain IS NULL, created_at LIMIT 1', loamWs, clean);
  return found ? found.id : upsertCompany(loamWs, { name: clean }, OUTREACH_SOURCE).id;
}

function indexPerson(loamWs, personId) {
  const p = one('SELECT p.*, c.name company FROM people p LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = ?', personId);
  indexEntity(loamWs, 'person', p.id, p.full_name || p.email || '', [p.title, p.email, p.company].filter(Boolean).join(' '), `/records/people/${p.id}`);
}

// A lead joining a person Loam already knows only fills the gaps: what Loam has is kept.
function linkExisting(loamWs, person, f) {
  const patch = {};
  for (const [field, col] of Object.entries(PERSON_FIELDS)) if (blank(person[col]) && !blank(f[field])) patch[col] = f[field];
  if (!person.company_id) patch.company_id = companyIdByName(loamWs, f.company);
  if (!person.full_name) patch.full_name = fullName(patch.first_name ?? person.first_name, patch.last_name ?? person.last_name);
  update('people', person.id, { ...patch, sources: JSON.stringify([...new Set([...json(person.sources, []), OUTREACH_SOURCE])]), updated_at: nowIso() });
  return person.id;
}

/**
 * The person a new lead belongs to, created if there isn't one. The email decides; a matching email is compared
 * case-insensitively by people's NOCASE column. A SIOS contact id only names a new person, or a person with no email yet:
 * one already used for somebody else, or in another workspace, is not reused.
 */
export function personForLead(loamWs, f) {
  const byEmail = one('SELECT * FROM people WHERE workspace_id = ? AND email = ?', loamWs, f.email);
  if (byEmail) return linkExisting(loamWs, byEmail, f);
  const byContact = f.sios_contact_id ? one('SELECT * FROM people WHERE id = ?', f.sios_contact_id) : null;
  if (byContact?.workspace_id === loamWs && blank(byContact.email)) return linkExisting(loamWs, byContact, f);
  const id = f.sios_contact_id && !byContact ? f.sios_contact_id : newId('per');
  insert('people', { id, workspace_id: loamWs, company_id: companyIdByName(loamWs, f.company), email: f.email, linkedin_url: f.linkedin ?? null,
    full_name: fullName(f.first_name, f.last_name), first_name: f.first_name ?? null, last_name: f.last_name ?? null, title: f.title ?? null,
    sources: JSON.stringify([OUTREACH_SOURCE]), created_at: f.created_at ?? nowIso(), updated_at: nowIso() });
  indexPerson(loamWs, id);
  return id;
}

/** Creates a lead from flat fields (email, first_name, company, phone, custom, ...) and returns its integer id. */
export function createLead(ws, f) {
  return tx(() => {
    const loamWs = loamWorkspaceOf(ws);
    const id = insert('ul_leads', { workspace_id: ws, person_id: personForLead(loamWs, f), list_id: f.list_id ?? null, website: f.website ?? null,
      phone: f.phone ?? null, location: f.location ?? null, custom: typeof f.custom === 'string' ? f.custom : JSON.stringify(f.custom ?? {}) });
    markDirty(loamWs, 'people');
    return id;
  });
}

/** Applies flat field changes to a lead (a ul_leads_view row): person fields reach the people row, so Loam sees them too. */
export function updateLead(lead, fields) {
  tx(() => {
    const loamWs = loamWorkspaceOf(lead.workspace_id);
    const person = {};
    for (const [field, col] of Object.entries(PERSON_FIELDS)) {
      if (field in fields && (fields[field] || null) !== (lead[field] || null)) person[col] = fields[field] || null;
    }
    if ('email' in person) {
      const email = String(person.email ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw bad('Enter a valid email');
      if (one('SELECT 1 FROM people WHERE workspace_id = ? AND email = ? AND id != ?', loamWs, email, lead.person_id)) throw new HttpError(409, `Another person already has the email ${email}`);
      person.email = email;
    }
    if ('company' in fields && (fields.company || null) !== (lead.company || null)) person.company_id = companyIdByName(loamWs, fields.company);
    if ('first_name' in person || 'last_name' in person) {
      person.full_name = fullName('first_name' in person ? person.first_name : lead.first_name, 'last_name' in person ? person.last_name : lead.last_name);
    }
    if (Object.keys(person).length) {
      update('people', lead.person_id, { ...person, updated_at: nowIso() });
      indexPerson(loamWs, lead.person_id);
      markDirty(loamWs, 'people');
    }
    update('ul_leads', lead.id, fields, LEAD_FIELDS);
  });
}
