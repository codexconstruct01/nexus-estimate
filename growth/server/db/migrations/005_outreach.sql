-- Outreach (UpscaleLeads) tables, in Loam's database. Their ids and timestamps stay as UpscaleLeads wrote them
-- (integer ids, "YYYY-MM-DD HH:MM:SS"), so existing data, API responses and signed links keep working.

CREATE TABLE ul_users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT,
  password_hash TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now'))
);
-- Each Outreach workspace (the agency Clients feature hangs off these) belongs to one Loam workspace, where its people live.
CREATE TABLE ul_workspaces (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, brand_name TEXT, brand_color TEXT DEFAULT '#4f46e5',
  brand_logo_url TEXT, custom_domain TEXT, created_at TEXT DEFAULT (datetime('now')),
  loam_workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE ul_memberships (
  user_id INTEGER NOT NULL REFERENCES ul_users(id) ON DELETE CASCADE,
  workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner', PRIMARY KEY (user_id, workspace_id)
);
CREATE TABLE ul_sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES ul_users(id) ON DELETE CASCADE,
  workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE, expires_at TEXT NOT NULL
);
CREATE TABLE ul_clients (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT, brand_name TEXT, brand_color TEXT, brand_logo_url TEXT,
  portal_token TEXT UNIQUE, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_mailboxes (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  client_id INTEGER REFERENCES ul_clients(id) ON DELETE SET NULL,
  email TEXT NOT NULL, from_name TEXT, provider TEXT NOT NULL DEFAULT 'smtp',
  smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER DEFAULT 1, smtp_user TEXT, smtp_pass TEXT,
  imap_host TEXT, imap_port INTEGER, imap_secure INTEGER DEFAULT 1, imap_user TEXT, imap_pass TEXT,
  imap_last_uid INTEGER DEFAULT 0, imap_spam_last_uid INTEGER DEFAULT 0,
  daily_limit INTEGER DEFAULT 40, min_gap_minutes INTEGER DEFAULT 10, signature TEXT,
  status TEXT DEFAULT 'active', last_error TEXT, last_sent_at TEXT,
  warmup_enabled INTEGER DEFAULT 1, warmup_daily_target INTEGER DEFAULT 30, warmup_start_volume INTEGER DEFAULT 3,
  warmup_rampup INTEGER DEFAULT 2, warmup_reply_rate INTEGER DEFAULT 30, warmup_started_at TEXT,
  tags TEXT DEFAULT '[]', created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (workspace_id, email)
);
CREATE TABLE ul_lead_lists (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now'))
);
-- A lead is a person in one Outreach workspace: this row holds only what is specific to outreach. Email, names, title,
-- LinkedIn and company are stored once, on the people row. person_id is also the SIOS contact id.
CREATE TABLE ul_leads (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  list_id INTEGER REFERENCES ul_lead_lists(id) ON DELETE SET NULL,
  website TEXT, phone TEXT, location TEXT, custom TEXT DEFAULT '{}',
  status TEXT DEFAULT 'active', created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (workspace_id, person_id)
);
CREATE INDEX ul_idx_leads_person ON ul_leads (person_id);
-- Leads as Outreach reads them. Reads only: writes go through lib/leads.js, because a write can touch people and companies.
CREATE VIEW ul_leads_view AS
  SELECT l.id, l.workspace_id, l.person_id, l.person_id AS sios_contact_id, l.list_id,
    p.email, p.first_name, p.last_name, c.name AS company, p.title, l.website, p.linkedin_url AS linkedin, l.phone, l.location,
    l.custom, l.status, l.created_at
  FROM ul_leads l JOIN people p ON p.id = l.person_id LEFT JOIN companies c ON c.id = p.company_id;
CREATE TABLE ul_campaigns (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  client_id INTEGER REFERENCES ul_clients(id) ON DELETE SET NULL,
  name TEXT NOT NULL, status TEXT DEFAULT 'draft', timezone TEXT DEFAULT 'UTC',
  send_days TEXT DEFAULT '[1,2,3,4,5]', send_start TEXT DEFAULT '09:00', send_end TEXT DEFAULT '17:00',
  max_new_leads_per_day INTEGER DEFAULT 50, stop_on_reply INTEGER DEFAULT 1, track_opens INTEGER DEFAULT 1,
  track_clicks INTEGER DEFAULT 1, plain_text INTEGER DEFAULT 0, unsubscribe_link INTEGER DEFAULT 1,
  ai_categorize INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), started_at TEXT
);
CREATE TABLE ul_campaign_steps (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES ul_campaigns(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, delay_days INTEGER DEFAULT 2, variants TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE ul_campaign_mailboxes (
  campaign_id INTEGER NOT NULL REFERENCES ul_campaigns(id) ON DELETE CASCADE,
  mailbox_id INTEGER NOT NULL REFERENCES ul_mailboxes(id) ON DELETE CASCADE, PRIMARY KEY (campaign_id, mailbox_id)
);
CREATE TABLE ul_campaign_leads (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES ul_campaigns(id) ON DELETE CASCADE,
  lead_id INTEGER NOT NULL REFERENCES ul_leads(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'queued', current_step INTEGER DEFAULT 0, next_send_at TEXT,
  mailbox_id INTEGER REFERENCES ul_mailboxes(id) ON DELETE SET NULL, thread_message_id TEXT, thread_subject TEXT,
  created_at TEXT DEFAULT (datetime('now')), UNIQUE (campaign_id, lead_id)
);
CREATE INDEX ul_idx_cl_due ON ul_campaign_leads (status, next_send_at);
CREATE INDEX ul_idx_cl_lead ON ul_campaign_leads (lead_id);
CREATE TABLE ul_messages (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  campaign_id INTEGER REFERENCES ul_campaigns(id) ON DELETE SET NULL,
  lead_id INTEGER REFERENCES ul_leads(id) ON DELETE SET NULL,
  mailbox_id INTEGER REFERENCES ul_mailboxes(id) ON DELETE SET NULL,
  step_id INTEGER, variant_id TEXT, direction TEXT NOT NULL, message_id TEXT, in_reply_to TEXT,
  subject TEXT, body_html TEXT, body_text TEXT, from_addr TEXT, to_addr TEXT,
  sent_at TEXT DEFAULT (datetime('now')), opened_at TEXT, open_count INTEGER DEFAULT 0,
  clicked_at TEXT, click_count INTEGER DEFAULT 0, category TEXT, is_read INTEGER DEFAULT 0,
  is_archived INTEGER DEFAULT 0, assigned_to INTEGER, snooze_until TEXT, tracking_id TEXT UNIQUE
);
CREATE INDEX ul_idx_msg_mid ON ul_messages (message_id);
CREATE INDEX ul_idx_msg_lead ON ul_messages (lead_id, sent_at);
CREATE TABLE ul_events (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, campaign_id INTEGER, lead_id INTEGER,
  message_id INTEGER, type TEXT NOT NULL, meta TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX ul_idx_events_campaign ON ul_events (campaign_id, type);
CREATE INDEX ul_idx_events_ws ON ul_events (workspace_id, created_at);
CREATE INDEX ul_idx_events_lead ON ul_events (lead_id);
CREATE TABLE ul_warmup_messages (
  id INTEGER PRIMARY KEY, from_mailbox_id INTEGER REFERENCES ul_mailboxes(id) ON DELETE CASCADE,
  to_mailbox_id INTEGER REFERENCES ul_mailboxes(id) ON DELETE CASCADE, tag TEXT UNIQUE, message_id TEXT,
  sent_at TEXT DEFAULT (datetime('now')), landed TEXT, replied INTEGER DEFAULT 0
);
CREATE TABLE ul_deal_stages (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, position INTEGER NOT NULL, color TEXT DEFAULT '#64748b'
);
CREATE TABLE ul_deals (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES ul_workspaces(id) ON DELETE CASCADE,
  lead_id INTEGER REFERENCES ul_leads(id) ON DELETE CASCADE, stage_id INTEGER REFERENCES ul_deal_stages(id) ON DELETE SET NULL,
  title TEXT, value REAL DEFAULT 0, position INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_notes (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, lead_id INTEGER REFERENCES ul_leads(id) ON DELETE CASCADE,
  user_id INTEGER, body TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_tasks (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, lead_id INTEGER REFERENCES ul_leads(id) ON DELETE CASCADE,
  title TEXT NOT NULL, due_at TEXT, done INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_blocklist (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, value TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT DEFAULT (datetime('now')), UNIQUE (workspace_id, value)
);
CREATE TABLE ul_webhooks (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, url TEXT NOT NULL, events TEXT DEFAULT '["*"]',
  secret TEXT NOT NULL, active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_webhook_deliveries (
  id INTEGER PRIMARY KEY, webhook_id INTEGER REFERENCES ul_webhooks(id) ON DELETE CASCADE, event TEXT,
  status_code INTEGER, error TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_api_keys (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, user_id INTEGER, name TEXT, key_hash TEXT NOT NULL UNIQUE,
  prefix TEXT, created_at TEXT DEFAULT (datetime('now')), last_used_at TEXT
);
CREATE TABLE ul_calls (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, lead_id INTEGER REFERENCES ul_leads(id) ON DELETE SET NULL,
  phone TEXT, status TEXT, duration INTEGER DEFAULT 0, disposition TEXT, notes TEXT, transcript TEXT, summary TEXT,
  provider TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_prospects (
  id INTEGER PRIMARY KEY, first_name TEXT, last_name TEXT, title TEXT, seniority TEXT, department TEXT,
  company TEXT, domain TEXT, industry TEXT, employees INTEGER, country TEXT, city TEXT, email TEXT,
  email_verified INTEGER, phone TEXT, signals TEXT DEFAULT '[]'
);
CREATE TABLE ul_mailbox_orders (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL, provider TEXT, domain TEXT, mailbox_count INTEGER,
  names TEXT, status TEXT DEFAULT 'pending', created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ul_credits (
  workspace_id INTEGER PRIMARY KEY, prospect_credits INTEGER DEFAULT 0, emails_sent_total INTEGER DEFAULT 0
);

-- One row, once the data in UpscaleLeads' own file has been moved in. Its presence is what stops the move ever running twice.
CREATE TABLE ul_data_move (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  source TEXT NOT NULL,
  counts TEXT NOT NULL,
  moved_at TEXT NOT NULL
);
