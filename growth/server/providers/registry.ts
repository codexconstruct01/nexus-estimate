// Provider registry, credential resolution and the single call path for every provider operation. All rate
// limiting, accounting (provider_calls), data-credit charging and action metering happen here.
import { one, all, insert, newId, now, run, parseJson } from '../db/index.ts';
import { decryptJson, encryptJson } from '../lib/crypto.ts';
import { platformKey } from '../config.ts';
import { withProviderLimit } from '../lib/ratelimit.ts';
import { assertCanSpend, spend } from '../lib/credits.ts';
import type { ProviderDef, ProviderCtx, OperationDef, OpResult, SearchCapability, SearchFilters } from './types.ts';
import { ProviderUnavailable, ProviderError } from './types.ts';
import { publicProviders } from './public.ts';
import { aiProviders } from './ai.ts';
import { dataProviders } from './data.ts';
import { searchProviders } from './search.ts';
import { crmProviders } from './crm.ts';
import { messagingProviders } from './messaging.ts';
import { warehouseProviders } from './warehouse.ts';
import { adsProviders } from './ads.ts';
import { mailboxProviders } from './mailbox.ts';
import { buildCustomProvider } from './custom.ts';

const builtIns: ProviderDef[] = [
  ...publicProviders,
  ...mailboxProviders,
  ...dataProviders,
  ...searchProviders,
  ...aiProviders,
  ...crmProviders,
  ...messagingProviders,
  ...warehouseProviders,
  ...adsProviders,
];
const byId = new Map(builtIns.map((p) => [p.id, p]));

export function listProviders(): ProviderDef[] {
  return builtIns;
}

export function getProvider(id: string, workspaceId?: string): ProviderDef | undefined {
  if (byId.has(id)) return byId.get(id);
  if (id.startsWith('cpv_') && workspaceId) {
    const row = one<any>('SELECT * FROM custom_providers WHERE id = ? AND workspace_id = ?', id, workspaceId);
    if (row) return buildCustomProvider(row.id, row.name, parseJson<any>(row.definition, {}));
  }
  return undefined;
}

export function getOperation(providerId: string, opId: string, workspaceId?: string): { provider: ProviderDef; op: OperationDef } {
  const provider = getProvider(providerId, workspaceId);
  if (!provider) throw new ProviderError(`Unknown provider ${providerId}`);
  const op = provider.operations.find((o) => o.id === opId);
  if (!op) throw new ProviderError(`Provider ${provider.name} has no operation ${opId}`);
  return { provider, op };
}

export interface ResolvedCredential {
  secret: Record<string, string>;
  keySource: 'workspace' | 'platform' | 'none';
  credentialId: string | null;
  meta: Record<string, any>;
}

// Workspace admins can switch providers off ("enrichment enablement"); disabled providers behave as unavailable.
export function isDisabled(workspaceId: string, providerId: string) {
  const s = parseJson<any>(one<any>('SELECT settings FROM workspaces WHERE id = ?', workspaceId)?.settings, {});
  return Array.isArray(s.disabled_providers) && s.disabled_providers.includes(providerId);
}

export function resolveCredential(workspaceId: string, provider: ProviderDef, credentialId?: string | null): ResolvedCredential {
  if (isDisabled(workspaceId, provider.id)) throw new ProviderUnavailable(provider.id, `${provider.name} is disabled for this workspace by an admin (Settings → Provider access).`);
  if (provider.auth.type === 'none') return { secret: {}, keySource: 'none', credentialId: null, meta: {} };
  const row = credentialId
    ? one<any>('SELECT * FROM credentials WHERE id = ? AND workspace_id = ? AND provider = ?', credentialId, workspaceId, provider.id)
    : one<any>("SELECT * FROM credentials WHERE workspace_id = ? AND provider = ? AND status <> 'invalid' ORDER BY (status = 'valid') DESC, updated_at DESC LIMIT 1", workspaceId, provider.id);
  if (row) return { secret: decryptJson(row.secret_enc), keySource: 'workspace', credentialId: row.id, meta: parseJson(row.meta, {}) };
  if (credentialId) throw new ProviderUnavailable(provider.id, `Credential not found for ${provider.name}`);
  const pk = platformKey(provider.id);
  if (pk) {
    // Test runs can point an operator key at a local mock vendor (ignored outside LOAM_TEST_PROVIDER_OVERRIDES=1).
    const testBase = process.env.LOAM_TEST_PROVIDER_OVERRIDES === '1' ? process.env[`${provider.id.toUpperCase()}_BASE_URL`] : undefined;
    return { secret: { api_key: pk, ...(testBase ? { base_url: testBase } : {}) }, keySource: 'platform', credentialId: null, meta: {} };
  }
  throw new ProviderUnavailable(provider.id, `${provider.name} is not connected. Add an API key under Integrations to use it.`);
}

export function availability(workspaceId: string, provider: ProviderDef): 'keyless' | 'connected' | 'platform' | 'not_configured' {
  if (isDisabled(workspaceId, provider.id)) return 'not_configured';
  if (provider.auth.type === 'none') return 'keyless';
  if (one('SELECT 1 FROM credentials WHERE workspace_id = ? AND provider = ? AND status <> ?', workspaceId, provider.id, 'invalid')) return 'connected';
  if (platformKey(provider.id)) return 'platform';
  return 'not_configured';
}

export function makeCtx(workspaceId: string, provider: ProviderDef, cred: ResolvedCredential, logs?: string[]): ProviderCtx {
  return {
    workspaceId,
    secret: cred.secret,
    keySource: cred.keySource,
    credentialId: cred.credentialId,
    meta: cred.meta,
    log: (m) => logs?.push(m),
    saveSecret: cred.credentialId
      ? (next) => run('UPDATE credentials SET secret_enc = ?, updated_at = ? WHERE id = ?', encryptJson({ ...cred.secret, ...next }), now(), cred.credentialId)
      : undefined,
  };
}

export interface CallOutcome {
  result: OpResult;
  provider: string;
  operation: string;
  keySource: 'workspace' | 'platform' | 'none';
  dataCredits: number;
  actionCredits: number;
  latencyMs: number;
  logs: string[];
}

const ACTION_COST = 1;

export async function callOperation(
  workspaceId: string,
  providerId: string,
  opId: string,
  input: Record<string, any>,
  opts: { credentialId?: string | null; refType?: string; refId?: string; chargeActions?: boolean } = {},
): Promise<CallOutcome> {
  const { provider, op } = getOperation(providerId, opId, workspaceId);
  const cred = resolveCredential(workspaceId, provider, opts.credentialId);
  const dataCost = cred.keySource === 'platform' ? op.credits : 0;
  const chargeActions = opts.chargeActions !== false;
  assertCanSpend(workspaceId, 'data', dataCost);
  if (chargeActions) assertCanSpend(workspaceId, 'actions', ACTION_COST);
  for (const f of op.inputs) {
    if (f.required && (input[f.key] === undefined || input[f.key] === null || input[f.key] === '')) {
      throw new ProviderError(`Missing required input "${f.label}" for ${provider.name} ${op.label}`);
    }
  }
  const logs: string[] = [];
  const ctx = makeCtx(workspaceId, provider, cred, logs);
  const limitKey = `${provider.id}:${cred.credentialId ?? cred.keySource}`;
  const started = Date.now();
  let result: OpResult;
  let status = 'error';
  let errMsg: string | null = null;
  let httpStatus: number | null = null;
  try {
    result = await withProviderLimit(limitKey, provider.rateLimit.perMinute, provider.rateLimit.concurrency, () => op.run(input, ctx));
    status = result.status;
  } catch (e: any) {
    errMsg = String(e?.message ?? e);
    httpStatus = e?.status ?? null;
    status = e?.status === 429 ? 'rate_limited' : 'error';
    if (e?.status === 401 || e?.status === 403) {
      if (cred.credentialId) run("UPDATE credentials SET status = 'invalid', last_error = ?, updated_at = ? WHERE id = ?", errMsg, now(), cred.credentialId);
    }
    throw e;
  } finally {
    const latencyMs = Date.now() - started;
    const charged = status === 'found' || (op.chargeOn === 'attempt' && status === 'not_found') ? dataCost : 0;
    insert('provider_calls', {
      id: newId('pcl'),
      workspace_id: workspaceId,
      provider: provider.id,
      operation: op.id,
      status,
      key_source: cred.keySource,
      data_credits: charged,
      latency_ms: latencyMs,
      http_status: httpStatus,
      error: errMsg,
      ref_type: opts.refType ?? null,
      ref_id: opts.refId ?? null,
      created_at: now(),
    });
  }
  const dataCredits = result.status === 'found' || op.chargeOn === 'attempt' ? dataCost : 0;
  if (dataCredits) spend(workspaceId, 'data', dataCredits, { provider: provider.id, refType: opts.refType, refId: opts.refId, description: `${provider.name}: ${op.label}` });
  if (chargeActions) spend(workspaceId, 'actions', ACTION_COST, { provider: provider.id, refType: opts.refType, refId: opts.refId, description: `${provider.name}: ${op.label}` });
  return { result, provider: provider.id, operation: op.id, keySource: cred.keySource, dataCredits, actionCredits: chargeActions ? ACTION_COST : 0, latencyMs: Date.now() - started, logs };
}

export function estimateOperationCost(workspaceId: string, providerId: string, opId: string) {
  try {
    const { provider, op } = getOperation(providerId, opId, workspaceId);
    const av = availability(workspaceId, provider);
    return { data: av === 'platform' ? op.credits : 0, actions: ACTION_COST, availability: av };
  } catch {
    return { data: 0, actions: ACTION_COST, availability: 'not_configured' as const };
  }
}

export function searchCapabilities(workspaceId: string) {
  const out: { provider: ProviderDef; cap: SearchCapability; availability: string }[] = [];
  for (const p of builtIns) for (const cap of p.search ?? []) out.push({ provider: p, cap, availability: availability(workspaceId, p) });
  return out;
}

export async function runSearch(workspaceId: string, providerId: string, entity: string, filters: SearchFilters) {
  const provider = getProvider(providerId, workspaceId);
  const cap = provider?.search?.find((s) => s.entity === entity);
  if (!provider || !cap) throw new ProviderError(`${providerId} cannot search ${entity}`);
  const cred = resolveCredential(workspaceId, provider);
  // Sourcing costs no actions; platform-keyed searches charge data credits per returned record.
  const started = Date.now();
  let res;
  try {
    res = await withProviderLimit(`${provider.id}:${cred.credentialId ?? cred.keySource}`, provider.rateLimit.perMinute, provider.rateLimit.concurrency, () =>
      cap.run(filters, makeCtx(workspaceId, provider, cred)),
    );
  } catch (e: any) {
    insert('provider_calls', { id: newId('pcl'), workspace_id: workspaceId, provider: provider.id, operation: `search:${entity}`, status: 'error', key_source: cred.keySource, data_credits: 0, latency_ms: Date.now() - started, http_status: e?.status ?? null, error: String(e?.message ?? e), created_at: now() });
    throw e;
  }
  const dataCredits = cred.keySource === 'platform' ? cap.credits * res.records.length : 0;
  insert('provider_calls', { id: newId('pcl'), workspace_id: workspaceId, provider: provider.id, operation: `search:${entity}`, status: res.records.length ? 'found' : 'not_found', key_source: cred.keySource, data_credits: dataCredits, latency_ms: Date.now() - started, created_at: now() });
  if (dataCredits) spend(workspaceId, 'data', dataCredits, { provider: provider.id, description: `${provider.name} ${entity} search` });
  return { ...res, dataCredits, keySource: cred.keySource };
}

export function providerSummary(workspaceId: string, p: ProviderDef) {
  return {
    id: p.id,
    name: p.name,
    categories: p.categories,
    description: p.description,
    website: p.website,
    auth: { type: p.auth.type, fields: p.auth.fields ?? [], docsUrl: p.auth.docsUrl, oauth: !!p.auth.oauth },
    availability: availability(workspaceId, p),
    disabled: isDisabled(workspaceId, p.id),
    rateLimit: p.rateLimit,
    notes: p.notes,
    operations: p.operations.map((o) => ({ id: o.id, label: o.label, description: o.description, kind: o.kind, provides: o.provides ?? [], inputs: o.inputs, outputs: o.outputs, credits: o.credits, chargeOn: o.chargeOn ?? 'found' })),
    search: (p.search ?? []).map((s) => ({ entity: s.entity, label: s.label, supports: s.supports, credits: s.credits })),
    capabilities: { crm: !!p.crm, messaging: !!p.messaging, warehouse: !!p.warehouse, ads: !!p.ads, test: !!p.test },
  };
}

export function listCustomProviders(workspaceId: string) {
  return all<any>('SELECT * FROM custom_providers WHERE workspace_id = ? ORDER BY name', workspaceId).map((r) => buildCustomProvider(r.id, r.name, parseJson<any>(r.definition, {})));
}
