// Reusable functions: named, versioned pipelines with typed inputs, ordered steps (formula, enrichment, waterfall,
// AI, agent, HTTP, nested function) with run conditions, and structured outputs. Tables and workflows call the
// published version (or a pinned version), so editing a draft never changes running work until it is published.
import { one, all, insert, update, newId, now, parseJson, run, tx } from '../db/index.ts';
import { notFound, badRequest } from '../lib/http.ts';
import { evaluate, parse, renderTemplate, getPath, FormulaError } from '../lib/formula.ts';
import { execEnrichment, execWaterfall, execAI, execAgent, execHttp, resolveInputs, type ExecOutcome } from './executors.ts';
import { indexEntity, removeFromIndex } from './search.ts';

export interface FunctionStep {
  id: string;
  type: 'formula' | 'enrichment' | 'waterfall' | 'ai' | 'agent' | 'http' | 'function';
  label?: string;
  config: Record<string, any>;
  run_if?: string | null;
  continue_on_error?: boolean;
}

export interface FunctionDefinition {
  inputs: { key: string; label?: string; type?: string; required?: boolean; description?: string }[];
  steps: FunctionStep[];
  outputs: { key: string; label?: string; value: string; type?: string }[]; // value: template or formula over inputs/steps
}

export function validateDefinition(def: FunctionDefinition) {
  if (!Array.isArray(def.inputs) || !Array.isArray(def.steps) || !Array.isArray(def.outputs)) throw badRequest('A function needs inputs, steps and outputs');
  const ids = new Set<string>();
  for (const i of def.inputs) if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(i.key)) throw badRequest(`Input "${i.key}" must be a simple identifier`);
  for (const s of def.steps) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s.id)) throw badRequest(`Step id "${s.id}" must be a simple identifier`);
    if (ids.has(s.id)) throw badRequest(`Duplicate step id ${s.id}`);
    ids.add(s.id);
    if (s.type === 'formula') {
      try {
        parse(s.config.expression ?? '');
      } catch (e: any) {
        throw badRequest(`Step ${s.id}: ${e.message}`);
      }
    }
    if (s.run_if) {
      try {
        parse(s.run_if);
      } catch (e: any) {
        throw badRequest(`Step ${s.id} condition: ${e.message}`);
      }
    }
  }
  if (!def.outputs.length) throw badRequest('Define at least one output');
}

export function listFunctions(workspaceId: string) {
  return all<any>('SELECT * FROM functions WHERE workspace_id = ? ORDER BY updated_at DESC', workspaceId).map((f) => ({ ...f, draft: parseJson(f.draft, {}) }));
}

export function getFunction(workspaceId: string, id: string) {
  const f = one<any>('SELECT * FROM functions WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!f) throw notFound('Function');
  const versions = all<any>('SELECT id, version, notes, created_by, created_at FROM function_versions WHERE function_id = ? ORDER BY version DESC', id);
  return { ...f, draft: parseJson(f.draft, {}), versions };
}

export function createFunction(workspaceId: string, data: { name: string; description?: string; draft: FunctionDefinition }, userId: string | null) {
  validateDefinition(data.draft);
  const f = insert('functions', { id: newId('fn'), workspace_id: workspaceId, name: data.name, description: data.description ?? '', draft: data.draft, created_by: userId, created_at: now(), updated_at: now() });
  indexEntity(workspaceId, 'function', f.id, f.name, f.description, `/functions/${f.id}`);
  return getFunction(workspaceId, f.id);
}

export function updateFunction(workspaceId: string, id: string, patch: { name?: string; description?: string; draft?: FunctionDefinition }) {
  const f = getFunction(workspaceId, id);
  if (patch.draft) validateDefinition(patch.draft);
  update('functions', id, { name: patch.name, description: patch.description, draft: patch.draft ? JSON.stringify(patch.draft) : undefined, updated_at: now() });
  indexEntity(workspaceId, 'function', id, patch.name ?? f.name, patch.description ?? f.description, `/functions/${id}`);
  return getFunction(workspaceId, id);
}

export function deleteFunction(workspaceId: string, id: string) {
  getFunction(workspaceId, id);
  const users = dependents(workspaceId, id);
  if (users.columns.length || users.workflows.length) throw badRequest(`Function is used by ${users.columns.length} column(s) and ${users.workflows.length} workflow(s)`);
  run('DELETE FROM functions WHERE id = ?', id);
  removeFromIndex(workspaceId, 'function', id);
}

// Tables and workflows that call this function, with the version each pins.
export function dependents(workspaceId: string, id: string) {
  const columns = all<any>(
    `SELECT c.id, c.name, c.config, t.id AS table_id, t.name AS table_name FROM columns c JOIN tables t ON t.id = c.table_id
     WHERE t.workspace_id = ? AND c.kind = 'function' AND c.config LIKE ?`,
    workspaceId,
    `%${id}%`,
  ).map((c) => ({ column_id: c.id, column: c.name, table_id: c.table_id, table: c.table_name, version: parseJson(c.config, {} as any).version ?? 'latest' }));
  const workflows = all<any>('SELECT id, name FROM workflows WHERE workspace_id = ? AND (graph LIKE ? OR published_graph LIKE ?)', workspaceId, `%${id}%`, `%${id}%`);
  return { columns, workflows };
}

// Publishing creates an immutable version. Callers on "latest" pick it up; pinned callers do not. Removing an output
// that a latest-caller extracts into a field column is rejected so dependents cannot silently break.
export function publishFunction(workspaceId: string, id: string, notes: string, userId: string | null) {
  const f = getFunction(workspaceId, id);
  validateDefinition(f.draft);
  const prev = one<any>('SELECT definition FROM function_versions WHERE function_id = ? ORDER BY version DESC LIMIT 1', id);
  if (prev) {
    const prevOutputs = parseJson<FunctionDefinition>(prev.definition, {} as any).outputs.map((o) => o.key);
    const nextOutputs = new Set(f.draft.outputs.map((o: any) => o.key));
    const removed = prevOutputs.filter((k) => !nextOutputs.has(k));
    if (removed.length) {
      const deps = dependents(workspaceId, id).columns.filter((c) => c.version === 'latest');
      const broken = deps.filter((d) => all<any>("SELECT config FROM columns WHERE parent_column_id = ? AND kind = 'field'", d.column_id).some((fc) => removed.includes(parseJson(fc.config, {} as any).path)));
      if (broken.length) throw badRequest(`Publishing would remove output(s) ${removed.join(', ')} used by: ${broken.map((b) => `${b.table} → ${b.column}`).join(', ')}. Pin those columns to the current version or keep the outputs.`);
    }
  }
  const version = (one<any>('SELECT COALESCE(MAX(version), 0) AS v FROM function_versions WHERE function_id = ?', id)!.v as number) + 1;
  tx(() => {
    insert('function_versions', { id: newId('fnv'), function_id: id, version, definition: f.draft, notes, created_by: userId, created_at: now() });
    update('functions', id, { published_version: version, updated_at: now() });
  });
  return { version, dependents: dependents(workspaceId, id) };
}

export function getFunctionVersion(workspaceId: string, id: string, version: number) {
  getFunction(workspaceId, id);
  const v = one<any>('SELECT * FROM function_versions WHERE function_id = ? AND version = ?', id, version);
  if (!v) throw notFound(`Function version ${version}`);
  return { ...v, definition: parseJson(v.definition, {}) };
}

function definitionFor(workspaceId: string, id: string, version: number | 'latest' | 'draft' = 'latest'): FunctionDefinition {
  const f = getFunction(workspaceId, id);
  if (version === 'draft') return f.draft;
  const v = version === 'latest' ? f.published_version : version;
  if (!v) throw badRequest(`Function "${f.name}" has no published version yet`);
  const row = one<any>('SELECT definition FROM function_versions WHERE function_id = ? AND version = ?', id, v);
  if (!row) throw notFound(`Function version ${v}`);
  return parseJson(row.definition, {} as any);
}

export interface FunctionRun {
  outputs: Record<string, any>;
  steps: { id: string; type: string; status: string; value?: any; error?: string; provider?: string | null; data_credits: number; action_credits: number }[];
  dataCredits: number;
  actionCredits: number;
}

export async function runFunction(workspaceId: string, id: string, inputs: Record<string, any>, opts: { version?: number | 'latest' | 'draft'; refId?: string; depth?: number; stack?: string[] } = {}): Promise<FunctionRun> {
  const depth = opts.depth ?? 0;
  if (depth > 5) throw badRequest('Functions can be nested at most 5 levels deep');
  if (opts.stack?.includes(id)) throw badRequest(`Recursive function call: ${[...opts.stack, id].join(' → ')}`);
  const def = definitionFor(workspaceId, id, opts.version ?? 'latest');
  for (const i of def.inputs) if (i.required && (inputs[i.key] === undefined || inputs[i.key] === null || inputs[i.key] === '')) throw badRequest(`Missing required input "${i.label ?? i.key}"`);
  const ctx: Record<string, any> = { inputs: { ...inputs }, steps: {} };
  const resolve = (k: string) => {
    if (k.startsWith('inputs.') || k.startsWith('steps.')) return getPath(ctx, k);
    if (Object.hasOwn(ctx.inputs, k)) return ctx.inputs[k];
    if (Object.hasOwn(ctx.steps, k)) return ctx.steps[k];
    throw new FormulaError(`Unknown reference {{${k}}}`);
  };
  const steps: FunctionRun['steps'] = [];
  let dataCredits = 0;
  let actionCredits = 0;
  const refId = opts.refId ?? `fn:${id}`;
  for (const s of def.steps) {
    if (s.run_if) {
      let ok = false;
      try {
        ok = !!evaluate(s.run_if, { ref: resolve, vars: { inputs: ctx.inputs, steps: ctx.steps } });
      } catch (e: any) {
        steps.push({ id: s.id, type: s.type, status: 'error', error: `Condition: ${e.message}`, data_credits: 0, action_credits: 0 });
        if (!s.continue_on_error) throw new Error(`Step ${s.id} condition failed: ${e.message}`);
        continue;
      }
      if (!ok) {
        ctx.steps[s.id] = null;
        steps.push({ id: s.id, type: s.type, status: 'skipped', data_credits: 0, action_credits: 0 });
        continue;
      }
    }
    try {
      let out: ExecOutcome;
      if (s.type === 'formula') {
        out = { status: 'success', value: evaluate(s.config.expression, { ref: resolve, vars: { inputs: ctx.inputs, steps: ctx.steps } }), dataCredits: 0, actionCredits: 0 };
      } else if (s.type === 'enrichment') out = await execEnrichment(workspaceId, s.config, resolve, refId);
      else if (s.type === 'waterfall') out = await execWaterfall(workspaceId, s.config, resolve, refId);
      else if (s.type === 'ai') out = await execAI(workspaceId, s.config, resolve, refId);
      else if (s.type === 'agent') out = await execAgent(workspaceId, s.config, resolve, refId, 'function');
      else if (s.type === 'http') out = await execHttp(workspaceId, s.config, resolve, refId);
      else if (s.type === 'function') {
        const nested = await runFunction(workspaceId, s.config.function_id, resolveInputs(s.config.inputs, resolve), { version: s.config.version ?? 'latest', refId, depth: depth + 1, stack: [...(opts.stack ?? []), id] });
        out = { status: 'success', value: nested.outputs, dataCredits: nested.dataCredits, actionCredits: nested.actionCredits };
      } else throw new Error(`Unknown step type ${s.type}`);
      ctx.steps[s.id] = out.value;
      dataCredits += out.dataCredits;
      actionCredits += out.actionCredits;
      steps.push({ id: s.id, type: s.type, status: out.status, value: out.value, provider: out.provider, data_credits: out.dataCredits, action_credits: out.actionCredits });
    } catch (e: any) {
      ctx.steps[s.id] = null;
      steps.push({ id: s.id, type: s.type, status: 'error', error: String(e?.message ?? e), data_credits: 0, action_credits: 0 });
      if (!s.continue_on_error) {
        const err: any = new Error(`Step "${s.label ?? s.id}" failed: ${e?.message ?? e}`);
        err.steps = steps;
        err.retryable = e?.retryable;
        throw err;
      }
    }
  }
  const outputs: Record<string, any> = {};
  for (const o of def.outputs) {
    const t = String(o.value ?? '');
    const exact = t.match(/^\{\{\s*([^}|]+?)\s*\}\}$/);
    try {
      outputs[o.key] = exact ? resolve(exact[1]) ?? null : t.includes('{{') ? renderTemplate(t, resolve) : evaluate(t, { ref: resolve, vars: { inputs: ctx.inputs, steps: ctx.steps } });
    } catch {
      outputs[o.key] = null;
    }
  }
  return { outputs, steps, dataCredits, actionCredits };
}
