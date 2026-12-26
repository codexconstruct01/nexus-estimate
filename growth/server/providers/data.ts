// API-keyed people/company data vendors: Apollo, Hunter, People Data Labs, ZeroBounce, NeverBounce.
// Every base URL goes through apiBase() so tests can point adapters at a local mock (test env flag only).
import type { ProviderDef, ProviderCtx, SearchFilters, FieldDef, OpResult } from './types.ts';
import { httpJson, apiBase, found, notFound, compact, ProviderError, ProviderRateLimited } from './types.ts';
import { toDomain } from '../lib/fetcher.ts';

const NOTES = 'Implemented from vendor API docs; not yet exercised against the live API.';

export type EmailStatus = 'valid' | 'invalid' | 'catch_all' | 'unknown' | 'disposable' | 'spamtrap' | 'abuse' | 'do_not_mail';

function secretOf(ctx: ProviderCtx, provider: string, ...keys: string[]): string {
  for (const k of keys) {
    const v = ctx.secret?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  throw new ProviderError(`${provider} credential is missing "${keys[0]}"`);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined);
// Some vendors return `true` instead of a value for fields outside the plan; keep only real strings.
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : undefined);
const withScheme = (u: unknown) => {
  const s = str(u);
  return s ? (/^https?:\/\//i.test(s) ? s : `https://${s}`) : undefined;
};
const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : dflt;
};
const is404 = (e: any) => e instanceof ProviderError && e.status === 404;

// Verifier results: "unknown" is inconclusive, so it is returned as not_found to let a waterfall try the next verifier.
function verdict(email: string, status: EmailStatus, extra: Record<string, any>, raw: unknown): OpResult {
  const data = compact({ email, email_status: status, ...extra });
  return status === 'unknown' ? notFound(data, raw) : found(data, raw);
}

const personInputs: FieldDef[] = [
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'linkedin_url', label: 'LinkedIn URL', type: 'url' },
  { key: 'first_name', label: 'First name' },
  { key: 'last_name', label: 'Last name' },
  { key: 'full_name', label: 'Full name' },
  { key: 'company_domain', label: 'Company domain', type: 'url' },
  { key: 'company_name', label: 'Company name' },
];

const personOutputs: FieldDef[] = [
  { key: 'full_name', label: 'Full name' },
  { key: 'work_email', label: 'Work email', type: 'email' },
  { key: 'job_title', label: 'Job title' },
  { key: 'seniority', label: 'Seniority' },
  { key: 'linkedin_url', label: 'LinkedIn URL', type: 'url' },
  { key: 'phone', label: 'Phone', type: 'phone' },
  { key: 'company_name', label: 'Company name' },
  { key: 'company_domain', label: 'Company domain' },
];

const companyOutputs: FieldDef[] = [
  { key: 'company_name', label: 'Company name' },
  { key: 'company_domain', label: 'Domain' },
  { key: 'description', label: 'Description' },
  { key: 'industry', label: 'Industry' },
  { key: 'headcount', label: 'Employees', type: 'number' },
  { key: 'company_linkedin', label: 'LinkedIn URL', type: 'url' },
  { key: 'company_phone', label: 'Phone', type: 'phone' },
  { key: 'founded_year', label: 'Founded', type: 'number' },
  { key: 'tech_stack', label: 'Technologies', type: 'array' },
];

const verifyOutputs: FieldDef[] = [
  { key: 'email_status', label: 'Email status', description: 'valid | invalid | catch_all | unknown | disposable | spamtrap | abuse | do_not_mail' },
  { key: 'email_status_raw', label: 'Vendor status' },
];

function nameParts(input: Record<string, any>) {
  let first = str(input.first_name);
  let last = str(input.last_name);
  const full = str(input.full_name) ?? ([first, last].filter(Boolean).join(' ') || undefined);
  if (full && !first && !last) {
    const parts = full.split(/\s+/);
    first = parts[0];
    last = parts.length > 1 ? parts.slice(1).join(' ') : undefined;
  }
  return { first, last, full };
}

function headcountRange(f: SearchFilters): string | null {
  if (f.headcount_min == null && f.headcount_max == null) return null;
  return `${Math.max(1, Math.floor(f.headcount_min ?? 1))},${Math.floor(f.headcount_max ?? 1_000_000)}`;
}

// ---------------------------------------------------------------- Apollo

const APOLLO = 'https://api.apollo.io';

function apollo(ctx: ProviderCtx, path: string, opts: { method?: string; query?: Record<string, any> } = {}) {
  return httpJson(`${apiBase(ctx, APOLLO)}${path}`, {
    ...opts,
    headers: { 'x-api-key': secretOf(ctx, 'Apollo', 'api_key'), 'content-type': 'application/json', 'cache-control': 'no-cache' },
  });
}

const APOLLO_SENIORITY: Record<string, string> = {
  cxo: 'c_suite', c_level: 'c_suite', 'c-suite': 'c_suite', executive: 'c_suite', vice_president: 'vp', head_of: 'head', junior: 'entry', training: 'intern',
};
const apolloSeniority = (s: string) => {
  const k = s.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return APOLLO_SENIORITY[k] ?? APOLLO_SENIORITY[s.trim().toLowerCase()] ?? k;
};

function apolloPerson(p: any) {
  const org = p.organization ?? {};
  const email = str(p.email);
  const phone = p.phone_numbers?.find?.((n: any) => n?.sanitized_number || n?.raw_number);
  return compact({
    apollo_id: p.id,
    full_name: str(p.name) ?? ([p.first_name, p.last_name].filter(Boolean).join(' ') || undefined),
    first_name: p.first_name,
    last_name: p.last_name,
    // Apollo returns a placeholder address when the email is locked for the plan.
    work_email: email && !/email_not_unlocked/i.test(email) ? email : undefined,
    apollo_email_status: p.email_status,
    job_title: p.title,
    headline: p.headline,
    seniority: p.seniority,
    departments: p.departments,
    linkedin_url: p.linkedin_url,
    twitter_url: p.twitter_url,
    phone: phone?.sanitized_number ?? phone?.raw_number,
    city: p.city,
    state: p.state,
    country: p.country,
    company_name: org.name,
    company_domain: org.primary_domain ?? toDomain(org.website_url) ?? undefined,
    company_linkedin: org.linkedin_url,
    headcount: org.estimated_num_employees,
    industry: org.industry,
  });
}

function apolloOrg(o: any) {
  return compact({
    apollo_id: o.id,
    company_name: o.name,
    company_domain: o.primary_domain ?? toDomain(o.website_url) ?? undefined,
    website: o.website_url,
    company_linkedin: o.linkedin_url,
    twitter_url: o.twitter_url,
    facebook_url: o.facebook_url,
    company_phone: o.primary_phone?.sanitized_number ?? o.sanitized_phone ?? o.phone,
    founded_year: o.founded_year,
    headcount: o.estimated_num_employees,
    industry: o.industry,
    industries: o.industries,
    keywords: o.keywords,
    description: o.short_description,
    address: o.raw_address,
    city: o.city,
    state: o.state,
    country: o.country,
    postal_code: o.postal_code,
    tech_stack: strings(o.technology_names) ?? (Array.isArray(o.current_technologies) ? o.current_technologies.map((t: any) => t?.name).filter(Boolean) : undefined),
    annual_revenue: o.annual_revenue,
    total_funding: o.total_funding,
    latest_funding_stage: o.latest_funding_stage,
    latest_funding_date: o.latest_funding_round_date,
    ticker: o.publicly_traded_symbol,
  });
}

const apolloProvider: ProviderDef = {
  id: 'apollo',
  name: 'Apollo',
  categories: ['people_data', 'company_data', 'email', 'phone'],
  description: 'People and company enrichment plus prospect search from the Apollo database.',
  website: 'https://www.apollo.io',
  auth: {
    type: 'api_key',
    fields: [{ key: 'api_key', label: 'API key', secret: true, help: 'Settings > Integrations > API. People search requires a master API key.' }],
    docsUrl: 'https://docs.apollo.io/reference/authentication',
  },
  rateLimit: { perMinute: 100, concurrency: 5 },
  notes: NOTES,
  operations: [
    {
      id: 'enrich_person',
      label: 'Enrich person',
      description: 'Match a person by email, LinkedIn URL, or name plus company and return work email, title, seniority and company.',
      kind: 'enrich',
      provides: ['work_email', 'job_title', 'linkedin_url', 'person_profile', 'phone'],
      inputs: [...personInputs, { key: 'apollo_id', label: 'Apollo person ID' }],
      outputs: [...personOutputs, { key: 'apollo_id', label: 'Apollo person ID' }],
      credits: 3,
      async run(input, ctx) {
        const { first, last, full } = nameParts(input);
        const domain = toDomain(input.company_domain) ?? undefined;
        const email = str(input.email);
        const linkedin = str(input.linkedin_url);
        const id = str(input.apollo_id);
        if (!email && !linkedin && !id && !(full && (domain || str(input.company_name)))) {
          throw new ProviderError('Apollo person enrichment needs an email, a LinkedIn URL, or a name plus company domain/name');
        }
        const res = await apollo(ctx, '/api/v1/people/match', {
          method: 'POST',
          query: {
            id,
            email,
            linkedin_url: linkedin,
            first_name: first,
            last_name: last,
            name: first || last ? undefined : full,
            domain,
            organization_name: str(input.company_name),
            reveal_personal_emails: false,
          },
        });
        const p = res?.person;
        if (!p || !p.id) return notFound({}, res);
        const data = apolloPerson(p);
        return data.work_email || data.job_title || data.linkedin_url ? found(data, res, ['apollo']) : notFound(data, res);
      },
    },
    {
      id: 'enrich_company',
      label: 'Enrich company',
      description: 'Company firmographics by domain: headcount, industry, location, technologies, funding.',
      kind: 'enrich',
      provides: ['company_profile', 'headcount', 'industry', 'tech_stack', 'funding', 'revenue', 'company_linkedin', 'company_phone', 'description'],
      inputs: [{ key: 'domain', label: 'Company domain', type: 'url', required: true }],
      outputs: [...companyOutputs, { key: 'total_funding', label: 'Total funding', type: 'number' }, { key: 'latest_funding_stage', label: 'Latest funding stage' }],
      credits: 1,
      async run(input, ctx) {
        const domain = toDomain(input.domain);
        if (!domain) throw new ProviderError('A valid company domain is required');
        const res = await apollo(ctx, '/api/v1/organizations/enrich', { query: { domain } });
        const o = res?.organization;
        if (!o || !o.id) return notFound({}, res);
        return found(apolloOrg(o), res, ['apollo']);
      },
    },
  ],
  search: [
    {
      entity: 'people',
      label: 'Apollo people search',
      supports: ['job_titles', 'seniorities', 'countries', 'states', 'cities', 'domains', 'headcount_min', 'headcount_max', 'keywords', 'limit', 'page'],
      credits: 0.1,
      async run(f, ctx) {
        const perPage = clamp(f.limit, 1, 100, 25);
        const page = clamp(f.page, 1, 500, 1);
        const query: Record<string, any> = { page, per_page: perPage };
        if (f.job_titles?.length) query['person_titles[]'] = f.job_titles;
        if (f.seniorities?.length) query['person_seniorities[]'] = f.seniorities.map(apolloSeniority);
        const locations = [...(f.cities ?? []), ...(f.states ?? []), ...(f.countries ?? [])];
        if (locations.length) query['person_locations[]'] = locations;
        if (f.domains?.length) query['q_organization_domains_list[]'] = f.domains.map((d) => toDomain(d) ?? d);
        const range = headcountRange(f);
        if (range) query['organization_num_employees_ranges[]'] = [range];
        if (f.keywords) query.q_keywords = f.keywords;
        const res = await apollo(ctx, '/api/v1/mixed_people/api_search', { method: 'POST', query });
        const people: any[] = res?.people ?? [];
        const total = typeof res?.total_entries === 'number' ? res.total_entries : res?.pagination?.total_entries ?? null;
        return {
          records: people.map((p) =>
            compact({
              apollo_id: p.id,
              first_name: p.first_name,
              last_name: p.last_name,
              last_name_obfuscated: p.last_name_obfuscated,
              job_title: p.title,
              company_name: p.organization?.name,
              has_email: p.has_email,
              has_direct_phone: p.has_direct_phone,
            }),
          ),
          total,
          nextPage: total != null && page * perPage < Math.min(total, 50_000) && page < 500 ? page + 1 : null,
          source: 'apollo',
          notes: ['Apollo people search returns no contact data and obfuscated last names; run Apollo person enrichment (by Apollo ID) to reveal emails.'],
        };
      },
    },
    {
      entity: 'companies',
      label: 'Apollo company search',
      supports: ['keywords', 'industries', 'names', 'domains', 'countries', 'states', 'cities', 'headcount_min', 'headcount_max', 'revenue_min', 'revenue_max', 'technologies', 'sic_codes', 'limit', 'page'],
      credits: 0.1,
      async run(f, ctx) {
        const perPage = clamp(f.limit, 1, 100, 25);
        const page = clamp(f.page, 1, 500, 1);
        const query: Record<string, any> = { page, per_page: perPage };
        const tags = [...(f.keywords ? f.keywords.split(',').map((s) => s.trim()).filter(Boolean) : []), ...(f.industries ?? [])];
        if (tags.length) query['q_organization_keyword_tags[]'] = tags;
        if (f.names?.length) query.q_organization_name = f.names[0];
        if (f.domains?.length) query['q_organization_domains_list[]'] = f.domains.map((d) => toDomain(d) ?? d);
        const locations = [...(f.cities ?? []), ...(f.states ?? []), ...(f.countries ?? [])];
        if (locations.length) query['organization_locations[]'] = locations;
        const range = headcountRange(f);
        if (range) query['organization_num_employees_ranges[]'] = [range];
        if (f.revenue_min != null) query['revenue_range[min]'] = Math.floor(f.revenue_min);
        if (f.revenue_max != null) query['revenue_range[max]'] = Math.floor(f.revenue_max);
        // Apollo technology UIDs are lowercase snake_case names (e.g. google_analytics).
        if (f.technologies?.length) query['currently_using_any_of_technology_uids[]'] = f.technologies.map((t) => t.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
        if (f.sic_codes?.length) query['organization_sic_codes[]'] = f.sic_codes;
        const res = await apollo(ctx, '/api/v1/mixed_companies/search', { method: 'POST', query });
        const orgs: any[] = [...(res?.organizations ?? []), ...(res?.accounts ?? [])];
        const total = res?.pagination?.total_entries ?? null;
        const notes = f.names && f.names.length > 1 ? ['Apollo company search accepts one name filter; only the first name was used.'] : undefined;
        return {
          records: orgs.map(apolloOrg),
          total,
          nextPage: total != null && page * perPage < Math.min(total, 50_000) && page < 500 ? page + 1 : null,
          source: 'apollo',
          notes,
        };
      },
    },
  ],
  async test(ctx) {
    const res = await apollo(ctx, '/api/v1/auth/health');
    return res?.is_logged_in ? { ok: true, detail: 'Apollo API key accepted' } : { ok: false, detail: 'Apollo did not accept the API key' };
  },
};

// ---------------------------------------------------------------- Hunter

const HUNTER = 'https://api.hunter.io';

function hunter(ctx: ProviderCtx, path: string, query: Record<string, any>) {
  return httpJson(`${apiBase(ctx, HUNTER)}${path}`, { query, headers: { 'x-api-key': secretOf(ctx, 'Hunter', 'api_key') } });
}

function hunterStatus(status: unknown, result?: unknown): EmailStatus {
  switch (status) {
    case 'valid':
      return 'valid';
    case 'invalid':
      return 'invalid';
    case 'accept_all':
      return 'catch_all';
    case 'disposable':
      return 'disposable';
    case 'webmail':
      return result === 'deliverable' ? 'valid' : 'unknown';
    default:
      return 'unknown';
  }
}

const hunterProvider: ProviderDef = {
  id: 'hunter',
  name: 'Hunter',
  categories: ['email', 'verification', 'company_data'],
  description: 'Find and verify professional email addresses; domain search and company enrichment.',
  website: 'https://hunter.io',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true }], docsUrl: 'https://hunter.io/api-documentation/v2' },
  rateLimit: { perMinute: 300, concurrency: 5 },
  notes: NOTES,
  operations: [
    {
      id: 'email_finder',
      label: 'Find work email',
      description: 'Find the most likely work email from a first name, last name and company domain.',
      kind: 'enrich',
      provides: ['work_email'],
      inputs: [
        { key: 'first_name', label: 'First name' },
        { key: 'last_name', label: 'Last name' },
        { key: 'full_name', label: 'Full name' },
        { key: 'domain', label: 'Company domain', type: 'url' },
        { key: 'company_name', label: 'Company name' },
      ],
      outputs: [
        { key: 'work_email', label: 'Work email', type: 'email' },
        { key: 'confidence', label: 'Confidence (0-100)', type: 'number' },
        { key: 'email_status', label: 'Email status' },
        { key: 'job_title', label: 'Job title' },
        { key: 'linkedin_url', label: 'LinkedIn URL', type: 'url' },
        { key: 'phone', label: 'Phone', type: 'phone' },
      ],
      credits: 2,
      async run(input, ctx) {
        const domain = toDomain(input.domain) ?? undefined;
        const company = str(input.company_name);
        const first = str(input.first_name);
        const last = str(input.last_name);
        const full = str(input.full_name);
        if (!(domain || company) || !((first && last) || full)) {
          throw new ProviderError('Hunter email finder needs a first and last name (or full name) and a company domain or name');
        }
        let res: any;
        try {
          res = await hunter(ctx, '/v2/email-finder', first && last ? { domain, company: domain ? undefined : company, first_name: first, last_name: last } : { domain, company: domain ? undefined : company, full_name: full });
        } catch (e) {
          if (is404(e)) return notFound();
          throw e;
        }
        const d = res?.data;
        if (!d?.email) return notFound({}, res);
        return found(
          compact({
            work_email: d.email,
            confidence: d.score,
            email_status: d.verification?.status ? hunterStatus(d.verification.status) : undefined,
            job_title: d.position,
            linkedin_url: d.linkedin_url,
            phone: d.phone_number,
            company_name: d.company,
            company_domain: d.domain,
            sources_count: Array.isArray(d.sources) ? d.sources.length : undefined,
          }),
          res,
          ['hunter'],
        );
      },
    },
    {
      id: 'email_verifier',
      label: 'Verify email',
      description: 'SMTP-level deliverability check for one email address.',
      kind: 'verify',
      provides: ['email_status'],
      inputs: [{ key: 'email', label: 'Email', type: 'email', required: true }],
      outputs: [...verifyOutputs, { key: 'score', label: 'Score', type: 'number' }],
      credits: 0.5,
      chargeOn: 'attempt',
      async run(input, ctx) {
        const email = String(input.email).trim();
        const res = await hunter(ctx, '/v2/email-verifier', { email });
        const d = res?.data;
        // Hunter answers 202 without a final status while a slow SMTP check is still running.
        if (!d?.status) throw new ProviderError('Hunter verification is still in progress; retry shortly', { retryable: true });
        return verdict(email, hunterStatus(d.status, d.result), { email_status_raw: d.status, score: d.score, mx_records: d.mx_records, smtp_check: d.smtp_check }, res);
      },
    },
    {
      id: 'domain_search',
      label: 'Domain search',
      description: 'Email addresses Hunter has found at a company domain, with names, positions and the email pattern.',
      kind: 'enrich',
      provides: ['company_profile'],
      inputs: [
        { key: 'domain', label: 'Company domain', type: 'url', required: true },
        { key: 'limit', label: 'Max emails (1-100)', type: 'number' },
        { key: 'type', label: 'Type (personal or generic)' },
        { key: 'seniority', label: 'Seniority (junior, senior, executive)' },
        { key: 'department', label: 'Department' },
      ],
      outputs: [
        { key: 'emails', label: 'Emails', type: 'json' },
        { key: 'pattern', label: 'Email pattern' },
        { key: 'company_name', label: 'Organization' },
        { key: 'accept_all', label: 'Accept-all domain', type: 'boolean' },
        { key: 'total', label: 'Total emails', type: 'number' },
      ],
      credits: 2,
      async run(input, ctx) {
        const domain = toDomain(input.domain);
        if (!domain) throw new ProviderError('A valid company domain is required');
        const res = await hunter(ctx, '/v2/domain-search', {
          domain,
          limit: clamp(input.limit, 1, 100, 10),
          type: str(input.type),
          seniority: str(input.seniority),
          department: str(input.department),
        });
        const d = res?.data ?? {};
        const emails = (d.emails ?? []).map((e: any) =>
          compact({
            email: e.value,
            type: e.type,
            confidence: e.confidence,
            first_name: e.first_name,
            last_name: e.last_name,
            job_title: e.position,
            seniority: e.seniority,
            department: e.department,
            linkedin_url: e.linkedin,
            phone: e.phone_number,
            email_status: e.verification?.status ? hunterStatus(e.verification.status) : undefined,
          }),
        );
        if (!emails.length && !d.pattern) return notFound({}, res);
        return found(compact({ emails, pattern: d.pattern, company_name: d.organization, accept_all: d.accept_all, total: res?.meta?.results }), res, ['hunter']);
      },
    },
    {
      id: 'enrich_company',
      label: 'Enrich company',
      description: 'Company profile by domain: industry, size, location, technologies and funding.',
      kind: 'enrich',
      provides: ['company_profile', 'industry', 'headcount', 'tech_stack', 'description', 'company_linkedin', 'funding'],
      inputs: [{ key: 'domain', label: 'Company domain', type: 'url', required: true }],
      outputs: companyOutputs,
      credits: 1,
      async run(input, ctx) {
        const domain = toDomain(input.domain);
        if (!domain) throw new ProviderError('A valid company domain is required');
        let res: any;
        try {
          res = await hunter(ctx, '/v2/companies/find', { domain });
        } catch (e) {
          if (is404(e)) return notFound();
          throw e;
        }
        const c = res?.data;
        if (!c || !(c.name || c.domain)) return notFound({}, res);
        const handle = str(c.linkedin?.handle);
        return found(
          compact({
            company_name: c.name,
            legal_name: c.legalName,
            company_domain: c.domain,
            description: c.description,
            industry: c.category?.industry,
            sector: c.category?.sector,
            tags: strings(c.tags),
            headcount_range: c.metrics?.employees,
            headcount: typeof c.metrics?.employeesCount === 'number' ? c.metrics.employeesCount : undefined,
            founded_year: c.foundedYear,
            location: c.location,
            country: c.geo?.country,
            company_phone: c.phone,
            company_linkedin: handle ? `https://www.linkedin.com/${handle.replace(/^\//, '')}` : undefined,
            tech_stack: strings(c.tech),
            funding_rounds: Array.isArray(c.fundingRounds) && c.fundingRounds.length ? c.fundingRounds : undefined,
          }),
          res,
          ['hunter'],
        );
      },
    },
  ],
  async test(ctx) {
    const res = await hunter(ctx, '/v2/account', {});
    const plan = res?.data?.plan_name;
    return { ok: true, detail: plan ? `Hunter key accepted (plan: ${plan})` : 'Hunter key accepted' };
  },
};

// ---------------------------------------------------------------- People Data Labs

const PDL = 'https://api.peopledatalabs.com';
const PDL_SIZES: [string, number, number][] = [
  ['1-10', 1, 10], ['11-50', 11, 50], ['51-200', 51, 200], ['201-500', 201, 500], ['501-1000', 501, 1000],
  ['1001-5000', 1001, 5000], ['5001-10000', 5001, 10000], ['10001+', 10001, Number.MAX_SAFE_INTEGER],
];
const PDL_LEVEL: Record<string, string> = { c_suite: 'cxo', 'c-suite': 'cxo', c_level: 'cxo', founder: 'owner', head: 'director', intern: 'training', vice_president: 'vp' };

function pdl(ctx: ProviderCtx, path: string, opts: { method?: string; query?: Record<string, any>; body?: unknown } = {}) {
  return httpJson(`${apiBase(ctx, PDL)}${path}`, { ...opts, headers: { 'x-api-key': secretOf(ctx, 'People Data Labs', 'api_key') } });
}

function pdlPerson(p: any, likelihood?: number) {
  return compact({
    pdl_id: p.id,
    full_name: str(p.full_name),
    first_name: str(p.first_name),
    last_name: str(p.last_name),
    work_email: str(p.work_email),
    personal_emails: strings(p.personal_emails),
    mobile_phone: str(p.mobile_phone),
    phone_numbers: strings(p.phone_numbers),
    linkedin_url: withScheme(p.linkedin_url),
    job_title: str(p.job_title),
    job_title_role: str(p.job_title_role),
    seniority: strings(p.job_title_levels),
    job_start_date: str(p.job_start_date),
    company_name: str(p.job_company_name),
    company_domain: toDomain(p.job_company_website) ?? undefined,
    company_linkedin: withScheme(p.job_company_linkedin_url),
    company_size: str(p.job_company_size),
    industry: str(p.job_company_industry) ?? str(p.industry),
    location: str(p.location_name),
    country: str(p.location_country),
    likelihood,
  });
}

function pdlCompany(c: any) {
  return compact({
    pdl_id: c.id,
    company_name: str(c.display_name) ?? str(c.name),
    company_domain: toDomain(c.website) ?? undefined,
    description: str(c.summary),
    headline: str(c.headline),
    industry: str(c.industry),
    headcount: typeof c.employee_count === 'number' ? c.employee_count : undefined,
    size: str(c.size),
    founded_year: typeof c.founded === 'number' ? c.founded : undefined,
    company_linkedin: withScheme(c.linkedin_url),
    location: str(c.location?.name),
    country: str(c.location?.country),
    tags: strings(c.tags),
    total_funding: typeof c.total_funding_raised === 'number' ? c.total_funding_raised : undefined,
    latest_funding_stage: str(c.latest_funding_stage),
    last_funding_date: str(c.last_funding_date),
    revenue_range: str(c.inferred_revenue),
    ticker: str(c.ticker),
    likelihood: c.likelihood,
  });
}

function pdlCompanyQuery(input: Record<string, any>) {
  const website = toDomain(input.domain) ?? undefined;
  const name = str(input.name);
  const profile = str(input.linkedin_url);
  if (!website && !name && !profile) throw new ProviderError('PDL company enrichment needs a domain, name or LinkedIn URL');
  return { website, name, profile };
}

const lower = (xs: string[]) => xs.map((x) => x.trim().toLowerCase()).filter(Boolean);

async function pdlSearch(ctx: ProviderCtx, path: string, must: any[], f: SearchFilters, map: (r: any) => Record<string, any>, notes: string[]) {
  if (!must.length) throw new ProviderError('People Data Labs search needs at least one filter');
  if ((f.page ?? 1) > 1) {
    return { records: [], total: null, nextPage: null, source: 'pdl', notes: [...notes, 'PDL paginates with scroll tokens; only the first page (up to 100 records) is available here.'] };
  }
  let res: any;
  try {
    res = await pdl(ctx, path, { method: 'POST', body: { query: { bool: { must } }, size: clamp(f.limit, 1, 100, 25) } });
  } catch (e) {
    // PDL answers 404 when a search matches nothing.
    if (is404(e)) return { records: [], total: 0, nextPage: null, source: 'pdl', notes };
    throw e;
  }
  return { records: (res?.data ?? []).map(map), total: typeof res?.total === 'number' ? res.total : null, nextPage: null, source: 'pdl', notes };
}

const pdlProvider: ProviderDef = {
  id: 'pdl',
  name: 'People Data Labs',
  categories: ['people_data', 'company_data', 'email', 'phone'],
  description: 'Person and company enrichment and Elasticsearch-style search over the PDL datasets.',
  website: 'https://www.peopledatalabs.com',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true }], docsUrl: 'https://docs.peopledatalabs.com/docs/authentication' },
  rateLimit: { perMinute: 100, concurrency: 5 },
  notes: NOTES,
  operations: [
    {
      id: 'enrich_person',
      label: 'Enrich person',
      description: 'Match a person by email, LinkedIn URL, phone, or name plus company.',
      kind: 'enrich',
      provides: ['work_email', 'personal_email', 'mobile_phone', 'phone', 'linkedin_url', 'job_title', 'person_profile'],
      inputs: [...personInputs, { key: 'phone', label: 'Phone (with + country code)', type: 'phone' }, { key: 'min_likelihood', label: 'Minimum likelihood (1-10)', type: 'number' }],
      outputs: [...personOutputs, { key: 'mobile_phone', label: 'Mobile phone', type: 'phone' }, { key: 'personal_emails', label: 'Personal emails', type: 'array' }, { key: 'likelihood', label: 'Match likelihood', type: 'number' }],
      credits: 3,
      async run(input, ctx) {
        const { first, last, full } = nameParts(input);
        const company = toDomain(input.company_domain) ?? str(input.company_name);
        const email = str(input.email);
        const profile = str(input.linkedin_url);
        const phone = str(input.phone);
        if (!email && !profile && !phone && !(full && company)) throw new ProviderError('PDL person enrichment needs an email, LinkedIn URL, phone, or name plus company');
        let res: any;
        try {
          res = await pdl(ctx, '/v5/person/enrich', {
            query: {
              email,
              profile,
              phone,
              first_name: first && last ? first : undefined,
              last_name: first && last ? last : undefined,
              name: first && last ? undefined : full,
              company,
              min_likelihood: input.min_likelihood ? clamp(input.min_likelihood, 1, 10, 2) : undefined,
            },
          });
        } catch (e) {
          if (is404(e)) return notFound();
          throw e;
        }
        if (!res?.data) return notFound({}, res);
        const data = pdlPerson(res.data, res.likelihood);
        data.phone = data.mobile_phone ?? data.phone_numbers?.[0];
        return found(compact(data), res, ['pdl']);
      },
    },
    {
      id: 'enrich_company',
      label: 'Enrich company',
      description: 'Company profile by domain, name or LinkedIn URL: size, industry, funding, location.',
      kind: 'enrich',
      provides: ['company_profile', 'headcount', 'industry', 'funding', 'revenue', 'description', 'company_linkedin'],
      inputs: [
        { key: 'domain', label: 'Company domain', type: 'url' },
        { key: 'name', label: 'Company name' },
        { key: 'linkedin_url', label: 'Company LinkedIn URL', type: 'url' },
      ],
      outputs: [...companyOutputs, { key: 'total_funding', label: 'Total funding raised', type: 'number' }, { key: 'revenue_range', label: 'Inferred revenue' }],
      credits: 1,
      async run(input, ctx) {
        const query = pdlCompanyQuery(input);
        let res: any;
        try {
          res = await pdl(ctx, '/v5/company/enrich', { query });
        } catch (e) {
          if (is404(e)) return notFound();
          throw e;
        }
        if (!res || !(res.name || res.website)) return notFound({}, res);
        return found(pdlCompany(res), res, ['pdl']);
      },
    },
  ],
  search: [
    {
      entity: 'people',
      label: 'People Data Labs person search',
      supports: ['job_titles', 'seniorities', 'countries', 'states', 'cities', 'domains', 'industries', 'headcount_min', 'headcount_max', 'limit'],
      credits: 1,
      run(f, ctx) {
        const must: any[] = [];
        if (f.job_titles?.length) must.push({ bool: { should: lower(f.job_titles).map((t) => ({ match_phrase: { job_title: t } })) } });
        if (f.seniorities?.length) must.push({ terms: { job_title_levels: lower(f.seniorities).map((s) => PDL_LEVEL[s.replace(/[\s-]+/g, '_')] ?? s) } });
        if (f.countries?.length) must.push({ terms: { location_country: lower(f.countries) } });
        if (f.states?.length) must.push({ terms: { location_region: lower(f.states) } });
        if (f.cities?.length) must.push({ terms: { location_locality: lower(f.cities) } });
        if (f.domains?.length) must.push({ terms: { job_company_website: f.domains.map((d) => toDomain(d) ?? d.toLowerCase()) } });
        if (f.industries?.length) must.push({ terms: { job_company_industry: lower(f.industries) } });
        if (f.headcount_min != null || f.headcount_max != null) {
          const lo = f.headcount_min ?? 1;
          const hi = f.headcount_max ?? Number.MAX_SAFE_INTEGER;
          const sizes = PDL_SIZES.filter(([, a, b]) => b >= lo && a <= hi).map(([s]) => s);
          if (sizes.length) must.push({ terms: { job_company_size: sizes } });
        }
        return pdlSearch(ctx, '/v5/person/search', must, f, (r) => pdlPerson(r), ['PDL headcount filters use its fixed company size buckets.']);
      },
    },
    {
      entity: 'companies',
      label: 'People Data Labs company search',
      supports: ['keywords', 'names', 'domains', 'countries', 'states', 'cities', 'industries', 'headcount_min', 'headcount_max', 'founded_after', 'founded_before', 'funding_stages', 'limit'],
      credits: 1,
      run(f, ctx) {
        const must: any[] = [];
        if (f.keywords) must.push({ match: { summary: f.keywords } });
        if (f.names?.length) must.push({ terms: { name: lower(f.names) } });
        if (f.domains?.length) must.push({ terms: { website: f.domains.map((d) => toDomain(d) ?? d.toLowerCase()) } });
        if (f.countries?.length) must.push({ terms: { 'location.country': lower(f.countries) } });
        if (f.states?.length) must.push({ terms: { 'location.region': lower(f.states) } });
        if (f.cities?.length) must.push({ terms: { 'location.locality': lower(f.cities) } });
        if (f.industries?.length) must.push({ terms: { industry: lower(f.industries) } });
        if (f.headcount_min != null || f.headcount_max != null) must.push({ range: { employee_count: compact({ gte: f.headcount_min, lte: f.headcount_max }) } });
        if (f.founded_after != null || f.founded_before != null) must.push({ range: { founded: compact({ gte: f.founded_after, lte: f.founded_before }) } });
        if (f.funding_stages?.length) must.push({ terms: { latest_funding_stage: lower(f.funding_stages).map((s) => s.replace(/[\s-]+/g, '_')) } });
        return pdlSearch(ctx, '/v5/company/search', must, f, pdlCompany, []);
      },
    },
  ],
  async test(ctx) {
    // PDL bills only on a match, so a lookup for a reserved example address checks the key without spending credits.
    try {
      await pdl(ctx, '/v5/person/enrich', { query: { email: 'loam-connection-check@example.com' } });
    } catch (e) {
      if (is404(e)) return { ok: true, detail: 'People Data Labs key accepted' };
      throw e;
    }
    return { ok: true, detail: 'People Data Labs key accepted' };
  },
};

// ---------------------------------------------------------------- ZeroBounce

const ZEROBOUNCE = 'https://api.zerobounce.net';

export function zeroBounceStatus(status: unknown, subStatus?: unknown): EmailStatus {
  const s = String(status ?? '').toLowerCase();
  const sub = String(subStatus ?? '').toLowerCase();
  if (s === 'valid') return 'valid';
  if (s === 'invalid') return 'invalid';
  if (s === 'catch-all' || s === 'catch_all') return 'catch_all';
  if (s === 'spamtrap') return 'spamtrap';
  if (s === 'abuse') return 'abuse';
  if (s === 'do_not_mail') return sub === 'disposable' ? 'disposable' : 'do_not_mail';
  return 'unknown';
}

const zerobounceProvider: ProviderDef = {
  id: 'zerobounce',
  name: 'ZeroBounce',
  categories: ['verification', 'email'],
  description: 'Email validation with catch-all, spam-trap, abuse and disposable detection.',
  website: 'https://www.zerobounce.net',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true }], docsUrl: 'https://www.zerobounce.net/docs/email-validation-api-quickstart/' },
  rateLimit: { perMinute: 600, concurrency: 10 },
  notes: NOTES,
  operations: [
    {
      id: 'validate_email',
      label: 'Validate email',
      description: 'Deliverability status for one address (valid, invalid, catch_all, spamtrap, abuse, do_not_mail, disposable, unknown).',
      kind: 'verify',
      provides: ['email_status'],
      inputs: [{ key: 'email', label: 'Email', type: 'email', required: true }],
      outputs: [...verifyOutputs, { key: 'sub_status', label: 'Sub-status' }, { key: 'free_email', label: 'Free email provider', type: 'boolean' }, { key: 'did_you_mean', label: 'Suggested correction' }],
      credits: 0.5,
      chargeOn: 'attempt',
      async run(input, ctx) {
        const email = String(input.email).trim();
        const res = await httpJson(`${apiBase(ctx, ZEROBOUNCE)}/v2/validate`, { query: { api_key: secretOf(ctx, 'ZeroBounce', 'api_key'), email, ip_address: '' } });
        // ZeroBounce reports key/credit problems as HTTP 200 with an `error` field.
        if (res?.error) throw new ProviderError(`ZeroBounce: ${res.error}`, { status: 402 });
        if (!res?.status) throw new ProviderError('ZeroBounce returned no status', { retryable: true });
        return verdict(
          email,
          zeroBounceStatus(res.status, res.sub_status),
          {
            email_status_raw: res.status,
            sub_status: res.sub_status || undefined,
            free_email: typeof res.free_email === 'boolean' ? res.free_email : undefined,
            did_you_mean: res.did_you_mean || undefined,
            mx_found: res.mx_found,
            smtp_provider: res.smtp_provider || undefined,
          },
          res,
        );
      },
    },
  ],
  async test(ctx) {
    const res = await httpJson(`${apiBase(ctx, ZEROBOUNCE)}/v2/getcredits`, { query: { api_key: secretOf(ctx, 'ZeroBounce', 'api_key') } });
    const credits = Number(res?.Credits);
    if (!Number.isFinite(credits) || credits < 0) return { ok: false, detail: 'ZeroBounce rejected the API key' };
    return { ok: true, detail: `ZeroBounce key accepted (${credits} credits remaining)`, meta: { credits } };
  },
};

// ---------------------------------------------------------------- NeverBounce

const NEVERBOUNCE = 'https://api.neverbounce.com';

export function neverBounceStatus(result: unknown): EmailStatus {
  switch (String(result ?? '').toLowerCase()) {
    case 'valid':
      return 'valid';
    case 'invalid':
      return 'invalid';
    case 'catchall':
      return 'catch_all';
    case 'disposable':
      return 'disposable';
    default:
      return 'unknown';
  }
}

// NeverBounce reports failures as HTTP 200 with a non-success `status`.
function neverBounceCheck(res: any) {
  const status = res?.status;
  if (status === 'success') return res;
  const msg = `NeverBounce: ${res?.message ?? status ?? 'unexpected response'}`;
  if (status === 'auth_failure') throw new ProviderError(msg, { status: 401 });
  if (status === 'throttle_triggered') throw new ProviderRateLimited(msg);
  if (status === 'temp_unavail') throw new ProviderError(msg, { retryable: true });
  throw new ProviderError(msg);
}

const neverbounceProvider: ProviderDef = {
  id: 'neverbounce',
  name: 'NeverBounce',
  categories: ['verification', 'email'],
  description: 'Real-time single email verification.',
  website: 'https://neverbounce.com',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true }], docsUrl: 'https://developers.neverbounce.com/reference/single-check' },
  rateLimit: { perMinute: 600, concurrency: 10 },
  notes: NOTES,
  operations: [
    {
      id: 'verify_email',
      label: 'Verify email',
      description: 'Deliverability status for one address (valid, invalid, catch_all, disposable, unknown).',
      kind: 'verify',
      provides: ['email_status'],
      inputs: [{ key: 'email', label: 'Email', type: 'email', required: true }],
      outputs: [...verifyOutputs, { key: 'flags', label: 'Flags', type: 'array' }, { key: 'did_you_mean', label: 'Suggested correction' }],
      credits: 0.5,
      chargeOn: 'attempt',
      async run(input, ctx) {
        const email = String(input.email).trim();
        const res = neverBounceCheck(await httpJson(`${apiBase(ctx, NEVERBOUNCE)}/v4/single/check`, { query: { key: secretOf(ctx, 'NeverBounce', 'api_key'), email } }));
        return verdict(email, neverBounceStatus(res.result), { email_status_raw: res.result, flags: strings(res.flags), did_you_mean: res.suggested_correction || undefined }, res);
      },
    },
  ],
  async test(ctx) {
    const res = neverBounceCheck(await httpJson(`${apiBase(ctx, NEVERBOUNCE)}/v4/account/info`, { query: { key: secretOf(ctx, 'NeverBounce', 'api_key') } }));
    const credits = res?.credits_info?.paid_credits_remaining ?? res?.credits_info?.free_credits_remaining;
    return { ok: true, detail: credits != null ? `NeverBounce key accepted (${credits} credits remaining)` : 'NeverBounce key accepted' };
  },
};

export const dataProviders: ProviderDef[] = [apolloProvider, hunterProvider, pdlProvider, zerobounceProvider, neverbounceProvider];
