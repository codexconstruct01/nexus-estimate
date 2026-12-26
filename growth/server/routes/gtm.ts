// Workflows, signals, account agents, sequencer and integrations (syncs, ads, warehouses, webhooks, OAuth connect).
import { Router } from 'express5';
import { z } from 'zod';
import { h, parse, route, badRequest, notFound, paging } from '../lib/http.ts';
import { workspace, actor } from '../lib/auth.ts';
import { audit } from '../lib/audit.ts';
import { signToken } from '../lib/crypto.ts';
import { config } from '../config.ts';
import { one, all, run, parseJson } from '../db/index.ts';
import { filterGroupSchema } from '../lib/filters.ts';
import * as W from '../services/workflows.ts';
import * as S from '../services/signals.ts';
import * as AA from '../services/account_agents.ts';
import * as Q from '../services/sequencer.ts';
import * as I from '../services/integrations.ts';
import { OAUTH_MAILBOX } from '../providers/mailbox.ts';

export const gtmRouter = Router({ mergeParams: true });
const P = '/api/w/{ws}';
const tag = (t: string) => ({ tag: t, prefix: P });
const id = (req: any) => String(req.params.id);

// ------------------------------------------------------------------------------------------------ workflows

const graphSchema = z.object({ nodes: z.array(z.object({ id: z.string().min(1).max(60), type: z.string(), position: z.object({ x: z.number(), y: z.number() }).optional(), data: z.object({ label: z.string().max(120).optional(), config: z.record(z.string(), z.any()).default({}), retry: z.object({ max_attempts: z.number().int().min(1).max(10).optional(), backoff_seconds: z.number().min(1).max(3600).optional() }).optional(), continue_on_error: z.boolean().optional() }) })).max(200), edges: z.array(z.object({ id: z.string(), source: z.string(), target: z.string(), sourceHandle: z.string().nullable().optional() })).max(400) });
const wfBody = z.object({ name: z.string().min(1).max(120), description: z.string().max(2000).optional(), graph: graphSchema.optional(), settings: z.object({ max_concurrent_runs: z.number().int().min(0).max(1000).optional() }).optional(), template_id: z.string().optional() });

route(gtmRouter, 'get', '/workflows', { ...tag('Workflows'), summary: 'List workflows with run stats' }, workspace('viewer'), h((req) => W.listWorkflows(req.ws!.id)));
route(gtmRouter, 'get', '/workflows/node-types', { ...tag('Workflows'), summary: 'Available trigger and step types' }, workspace('viewer'), h(() => W.NODE_TYPES));
route(gtmRouter, 'get', '/workflows/templates', { ...tag('Workflows'), summary: 'Workflow templates' }, workspace('viewer'), h(() => W.WORKFLOW_TEMPLATES));
route(gtmRouter, 'post', '/workflows', { ...tag('Workflows'), summary: 'Create a workflow (optionally from a template)', body: wfBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(wfBody, req.body);
  const tpl = b.template_id ? W.WORKFLOW_TEMPLATES.find((t) => t.id === b.template_id) : null;
  if (b.template_id && !tpl) throw notFound('Template');
  res.status(201);
  return W.createWorkflow(req.ws!.id, { name: b.name, description: b.description ?? tpl?.description, graph: (b.graph as any) ?? (tpl ? structuredClone(tpl.graph) : undefined), settings: b.settings }, req.auth!.userId);
}));
route(gtmRouter, 'get', '/workflows/:id', { ...tag('Workflows'), summary: 'Workflow with draft and published graph' }, workspace('viewer'), h((req) => W.getWorkflow(req.ws!.id, id(req))));
route(gtmRouter, 'get', '/workflows/:id/versions/:version', { ...tag('Workflows'), summary: 'A published version with its graph' }, workspace('viewer'), h((req) => W.getWorkflowVersion(req.ws!.id, id(req), Number(req.params.version))));
route(gtmRouter, 'post', '/workflows/:id/versions/:version/restore', { ...tag('Workflows'), summary: 'Copy a published version into the draft (publish to make it live)', minRole: 'editor' }, workspace('editor'), h((req) => W.restoreWorkflowVersion(req.ws!.id, id(req), Number(req.params.version))));
route(gtmRouter, 'put', '/workflows/:id', { ...tag('Workflows'), summary: 'Save the draft graph and settings', body: wfBody.partial(), minRole: 'editor' }, workspace('editor'), h((req) => W.saveWorkflow(req.ws!.id, id(req), parse(wfBody.partial(), req.body) as any)));
route(gtmRouter, 'delete', '/workflows/:id', { ...tag('Workflows'), summary: 'Delete a workflow', minRole: 'editor' }, workspace('editor'), h((req) => {
  W.deleteWorkflow(req.ws!.id, id(req));
  return { ok: true };
}));
route(gtmRouter, 'post', '/workflows/:id/publish', { ...tag('Workflows'), summary: 'Validate and publish the draft as a new version', minRole: 'editor' }, workspace('editor'), h((req) => {
  const w = W.publishWorkflow(req.ws!.id, id(req), req.auth!.userId);
  audit(req.ws!.id, actor(req), 'workflow.published', { type: 'workflow', id: w.id }, { version: w.version }, req.ip);
  return w;
}));
route(gtmRouter, 'post', '/workflows/:id/status', { ...tag('Workflows'), summary: 'Activate, pause or return to draft', body: z.object({ status: z.enum(['active', 'paused', 'draft']) }), minRole: 'editor' }, workspace('editor'), h((req) => W.setStatus(req.ws!.id, id(req), parse(z.object({ status: z.enum(['active', 'paused', 'draft']) }), req.body).status, req.auth!.userId)));
route(gtmRouter, 'post', '/workflows/:id/run', { ...tag('Workflows'), summary: 'Run now (manual trigger) or as a test of the draft', body: z.object({ data: z.record(z.string(), z.any()).default({}), test: z.boolean().default(false) }), minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(z.object({ data: z.record(z.string(), z.any()).default({}), test: z.boolean().default(false) }), req.body ?? {});
  res.status(202);
  return W.startWorkflowRun(req.ws!.id, id(req), { type: 'manual', data: b.data }, { test: b.test, userId: req.auth!.userId });
}));
route(gtmRouter, 'post', '/workflows/:id/nodes/:node/test', { ...tag('Workflows'), summary: 'Execute one step against sample context (performs the step)', minRole: 'editor' }, workspace('editor'), h((req) => W.testNode(req.ws!.id, id(req), String(req.params.node), req.body ?? {})));
route(gtmRouter, 'get', '/workflows/:id/runs', { ...tag('Workflows'), summary: 'Run history' }, workspace('viewer'), h((req) => W.listRuns(req.ws!.id, id(req), { status: req.query.status ? String(req.query.status) : undefined, limit: Number(req.query.limit) || 50 })));
route(gtmRouter, 'get', '/workflow-runs/:id', { ...tag('Workflows'), summary: 'Run detail with step inputs, outputs, logs and errors' }, workspace('viewer'), h((req) => W.getRun(req.ws!.id, id(req))));
route(gtmRouter, 'post', '/workflow-runs/:id/:action', { ...tag('Workflows'), summary: 'Cancel, pause, resume or retry a run', minRole: 'editor' }, workspace('editor'), h((req) => {
  const a = String(req.params.action);
  if (a === 'cancel') return W.cancelRun(req.ws!.id, id(req));
  if (a === 'pause') return W.pauseRun(req.ws!.id, id(req));
  if (a === 'resume') return W.resumeRun(req.ws!.id, id(req));
  if (a === 'retry') return W.retryRun(req.ws!.id, id(req));
  throw badRequest('Unknown action');
}));

// ------------------------------------------------------------------------------------------------ signals

route(gtmRouter, 'get', '/signals/types', { ...tag('Signals'), summary: 'Signal types, sources and requirements' }, workspace('viewer'), h(() => S.SIGNAL_TYPES));
route(gtmRouter, 'get', '/signals/monitors', { ...tag('Signals'), summary: 'Monitors' }, workspace('viewer'), h((req) => S.listMonitors(req.ws!.id)));
const monBody = z.object({
  name: z.string().min(1).max(120),
  type: z.string(),
  target_type: z.enum(['audience', 'companies', 'people', 'table']),
  target_id: z.string().nullable().optional(),
  config: z.record(z.string(), z.any()).default({}),
  actions: z.array(z.object({ type: z.enum(['notify', 'slack', 'add_to_table', 'account_agent', 'webhook']) }).passthrough()).max(10).default([]),
  interval_minutes: z.number().int().min(15).max(43_200).default(1440),
  enabled: z.boolean().optional(),
});
route(gtmRouter, 'post', '/signals/monitors', { ...tag('Signals'), summary: 'Create a monitor', body: monBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  res.status(201);
  return S.saveMonitor(req.ws!.id, parse(monBody, req.body), req.auth!.userId);
}));
route(gtmRouter, 'put', '/signals/monitors/:id', { ...tag('Signals'), summary: 'Update a monitor', body: monBody, minRole: 'editor' }, workspace('editor'), h((req) => S.saveMonitor(req.ws!.id, { ...parse(monBody, req.body), id: id(req) }, req.auth!.userId)));
route(gtmRouter, 'delete', '/signals/monitors/:id', { ...tag('Signals'), summary: 'Delete a monitor', minRole: 'editor' }, workspace('editor'), h((req) => {
  S.deleteMonitor(req.ws!.id, id(req));
  return { ok: true };
}));
route(gtmRouter, 'post', '/signals/monitors/:id/run', { ...tag('Signals'), summary: 'Check now', minRole: 'editor' }, workspace('editor'), h((req) => S.runMonitorNow(req.ws!.id, id(req))));
route(gtmRouter, 'get', '/signals/events', { ...tag('Signals'), summary: 'Signal feed (filter by monitor, type, status, entity)' }, workspace('viewer'), h((req) => S.listEvents(req.ws!.id, { monitor_id: req.query.monitor_id as string, type: req.query.type as string, status: req.query.status as string, entity_id: req.query.entity_id as string, ...paging(req.query) })));
route(gtmRouter, 'post', '/signals/events/:id/status', { ...tag('Signals'), summary: 'Acknowledge, action or dismiss a signal', minRole: 'editor' }, workspace('editor'), h((req) => S.setEventStatus(req.ws!.id, id(req), String(req.body?.status))));
route(gtmRouter, 'get', '/signals/web-intent', { ...tag('Signals'), summary: 'Web intent settings, snippet and stats' }, workspace('viewer'), h((req) => {
  const s = S.webIntentSettings(req.ws!.id);
  return { settings: s, snippet: s ? `<script async src="${config.publicUrl}/t/${s.site_key}.js"></script>` : null, stats: S.webIntentStats(req.ws!.id) };
}));
route(gtmRouter, 'post', '/signals/web-intent', { ...tag('Signals'), summary: 'Enable web intent for your own site(s)', body: z.object({ allowed_hosts: z.array(z.string().min(3)).min(1).max(20), create_companies: z.boolean().optional() }), minRole: 'admin' }, workspace('admin'), h((req) => S.enableWebIntent(req.ws!.id, parse(z.object({ allowed_hosts: z.array(z.string().min(3)).min(1).max(20), create_companies: z.boolean().optional() }), req.body))));
route(gtmRouter, 'delete', '/signals/web-intent', { ...tag('Signals'), summary: 'Turn off web intent (the tracking script stops collecting; history is kept)', minRole: 'admin' }, workspace('admin'), h((req) => S.disableWebIntent(req.ws!.id)));

// ------------------------------------------------------------------------------------------------ account agents

route(gtmRouter, 'get', '/account-agents', { ...tag('Account agents'), summary: 'Account agent programs' }, workspace('viewer'), h((req) => ({ programs: AA.listPrograms(req.ws!.id), actions: AA.ACTIONS })));
const aaBody = z.object({ name: z.string().min(1).max(120), audience_id: z.string().nullable().optional(), instructions: z.string().max(20_000).default(''), allowed_actions: z.array(z.string()).default(['update_fields', 'add_note', 'notify_owner']), config: z.object({ provider: z.string().nullable().optional(), model: z.string().nullable().optional(), schedule: z.string().nullable().optional(), timezone: z.string().optional(), run_on_signal: z.boolean().optional(), require_approval: z.boolean().optional(), auto_execute: z.array(z.string()).optional(), max_steps: z.number().int().min(1).max(15).optional(), fields: z.array(z.object({ key: z.string(), type: z.enum(['string', 'number', 'boolean']), description: z.string().optional(), enum: z.array(z.string()).optional() })).max(30).optional() }).default({}), enabled: z.boolean().optional() });
route(gtmRouter, 'post', '/account-agents', { ...tag('Account agents'), summary: 'Create an account agent program', body: aaBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  res.status(201);
  return AA.saveProgram(req.ws!.id, parse(aaBody, req.body), req.auth!.userId);
}));
route(gtmRouter, 'get', '/account-agents/:id', { ...tag('Account agents'), summary: 'Program with account states and recent decisions' }, workspace('viewer'), h((req) => ({ ...AA.getProgram(req.ws!.id, id(req)), states: AA.listStates(req.ws!.id, id(req)), decisions: AA.listDecisions(req.ws!.id, id(req), { limit: 100 }) })));
route(gtmRouter, 'put', '/account-agents/:id', { ...tag('Account agents'), summary: 'Update a program', body: aaBody, minRole: 'editor' }, workspace('editor'), h((req) => AA.saveProgram(req.ws!.id, { ...parse(aaBody, req.body), id: id(req) }, req.auth!.userId)));
route(gtmRouter, 'delete', '/account-agents/:id', { ...tag('Account agents'), summary: 'Delete a program', minRole: 'editor' }, workspace('editor'), h((req) => {
  AA.deleteProgram(req.ws!.id, id(req));
  return { ok: true };
}));
route(gtmRouter, 'post', '/account-agents/:id/run', { ...tag('Account agents'), summary: 'Run for all accounts or chosen ones', body: z.object({ company_ids: z.array(z.string()).optional() }), minRole: 'editor' }, workspace('editor'), h((req) => AA.runProgram(req.ws!.id, id(req), 'manual', req.body?.company_ids)));
route(gtmRouter, 'post', '/account-agents/:id/accounts/:company/run', { ...tag('Account agents'), summary: 'Run one account now and return the decision', minRole: 'editor' }, workspace('editor'), h((req) => AA.runAccount(req.ws!.id, id(req), String(req.params.company), 'manual')));
route(gtmRouter, 'get', '/account-agents/:id/decisions', { ...tag('Account agents'), summary: 'Decisions (filter pending approval)' }, workspace('viewer'), h((req) => AA.listDecisions(req.ws!.id, id(req), { pending: req.query.pending === 'true', company_id: req.query.company_id as string })));
route(gtmRouter, 'get', '/account-agent-decisions/:id', { ...tag('Account agents'), summary: 'One decision with its proposed actions and approval state' }, workspace('viewer'), h((req) => AA.getDecision(req.ws!.id, id(req))));
route(gtmRouter, 'post', '/account-agent-decisions/:id/actions/:index', { ...tag('Account agents'), summary: 'Approve or reject a proposed action', body: z.object({ approve: z.boolean() }), minRole: 'editor' }, workspace('editor'), h((req) => AA.decideAction(req.ws!.id, id(req), Number(req.params.index), !!req.body?.approve, req.auth!.userId!)));

// ------------------------------------------------------------------------------------------------ sequencer

route(gtmRouter, 'get', '/sequencer/senders', { ...tag('Sequencer'), summary: 'Sender accounts' }, workspace('viewer'), h((req) => Q.listSenders(req.ws!.id)));
const senderBody = z.object({ email: z.string().email(), display_name: z.string().max(120).optional(), provider: z.enum(['smtp', 'gmail', 'microsoft365', 'dev_sink']), credential_id: z.string().nullable().optional(), daily_limit: z.number().int().min(1).max(2000).optional(), min_interval_seconds: z.number().int().min(1).max(3600).optional(), signature: z.string().max(5000).optional() });
route(gtmRouter, 'post', '/sequencer/senders', { ...tag('Sequencer'), summary: 'Add a sender account', body: senderBody, minRole: 'editor' }, workspace('editor'), h(async (req, res) => {
  const s = Q.saveSender(req.ws!.id, parse(senderBody, req.body));
  res.status(201);
  return Q.verifySender(req.ws!.id, s.id);
}));
route(gtmRouter, 'put', '/sequencer/senders/:id', { ...tag('Sequencer'), summary: 'Update a sender', body: senderBody.partial(), minRole: 'editor' }, workspace('editor'), h((req) => Q.saveSender(req.ws!.id, { ...Q.getSender(req.ws!.id, id(req)), ...parse(senderBody.partial(), req.body), id: id(req) })));
route(gtmRouter, 'post', '/sequencer/senders/:id/verify', { ...tag('Sequencer'), summary: 'Verify SMTP login and sender domain DNS (SPF/DMARC/MX)', minRole: 'editor' }, workspace('editor'), h((req) => Q.verifySender(req.ws!.id, id(req))));
route(gtmRouter, 'post', '/sequencer/senders/:id/status', { ...tag('Sequencer'), summary: 'Pause or reactivate a sender', minRole: 'editor' }, workspace('editor'), h((req) => {
  const status = req.body?.status === 'paused' ? 'paused' : 'active';
  run('UPDATE sender_accounts SET status = ?, last_error = NULL WHERE id = ? AND workspace_id = ?', status, id(req), req.ws!.id);
  return Q.getSender(req.ws!.id, id(req));
}));
route(gtmRouter, 'delete', '/sequencer/senders/:id', { ...tag('Sequencer'), summary: 'Remove a sender', minRole: 'editor' }, workspace('editor'), h((req) => {
  if (!run('DELETE FROM sender_accounts WHERE id = ? AND workspace_id = ?', id(req), req.ws!.id).changes) throw notFound('Sender');
  return { ok: true };
}));
route(gtmRouter, 'get', '/sequencer/oauth/:provider/start', { ...tag('Sequencer'), summary: 'Connect a Gmail or Microsoft mailbox via OAuth', minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const o = OAUTH_MAILBOX[String(req.params.provider)];
  if (!o) throw badRequest('Unknown mailbox provider');
  const c = o.client();
  if (!c.id || !c.secret) throw badRequest(`${req.params.provider} OAuth is not configured on this server`);
  const u = new URL(o.authorize);
  u.searchParams.set('client_id', c.id);
  u.searchParams.set('redirect_uri', `${config.publicUrl}/oauth/mailbox/${req.params.provider}/callback`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', o.scope);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('state', signToken({ ws: req.ws!.id, u: req.auth!.userId, p: req.params.provider }, 600));
  res.redirect(u.toString());
}));

const campBody = z.object({
  name: z.string().min(1).max(120),
  settings: z.object({ timezone: z.string().optional(), days: z.array(z.number().int().min(0).max(6)).optional(), start_hour: z.number().int().min(0).max(23).optional(), end_hour: z.number().int().min(1).max(24).optional(), daily_limit: z.number().int().min(1).max(10_000).optional(), stop_on_reply: z.boolean().optional(), stop_on_company_reply: z.boolean().optional(), track_opens: z.boolean().optional(), track_clicks: z.boolean().optional(), physical_address: z.string().max(300).optional(), ai_snippets: z.array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]*$/), prompt: z.string().max(4000) })).max(5).optional() }).optional(),
  sender_ids: z.array(z.string()).max(50).optional(),
  steps: z.array(z.object({ delay_days: z.number().min(0).max(30).optional(), same_thread: z.boolean().optional(), variants: z.array(z.object({ id: z.string().optional(), subject: z.string().max(300).optional(), body: z.string().max(40_000), weight: z.number().min(0).max(100).optional() })).min(1).max(4) })).max(8).optional(),
});
route(gtmRouter, 'get', '/sequencer/campaigns', { ...tag('Sequencer'), summary: 'Campaigns with headline stats' }, workspace('viewer'), h((req) => Q.listCampaigns(req.ws!.id)));
route(gtmRouter, 'post', '/sequencer/campaigns', { ...tag('Sequencer'), summary: 'Create a campaign (draft)', body: campBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  res.status(201);
  return Q.saveCampaign(req.ws!.id, parse(campBody, req.body), req.auth!.userId);
}));
route(gtmRouter, 'get', '/sequencer/campaigns/:id', { ...tag('Sequencer'), summary: 'Campaign with steps, analytics and launch readiness' }, workspace('viewer'), h((req) => ({ ...Q.getCampaign(req.ws!.id, id(req)), analytics: Q.campaignAnalytics(req.ws!.id, id(req)), readiness: Q.launchCheck(req.ws!.id, id(req)) })));
route(gtmRouter, 'put', '/sequencer/campaigns/:id', { ...tag('Sequencer'), summary: 'Update a draft or paused campaign', body: campBody.partial(), minRole: 'editor' }, workspace('editor'), h((req) => {
  const cur = Q.getCampaign(req.ws!.id, id(req));
  const b = parse(campBody.partial(), req.body);
  return Q.saveCampaign(req.ws!.id, { id: id(req), name: b.name ?? cur.name, settings: { ...cur.settings, ...(b.settings ?? {}) }, sender_ids: b.sender_ids ?? cur.sender_ids, steps: b.steps }, req.auth!.userId);
}));
route(gtmRouter, 'post', '/sequencer/campaigns/:id/enroll', { ...tag('Sequencer'), summary: 'Enroll from an audience, a table, or a list of contacts', minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = req.body ?? {};
  if (b.source) return Q.enrollFromSource(req.ws!.id, id(req), b.source);
  if (Array.isArray(b.contacts)) return Q.enrollContacts(req.ws!.id, id(req), b.contacts);
  throw badRequest('Provide source {type, id} or contacts [{email, merge}]');
}));
route(gtmRouter, 'get', '/sequencer/campaigns/:id/enrollments', { ...tag('Sequencer'), summary: 'Enrollments' }, workspace('viewer'), h((req, res) => {
  const r = Q.listEnrollments(req.ws!.id, id(req), { status: req.query.status as string, ...paging(req.query, 100, 1000) });
  res.setHeader('x-total-count', String(r.total));
  return r.rows;
}));
route(gtmRouter, 'get', '/sequencer/campaigns/:id/preview', { ...tag('Sequencer'), summary: 'Render a step for a sample enrollee with deliverability checks' }, workspace('viewer'), h((req) => Q.previewStep(req.ws!.id, id(req), Number(req.query.step ?? 0), req.query.enrollment_id as string)));
route(gtmRouter, 'post', '/sequencer/campaigns/:id/test-send', { ...tag('Sequencer'), summary: 'Send a rendered test email to an address you control', body: z.object({ to: z.string().email(), step_index: z.number().int().min(0).default(0), variant_id: z.string().optional() }), minRole: 'editor' }, workspace('editor'), h((req) => Q.testSend(req.ws!.id, id(req), parse(z.object({ to: z.string().email(), step_index: z.number().int().min(0).default(0), variant_id: z.string().optional() }), req.body))));
route(gtmRouter, 'get', '/sequencer/campaigns/:id/launch-check', { ...tag('Sequencer'), summary: 'What launching would do, and anything blocking it' }, workspace('viewer'), h((req) => Q.launchCheck(req.ws!.id, id(req))));
route(gtmRouter, 'post', '/sequencer/campaigns/:id/launch', { ...tag('Sequencer'), summary: 'Launch sending (requires confirm=true and the typed campaign name)', body: z.object({ confirm: z.boolean(), typed_name: z.string() }), minRole: 'editor' }, workspace('editor'), h((req) => Q.launchCampaign(req.ws!.id, id(req), parse(z.object({ confirm: z.boolean(), typed_name: z.string() }), req.body), req.auth!.userId!)));
route(gtmRouter, 'post', '/sequencer/campaigns/:id/status', { ...tag('Sequencer'), summary: 'Pause or archive a campaign', body: z.object({ status: z.enum(['paused', 'archived']) }), minRole: 'editor' }, workspace('editor'), h((req) => Q.setCampaignStatus(req.ws!.id, id(req), parse(z.object({ status: z.enum(['paused', 'archived']) }), req.body).status, req.auth!.userId!)));
route(gtmRouter, 'post', '/sequencer/deliverability', { ...tag('Sequencer'), summary: 'Spam/deliverability check for a subject and body', body: z.object({ subject: z.string().default(''), body: z.string() }) }, workspace('viewer'), h((req) => Q.deliverabilityCheck(String(req.body?.subject ?? ''), String(req.body?.body ?? ''))));
route(gtmRouter, 'get', '/sequencer/inbox', { ...tag('Sequencer'), summary: 'Inbound replies, auto-replies and bounces' }, workspace('viewer'), h((req) => Q.inbox(req.ws!.id, { campaign_id: req.query.campaign_id as string, classification: req.query.classification as string })));
route(gtmRouter, 'get', '/sequencer/threads/:id', { ...tag('Sequencer'), summary: 'Message thread for an enrollment' }, workspace('viewer'), h((req) => Q.thread(req.ws!.id, id(req))));
route(gtmRouter, 'get', '/sequencer/suppressions', { ...tag('Sequencer'), summary: 'Suppression list' }, workspace('viewer'), h((req) => Q.listSuppressions(req.ws!.id, req.query.q as string)));
route(gtmRouter, 'post', '/sequencer/suppressions', { ...tag('Sequencer'), summary: 'Add emails or @domains to the suppression list', body: z.object({ values: z.array(z.string()).max(100_000) }), minRole: 'editor' }, workspace('editor'), h((req) => Q.addSuppressions(req.ws!.id, parse(z.object({ values: z.array(z.string()).max(100_000) }), req.body).values)));
route(gtmRouter, 'delete', '/sequencer/suppressions/:id', { ...tag('Sequencer'), summary: 'Remove a suppression', minRole: 'admin' }, workspace('admin'), h((req) => {
  Q.removeSuppression(req.ws!.id, id(req));
  return { ok: true };
}));
route(gtmRouter, 'get', '/sequencer/dev-mailbox', { ...tag('Sequencer'), summary: 'Local test mailbox (development only)' }, workspace('viewer'), h((req) => {
  if (config.isProd) throw notFound('Endpoint');
  return Q.devMailbox(req.ws!.id);
}));
route(gtmRouter, 'post', '/sequencer/dev-mailbox/:id/reply', { ...tag('Sequencer'), summary: 'Reply to a captured message as the prospect (development only)', body: z.object({ body: z.string().min(1).max(10_000) }), minRole: 'editor' }, workspace('editor'), h((req) => Q.devReply(req.ws!.id, id(req), parse(z.object({ body: z.string().min(1).max(10_000) }), req.body).body)));
route(gtmRouter, 'post', '/sequencer/inbound-endpoints', { ...tag('Sequencer'), summary: 'Create an inbound-email webhook (for providers that POST raw MIME)', minRole: 'admin' }, workspace('admin'), h((req, res) => {
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  run('INSERT INTO webhook_endpoints (id, workspace_id, target_type, target_id, token, enabled, request_count, created_at) VALUES (?,?,?,?,?,1,0,?)', `whk_${token.slice(0, 14)}`, req.ws!.id, 'inbound_email', req.ws!.id, token, new Date().toISOString());
  res.status(201);
  return { url: `${config.publicUrl}/hooks/inbound-email/${token}` };
}));

// ------------------------------------------------------------------------------------------------ integrations

route(gtmRouter, 'get', '/integrations/syncs', { ...tag('Integrations'), summary: 'CRM syncs' }, workspace('viewer'), h((req) => I.listSyncs(req.ws!.id)));
const syncBody = z.object({ name: z.string().min(1).max(120), credential_id: z.string(), direction: z.enum(['import', 'export', 'two_way']), object: z.enum(['contacts', 'companies', 'deals', 'leads']), target_type: z.enum(['audience_people', 'audience_companies', 'table']), target_id: z.string().nullable().optional(), mapping: z.array(z.object({ local: z.string(), remote: z.string(), direction: z.enum(['in', 'out', 'both']), write_rule: z.enum(['never', 'if_empty', 'always']).optional() })).max(200).default([]), options: z.object({ schedule: z.string().optional(), timezone: z.string().optional(), create_new: z.boolean().optional(), match_local: z.string().optional(), match_remote: z.string().optional(), max_pages: z.number().int().min(1).max(500).optional() }).default({}), enabled: z.boolean().optional() });
route(gtmRouter, 'post', '/integrations/syncs', { ...tag('Integrations'), summary: 'Create a sync (import, export or two-way) with field mapping and write rules', body: syncBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  res.status(201);
  return I.saveSync(req.ws!.id, parse(syncBody, req.body), req.auth!.userId);
}));
route(gtmRouter, 'put', '/integrations/syncs/:id', { ...tag('Integrations'), summary: 'Update a sync', body: syncBody, minRole: 'editor' }, workspace('editor'), h((req) => I.saveSync(req.ws!.id, { ...parse(syncBody, req.body), id: id(req) }, req.auth!.userId)));
route(gtmRouter, 'delete', '/integrations/syncs/:id', { ...tag('Integrations'), summary: 'Delete a sync', minRole: 'editor' }, workspace('editor'), h((req) => {
  I.deleteSync(req.ws!.id, id(req));
  return { ok: true };
}));
route(gtmRouter, 'post', '/integrations/syncs/:id/run', { ...tag('Integrations'), summary: 'Run a sync now', minRole: 'editor' }, workspace('editor'), h((req) => I.runSyncNow(req.ws!.id, id(req))));
route(gtmRouter, 'get', '/integrations/connections/:id/fields', { ...tag('Integrations'), summary: 'CRM object fields for mapping' }, workspace('viewer'), h((req) => I.crmFields(req.ws!.id, id(req), String(req.query.object ?? 'contacts'))));
route(gtmRouter, 'get', '/integrations/logs', { ...tag('Integrations'), summary: 'Integration logs and errors' }, workspace('viewer'), h((req) => all<any>(`SELECT * FROM integration_logs WHERE workspace_id = ? ${req.query.provider ? 'AND provider = ?' : ''} ${req.query.level ? 'AND level = ?' : ''} ORDER BY created_at DESC LIMIT 200`, ...[req.ws!.id, ...(req.query.provider ? [req.query.provider] : []), ...(req.query.level ? [req.query.level] : [])]).map((l) => ({ ...l, data: parseJson(l.data, {}) }))));
route(gtmRouter, 'post', '/integrations/ads/sync', { ...tag('Integrations'), summary: 'Sync an audience to an ad platform (hashed identifiers)', body: z.object({ audience_id: z.string(), credential_id: z.string(), ad_audience_id: z.string().nullable().optional(), ad_audience_name: z.string().optional() }), minRole: 'editor' }, workspace('editor'), h((req) => I.syncAudienceToAds(req.ws!.id, req.body)));
route(gtmRouter, 'post', '/integrations/warehouse/export', { ...tag('Integrations'), summary: 'Export a table or audience to a warehouse table', body: z.object({ credential_id: z.string(), destination_table: z.string(), source: z.object({ type: z.enum(['table', 'audience']), id: z.string() }) }), minRole: 'editor' }, workspace('editor'), h((req) => I.exportToWarehouse(req.ws!.id, req.body)));
route(gtmRouter, 'post', '/integrations/warehouse/import', { ...tag('Integrations'), summary: 'Import a warehouse query result into a table', body: z.object({ credential_id: z.string(), sql: z.string().max(20_000), table_id: z.string() }), minRole: 'editor' }, workspace('editor'), h((req) => I.importFromWarehouse(req.ws!.id, req.body)));
route(gtmRouter, 'post', '/integrations/messages', { ...tag('Integrations'), summary: 'Send a Slack/Teams message through a connection', body: z.object({ credential_id: z.string(), channel: z.string().optional(), text: z.string().min(1).max(4000) }), minRole: 'editor' }, workspace('editor'), h((req) => I.sendMessage(req.ws!.id, req.body.credential_id, { channel: req.body.channel, text: req.body.text })));

route(gtmRouter, 'get', '/webhooks/subscriptions', { ...tag('Webhooks'), summary: 'Outbound webhook subscriptions', minRole: 'admin' }, workspace('admin'), h((req) => ({ events: I.WEBHOOK_EVENTS, subscriptions: all<any>('SELECT id, url, events, enabled, created_at FROM webhook_subscriptions WHERE workspace_id = ?', req.ws!.id).map((s) => ({ ...s, events: parseJson(s.events, []) })) })));
route(gtmRouter, 'post', '/webhooks/subscriptions', { ...tag('Webhooks'), summary: 'Subscribe a URL to platform events (signing secret shown once)', body: z.object({ url: z.string().url(), events: z.array(z.string()).min(1) }), minRole: 'admin' }, workspace('admin'), h((req, res) => {
  const b = parse(z.object({ url: z.string().url(), events: z.array(z.string()).min(1) }), req.body);
  res.status(201);
  return I.createSubscription(req.ws!.id, b.url, b.events, req.auth!.userId);
}));
route(gtmRouter, 'delete', '/webhooks/subscriptions/:id', { ...tag('Webhooks'), summary: 'Delete a subscription', minRole: 'admin' }, workspace('admin'), h((req) => {
  run('DELETE FROM webhook_subscriptions WHERE id = ? AND workspace_id = ?', id(req), req.ws!.id);
  return { ok: true };
}));
route(gtmRouter, 'get', '/webhooks/deliveries', { ...tag('Webhooks'), summary: 'Recent deliveries with status', minRole: 'admin' }, workspace('admin'), h((req) => all<any>('SELECT d.id, d.event, d.status, d.response_status, d.attempts, d.last_error, d.created_at, d.delivered_at, s.url FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id WHERE s.workspace_id = ? ORDER BY d.created_at DESC LIMIT 200', req.ws!.id)));

route(gtmRouter, 'get', '/integrations/oauth/salesforce/start', { ...tag('Integrations'), summary: 'Connect Salesforce via OAuth', minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const sf = config.oauth.salesforce;
  if (!sf.clientId || !sf.clientSecret) throw badRequest('Salesforce OAuth is not configured on this server (SALESFORCE_CLIENT_ID/SECRET)');
  const u = new URL(`${sf.loginUrl}/services/oauth2/authorize`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', sf.clientId);
  u.searchParams.set('redirect_uri', `${config.publicUrl}/oauth/connect/salesforce/callback`);
  u.searchParams.set('scope', 'api refresh_token');
  u.searchParams.set('state', signToken({ ws: req.ws!.id, u: req.auth!.userId }, 600));
  res.redirect(u.toString());
}));

export { filterGroupSchema, one };
