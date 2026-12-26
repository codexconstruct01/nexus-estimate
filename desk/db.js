// The desk's own database (data/desk.db): suppliers, quote requests, quotes, contracts, submittals, orders, documents.
// It is separate from nexus.db because the Rust API owns that file; projects and estimates are reached through the API.
// The table shapes for campaigns, mailboxes and messages come from Loam's 005_outreach.sql, without the workspace layer.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.NEXUS_DATA_DIR || path.join(process.cwd(), 'data'));
export const FILES_DIR = path.join(DATA_DIR, 'desk-files');
fs.mkdirSync(FILES_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'desk.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY, company TEXT NOT NULL, trade TEXT NOT NULL DEFAULT '', first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Emails that must never be written to again. Kept apart from suppliers so deleting a supplier cannot undo it.
CREATE TABLE IF NOT EXISTS blocklist (email TEXT PRIMARY KEY COLLATE NOCASE, reason TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, name TEXT NOT NULL, spec_section TEXT NOT NULL DEFAULT '',
  quote_due TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  description TEXT NOT NULL, qty REAL NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT 'EA', estimate_line_id INTEGER,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS mailboxes (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, from_name TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT 'smtp',
  smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER DEFAULT 1, smtp_user TEXT, smtp_pass TEXT,
  imap_host TEXT, imap_port INTEGER, imap_secure INTEGER DEFAULT 1, imap_user TEXT, imap_pass TEXT, imap_last_uid INTEGER,
  daily_limit INTEGER NOT NULL DEFAULT 40, min_gap_seconds INTEGER NOT NULL DEFAULT 90, signature TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active', last_error TEXT, last_sent_at TEXT, last_checked_at TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'draft', timezone TEXT NOT NULL DEFAULT 'America/Chicago',
  send_days TEXT NOT NULL DEFAULT '[1,2,3,4,5]', send_start TEXT NOT NULL DEFAULT '08:30', send_end TEXT NOT NULL DEFAULT '16:30',
  max_new_per_day INTEGER NOT NULL DEFAULT 50, plans_url TEXT NOT NULL DEFAULT '', attach_list INTEGER NOT NULL DEFAULT 1,
  rules TEXT NOT NULL DEFAULT '{}', started_at TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS campaign_steps (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, delay_days INTEGER NOT NULL DEFAULT 2, variants TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS campaign_mailboxes (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE, PRIMARY KEY (campaign_id, mailbox_id)
);
-- One supplier asked for one package: its place in the email sequence and its email thread.
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued', reason TEXT NOT NULL DEFAULT '', current_step INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
  next_send_at TEXT, mailbox_id INTEGER REFERENCES mailboxes(id) ON DELETE SET NULL, thread_message_id TEXT, thread_subject TEXT,
  created_at TEXT DEFAULT (datetime('now')), UNIQUE (campaign_id, supplier_id, package_id)
);
CREATE INDEX IF NOT EXISTS idx_vendors_due ON vendors (status, next_send_at);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE CASCADE, mailbox_id INTEGER REFERENCES mailboxes(id) ON DELETE SET NULL,
  step INTEGER, variant_id TEXT, direction TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'email', message_id TEXT, in_reply_to TEXT, subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '', from_addr TEXT, to_addr TEXT, sent_at TEXT NOT NULL, category TEXT, is_read INTEGER NOT NULL DEFAULT 0,
  test INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_mid ON messages (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_vendor ON messages (vendor_id, sent_at);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, vendor_id INTEGER REFERENCES vendors(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL, stored_name TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY, package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE, quote_no TEXT NOT NULL DEFAULT '', received_on TEXT NOT NULL DEFAULT '',
  valid_until TEXT NOT NULL DEFAULT '', lead_days INTEGER, freight REAL NOT NULL DEFAULT 0, exclusions TEXT NOT NULL DEFAULT '',
  prices TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')), UNIQUE (package_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS site_walks (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, walk_date TEXT NOT NULL DEFAULT '', walked_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Scheduled', notes TEXT NOT NULL DEFAULT '{}', adders TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, number TEXT NOT NULL, sent_to TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Draft', sent_on TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, number TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'Our contract', party TEXT NOT NULL DEFAULT '',
  trade TEXT NOT NULL DEFAULT '', form TEXT NOT NULL DEFAULT 'Lump sum', value REAL NOT NULL DEFAULT 0, retainage_pct REAL NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'Drafting', sent_on TEXT NOT NULL DEFAULT '', signed_on TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '',
  review TEXT NOT NULL DEFAULT '[]', notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS submittals (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, number TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', spec_section TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 0, ball TEXT NOT NULL DEFAULT 'Us', submitted_on TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Not submitted', package_id INTEGER, notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, number TEXT NOT NULL, vendor TEXT NOT NULL DEFAULT '', vendor_contact TEXT NOT NULL DEFAULT '',
  package_id INTEGER, quote_no TEXT NOT NULL DEFAULT '', lines TEXT NOT NULL DEFAULT '[]', freight REAL NOT NULL DEFAULT 0, tax REAL NOT NULL DEFAULT 0,
  lead_days INTEGER, ordered_on TEXT NOT NULL DEFAULT '', delivery_on TEXT NOT NULL DEFAULT '', deliver_to TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Draft', notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'Addendum', number TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
  rev TEXT NOT NULL DEFAULT '', doc_date TEXT NOT NULL DEFAULT '', issued_for TEXT NOT NULL DEFAULT '', changes TEXT NOT NULL DEFAULT '',
  priced TEXT NOT NULL DEFAULT 'To check', file_id INTEGER REFERENCES files(id) ON DELETE SET NULL
);
`);

// ---------- Added later: e-signing, sending orders, portals, tracking, workflow, warm-up, finding work, building, billing ----------
db.exec(`
-- Mail that is not part of a quote campaign: purchase orders, signature requests, pay applications, portal links.
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, kind TEXT NOT NULL, ref_id INTEGER, mailbox_id INTEGER REFERENCES mailboxes(id) ON DELETE SET NULL,
  to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, message_id TEXT, sent_at TEXT NOT NULL, test INTEGER NOT NULL DEFAULT 0, reply TEXT NOT NULL DEFAULT '', reply_at TEXT
);
-- One private link for one outside company on one project. The token is the key to it.
CREATE TABLE IF NOT EXISTS portals (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, kind TEXT NOT NULL, party TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', supplier_id INTEGER REFERENCES suppliers(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE, share TEXT NOT NULL DEFAULT '{}', revoked INTEGER NOT NULL DEFAULT 0, last_seen TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS portal_messages (
  id INTEGER PRIMARY KEY, portal_id INTEGER NOT NULL REFERENCES portals(id) ON DELETE CASCADE, direction TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', body TEXT NOT NULL,
  sent_at TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, ref_id INTEGER NOT NULL, file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE, source TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_attachments ON attachments (kind, ref_id);
CREATE TABLE IF NOT EXISTS change_orders (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, number TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0,
  submitted_on TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Draft', decided_by TEXT NOT NULL DEFAULT '', decided_on TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS rfis (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, number TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', question TEXT NOT NULL DEFAULT '', assigned_to TEXT NOT NULL DEFAULT '',
  due TEXT NOT NULL DEFAULT '', answer TEXT NOT NULL DEFAULT '', answered_by TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Draft'
);
CREATE TABLE IF NOT EXISTS daily_logs (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, log_date TEXT NOT NULL DEFAULT '', weather TEXT NOT NULL DEFAULT '', crew REAL NOT NULL DEFAULT 0, hours REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '', delay TEXT NOT NULL DEFAULT '', safety TEXT NOT NULL DEFAULT '', filed_by TEXT NOT NULL DEFAULT '', work TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS pay_apps (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, number INTEGER NOT NULL, period_end TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Draft', original REAL NOT NULL DEFAULT 0,
  retainage_pct REAL NOT NULL DEFAULT 10, previous REAL NOT NULL DEFAULT 0, lines TEXT NOT NULL DEFAULT '[]', submitted_on TEXT NOT NULL DEFAULT '', paid_on TEXT NOT NULL DEFAULT '',
  decided_by TEXT NOT NULL DEFAULT '', erp_invoice_id INTEGER, notes TEXT NOT NULL DEFAULT '', UNIQUE (project_id, number)
);
CREATE TABLE IF NOT EXISTS waivers (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, party TEXT NOT NULL DEFAULT '', direction TEXT NOT NULL DEFAULT 'From them', kind TEXT NOT NULL DEFAULT 'Conditional, progress', through TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Missing', received_on TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS punch (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, item TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '', trade TEXT NOT NULL DEFAULT '', who TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Open'
);
CREATE TABLE IF NOT EXISTS closeout_docs (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', party TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Missing', expires TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT ''
);
-- Company records: project_id is 0.
CREATE TABLE IF NOT EXISTS compliance (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL DEFAULT 0, party TEXT NOT NULL DEFAULT '', trade TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', gl_expires TEXT NOT NULL DEFAULT '', wc_expires TEXT NOT NULL DEFAULT '',
  license TEXT NOT NULL DEFAULT '', license_expires TEXT NOT NULL DEFAULT '', w9 TEXT NOT NULL DEFAULT 'Missing', notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS opportunities (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL DEFAULT 0, ext_id TEXT UNIQUE, title TEXT NOT NULL DEFAULT '', gc TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '', value REAL NOT NULL DEFAULT 0, due TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'Added by you', url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'New', score REAL NOT NULL DEFAULT 0, why TEXT NOT NULL DEFAULT '[]', nexus_id INTEGER, notes TEXT NOT NULL DEFAULT '', found_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'Subcontractor', contact TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  credit_limit REAL NOT NULL DEFAULT 0, balance REAL NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sales_quotes (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL DEFAULT 0, number TEXT NOT NULL, customer TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', job TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '',
  lines TEXT NOT NULL DEFAULT '[]', freight REAL NOT NULL DEFAULT 0, valid_until TEXT NOT NULL DEFAULT '', lead_days INTEGER, sent_on TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'New request', notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL DEFAULT 0, quote_id INTEGER, deliver_on TEXT NOT NULL DEFAULT '', time_window TEXT NOT NULL DEFAULT '', customer TEXT NOT NULL DEFAULT '', site TEXT NOT NULL DEFAULT '',
  material TEXT NOT NULL DEFAULT '', truck TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Planned'
);
CREATE TABLE IF NOT EXISTS notices (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL DEFAULT 0, job TEXT NOT NULL DEFAULT '', customer TEXT NOT NULL DEFAULT '', gc TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', first_delivery TEXT NOT NULL DEFAULT '',
  deadline TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Not filed'
);
`);
// ---------- Contract management and the client CRM ----------
db.exec(`
CREATE TABLE IF NOT EXISTS contract_texts (contract_id INTEGER PRIMARY KEY REFERENCES contracts(id) ON DELETE CASCADE, name TEXT NOT NULL DEFAULT '', pages TEXT NOT NULL DEFAULT '[]', read_at TEXT);
-- What we want changed in a contract. "verified" = the quoted words were found in the document by the program, not by the AI.
CREATE TABLE IF NOT EXISTS departures (
  id INTEGER PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, topic TEXT NOT NULL DEFAULT '', clause TEXT NOT NULL DEFAULT '', page INTEGER, quote TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 0,
  theirs TEXT NOT NULL DEFAULT '', ours TEXT NOT NULL DEFAULT '', risk TEXT NOT NULL DEFAULT 'Medium', why TEXT NOT NULL DEFAULT '', proposal TEXT NOT NULL DEFAULT '', answer TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'AI flagged', source TEXT NOT NULL DEFAULT 'You'
);
CREATE TABLE IF NOT EXISTS contract_facts (
  id INTEGER PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, topic TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', clause TEXT NOT NULL DEFAULT '', page INTEGER, quote TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'You'
);
-- The contract as a to-do list. A row with "days" is a notice with a time limit.
CREATE TABLE IF NOT EXISTS duties (
  id INTEGER PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, phase TEXT NOT NULL DEFAULT 'Setup', task TEXT NOT NULL DEFAULT '', clause TEXT NOT NULL DEFAULT '', page INTEGER, quote TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 0,
  repeats TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '', done_on TEXT NOT NULL DEFAULT '', notice TEXT NOT NULL DEFAULT '', days INTEGER, business INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'You'
);
CREATE TABLE IF NOT EXISTS letters (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, contract_id INTEGER REFERENCES contracts(id) ON DELETE CASCADE, on_date TEXT NOT NULL DEFAULT '', who TEXT NOT NULL DEFAULT '', channel TEXT NOT NULL DEFAULT 'Email', subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', checked INTEGER NOT NULL DEFAULT 0, source_id TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS change_events (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, contract_id INTEGER REFERENCES contracts(id) ON DELETE CASCADE, letter_id INTEGER REFERENCES letters(id) ON DELETE SET NULL, title TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'Variation', quote TEXT NOT NULL DEFAULT '', event_date TEXT NOT NULL DEFAULT '',
  notice_by TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'AI flagged', notice TEXT NOT NULL DEFAULT '', sent_on TEXT NOT NULL DEFAULT '', change_id INTEGER, source TEXT NOT NULL DEFAULT 'You'
);

CREATE TABLE IF NOT EXISTS crm_boards (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS crm_stages (
  id INTEGER PRIMARY KEY, board_id INTEGER NOT NULL REFERENCES crm_boards(id) ON DELETE CASCADE, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#1f5fd6', kind TEXT NOT NULL DEFAULT 'open', tag TEXT NOT NULL DEFAULT '', rule TEXT NOT NULL DEFAULT '', ai_tag INTEGER NOT NULL DEFAULT 1,
  value REAL NOT NULL DEFAULT 0, chance INTEGER NOT NULL DEFAULT 25, idle_days INTEGER NOT NULL DEFAULT 0, idle_to INTEGER, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS crm_fields (key TEXT PRIMARY KEY, label TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'text', options TEXT NOT NULL DEFAULT '[]', ai INTEGER NOT NULL DEFAULT 1, ask INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS crm_contacts (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '' COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'Added by you', tags TEXT NOT NULL DEFAULT '[]', fields TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '', chat TEXT UNIQUE, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crm_deals (
  id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES crm_contacts(id) ON DELETE CASCADE, board_id INTEGER NOT NULL REFERENCES crm_boards(id) ON DELETE CASCADE, stage_id INTEGER NOT NULL REFERENCES crm_stages(id), title TEXT NOT NULL DEFAULT '', value REAL NOT NULL DEFAULT 0, chance INTEGER,
  close_on TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', project_id INTEGER, moved_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crm_messages (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES crm_contacts(id) ON DELETE CASCADE, direction TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'Note', body TEXT NOT NULL, at TEXT NOT NULL, message_id TEXT, is_read INTEGER NOT NULL DEFAULT 0, draft INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS crm_tasks (id INTEGER PRIMARY KEY, contact_id INTEGER REFERENCES crm_contacts(id) ON DELETE CASCADE, deal_id INTEGER REFERENCES crm_deals(id) ON DELETE CASCADE, title TEXT NOT NULL, due TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS crm_log (id INTEGER PRIMARY KEY, deal_id INTEGER NOT NULL REFERENCES crm_deals(id) ON DELETE CASCADE, at TEXT NOT NULL, by_who TEXT NOT NULL DEFAULT 'You', text TEXT NOT NULL);
`);
// ---------- Team chat, signatures and invoices ----------
db.exec(`
CREATE TABLE IF NOT EXISTS chat_people (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, token TEXT NOT NULL UNIQUE, last_seen TEXT);
CREATE TABLE IF NOT EXISTS chat_channels (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, topic TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'channel', project_id INTEGER UNIQUE, members TEXT NOT NULL DEFAULT '[]', archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
-- person_id is empty for news from Nexus itself.
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY, channel_id INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE, person_id INTEGER REFERENCES chat_people(id), parent_id INTEGER REFERENCES chat_messages(id) ON DELETE CASCADE, body TEXT NOT NULL DEFAULT '', at TEXT NOT NULL,
  edited_at TEXT, deleted INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, reactions TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_chat ON chat_messages (channel_id, id);
CREATE INDEX IF NOT EXISTS idx_chat_thread ON chat_messages (parent_id);
CREATE TABLE IF NOT EXISTS chat_reads (person_id INTEGER NOT NULL, channel_id INTEGER NOT NULL, last_id INTEGER NOT NULL, PRIMARY KEY (person_id, channel_id));
CREATE TABLE IF NOT EXISTS sign_requests (id INTEGER PRIMARY KEY, subject TEXT NOT NULL, file_id INTEGER NOT NULL, fields TEXT NOT NULL, doc_hash TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'sent', signed_file_id INTEGER, signed_hash TEXT, created_at TEXT NOT NULL, completed_at TEXT);
CREATE TABLE IF NOT EXISTS sign_signers (
  id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL REFERENCES sign_requests(id) ON DELETE CASCADE, ord INTEGER NOT NULL, role TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, us INTEGER NOT NULL DEFAULT 0, token TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'waiting', reason TEXT NOT NULL DEFAULT '', values_json TEXT NOT NULL DEFAULT '{}', signed_at TEXT, ip TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sign_log (id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL, event TEXT NOT NULL, actor TEXT NOT NULL, ip TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', prev TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, pay_app_id INTEGER UNIQUE, number TEXT NOT NULL UNIQUE, party TEXT NOT NULL DEFAULT '', invoice_date TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '', lines TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'Draft', sent_on TEXT NOT NULL DEFAULT '', paid_on TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT ''
);
`);
/** Columns added to tables that already exist on this computer. */
for (const [table, column, type] of [
  ['mailboxes', 'warmup_on', 'INTEGER NOT NULL DEFAULT 0'], ['mailboxes', 'warmup_started_at', 'TEXT'], ['mailboxes', 'warmup_target', 'INTEGER NOT NULL DEFAULT 20'],
  ['messages', 'track', 'TEXT'], ['messages', 'links', "TEXT NOT NULL DEFAULT '[]'"], ['messages', 'opened_at', 'TEXT'], ['messages', 'opens', 'INTEGER NOT NULL DEFAULT 0'], ['messages', 'clicked_at', 'TEXT'], ['messages', 'clicks', 'INTEGER NOT NULL DEFAULT 0'],
  ['campaigns', 'flow', 'TEXT'], ['campaigns', 'flow_on', 'INTEGER NOT NULL DEFAULT 0'], ['campaigns', 'track', 'INTEGER NOT NULL DEFAULT 0'], ['vendors', 'node', 'TEXT'],
  ['contracts', 'file_id', 'INTEGER'], ['contracts', 'party_name', "TEXT NOT NULL DEFAULT ''"], ['contracts', 'party_email', "TEXT NOT NULL DEFAULT ''"], ['contracts', 'sign_id', 'INTEGER'], ['contracts', 'sign_links', "TEXT NOT NULL DEFAULT '[]'"], ['contracts', 'sign_state', "TEXT NOT NULL DEFAULT ''"], ['contracts', 'signed_file_id', 'INTEGER'], ['contracts', 'mail_from', "TEXT NOT NULL DEFAULT ''"], ['contracts', 'watch', 'INTEGER NOT NULL DEFAULT 0'],
  ['purchase_orders', 'vendor_email', "TEXT NOT NULL DEFAULT ''"], ['purchase_orders', 'sent_on', "TEXT NOT NULL DEFAULT ''"], ['purchase_orders', 'confirmed_on', "TEXT NOT NULL DEFAULT ''"], ['purchase_orders', 'confirmed_by', "TEXT NOT NULL DEFAULT ''"],
  ['quotes', 'source', "TEXT NOT NULL DEFAULT ''"],
]) if (!db.prepare(`SELECT 1 x FROM pragma_table_info('${table}') WHERE name = ?`).get(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_track ON messages (track) WHERE track IS NOT NULL');

// Values arrive from JSON: SQLite takes no booleans or undefined.
const bind = (v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v);
export const all = (sql, ...p) => db.prepare(sql).all(...p.map(bind));
export const one = (sql, ...p) => db.prepare(sql).get(...p.map(bind));
export const run = (sql, ...p) => db.prepare(sql).run(...p.map(bind));
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function insert(table, row) {
  const keys = Object.keys(row);
  return Number(run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k])).lastInsertRowid);
}
/** Updates only whitelisted columns, so a request body can never name a column of its own. */
export function update(table, id, fields, allowed) {
  const keys = Object.keys(fields).filter((k) => allowed.includes(k));
  if (keys.length) run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(',')} WHERE id = ?`, ...keys.map((k) => fields[k]), id);
}
export const nowIso = () => new Date().toISOString();
export const json = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

export const getSetting = (key, fallback) => json(one('SELECT value FROM settings WHERE key = ?', key)?.value, fallback);
export const setSetting = (key, value) => run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const bad = (m) => new HttpError(400, m);
export function found(row, what) { if (!row) throw new HttpError(404, `${what} not found`); return row; }
