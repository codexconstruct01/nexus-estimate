// LLM providers behind one interface: single completions (text or schema-constrained JSON) and tool-calling
// agent loops. Anthropic uses the official SDK; OpenAI (Chat Completions) and Google (Gemini generateContent) use
// their REST APIs. Each loop keeps the provider's native message history so replayed turns stay valid.
import type AnthropicType from '@anthropic-ai/sdk';
import { config } from '../config.ts';
import { one, parseJson } from '../db/index.ts';
import { decryptJson } from '../lib/crypto.ts';
import type { ProviderDef, ProviderCtx } from './types.ts';
import { httpJson, found, ProviderError, ProviderUnavailable, apiBase } from './types.ts';

export type AIProviderId = 'anthropic' | 'openai' | 'google';

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, any>; // JSON Schema (object)
}

export interface AgentStep {
  type: 'text' | 'tool_call' | 'tool_result';
  name?: string;
  input?: any;
  output?: any;
  text?: string;
  error?: boolean;
  at: string;
}

export interface Usage {
  input: number;
  output: number;
}

export interface CompleteOpts {
  model?: string;
  system?: string;
  prompt: string;
  schema?: Record<string, any> | null; // JSON Schema for structured output
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export interface AgentOpts {
  model?: string;
  system: string;
  prompt: string;
  tools: ToolSpec[];
  execute: (name: string, input: any) => Promise<{ content: string; isError?: boolean }>;
  maxSteps?: number;
  effort?: CompleteOpts['effort'];
  onStep?: (s: AgentStep) => void;
  // Prior native history (assistant threads); the loop appends to it and returns the new history.
  history?: any[];
}

export interface AgentResult {
  text: string;
  steps: AgentStep[];
  usage: Usage;
  model: string;
  history: any[];
  stopReason: string;
}

export const MODELS: Record<AIProviderId, { id: string; label: string; default?: boolean }[]> = {
  anthropic: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', default: true },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { id: 'claude-fable-5-1', label: 'Claude Fable 5.1' },
  ],
  openai: [
    { id: 'gpt-5', label: 'GPT-5', default: true },
    { id: 'gpt-5-mini', label: 'GPT-5 mini' },
  ],
  google: [
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', default: true },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  ],
};

const DEFAULT_MODEL: Record<AIProviderId, () => string> = {
  anthropic: () => config.ai.anthropicModel,
  openai: () => config.ai.openaiModel,
  google: () => config.ai.googleModel,
};

const now = () => new Date().toISOString();

// ------------------------------------------------------------------------------------------- Anthropic

// The SDK is loaded on first use to keep process startup fast.
let sdk: typeof AnthropicType | null = null;
async function anthropicClient(ctx: Pick<ProviderCtx, 'secret'>) {
  sdk ??= (await import('@anthropic-ai/sdk')).default;
  return { client: new sdk({ apiKey: ctx.secret.api_key, baseURL: apiBase(ctx, config.ai.anthropicBaseUrl), maxRetries: 2 }), Anthropic: sdk };
}

// Server-side refusal fallback is enabled for the models that support the "default" routing form.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-fable-5-1', 'claude-opus-5', 'claude-sonnet-5-5']);

async function anthropicCreate(ctx: Pick<ProviderCtx, 'secret'>, params: Record<string, any>) {
  const { client, Anthropic } = await anthropicClient(ctx);
  try {
    if (FALLBACK_MODELS.has(params.model) && !process.env.LOAM_DISABLE_AI_FALLBACKS) {
      return (await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as any)) as any;
    }
    return (await client.messages.create(params as any)) as any;
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new ProviderError('Anthropic rate limited the request', { status: 429, retryable: true });
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new ProviderError(`Anthropic rejected the API key: ${e.message}`, { status: e.status });
    if (e instanceof Anthropic.BadRequestError) throw new ProviderError(`Anthropic rejected the request: ${e.message}`, { status: 400 });
    if (e instanceof Anthropic.APIError) throw new ProviderError(`Anthropic API error ${e.status}: ${e.message}`, { status: e.status, retryable: (e.status ?? 500) >= 500 });
    throw new ProviderError(`Anthropic request failed: ${(e as Error).message}`, { retryable: true });
  }
}

function anthropicText(msg: any): string {
  return (msg.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
}

async function anthropicComplete(ctx: ProviderCtx, o: CompleteOpts) {
  const model = o.model || DEFAULT_MODEL.anthropic();
  const params: Record<string, any> = {
    model,
    max_tokens: o.maxTokens ?? 16000,
    messages: [{ role: 'user', content: o.prompt }],
    output_config: { effort: o.effort ?? 'low', ...(o.schema ? { format: { type: 'json_schema', schema: strictSchema(o.schema) } } : {}) },
  };
  if (o.system) params.system = o.system;
  const msg = await anthropicCreate(ctx, params);
  if (msg.stop_reason === 'refusal') throw new ProviderError(`The model declined this request${msg.stop_details?.category ? ` (${msg.stop_details.category})` : ''}`);
  if (msg.stop_reason === 'max_tokens') throw new ProviderError('The model response was cut off (max tokens reached)');
  return { text: anthropicText(msg), usage: { input: msg.usage?.input_tokens ?? 0, output: msg.usage?.output_tokens ?? 0 }, model: msg.model ?? model };
}

async function anthropicAgent(ctx: ProviderCtx, o: AgentOpts): Promise<AgentResult> {
  const model = o.model || DEFAULT_MODEL.anthropic();
  const tools = o.tools.map((t) => ({ name: t.name, description: t.description, input_schema: strictSchema(t.parameters), strict: true }));
  const messages: any[] = [...(o.history ?? []), { role: 'user', content: o.prompt }];
  const steps: AgentStep[] = [];
  const usage = { input: 0, output: 0 };
  let stopReason = 'end_turn';
  let text = '';
  const push = (s: AgentStep) => {
    steps.push(s);
    o.onStep?.(s);
  };
  for (let i = 0; i < (o.maxSteps ?? 12); i++) {
    const msg = await anthropicCreate(ctx, { model, max_tokens: 16000, system: o.system, tools, messages, output_config: { effort: o.effort ?? 'medium' } });
    usage.input += msg.usage?.input_tokens ?? 0;
    usage.output += msg.usage?.output_tokens ?? 0;
    stopReason = msg.stop_reason;
    // Append the full content (including thinking blocks) unchanged so the next turn replays it validly.
    messages.push({ role: 'assistant', content: msg.content });
    const t = anthropicText(msg);
    if (t) {
      text = t;
      push({ type: 'text', text: t, at: now() });
    }
    if (msg.stop_reason === 'refusal') throw new ProviderError('The model declined this request');
    if (msg.stop_reason === 'pause_turn') continue;
    const calls = (msg.content ?? []).filter((b: any) => b.type === 'tool_use');
    if (!calls.length) break;
    if (msg.stop_reason === 'max_tokens') throw new ProviderError('A tool call was cut off (max tokens reached)');
    const results: any[] = [];
    for (const c of calls) {
      push({ type: 'tool_call', name: c.name, input: c.input, at: now() });
      const r = await safeExecute(o.execute, c.name, c.input);
      push({ type: 'tool_result', name: c.name, output: r.content.slice(0, 4000), error: r.isError, at: now() });
      results.push({ type: 'tool_result', tool_use_id: c.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
    }
    // All results for one assistant turn go back in a single user message.
    messages.push({ role: 'user', content: results });
    if (i === (o.maxSteps ?? 12) - 1) stopReason = 'max_steps';
  }
  return { text, steps, usage, model, history: messages, stopReason };
}

// ------------------------------------------------------------------------------------------- OpenAI

async function openaiCall(ctx: ProviderCtx, body: Record<string, any>) {
  return httpJson(`${apiBase(ctx, config.ai.openaiBaseUrl)}/chat/completions`, {
    headers: { authorization: `Bearer ${ctx.secret.api_key}`, ...(ctx.secret.organization ? { 'openai-organization': ctx.secret.organization } : {}) },
    body,
    timeoutMs: 180_000,
  });
}

async function openaiComplete(ctx: ProviderCtx, o: CompleteOpts) {
  const model = o.model || DEFAULT_MODEL.openai();
  const messages: any[] = [];
  if (o.system) messages.push({ role: 'system', content: o.system });
  messages.push({ role: 'user', content: o.prompt });
  const body: Record<string, any> = { model, messages, max_completion_tokens: o.maxTokens ?? 16000 };
  if (o.schema) body.response_format = { type: 'json_schema', json_schema: { name: 'output', strict: true, schema: strictSchema(o.schema) } };
  const j = await openaiCall(ctx, body);
  const choice = j.choices?.[0];
  if (choice?.message?.refusal) throw new ProviderError(`The model declined: ${choice.message.refusal}`);
  return { text: choice?.message?.content ?? '', usage: { input: j.usage?.prompt_tokens ?? 0, output: j.usage?.completion_tokens ?? 0 }, model: j.model ?? model };
}

async function openaiAgent(ctx: ProviderCtx, o: AgentOpts): Promise<AgentResult> {
  const model = o.model || DEFAULT_MODEL.openai();
  const tools = o.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: strictSchema(t.parameters), strict: true } }));
  const messages: any[] = o.history?.length ? [...o.history] : [{ role: 'system', content: o.system }];
  messages.push({ role: 'user', content: o.prompt });
  const steps: AgentStep[] = [];
  const usage = { input: 0, output: 0 };
  let text = '';
  let stopReason = 'end_turn';
  for (let i = 0; i < (o.maxSteps ?? 12); i++) {
    const j = await openaiCall(ctx, { model, messages, tools, max_completion_tokens: 16000 });
    usage.input += j.usage?.prompt_tokens ?? 0;
    usage.output += j.usage?.completion_tokens ?? 0;
    const m = j.choices?.[0]?.message ?? {};
    stopReason = j.choices?.[0]?.finish_reason ?? 'stop';
    messages.push(m);
    if (m.content) {
      text = m.content;
      steps.push({ type: 'text', text: m.content, at: now() });
      o.onStep?.(steps[steps.length - 1]);
    }
    if (!m.tool_calls?.length) break;
    for (const c of m.tool_calls) {
      const input = parseJson(c.function?.arguments, {});
      steps.push({ type: 'tool_call', name: c.function?.name, input, at: now() });
      o.onStep?.(steps[steps.length - 1]);
      const r = await safeExecute(o.execute, c.function?.name, input);
      steps.push({ type: 'tool_result', name: c.function?.name, output: r.content.slice(0, 4000), error: r.isError, at: now() });
      o.onStep?.(steps[steps.length - 1]);
      messages.push({ role: 'tool', tool_call_id: c.id, content: r.content });
    }
  }
  return { text, steps, usage, model, history: messages, stopReason };
}

// ------------------------------------------------------------------------------------------- Google

// Gemini accepts an OpenAPI-style schema subset; drop keywords it rejects.
function geminiSchema(s: any): any {
  if (!s || typeof s !== 'object') return s;
  if (Array.isArray(s)) return s.map(geminiSchema);
  const out: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (['additionalProperties', '$schema', 'strict', 'default', 'examples'].includes(k)) continue;
    out[k] = typeof v === 'object' ? geminiSchema(v) : v;
  }
  if (Array.isArray(out.type)) out.type = out.type.find((t: string) => t !== 'null') ?? 'string';
  return out;
}

async function geminiCall(ctx: ProviderCtx, model: string, body: Record<string, any>) {
  return httpJson(`${apiBase(ctx, config.ai.googleBaseUrl)}/models/${encodeURIComponent(model)}:generateContent`, {
    headers: { 'x-goog-api-key': ctx.secret.api_key },
    body,
    timeoutMs: 180_000,
  });
}

function geminiText(j: any): string {
  return (j.candidates?.[0]?.content?.parts ?? []).filter((p: any) => typeof p.text === 'string' && !p.thought).map((p: any) => p.text).join('');
}

async function googleComplete(ctx: ProviderCtx, o: CompleteOpts) {
  const model = o.model || DEFAULT_MODEL.google();
  const body: Record<string, any> = { contents: [{ role: 'user', parts: [{ text: o.prompt }] }], generationConfig: { maxOutputTokens: o.maxTokens ?? 16000 } };
  if (o.system) body.systemInstruction = { parts: [{ text: o.system }] };
  if (o.schema) Object.assign(body.generationConfig, { responseMimeType: 'application/json', responseSchema: geminiSchema(o.schema) });
  const j = await geminiCall(ctx, model, body);
  if (j.promptFeedback?.blockReason) throw new ProviderError(`The model declined: ${j.promptFeedback.blockReason}`);
  return { text: geminiText(j), usage: { input: j.usageMetadata?.promptTokenCount ?? 0, output: j.usageMetadata?.candidatesTokenCount ?? 0 }, model };
}

async function googleAgent(ctx: ProviderCtx, o: AgentOpts): Promise<AgentResult> {
  const model = o.model || DEFAULT_MODEL.google();
  const contents: any[] = [...(o.history ?? []), { role: 'user', parts: [{ text: o.prompt }] }];
  const tools = [{ functionDeclarations: o.tools.map((t) => ({ name: t.name, description: t.description, parameters: geminiSchema(t.parameters) })) }];
  const steps: AgentStep[] = [];
  const usage = { input: 0, output: 0 };
  let text = '';
  let stopReason = 'STOP';
  for (let i = 0; i < (o.maxSteps ?? 12); i++) {
    const j = await geminiCall(ctx, model, { systemInstruction: { parts: [{ text: o.system }] }, contents, tools, generationConfig: { maxOutputTokens: 16000 } });
    usage.input += j.usageMetadata?.promptTokenCount ?? 0;
    usage.output += j.usageMetadata?.candidatesTokenCount ?? 0;
    const cand = j.candidates?.[0];
    stopReason = cand?.finishReason ?? 'STOP';
    const parts = cand?.content?.parts ?? [];
    contents.push({ role: 'model', parts });
    const t = geminiText(j);
    if (t) {
      text = t;
      steps.push({ type: 'text', text: t, at: now() });
      o.onStep?.(steps[steps.length - 1]);
    }
    const calls = parts.filter((p: any) => p.functionCall);
    if (!calls.length) break;
    const responses: any[] = [];
    for (const p of calls) {
      const { name, args } = p.functionCall;
      steps.push({ type: 'tool_call', name, input: args, at: now() });
      o.onStep?.(steps[steps.length - 1]);
      const r = await safeExecute(o.execute, name, args ?? {});
      steps.push({ type: 'tool_result', name, output: r.content.slice(0, 4000), error: r.isError, at: now() });
      o.onStep?.(steps[steps.length - 1]);
      responses.push({ functionResponse: { name, response: { result: r.content } } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  return { text, steps, usage, model, history: contents, stopReason };
}

// ------------------------------------------------------------------------------------------- shared

async function safeExecute(fn: AgentOpts['execute'], name: string, input: any) {
  try {
    return await fn(name, input);
  } catch (e: any) {
    return { content: `Error: ${e?.message ?? e}`, isError: true };
  }
}

// Strict structured outputs require every object to list all properties as required and forbid extras.
export function strictSchema(s: any): any {
  if (!s || typeof s !== 'object') return s;
  if (Array.isArray(s)) return s.map(strictSchema);
  const out: any = { ...s };
  if (out.type === 'object' || out.properties) {
    out.type = 'object';
    out.properties = Object.fromEntries(Object.entries(out.properties ?? {}).map(([k, v]) => [k, strictSchema(v)]));
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  if (out.items) out.items = strictSchema(out.items);
  return out;
}

export function parseModelJson(text: string): any {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    const m = t.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (m) return JSON.parse(m[0]);
    throw new ProviderError('The model did not return valid JSON');
  }
}

const IMPL = {
  anthropic: { complete: anthropicComplete, agent: anthropicAgent },
  openai: { complete: openaiComplete, agent: openaiAgent },
  google: { complete: googleComplete, agent: googleAgent },
};

// Picks the AI provider for a workspace: an explicit choice, else the workspace default, else any connected one.
export function resolveAIProvider(workspaceId: string, preferred?: string | null): { provider: AIProviderId; ctx: ProviderCtx } {
  const order: AIProviderId[] = [];
  const ws = parseJson(one<any>('SELECT settings FROM workspaces WHERE id = ?', workspaceId)?.settings, {} as any);
  for (const p of [preferred, ws.ai_provider, config.ai.defaultProvider, 'anthropic', 'openai', 'google']) {
    if (p && (p === 'anthropic' || p === 'openai' || p === 'google') && !order.includes(p)) order.push(p);
  }
  for (const p of order) {
    const ctx = aiCtx(workspaceId, p);
    if (ctx) return { provider: p, ctx };
    if (preferred && p === preferred) break;
  }
  throw new ProviderUnavailable(preferred ?? 'ai', preferred ? `${preferred} is not connected. Add an API key under Integrations → AI models.` : 'No AI model provider is connected. Add an Anthropic, OpenAI or Google API key under Integrations → AI models.');
}

// Builds a context from the workspace credential or the operator env key (ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY).
export function aiCtx(workspaceId: string, provider: AIProviderId): ProviderCtx | null {
  const cred = one<any>("SELECT * FROM credentials WHERE workspace_id = ? AND provider = ? AND status <> 'invalid' ORDER BY updated_at DESC LIMIT 1", workspaceId, provider);
  if (cred) {
    return { workspaceId, secret: decryptJson(cred.secret_enc), keySource: 'workspace', credentialId: cred.id, meta: parseJson(cred.meta, {}), log: () => {} };
  }
  const envName = provider === 'google' ? (process.env.GOOGLE_API_KEY ? 'GOOGLE_API_KEY' : 'GEMINI_API_KEY') : `${provider.toUpperCase()}_API_KEY`;
  const key = process.env[envName];
  if (key) return { workspaceId, secret: { api_key: key }, keySource: 'platform', credentialId: null, meta: {}, log: () => {} };
  return null;
}

export async function complete(workspaceId: string, o: CompleteOpts & { provider?: string | null }) {
  const { provider, ctx } = resolveAIProvider(workspaceId, o.provider);
  const r = await IMPL[provider].complete(ctx, o);
  return { ...r, provider, keySource: ctx.keySource, json: o.schema ? parseModelJson(r.text) : undefined };
}

export async function runAgentLoop(workspaceId: string, o: AgentOpts & { provider?: string | null }) {
  const { provider, ctx } = resolveAIProvider(workspaceId, o.provider);
  const r = await IMPL[provider].agent(ctx, o);
  return { ...r, provider, keySource: ctx.keySource };
}

// AI credit pricing: data credits per 1K tokens when the operator key is used (BYOK costs 0 data credits).
export function aiDataCredits(keySource: string, usage: Usage, model: string) {
  if (keySource !== 'platform') return 0;
  const rate = /opus|fable|gpt-5$|pro/.test(model) ? 0.5 : /haiku|mini|flash/.test(model) ? 0.05 : 0.2;
  return Math.round(((usage.input + usage.output * 4) / 1000) * rate * 100) / 100;
}

function aiProvider(id: AIProviderId, name: string, docsUrl: string, extraFields: { key: string; label: string; secret?: boolean; optional?: boolean }[] = []): ProviderDef {
  return {
    id,
    name,
    categories: ['ai'],
    description: `${name} models for AI columns, research agents, account agents and the assistant.`,
    auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true }, ...extraFields], docsUrl },
    rateLimit: { perMinute: 120, concurrency: 8 },
    operations: [
      {
        id: 'generate',
        label: 'Generate text',
        description: 'Run a prompt; returns text (or JSON when a schema is provided).',
        kind: 'ai',
        inputs: [{ key: 'prompt', label: 'Prompt', required: true }],
        outputs: [{ key: 'text', label: 'Response' }],
        credits: 0,
        async run(input, ctx) {
          const r = await IMPL[id].complete(ctx, { prompt: String(input.prompt), model: input.model, system: input.system, schema: input.schema });
          return found({ text: r.text, model: r.model, usage: r.usage });
        },
      },
    ],
    async test(ctx) {
      const r = await IMPL[id].complete(ctx, { prompt: 'Reply with the single word: ok', maxTokens: 2000 });
      return { ok: /ok/i.test(r.text), detail: `Model ${r.model} responded` };
    },
  };
}

export const aiProviders: ProviderDef[] = [
  aiProvider('anthropic', 'Anthropic Claude', 'https://console.anthropic.com/settings/keys'),
  aiProvider('openai', 'OpenAI', 'https://platform.openai.com/api-keys', [{ key: 'organization', label: 'Organization ID', optional: true }]),
  aiProvider('google', 'Google Gemini', 'https://aistudio.google.com/apikey'),
];
