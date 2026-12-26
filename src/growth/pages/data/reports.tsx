// Workspace reports for a date range: leads, enrichment, coverage, providers, credits, workflows, signals,
// campaigns, CRM syncs, users, scoring, data quality and revenue attribution, with CSV export per section.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi, fmtNum, ago, download } from '../../api.ts';
import { Button, Card, Stat, ErrorBox, Loading, ChartCard, BarChart, LineChart, HBars, StatusBadge, Callout, KV, Spinner } from '../../ui.tsx';
import { PageHead, RangePicker, daysAgo, dayStr, fillDays, pivotBuckets, shortDay, pct } from './shared.tsx';

export function ReportsPage() {
  const [range, setRange] = useState({ from: daysAgo(30), to: dayStr(new Date()) });
  const qs = `from=${range.from}&to=${range.to}`;
  const r = useApi<any>(`/reports?${qs}`);
  const csv = (section: string) => (
    <Button size="sm" variant="ghost" icon="download" onClick={() => download(api.url(`/reports/${section}.csv?${qs}`))} aria-label={`Download ${section} CSV`}>CSV</Button>
  );
  const d = r.data;
  const days = (rows: any[], keys: string[]) => fillDays(rows ?? [], range.from, range.to, keys);
  return (
    <div className="page">
      <PageHead title="Reports" sub="Pipeline, enrichment, provider, credit and outreach analytics for your workspace.">
        <RangePicker from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        {r.loading && d && <Spinner />}
      </PageHead>
      {r.error ? <ErrorBox error={r.error} onRetry={r.reload} /> : !d ? <Loading /> : (
        <div className="col gap-lg">
          {/* Leads */}
          <Section title="Leads">
            <div className="grid cols-4">
              <Stat label="Companies" value={fmtNum(d.leads.companies)} sub={`+${fmtNum(d.leads.new_companies)} in range`} />
              <Stat label="People" value={fmtNum(d.leads.people)} sub={`+${fmtNum(d.leads.new_people)} in range`} />
              <Stat label="Table rows" value={fmtNum(d.leads.table_rows)} />
              <Stat label="Rows added (range)" value={fmtNum(d.leads.by_day.reduce((t: number, x: any) => t + x.n, 0))} />
            </div>
            <ChartCard title="Table rows added per day" actions={csv('leads')} table={{ columns: ['Day', 'Rows'], rows: d.leads.by_day.map((x: any) => [x.day, fmtNum(x.n)]) }}>
              <BarChart data={days(d.leads.by_day, ['n'])} series={[{ key: 'n', label: 'Rows added' }]} xFormat={shortDay} />
            </ChartCard>
          </Section>

          {/* Enrichment */}
          <Section title="Enrichment">
            <div className="grid cols-4">
              <Stat label="Cells run" value={fmtNum(d.enrichment.cells_run)} />
              <Stat label="Success rate" value={pct(d.enrichment.success_rate)} sub={`${fmtNum(d.enrichment.success)} with a result`} />
              <Stat label="No result" value={fmtNum(d.enrichment.no_result)} />
              <Stat label="Errors" value={fmtNum(d.enrichment.errors)} />
            </div>
            <ChartCard title="Enrichment outcomes per day" actions={csv('enrichment')} table={{ columns: ['Day', 'Success', 'No result', 'Errors'], rows: d.enrichment.by_day.map((x: any) => [x.day, fmtNum(x.success), fmtNum(x.no_result), fmtNum(x.errors)]) }}>
              <BarChart data={days(d.enrichment.by_day, ['success', 'no_result', 'errors'])} series={[{ key: 'success', label: 'Success' }, { key: 'no_result', label: 'No result' }, { key: 'errors', label: 'Errors' }]} xFormat={shortDay} />
            </ChartCard>
          </Section>

          {/* Coverage */}
          <Section title="Coverage & email verification" actions={csv('coverage')}>
            <div className="grid cols-2">
              <ChartCard title="Field coverage (all records)" table={{ columns: ['Field', 'Coverage'], rows: coverageRows(d.coverage).map((c) => [c.label, pct(c.value)]) }}>
                <HBars items={coverageRows(d.coverage)} max={100} format={(v) => pct(v)} />
              </ChartCard>
              <ChartCard title="People by email status" actions={csv('email_verification')} table={{ columns: ['Status', 'People'], rows: d.coverage.email_verification.map((x: any) => [x.status, fmtNum(x.n)]) }}>
                <HBars items={d.coverage.email_verification.map((x: any) => ({ label: String(x.status).replace(/_/g, ' '), value: x.n }))} />
              </ChartCard>
            </div>
          </Section>

          {/* Providers */}
          <Section title="Provider performance" actions={csv('providers')}>
            <Card pad={false}>
              {!d.providers.length ? <div className="faint small" style={{ padding: 16 }}>No provider calls in this range.</div> : (
                <div className="table-wrap">
                  <table className="list">
                    <thead><tr><th>Provider</th><th className="right">Calls</th><th className="right">Found</th><th className="right">Not found</th><th className="right">Errors</th><th className="right">Rate limited</th><th className="right">Hit rate</th><th className="right">Avg latency</th><th className="right">Data credits</th></tr></thead>
                    <tbody>
                      {d.providers.map((p: any) => (
                        <tr key={p.provider}>
                          <td><Link to={`/integrations/${p.provider}`}>{p.provider}</Link></td>
                          <td className="right">{fmtNum(p.calls)}</td>
                          <td className="right">{fmtNum(p.found)}</td>
                          <td className="right">{fmtNum(p.not_found)}</td>
                          <td className="right">{fmtNum(p.errors)}</td>
                          <td className="right">{fmtNum(p.rate_limited)}</td>
                          <td className="right bold">{pct(p.hit_rate)}</td>
                          <td className="right">{p.avg_latency_ms !== null ? `${fmtNum(p.avg_latency_ms)} ms` : '—'}</td>
                          <td className="right">{fmtNum(p.data_credits, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </Section>

          {/* Credits */}
          <Section title="Credits">
            <div className="grid cols-2">
              <ChartCard title="Data credits spent per day" actions={csv('credits')} table={{ columns: ['Day', 'Data credits', 'Actions'], rows: pivotBuckets(d.credits.by_day).map((x) => [x.day, fmtNum(x.data, 2), fmtNum(x.actions)]) }}>
                <BarChart data={days(pivotBuckets(d.credits.by_day), ['data'])} series={[{ key: 'data', label: 'Data credits' }]} xFormat={shortDay} format={(v) => fmtNum(v, 1)} />
              </ChartCard>
              <ChartCard title="Actions per day" table={{ columns: ['Day', 'Actions'], rows: pivotBuckets(d.credits.by_day).map((x) => [x.day, fmtNum(x.actions)]) }}>
                <BarChart data={days(pivotBuckets(d.credits.by_day), ['actions'])} series={[{ key: 'actions', label: 'Actions' }]} xFormat={shortDay} />
              </ChartCard>
              <ChartCard title="Data credits by provider" actions={csv('credits_by_provider')} table={{ columns: ['Provider', 'Bucket', 'Spent'], rows: d.credits.by_provider.map((x: any) => [x.provider, x.bucket, fmtNum(x.spent, 2)]) }}>
                <HBars items={d.credits.by_provider.filter((x: any) => x.bucket === 'data').map((x: any) => ({ label: x.provider, value: Number(x.spent) || 0 }))} format={(v) => fmtNum(v, 2)} />
                {!d.credits.by_provider.some((x: any) => x.bucket === 'data') && <div className="faint small">No data credits spent — only actions (see the table view).</div>}
              </ChartCard>
              <Card title="Refunds">
                <div className="small muted">Data credits returned for waterfall candidates that failed validation, failed calls and similar.</div>
                <div className="bold mt" style={{ fontSize: 22 }}>{fmtNum(d.credits.refunded, 2)}</div>
                
              </Card>
            </div>
          </Section>

          {/* Workflows */}
          <Section title="Workflows">
            <div className="grid cols-2">
              <ChartCard title="Runs per day" actions={csv('workflows')} table={{ columns: ['Day', 'Succeeded', 'Failed'], rows: d.workflows.by_day.map((x: any) => [x.day, fmtNum(x.succeeded), fmtNum(x.failed)]) }}>
                <BarChart data={days(d.workflows.by_day, ['succeeded', 'failed'])} series={[{ key: 'succeeded', label: 'Succeeded' }, { key: 'failed', label: 'Failed' }]} xFormat={shortDay} />
              </ChartCard>
              <ChartCard title="Runs by status" table={{ columns: ['Status', 'Runs'], rows: d.workflows.by_status.map((x: any) => [x.status, fmtNum(x.n)]) }}>
                <HBars items={d.workflows.by_status.map((x: any) => ({ label: String(x.status).replace(/_/g, ' '), value: x.n }))} />
              </ChartCard>
            </div>
            <Card title="Recent failures" pad={false} actions={csv('workflow_failures')}>
              {!d.workflows.recent_failures.length ? <div className="faint small" style={{ padding: 16 }}>No failed runs in this range.</div> : d.workflows.recent_failures.map((f: any) => (
                <Link key={f.id} to={`/workflows/${f.workflow_id}?run=${f.id}`} className="list-item click" style={{ color: 'inherit', textDecoration: 'none' }}>
                  <StatusBadge status="failed" />
                  <div className="grow"><div className="bold ellipsis">{f.name}</div><div className="tiny faint ellipsis">{f.error}</div></div>
                  <span className="tiny faint nowrap">{ago(f.started_at)}</span>
                </Link>
              ))}
            </Card>
          </Section>

          {/* Signals */}
          <Section title="Signals">
            <div className="grid cols-2">
              <ChartCard title="Signals by type" actions={csv('signals')} table={{ columns: ['Type', 'Signals'], rows: d.signals.by_type.map((x: any) => [x.type, fmtNum(x.n)]) }}>
                <HBars items={d.signals.by_type.map((x: any) => ({ label: String(x.type).replace(/_/g, ' '), value: x.n }))} />
              </ChartCard>
              <ChartCard title="Signals detected per day" table={{ columns: ['Day', 'Signals'], rows: d.signals.by_day.map((x: any) => [x.day, fmtNum(x.n)]) }}>
                <LineChart data={days(d.signals.by_day, ['n'])} series={[{ key: 'n', label: 'Signals' }]} xFormat={shortDay} />
              </ChartCard>
            </div>
          </Section>

          {/* Campaigns */}
          <Section title="Campaign performance" actions={csv('campaigns')}>
            <Card pad={false}>
              {!d.campaigns.length ? <div className="faint small" style={{ padding: 16 }}>No campaigns yet. <Link to="/campaigns">Open Campaigns</Link></div> : (
                <div className="table-wrap">
                  <table className="list">
                    <thead><tr><th>Campaign</th><th>Status</th><th className="right">Sent</th><th className="right">Replies</th><th className="right">Reply rate</th><th className="right">Bounces</th><th className="right">Bounce rate</th><th className="right">Unsubscribes</th></tr></thead>
                    <tbody>
                      {d.campaigns.map((c: any) => (
                        <tr key={c.id}>
                          <td className="bold">{c.name}</td>
                          <td><StatusBadge status={c.status} /></td>
                          <td className="right">{fmtNum(c.sent)}</td>
                          <td className="right">{fmtNum(c.replies)}</td>
                          <td className="right bold">{pct(c.reply_rate)}</td>
                          <td className="right">{fmtNum(c.bounces)}</td>
                          <td className="right" style={{ color: c.bounce_rate > 3 ? 'var(--err)' : undefined }}>{pct(c.bounce_rate)}</td>
                          <td className="right">{fmtNum(c.unsubscribes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </Section>

          {/* CRM syncs */}
          <Section title="CRM sync status" actions={csv('crm_syncs')}>
            <Card pad={false}>
              {!d.crm_syncs.length ? <div className="faint small" style={{ padding: 16 }}>No CRM syncs. <Link to="/integrations?tab=syncs">Set one up</Link></div> : (
                <div className="table-wrap">
                  <table className="list">
                    <thead><tr><th>Sync</th><th>Provider</th><th>Direction</th><th>Object</th><th>Last status</th><th>Last run</th><th>Last result</th></tr></thead>
                    <tbody>
                      {d.crm_syncs.map((s: any) => (
                        <tr key={s.id}>
                          <td className="bold">{s.name}</td>
                          <td>{s.provider}</td>
                          <td>{String(s.direction).replace('_', '-')}</td>
                          <td>{s.object}</td>
                          <td><StatusBadge status={s.last_status ?? 'never run'} /></td>
                          <td className="faint nowrap">{ago(s.last_run_at)}</td>
                          <td className="tiny">{s.last_stats?.error ? <span style={{ color: 'var(--err)' }}>{String(s.last_stats.error).slice(0, 120)}</span> : Object.entries(s.last_stats ?? {}).filter(([, v]) => v).map(([k, v]) => `${fmtNum(v)} ${k}`).join(' · ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </Section>

          {/* Users */}
          <Section title="User activity" actions={csv('users')}>
            <Card pad={false}>
              {!d.users.length ? <div className="faint small" style={{ padding: 16 }}>No user activity in this range.</div> : (
                <div className="table-wrap">
                  <table className="list">
                    <thead><tr><th>User</th><th className="right">Audited actions</th><th>Last active</th></tr></thead>
                    <tbody>
                      {d.users.map((u: any) => (
                        <tr key={u.email}><td><div className="bold">{u.name || u.email}</div><div className="tiny faint">{u.email}</div></td><td className="right">{fmtNum(u.actions)}</td><td className="faint">{ago(u.last_active)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </Section>

          {/* Scoring + data quality */}
          <div className="grid cols-2">
            <Section title="Scoring" actions={csv('scoring')}>
              <ChartCard title={`Company score distribution (${fmtNum(d.scoring.companies_scored)} scored)`} table={{ columns: ['Band', 'Companies'], rows: d.scoring.distribution.map((x: any) => [x.band, fmtNum(x.n)]) }}>
                <BarChart data={['0-19', '20-39', '40-59', '60-79', '80-100'].map((b) => ({ x: b, n: d.scoring.distribution.find((x: any) => x.band === b)?.n ?? 0 }))} series={[{ key: 'n', label: 'Companies' }]} />
              </ChartCard>
              <ChartCard title="Account agent priorities" table={{ columns: ['Priority', 'Accounts'], rows: d.scoring.account_agent_priorities.map((x: any) => [x.priority, fmtNum(x.n)]) }}>
                <HBars items={d.scoring.account_agent_priorities.map((x: any) => ({ label: x.priority, value: x.n }))} />
              </ChartCard>
            </Section>
            <Section title="Data quality" actions={csv('data_quality')}>
              <Card>
                <KV items={[
                  ['Duplicate company names', <Link to="/records/companies">{fmtNum(d.data_quality.duplicate_company_names)}</Link>],
                  ['People without a company', fmtNum(d.data_quality.people_without_company)],
                  ['Invalid, disposable or spam-trap emails', fmtNum(d.data_quality.invalid_emails)],
                  ['Table rows with cells in error', fmtNum(d.data_quality.cells_in_error)],
                  ['Suppressed contacts', fmtNum(d.data_quality.suppressed_contacts)],
                ]} />
                <div className="tiny faint mt">Counts cover all records, not just the selected range.</div>
              </Card>
              <Card title="Revenue attribution" actions={csv('attribution')}>
                {d.attribution.available ? (
                  <div className="col">
                    <div className="grid cols-2">
                      <Stat label="Total pipeline" value={fmtNum(d.attribution.total_pipeline)} sub={`${fmtNum(d.attribution.accounts_with_deals)} accounts with deals`} />
                      <Stat label="From replied accounts" value={fmtNum(d.attribution.from_replied_accounts)} sub="Accounts with a campaign reply in range" />
                      <Stat label="From signaled accounts" value={fmtNum(d.attribution.from_signaled_accounts)} sub="Accounts with a signal in range" />
                    </div>
                    <div className="tiny faint">Sums the deal_amount field on company records (in your CRM's currency); an account can count in more than one bucket.</div>
                  </div>
                ) : (
                  <Callout tone="info">Not available: {d.attribution.reason}</Callout>
                )}
              </Card>
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}

function coverageRows(c: any) {
  return [
    { label: 'People with email', value: c.people_with_email },
    { label: 'People with LinkedIn', value: c.people_with_linkedin },
    { label: 'People with phone', value: c.people_with_phone },
    { label: 'Companies with domain', value: c.companies_with_domain },
    { label: 'Companies with industry', value: c.companies_with_industry },
  ].map((x) => ({ ...x, value: Number(x.value) || 0 }));
}

function Section({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="col">
      <div className="row between"><h2>{title}</h2>{actions}</div>
      {children}
    </section>
  );
}
