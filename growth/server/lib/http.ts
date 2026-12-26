// HTTP helpers: typed errors, async handlers, zod validation, and the route registry used for API docs.
import type { Request, Response, NextFunction, RequestHandler, Router } from 'express5';
import { z } from 'zod';
import { ProviderError, ProviderUnavailable } from '../providers/types.ts';

export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, 'bad_request', msg, details);
export const unauthorized = (msg = 'Authentication required') => new HttpError(401, 'unauthorized', msg);
export const forbidden = (msg = 'You do not have permission to do that') => new HttpError(403, 'forbidden', msg);
export const notFound = (what = 'Resource') => new HttpError(404, 'not_found', `${what} not found`);
export const conflict = (msg: string, details?: unknown) => new HttpError(409, 'conflict', msg, details);
export const paymentRequired = (msg: string, details?: unknown) => new HttpError(402, 'insufficient_credits', msg, details);
export const planLimit = (msg: string, details?: unknown) => new HttpError(402, 'plan_limit', msg, details);
export const unavailable = (msg: string, details?: unknown) => new HttpError(424, 'dependency_unavailable', msg, details);

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issues = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new HttpError(422, 'validation_failed', issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; '), issues);
  }
  return r.data;
}

export type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;

// Wraps an async handler; a returned value (not undefined) is sent as JSON.
export function h(fn: Handler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .then((out) => {
        if (out !== undefined && !res.headersSent) res.json(out);
      })
      .catch(next);
  };
}

export interface RouteDoc {
  method: string;
  path: string;
  summary: string;
  tag: string;
  body?: z.ZodType;
  query?: z.ZodType;
  minRole?: string;
}

export const routeDocs: RouteDoc[] = [];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

// Registers a route on an Express router and records it for the OpenAPI document.
export function route(
  router: Router,
  method: Method,
  path: string,
  doc: { summary: string; tag: string; body?: z.ZodType; query?: z.ZodType; minRole?: string; prefix?: string },
  ...handlers: RequestHandler[]
) {
  routeDocs.push({ method: method.toUpperCase(), path: (doc.prefix ?? '') + path, summary: doc.summary, tag: doc.tag, body: doc.body, query: doc.query, minRole: doc.minRole });
  (router as any)[method](path, ...handlers);
}

export function errorMiddleware(err: any, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err instanceof ProviderUnavailable) {
    res.status(424).json({ error: { code: 'provider_unavailable', message: err.message, details: { provider: err.providerId } } });
    return;
  }
  if (err instanceof ProviderError) {
    const status = err.status === 429 ? 429 : err.status === 402 ? 402 : 502;
    res.status(status).json({ error: { code: status === 429 ? 'provider_rate_limited' : 'provider_error', message: err.message, details: { provider_status: err.status ?? null } } });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body too large' } });
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: { code: 'bad_json', message: 'Malformed JSON body' } });
    return;
  }
  console.error(`[error] ${req.method} ${req.originalUrl}`, err);
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. The error has been logged.' } });
}

export function paging(q: any, defLimit = 50, maxLimit = 500) {
  const limit = Math.min(Math.max(Number(q.limit) || defLimit, 1), maxLimit);
  const offset = Math.max(Number(q.offset) || 0, 0);
  return { limit, offset };
}
