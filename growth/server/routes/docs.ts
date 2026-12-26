// OpenAPI 3.1 document generated from the route registry (paths, summaries, tags, minimum roles, zod schemas).
import { Router } from 'express5';
import { z } from 'zod';
import { routeDocs } from '../lib/http.ts';
import { config } from '../config.ts';

export const docsRouter = Router();

let cached: any = null;

function toSchema(s: z.ZodType | undefined) {
  if (!s) return undefined;
  try {
    return z.toJSONSchema(s, { unrepresentable: 'any' } as any);
  } catch {
    return { type: 'object' };
  }
}

export function openApi() {
  if (cached) return cached;
  const paths: Record<string, any> = {};
  for (const r of routeDocs) {
    const p = r.path.replace(/:([A-Za-z_]+)/g, '{$1}').replace(/\{ws\}/, '{ws}');
    const params = [...p.matchAll(/\{([A-Za-z_]+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' }, description: m[1] === 'ws' ? 'Workspace id or slug' : undefined }));
    const op: any = {
      summary: r.summary,
      tags: [r.tag],
      parameters: params,
      responses: { '200': { description: 'Success' }, '401': { description: 'Unauthenticated' }, '403': { description: 'Insufficient role' }, '422': { description: 'Validation failed' } },
    };
    if (r.minRole) op['x-min-role'] = r.minRole;
    const body = toSchema(r.body);
    if (body) op.requestBody = { required: true, content: { 'application/json': { schema: body } } };
    (paths[p] ??= {})[r.method.toLowerCase()] = op;
  }
  cached = {
    openapi: '3.1.0',
    info: {
      title: 'Growth API',
      version: '1.0.0',
      description:
        'REST API for Growth. Authenticate with a workspace API key: `Authorization: Bearer lk_...` (create one under Settings → API keys). Keys carry a role (admin, editor, viewer) and are bound to one workspace. Rate limit: ' +
        `${config.rateLimitPerMinute} requests/minute per key. Errors return {error: {code, message, details}}. Long-running work (column runs, workflows, syncs) is asynchronous: start it, then poll the run resource or subscribe to webhooks.`,
    },
    servers: [{ url: config.publicUrl }],
    components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'Workspace API key (lk_...)' } } },
    security: [{ apiKey: [] }],
    paths,
  };
  return cached;
}

docsRouter.get('/openapi.json', (_req, res) => res.json(openApi()));
