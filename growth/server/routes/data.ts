// Discovery (people/company/job search), saved searches, unified records and audiences.
import { Router } from 'express5';
import { z } from 'zod';
import Papa from 'papaparse';
import { h, parse, route, badRequest, paging } from '../lib/http.ts';
import { workspace, actor } from '../lib/auth.ts';
import { audit } from '../lib/audit.ts';
import { filterGroupSchema } from '../lib/filters.ts';
import { run, newId } from '../db/index.ts';
import { complete } from '../providers/ai.ts';
import * as D from '../services/discovery.ts';
import * as A from '../services/audiences.ts';

export const dataRouter = Router({ mergeParams: true });
const P = '/api/w/{ws}';
const tag = (t: string) => ({ tag: t, prefix: P });

const filtersSchema = z.object({
  keywords: z.string().max(200).optional(),
  names: z.array(z.string().max(200)).max(100).optional(),
  domains: z.array(z.string().max(200)).max(500).optional(),
  countries: z.array(z.string().max(80)).max(20).optional(),
  states: z.array(z.string().max(80)).max(60).optional(),
  cities: z.array(z.string().max(80)).max(50).optional(),
  industries: z.array(z.string().max(80)).max(20).optional(),
  sic_codes: z.array(z.string().regex(/^\d{4}$/)).max(30).optional(),
  headcount_min: z.number().int().min(0).optional(),
  headcount_max: z.number().int().min(0).optional(),
  revenue_min: z.number().min(0).optional(),
  revenue_max: z.number().min(0).optional(),
  founded_after: z.number().int().optional(),
  founded_before: z.number().int().optional(),
  technologies: z.array(z.string().max(80)).max(20).optional(),
  funding_stages: z.array(z.string().max(40)).max(10).optional(),
  job_titles: z.array(z.string().max(120)).max(30).optional(),
  seniorities: z.array(z.string().max(40)).max(10).optional(),
  departments: z.array(z.string().max(60)).max(10).optional(),
  roles: z.array(z.string().max(60)).max(10).optional(),
  hiring: z.boolean().optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  page: z.number().int().min(1).optional(),
});
const searchBody = z.object({
  entity: z.enum(['companies', 'people', 'jobs']),
  source: z.string(),
  filters: filtersSchema,
  icp_formula: z.string().max(2000).nullable().optional(),
  exclude_domains: z.array(z.string()).max(100_000).optional(),
  exclude_table_id: z.string().nullable().optional(),
});

route(dataRouter, 'get', '/discovery/sources', { ...tag('Discovery'), summary: 'Search sources per entity with supported filters and availability' }, workspace('viewer'), h((req) => D.capabilities(req.ws!.id)));

route(dataRouter, 'post', '/discovery/search', { ...tag('Discovery'), summary: 'Search companies, people or jobs', body: searchBody, minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const b = parse(searchBody, req.body);
  return D.search(req.ws!.id, b);
}));

const exportBody = z.object({
  entity: z.enum(['companies', 'people', 'jobs']),
  source: z.string(),
  records: z.array(z.record(z.string(), z.any())).min(1).max(10_000),
  destination: z.enum(['table', 'audience']),
  table_id: z.string().nullable().optional(),
  table_name: z.string().max(120).optional(),
  workbook_id: z.string().nullable().optional(),
  audience_id: z.string().nullable().optional(),
});
route(dataRouter, 'post', '/discovery/export', { ...tag('Discovery'), summary: 'Send search results to a new or existing table, or into records/an audience (deduplicated)', body: exportBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(exportBody, req.body);
  res.status(201);
  if (b.destination === 'table') {
    const r = D.addToTable(req.ws!.id, b.entity, b.records, { table_id: b.table_id, table_name: b.table_name, workbook_id: b.workbook_id, userId: req.auth!.userId, source: b.source });
    audit(req.ws!.id, actor(req), 'discovery.exported', { type: 'table', id: r.table_id ?? '' }, { rows: r.inserted, source: b.source }, req.ip);
    return r;
  }
  if (b.entity === 'jobs') throw badRequest('Job results can be sent to tables only');
  return D.addToAudience(req.ws!.id, b.entity, b.records, b.audience_id ?? null, b.source);
}));

route(dataRouter, 'get', '/discovery/saved', { ...tag('Discovery'), summary: 'Saved searches' }, workspace('viewer'), h((req) => D.listSavedSearches(req.ws!.id)));
route(dataRouter, 'post', '/discovery/saved', { ...tag('Discovery'), summary: 'Save a search', body: searchBody.extend({ name: z.string().min(1).max(120) }), minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(searchBody.extend({ name: z.string().min(1).max(120) }), req.body);
  res.status(201);
  return D.saveSearch(req.ws!.id, { name: b.name, entity: b.entity, source: b.source, request: { filters: b.filters, icp_formula: b.icp_formula, exclude_domains: b.exclude_domains, exclude_table_id: b.exclude_table_id } }, req.auth!.userId);
}));
route(dataRouter, 'post', '/discovery/saved/:id/run', { ...tag('Discovery'), summary: 'Run a saved search', minRole: 'editor' }, workspace('editor'), h((req) => D.runSavedSearch(req.ws!.id, String(req.params.id))));
route(dataRouter, 'delete', '/discovery/saved/:id', { ...tag('Discovery'), summary: 'Delete a saved search', minRole: 'editor' }, workspace('editor'), h((req) => {
  D.run('DELETE FROM saved_searches WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id);
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- records

const entityParam = (v: unknown) => {
  if (v !== 'companies' && v !== 'people') throw badRequest('Entity must be companies or people');
  return v as A.Entity;
};

route(dataRouter, 'post', '/records/:entity/query', { ...tag('Records'), summary: 'Query unified company/people records', body: z.object({ filter: filterGroupSchema.nullable().optional(), search: z.string().optional(), audience_id: z.string().optional(), sort: z.string().optional(), dir: z.enum(['asc', 'desc']).optional(), limit: z.number().int().optional(), offset: z.number().int().optional() }) }, workspace('viewer'), h((req) => {
  const b = req.body ?? {};
  return A.queryRecords(req.ws!.id, entityParam(req.params.entity), { filter: b.filter, search: b.search, audienceId: b.audience_id, sort: b.sort, dir: b.dir, ...paging(b, 50, 1000) });
}));

route(dataRouter, 'get', '/records/:entity/export', { ...tag('Records'), summary: 'Download records as CSV (?search=&audience_id=; up to 50,000 rows; free)' }, workspace('viewer'), (req, res, next) => {
  try {
    const entity = entityParam(req.params.entity);
    const items: any[] = [];
    for (let offset = 0; offset < 50_000; offset += 1000) {
      const page = A.queryRecords(req.ws!.id, entity, { search: (req.query.search as string) || undefined, audienceId: (req.query.audience_id as string) || undefined, limit: 1000, offset }).items;
      items.push(...page);
      if (page.length < 1000) break;
    }
    const core = entity === 'companies' ? ['id', 'name', 'domain', 'score'] : ['id', 'full_name', 'first_name', 'last_name', 'email', 'title', 'linkedin_url', 'score'];
    const keys = [...new Set(items.flatMap((i) => Object.keys(i.data ?? {})))].filter((k) => !core.includes(k)).sort();
    const cell = (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v);
    const rows = items.map((i) => ({ ...Object.fromEntries(core.map((k) => [k, cell(i[k])])), ...(entity === 'people' ? { company_name: i.company?.name ?? '', company_domain: i.company?.domain ?? '' } : {}), ...Object.fromEntries(keys.map((k) => [k, cell(i.data?.[k])])), created_at: i.created_at, updated_at: i.updated_at }));
    audit(req.ws!.id, actor(req), 'records.exported', { type: entity, id: '' }, { rows: rows.length }, req.ip);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="${entity}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send('﻿' + Papa.unparse(rows));
  } catch (e) {
    next(e);
  }
});
route(dataRouter, 'get', '/records/:entity/fields', { ...tag('Records'), summary: 'Filterable fields for records' }, workspace('viewer'), h((req) => A.recordFields(req.ws!.id, entityParam(req.params.entity))));
route(dataRouter, 'get', '/records/:entity/:id', { ...tag('Records'), summary: 'Record with timeline, signals, audiences, people/company and account agent state' }, workspace('viewer'), h((req) => A.getRecord(req.ws!.id, entityParam(req.params.entity), String(req.params.id))));
route(dataRouter, 'patch', '/records/:entity/:id', { ...tag('Records'), summary: 'Update record fields (core or custom)', minRole: 'editor' }, workspace('editor'), h((req) => A.updateRecord(req.ws!.id, entityParam(req.params.entity), String(req.params.id), req.body ?? {}, actor(req))));

route(dataRouter, 'post', '/records/:entity/import', { ...tag('Records'), summary: 'Upsert records (JSON array or CSV text) with dedupe by domain/email/LinkedIn', body: z.object({ records: z.array(z.record(z.string(), z.any())).optional(), csv: z.string().optional(), overwrite: z.boolean().optional(), audience_id: z.string().nullable().optional(), source: z.string().optional() }), minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const entity = entityParam(req.params.entity);
  let records = req.body?.records as any[] | undefined;
  if (!records && req.body?.csv) records = Papa.parse<Record<string, any>>(String(req.body.csv), { header: true, skipEmptyLines: 'greedy' }).data;
  if (!records?.length) throw badRequest('Provide records or csv');
  if (records.length > 50_000) throw badRequest('Import at most 50,000 records at a time');
  const r = A.importRecords(req.ws!.id, entity, records, req.body?.source ?? 'import', { overwrite: !!req.body?.overwrite, audienceId: req.body?.audience_id ?? null });
  audit(req.ws!.id, actor(req), 'records.imported', { type: entity, id: '' }, { created: r.created, updated: r.updated }, req.ip);
  res.status(201);
  return { ...r, ids: undefined };
}));

route(dataRouter, 'post', '/records/:entity/delete', { ...tag('Records'), summary: 'Delete records', body: z.object({ ids: z.array(z.string()).max(10_000) }), minRole: 'editor' }, workspace('editor'), h((req) => A.deleteRecords(req.ws!.id, entityParam(req.params.entity), parse(z.object({ ids: z.array(z.string()).max(10_000) }), req.body).ids)));

route(dataRouter, 'post', '/records/:entity/custom-fields', { ...tag('Records'), summary: 'Define a custom field', body: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]*$/), label: z.string().min(1).max(80), data_type: z.string().default('text') }), minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]*$/), label: z.string().min(1).max(80), data_type: z.string().default('text') }), req.body);
  // One definition per (workspace, entity, key): redefining updates label/type in place.
  run('INSERT INTO custom_fields (id, workspace_id, entity, key, label, data_type, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (workspace_id, entity, key) DO UPDATE SET label = excluded.label, data_type = excluded.data_type', newId('cfd'), req.ws!.id, entityParam(req.params.entity), b.key, b.label, b.data_type, new Date().toISOString());
  res.status(201);
  return b;
}));

// ----------------------------------------------------------------------------------- audiences

route(dataRouter, 'get', '/audiences', { ...tag('Audiences'), summary: 'List audiences' }, workspace('viewer'), h((req) => A.listAudiences(req.ws!.id)));

const audBody = z.object({ name: z.string().min(1).max(120), description: z.string().max(1000).optional(), entity: z.enum(['companies', 'people']), filter: filterGroupSchema, is_dynamic: z.boolean().optional() });
route(dataRouter, 'post', '/audiences', { ...tag('Audiences'), summary: 'Create an audience (dynamic segment or static list)', body: audBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(audBody, req.body);
  res.status(201);
  return A.saveAudience(req.ws!.id, b, req.auth!.userId);
}));
route(dataRouter, 'get', '/audiences/:id', { ...tag('Audiences'), summary: 'Audience with analytics' }, workspace('viewer'), h((req) => ({ ...A.getAudience(req.ws!.id, String(req.params.id)), analytics: A.audienceAnalytics(req.ws!.id, String(req.params.id)) })));
route(dataRouter, 'put', '/audiences/:id', { ...tag('Audiences'), summary: 'Update an audience', body: audBody, minRole: 'editor' }, workspace('editor'), h((req) => A.saveAudience(req.ws!.id, { ...parse(audBody, req.body), id: String(req.params.id) }, req.auth!.userId)));
route(dataRouter, 'delete', '/audiences/:id', { ...tag('Audiences'), summary: 'Delete an audience', minRole: 'editor' }, workspace('editor'), h((req) => {
  A.deleteAudience(req.ws!.id, String(req.params.id));
  return { ok: true };
}));
route(dataRouter, 'post', '/audiences/:id/refresh', { ...tag('Audiences'), summary: 'Recompute dynamic membership now', minRole: 'editor' }, workspace('editor'), h((req) => A.refreshAudience(req.ws!.id, String(req.params.id))));
route(dataRouter, 'post', '/audiences/:id/members', { ...tag('Audiences'), summary: 'Add/remove members manually', body: z.object({ add: z.array(z.string()).default([]), remove: z.array(z.string()).default([]) }), minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(z.object({ add: z.array(z.string()).default([]), remove: z.array(z.string()).default([]) }), req.body);
  return A.setManualMembers(req.ws!.id, String(req.params.id), b.add, b.remove);
}));
route(dataRouter, 'post', '/audiences/preview', { ...tag('Audiences'), summary: 'Preview a filter: count and sample', body: z.object({ entity: z.enum(['companies', 'people']), filter: filterGroupSchema }) }, workspace('viewer'), h((req) => {
  const b = parse(z.object({ entity: z.enum(['companies', 'people']), filter: filterGroupSchema }), req.body);
  return A.previewFilter(req.ws!.id, b.entity, b.filter);
}));

route(dataRouter, 'post', '/audiences/ai-filter', { ...tag('Audiences'), summary: 'Turn a description into an AND/OR filter group', body: z.object({ entity: z.enum(['companies', 'people']), description: z.string().min(3).max(1000) }), minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const b = parse(z.object({ entity: z.enum(['companies', 'people']), description: z.string().min(3).max(1000) }), req.body);
  const fields = A.recordFields(req.ws!.id, b.entity);
  const fieldList = [...fields.core, ...fields.data.map((d) => d.key), ...((fields as any).company ?? [])].join(', ');
  const r = await complete(req.ws!.id, {
    system: 'You convert audience descriptions into JSON filter groups. Output only fields from the provided list. Comparators: eq, neq, contains, not_contains, starts_with, ends_with, gt, gte, lt, lte, empty, not_empty, in, not_in, between, is_true, is_false, before, after, within_days.',
    prompt: `Fields: ${fieldList}\n\nDescription: ${b.description}\n\nReturn {"op":"and"|"or","rules":[{"field":..,"cmp":..,"value":..} or nested groups]}. For "in"/"not_in" use an array value; for "between" use [min,max].`,
    schema: { type: 'object', properties: { filter: { type: 'object', properties: { op: { type: 'string', enum: ['and', 'or'] }, rules: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, cmp: { type: 'string' }, value: { type: 'string' } } } } } }, explanation: { type: 'string' } } },
    effort: 'low',
  });
  const filter = r.json?.filter;
  const parsed = filterGroupSchema.safeParse({ op: filter?.op ?? 'and', rules: (filter?.rules ?? []).map((x: any) => ({ ...x, value: typeof x.value === 'string' && /^\[.*\]$/.test(x.value) ? JSON.parse(x.value) : x.value })) });
  if (!parsed.success) return { filter: null, explanation: 'The model returned an invalid filter; please refine the description.', raw: filter };
  return { filter: parsed.data, explanation: r.json?.explanation ?? '', preview: A.previewFilter(req.ws!.id, b.entity, parsed.data) };
}));

route(dataRouter, 'get', '/audiences/:id/export', { ...tag('Audiences'), summary: 'Export audience members as CSV' }, workspace('viewer'), (req, res, next) => {
  try {
    const { audience, records } = A.audienceMembersAsRecords(req.ws!.id, String(req.params.id));
    audit(req.ws!.id, actor(req), 'audience.exported', { type: 'audience', id: audience.id }, { records: records.length }, req.ip);
    const fields = [...new Set(records.flatMap((r) => Object.keys(r)))].filter((k) => !['workspace_id'].includes(k));
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="${audience.name.replace(/[^a-z0-9 _-]/gi, '')}.csv"`);
    res.end('﻿' + Papa.unparse({ fields, data: records.map((r) => fields.map((f) => (r[f] !== null && typeof r[f] === 'object' ? JSON.stringify(r[f]) : r[f]))) }));
  } catch (e) {
    next(e);
  }
});

route(dataRouter, 'post', '/audiences/:id/to-table', { ...tag('Audiences'), summary: 'Copy audience members into a new table', minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const { audience, records } = A.audienceMembersAsRecords(req.ws!.id, String(req.params.id));
  res.status(201);
  return D.addToTable(req.ws!.id, audience.entity, records, { table_name: req.body?.table_name ?? audience.name, userId: req.auth!.userId, source: `audience:${audience.id}` });
}));

const enrichBody = z.object({ kind: z.enum(['enrichment', 'waterfall', 'ai', 'agent']), config: z.record(z.string(), z.any()), target_field: z.string().min(1).max(60), value_path: z.string().max(200).nullable().optional() });
route(dataRouter, 'post', '/audiences/:id/enrich', { ...tag('Audiences'), summary: 'Bulk-enrich all members into a record field (background)', body: enrichBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(enrichBody, req.body);
  res.status(202);
  return A.startAudienceEnrichment(req.ws!.id, String(req.params.id), b, req.auth!.userId);
}));
