// Column runs: estimate → start (one durable job per cell) → execute → record. Also auto-run when inputs change,
// scheduled runs, cancellation and cell run history.
import { one, all, run, insert, newId, now, parseJson, tx } from '../db/index.ts';
import { badRequest, conflict, notFound } from '../lib/http.ts';
import { evaluate, renderTemplate, FormulaError } from '../lib/formula.ts';
import { enqueue, registerJob, RetryLater, PermanentError } from '../lib/queue.ts';
import { publish } from '../lib/events.ts';
import { notify } from '../lib/audit.ts';
import { config as appConfig } from '../config.ts';
import { ProviderRateLimited, ProviderUnavailable } from '../providers/types.ts';
import { estimateOperationCost, getProvider, availability } from '../providers/registry.ts';
import { aiCtx, resolveAIProvider } from '../providers/ai.ts';
import { HttpError } from '../lib/http.ts';
import {
  getTable, listColumns, getColumn, getRow, writeCellResult, setCellMeta, columnDependencies, rowResolver, allRowIds, insertRows, updateCells, onRowsChanged, COMPUTED_KINDS,
  type Column, type TableRow,
} from './tables.ts';
import { execEnrichment, execWaterfall, execAI, execAgent, execHttp, execLookup, resolveInputs, type ExecOutcome } from './executors.ts';
import { estimateWaterfall } from './waterfall.ts';
import { runFunction } from './functions.ts';

export interface RunScope {
  type: 'all' | 'rows' | 'first_n' | 'empty' | 'errored' | 'filter';
  row_ids?: string[];
  n?: number;
  filter?: any;
  force?: boolean; // re-run cells that already succeeded
}

function cellNeedsRun(row: TableRow, colId: string, scope: RunScope) {
  const m = row.cells[colId];
  if (scope.force) return true;
  if (scope.type === 'errored') return m?.s === 'error';
  if (scope.type === 'empty') return !m?.s && (row.data[colId] === null || row.data[colId] === undefined);
  // "Keep existing results": only cells that are new, empty, errored or stale.
  return !m?.s || m.s === 'error' || m.stale || m.s === 'cancelled';
}

function targetRows(tableId: string, scope: RunScope): string[] {
  if (scope.type === 'rows') return scope.row_ids ?? [];
  const ids = allRowIds(tableId, { filter: scope.type === 'filter' ? scope.filter : null });
  return scope.type === 'first_n' ? ids.slice(0, Math.max(1, scope.n ?? 10)) : ids;
}

function perCellEstimate(workspaceId: string, col: Column) {
  const cfg = col.config;
  switch (col.kind) {
    case 'enrichment':
    case 'action': {
      const e = estimateOperationCost(workspaceId, cfg.provider, cfg.operation);
      return { data_min: 0, data_max: e.data, actions: 1, availability: e.availability };
    }
    case 'waterfall': {
      const e = estimateWaterfall(workspaceId, cfg as any);
      return { data_min: 0, data_max: e.data_max, actions: 1, availability: 'mixed' };
    }
    case 'ai':
    case 'agent': {
      let keySource = 'none';
      try {
        keySource = resolveAIProvider(workspaceId, cfg.provider ?? null).ctx.keySource;
      } catch {
        return { data_min: 0, data_max: 0, actions: 1, availability: 'not_configured' };
      }
      // Platform-keyed AI is billed by tokens; this is a typical upper bound per cell.
      const max = keySource === 'platform' ? (col.kind === 'agent' ? 8 : 1) : 0;
      return { data_min: 0, data_max: max, actions: 1, availability: keySource === 'platform' ? 'platform' : 'connected' };
    }
    case 'http':
      return { data_min: 0, data_max: 0, actions: 1, availability: 'keyless' };
    case 'function':
      return { data_min: 0, data_max: 0, actions: 1, availability: 'mixed' };
    default:
      return { data_min: 0, data_max: 0, actions: 0, availability: 'keyless' };
  }
}

export function estimateRun(workspaceId: string, tableId: string, columnIds: string[], scope: RunScope) {
  getTable(workspaceId, tableId);
  const cols = listColumns(tableId);
  const targets = columnIds.map((id) => cols.find((c) => c.id === id)).filter((c): c is Column => !!c && COMPUTED_KINDS.has(c.kind));
  if (!targets.length) throw badRequest('Select at least one enrichment, AI, HTTP or lookup column to run');
  const rowIds = targetRows(tableId, scope);
  const rows = rowIds.length ? all<any>(`SELECT id, data, cells FROM rows WHERE table_id = ? AND id IN (${rowIds.map(() => '?').join(',')})`, tableId, ...rowIds) : [];
  const perColumn = targets.map((c) => {
    const cells = rows.filter((r) => cellNeedsRun({ ...r, data: parseJson(r.data, {}), cells: parseJson(r.cells, {}) }, c.id, scope)).length;
    const e = perCellEstimate(workspaceId, c);
    return { column_id: c.id, column: c.name, kind: c.kind, cells, data_min: e.data_min * cells, data_max: e.data_max * cells, actions: e.actions * cells, availability: e.availability };
  });
  const cells = perColumn.reduce((s, c) => s + c.cells, 0);
  return {
    rows: rows.length,
    cells,
    data_min: perColumn.reduce((s, c) => s + c.data_min, 0),
    data_max: Math.round(perColumn.reduce((s, c) => s + c.data_max, 0) * 100) / 100,
    actions: perColumn.reduce((s, c) => s + c.actions, 0),
    per_column: perColumn,
    confirm_threshold: appConfig.creditConfirmThreshold,
  };
}

export function startRun(
  workspaceId: string,
  tableId: string,
  opts: { columnIds: string[]; scope: RunScope; trigger?: string; userId?: string | null; confirmed?: boolean },
) {
  const est = estimateRun(workspaceId, tableId, opts.columnIds, opts.scope);
  if (!opts.confirmed && est.data_max > appConfig.creditConfirmThreshold && opts.trigger !== 'auto' && opts.trigger !== 'schedule') {
    throw new HttpError(409, 'confirmation_required', `This run may use up to ${est.data_max} data credits. Confirm to continue.`, est);
  }
  const cols = listColumns(tableId);
  const runId = newId('trn');
  const rowIds = targetRows(tableId, opts.scope);
  const jobs: { rowId: string; colId: string }[] = [];
  tx(() => {
    const rows = rowIds.length ? all<any>(`SELECT id, data, cells FROM rows WHERE table_id = ? AND id IN (${rowIds.map(() => '?').join(',')})`, tableId, ...rowIds).map((r) => ({ ...r, data: parseJson(r.data, {}), cells: parseJson(r.cells, {}) })) : [];
    for (const colId of opts.columnIds) {
      const c = cols.find((x) => x.id === colId);
      if (!c || !COMPUTED_KINDS.has(c.kind)) continue;
      for (const r of rows) if (cellNeedsRun(r as any, colId, opts.scope)) jobs.push({ rowId: r.id, colId });
    }
    insert('table_runs', {
      id: runId,
      workspace_id: workspaceId,
      table_id: tableId,
      column_ids: opts.columnIds,
      scope: opts.scope,
      status: jobs.length ? 'running' : 'completed',
      total: jobs.length,
      estimated_credits: est.data_max,
      trigger: opts.trigger ?? 'manual',
      created_by: opts.userId ?? null,
      created_at: now(),
      finished_at: jobs.length ? null : now(),
    });
    for (const colId of opts.columnIds) {
      const ids = jobs.filter((j) => j.colId === colId).map((j) => j.rowId);
      if (ids.length) setCellMeta(workspaceId, tableId, ids, colId, { s: 'queued', run: runId, e: null, stale: false });
    }
    for (const j of jobs) {
      const c = cols.find((x) => x.id === j.colId)!;
      const group = c.kind === 'enrichment' || c.kind === 'action' ? `provider:${c.config.provider}` : c.kind === 'ai' || c.kind === 'agent' ? 'provider:ai' : null;
      enqueue('cell.run', { workspaceId, tableId, rowId: j.rowId, columnId: j.colId, runId }, { workspaceId, groupKey: group ?? undefined, maxAttempts: 4, priority: opts.trigger === 'manual' ? 5 : 0 });
    }
  });
  publish(workspaceId, { channel: `table:${tableId}`, type: 'run', data: tableRun(runId) });
  return { run: tableRun(runId), estimate: est };
}

export function tableRun(id: string) {
  const r = one<any>('SELECT * FROM table_runs WHERE id = ?', id);
  return r && { ...r, column_ids: parseJson(r.column_ids, []), scope: parseJson(r.scope, {}) };
}

export function listTableRuns(workspaceId: string, tableId: string, limit = 30) {
  return all<any>('SELECT * FROM table_runs WHERE workspace_id = ? AND table_id = ? ORDER BY created_at DESC LIMIT ?', workspaceId, tableId, limit).map((r) => ({ ...r, column_ids: parseJson(r.column_ids, []) }));
}

export function cancelRun(workspaceId: string, runId: string) {
  const r = one<any>('SELECT * FROM table_runs WHERE id = ? AND workspace_id = ?', runId, workspaceId);
  if (!r) throw notFound('Run');
  if (r.status !== 'running') throw conflict('Run is not in progress');
  tx(() => {
    run("UPDATE jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE status = 'queued' AND type = 'cell.run' AND payload LIKE ?", now(), now(), `%"runId":"${runId}"%`);
    run("UPDATE table_runs SET status = 'cancelled', finished_at = ? WHERE id = ?", now(), runId);
    for (const row of all<any>('SELECT id, cells FROM rows WHERE table_id = ?', r.table_id)) {
      const cells = parseJson(row.cells, {} as any);
      let changed = false;
      for (const [k, m] of Object.entries<any>(cells)) {
        if (m?.run === runId && m.s === 'queued') {
          cells[k] = { ...m, s: 'cancelled' };
          changed = true;
        }
      }
      if (changed) run('UPDATE rows SET cells = ? WHERE id = ?', JSON.stringify(cells), row.id);
    }
  });
  publish(workspaceId, { channel: `table:${r.table_id}`, type: 'reload' });
  return tableRun(runId);
}

function progress(runId: string | null, field: 'done' | 'failed' | 'skipped', credits = 0) {
  if (!runId) return;
  run(`UPDATE table_runs SET ${field} = ${field} + 1, spent_credits = spent_credits + ? WHERE id = ?`, credits, runId);
  const r = tableRun(runId);
  if (!r) return;
  if (r.status === 'running' && r.done + r.failed + r.skipped >= r.total) {
    run("UPDATE table_runs SET status = 'completed', finished_at = ? WHERE id = ?", now(), runId);
    const t = one<any>('SELECT name FROM tables WHERE id = ?', r.table_id);
    if (r.trigger === 'manual' && r.total >= 25 && r.created_by) {
      notify(r.workspace_id, { userId: r.created_by, kind: 'run_completed', title: `Run finished on ${t?.name ?? 'table'}`, body: `${r.done} succeeded, ${r.failed} failed, ${r.skipped} skipped · ${Math.round(r.spent_credits * 100) / 100} data credits`, link: `/tables/${r.table_id}` });
    }
  }
  publish(r.workspace_id, { channel: `table:${r.table_id}`, type: 'run', data: tableRun(runId) });
}

async function execSendToTable(workspaceId: string, config: any, resolve: (k: string) => any): Promise<ExecOutcome> {
  const target = getTable(workspaceId, config.table_id);
  const values: Record<string, any> = {};
  for (const m of config.mapping ?? []) {
    const exact = String(m.value ?? '').match(/^\{\{\s*([^}|]+?)\s*\}\}$/);
    values[m.target_column_id] = exact ? resolve(exact[1]) : renderTemplate(m.value ?? '', resolve);
  }
  if (config.upsert_column_id && values[config.upsert_column_id]) {
    const existing = one<any>(`SELECT id FROM rows WHERE table_id = ? AND LOWER(CAST(json_extract(data, '$."${String(config.upsert_column_id).replace(/[^a-z0-9_]/gi, '')}"') AS TEXT)) = LOWER(?)`, target.id, String(values[config.upsert_column_id]));
    if (existing) {
      updateCells(workspaceId, target.id, existing.id, values, null, { record: false });
      return { status: 'success', value: { table_id: target.id, row_id: existing.id, action: 'updated' }, dataCredits: 0, actionCredits: 0 };
    }
  }
  const r = insertRows(workspaceId, target.id, [values], { source: 'table', sourceRef: config.source_table_id ?? null });
  if (!r.inserted) throw new PermanentError(r.errors[0]?.error ?? (r.skippedLimit ? 'Destination table is full' : 'Row was a duplicate in the destination table'));
  return { status: 'success', value: { table_id: target.id, row_id: r.ids[0], action: 'created' }, dataCredits: 0, actionCredits: 0 };
}

export async function executeKind(workspaceId: string, col: Column, resolve: (k: string) => any, refId: string, opts: { force?: boolean } = {}): Promise<ExecOutcome> {
  const cfg = col.config;
  switch (col.kind) {
    case 'enrichment':
      // A forced re-run makes a fresh provider call instead of reusing a saved result.
      return execEnrichment(workspaceId, cfg, resolve, refId, { useCache: !opts.force });
    case 'action':
      return execEnrichment(workspaceId, cfg, resolve, refId, { useCache: false });
    case 'waterfall':
      return execWaterfall(workspaceId, cfg, resolve, refId);
    case 'ai':
      return execAI(workspaceId, cfg, resolve, refId);
    case 'agent':
      return execAgent(workspaceId, cfg, resolve, refId, 'table');
    case 'http':
      return execHttp(workspaceId, cfg, resolve, refId);
    case 'lookup':
      return execLookup(workspaceId, cfg, resolve);
    case 'send_to_table':
      return execSendToTable(workspaceId, cfg, resolve);
    case 'function': {
      const r = await runFunction(workspaceId, cfg.function_id, resolveInputs(cfg.inputs, resolve), { version: cfg.version ?? 'latest', refId });
      const has = Object.values(r.outputs).some((v) => v !== null && v !== undefined && v !== '');
      return { status: has ? 'success' : 'no_result', value: has ? r.outputs : null, dataCredits: r.dataCredits, actionCredits: r.actionCredits, detail: { steps: r.steps } };
    }
  }
  throw new PermanentError(`Column kind ${col.kind} cannot be run`);
}

// Display value for the cell: the configured output key of an object result, else the result itself.
function primaryValue(col: Column, value: any) {
  if (value && typeof value === 'object' && !Array.isArray(value) && col.config.display_key) return value[col.config.display_key] ?? null;
  return value;
}

registerJob('cell.run', async (p: { workspaceId: string; tableId: string; rowId: string; columnId: string; runId: string | null }, ctx) => {
  const t = one<any>('SELECT id FROM tables WHERE id = ? AND workspace_id = ?', p.tableId, p.workspaceId);
  if (!t) return { skipped: 'table deleted' };
  let col: Column;
  let row: TableRow;
  try {
    col = getColumn(p.tableId, p.columnId);
    row = getRow(p.tableId, p.rowId);
  } catch {
    return { skipped: 'row or column deleted' };
  }
  if (p.runId && tableRun(p.runId)?.status === 'cancelled') return { skipped: 'cancelled' };
  const cols = listColumns(p.tableId);
  // Wait for upstream computed cells in this row (no attempt consumed).
  for (const d of columnDependencies(col, cols)) {
    const dc = cols.find((c) => c.id === d)!;
    if (COMPUTED_KINDS.has(dc.kind) && ['queued', 'running'].includes(row.cells[d]?.s)) throw new RetryLater('Waiting for upstream column', 1500);
  }
  const resolve = rowResolver(row, cols);
  if (col.config.run_if) {
    let ok = false;
    try {
      ok = !!evaluate(col.config.run_if, { ref: resolve });
    } catch (e: any) {
      writeCellResult(p.workspaceId, p.tableId, p.rowId, p.columnId, null, { s: 'error', e: `Run condition error: ${e.message}`, run: p.runId });
      progress(p.runId, 'failed');
      return;
    }
    if (!ok) {
      // A skipped cell counts as complete, is exported blank and costs nothing.
      writeCellResult(p.workspaceId, p.tableId, p.rowId, p.columnId, null, { s: 'skipped', e: 'Run condition not met', run: p.runId });
      progress(p.runId, 'skipped');
      return;
    }
  }
  const cellRunId = newId('crn');
  const started = now();
  setCellMeta(p.workspaceId, p.tableId, [p.rowId], p.columnId, { s: 'running', run: p.runId, r: cellRunId });
  insert('cell_runs', { id: cellRunId, workspace_id: p.workspaceId, table_id: p.tableId, row_id: p.rowId, column_id: p.columnId, table_run_id: p.runId, status: 'running', input: {}, started_at: started, created_at: started });
  try {
    ctx.heartbeat();
    const out = await executeKind(p.workspaceId, col, resolve, cellRunId, { force: !!(p.runId && tableRun(p.runId)?.scope?.force) });
    const meta = { s: out.status, run: p.runId, r: cellRunId, p: out.provider ?? null, c: Math.round(out.dataCredits * 100) / 100, a: out.actionCredits };
    run(
      'UPDATE cell_runs SET status = ?, output = ?, provider = ?, attempts = ?, data_credits = ?, action_credits = ?, input = ?, finished_at = ? WHERE id = ?',
      out.status,
      JSON.stringify({ value: out.value, sources: out.sources ?? [], detail: out.detail ?? {} }),
      out.provider ?? null,
      JSON.stringify(out.attempts ?? []),
      out.dataCredits,
      out.actionCredits,
      JSON.stringify(out.detail?.input ?? {}),
      now(),
      cellRunId,
    );
    writeCellResult(p.workspaceId, p.tableId, p.rowId, p.columnId, out.status === 'success' ? out.value : null, { ...meta, v: undefined });
    progress(p.runId, 'done', out.dataCredits);
    return { status: out.status, display: primaryValue(col, out.value) };
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (e instanceof ProviderRateLimited) {
      run("UPDATE cell_runs SET status = 'queued', error = ? WHERE id = ?", msg, cellRunId);
      setCellMeta(p.workspaceId, p.tableId, [p.rowId], p.columnId, { s: 'queued', e: 'Rate limited; retrying' });
      throw new RetryLater(msg, e.retryAfterMs);
    }
    // Formula/reference mistakes are configuration errors: retrying cannot fix them.
    const permanent = e instanceof ProviderUnavailable || e instanceof PermanentError || e instanceof FormulaError || e?.status === 402 || (e?.status && e.status < 500 && e.status !== 408) || e?.retryable === false;
    if (!permanent && ctx.job.attempts < ctx.job.max_attempts) {
      run("UPDATE cell_runs SET status = 'error', error = ?, finished_at = ? WHERE id = ?", `${msg} (will retry)`, now(), cellRunId);
      setCellMeta(p.workspaceId, p.tableId, [p.rowId], p.columnId, { s: 'queued', e: `Retrying: ${msg}` });
      throw e;
    }
    run("UPDATE cell_runs SET status = 'error', error = ?, finished_at = ? WHERE id = ?", msg, now(), cellRunId);
    writeCellResult(p.workspaceId, p.tableId, p.rowId, p.columnId, null, { s: 'error', e: msg, run: p.runId, r: cellRunId, code: e instanceof ProviderUnavailable ? 'provider_unavailable' : e?.status === 402 ? 'insufficient_credits' : undefined });
    progress(p.runId, 'failed');
  }
});

registerJob('cell.run:dead', (p: any) => {
  writeCellResult(p.workspaceId, p.tableId, p.rowId, p.columnId, null, { s: 'error', e: 'Failed after retries', run: p.runId });
  progress(p.runId, 'failed');
});

registerJob('table.scheduled_run', (p: { targetId: string; columnIds?: string[]; scope?: RunScope }, ctx) => {
  const t = one<any>('SELECT * FROM tables WHERE id = ?', p.targetId);
  if (!t) return { skipped: 'table deleted' };
  const cols = listColumns(t.id).filter((c) => COMPUTED_KINDS.has(c.kind));
  const columnIds = p.columnIds?.length ? p.columnIds : cols.map((c) => c.id);
  return startRun(t.workspace_id, t.id, { columnIds, scope: p.scope ?? { type: 'all' }, trigger: 'schedule' }).run;
});

export function cellHistory(workspaceId: string, tableId: string, rowId: string, columnId: string) {
  return all<any>('SELECT * FROM cell_runs WHERE workspace_id = ? AND table_id = ? AND row_id = ? AND column_id = ? ORDER BY created_at DESC LIMIT 20', workspaceId, tableId, rowId, columnId).map((r) => ({
    ...r,
    input: parseJson(r.input, {}),
    output: parseJson(r.output, null),
    attempts: parseJson(r.attempts, []),
  }));
}

export function columnErrors(workspaceId: string, tableId: string, columnId: string) {
  const rows = all<any>(`SELECT id, json_extract(cells, '$."${columnId.replace(/[^a-z0-9_]/gi, '')}".e') AS e FROM rows WHERE table_id = ? AND json_extract(cells, '$."${columnId.replace(/[^a-z0-9_]/gi, '')}".s') = 'error'`, tableId);
  const groups = new Map<string, string[]>();
  for (const r of rows) (groups.get(r.e ?? 'Unknown error') ?? groups.set(r.e ?? 'Unknown error', []).get(r.e ?? 'Unknown error')!).push(r.id);
  return [...groups.entries()].map(([error, ids]) => ({ error, count: ids.length, row_ids: ids.slice(0, 200) })).sort((a, b) => b.count - a.count);
}

// Auto-run: when rows are added or a dependency changes, enqueue auto-run columns whose inputs are ready.
onRowsChanged((workspaceId, tableId, rowIds, changed) => {
  const t = one<any>('SELECT settings FROM tables WHERE id = ?', tableId);
  if (!t || parseJson(t.settings, {} as any).auto_run === false) return;
  const cols = listColumns(tableId);
  const auto = cols.filter((c) => c.auto_run && COMPUTED_KINDS.has(c.kind));
  if (!auto.length) return;
  const rows = all<any>(`SELECT id, data, cells FROM rows WHERE table_id = ? AND id IN (${rowIds.map(() => '?').join(',')})`, tableId, ...rowIds).map((r) => ({ id: r.id, data: parseJson(r.data, {} as any), cells: parseJson(r.cells, {} as any) }));
  for (const c of auto) {
    const deps = columnDependencies(c, cols);
    if (changed && !deps.some((d) => changed.includes(d))) continue;
    const ready = rows.filter((r) => {
      const m = r.cells[c.id];
      if (m?.manual) return false;
      if (!changed && m?.s && m.s !== 'error') return false;
      if (['queued', 'running'].includes(m?.s)) return false;
      return deps.every((d) => {
        const dc = cols.find((x) => x.id === d)!;
        if (COMPUTED_KINDS.has(dc.kind)) return ['success', 'skipped'].includes(r.cells[d]?.s) && r.data[d] !== null && r.data[d] !== undefined;
        return r.data[d] !== null && r.data[d] !== undefined && r.data[d] !== '';
      });
    });
    if (!ready.length) continue;
    // Skip auto-runs that cannot possibly execute so they don't fill the table with errors.
    if ((c.kind === 'enrichment' || c.kind === 'action') && availability(workspaceId, getProvider(c.config.provider, workspaceId) ?? ({ auth: { type: 'api_key' }, id: '' } as any)) === 'not_configured') continue;
    if ((c.kind === 'ai' || c.kind === 'agent') && !aiCtx(workspaceId, (c.config.provider ?? 'anthropic') as any) && !aiCtx(workspaceId, 'openai') && !aiCtx(workspaceId, 'google') && !aiCtx(workspaceId, 'anthropic')) continue;
    try {
      startRun(workspaceId, tableId, { columnIds: [c.id], scope: { type: 'rows', row_ids: ready.map((r) => r.id), force: !!changed }, trigger: 'auto' });
    } catch (e) {
      console.error('[auto-run] failed to start', e);
    }
  }
});
