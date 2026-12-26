// Unified company and people records (the workspace's persistent record store) and audiences: dynamic segments
// defined by AND/OR filter groups, static lists, analytics, bulk enrichment and exports.
import { one, all, run, insert, update, newId, now, tx, parseJson } from '../db/index.ts';
import { badRequest, conflict, notFound } from '../lib/http.ts';
import { compileGroup, matchGroup, type FilterGroup } from '../lib/filters.ts';
import { toDomain } from '../lib/fetcher.ts';
import { recordEvent } from '../lib/audit.ts';
import { publish } from '../lib/events.ts';
import { registerJob, enqueue } from '../lib/queue.ts';
import { getPath } from '../lib/formula.ts';
import { indexEntity, removeFromIndex } from './search.ts';
import { execEnrichment, execWaterfall, execAI, execAgent } from './executors.ts';
import { addSystemTick } from './system.ts';

export type Entity = 'companies' | 'people';

// Records Outreach created and nothing else has touched. They appear in records and search, but Loam's automation must
// not pick them up by itself: a dynamic audience would start its workflows on them, a monitor would spend credits on them.
export const OUTREACH_SOURCE = 'outreach';
export const NOT_OUTREACH_ONLY = `sources <> '["${OUTREACH_SOURCE}"]'`;

const CORE: Record<Entity, string[]> = {
  companies: ['name', 'domain', 'score', 'owner_user_id', 'created_at', 'updated_at'],
  people: ['full_name', 'first_name', 'last_name', 'email', 'title', 'linkedin_url', 'company_id', 'score', 'owner_user_id', 'created_at', 'updated_at'],
};

const isBlank = (v: any) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

function hydrate(r: any) {
  return r && { ...r, data: parseJson(r.data, {}), sources: parseJson(r.sources, []), external_ids: parseJson(r.external_ids, {}) };
}

// Common aliases from search results, CSVs and CRMs onto record fields.
const COMPANY_ALIASES: Record<string, string> = { company_name: 'name', company: 'name', 'company name': 'name', website: 'website', company_domain: 'domain', 'company domain': 'domain', employee_count: 'employees', headcount: 'employees' };
const PERSON_ALIASES: Record<string, string> = { name: 'full_name', 'full name': 'full_name', 'first name': 'first_name', 'last name': 'last_name', job_title: 'title', 'job title': 'title', work_email: 'email', 'work email': 'email', linkedin: 'linkedin_url', 'linkedin url': 'linkedin_url', 'company name': 'company_name', company: 'company_name', 'company domain': 'company_domain' };

function normalizeKeys(rec: Record<string, any>, aliases: Record<string, string>) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k.startsWith('_')) continue;
    const key = aliases[k.toLowerCase()] ?? k.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (!isBlank(v)) out[key] = v;
  }
  return out;
}

function mergeData(existing: Record<string, any>, incoming: Record<string, any>, overwrite: boolean) {
  const out = { ...existing };
  for (const [k, v] of Object.entries(incoming)) if (overwrite || isBlank(out[k])) out[k] = v;
  return out;
}

export function upsertCompany(workspaceId: string, raw: Record<string, any>, source: string, opts: { overwrite?: boolean; externalId?: { system: string; id: string } } = {}) {
  const rec = normalizeKeys(raw, COMPANY_ALIASES);
  const domain = toDomain(rec.domain ?? rec.website ?? null);
  const name = String(rec.name ?? '').trim();
  if (!domain && !name) return null;
  const { name: _n, domain: _d, ...data } = rec;
  let existing = domain ? one<any>('SELECT * FROM companies WHERE workspace_id = ? AND domain = ?', workspaceId, domain) : null;
  if (!existing && opts.externalId) existing = one<any>(`SELECT * FROM companies WHERE workspace_id = ? AND json_extract(external_ids, '$.${opts.externalId.system.replace(/\W/g, '')}') = ?`, workspaceId, opts.externalId.id);
  if (!existing && !domain && name) existing = one<any>('SELECT * FROM companies WHERE workspace_id = ? AND domain IS NULL AND LOWER(name) = LOWER(?)', workspaceId, name);
  if (existing) {
    const e = hydrate(existing);
    const merged = mergeData(e.data, data, !!opts.overwrite);
    const sources = [...new Set([...e.sources, source])];
    const ext = opts.externalId ? { ...e.external_ids, [opts.externalId.system]: opts.externalId.id } : e.external_ids;
    update('companies', e.id, { name: opts.overwrite && name ? name : e.name || name, domain: e.domain ?? domain, data: JSON.stringify(merged), sources: JSON.stringify(sources), external_ids: JSON.stringify(ext), updated_at: now() });
    return { id: e.id, created: false };
  }
  const id = newId('co');
  insert('companies', { id, workspace_id: workspaceId, domain, name: name || domain || '', data, sources: [source], external_ids: opts.externalId ? { [opts.externalId.system]: opts.externalId.id } : {}, created_at: now(), updated_at: now() });
  indexEntity(workspaceId, 'company', id, name || domain || '', [domain, data.industry, data.description].filter(Boolean).join(' '), `/records/companies/${id}`);
  return { id, created: true };
}

// emailOnly matches on the email alone, so a namesake at the same company never resolves to someone else's record.
export function upsertPerson(workspaceId: string, raw: Record<string, any>, source: string, opts: { overwrite?: boolean; emailOnly?: boolean; externalId?: { system: string; id: string } } = {}) {
  const rec = normalizeKeys(raw, PERSON_ALIASES);
  const email = rec.email && /@/.test(String(rec.email)) ? String(rec.email).trim().toLowerCase() : null;
  const linkedin = rec.linkedin_url ? String(rec.linkedin_url).replace(/\/$/, '').replace(/^http:/, 'https:') : null;
  let full = String(rec.full_name ?? [rec.first_name, rec.last_name].filter(Boolean).join(' ')).trim();
  if (!email && !linkedin && !full) return null;
  const parts = full.split(/\s+/);
  const first = rec.first_name ?? (parts.length ? parts[0] : null);
  const last = rec.last_name ?? (parts.length > 1 ? parts[parts.length - 1] : null);
  if (!full) full = [first, last].filter(Boolean).join(' ');
  const companyDomain = toDomain(rec.company_domain ?? (email && !/gmail|yahoo|hotmail|outlook|icloud|aol/.test(email) ? email.split('@')[1] : null));
  let companyId: string | null = null;
  if (companyDomain || rec.company_name) companyId = upsertCompany(workspaceId, { name: rec.company_name, domain: companyDomain }, source)?.id ?? null;
  const { email: _e, linkedin_url: _l, full_name: _f, first_name: _fn, last_name: _ln, title, company_domain: _cd, ...data } = rec;
  if (companyDomain) data.company_domain = companyDomain;
  let existing = email ? one<any>('SELECT * FROM people WHERE workspace_id = ? AND email = ?', workspaceId, email) : null;
  if (!existing && opts.externalId) existing = one<any>(`SELECT * FROM people WHERE workspace_id = ? AND json_extract(external_ids, '$.${opts.externalId.system.replace(/\W/g, '')}') = ?`, workspaceId, opts.externalId.id);
  if (!existing && !opts.emailOnly && linkedin) existing = one<any>('SELECT * FROM people WHERE workspace_id = ? AND linkedin_url = ?', workspaceId, linkedin);
  if (!existing && !opts.emailOnly && full && companyId) existing = one<any>('SELECT * FROM people WHERE workspace_id = ? AND LOWER(full_name) = LOWER(?) AND company_id = ?', workspaceId, full, companyId);
  if (existing) {
    const e = hydrate(existing);
    const pick = (cur: any, inc: any) => (opts.overwrite && !isBlank(inc) ? inc : isBlank(cur) ? inc ?? null : cur);
    update('people', e.id, {
      email: pick(e.email, email),
      linkedin_url: pick(e.linkedin_url, linkedin),
      full_name: pick(e.full_name, full) ?? '',
      first_name: pick(e.first_name, first),
      last_name: pick(e.last_name, last),
      title: pick(e.title, title),
      company_id: e.company_id ?? companyId,
      data: JSON.stringify(mergeData(e.data, data, !!opts.overwrite)),
      sources: JSON.stringify([...new Set([...e.sources, source])]),
      external_ids: JSON.stringify(opts.externalId ? { ...e.external_ids, [opts.externalId.system]: opts.externalId.id } : e.external_ids),
      updated_at: now(),
    });
    return { id: e.id, created: false };
  }
  const id = newId('per');
  insert('people', { id, workspace_id: workspaceId, company_id: companyId, email, linkedin_url: linkedin, full_name: full, first_name: first, last_name: last, title: title ?? null, data, sources: [source], external_ids: opts.externalId ? { [opts.externalId.system]: opts.externalId.id } : {}, created_at: now(), updated_at: now() });
  indexEntity(workspaceId, 'person', id, full || email || linkedin || '', [title, email, rec.company_name].filter(Boolean).join(' '), `/records/people/${id}`);
  return { id, created: true };
}

export function importRecords(workspaceId: string, entity: Entity, records: Record<string, any>[], source: string, opts: { overwrite?: boolean; audienceId?: string | null } = {}) {
  let created = 0;
  let updated = 0;
  let skipped = 0;
  const ids: string[] = [];
  tx(() => {
    for (const r of records) {
      const res = entity === 'companies' ? upsertCompany(workspaceId, r, source, opts) : upsertPerson(workspaceId, r, source, opts);
      if (!res) {
        skipped++;
        continue;
      }
      ids.push(res.id);
      res.created ? created++ : updated++;
    }
    if (opts.audienceId) for (const id of ids) run('INSERT OR IGNORE INTO audience_members (audience_id, entity_id, manual, added_at) VALUES (?,?,1,?)', opts.audienceId, id, now());
  });
  markDirty(workspaceId, entity);
  return { created, updated, skipped, ids };
}

// ----------------------------------------------------------------------------------------- record queries

function fieldSql(entity: Entity) {
  return (field: string) => {
    if (CORE[entity].includes(field)) return field;
    if (entity === 'people' && field.startsWith('company.')) {
      const k = field.slice(8);
      return k === 'name' || k === 'domain' ? `(SELECT ${k} FROM companies c WHERE c.id = company_id)` : `(SELECT json_extract(c.data, '$."${k.replace(/"/g, '')}"') FROM companies c WHERE c.id = company_id)`;
    }
    const k = field.replace(/^data\./, '').replace(/"/g, '');
    return `json_extract(data, '$."${k}"')`;
  };
}

export function queryRecords(workspaceId: string, entity: Entity, q: { filter?: FilterGroup | null; search?: string; audienceId?: string; limit?: number; offset?: number; sort?: string; dir?: 'asc' | 'desc'; automationOnly?: boolean }) {
  const table = entity === 'companies' ? 'companies' : 'people';
  const where = ['workspace_id = ?'];
  if (q.automationOnly) where.push(NOT_OUTREACH_ONLY);
  const params: any[] = [workspaceId];
  const f = compileGroup(q.filter ?? null, fieldSql(entity));
  where.push(`(${f.sql})`);
  params.push(...f.params);
  if (q.search) {
    where.push(entity === 'companies' ? '(INSTR(LOWER(name), LOWER(?)) > 0 OR INSTR(LOWER(COALESCE(domain,\'\')), LOWER(?)) > 0)' : '(INSTR(LOWER(full_name), LOWER(?)) > 0 OR INSTR(LOWER(COALESCE(email,\'\')), LOWER(?)) > 0 OR INSTR(LOWER(COALESCE(title,\'\')), LOWER(?)) > 0)');
    params.push(...(entity === 'companies' ? [q.search, q.search] : [q.search, q.search, q.search]));
  }
  if (q.audienceId) {
    where.push('id IN (SELECT entity_id FROM audience_members WHERE audience_id = ?)');
    params.push(q.audienceId);
  }
  const sortCol = q.sort && (CORE[entity].includes(q.sort) ? q.sort : `json_extract(data, '$."${q.sort.replace(/"/g, '')}"')`);
  // Numbers imported from CSV arrive as text; numeric-looking values sort numerically, before other text, nulls last.
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const numeric = (c: string) => `(typeof(${c}) IN ('integer','real') OR (trim(${c}) <> '' AND trim(${c}) NOT GLOB '*[^0-9.+-]*'))`;
  const order = sortCol ? `(${sortCol} IS NULL), CASE WHEN ${numeric(sortCol)} THEN 0 ELSE 1 END, CASE WHEN ${numeric(sortCol)} THEN CAST(${sortCol} AS REAL) END ${dir}, ${sortCol} ${dir}` : 'updated_at DESC';
  const total = one<any>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where.join(' AND ')}`, ...params)!.n;
  const items = all<any>(`SELECT * FROM ${table} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, Math.min(q.limit ?? 50, 1000), q.offset ?? 0).map(hydrate);
  if (entity === 'people') {
    const cos = new Map(all<any>(`SELECT id, name, domain FROM companies WHERE id IN (${items.map(() => '?').join(',') || "''"})`, ...items.map((i) => i.company_id)).map((c) => [c.id, c]));
    for (const i of items) i.company = cos.get(i.company_id) ?? null;
  }
  return { total, items };
}

export function getRecord(workspaceId: string, entity: Entity, id: string) {
  const r = hydrate(one<any>(`SELECT * FROM ${entity} WHERE id = ? AND workspace_id = ?`, id, workspaceId));
  if (!r) throw notFound(entity === 'companies' ? 'Company' : 'Person');
  const type = entity === 'companies' ? 'company' : 'person';
  const timeline = all<any>('SELECT * FROM record_events WHERE workspace_id = ? AND entity_type = ? AND entity_id = ? ORDER BY created_at DESC LIMIT 200', workspaceId, type, id).map((e) => ({ ...e, data: parseJson(e.data, {}) }));
  const signals = all<any>('SELECT * FROM signal_events WHERE workspace_id = ? AND entity_id = ? ORDER BY detected_at DESC LIMIT 100', workspaceId, id).map((e) => ({ ...e, data: parseJson(e.data, {}) }));
  const audiences = all<any>('SELECT a.id, a.name FROM audience_members m JOIN audiences a ON a.id = m.audience_id WHERE m.entity_id = ?', id);
  const extra: Record<string, any> = {};
  if (entity === 'companies') {
    extra.people = all<any>('SELECT id, full_name, title, email, linkedin_url FROM people WHERE company_id = ? ORDER BY full_name LIMIT 500', id);
    extra.account_agents = all<any>('SELECT s.*, p.name AS program_name FROM account_agent_states s JOIN account_agent_programs p ON p.id = s.program_id WHERE s.company_id = ?', id).map((s) => ({ ...s, memory: parseJson(s.memory, []) }));
    extra.decisions = all<any>('SELECT * FROM account_agent_decisions WHERE company_id = ? ORDER BY created_at DESC LIMIT 50', id).map((d) => ({ ...d, actions: parseJson(d.actions, []) }));
  } else if (r.company_id) {
    extra.company = one<any>('SELECT id, name, domain FROM companies WHERE id = ?', r.company_id);
    extra.messages = all<any>('SELECT id, campaign_id, direction, subject, status, sent_at, created_at, classification FROM email_messages WHERE workspace_id = ? AND (to_email = ? OR from_email = ?) ORDER BY created_at DESC LIMIT 50', workspaceId, r.email ?? '', r.email ?? '');
  }
  return { ...r, timeline, signals, audiences, ...extra };
}

export function updateRecord(workspaceId: string, entity: Entity, id: string, patch: Record<string, any>, actorRef: { type: string; id: string | null }) {
  const r = getRecord(workspaceId, entity, id);
  const coreKeys = CORE[entity].filter((k) => !['created_at', 'updated_at', 'company_id'].includes(k));
  const core: Record<string, any> = {};
  const data = { ...r.data };
  for (const [k, v] of Object.entries(patch)) {
    if (coreKeys.includes(k)) core[k] = v;
    else if (k === 'data' && v && typeof v === 'object') Object.assign(data, v);
    else data[k] = v;
  }
  if (entity === 'people') {
    if ('email' in core && isBlank(core.email) && one('SELECT 1 FROM ul_leads WHERE person_id = ?', id)) throw badRequest("This person is a lead in Outreach, so their email can't be removed");
    // full_name and first/last are the same name: Outreach reads the pair, Loam mostly shows the whole.
    if ('full_name' in core && !('first_name' in core || 'last_name' in core)) {
      const parts = String(core.full_name ?? '').trim().split(/\s+/).filter(Boolean);
      core.first_name = parts[0] ?? null;
      core.last_name = parts.length > 1 ? parts[parts.length - 1] : null;
    } else if (('first_name' in core || 'last_name' in core) && !('full_name' in core)) {
      core.full_name = ['first_name' in core ? core.first_name : r.first_name, 'last_name' in core ? core.last_name : r.last_name].filter(Boolean).join(' ');
    }
  }
  update(entity, id, { ...core, data: JSON.stringify(data), updated_at: now() });
  recordEvent(workspaceId, { type: entity === 'companies' ? 'company' : 'person', id }, 'updated', 'Record updated', { fields: Object.keys(patch) }, actorRef);
  markDirty(workspaceId, entity);
  return getRecord(workspaceId, entity, id);
}

// Any row a person's lead would take with it: campaigns they were enrolled in, messages, replies, calls and the rest.
const HAS_OUTREACH_HISTORY = ['ul_campaign_leads', 'ul_messages', 'ul_events', 'ul_calls', 'ul_deals', 'ul_notes', 'ul_tasks']
  .map((t) => `EXISTS (SELECT 1 FROM ${t} x WHERE x.lead_id = l.id)`)
  .join(' OR ');

function refuseOutreachHistory(workspaceId: string, ids: string[]) {
  const blocked = ids.flatMap((id) => all<any>(`SELECT p.full_name, p.email FROM people p JOIN ul_leads l ON l.person_id = p.id WHERE p.id = ? AND p.workspace_id = ? AND (${HAS_OUTREACH_HISTORY}) LIMIT 1`, id, workspaceId));
  if (!blocked.length) return;
  const names = blocked.slice(0, 5).map((p) => p.full_name || p.email).join(', ') + (blocked.length > 5 ? ` and ${blocked.length - 5} more` : '');
  throw conflict(`Nothing was deleted: ${names} ${blocked.length === 1 ? 'has' : 'have'} outreach history, and deleting would erase campaign and reply history.`, { blocked: blocked.length });
}

export function deleteRecords(workspaceId: string, entity: Entity, ids: string[]) {
  if (entity === 'people') refuseOutreachHistory(workspaceId, ids);
  tx(() => {
    for (const id of ids) {
      run(`DELETE FROM ${entity} WHERE id = ? AND workspace_id = ?`, id, workspaceId);
      run('DELETE FROM audience_members WHERE entity_id = ?', id);
      removeFromIndex(workspaceId, entity === 'companies' ? 'company' : 'person', id);
    }
  });
  markDirty(workspaceId, entity);
  return { deleted: ids.length };
}

export function recordFields(workspaceId: string, entity: Entity) {
  const keys = new Map<string, number>();
  for (const r of all<any>(`SELECT data FROM ${entity} WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 2000`, workspaceId)) {
    for (const k of Object.keys(parseJson(r.data, {}))) keys.set(k, (keys.get(k) ?? 0) + 1);
  }
  const custom = all<any>('SELECT key, label, data_type FROM custom_fields WHERE workspace_id = ? AND entity = ?', workspaceId, entity);
  return {
    core: CORE[entity],
    data: [...keys.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, count: n })),
    custom,
    ...(entity === 'people' ? { company: ['company.name', 'company.domain', 'company.industry', 'company.employees', 'company.country'] } : {}),
  };
}

// ----------------------------------------------------------------------------------------- audiences

export function listAudiences(workspaceId: string) {
  return all<any>('SELECT * FROM audiences WHERE workspace_id = ? ORDER BY updated_at DESC', workspaceId).map((a) => ({ ...a, filter: parseJson(a.filter, { op: 'and', rules: [] }) }));
}

export function getAudience(workspaceId: string, id: string) {
  const a = one<any>('SELECT * FROM audiences WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!a) throw notFound('Audience');
  return { ...a, filter: parseJson(a.filter, { op: 'and', rules: [] }) };
}

export function saveAudience(workspaceId: string, data: { id?: string; name: string; description?: string; entity: Entity; filter: FilterGroup; is_dynamic?: boolean }, userId: string | null) {
  if (data.id) {
    const a = getAudience(workspaceId, data.id);
    if (a.entity !== data.entity) throw badRequest('An audience cannot change between people and companies');
    update('audiences', data.id, { name: data.name, description: data.description ?? a.description, filter: JSON.stringify(data.filter), is_dynamic: data.is_dynamic === false ? 0 : 1, updated_at: now() });
  } else {
    data.id = newId('aud');
    insert('audiences', { id: data.id, workspace_id: workspaceId, name: data.name, description: data.description ?? '', entity: data.entity, filter: data.filter, is_dynamic: data.is_dynamic === false ? 0 : 1, created_by: userId, created_at: now(), updated_at: now() });
  }
  indexEntity(workspaceId, 'audience', data.id, data.name, data.description ?? '', `/audiences/${data.id}`);
  refreshAudience(workspaceId, data.id);
  return getAudience(workspaceId, data.id);
}

export function deleteAudience(workspaceId: string, id: string) {
  getAudience(workspaceId, id);
  run('DELETE FROM audiences WHERE id = ?', id);
  removeFromIndex(workspaceId, 'audience', id);
}

// Recomputes dynamic membership; manual members are kept. Emits audience.joined events for new members.
export function refreshAudience(workspaceId: string, id: string) {
  const a = getAudience(workspaceId, id);
  if (!a.is_dynamic) {
    const n = one<any>('SELECT COUNT(*) AS n FROM audience_members WHERE audience_id = ?', id)!.n;
    run('UPDATE audiences SET member_count = ?, refreshed_at = ? WHERE id = ?', n, now(), id);
    return { members: n, added: 0, removed: 0 };
  }
  const f = compileGroup(a.filter, fieldSql(a.entity));
  const matching = new Set(all<any>(`SELECT id FROM ${a.entity} WHERE workspace_id = ? AND ${NOT_OUTREACH_ONLY} AND (${f.sql}) AND id NOT IN (SELECT entity_id FROM audience_exclusions WHERE audience_id = ?)`, workspaceId, ...f.params, id).map((r) => r.id));
  const current = all<any>('SELECT entity_id, manual FROM audience_members WHERE audience_id = ?', id);
  const currentSet = new Set(current.map((c) => c.entity_id));
  const added: string[] = [];
  let removed = 0;
  tx(() => {
    for (const eid of matching) {
      if (!currentSet.has(eid)) {
        run('INSERT INTO audience_members (audience_id, entity_id, manual, added_at) VALUES (?,?,0,?)', id, eid, now());
        added.push(eid);
      }
    }
    for (const c of current) {
      if (!c.manual && !matching.has(c.entity_id)) {
        run('DELETE FROM audience_members WHERE audience_id = ? AND entity_id = ?', id, c.entity_id);
        removed++;
      }
    }
    const n = one<any>('SELECT COUNT(*) AS n FROM audience_members WHERE audience_id = ?', id)!.n;
    run('UPDATE audiences SET member_count = ?, refreshed_at = ? WHERE id = ?', n, now(), id);
  });
  if (added.length) {
    publish(workspaceId, { channel: `audience:${id}`, type: 'members_added', data: { count: added.length } });
    for (const h of joinHooks) h(workspaceId, id, a.entity, added);
  }
  return { members: one<any>('SELECT member_count AS n FROM audiences WHERE id = ?', id)!.n, added: added.length, removed };
}

type JoinHook = (workspaceId: string, audienceId: string, entity: Entity, ids: string[]) => void;
const joinHooks: JoinHook[] = [];
// Workflows and campaigns subscribe to "record entered audience".
export function onAudienceJoin(fn: JoinHook) {
  joinHooks.push(fn);
}

const dirty = new Set<string>();
export function markDirty(workspaceId: string, entity: Entity) {
  dirty.add(`${workspaceId}:${entity}`);
}

// Called periodically: refresh dynamic audiences whose entity has changed.
export function refreshDirtyAudiences() {
  const keys = [...dirty];
  dirty.clear();
  for (const k of keys) {
    const [ws, entity] = k.split(':');
    for (const a of all<any>('SELECT id FROM audiences WHERE workspace_id = ? AND entity = ? AND is_dynamic = 1', ws, entity)) {
      try {
        refreshAudience(ws, a.id);
      } catch (e) {
        console.error('[audiences] refresh failed', e);
      }
    }
  }
}

export function setManualMembers(workspaceId: string, audienceId: string, add: string[], remove: string[]) {
  const a = getAudience(workspaceId, audienceId);
  tx(() => {
    for (const id of add) {
      if (!one(`SELECT 1 FROM ${a.entity} WHERE id = ? AND workspace_id = ?`, id, workspaceId)) continue;
      run('INSERT OR REPLACE INTO audience_members (audience_id, entity_id, manual, added_at) VALUES (?,?,1,?)', audienceId, id, now());
      run('DELETE FROM audience_exclusions WHERE audience_id = ? AND entity_id = ?', audienceId, id);
    }
    for (const id of remove) {
      run('DELETE FROM audience_members WHERE audience_id = ? AND entity_id = ?', audienceId, id);
      // Otherwise the next refresh would add it straight back while it still matches the filter.
      if (a.is_dynamic) run('INSERT OR IGNORE INTO audience_exclusions (audience_id, entity_id, created_at) VALUES (?,?,?)', audienceId, id, now());
    }
  });
  return refreshAudience(workspaceId, audienceId);
}

export function previewFilter(workspaceId: string, entity: Entity, filter: FilterGroup) {
  // automationOnly: the preview promises what a dynamic audience with this filter would really contain.
  const r = queryRecords(workspaceId, entity, { filter, limit: 20, automationOnly: true });
  return { total: r.total, sample: r.items };
}

export function audienceAnalytics(workspaceId: string, id: string) {
  const a = getAudience(workspaceId, id);
  const members = all<any>(`SELECT r.* FROM ${a.entity} r JOIN audience_members m ON m.entity_id = r.id WHERE m.audience_id = ?`, id).map(hydrate);
  const count = (fn: (r: any) => any) => {
    const m = new Map<string, number>();
    for (const r of members) {
      const k = fn(r);
      if (k === null || k === undefined || k === '') continue;
      m.set(String(k), (m.get(String(k)) ?? 0) + 1);
    }
    return [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([key, n]) => ({ key, n }));
  };
  const pct = (fn: (r: any) => boolean) => (members.length ? Math.round((members.filter(fn).length / members.length) * 1000) / 10 : 0);
  const base = { total: members.length, growth: all<any>('SELECT substr(added_at,1,10) AS day, COUNT(*) AS n FROM audience_members WHERE audience_id = ? GROUP BY day ORDER BY day', id) };
  if (a.entity === 'companies') {
    return {
      ...base,
      by_industry: count((r) => r.data.industry),
      by_country: count((r) => r.data.country),
      by_size: count((r) => {
        const e = Number(r.data.employees);
        if (!e) return null;
        return e < 11 ? '1-10' : e < 51 ? '11-50' : e < 201 ? '51-200' : e < 1001 ? '201-1000' : e < 5001 ? '1001-5000' : '5000+';
      }),
      coverage: { domain: pct((r) => !!r.domain), phone: pct((r) => !!r.data.company_phone), linkedin: pct((r) => !!r.data.linkedin_url), industry: pct((r) => !!r.data.industry), employees: pct((r) => !!r.data.employees) },
      score: { avg: avg(members.map((r) => r.score)), scored: members.filter((r) => r.score !== null).length },
    };
  }
  return {
    ...base,
    by_title: count((r) => r.title),
    by_seniority: count((r) => r.data.seniority),
    by_company: count((r) => r.company_id && one<any>('SELECT name FROM companies WHERE id = ?', r.company_id)?.name),
    coverage: { email: pct((r) => !!r.email), verified_email: pct((r) => ['valid', 'catch_all'].includes(r.data.email_status)), phone: pct((r) => !!(r.data.phone || r.data.mobile_phone)), linkedin: pct((r) => !!r.linkedin_url), title: pct((r) => !!r.title) },
    score: { avg: avg(members.map((r) => r.score)), scored: members.filter((r) => r.score !== null).length },
  };
}

function avg(xs: any[]) {
  const n = xs.filter((x) => typeof x === 'number');
  return n.length ? Math.round((n.reduce((s, x) => s + x, 0) / n.length) * 10) / 10 : null;
}

export function audienceMembersAsRecords(workspaceId: string, id: string) {
  const a = getAudience(workspaceId, id);
  const r = queryRecords(workspaceId, a.entity, { audienceId: id, limit: 1000 });
  const out: any[] = [];
  for (let offset = 0; offset < r.total; offset += 1000) {
    const page = offset === 0 ? r : queryRecords(workspaceId, a.entity, { audienceId: id, limit: 1000, offset });
    for (const i of page.items) {
      const { data, sources, external_ids, workspace_id, ...core } = i;
      out.push({ ...core, ...data, company_name: i.company?.name, company_domain: i.company?.domain ?? data.company_domain });
    }
  }
  return { audience: a, records: out };
}

// ----------------------------------------------------------------------------------------- bulk enrichment

export function startAudienceEnrichment(workspaceId: string, audienceId: string, step: { kind: 'enrichment' | 'waterfall' | 'ai' | 'agent'; config: any; target_field: string; value_path?: string | null }, userId: string | null) {
  const a = getAudience(workspaceId, audienceId);
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(step.target_field)) throw badRequest('Target field must be a simple identifier');
  const ids = all<any>('SELECT entity_id FROM audience_members WHERE audience_id = ?', audienceId).map((m) => m.entity_id);
  for (const id of ids) enqueue('audience.enrich_record', { workspaceId, entity: a.entity, id, step, userId }, { workspaceId, groupKey: step.kind === 'enrichment' ? `provider:${step.config.provider}` : 'provider:ai', maxAttempts: 3 });
  return { queued: ids.length };
}

registerJob('audience.enrich_record', async (p: { workspaceId: string; entity: Entity; id: string; step: any }) => {
  const r = hydrate(one<any>(`SELECT * FROM ${p.entity} WHERE id = ? AND workspace_id = ?`, p.id, p.workspaceId));
  if (!r) return;
  const company = p.entity === 'people' && r.company_id ? hydrate(one<any>('SELECT * FROM companies WHERE id = ?', r.company_id)) : null;
  const resolve = (k: string) => {
    if (k.startsWith('company.')) return company ? (k === 'company.name' ? company.name : k === 'company.domain' ? company.domain : company.data[k.slice(8)]) : null;
    if (Object.hasOwn(r, k) && !['data'].includes(k)) return r[k];
    return getPath(r.data, k) ?? null;
  };
  const refId = `rec:${p.id}`;
  const out = p.step.kind === 'enrichment' ? await execEnrichment(p.workspaceId, p.step.config, resolve, refId) : p.step.kind === 'waterfall' ? await execWaterfall(p.workspaceId, p.step.config, resolve, refId) : p.step.kind === 'ai' ? await execAI(p.workspaceId, p.step.config, resolve, refId) : await execAgent(p.workspaceId, p.step.config, resolve, refId, 'audience');
  if (out.status !== 'success') return { status: out.status };
  const value = p.step.value_path ? getPath(out.value, p.step.value_path) : out.value;
  const data = { ...r.data, [p.step.target_field]: value };
  update(p.entity, p.id, { data: JSON.stringify(data), updated_at: now() });
  recordEvent(p.workspaceId, { type: p.entity === 'companies' ? 'company' : 'person', id: p.id }, 'enriched', `Enriched ${p.step.target_field}`, { provider: out.provider, credits: out.dataCredits });
  markDirty(p.workspaceId, p.entity);
  return { status: 'success' };
});

addSystemTick('audiences.refresh', 60_000, refreshDirtyAudiences);

export function matchesAudience(workspaceId: string, audienceId: string, record: Record<string, any>) {
  const a = getAudience(workspaceId, audienceId);
  return matchGroup(a.filter, (f) => (CORE[a.entity].includes(f) ? record[f] : getPath(record.data ?? {}, f.replace(/^data\./, ''))));
}
