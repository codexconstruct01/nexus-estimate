// CRM adapters (record sync) plus CRM action operations usable as table columns: HubSpot, Salesforce, Pipedrive, Close.
// Upsert/find take vendor-native field keys (as returned by listFields); the action ops map Loam's standard inputs to them.
import type { ProviderDef, ProviderCtx, CrmAdapter, CrmRecord, OperationDef, FieldDef } from './types.ts';
import { httpJson, apiBase, found, notFound, compact, ProviderError } from './types.ts';
import { config } from '../config.ts';
import { toDomain } from '../lib/fetcher.ts';

const NOTES = 'Implemented from vendor API docs; not yet exercised against the live API.';

type Match = { field: string; value: string } | null;
type Req = { method?: string; query?: Record<string, any>; body?: unknown; form?: Record<string, string>; headers?: Record<string, string> };

function secretOf(ctx: ProviderCtx, provider: string, ...keys: string[]): string {
  for (const k of keys) {
    const v = ctx.secret?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  throw new ProviderError(`${provider} credential is missing "${keys[0]}"`);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined);
const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : dflt;
};
const isoDate = (s: string) => {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new ProviderError(`Invalid updatedSince timestamp "${s}"`);
  return d;
};

function extraProps(v: unknown): Record<string, any> {
  if (v === undefined || v === null || v === '') return {};
  let o = v;
  if (typeof v === 'string') {
    try {
      o = JSON.parse(v);
    } catch {
      throw new ProviderError('"Extra CRM properties" must be a JSON object');
    }
  }
  if (typeof o !== 'object' || Array.isArray(o) || o === null) throw new ProviderError('"Extra CRM properties" must be a JSON object');
  return o as Record<string, any>;
}

function fullName(input: Record<string, any>) {
  return [str(input.first_name), str(input.last_name)].filter(Boolean).join(' ') || str(input.full_name);
}

// ---------------------------------------------------------------- shared action operations

const contactInputs: FieldDef[] = [
  { key: 'email', label: 'Email', type: 'email', required: true },
  { key: 'first_name', label: 'First name' },
  { key: 'last_name', label: 'Last name' },
  { key: 'job_title', label: 'Job title' },
  { key: 'phone', label: 'Phone', type: 'phone' },
  { key: 'company_name', label: 'Company name' },
  { key: 'linkedin_url', label: 'LinkedIn URL', type: 'url' },
  { key: 'properties', label: 'Extra CRM properties', type: 'json', description: 'Object of native CRM field keys to values, applied over the mapped fields.' },
];
const companyInputs: FieldDef[] = [
  { key: 'domain', label: 'Company domain', type: 'url' },
  { key: 'name', label: 'Company name' },
  { key: 'phone', label: 'Phone', type: 'phone' },
  { key: 'headcount', label: 'Employees', type: 'number' },
  { key: 'linkedin_url', label: 'Company LinkedIn URL', type: 'url' },
  { key: 'properties', label: 'Extra CRM properties', type: 'json', description: 'Object of native CRM field keys to values, applied over the mapped fields.' },
];

interface CrmOpsSpec {
  name: string;
  crm: CrmAdapter;
  emailField: string;
  contactProps(input: Record<string, any>): Record<string, any>;
  companyMatch(input: Record<string, any>): Match;
  companyProps(input: Record<string, any>): Record<string, any>;
  extra?: OperationDef[];
}

function crmOps(spec: CrmOpsSpec): OperationDef[] {
  return [
    {
      id: 'lookup_contact',
      label: `Find ${spec.name} contact`,
      description: `Look up a ${spec.name} contact by email.`,
      kind: 'action',
      inputs: [{ key: 'email', label: 'Email', type: 'email', required: true }],
      outputs: [
        { key: 'contact_id', label: 'Contact ID' },
        { key: 'properties', label: 'Properties', type: 'json' },
        { key: 'updated_at', label: 'Updated at', type: 'date' },
      ],
      credits: 0,
      async run(input, ctx) {
        const rec = await spec.crm.find(ctx, 'contacts', { field: spec.emailField, value: String(input.email).trim() });
        return rec ? found(compact({ contact_id: rec.id, properties: rec.properties, updated_at: rec.updatedAt })) : notFound();
      },
    },
    {
      id: 'upsert_contact',
      label: `Create or update ${spec.name} contact`,
      description: `Match a ${spec.name} contact by email; update it if found, otherwise create it. Empty inputs never overwrite CRM values.`,
      kind: 'action',
      inputs: contactInputs,
      outputs: [
        { key: 'contact_id', label: 'Contact ID' },
        { key: 'created', label: 'Created', type: 'boolean' },
      ],
      credits: 0,
      async run(input, ctx) {
        const email = String(input.email).trim();
        const props = { ...compact(spec.contactProps(input)), ...extraProps(input.properties) };
        const r = await spec.crm.upsert(ctx, 'contacts', { field: spec.emailField, value: email }, props);
        return found({ contact_id: r.id, created: r.created });
      },
    },
    {
      id: 'upsert_company',
      label: `Create or update ${spec.name} company`,
      description: `Match a ${spec.name} company (by domain where the CRM supports it, otherwise by name); update or create it.`,
      kind: 'action',
      inputs: companyInputs,
      outputs: [
        { key: 'company_id', label: 'Company ID' },
        { key: 'created', label: 'Created', type: 'boolean' },
      ],
      credits: 0,
      async run(input, ctx) {
        const match = spec.companyMatch(input);
        if (!match) throw new ProviderError(`${spec.name} company upsert needs a company domain or name`);
        const props = { ...compact(spec.companyProps(input)), ...extraProps(input.properties) };
        const r = await spec.crm.upsert(ctx, 'companies', match, props);
        return found({ company_id: r.id, created: r.created });
      },
    },
    ...(spec.extra ?? []),
  ];
}

// ---------------------------------------------------------------- HubSpot

const HUBSPOT = 'https://api.hubapi.com';
const HS_PROPS: Record<string, string[]> = {
  contacts: ['email', 'firstname', 'lastname', 'jobtitle', 'phone', 'mobilephone', 'company', 'website', 'city', 'state', 'country', 'lifecyclestage', 'hs_lead_status', 'hubspot_owner_id', 'createdate', 'lastmodifieddate'],
  companies: ['name', 'domain', 'website', 'industry', 'numberofemployees', 'annualrevenue', 'phone', 'city', 'state', 'country', 'linkedin_company_page', 'description', 'lifecyclestage', 'hubspot_owner_id', 'createdate', 'hs_lastmodifieddate'],
  deals: ['dealname', 'amount', 'dealstage', 'pipeline', 'closedate', 'hubspot_owner_id', 'createdate', 'hs_lastmodifieddate'],
};
const HS_MODIFIED: Record<string, string> = { contacts: 'lastmodifieddate', companies: 'hs_lastmodifieddate', deals: 'hs_lastmodifieddate' };

function hs(ctx: ProviderCtx, path: string, opts: Req = {}) {
  return httpJson(`${apiBase(ctx, HUBSPOT)}${path}`, { ...opts, headers: { authorization: `Bearer ${secretOf(ctx, 'HubSpot', 'access_token', 'api_key')}` } });
}
function hsObject(object: string) {
  if (!HS_PROPS[object]) throw new ProviderError(`HubSpot sync supports contacts, companies and deals, not "${object}"`);
  return object;
}
const hsRecord = (r: any): CrmRecord => ({ id: String(r.id), properties: r.properties ?? {}, updatedAt: r.updatedAt });
// HubSpot property values are strings; multi-select values are ';'-joined.
function hsValues(props: Record<string, any>) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    out[k] = v === null ? '' : Array.isArray(v) ? v.join(';') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return out;
}

const hubspotCrm: CrmAdapter = {
  objects: ['contacts', 'companies', 'deals'],
  async listFields(ctx, object) {
    const res = await hs(ctx, `/crm/v3/properties/${hsObject(object)}`);
    return (res?.results ?? []).filter((p: any) => !p.hidden).map((p: any) => ({ key: p.name, label: p.label || p.name, type: p.type }));
  },
  async list(ctx, object, opts) {
    const obj = hsObject(object);
    const limit = clamp(opts.limit, 1, 100, 100);
    if (opts.updatedSince) {
      // The search API caps a single query at 10,000 results; callers re-anchor updatedSince for larger backfills.
      const res = await hs(ctx, `/crm/v3/objects/${obj}/search`, {
        method: 'POST',
        body: {
          filterGroups: [{ filters: [{ propertyName: HS_MODIFIED[obj], operator: 'GTE', value: String(isoDate(opts.updatedSince).getTime()) }] }],
          sorts: [{ propertyName: HS_MODIFIED[obj], direction: 'ASCENDING' }],
          properties: HS_PROPS[obj],
          limit,
          ...(opts.cursor ? { after: opts.cursor } : {}),
        },
      });
      return { records: (res?.results ?? []).map(hsRecord), cursor: res?.paging?.next?.after ?? null };
    }
    const res = await hs(ctx, `/crm/v3/objects/${obj}`, { query: { limit, after: opts.cursor ?? undefined, properties: HS_PROPS[obj].join(','), archived: false } });
    return { records: (res?.results ?? []).map(hsRecord), cursor: res?.paging?.next?.after ?? null };
  },
  async find(ctx, object, by) {
    const obj = hsObject(object);
    const res = await hs(ctx, `/crm/v3/objects/${obj}/search`, {
      method: 'POST',
      body: { filterGroups: [{ filters: [{ propertyName: by.field, operator: 'EQ', value: by.value }] }], properties: HS_PROPS[obj], limit: 1 },
    });
    const r = res?.results?.[0];
    return r ? hsRecord(r) : null;
  },
  async upsert(ctx, object, match, properties) {
    const obj = hsObject(object);
    const existing = match ? await hubspotCrm.find(ctx, obj, match) : null;
    if (existing) {
      await hs(ctx, `/crm/v3/objects/${obj}/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: { properties: hsValues(properties) } });
      return { id: existing.id, created: false };
    }
    const res = await hs(ctx, `/crm/v3/objects/${obj}`, { method: 'POST', body: { properties: hsValues({ ...(match ? { [match.field]: match.value } : {}), ...properties }) } });
    if (!res?.id) throw new ProviderError('HubSpot did not return an id for the created record');
    return { id: String(res.id), created: true };
  },
};

const hubspotProvider: ProviderDef = {
  id: 'hubspot',
  name: 'HubSpot',
  categories: ['crm'],
  description: 'Sync contacts, companies and deals with HubSpot CRM; create or update records from tables.',
  website: 'https://www.hubspot.com',
  auth: {
    type: 'api_key',
    fields: [{ key: 'access_token', label: 'Private app access token', secret: true, placeholder: 'pat-...', help: 'Settings > Integrations > Private apps. Scopes: crm.objects.contacts/companies/deals read+write, crm.schemas.*.read.' }],
    docsUrl: 'https://developers.hubspot.com/docs/api/private-apps',
  },
  rateLimit: { perMinute: 240, concurrency: 4 },
  notes: NOTES,
  crm: hubspotCrm,
  operations: crmOps({
    name: 'HubSpot',
    crm: hubspotCrm,
    emailField: 'email',
    // HubSpot has no standard contact LinkedIn property; pass a custom one through "Extra CRM properties".
    contactProps: (i) => ({ email: str(i.email), firstname: str(i.first_name), lastname: str(i.last_name), jobtitle: str(i.job_title), phone: str(i.phone), company: str(i.company_name) }),
    companyMatch: (i) => {
      const domain = toDomain(i.domain);
      if (domain) return { field: 'domain', value: domain };
      return str(i.name) ? { field: 'name', value: str(i.name)! } : null;
    },
    companyProps: (i) => ({ name: str(i.name), domain: toDomain(i.domain) ?? undefined, phone: str(i.phone), numberofemployees: str(i.headcount), linkedin_company_page: str(i.linkedin_url) }),
  }),
  async test(ctx) {
    await hs(ctx, '/crm/v3/objects/contacts', { query: { limit: 1 } });
    return { ok: true, detail: 'HubSpot token accepted (contacts readable)' };
  },
};

// ---------------------------------------------------------------- Salesforce

const SF_VERSION = 'v62.0';
const SF_TYPES: Record<string, string> = { contacts: 'Contact', companies: 'Account', leads: 'Lead', deals: 'Opportunity' };
const SF_HOSTS = ['.salesforce.com', '.force.com', '.salesforce.mil', '.cloudforce.com', '.database.com'];
const SF_IDENT = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

function sfType(object: string) {
  const t = SF_TYPES[object] ?? object;
  if (!SF_IDENT.test(t)) throw new ProviderError(`Invalid Salesforce object "${object}"`);
  return t;
}
function sfField(f: string) {
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)?$/.test(f)) throw new ProviderError(`Invalid Salesforce field "${f}"`);
  return f;
}
const soqlEscape = (v: string) => v.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const soqlString = (v: string) => `'${soqlEscape(v)}'`;
const soqlDateTime = (s: string) => isoDate(s).toISOString().replace(/\.\d{3}Z$/, 'Z');

// The instance URL comes from the OAuth handshake, but it is stored with the credential, so only Salesforce hosts are accepted.
function sfInstance(ctx: ProviderCtx) {
  const override = apiBase(ctx, '');
  if (override) return override;
  const raw = secretOf(ctx, 'Salesforce', 'instance_url');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ProviderError('Salesforce instance URL is not a valid URL');
  }
  if (u.protocol !== 'https:' || !SF_HOSTS.some((h) => u.hostname.endsWith(h))) throw new ProviderError('Salesforce instance URL must be an https Salesforce host (e.g. https://acme.my.salesforce.com)');
  return u.origin;
}

async function sfRefresh(ctx: ProviderCtx) {
  const { clientId, clientSecret, loginUrl } = config.oauth.salesforce;
  if (!clientId || !clientSecret) throw new ProviderError('Salesforce session expired and SALESFORCE_CLIENT_ID / SALESFORCE_CLIENT_SECRET are not set to refresh it', { status: 401 });
  let res: any;
  try {
    res = await httpJson(`${apiBase(ctx, loginUrl.replace(/\/$/, ''))}/services/oauth2/token`, {
      method: 'POST',
      form: { grant_type: 'refresh_token', refresh_token: secretOf(ctx, 'Salesforce', 'refresh_token'), client_id: clientId, client_secret: clientSecret },
    });
  } catch (e: any) {
    // invalid_grant (revoked or expired refresh token) arrives as 400; surface it as an auth failure.
    if (e instanceof ProviderError && e.status === 400) throw new ProviderError(`Salesforce refresh failed: ${e.message}`, { status: 401 });
    throw e;
  }
  if (!res?.access_token) throw new ProviderError('Salesforce token refresh returned no access token', { status: 401 });
  const next: Record<string, string> = { access_token: res.access_token };
  if (res.instance_url) next.instance_url = res.instance_url;
  Object.assign(ctx.secret, next);
  ctx.saveSecret?.(next);
}

async function sf(ctx: ProviderCtx, path: string, opts: Req = {}, retried = false): Promise<any> {
  try {
    return await httpJson(`${sfInstance(ctx)}${path}`, { ...opts, headers: { ...(opts.headers ?? {}), authorization: `Bearer ${secretOf(ctx, 'Salesforce', 'access_token')}` } });
  } catch (e) {
    if (!retried && e instanceof ProviderError && e.status === 401 && ctx.secret?.refresh_token) {
      await sfRefresh(ctx);
      return sf(ctx, path, opts, true);
    }
    throw e;
  }
}

function sfRecord(r: any): CrmRecord {
  const { attributes: _attributes, ...properties } = r ?? {};
  return { id: String(r.Id), properties, updatedAt: r.SystemModstamp ?? r.LastModifiedDate };
}

const sfQuery = (ctx: ProviderCtx, q: string, headers?: Record<string, string>) => sf(ctx, `/services/data/${SF_VERSION}/query`, { query: { q }, headers });

const salesforceCrm: CrmAdapter = {
  objects: ['contacts', 'companies', 'deals'],
  async listFields(ctx, object) {
    const d = await sf(ctx, `/services/data/${SF_VERSION}/sobjects/${sfType(object)}/describe`);
    return (d?.fields ?? []).map((f: any) => ({ key: f.name, label: f.label || f.name, type: f.type }));
  },
  async list(ctx, object, opts) {
    let res: any;
    if (opts.cursor) {
      if (!opts.cursor.startsWith('/services/data/')) throw new ProviderError('Invalid Salesforce cursor');
      res = await sf(ctx, opts.cursor);
    } else {
      const type = sfType(object);
      const d = await sf(ctx, `/services/data/${SF_VERSION}/sobjects/${type}/describe`);
      // Compound address/location fields duplicate their components; the query URL stays bounded at 200 fields.
      const names: string[] = (d?.fields ?? []).filter((f: any) => f.type !== 'address' && f.type !== 'location').map((f: any) => f.name);
      const fields = [...new Set(['Id', 'SystemModstamp', ...names])].slice(0, 200);
      let q = `SELECT ${fields.join(', ')} FROM ${type}`;
      if (opts.updatedSince) q += ` WHERE SystemModstamp >= ${soqlDateTime(opts.updatedSince)}`;
      q += ' ORDER BY SystemModstamp ASC';
      res = await sfQuery(ctx, q, opts.limit ? { 'sforce-query-options': `batchSize=${clamp(opts.limit, 200, 2000, 2000)}` } : undefined);
    }
    return { records: (res?.records ?? []).map(sfRecord), cursor: res?.done === false && res?.nextRecordsUrl ? res.nextRecordsUrl : null };
  },
  async find(ctx, object, by) {
    const type = sfType(object);
    const field = sfField(by.field);
    if (field.toLowerCase() === 'website') {
      // Website holds full URLs in many shapes, so match on the normalized domain.
      const domain = toDomain(by.value);
      if (!domain) return null;
      const like = `'%${soqlEscape(domain).replace(/%/g, '\\%').replace(/_/g, '\\_')}%'`;
      const res = await sfQuery(ctx, `SELECT FIELDS(ALL) FROM ${type} WHERE Website LIKE ${like} ORDER BY SystemModstamp DESC LIMIT 200`);
      const hit = (res?.records ?? []).find((r: any) => toDomain(r.Website) === domain);
      return hit ? sfRecord(hit) : null;
    }
    const res = await sfQuery(ctx, `SELECT FIELDS(ALL) FROM ${type} WHERE ${field} = ${soqlString(by.value)} ORDER BY SystemModstamp DESC LIMIT 1`);
    const r = res?.records?.[0];
    return r ? sfRecord(r) : null;
  },
  async upsert(ctx, object, match, properties) {
    const type = sfType(object);
    const existing = match ? await salesforceCrm.find(ctx, object, match) : null;
    if (existing) {
      await sf(ctx, `/services/data/${SF_VERSION}/sobjects/${type}/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: properties });
      return { id: existing.id, created: false };
    }
    const body = { ...properties };
    if (match && body[match.field] === undefined) body[match.field] = match.value;
    const res = await sf(ctx, `/services/data/${SF_VERSION}/sobjects/${type}/`, { method: 'POST', body });
    if (!res?.id) throw new ProviderError(`Salesforce did not create the ${type}: ${JSON.stringify(res?.errors ?? res).slice(0, 300)}`);
    return { id: String(res.id), created: true };
  },
};

const sfContactProps = (i: Record<string, any>) => ({ Email: str(i.email), FirstName: str(i.first_name), LastName: str(i.last_name), Title: str(i.job_title), Phone: str(i.phone) });

const salesforceProvider: ProviderDef = {
  id: 'salesforce',
  name: 'Salesforce',
  categories: ['crm'],
  description: 'Sync Contacts, Leads, Accounts and Opportunities with Salesforce; create or update records from tables.',
  website: 'https://www.salesforce.com',
  auth: {
    type: 'oauth2',
    fields: [
      { key: 'access_token', label: 'Access token', secret: true },
      { key: 'instance_url', label: 'Instance URL', placeholder: 'https://acme.my.salesforce.com' },
      { key: 'refresh_token', label: 'Refresh token', secret: true, optional: true, help: 'Lets Loam renew expired sessions using the SALESFORCE_CLIENT_ID/SECRET connected app.' },
    ],
    docsUrl: 'https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/intro_rest.htm',
    oauth: {
      authorizeUrl: `${config.oauth.salesforce.loginUrl.replace(/\/$/, '')}/services/oauth2/authorize`,
      tokenUrl: `${config.oauth.salesforce.loginUrl.replace(/\/$/, '')}/services/oauth2/token`,
      scopes: ['api', 'refresh_token'],
      clientEnv: 'SALESFORCE',
    },
  },
  rateLimit: { perMinute: 600, concurrency: 10 },
  notes: NOTES,
  crm: salesforceCrm,
  operations: crmOps({
    name: 'Salesforce',
    crm: salesforceCrm,
    emailField: 'Email',
    // Contacts link to Accounts by AccountId (pass it through "Extra CRM properties"); Contact has no company text field.
    contactProps: sfContactProps,
    companyMatch: (i) => {
      const domain = toDomain(i.domain);
      if (domain) return { field: 'Website', value: domain };
      return str(i.name) ? { field: 'Name', value: str(i.name)! } : null;
    },
    companyProps: (i) => ({ Name: str(i.name), Website: toDomain(i.domain) ?? undefined, Phone: str(i.phone), NumberOfEmployees: Number.isFinite(Number(i.headcount)) && str(i.headcount) ? Math.floor(Number(i.headcount)) : undefined }),
    extra: [
      {
        id: 'upsert_lead',
        label: 'Create or update Salesforce lead',
        description: 'Match a Salesforce Lead by email; update it if found, otherwise create it (Salesforce requires Last name and Company).',
        kind: 'action',
        inputs: contactInputs,
        outputs: [
          { key: 'lead_id', label: 'Lead ID' },
          { key: 'created', label: 'Created', type: 'boolean' },
        ],
        credits: 0,
        async run(input, ctx) {
          const props = { ...compact({ ...sfContactProps(input), Company: str(input.company_name) }), ...extraProps(input.properties) };
          const r = await salesforceCrm.upsert(ctx, 'leads', { field: 'Email', value: String(input.email).trim() }, props);
          return found({ lead_id: r.id, created: r.created });
        },
      },
    ],
  }),
  async test(ctx) {
    const res = await sf(ctx, `/services/data/${SF_VERSION}/limits`);
    const api = res?.DailyApiRequests;
    return { ok: true, detail: api ? `Salesforce connected (${api.Remaining} of ${api.Max} daily API requests left)` : 'Salesforce connected' };
  },
};

// ---------------------------------------------------------------- Pipedrive

const PD_OBJECTS: Record<string, { path: string; fields: string; searchFields: string[] }> = {
  contacts: { path: 'persons', fields: 'personFields', searchFields: ['email', 'phone', 'name', 'notes', 'custom_fields'] },
  companies: { path: 'organizations', fields: 'organizationFields', searchFields: ['name', 'address', 'notes', 'custom_fields'] },
};
const PD_CUSTOM = /^[a-f0-9]{40}$/;

function pdSubdomain(ctx: ProviderCtx) {
  const raw = str(ctx.secret?.company_domain);
  if (!raw) return null;
  const sub = raw.toLowerCase().replace(/^https?:\/\//, '').replace(/\.pipedrive\.com.*$/, '');
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(sub)) throw new ProviderError('Pipedrive company domain must look like "acme" (from acme.pipedrive.com)');
  return sub;
}
function pdUrl(ctx: ProviderCtx, version: 'v1' | 'v2', path: string) {
  const sub = pdSubdomain(ctx);
  const base = apiBase(ctx, sub ? `https://${sub}.pipedrive.com` : 'https://api.pipedrive.com');
  // Company domains serve v1 under /api/v1; the shared api.pipedrive.com host serves it under /v1.
  const prefix = version === 'v2' ? '/api/v2' : sub ? '/api/v1' : '/v1';
  return `${base}${prefix}${path}`;
}
function pd(ctx: ProviderCtx, version: 'v1' | 'v2', path: string, opts: Req = {}) {
  return httpJson(pdUrl(ctx, version, path), { ...opts, headers: { 'x-api-token': secretOf(ctx, 'Pipedrive', 'api_token', 'api_key') } });
}
function pdObject(object: string) {
  const o = PD_OBJECTS[object];
  if (!o) throw new ProviderError(`Pipedrive sync supports contacts and companies, not "${object}"`);
  return o;
}
const primaryOf = (list: any) => (Array.isArray(list) ? (list.find((x: any) => x?.primary) ?? list[0])?.value : undefined);

function pdRecord(r: any): CrmRecord {
  const { custom_fields, ...rest } = r ?? {};
  return { id: String(r.id), properties: compact({ ...rest, ...(custom_fields ?? {}), email: primaryOf(r.emails), phone: primaryOf(r.phones) }), updatedAt: r.update_time };
}

function pdBody(properties: Record<string, any>, existing?: CrmRecord | null) {
  const out: Record<string, any> = {};
  const custom: Record<string, any> = {};
  for (const [k, v] of Object.entries(properties)) {
    if (v === undefined) continue;
    if (PD_CUSTOM.test(k)) custom[k] = v;
    else if (k === 'email' || k === 'phone') {
      const list: any[] = Array.isArray(existing?.properties?.[`${k}s`]) ? [...existing!.properties[`${k}s`]] : [];
      const value = String(v).trim();
      if (!list.some((x) => String(x?.value ?? '').toLowerCase() === value.toLowerCase())) list.push({ value, primary: !list.length, label: 'work' });
      out[`${k}s`] = list.map((x) => ({ value: x.value, primary: !!x.primary, label: x.label ?? 'work' }));
    } else out[k] = v;
  }
  if (Object.keys(custom).length) out.custom_fields = custom;
  return out;
}

const pipedriveCrm: CrmAdapter = {
  objects: ['contacts', 'companies'],
  async listFields(ctx, object) {
    const res = await pd(ctx, 'v1', `/${pdObject(object).fields}`, { query: { limit: 500 } });
    return (res?.data ?? []).map((f: any) => ({ key: f.key, label: f.name || f.key, type: f.field_type }));
  },
  async list(ctx, object, opts) {
    const o = pdObject(object);
    const res = await pd(ctx, 'v2', `/${o.path}`, {
      query: {
        limit: clamp(opts.limit, 1, 500, 100),
        cursor: opts.cursor ?? undefined,
        updated_since: opts.updatedSince ? isoDate(opts.updatedSince).toISOString().replace(/\.\d{3}Z$/, 'Z') : undefined,
        sort_by: opts.updatedSince ? 'update_time' : undefined,
        sort_direction: opts.updatedSince ? 'asc' : undefined,
      },
    });
    return { records: (res?.data ?? []).map(pdRecord), cursor: res?.additional_data?.next_cursor ?? null };
  },
  async find(ctx, object, by) {
    const o = pdObject(object);
    const field = PD_CUSTOM.test(by.field) ? 'custom_fields' : by.field;
    if (!o.searchFields.includes(field)) throw new ProviderError(`Pipedrive cannot search ${object} by "${by.field}"`);
    const res = await pd(ctx, 'v2', `/${o.path}/search`, { query: { term: by.value, fields: field, exact_match: true, limit: 10 } });
    const want = by.value.trim().toLowerCase();
    for (const hit of res?.data?.items ?? []) {
      const id = hit?.item?.id;
      if (id == null) continue;
      const full = await pd(ctx, 'v2', `/${o.path}/${encodeURIComponent(String(id))}`);
      if (!full?.data) continue;
      const rec = pdRecord(full.data);
      // Search is token-based; confirm the exact value before treating it as the match.
      const values = field === 'email' ? (full.data.emails ?? []).map((e: any) => e?.value) : field === 'phone' ? (full.data.phones ?? []).map((p: any) => p?.value) : [rec.properties[by.field]];
      if (values.some((v: any) => String(v ?? '').trim().toLowerCase() === want)) return rec;
    }
    return null;
  },
  async upsert(ctx, object, match, properties) {
    const o = pdObject(object);
    const existing = match ? await pipedriveCrm.find(ctx, object, match) : null;
    if (existing) {
      await pd(ctx, 'v2', `/${o.path}/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: pdBody(properties, existing) });
      return { id: existing.id, created: false };
    }
    const body = pdBody({ ...(match && properties[match.field] === undefined ? { [match.field]: match.value } : {}), ...properties });
    // A new person without a name is labelled by its email, as Pipedrive's own importer does.
    if (!body.name && object === 'contacts') body.name = str(properties.email) ?? (match?.field === 'email' ? match.value : undefined);
    if (!body.name) throw new ProviderError(`Pipedrive requires a name to create ${object === 'contacts' ? 'a person' : 'an organization'}`);
    const res = await pd(ctx, 'v2', `/${o.path}`, { method: 'POST', body });
    if (res?.data?.id == null) throw new ProviderError('Pipedrive did not return an id for the created record');
    return { id: String(res.data.id), created: true };
  },
};

const pipedriveProvider: ProviderDef = {
  id: 'pipedrive',
  name: 'Pipedrive',
  categories: ['crm'],
  description: 'Sync persons and organizations with Pipedrive; create or update them from tables.',
  website: 'https://www.pipedrive.com',
  auth: {
    type: 'api_key',
    fields: [
      { key: 'api_token', label: 'API token', secret: true, help: 'Personal preferences > API.' },
      { key: 'company_domain', label: 'Company domain', optional: true, placeholder: 'acme (from acme.pipedrive.com)' },
    ],
    docsUrl: 'https://pipedrive.readme.io/docs/core-api-concepts-authentication',
  },
  rateLimit: { perMinute: 240, concurrency: 4 },
  notes: NOTES,
  crm: pipedriveCrm,
  operations: crmOps({
    name: 'Pipedrive',
    crm: pipedriveCrm,
    emailField: 'email',
    // Job title and LinkedIn are contact-sync or custom fields in Pipedrive; pass their keys through "Extra CRM properties".
    contactProps: (i) => ({ name: fullName(i), email: str(i.email), phone: str(i.phone) }),
    // Organizations have no standard domain field in Pipedrive, so companies match by name.
    companyMatch: (i) => (str(i.name) ? { field: 'name', value: str(i.name)! } : null),
    companyProps: (i) => ({ name: str(i.name) }),
  }),
  async test(ctx) {
    const res = await pd(ctx, 'v1', '/users/me');
    return { ok: true, detail: res?.data?.company_name ? `Pipedrive connected to ${res.data.company_name}` : 'Pipedrive token accepted' };
  },
};

// ---------------------------------------------------------------- Close

const CLOSE = 'https://api.close.com';
const CLOSE_TYPES: Record<string, 'contact' | 'lead'> = { contacts: 'contact', companies: 'lead' };
const CLOSE_FIELDS = {
  contact: ['id', 'lead_id', 'name', 'title', 'emails', 'phones', 'urls', 'date_created', 'date_updated'],
  lead: ['id', 'name', 'display_name', 'url', 'description', 'status_label', 'contacts', 'date_created', 'date_updated'],
};
const CLOSE_BUILTIN = {
  contact: [
    { key: 'name', label: 'Name' },
    { key: 'title', label: 'Title' },
    { key: 'email', label: 'Email', type: 'email' },
    { key: 'phone', label: 'Phone', type: 'phone' },
    { key: 'url', label: 'URL', type: 'url' },
    { key: 'lead_id', label: 'Lead ID' },
  ],
  lead: [
    { key: 'name', label: 'Name' },
    { key: 'url', label: 'Website', type: 'url' },
    { key: 'description', label: 'Description' },
    { key: 'status_id', label: 'Status ID' },
  ],
};

function close(ctx: ProviderCtx, path: string, opts: Req = {}) {
  const auth = Buffer.from(`${secretOf(ctx, 'Close', 'api_key')}:`).toString('base64');
  return httpJson(`${apiBase(ctx, CLOSE)}${path}`, { ...opts, headers: { authorization: `Basic ${auth}` } });
}
function closeType(object: string) {
  const t = CLOSE_TYPES[object];
  if (!t) throw new ProviderError(`Close sync supports contacts and companies (leads), not "${object}"`);
  return t;
}
function closeRecord(r: any): CrmRecord {
  return { id: String(r.id), properties: compact({ ...r, email: r.emails?.[0]?.email, phone: r.phones?.[0]?.phone }), updatedAt: r.date_updated };
}

// Close's API takes arrays of emails/phones/urls; Loam passes single values and new ones are merged in.
function closeContactBody(props: Record<string, any>, existing?: CrmRecord | null) {
  const out: Record<string, any> = {};
  const merge = (key: 'emails' | 'phones' | 'urls', field: 'email' | 'phone' | 'url', value: string, type: string) => {
    const list: any[] = Array.isArray(existing?.properties?.[key]) ? existing!.properties[key].map((x: any) => ({ [field]: x[field], type: x.type })) : [];
    if (!list.some((x) => String(x[field] ?? '').toLowerCase() === value.toLowerCase())) list.push({ [field]: value, type });
    out[key] = list;
  };
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'email') merge('emails', 'email', String(v).trim(), 'office');
    else if (k === 'phone') merge('phones', 'phone', String(v).trim(), 'office');
    else if (k === 'url' || k === 'linkedin_url') merge('urls', 'url', String(v).trim(), 'url');
    else if (k !== 'company') out[k] = v;
  }
  return out;
}

async function closeSearch(ctx: ProviderCtx, type: 'contact' | 'lead', filter: any | null, opts: { cursor?: string | null; limit: number; sortField?: string }) {
  const queries: any[] = [{ type: 'object_type', object_type: type }];
  if (filter) queries.push(filter);
  return close(ctx, '/api/v1/data/search/', {
    method: 'POST',
    body: {
      query: { type: 'and', queries },
      _fields: { [type]: CLOSE_FIELDS[type] },
      _limit: opts.limit,
      ...(opts.sortField ? { sort: [{ direction: 'asc', field: { type: 'regular_field', object_type: type, field_name: opts.sortField } }] } : {}),
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
    },
  });
}

const closeCrm: CrmAdapter = {
  objects: ['contacts', 'companies'],
  async listFields(ctx, object) {
    const type = closeType(object);
    const res = await close(ctx, `/api/v1/custom_field/${type}/`);
    return [...CLOSE_BUILTIN[type], ...(res?.data ?? []).map((f: any) => ({ key: `custom.${f.id}`, label: f.name || f.id, type: f.type }))];
  },
  async list(ctx, object, opts) {
    const type = closeType(object);
    // Advanced Filtering cursors expire after ~30s, so sync loops must page without long pauses.
    const filter = opts.updatedSince
      ? {
          type: 'field_condition',
          field: { type: 'regular_field', object_type: type, field_name: 'date_updated' },
          condition: { type: 'moment_range', on_or_after: { type: 'fixed_utc', value: isoDate(opts.updatedSince).toISOString() } },
        }
      : null;
    const res = await closeSearch(ctx, type, filter, { cursor: opts.cursor, limit: clamp(opts.limit, 1, 200, 100), sortField: opts.updatedSince ? 'date_updated' : 'date_created' });
    return { records: (res?.data ?? []).map(closeRecord), cursor: res?.cursor ?? null };
  },
  async find(ctx, object, by) {
    const type = closeType(object);
    const value = by.value.trim();
    const text = (objectType: string, field: string) => ({
      type: 'field_condition',
      field: { type: 'regular_field', object_type: objectType, field_name: field },
      condition: { type: 'text', mode: 'full_words', value },
    });
    const isEmail = type === 'contact' && by.field === 'email';
    const filter = isEmail ? { type: 'has_related', this_object_type: 'contact', related_object_type: 'contact_email', related_query: text('contact_email', 'email') } : text(type, by.field);
    const res = await closeSearch(ctx, type, filter, { limit: 25 });
    const want = value.toLowerCase();
    // Text conditions match words, not whole values; confirm the exact value.
    const hit = (res?.data ?? []).find((r: any) =>
      isEmail ? (r.emails ?? []).some((e: any) => String(e?.email ?? '').toLowerCase() === want) : String(r?.[by.field] ?? '').trim().toLowerCase() === want,
    );
    return hit ? closeRecord(hit) : null;
  },
  async upsert(ctx, object, match, properties) {
    const type = closeType(object);
    const existing = match ? await closeCrm.find(ctx, object, match) : null;
    const props = { ...(match && properties[match.field] === undefined ? { [match.field]: match.value } : {}), ...properties };
    if (type === 'lead') {
      if (existing) {
        await close(ctx, `/api/v1/lead/${encodeURIComponent(existing.id)}/`, { method: 'PUT', body: props });
        return { id: existing.id, created: false };
      }
      const res = await close(ctx, '/api/v1/lead/', { method: 'POST', body: props });
      if (!res?.id) throw new ProviderError('Close did not return an id for the created lead');
      return { id: String(res.id), created: true };
    }
    if (existing) {
      await close(ctx, `/api/v1/contact/${encodeURIComponent(existing.id)}/`, { method: 'PUT', body: closeContactBody(props, existing) });
      return { id: existing.id, created: false };
    }
    const contact = closeContactBody(props);
    if (props.lead_id) {
      const res = await close(ctx, '/api/v1/contact/', { method: 'POST', body: contact });
      if (!res?.id) throw new ProviderError('Close did not return an id for the created contact');
      return { id: String(res.id), created: true };
    }
    // Every Close contact belongs to a lead; without lead_id, create the lead (named after the company) with the contact.
    const leadName = str(props.company) ?? str(contact.name) ?? str(props.email);
    const res = await close(ctx, '/api/v1/lead/', { method: 'POST', body: { name: leadName, contacts: [contact] } });
    const id = res?.contacts?.[0]?.id;
    if (!id) throw new ProviderError('Close did not return the created contact');
    return { id: String(id), created: true };
  },
};

const closeProvider: ProviderDef = {
  id: 'close',
  name: 'Close',
  categories: ['crm'],
  description: 'Sync leads and contacts with Close; create or update them from tables.',
  website: 'https://www.close.com',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true, help: 'Settings > Developer > API keys.' }], docsUrl: 'https://developer.close.com/api/overview/api-key-authentication' },
  rateLimit: { perMinute: 120, concurrency: 4 },
  notes: NOTES,
  crm: closeCrm,
  operations: crmOps({
    name: 'Close',
    crm: closeCrm,
    emailField: 'email',
    contactProps: (i) => ({ name: fullName(i), title: str(i.job_title), email: str(i.email), phone: str(i.phone), url: str(i.linkedin_url), company: str(i.company_name) }),
    // Close leads carry a website URL but no searchable domain field, so companies match by lead name.
    companyMatch: (i) => (str(i.name) ? { field: 'name', value: str(i.name)! } : null),
    companyProps: (i) => ({ name: str(i.name), url: toDomain(i.domain) ? `https://${toDomain(i.domain)}` : undefined }),
  }),
  async test(ctx) {
    const res = await close(ctx, '/api/v1/me/');
    const who = [res?.first_name, res?.last_name].filter(Boolean).join(' ');
    return { ok: true, detail: who ? `Close connected as ${who}` : 'Close API key accepted' };
  },
};

export const crmProviders: ProviderDef[] = [hubspotProvider, salesforceProvider, pipedriveProvider, closeProvider];
