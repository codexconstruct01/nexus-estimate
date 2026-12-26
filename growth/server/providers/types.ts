// Provider SDK. Every data source, enrichment vendor, AI model host, CRM, messaging tool, warehouse and ad network is
// a ProviderDef. Enrichment-style capabilities are `operations`; record-sync capabilities are optional adapters.

export type FieldType = 'text' | 'number' | 'url' | 'email' | 'phone' | 'json' | 'boolean' | 'date' | 'array';

export interface FieldDef {
  key: string;
  label: string;
  type?: FieldType;
  required?: boolean;
  description?: string;
}

export interface AuthField {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
  help?: string;
}

export interface AuthDef {
  type: 'none' | 'api_key' | 'oauth2' | 'basic' | 'custom';
  fields?: AuthField[];
  docsUrl?: string;
  oauth?: { authorizeUrl: string; tokenUrl: string; scopes: string[]; clientEnv: string };
}

// Semantic outputs used to build waterfalls ("find a work email with any provider that provides work_email").
export type Provides =
  | 'work_email' | 'personal_email' | 'company_email' | 'email_status' | 'phone' | 'mobile_phone' | 'company_phone'
  | 'linkedin_url' | 'job_title' | 'person_profile' | 'company_domain' | 'company_profile' | 'company_linkedin'
  | 'headcount' | 'revenue' | 'industry' | 'tech_stack' | 'funding' | 'job_postings' | 'news' | 'social_profiles'
  | 'address' | 'description' | 'web_search' | 'web_page' | 'ownership';

export interface OpResult {
  status: 'found' | 'not_found';
  data: Record<string, any>;
  raw?: unknown;
  sources?: string[];
}

export interface ProviderCtx {
  workspaceId: string;
  secret: Record<string, string>;
  keySource: 'workspace' | 'platform' | 'none';
  credentialId: string | null;
  meta: Record<string, any>;
  log(message: string, data?: unknown): void;
  // Persists refreshed OAuth tokens back to the credential.
  saveSecret?(next: Record<string, string>): void;
}

export interface OperationDef {
  id: string;
  label: string;
  description: string;
  kind: 'enrich' | 'search' | 'verify' | 'action' | 'ai';
  provides?: Provides[];
  inputs: FieldDef[];
  outputs: FieldDef[];
  // Data credits charged when a platform (operator) key is used. Charged when data is found unless chargeOn=attempt.
  credits: number;
  chargeOn?: 'found' | 'attempt';
  run(input: Record<string, any>, ctx: ProviderCtx): Promise<OpResult>;
}

export interface SearchFilters {
  keywords?: string;
  names?: string[];
  domains?: string[];
  countries?: string[];
  states?: string[];
  cities?: string[];
  industries?: string[];
  sic_codes?: string[];
  headcount_min?: number;
  headcount_max?: number;
  revenue_min?: number;
  revenue_max?: number;
  founded_after?: number;
  founded_before?: number;
  technologies?: string[];
  funding_stages?: string[];
  job_titles?: string[];
  seniorities?: string[];
  departments?: string[];
  roles?: string[]; // founder | ceo | director | owner ...
  hiring?: boolean;
  limit?: number;
  page?: number;
}

export interface SearchResult {
  records: Record<string, any>[];
  total?: number | null;
  nextPage?: number | null;
  source: string;
  notes?: string[];
}

export interface SearchCapability {
  entity: 'companies' | 'people' | 'jobs';
  label: string;
  supports: (keyof SearchFilters)[];
  credits: number; // per returned record, platform key only
  run(filters: SearchFilters, ctx: ProviderCtx): Promise<SearchResult>;
}

export interface CrmRecord {
  id: string;
  properties: Record<string, any>;
  updatedAt?: string;
}

export interface CrmAdapter {
  objects: ('contacts' | 'companies' | 'deals')[];
  listFields(ctx: ProviderCtx, object: string): Promise<{ key: string; label: string; type?: string }[]>;
  list(ctx: ProviderCtx, object: string, opts: { cursor?: string | null; updatedSince?: string | null; limit?: number }): Promise<{ records: CrmRecord[]; cursor: string | null }>;
  find(ctx: ProviderCtx, object: string, by: { field: string; value: string }): Promise<CrmRecord | null>;
  upsert(ctx: ProviderCtx, object: string, match: { field: string; value: string } | null, properties: Record<string, any>): Promise<{ id: string; created: boolean }>;
}

export interface MessagingAdapter {
  send(ctx: ProviderCtx, msg: { channel?: string; text: string; blocks?: unknown }): Promise<{ ok: boolean; id?: string }>;
}

export interface WarehouseAdapter {
  query(ctx: ProviderCtx, sql: string): Promise<{ columns: string[]; rows: any[][] }>;
  insertRows(ctx: ProviderCtx, table: string, rows: Record<string, any>[]): Promise<{ inserted: number }>;
}

export interface AdsAdapter {
  listAudiences(ctx: ProviderCtx): Promise<{ id: string; name: string; size?: number | null }[]>;
  createAudience(ctx: ProviderCtx, name: string): Promise<{ id: string }>;
  addMembers(ctx: ProviderCtx, audienceId: string, members: { email?: string; phone?: string; first_name?: string; last_name?: string; company?: string }[]): Promise<{ accepted: number }>;
}

export interface ProviderDef {
  id: string;
  name: string;
  categories: ('people_data' | 'company_data' | 'email' | 'phone' | 'verification' | 'public_data' | 'web' | 'search' | 'ai' | 'crm' | 'messaging' | 'automation' | 'warehouse' | 'ads' | 'payments' | 'custom')[];
  description: string;
  website?: string;
  auth: AuthDef;
  rateLimit: { perMinute: number; concurrency: number };
  operations: OperationDef[];
  search?: SearchCapability[];
  crm?: CrmAdapter;
  messaging?: MessagingAdapter;
  warehouse?: WarehouseAdapter;
  ads?: AdsAdapter;
  test?(ctx: ProviderCtx): Promise<{ ok: boolean; detail: string; meta?: Record<string, any> }>;
  // Shown when a capability exists in code but has not been exercised against the live vendor API.
  notes?: string;
}

export class ProviderError extends Error {
  status?: number;
  retryable: boolean;
  constructor(message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.status = opts.status;
    this.retryable = opts.retryable ?? (opts.status ? opts.status >= 500 : false);
  }
}

export class ProviderRateLimited extends ProviderError {
  retryAfterMs: number;
  constructor(message: string, retryAfterMs = 30_000) {
    super(message, { status: 429, retryable: true });
    this.retryAfterMs = retryAfterMs;
  }
}

export class ProviderUnavailable extends Error {
  providerId: string;
  constructor(providerId: string, message: string) {
    super(message);
    this.providerId = providerId;
  }
}

// JSON HTTP helper for vendor APIs (fixed, vendor-documented hosts; user URLs go through lib/fetcher safeFetch).
export async function httpJson(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: unknown; form?: Record<string, string>; timeoutMs?: number; query?: Record<string, any> } = {},
): Promise<any> {
  const u = new URL(url);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, String(x)));
    else u.searchParams.set(k, String(v));
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 30_000);
  const headers: Record<string, string> = { accept: 'application/json', ...(opts.headers ?? {}) };
  let body: string | undefined;
  if (opts.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(opts.form).toString();
  } else if (opts.body !== undefined) {
    headers['content-type'] ??= 'application/json';
    body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(u, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, signal: ctl.signal });
  } catch (e: any) {
    throw new ProviderError(e?.name === 'AbortError' ? `Request to ${u.host} timed out` : `Request to ${u.host} failed: ${e?.cause?.code ?? e?.message}`, { retryable: true });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    throw new ProviderRateLimited(`${u.host} rate limited the request`, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 30_000);
  }
  if (!res.ok) {
    const msg = typeof data === 'object' && data ? data.error?.message ?? data.message ?? data.error ?? data.detail ?? JSON.stringify(data).slice(0, 300) : String(text).slice(0, 300);
    throw new ProviderError(`${u.host} returned ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, { status: res.status });
  }
  return data;
}

// Vendor base URL. Tests may point adapters at a local mock server through a `base_url` secret field, but only
// when LOAM_TEST_PROVIDER_OVERRIDES=1; in normal operation the documented vendor host is always used (an editable
// base URL would otherwise let any editor aim server-side requests at internal hosts).
export function apiBase(ctx: Pick<ProviderCtx, 'secret'>, fallback: string): string {
  if (process.env.LOAM_TEST_PROVIDER_OVERRIDES === '1' && ctx.secret?.base_url) return ctx.secret.base_url.replace(/\/$/, '');
  return fallback;
}

export const found = (data: Record<string, any>, raw?: unknown, sources?: string[]): OpResult => ({ status: 'found', data, raw, sources });
export const notFound = (data: Record<string, any> = {}, raw?: unknown): OpResult => ({ status: 'not_found', data, raw });

// Drops empty values so "found" means at least one real field came back.
export function compact(o: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    out[k] = v;
  }
  return out;
}
