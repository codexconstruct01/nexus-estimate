// Data warehouses: Snowflake (SQL API v2), BigQuery (REST v2 with a service-account JWT), Databricks (SQL Statement Execution).
import { createSign, randomUUID } from 'node:crypto';
import type { ProviderDef, ProviderCtx, WarehouseAdapter, OperationDef } from './types.ts';
import { httpJson, apiBase, found, notFound, compact, ProviderError } from './types.ts';

const NOTES = 'Implemented from vendor API docs; not yet exercised against the live API.';
const MAX_POLL_MS = 120_000;
const MAX_INSERT_ROWS = 10_000;

function secretOf(ctx: ProviderCtx, provider: string, ...keys: string[]): string {
  for (const k of keys) {
    const v = ctx.secret?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  throw new ProviderError(`${provider} credential is missing "${keys[0]}"`);
}
const opt = (ctx: ProviderCtx, key: string) => (typeof ctx.secret?.[key] === 'string' && ctx.secret[key].trim() ? ctx.secret[key].trim() : undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Identifiers: simple names stay unquoted (so Snowflake's case folding still applies); anything else is quoted.
function quoteIdent(part: string, q: '"' | '`', simple: RegExp) {
  if (!part || /[\u0000-\u001f]/.test(part)) throw new ProviderError(`Invalid identifier "${part}"`);
  return simple.test(part) ? part : `${q}${part.split(q).join(q + q)}${q}`;
}
function tableRef(name: unknown, q: '"' | '`', simple: RegExp) {
  const raw = typeof name === 'string' ? name.trim() : '';
  const parts = raw.split('.');
  if (!raw || parts.length > 3 || parts.some((p) => !p)) throw new ProviderError(`Invalid table name "${raw}" (use table, schema.table or database.schema.table)`);
  return parts.map((p) => quoteIdent(p.length > 1 && p.startsWith(q) && p.endsWith(q) ? p.slice(1, -1) : p, q, simple)).join('.');
}

function asRows(v: unknown): Record<string, any>[] {
  let rows = v;
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows);
    } catch {
      throw new ProviderError('Rows must be JSON: an object or an array of objects');
    }
  }
  if (rows && typeof rows === 'object' && !Array.isArray(rows)) rows = [rows];
  if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) throw new ProviderError('Rows must be an object or an array of objects');
  if (rows.length > MAX_INSERT_ROWS) throw new ProviderError(`At most ${MAX_INSERT_ROWS} rows can be inserted per call`);
  return rows as Record<string, any>[];
}
function columnsOf(rows: Record<string, any>[]) {
  const cols: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  if (!cols.length) throw new ProviderError('Rows have no columns');
  return cols;
}
const cell = (v: unknown) => (v === undefined || v === null ? null : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : v);
function chunks<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

function warehouseOps(name: string, adapter: WarehouseAdapter): OperationDef[] {
  return [
    {
      id: 'run_query',
      label: `Run ${name} query`,
      description: `Run a SQL statement in ${name} and return the rows (first 1,000 in the cell).`,
      kind: 'action',
      inputs: [{ key: 'sql', label: 'SQL', required: true }],
      outputs: [
        { key: 'columns', label: 'Columns', type: 'array' },
        { key: 'rows', label: 'Rows', type: 'json' },
        { key: 'row_count', label: 'Row count', type: 'number' },
      ],
      credits: 0,
      async run(input, ctx) {
        const r = await adapter.query(ctx, String(input.sql));
        const rows = r.rows.slice(0, 1000).map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
        const data = { columns: r.columns, rows, row_count: r.rows.length };
        return r.rows.length ? found(data) : notFound(data);
      },
    },
    {
      id: 'insert_rows',
      label: `Insert rows into ${name}`,
      description: `Insert one row (object) or many rows (array of objects) into a ${name} table; keys are column names.`,
      kind: 'action',
      inputs: [
        { key: 'table', label: 'Table', required: true },
        { key: 'rows', label: 'Rows', type: 'json', required: true },
      ],
      outputs: [{ key: 'inserted', label: 'Rows inserted', type: 'number' }],
      credits: 0,
      async run(input, ctx) {
        const r = await adapter.insertRows(ctx, String(input.table), asRows(input.rows));
        return found({ inserted: r.inserted });
      },
    },
  ];
}

// ---------------------------------------------------------------- Snowflake

const SNOWFLAKE_SIMPLE = /^[A-Za-z_][A-Za-z0-9_$]*$/;

function snowflakeConn(ctx: ProviderCtx) {
  const account = secretOf(ctx, 'Snowflake', 'account')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\.snowflakecomputing\.com.*$/, '');
  if (!/^[a-z0-9][a-z0-9_.-]*$/.test(account)) throw new ProviderError('Snowflake account identifier should look like "myorg-myaccount"');
  return {
    // Underscores in account names are written as hyphens in hostnames.
    host: apiBase(ctx, `https://${account.replace(/_/g, '-')}.snowflakecomputing.com`),
    headers: {
      authorization: `Bearer ${secretOf(ctx, 'Snowflake', 'token', 'api_key')}`,
      'x-snowflake-authorization-token-type': 'PROGRAMMATIC_ACCESS_TOKEN',
      'user-agent': 'Loam/0.1',
    },
  };
}

async function snowflakeExec(ctx: ProviderCtx, statement: string, bindings?: Record<string, { type: string; value: string | null }>) {
  const { host, headers } = snowflakeConn(ctx);
  let res = await httpJson(`${host}/api/v2/statements`, {
    method: 'POST',
    query: { requestId: randomUUID() },
    headers,
    body: compact({ statement, timeout: 60, database: opt(ctx, 'database'), schema: opt(ctx, 'schema'), warehouse: opt(ctx, 'warehouse'), role: opt(ctx, 'role'), bindings }),
  });
  const started = Date.now();
  // 202 responses carry only a handle (code 333334) until the statement finishes.
  while (res && !res.resultSetMetaData && res.statementHandle) {
    if (Date.now() - started > MAX_POLL_MS) throw new ProviderError('Snowflake statement did not finish within 120s', { retryable: true });
    await sleep(1000);
    res = await httpJson(`${host}/api/v2/statements/${encodeURIComponent(res.statementHandle)}`, { headers });
  }
  return { res, host, headers };
}

function snowflakeCell(v: any, t: any) {
  if (v === null || v === undefined) return null;
  const type = String(t?.type ?? '').toLowerCase();
  if (type === 'fixed' || type === 'real') {
    const n = Number(v);
    return Number.isFinite(n) && (type === 'real' || t?.scale || Number.isSafeInteger(n)) ? n : v;
  }
  if (type === 'boolean') return v === true || v === 'true' || v === '1';
  return v;
}

function snowflakeBinding(v: unknown) {
  const c = cell(v);
  if (c === null) return { type: 'TEXT', value: null };
  if (typeof c === 'boolean') return { type: 'BOOLEAN', value: String(c) };
  if (typeof c === 'number') return { type: Number.isInteger(c) ? 'FIXED' : 'REAL', value: String(c) };
  return { type: 'TEXT', value: String(c) };
}

const snowflakeWarehouse: WarehouseAdapter = {
  async query(ctx, sql) {
    const { res, host, headers } = await snowflakeExec(ctx, sql);
    const meta = res?.resultSetMetaData ?? {};
    const types: any[] = meta.rowType ?? [];
    let rows: any[][] = res?.data ?? [];
    const partitions: any[] = meta.partitionInfo ?? [];
    for (let i = 1; i < Math.min(partitions.length, 50); i++) {
      const p = await httpJson(`${host}/api/v2/statements/${encodeURIComponent(res.statementHandle)}`, { query: { partition: i }, headers });
      rows = rows.concat(p?.data ?? []);
    }
    return { columns: types.map((t) => String(t.name)), rows: rows.map((r) => r.map((v, i) => snowflakeCell(v, types[i]))) };
  },
  async insertRows(ctx, table, rows) {
    if (!rows.length) return { inserted: 0 };
    const target = tableRef(table, '"', SNOWFLAKE_SIMPLE);
    const cols = columnsOf(rows);
    const colSql = cols.map((c) => quoteIdent(c, '"', SNOWFLAKE_SIMPLE)).join(', ');
    let inserted = 0;
    for (const batch of chunks(rows, Math.max(1, Math.min(500, Math.floor(5000 / cols.length))))) {
      const bindings: Record<string, { type: string; value: string | null }> = {};
      let n = 0;
      const values = batch.map((r) => `(${cols.map((c) => {
        bindings[String(++n)] = snowflakeBinding(r[c]);
        return '?';
      }).join(', ')})`);
      const { res } = await snowflakeExec(ctx, `INSERT INTO ${target} (${colSql}) VALUES ${values.join(', ')}`, bindings);
      const count = Number(res?.stats?.numRowsInserted ?? res?.data?.[0]?.[0]);
      inserted += Number.isFinite(count) ? count : batch.length;
    }
    return { inserted };
  },
};

const snowflakeProvider: ProviderDef = {
  id: 'snowflake',
  name: 'Snowflake',
  categories: ['warehouse'],
  description: 'Query Snowflake and write enriched rows back through the SQL API.',
  website: 'https://www.snowflake.com',
  auth: {
    type: 'custom',
    fields: [
      { key: 'account', label: 'Account identifier', placeholder: 'myorg-myaccount' },
      { key: 'token', label: 'Programmatic access token', secret: true },
      { key: 'warehouse', label: 'Warehouse', optional: true },
      { key: 'database', label: 'Database', optional: true },
      { key: 'schema', label: 'Schema', optional: true },
      { key: 'role', label: 'Role', optional: true },
    ],
    docsUrl: 'https://docs.snowflake.com/en/developer-guide/sql-api/authenticating',
  },
  rateLimit: { perMinute: 60, concurrency: 4 },
  notes: NOTES,
  warehouse: snowflakeWarehouse,
  operations: warehouseOps('Snowflake', snowflakeWarehouse),
  async test(ctx) {
    // Context functions run in the cloud services layer, so this does not resume a warehouse.
    const r = await snowflakeWarehouse.query(ctx, 'SELECT CURRENT_USER(), CURRENT_ROLE()');
    const [user, role] = r.rows[0] ?? [];
    return { ok: true, detail: user ? `Snowflake connected as ${user}${role ? ` (role ${role})` : ''}` : 'Snowflake connected' };
  },
};

// ---------------------------------------------------------------- BigQuery

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const BQ_SCOPE = 'https://www.googleapis.com/auth/bigquery';
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

function bqConfig(ctx: ProviderCtx) {
  let sa: any;
  try {
    sa = JSON.parse(secretOf(ctx, 'BigQuery', 'service_account_json'));
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError('BigQuery service account key is not valid JSON');
  }
  if (!sa?.client_email || !sa?.private_key) throw new ProviderError('BigQuery service account key is missing client_email or private_key');
  const project = opt(ctx, 'project_id') ?? sa.project_id;
  if (!project) throw new ProviderError('BigQuery project ID is not set');
  return { sa, project: String(project), location: opt(ctx, 'location'), dataset: opt(ctx, 'dataset') };
}

// Service-account OAuth: an RS256-signed JWT assertion exchanged for an access token (RFC 7523).
export async function googleServiceToken(ctx: ProviderCtx, sa: { client_email: string; private_key: string; private_key_id?: string }, scope: string) {
  const tokenBase = apiBase(ctx, 'https://oauth2.googleapis.com');
  const cacheKey = `${tokenBase}|${sa.client_email}|${scope}`;
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
  const iat = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT', ...(sa.private_key_id ? { kid: sa.private_key_id } : {}) })}.${enc({ iss: sa.client_email, scope, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600 })}`;
  let signature: string;
  try {
    signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  } catch {
    throw new ProviderError('Service account private_key could not be used to sign (expected a PEM RSA key)', { status: 401 });
  }
  let res: any;
  try {
    res = await httpJson(`${tokenBase}/token`, { method: 'POST', form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` } });
  } catch (e) {
    // invalid_grant / unauthorized_client come back as 400: the key is revoked, disabled or wrong.
    if (e instanceof ProviderError && e.status === 400) throw new ProviderError(`Google rejected the service account: ${e.message}`, { status: 401 });
    throw e;
  }
  if (!res?.access_token) throw new ProviderError('Google token endpoint returned no access token', { status: 401 });
  tokenCache.set(cacheKey, { token: res.access_token, expiresAt: Date.now() + (Number(res.expires_in) || 3600) * 1000 });
  return res.access_token as string;
}

async function bq(ctx: ProviderCtx, path: string, opts: { method?: string; body?: unknown; query?: Record<string, any> } = {}) {
  const { sa } = bqConfig(ctx);
  const token = await googleServiceToken(ctx, sa, BQ_SCOPE);
  return httpJson(`${apiBase(ctx, 'https://bigquery.googleapis.com')}/bigquery/v2${path}`, { ...opts, headers: { authorization: `Bearer ${token}` } });
}

function bqCell(v: any, field: any): any {
  if (v === null || v === undefined) return null;
  if (field?.mode === 'REPEATED') return Array.isArray(v) ? v.map((x) => bqCell(x?.v, { ...field, mode: 'NULLABLE' })) : [];
  const type = String(field?.type ?? '').toUpperCase();
  if (type === 'RECORD' || type === 'STRUCT') return Object.fromEntries((field.fields ?? []).map((f: any, i: number) => [f.name, bqCell(v?.f?.[i]?.v, f)]));
  if (type === 'INTEGER' || type === 'INT64') {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v;
  }
  if (type === 'FLOAT' || type === 'FLOAT64') return Number(v);
  if (type === 'BOOLEAN' || type === 'BOOL') return v === true || v === 'true';
  if (type === 'TIMESTAMP') {
    const n = Number(v);
    return Number.isFinite(n) ? new Date(n * 1000).toISOString() : v;
  }
  return v;
}

const BQ_PART = /^[A-Za-z0-9_-]+$/;

const bigqueryWarehouse: WarehouseAdapter = {
  async query(ctx, sql) {
    const { project, location } = bqConfig(ctx);
    const p = encodeURIComponent(project);
    let res = await bq(ctx, `/projects/${p}/queries`, { method: 'POST', body: compact({ query: sql, useLegacySql: false, timeoutMs: 30_000, maxResults: 10_000, location }) });
    const started = Date.now();
    const job = () => `/projects/${p}/queries/${encodeURIComponent(res.jobReference?.jobId ?? '')}`;
    while (!res?.jobComplete) {
      if (!res?.jobReference?.jobId) throw new ProviderError('BigQuery returned no job reference');
      if (Date.now() - started > MAX_POLL_MS) throw new ProviderError('BigQuery query did not finish within 120s', { retryable: true });
      res = await bq(ctx, job(), { query: { location: res.jobReference.location ?? location, timeoutMs: 10_000, maxResults: 10_000 } });
    }
    const fields: any[] = res.schema?.fields ?? [];
    const rows: any[][] = (res.rows ?? []).map((r: any) => (r.f ?? []).map((c: any, i: number) => bqCell(c?.v, fields[i])));
    let pageToken = res.pageToken;
    while (pageToken && rows.length < 100_000) {
      const page = await bq(ctx, job(), { query: { location: res.jobReference?.location ?? location, pageToken, maxResults: 10_000 } });
      for (const r of page?.rows ?? []) rows.push((r.f ?? []).map((c: any, i: number) => bqCell(c?.v, fields[i])));
      pageToken = page?.pageToken;
    }
    return { columns: fields.map((f) => String(f.name)), rows };
  },
  async insertRows(ctx, table, rows) {
    if (!rows.length) return { inserted: 0 };
    const { project, dataset } = bqConfig(ctx);
    const parts = String(table).trim().split('.');
    const [proj, ds, tbl] = parts.length === 3 ? parts : parts.length === 2 ? [project, parts[0], parts[1]] : [project, dataset, parts[0]];
    if (!ds) throw new ProviderError('BigQuery table must be dataset.table (or set a default dataset on the connection)');
    if (![ds, tbl].every((x) => x && BQ_PART.test(x)) || !/^[a-z0-9:.-]+$/i.test(proj)) throw new ProviderError(`Invalid BigQuery table "${table}"`);
    let inserted = 0;
    for (const [n, batch] of chunks(rows, 500).entries()) {
      const res = await bq(ctx, `/projects/${encodeURIComponent(proj)}/datasets/${encodeURIComponent(ds)}/tables/${encodeURIComponent(tbl)}/insertAll`, {
        method: 'POST',
        body: { skipInvalidRows: false, ignoreUnknownValues: false, rows: batch.map((r) => ({ json: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cell(v)])) })) },
      });
      const errors: any[] = res?.insertErrors ?? [];
      if (errors.length) {
        const first = errors.flatMap((e) => e?.errors ?? []).find((e: any) => e?.reason !== 'stopped') ?? errors[0]?.errors?.[0];
        throw new ProviderError(`BigQuery rejected rows in batch ${n + 1} (${inserted} rows inserted before it): ${first?.message ?? first?.reason ?? 'invalid row'}`);
      }
      inserted += batch.length;
    }
    return { inserted };
  },
};

const bigqueryProvider: ProviderDef = {
  id: 'bigquery',
  name: 'BigQuery',
  categories: ['warehouse'],
  description: 'Query BigQuery and stream enriched rows into tables with a service account.',
  website: 'https://cloud.google.com/bigquery',
  auth: {
    type: 'custom',
    fields: [
      { key: 'service_account_json', label: 'Service account key (JSON)', secret: true, help: 'Roles: BigQuery Job User plus Data Editor on the target datasets.' },
      { key: 'project_id', label: 'Project ID', optional: true, help: 'Defaults to the project in the key.' },
      { key: 'location', label: 'Location', optional: true, placeholder: 'US' },
      { key: 'dataset', label: 'Default dataset', optional: true },
    ],
    docsUrl: 'https://cloud.google.com/bigquery/docs/reference/rest',
  },
  rateLimit: { perMinute: 60, concurrency: 4 },
  notes: NOTES,
  warehouse: bigqueryWarehouse,
  operations: warehouseOps('BigQuery', bigqueryWarehouse),
  async test(ctx) {
    const { project, sa } = bqConfig(ctx);
    const res = await bq(ctx, `/projects/${encodeURIComponent(project)}/datasets`, { query: { maxResults: 1 } });
    return { ok: true, detail: `BigQuery connected to ${project} as ${sa.client_email}`, meta: { datasetsVisible: Array.isArray(res?.datasets) && res.datasets.length > 0 } };
  },
};

// ---------------------------------------------------------------- Databricks

const DATABRICKS_HOSTS = ['.cloud.databricks.com', '.gcp.databricks.com', '.azuredatabricks.net', '.databricks.us', '.cloud.databricks.us', '.databricks.azure.us', '.databricks.azure.cn', '.cloud.databricks.mil'];
const DATABRICKS_SIMPLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function databricksConn(ctx: ProviderCtx) {
  const raw = secretOf(ctx, 'Databricks', 'host');
  let u: URL;
  try {
    u = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    throw new ProviderError('Databricks workspace URL is not valid');
  }
  // The workspace host is stored with the credential, so only Databricks domains are accepted.
  if (!apiBase(ctx, '') && (u.protocol !== 'https:' || !DATABRICKS_HOSTS.some((h) => u.hostname.endsWith(h)))) {
    throw new ProviderError('Databricks workspace URL must be an https Databricks host (e.g. https://dbc-1234.cloud.databricks.com)');
  }
  return {
    host: apiBase(ctx, u.origin),
    headers: { authorization: `Bearer ${secretOf(ctx, 'Databricks', 'token', 'api_key')}` },
    warehouseId: secretOf(ctx, 'Databricks', 'warehouse_id'),
  };
}

async function databricksExec(ctx: ProviderCtx, statement: string, parameters?: { name: string; value?: string; type: string }[]) {
  const { host, headers, warehouseId } = databricksConn(ctx);
  let res = await httpJson(`${host}/api/2.0/sql/statements`, {
    method: 'POST',
    headers,
    body: compact({ statement, warehouse_id: warehouseId, catalog: opt(ctx, 'catalog'), schema: opt(ctx, 'schema'), parameters, wait_timeout: '30s', on_wait_timeout: 'CONTINUE', disposition: 'INLINE', format: 'JSON_ARRAY' }),
  });
  const started = Date.now();
  while (['PENDING', 'RUNNING'].includes(res?.status?.state)) {
    if (Date.now() - started > MAX_POLL_MS) throw new ProviderError('Databricks statement did not finish within 120s', { retryable: true });
    await sleep(1500);
    res = await httpJson(`${host}/api/2.0/sql/statements/${encodeURIComponent(res.statement_id)}`, { headers });
  }
  if (res?.status?.state !== 'SUCCEEDED') throw new ProviderError(`Databricks statement ${String(res?.status?.state ?? 'failed').toLowerCase()}: ${res?.status?.error?.message ?? 'no details'}`);
  return { res, host, headers };
}

const DB_INT = ['INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'LONG', 'SHORT', 'BYTE'];
const DB_NUM = ['DOUBLE', 'FLOAT', 'DECIMAL'];
function databricksCell(v: any, col: any) {
  if (v === null || v === undefined) return null;
  const t = String(col?.type_name ?? '').toUpperCase();
  if (DB_INT.includes(t)) {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v;
  }
  if (DB_NUM.includes(t)) return Number(v);
  if (t === 'BOOLEAN') return v === true || v === 'true';
  return v;
}
function databricksParam(name: string, v: unknown) {
  const c = cell(v);
  if (c === null) return { name, type: 'STRING' };
  if (typeof c === 'boolean') return { name, value: String(c), type: 'BOOLEAN' };
  if (typeof c === 'number') return { name, value: String(c), type: Number.isInteger(c) ? 'BIGINT' : 'DOUBLE' };
  return { name, value: String(c), type: 'STRING' };
}

const databricksWarehouse: WarehouseAdapter = {
  async query(ctx, sql) {
    const { res, host, headers } = await databricksExec(ctx, sql);
    const cols: any[] = res?.manifest?.schema?.columns ?? [];
    let rows: any[][] = res?.result?.data_array ?? [];
    let next = res?.result?.next_chunk_index;
    while (next != null && rows.length < 100_000) {
      const chunk = await httpJson(`${host}/api/2.0/sql/statements/${encodeURIComponent(res.statement_id)}/result/chunks/${encodeURIComponent(String(next))}`, { headers });
      rows = rows.concat(chunk?.data_array ?? []);
      next = chunk?.next_chunk_index;
    }
    return { columns: cols.map((c) => String(c.name)), rows: rows.map((r) => r.map((v, i) => databricksCell(v, cols[i]))) };
  },
  async insertRows(ctx, table, rows) {
    if (!rows.length) return { inserted: 0 };
    const target = tableRef(table, '`', DATABRICKS_SIMPLE);
    const cols = columnsOf(rows);
    const colSql = cols.map((c) => quoteIdent(c, '`', DATABRICKS_SIMPLE)).join(', ');
    let inserted = 0;
    for (const batch of chunks(rows, Math.max(1, Math.min(200, Math.floor(2000 / cols.length))))) {
      const params: { name: string; value?: string; type: string }[] = [];
      const values = batch.map((r) => `(${cols.map((c) => {
        const name = `p${params.length}`;
        params.push(databricksParam(name, r[c]));
        return `:${name}`;
      }).join(', ')})`);
      const { res } = await databricksExec(ctx, `INSERT INTO ${target} (${colSql}) VALUES ${values.join(', ')}`, params);
      const count = Number(res?.result?.data_array?.[0]?.[0]);
      inserted += Number.isFinite(count) ? count : batch.length;
    }
    return { inserted };
  },
};

const databricksProvider: ProviderDef = {
  id: 'databricks',
  name: 'Databricks',
  categories: ['warehouse'],
  description: 'Query a Databricks SQL warehouse and write enriched rows back.',
  website: 'https://www.databricks.com',
  auth: {
    type: 'custom',
    fields: [
      { key: 'host', label: 'Workspace URL', placeholder: 'https://dbc-1234abcd-5678.cloud.databricks.com' },
      { key: 'token', label: 'Personal access token', secret: true },
      { key: 'warehouse_id', label: 'SQL warehouse ID' },
      { key: 'catalog', label: 'Catalog', optional: true },
      { key: 'schema', label: 'Schema', optional: true },
    ],
    docsUrl: 'https://docs.databricks.com/api/workspace/statementexecution',
  },
  rateLimit: { perMinute: 60, concurrency: 4 },
  notes: NOTES,
  warehouse: databricksWarehouse,
  operations: warehouseOps('Databricks', databricksWarehouse),
  async test(ctx) {
    // Reading the warehouse definition checks the token without starting compute.
    const { host, headers, warehouseId } = databricksConn(ctx);
    const res = await httpJson(`${host}/api/2.0/sql/warehouses/${encodeURIComponent(warehouseId)}`, { headers });
    return { ok: true, detail: `Databricks connected to warehouse ${res?.name ?? warehouseId} (${String(res?.state ?? 'unknown').toLowerCase()})` };
  },
};

export const warehouseProviders: ProviderDef[] = [snowflakeProvider, bigqueryProvider, databricksProvider];
