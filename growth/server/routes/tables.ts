// Tables API: folders, workbooks, tables, columns, rows, views, runs, history, import/export, dedupe,
// find & replace, undo/redo, schedules, webhook sources and formula tools.
import { Router } from 'express5';
import express from 'express5';
import { z } from 'zod';
import Papa from 'papaparse';

// ExcelJS is large; load it only when an XLSX file is imported or exported.
const excel = async () => (await import('exceljs')).default;
import { h, parse, route, badRequest, notFound, HttpError } from '../lib/http.ts';
import { workspace, actor } from '../lib/auth.ts';
import { audit } from '../lib/audit.ts';
import { one, all, run, insert, newId, now, parseJson, update } from '../db/index.ts';
import { randomToken } from '../lib/crypto.ts';
import { filterGroupSchema } from '../lib/filters.ts';
import { evaluate, FormulaError, parse as parseFormula, FUNCTIONS } from '../lib/formula.ts';
import { upsertSchedule, removeSchedule, getSchedule, validateCron } from '../lib/scheduler.ts';
import { complete } from '../providers/ai.ts';
import * as T from '../services/tables.ts';
import { estimateRun, startRun, cancelRun, listTableRuns, cellHistory, columnErrors, tableRun } from '../services/cells.ts';
import { presetFor, TARGETS } from '../services/waterfall.ts';

export const tablesRouter = Router({ mergeParams: true });
const P = '/api/w/{ws}';
const tag = { tag: 'Tables', prefix: P };

function tbl(req: any) {
  return T.getTable(req.ws!.id, String(req.params.t));
}

function tablePayload(workspaceId: string, tableId: string) {
  const t = T.getTable(workspaceId, tableId);
  const cols = T.listColumns(tableId);
  return {
    ...t,
    columns: cols.map((c) => T.displayColumn(c, cols)),
    views: T.listViews(tableId).map((v) => ({ ...v, config: JSON.parse(T.displayRefs(JSON.stringify(v.config), cols)) })),
    schedule: getSchedule(workspaceId, 'table_run', tableId) ?? null,
    webhooks: all<any>("SELECT id, token, enabled, request_count, last_received_at, created_at FROM webhook_endpoints WHERE workspace_id = ? AND target_type = 'table' AND target_id = ?", workspaceId, tableId),
    active_runs: all<any>("SELECT * FROM table_runs WHERE table_id = ? AND status = 'running' ORDER BY created_at DESC", tableId).map((r) => tableRun(r.id)),
  };
}

// ----------------------------------------------------------------------------------- tree, folders, workbooks

route(tablesRouter, 'get', '/tree', { ...tag, summary: 'Folders, workbooks and tables' }, workspace('viewer'), h((req) => T.listTree(req.ws!.id)));

route(tablesRouter, 'post', '/folders', { ...tag, summary: 'Create a folder', body: z.object({ name: z.string().min(1).max(120), parent_id: z.string().nullable().optional() }), minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(z.object({ name: z.string().min(1).max(120), parent_id: z.string().nullable().optional() }), req.body);
  res.status(201);
  return T.createFolder(req.ws!.id, b.name, b.parent_id ?? null);
}));

route(tablesRouter, 'patch', '/folders/:id', { ...tag, summary: 'Rename or move a folder', minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(z.object({ name: z.string().min(1).max(120).optional(), parent_id: z.string().nullable().optional() }), req.body);
  if (b.parent_id === req.params.id) throw badRequest('A folder cannot contain itself');
  if (!update('folders', String(req.params.id), { name: b.name, parent_id: b.parent_id })) throw notFound('Folder');
  return one('SELECT * FROM folders WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id);
}));

route(tablesRouter, 'delete', '/folders/:id', { ...tag, summary: 'Delete a folder (workbooks move to the root)', minRole: 'editor' }, workspace('editor'), h((req) => {
  run('UPDATE workbooks SET folder_id = NULL WHERE folder_id = ? AND workspace_id = ?', req.params.id, req.ws!.id);
  if (!run('DELETE FROM folders WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id).changes) throw notFound('Folder');
  return { ok: true };
}));

const wbBody = z.object({ name: z.string().min(1).max(120), description: z.string().max(1000).optional(), folder_id: z.string().nullable().optional() });
route(tablesRouter, 'post', '/workbooks', { ...tag, summary: 'Create a workbook', body: wbBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(wbBody, req.body);
  res.status(201);
  return T.createWorkbook(req.ws!.id, b.name, req.auth!.userId, b.folder_id ?? null, b.description);
}));

route(tablesRouter, 'patch', '/workbooks/:id', { ...tag, summary: 'Rename, describe or move a workbook', body: wbBody.partial(), minRole: 'editor' }, workspace('editor'), h((req) => {
  T.getWorkbook(req.ws!.id, String(req.params.id));
  const b = parse(wbBody.partial(), req.body);
  update('workbooks', String(req.params.id), { name: b.name, description: b.description, folder_id: b.folder_id, updated_at: now() });
  return T.getWorkbook(req.ws!.id, String(req.params.id));
}));

route(tablesRouter, 'delete', '/workbooks/:id', { ...tag, summary: 'Delete a workbook and its tables', minRole: 'editor' }, workspace('editor'), h((req) => {
  T.getWorkbook(req.ws!.id, String(req.params.id));
  for (const t of all<any>('SELECT id FROM tables WHERE workbook_id = ?', req.params.id)) T.deleteTable(req.ws!.id, t.id);
  run('DELETE FROM workbooks WHERE id = ?', req.params.id);
  audit(req.ws!.id, actor(req), 'workbook.deleted', { type: 'workbook', id: String(req.params.id) }, {}, req.ip);
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- tables

const tableBody = z.object({
  name: z.string().min(1).max(120),
  workbook_id: z.string().optional(),
  workbook_name: z.string().max(120).optional(),
  entity: z.enum(['generic', 'people', 'companies', 'jobs']).default('generic'),
  description: z.string().max(2000).optional(),
  columns: z.array(z.object({ name: z.string().min(1).max(120), data_type: z.enum(T.DATA_TYPES).optional() })).max(200).optional(),
});
route(tablesRouter, 'post', '/tables', { ...tag, summary: 'Create a table', body: tableBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(tableBody, req.body);
  const t = T.createTable(req.ws!.id, { workbookId: b.workbook_id, workbookName: b.workbook_name, name: b.name, entity: b.entity, description: b.description, columns: b.columns, userId: req.auth!.userId });
  audit(req.ws!.id, actor(req), 'table.created', { type: 'table', id: t.id }, { name: b.name }, req.ip);
  res.status(201);
  return tablePayload(req.ws!.id, t.id);
}));

route(tablesRouter, 'get', '/tables/:t', { ...tag, summary: 'Table with columns, views, schedule and active runs' }, workspace('viewer'), h((req) => tablePayload(req.ws!.id, tbl(req).id)));

const tablePatch = z.object({ name: z.string().min(1).max(120).optional(), description: z.string().max(2000).optional(), workbook_id: z.string().optional(), settings: z.object({ auto_run: z.boolean().optional(), row_limit: z.number().int().min(1).nullable().optional(), dedupe_column_id: z.string().nullable().optional() }).optional() });
route(tablesRouter, 'patch', '/tables/:t', { ...tag, summary: 'Rename, move or change table settings (auto-run, row limit, dedupe key)', body: tablePatch, minRole: 'editor' }, workspace('editor'), h((req) => {
  T.updateTable(req.ws!.id, tbl(req).id, parse(tablePatch, req.body));
  return tablePayload(req.ws!.id, String(req.params.t));
}));

route(tablesRouter, 'delete', '/tables/:t', { ...tag, summary: 'Delete a table', minRole: 'editor' }, workspace('editor'), h((req) => {
  const t = tbl(req);
  T.deleteTable(req.ws!.id, t.id);
  removeSchedule(req.ws!.id, 'table_run', t.id);
  audit(req.ws!.id, actor(req), 'table.deleted', { type: 'table', id: t.id }, { name: t.name }, req.ip);
  return { ok: true };
}));

route(tablesRouter, 'post', '/tables/:t/duplicate', { ...tag, summary: 'Duplicate a table (optionally without rows)', minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(z.object({ with_rows: z.boolean().default(true), name: z.string().max(120).optional() }), req.body ?? {});
  res.status(201);
  return tablePayload(req.ws!.id, T.duplicateTable(req.ws!.id, tbl(req).id, req.auth!.userId, b.with_rows, b.name).id);
}));

// ----------------------------------------------------------------------------------- columns

const columnBody = z.object({
  name: z.string().min(1).max(120),
  data_type: z.enum(T.DATA_TYPES).optional(),
  kind: z.enum(T.COLUMN_KINDS).default('input'),
  config: z.record(z.string(), z.any()).default({}),
  auto_run: z.boolean().optional(),
  width: z.number().int().min(60).max(1200).optional(),
  position: z.number().optional(),
  parent_column_id: z.string().nullable().optional(),
  validation: z.object({ required: z.boolean().optional(), regex: z.string().max(300).optional(), min: z.number().optional(), max: z.number().optional(), allowed: z.array(z.string()).optional() }).optional(),
});
route(tablesRouter, 'post', '/tables/:t/columns', { ...tag, summary: 'Add a column (input, formula, enrichment, waterfall, AI, agent, HTTP, lookup, function, action, send-to-table)', body: columnBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(columnBody, req.body);
  const c = T.addColumn(req.ws!.id, tbl(req).id, b);
  res.status(201);
  return T.displayColumn(c, T.listColumns(c.table_id));
}));

const colPatch = columnBody.omit({ kind: true }).partial().extend({ hidden: z.boolean().optional(), pinned: z.boolean().optional(), mark_stale: z.boolean().optional() });
route(tablesRouter, 'patch', '/tables/:t/columns/:c', { ...tag, summary: 'Update a column (rename, type, config, width, visibility, auto-run, validation)', body: colPatch, minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(colPatch, req.body);
  const c = T.updateColumn(req.ws!.id, tbl(req).id, String(req.params.c), b as any);
  return T.displayColumn(c, T.listColumns(c.table_id));
}));

route(tablesRouter, 'delete', '/tables/:t/columns/:c', { ...tag, summary: 'Delete a column', minRole: 'editor' }, workspace('editor'), h((req) => {
  T.deleteColumn(req.ws!.id, tbl(req).id, String(req.params.c));
  return { ok: true };
}));

route(tablesRouter, 'post', '/tables/:t/columns/reorder', { ...tag, summary: 'Reorder columns', body: z.object({ order: z.array(z.string()) }), minRole: 'editor' }, workspace('editor'), h((req) => T.reorderColumns(req.ws!.id, tbl(req).id, parse(z.object({ order: z.array(z.string()) }), req.body).order)));

// "Add as column": extract fields of an object-valued column into their own columns.
const fieldsBody = z.object({ fields: z.array(z.object({ path: z.string().min(1).max(200), name: z.string().min(1).max(120), data_type: z.enum(T.DATA_TYPES).optional() })).min(1).max(50) });
route(tablesRouter, 'post', '/tables/:t/columns/:c/fields', { ...tag, summary: 'Extract result fields into new columns', body: fieldsBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const t = tbl(req);
  const parent = T.getColumn(t.id, String(req.params.c));
  const b = parse(fieldsBody, req.body);
  const out = b.fields.map((f) => T.addColumn(req.ws!.id, t.id, { name: f.name, data_type: f.data_type ?? 'text', kind: 'field', config: { source_column_id: parent.id, path: f.path }, parent_column_id: parent.id, position: parent.position + 0.01 }));
  res.status(201);
  return out;
}));

// ----------------------------------------------------------------------------------- rows

const queryBody = z.object({
  view_id: z.string().optional(),
  filter: filterGroupSchema.nullable().optional(),
  sorts: z.array(z.object({ column_id: z.string(), dir: z.enum(['asc', 'desc']) })).max(5).optional(),
  search: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(5000).optional(),
  offset: z.number().int().min(0).optional(),
});
function viewQuery(tableId: string, b: z.infer<typeof queryBody>) {
  const cols = T.listColumns(tableId);
  let filter = b.filter ?? null;
  let sorts = b.sorts;
  if (b.view_id) {
    const v = one<any>('SELECT config FROM views WHERE id = ? AND table_id = ?', b.view_id, tableId);
    if (!v) throw notFound('View');
    const vc = parseJson(v.config, {} as any);
    filter = b.filter !== undefined ? b.filter : vc.filter ?? null;
    sorts = b.sorts ?? vc.sorts;
  }
  const norm = (g: any): any => (g ? { ...g, rules: g.rules.map((r: any) => (r.rules ? norm(r) : { ...r, field: cols.find((c) => c.name.toLowerCase() === String(r.field).toLowerCase())?.id ?? r.field })) } : g);
  return { filter: norm(filter), sorts, search: b.search, limit: b.limit, offset: b.offset };
}

route(tablesRouter, 'post', '/tables/:t/rows/query', { ...tag, summary: 'Query rows with a view, filter groups, sorts, search and paging', body: queryBody }, workspace('viewer'), h((req) => {
  const t = tbl(req);
  return T.queryRows(t.id, viewQuery(t.id, parse(queryBody, req.body ?? {})));
}));

route(tablesRouter, 'get', '/tables/:t/rows', { ...tag, summary: 'List rows (simple paging); records keyed by column name with ?format=records' }, workspace('viewer'), h((req) => {
  const t = tbl(req);
  const r = T.queryRows(t.id, { limit: Number(req.query.limit) || 100, offset: Number(req.query.offset) || 0, search: req.query.search ? String(req.query.search) : undefined });
  return req.query.format === 'records' ? { total: r.total, records: T.rowsAsRecords(t.id, r.rows) } : r;
}));

const insertBody = z.object({ rows: z.array(z.record(z.string(), z.any())).min(1).max(10_000), dedupe_column_id: z.string().optional(), create_columns: z.boolean().optional() });
route(tablesRouter, 'post', '/tables/:t/rows', { ...tag, summary: 'Insert rows (keys are column ids or names)', body: insertBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(insertBody, req.body);
  const r = T.insertRows(req.ws!.id, tbl(req).id, b.rows, { source: req.auth!.kind === 'api_key' || req.auth!.service ? 'api' : 'manual', userId: req.auth!.userId, dedupeColumnId: b.dedupe_column_id, byName: true, createMissingColumns: b.create_columns });
  res.status(201);
  return r;
}));

route(tablesRouter, 'patch', '/tables/:t/rows/:r', { ...tag, summary: 'Update cells in a row', body: z.object({ values: z.record(z.string(), z.any()) }), minRole: 'editor' }, workspace('editor'), h((req) => {
  const values = parse(z.object({ values: z.record(z.string(), z.any()) }), req.body).values;
  return T.updateCells(req.ws!.id, tbl(req).id, String(req.params.r), values, req.auth!.userId);
}));

route(tablesRouter, 'post', '/tables/:t/rows/bulk-update', { ...tag, summary: 'Set the same values on many rows', body: z.object({ row_ids: z.array(z.string()).max(10_000), values: z.record(z.string(), z.any()) }), minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(z.object({ row_ids: z.array(z.string()).max(10_000), values: z.record(z.string(), z.any()) }), req.body);
  const t = tbl(req);
  for (const id of b.row_ids) T.updateCells(req.ws!.id, t.id, id, b.values, req.auth!.userId);
  return { updated: b.row_ids.length };
}));

route(tablesRouter, 'post', '/tables/:t/rows/delete', { ...tag, summary: 'Delete rows', body: z.object({ row_ids: z.array(z.string()).max(50_000) }), minRole: 'editor' }, workspace('editor'), h((req) => T.deleteRows(req.ws!.id, tbl(req).id, parse(z.object({ row_ids: z.array(z.string()).max(50_000) }), req.body).row_ids, req.auth!.userId)));

route(tablesRouter, 'post', '/tables/:t/undo', { ...tag, summary: 'Undo your last edit in this table', minRole: 'editor' }, workspace('editor'), h((req) => T.undo(req.ws!.id, tbl(req).id, req.auth!.userId ?? '')));
route(tablesRouter, 'post', '/tables/:t/redo', { ...tag, summary: 'Redo', minRole: 'editor' }, workspace('editor'), h((req) => T.redo(req.ws!.id, tbl(req).id, req.auth!.userId ?? '')));

// ----------------------------------------------------------------------------------- views

const viewBody = z.object({ name: z.string().min(1).max(120), config: z.object({ filter: filterGroupSchema.nullable().optional(), sorts: z.array(z.object({ column_id: z.string(), dir: z.enum(['asc', 'desc']) })).optional(), hidden: z.array(z.string()).optional(), order: z.array(z.string()).optional(), search: z.string().optional(), row_height: z.enum(['compact', 'normal', 'tall']).optional() }).passthrough() });
route(tablesRouter, 'post', '/tables/:t/views', { ...tag, summary: 'Save a view', body: viewBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  res.status(201);
  return T.saveView(req.ws!.id, tbl(req).id, parse(viewBody, req.body), req.auth!.userId);
}));
route(tablesRouter, 'put', '/tables/:t/views/:v', { ...tag, summary: 'Update a view', body: viewBody, minRole: 'editor' }, workspace('editor'), h((req) => T.saveView(req.ws!.id, tbl(req).id, { ...parse(viewBody, req.body), id: String(req.params.v) }, req.auth!.userId)));
route(tablesRouter, 'delete', '/tables/:t/views/:v', { ...tag, summary: 'Delete a view', minRole: 'editor' }, workspace('editor'), h((req) => {
  T.deleteView(req.ws!.id, tbl(req).id, String(req.params.v));
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- runs

const scopeSchema = z.object({ type: z.enum(['all', 'rows', 'first_n', 'empty', 'errored', 'filter']), row_ids: z.array(z.string()).max(50_000).optional(), n: z.number().int().min(1).max(50_000).optional(), filter: filterGroupSchema.nullable().optional(), force: z.boolean().optional() });
const runBody = z.object({ column_ids: z.array(z.string()).min(1).max(50), scope: scopeSchema, confirm: z.boolean().optional() });

route(tablesRouter, 'post', '/tables/:t/runs/estimate', { ...tag, summary: 'Estimate cells, data credits and actions for a run', body: runBody }, workspace('viewer'), h((req) => {
  const b = parse(runBody, req.body);
  return estimateRun(req.ws!.id, tbl(req).id, b.column_ids, b.scope);
}));

route(tablesRouter, 'post', '/tables/:t/runs', { ...tag, summary: 'Run columns over rows (requires confirm when the estimate exceeds the threshold)', body: runBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const b = parse(runBody, req.body);
  const r = startRun(req.ws!.id, tbl(req).id, { columnIds: b.column_ids, scope: b.scope, trigger: req.auth!.kind === 'api_key' || req.auth!.service ? 'api' : 'manual', userId: req.auth!.userId, confirmed: b.confirm });
  audit(req.ws!.id, actor(req), 'table.run_started', { type: 'table_run', id: r.run.id }, { cells: r.run.total, estimated: r.estimate.data_max }, req.ip);
  res.status(202);
  return r;
}));

route(tablesRouter, 'get', '/tables/:t/runs', { ...tag, summary: 'Run history for a table' }, workspace('viewer'), h((req) => listTableRuns(req.ws!.id, tbl(req).id)));
route(tablesRouter, 'get', '/runs/:id', { ...tag, summary: 'One table run' }, workspace('viewer'), h((req) => {
  const r = tableRun(String(req.params.id));
  if (!r || r.workspace_id !== req.ws!.id) throw notFound('Run');
  return r;
}));
route(tablesRouter, 'post', '/runs/:id/cancel', { ...tag, summary: 'Cancel a running table run', minRole: 'editor' }, workspace('editor'), h((req) => cancelRun(req.ws!.id, String(req.params.id))));

route(tablesRouter, 'get', '/tables/:t/rows/:r/cells/:c', { ...tag, summary: 'Cell detail: value, status, run history and waterfall attempts' }, workspace('viewer'), h((req) => {
  const t = tbl(req);
  const row = T.getRow(t.id, String(req.params.r));
  const col = T.getColumn(t.id, String(req.params.c));
  return { value: row.data[col.id] ?? null, meta: row.cells[col.id] ?? null, column: T.displayColumn(col, T.listColumns(t.id)), history: cellHistory(req.ws!.id, t.id, row.id, col.id) };
}));

route(tablesRouter, 'get', '/tables/:t/columns/:c/errors', { ...tag, summary: 'Errors in a column grouped by message' }, workspace('viewer'), h((req) => columnErrors(req.ws!.id, tbl(req).id, String(req.params.c))));

// ----------------------------------------------------------------------------------- data tools

route(tablesRouter, 'post', '/tables/:t/dedupe', { ...tag, summary: 'Find (preview) or remove duplicate rows by columns', body: z.object({ column_ids: z.array(z.string()).min(1), keep: z.enum(['first', 'last']).default('first'), preview: z.boolean().default(true) }), minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(z.object({ column_ids: z.array(z.string()).min(1), keep: z.enum(['first', 'last']).default('first'), preview: z.boolean().default(true) }), req.body);
  const t = tbl(req);
  return b.preview ? T.findDuplicates(req.ws!.id, t.id, b.column_ids) : T.removeDuplicates(req.ws!.id, t.id, b.column_ids, b.keep, req.auth!.userId);
}));

const frBody = z.object({ find: z.string().min(1).max(500), replace: z.string().max(5000), column_ids: z.array(z.string()).optional(), match_case: z.boolean().optional(), whole_cell: z.boolean().optional(), preview: z.boolean().default(true) });
route(tablesRouter, 'post', '/tables/:t/find-replace', { ...tag, summary: 'Find and replace in input columns (preview or apply)', body: frBody, minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(frBody, req.body);
  return T.findReplace(req.ws!.id, tbl(req).id, { find: b.find, replace: b.replace, columnIds: b.column_ids, matchCase: b.match_case, wholeCell: b.whole_cell, preview: b.preview }, req.auth!.userId);
}));

async function parseUpload(buf: Buffer, format: string): Promise<Record<string, any>[]> {
  if (format === 'xlsx') {
    const ExcelJS = await excel();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const headers: string[] = [];
    const out: Record<string, any>[] = [];
    ws.eachRow((row, i) => {
      const vals = (row.values as any[]).slice(1).map((v) => (v && typeof v === 'object' ? (v.text ?? v.result ?? v.hyperlink ?? (v instanceof Date ? v.toISOString() : JSON.stringify(v))) : v));
      if (i === 1) vals.forEach((v, j) => (headers[j] = String(v ?? `Column ${j + 1}`).trim()));
      else {
        const rec: Record<string, any> = {};
        headers.forEach((hname, j) => (rec[hname] = vals[j] ?? null));
        if (Object.values(rec).some((v) => v !== null && v !== '')) out.push(rec);
      }
    });
    return out;
  }
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const r = Papa.parse<Record<string, any>>(text, { header: true, skipEmptyLines: 'greedy', transformHeader: (hd) => hd.trim() });
  if (r.errors.length && !r.data.length) throw badRequest(`CSV parse error: ${r.errors[0].message}`);
  return r.data;
}

route(
  tablesRouter,
  'post',
  '/tables/:t/import',
  { ...tag, summary: 'Import CSV or XLSX (raw file body; ?format=csv|xlsx&dedupe_column_id=&create_columns=true&mapping=JSON)', minRole: 'editor' },
  workspace('editor'),
  express.raw({ type: () => true, limit: '60mb' }),
  h(async (req) => {
    const t = tbl(req);
    const format = String(req.query.format ?? (String(req.headers['content-type']).includes('sheet') ? 'xlsx' : 'csv'));
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Upload a CSV or XLSX file as the request body');
    let records = await parseUpload(req.body, format);
    if (req.query.mapping) {
      const mapping = parseJson<Record<string, string>>(String(req.query.mapping), {});
      records = records.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => mapping[k] && mapping[k] !== '__skip__').map(([k, v]) => [mapping[k] === '__new__' ? k : mapping[k], v])));
    }
    const result = T.insertRows(req.ws!.id, t.id, records, { source: 'import', userId: req.auth!.userId, dedupeColumnId: req.query.dedupe_column_id ? String(req.query.dedupe_column_id) : null, byName: true, createMissingColumns: req.query.create_columns !== 'false' });
    audit(req.ws!.id, actor(req), 'table.imported', { type: 'table', id: t.id }, { rows: result.inserted, format }, req.ip);
    return { parsed: records.length, ...result, ids: undefined };
  }),
);

route(tablesRouter, 'post', '/import/preview', { ...tag, summary: 'Parse a CSV/XLSX file and return headers and sample rows (for column mapping)', minRole: 'editor' }, workspace('editor'), express.raw({ type: () => true, limit: '60mb' }), h(async (req) => {
  const format = String(req.query.format ?? 'csv');
  const records = await parseUpload(req.body, format);
  const headers = [...new Set(records.flatMap((r) => Object.keys(r)))];
  return { headers, rows: records.length, sample: records.slice(0, 10) };
}));

route(tablesRouter, 'get', '/tables/:t/export', { ...tag, summary: 'Export a table or view as CSV or XLSX (?format=csv|xlsx&view_id=)' }, workspace('viewer'), async (req, res, next) => {
  try {
    const t = tbl(req);
    const cols = T.listColumns(t.id);
    const q = viewQuery(t.id, { view_id: req.query.view_id ? String(req.query.view_id) : undefined, limit: 5000 });
    const view = req.query.view_id ? one<any>('SELECT config FROM views WHERE id = ?', req.query.view_id) : null;
    const hidden = new Set<string>(parseJson<any>(view?.config, {}).hidden ?? []);
    const visible = cols.filter((c) => !c.hidden && !hidden.has(c.id));
    const rows: T.TableRow[] = [];
    for (let offset = 0; ; offset += 5000) {
      const page = T.queryRows(t.id, { ...q, limit: 5000, offset });
      rows.push(...page.rows);
      if (page.rows.length < 5000) break;
    }
    const cellText = (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v);
    const records = rows.map((r) => Object.fromEntries(visible.map((c) => [c.name, r.cells[c.id]?.s === 'skipped' ? '' : cellText(r.data[c.id])])));
    const safe = t.name.replace(/[^a-z0-9\-_ ]/gi, '').trim() || 'export';
    audit(req.ws!.id, actor(req), 'table.exported', { type: 'table', id: t.id }, { rows: rows.length, format: req.query.format ?? 'csv' }, req.ip);
    if (req.query.format === 'xlsx') {
      const ExcelJS = await excel();
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(safe.slice(0, 31));
      ws.columns = visible.map((c) => ({ header: c.name, key: c.name, width: Math.min(60, Math.max(12, Math.round(c.width / 8))) }));
      ws.getRow(1).font = { bold: true };
      for (const r of records) ws.addRow(r);
      res.setHeader('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('content-disposition', `attachment; filename="${safe}.xlsx"`);
      res.end(Buffer.from(await wb.xlsx.writeBuffer()));
      return;
    }
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="${safe}.csv"`);
    res.end('﻿' + Papa.unparse({ fields: visible.map((c) => c.name), data: records.map((r) => visible.map((c) => r[c.name])) }));
  } catch (e) {
    next(e);
  }
});

// ----------------------------------------------------------------------------------- schedules & webhook sources

const schedBody = z.object({ cron: z.string().min(9).max(100), timezone: z.string().max(64).default('UTC'), column_ids: z.array(z.string()).optional(), scope: scopeSchema.optional(), enabled: z.boolean().default(true) });
route(tablesRouter, 'put', '/tables/:t/schedule', { ...tag, summary: 'Schedule recurring column runs (cron)', body: schedBody, minRole: 'editor' }, workspace('editor'), h((req) => {
  const b = parse(schedBody, req.body);
  const err = validateCron(b.cron, b.timezone);
  if (err) throw badRequest(`Invalid schedule: ${err}`);
  const t = tbl(req);
  upsertSchedule({ workspaceId: req.ws!.id, kind: 'table_run', targetId: t.id, cron: b.cron, timezone: b.timezone, payload: { columnIds: b.column_ids, scope: b.scope ?? { type: 'all' } }, enabled: b.enabled, userId: req.auth!.userId });
  return getSchedule(req.ws!.id, 'table_run', t.id);
}));
route(tablesRouter, 'delete', '/tables/:t/schedule', { ...tag, summary: 'Remove the table schedule', minRole: 'editor' }, workspace('editor'), h((req) => {
  removeSchedule(req.ws!.id, 'table_run', tbl(req).id);
  return { ok: true };
}));

route(tablesRouter, 'post', '/tables/:t/webhooks', { ...tag, summary: 'Create an inbound webhook that adds rows (token shown once)', minRole: 'editor' }, workspace('editor'), h((req, res) => {
  const t = tbl(req);
  const token = randomToken(24);
  const w = insert('webhook_endpoints', { id: newId('whk'), workspace_id: req.ws!.id, target_type: 'table', target_id: t.id, token, secret: req.body?.secret ?? null, enabled: 1, request_count: 0, created_at: now() });
  res.status(201);
  return { ...w, url: `/hooks/${token}` };
}));
route(tablesRouter, 'delete', '/tables/:t/webhooks/:id', { ...tag, summary: 'Delete a webhook source', minRole: 'editor' }, workspace('editor'), h((req) => {
  if (!run('DELETE FROM webhook_endpoints WHERE id = ? AND workspace_id = ?', req.params.id, req.ws!.id).changes) throw notFound('Webhook');
  return { ok: true };
}));

// ----------------------------------------------------------------------------------- formulas & waterfalls

route(tablesRouter, 'post', '/tables/:t/formula/test', { ...tag, summary: 'Evaluate a formula against sample rows', body: z.object({ expression: z.string().max(10_000), row_ids: z.array(z.string()).max(20).optional() }) }, workspace('viewer'), h((req) => {
  const t = tbl(req);
  const b = parse(z.object({ expression: z.string().max(10_000), row_ids: z.array(z.string()).max(20).optional() }), req.body);
  const cols = T.listColumns(t.id);
  const expr = T.normalizeRefs(b.expression, cols);
  try {
    parseFormula(expr);
  } catch (e: any) {
    return { ok: false, error: e.message, pos: e.pos };
  }
  const rows = b.row_ids?.length ? T.queryRows(t.id, { rowIds: b.row_ids }).rows : T.queryRows(t.id, { limit: 5 }).rows;
  return {
    ok: true,
    results: rows.map((r) => {
      try {
        return { row_id: r.id, value: evaluate(expr, { ref: T.rowResolver(r, cols) }) };
      } catch (e: any) {
        return { row_id: r.id, error: e instanceof FormulaError ? e.message : String(e) };
      }
    }),
  };
}));

route(tablesRouter, 'get', '/formula/functions', { ...tag, summary: 'Formula function reference' }, workspace('viewer'), h(() => ({ functions: Object.keys(FUNCTIONS).sort(), globals: ['Math', 'JSON', 'Object', 'Array', 'Number', 'String', 'Boolean', '_ (lodash subset)'] })));

route(tablesRouter, 'post', '/tables/:t/formula/generate', { ...tag, summary: 'Generate a formula from a description (sends the column list, never row data)', body: z.object({ description: z.string().min(3).max(2000) }), minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const t = tbl(req);
  const cols = T.listColumns(t.id);
  const description = parse(z.object({ description: z.string().min(3).max(2000) }), req.body).description;
  const schema = cols.map((c) => `{{${c.name}}} (${c.data_type}${c.kind !== 'input' ? `, ${c.kind}` : ''})`).join('\n');
  const r = await complete(req.ws!.id, {
    system:
      'You write formulas for a spreadsheet whose formula language is a JavaScript expression subset. Reference columns as {{Column Name}}. Allowed: literals, + - * / % **, comparisons, && || ?? !, ternary, optional chaining, template literals, arrow functions with array methods (map/filter/find/some/every/reduce/join/slice/includes), string methods, Math, JSON, Object.keys/values/entries, Number(), String(), lodash subset as _ (get, uniq, sortBy, groupBy, pick, kebabCase, capitalize, truncate, sum, mean), and helpers: ' +
      Object.keys(FUNCTIONS).join(', ') +
      '. No statements, assignments, loops, `function`, `new`, regex literals or globals other than those listed. Return a single expression.',
    prompt: `Columns:\n${schema}\n\nWrite a formula that: ${description}`,
    schema: { type: 'object', properties: { expression: { type: 'string' }, explanation: { type: 'string' } } },
    effort: 'low',
  });
  const expr = String(r.json?.expression ?? '');
  try {
    parseFormula(T.normalizeRefs(expr, cols));
    return { expression: expr, explanation: r.json?.explanation ?? '', valid: true };
  } catch (e: any) {
    return { expression: expr, explanation: r.json?.explanation ?? '', valid: false, error: e.message };
  }
}));

route(tablesRouter, 'get', '/waterfalls/targets', { ...tag, summary: 'Waterfall targets' }, workspace('viewer'), h(() => TARGETS));
route(tablesRouter, 'get', '/waterfalls/preset', { ...tag, summary: 'Suggested provider order and validation for a waterfall target' }, workspace('viewer'), h((req) => {
  const cols = req.query.table_id ? T.listColumns(T.getTable(req.ws!.id, String(req.query.table_id)).id).map((c) => c.name) : [];
  return presetFor(req.ws!.id, String(req.query.target ?? 'work_email'), cols);
}));

export { HttpError };
