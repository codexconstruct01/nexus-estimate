// The one-time move of UpscaleLeads' own SQLite file into Loam's database, run at startup before anything serves
// requests. All or nothing: one transaction here, the old file only read until that has committed, and a row in
// ul_data_move records it so it can never run twice. If it fails Outreach stays off and Loam carries on.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { one, all, run, tx, now } from '../db/index.ts';
import { config, legacyDataDir } from './config.js';
import { decrypt } from './lib/security.js';
import { loamWorkspaceId } from './lib/loam.js';
import { personForLead } from './lib/leads.js';
import { addSuppressions, isSuppressed } from '../services/sequencer.ts';

// Parents before children, so foreign keys hold as each row goes in.
const TABLES = ['users', 'workspaces', 'memberships', 'sessions', 'clients', 'mailboxes', 'lead_lists', 'leads', 'campaigns', 'campaign_steps',
  'campaign_mailboxes', 'campaign_leads', 'messages', 'events', 'warmup_messages', 'deal_stages', 'deals', 'notes', 'tasks', 'blocklist', 'webhooks',
  'webhook_deliveries', 'api_keys', 'calls', 'prospects', 'mailbox_orders', 'credits'];

// UpscaleLeads' retry queue for do-not-contact entries Loam hadn't received yet. Nothing reads it now the two share a
// process, so instead of copying it its entries go straight onto Loam's list.
const DNC_QUEUE = 'loam_dnc_queue';

let failure = null;

/** Why Outreach is off, or null when it is running. */
export const outreachDown = () => failure;

const recorded = () => one('SELECT moved_at FROM ul_data_move WHERE id = 1');

function copyTable(source, table, rows, toRow) {
  const target = `ul_${table}`;
  const columns = new Set(all(`PRAGMA table_info(${target})`).map((c) => c.name));
  try {
    for (const row of rows) {
      const out = toRow(row);
      const keys = Object.keys(out);
      const unknown = keys.find((k) => !columns.has(k));
      if (unknown) throw new Error(`no column for ${unknown}`);
      run(`INSERT INTO ${target} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => out[k]));
    }
  } catch (e) {
    throw new Error(`copying ${table}: ${e.message}`);
  }
}

// A lead with a SIOS contact id keeps it, so what that id already means here has to agree with this lead. Better no
// move at all than a contact id on the wrong person, or a lead quietly changing address.
function assertContactFits(loamWs, lead) {
  const id = lead.sios_contact_id;
  const named = one('SELECT workspace_id, email FROM people WHERE id = ?', id);
  if (named && named.workspace_id !== loamWs) throw new Error(`lead ${lead.id} (${lead.email}) has contact id ${id}, which is a person in another Loam workspace`);
  if (named?.email && named.email.toLowerCase() !== lead.email.toLowerCase()) throw new Error(`lead ${lead.id} (${lead.email}) has contact id ${id}, whose person has the email ${named.email}`);
  const holder = one('SELECT id FROM people WHERE workspace_id = ? AND email = ?', loamWs, lead.email);
  if (holder && holder.id !== id) throw new Error(`lead ${lead.id} has contact id ${id}, but its email ${lead.email} belongs to person ${holder.id}`);
}

const isoTime = (t) => {
  const d = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(t ?? '') ? `${t.replace(' ', 'T')}Z` : t ?? NaN);
  return Number.isNaN(d.getTime()) ? now() : d.toISOString();
};

function copyLeads(source, loamWs) {
  // Leads with a contact id go first, so one without that shares its email links to the kept id.
  const rows = source.prepare('SELECT * FROM leads').all().sort((a, b) => Number(!a.sios_contact_id) - Number(!b.sios_contact_id) || a.id - b.id);
  copyTable(source, 'leads', rows, (row) => {
    const { email, first_name, last_name, company, title, linkedin, sios_contact_id, ...own } = row;
    if (sios_contact_id) assertContactFits(loamWs, row);
    return { ...own, person_id: personForLead(loamWs, { email, first_name, last_name, company, title, linkedin, sios_contact_id, created_at: isoTime(row.created_at) }) };
  });
}

function assertVerified(source, tables) {
  const counts = {};
  for (const t of tables) {
    const from = source.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n;
    const to = one(`SELECT COUNT(*) n FROM ul_${t}`).n;
    if (from !== to) throw new Error(`${t} has ${from} rows in the old file but ${to} after copying`);
    counts[t] = to;
  }
  for (const l of source.prepare('SELECT id, email FROM leads').all()) {
    const moved = one('SELECT email FROM ul_leads_view WHERE id = ?', l.id);
    if (moved?.email?.toLowerCase() !== l.email.toLowerCase()) throw new Error(`lead ${l.id} (${l.email}) did not end up on a person with that email`);
  }
  return counts;
}

// Returns true when it put a new file in place, so a failure later can take it away again.
function carrySecret(dir) {
  const from = path.join(dir, 'secret.key');
  if (!fs.existsSync(from) || path.resolve(from) === path.resolve(config.secretFile)) return false;
  const key = fs.readFileSync(from);
  if (fs.existsSync(config.secretFile)) {
    if (!fs.readFileSync(config.secretFile).equals(key)) throw new Error(`${config.secretFile} already exists and is not the same key as ${from}`);
    return false;
  }
  fs.writeFileSync(`${config.secretFile}.tmp`, key);
  fs.renameSync(`${config.secretFile}.tmp`, config.secretFile);
  return true;
}

function assertPasswordsDecrypt() {
  const secret = process.env.UL_SECRET || (fs.existsSync(config.secretFile) ? fs.readFileSync(config.secretFile, 'utf8').trim() : null);
  let checked = 0;
  for (const m of all("SELECT email, smtp_pass, imap_pass FROM ul_mailboxes WHERE smtp_pass LIKE 'enc:%' OR imap_pass LIKE 'enc:%'")) {
    if (!secret) throw new Error(`mailbox ${m.email} has an encrypted password but there is no secret.key`);
    for (const value of [m.smtp_pass, m.imap_pass]) {
      if (!String(value ?? '').startsWith('enc:')) continue;
      try {
        decrypt(value, secret);
        checked++;
      } catch {
        throw new Error(`the password of mailbox ${m.email} does not decrypt with this secret.key`);
      }
    }
  }
  return checked;
}

// Sets the old file aside, merged with its write-ahead log first: on its own the renamed file would be missing whatever
// that log still held. By now the move has committed, so a problem here is worth a log line, not an Outreach outage.
function retire(file) {
  try {
    const db = new DatabaseSync(file);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    fs.renameSync(file, fs.existsSync(`${file}.migrated`) ? `${file}.migrated.${Date.now()}` : `${file}.migrated`);
  } catch (e) {
    console.error(`[outreach] the data move is complete, but ${file} could not be renamed: ${e.message}. It will be ignored from now on.`);
  }
}

/** Runs the move if it is due. Throws, having changed nothing, if it fails. */
export function moveOutreachData(dir = legacyDataDir) {
  const file = path.join(dir, 'upscale-leads.db');
  if (recorded()) {
    if (fs.existsSync(file)) console.warn(`[outreach] ignoring ${file}: its data was already moved.`);
    return { status: 'already' };
  }
  if (!fs.existsSync(file)) {
    // No record and no file, but a file that was set aside: this database is older than the move. Starting empty would hide the data.
    if (fs.existsSync(`${file}.migrated`)) throw new Error(`${file}.migrated exists but this database has no record of the move. To run it again, rename that file back to upscale-leads.db`);
    return { status: 'fresh' };
  }

  // Read-only: closing a writable connection would checkpoint the old file, and a failed move must leave it as it was.
  const source = new DatabaseSync(file, { readOnly: true });
  let secretCreated = false;
  let result;
  try {
    result = tx(() => {
      // Another process (the separate worker) may have finished while this one waited for the write lock.
      if (recorded()) return null;
      for (const t of TABLES) if (one(`SELECT 1 FROM ul_${t} LIMIT 1`)) throw new Error(`ul_${t} already has rows, so ${file} can't be moved on top of it`);

      const tables = source.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
      const unknown = tables.find((t) => !TABLES.includes(t) && t !== DNC_QUEUE);
      if (unknown) throw new Error(`the old file has a table this move doesn't know about: ${unknown}`);
      if (!tables.includes('leads') || !tables.includes('workspaces')) throw new Error('the old file is not an UpscaleLeads database');

      const loamWs = loamWorkspaceId();
      if (!loamWs) throw new Error("the SIOS owner has no Loam workspace to link Outreach's workspace to");

      for (const t of TABLES.filter((x) => tables.includes(x))) {
        if (t === 'leads') copyLeads(source, loamWs);
        else copyTable(source, t, source.prepare(`SELECT * FROM "${t}"`).all(), t === 'workspaces' ? (row) => ({ ...row, loam_workspace_id: loamWs }) : (row) => row);
      }
      const counts = assertVerified(source, tables.filter((t) => t !== DNC_QUEUE));
      if (tables.includes(DNC_QUEUE)) {
        const queued = source.prepare(`SELECT email, reason FROM ${DNC_QUEUE}`).all();
        for (const q of queued) addSuppressions(loamWs, [q.email], q.reason, 'sios');
        const lost = queued.find((q) => !isSuppressed(loamWs, q.email));
        if (lost) throw new Error(`${lost.email} from the do-not-contact queue did not reach the suppression list`);
        counts[DNC_QUEUE] = queued.length;
      }
      secretCreated = carrySecret(dir);
      const passwords = assertPasswordsDecrypt();
      run('INSERT INTO ul_data_move (id, source, counts, moved_at) VALUES (1, ?, ?, ?)', file, JSON.stringify(counts), now());
      return { status: 'moved', counts, passwords };
    });
  } catch (e) {
    if (secretCreated) fs.rmSync(config.secretFile, { force: true });
    throw e;
  } finally {
    source.close();
  }
  if (!result) return { status: 'already' };
  retire(file);
  console.log(`[outreach] moved ${file} into Loam's database (${Object.entries(result.counts).map(([t, n]) => `${t} ${n}`).join(', ')}); ${result.passwords} mailbox password(s) decrypt.`);
  return result;
}

/** Startup entry point: never throws. On failure, Outreach reports an error until a later start succeeds. */
export function prepareOutreach(dir = legacyDataDir) {
  try {
    const result = moveOutreachData(dir);
    failure = null;
    return result;
  } catch (e) {
    failure = e.message;
    console.error(`[outreach] data move failed, nothing was changed: ${e.message}. Outreach is off until it succeeds; Loam is not affected.`);
    return { status: 'failed', error: e.message };
  }
}
