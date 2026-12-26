// Integration runtime: CRM read/write helpers, scheduled import/export/two-way syncs with field mapping and
// per-field write rules, ad-audience and warehouse exports, messaging, outbound webhooks, and integration logs.
import { one, all, run, insert, update, newId, now, parseJson } from '../db/index.ts';
import { badRequest, notFound } from '../lib/http.ts';
import { registerJob, enqueue } from '../lib/queue.ts';
import { upsertSchedule, removeSchedule, validateCron } from '../lib/scheduler.ts';
import { hmac, randomToken } from '../lib/crypto.ts';
import { safeFetch } from '../lib/fetcher.ts';
import { notify } from '../lib/audit.ts';
import { assertCanSpend, spend } from '../lib/credits.ts';
import { getProvider, resolveCredential, makeCtx } from '../providers/registry.ts';
import type { ProviderDef, CrmRecord } from '../providers/types.ts';
import { importRecords, upsertCompany, upsertPerson, getAudience } from './audiences.ts';
import { insertRows, listColumns, getTable, queryRows, rowsAsRecords } from './tables.ts';

export function log(workspaceId: string, provider: string, level: 'info' | 'warn' | 'error', message: string, data: Record<string, any> = {}, ids: { credentialId?: string | null; syncId?: string | null } = {}) {
  insert('integration_logs', { id: newId('ilg'), workspace_id: workspaceId, provider, credential_id: ids.credentialId ?? null, sync_id: ids.syncId ?? null, level, message: message.slice(0, 1000), data, created_at: now() });
}

function connection(workspaceId: string, credentialId: string | null | undefined, capability: 'crm' | 'messaging' | 'warehouse' | 'ads', providerHint?: string) {
  const cred = credentialId
    ? one<any>('SELECT * FROM credentials WHERE id = ? AND workspace_id = ?', credentialId, workspaceId)
    : providerHint
      ? one<any>("SELECT * FROM credentials WHERE workspace_id = ? AND provider = ? AND status <> 'invalid' ORDER BY updated_at DESC LIMIT 1", workspaceId, providerHint)
      : null;
  if (!cred) throw badRequest(`Choose a connected ${capability === 'crm' ? 'CRM' : capability} account`);
  const provider = getProvider(cred.provider, workspaceId) as ProviderDef;
  if (!provider?.[capability]) throw badRequest(`${provider?.name ?? cred.provider} does not support ${capability}`);
  const ctx = makeCtx(workspaceId, provider, resolveCredential(workspaceId, provider, cred.id));
  return { provider, ctx, cred };
}

// ------------------------------------------------------------------------------------------- CRM helpers

export async function crmUpsert(workspaceId: string, credentialId: string | null | undefined, object: string, match: { field: string; value: string } | null, properties: Record<string, any>, meta: { refType?: string; refId?: string } = {}) {
  const { provider, ctx, cred } = connection(workspaceId, credentialId, 'crm');
  assertCanSpend(workspaceId, 'actions', 1);
  const clean = Object.fromEntries(Object.entries(properties).filter(([, v]) => v !== null && v !== undefined && v !== ''));
  try {
    const r = await provider.crm!.upsert(ctx, object, match && match.value ? match : null, clean);
    spend(workspaceId, 'actions', 1, { provider: provider.id, refType: meta.refType, refId: meta.refId, description: `${provider.name}: ${r.created ? 'create' : 'update'} ${object}` });
    log(workspaceId, provider.id, 'info', `${r.created ? 'Created' : 'Updated'} ${object} ${r.id}`, { match, fields: Object.keys(clean) }, { credentialId: cred.id });
    return { provider: provider.id, object, id: r.id, created: r.created };
  } catch (e: any) {
    log(workspaceId, provider.id, 'error', `Upsert ${object} failed: ${e.message}`, { match }, { credentialId: cred.id });
    throw e;
  }
}

export async function crmFind(workspaceId: string, credentialId: string | null | undefined, object: string, by: { field: string; value: string }) {
  const { provider, ctx } = connection(workspaceId, credentialId, 'crm');
  return provider.crm!.find(ctx, object, by);
}

export async function crmFields(workspaceId: string, credentialId: string, object: string) {
  const { provider, ctx } = connection(workspaceId, credentialId, 'crm');
  return provider.crm!.listFields(ctx, object);
}

export async function sendMessage(workspaceId: string, credentialId: string | null | undefined, msg: { channel?: string; text: string }) {
  const { provider, ctx, cred } = connection(workspaceId, credentialId, 'messaging');
  const r = await provider.messaging!.send(ctx, msg);
  log(workspaceId, provider.id, 'info', `Message sent${msg.channel ? ` to ${msg.channel}` : ''}`, {}, { credentialId: cred.id });
  return { provider: provider.id, ...r };
}

// ------------------------------------------------------------------------------------------- syncs

export interface MappingRule {
  local: string; // record field (name, domain, email, title, data key) or table column name
  remote: string; // CRM property
  direction: 'in' | 'out' | 'both';
  write_rule?: 'never' | 'if_empty' | 'always'; // for outbound writes
}

export function listSyncs(workspaceId: string) {
  return all<any>('SELECT * FROM integration_syncs WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId).map(hydrateSync);
}

function hydrateSync(s: any) {
  return s && { ...s, mapping: parseJson(s.mapping, []), options: parseJson(s.options, {}), cursor: parseJson(s.cursor, null), last_stats: parseJson(s.last_stats, {}) };
}

export function getSync(workspaceId: string, id: string) {
  const s = one<any>('SELECT * FROM integration_syncs WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!s) throw notFound('Sync');
  return hydrateSync(s);
}

export function saveSync(workspaceId: string, data: any, userId: string | null) {
  const cred = one<any>('SELECT * FROM credentials WHERE id = ? AND workspace_id = ?', data.credential_id, workspaceId);
  if (!cred) throw badRequest('Choose a connection');
  const provider = getProvider(cred.provider, workspaceId);
  if (!provider?.crm) throw badRequest(`${provider?.name ?? cred.provider} cannot sync records`);
  if (!provider.crm.objects.includes(data.object)) throw badRequest(`${provider.name} does not support ${data.object}`);
  if (data.options?.schedule) {
    const err = validateCron(data.options.schedule, data.options.timezone ?? 'UTC');
    if (err) throw badRequest(`Schedule: ${err}`);
  }
  const fields = {
    name: data.name,
    direction: data.direction,
    object: data.object,
    target_type: data.target_type,
    target_id: data.target_id ?? null,
    mapping: JSON.stringify(data.mapping ?? []),
    options: JSON.stringify(data.options ?? {}),
    enabled: data.enabled === false ? 0 : 1,
  };
  let id = data.id;
  if (id) {
    getSync(workspaceId, id);
    update('integration_syncs', id, fields);
  } else {
    id = newId('syn');
    insert('integration_syncs', { id, workspace_id: workspaceId, credential_id: cred.id, provider: cred.provider, ...fields, created_by: userId, created_at: now() });
  }
  if (data.options?.schedule && data.enabled !== false) upsertSchedule({ workspaceId, kind: 'integration_sync', targetId: id, cron: data.options.schedule, timezone: data.options.timezone ?? 'UTC', userId });
  else removeSchedule(workspaceId, 'integration_sync', id);
  return getSync(workspaceId, id);
}

export function deleteSync(workspaceId: string, id: string) {
  getSync(workspaceId, id);
  removeSchedule(workspaceId, 'integration_sync', id);
  run('DELETE FROM integration_syncs WHERE id = ?', id);
}

export function runSyncNow(workspaceId: string, id: string) {
  getSync(workspaceId, id);
  return { job_id: enqueue('integration.sync', { targetId: id, manual: true }, { workspaceId, dedupeKey: `sync:${id}` }) };
}

const CORE_LOCAL = new Set(['name', 'domain', 'email', 'title', 'full_name', 'first_name', 'last_name', 'linkedin_url']);

function localValue(rec: Record<string, any>, key: string) {
  if (CORE_LOCAL.has(key) && rec[key] !== undefined) return rec[key];
  return rec.data?.[key] ?? rec[key] ?? null;
}

async function syncImport(s: any, ctx: any, provider: ProviderDef, stats: any) {
  let cursor: string | null = s.cursor?.page ?? null;
  const updatedSince: string | null = s.cursor?.updated_since ?? null;
  const startedAt = now();
  const entity = s.target_type === 'audience_companies' ? 'companies' : 'people';
  const inbound = (s.mapping as MappingRule[]).filter((m) => m.direction !== 'out');
  const { fireCrmTriggers } = await import('./workflows.ts');
  for (let page = 0; page < (s.options.max_pages ?? 50); page++) {
    const r = await provider.crm!.list(ctx, s.object, { cursor, updatedSince, limit: 100 });
    const toLocal = (rec: CrmRecord) => {
      const out: Record<string, any> = {};
      if (inbound.length) for (const m of inbound) out[m.local] = rec.properties[m.remote] ?? null;
      else Object.assign(out, rec.properties);
      return out;
    };
    if (s.target_type === 'table') {
      const t = getTable(s.workspace_id, s.target_id);
      const res = insertRows(s.workspace_id, t.id, r.records.map((rec) => ({ ...toLocal(rec), [`${provider.name} ID`]: rec.id })), { source: 'crm', sourceRef: s.id, byName: true, createMissingColumns: true, dedupeColumnId: listColumns(t.id).find((c) => c.name === `${provider.name} ID`)?.id ?? null });
      stats.imported += res.inserted;
      stats.skipped += res.skippedDuplicates;
    } else {
      for (const rec of r.records) {
        const local = toLocal(rec);
        const res = entity === 'companies' ? upsertCompany(s.workspace_id, local, `crm:${provider.id}`, { externalId: { system: provider.id, id: rec.id } }) : upsertPerson(s.workspace_id, local, `crm:${provider.id}`, { externalId: { system: provider.id, id: rec.id } });
        if (!res) {
          stats.skipped++;
          continue;
        }
        res.created ? stats.created++ : stats.updated++;
        fireCrmTriggers(s.workspace_id, provider.id, s.object, res.created ? 'created' : 'updated', { crm_id: rec.id, record_id: res.id, ...local });
        if (s.target_id) run('INSERT OR IGNORE INTO audience_members (audience_id, entity_id, manual, added_at) VALUES (?,?,1,?)', s.target_id, res.id, now());
      }
    }
    cursor = r.cursor;
    if (!cursor) break;
  }
  // Next incremental import starts from this run's start time.
  update('integration_syncs', s.id, { cursor: JSON.stringify({ updated_since: startedAt, page: cursor }) });
}

async function syncExport(s: any, ctx: any, provider: ProviderDef, stats: any) {
  const outbound = (s.mapping as MappingRule[]).filter((m) => m.direction !== 'in' && (m.write_rule ?? 'always') !== 'never');
  if (!outbound.length) throw badRequest('Map at least one field to write to the CRM');
  const matchLocal = s.options.match_local ?? (s.object === 'companies' ? 'domain' : 'email');
  const matchRemote = s.options.match_remote ?? (s.object === 'companies' ? 'domain' : 'email');
  let records: Record<string, any>[] = [];
  if (s.target_type === 'table') {
    const t = getTable(s.workspace_id, s.target_id);
    records = rowsAsRecords(t.id, queryRows(t.id, { limit: 5000 }).rows);
  } else {
    const entity = s.target_type === 'audience_companies' ? 'companies' : 'people';
    const where = s.target_id ? `AND id IN (SELECT entity_id FROM audience_members WHERE audience_id = ?)` : '';
    records = all<any>(`SELECT * FROM ${entity} WHERE workspace_id = ? ${where} LIMIT 5000`, s.workspace_id, ...(s.target_id ? [s.target_id] : [])).map((r) => ({ ...r, data: parseJson(r.data, {}), external_ids: parseJson(r.external_ids, {}) }));
    if (s.target_id) getAudience(s.workspace_id, s.target_id);
  }
  const needExisting = outbound.some((m) => m.write_rule === 'if_empty');
  for (const rec of records) {
    const matchValue = localValue(rec, matchLocal);
    if (!matchValue) {
      stats.skipped++;
      continue;
    }
    let existing: CrmRecord | null = null;
    if (needExisting || s.options.create_new === false) existing = await provider.crm!.find(ctx, s.object, { field: matchRemote, value: String(matchValue) });
    if (!existing && s.options.create_new === false) {
      stats.skipped++;
      continue;
    }
    const props: Record<string, any> = {};
    for (const m of outbound) {
      const v = localValue(rec, m.local);
      if (v === null || v === undefined || v === '') continue;
      if (m.write_rule === 'if_empty' && existing && existing.properties[m.remote] !== null && existing.properties[m.remote] !== undefined && existing.properties[m.remote] !== '') continue;
      props[m.remote] = typeof v === 'object' ? JSON.stringify(v) : v;
    }
    if (!Object.keys(props).length) {
      stats.skipped++;
      continue;
    }
    try {
      assertCanSpend(s.workspace_id, 'actions', 1);
      const r = await provider.crm!.upsert(ctx, s.object, { field: matchRemote, value: String(matchValue) }, props);
      spend(s.workspace_id, 'actions', 1, { provider: provider.id, refType: 'sync', refId: s.id, description: `${provider.name} sync: ${s.object}` });
      r.created ? stats.created++ : stats.updated++;
      if (rec.id && s.target_type !== 'table') {
        const table = s.target_type === 'audience_companies' ? 'companies' : 'people';
        run(`UPDATE ${table} SET external_ids = json_set(COALESCE(external_ids,'{}'), '$.${provider.id}', ?) WHERE id = ?`, r.id, rec.id);
      }
    } catch (e: any) {
      stats.errors++;
      if (stats.errors <= 20) log(s.workspace_id, provider.id, 'error', `Export failed for ${matchValue}: ${e.message}`, {}, { syncId: s.id });
      if (e?.status === 401 || e?.status === 403 || e?.status === 402) throw e;
    }
  }
}

registerJob('integration.sync', async (p: { targetId: string }) => {
  const s = hydrateSync(one<any>('SELECT * FROM integration_syncs WHERE id = ?', p.targetId));
  if (!s || !s.enabled) return { skipped: true };
  const provider = getProvider(s.provider, s.workspace_id)!;
  const stats = { created: 0, updated: 0, imported: 0, skipped: 0, errors: 0 };
  update('integration_syncs', s.id, { last_status: 'running', last_run_at: now() });
  try {
    const ctx = makeCtx(s.workspace_id, provider, resolveCredential(s.workspace_id, provider, s.credential_id));
    if (s.direction === 'import' || s.direction === 'two_way') await syncImport(s, ctx, provider, stats);
    if (s.direction === 'export' || s.direction === 'two_way') await syncExport(s, ctx, provider, stats);
    update('integration_syncs', s.id, { last_status: stats.errors ? 'partial' : 'succeeded', last_stats: JSON.stringify(stats) });
    log(s.workspace_id, provider.id, stats.errors ? 'warn' : 'info', `Sync "${s.name}" finished`, stats, { syncId: s.id, credentialId: s.credential_id });
    return stats;
  } catch (e: any) {
    update('integration_syncs', s.id, { last_status: 'failed', last_stats: JSON.stringify({ ...stats, error: e.message }) });
    log(s.workspace_id, provider.id, 'error', `Sync "${s.name}" failed: ${e.message}`, stats, { syncId: s.id, credentialId: s.credential_id });
    notify(s.workspace_id, { kind: 'integration_error', title: `${provider.name} sync failed`, body: e.message, link: '/integrations' });
    throw e;
  }
});

// ------------------------------------------------------------------------------------------- ads & warehouses

const AD_MIN: Record<string, number> = { linkedin: 300, meta: 1000, google_ads: 1000 };

export async function syncAudienceToAds(workspaceId: string, opts: { audience_id: string; credential_id: string; ad_audience_id?: string | null; ad_audience_name?: string }) {
  const a = getAudience(workspaceId, opts.audience_id);
  const { provider, ctx, cred } = connection(workspaceId, opts.credential_id, 'ads');
  const members = a.entity === 'people'
    ? all<any>(`SELECT p.email, p.first_name, p.last_name, json_extract(p.data, '$.phone') AS phone, c.name AS company FROM people p JOIN audience_members m ON m.entity_id = p.id LEFT JOIN companies c ON c.id = p.company_id WHERE m.audience_id = ?`, a.id)
    : all<any>('SELECT NULL AS email, NULL AS first_name, NULL AS last_name, NULL AS phone, c.name AS company FROM companies c JOIN audience_members m ON m.entity_id = c.id WHERE m.audience_id = ?', a.id);
  const usable = members.filter((m) => m.email || m.phone);
  const warnings: string[] = [];
  if (usable.length < (AD_MIN[provider.id] ?? 0)) warnings.push(`${provider.name} typically needs at least ${AD_MIN[provider.id]} matched members to serve; this audience has ${usable.length} contactable members.`);
  let audienceId = opts.ad_audience_id ?? null;
  if (!audienceId) audienceId = (await provider.ads!.createAudience(ctx, opts.ad_audience_name ?? a.name)).id;
  let accepted = 0;
  for (let i = 0; i < usable.length; i += 1000) {
    const r = await provider.ads!.addMembers(ctx, audienceId, usable.slice(i, i + 1000).map((m) => ({ email: m.email ?? undefined, phone: m.phone ?? undefined, first_name: m.first_name ?? undefined, last_name: m.last_name ?? undefined, company: m.company ?? undefined })));
    accepted += r.accepted;
  }
  log(workspaceId, provider.id, 'info', `Synced ${accepted} members of "${a.name}" to ad audience ${audienceId}`, { warnings }, { credentialId: cred.id });
  return { provider: provider.id, ad_audience_id: audienceId, sent: usable.length, accepted, skipped_no_identifier: members.length - usable.length, warnings };
}

export async function exportToWarehouse(workspaceId: string, opts: { credential_id: string; destination_table: string; source: { type: 'table' | 'audience'; id: string } }) {
  const { provider, ctx, cred } = connection(workspaceId, opts.credential_id, 'warehouse');
  if (!/^[A-Za-z0-9_.$`"-]+$/.test(opts.destination_table)) throw badRequest('Destination table name contains unsupported characters');
  let records: Record<string, any>[];
  if (opts.source.type === 'table') {
    const t = getTable(workspaceId, opts.source.id);
    records = rowsAsRecords(t.id, queryRows(t.id, { limit: 5000 }).rows);
  } else {
    const a = getAudience(workspaceId, opts.source.id);
    records = all<any>(`SELECT r.* FROM ${a.entity} r JOIN audience_members m ON m.entity_id = r.id WHERE m.audience_id = ?`, a.id).map((r) => {
      const { data, sources, external_ids, workspace_id, ...core } = r;
      return { ...core, ...parseJson(data, {}) };
    });
  }
  const flat = records.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase(), v !== null && typeof v === 'object' ? JSON.stringify(v) : v])));
  let inserted = 0;
  for (let i = 0; i < flat.length; i += 500) inserted += (await provider.warehouse!.insertRows(ctx, opts.destination_table, flat.slice(i, i + 500))).inserted;
  log(workspaceId, provider.id, 'info', `Exported ${inserted} rows to ${opts.destination_table}`, {}, { credentialId: cred.id });
  return { provider: provider.id, inserted };
}

export async function warehouseQuery(workspaceId: string, credentialId: string, sql: string) {
  const { provider, ctx } = connection(workspaceId, credentialId, 'warehouse');
  return provider.warehouse!.query(ctx, sql);
}

// Imports a warehouse query result into a table (reverse-ETL in the other direction).
export async function importFromWarehouse(workspaceId: string, opts: { credential_id: string; sql: string; table_id: string }) {
  const r = await warehouseQuery(workspaceId, opts.credential_id, opts.sql);
  const records = r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
  return insertRows(workspaceId, getTable(workspaceId, opts.table_id).id, records, { source: 'warehouse', byName: true, createMissingColumns: true });
}

// ------------------------------------------------------------------------------------------- outbound webhooks

export const WEBHOOK_EVENTS = ['table.rows_added', 'table.run_completed', 'workflow.run_finished', 'signal.detected', 'campaign.reply', 'campaign.bounce', 'campaign.unsubscribe', 'record.created', 'audience.member_added'];

export function createSubscription(workspaceId: string, url: string, events: string[], userId: string | null) {
  for (const e of events) if (!WEBHOOK_EVENTS.includes(e) && e !== '*') throw badRequest(`Unknown event ${e}`);
  const secret = `whsec_${randomToken(24)}`;
  return insert('webhook_subscriptions', { id: newId('wsb'), workspace_id: workspaceId, url, events, secret, enabled: 1, created_by: userId, created_at: now() });
}

export function emitEvent(workspaceId: string, event: string, payload: Record<string, any>) {
  for (const s of all<any>('SELECT * FROM webhook_subscriptions WHERE workspace_id = ? AND enabled = 1', workspaceId)) {
    const events: string[] = parseJson(s.events, []);
    if (!events.includes('*') && !events.includes(event)) continue;
    const d = insert('webhook_deliveries', { id: newId('wdl'), subscription_id: s.id, event, payload: { event, workspace_id: workspaceId, created_at: now(), data: payload }, status: 'pending', attempts: 0, created_at: now() });
    enqueue('webhook.deliver', { deliveryId: d.id }, { workspaceId, maxAttempts: 6 });
  }
}

registerJob('webhook.deliver', async (p: { deliveryId: string }) => {
  const d = one<any>('SELECT d.*, s.url, s.secret, s.enabled FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id WHERE d.id = ?', p.deliveryId);
  if (!d || !d.enabled || d.status === 'delivered') return;
  const ts = Math.floor(Date.now() / 1000);
  const sig = hmac(d.secret, `${ts}.${d.payload}`);
  run('UPDATE webhook_deliveries SET attempts = attempts + 1 WHERE id = ?', d.id);
  const res = await safeFetch(d.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-loam-event': d.event, 'x-loam-signature': `t=${ts},v1=${sig}` }, body: d.payload, timeoutMs: 15_000 }).catch((e) => ({ ok: false, status: 0, text: String(e.message) }) as any);
  if (res.ok) {
    run("UPDATE webhook_deliveries SET status = 'delivered', response_status = ?, delivered_at = ?, last_error = NULL WHERE id = ?", res.status, now(), d.id);
    return { delivered: true };
  }
  run("UPDATE webhook_deliveries SET status = 'failed', response_status = ?, last_error = ? WHERE id = ?", res.status ?? null, String(res.text ?? '').slice(0, 500), d.id);
  throw new Error(`Delivery failed with HTTP ${res.status}`);
});
