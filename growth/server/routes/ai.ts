// Research agents, reusable functions, AI prompt testing and the workspace assistant.
import { Router } from 'express5';
import { z } from 'zod';
import { h, parse, route, badRequest } from '../lib/http.ts';
import { workspace, actor, requireUser } from '../lib/auth.ts';
import { audit } from '../lib/audit.ts';
import { renderTemplate } from '../lib/formula.ts';
import * as AG from '../services/agents.ts';
import * as FN from '../services/functions.ts';
import * as AS from '../services/assistant.ts';
import { execAI } from '../services/executors.ts';
import { getTable, listColumns, getRow, rowResolver } from '../services/tables.ts';
import { ProviderUnavailable } from '../providers/types.ts';

export const aiRouter = Router({ mergeParams: true });
const P = '/api/w/{ws}';
const tag = (t: string) => ({ tag: t, prefix: P });
const id = (req: any) => String(req.params.id);

// ------------------------------------------------------------------------------------------- research agents

const fieldSchema = z.object({ key: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/), type: z.enum(['string', 'number', 'boolean', 'array', 'object']), description: z.string().max(500).optional(), enum: z.array(z.string()).max(30).optional() });
const agentConfig = z.object({
  provider: z.enum(['anthropic', 'openai', 'google']).nullable().optional(),
  model: z.string().max(80).nullable().optional(),
  instructions: z.string().max(20_000).optional(),
  prompt: z.string().max(20_000).optional(),
  output_fields: z.array(fieldSchema).max(30).optional(),
  tools: z.array(z.enum(['web_search', 'fetch_page', 'company_profile', 'knowledge'])).optional(),
  max_steps: z.number().int().min(1).max(25).optional(),
  max_pages: z.number().int().min(1).max(30).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  inputs: z.array(z.object({ key: z.string(), label: z.string(), required: z.boolean().optional() })).max(20).optional(),
});
const agentBody = z.object({ name: z.string().min(1).max(120), description: z.string().max(2000).optional(), kind: z.enum(['research', 'classifier', 'writer', 'scorer']).optional(), config: agentConfig });

route(aiRouter, 'get', '/agents', { ...tag('Agents'), summary: 'Research agents' }, workspace('viewer'), h((req) => AG.listAgents(req.ws!.id)));
route(aiRouter, 'get', '/agents/templates', { ...tag('Agents'), summary: 'Agent templates' }, workspace('viewer'), h(() => AG.AGENT_TEMPLATES));
route(aiRouter, 'post', '/agents', { ...tag('Agents'), summary: 'Create an agent', body: agentBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  res.status(201);
  return AG.createAgent(req.ws!.id, parse(agentBody, req.body), req.auth!.userId);
}));
route(aiRouter, 'get', '/agents/:id', { ...tag('Agents'), summary: 'Agent with draft/published config and run history' }, workspace('viewer'), h((req) => ({ ...AG.getAgent(req.ws!.id, id(req)), runs: AG.agentRuns(req.ws!.id, id(req), 30) })));
route(aiRouter, 'put', '/agents/:id', { ...tag('Agents'), summary: 'Update the draft', body: agentBody.partial(), minRole: 'editor' }, workspace('editor'), h((req) => AG.updateAgent(req.ws!.id, id(req), parse(agentBody.partial(), req.body))));
route(aiRouter, 'post', '/agents/:id/publish', { ...tag('Agents'), summary: 'Publish the draft (tables and workflows use the published version)', minRole: 'editor' }, workspace('editor'), h((req) => {
  const a = AG.publishAgent(req.ws!.id, id(req));
  audit(req.ws!.id, actor(req), 'agent.published', { type: 'agent', id: a.id }, { version: a.version }, req.ip);
  return a;
}));
route(aiRouter, 'delete', '/agents/:id', { ...tag('Agents'), summary: 'Delete an agent', minRole: 'editor' }, workspace('editor'), h((req) => {
  AG.deleteAgent(req.ws!.id, id(req));
  return { ok: true };
}));
route(aiRouter, 'post', '/agents/:id/test', { ...tag('Agents'), summary: 'Test the draft on up to 10 inputs (no actions charged)', body: z.object({ inputs: z.array(z.record(z.string(), z.any())).min(1).max(10) }), minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const a = AG.getAgent(req.ws!.id, id(req));
  const b = parse(z.object({ inputs: z.array(z.record(z.string(), z.any())).min(1).max(10) }), req.body);
  const out: any[] = [];
  for (const inputs of b.inputs) {
    try {
      out.push({ inputs, ok: true, ...(await AG.runResearch(req.ws!.id, { config: a.config, inputs, agentId: a.id, context: 'test', chargeActions: false })) });
    } catch (e: any) {
      // No model connected applies to every input: answer 424 like other provider calls.
      if (e instanceof ProviderUnavailable) throw e;
      out.push({ inputs, ok: false, error: e.message });
    }
  }
  return out;
}));
route(aiRouter, 'post', '/agents/run-inline', { ...tag('Agents'), summary: 'Run an ad-hoc research task (no saved agent)', body: z.object({ config: agentConfig, inputs: z.record(z.string(), z.any()).default({}) }), minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const b = parse(z.object({ config: agentConfig, inputs: z.record(z.string(), z.any()).default({}) }), req.body);
  return AG.runResearch(req.ws!.id, { config: b.config, inputs: b.inputs, context: 'test' });
}));
route(aiRouter, 'get', '/agent-runs/:id', { ...tag('Agents'), summary: 'One agent run with steps, sources and evidence' }, workspace('viewer'), h((req) => {
  const r = AG.agentRuns(req.ws!.id, String(req.query.agent_id ?? ''), 1000).find((x) => x.id === id(req));
  if (r) return r;
  throw badRequest('Run not found for this agent');
}));

// AI prompt test against a table row (renders the prompt and runs it once).
route(aiRouter, 'post', '/ai/test-prompt', { ...tag('Agents'), summary: 'Render and run an AI column prompt against one row', body: z.object({ table_id: z.string(), row_id: z.string().optional(), config: z.record(z.string(), z.any()) }), minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const b = parse(z.object({ table_id: z.string(), row_id: z.string().optional(), config: z.record(z.string(), z.any()) }), req.body);
  const t = getTable(req.ws!.id, b.table_id);
  const cols = listColumns(t.id);
  const row = b.row_id ? getRow(t.id, b.row_id) : { id: 'sample', data: {}, cells: {} };
  const { normalizeRefs } = await import('../services/tables.ts');
  const cfg = { ...b.config, prompt: normalizeRefs(String(b.config.prompt ?? ''), cols) };
  const resolve = rowResolver(row as any, cols);
  const rendered = renderTemplate(cfg.prompt, resolve);
  const r = await execAI(req.ws!.id, cfg, resolve, 'test', { chargeActions: false });
  return { rendered_prompt: rendered, value: r.value, status: r.status, model: r.detail?.model, data_credits: r.dataCredits };
}));

// ------------------------------------------------------------------------------------------- functions

const fnDef = z.object({
  inputs: z.array(z.object({ key: z.string(), label: z.string().optional(), type: z.string().optional(), required: z.boolean().optional(), description: z.string().optional() })).max(30),
  steps: z.array(z.object({ id: z.string(), type: z.enum(['formula', 'enrichment', 'waterfall', 'ai', 'agent', 'http', 'function']), label: z.string().optional(), config: z.record(z.string(), z.any()), run_if: z.string().nullable().optional(), continue_on_error: z.boolean().optional() })).max(50),
  outputs: z.array(z.object({ key: z.string(), label: z.string().optional(), value: z.string(), type: z.string().optional() })).min(1).max(50),
});
const fnBody = z.object({ name: z.string().min(1).max(120), description: z.string().max(2000).optional(), draft: fnDef });

route(aiRouter, 'get', '/functions', { ...tag('Functions'), summary: 'Reusable functions' }, workspace('viewer'), h((req) => FN.listFunctions(req.ws!.id)));
route(aiRouter, 'post', '/functions', { ...tag('Functions'), summary: 'Create a function', body: fnBody, minRole: 'editor' }, workspace('editor'), h((req, res) => {
  res.status(201);
  return FN.createFunction(req.ws!.id, parse(fnBody, req.body) as any, req.auth!.userId);
}));
route(aiRouter, 'get', '/functions/:id', { ...tag('Functions'), summary: 'Function with versions and dependents' }, workspace('viewer'), h((req) => ({ ...FN.getFunction(req.ws!.id, id(req)), dependents: FN.dependents(req.ws!.id, id(req)) })));
route(aiRouter, 'put', '/functions/:id', { ...tag('Functions'), summary: 'Update the draft', body: fnBody.partial(), minRole: 'editor' }, workspace('editor'), h((req) => FN.updateFunction(req.ws!.id, id(req), parse(fnBody.partial(), req.body) as any)));
route(aiRouter, 'delete', '/functions/:id', { ...tag('Functions'), summary: 'Delete a function (blocked while in use)', minRole: 'editor' }, workspace('editor'), h((req) => {
  FN.deleteFunction(req.ws!.id, id(req));
  return { ok: true };
}));
route(aiRouter, 'get', '/functions/:id/versions/:version', { ...tag('Functions'), summary: 'A published version with its full definition' }, workspace('viewer'), h((req) => FN.getFunctionVersion(req.ws!.id, id(req), Number(req.params.version))));
route(aiRouter, 'post', '/functions/:id/publish', { ...tag('Functions'), summary: 'Publish the draft as a new immutable version', body: z.object({ notes: z.string().max(2000).default('') }), minRole: 'editor' }, workspace('editor'), h((req) => {
  const r = FN.publishFunction(req.ws!.id, id(req), String(req.body?.notes ?? ''), req.auth!.userId);
  audit(req.ws!.id, actor(req), 'function.published', { type: 'function', id: id(req) }, { version: r.version }, req.ip);
  return r;
}));
route(aiRouter, 'post', '/functions/:id/test', { ...tag('Functions'), summary: 'Run the draft (or a version) with sample inputs', body: z.object({ inputs: z.record(z.string(), z.any()), version: z.union([z.number().int(), z.literal('draft'), z.literal('latest')]).default('draft') }), minRole: 'editor' }, workspace('editor'), h(async (req) => {
  const b = parse(z.object({ inputs: z.record(z.string(), z.any()), version: z.union([z.number().int(), z.literal('draft'), z.literal('latest')]).default('draft') }), req.body);
  try {
    return { ok: true, ...(await FN.runFunction(req.ws!.id, id(req), b.inputs, { version: b.version })) };
  } catch (e: any) {
    return { ok: false, error: e.message, steps: e.steps ?? [] };
  }
}));
route(aiRouter, 'post', '/functions/:id/run', { ...tag('Functions'), summary: 'Run the published function (API use)', body: z.object({ inputs: z.record(z.string(), z.any()) }), minRole: 'editor' }, workspace('editor'), h((req) => FN.runFunction(req.ws!.id, id(req), parse(z.object({ inputs: z.record(z.string(), z.any()) }), req.body).inputs)));

// ------------------------------------------------------------------------------------------- assistant

route(aiRouter, 'get', '/assistant/tools', { ...tag('Assistant'), summary: 'What the assistant can do and which actions need approval' }, workspace('viewer'), h(() => AS.assistantTools));
route(aiRouter, 'get', '/assistant/threads', { ...tag('Assistant'), summary: 'Your assistant conversations' }, workspace('viewer'), requireUser, h((req) => AS.listThreads(req.ws!.id, req.auth!.userId!)));
route(aiRouter, 'get', '/assistant/threads/:id', { ...tag('Assistant'), summary: 'Conversation with pending actions' }, workspace('viewer'), requireUser, h((req) => AS.getThread(req.ws!.id, req.auth!.userId!, id(req))));
route(aiRouter, 'post', '/assistant/messages', { ...tag('Assistant'), summary: 'Send a message to the assistant', body: z.object({ thread_id: z.string().nullable().optional(), text: z.string().min(1).max(20_000) }), minRole: 'editor' }, workspace('editor'), requireUser, h((req) => {
  const b = parse(z.object({ thread_id: z.string().nullable().optional(), text: z.string().min(1).max(20_000) }), req.body);
  return AS.sendMessage(req.ws!.id, req.auth!.userId!, b.thread_id ?? null, b.text);
}));
route(aiRouter, 'post', '/assistant/actions/:id', { ...tag('Assistant'), summary: 'Approve or reject a queued assistant action', body: z.object({ approve: z.boolean() }), minRole: 'editor' }, workspace('editor'), requireUser, h((req) => AS.decideAction(req.ws!.id, req.auth!.userId!, id(req), !!req.body?.approve)));
