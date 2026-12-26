// Buying-signal monitoring. Monitors watch a set of accounts or people on an interval, compare each check with
// the previous snapshot, record de-duplicated signal events, and run the monitor's actions (notify, Slack, add to
// table, account agent, webhook) plus any workflows triggered by signals.
import crypto from 'node:crypto';
import { one, all, run, insert, update, newId, now, parseJson, tx } from '../db/index.ts';
import { badRequest, notFound } from '../lib/http.ts';
import { registerJob, enqueue } from '../lib/queue.ts';
import { notify, recordEvent } from '../lib/audit.ts';
import { publish } from '../lib/events.ts';
import { evaluate, renderTemplate, getPath } from '../lib/formula.ts';
import { safeFetch, toDomain, toUrl } from '../lib/fetcher.ts';
import { htmlToText, detectTech } from '../lib/html.ts';
import { assertCanSpend, spend } from '../lib/credits.ts';
import { callOperation, getProvider, availability, runSearch } from '../providers/registry.ts';
import { findJobBoard, newsFor } from '../providers/public.ts';
import { addSystemTick } from './system.ts';
import { insertRows, getTable } from './tables.ts';
import { upsertCompany, NOT_OUTREACH_ONLY } from './audiences.ts';
import { runResearch } from './agents.ts';

export const SIGNAL_TYPES: Record<string, { label: string; entity: 'companies' | 'people'; source: string; requires?: string; description: string }> = {
  job_postings: { label: 'New job postings / hiring', entity: 'companies', source: 'Public ATS boards (Greenhouse, Lever, Ashby)', description: 'New open roles, optionally filtered by title keywords or department; flags hiring surges.' },
  news: { label: 'Company news', entity: 'companies', source: 'News feed with headline classification', description: 'Funding, acquisitions, leadership changes, expansion, layoffs, launches and partnerships.' },
  funding: { label: 'Funding announcements', entity: 'companies', source: 'News feed (funding-classified headlines)', description: 'Raises, rounds and investments mentioned in recent coverage.' },
  sec_filings: { label: 'SEC filings (8-K events)', entity: 'companies', source: 'SEC EDGAR', description: 'New 8-K filings, including officer departures/appointments (item 5.02) and acquisitions (2.01).' },
  website_change: { label: 'Website changes', entity: 'companies', source: 'Company website', description: 'Text changes on chosen pages (homepage, pricing, careers...).' },
  tech_change: { label: 'Technology changes', entity: 'companies', source: 'Website fingerprinting', description: 'Technologies added to or removed from the website.' },
  headcount: { label: 'Headcount change', entity: 'companies', source: 'Company enrichment provider', requires: 'A company data provider (e.g. People Data Labs, Apollo)', description: 'Employee count moved by more than the threshold.' },
  job_change: { label: 'Job changes & promotions', entity: 'people', source: 'Person enrichment provider', requires: 'A people data provider (e.g. People Data Labs, Apollo)', description: 'A tracked person changed company (job change) or title (promotion).' },
  new_hires: { label: 'New hires at accounts', entity: 'companies', source: 'People search provider', requires: 'A people search provider (e.g. Apollo, People Data Labs)', description: 'New people matching your persona appear at a tracked account.' },
  custom_http: { label: 'Custom API check', entity: 'companies', source: 'Your HTTP endpoint', description: 'Polls a URL per account and fires when a condition becomes true or a value changes.' },
  custom_agent: { label: 'Custom AI research check', entity: 'companies', source: 'Research agent', requires: 'An AI model connection', description: 'Asks a research question per account and fires when the agent finds it true.' },
  web_intent: { label: 'Website visits (web intent)', entity: 'companies', source: 'Your site tracking snippet + IP-to-company provider', requires: 'IPinfo (or similar) for company resolution', description: 'Companies visiting your own website.' },
};

const hash = (v: unknown) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 32);

function hydrate(m: any) {
  return m && { ...m, config: parseJson(m.config, {}), actions: parseJson(m.actions, []) };
}

export function listMonitors(workspaceId: string) {
  return all<any>(
    `SELECT m.*, (SELECT COUNT(*) FROM signal_events e WHERE e.monitor_id = m.id) AS event_count, (SELECT MAX(detected_at) FROM signal_events e WHERE e.monitor_id = m.id) AS last_event_at FROM signal_monitors m WHERE m.workspace_id = ? ORDER BY m.created_at DESC`,
    workspaceId,
  ).map(hydrate);
}

export function getMonitor(workspaceId: string, id: string) {
  const m = one<any>('SELECT * FROM signal_monitors WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!m) throw notFound('Monitor');
  return hydrate(m);
}

export function saveMonitor(workspaceId: string, data: any, userId: string | null) {
  const t = SIGNAL_TYPES[data.type];
  if (!t) throw badRequest(`Unknown signal type ${data.type}`);
  if (!['audience', 'companies', 'people', 'table'].includes(data.target_type)) throw badRequest('Invalid monitor target');
  if (data.target_type === 'audience' && !one('SELECT 1 FROM audiences WHERE id = ? AND workspace_id = ?', data.target_id, workspaceId)) throw badRequest('Choose an audience');
  if (data.target_type === 'table') getTable(workspaceId, data.target_id);
  if (data.interval_minutes < 15) throw badRequest('Monitors run at most every 15 minutes');
  const fields = { name: data.name, type: data.type, target_type: data.target_type, target_id: data.target_id ?? null, config: JSON.stringify(data.config ?? {}), actions: JSON.stringify(data.actions ?? []), interval_minutes: data.interval_minutes ?? 1440, enabled: data.enabled === false ? 0 : 1, updated_at: now() };
  if (data.id) {
    getMonitor(workspaceId, data.id);
    update('signal_monitors', data.id, fields);
    return getMonitor(workspaceId, data.id);
  }
  const id = newId('mon');
  insert('signal_monitors', { id, workspace_id: workspaceId, ...fields, created_by: userId, created_at: now() });
  return getMonitor(workspaceId, id);
}

export function deleteMonitor(workspaceId: string, id: string) {
  getMonitor(workspaceId, id);
  run('DELETE FROM signal_monitors WHERE id = ?', id);
}

// Entities a monitor watches: [{id, type, name, domain, email, linkedin_url, data}]
function targets(m: any): any[] {
  const ws = m.workspace_id;
  const entity = SIGNAL_TYPES[m.type].entity;
  if (m.target_type === 'table') {
    const cols = all<any>('SELECT id, name FROM columns WHERE table_id = ?', m.target_id);
    const find = (re: RegExp) => cols.find((c) => re.test(c.name))?.id;
    const dCol = m.config.domain_column_id ?? find(/domain|website/i);
    const nCol = m.config.name_column_id ?? find(/company name|^name$/i);
    return all<any>('SELECT id, data FROM rows WHERE table_id = ? LIMIT 5000', m.target_id).map((r) => {
      const d = parseJson<any>(r.data, {});
      const domain = toDomain(d[dCol]);
      const company = domain || d[nCol] ? upsertCompany(ws, { name: d[nCol], domain }, `table:${m.target_id}`) : null;
      return company ? { id: company.id, type: 'company', name: d[nCol] ?? domain, domain, data: {} } : null;
    }).filter(Boolean);
  }
  const table = entity === 'companies' ? 'companies' : 'people';
  // "Everyone" means Loam's own records; Outreach's leads are watched only by being put in an audience on purpose.
  const where = m.target_type === 'audience' ? 'AND id IN (SELECT entity_id FROM audience_members WHERE audience_id = ?)' : `AND ${NOT_OUTREACH_ONLY}`;
  return all<any>(`SELECT * FROM ${table} WHERE workspace_id = ? ${where} LIMIT 10000`, ws, ...(m.target_type === 'audience' ? [m.target_id] : [])).map((r) => ({
    id: r.id,
    type: entity === 'companies' ? 'company' : 'person',
    name: r.name ?? r.full_name,
    domain: r.domain ?? null,
    email: r.email ?? null,
    linkedin_url: r.linkedin_url ?? null,
    title: r.title ?? null,
    company_id: r.company_id ?? null,
    data: parseJson(r.data, {}),
  }));
}

function snapshot(monitorId: string, entityId: string, key: string) {
  const s = one<any>('SELECT * FROM signal_snapshots WHERE monitor_id = ? AND entity_id = ? AND key = ?', monitorId, entityId, key);
  return s ? { hash: s.hash, data: parseJson<any>(s.data, {}) } : null;
}
function saveSnapshot(monitorId: string, entityId: string, key: string, data: any) {
  run('INSERT OR REPLACE INTO signal_snapshots (monitor_id, entity_id, key, hash, data, captured_at) VALUES (?,?,?,?,?,?)', monitorId, entityId, key, hash(data), JSON.stringify(data), now());
}

interface Detected {
  type: string;
  title: string;
  data: Record<string, any>;
  source_url?: string | null;
  key: string; // dedupe key part
}

async function check(m: any, e: any): Promise<Detected[]> {
  const ws = m.workspace_id;
  const c = m.config;
  const refId = `mon:${m.id}`;
  switch (m.type) {
    case 'job_postings': {
      if (!e.domain) return [];
      const r = await findJobBoard({ domain: e.domain, board: e.data.ats_board ?? c.board ?? undefined });
      if (!r.jobs) return [];
      const kw = (c.title_keywords ?? []).map((k: string) => k.toLowerCase());
      const jobs = r.jobs.filter((j) => (!kw.length || kw.some((k: string) => j.title.toLowerCase().includes(k))) && (!c.departments?.length || c.departments.includes(j.department)));
      const prev = snapshot(m.id, e.id, 'jobs');
      const urls = jobs.map((j) => j.url ?? j.title);
      saveSnapshot(m.id, e.id, 'jobs', { urls, count: jobs.length, ats: r.ats, board: r.slug });
      if (!prev) return [];
      const known = new Set(prev.data.urls ?? []);
      const fresh = jobs.filter((j) => !known.has(j.url ?? j.title));
      const out: Detected[] = fresh.slice(0, 20).map((j) => ({ type: 'new_job_posting', title: `${e.name}: new role "${j.title}"${j.location ? ` (${j.location})` : ''}`, data: { job: j, ats: r.ats }, source_url: j.url, key: j.url ?? j.title }));
      const prevCount = Number(prev.data.count ?? 0);
      const surge = Number(c.surge_percent ?? 30);
      if (prevCount >= 3 && jobs.length >= prevCount * (1 + surge / 100)) out.push({ type: 'hiring_surge', title: `${e.name}: open roles up from ${prevCount} to ${jobs.length}`, data: { previous: prevCount, current: jobs.length }, key: `surge:${jobs.length}` });
      return out;
    }
    case 'news':
    case 'funding': {
      if (!e.name) return [];
      const items = await newsFor(e.name, Number(c.days ?? 7));
      const wanted: string[] = m.type === 'funding' ? ['funding'] : c.types ?? [];
      const prev = snapshot(m.id, e.id, 'news');
      saveSnapshot(m.id, e.id, 'news', { urls: [...new Set([...(prev?.data.urls ?? []), ...items.map((i) => i.url)])].slice(-500) });
      if (!prev && !c.fire_on_first_run) return [];
      const known = new Set(prev?.data.urls ?? []);
      return items
        .filter((i) => !known.has(i.url))
        .filter((i) => !wanted.length || i.signals.some((s) => wanted.includes(s)))
        .filter((i) => (m.type === 'funding' ? true : c.include_unclassified || i.signals.length))
        .slice(0, 10)
        .map((i) => ({ type: i.signals.includes('funding') ? 'funding' : i.signals[0] ?? 'news', title: `${e.name}: ${i.title}`, data: { headline: i.title, source: i.source, published_at: i.published_at, signals: i.signals }, source_url: i.url, key: i.url }));
    }
    case 'sec_filings': {
      const r = await callOperation(ws, 'sec_edgar', 'company_filings', { cik: e.data.cik, company_name: e.data.cik ? undefined : e.name }, { refType: 'monitor', refId, chargeActions: false });
      if (r.result.status !== 'found') return [];
      const filings = (r.result.data.recent_filings ?? []).filter((f: any) => (c.forms ?? ['8-K']).includes(f.form));
      const prev = snapshot(m.id, e.id, 'filings');
      saveSnapshot(m.id, e.id, 'filings', { urls: filings.map((f: any) => f.url) });
      if (!prev) return [];
      const known = new Set(prev.data.urls ?? []);
      return filings.filter((f: any) => !known.has(f.url)).map((f: any) => {
        const items = String(f.items ?? '');
        const type = /5\.02/.test(items) ? 'leadership_change' : /2\.01/.test(items) ? 'acquisition' : 'sec_filing';
        return { type, title: `${e.name}: ${f.form} filed ${f.date}${items ? ` (items ${items})` : ''}`, data: f, source_url: f.url, key: f.url };
      });
    }
    case 'website_change': {
      if (!e.domain) return [];
      const pages: string[] = (c.paths?.length ? c.paths : ['/']).slice(0, 5);
      const out: Detected[] = [];
      for (const p of pages) {
        const url = toUrl(`${e.domain}${p.startsWith('/') ? p : '/' + p}`)!;
        const res = await safeFetch(url, { timeoutMs: 15_000 });
        if (!res.ok) continue;
        const text = htmlToText(res.text, 40_000);
        const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 3);
        const prev = snapshot(m.id, e.id, `page:${p}`);
        saveSnapshot(m.id, e.id, `page:${p}`, { lines: lines.slice(0, 2000) });
        if (!prev || hash({ lines: lines.slice(0, 2000) }) === prev.hash) continue;
        const before = new Set(prev.data.lines ?? []);
        const after = new Set(lines);
        const added = lines.filter((l) => !before.has(l)).slice(0, 10);
        const removed = (prev.data.lines ?? []).filter((l: string) => !after.has(l)).slice(0, 10);
        if (added.length + removed.length < Number(c.min_changed_lines ?? 1)) continue;
        out.push({ type: 'website_change', title: `${e.name}: ${p === '/' ? 'homepage' : p} changed (${added.length} added, ${removed.length} removed)`, data: { url, added, removed }, source_url: url, key: `${p}:${hash(lines)}` });
      }
      return out;
    }
    case 'tech_change': {
      if (!e.domain) return [];
      const res = await safeFetch(toUrl(e.domain)!, { timeoutMs: 15_000 });
      if (!res.ok) return [];
      const techs = detectTech(res.text, res.headers).map((t) => t.name).sort();
      const prev = snapshot(m.id, e.id, 'tech');
      saveSnapshot(m.id, e.id, 'tech', { techs });
      if (!prev) return [];
      const added = techs.filter((t) => !prev.data.techs.includes(t));
      const removed = (prev.data.techs as string[]).filter((t) => !techs.includes(t));
      const watch: string[] = c.technologies ?? [];
      const out: Detected[] = [];
      for (const t of added) if (!watch.length || watch.includes(t)) out.push({ type: 'tech_added', title: `${e.name} added ${t}`, data: { technology: t }, source_url: toUrl(e.domain), key: `+${t}` });
      for (const t of removed) if (!watch.length || watch.includes(t)) out.push({ type: 'tech_removed', title: `${e.name} removed ${t}`, data: { technology: t }, source_url: toUrl(e.domain), key: `-${t}:${now().slice(0, 10)}` });
      return out;
    }
    case 'headcount': {
      if (!e.domain) return [];
      const r = await callOperation(ws, c.provider ?? 'pdl', c.operation ?? 'enrich_company', { domain: e.domain }, { refType: 'monitor', refId, chargeActions: false });
      const count = Number(getPath(r.result.data, c.employees_path ?? 'employees') ?? getPath(r.result.data, 'employee_count'));
      if (!Number.isFinite(count) || !count) return [];
      const prev = snapshot(m.id, e.id, 'headcount');
      saveSnapshot(m.id, e.id, 'headcount', { count });
      if (!prev) return [];
      const change = (count - prev.data.count) / prev.data.count;
      if (Math.abs(change) * 100 < Number(c.threshold_percent ?? 10)) return [];
      return [{ type: change > 0 ? 'headcount_growth' : 'headcount_decline', title: `${e.name}: headcount ${change > 0 ? 'up' : 'down'} ${Math.round(Math.abs(change) * 100)}% (${prev.data.count} → ${count})`, data: { previous: prev.data.count, current: count }, key: `${count}` }];
    }
    case 'job_change': {
      const input = { email: e.email, linkedin_url: e.linkedin_url, first_name: e.data.first_name, last_name: e.data.last_name };
      const r = await callOperation(ws, c.provider ?? 'pdl', c.operation ?? 'enrich_person', input, { refType: 'monitor', refId, chargeActions: false });
      if (r.result.status !== 'found') return [];
      const title = getPath(r.result.data, 'title') ?? getPath(r.result.data, 'job_title');
      const company = toDomain(getPath(r.result.data, 'company_domain') ?? getPath(r.result.data, 'company.domain')) ?? getPath(r.result.data, 'company_name');
      const prev = snapshot(m.id, e.id, 'role');
      saveSnapshot(m.id, e.id, 'role', { title, company });
      if (!prev) return [];
      if (company && prev.data.company && company !== prev.data.company) return [{ type: 'job_change', title: `${e.name} moved from ${prev.data.company} to ${company}${title ? ` as ${title}` : ''}`, data: { from: prev.data, to: { title, company } }, key: `${company}:${title}` }];
      if (title && prev.data.title && title !== prev.data.title) return [{ type: 'promotion', title: `${e.name}: ${prev.data.title} → ${title}`, data: { from: prev.data.title, to: title, company }, key: `${title}` }];
      return [];
    }
    case 'new_hires': {
      if (!e.domain) return [];
      const r = await runSearch(ws, c.provider ?? 'apollo', 'people', { domains: [e.domain], job_titles: c.job_titles, seniorities: c.seniorities, limit: 100 });
      const people = r.records.map((p: any) => ({ key: p.linkedin_url ?? p.id ?? `${p.first_name} ${p.last_name}`, name: p.full_name ?? [p.first_name, p.last_name].filter(Boolean).join(' '), title: p.title }));
      const prev = snapshot(m.id, e.id, 'people');
      saveSnapshot(m.id, e.id, 'people', { keys: people.map((p) => p.key) });
      if (!prev) return [];
      const known = new Set(prev.data.keys ?? []);
      return people.filter((p) => !known.has(p.key)).slice(0, 10).map((p) => ({ type: 'new_hire', title: `${e.name}: new ${p.title ?? 'hire'} ${p.name}`, data: p, key: p.key }));
    }
    case 'custom_http': {
      const url = renderTemplate(c.url, (k) => encodeURIComponent(String(e[k] ?? e.data[k] ?? '')));
      const res = await safeFetch(url, { timeoutMs: 20_000, headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(res.url).host}`);
      let json: any = null;
      try {
        json = JSON.parse(res.text);
      } catch {
        json = { body: res.text.slice(0, 5000) };
      }
      const value = c.value_path ? getPath(json, c.value_path) : json;
      const prev = snapshot(m.id, e.id, 'value');
      saveSnapshot(m.id, e.id, 'value', { value });
      const cond = c.condition ? !!evaluate(c.condition, { ref: (k) => (k === 'value' ? value : k === 'previous' ? prev?.data.value : e[k] ?? e.data[k] ?? null) }) : prev ? hash({ value }) !== prev.hash : false;
      const prevCond = prev && c.condition ? !!evaluate(c.condition, { ref: (k) => (k === 'value' ? prev.data.value : e[k] ?? e.data[k] ?? null) }) : false;
      if (!cond || (c.condition && prevCond)) return [];
      return [{ type: c.event_type ?? 'custom', title: renderTemplate(c.title ?? `${e.name}: condition met`, (k) => (k === 'value' ? value : e[k] ?? e.data[k])), data: { value, previous: prev?.data.value ?? null }, source_url: url, key: hash({ value }) }];
    }
    case 'custom_agent': {
      const r = await runResearch(ws, {
        config: { instructions: c.instructions ?? '', prompt: c.question, output_fields: [{ key: 'detected', type: 'boolean', description: 'True only if the event is verified by a cited source' }, { key: 'summary', type: 'string' }, { key: 'event_date', type: 'string' }], max_steps: c.max_steps ?? 6, provider: c.provider, model: c.model },
        inputs: { name: e.name, domain: e.domain, company_name: e.name },
        context: 'signal',
        contextRef: m.id,
        chargeActions: false,
      });
      if (!r.answer.detected || r.confidence < Number(c.min_confidence ?? 0.6)) return [];
      return [{ type: c.event_type ?? 'custom', title: `${e.name}: ${r.answer.summary ?? 'event detected'}`, data: { ...r.answer, confidence: r.confidence, sources: r.sources }, source_url: r.sources[0]?.url ?? null, key: hash(r.answer.summary ?? r.answer.event_date ?? '') }];
    }
  }
  return [];
}

export function recordSignal(workspaceId: string, monitor: any | null, entity: { id: string; type: string; name?: string } | null, d: Detected) {
  const dedupe = `${monitor?.id ?? 'adhoc'}:${entity?.id ?? '-'}:${d.type}:${hash(d.key)}`;
  if (one('SELECT 1 FROM signal_events WHERE workspace_id = ? AND dedupe_key = ?', workspaceId, dedupe)) return null;
  const ev = insert('signal_events', { id: newId('sig'), workspace_id: workspaceId, monitor_id: monitor?.id ?? null, type: d.type, entity_type: entity?.type ?? null, entity_id: entity?.id ?? null, title: d.title.slice(0, 500), data: d.data, source_url: d.source_url ?? null, dedupe_key: dedupe, status: 'new', detected_at: now() });
  if (entity) recordEvent(workspaceId, { type: entity.type as any, id: entity.id }, 'signal', d.title, { signal_id: ev.id, type: d.type, source_url: d.source_url });
  publish(workspaceId, { channel: 'signals', type: 'signal', data: ev });
  return ev;
}

async function runActions(workspaceId: string, monitor: any, entity: any, ev: any) {
  for (const a of monitor.actions ?? []) {
    try {
      if (a.type === 'notify') notify(workspaceId, { userId: a.user_id ?? null, kind: 'signal', title: ev.title, body: SIGNAL_TYPES[monitor.type]?.label ?? ev.type, link: entity?.type === 'company' ? `/records/companies/${entity.id}` : '/signals' });
      if (a.type === 'slack') {
        const { sendMessage } = await import('./integrations.ts');
        await sendMessage(workspaceId, a.credential_id, { channel: a.channel, text: `${ev.title}${ev.source_url ? `\n${ev.source_url}` : ''}` });
      }
      if (a.type === 'add_to_table') {
        insertRows(workspaceId, a.table_id, [{ Signal: ev.type, Title: ev.title, Company: entity?.name ?? '', Domain: entity?.domain ?? '', URL: ev.source_url ?? '', 'Detected At': ev.detected_at }], { source: 'signal', sourceRef: monitor.id, byName: true, createMissingColumns: true });
      }
      if (a.type === 'account_agent' && entity?.type === 'company') enqueue('account_agent.run_account', { programId: a.program_id, companyId: entity.id, trigger: `signal:${ev.id}` }, { workspaceId });
      if (a.type === 'webhook') {
        const { emitEvent } = await import('./integrations.ts');
        emitEvent(workspaceId, 'signal.detected', ev);
      }
    } catch (e: any) {
      console.error(`[signals] action ${a.type} failed`, e.message);
    }
  }
  run("UPDATE signal_events SET status = CASE WHEN status = 'new' AND ? > 0 THEN 'actioned' ELSE status END WHERE id = ?", (monitor.actions ?? []).length, ev.id);
  const { fireSignalTriggers } = await import('./workflows.ts');
  fireSignalTriggers(workspaceId, { ...ev, data: parseJson(ev.data, ev.data), monitor_id: monitor.id, entity_name: entity?.name ?? null, entity_domain: entity?.domain ?? null });
  for (const p of all<any>("SELECT id FROM account_agent_programs WHERE workspace_id = ? AND enabled = 1 AND json_extract(config, '$.run_on_signal') = 1", workspaceId)) {
    if (entity?.type === 'company' && !(monitor.actions ?? []).some((a: any) => a.type === 'account_agent' && a.program_id === p.id)) {
      if (one('SELECT 1 FROM account_agent_states WHERE program_id = ? AND company_id = ?', p.id, entity.id)) enqueue('account_agent.run_account', { programId: p.id, companyId: entity.id, trigger: `signal:${ev.id}` }, { workspaceId });
    }
  }
}

registerJob('signal.run_monitor', (p: { monitorId?: string; targetId?: string }) => {
  const m = hydrate(one<any>('SELECT * FROM signal_monitors WHERE id = ?', p.monitorId ?? p.targetId));
  if (!m || !m.enabled) return;
  const ents = targets(m);
  update('signal_monitors', m.id, { last_run_at: now(), last_status: 'running', last_error: null });
  for (const e of ents) enqueue('signal.check_entity', { monitorId: m.id, entity: e }, { workspaceId: m.workspace_id, groupKey: `monitor:${m.id}`, maxAttempts: 2 });
  if (!ents.length) update('signal_monitors', m.id, { last_status: 'no_targets' });
  return { entities: ents.length };
});

registerJob('signal.check_entity', async (p: { monitorId: string; entity: any }) => {
  const m = hydrate(one<any>('SELECT * FROM signal_monitors WHERE id = ?', p.monitorId));
  if (!m || !m.enabled) return;
  assertCanSpend(m.workspace_id, 'actions', 1);
  let detected: Detected[] = [];
  try {
    detected = await check(m, p.entity);
    spend(m.workspace_id, 'actions', 1, { provider: `signal:${m.type}`, refType: 'monitor', refId: m.id, description: `Signal check: ${m.name}` });
  } catch (e: any) {
    update('signal_monitors', m.id, { last_status: 'error', last_error: `${p.entity.name ?? p.entity.id}: ${String(e.message).slice(0, 300)}` });
    throw e;
  }
  for (const d of detected) {
    const ev = recordSignal(m.workspace_id, m, p.entity, d);
    if (ev) await runActions(m.workspace_id, m, p.entity, ev);
  }
  update('signal_monitors', m.id, { last_status: 'ok' });
  return { detected: detected.length };
});

export function runMonitorNow(workspaceId: string, id: string) {
  const m = getMonitor(workspaceId, id);
  const req = SIGNAL_TYPES[m.type].requires;
  if (m.type === 'headcount' || m.type === 'job_change' || m.type === 'new_hires') {
    const p = getProvider(m.config.provider ?? (m.type === 'new_hires' ? 'apollo' : 'pdl'));
    if (!p || availability(workspaceId, p) === 'not_configured') throw badRequest(`${SIGNAL_TYPES[m.type].label} needs ${req}. Connect it under Integrations.`);
  }
  return { job_id: enqueue('signal.run_monitor', { monitorId: id }, { workspaceId, dedupeKey: `monitor:${id}` }) };
}

// Monitors due by interval are queued every minute.
addSystemTick('signals.due', 60_000, () => {
  for (const m of all<any>('SELECT id, workspace_id, interval_minutes, last_run_at FROM signal_monitors WHERE enabled = 1')) {
    if (m.last_run_at && Date.parse(m.last_run_at) + m.interval_minutes * 60_000 > Date.now()) continue;
    enqueue('signal.run_monitor', { monitorId: m.id }, { workspaceId: m.workspace_id, dedupeKey: `monitor:${m.id}` });
  }
});

export function listEvents(workspaceId: string, q: { monitor_id?: string; type?: string; status?: string; entity_id?: string; limit?: number; offset?: number }) {
  const where = ['e.workspace_id = ?'];
  const params: any[] = [workspaceId];
  for (const [k, col] of [['monitor_id', 'e.monitor_id'], ['type', 'e.type'], ['status', 'e.status'], ['entity_id', 'e.entity_id']] as const) {
    if ((q as any)[k]) {
      where.push(`${col} = ?`);
      params.push((q as any)[k]);
    }
  }
  const items = all<any>(
    `SELECT e.*, m.name AS monitor_name, COALESCE(c.name, p.full_name) AS entity_name, c.domain AS entity_domain FROM signal_events e
     LEFT JOIN signal_monitors m ON m.id = e.monitor_id LEFT JOIN companies c ON c.id = e.entity_id LEFT JOIN people p ON p.id = e.entity_id
     WHERE ${where.join(' AND ')} ORDER BY e.detected_at DESC LIMIT ? OFFSET ?`,
    ...params,
    Math.min(q.limit ?? 50, 500),
    q.offset ?? 0,
  ).map((e) => ({ ...e, data: parseJson(e.data, {}) }));
  const total = one<any>(`SELECT COUNT(*) AS n FROM signal_events e WHERE ${where.join(' AND ')}`, ...params)!.n;
  return { items, total };
}

export function setEventStatus(workspaceId: string, id: string, status: string) {
  if (!['new', 'acknowledged', 'actioned', 'dismissed'].includes(status)) throw badRequest('Invalid status');
  if (!run('UPDATE signal_events SET status = ? WHERE id = ? AND workspace_id = ?', status, id, workspaceId).changes) throw notFound('Signal');
  return { ok: true };
}

// --------------------------------------------------------------------------------------------- web intent

export function webIntentSettings(workspaceId: string) {
  const s = parseJson<any>(one<any>('SELECT settings FROM workspaces WHERE id = ?', workspaceId)?.settings, {});
  return s.web_intent ?? null;
}

export function enableWebIntent(workspaceId: string, opts: { allowed_hosts: string[]; create_companies?: boolean }) {
  const w = one<any>('SELECT settings FROM workspaces WHERE id = ?', workspaceId)!;
  const s = parseJson<any>(w.settings, {});
  s.web_intent = { site_key: s.web_intent?.site_key ?? `site_${crypto.randomBytes(9).toString('hex')}`, enabled: true, allowed_hosts: opts.allowed_hosts.map((h) => h.toLowerCase()), create_companies: !!opts.create_companies };
  run('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(s), workspaceId);
  return s.web_intent;
}

// Keeps the site key (re-enabling reuses the installed snippet) and visit history; the collector ignores hits.
export function disableWebIntent(workspaceId: string) {
  const s = parseJson<any>(one<any>('SELECT settings FROM workspaces WHERE id = ?', workspaceId)!.settings, {});
  if (!s.web_intent) throw badRequest('Web intent is not enabled');
  s.web_intent.enabled = false;
  run('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(s), workspaceId);
  return s.web_intent;
}

// Called by the public collector. IPs are stored only as a salted hash and /24 prefix.
export async function recordVisit(siteKey: string, v: { ip: string; url: string; referrer?: string; userAgent?: string }) {
  const w = one<any>("SELECT id, settings FROM workspaces WHERE json_extract(settings, '$.web_intent.site_key') = ?", siteKey);
  if (!w) return null;
  const cfg = parseJson<any>(w.settings, {}).web_intent;
  if (!cfg?.enabled) return null;
  let host = '';
  try {
    host = new URL(v.url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (cfg.allowed_hosts?.length && !cfg.allowed_hosts.some((h: string) => host === h || host.endsWith('.' + h))) return null;
  if (/bot|crawl|spider|preview|headless/i.test(v.userAgent ?? '')) return null;
  const ipHash = crypto.createHash('sha256').update(`${w.id}:${v.ip}`).digest('hex');
  const prefix = v.ip.includes('.') ? v.ip.split('.').slice(0, 3).join('.') + '.0/24' : v.ip.split(':').slice(0, 4).join(':') + '::/64';
  let domain: string | null = null;
  let resolvedBy: string | null = null;
  const cached = one<any>('SELECT company_domain, resolved_by FROM web_visits WHERE workspace_id = ? AND ip_hash = ? AND company_domain IS NOT NULL AND created_at > ? LIMIT 1', w.id, ipHash, new Date(Date.now() - 30 * 86400_000).toISOString());
  if (cached) {
    domain = cached.company_domain;
    resolvedBy = cached.resolved_by;
  } else {
    const p = getProvider('ipinfo');
    if (p && availability(w.id, p) !== 'not_configured') {
      try {
        const r = await callOperation(w.id, 'ipinfo', 'ip_company', { ip: v.ip }, { refType: 'web_visit' });
        domain = toDomain(r.result.data.company_domain);
        resolvedBy = 'ipinfo';
      } catch {
        /* resolution is best-effort */
      }
    }
  }
  insert('web_visits', { id: newId('wvs'), workspace_id: w.id, site_key: siteKey, url: v.url.slice(0, 1000), referrer: v.referrer?.slice(0, 1000) ?? null, ip_hash: ipHash, ip_prefix: prefix, user_agent: v.userAgent?.slice(0, 300) ?? null, company_domain: domain, resolved_by: resolvedBy, created_at: now() });
  if (domain) {
    let company = one<any>('SELECT id, name, domain FROM companies WHERE workspace_id = ? AND domain = ?', w.id, domain);
    if (!company && cfg.create_companies) company = { id: upsertCompany(w.id, { domain }, 'web_intent')!.id, name: domain, domain };
    if (company) {
      const ev = recordSignal(w.id, null, { id: company.id, type: 'company', name: company.name }, { type: 'website_visit', title: `${company.name || domain} visited ${host}${new URL(v.url).pathname}`, data: { url: v.url, referrer: v.referrer ?? null }, source_url: v.url, key: `${domain}:${now().slice(0, 10)}` });
      if (ev) {
        const { fireSignalTriggers } = await import('./workflows.ts');
        fireSignalTriggers(w.id, { ...ev, entity_name: company.name, entity_domain: domain });
      }
    }
  }
  return { ok: true };
}

export function webIntentStats(workspaceId: string, days = 30) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  return {
    visits: one<any>('SELECT COUNT(*) AS n FROM web_visits WHERE workspace_id = ? AND created_at >= ?', workspaceId, since)!.n,
    identified: one<any>('SELECT COUNT(*) AS n FROM web_visits WHERE workspace_id = ? AND created_at >= ? AND company_domain IS NOT NULL', workspaceId, since)!.n,
    companies: all<any>('SELECT company_domain AS domain, COUNT(*) AS visits, MAX(created_at) AS last_visit FROM web_visits WHERE workspace_id = ? AND created_at >= ? AND company_domain IS NOT NULL GROUP BY company_domain ORDER BY visits DESC LIMIT 50', workspaceId, since),
  };
}

export { tx };
