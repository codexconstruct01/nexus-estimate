// Workspace AI assistant: a tool-calling agent that can inspect the workspace and build things (workbooks, tables,
// columns, formulas, searches, audiences, agents, workflows, campaign drafts). Anything that spends credits,
// deletes data, activates automation or contacts people is queued as a pending action that a user must approve.
import { one, all, run, insert, update, newId, now, parseJson } from '../db/index.ts';
import { badRequest, notFound, conflict } from '../lib/http.ts';
import { audit } from '../lib/audit.ts';
import { balances } from '../lib/credits.ts';
import { config } from '../config.ts';
import { runAgentLoop, complete, aiDataCredits } from '../providers/ai.ts';
import { spend } from '../lib/credits.ts';
import { listProviders, availability } from '../providers/registry.ts';
import { parse as parseFormula, FUNCTIONS } from '../lib/formula.ts';
import * as T from './tables.ts';
import { estimateRun, startRun, columnErrors } from './cells.ts';
import { capabilities, search, addToTable } from './discovery.ts';
import { saveAudience, previewFilter, listAudiences } from './audiences.ts';
import { createAgent, listAgents } from './agents.ts';
import { createWorkflow, listWorkflows, setStatus, NODE_TYPES } from './workflows.ts';
import { draftCampaign } from '../nexus.js';
import { presetFor } from './waterfall.ts';

interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, any>;
  // 'approval' tools never run directly; they create a pending action with a preview.
  mode: 'read' | 'write' | 'approval';
  run(ws: string, userId: string, args: any): Promise<any> | any;
  preview?(ws: string, args: any): Promise<any> | any;
}

const obj = (properties: Record<string, any>, required: string[] = []) => ({ type: 'object', properties, required });

const TOOLS: ToolDef[] = [
  {
    name: 'list_tables',
    description: 'List workbooks and tables in the workspace with row counts.',
    parameters: obj({}),
    mode: 'read',
    run: (ws) => T.listTree(ws).workbooks.map((w: any) => ({ workbook_id: w.id, workbook: w.name, tables: w.tables.map((t: any) => ({ id: t.id, name: t.name, entity: t.entity, rows: t.row_count })) })),
  },
  {
    name: 'get_table',
    description: 'Get a table’s columns (id, name, type, kind) and the first 5 rows.',
    parameters: obj({ table_id: { type: 'string' } }, ['table_id']),
    mode: 'read',
    run: (ws, _u, a) => {
      const t = T.getTable(ws, a.table_id);
      const cols = T.listColumns(t.id);
      return { id: t.id, name: t.name, rows: t.row_count, columns: cols.map((c) => ({ id: c.id, name: c.name, data_type: c.data_type, kind: c.kind })), sample: T.rowsAsRecords(t.id, T.queryRows(t.id, { limit: 5 }).rows, cols) };
    },
  },
  {
    name: 'list_providers',
    description: 'List data providers and AI models with availability (keyless, connected, platform, not_configured) and the operations they offer.',
    parameters: obj({ category: { type: 'string', description: 'Optional category filter, e.g. email, company_data, ai, crm' } }),
    mode: 'read',
    run: (ws, _u, a) => listProviders().filter((p) => !a.category || (p.categories as string[]).includes(a.category)).map((p) => ({ id: p.id, name: p.name, availability: availability(ws, p), operations: p.operations.map((o) => ({ id: o.id, label: o.label, provides: o.provides, inputs: o.inputs.map((i) => i.key), credits: o.credits })) })),
  },
  {
    name: 'list_search_sources',
    description: 'List sources for finding companies, people or jobs, with supported filters and availability.',
    parameters: obj({}),
    mode: 'read',
    run: (ws) => capabilities(ws),
  },
  {
    name: 'preview_search',
    description: 'Run a company/people/job search and return up to 10 example records plus the count. Only keyless or workspace-keyed sources; platform-keyed sources require approval via import_search.',
    parameters: obj({ entity: { type: 'string', enum: ['companies', 'people', 'jobs'] }, source: { type: 'string' }, filters: { type: 'object', properties: {} }, icp_formula: { type: 'string' } }, ['entity', 'source', 'filters']),
    mode: 'read',
    run: async (ws, _u, a) => {
      const src = capabilities(ws)[a.entity as 'companies']?.find((s: any) => s.source === a.source);
      if (!src) throw badRequest(`Unknown source ${a.source} for ${a.entity}`);
      if (src.availability === 'platform' && src.credits_per_record > 0) return { requires_approval: true, message: 'This source charges data credits per record; use import_search to queue it for approval.' };
      if (src.availability === 'not_configured') return { unavailable: true, message: `${src.name} is not connected` };
      const r = await search(ws, { entity: a.entity, source: a.source, filters: { ...a.filters, limit: Math.min(a.filters?.limit ?? 25, 100) }, icp_formula: a.icp_formula });
      return { count: r.records.length, sample: r.records.slice(0, 10), notes: r.notes };
    },
  },
  {
    name: 'import_search',
    description: 'Search and add the results to a new or existing table (deduplicated). Requires user approval.',
    parameters: obj({ entity: { type: 'string', enum: ['companies', 'people', 'jobs'] }, source: { type: 'string' }, filters: { type: 'object', properties: {} }, icp_formula: { type: 'string' }, table_name: { type: 'string' }, table_id: { type: 'string' }, workbook_id: { type: 'string' } }, ['entity', 'source', 'filters']),
    mode: 'approval',
    preview: (ws, a) => {
      const src = capabilities(ws)[a.entity as 'companies']?.find((s: any) => s.source === a.source);
      return { source: src?.name ?? a.source, availability: src?.availability, max_records: a.filters?.limit ?? 50, max_data_credits: src?.availability === 'platform' ? (src.credits_per_record ?? 0) * (a.filters?.limit ?? 50) : 0, destination: a.table_id ? `table ${a.table_id}` : `new table "${a.table_name ?? 'Search results'}"` };
    },
    run: async (ws, u, a) => {
      const r = await search(ws, { entity: a.entity, source: a.source, filters: a.filters, icp_formula: a.icp_formula });
      if (!r.records.length) return { added: 0, notes: r.notes };
      return { ...addToTable(ws, a.entity, r.records, { table_id: a.table_id, table_name: a.table_name, workbook_id: a.workbook_id, userId: u, source: a.source }), notes: r.notes };
    },
  },
  {
    name: 'create_workbook',
    description: 'Create a workbook (a container for related tables).',
    parameters: obj({ name: { type: 'string' }, description: { type: 'string' } }, ['name']),
    mode: 'write',
    run: (ws, u, a) => T.createWorkbook(ws, a.name, u, null, a.description ?? ''),
  },
  {
    name: 'create_table',
    description: 'Create a table. entity is companies, people, jobs or generic. Optional columns [{name, data_type}].',
    parameters: obj({ name: { type: 'string' }, entity: { type: 'string', enum: ['companies', 'people', 'jobs', 'generic'] }, workbook_id: { type: 'string' }, columns: { type: 'array', items: obj({ name: { type: 'string' }, data_type: { type: 'string' } }) } }, ['name']),
    mode: 'write',
    run: (ws, u, a) => {
      const t = T.createTable(ws, { name: a.name, entity: a.entity ?? 'generic', workbookId: a.workbook_id, columns: a.columns, userId: u });
      return { id: t.id, name: t.name, columns: T.listColumns(t.id).map((c) => ({ id: c.id, name: c.name })) };
    },
  },
  {
    name: 'generate_formula',
    description: 'Write a formula for a table from a plain-language description. Returns the expression; use add_column to save it.',
    parameters: obj({ table_id: { type: 'string' }, description: { type: 'string' } }, ['table_id', 'description']),
    mode: 'read',
    run: async (ws, _u, a) => {
      const cols = T.listColumns(T.getTable(ws, a.table_id).id);
      const r = await complete(ws, { system: `Write one formula expression (JavaScript subset, columns as {{Column Name}}; helpers: ${Object.keys(FUNCTIONS).join(', ')}).`, prompt: `Columns: ${cols.map((c) => `{{${c.name}}} (${c.data_type})`).join(', ')}\nTask: ${a.description}`, schema: obj({ expression: { type: 'string' } }), effort: 'low' });
      const expr = String(r.json?.expression ?? '');
      try {
        parseFormula(T.normalizeRefs(expr, cols));
        return { expression: expr, valid: true };
      } catch (e: any) {
        return { expression: expr, valid: false, error: e.message };
      }
    },
  },
  {
    name: 'add_column',
    description:
      'Add a column. kind: input | formula (config.expression) | enrichment (config.provider, operation, inputs {key: "{{Column}}"}) | waterfall (config.target, steps, validation) | ai (config.prompt, output text|json, fields) | agent (config.agent_id or prompt + output_fields) | http | lookup. Computed columns are created with auto-run off; use run_column to execute them.',
    parameters: obj({ table_id: { type: 'string' }, name: { type: 'string' }, kind: { type: 'string' }, data_type: { type: 'string' }, config: { type: 'object', properties: {} } }, ['table_id', 'name', 'kind']),
    mode: 'write',
    run: (ws, _u, a) => {
      const cfg = a.kind === 'waterfall' && !a.config?.steps ? { ...presetFor(ws, a.config?.target ?? 'work_email', T.listColumns(a.table_id).map((c) => c.name)), ...(a.config ?? {}) } : a.config ?? {};
      const c = T.addColumn(ws, a.table_id, { name: a.name, kind: a.kind, data_type: a.data_type, config: cfg, auto_run: false });
      return { id: c.id, name: c.name, kind: c.kind };
    },
  },
  {
    name: 'run_column',
    description: 'Run one or more computed columns over rows (scope all, first_n, empty, errored). Spends credits; requires approval.',
    parameters: obj({ table_id: { type: 'string' }, column_ids: { type: 'array', items: { type: 'string' } }, scope: obj({ type: { type: 'string', enum: ['all', 'first_n', 'empty', 'errored'] }, n: { type: 'number' } }) }, ['table_id', 'column_ids']),
    mode: 'approval',
    preview: (ws, a) => estimateRun(ws, a.table_id, a.column_ids, a.scope ?? { type: 'all' }),
    run: (ws, u, a) => startRun(ws, a.table_id, { columnIds: a.column_ids, scope: a.scope ?? { type: 'all' }, trigger: 'assistant', userId: u, confirmed: true }).run,
  },
  {
    name: 'explain_errors',
    description: 'Summarize errors in a column, grouped by message, to diagnose failed enrichments.',
    parameters: obj({ table_id: { type: 'string' }, column_id: { type: 'string' } }, ['table_id', 'column_id']),
    mode: 'read',
    run: (ws, _u, a) => columnErrors(ws, a.table_id, a.column_id),
  },
  {
    name: 'create_audience',
    description: 'Create a dynamic audience (segment) of companies or people from an AND/OR filter group {op, rules:[{field, cmp, value}]}.',
    parameters: obj({ name: { type: 'string' }, entity: { type: 'string', enum: ['companies', 'people'] }, filter: { type: 'object', properties: {} } }, ['name', 'entity', 'filter']),
    mode: 'write',
    run: (ws, u, a) => saveAudience(ws, { name: a.name, entity: a.entity, filter: a.filter }, u),
  },
  {
    name: 'analyze_audience',
    description: 'Preview a filter on records: total matching and a sample.',
    parameters: obj({ entity: { type: 'string', enum: ['companies', 'people'] }, filter: { type: 'object', properties: {} } }, ['entity', 'filter']),
    mode: 'read',
    run: (ws, _u, a) => previewFilter(ws, a.entity, a.filter),
  },
  {
    name: 'create_research_agent',
    description: 'Create a reusable research agent with instructions, a prompt template ({{input}} placeholders) and output fields [{key, type, description}].',
    parameters: obj({ name: { type: 'string' }, instructions: { type: 'string' }, prompt: { type: 'string' }, output_fields: { type: 'array', items: obj({ key: { type: 'string' }, type: { type: 'string' }, description: { type: 'string' } }) } }, ['name', 'prompt']),
    mode: 'write',
    run: (ws, u, a) => createAgent(ws, { name: a.name, kind: 'research', config: { instructions: a.instructions, prompt: a.prompt, output_fields: a.output_fields } }, u),
  },
  {
    name: 'create_workflow',
    description: `Create a draft workflow from a graph {nodes:[{id,type,data:{label,config}}], edges:[{id,source,target,sourceHandle}]}. Step types: ${Object.keys(NODE_TYPES).join(', ')}.`,
    parameters: obj({ name: { type: 'string' }, description: { type: 'string' }, graph: { type: 'object', properties: {} } }, ['name', 'graph']),
    mode: 'write',
    run: (ws, u, a) => {
      const w = createWorkflow(ws, { name: a.name, description: a.description, graph: a.graph }, u);
      return { id: w.id, name: w.name, status: w.status };
    },
  },
  {
    name: 'activate_workflow',
    description: 'Publish and activate a workflow so it runs on its trigger. Requires approval.',
    parameters: obj({ workflow_id: { type: 'string' } }, ['workflow_id']),
    mode: 'approval',
    preview: (ws, a) => ({ workflow: listWorkflows(ws).find((w: any) => w.id === a.workflow_id)?.name ?? a.workflow_id }),
    run: async (ws, u, a) => {
      const { publishWorkflow } = await import('./workflows.ts');
      publishWorkflow(ws, a.workflow_id, u);
      return setStatus(ws, a.workflow_id, 'active', u);
    },
  },
  {
    name: 'draft_campaign',
    description: 'Create a draft email campaign with steps [{delay_days, variants:[{subject, body}]}]. The assistant cannot launch campaigns; the user launches from the campaign page.',
    parameters: obj({ name: { type: 'string' }, steps: { type: 'array', items: obj({ delay_days: { type: 'number' }, variants: { type: 'array', items: obj({ subject: { type: 'string' }, body: { type: 'string' } }) } }) } }, ['name', 'steps']),
    mode: 'write',
    run: (ws, u, a) => {
      const c = draftCampaign(ws, { name: a.name, steps: a.steps });
      return { id: c.id, name: c.name, status: c.status, link: `/campaigns/${c.id}` };
    },
  },
  {
    name: 'delete_rows',
    description: 'Delete rows from a table. Requires approval.',
    parameters: obj({ table_id: { type: 'string' }, row_ids: { type: 'array', items: { type: 'string' } } }, ['table_id', 'row_ids']),
    mode: 'approval',
    preview: (_ws, a) => ({ rows: a.row_ids.length, table_id: a.table_id }),
    run: (ws, u, a) => T.deleteRows(ws, a.table_id, a.row_ids, u),
  },
  {
    name: 'get_overview',
    description: 'Workspace overview: credit balances, audiences, agents, workflows.',
    parameters: obj({}),
    mode: 'read',
    run: (ws) => ({ balances: balances(ws), audiences: listAudiences(ws).map((a) => ({ id: a.id, name: a.name, entity: a.entity, members: a.member_count })), agents: listAgents(ws).map((a) => ({ id: a.id, name: a.name })), workflows: listWorkflows(ws).map((w: any) => ({ id: w.id, name: w.name, status: w.status })) }),
  },
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

const SYSTEM = `You are the Loam workspace assistant. You help go-to-market teams build lead lists, enrich data, research accounts, score leads, build workflows and prepare outreach.
Use tools to inspect the workspace before acting. Prefer keyless or connected sources; say clearly when a provider is not connected instead of inventing data. Never fabricate companies, people, emails or phone numbers.
Plan multi-step requests (e.g. find companies → create table → add enrichment/score columns → run) and execute the steps with tools. Tools marked as requiring approval are queued for the user; tell them what is waiting and why.
Formulas are JavaScript expressions with {{Column Name}} references. Filters use {op: "and"|"or", rules: [{field, cmp, value}]}.
Keep answers short and concrete. Link to things you created by name.`;

export function listThreads(workspaceId: string, userId: string) {
  return all<any>('SELECT * FROM assistant_threads WHERE workspace_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 50', workspaceId, userId);
}

export function getThread(workspaceId: string, userId: string, threadId: string) {
  const t = one<any>('SELECT * FROM assistant_threads WHERE id = ? AND workspace_id = ? AND user_id = ?', threadId, workspaceId, userId);
  if (!t) throw notFound('Conversation');
  return {
    ...t,
    messages: all<any>("SELECT * FROM assistant_messages WHERE thread_id = ? AND role IN ('user','assistant') ORDER BY created_at", threadId).map((m) => ({ ...m, content: parseJson(m.content, {}) })),
    actions: all<any>('SELECT * FROM assistant_actions WHERE thread_id = ? ORDER BY created_at', threadId).map((a) => ({ ...a, args: parseJson(a.args, {}), preview: parseJson(a.preview, {}), result: parseJson(a.result, null) })),
  };
}

export async function sendMessage(workspaceId: string, userId: string, threadId: string | null, text: string) {
  if (!text.trim()) throw badRequest('Message is empty');
  let thread = threadId ? one<any>('SELECT * FROM assistant_threads WHERE id = ? AND workspace_id = ? AND user_id = ?', threadId, workspaceId, userId) : null;
  if (threadId && !thread) throw notFound('Conversation');
  if (!thread) {
    thread = insert('assistant_threads', { id: newId('ast'), workspace_id: workspaceId, user_id: userId, title: text.slice(0, 80), created_at: now(), updated_at: now() });
  }
  insert('assistant_messages', { id: newId('asm'), thread_id: thread.id, role: 'user', content: { text }, created_at: now() });
  const hist = one<any>("SELECT * FROM assistant_messages WHERE thread_id = ? AND role = 'history'", thread.id);
  const meta = one<any>("SELECT content FROM assistant_messages WHERE thread_id = ? AND role = 'meta'", thread.id);
  const provider = parseJson<any>(meta?.content, {}).provider ?? null;
  // Results of actions approved since the last turn are surfaced to the model with the new message.
  const decided = all<any>("SELECT * FROM assistant_actions WHERE thread_id = ? AND status IN ('executed','failed','rejected') AND (result IS NULL OR result NOT LIKE '%\"reported\":true%')", thread.id);
  const notes = decided.map((a) => `[Action ${a.tool} ${a.status}: ${a.result ? String(a.result).slice(0, 1500) : ''}]`).join('\n');
  for (const a of decided) run('UPDATE assistant_actions SET result = ? WHERE id = ?', JSON.stringify({ ...parseJson(a.result, {}), reported: true }), a.id);
  const created: any[] = [];
  const pending: any[] = [];
  const execute = async (name: string, args: any) => {
    const tool = byName.get(name);
    if (!tool) return { content: `Unknown tool ${name}`, isError: true };
    if (tool.mode === 'approval') {
      const preview = tool.preview ? await Promise.resolve(tool.preview(workspaceId, args)).catch((e: any) => ({ error: e.message })) : {};
      const a = insert('assistant_actions', { id: newId('asa'), thread_id: thread!.id, workspace_id: workspaceId, tool: name, args, preview, status: 'pending', created_at: now() });
      pending.push({ id: a.id, tool: name, preview });
      return { content: JSON.stringify({ status: 'pending_approval', action_id: a.id, preview }) };
    }
    const result = await tool.run(workspaceId, userId, args);
    if (tool.mode === 'write') {
      created.push({ tool: name, result });
      audit(workspaceId, { type: 'agent', id: 'assistant' }, `assistant.${name}`, null, { thread_id: thread!.id, by: userId });
    }
    return { content: JSON.stringify(result ?? null).slice(0, 30_000) };
  };
  const r = await runAgentLoop(workspaceId, {
    provider,
    system: SYSTEM,
    prompt: notes ? `${notes}\n\n${text}` : text,
    history: parseJson(hist?.content, []),
    tools: TOOLS.map((t) => ({ name: t.name, description: t.mode === 'approval' ? `${t.description} (queued for user approval)` : t.description, parameters: t.parameters })),
    execute,
    maxSteps: 16,
    effort: 'high',
  });
  const credits = aiDataCredits(r.keySource, r.usage, r.model);
  if (credits) spend(workspaceId, 'data', credits, { provider: r.provider, refType: 'assistant', refId: thread.id, description: 'Assistant' });
  // Keep a bounded native history; trim only at a plain user turn so tool calls and results stay paired.
  let history = r.history;
  if (history.length > 80) {
    let i = history.length - 60;
    const plainUser = (m: any) => m?.role === 'user' && (typeof m.content === 'string' || (Array.isArray(m.parts) && m.parts.every((p: any) => typeof p.text === 'string')));
    while (i < history.length && !plainUser(history[i])) i++;
    const head = history[0]?.role === 'system' ? [history[0]] : [];
    history = i < history.length ? [...head, ...history.slice(i)] : history;
  }
  if (hist) run('UPDATE assistant_messages SET content = ? WHERE id = ?', JSON.stringify(history), hist.id);
  else insert('assistant_messages', { id: newId('asm'), thread_id: thread.id, role: 'history', content: history, created_at: now() });
  if (!meta) insert('assistant_messages', { id: newId('asm'), thread_id: thread.id, role: 'meta', content: { provider: r.provider }, created_at: now() });
  const reply = insert('assistant_messages', { id: newId('asm'), thread_id: thread.id, role: 'assistant', content: { text: r.text, steps: r.steps.filter((s) => s.type !== 'text').map((s) => ({ type: s.type, name: s.name, error: s.error })), created, pending }, created_at: now() });
  update('assistant_threads', thread.id, { updated_at: now() });
  return { thread_id: thread.id, message: { ...reply, content: parseJson(reply.content as any, reply.content) }, pending_actions: pending, created };
}

export async function decideAction(workspaceId: string, userId: string, actionId: string, approve: boolean) {
  const a = one<any>('SELECT a.*, t.user_id FROM assistant_actions a JOIN assistant_threads t ON t.id = a.thread_id WHERE a.id = ? AND a.workspace_id = ?', actionId, workspaceId);
  if (!a) throw notFound('Action');
  if (a.status !== 'pending') throw conflict(`Action is already ${a.status}`);
  if (!approve) {
    update('assistant_actions', actionId, { status: 'rejected', decided_by: userId, decided_at: now() });
    audit(workspaceId, { type: 'user', id: userId }, 'assistant.action_rejected', { type: 'assistant_action', id: actionId }, { tool: a.tool });
    return { status: 'rejected' };
  }
  update('assistant_actions', actionId, { status: 'approved', decided_by: userId, decided_at: now() });
  const tool = byName.get(a.tool)!;
  try {
    const result = await tool.run(workspaceId, userId, parseJson(a.args, {}));
    update('assistant_actions', actionId, { status: 'executed', result: JSON.stringify(result ?? null) });
    audit(workspaceId, { type: 'user', id: userId }, 'assistant.action_executed', { type: 'assistant_action', id: actionId }, { tool: a.tool });
    return { status: 'executed', result };
  } catch (e: any) {
    update('assistant_actions', actionId, { status: 'failed', result: JSON.stringify({ error: e.message }) });
    return { status: 'failed', error: e.message };
  }
}

export const assistantTools = TOOLS.map((t) => ({ name: t.name, description: t.description, mode: t.mode }));
export { config };
