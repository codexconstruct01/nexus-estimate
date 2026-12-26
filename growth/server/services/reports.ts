// Reporting: workspace dashboards over records, enrichment runs, providers, credits, workflows, signals,
// campaigns, CRM syncs, user activity, scoring and data quality, with date ranges and CSV export per section.
import { one, all, parseJson } from '../db/index.ts';

export interface Range {
  from: string;
  to: string;
}

export function report(workspaceId: string, r: Range) {
  const W = workspaceId;
  const n = (sql: string, ...p: any[]) => one<any>(sql, ...p)?.n ?? 0;
  const runs = one<any>("SELECT COUNT(*) AS total, SUM(status = 'success') AS success, SUM(status = 'no_result') AS no_result, SUM(status = 'error') AS errors, ROUND(SUM(data_credits), 2) AS credits FROM cell_runs WHERE workspace_id = ? AND created_at BETWEEN ? AND ?", W, r.from, r.to)!;
  const people = n('SELECT COUNT(*) AS n FROM people WHERE workspace_id = ?', W);
  const companies = n('SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ?', W);
  const emailStatus = all<any>("SELECT COALESCE(json_extract(data, '$.email_status'), CASE WHEN email IS NULL THEN 'no_email' ELSE 'unverified' END) AS status, COUNT(*) AS n FROM people WHERE workspace_id = ? GROUP BY status ORDER BY n DESC", W);
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  return {
    range: r,
    leads: {
      companies,
      people,
      table_rows: n('SELECT COALESCE(SUM(row_count),0) AS n FROM tables WHERE workspace_id = ?', W),
      new_companies: n('SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ? AND created_at BETWEEN ? AND ?', W, r.from, r.to),
      new_people: n('SELECT COUNT(*) AS n FROM people WHERE workspace_id = ? AND created_at BETWEEN ? AND ?', W, r.from, r.to),
      by_day: all<any>("SELECT substr(created_at,1,10) AS day, COUNT(*) AS n FROM rows WHERE table_id IN (SELECT id FROM tables WHERE workspace_id = ?) AND created_at BETWEEN ? AND ? GROUP BY day ORDER BY day", W, r.from, r.to),
    },
    enrichment: {
      cells_run: runs.total ?? 0,
      success: runs.success ?? 0,
      no_result: runs.no_result ?? 0,
      errors: runs.errors ?? 0,
      success_rate: pct(runs.success ?? 0, runs.total ?? 0),
      by_day: all<any>("SELECT substr(created_at,1,10) AS day, SUM(status = 'success') AS success, SUM(status = 'no_result') AS no_result, SUM(status = 'error') AS errors FROM cell_runs WHERE workspace_id = ? AND created_at BETWEEN ? AND ? GROUP BY day ORDER BY day", W, r.from, r.to),
    },
    coverage: {
      people_with_email: pct(n('SELECT COUNT(*) AS n FROM people WHERE workspace_id = ? AND email IS NOT NULL', W), people),
      people_with_linkedin: pct(n('SELECT COUNT(*) AS n FROM people WHERE workspace_id = ? AND linkedin_url IS NOT NULL', W), people),
      people_with_phone: pct(n("SELECT COUNT(*) AS n FROM people WHERE workspace_id = ? AND (json_extract(data,'$.phone') IS NOT NULL OR json_extract(data,'$.mobile_phone') IS NOT NULL)", W), people),
      companies_with_domain: pct(n('SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ? AND domain IS NOT NULL', W), companies),
      companies_with_industry: pct(n("SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ? AND json_extract(data,'$.industry') IS NOT NULL", W), companies),
      email_verification: emailStatus,
    },
    providers: all<any>(
      `SELECT provider, COUNT(*) AS calls, SUM(status = 'found') AS found, SUM(status = 'not_found') AS not_found, SUM(status = 'error') AS errors, SUM(status = 'rate_limited') AS rate_limited,
         ROUND(100.0 * SUM(status = 'found') / COUNT(*), 1) AS hit_rate, CAST(AVG(latency_ms) AS INTEGER) AS avg_latency_ms, ROUND(SUM(data_credits), 2) AS data_credits
       FROM provider_calls WHERE workspace_id = ? AND created_at BETWEEN ? AND ? GROUP BY provider ORDER BY calls DESC`,
      W,
      r.from,
      r.to,
    ),
    credits: {
      by_day: all<any>("SELECT substr(created_at,1,10) AS day, bucket, ROUND(-SUM(delta), 2) AS spent FROM credit_ledger WHERE workspace_id = ? AND reason = 'spend' AND created_at BETWEEN ? AND ? GROUP BY day, bucket ORDER BY day", W, r.from, r.to),
      by_provider: all<any>("SELECT COALESCE(provider,'other') AS provider, bucket, ROUND(-SUM(delta), 2) AS spent FROM credit_ledger WHERE workspace_id = ? AND reason = 'spend' AND created_at BETWEEN ? AND ? GROUP BY provider, bucket ORDER BY spent DESC", W, r.from, r.to),
      refunded: one<any>("SELECT ROUND(COALESCE(SUM(delta),0), 2) AS n FROM credit_ledger WHERE workspace_id = ? AND reason = 'refund' AND created_at BETWEEN ? AND ?", W, r.from, r.to)!.n,
    },
    workflows: {
      by_status: all<any>('SELECT status, COUNT(*) AS n FROM workflow_runs WHERE workspace_id = ? AND is_test = 0 AND started_at BETWEEN ? AND ? GROUP BY status', W, r.from, r.to),
      by_day: all<any>("SELECT substr(started_at,1,10) AS day, SUM(status = 'succeeded') AS succeeded, SUM(status = 'failed') AS failed FROM workflow_runs WHERE workspace_id = ? AND is_test = 0 AND started_at BETWEEN ? AND ? GROUP BY day ORDER BY day", W, r.from, r.to),
      recent_failures: all<any>("SELECT r.id, r.workflow_id, w.name, r.error, r.started_at FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.workspace_id = ? AND r.status = 'failed' AND r.started_at BETWEEN ? AND ? ORDER BY r.started_at DESC LIMIT 20", W, r.from, r.to),
    },
    signals: {
      by_type: all<any>('SELECT type, COUNT(*) AS n FROM signal_events WHERE workspace_id = ? AND detected_at BETWEEN ? AND ? GROUP BY type ORDER BY n DESC', W, r.from, r.to),
      by_day: all<any>('SELECT substr(detected_at,1,10) AS day, COUNT(*) AS n FROM signal_events WHERE workspace_id = ? AND detected_at BETWEEN ? AND ? GROUP BY day ORDER BY day', W, r.from, r.to),
    },
    campaigns: all<any>(
      `SELECT c.id, c.name, c.status,
         (SELECT COUNT(*) FROM email_messages m WHERE m.campaign_id = c.id AND m.direction = 'out' AND m.status IN ('sent','bounced') AND m.created_at BETWEEN ? AND ?) AS sent,
         (SELECT COUNT(*) FROM email_events e WHERE e.campaign_id = c.id AND e.type = 'reply' AND e.created_at BETWEEN ? AND ?) AS replies,
         (SELECT COUNT(*) FROM email_events e WHERE e.campaign_id = c.id AND e.type = 'bounce' AND e.created_at BETWEEN ? AND ?) AS bounces,
         (SELECT COUNT(*) FROM email_events e WHERE e.campaign_id = c.id AND e.type = 'unsubscribe' AND e.created_at BETWEEN ? AND ?) AS unsubscribes
       FROM campaigns c WHERE c.workspace_id = ? AND c.status <> 'archived' ORDER BY c.created_at DESC`,
      r.from, r.to, r.from, r.to, r.from, r.to, r.from, r.to, W,
    ).map((c) => ({ ...c, reply_rate: pct(c.replies, c.sent), bounce_rate: pct(c.bounces, c.sent) })),
    crm_syncs: all<any>('SELECT id, name, provider, direction, object, last_status, last_run_at, last_stats FROM integration_syncs WHERE workspace_id = ?', W).map((s) => ({ ...s, last_stats: parseJson(s.last_stats, {}) })),
    users: all<any>('SELECT u.name, u.email, COUNT(*) AS actions, MAX(a.created_at) AS last_active FROM audit_logs a JOIN users u ON u.id = a.actor_id WHERE a.workspace_id = ? AND a.created_at BETWEEN ? AND ? GROUP BY a.actor_id ORDER BY actions DESC', W, r.from, r.to),
    scoring: {
      companies_scored: n('SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ? AND score IS NOT NULL', W),
      distribution: all<any>("SELECT CASE WHEN score >= 80 THEN '80-100' WHEN score >= 60 THEN '60-79' WHEN score >= 40 THEN '40-59' WHEN score >= 20 THEN '20-39' ELSE '0-19' END AS band, COUNT(*) AS n FROM companies WHERE workspace_id = ? AND score IS NOT NULL GROUP BY band ORDER BY band DESC", W),
      account_agent_priorities: all<any>("SELECT COALESCE(s.priority,'unreviewed') AS priority, COUNT(*) AS n FROM account_agent_states s JOIN account_agent_programs p ON p.id = s.program_id WHERE p.workspace_id = ? GROUP BY s.priority", W),
    },
    data_quality: {
      duplicate_company_names: n('SELECT COUNT(*) AS n FROM (SELECT LOWER(name) AS k, COUNT(*) AS c FROM companies WHERE workspace_id = ? AND name <> \'\' GROUP BY k HAVING c > 1)', W),
      people_without_company: n('SELECT COUNT(*) AS n FROM people WHERE workspace_id = ? AND company_id IS NULL', W),
      invalid_emails: n("SELECT COUNT(*) AS n FROM people WHERE workspace_id = ? AND json_extract(data,'$.email_status') IN ('invalid','disposable','spamtrap')", W),
      cells_in_error: n("SELECT COUNT(*) AS n FROM rows WHERE table_id IN (SELECT id FROM tables WHERE workspace_id = ?) AND cells LIKE '%\"s\":\"error\"%'", W),
      suppressed_contacts: n('SELECT COUNT(*) AS n FROM suppressions WHERE workspace_id = ?', W),
    },
    attribution: attribution(W, r),
  };
}

// Revenue attribution needs deal amounts linked to companies (imported from a CRM or set on records).
function attribution(W: string, r: Range) {
  const rows = all<any>("SELECT id, name, CAST(json_extract(data,'$.deal_amount') AS REAL) AS amount FROM companies WHERE workspace_id = ? AND json_extract(data,'$.deal_amount') IS NOT NULL", W);
  if (!rows.length) return { available: false, reason: 'No deal amounts on company records. Import deals from your CRM (map an amount field to deal_amount) to enable attribution.' };
  const touched = new Set(all<any>("SELECT DISTINCT p.company_id AS id FROM email_events e JOIN campaign_enrollments ce ON ce.id = e.enrollment_id JOIN people p ON p.id = ce.person_id WHERE e.workspace_id = ? AND e.type = 'reply' AND e.created_at BETWEEN ? AND ?", W, r.from, r.to).map((x) => x.id));
  const signaled = new Set(all<any>('SELECT DISTINCT entity_id AS id FROM signal_events WHERE workspace_id = ? AND detected_at BETWEEN ? AND ?', W, r.from, r.to).map((x) => x.id));
  const sum = (f: (x: any) => boolean) => Math.round(rows.filter(f).reduce((t, x) => t + (x.amount || 0), 0));
  return { available: true, total_pipeline: sum(() => true), from_replied_accounts: sum((x) => touched.has(x.id)), from_signaled_accounts: sum((x) => signaled.has(x.id)), accounts_with_deals: rows.length };
}

// Single-value sections become metric/value rows.
const metricRows = (o: Record<string, any>) => Object.entries(o).filter(([, v]) => v === null || typeof v !== 'object').map(([metric, value]) => ({ metric, value }));

// Flattens one report section into CSV-ready rows.
export function sectionRows(rep: any, section: string): Record<string, any>[] {
  const pick: Record<string, any> = {
    coverage: metricRows(rep.coverage),
    scoring: [{ group: 'summary', key: 'companies_scored', n: rep.scoring.companies_scored }, ...rep.scoring.distribution.map((d: any) => ({ group: 'score_band', key: d.band, n: d.n })), ...rep.scoring.account_agent_priorities.map((d: any) => ({ group: 'account_agent_priority', key: d.priority, n: d.n }))],
    data_quality: metricRows(rep.data_quality),
    attribution: metricRows(rep.attribution),
    providers: rep.providers,
    campaigns: rep.campaigns,
    users: rep.users,
    credits: rep.credits.by_day,
    credits_by_provider: rep.credits.by_provider,
    enrichment: rep.enrichment.by_day,
    workflows: rep.workflows.by_day,
    workflow_failures: rep.workflows.recent_failures,
    signals: rep.signals.by_type,
    leads: rep.leads.by_day,
    crm_syncs: rep.crm_syncs.map((s: any) => ({ ...s, last_stats: JSON.stringify(s.last_stats) })),
    email_verification: rep.coverage.email_verification,
  };
  return pick[section] ?? [];
}
