// Ad-network audiences: Meta custom audiences, LinkedIn DMP segments, Google Ads Customer Match.
// Identifiers are normalized and SHA-256 hashed here; raw emails and phones never leave Loam.
import { createHash } from 'node:crypto';
import type { ProviderDef, ProviderCtx, AdsAdapter } from './types.ts';
import { apiBase, httpJson, ProviderError, ProviderRateLimited } from './types.ts';
import { config } from '../config.ts';

const NOTES = 'Implemented from vendor API docs; not yet exercised against the live API.';

type Member = { email?: string; phone?: string; first_name?: string; last_name?: string; company?: string };

function secretOf(ctx: ProviderCtx, provider: string, ...keys: string[]): string {
  for (const k of keys) {
    const v = ctx.secret?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  throw new ProviderError(`${provider} credential is missing "${keys[0]}"`);
}
const opt = (ctx: ProviderCtx, key: string) => (typeof ctx.secret?.[key] === 'string' && ctx.secret[key].trim() ? ctx.secret[key].trim() : undefined);

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export function normalizeEmail(email: unknown): string | null {
  if (typeof email !== 'string') return null;
  const v = email.trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
}

// Digits with country code and no "+" (Meta's format). Numbers without a country code get the connection default.
export function normalizePhoneDigits(phone: unknown, defaultCountryCode?: string): string | null {
  if (typeof phone !== 'string' && typeof phone !== 'number') return null;
  const raw = String(phone).trim();
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (raw.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  digits = digits.replace(/^0+/, '');
  const cc = defaultCountryCode?.replace(/\D/g, '');
  if (cc && !(digits.startsWith(cc) && digits.length > 10)) digits = cc + digits;
  return digits.length >= 7 ? digits : null;
}

// Meta FN/LN: lowercase letters only, no punctuation or spaces, UTF-8.
export const normalizeName = (name: unknown) => {
  if (typeof name !== 'string') return null;
  const v = name.normalize('NFC').trim().toLowerCase().replace(/[\p{P}\p{S}\s\d]/gu, '');
  return v || null;
};

// Raw HTTP for ad APIs whose errors or ids live outside the JSON body (Graph error codes, LinkedIn x-restli-id).
async function request(url: string, opts: { method?: string; headers?: Record<string, string>; body?: unknown; form?: Record<string, string>; query?: Record<string, any> } = {}) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  const headers: Record<string, string> = { accept: 'application/json', ...(opts.headers ?? {}) };
  let body: string | undefined;
  if (opts.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(opts.form).toString();
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60_000);
  let res: Response;
  try {
    res = await fetch(u, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, signal: ctl.signal });
  } catch (e: any) {
    throw new ProviderError(e?.name === 'AbortError' ? `Request to ${u.host} timed out` : `Request to ${u.host} failed: ${e?.cause?.code ?? e?.message}`, { retryable: true });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data, host: u.host };
}

function failFor(r: { status: number; headers: Headers; data: any; host: string }, message: string): never {
  if (r.status === 429) {
    const ra = Number(r.headers.get('retry-after'));
    throw new ProviderRateLimited(`${r.host} rate limited the request`, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 30_000);
  }
  throw new ProviderError(`${r.host} returned ${r.status}: ${message}`, { status: r.status });
}

// ---------------------------------------------------------------- Meta

const META_VERSION = 'v24.0';
const META_BATCH = 10_000;

function metaCheck(r: Awaited<ReturnType<typeof request>>) {
  const e = r.data?.error;
  if (r.status < 400 && !e) return r.data;
  const code = Number(e?.code);
  const msg = String(e?.message ?? JSON.stringify(r.data ?? '').slice(0, 300));
  // Graph signals throttling and bad tokens with error codes, often on HTTP 400.
  if ([4, 17, 32, 613, 80003].includes(code)) throw new ProviderRateLimited(`Meta rate limited the request: ${msg}`);
  if (code === 190 || code === 102) throw new ProviderError(`Meta rejected the access token: ${msg}`, { status: 401 });
  if (code === 10 || code === 200 || (code >= 200 && code < 300)) throw new ProviderError(`Meta permission error: ${msg}`, { status: 403 });
  return failFor(r, msg);
}

function metaConn(ctx: ProviderCtx) {
  const account = secretOf(ctx, 'Meta', 'ad_account_id').replace(/^act_/, '');
  if (!/^\d+$/.test(account)) throw new ProviderError('Meta ad account ID should be numeric (act_ prefix optional)');
  return {
    base: `${apiBase(ctx, 'https://graph.facebook.com')}/${META_VERSION}`,
    account: `act_${account}`,
    headers: { authorization: `Bearer ${secretOf(ctx, 'Meta', 'access_token', 'api_key')}` },
  };
}

export function metaRow(m: Member, defaultCountryCode?: string): string[] | null {
  const email = normalizeEmail(m.email);
  const phone = normalizePhoneDigits(m.phone ?? '', defaultCountryCode);
  if (!email && !phone) return null;
  const fn = normalizeName(m.first_name);
  const ln = normalizeName(m.last_name);
  return [email ? sha256(email) : '', phone ? sha256(phone) : '', fn ? sha256(fn) : '', ln ? sha256(ln) : ''];
}

const metaAds: AdsAdapter = {
  async listAudiences(ctx) {
    const { base, account, headers } = metaConn(ctx);
    const out: { id: string; name: string; size?: number | null }[] = [];
    let after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const data = metaCheck(await request(`${base}/${account}/customaudiences`, { headers, query: { fields: 'id,name,approximate_count_lower_bound,approximate_count_upper_bound', limit: 100, after } }));
      for (const a of data?.data ?? []) {
        const lo = Number(a.approximate_count_lower_bound);
        out.push({ id: String(a.id), name: String(a.name ?? ''), size: Number.isFinite(lo) && lo >= 0 ? lo : null });
      }
      after = data?.paging?.next ? data?.paging?.cursors?.after : undefined;
      if (!after) break;
    }
    return out;
  },
  async createAudience(ctx, name) {
    const { base, account, headers } = metaConn(ctx);
    const data = metaCheck(await request(`${base}/${account}/customaudiences`, {
      method: 'POST',
      headers,
      form: { name, subtype: 'CUSTOM', customer_file_source: 'USER_PROVIDED_ONLY', description: 'Synced from Loam' },
    }));
    if (!data?.id) throw new ProviderError('Meta did not return an audience id');
    return { id: String(data.id) };
  },
  async addMembers(ctx, audienceId, members) {
    if (!/^\d+$/.test(audienceId)) throw new ProviderError('Meta audience ID should be numeric');
    const { base, headers } = metaConn(ctx);
    const rows = members.map((m) => metaRow(m, opt(ctx, 'default_country_code'))).filter((r): r is string[] => !!r);
    if (!rows.length) return { accepted: 0 };
    const sessionId = Math.floor(Math.random() * 2 ** 48);
    const batches = Math.ceil(rows.length / META_BATCH);
    let accepted = 0;
    for (let i = 0; i < batches; i++) {
      const data = rows.slice(i * META_BATCH, (i + 1) * META_BATCH);
      const res = metaCheck(await request(`${base}/${audienceId}/users`, {
        method: 'POST',
        headers,
        form: {
          payload: JSON.stringify({ schema: ['EMAIL', 'PHONE', 'FN', 'LN'], data }),
          session: JSON.stringify({ session_id: sessionId, batch_seq: i + 1, last_batch_flag: i === batches - 1, estimated_num_total: rows.length }),
        },
      }));
      accepted += Math.max(0, Number(res?.num_received ?? data.length) - Number(res?.num_invalid_entries ?? 0));
    }
    return { accepted };
  },
};

const metaProvider: ProviderDef = {
  id: 'meta',
  name: 'Meta Ads',
  categories: ['ads'],
  description: 'Sync hashed contact lists to Meta (Facebook/Instagram) custom audiences.',
  website: 'https://www.facebook.com/business/ads',
  auth: {
    type: 'custom',
    fields: [
      { key: 'access_token', label: 'System user access token', secret: true, help: 'Needs ads_management on the ad account; the account must have accepted the Custom Audience terms.' },
      { key: 'ad_account_id', label: 'Ad account ID', placeholder: 'act_1234567890' },
      { key: 'default_country_code', label: 'Default phone country code', optional: true, placeholder: '1', help: 'Prefixed to phone numbers that have no country code.' },
    ],
    docsUrl: 'https://developers.facebook.com/docs/marketing-api/audiences/guides/custom-audiences',
  },
  rateLimit: { perMinute: 60, concurrency: 2 },
  notes: NOTES,
  operations: [],
  ads: metaAds,
  async test(ctx) {
    const { base, account, headers } = metaConn(ctx);
    const data = metaCheck(await request(`${base}/${account}`, { headers, query: { fields: 'name,account_status' } }));
    return { ok: true, detail: `Meta connected to ad account ${data?.name ?? account}` };
  },
};

// ---------------------------------------------------------------- LinkedIn

const LINKEDIN_VERSION = '202610';
const LINKEDIN_BATCH = 5000;

function linkedinConn(ctx: ProviderCtx) {
  const raw = secretOf(ctx, 'LinkedIn', 'ad_account_id').replace(/^urn:li:sponsoredAccount:/, '');
  if (!/^\d+$/.test(raw)) throw new ProviderError('LinkedIn ad account ID should be numeric');
  return {
    base: `${apiBase(ctx, 'https://api.linkedin.com')}/rest`,
    account: `urn:li:sponsoredAccount:${raw}`,
    headers: { authorization: `Bearer ${secretOf(ctx, 'LinkedIn', 'access_token', 'api_key')}`, 'linkedin-version': LINKEDIN_VERSION, 'x-restli-protocol-version': '2.0.0' },
  };
}
function linkedinCheck(r: Awaited<ReturnType<typeof request>>) {
  if (r.status < 400) return r.data;
  return failFor(r, String(r.data?.message ?? JSON.stringify(r.data ?? '').slice(0, 300)));
}

const linkedinAds: AdsAdapter = {
  async listAudiences(ctx) {
    const { base, account, headers } = linkedinConn(ctx);
    const out: { id: string; name: string; size?: number | null }[] = [];
    for (let start = 0; start < 1000; start += 100) {
      const data = linkedinCheck(await request(`${base}/dmpSegments`, { headers, query: { q: 'account', account, start, count: 100 } }));
      const els: any[] = data?.elements ?? [];
      for (const s of els) out.push({ id: String(s.id), name: String(s.name ?? ''), size: null });
      const total = Number(data?.paging?.total);
      if (els.length < 100 || (Number.isFinite(total) && start + 100 >= total)) break;
    }
    return out;
  },
  async createAudience(ctx, name) {
    const { base, account, headers } = linkedinConn(ctx);
    const r = await request(`${base}/dmpSegments`, {
      method: 'POST',
      headers,
      body: { name, sourcePlatform: 'DIRECT_API', account, type: 'USER', destinations: [{ destination: 'LINKEDIN' }] },
    });
    linkedinCheck(r);
    // The new segment id comes back in the x-restli-id header. LinkedIn asks for ~5s before users are added.
    const id = (r.headers.get('x-restli-id') ?? r.headers.get('x-linkedin-id') ?? '').split(':').pop();
    if (!id) throw new ProviderError('LinkedIn did not return the new segment id');
    return { id };
  },
  async addMembers(ctx, audienceId, members) {
    if (!/^\d+$/.test(audienceId)) throw new ProviderError('LinkedIn DMP segment ID should be numeric');
    const { base, headers } = linkedinConn(ctx);
    const elements = members
      .map((m) => {
        const email = normalizeEmail(m.email);
        const firstName = m.first_name?.trim().slice(0, 35);
        const lastName = m.last_name?.trim().slice(0, 35);
        if (!email && !(firstName && lastName)) return null;
        return {
          action: 'ADD',
          userIds: email ? [{ idType: 'SHA256_EMAIL', idValue: sha256(email) }] : [],
          ...(firstName ? { firstName } : {}),
          ...(lastName ? { lastName } : {}),
          ...(m.company?.trim() ? { company: m.company.trim().slice(0, 50) } : {}),
        };
      })
      .filter((e) => !!e);
    let accepted = 0;
    for (let i = 0; i < elements.length; i += LINKEDIN_BATCH) {
      const batch = elements.slice(i, i + LINKEDIN_BATCH);
      const data = linkedinCheck(await request(`${base}/dmpSegments/${audienceId}/users`, { method: 'POST', headers: { ...headers, 'x-restli-method': 'BATCH_CREATE' }, body: { elements: batch } }));
      const results: any[] = data?.elements ?? [];
      accepted += results.length ? results.filter((x) => Number(x?.status) >= 200 && Number(x?.status) < 300).length : batch.length;
    }
    return { accepted };
  },
};

const linkedinProvider: ProviderDef = {
  id: 'linkedin',
  name: 'LinkedIn Ads',
  categories: ['ads'],
  description: 'Stream hashed contacts into LinkedIn Matched Audiences (DMP segments).',
  website: 'https://business.linkedin.com/marketing-solutions/ads',
  auth: {
    type: 'custom',
    fields: [
      { key: 'access_token', label: 'Access token', secret: true, help: 'Member token with rw_dmp_segments (Audiences program); tokens expire after 60 days.' },
      { key: 'ad_account_id', label: 'Ad account ID', placeholder: '516848833' },
    ],
    docsUrl: 'https://learn.microsoft.com/en-us/linkedin/marketing/matched-audiences/create-and-manage-segments',
  },
  rateLimit: { perMinute: 60, concurrency: 2 },
  notes: NOTES,
  operations: [],
  ads: linkedinAds,
  async test(ctx) {
    const { base, account, headers } = linkedinConn(ctx);
    linkedinCheck(await request(`${base}/dmpSegments`, { headers, query: { q: 'account', account, count: 1 } }));
    return { ok: true, detail: `LinkedIn connected to ${account}` };
  },
};

// ---------------------------------------------------------------- Google Ads

const GOOGLE_ADS_VERSION = 'v26';
const GOOGLE_ADS_BATCH = 10_000;
const googleTokens = new Map<string, { token: string; expiresAt: number }>();

// Gmail ignores dots and +tags, so Customer Match expects them stripped for gmail.com/googlemail.com only.
export function normalizeGoogleEmail(email: unknown): string | null {
  const v = normalizeEmail(email);
  if (!v) return null;
  const [user, domain] = v.split('@');
  if (domain === 'gmail.com' || domain === 'googlemail.com') return `${user.split('+')[0].replace(/\./g, '')}@${domain}`;
  return v;
}

function googleAdsErrorMessage(data: any) {
  const detail = (data?.error?.details ?? []).flatMap((d: any) => d?.errors ?? []).map((e: any) => e?.message).filter(Boolean);
  return detail.length ? detail.join('; ') : String(data?.error?.message ?? JSON.stringify(data ?? '').slice(0, 300));
}

async function googleAccessToken(ctx: ProviderCtx) {
  const refresh = opt(ctx, 'refresh_token');
  if (!refresh) return secretOf(ctx, 'Google Ads', 'access_token');
  const clientId = opt(ctx, 'client_id') ?? config.oauth.google.clientId;
  const clientSecret = opt(ctx, 'client_secret') ?? config.oauth.google.clientSecret;
  if (!clientId || !clientSecret) throw new ProviderError('Google Ads needs an OAuth client ID and secret to use the refresh token');
  const tokenBase = apiBase(ctx, 'https://oauth2.googleapis.com');
  const cacheKey = `${tokenBase}|${sha256(refresh)}`;
  const hit = googleTokens.get(cacheKey);
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
  let res: any;
  try {
    res = await httpJson(`${tokenBase}/token`, { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId, client_secret: clientSecret } });
  } catch (e) {
    if (e instanceof ProviderError && e.status === 400) throw new ProviderError(`Google rejected the refresh token: ${e.message}`, { status: 401 });
    throw e;
  }
  if (!res?.access_token) throw new ProviderError('Google token endpoint returned no access token', { status: 401 });
  googleTokens.set(cacheKey, { token: res.access_token, expiresAt: Date.now() + (Number(res.expires_in) || 3600) * 1000 });
  return res.access_token as string;
}

async function googleAds(ctx: ProviderCtx, path: string, body?: unknown, method = 'POST') {
  const login = opt(ctx, 'login_customer_id')?.replace(/\D/g, '');
  const headers: Record<string, string> = {
    authorization: `Bearer ${await googleAccessToken(ctx)}`,
    'developer-token': secretOf(ctx, 'Google Ads', 'developer_token'),
    ...(login ? { 'login-customer-id': login } : {}),
  };
  const r = await request(`${apiBase(ctx, 'https://googleads.googleapis.com')}/${GOOGLE_ADS_VERSION}/${path}`, { method, headers, body });
  if (r.status < 400) return r.data;
  return failFor(r, googleAdsErrorMessage(r.data));
}

function googleCustomer(ctx: ProviderCtx) {
  const id = secretOf(ctx, 'Google Ads', 'customer_id').replace(/\D/g, '');
  if (!id) throw new ProviderError('Google Ads customer ID should be 10 digits (dashes optional)');
  return id;
}

const googleAdsAdapter: AdsAdapter = {
  async listAudiences(ctx) {
    const cid = googleCustomer(ctx);
    const out: { id: string; name: string; size?: number | null }[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const data = await googleAds(ctx, `customers/${cid}/googleAds:search`, {
        query: "SELECT user_list.id, user_list.name, user_list.size_for_search, user_list.size_for_display FROM user_list WHERE user_list.type = 'CRM_BASED'",
        ...(pageToken ? { pageToken } : {}),
      });
      for (const row of data?.results ?? []) {
        const ul = row.userList ?? {};
        const size = Number(ul.sizeForDisplay ?? ul.sizeForSearch);
        out.push({ id: String(ul.id ?? String(ul.resourceName ?? '').split('/').pop()), name: String(ul.name ?? ''), size: Number.isFinite(size) ? size : null });
      }
      pageToken = data?.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  },
  async createAudience(ctx, name) {
    const cid = googleCustomer(ctx);
    const data = await googleAds(ctx, `customers/${cid}/userLists:mutate`, {
      operations: [{ create: { name, description: 'Synced from Loam', membershipLifeSpan: 540, crmBasedUserList: { uploadKeyType: 'CONTACT_INFO', dataSourceType: 'FIRST_PARTY' } } }],
    });
    const resource = data?.results?.[0]?.resourceName;
    if (!resource) throw new ProviderError('Google Ads did not return the new user list');
    return { id: String(resource).split('/').pop()! };
  },
  async addMembers(ctx, audienceId, members) {
    const cid = googleCustomer(ctx);
    const listId = audienceId.split('/').pop()!;
    if (!/^\d+$/.test(listId)) throw new ProviderError('Google Ads user list ID should be numeric');
    const cc = opt(ctx, 'default_country_code');
    const operations = members
      .map((m) => {
        const ids: Record<string, string>[] = [];
        const email = normalizeGoogleEmail(m.email);
        if (email) ids.push({ hashedEmail: sha256(email) });
        const phone = normalizePhoneDigits(m.phone ?? '', cc);
        if (phone) ids.push({ hashedPhoneNumber: sha256(`+${phone}`) });
        return ids.length ? { create: { userIdentifiers: ids } } : null;
      })
      .filter((o) => !!o);
    if (!operations.length) return { accepted: 0 };
    // Consent is only asserted when the connection owner has declared it; Loam never defaults it to GRANTED.
    const consent = opt(ctx, 'consent_granted') === 'yes' ? { adUserData: 'GRANTED', adPersonalization: 'GRANTED' } : undefined;
    const job = await googleAds(ctx, `customers/${cid}/offlineUserDataJobs:create`, {
      job: { type: 'CUSTOMER_MATCH_USER_LIST', customerMatchUserListMetadata: { userList: `customers/${cid}/userLists/${listId}`, ...(consent ? { consent } : {}) } },
    });
    const jobName = job?.resourceName;
    if (!jobName) throw new ProviderError('Google Ads did not return the offline user data job');
    for (let i = 0; i < operations.length; i += GOOGLE_ADS_BATCH) {
      const res = await googleAds(ctx, `${jobName}:addOperations`, { enablePartialFailure: true, operations: operations.slice(i, i + GOOGLE_ADS_BATCH) });
      if (res?.partialFailureError) ctx.log(`Google Ads partial failure: ${res.partialFailureError.message ?? 'some identifiers were rejected'}`);
    }
    // Processing is asynchronous on Google's side (often hours); "accepted" counts identifiers queued in the job.
    await googleAds(ctx, `${jobName}:run`, {});
    return { accepted: operations.length };
  },
};

const googleAdsProvider: ProviderDef = {
  id: 'google_ads',
  name: 'Google Ads',
  categories: ['ads'],
  description: 'Upload hashed contacts to Google Ads Customer Match lists through offline user data jobs.',
  website: 'https://ads.google.com',
  auth: {
    type: 'custom',
    fields: [
      { key: 'developer_token', label: 'Developer token', secret: true },
      { key: 'customer_id', label: 'Customer ID', placeholder: '123-456-7890' },
      { key: 'login_customer_id', label: 'Manager (login) customer ID', optional: true },
      { key: 'refresh_token', label: 'OAuth refresh token', secret: true, optional: true, help: 'Uses GOOGLE_CLIENT_ID/SECRET unless a client ID and secret are set below.' },
      { key: 'client_id', label: 'OAuth client ID', optional: true },
      { key: 'client_secret', label: 'OAuth client secret', secret: true, optional: true },
      { key: 'access_token', label: 'Access token', secret: true, optional: true, help: 'Short-lived alternative to a refresh token.' },
      { key: 'default_country_code', label: 'Default phone country code', optional: true, placeholder: '1' },
      { key: 'consent_granted', label: 'EU user consent obtained ("yes")', optional: true, help: 'Set to yes only if ad_user_data and ad_personalization consent was collected for uploaded users.' },
    ],
    docsUrl: 'https://developers.google.com/google-ads/api/docs/remarketing/audience-segments/customer-match/get-started',
  },
  rateLimit: { perMinute: 60, concurrency: 2 },
  notes: `${NOTES} Since April 2026 Google only allows Customer Match through OfflineUserDataJobService for accounts with prior Customer Match activity; Google recommends the Data Manager API for new integrations.`,
  operations: [],
  ads: googleAdsAdapter,
  async test(ctx) {
    const data = await googleAds(ctx, 'customers:listAccessibleCustomers', undefined, 'GET');
    const cid = googleCustomer(ctx);
    const names: string[] = data?.resourceNames ?? [];
    const visible = names.some((n) => n.endsWith(`/${cid}`));
    return { ok: true, detail: visible ? `Google Ads connected; customer ${cid} is accessible` : `Google Ads token accepted (customer ${cid} may need a manager login customer ID)` };
  },
};

export const adsProviders: ProviderDef[] = [metaProvider, linkedinProvider, googleAdsProvider];
