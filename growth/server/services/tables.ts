// Workbooks, folders, tables, columns, views and rows: the spreadsheet engine. Formula columns are materialized
// into rows.data and recomputed (in dependency order) whenever a row's inputs change.
import { one, all, run, insert, update, newId, now, tx, parseJson } from '../db/index.ts';
import { badRequest, notFound, conflict, planLimit } from '../lib/http.ts';
import { evaluate, parse, references, FormulaError, stringify, getPath } from '../lib/formula.ts';
import { compileGroup, type FilterGroup } from '../lib/filters.ts';
import { publish } from '../lib/events.ts';
import { getPlan } from '../lib/credits.ts';
import { indexEntity, removeFromIndex } from './search.ts';

export const DATA_TYPES = ['text', 'number', 'date', 'url', 'email', 'checkbox', 'json', 'select', 'phone', 'currency', 'image'] as const;
export const COLUMN_KINDS = ['input', 'formula', 'enrichment', 'waterfall', 'ai', 'agent', 'http', 'lookup', 'function', 'action', 'send_to_table', 'field'] as const;
export const COMPUTED_KINDS = new Set(['enrichment', 'waterfall', 'ai', 'agent', 'http', 'lookup', 'function', 'action', 'send_to_table']);

export interface Column {
  id: string;
  table_id: string;
  name: string;
  data_type: string;
  kind: string;
  config: Record<string, any>;
  position: number;
  width: number;
  hidden: number;
  pinned: number;
  auto_run: number;
  parent_column_id: string | null;
  validation: Record<string, any>;
}

export interface TableRow {
  id: string;
  table_id: string;
  position: number;
  data: Record<string, any>;
  cells: Record<string, any>;
  source: string;
  source_ref: string | null;
  created_at: string;
  updated_at: string;
}

// ------------------------------------------------------------------------------------- folders & workbooks

export function listTree(workspaceId: string) {
  const folders = all<any>('SELECT * FROM folders WHERE workspace_id = ? ORDER BY position, name', workspaceId);
  const workbooks = all<any>('SELECT * FROM workbooks WHERE workspace_id = ? AND archived_at IS NULL ORDER BY updated_at DESC', workspaceId);
  const tables = all<any>('SELECT id, workbook_id, name, entity, row_count, updated_at, position FROM tables WHERE workspace_id = ? ORDER BY position, created_at', workspaceId);
  return { folders, workbooks: workbooks.map((w) => ({ ...w, tables: tables.filter((t) => t.workbook_id === w.id) })) };
}

export function createFolder(workspaceId: string, name: string, parentId: string | null = null) {
  if (parentId && !one('SELECT 1 FROM folders WHERE id = ? AND workspace_id = ?', parentId, workspaceId)) throw notFound('Folder');
  return insert('folders', { id: newId('fld'), workspace_id: workspaceId, parent_id: parentId, name, position: Date.now(), created_at: now() });
}

export function createWorkbook(workspaceId: string, name: string, userId: string | null, folderId: string | null = null, description = '') {
  if (folderId && !one('SELECT 1 FROM folders WHERE id = ? AND workspace_id = ?', folderId, workspaceId)) throw notFound('Folder');
  const wb = insert('workbooks', { id: newId('wbk'), workspace_id: workspaceId, folder_id: folderId, name, description, created_by: userId, created_at: now(), updated_at: now() });
  indexEntity(workspaceId, 'workbook', wb.id, name, description, `/tables?workbook=${wb.id}`);
  return wb;
}

export function getWorkbook(workspaceId: string, id: string) {
  const wb = one<any>('SELECT * FROM workbooks WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!wb) throw notFound('Workbook');
  return wb;
}

// ------------------------------------------------------------------------------------- tables

const DEFAULT_COLUMNS: Record<string, { name: string; data_type: string }[]> = {
  companies: [
    { name: 'Company Name', data_type: 'text' },
    { name: 'Domain', data_type: 'url' },
    { name: 'Industry', data_type: 'text' },
    { name: 'Country', data_type: 'text' },
  ],
  people: [
    { name: 'Full Name', data_type: 'text' },
    { name: 'First Name', data_type: 'text' },
    { name: 'Last Name', data_type: 'text' },
    { name: 'Job Title', data_type: 'text' },
    { name: 'Company Name', data_type: 'text' },
    { name: 'Company Domain', data_type: 'url' },
    { name: 'LinkedIn URL', data_type: 'url' },
  ],
  jobs: [
    { name: 'Job Title', data_type: 'text' },
    { name: 'Company Domain', data_type: 'url' },
    { name: 'Location', data_type: 'text' },
    { name: 'Job URL', data_type: 'url' },
  ],
  generic: [
    { name: 'Name', data_type: 'text' },
    { name: 'Notes', data_type: 'text' },
  ],
};

export function getTable(workspaceId: string, tableId: string) {
  const t = one<any>('SELECT * FROM tables WHERE id = ? AND workspace_id = ?', tableId, workspaceId);
  if (!t) throw notFound('Table');
  return { ...t, settings: parseJson(t.settings, {}) };
}

export function createTable(
  workspaceId: string,
  opts: { workbookId?: string | null; workbookName?: string; name: string; entity?: string; description?: string; columns?: { name: string; data_type?: string }[]; userId: string | null },
) {
  return tx(() => {
    const wbId = opts.workbookId ?? createWorkbook(workspaceId, opts.workbookName ?? opts.name, opts.userId).id;
    getWorkbook(workspaceId, wbId);
    const plan = getPlan(one<any>('SELECT plan_id FROM workspaces WHERE id = ?', workspaceId)!.plan_id);
    const count = one<any>('SELECT COUNT(*) AS n FROM tables WHERE workspace_id = ?', workspaceId)!.n;
    if (count >= plan.tables) throw planLimit(`Your ${plan.name} plan allows ${plan.tables} tables. Upgrade to create more.`);
    const id = newId('tbl');
    const entity = opts.entity ?? 'generic';
    insert('tables', {
      id,
      workspace_id: workspaceId,
      workbook_id: wbId,
      name: opts.name,
      description: opts.description ?? '',
      entity,
      settings: { auto_run: true },
      row_count: 0,
      next_position: 1,
      position: Date.now(),
      created_by: opts.userId,
      created_at: now(),
      updated_at: now(),
    });
    const cols = opts.columns ?? DEFAULT_COLUMNS[entity] ?? DEFAULT_COLUMNS.generic;
    cols.forEach((c, i) => insertColumn(id, { name: c.name, data_type: c.data_type ?? 'text', kind: 'input', position: i + 1 }));
    insert('views', { id: newId('vw'), table_id: id, name: 'Default view', config: {}, is_default: 1, created_by: opts.userId, created_at: now(), updated_at: now() });
    run('UPDATE workbooks SET updated_at = ? WHERE id = ?', now(), wbId);
    indexEntity(workspaceId, 'table', id, opts.name, opts.description ?? '', `/tables/${id}`);
    return getTable(workspaceId, id);
  });
}

export function updateTable(workspaceId: string, tableId: string, patch: { name?: string; description?: string; settings?: Record<string, any>; workbook_id?: string }) {
  const t = getTable(workspaceId, tableId);
  if (patch.workbook_id) getWorkbook(workspaceId, patch.workbook_id);
  update('tables', tableId, {
    name: patch.name,
    description: patch.description,
    workbook_id: patch.workbook_id,
    settings: patch.settings ? JSON.stringify({ ...t.settings, ...patch.settings }) : undefined,
    updated_at: now(),
  });
  const next = getTable(workspaceId, tableId);
  indexEntity(workspaceId, 'table', tableId, next.name, next.description, `/tables/${tableId}`);
  return next;
}

export function deleteTable(workspaceId: string, tableId: string) {
  getTable(workspaceId, tableId);
  run('DELETE FROM tables WHERE id = ? AND workspace_id = ?', tableId, workspaceId);
  run("UPDATE jobs SET status = 'cancelled', finished_at = ? WHERE status = 'queued' AND payload LIKE ?", now(), `%${tableId}%`);
  removeFromIndex(workspaceId, 'table', tableId);
}

// Copies a table's columns (remapping column ids inside configs) and optionally its rows.
export function duplicateTable(workspaceId: string, tableId: string, userId: string | null, withRows = true, name?: string) {
  const src = getTable(workspaceId, tableId);
  return tx(() => {
    const id = newId('tbl');
    insert('tables', { ...src, id, name: name ?? `${src.name} (copy)`, settings: src.settings, row_count: 0, next_position: 1, created_by: userId, created_at: now(), updated_at: now() });
    const cols = listColumns(tableId);
    const map = new Map<string, string>();
    for (const c of cols) map.set(c.id, newId('col'));
    const remap = (v: any) => JSON.parse(JSON.stringify(v).replace(/col_[a-z0-9]{14}/g, (m) => map.get(m) ?? m));
    for (const c of cols) {
      insert('columns', { ...c, id: map.get(c.id)!, table_id: id, config: remap(c.config), validation: c.validation, parent_column_id: c.parent_column_id ? map.get(c.parent_column_id) ?? null : null, created_at: now(), updated_at: now() });
    }
    for (const v of all<any>('SELECT * FROM views WHERE table_id = ?', tableId)) insert('views', { ...v, id: newId('vw'), table_id: id, config: remap(parseJson(v.config, {})), created_at: now(), updated_at: now() });
    if (withRows) {
      let n = 0;
      for (const r of all<any>('SELECT * FROM rows WHERE table_id = ? ORDER BY position', tableId)) {
        insert('rows', { id: newId('row'), table_id: id, position: ++n, data: remap(parseJson(r.data, {})), cells: remap(parseJson(r.cells, {})), source: 'duplicate', source_ref: r.id, created_at: now(), updated_at: now() });
      }
      run('UPDATE tables SET row_count = ?, next_position = ? WHERE id = ?', n, n + 1, id);
    }
    indexEntity(workspaceId, 'table', id, name ?? `${src.name} (copy)`, src.description, `/tables/${id}`);
    return getTable(workspaceId, id);
  });
}

// ------------------------------------------------------------------------------------- columns

export function listColumns(tableId: string): Column[] {
  return all<any>('SELECT * FROM columns WHERE table_id = ? ORDER BY position', tableId).map((c) => ({ ...c, config: parseJson(c.config, {}), validation: parseJson(c.validation, {}) }));
}

export function getColumn(tableId: string, columnId: string): Column {
  const c = one<any>('SELECT * FROM columns WHERE id = ? AND table_id = ?', columnId, tableId);
  if (!c) throw notFound('Column');
  return { ...c, config: parseJson(c.config, {}), validation: parseJson(c.validation, {}) };
}

function insertColumn(tableId: string, c: Partial<Omit<Column, 'auto_run' | 'hidden' | 'pinned'>> & { name: string; auto_run?: boolean | number; hidden?: boolean | number; pinned?: boolean | number }) {
  const id = newId('col');
  const pos = c.position ?? (one<any>('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM columns WHERE table_id = ?', tableId)!.p as number);
  insert('columns', {
    id,
    table_id: tableId,
    name: c.name,
    data_type: c.data_type ?? 'text',
    kind: c.kind ?? 'input',
    config: c.config ?? {},
    position: pos,
    width: c.width ?? 200,
    hidden: c.hidden ? 1 : 0,
    pinned: c.pinned ? 1 : 0,
    auto_run: c.auto_run ? 1 : 0,
    parent_column_id: c.parent_column_id ?? null,
    validation: c.validation ?? {},
    created_at: now(),
    updated_at: now(),
  });
  return id;
}

// Rewrites {{Column Name}} references to {{col_id}} so renames never break formulas/templates.
// A reference is a column id or name, optionally followed by a path into a structured value:
// {{Firmographics.employees}} or {{col_x.contacts.0.email}}. The longest matching column name wins.
export function findRef(ref: string, cols: Column[]): { col: Column; path: string | null } | null {
  const r = String(ref).trim();
  const byKey = (k: string) => cols.find((x) => x.id === k) ?? cols.find((x) => x.name.toLowerCase() === k.toLowerCase());
  const whole = byKey(r);
  if (whole) return { col: whole, path: null };
  for (let i = r.lastIndexOf('.'); i > 0; i = r.lastIndexOf('.', i - 1)) {
    const c = byKey(r.slice(0, i));
    if (c) return { col: c, path: r.slice(i + 1) };
  }
  return null;
}

export function normalizeRefs(text: string, cols: Column[]): string {
  return String(text ?? '').replace(/\{\{\s*([^}|]+?)\s*(\|[^}]*)?\}\}/g, (m, ref, fb) => {
    const f = findRef(ref, cols);
    return f ? `{{${f.col.id}${f.path ? `.${f.path}` : ''}${fb ?? ''}}}` : m;
  });
}

export function displayRefs(text: string, cols: Column[]): string {
  return String(text ?? '').replace(/\{\{\s*(col_[a-z0-9]+)((?:\.[^}|]+?)?)\s*(\|[^}]*)?\}\}/g, (m, id, path, fb) => {
    const c = cols.find((x) => x.id === id);
    return c ? `{{${c.name}${path ?? ''}${fb ?? ''}}}` : m;
  });
}

const TEMPLATE_FIELDS = ['expression', 'prompt', 'system', 'url', 'body', 'run_if', 'value_template', 'instructions'];

function normalizeConfig(config: any, cols: Column[]): any {
  if (typeof config === 'string') return normalizeRefs(config, cols);
  if (Array.isArray(config)) return config.map((c) => normalizeConfig(c, cols));
  if (config && typeof config === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(config)) out[k] = typeof v === 'string' && (TEMPLATE_FIELDS.includes(k) || v.includes('{{')) ? normalizeRefs(v, cols) : normalizeConfig(v, cols);
    return out;
  }
  return config;
}

export function columnDependencies(col: Column, cols: Column[]): string[] {
  const deps = new Set<string>();
  const scan = (v: any) => {
    if (typeof v === 'string') for (const m of v.matchAll(/\{\{\s*(col_[a-z0-9]+)/g)) deps.add(m[1]);
    else if (Array.isArray(v)) v.forEach(scan);
    else if (v && typeof v === 'object') Object.values(v).forEach(scan);
  };
  scan(col.config);
  if (col.kind === 'field' && col.config.source_column_id) deps.add(col.config.source_column_id);
  return [...deps].filter((d) => d !== col.id && cols.some((c) => c.id === d));
}

function assertNoCycle(cols: Column[]) {
  const byId = new Map(cols.map((c) => [c.id, c]));
  const state = new Map<string, number>();
  const visit = (id: string, path: string[]) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) throw badRequest(`Circular reference: ${[...path, id].map((x) => byId.get(x)?.name ?? x).join(' → ')}`);
    state.set(id, 1);
    for (const d of columnDependencies(byId.get(id)!, cols)) visit(d, [...path, id]);
    state.set(id, 2);
  };
  for (const c of cols) visit(c.id, []);
}

// Formula columns in evaluation order.
export function formulaOrder(cols: Column[]): Column[] {
  const formulas = cols.filter((c) => c.kind === 'formula' || c.kind === 'field');
  const out: Column[] = [];
  const seen = new Set<string>();
  const visit = (c: Column) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    for (const d of columnDependencies(c, cols)) {
      const dc = formulas.find((f) => f.id === d);
      if (dc) visit(dc);
    }
    out.push(c);
  };
  formulas.forEach(visit);
  return out;
}

export function addColumn(
  workspaceId: string,
  tableId: string,
  input: { name: string; data_type?: string; kind?: string; config?: Record<string, any>; auto_run?: boolean; width?: number; position?: number; parent_column_id?: string | null; validation?: Record<string, any> },
) {
  getTable(workspaceId, tableId);
  const cols = listColumns(tableId);
  if (cols.length >= 300) throw badRequest('Tables are limited to 300 columns');
  if (cols.some((c) => c.name.toLowerCase() === input.name.trim().toLowerCase())) throw conflict(`A column named "${input.name}" already exists`);
  const kind = input.kind ?? 'input';
  if (!COLUMN_KINDS.includes(kind as any)) throw badRequest(`Unknown column kind ${kind}`);
  const config = normalizeConfig(input.config ?? {}, cols);
  validateColumnConfig(kind, config, cols);
  const id = tx(() => {
    const cid = insertColumn(tableId, { ...input, name: input.name.trim(), kind, config, auto_run: input.auto_run ?? COMPUTED_KINDS.has(kind) });
    assertNoCycle(listColumns(tableId));
    return cid;
  });
  run('UPDATE tables SET updated_at = ? WHERE id = ?', now(), tableId);
  if (kind === 'formula' || kind === 'field') recomputeTable(workspaceId, tableId);
  publish(workspaceId, { channel: `table:${tableId}`, type: 'schema' });
  return getColumn(tableId, id);
}

export function validateColumnConfig(kind: string, config: any, cols: Column[]) {
  if (kind === 'formula') {
    if (!config.expression) throw badRequest('Formula columns need an expression');
    try {
      parse(config.expression);
    } catch (e: any) {
      throw badRequest(`Formula error: ${e.message}`);
    }
    for (const ref of references(config.expression)) if (!findRef(ref, cols)) throw badRequest(`Unknown column reference {{${ref}}}`);
  }
  if (config.run_if) {
    try {
      parse(config.run_if);
    } catch (e: any) {
      throw badRequest(`Run condition error: ${e.message}`);
    }
  }
  if (kind === 'enrichment' || kind === 'action') {
    if (!config.provider || !config.operation) throw badRequest('Choose a provider and operation');
  }
  if (kind === 'waterfall' && !(config.steps?.length > 0)) throw badRequest('A waterfall needs at least one provider step');
  if (kind === 'ai' && !config.prompt) throw badRequest('AI columns need a prompt');
  if (kind === 'agent' && !config.agent_id && !config.prompt) throw badRequest('Choose an agent or write research instructions');
  if (kind === 'http' && !config.url) throw badRequest('HTTP columns need a URL');
  if (kind === 'lookup' && (!config.table_id || !config.match_column_id)) throw badRequest('Lookups need a target table and match column');
  if (kind === 'function' && !config.function_id) throw badRequest('Choose a function');
  if (kind === 'send_to_table' && !config.table_id) throw badRequest('Choose a destination table');
  if (kind === 'field' && !config.source_column_id) throw badRequest('Field columns need a source column');
}

export function updateColumn(workspaceId: string, tableId: string, columnId: string, patch: Partial<Pick<Column, 'name' | 'data_type' | 'config' | 'width' | 'hidden' | 'pinned' | 'position' | 'validation'>> & { auto_run?: boolean; mark_stale?: boolean }) {
  getTable(workspaceId, tableId);
  const col = getColumn(tableId, columnId);
  const cols = listColumns(tableId);
  if (patch.name && cols.some((c) => c.id !== columnId && c.name.toLowerCase() === patch.name!.trim().toLowerCase())) throw conflict(`A column named "${patch.name}" already exists`);
  let config: any;
  if (patch.config) {
    config = normalizeConfig({ ...col.config, ...patch.config }, cols);
    validateColumnConfig(col.kind, config, cols);
  }
  tx(() => {
    update('columns', columnId, {
      name: patch.name?.trim(),
      data_type: patch.data_type,
      config: config ? JSON.stringify(config) : undefined,
      width: patch.width,
      hidden: patch.hidden === undefined ? undefined : patch.hidden ? 1 : 0,
      pinned: patch.pinned === undefined ? undefined : patch.pinned ? 1 : 0,
      position: patch.position,
      auto_run: patch.auto_run === undefined ? undefined : patch.auto_run ? 1 : 0,
      validation: patch.validation ? JSON.stringify(patch.validation) : undefined,
      updated_at: now(),
    });
    assertNoCycle(listColumns(tableId));
  });
  if (config && (col.kind === 'formula' || col.kind === 'field')) recomputeTable(workspaceId, tableId);
  // Editing a computed column's configuration marks existing results stale rather than silently re-running paid work.
  if (config && COMPUTED_KINDS.has(col.kind) && patch.mark_stale !== false) markStale(tableId, columnId);
  publish(workspaceId, { channel: `table:${tableId}`, type: 'schema' });
  return getColumn(tableId, columnId);
}

function markStale(tableId: string, columnId: string) {
  for (const r of all<any>('SELECT id, cells FROM rows WHERE table_id = ?', tableId)) {
    const cells = parseJson(r.cells, {} as any);
    if (cells[columnId]?.s === 'success' || cells[columnId]?.s === 'no_result') {
      cells[columnId] = { ...cells[columnId], stale: true };
      run('UPDATE rows SET cells = ? WHERE id = ?', JSON.stringify(cells), r.id);
    }
  }
}

export function deleteColumn(workspaceId: string, tableId: string, columnId: string) {
  getTable(workspaceId, tableId);
  getColumn(tableId, columnId);
  const cols = listColumns(tableId);
  const dependents = cols.filter((c) => c.id !== columnId && c.parent_column_id !== columnId && columnDependencies(c, cols).includes(columnId));
  if (dependents.length) throw conflict(`Column is used by: ${dependents.map((d) => d.name).join(', ')}. Update those first.`);
  tx(() => {
    const ids = [columnId, ...cols.filter((c) => c.parent_column_id === columnId).map((c) => c.id)];
    for (const id of ids) run('DELETE FROM columns WHERE id = ?', id);
    for (const r of all<any>('SELECT id, data, cells FROM rows WHERE table_id = ?', tableId)) {
      const data = parseJson(r.data, {} as any);
      const cells = parseJson(r.cells, {} as any);
      for (const id of ids) {
        delete data[id];
        delete cells[id];
      }
      run('UPDATE rows SET data = ?, cells = ? WHERE id = ?', JSON.stringify(data), JSON.stringify(cells), r.id);
    }
  });
  publish(workspaceId, { channel: `table:${tableId}`, type: 'schema' });
}

export function reorderColumns(workspaceId: string, tableId: string, order: string[]) {
  getTable(workspaceId, tableId);
  tx(() => order.forEach((id, i) => run('UPDATE columns SET position = ? WHERE id = ? AND table_id = ?', i + 1, id, tableId)));
  publish(workspaceId, { channel: `table:${tableId}`, type: 'schema' });
  return listColumns(tableId);
}

// ------------------------------------------------------------------------------------- values & validation

export function coerce(value: any, dataType: string): any {
  if (value === undefined || value === null || value === '') return null;
  switch (dataType) {
    case 'number':
    case 'currency': {
      if (typeof value === 'number') return value;
      const n = Number(String(value).replace(/[$,%\s]/g, ''));
      return Number.isFinite(n) ? n : String(value);
    }
    case 'checkbox':
      return value === true || value === 1 || ['true', '1', 'yes', 'y', 'x', '✓'].includes(String(value).toLowerCase());
    case 'json':
      if (typeof value === 'string') {
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }
      return value;
    case 'date': {
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value;
      const d = new Date(value);
      return isNaN(d.getTime()) ? String(value) : d.toISOString();
    }
    case 'email':
      return String(value).trim().toLowerCase();
    case 'url': {
      const s = String(value).trim();
      return s;
    }
    default:
      return typeof value === 'object' ? value : String(value);
  }
}

export function validateValue(col: Column, value: any): string | null {
  const v = col.validation ?? {};
  const empty = value === null || value === undefined || value === '';
  if (v.required && empty) return `${col.name} is required`;
  if (empty) return null;
  if (col.data_type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value))) return `${col.name}: not a valid email`;
  if ((col.data_type === 'number' || col.data_type === 'currency') && typeof value !== 'number') return `${col.name}: not a number`;
  if (col.data_type === 'url' && !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(String(value))) return `${col.name}: not a valid URL or domain`;
  if (v.regex) {
    try {
      if (String(v.regex).length <= 300 && !new RegExp(v.regex).test(String(value))) return `${col.name}: does not match ${v.regex}`;
    } catch {
      /* invalid validation regex is ignored */
    }
  }
  if (v.min !== undefined && Number(value) < v.min) return `${col.name}: must be ≥ ${v.min}`;
  if (v.max !== undefined && Number(value) > v.max) return `${col.name}: must be ≤ ${v.max}`;
  if (Array.isArray(v.allowed) && v.allowed.length && !v.allowed.map(String).includes(String(value))) return `${col.name}: must be one of ${v.allowed.join(', ')}`;
  return null;
}

// Resolver for {{ref}} in formulas/templates against one row.
export function rowResolver(row: { data: Record<string, any> }, cols: Column[]) {
  return (ref: string) => {
    const f = findRef(ref, cols);
    if (!f) {
      if (ref === 'row_id') return (row as any).id;
      throw new FormulaError(`Unknown column {{${ref}}}`);
    }
    const v = row.data[f.col.id] ?? null;
    return f.path ? getPath(v, f.path) ?? null : v;
  };
}

// Recomputes formula/field columns for one row in place. Returns the column ids whose values changed.
export function computeFormulas(row: { id?: string; data: Record<string, any>; cells: Record<string, any> }, cols: Column[]): string[] {
  const changed: string[] = [];
  for (const c of formulaOrder(cols)) {
    let v: any;
    let err: string | null = null;
    try {
      if (c.kind === 'field') {
        const src = row.data[c.config.source_column_id];
        v = src && typeof src === 'object' ? getAt(src, c.config.path) : null;
      } else {
        v = evaluate(c.config.expression, { ref: rowResolver(row, cols) });
      }
      if (typeof v === 'number' && !Number.isFinite(v)) v = null;
    } catch (e: any) {
      err = e.message;
      v = null;
    }
    const prev = row.data[c.id];
    if (JSON.stringify(prev ?? null) !== JSON.stringify(v ?? null) || (err && row.cells[c.id]?.e !== err) || (!err && row.cells[c.id]?.e)) {
      row.data[c.id] = v;
      if (err) row.cells[c.id] = { s: 'error', e: err, t: now() };
      else delete row.cells[c.id];
      changed.push(c.id);
    }
  }
  return changed;
}

function getAt(obj: any, path: string) {
  if (!path) return obj;
  let cur = obj;
  for (const p of String(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return null;
    cur = Object.hasOwn(cur, p) ? cur[p] : null;
  }
  return cur ?? null;
}

export function recomputeTable(workspaceId: string, tableId: string) {
  const cols = listColumns(tableId);
  if (!cols.some((c) => c.kind === 'formula' || c.kind === 'field')) return 0;
  let n = 0;
  tx(() => {
    for (const r of all<any>('SELECT id, data, cells FROM rows WHERE table_id = ?', tableId)) {
      const row = { id: r.id, data: parseJson(r.data, {}), cells: parseJson(r.cells, {}) };
      if (computeFormulas(row, cols).length) {
        run('UPDATE rows SET data = ?, cells = ?, updated_at = ? WHERE id = ?', JSON.stringify(row.data), JSON.stringify(row.cells), now(), r.id);
        n++;
      }
    }
  });
  if (n) publish(workspaceId, { channel: `table:${tableId}`, type: 'reload' });
  return n;
}

// ------------------------------------------------------------------------------------- rows

function hydrate(r: any): TableRow {
  return { ...r, data: parseJson(r.data, {}), cells: parseJson(r.cells, {}) };
}

export function getRow(tableId: string, rowId: string): TableRow {
  const r = one<any>('SELECT * FROM rows WHERE id = ? AND table_id = ?', rowId, tableId);
  if (!r) throw notFound('Row');
  return hydrate(r);
}

export interface ViewQuery {
  filter?: FilterGroup | null;
  sorts?: { column_id: string; dir: 'asc' | 'desc' }[];
  search?: string;
  limit?: number;
  offset?: number;
  rowIds?: string[];
}

function fieldSqlFor(cols: Column[]) {
  return (field: string) => {
    if (field === 'created_at' || field === 'updated_at' || field === 'source') return field;
    if (field.startsWith('status:')) {
      const id = field.slice(7);
      return cols.some((c) => c.id === id) ? `json_extract(cells, '$."${id}".s')` : null;
    }
    const c = cols.find((x) => x.id === field) ?? cols.find((x) => x.name.toLowerCase() === field.toLowerCase());
    return c ? `json_extract(data, '$."${c.id}"')` : null;
  };
}

export function queryRows(tableId: string, q: ViewQuery = {}) {
  const cols = listColumns(tableId);
  const where: string[] = ['table_id = ?'];
  const params: any[] = [tableId];
  const f = compileGroup(q.filter ?? null, fieldSqlFor(cols));
  where.push(`(${f.sql})`);
  params.push(...f.params);
  if (q.search?.trim()) {
    where.push('INSTR(LOWER(data), LOWER(?)) > 0');
    params.push(q.search.trim());
  }
  if (q.rowIds?.length) {
    where.push(`id IN (${q.rowIds.map(() => '?').join(',')})`);
    params.push(...q.rowIds);
  }
  const order: string[] = [];
  for (const s of q.sorts ?? []) {
    const c = cols.find((x) => x.id === s.column_id);
    if (!c) continue;
    const expr = ['number', 'currency'].includes(c.data_type) ? `CAST(json_extract(data, '$."${c.id}"') AS REAL)` : `LOWER(CAST(json_extract(data, '$."${c.id}"') AS TEXT))`;
    order.push(`(${expr} IS NULL) ASC, ${expr} ${s.dir === 'desc' ? 'DESC' : 'ASC'}`);
  }
  order.push('position ASC');
  const total = one<any>(`SELECT COUNT(*) AS n FROM rows WHERE ${where.join(' AND ')}`, ...params)!.n;
  const limit = Math.min(Math.max(q.limit ?? 200, 1), 5000);
  const rows = all<any>(`SELECT * FROM rows WHERE ${where.join(' AND ')} ORDER BY ${order.join(', ')} LIMIT ? OFFSET ?`, ...params, limit, q.offset ?? 0).map(hydrate);
  return { total, rows };
}

export function allRowIds(tableId: string, q: ViewQuery = {}): string[] {
  const cols = listColumns(tableId);
  const f = compileGroup(q.filter ?? null, fieldSqlFor(cols));
  return all<any>(`SELECT id FROM rows WHERE table_id = ? AND (${f.sql}) ORDER BY position`, tableId, ...f.params).map((r) => r.id);
}

type RowHook = (workspaceId: string, tableId: string, rowIds: string[], changedColumns: string[] | null) => void;
const rowHooks: RowHook[] = [];
// Services that react to row writes (auto-run, workflow triggers) register here.
export function onRowsChanged(fn: RowHook) {
  rowHooks.push(fn);
}
function fireHooks(workspaceId: string, tableId: string, rowIds: string[], changed: string[] | null) {
  for (const h of rowHooks) {
    try {
      h(workspaceId, tableId, rowIds, changed);
    } catch (e) {
      console.error('[tables] row hook failed', e);
    }
  }
}

function recordOp(tableId: string, userId: string | null, label: string, forward: any[], inverse: any[]) {
  if (!userId) return;
  run('DELETE FROM table_ops WHERE table_id = ? AND user_id = ? AND undone = 1', tableId, userId); // new edits clear the redo stack
  insert('table_ops', { id: newId('top'), table_id: tableId, user_id: userId, label, forward, inverse, undone: 0, created_at: now() });
  run(
    `DELETE FROM table_ops WHERE table_id = ? AND user_id = ? AND id NOT IN (SELECT id FROM table_ops WHERE table_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 100)`,
    tableId,
    userId,
    tableId,
    userId,
  );
}

export interface InsertOpts {
  source?: string;
  sourceRef?: string | null;
  userId?: string | null;
  dedupeColumnId?: string | null; // skip rows whose value in this column already exists
  skipHooks?: boolean;
  byName?: boolean; // record keys are column names (imports, webhooks)
  createMissingColumns?: boolean;
}

// Inserts rows (keys are column ids, or names with byName). Returns inserted ids and skip counts.
export function insertRows(workspaceId: string, tableId: string, records: Record<string, any>[], opts: InsertOpts = {}) {
  const table = getTable(workspaceId, tableId);
  const plan = getPlan(one<any>('SELECT plan_id FROM workspaces WHERE id = ?', workspaceId)!.plan_id);
  const limit = Math.min(plan.rowsPerTable, table.settings.row_limit ?? Infinity);
  let cols = listColumns(tableId);
  if (opts.byName && opts.createMissingColumns) {
    const names = new Set<string>();
    for (const r of records) Object.keys(r).forEach((k) => names.add(k));
    for (const n of names) {
      if (!n.trim() || cols.some((c) => c.name.toLowerCase() === n.trim().toLowerCase() || c.id === n)) continue;
      insertColumn(tableId, { name: n.trim().slice(0, 120), data_type: guessType(records.map((r) => r[n])), kind: 'input' });
    }
    cols = listColumns(tableId);
  }
  const inputCols = cols.filter((c) => c.kind === 'input' || COMPUTED_KINDS.has(c.kind));
  const dedupeCol = opts.dedupeColumnId ?? table.settings.dedupe_column_id ?? null;
  const existing = new Set<string>();
  if (dedupeCol) for (const r of all<any>(`SELECT json_extract(data, '$."${dedupeCol}"') AS v FROM rows WHERE table_id = ?`, tableId)) if (r.v !== null) existing.add(String(r.v).toLowerCase().trim());
  const ids: string[] = [];
  let skippedDuplicates = 0;
  let skippedLimit = 0;
  const errors: { index: number; error: string }[] = [];
  tx(() => {
    let count = one<any>('SELECT COUNT(*) AS n FROM rows WHERE table_id = ?', tableId)!.n;
    let pos = table.next_position;
    records.forEach((rec, index) => {
      if (count >= limit) {
        skippedLimit++;
        return;
      }
      const data: Record<string, any> = {};
      for (const [k, v] of Object.entries(rec)) {
        const c = opts.byName ? cols.find((x) => x.name.toLowerCase() === k.trim().toLowerCase()) ?? cols.find((x) => x.id === k) : cols.find((x) => x.id === k) ?? cols.find((x) => x.name.toLowerCase() === k.toLowerCase());
        if (!c || !inputCols.includes(c)) continue;
        data[c.id] = coerce(v, c.data_type);
      }
      for (const c of inputCols.filter((x) => x.kind === 'input')) {
        const err = validateValue(c, data[c.id]);
        if (err) {
          errors.push({ index, error: err });
          return;
        }
      }
      if (dedupeCol) {
        const key = data[dedupeCol] === undefined || data[dedupeCol] === null ? null : String(data[dedupeCol]).toLowerCase().trim();
        if (key && existing.has(key)) {
          skippedDuplicates++;
          return;
        }
        if (key) existing.add(key);
      }
      const row = { id: newId('row'), data, cells: {} as Record<string, any> };
      computeFormulas(row, cols);
      insert('rows', { id: row.id, table_id: tableId, position: pos++, data: row.data, cells: row.cells, source: opts.source ?? 'manual', source_ref: opts.sourceRef ?? null, created_at: now(), updated_at: now() });
      ids.push(row.id);
      count++;
    });
    run('UPDATE tables SET row_count = ?, next_position = ?, updated_at = ? WHERE id = ?', count, pos, now(), tableId);
    if (ids.length && opts.userId && records.length <= 1000) {
      recordOp(tableId, opts.userId, ids.length === 1 ? 'Add row' : `Add ${ids.length} rows`, [{ type: 'restore_rows', ids }], [{ type: 'delete_rows', ids }]);
    }
  });
  if (ids.length) {
    publish(workspaceId, { channel: `table:${tableId}`, type: 'rows_added', data: { count: ids.length } });
    if (!opts.skipHooks) fireHooks(workspaceId, tableId, ids, null);
  }
  return { inserted: ids.length, ids, skippedDuplicates, skippedLimit, errors, rowLimit: Number.isFinite(limit) ? limit : null };
}

function guessType(values: any[]): string {
  const sample = values.filter((v) => v !== null && v !== undefined && v !== '').slice(0, 50);
  if (!sample.length) return 'text';
  if (sample.every((v) => typeof v === 'number' || /^-?[\d,]+(\.\d+)?$/.test(String(v)))) return 'number';
  if (sample.every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v)))) return 'email';
  if (sample.every((v) => /^(https?:\/\/|www\.)/i.test(String(v)))) return 'url';
  if (sample.every((v) => typeof v === 'boolean' || /^(true|false)$/i.test(String(v)))) return 'checkbox';
  if (sample.every((v) => typeof v === 'object')) return 'json';
  return 'text';
}

// Sets cell values on one row (input columns, or computed columns being overwritten manually).
export function updateCells(workspaceId: string, tableId: string, rowId: string, values: Record<string, any>, userId: string | null, opts: { skipHooks?: boolean; record?: boolean } = {}) {
  const cols = listColumns(tableId);
  const row = getRow(tableId, rowId);
  const before: Record<string, any> = {};
  const changedInputs: string[] = [];
  for (const [k, v] of Object.entries(values)) {
    const c = cols.find((x) => x.id === k) ?? cols.find((x) => x.name.toLowerCase() === k.toLowerCase());
    if (!c) throw badRequest(`Unknown column ${k}`);
    if (c.kind === 'formula' || c.kind === 'field') throw badRequest(`${c.name} is computed by a formula`);
    const value = coerce(v, c.data_type);
    const err = validateValue(c, value);
    if (err) throw badRequest(err);
    before[c.id] = row.data[c.id] ?? null;
    row.data[c.id] = value;
    if (COMPUTED_KINDS.has(c.kind)) row.cells[c.id] = { s: value === null ? undefined : 'success', manual: true, t: now() };
    changedInputs.push(c.id);
  }
  const changedFormulas = computeFormulas(row, cols);
  run('UPDATE rows SET data = ?, cells = ?, updated_at = ? WHERE id = ?', JSON.stringify(row.data), JSON.stringify(row.cells), now(), rowId);
  if (opts.record !== false) recordOp(tableId, userId, 'Edit cell', [{ type: 'set', rowId, values }], [{ type: 'set', rowId, values: before }]);
  publish(workspaceId, { channel: `table:${tableId}`, type: 'row', data: { id: rowId, data: row.data, cells: row.cells } });
  if (!opts.skipHooks) fireHooks(workspaceId, tableId, [rowId], [...changedInputs, ...changedFormulas]);
  return { ...row };
}

// Writes the result of a computed cell (called by the cell runner).
export function writeCellResult(workspaceId: string, tableId: string, rowId: string, columnId: string, value: any, meta: Record<string, any>) {
  const cols = listColumns(tableId);
  const r = one<any>('SELECT * FROM rows WHERE id = ? AND table_id = ?', rowId, tableId);
  if (!r) return null; // row deleted while the job ran
  const row = hydrate(r);
  row.data[columnId] = value;
  row.cells[columnId] = { ...meta, t: now() };
  const changedFormulas = computeFormulas(row, cols);
  run('UPDATE rows SET data = ?, cells = ?, updated_at = ? WHERE id = ?', JSON.stringify(row.data), JSON.stringify(row.cells), now(), rowId);
  publish(workspaceId, { channel: `table:${tableId}`, type: 'row', data: { id: rowId, data: row.data, cells: row.cells } });
  if (meta.s === 'success' || meta.s === 'skipped' || meta.s === 'no_result') fireHooks(workspaceId, tableId, [rowId], [columnId, ...changedFormulas]);
  return row;
}

export function setCellMeta(workspaceId: string, tableId: string, rowIds: string[], columnId: string, meta: Record<string, any>) {
  tx(() => {
    for (const id of rowIds) {
      const r = one<any>('SELECT cells FROM rows WHERE id = ? AND table_id = ?', id, tableId);
      if (!r) continue;
      const cells = parseJson(r.cells, {} as any);
      cells[columnId] = { ...cells[columnId], ...meta, t: now() };
      run('UPDATE rows SET cells = ? WHERE id = ?', JSON.stringify(cells), id);
    }
  });
  publish(workspaceId, { channel: `table:${tableId}`, type: 'cell_meta', data: { rowIds: rowIds.length <= 500 ? rowIds : null, columnId, meta } });
}

export function deleteRows(workspaceId: string, tableId: string, rowIds: string[], userId: string | null) {
  getTable(workspaceId, tableId);
  const ids = [...new Set(rowIds)];
  const saved: any[] = [];
  tx(() => {
    for (const id of ids) {
      const r = one<any>('SELECT * FROM rows WHERE id = ? AND table_id = ?', id, tableId);
      if (!r) continue;
      if (ids.length <= 1000) saved.push(r);
      run('DELETE FROM rows WHERE id = ?', id);
    }
    run('UPDATE tables SET row_count = (SELECT COUNT(*) FROM rows WHERE table_id = ?), updated_at = ? WHERE id = ?', tableId, now(), tableId);
    if (saved.length) recordOp(tableId, userId, saved.length === 1 ? 'Delete row' : `Delete ${saved.length} rows`, [{ type: 'delete_rows', ids: saved.map((s) => s.id) }], [{ type: 'insert_raw', rows: saved }]);
  });
  publish(workspaceId, { channel: `table:${tableId}`, type: 'rows_deleted', data: { ids: ids.length <= 500 ? ids : null } });
  return { deleted: ids.length };
}

// ------------------------------------------------------------------------------------- undo / redo

function applyOps(workspaceId: string, tableId: string, ops: any[], userId: string | null, stash?: Map<string, any>) {
  for (const op of ops) {
    if (op.type === 'set') updateCells(workspaceId, tableId, op.rowId, op.values, userId, { record: false });
    else if (op.type === 'delete_rows') {
      for (const id of op.ids) {
        const r = one<any>('SELECT * FROM rows WHERE id = ? AND table_id = ?', id, tableId);
        if (r) stash?.set(id, r);
        run('DELETE FROM rows WHERE id = ? AND table_id = ?', id, tableId);
      }
    } else if (op.type === 'insert_raw') {
      for (const r of op.rows) if (!one('SELECT 1 FROM rows WHERE id = ?', r.id)) insert('rows', { ...r, table_id: tableId });
    } else if (op.type === 'restore_rows') {
      for (const id of op.ids) {
        const r = stash?.get(id) ?? op.rows?.find((x: any) => x.id === id);
        if (r && !one('SELECT 1 FROM rows WHERE id = ?', id)) insert('rows', { ...r, table_id: tableId });
      }
    }
  }
  run('UPDATE tables SET row_count = (SELECT COUNT(*) FROM rows WHERE table_id = ?), updated_at = ? WHERE id = ?', tableId, now(), tableId);
}

export function undo(workspaceId: string, tableId: string, userId: string) {
  const op = one<any>('SELECT * FROM table_ops WHERE table_id = ? AND user_id = ? AND undone = 0 ORDER BY created_at DESC LIMIT 1', tableId, userId);
  if (!op) return { ok: false, message: 'Nothing to undo' };
  const stash = new Map<string, any>();
  tx(() => {
    applyOps(workspaceId, tableId, parseJson(op.inverse, []), userId, stash);
    // Keep deleted rows so redo of an "add" can restore them exactly.
    const forward = parseJson<any[]>(op.forward, []).map((f) => (f.type === 'restore_rows' ? { ...f, rows: f.ids.map((id: string) => stash.get(id)).filter(Boolean) } : f));
    run('UPDATE table_ops SET undone = 1, forward = ? WHERE id = ?', JSON.stringify(forward), op.id);
  });
  publish(workspaceId, { channel: `table:${tableId}`, type: 'reload' });
  return { ok: true, label: op.label };
}

export function redo(workspaceId: string, tableId: string, userId: string) {
  const op = one<any>('SELECT * FROM table_ops WHERE table_id = ? AND user_id = ? AND undone = 1 ORDER BY created_at ASC LIMIT 1', tableId, userId);
  if (!op) return { ok: false, message: 'Nothing to redo' };
  tx(() => {
    applyOps(workspaceId, tableId, parseJson(op.forward, []), userId);
    run('UPDATE table_ops SET undone = 0 WHERE id = ?', op.id);
  });
  publish(workspaceId, { channel: `table:${tableId}`, type: 'reload' });
  return { ok: true, label: op.label };
}

// ------------------------------------------------------------------------------------- views

export function listViews(tableId: string) {
  return all<any>('SELECT * FROM views WHERE table_id = ? ORDER BY is_default DESC, created_at', tableId).map((v) => ({ ...v, config: parseJson(v.config, {}) }));
}

export function saveView(workspaceId: string, tableId: string, view: { id?: string; name: string; config: Record<string, any> }, userId: string | null) {
  getTable(workspaceId, tableId);
  const cols = listColumns(tableId);
  const config = normalizeConfig(view.config, cols);
  if (view.id) {
    const v = one<any>('SELECT * FROM views WHERE id = ? AND table_id = ?', view.id, tableId);
    if (!v) throw notFound('View');
    update('views', view.id, { name: view.name, config: JSON.stringify(config), updated_at: now() });
    return { ...v, name: view.name, config };
  }
  return insert('views', { id: newId('vw'), table_id: tableId, name: view.name, config, is_default: 0, created_by: userId, created_at: now(), updated_at: now() });
}

export function deleteView(workspaceId: string, tableId: string, viewId: string) {
  getTable(workspaceId, tableId);
  const v = one<any>('SELECT * FROM views WHERE id = ? AND table_id = ?', viewId, tableId);
  if (!v) throw notFound('View');
  if (v.is_default) throw badRequest('The default view cannot be deleted');
  run('DELETE FROM views WHERE id = ?', viewId);
}

// ------------------------------------------------------------------------------------- dedupe, find/replace

export function findDuplicates(workspaceId: string, tableId: string, columnIds: string[]) {
  getTable(workspaceId, tableId);
  if (!columnIds.length) throw badRequest('Choose at least one column to compare');
  const groups = new Map<string, string[]>();
  for (const r of all<any>('SELECT id, data FROM rows WHERE table_id = ? ORDER BY position', tableId)) {
    const d = parseJson(r.data, {} as any);
    const key = columnIds.map((c) => String(stringify(d[c])).trim().toLowerCase()).join('\u0001');
    if (!key.replace(/\u0001/g, '')) continue;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r.id);
  }
  const dupes = [...groups.entries()].filter(([, ids]) => ids.length > 1).map(([key, ids]) => ({ key: key.split('\u0001'), rowIds: ids }));
  return { groups: dupes.length, duplicateRows: dupes.reduce((s, g) => s + g.rowIds.length - 1, 0), sample: dupes.slice(0, 50) };
}

export function removeDuplicates(workspaceId: string, tableId: string, columnIds: string[], keep: 'first' | 'last', userId: string | null) {
  const d = findDuplicates(workspaceId, tableId, columnIds);
  const all_ = findAllDuplicateGroups(tableId, columnIds);
  const toDelete = all_.flatMap((ids) => (keep === 'first' ? ids.slice(1) : ids.slice(0, -1)));
  if (toDelete.length) deleteRows(workspaceId, tableId, toDelete, userId);
  return { removed: toDelete.length, groups: d.groups };
}

function findAllDuplicateGroups(tableId: string, columnIds: string[]) {
  const groups = new Map<string, string[]>();
  for (const r of all<any>('SELECT id, data FROM rows WHERE table_id = ? ORDER BY position', tableId)) {
    const d = parseJson(r.data, {} as any);
    const key = columnIds.map((c) => String(stringify(d[c])).trim().toLowerCase()).join('\u0001');
    if (!key.replace(/\u0001/g, '')) continue;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r.id);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

export function findReplace(
  workspaceId: string,
  tableId: string,
  opts: { find: string; replace: string; columnIds?: string[]; matchCase?: boolean; wholeCell?: boolean; preview?: boolean },
  userId: string | null,
) {
  if (!opts.find) throw badRequest('Enter text to find');
  const cols = listColumns(tableId).filter((c) => c.kind === 'input' && (!opts.columnIds?.length || opts.columnIds.includes(c.id)));
  const matches: { rowId: string; columnId: string; before: any; after: any }[] = [];
  const esc = opts.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(opts.wholeCell ? `^${esc}$` : esc, opts.matchCase ? 'g' : 'gi');
  for (const r of all<any>('SELECT id, data FROM rows WHERE table_id = ? ORDER BY position', tableId)) {
    const d = parseJson(r.data, {} as any);
    for (const c of cols) {
      const v = d[c.id];
      if (v === null || v === undefined || typeof v === 'object') continue;
      const s = String(v);
      re.lastIndex = 0;
      if (re.test(s)) {
        re.lastIndex = 0;
        matches.push({ rowId: r.id, columnId: c.id, before: v, after: s.replace(re, opts.replace) });
      }
    }
  }
  if (!opts.preview) {
    const byRow = new Map<string, Record<string, any>>();
    for (const m of matches) (byRow.get(m.rowId) ?? byRow.set(m.rowId, {}).get(m.rowId)!)[m.columnId] = m.after;
    tx(() => {
      for (const [rowId, values] of byRow) updateCells(workspaceId, tableId, rowId, values, userId);
    });
  }
  return { matches: matches.length, rows: new Set(matches.map((m) => m.rowId)).size, sample: matches.slice(0, 25), applied: !opts.preview };
}

// Rows as plain objects keyed by column name (exports, API, workflows).
export function rowsAsRecords(tableId: string, rows: TableRow[], cols = listColumns(tableId)) {
  return rows.map((r) => {
    const o: Record<string, any> = { _row_id: r.id };
    for (const c of cols) o[c.name] = r.data[c.id] ?? null;
    return o;
  });
}

function mapStrings(v: any, fn: (s: string) => string): any {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, fn)]));
  return v;
}

// Column as shown to clients: {{col_id}} references rendered back to {{Column Name}}.
export function displayColumn(c: Column, cols: Column[]) {
  return { ...c, config: mapStrings(c.config, (s) => (s.includes('{{') ? displayRefs(s, cols) : s)) };
}
