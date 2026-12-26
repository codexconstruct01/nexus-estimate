// Workspace-defined HTTP providers: the no-code half of the integration SDK. A definition names a base URL, an
// auth scheme and operations (method, path, query, body templates, JSON-path outputs). Requests go through the SSRF
// guard because the URL comes from the workspace.
import { z } from 'zod';
import { safeFetch } from '../lib/fetcher.ts';
import { renderTemplate, getPath } from '../lib/formula.ts';
import type { ProviderDef, OperationDef } from './types.ts';
import { found, notFound, compact, ProviderError, ProviderRateLimited } from './types.ts';

export const customProviderSchema = z.object({
  base_url: z.string().url(),
  description: z.string().max(500).optional(),
  auth: z.object({
    type: z.enum(['none', 'bearer', 'header', 'query', 'basic']),
    header_name: z.string().max(100).optional(),
    query_param: z.string().max(100).optional(),
  }),
  rate_limit_per_minute: z.number().int().min(1).max(6000).optional(),
  operations: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9_]+$/).max(60),
        label: z.string().min(1).max(100),
        description: z.string().max(500).optional(),
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        path: z.string().max(500),
        query: z.record(z.string(), z.string()).optional(),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.string().max(20_000).optional(),
        inputs: z.array(z.object({ key: z.string().regex(/^[a-zA-Z0-9_]+$/), label: z.string(), required: z.boolean().optional() })).max(30),
        outputs: z.array(z.object({ key: z.string().regex(/^[a-zA-Z0-9_]+$/), label: z.string(), path: z.string().max(200) })).max(50),
        found_when: z.string().max(200).optional(), // JSON path that must be non-empty for "found"
        provides: z.array(z.string()).optional(),
      }),
    )
    .min(1)
    .max(30),
});

export type CustomDefinition = z.infer<typeof customProviderSchema>;

export function buildCustomProvider(id: string, name: string, def: CustomDefinition): ProviderDef {
  const auth = def.auth ?? { type: 'none' };
  const ops: OperationDef[] = (def.operations ?? []).map((o) => ({
    id: o.id,
    label: o.label,
    description: o.description ?? `${o.method} ${o.path}`,
    kind: o.method === 'GET' ? 'enrich' : 'action',
    provides: (o.provides ?? []) as any,
    inputs: o.inputs.map((i) => ({ key: i.key, label: i.label, required: i.required })),
    outputs: o.outputs.map((x) => ({ key: x.key, label: x.label })),
    // Always called with the workspace's own credentials, so like any bring-your-own-key call it costs
    // one action and no data credits.
    credits: 0,
    async run(input, ctx) {
      const v = (k: string) => (k.startsWith('secret.') ? undefined : input[k]);
      const url = new URL(renderTemplate(o.path, (k) => encodeURIComponent(String(v(k) ?? ''))), def.base_url.endsWith('/') ? def.base_url : def.base_url + '/');
      for (const [k, t] of Object.entries(o.query ?? {})) url.searchParams.set(k, renderTemplate(t, v));
      const headers: Record<string, string> = { accept: 'application/json' };
      for (const [k, t] of Object.entries(o.headers ?? {})) headers[k] = renderTemplate(t, v);
      const key = ctx.secret.api_key ?? '';
      if (auth.type === 'bearer') headers.authorization = `Bearer ${key}`;
      if (auth.type === 'header') headers[(auth.header_name ?? 'x-api-key').toLowerCase()] = key;
      if (auth.type === 'query') url.searchParams.set(auth.query_param ?? 'api_key', key);
      if (auth.type === 'basic') headers.authorization = `Basic ${Buffer.from(`${ctx.secret.username ?? key}:${ctx.secret.password ?? ''}`).toString('base64')}`;
      let body: string | undefined;
      if (o.body && o.method !== 'GET') {
        body = renderTemplate(o.body, (k) => JSON.stringify(v(k) ?? null).replace(/^"|"$/g, ''));
        headers['content-type'] ??= 'application/json';
      }
      const res = await safeFetch(url.toString(), { method: o.method, headers, body, timeoutMs: 30_000 });
      if (res.status === 429) throw new ProviderRateLimited(`${name} rate limited the request`);
      if (res.status === 404) return notFound({ http_status: 404 });
      if (!res.ok) throw new ProviderError(`${name} returned HTTP ${res.status}: ${res.text.slice(0, 200)}`, { status: res.status });
      let json: any = null;
      try {
        json = JSON.parse(res.text);
      } catch {
        json = { body: res.text.slice(0, 20_000) };
      }
      const data: Record<string, any> = {};
      for (const out of o.outputs) data[out.key] = getPath(json, out.path);
      const ok = o.found_when ? !!getPath(json, o.found_when) : Object.values(compact(data)).length > 0;
      return ok ? found(compact(data), json) : notFound(compact(data), json);
    },
  }));
  return {
    id,
    name,
    categories: ['custom'],
    description: def.description ?? `Custom HTTP provider (${new URL(def.base_url).host})`,
    auth:
      auth.type === 'none'
        ? { type: 'none' }
        : auth.type === 'basic'
          ? { type: 'basic', fields: [{ key: 'username', label: 'Username' }, { key: 'password', label: 'Password', secret: true }] }
          : { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true }] },
    rateLimit: { perMinute: def.rate_limit_per_minute ?? 60, concurrency: 4 },
    operations: ops,
  };
}
