-- Loam core schema. Every workspace-owned table carries workspace_id; services always filter on it.
-- Timestamps are ISO-8601 UTC strings. JSON columns hold TEXT validated by the service layer.

-- ---------------------------------------------------------------- identity & tenancy
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  email_verified_at TEXT,
  is_platform_admin INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}',
  disabled_at TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (provider, provider_user_id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,               -- sha256 of the session token
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip TEXT, user_agent TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                -- verify_email | reset_password | oauth_state
  token_hash TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL DEFAULT '{}',
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL DEFAULT 'free',
  data_credits REAL NOT NULL DEFAULT 0,
  action_credits REAL NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}',   -- timezone, budgets, retention, notification defaults, branding
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE memberships (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','editor','viewer')),
  team TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id);

CREATE TABLE invitations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('admin','editor','viewer')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

-- Third-party credentials (BYOK API keys, OAuth tokens, SMTP logins). secret_enc is AES-256-GCM.
CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  auth_type TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'unverified',  -- unverified | valid | invalid | expired
  last_verified_at TEXT,
  last_error TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX credentials_ws ON credentials(workspace_id, provider);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  actor_type TEXT NOT NULL,          -- user | api_key | system | workflow | agent
  actor_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX audit_ws ON audit_logs(workspace_id, created_at);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT,                      -- NULL = every member
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  read_by TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX notifications_ws ON notifications(workspace_id, created_at);

-- ---------------------------------------------------------------- files (object storage on local disk)
CREATE TABLE files (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'upload',  -- upload | export | report | backup
  created_by TEXT,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- workbooks & tables
CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE workbooks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE tables (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workbook_id TEXT NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  entity TEXT NOT NULL DEFAULT 'generic',      -- generic | people | companies | jobs
  settings TEXT NOT NULL DEFAULT '{}',         -- auto_run, row_limit, dedupe {column_id, keep}, ...
  row_count INTEGER NOT NULL DEFAULT 0,
  next_position REAL NOT NULL DEFAULT 1,
  position REAL NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX tables_wb ON tables(workbook_id);

CREATE TABLE columns (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data_type TEXT NOT NULL DEFAULT 'text',   -- text number date url email checkbox json select phone currency image
  kind TEXT NOT NULL DEFAULT 'input',       -- input formula enrichment waterfall ai agent http lookup function action field
  config TEXT NOT NULL DEFAULT '{}',
  position REAL NOT NULL,
  width INTEGER NOT NULL DEFAULT 200,
  hidden INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  auto_run INTEGER NOT NULL DEFAULT 0,
  parent_column_id TEXT REFERENCES columns(id) ON DELETE CASCADE,
  validation TEXT NOT NULL DEFAULT '{}',    -- required, regex, min/max, allowed values
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX columns_table ON columns(table_id, position);

-- data: {column_id: value}. cells: {column_id: {s: status, e: error, r: run_id, t: updated_at, p: provider}}
CREATE TABLE rows (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  position REAL NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  cells TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'manual',    -- manual import search webhook workflow signal api audience duplicate
  source_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX rows_table_pos ON rows(table_id, position);

CREATE TABLE views (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',        -- filter group, sorts, hidden columns, column order, search
  is_default INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Bulk runs of one or more columns over a row scope.
CREATE TABLE table_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  column_ids TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'running',   -- running | completed | cancelled | failed
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  estimated_credits REAL NOT NULL DEFAULT 0,
  spent_credits REAL NOT NULL DEFAULT 0,
  trigger TEXT NOT NULL DEFAULT 'manual',   -- manual | auto | schedule | workflow | api
  created_by TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX table_runs_table ON table_runs(table_id, created_at);

-- One execution of one cell (history + error inspection + waterfall attempts).
CREATE TABLE cell_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  row_id TEXT NOT NULL,
  column_id TEXT NOT NULL,
  table_run_id TEXT,
  status TEXT NOT NULL,                     -- queued running success no_result error skipped cancelled
  input TEXT NOT NULL DEFAULT '{}',
  output TEXT,
  error TEXT,
  provider TEXT,
  attempts TEXT NOT NULL DEFAULT '[]',
  data_credits REAL NOT NULL DEFAULT 0,
  action_credits REAL NOT NULL DEFAULT 0,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX cell_runs_cell ON cell_runs(table_id, row_id, column_id, created_at);
CREATE INDEX cell_runs_ws ON cell_runs(workspace_id, created_at);

-- Server-side undo/redo log per table.
CREATE TABLE table_ops (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  user_id TEXT,
  label TEXT NOT NULL,
  forward TEXT NOT NULL,
  inverse TEXT NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX table_ops_table ON table_ops(table_id, created_at);

-- Inbound webhook endpoints (table sources, workflow triggers, reply ingestion).
CREATE TABLE webhook_endpoints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,                -- table | workflow | inbound_email
  target_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  secret TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  request_count INTEGER NOT NULL DEFAULT 0,
  last_received_at TEXT,
  created_at TEXT NOT NULL
);

-- Outbound webhook subscriptions (platform events → customer URLs).
CREATE TABLE webhook_subscriptions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '[]',
  secret TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | delivered | failed
  response_status INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT
);

-- ---------------------------------------------------------------- discovery
CREATE TABLE saved_searches (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  entity TEXT NOT NULL,                     -- companies | people | jobs
  source TEXT NOT NULL,
  filters TEXT NOT NULL DEFAULT '{}',
  last_result_count INTEGER,
  last_run_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- provider accounting
CREATE TABLE provider_calls (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  status TEXT NOT NULL,                     -- found | not_found | error | rate_limited
  key_source TEXT NOT NULL,                 -- workspace | platform | none
  data_credits REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  http_status INTEGER,
  error TEXT,
  ref_type TEXT, ref_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX provider_calls_ws ON provider_calls(workspace_id, created_at);

-- ---------------------------------------------------------------- AI agents & assistant
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'research',    -- research | classifier | writer | scorer
  config TEXT NOT NULL DEFAULT '{}',        -- provider, model, instructions, output_fields, tools, max_steps
  version INTEGER NOT NULL DEFAULT 1,
  published_config TEXT,
  published_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  agent_id TEXT,
  context TEXT NOT NULL,                    -- test | table | workflow | assistant | account_agent
  context_ref TEXT,
  input TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,                     -- running | success | error
  output TEXT,
  sources TEXT NOT NULL DEFAULT '[]',
  confidence REAL,
  steps TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX agent_runs_agent ON agent_runs(agent_id, started_at);

CREATE TABLE assistant_threads (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'New conversation',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES assistant_threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                       -- user | assistant | tool
  content TEXT NOT NULL,                    -- JSON: provider-neutral message parts
  created_at TEXT NOT NULL
);
-- High-impact assistant actions wait here for explicit approval.
CREATE TABLE assistant_actions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES assistant_threads(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  preview TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected | executed | failed
  result TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE knowledge_docs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'note',        -- note | methodology | icp | persona | playbook
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- reusable functions
CREATE TABLE functions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  draft TEXT NOT NULL DEFAULT '{}',         -- {inputs, steps, outputs}
  published_version INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE function_versions (
  id TEXT PRIMARY KEY,
  function_id TEXT NOT NULL REFERENCES functions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  definition TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (function_id, version)
);

-- ---------------------------------------------------------------- workflows
CREATE TABLE workflows (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',     -- draft | active | paused
  graph TEXT NOT NULL DEFAULT '{"nodes":[],"edges":[]}',
  published_graph TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}',      -- max_concurrency, on_error, timeout
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE workflow_versions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  graph TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  graph TEXT NOT NULL,
  trigger_type TEXT NOT NULL,
  trigger_data TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,                     -- queued running waiting paused succeeded failed cancelled
  context TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  parent_run_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX workflow_runs_wf ON workflow_runs(workflow_id, started_at);
CREATE TABLE workflow_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  status TEXT NOT NULL,                     -- queued running succeeded failed skipped waiting
  input TEXT,
  output TEXT,
  error TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  logs TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX workflow_steps_run ON workflow_steps(run_id, created_at);

-- ---------------------------------------------------------------- unified records & audiences
CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain TEXT,
  name TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',
  sources TEXT NOT NULL DEFAULT '[]',
  external_ids TEXT NOT NULL DEFAULT '{}',  -- {hubspot: id, salesforce: id, ...}
  owner_user_id TEXT,
  score REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX companies_domain ON companies(workspace_id, domain) WHERE domain IS NOT NULL;

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  email TEXT COLLATE NOCASE,
  linkedin_url TEXT,
  full_name TEXT NOT NULL DEFAULT '',
  first_name TEXT, last_name TEXT,
  title TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  sources TEXT NOT NULL DEFAULT '[]',
  external_ids TEXT NOT NULL DEFAULT '{}',
  owner_user_id TEXT,
  score REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX people_email ON people(workspace_id, email) WHERE email IS NOT NULL;
CREATE INDEX people_linkedin ON people(workspace_id, linkedin_url);
CREATE INDEX people_company ON people(company_id);

CREATE TABLE custom_fields (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity TEXT NOT NULL,                     -- people | companies
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  data_type TEXT NOT NULL DEFAULT 'text',
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, entity, key)
);

CREATE TABLE audiences (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  entity TEXT NOT NULL,                     -- people | companies
  filter TEXT NOT NULL DEFAULT '{"op":"and","rules":[]}',
  is_dynamic INTEGER NOT NULL DEFAULT 1,
  member_count INTEGER NOT NULL DEFAULT 0,
  refreshed_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE audience_members (
  audience_id TEXT NOT NULL REFERENCES audiences(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  manual INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  PRIMARY KEY (audience_id, entity_id)
);

-- Timeline for people/companies: signals, enrichments, outreach, agent decisions, CRM syncs.
CREATE TABLE record_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  actor_type TEXT, actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX record_events_entity ON record_events(entity_type, entity_id, created_at);

-- ---------------------------------------------------------------- signals
CREATE TABLE signal_monitors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  target_type TEXT NOT NULL,                -- audience | companies | people | table
  target_id TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  actions TEXT NOT NULL DEFAULT '[]',       -- [{type: notify|slack|add_to_table|run_workflow|account_agent, ...}]
  interval_minutes INTEGER NOT NULL DEFAULT 1440,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE signal_snapshots (
  monitor_id TEXT NOT NULL REFERENCES signal_monitors(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  key TEXT NOT NULL,
  hash TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  captured_at TEXT NOT NULL,
  PRIMARY KEY (monitor_id, entity_id, key)
);
CREATE TABLE signal_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  monitor_id TEXT REFERENCES signal_monitors(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  title TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  source_url TEXT,
  dedupe_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',       -- new | acknowledged | actioned | dismissed
  detected_at TEXT NOT NULL,
  UNIQUE (workspace_id, dedupe_key)
);
CREATE INDEX signal_events_ws ON signal_events(workspace_id, detected_at);

-- Web intent: page views from the workspace's own tracked sites.
CREATE TABLE web_visits (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  site_key TEXT NOT NULL,
  url TEXT, referrer TEXT, ip_hash TEXT, ip_prefix TEXT, user_agent TEXT,
  company_domain TEXT,
  resolved_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX web_visits_ws ON web_visits(workspace_id, created_at);

-- ---------------------------------------------------------------- account agents
CREATE TABLE account_agent_programs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  audience_id TEXT,
  instructions TEXT NOT NULL DEFAULT '',
  allowed_actions TEXT NOT NULL DEFAULT '[]',
  config TEXT NOT NULL DEFAULT '{}',        -- provider/model, run_on_signal, cadence
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE account_agent_states (
  program_id TEXT NOT NULL REFERENCES account_agent_programs(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  memory TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  recommendation TEXT,
  priority TEXT,
  last_run_at TEXT,
  PRIMARY KEY (program_id, company_id)
);
CREATE TABLE account_agent_decisions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES account_agent_programs(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL,
  agent_run_id TEXT,
  trigger TEXT NOT NULL,
  decision TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  actions TEXT NOT NULL DEFAULT '[]',       -- [{type, args, status, result}]
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- sequencer
CREATE TABLE sender_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  display_name TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL,                   -- smtp | gmail | microsoft | dev_sink
  credential_id TEXT REFERENCES credentials(id) ON DELETE SET NULL,
  daily_limit INTEGER NOT NULL DEFAULT 50,
  min_interval_seconds INTEGER NOT NULL DEFAULT 120,
  signature TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',    -- active | paused | error
  last_error TEXT,
  sent_today INTEGER NOT NULL DEFAULT 0,
  sent_today_date TEXT,
  last_sent_at TEXT,
  imap_cursor TEXT,
  health TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, email)
);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',     -- draft | active | paused | completed | archived
  source_type TEXT,                         -- audience | table | manual
  source_id TEXT,
  settings TEXT NOT NULL DEFAULT '{}',
  sender_ids TEXT NOT NULL DEFAULT '[]',
  launched_at TEXT,
  launched_by TEXT,
  launch_confirmation TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE campaign_steps (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  delay_days REAL NOT NULL DEFAULT 0,
  variants TEXT NOT NULL DEFAULT '[]',      -- [{id, subject, body, weight}]
  same_thread INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE campaign_enrollments (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  person_id TEXT,
  email TEXT NOT NULL COLLATE NOCASE,
  merge TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',    -- active completed replied bounced unsubscribed paused failed suppressed
  step_index INTEGER NOT NULL DEFAULT 0,
  next_send_at TEXT,
  sender_id TEXT,
  variant_map TEXT NOT NULL DEFAULT '{}',
  thread_message_id TEXT,
  last_error TEXT,
  enrolled_at TEXT NOT NULL,
  UNIQUE (campaign_id, email)
);
CREATE INDEX enrollments_due ON campaign_enrollments(status, next_send_at);

CREATE TABLE email_messages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  campaign_id TEXT,
  enrollment_id TEXT,
  step_id TEXT,
  variant_id TEXT,
  sender_id TEXT,
  direction TEXT NOT NULL,                  -- out | in
  from_email TEXT, to_email TEXT,
  subject TEXT, body_html TEXT, body_text TEXT,
  message_id TEXT,
  in_reply_to TEXT,
  status TEXT NOT NULL,                     -- queued sent failed bounced received
  classification TEXT,                      -- for inbound: reply | bounce | auto_reply | unsubscribe
  error TEXT,
  opened_at TEXT, clicked_at TEXT, replied_at TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX email_messages_mid ON email_messages(message_id);
CREATE INDEX email_messages_campaign ON email_messages(campaign_id, created_at);

CREATE TABLE email_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  message_id TEXT,
  campaign_id TEXT,
  enrollment_id TEXT,
  type TEXT NOT NULL,                       -- sent open click reply bounce unsubscribe complaint
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX email_events_campaign ON email_events(campaign_id, type);

CREATE TABLE suppressions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  value TEXT NOT NULL COLLATE NOCASE,       -- email address or @domain
  reason TEXT NOT NULL,                     -- unsubscribe | bounce | complaint | manual
  source TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, value)
);

-- Local development mail sink (captured SMTP messages; never leaves the machine).
CREATE TABLE dev_mailbox (
  id TEXT PRIMARY KEY,
  envelope_from TEXT, envelope_to TEXT,
  subject TEXT, message_id TEXT, in_reply_to TEXT,
  headers TEXT NOT NULL DEFAULT '{}',
  text TEXT, html TEXT, raw TEXT,
  received_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- integrations
CREATE TABLE integration_syncs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  direction TEXT NOT NULL,                  -- import | export | two_way
  object TEXT NOT NULL,                     -- contacts | companies
  target_type TEXT NOT NULL,                -- audience_people | audience_companies | table
  target_id TEXT,
  mapping TEXT NOT NULL DEFAULT '[]',       -- [{local, remote, direction}]
  options TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  cursor TEXT,
  last_run_at TEXT,
  last_status TEXT,
  last_stats TEXT NOT NULL DEFAULT '{}',
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE integration_logs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  credential_id TEXT,
  sync_id TEXT,
  level TEXT NOT NULL,                      -- info | warn | error
  message TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX integration_logs_ws ON integration_logs(workspace_id, created_at);

-- Workspace-defined HTTP providers (the integration SDK's no-code form).
CREATE TABLE custom_providers (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,                 -- {auth, base_url, operations:[{id,label,method,path,query,body,outputs}]}
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- billing
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  status TEXT NOT NULL,                     -- active | trialing | past_due | canceled
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  pending_plan_id TEXT,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE credit_ledger (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  bucket TEXT NOT NULL,                     -- data | actions
  delta REAL NOT NULL,
  balance_after REAL NOT NULL,
  reason TEXT NOT NULL,                     -- plan_grant topup spend refund adjustment reset
  ref_type TEXT, ref_id TEXT,
  provider TEXT,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX credit_ledger_ws ON credit_ledger(workspace_id, created_at);
CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,                     -- open | paid | void
  currency TEXT NOT NULL DEFAULT 'usd',
  amount_cents INTEGER NOT NULL,
  lines TEXT NOT NULL DEFAULT '[]',
  period_start TEXT, period_end TEXT,
  provider TEXT NOT NULL DEFAULT 'manual',  -- manual | stripe
  provider_ref TEXT,
  hosted_url TEXT,
  created_at TEXT NOT NULL,
  paid_at TEXT
);
CREATE TABLE billing_events (
  id TEXT PRIMARY KEY,                      -- provider event id (idempotency)
  provider TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  processed_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- platform: jobs, schedules, search, templates
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  queue TEXT NOT NULL DEFAULT 'default',
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued',    -- queued running succeeded failed dead cancelled
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_at TEXT NOT NULL,
  locked_by TEXT,
  locked_until TEXT,
  group_key TEXT,
  dedupe_key TEXT,
  last_error TEXT,
  result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX jobs_due ON jobs(status, run_at, priority);
CREATE UNIQUE INDEX jobs_dedupe ON jobs(dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued','running');

CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                       -- table_run | workflow | integration_sync | account_agent | report
  target_id TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  payload TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  next_run_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX schedules_due ON schedules(enabled, next_run_at);

CREATE VIRTUAL TABLE search_index USING fts5(
  workspace_id UNINDEXED, entity_type UNINDEXED, entity_id UNINDEXED, title, body, link UNINDEXED,
  tokenize = 'porter unicode61'
);

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,                        -- NULL = built-in / marketplace
  kind TEXT NOT NULL,                       -- table | workflow | agent | function | campaign
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'General',
  definition TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  installs INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL
);

-- Cross-process realtime relay (used when the worker runs in its own process).
CREATE TABLE realtime_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE request_metrics (
  bucket TEXT NOT NULL,                     -- minute bucket ISO
  route TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL DEFAULT 0,
  max_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, route)
);
