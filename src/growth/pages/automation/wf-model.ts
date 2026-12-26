// Workflow graph helpers: categories and icons, handles per node type, default configs, setup checks,
// conversion between the stored graph and React Flow nodes/edges, and {{reference}} suggestions.
import type { Node, Edge } from '@xyflow/react';

export interface WfData {
  wfType: string;
  label?: string;
  config: Record<string, any>;
  retry?: { max_attempts?: number; backoff_seconds?: number };
  continue_on_error?: boolean;
  [k: string]: unknown;
}
export type WfNode = Node<WfData, 'loam'>;
export interface NodeMeta {
  label: string;
  category: 'trigger' | 'data' | 'ai' | 'logic' | 'action' | 'flow';
  handles?: string[];
}

export const CATEGORIES: { id: NodeMeta['category']; label: string }[] = [
  { id: 'trigger', label: 'Triggers' },
  { id: 'data', label: 'Data' },
  { id: 'ai', label: 'AI' },
  { id: 'logic', label: 'Logic' },
  { id: 'flow', label: 'Flow' },
  { id: 'action', label: 'Actions' },
];

export const TYPE_ICON: Record<string, string> = {
  'trigger.manual': 'play', 'trigger.schedule': 'clock', 'trigger.webhook': 'link', 'trigger.row_added': 'table', 'trigger.audience_joined': 'users', 'trigger.signal': 'signal', 'trigger.crm_event': 'refresh', 'trigger.email_reply': 'inbox', 'trigger.workflow': 'flow',
  enrich: 'sparkle', waterfall: 'waterfall', http: 'globe', 'table.lookup': 'search', ai: 'sparkle', agent: 'bot', function: 'fn', transform: 'edit', score: 'chart', condition: 'filter', branch: 'layers', delay: 'clock', run_workflow: 'flow', for_each: 'refresh', stop: 'stop',
  'table.add_row': 'table', 'table.update_row': 'edit', 'record.upsert': 'building', 'audience.add': 'users', 'crm.upsert': 'upload', 'crm.lookup': 'search', 'message.send': 'send', notify: 'bell', 'email.send': 'mail', 'campaign.enroll': 'mail',
};

export const isTrigger = (t: string) => t.startsWith('trigger.');

export interface HandleSpec {
  id: string | null;
  label: string;
  cls: string;
}

// Source handles: condition true/false, branch case_N/default, an optional error path on every executable step.
export function sourceHandles(type: string, config: any): HandleSpec[] {
  if (isTrigger(type)) return [{ id: null, label: '', cls: '' }];
  if (type === 'stop') return [];
  const err = { id: 'error', label: 'error', cls: 'h-error' };
  if (type === 'condition') return [{ id: 'true', label: 'true', cls: 'h-true' }, { id: 'false', label: 'false', cls: 'h-false' }, err];
  if (type === 'branch') {
    const cases = (config?.cases ?? []).map((c: any, i: number) => ({ id: `case_${i}`, label: c.label || `case ${i + 1}`, cls: 'h-case' }));
    return [...cases, { id: 'default', label: 'default', cls: '' }, err];
  }
  return [{ id: null, label: '', cls: '' }, err];
}

const tz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export function defaultConfig(type: string): Record<string, any> {
  switch (type) {
    case 'trigger.schedule': return { cron: '0 9 * * 1-5', timezone: tz(), payload: {} };
    case 'trigger.signal': return { signal_types: [] };
    case 'trigger.crm_event': return { event: 'any' };
    case 'enrich': return { inputs: {} };
    case 'waterfall': return { target: 'work_email', steps: [] };
    case 'http': return { method: 'GET', url: '' };
    case 'table.lookup': return { operator: 'equals', return: 'first' };
    case 'ai': return { prompt: '', output: 'text' };
    case 'agent': return { prompt: '', output_fields: [{ key: 'answer', type: 'string' }] };
    case 'function': return { version: 'latest', inputs: {} };
    case 'transform': return { assignments: [{ key: '', mode: 'template', value: '' }] };
    case 'score': return { output_key: 'score', base: 0, rules: [], tiers: [] };
    case 'condition': return { expression: '' };
    case 'branch': return { cases: [{ label: 'Case 1', expression: '' }] };
    case 'delay': return { hours: 1 };
    case 'stop': return { status: 'succeeded' };
    case 'run_workflow': return { inputs: {} };
    case 'for_each': return { items_path: 'trigger.items', max_items: 500 };
    case 'table.add_row': return { values: {} };
    case 'table.update_row': return { row_id: '', values: {} };
    case 'record.upsert': return { entity: 'companies', values: {} };
    case 'audience.add': return { record_id: '' };
    case 'crm.upsert': return { object: 'contacts', match_field: 'email', match_value: '{{trigger.email}}', properties: {} };
    case 'crm.lookup': return { object: 'contacts', match_field: 'email', match_value: '{{trigger.email}}' };
    case 'message.send': return { channel: '', text: '' };
    case 'notify': return { title: '', body: '' };
    case 'email.send': return { to: '{{trigger.email}}', subject: '', body: '' };
    case 'campaign.enroll': return { email: '{{trigger.email}}', merge: {} };
  }
  return {};
}

// Missing required settings (shown on the node and in the panel); null when the step looks complete.
export function needsSetup(type: string, c: any): string | null {
  c = c ?? {};
  const need = (cond: any, msg: string) => (cond ? msg : null);
  switch (type) {
    case 'trigger.schedule': return need(!c.cron, 'Set a schedule');
    case 'trigger.row_added': return need(!c.table_id, 'Choose the table to watch');
    case 'trigger.audience_joined': return need(!c.audience_id, 'Choose the audience to watch');
    case 'enrich': return need(!c.provider || !c.operation, 'Choose a provider and operation');
    case 'waterfall': return need(!c.target || !(c.steps ?? []).length, 'Add providers to the waterfall');
    case 'http': return need(!c.url, 'Enter a URL');
    case 'table.lookup': return need(!c.table_id || !c.match_column_id, 'Choose a table and match column');
    case 'ai': return need(!c.prompt, 'Write a prompt');
    case 'agent': return c.agent_id !== undefined && c.agent_id !== null ? need(!c.agent_id, 'Choose an agent') : need(!c.prompt, 'Describe the research task');
    case 'function': return need(!c.function_id, 'Choose a function');
    case 'condition': return need(!c.expression && !c.filter?.rules?.length, 'Add a condition');
    case 'branch': return need(!(c.cases ?? []).length, 'Add at least one case');
    case 'run_workflow':
    case 'for_each': return need(!c.workflow_id, 'Choose a workflow');
    case 'table.add_row': return need(!c.table_id, 'Choose a table');
    case 'table.update_row': return need(!c.table_id || !c.row_id, 'Choose a table and row id');
    case 'audience.add': return need(!c.audience_id, 'Choose an audience');
    case 'crm.upsert':
    case 'crm.lookup': return need(!c.credential_id, 'Choose a CRM connection');
    case 'message.send': return need(!c.credential_id || !c.text, 'Choose a connection and message');
    case 'email.send': return need(!c.sender_id || !c.to, 'Choose a sender and recipient');
    case 'campaign.enroll': return need(!c.campaign_id, 'Choose a campaign');
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ conversion

export function toFlowNodes(graph: any): WfNode[] {
  return (graph?.nodes ?? []).map((n: any, i: number) => ({
    id: n.id,
    type: 'loam' as const,
    position: n.position ?? { x: 0, y: i * 140 },
    data: { wfType: n.type, label: n.data?.label, config: n.data?.config ?? {}, retry: n.data?.retry, continue_on_error: n.data?.continue_on_error },
  }));
}

export function edgeStyle(handle: string | null | undefined): Partial<Edge> {
  const h = handle ?? null;
  const color = h === 'error' ? 'var(--err)' : h === 'true' ? 'var(--ok)' : h === 'false' ? 'var(--warn)' : h && h.startsWith('case_') ? 'var(--violet)' : 'var(--border-strong)';
  return {
    label: h && h !== 'out' ? (h.startsWith('case_') ? `case ${Number(h.slice(5)) + 1}` : h) : undefined,
    style: { stroke: color, strokeWidth: 1.8, strokeDasharray: h === 'error' ? '5 4' : undefined },
    animated: false,
  };
}

export function toFlowEdges(graph: any): Edge[] {
  return (graph?.edges ?? []).map((e: any) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null, ...edgeStyle(e.sourceHandle) }));
}

const clean = (o: any) => JSON.parse(JSON.stringify(o ?? {}));

export function toGraph(nodes: WfNode[], edges: Edge[]) {
  return {
    nodes: nodes.map((n) => {
      const data: any = { label: n.data.label || undefined, config: clean(n.data.config) };
      if (n.data.retry && (n.data.retry.max_attempts || n.data.retry.backoff_seconds)) data.retry = clean(n.data.retry);
      if (n.data.continue_on_error) data.continue_on_error = true;
      return { id: n.id, type: n.data.wfType, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, data };
    }),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}) })),
  };
}

// Stable string for comparing graphs (ignores positions when asked).
export function graphKey(g: any, positions = true) {
  if (!g) return '';
  const nodes = [...(g.nodes ?? [])].map((n: any) => ({ id: n.id, type: n.type, data: { label: n.data?.label || undefined, config: n.data?.config ?? {}, retry: n.data?.retry, continue_on_error: n.data?.continue_on_error || undefined }, ...(positions ? { position: n.position } : {}) })).sort((a, b) => a.id.localeCompare(b.id));
  const edges = [...(g.edges ?? [])].map((e: any) => ({ s: e.source, t: e.target, h: e.sourceHandle ?? null })).sort((a, b) => `${a.s}${a.t}${a.h}`.localeCompare(`${b.s}${b.t}${b.h}`));
  return JSON.stringify({ nodes, edges });
}

export function uniqueNodeId(type: string, taken: Set<string>) {
  if (isTrigger(type) && !taken.has('trigger')) return 'trigger';
  const base = type.replace(/^trigger\./, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

// Rewrites {{steps.old…}} references after a step id rename.
export function renameRefs(config: any, from: string, to: string) {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return JSON.parse(JSON.stringify(config ?? {}).replace(new RegExp(`steps\\.${esc}(?![A-Za-z0-9_-])`, 'g'), `steps.${to}`));
}

// ------------------------------------------------------------------------------------------------ suggestions

export interface SuggestCtx {
  providers: any[];
  agents: any[];
  functions: any[];
  triggerColumns: string[];
}

function sampleKeys(obj: any, prefix: string): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    out.push(`${prefix}${k}`);
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const k2 of Object.keys(v).slice(0, 20)) out.push(`${prefix}${k}.${k2}`);
  }
  return out;
}

export function triggerKeys(type: string, config: any, ctx: SuggestCtx): string[] {
  const sample = sampleKeys(type === 'trigger.schedule' ? config?.payload : config?.sample, '');
  const known: Record<string, string[]> = {
    'trigger.schedule': ['scheduled_at'],
    'trigger.webhook': ['_headers.user-agent'],
    'trigger.row_added': [...ctx.triggerColumns, '_table_id'],
    'trigger.audience_joined': ['record_id', 'entity', 'audience_id', 'name', 'domain', 'email', 'title', 'full_name', 'linkedin_url', 'data'],
    'trigger.signal': ['id', 'type', 'title', 'source_url', 'entity_type', 'entity_id', 'entity_name', 'entity_domain', 'monitor_id', 'detected_at', 'data'],
    'trigger.crm_event': ['provider', 'object', 'event', 'crm_id', 'record_id'],
    'trigger.email_reply': ['from', 'subject', 'text', 'campaign_id', 'enrollment_id', 'message_id'],
    'trigger.workflow': ['item', 'index', 'parent'],
  };
  return [...new Set([...(known[type] ?? []), ...sample])].map((k) => `trigger.${k}`);
}

export function outputKeys(type: string, c: any, ctx: SuggestCtx): string[] {
  c = c ?? {};
  switch (type) {
    case 'enrich': {
      const op = ctx.providers.find((p) => p.id === c.provider)?.operations?.find((o: any) => o.id === c.operation);
      return ['status', ...(op?.outputs ?? []).map((o: any) => o.key)];
    }
    case 'waterfall': return ['status', 'value', 'provider', 'attempts'];
    case 'http': return ['status', 'http_status', 'data', ...(c.extract ?? []).filter((x: any) => x.key).map((x: any) => `data.${x.key}`)];
    case 'table.lookup': return ['found', 'result', 'result._row_id'];
    case 'ai': return c.output === 'json' ? (c.fields ?? []).map((f: any) => f.key).filter(Boolean) : ['text'];
    case 'agent': {
      const a = c.agent_id ? ctx.agents.find((x) => x.id === c.agent_id) : null;
      const fields = (a ? (a.published_config ?? a.config)?.output_fields : c.output_fields) ?? [{ key: 'answer' }];
      return [...fields.map((f: any) => f.key).filter(Boolean), '_confidence', '_sources', 'status'];
    }
    case 'function': return (ctx.functions.find((f) => f.id === c.function_id)?.draft?.outputs ?? []).map((o: any) => o.key);
    case 'transform': return (c.assignments ?? []).map((a: any) => a.key).filter(Boolean);
    case 'score': return [c.output_key || 'score', 'tier', 'matched'];
    case 'condition': return ['result'];
    case 'branch': return ['case'];
    case 'delay': return ['delayed_ms', 'resume_at'];
    case 'run_workflow': return ['child_run_id', 'status', 'outputs', 'steps'];
    case 'for_each': return ['started', 'child_run_ids'];
    case 'table.add_row': return ['row_id', 'inserted', 'duplicate'];
    case 'table.update_row': return ['row_id', 'updated'];
    case 'record.upsert': return ['record_id', 'created'];
    case 'audience.add': return ['audience_id', 'record_id'];
    case 'crm.upsert': return ['id', 'created', 'provider', 'object'];
    case 'crm.lookup': return ['found', 'record', 'record.id', 'record.properties'];
    case 'message.send': return ['provider'];
    case 'notify': return ['notification_id'];
    case 'email.send': return ['message_id', 'id', 'to'];
    case 'campaign.enroll': return ['enrolled', 'skipped'];
  }
  return [];
}

export function ancestors(id: string, edges: { source: string; target: string }[]) {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const e of edges) if (e.target === cur && !seen.has(e.source)) {
      seen.add(e.source);
      stack.push(e.source);
    }
  }
  return seen;
}

// References available to a node: the trigger payload, upstream step outputs, and vars set by transform/score.
export function suggestionsFor(nodeId: string | null, nodes: WfNode[], edges: Edge[], ctx: SuggestCtx): string[] {
  const up = nodeId ? ancestors(nodeId, edges) : new Set(nodes.map((n) => n.id));
  const out: string[] = [];
  const trig = nodes.find((n) => isTrigger(n.data.wfType));
  if (trig) out.push(...triggerKeys(trig.data.wfType, trig.data.config, ctx));
  // Upstream steps first, then the rest (outputs exist only if they ran earlier on the path).
  const ordered = [...nodes.filter((n) => up.has(n.id)), ...nodes.filter((n) => !up.has(n.id))];
  for (const n of ordered) {
    if (n.id === nodeId || isTrigger(n.data.wfType)) continue;
    out.push(`steps.${n.id}`);
    for (const k of outputKeys(n.data.wfType, n.data.config, ctx)) out.push(`steps.${n.id}.${k}`);
    if (n.data.wfType === 'transform') for (const a of n.data.config.assignments ?? []) if (a.key) out.push(`vars.${a.key}`);
    if (n.data.wfType === 'score') out.push(`vars.${n.data.config.output_key || 'score'}`);
  }
  return [...new Set(out)];
}
