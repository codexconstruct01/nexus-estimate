// Visual workflow engine. A workflow is a graph of one trigger node and step nodes. Each step executes as its own
// durable job, so runs survive restarts and continue with no browser attached. Runs are pinned to the graph version
// they started on. Supports branching, retries with error edges, delays, pause/resume, nested workflows and tests.
import { one, all, run, insert, update, newId, now, tx, parseJson } from '../db/index.ts';
import { badRequest, notFound, conflict, HttpError } from '../lib/http.ts';
import { ProviderUnavailable } from '../providers/types.ts';
import { evaluate, renderTemplate, getPath, FormulaError } from '../lib/formula.ts';
import { matchGroup } from '../lib/filters.ts';
import { enqueue, registerJob, RetryLater } from '../lib/queue.ts';
import { upsertSchedule, removeSchedule, validateCron } from '../lib/scheduler.ts';
import { publish } from '../lib/events.ts';
import { notify, audit } from '../lib/audit.ts';
import { randomToken } from '../lib/crypto.ts';
import { config } from '../config.ts';
import { execEnrichment, execWaterfall, execAI, execAgent, execHttp, execLookup, resolveInputs } from './executors.ts';
import { runFunction } from './functions.ts';
import { insertRows, updateCells, onRowsChanged, getTable, listColumns, getRow, rowsAsRecords } from './tables.ts';
import { upsertCompany, upsertPerson, onAudienceJoin, setManualMembers } from './audiences.ts';
import { crmUpsert, crmFind, sendMessage } from './integrations.ts';
import { indexEntity, removeFromIndex } from './search.ts';

export interface WfNode {
  id: string;
  type: string;
  position?: { x: number; y: number };
  data: { label?: string; config: Record<string, any>; retry?: { max_attempts?: number; backoff_seconds?: number }; continue_on_error?: boolean };
}
export interface WfEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
}
export interface Graph {
  nodes: WfNode[];
  edges: WfEdge[];
}

export const NODE_TYPES: Record<string, { label: string; category: 'trigger' | 'data' | 'ai' | 'logic' | 'action' | 'flow'; handles?: string[] }> = {
  'trigger.manual': { label: 'Manual trigger', category: 'trigger' },
  'trigger.schedule': { label: 'Schedule', category: 'trigger' },
  'trigger.webhook': { label: 'Webhook', category: 'trigger' },
  'trigger.row_added': { label: 'New table row', category: 'trigger' },
  'trigger.audience_joined': { label: 'Record joins audience', category: 'trigger' },
  'trigger.signal': { label: 'Signal detected', category: 'trigger' },
  'trigger.crm_event': { label: 'CRM record created/updated', category: 'trigger' },
  'trigger.email_reply': { label: 'Email reply received', category: 'trigger' },
  'trigger.workflow': { label: 'Called by another workflow', category: 'trigger' },
  enrich: { label: 'Enrich', category: 'data' },
  waterfall: { label: 'Waterfall', category: 'data' },
  http: { label: 'HTTP request', category: 'data' },
  'table.lookup': { label: 'Look up table row', category: 'data' },
  ai: { label: 'AI prompt', category: 'ai' },
  agent: { label: 'Research agent', category: 'ai' },
  function: { label: 'Function', category: 'data' },
  transform: { label: 'Transform / set fields', category: 'logic' },
  score: { label: 'Score', category: 'logic' },
  condition: { label: 'If / else', category: 'logic', handles: ['true', 'false'] },
  branch: { label: 'Branch (switch)', category: 'logic' },
  delay: { label: 'Delay', category: 'flow' },
  run_workflow: { label: 'Run workflow', category: 'flow' },
  for_each: { label: 'For each item', category: 'flow' },
  stop: { label: 'Stop', category: 'flow' },
  'table.add_row': { label: 'Add table row', category: 'action' },
  'table.update_row': { label: 'Update table row', category: 'action' },
  'record.upsert': { label: 'Save to records', category: 'action' },
  'audience.add': { label: 'Add to audience', category: 'action' },
  'crm.upsert': { label: 'CRM create/update', category: 'action' },
  'crm.lookup': { label: 'CRM look up', category: 'action' },
  'message.send': { label: 'Send Slack/Teams message', category: 'action' },
  notify: { label: 'In-app notification', category: 'action' },
  'email.send': { label: 'Send email', category: 'action' },
  'campaign.enroll': { label: 'Enroll in campaign', category: 'action' },
};

// ------------------------------------------------------------------------------------------ CRUD

function hydrate(w: any) {
  return w && { ...w, graph: parseJson(w.graph, { nodes: [], edges: [] }), published_graph: parseJson(w.published_graph, null), settings: parseJson(w.settings, {}) };
}

export function listWorkflows(workspaceId: string) {
  return all<any>(
    `SELECT w.*, (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = w.id) AS run_count,
            (SELECT MAX(started_at) FROM workflow_runs r WHERE r.workflow_id = w.id) AS last_run_at,
            (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = w.id AND r.status = 'failed') AS failed_count
     FROM workflows w WHERE w.workspace_id = ? ORDER BY w.updated_at DESC`,
    workspaceId,
  ).map(hydrate);
}

export function getWorkflow(workspaceId: string, id: string) {
  const w = one<any>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!w) throw notFound('Workflow');
  const out = hydrate(w);
  const hook = one<any>("SELECT id, token, enabled, request_count, last_received_at, secret IS NOT NULL AS has_secret FROM webhook_endpoints WHERE workspace_id = ? AND target_type = 'workflow' AND target_id = ?", workspaceId, id);
  out.webhook = hook ? { ...hook, enabled: !!hook.enabled, has_secret: !!hook.has_secret, url: `${config.publicUrl}/hooks/${hook.token}` } : null;
  out.versions = all<any>('SELECT id, version, created_by, created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY version DESC LIMIT 50', id);
  return out;
}

export function getWorkflowVersion(workspaceId: string, id: string, version: number) {
  getWorkflow(workspaceId, id);
  const v = one<any>('SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?', id, version);
  if (!v) throw notFound('Version');
  return { ...v, graph: parseJson(v.graph, null) };
}

// Restoring copies a published version's graph into the draft; it goes live on the next publish.
export function restoreWorkflowVersion(workspaceId: string, id: string, version: number) {
  return saveWorkflow(workspaceId, id, { graph: getWorkflowVersion(workspaceId, id, version).graph });
}

export function createWorkflow(workspaceId: string, data: { name: string; description?: string; graph?: Graph; settings?: Record<string, any> }, userId: string | null) {
  const graph = data.graph ?? { nodes: [{ id: 'trigger', type: 'trigger.manual', position: { x: 0, y: 0 }, data: { label: 'Manual trigger', config: {} } }], edges: [] };
  validateGraph(graph, false);
  const w = insert('workflows', { id: newId('wf'), workspace_id: workspaceId, name: data.name, description: data.description ?? '', status: 'draft', graph, version: 0, settings: data.settings ?? {}, created_by: userId, created_at: now(), updated_at: now() });
  indexEntity(workspaceId, 'workflow', w.id, data.name, data.description ?? '', `/workflows/${w.id}`);
  return getWorkflow(workspaceId, w.id);
}

export function saveWorkflow(workspaceId: string, id: string, patch: { name?: string; description?: string; graph?: Graph; settings?: Record<string, any> }) {
  const w = getWorkflow(workspaceId, id);
  if (patch.graph) validateGraph(patch.graph, false);
  update('workflows', id, { name: patch.name, description: patch.description, graph: patch.graph ? JSON.stringify(patch.graph) : undefined, settings: patch.settings ? JSON.stringify({ ...w.settings, ...patch.settings }) : undefined, updated_at: now() });
  indexEntity(workspaceId, 'workflow', id, patch.name ?? w.name, patch.description ?? w.description, `/workflows/${id}`);
  return getWorkflow(workspaceId, id);
}

export function deleteWorkflow(workspaceId: string, id: string) {
  getWorkflow(workspaceId, id);
  removeSchedule(workspaceId, 'workflow', id);
  run("DELETE FROM webhook_endpoints WHERE target_type = 'workflow' AND target_id = ?", id);
  run('DELETE FROM workflows WHERE id = ?', id);
  removeFromIndex(workspaceId, 'workflow', id);
}

export function validateGraph(g: Graph, strict: boolean) {
  if (!Array.isArray(g?.nodes) || !Array.isArray(g?.edges)) throw badRequest('Graph needs nodes and edges');
  if (g.nodes.length > 200) throw badRequest('Workflows are limited to 200 steps');
  const ids = new Set<string>();
  for (const n of g.nodes) {
    if (!n.id || ids.has(n.id)) throw badRequest(`Duplicate or missing node id ${n.id}`);
    ids.add(n.id);
    if (!NODE_TYPES[n.type]) throw badRequest(`Unknown step type ${n.type}`);
    n.data ??= { config: {} };
    n.data.config ??= {};
  }
  for (const e of g.edges) if (!ids.has(e.source) || !ids.has(e.target)) throw badRequest(`Edge ${e.id} references a missing step`);
  const triggers = g.nodes.filter((n) => n.type.startsWith('trigger.'));
  if (strict) {
    if (triggers.length !== 1) throw badRequest('A workflow needs exactly one trigger');
    if (g.edges.some((e) => e.target === triggers[0].id)) throw badRequest('Nothing can connect into the trigger');
    // No cycles: loops are expressed with for_each or run_workflow.
    const adj = new Map<string, string[]>();
    for (const e of g.edges) adj.set(e.source, [...(adj.get(e.source) ?? []), e.target]);
    const state = new Map<string, number>();
    const visit = (id: string) => {
      if (state.get(id) === 1) throw badRequest('Workflows cannot contain loops; use "For each" or "Run workflow"');
      if (state.get(id) === 2) return;
      state.set(id, 1);
      for (const t of adj.get(id) ?? []) visit(t);
      state.set(id, 2);
    };
    for (const n of g.nodes) visit(n.id);
    const t = triggers[0];
    if (t.type === 'trigger.schedule') {
      const err = validateCron(t.data.config.cron ?? '', t.data.config.timezone ?? 'UTC');
      if (err) throw badRequest(`Schedule: ${err}`);
    }
    if (t.type === 'trigger.row_added' && !t.data.config.table_id) throw badRequest('Choose the table to watch');
    if (t.type === 'trigger.audience_joined' && !t.data.config.audience_id) throw badRequest('Choose the audience to watch');
  }
}

// Publishing snapshots the draft as a new version; new runs use the latest published version.
export function publishWorkflow(workspaceId: string, id: string, userId: string | null) {
  const w = getWorkflow(workspaceId, id);
  validateGraph(w.graph, true);
  const version = w.version + 1;
  tx(() => {
    insert('workflow_versions', { id: newId('wfv'), workflow_id: id, version, graph: w.graph, created_by: userId, created_at: now() });
    update('workflows', id, { published_graph: JSON.stringify(w.graph), version, updated_at: now() });
  });
  if (w.status === 'active') syncTriggerResources(workspaceId, id);
  return getWorkflow(workspaceId, id);
}

export function setStatus(workspaceId: string, id: string, status: 'active' | 'paused' | 'draft', userId: string | null) {
  const w = getWorkflow(workspaceId, id);
  if (status === 'active' && !w.published_graph) throw badRequest('Publish the workflow before activating it');
  update('workflows', id, { status, updated_at: now() });
  syncTriggerResources(workspaceId, id);
  if (status === 'active') {
    // Resume runs that were held while paused.
    for (const r of all<any>("SELECT id FROM workflow_runs WHERE workflow_id = ? AND status = 'paused'", id)) resumeRun(workspaceId, r.id);
  }
  audit(workspaceId, { type: 'user', id: userId }, `workflow.${status}`, { type: 'workflow', id });
  return getWorkflow(workspaceId, id);
}

// Keeps schedules/webhooks in line with the published trigger and status.
function syncTriggerResources(workspaceId: string, id: string) {
  const w = getWorkflow(workspaceId, id);
  const trig = (w.published_graph as Graph | null)?.nodes.find((n) => n.type.startsWith('trigger.'));
  if (trig?.type === 'trigger.schedule' && w.status === 'active') {
    upsertSchedule({ workspaceId, kind: 'workflow', targetId: id, cron: trig.data.config.cron, timezone: trig.data.config.timezone ?? 'UTC', payload: { sample: trig.data.config.payload ?? {} } });
  } else removeSchedule(workspaceId, 'workflow', id);
  if (trig?.type === 'trigger.webhook') {
    const existing = one<any>("SELECT id FROM webhook_endpoints WHERE target_type = 'workflow' AND target_id = ?", id);
    if (!existing) insert('webhook_endpoints', { id: newId('whk'), workspace_id: workspaceId, target_type: 'workflow', target_id: id, token: randomToken(24), secret: trig.data.config.secret || null, enabled: 1, request_count: 0, created_at: now() });
    // The URL (token) stays stable across publishes; the secret follows the published trigger.
    run("UPDATE webhook_endpoints SET enabled = ?, secret = ? WHERE target_type = 'workflow' AND target_id = ?", w.status === 'active' ? 1 : 0, trig.data.config.secret || null, id);
  }
}

// ------------------------------------------------------------------------------------------ runs

export function startWorkflowRun(
  workspaceId: string,
  workflowId: string,
  trigger: { type: string; data: Record<string, any> },
  opts: { test?: boolean; parentRunId?: string | null; userId?: string | null } = {},
) {
  const w = getWorkflow(workspaceId, workflowId);
  const graph: Graph | null = opts.test ? w.graph : w.published_graph;
  if (!graph) throw badRequest('This workflow has not been published');
  if (!opts.test && !opts.parentRunId && w.status !== 'active' && trigger.type !== 'manual') throw conflict('Workflow is not active');
  const trig = graph.nodes.find((n) => n.type.startsWith('trigger.'));
  if (!trig) throw badRequest('Workflow has no trigger');
  const maxConcurrent = Number(w.settings.max_concurrent_runs ?? 0);
  const runId = newId('wfr');
  const held = !opts.test && w.status === 'paused';
  tx(() => {
    insert('workflow_runs', {
      id: runId,
      workspace_id: workspaceId,
      workflow_id: workflowId,
      version: opts.test ? 0 : w.version,
      graph,
      trigger_type: trigger.type,
      trigger_data: trigger.data,
      status: held ? 'paused' : 'running',
      context: { trigger: trigger.data, steps: { [trig.id]: trigger.data }, vars: {} },
      is_test: opts.test ? 1 : 0,
      parent_run_id: opts.parentRunId ?? null,
      started_at: now(),
    });
    insert('workflow_steps', { id: newId('wfs'), run_id: runId, node_id: trig.id, node_type: trig.type, status: 'succeeded', input: trigger.data, output: trigger.data, attempt: 1, started_at: now(), finished_at: now(), created_at: now() });
    const busy = maxConcurrent ? one<any>("SELECT COUNT(*) AS n FROM workflow_runs WHERE workflow_id = ? AND status = 'running'", workflowId)!.n : 0;
    scheduleNext(workspaceId, runId, graph, trig.id, null, maxConcurrent && busy > maxConcurrent ? 5000 : 0, held);
  });
  if (!opts.test && w.status === 'active') audit(workspaceId, { type: opts.userId ? 'user' : 'system', id: opts.userId ?? null }, 'workflow.run_started', { type: 'workflow_run', id: runId }, { trigger: trigger.type });
  publish(workspaceId, { channel: `workflow:${workflowId}`, type: 'run', data: { id: runId, status: held ? 'paused' : 'running' } });
  finishIfDone(workspaceId, runId);
  return getRun(workspaceId, runId);
}

function scheduleNext(workspaceId: string, runId: string, graph: Graph, fromNode: string, handle: string | null, delayMs = 0, held = false) {
  const edges = graph.edges.filter((e) => e.source === fromNode && (handle === null ? !e.sourceHandle || e.sourceHandle === 'out' : e.sourceHandle === handle));
  for (const e of edges) {
    // A node runs once per run even when several branches lead to it.
    if (one("SELECT 1 FROM workflow_steps WHERE run_id = ? AND node_id = ? AND status IN ('queued','running','succeeded','waiting')", runId, e.target)) continue;
    const node = graph.nodes.find((n) => n.id === e.target)!;
    const stepId = newId('wfs');
    insert('workflow_steps', { id: stepId, run_id: runId, node_id: node.id, node_type: node.type, status: held ? 'waiting' : 'queued', attempt: 1, created_at: now() });
    if (!held) enqueue('workflow.step', { workspaceId, runId, stepId, nodeId: node.id }, { workspaceId, delayMs, maxAttempts: 1, groupKey: `wf:${runId}` });
  }
}

export function getRun(workspaceId: string, runId: string) {
  const r = one<any>('SELECT * FROM workflow_runs WHERE id = ? AND workspace_id = ?', runId, workspaceId);
  if (!r) throw notFound('Run');
  return {
    ...r,
    graph: parseJson(r.graph, {}),
    trigger_data: parseJson(r.trigger_data, {}),
    context: parseJson(r.context, {}),
    steps: all<any>('SELECT * FROM workflow_steps WHERE run_id = ? ORDER BY created_at', runId).map((s) => ({ ...s, input: parseJson(s.input, null), output: parseJson(s.output, null), logs: parseJson(s.logs, []) })),
  };
}

export function listRuns(workspaceId: string, workflowId: string, opts: { status?: string; limit?: number } = {}) {
  return all<any>(
    `SELECT id, workflow_id, version, trigger_type, status, error, is_test, started_at, finished_at FROM workflow_runs WHERE workspace_id = ? AND workflow_id = ? ${opts.status ? 'AND status = ?' : ''} ORDER BY started_at DESC LIMIT ?`,
    ...[workspaceId, workflowId, ...(opts.status ? [opts.status] : []), opts.limit ?? 50],
  );
}

function finishIfDone(workspaceId: string, runId: string) {
  const r = one<any>('SELECT * FROM workflow_runs WHERE id = ?', runId);
  if (!r || !['running'].includes(r.status)) return;
  const pending = one<any>("SELECT COUNT(*) AS n FROM workflow_steps WHERE run_id = ? AND status IN ('queued','running','waiting')", runId)!.n;
  if (pending) return;
  const failed = one<any>("SELECT node_id, error FROM workflow_steps WHERE run_id = ? AND status = 'failed' AND handled = 0 ORDER BY created_at DESC LIMIT 1", runId);
  const status = failed ? 'failed' : 'succeeded';
  run('UPDATE workflow_runs SET status = ?, error = ?, finished_at = ? WHERE id = ?', status, failed ? `${failed.node_id}: ${failed.error}` : null, now(), runId);
  publish(workspaceId, { channel: `workflow:${r.workflow_id}`, type: 'run', data: { id: runId, status } });
  if (failed && !r.is_test) {
    const w = one<any>('SELECT name, created_by FROM workflows WHERE id = ?', r.workflow_id);
    notify(workspaceId, { userId: w?.created_by ?? null, kind: 'workflow_failed', title: `Workflow "${w?.name}" failed`, body: `${failed.node_id}: ${String(failed.error).slice(0, 200)}`, link: `/workflows/${r.workflow_id}?run=${runId}` });
  }
  // Parent runs waiting on this child continue.
  for (const p of all<any>("SELECT s.id, s.run_id FROM workflow_steps s WHERE s.status = 'waiting' AND s.output LIKE ?", `%"child_run_id":"${runId}"%`)) {
    enqueue('workflow.step_resume_child', { workspaceId, stepId: p.id, runId: p.run_id, childRunId: runId }, { workspaceId });
  }
}

export function cancelRun(workspaceId: string, runId: string) {
  const r = getRun(workspaceId, runId);
  if (!['running', 'paused', 'waiting'].includes(r.status)) throw conflict('Run is not in progress');
  tx(() => {
    run("UPDATE workflow_runs SET status = 'cancelled', finished_at = ? WHERE id = ?", now(), runId);
    run("UPDATE workflow_steps SET status = 'skipped', finished_at = ? WHERE run_id = ? AND status IN ('queued','waiting')", now(), runId);
    run("UPDATE jobs SET status = 'cancelled', finished_at = ? WHERE status = 'queued' AND type = 'workflow.step' AND payload LIKE ?", now(), `%"runId":"${runId}"%`);
  });
  return getRun(workspaceId, runId);
}

export function pauseRun(workspaceId: string, runId: string) {
  const r = getRun(workspaceId, runId);
  if (r.status !== 'running') throw conflict('Only running runs can be paused');
  run("UPDATE workflow_runs SET status = 'paused' WHERE id = ?", runId);
  return getRun(workspaceId, runId);
}

export function resumeRun(workspaceId: string, runId: string) {
  const r = getRun(workspaceId, runId);
  if (r.status !== 'paused') throw conflict('Run is not paused');
  run("UPDATE workflow_runs SET status = 'running' WHERE id = ?", runId);
  for (const s of all<any>("SELECT * FROM workflow_steps WHERE run_id = ? AND status = 'waiting' AND (output IS NULL OR output NOT LIKE '%child_run_id%')", runId)) {
    run("UPDATE workflow_steps SET status = 'queued' WHERE id = ?", s.id);
    enqueue('workflow.step', { workspaceId, runId, stepId: s.id, nodeId: s.node_id }, { workspaceId, maxAttempts: 1, groupKey: `wf:${runId}` });
  }
  finishIfDone(workspaceId, runId);
  return getRun(workspaceId, runId);
}

// Re-runs a failed run from its failed steps using the same pinned graph and context.
export function retryRun(workspaceId: string, runId: string) {
  const r = getRun(workspaceId, runId);
  if (r.status !== 'failed') throw conflict('Only failed runs can be retried');
  const failed = r.steps.filter((x: any) => x.status === 'failed' && !x.handled);
  // A run ended on purpose by a Stop step has no failed step to re-run.
  if (!failed.length) throw conflict('This run has no failed steps to retry (it was ended by a Stop step). Start a new run instead.');
  tx(() => {
    run("UPDATE workflow_runs SET status = 'running', error = NULL, finished_at = NULL WHERE id = ?", runId);
    for (const s of failed) {
      run("UPDATE workflow_steps SET status = 'queued', error = NULL, attempt = attempt + 1 WHERE id = ?", s.id);
      enqueue('workflow.step', { workspaceId, runId, stepId: s.id, nodeId: s.node_id }, { workspaceId, maxAttempts: 1, groupKey: `wf:${runId}` });
    }
  });
  return getRun(workspaceId, runId);
}

// ------------------------------------------------------------------------------------------ step execution

function ctxResolver(context: any) {
  return (key: string) => {
    const k = key.trim();
    const v = getPath(context, k);
    if (v !== undefined) return v;
    // Bare keys resolve against the trigger payload for convenience.
    const t = getPath(context.trigger ?? {}, k);
    if (t !== undefined) return t;
    return null;
  };
}

function renderValues(values: Record<string, any> | undefined, resolve: (k: string) => any) {
  return resolveInputs(values ?? {}, resolve);
}

async function executeNode(workspaceId: string, runRow: any, node: WfNode, context: any, logs: string[]): Promise<{ output: any; handle?: string | null; wait?: { delayMs?: number; childRunId?: string }; stop?: { status: string; message?: string } }> {
  const cfg = node.data.config ?? {};
  const resolve = ctxResolver(context);
  const refId = `wfr:${runRow.id}:${node.id}`;
  const evalExpr = (expr: string) => evaluate(expr, { ref: resolve, vars: { trigger: context.trigger, steps: context.steps, vars: context.vars } });
  switch (node.type) {
    case 'enrich': {
      const r = await execEnrichment(workspaceId, cfg, resolve, refId);
      logs.push(`${cfg.provider}.${cfg.operation}: ${r.status}`);
      return { output: { status: r.status, ...(r.value ?? {}) } };
    }
    case 'waterfall': {
      const r = await execWaterfall(workspaceId, cfg, resolve, refId);
      logs.push(...(r.attempts ?? []).map((a: any) => `${a.provider}: ${a.status}${a.reason ? ` (${a.reason})` : ''}`));
      return { output: { status: r.status, value: r.value, provider: r.provider, attempts: r.attempts } };
    }
    case 'http': {
      const r = await execHttp(workspaceId, cfg, resolve, refId);
      return { output: { status: r.status, http_status: r.detail?.http_status, data: r.value } };
    }
    case 'table.lookup': {
      const r = execLookup(workspaceId, cfg, resolve);
      return { output: { found: r.status === 'success', result: r.value } };
    }
    case 'ai': {
      const r = await execAI(workspaceId, cfg, resolve, refId);
      return { output: typeof r.value === 'object' && r.value ? { ...r.value } : { text: r.value } };
    }
    case 'agent': {
      const r = await execAgent(workspaceId, cfg, resolve, refId, 'workflow');
      return { output: { ...(r.value ?? {}), status: r.status } };
    }
    case 'function': {
      const r = await runFunction(workspaceId, cfg.function_id, renderValues(cfg.inputs, resolve), { version: cfg.version ?? 'latest', refId });
      return { output: r.outputs };
    }
    case 'transform': {
      const out: Record<string, any> = {};
      for (const a of cfg.assignments ?? []) {
        if (!a.key) continue;
        out[a.key] = a.mode === 'template' ? renderTemplate(a.value ?? '', resolve) : evalExpr(a.value ?? 'null');
        context.vars[a.key] = out[a.key];
      }
      return { output: out };
    }
    case 'score': {
      let score = Number(cfg.base ?? 0);
      const matched: string[] = [];
      for (const rule of cfg.rules ?? []) {
        let ok = false;
        try {
          ok = !!evalExpr(rule.expression);
        } catch (e: any) {
          logs.push(`Rule "${rule.label ?? rule.expression}" error: ${e.message}`);
        }
        if (ok) {
          score += Number(rule.points ?? 0);
          matched.push(rule.label ?? rule.expression);
        }
      }
      const key = cfg.output_key ?? 'score';
      context.vars[key] = score;
      const tier = (cfg.tiers ?? []).sort((a: any, b: any) => b.min - a.min).find((t: any) => score >= t.min)?.label ?? null;
      return { output: { [key]: score, tier, matched } };
    }
    case 'condition': {
      let result: boolean;
      if (cfg.filter) result = matchGroup(cfg.filter, (f) => resolve(f));
      else result = !!evalExpr(cfg.expression ?? 'false');
      logs.push(`Condition evaluated to ${result}`);
      return { output: { result }, handle: result ? 'true' : 'false' };
    }
    case 'branch': {
      for (const [i, c] of (cfg.cases ?? []).entries()) {
        if (evalExpr(c.expression)) return { output: { case: c.label ?? i }, handle: `case_${i}` };
      }
      return { output: { case: 'default' }, handle: 'default' };
    }
    case 'delay': {
      const ms = (Number(cfg.days ?? 0) * 86400 + Number(cfg.hours ?? 0) * 3600 + Number(cfg.minutes ?? 0) * 60 + Number(cfg.seconds ?? 0)) * 1000;
      return { output: { delayed_ms: ms, resume_at: new Date(Date.now() + ms).toISOString() }, wait: { delayMs: ms } };
    }
    case 'stop':
      return { output: { stopped: true }, stop: { status: cfg.status === 'failed' ? 'failed' : 'succeeded', message: cfg.message ? renderTemplate(cfg.message, resolve) : undefined } };
    case 'run_workflow': {
      const child = startWorkflowRun(workspaceId, cfg.workflow_id, { type: 'workflow', data: renderValues(cfg.inputs, resolve) }, { parentRunId: runRow.id, test: !!runRow.is_test });
      if (cfg.wait === false) return { output: { child_run_id: child.id, waited: false } };
      return { output: { child_run_id: child.id }, wait: { childRunId: child.id } };
    }
    case 'for_each': {
      const items = resolve(cfg.items_path ?? 'trigger.items');
      if (!Array.isArray(items)) throw new Error(`"${cfg.items_path}" is not a list`);
      const ids = items.slice(0, Number(cfg.max_items ?? 500)).map((item, index) => startWorkflowRun(workspaceId, cfg.workflow_id, { type: 'workflow', data: { item, index, parent: context.trigger } }, { parentRunId: runRow.id, test: !!runRow.is_test }).id);
      return { output: { started: ids.length, child_run_ids: ids } };
    }
    case 'table.add_row': {
      const t = getTable(workspaceId, cfg.table_id);
      const r = insertRows(workspaceId, t.id, [renderValues(cfg.values, resolve)], { source: 'workflow', sourceRef: runRow.workflow_id, byName: true, dedupeColumnId: cfg.dedupe_column_id ?? null, createMissingColumns: !!cfg.create_columns });
      return { output: { row_id: r.ids[0] ?? null, inserted: r.inserted, duplicate: r.skippedDuplicates > 0 } };
    }
    case 'table.update_row': {
      const t = getTable(workspaceId, cfg.table_id);
      const rowId = String(renderTemplate(cfg.row_id ?? '', resolve));
      const row = updateCells(workspaceId, t.id, rowId, renderValues(cfg.values, resolve), null, { record: false });
      return { output: { row_id: row.id, updated: true } };
    }
    case 'record.upsert': {
      const vals = renderValues(cfg.values, resolve);
      const r = cfg.entity === 'people' ? upsertPerson(workspaceId, vals, `workflow:${runRow.workflow_id}`, { overwrite: !!cfg.overwrite }) : upsertCompany(workspaceId, vals, `workflow:${runRow.workflow_id}`, { overwrite: !!cfg.overwrite });
      if (!r) throw new Error('Record needs a domain, email, LinkedIn URL or name');
      return { output: { record_id: r.id, created: r.created } };
    }
    case 'audience.add': {
      const id = String(renderTemplate(cfg.record_id ?? '{{steps.save.record_id}}', resolve));
      setManualMembers(workspaceId, cfg.audience_id, [id], []);
      return { output: { audience_id: cfg.audience_id, record_id: id } };
    }
    case 'crm.upsert': {
      const props = renderValues(cfg.properties, resolve);
      const match = cfg.match_field ? { field: cfg.match_field, value: String(renderTemplate(cfg.match_value ?? '', resolve)) } : null;
      const r = await crmUpsert(workspaceId, cfg.credential_id, cfg.object ?? 'contacts', match, props, { refType: 'workflow_run', refId: runRow.id });
      logs.push(`${r.provider} ${cfg.object}: ${r.created ? 'created' : 'updated'} ${r.id}`);
      return { output: r };
    }
    case 'crm.lookup': {
      const r = await crmFind(workspaceId, cfg.credential_id, cfg.object ?? 'contacts', { field: cfg.match_field, value: String(renderTemplate(cfg.match_value ?? '', resolve)) });
      return { output: { found: !!r, record: r } };
    }
    case 'message.send': {
      const r = await sendMessage(workspaceId, cfg.credential_id, { channel: cfg.channel ? renderTemplate(cfg.channel, resolve) : undefined, text: renderTemplate(cfg.text ?? '', resolve) });
      return { output: r };
    }
    case 'notify': {
      const n = notify(workspaceId, { userId: cfg.user_id ?? null, kind: 'workflow', title: renderTemplate(cfg.title ?? 'Workflow notification', resolve), body: renderTemplate(cfg.body ?? '', resolve), link: cfg.link ?? `/workflows/${runRow.workflow_id}?run=${runRow.id}` });
      return { output: { notification_id: n.id } };
    }
    case 'email.send': {
      const { sendTransactional } = await import('./sequencer.ts');
      const r = await sendTransactional(workspaceId, { senderId: cfg.sender_id, to: renderTemplate(cfg.to ?? '', resolve), subject: renderTemplate(cfg.subject ?? '', resolve), body: renderTemplate(cfg.body ?? '', resolve), test: !!runRow.is_test });
      return { output: r };
    }
    case 'campaign.enroll': {
      const { enrollContacts } = await import('./sequencer.ts');
      const email = String(renderTemplate(cfg.email ?? '{{trigger.email}}', resolve)).trim();
      const r = enrollContacts(workspaceId, cfg.campaign_id, [{ email, merge: renderValues(cfg.merge, resolve) }]);
      return { output: r };
    }
  }
  if (node.type.startsWith('trigger.')) return { output: context.trigger };
  throw new Error(`Unsupported step ${node.type}`);
}

registerJob('workflow.step', async (p: { workspaceId: string; runId: string; stepId: string; nodeId: string }, jobCtx) => {
  const runRow = one<any>('SELECT * FROM workflow_runs WHERE id = ?', p.runId);
  const step = one<any>('SELECT * FROM workflow_steps WHERE id = ?', p.stepId);
  if (!runRow || !step || step.status !== 'queued') return;
  if (runRow.status === 'paused') {
    run("UPDATE workflow_steps SET status = 'waiting' WHERE id = ?", p.stepId);
    return { held: true };
  }
  if (runRow.status !== 'running') {
    run("UPDATE workflow_steps SET status = 'skipped', finished_at = ? WHERE id = ?", now(), p.stepId);
    return;
  }
  const graph: Graph = parseJson(runRow.graph, { nodes: [], edges: [] });
  const node = graph.nodes.find((n) => n.id === p.nodeId);
  if (!node) {
    run("UPDATE workflow_steps SET status = 'failed', error = 'Step missing from pinned graph', finished_at = ? WHERE id = ?", now(), p.stepId);
    finishIfDone(p.workspaceId, p.runId);
    return;
  }
  const context = parseJson<any>(runRow.context, { trigger: {}, steps: {}, vars: {} });
  context.vars ??= {};
  // Record what the step actually received: its settings with {{references}} resolved against the run context.
  let input: any = null;
  try {
    input = renderValues(node.data.config, ctxResolver(context));
  } catch {
    input = node.data.config ?? null;
  }
  run("UPDATE workflow_steps SET status = 'running', input = ?, started_at = ? WHERE id = ?", JSON.stringify(input), now(), p.stepId);
  publish(p.workspaceId, { channel: `workflow:${runRow.workflow_id}`, type: 'step', data: { run_id: p.runId, node_id: p.nodeId, status: 'running' } });
  const logs: string[] = [];
  jobCtx.heartbeat();
  try {
    const r = await executeNode(p.workspaceId, runRow, node, context, logs);
    tx(() => {
      const fresh = parseJson<any>(one<any>('SELECT context FROM workflow_runs WHERE id = ?', p.runId)!.context, {});
      fresh.steps = { ...(fresh.steps ?? {}), [node.id]: r.output };
      fresh.vars = { ...(fresh.vars ?? {}), ...(context.vars ?? {}) };
      run('UPDATE workflow_runs SET context = ? WHERE id = ?', JSON.stringify(fresh), p.runId);
      if (r.wait?.childRunId) {
        run("UPDATE workflow_steps SET status = 'waiting', output = ?, logs = ? WHERE id = ?", JSON.stringify(r.output), JSON.stringify(logs), p.stepId);
      } else {
        run("UPDATE workflow_steps SET status = 'succeeded', output = ?, logs = ?, finished_at = ? WHERE id = ?", JSON.stringify(r.output), JSON.stringify(logs), now(), p.stepId);
        if (r.stop) {
          run("UPDATE workflow_steps SET status = 'skipped', finished_at = ? WHERE run_id = ? AND status IN ('queued','waiting')", now(), p.runId);
          run('UPDATE workflow_runs SET status = ?, error = ?, finished_at = ? WHERE id = ?', r.stop.status, r.stop.status === 'failed' ? r.stop.message ?? 'Stopped' : null, now(), p.runId);
        } else scheduleNext(p.workspaceId, p.runId, graph, node.id, r.handle ?? null, r.wait?.delayMs ?? 0);
      }
    });
    publish(p.workspaceId, { channel: `workflow:${runRow.workflow_id}`, type: 'step', data: { run_id: p.runId, node_id: p.nodeId, status: 'succeeded' } });
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    logs.push(`Error: ${msg}`);
    const maxAttempts = Number(node.data.retry?.max_attempts ?? 1);
    // Configuration problems (4xx other than rate limits, missing connections) fail at once instead of retrying.
    const permanent = e instanceof FormulaError || e instanceof ProviderUnavailable || (e instanceof HttpError && e.status < 500 && e.status !== 429);
    if (step.attempt < maxAttempts && e?.retryable !== false && !permanent) {
      const backoff = Number(node.data.retry?.backoff_seconds ?? 30) * 1000 * 2 ** (step.attempt - 1);
      run("UPDATE workflow_steps SET status = 'queued', attempt = attempt + 1, error = ?, logs = ? WHERE id = ?", msg, JSON.stringify(logs), p.stepId);
      enqueue('workflow.step', p, { workspaceId: p.workspaceId, delayMs: backoff, maxAttempts: 1, groupKey: `wf:${p.runId}` });
      return { retrying: true };
    }
    const hasErrorEdge = graph.edges.some((ed) => ed.source === node.id && ed.sourceHandle === 'error');
    const handled = hasErrorEdge || node.data.continue_on_error;
    tx(() => {
      run('UPDATE workflow_steps SET status = ?, error = ?, logs = ?, handled = ?, finished_at = ? WHERE id = ?', 'failed', msg, JSON.stringify(logs), handled ? 1 : 0, now(), p.stepId);
      const fresh = parseJson<any>(one<any>('SELECT context FROM workflow_runs WHERE id = ?', p.runId)!.context, {});
      fresh.steps = { ...(fresh.steps ?? {}), [node.id]: { error: msg } };
      run('UPDATE workflow_runs SET context = ? WHERE id = ?', JSON.stringify(fresh), p.runId);
      if (hasErrorEdge) scheduleNext(p.workspaceId, p.runId, graph, node.id, 'error');
      else if (node.data.continue_on_error) scheduleNext(p.workspaceId, p.runId, graph, node.id, null);
    });
    publish(p.workspaceId, { channel: `workflow:${runRow.workflow_id}`, type: 'step', data: { run_id: p.runId, node_id: p.nodeId, status: 'failed', error: msg } });
  }
  finishIfDone(p.workspaceId, p.runId);
});

registerJob('workflow.step_resume_child', (p: { workspaceId: string; stepId: string; runId: string; childRunId: string }) => {
  const child = one<any>('SELECT status, context FROM workflow_runs WHERE id = ?', p.childRunId);
  const step = one<any>('SELECT * FROM workflow_steps WHERE id = ?', p.stepId);
  const runRow = one<any>('SELECT * FROM workflow_runs WHERE id = ?', p.runId);
  if (!child || !step || !runRow || step.status !== 'waiting') return;
  const graph: Graph = parseJson(runRow.graph, { nodes: [], edges: [] });
  const childCtx = parseJson<any>(child.context, {});
  const output = { child_run_id: p.childRunId, status: child.status, outputs: childCtx.vars ?? {}, steps: childCtx.steps ?? {} };
  tx(() => {
    run('UPDATE workflow_steps SET status = ?, output = ?, error = ?, finished_at = ? WHERE id = ?', child.status === 'succeeded' ? 'succeeded' : 'failed', JSON.stringify(output), child.status === 'succeeded' ? null : `Child run ${child.status}`, now(), p.stepId);
    const fresh = parseJson<any>(runRow.context, {});
    fresh.steps = { ...(fresh.steps ?? {}), [step.node_id]: output };
    run('UPDATE workflow_runs SET context = ? WHERE id = ?', JSON.stringify(fresh), p.runId);
    if (child.status === 'succeeded') scheduleNext(p.workspaceId, p.runId, graph, step.node_id, null);
  });
  finishIfDone(p.workspaceId, p.runId);
});

// Test a single step against sample context (performs the step's action).
export async function testNode(workspaceId: string, workflowId: string, nodeId: string, sampleContext: Record<string, any>) {
  const w = getWorkflow(workspaceId, workflowId);
  const node = (w.graph as Graph).nodes.find((n) => n.id === nodeId);
  if (!node) throw notFound('Step');
  const context = { trigger: sampleContext.trigger ?? {}, steps: sampleContext.steps ?? {}, vars: sampleContext.vars ?? {} };
  const logs: string[] = [];
  try {
    const r = await executeNode(workspaceId, { id: 'test', workflow_id: workflowId, is_test: 1 }, node, context, logs);
    return { ok: true, output: r.output, handle: r.handle ?? null, logs };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e), logs };
  }
}

// ------------------------------------------------------------------------------------------ triggers

function activeWithTrigger(workspaceId: string, type: string) {
  return all<any>("SELECT id, published_graph FROM workflows WHERE workspace_id = ? AND status = 'active' AND published_graph IS NOT NULL", workspaceId)
    .map((w) => ({ id: w.id, trigger: (parseJson<Graph>(w.published_graph, { nodes: [], edges: [] }).nodes ?? []).find((n) => n.type === type) }))
    .filter((w) => w.trigger);
}

function safeStart(workspaceId: string, wfId: string, type: string, data: Record<string, any>) {
  try {
    startWorkflowRun(workspaceId, wfId, { type, data });
  } catch (e) {
    console.error(`[workflows] ${type} trigger failed for ${wfId}`, (e as Error).message);
  }
}

onRowsChanged((workspaceId, tableId, rowIds, changed) => {
  if (changed !== null) return; // new rows only
  const wfs = activeWithTrigger(workspaceId, 'trigger.row_added').filter((w) => w.trigger!.data.config.table_id === tableId);
  if (!wfs.length) return;
  const cols = listColumns(tableId);
  const rows = rowIds.map((id) => getRow(tableId, id));
  const records = rowsAsRecords(tableId, rows, cols);
  for (const w of wfs) for (const rec of records) safeStart(workspaceId, w.id, 'row_added', { ...rec, _table_id: tableId });
});

onAudienceJoin((workspaceId, audienceId, entity, ids) => {
  const wfs = activeWithTrigger(workspaceId, 'trigger.audience_joined').filter((w) => w.trigger!.data.config.audience_id === audienceId);
  for (const w of wfs) {
    for (const id of ids.slice(0, 5000)) {
      const rec = one<any>(`SELECT * FROM ${entity} WHERE id = ?`, id);
      if (rec) safeStart(workspaceId, w.id, 'audience_joined', { ...rec, data: parseJson(rec.data, {}), ...parseJson(rec.data, {}), record_id: id, entity, audience_id: audienceId });
    }
  }
});

export function fireSignalTriggers(workspaceId: string, event: Record<string, any>) {
  for (const w of activeWithTrigger(workspaceId, 'trigger.signal')) {
    const c = w.trigger!.data.config;
    if (c.monitor_id && c.monitor_id !== event.monitor_id) continue;
    if (c.signal_types?.length && !c.signal_types.includes(event.type)) continue;
    safeStart(workspaceId, w.id, 'signal', event);
  }
}

export function fireCrmTriggers(workspaceId: string, provider: string, object: string, kind: 'created' | 'updated', record: Record<string, any>) {
  for (const w of activeWithTrigger(workspaceId, 'trigger.crm_event')) {
    const c = w.trigger!.data.config;
    if (c.provider && c.provider !== provider) continue;
    if (c.object && c.object !== object) continue;
    if (c.event && c.event !== 'any' && c.event !== kind) continue;
    safeStart(workspaceId, w.id, 'crm_event', { provider, object, event: kind, ...record });
  }
}

export function fireEmailReplyTriggers(workspaceId: string, reply: Record<string, any>) {
  for (const w of activeWithTrigger(workspaceId, 'trigger.email_reply')) {
    const c = w.trigger!.data.config;
    if (c.campaign_id && c.campaign_id !== reply.campaign_id) continue;
    safeStart(workspaceId, w.id, 'email_reply', reply);
  }
}

registerJob('workflow.scheduled_trigger', (p: { targetId: string; sample?: any }) => {
  const w = one<any>('SELECT workspace_id, status FROM workflows WHERE id = ?', p.targetId);
  if (!w || w.status !== 'active') return { skipped: true };
  return startWorkflowRun(w.workspace_id, p.targetId, { type: 'schedule', data: { scheduled_at: now(), ...(p.sample ?? {}) } }).id;
});

// ------------------------------------------------------------------------------------------ templates

export const WORKFLOW_TEMPLATES: { id: string; name: string; description: string; category: string; graph: Graph }[] = [
  {
    id: 'inbound-enrich-score-crm',
    name: 'Inbound lead → enrich → score → CRM',
    description: 'A webhook receives a form fill, the company website is researched, the lead is scored, and qualified leads are upserted into your CRM.',
    category: 'Inbound',
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger.webhook', position: { x: 0, y: 0 }, data: { label: 'Form submitted', config: {} } },
        { id: 'company', type: 'enrich', position: { x: 0, y: 120 }, data: { label: 'Website profile', config: { provider: 'website', operation: 'company_profile', inputs: { domain: '{{trigger.website}}' } } } },
        { id: 'score', type: 'score', position: { x: 0, y: 240 }, data: { label: 'Score lead', config: { output_key: 'score', rules: [{ label: 'Has company email', expression: '!PERSONAL_EMAIL({{trigger.email}})', points: 30 }, { label: 'Uses a CRM tool', expression: '({{steps.company.technologies}} ?? []).some(t => ["HubSpot","Salesforce","Marketo"].includes(t))', points: 20 }], tiers: [{ label: 'A', min: 40 }, { label: 'B', min: 20 }] } } },
        { id: 'qualified', type: 'condition', position: { x: 0, y: 360 }, data: { label: 'Qualified?', config: { expression: '{{steps.score.score}} >= 30' } } },
        { id: 'crm', type: 'crm.upsert', position: { x: -160, y: 480 }, data: { label: 'Upsert contact', config: { object: 'contacts', match_field: 'email', match_value: '{{trigger.email}}', properties: { email: '{{trigger.email}}', firstname: '{{trigger.first_name}}', lastname: '{{trigger.last_name}}' } }, retry: { max_attempts: 3, backoff_seconds: 30 } } },
        { id: 'notify', type: 'notify', position: { x: 160, y: 480 }, data: { label: 'Notify team', config: { title: 'Unqualified lead: {{trigger.email}}', body: 'Score {{steps.score.score}}' } } },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'company' },
        { id: 'e2', source: 'company', target: 'score' },
        { id: 'e3', source: 'score', target: 'qualified' },
        { id: 'e4', source: 'qualified', target: 'crm', sourceHandle: 'true' },
        { id: 'e5', source: 'qualified', target: 'notify', sourceHandle: 'false' },
      ],
    },
  },
  {
    id: 'signal-to-slack',
    name: 'Buying signal → Slack alert',
    description: 'When a monitored account shows a buying signal, summarize it and post to Slack.',
    category: 'Signals',
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger.signal', position: { x: 0, y: 0 }, data: { label: 'Signal detected', config: { signal_types: [] } } },
        { id: 'slack', type: 'message.send', position: { x: 0, y: 140 }, data: { label: 'Post to Slack', config: { channel: '#signals', text: ':rotating_light: {{trigger.title}} — {{trigger.source_url}}' } } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'slack' }],
    },
  },
  {
    id: 'new-row-research',
    name: 'New table row → research → save record',
    description: 'Each new company row is researched by an agent and saved to the company records store.',
    category: 'Research',
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger.row_added', position: { x: 0, y: 0 }, data: { label: 'New row', config: { table_id: '' } } },
        { id: 'research', type: 'agent', position: { x: 0, y: 140 }, data: { label: 'Research company', config: { prompt: 'Summarize what {{trigger.Domain}} does and who it sells to.', output_fields: [{ key: 'summary', type: 'string' }, { key: 'target_customers', type: 'string' }] } } },
        { id: 'save', type: 'record.upsert', position: { x: 0, y: 280 }, data: { label: 'Save company', config: { entity: 'companies', values: { domain: '{{trigger.Domain}}', summary: '{{steps.research.summary}}' } } } },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'research' },
        { id: 'e2', source: 'research', target: 'save' },
      ],
    },
  },
];
