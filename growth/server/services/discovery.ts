// Lead and company discovery: searches over licensed/connected providers and public registries, normalization to a
// common record shape, custom ICP post-filters, exclusions, dedupe, saved searches, and export to tables/audiences.
import { one, all, insert, update, newId, now, parseJson, run } from '../db/index.ts';
import { badRequest, notFound } from '../lib/http.ts';
import { evaluate } from '../lib/formula.ts';
import { toDomain } from '../lib/fetcher.ts';
import type { SearchFilters } from '../providers/types.ts';
import { runSearch, searchCapabilities } from '../providers/registry.ts';
import { createTable, insertRows, listColumns, addColumn, getTable } from './tables.ts';
import { importRecords } from './audiences.ts';

export type SearchEntity = 'companies' | 'people' | 'jobs';

export const ENTITY_COLUMNS: Record<SearchEntity, { key: string; name: string; data_type: string }[]> = {
  companies: [
    { key: 'name', name: 'Company Name', data_type: 'text' },
    { key: 'domain', name: 'Domain', data_type: 'url' },
    { key: 'industry', name: 'Industry', data_type: 'text' },
    { key: 'employees', name: 'Employees', data_type: 'number' },
    { key: 'city', name: 'City', data_type: 'text' },
    { key: 'state', name: 'State', data_type: 'text' },
    { key: 'country', name: 'Country', data_type: 'text' },
    { key: 'company_phone', name: 'Company Phone', data_type: 'phone' },
    { key: 'linkedin_url', name: 'LinkedIn URL', data_type: 'url' },
    { key: 'description', name: 'Description', data_type: 'text' },
    { key: 'source', name: 'Source', data_type: 'text' },
    { key: 'source_url', name: 'Source URL', data_type: 'url' },
  ],
  people: [
    { key: 'full_name', name: 'Full Name', data_type: 'text' },
    { key: 'first_name', name: 'First Name', data_type: 'text' },
    { key: 'last_name', name: 'Last Name', data_type: 'text' },
    { key: 'title', name: 'Job Title', data_type: 'text' },
    { key: 'seniority', name: 'Seniority', data_type: 'text' },
    { key: 'company_name', name: 'Company Name', data_type: 'text' },
    { key: 'company_domain', name: 'Company Domain', data_type: 'url' },
    { key: 'linkedin_url', name: 'LinkedIn URL', data_type: 'url' },
    { key: 'location', name: 'Location', data_type: 'text' },
    { key: 'email', name: 'Email', data_type: 'email' },
    { key: 'source', name: 'Source', data_type: 'text' },
    { key: 'source_url', name: 'Source URL', data_type: 'url' },
  ],
  jobs: [
    { key: 'job_title', name: 'Job Title', data_type: 'text' },
    { key: 'company_domain', name: 'Company Domain', data_type: 'url' },
    { key: 'department', name: 'Department', data_type: 'text' },
    { key: 'location', name: 'Location', data_type: 'text' },
    { key: 'posted_at', name: 'Posted', data_type: 'date' },
    { key: 'job_url', name: 'Job URL', data_type: 'url' },
    { key: 'source', name: 'Source', data_type: 'text' },
  ],
};

// Maps provider-specific record keys to the common shape.
function normalize(entity: SearchEntity, r: Record<string, any>, source: string): Record<string, any> {
  if (entity === 'companies') {
    const domain = toDomain(r.domain ?? r.website ?? r.company_domain ?? null);
    return {
      ...r,
      name: r.name ?? r.legal_name ?? r.company_name ?? null,
      domain,
      industry: r.industry ?? r.sic_description ?? (Array.isArray(r.industries) ? r.industries[0] : null) ?? null,
      employees: r.employees ?? r.employee_count ?? r.headcount ?? null,
      city: r.city ?? null,
      state: r.state ?? r.region ?? null,
      country: r.country ?? null,
      company_phone: r.company_phone ?? r.phone ?? null,
      source: r.source ?? source,
      source_url: r.source_url ?? r.wikidata_url ?? r.sec_url ?? r.gleif_url ?? r.linkedin_url ?? null,
    };
  }
  if (entity === 'people') {
    const full = r.full_name ?? r.name ?? [r.first_name, r.last_name].filter(Boolean).join(' ');
    return {
      ...r,
      full_name: full || null,
      first_name: r.first_name ?? full?.split(' ')[0] ?? null,
      last_name: r.last_name ?? (full?.includes(' ') ? full.split(' ').pop() : null),
      title: r.title ?? r.job_title ?? null,
      company_domain: toDomain(r.company_domain ?? r.domain ?? null),
      email: r.email && (r.email_status === undefined || ['valid', 'verified', 'catch_all'].includes(String(r.email_status))) ? r.email : null,
      source: r.source ?? source,
      source_url: r.source_url ?? r.wikidata_url ?? r.linkedin_url ?? null,
    };
  }
  return { ...r, source: r.source ?? source };
}

export function capabilities(workspaceId: string) {
  const out: Record<SearchEntity, any[]> = { companies: [], people: [], jobs: [] };
  for (const { provider, cap, availability } of searchCapabilities(workspaceId)) {
    out[cap.entity].push({ source: provider.id, name: provider.name, label: cap.label, supports: cap.supports, credits_per_record: cap.credits, availability, notes: provider.notes ?? null, website: provider.website ?? null });
  }
  const rank = (a: string) => (a === 'connected' ? 0 : a === 'platform' ? 1 : a === 'keyless' ? 2 : 3);
  for (const k of Object.keys(out) as SearchEntity[]) out[k].sort((a, b) => rank(a.availability) - rank(b.availability));
  return out;
}

export interface SearchRequest {
  entity: SearchEntity;
  source: string;
  filters: SearchFilters;
  icp_formula?: string | null; // custom ICP criteria over normalized fields, e.g. {{employees}} >= 20
  exclude_domains?: string[];
  exclude_table_id?: string | null; // skip records whose domain/linkedin already exists in this table
}

export async function search(workspaceId: string, req: SearchRequest) {
  if (!ENTITY_COLUMNS[req.entity]) throw badRequest('Unknown search entity');
  const res = await runSearch(workspaceId, req.source, req.entity, req.filters);
  let records = res.records.map((r) => normalize(req.entity, r, req.source));
  const notes = [...(res.notes ?? [])];
  // Dedupe within results.
  const seen = new Set<string>();
  records = records.filter((r) => {
    const key = req.entity === 'companies' ? r.domain ?? `n:${String(r.name).toLowerCase()}` : req.entity === 'people' ? r.email ?? r.linkedin_url ?? `${String(r.full_name).toLowerCase()}|${r.company_domain ?? r.company_name}` : r.job_url ?? `${r.job_title}|${r.company_domain}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const excluded = new Set((req.exclude_domains ?? []).map((d) => toDomain(d)).filter(Boolean) as string[]);
  if (req.exclude_table_id) {
    const t = getTable(workspaceId, req.exclude_table_id);
    const cols = listColumns(t.id).filter((c) => /domain|website|linkedin|email/i.test(c.name));
    for (const c of cols) for (const r of all<any>(`SELECT json_extract(data, '$."${c.id}"') AS v FROM rows WHERE table_id = ?`, t.id)) if (r.v) excluded.add(toDomain(String(r.v)) ?? String(r.v).toLowerCase());
  }
  if (excluded.size) {
    const before = records.length;
    records = records.filter((r) => !excluded.has(r.domain ?? r.company_domain ?? '') && !excluded.has(String(r.linkedin_url ?? '').toLowerCase()) && !excluded.has(String(r.email ?? '').toLowerCase()));
    if (before !== records.length) notes.push(`${before - records.length} excluded record(s) removed`);
  }
  if (req.icp_formula) {
    const before = records.length;
    records = records.filter((r) => {
      try {
        return !!evaluate(req.icp_formula!, { ref: (k) => r[k] ?? r[k.toLowerCase()] ?? null });
      } catch {
        return false;
      }
    });
    notes.push(`ICP criteria kept ${records.length} of ${before}`);
  }
  return { records, total: res.total ?? null, nextPage: res.nextPage ?? null, source: req.source, dataCredits: res.dataCredits, keySource: res.keySource, notes, columns: ENTITY_COLUMNS[req.entity] };
}

// ----------------------------------------------------------------------------------------- saved searches

export function listSavedSearches(workspaceId: string) {
  return all<any>('SELECT * FROM saved_searches WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId).map((s) => ({ ...s, filters: parseJson(s.filters, {}) }));
}

export function saveSearch(workspaceId: string, data: { name: string; entity: SearchEntity; source: string; request: Omit<SearchRequest, 'entity' | 'source'> }, userId: string | null) {
  return insert('saved_searches', { id: newId('ssr'), workspace_id: workspaceId, name: data.name, entity: data.entity, source: data.source, filters: data.request, created_by: userId, created_at: now() });
}

export async function runSavedSearch(workspaceId: string, id: string) {
  const s = one<any>('SELECT * FROM saved_searches WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!s) throw notFound('Saved search');
  const reqBody = parseJson<any>(s.filters, {});
  const r = await search(workspaceId, { entity: s.entity, source: s.source, ...reqBody });
  update('saved_searches', id, { last_result_count: r.records.length, last_run_at: now() });
  return r;
}

// ----------------------------------------------------------------------------------------- export results

export function addToTable(workspaceId: string, entity: SearchEntity, records: Record<string, any>[], opts: { table_id?: string | null; table_name?: string; workbook_id?: string | null; userId: string | null; source: string }) {
  const defs = ENTITY_COLUMNS[entity];
  let tableId = opts.table_id ?? null;
  if (!tableId) {
    const t = createTable(workspaceId, { name: opts.table_name ?? `${entity === 'companies' ? 'Companies' : entity === 'people' ? 'People' : 'Jobs'} – ${new Date().toISOString().slice(0, 10)}`, entity, workbookId: opts.workbook_id ?? undefined, columns: defs.map((d) => ({ name: d.name, data_type: d.data_type })), userId: opts.userId });
    tableId = t.id;
  } else {
    getTable(workspaceId, tableId!);
    const existing = listColumns(tableId!).map((c) => c.name.toLowerCase());
    for (const d of defs) if (!existing.includes(d.name.toLowerCase()) && records.some((r) => r[d.key] !== null && r[d.key] !== undefined)) addColumn(workspaceId, tableId!, { name: d.name, data_type: d.data_type });
  }
  const cols = listColumns(tableId!);
  const dedupeName = entity === 'companies' ? 'domain' : entity === 'people' ? 'linkedin url' : 'job url';
  const dedupeCol = cols.find((c) => c.name.toLowerCase() === dedupeName)?.id ?? null;
  const rows = records.map((r) => Object.fromEntries(defs.filter((d) => r[d.key] !== undefined).map((d) => [d.name, r[d.key]])));
  const result = insertRows(workspaceId, tableId!, rows, { source: 'search', sourceRef: opts.source, userId: opts.userId, byName: true, dedupeColumnId: dedupeCol });
  return { table_id: tableId, ...result, ids: undefined };
}

export function addToAudience(workspaceId: string, entity: 'companies' | 'people', records: Record<string, any>[], audienceId: string | null, source: string) {
  return importRecords(workspaceId, entity, records, `search:${source}`, { audienceId });
}

export { run };
