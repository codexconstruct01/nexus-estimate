// Billing, usage, reports, templates/marketplace, and operations (jobs, metrics, backups, platform admin).
import { Router } from 'express5';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { h, parse, route, badRequest, notFound, forbidden } from '../lib/http.ts';
import { workspace, actor, requireUser } from '../lib/auth.ts';
import { audit } from '../lib/audit.ts';
import { one, all, run, insert, newId, now, parseJson, getDb } from '../db/index.ts';
import { config } from '../config.ts';
import { queueStats, enqueue } from '../lib/queue.ts';
import { providerLimitState } from '../lib/ratelimit.ts';
import * as B from '../services/billing.ts';
import { report, sectionRows } from '../services/reports.ts';
import { WORKFLOW_TEMPLATES, createWorkflow } from '../services/workflows.ts';
import { AGENT_TEMPLATES, createAgent } from '../services/agents.ts';
import { createTable, addColumn, listColumns } from '../services/tables.ts';
import { createFunction } from '../services/functions.ts';
import { createBackup } from '../services/system.ts';

export const platformRouter = Router({ mergeParams: true });
const P = '/api/w/{ws}';
const tag = (t: string) => ({ tag: t, prefix: P });

function rangeOf(q: any) {
  const to = q.to ? new Date(String(q.to)) : new Date();
  const from = q.from ? new Date(String(q.from)) : new Date(to.getTime() - 30 * 86400_000);
  if (isNaN(to.getTime()) || isNaN(from.getTime())) throw badRequest('Invalid date range');
  return { from: from.toISOString(), to: new Date(to.getTime() + (q.to && String(q.to).length <= 10 ? 86400_000 - 1 : 0)).toISOString() };
}

// ------------------------------------------------------------------------------------------- billing

route(platformRouter, 'get', '/billing', { ...tag('Billing'), summary: 'Plan, balances, usage, invoices and billing mode' }, workspace('viewer'), h((req) => B.billingOverview(req.ws!.id)));
route(platformRouter, 'get', '/billing/usage', { ...tag('Billing'), summary: 'Credit usage by provider/day and the credit ledger (?from&to)' }, workspace('viewer'), h((req) => B.usage(req.ws!.id, rangeOf(req.query).from)));
route(platformRouter, 'post', '/billing/plan', { ...tag('Billing'), summary: 'Change plan (Stripe checkout when configured; manual mode applies immediately for upgrades, at period end for downgrades)', body: z.object({ plan_id: z.enum(['free', 'pro', 'team', 'enterprise']) }), minRole: 'owner' }, workspace('owner'), requireUser, h(async (req) => {
  const planId = parse(z.object({ plan_id: z.enum(['free', 'pro', 'team', 'enterprise']) }), req.body).plan_id;
  if (planId === 'enterprise' && !req.auth!.user?.is_platform_admin) throw forbidden('Enterprise plans are set up by the platform operator');
  if (B.stripeEnabled()) return B.changePlanStripe(req.ws!.id, planId, req.auth!.userId!, req.auth!.user!.email);
  return B.applyPlanChange(req.ws!.id, planId, req.auth!.userId);
}));
route(platformRouter, 'post', '/billing/cancel', { ...tag('Billing'), summary: 'Cancel at period end (reverts to Free)', minRole: 'owner' }, workspace('owner'), requireUser, h((req) => B.cancelSubscription(req.ws!.id, req.auth!.userId!)));
route(platformRouter, 'post', '/billing/topup', { ...tag('Billing'), summary: 'Buy a credit top-up', body: z.object({ topup_id: z.string() }), minRole: 'admin' }, workspace('admin'), requireUser, h(async (req) => {
  const topupId = parse(z.object({ topup_id: z.string() }), req.body).topup_id;
  if (B.stripeEnabled()) return { checkout: await B.checkout(req.ws!.id, { topup_id: topupId }, req.auth!.user!.email) };
  // Manual mode records a manual invoice; operators reconcile payment outside the platform.
  return B.applyTopup(req.ws!.id, topupId, req.auth!.userId);
}));
route(platformRouter, 'patch', '/billing/budgets', { ...tag('Billing'), summary: 'Monthly data/action budgets (hard caps)', body: z.object({ monthly_data_budget: z.number().min(0).nullable().optional(), monthly_action_budget: z.number().min(0).nullable().optional() }), minRole: 'admin' }, workspace('admin'), h((req) => {
  const b = parse(z.object({ monthly_data_budget: z.number().min(0).nullable().optional(), monthly_action_budget: z.number().min(0).nullable().optional() }), req.body);
  const w = one<any>('SELECT settings FROM workspaces WHERE id = ?', req.ws!.id)!;
  run('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...parseJson(w.settings, {}), ...b }), req.ws!.id);
  audit(req.ws!.id, actor(req), 'billing.budgets_updated', { type: 'workspace', id: req.ws!.id }, b, req.ip);
  return B.billingOverview(req.ws!.id);
}));
route(platformRouter, 'get', '/billing/invoices/:id', { ...tag('Billing'), summary: 'Invoice detail', minRole: 'admin' }, workspace('admin'), h((req) => {
  const i = one<any>('SELECT * FROM invoices WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id);
  if (!i) throw notFound('Invoice');
  return { ...i, lines: parseJson(i.lines, []), workspace: one<any>('SELECT name, settings FROM workspaces WHERE id = ?', req.ws!.id) };
}));

// ------------------------------------------------------------------------------------------- reports

route(platformRouter, 'get', '/reports', { ...tag('Reports'), summary: 'Workspace analytics for a date range (?from=YYYY-MM-DD&to=)' }, workspace('viewer'), h((req) => report(req.ws!.id, rangeOf(req.query))));
route(platformRouter, 'get', '/reports/:section.csv', { ...tag('Reports'), summary: 'Download one report section as CSV' }, workspace('viewer'), (req, res, next) => {
  try {
    const rows = sectionRows(report(req.ws!.id, rangeOf(req.query)), String(req.params.section));
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="loam-${req.params.section}.csv"`);
    res.end('﻿' + Papa.unparse(rows));
  } catch (e) {
    next(e);
  }
});

// ------------------------------------------------------------------------------------------- templates

const TABLE_TEMPLATES = [
  {
    id: 'company-research',
    name: 'Company research table',
    description: 'Paste domains; get a website profile, tech stack, open roles and an ICP score formula.',
    category: 'Research',
    entity: 'companies',
    columns: [
      { name: 'Website profile', kind: 'enrichment', config: { provider: 'website', operation: 'company_profile', inputs: { domain: '{{Domain}}' }, display_key: 'name' } },
      { name: 'Tech stack', kind: 'enrichment', config: { provider: 'website', operation: 'tech_stack', inputs: { domain: '{{Domain}}' }, display_key: 'count' } },
      { name: 'Open roles', kind: 'enrichment', config: { provider: 'job_boards', operation: 'job_postings', inputs: { domain: '{{Domain}}' }, display_key: 'job_count' } },
      { name: 'ICP score', kind: 'formula', config: { expression: 'SCORE(({{Tech stack}}?.technologies ?? []).includes("HubSpot"), 20, ({{Open roles}}?.job_count ?? 0) > 5, 30, !!{{Website profile}}?.linkedin_url, 10)' } },
    ],
  },
  {
    id: 'email-verification',
    name: 'Contact email check',
    description: 'Check contact emails for syntax, MX records and disposable domains; add a verifier for mailbox-level checks.',
    category: 'Data quality',
    entity: 'people',
    columns: [
      { name: 'Email', kind: 'input', data_type: 'email', config: {} },
      { name: 'Email check', kind: 'enrichment', config: { provider: 'dns', operation: 'email_check', inputs: { email: '{{Email}}' }, display_key: 'email_status' } },
    ],
  },
  {
    id: 'public-company-filings',
    name: 'Public company filings',
    description: 'SEC registrant profile (address, phone, SIC) and recent 8-K events for company names.',
    category: 'Signals',
    entity: 'companies',
    columns: [{ name: 'SEC profile', kind: 'enrichment', config: { provider: 'sec_edgar', operation: 'company_filings', inputs: { company_name: '{{Company Name}}' }, display_key: 'sic_description' } }],
  },
];

const FUNCTION_TEMPLATES = [
  {
    id: 'domain-to-profile',
    name: 'Domain → company basics',
    description: 'Normalizes a domain, reads the website profile and returns name, LinkedIn and phone.',
    draft: {
      inputs: [{ key: 'domain', label: 'Domain', required: true }],
      steps: [
        { id: 'clean', type: 'formula', config: { expression: 'DOMAIN(inputs.domain)' } },
        { id: 'site', type: 'enrichment', config: { provider: 'website', operation: 'company_profile', inputs: { domain: '{{steps.clean}}' } }, run_if: '!!steps.clean' },
      ],
      outputs: [
        { key: 'domain', value: '{{steps.clean}}' },
        { key: 'name', value: '{{steps.site.name}}' },
        { key: 'linkedin_url', value: '{{steps.site.linkedin_url}}' },
        { key: 'phone', value: '{{steps.site.company_phone}}' },
      ],
    },
  },
];

route(platformRouter, 'get', '/templates', { ...tag('Templates'), summary: 'Template marketplace: built-in and published templates' }, workspace('viewer'), h((req) => ({
  tables: TABLE_TEMPLATES,
  workflows: WORKFLOW_TEMPLATES.map(({ graph, ...t }) => ({ ...t, steps: graph.nodes.length })),
  agents: AGENT_TEMPLATES,
  functions: FUNCTION_TEMPLATES,
  community: all<any>('SELECT id, kind, name, description, category, installs, workspace_id, is_public, created_at FROM templates WHERE is_public = 1 OR workspace_id = ? ORDER BY installs DESC', req.ws!.id).map((t) => ({ ...t, is_public: !!t.is_public, mine: t.workspace_id === req.ws!.id })),
})));

route(platformRouter, 'delete', '/templates/:id', { ...tag('Templates'), summary: "Unpublish one of this workspace's templates (installed copies are unaffected)", minRole: 'admin' }, workspace('admin'), h((req) => {
  if (!run('DELETE FROM templates WHERE id = ? AND workspace_id = ?', String(req.params.id), req.ws!.id).changes) throw notFound('Template');
  audit(req.ws!.id, actor(req), 'template.deleted', { type: 'template', id: String(req.params.id) }, {}, req.ip);
  return { ok: true };
}));

route(platformRouter, 'post', '/templates/install', { ...tag('Templates'), summary: 'Install a template into the workspace', body: z.object({ kind: z.enum(['table', 'workflow', 'agent', 'function', 'community']), id: z.string(), workbook_id: z.string().optional() }), minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(z.object({ kind: z.enum(['table', 'workflow', 'agent', 'function', 'community']), id: z.string(), workbook_id: z.string().optional() }), req.body);
  const ws = req.ws!.id;
  const u = req.auth!.userId;
  res.status(201);
  if (b.kind === 'table') {
    const t = TABLE_TEMPLATES.find((x) => x.id === b.id);
    if (!t) throw notFound('Template');
    const table = createTable(ws, { name: t.name, entity: t.entity, workbookId: b.workbook_id, userId: u });
    for (const c of t.columns) if (!listColumns(table.id).some((x) => x.name === c.name)) addColumn(ws, table.id, { name: c.name, kind: c.kind, data_type: (c as any).data_type, config: c.config, auto_run: c.kind !== 'input' && c.kind !== 'formula' });
    return { kind: 'table', id: table.id };
  }
  if (b.kind === 'workflow') {
    const t = WORKFLOW_TEMPLATES.find((x) => x.id === b.id);
    if (!t) throw notFound('Template');
    return { kind: 'workflow', id: createWorkflow(ws, { name: t.name, description: t.description, graph: structuredClone(t.graph) }, u).id };
  }
  if (b.kind === 'agent') {
    const t = AGENT_TEMPLATES.find((x) => x.name === b.id || x.name.toLowerCase().replace(/\W+/g, '-') === b.id);
    if (!t) throw notFound('Template');
    return { kind: 'agent', id: createAgent(ws, { name: t.name, description: t.description, kind: t.kind, config: t.config }, u).id };
  }
  if (b.kind === 'function') {
    const t = FUNCTION_TEMPLATES.find((x) => x.id === b.id);
    if (!t) throw notFound('Template');
    return { kind: 'function', id: createFunction(ws, { name: t.name, description: t.description, draft: t.draft as any }, u).id };
  }
  const t = one<any>('SELECT * FROM templates WHERE id = ? AND (is_public = 1 OR workspace_id = ?)', b.id, ws);
  if (!t) throw notFound('Template');
  const def = parseJson<any>(t.definition, {});
  run('UPDATE templates SET installs = installs + 1 WHERE id = ?', t.id);
  if (t.kind === 'workflow') return { kind: 'workflow', id: createWorkflow(ws, { name: t.name, description: t.description, graph: def.graph }, u).id };
  if (t.kind === 'agent') return { kind: 'agent', id: createAgent(ws, { name: t.name, description: t.description, config: def.config }, u).id };
  if (t.kind === 'function') return { kind: 'function', id: createFunction(ws, { name: t.name, description: t.description, draft: def.draft }, u).id };
  throw badRequest('Unsupported template kind');
}));

route(platformRouter, 'post', '/templates/publish', { ...tag('Templates'), summary: 'Publish a workflow, agent or function as a template (workspace-only or public)', body: z.object({ kind: z.enum(['workflow', 'agent', 'function']), source_id: z.string(), name: z.string().min(1).max(120), description: z.string().max(2000).default(''), category: z.string().max(60).default('General'), public: z.boolean().default(false) }), minRole: 'admin' }, workspace('admin'), h((req, res) => {
  const b = parse(z.object({ kind: z.enum(['workflow', 'agent', 'function']), source_id: z.string(), name: z.string().min(1).max(120), description: z.string().max(2000).default(''), category: z.string().max(60).default('General'), public: z.boolean().default(false) }), req.body);
  const src = b.kind === 'workflow' ? one<any>('SELECT graph FROM workflows WHERE id = ? AND workspace_id = ?', b.source_id, req.ws!.id) : b.kind === 'agent' ? one<any>('SELECT config FROM agents WHERE id = ? AND workspace_id = ?', b.source_id, req.ws!.id) : one<any>('SELECT draft FROM functions WHERE id = ? AND workspace_id = ?', b.source_id, req.ws!.id);
  if (!src) throw notFound('Source');
  // Connection ids are workspace-specific and are stripped from shared definitions.
  const strip = (v: any) => JSON.parse(JSON.stringify(v).replace(/"credential_id":"[^"]*"/g, '"credential_id":null'));
  const definition = b.kind === 'workflow' ? { graph: strip(parseJson(src.graph, {})) } : b.kind === 'agent' ? { config: strip(parseJson(src.config, {})) } : { draft: strip(parseJson(src.draft, {})) };
  const t = insert('templates', { id: newId('tpl'), workspace_id: req.ws!.id, kind: b.kind, name: b.name, description: b.description, category: b.category, definition, is_public: b.public ? 1 : 0, installs: 0, created_by: req.auth!.userId, created_at: now() });
  res.status(201);
  return { ...t, definition: undefined };
}));

// ------------------------------------------------------------------------------------------- operations

route(platformRouter, 'get', '/ops/jobs', { ...tag('Operations'), summary: 'Background queue: status counts, recent failures, provider rate-limit state', minRole: 'admin' }, workspace('admin'), h((req) => ({
  ...queueStats(),
  rate_limits: providerLimitState(),
  dead: all<any>("SELECT id, type, attempts, last_error, finished_at FROM jobs WHERE workspace_id = ? AND status = 'dead' ORDER BY finished_at DESC LIMIT 100", req.ws!.id),
  queued: one<any>("SELECT COUNT(*) AS n FROM jobs WHERE workspace_id = ? AND status = 'queued'", req.ws!.id)!.n,
})));
route(platformRouter, 'post', '/ops/jobs/:id/retry', { ...tag('Operations'), summary: 'Retry a dead job', minRole: 'admin' }, workspace('admin'), h((req) => {
  if (!run("UPDATE jobs SET status = 'queued', attempts = 0, run_at = ?, last_error = NULL, finished_at = NULL WHERE id = ? AND workspace_id = ? AND status = 'dead'", now(), req.params.id, req.ws!.id).changes) throw notFound('Dead job');
  return { ok: true };
}));
route(platformRouter, 'get', '/ops/metrics', { ...tag('Operations'), summary: 'API performance: requests, errors and latency per route (last 24h)', minRole: 'admin' }, workspace('admin'), h(() => all<any>('SELECT route, SUM(count) AS requests, SUM(errors) AS errors, CAST(SUM(total_ms) / MAX(SUM(count),1) AS INTEGER) AS avg_ms, MAX(max_ms) AS max_ms FROM request_metrics WHERE bucket >= ? GROUP BY route ORDER BY requests DESC LIMIT 100', new Date(Date.now() - 86400_000).toISOString())));

// ------------------------------------------------------------------------------------------- platform admin

function platformAdmin(req: any) {
  if (!req.auth?.user?.is_platform_admin) throw forbidden('Platform administrators only');
}

route(platformRouter, 'get', '/admin/billing', { ...tag('Platform admin'), summary: 'Operator billing dashboard across workspaces' }, workspace('viewer'), h((req) => {
  platformAdmin(req);
  return B.adminBillingDashboard();
}));
route(platformRouter, 'post', '/admin/credits', { ...tag('Platform admin'), summary: 'Adjust a workspace’s credits', body: z.object({ workspace_id: z.string(), bucket: z.enum(['data', 'actions']), delta: z.number(), reason: z.string().min(3) }) }, workspace('viewer'), h((req) => {
  platformAdmin(req);
  const b = parse(z.object({ workspace_id: z.string(), bucket: z.enum(['data', 'actions']), delta: z.number(), reason: z.string().min(3) }), req.body);
  return B.adminAdjustCredits(b.workspace_id, b.bucket, b.delta, b.reason, req.auth!.userId!);
}));
route(platformRouter, 'post', '/admin/backups', { ...tag('Platform admin'), summary: 'Create a consistent database backup (VACUUM INTO)' }, workspace('viewer'), h((req) => {
  platformAdmin(req);
  return createBackup();
}));
route(platformRouter, 'get', '/admin/backups', { ...tag('Platform admin'), summary: 'List backups' }, workspace('viewer'), h((req) => {
  platformAdmin(req);
  return fs.readdirSync(config.backupsDir).filter((f) => f.endsWith('.db')).map((f) => ({ file: f, bytes: fs.statSync(path.join(config.backupsDir, f)).size })).sort((a, b) => b.file.localeCompare(a.file));
}));

export { enqueue, getDb };
