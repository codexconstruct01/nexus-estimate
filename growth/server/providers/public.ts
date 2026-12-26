// Keyless providers backed by public sources: company websites, DNS, Wikidata, SEC EDGAR, GLEIF, public ATS job
// boards (Greenhouse/Lever/Ashby), news feeds and Wikipedia. Each returns only what the source states.
import dns from 'node:dns/promises';
import { config } from '../config.ts';
import { safeFetch, toDomain, toUrl, USER_AGENT } from '../lib/fetcher.ts';
import { parsePage, detectTech, interestingLinks, orgFromJsonLd, decodeEntities, htmlToText } from '../lib/html.ts';
import type { ProviderDef, SearchFilters, SearchResult } from './types.ts';
import { httpJson, found, notFound, compact, ProviderError } from './types.ts';

const publicUA = () => ({ 'user-agent': `Loam Research Platform ${config.contactEmail}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------ website

async function fetchHtml(url: string) {
  const res = await safeFetch(url, { timeoutMs: 15_000, maxBytes: 2_500_000, headers: { accept: 'text/html,application/xhtml+xml' } });
  if (!res.ok) throw new ProviderError(`${new URL(url).host} returned HTTP ${res.status}`, { status: res.status, retryable: res.status >= 500 });
  if (!/html|xml|text\/plain/i.test(res.contentType) && res.contentType) throw new ProviderError(`Unsupported content type ${res.contentType}`);
  return res;
}

async function siteProfile(domainOrUrl: string) {
  const start = toUrl(domainOrUrl);
  if (!start) throw new ProviderError('A valid domain or website URL is required');
  const home = await fetchHtml(start);
  const page = parsePage(home.text, home.url);
  const links = interestingLinks(page);
  const pages = [page];
  const sources = [home.url];
  for (const k of ['about', 'contact'] as const) {
    if (!links[k]) continue;
    try {
      const r = await fetchHtml(links[k]);
      pages.push(parsePage(r.text, r.url));
      sources.push(r.url);
    } catch {
      /* optional page */
    }
  }
  const org = orgFromJsonLd(pages.flatMap((p) => p.jsonLd));
  const siteName = home.text.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const titleName = page.title?.split(/\s[|\-–—:]\s/)[0]?.trim();
  const domain = toDomain(home.url)!;
  const emails = [...new Set(pages.flatMap((p) => p.emails))];
  const sameDomainEmails = emails.filter((e) => e.endsWith('@' + domain) || e.endsWith('.' + domain));
  const socials = Object.assign({}, ...pages.map((p) => p.socials));
  return {
    sources,
    home,
    page,
    links,
    data: compact({
      name: org?.name ?? (siteName ? decodeEntities(siteName) : null) ?? titleName ?? null,
      domain,
      website: `https://${domain}`,
      description: org?.description ?? page.description ?? null,
      company_emails: sameDomainEmails.length ? sameDomainEmails : emails,
      company_email: sameDomainEmails[0] ?? emails[0] ?? null,
      company_phone: org?.telephone ?? pages.flatMap((p) => p.phones)[0] ?? null,
      phones: [...new Set(pages.flatMap((p) => p.phones))],
      linkedin_url: socials.linkedin ?? null,
      twitter_url: socials.twitter ?? null,
      facebook_url: socials.facebook ?? null,
      instagram_url: socials.instagram ?? null,
      youtube_url: socials.youtube ?? null,
      github_url: socials.github ?? null,
      social_profiles: socials,
      address: org?.address ?? null,
      founded: org?.founding_date ?? null,
      logo: org?.logo ?? page.ogImage ?? null,
      careers_url: links.careers ?? null,
      contact_url: links.contact ?? null,
      technologies: detectTech(home.text, home.headers).map((t) => t.name),
      language: page.lang,
    }),
  };
}

const website: ProviderDef = {
  id: 'website',
  name: 'Website Research',
  categories: ['web', 'company_data', 'public_data'],
  description: "Reads a company's public website: profile, contact details, social links and technologies.",
  auth: { type: 'none' },
  rateLimit: { perMinute: 120, concurrency: 6 },
  operations: [
    {
      id: 'scrape_page',
      label: 'Scrape web page',
      description: 'Fetch a URL and return its title, description and readable text.',
      kind: 'enrich',
      provides: ['web_page'],
      inputs: [{ key: 'url', label: 'URL', type: 'url', required: true }],
      outputs: [
        { key: 'title', label: 'Title' },
        { key: 'description', label: 'Meta description' },
        { key: 'text', label: 'Page text' },
        { key: 'final_url', label: 'Final URL', type: 'url' },
      ],
      credits: 0,
      async run(input) {
        const url = toUrl(input.url);
        if (!url) throw new ProviderError('Invalid URL');
        const r = await fetchHtml(url);
        const p = parsePage(r.text, r.url);
        return found(compact({ title: p.title, description: p.description, text: p.text.slice(0, 12_000), final_url: r.url, word_count: p.text.split(/\s+/).length, language: p.lang, links: p.links.length }), undefined, [r.url]);
      },
    },
    {
      id: 'company_profile',
      label: 'Company profile from website',
      description: 'Name, description, contact email/phone, socials, address (schema.org), logo and tech stack from the homepage plus about/contact pages.',
      kind: 'enrich',
      provides: ['company_profile', 'description', 'company_phone', 'company_email', 'social_profiles', 'company_linkedin', 'tech_stack', 'address'],
      inputs: [{ key: 'domain', label: 'Domain or website', type: 'url', required: true }],
      outputs: [
        { key: 'name', label: 'Company name' },
        { key: 'description', label: 'Description' },
        { key: 'company_email', label: 'Company email', type: 'email' },
        { key: 'company_phone', label: 'Company phone', type: 'phone' },
        { key: 'linkedin_url', label: 'LinkedIn URL', type: 'url' },
        { key: 'twitter_url', label: 'X/Twitter URL', type: 'url' },
        { key: 'address', label: 'Address', type: 'json' },
        { key: 'technologies', label: 'Technologies', type: 'array' },
        { key: 'careers_url', label: 'Careers page', type: 'url' },
        { key: 'logo', label: 'Logo', type: 'url' },
      ],
      credits: 0,
      async run(input) {
        const r = await siteProfile(input.domain);
        return Object.keys(r.data).length > 3 ? found(r.data, undefined, r.sources) : notFound(r.data);
      },
    },
    {
      id: 'contact_info',
      label: 'Find contact details on website',
      description: 'Public emails and phone numbers listed on the homepage and contact/about pages.',
      kind: 'enrich',
      provides: ['company_email', 'company_phone'],
      inputs: [{ key: 'domain', label: 'Domain or website', type: 'url', required: true }],
      outputs: [
        { key: 'company_email', label: 'Primary email', type: 'email' },
        { key: 'company_emails', label: 'All emails', type: 'array' },
        { key: 'company_phone', label: 'Primary phone', type: 'phone' },
        { key: 'phones', label: 'All phones', type: 'array' },
        { key: 'contact_url', label: 'Contact page', type: 'url' },
      ],
      credits: 0,
      async run(input) {
        const r = await siteProfile(input.domain);
        const d = compact({ company_email: r.data.company_email, company_emails: r.data.company_emails, company_phone: r.data.company_phone, phones: r.data.phones, contact_url: r.data.contact_url });
        return d.company_email || d.company_phone ? found(d, undefined, r.sources) : notFound(d);
      },
    },
    {
      id: 'person_email_on_site',
      label: "Find a person's email published on the website",
      description: "Looks for an address belonging to the named person on the company's own team/about/contact pages. Only returns addresses actually published there.",
      kind: 'enrich',
      provides: ['work_email'],
      inputs: [
        { key: 'first_name', label: 'First name', required: true },
        { key: 'last_name', label: 'Last name', required: true },
        { key: 'domain', label: 'Company domain', type: 'url', required: true },
      ],
      outputs: [
        { key: 'email', label: 'Email', type: 'email' },
        { key: 'source_url', label: 'Found on', type: 'url' },
      ],
      credits: 0,
      async run(input) {
        const start = toUrl(input.domain)!;
        const home = await fetchHtml(start);
        const page = parsePage(home.text, home.url);
        const links = interestingLinks(page);
        const candidates = [page];
        for (const k of ['team', 'about', 'contact'] as const) {
          if (!links[k]) continue;
          try {
            const r = await fetchHtml(links[k]);
            candidates.push(parsePage(r.text, r.url));
          } catch {
            /* optional */
          }
        }
        const f = String(input.first_name).toLowerCase().replace(/[^a-z]/g, '');
        const l = String(input.last_name).toLowerCase().replace(/[^a-z]/g, '');
        for (const p of candidates) {
          const hit = p.emails.find((e) => {
            const local = e.split('@')[0].replace(/[^a-z]/g, '');
            return local.includes(f) && (local.includes(l) || local === f + l[0] || local === f[0] + l);
          });
          if (hit) return found({ email: hit, source_url: p.url }, undefined, [p.url]);
        }
        return notFound();
      },
    },
    {
      id: 'tech_stack',
      label: 'Detect website technologies',
      description: 'Fingerprints analytics, CMS, marketing automation, chat, payments, hosting and more from the homepage markup and headers.',
      kind: 'enrich',
      provides: ['tech_stack'],
      inputs: [{ key: 'domain', label: 'Domain or website', type: 'url', required: true }],
      outputs: [
        { key: 'technologies', label: 'Technologies', type: 'array' },
        { key: 'categories', label: 'By category', type: 'json' },
        { key: 'count', label: 'Count', type: 'number' },
      ],
      credits: 0,
      async run(input) {
        const url = toUrl(input.domain);
        if (!url) throw new ProviderError('Invalid domain');
        const r = await fetchHtml(url);
        const tech = detectTech(r.text, r.headers);
        const categories: Record<string, string[]> = {};
        for (const t of tech) (categories[t.category] ??= []).push(t.name);
        return tech.length ? found({ technologies: tech.map((t) => t.name), categories, count: tech.length }, undefined, [r.url]) : notFound({ technologies: [], count: 0 });
      },
    },
  ],
};

// ------------------------------------------------------------------------------------------------ DNS

const DISPOSABLE = new Set('mailinator.com guerrillamail.com 10minutemail.com tempmail.com temp-mail.org yopmail.com trashmail.com getnada.com sharklasers.com dispostable.com maildrop.cc throwawaymail.com fakeinbox.com mintemail.com mohmal.com emailondeck.com tempail.com spamgourmet.com mailnesia.com burnermail.io'.split(' '));
const FREE = new Set('gmail.com googlemail.com yahoo.com hotmail.com outlook.com live.com msn.com aol.com icloud.com me.com mac.com proton.me protonmail.com gmx.com gmx.de yandex.com mail.com zoho.com'.split(' '));
const ROLE = /^(info|contact|hello|support|sales|admin|office|team|help|billing|careers|jobs|hr|marketing|press|media|noreply|no-reply|webmaster|enquiries|inquiries)$/i;

async function mxFor(domain: string) {
  try {
    return (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((m) => m.exchange.toLowerCase());
  } catch (e: any) {
    if (['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'ENOTIMP'].includes(e?.code)) return [];
    throw new ProviderError(`DNS lookup failed for ${domain}: ${e?.code ?? e?.message}`, { retryable: true });
  }
}
async function txtFor(name: string) {
  try {
    return (await dns.resolveTxt(name)).map((r) => r.join(''));
  } catch {
    return [];
  }
}
function mailProvider(mx: string[]) {
  const s = mx.join(' ');
  if (/google\.com|googlemail/.test(s)) return 'Google Workspace';
  if (/outlook\.com|protection\.outlook/.test(s)) return 'Microsoft 365';
  if (/zoho/.test(s)) return 'Zoho';
  if (/pphosted|proofpoint/.test(s)) return 'Proofpoint';
  if (/mimecast/.test(s)) return 'Mimecast';
  return mx.length ? 'Other' : null;
}

export async function domainRecords(domain: string) {
  const mx = await mxFor(domain);
  const txt = await txtFor(domain);
  const dmarc = (await txtFor(`_dmarc.${domain}`)).find((t) => t.toLowerCase().startsWith('v=dmarc1')) ?? null;
  const spf = txt.find((t) => t.toLowerCase().startsWith('v=spf1')) ?? null;
  return { domain, mx, has_mx: mx.length > 0, mail_provider: mailProvider(mx), spf, has_spf: !!spf, dmarc, has_dmarc: !!dmarc, dmarc_policy: dmarc?.match(/p=(\w+)/i)?.[1]?.toLowerCase() ?? null };
}

const dnsProvider: ProviderDef = {
  id: 'dns',
  name: 'DNS & Email Domain Check',
  categories: ['verification', 'public_data'],
  description: 'Syntax, MX, disposable and role-account checks. Confirms a domain accepts mail; it does not prove a specific mailbox exists (use a verifier such as ZeroBounce or NeverBounce for that).',
  auth: { type: 'none' },
  rateLimit: { perMinute: 600, concurrency: 16 },
  operations: [
    {
      id: 'email_check',
      label: 'Check email (syntax + MX)',
      description: 'Returns email_status: invalid (bad syntax or no MX), disposable, or unknown (domain accepts mail, mailbox not verified).',
      kind: 'verify',
      provides: ['email_status'],
      inputs: [{ key: 'email', label: 'Email', type: 'email', required: true }],
      outputs: [
        { key: 'email_status', label: 'Status' },
        { key: 'mx_found', label: 'MX found', type: 'boolean' },
        { key: 'mail_provider', label: 'Mail provider' },
        { key: 'free_provider', label: 'Free email provider', type: 'boolean' },
        { key: 'role_account', label: 'Role account', type: 'boolean' },
        { key: 'disposable', label: 'Disposable', type: 'boolean' },
      ],
      credits: 0,
      chargeOn: 'attempt',
      async run(input) {
        const email = String(input.email ?? '').trim().toLowerCase();
        const syntaxOk = /^[a-z0-9._%+\-']+@[a-z0-9.\-]+\.[a-z]{2,24}$/.test(email);
        if (!syntaxOk) return found({ email, email_status: 'invalid', reason: 'invalid_syntax', mx_found: false });
        const domain = email.split('@')[1];
        const disposable = DISPOSABLE.has(domain);
        const mx = await mxFor(domain);
        const status = !mx.length ? 'invalid' : disposable ? 'disposable' : 'unknown';
        return found({
          email,
          email_status: status,
          reason: !mx.length ? 'no_mx_records' : disposable ? 'disposable_domain' : 'mailbox_not_verified',
          mx_found: mx.length > 0,
          mx_hosts: mx.slice(0, 5),
          mail_provider: mailProvider(mx),
          free_provider: FREE.has(domain),
          role_account: ROLE.test(email.split('@')[0]),
          disposable,
        });
      },
    },
    {
      id: 'domain_records',
      label: 'Mail DNS records (MX, SPF, DMARC)',
      description: 'Mail exchangers, SPF and DMARC policy for a domain.',
      kind: 'enrich',
      inputs: [{ key: 'domain', label: 'Domain', required: true }],
      outputs: [
        { key: 'mx', label: 'MX hosts', type: 'array' },
        { key: 'mail_provider', label: 'Mail provider' },
        { key: 'has_spf', label: 'Has SPF', type: 'boolean' },
        { key: 'has_dmarc', label: 'Has DMARC', type: 'boolean' },
        { key: 'dmarc_policy', label: 'DMARC policy' },
      ],
      credits: 0,
      async run(input) {
        const d = toDomain(input.domain);
        if (!d) throw new ProviderError('Invalid domain');
        const r = await domainRecords(d);
        return r.has_mx || r.spf ? found(r) : notFound(r);
      },
    },
  ],
};

// ------------------------------------------------------------------------------------------------ Wikidata

const WD_SPARQL = 'https://query.wikidata.org/sparql';
const COUNTRY_QID: Record<string, string> = {
  US: 'Q30', GB: 'Q145', UK: 'Q145', CA: 'Q16', DE: 'Q183', FR: 'Q142', IN: 'Q668', AU: 'Q408', JP: 'Q17', CN: 'Q148', BR: 'Q155', MX: 'Q96',
  ES: 'Q29', IT: 'Q38', NL: 'Q55', SE: 'Q34', NO: 'Q20', DK: 'Q35', FI: 'Q33', CH: 'Q39', AT: 'Q40', BE: 'Q31', IE: 'Q27', IL: 'Q801',
  SG: 'Q334', KR: 'Q884', AE: 'Q878', SA: 'Q851', ZA: 'Q258', NZ: 'Q664', PL: 'Q36', PT: 'Q45', AR: 'Q414', CL: 'Q298', CO: 'Q739', OM: 'Q842',
};
const placeCache = new Map<string, string | null>();

async function wdEntity(search: string, isPlace = true): Promise<string | null> {
  const key = `${isPlace ? 'p' : 'x'}:${search.toLowerCase()}`;
  if (placeCache.has(key)) return placeCache.get(key)!;
  const iso = isPlace ? COUNTRY_QID[search.toUpperCase()] : undefined;
  if (iso) return iso;
  const j = await httpJson('https://www.wikidata.org/w/api.php', { headers: publicUA(), query: { action: 'wbsearchentities', search, language: 'en', type: 'item', limit: 1, format: 'json' } });
  const id = j?.search?.[0]?.id ?? null;
  placeCache.set(key, id);
  return id;
}

async function sparql(query: string) {
  const j = await httpJson(WD_SPARQL, { headers: { ...publicUA(), accept: 'application/sparql-results+json' }, query: { format: 'json', query }, timeoutMs: 65_000 });
  return (j?.results?.bindings ?? []) as Record<string, { value: string }>[];
}

const esc = (s: string) => s.replace(/["\\]/g, '').toLowerCase();
const qid = (uri?: string) => uri?.split('/').pop() ?? null;

// The public query service gives each query 60 s, so candidates are selected first in a subquery from indexed
// patterns (resolved industry ids, country, exact names) and the expensive ones (HQ location walk, label
// substring) only filter that bounded set. Label-substring matching over all industries timed out live.
async function companyPatterns(f: SearchFilters) {
  const inner: string[] = [];
  const outer: string[] = [];
  const notes: string[] = [];
  if (f.industries?.length) {
    const ids = [...new Set((await Promise.all(f.industries.map((i) => wdEntity(i, false)))).filter(Boolean))];
    if (ids.length) inner.push(`VALUES ?ind { ${ids.map((i) => `wd:${i}`).join(' ')} }`, '?item wdt:P452 ?ind .');
    else notes.push('Industry could not be matched to a Wikidata industry and was ignored.');
  }
  if (!inner.length) inner.push('VALUES ?type { wd:Q4830453 wd:Q6881511 wd:Q891723 wd:Q783794 wd:Q167037 wd:Q1589009 }', '?item wdt:P31 ?type .');
  if (f.countries?.length) {
    const ids = (await Promise.all(f.countries.map((c) => wdEntity(c)))).filter(Boolean);
    if (ids.length) inner.push(`VALUES ?country { ${ids.map((i) => `wd:${i}`).join(' ')} }`, '?item wdt:P17 ?country .');
  }
  if (f.names?.length) inner.push(`VALUES ?nl { ${f.names.map((n) => `"${n.replace(/["\\]/g, '')}"@en`).join(' ')} }`, '?item rdfs:label ?nl .');
  const places = [...(f.cities ?? []), ...(f.states ?? [])];
  if (places.length) {
    const ids = (await Promise.all(places.map((p) => wdEntity(p)))).filter(Boolean);
    if (ids.length) outer.push(`VALUES ?place { ${ids.map((i) => `wd:${i}`).join(' ')} }`, '?item wdt:P159 ?hqf . ?hqf wdt:P131* ?place .');
    else notes.push('Location filter could not be resolved on Wikidata and was ignored.');
  }
  if (f.keywords) outer.push(`?item rdfs:label ?kl . FILTER(LANG(?kl) = "en" && CONTAINS(LCASE(?kl), "${esc(f.keywords)}"))`);
  const cap = outer.length ? 20000 : 5000;
  const lines = [`{ SELECT DISTINCT ?item WHERE { ${inner.join(' ')} } LIMIT ${cap} }`, ...outer];
  return { lines, notes };
}

async function wikidataCompanies(f: SearchFilters): Promise<SearchResult> {
  const { lines, notes } = await companyPatterns(f);
  const limit = Math.min(f.limit ?? 50, 500);
  const empFilter: string[] = [];
  if (f.headcount_min !== undefined) empFilter.push(`?employees >= ${Number(f.headcount_min)}`);
  if (f.headcount_max !== undefined) empFilter.push(`?employees <= ${Number(f.headcount_max)}`);
  const foundFilter: string[] = [];
  if (f.founded_after) foundFilter.push(`YEAR(?inception) >= ${Number(f.founded_after)}`);
  if (f.founded_before) foundFilter.push(`YEAR(?inception) <= ${Number(f.founded_before)}`);
  const q = `SELECT ?item ?itemLabel ?itemDescription ?website ?employees ?inception ?countryLabel ?hqLabel ?industryLabel ?linkedin ?revenue ?parentLabel WHERE {
    ${lines.join('\n    ')}
    OPTIONAL { ?item wdt:P856 ?website }
    ${empFilter.length ? '?item wdt:P1128 ?employees .' : 'OPTIONAL { ?item wdt:P1128 ?employees }'}
    ${foundFilter.length ? '?item wdt:P571 ?inception .' : 'OPTIONAL { ?item wdt:P571 ?inception }'}
    OPTIONAL { ?item wdt:P17 ?country }
    OPTIONAL { ?item wdt:P159 ?hq }
    OPTIONAL { ?item wdt:P452 ?industry }
    OPTIONAL { ?item wdt:P4264 ?linkedin }
    OPTIONAL { ?item wdt:P2139 ?revenue }
    OPTIONAL { ?item wdt:P749 ?parent }
    ${empFilter.length ? `FILTER(${empFilter.join(' && ')})` : ''}
    ${foundFilter.length ? `FILTER(${foundFilter.join(' && ')})` : ''}
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
  } LIMIT ${limit * 4} OFFSET ${((f.page ?? 1) - 1) * limit * 4}`;
  const rows = await sparql(q);
  const byItem = new Map<string, Record<string, any>>();
  for (const b of rows) {
    const id = qid(b.item?.value)!;
    const cur = byItem.get(id) ?? { wikidata_id: id, industries: new Set<string>() };
    cur.name ??= b.itemLabel?.value;
    cur.description ??= b.itemDescription?.value;
    if (b.website && !cur.website) {
      cur.website = b.website.value;
      cur.domain = toDomain(b.website.value);
    }
    if (b.employees) cur.employees = Math.max(cur.employees ?? 0, Number(b.employees.value));
    if (b.inception) cur.founded_year ??= Number(b.inception.value.slice(0, 4)) || null;
    cur.country ??= b.countryLabel?.value;
    cur.headquarters ??= b.hqLabel?.value;
    if (b.industryLabel) cur.industries.add(b.industryLabel.value);
    if (b.linkedin) cur.linkedin_url ??= `https://www.linkedin.com/company/${b.linkedin.value}`;
    if (b.revenue) cur.revenue ??= Number(b.revenue.value);
    cur.parent_company ??= b.parentLabel?.value;
    byItem.set(id, cur);
  }
  const records = [...byItem.values()].slice(0, limit).map((r) => compact({ ...r, industry: [...r.industries][0], industries: [...r.industries], wikidata_url: `https://www.wikidata.org/wiki/${r.wikidata_id}`, source: 'wikidata' }));
  return { records, total: null, nextPage: byItem.size >= limit ? (f.page ?? 1) + 1 : null, source: 'wikidata', notes: [...notes, 'Wikidata covers notable organizations; small private companies are often missing.'] };
}

async function wikidataPeople(f: SearchFilters): Promise<SearchResult> {
  const { lines, notes } = await companyPatterns(f);
  const roles = (f.roles?.length ? f.roles : ['founder', 'ceo']).map((r) => r.toLowerCase());
  const unions: string[] = [];
  // Truthy (wdt:) values are the current/preferred holders; statement-level end-date checks timed out live.
  if (roles.some((r) => /ceo|chief executive/.test(r))) unions.push('{ ?item wdt:P169 ?person . BIND("Chief Executive Officer" AS ?role) }');
  if (roles.some((r) => /founder|owner/.test(r))) unions.push('{ ?item wdt:P112 ?person . BIND("Founder" AS ?role) }');
  if (roles.some((r) => /chair/.test(r))) unions.push('{ ?item wdt:P488 ?person . BIND("Chairperson" AS ?role) }');
  if (roles.some((r) => /director|manager/.test(r))) unions.push('{ ?item wdt:P1037 ?person . BIND("Director / Manager" AS ?role) }');
  if (!unions.length) return { records: [], source: 'wikidata', notes: ['Wikidata people search supports founders, CEOs, chairpersons and directors.'] };
  const limit = Math.min(f.limit ?? 50, 500);
  // Without the optimizer hint the planner starts from every human (wdt:P31 wd:Q5) and times out.
  const q = `SELECT ?person ?personLabel ?personDescription ?role ?item ?itemLabel ?website WHERE {
    hint:Query hint:optimizer "None" .
    ${lines.join('\n    ')}
    ${unions.join(' UNION ')}
    FILTER EXISTS { ?person wdt:P31 wd:Q5 }
    OPTIONAL { ?item wdt:P856 ?website }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
  } LIMIT ${limit} OFFSET ${((f.page ?? 1) - 1) * limit}`;
  const rows = await sparql(q);
  const records = rows.map((b) => {
    const name = b.personLabel?.value ?? '';
    const parts = name.split(/\s+/);
    return compact({
      full_name: name,
      first_name: parts[0],
      last_name: parts.length > 1 ? parts[parts.length - 1] : null,
      title: b.role?.value,
      seniority: 'executive',
      description: b.personDescription?.value,
      company_name: b.itemLabel?.value,
      company_domain: b.website ? toDomain(b.website.value) : null,
      wikidata_id: qid(b.person?.value),
      wikidata_url: b.person?.value?.replace('http://www.wikidata.org/entity/', 'https://www.wikidata.org/wiki/'),
      source: 'wikidata',
    });
  });
  return { records, source: 'wikidata', nextPage: records.length >= limit ? (f.page ?? 1) + 1 : null, notes: [...notes, 'Only people recorded on Wikidata (public figures) are returned; no contact details.'] };
}

const wikidata: ProviderDef = {
  id: 'wikidata',
  name: 'Wikidata',
  categories: ['public_data', 'company_data', 'people_data'],
  description: 'Open knowledge base: notable companies (industry, HQ, headcount, founding, parent) and their founders/CEOs.',
  website: 'https://www.wikidata.org',
  auth: { type: 'none' },
  rateLimit: { perMinute: 30, concurrency: 2 },
  operations: [
    {
      id: 'company_facts',
      label: 'Company facts (Wikidata)',
      description: 'Website, industry, headquarters, employees, founding date, founders, CEO, parent organization and stock ticker.',
      kind: 'enrich',
      provides: ['company_profile', 'company_domain', 'headcount', 'industry', 'ownership', 'revenue'],
      inputs: [
        { key: 'company_name', label: 'Company name' },
        { key: 'domain', label: 'Domain' },
      ],
      outputs: [
        { key: 'website', label: 'Website', type: 'url' },
        { key: 'domain', label: 'Domain' },
        { key: 'industry', label: 'Industry' },
        { key: 'headquarters', label: 'Headquarters' },
        { key: 'employees', label: 'Employees', type: 'number' },
        { key: 'founded_year', label: 'Founded', type: 'number' },
        { key: 'founders', label: 'Founders', type: 'array' },
        { key: 'ceo', label: 'CEO' },
        { key: 'parent_company', label: 'Parent company' },
        { key: 'ticker', label: 'Ticker' },
      ],
      credits: 0,
      async run(input) {
        const d = toDomain(input.domain);
        if (!input.company_name && !d) throw new ProviderError('Provide a company name or domain');
        const match = d
          ? `?item wdt:P856 ?w . FILTER(CONTAINS(LCASE(STR(?w)), "${esc(d)}"))`
          : `?item rdfs:label "${String(input.company_name).replace(/["\\]/g, '')}"@en . ?item wdt:P31/wdt:P279? ?t . VALUES ?t { wd:Q4830453 wd:Q6881511 wd:Q891723 wd:Q783794 wd:Q167037 wd:Q1589009 }`;
        const rows = await sparql(`SELECT ?item ?itemLabel ?itemDescription ?website ?employees ?inception ?hqLabel ?industryLabel ?founderLabel ?ceoLabel ?parentLabel ?ticker ?revenue WHERE {
          ${match}
          OPTIONAL { ?item wdt:P856 ?website } OPTIONAL { ?item wdt:P1128 ?employees } OPTIONAL { ?item wdt:P571 ?inception }
          OPTIONAL { ?item wdt:P159 ?hq } OPTIONAL { ?item wdt:P452 ?industry } OPTIONAL { ?item wdt:P112 ?founder }
          OPTIONAL { ?item wdt:P169 ?ceo } OPTIONAL { ?item wdt:P749 ?parent } OPTIONAL { ?item p:P414 ?ex . ?ex pq:P249 ?ticker }
          OPTIONAL { ?item wdt:P2139 ?revenue }
          SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } LIMIT 60`);
        if (!rows.length) return notFound();
        const id = qid(rows[0].item.value);
        const mine = rows.filter((r) => qid(r.item.value) === id);
        const uniq = (k: string) => [...new Set(mine.map((r) => r[k]?.value).filter(Boolean))];
        const site = mine.find((r) => r.website)?.website?.value;
        return found(
          compact({
            name: mine[0].itemLabel?.value,
            description: mine[0].itemDescription?.value,
            website: site,
            domain: site ? toDomain(site) : d,
            industry: uniq('industryLabel')[0],
            industries: uniq('industryLabel'),
            headquarters: uniq('hqLabel')[0],
            employees: Math.max(0, ...mine.map((r) => Number(r.employees?.value ?? 0))) || null,
            founded_year: Number(uniq('inception')[0]?.slice(0, 4)) || null,
            founders: uniq('founderLabel'),
            ceo: uniq('ceoLabel')[0],
            parent_company: uniq('parentLabel')[0],
            ticker: uniq('ticker')[0],
            revenue: Number(uniq('revenue')[0]) || null,
            wikidata_url: `https://www.wikidata.org/wiki/${id}`,
          }),
          undefined,
          [`https://www.wikidata.org/wiki/${id}`],
        );
      },
    },
    {
      id: 'find_domain',
      label: 'Find company website (Wikidata)',
      description: 'Official website recorded on Wikidata for a company name.',
      kind: 'enrich',
      provides: ['company_domain'],
      inputs: [{ key: 'company_name', label: 'Company name', required: true }],
      outputs: [
        { key: 'domain', label: 'Domain' },
        { key: 'website', label: 'Website', type: 'url' },
      ],
      credits: 0,
      async run(input) {
        const name = String(input.company_name).replace(/["\\]/g, '').trim();
        const rows = await sparql(`SELECT ?item ?website WHERE { ?item rdfs:label "${name}"@en ; wdt:P856 ?website . } LIMIT 3`);
        if (!rows.length) return notFound();
        return found({ website: rows[0].website.value, domain: toDomain(rows[0].website.value) }, undefined, [rows[0].item.value]);
      },
    },
  ],
  search: [
    { entity: 'companies', label: 'Wikidata companies', supports: ['keywords', 'names', 'countries', 'states', 'cities', 'industries', 'headcount_min', 'headcount_max', 'founded_after', 'founded_before', 'limit', 'page'], credits: 0, run: (f) => wikidataCompanies(f) },
    { entity: 'people', label: 'Wikidata founders & executives', supports: ['roles', 'keywords', 'names', 'countries', 'states', 'cities', 'industries', 'limit', 'page'], credits: 0, run: (f) => wikidataPeople(f) },
  ],
};

// ------------------------------------------------------------------------------------------------ SEC EDGAR

// SIC codes EDGAR files companies under, grouped by common industry names.
const INDUSTRY_SIC: Record<string, string[]> = {
  construction: ['1520', '1531', '1540', '1600', '1623', '1700', '1731'],
  'real estate': ['6500', '6510', '6512', '6513', '6531', '6552', '6798'],
  software: ['7370', '7371', '7372', '7373', '7374'],
  saas: ['7372'],
  banking: ['6021', '6022', '6029', '6035', '6036'],
  insurance: ['6311', '6321', '6331', '6351', '6411'],
  'oil and gas': ['1311', '1381', '1382', '1389', '2911', '4922'],
  energy: ['1311', '4911', '4931', '4991'],
  utilities: ['4911', '4922', '4931', '4941'],
  pharmaceuticals: ['2834', '2835', '2836'],
  biotech: ['2836', '8731'],
  healthcare: ['8000', '8011', '8050', '8060', '8062', '8071', '8090'],
  'medical devices': ['3841', '3842', '3845'],
  manufacturing: ['3420', '3490', '3550', '3560', '3570', '3590'],
  semiconductors: ['3674'],
  telecommunications: ['4812', '4813', '4899'],
  retail: ['5311', '5331', '5399', '5411', '5500', '5700', '5900', '5961'],
  restaurants: ['5810', '5812'],
  transportation: ['4011', '4210', '4213', '4400', '4512', '4513', '4522', '4731'],
  logistics: ['4210', '4213', '4731'],
  automotive: ['3711', '3714', '5500'],
  aerospace: ['3720', '3721', '3724', '3728', '3760'],
  mining: ['1000', '1040', '1090', '1220', '1400'],
  media: ['2711', '4833', '4841', '7812'],
  education: ['8200'],
  hospitality: ['7011'],
  'business services': ['7380', '7389', '8742'],
  consulting: ['8742', '8711'],
  engineering: ['8711'],
};

function sicCodesFor(f: SearchFilters): string[] {
  const out = new Set<string>(f.sic_codes ?? []);
  for (const ind of f.industries ?? []) {
    const k = Object.keys(INDUSTRY_SIC).find((key) => ind.toLowerCase().includes(key) || key.includes(ind.toLowerCase()));
    if (k) INDUSTRY_SIC[k].forEach((c) => out.add(c));
  }
  return [...out];
}

const US_STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC',
};
export function stateCode(s: string): string | null {
  const t = s.trim();
  if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
  return US_STATES[t.toLowerCase()] ?? null;
}

async function secSubmissions(cik: string) {
  const padded = cik.replace(/\D/g, '').padStart(10, '0');
  const j = await httpJson(`https://data.sec.gov/submissions/CIK${padded}.json`, { headers: publicUA() });
  const biz = j.addresses?.business ?? {};
  const recent = j.filings?.recent ?? {};
  const filings = (recent.form ?? []).slice(0, 40).map((form: string, i: number) => ({
    form,
    date: recent.filingDate?.[i],
    items: recent.items?.[i] || undefined,
    description: recent.primaryDocDescription?.[i] || undefined,
    url: recent.accessionNumber?.[i] ? `https://www.sec.gov/Archives/edgar/data/${Number(padded)}/${recent.accessionNumber[i].replace(/-/g, '')}/${recent.primaryDocument?.[i] ?? ''}` : undefined,
  }));
  return compact({
    name: j.name,
    cik: padded,
    sic: j.sic,
    sic_description: j.sicDescription,
    industry: j.sicDescription,
    tickers: j.tickers,
    exchanges: j.exchanges,
    website: j.website || null,
    domain: j.website ? toDomain(j.website) : null,
    company_phone: j.phone || null,
    street: [biz.street1, biz.street2].filter(Boolean).join(', ') || null,
    city: biz.city ?? null,
    state: biz.stateOrCountry ?? null,
    postal_code: biz.zipCode ?? null,
    address: compact({ street: [biz.street1, biz.street2].filter(Boolean).join(', '), city: biz.city, region: biz.stateOrCountry, postal_code: biz.zipCode, country: biz.isForeignLocation ? biz.countryCode : 'US' }),
    state_of_incorporation: j.stateOfIncorporation || null,
    ein: j.ein || null,
    entity_type: j.entityType || null,
    fiscal_year_end: j.fiscalYearEnd || null,
    former_names: (j.formerNames ?? []).map((n: any) => n.name),
    latest_filing_date: filings[0]?.date ?? null,
    recent_filings: filings.slice(0, 10),
    events_8k: filings.filter((x: any) => x.form === '8-K').slice(0, 10),
    sec_url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${padded}`,
    source: 'sec_edgar',
  });
}

let tickerCache: { at: number; rows: { cik: string; ticker: string; title: string }[] } | null = null;
async function tickers() {
  if (tickerCache && Date.now() - tickerCache.at < 86400_000) return tickerCache.rows;
  const j = await httpJson('https://www.sec.gov/files/company_tickers.json', { headers: publicUA() });
  const rows = Object.values(j as Record<string, any>).map((r: any) => ({ cik: String(r.cik_str), ticker: r.ticker, title: r.title }));
  tickerCache = { at: Date.now(), rows };
  return rows;
}

async function cikByName(name: string): Promise<string | null> {
  const u = new URL('https://www.sec.gov/cgi-bin/browse-edgar');
  u.searchParams.set('action', 'getcompany');
  u.searchParams.set('company', name.replace(/[^\w\s&.,'-]/g, ' ').trim().slice(0, 120));
  u.searchParams.set('type', '');
  u.searchParams.set('owner', 'include');
  u.searchParams.set('count', '10');
  u.searchParams.set('output', 'atom');
  const res = await fetch(u, { headers: publicUA() });
  if (!res.ok) return null;
  const xml = await res.text();
  const ciks = [...xml.matchAll(/<cik>(\d+)<\/cik>/g)].map((m) => m[1]);
  if (!ciks.length) return null;
  // The atom feed omits names, so confirm the best candidate against its submissions record.
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const cik of ciks.slice(0, 3)) {
    try {
      const j = await httpJson(`https://data.sec.gov/submissions/CIK${cik.padStart(10, '0')}.json`, { headers: publicUA() });
      if (norm(j.name ?? '') === norm(name)) return cik;
    } catch {
      /* try the next candidate */
    }
  }
  // No exact name match: report not found rather than guess a related registrant.
  return null;
}

async function secSearch(f: SearchFilters): Promise<SearchResult> {
  const limit = Math.min(f.limit ?? 25, 100);
  const states = (f.states ?? []).map(stateCode).filter(Boolean) as string[];
  const sics = sicCodesFor(f);
  const notes: string[] = ['SEC EDGAR lists SEC registrants (mostly public or securities-issuing companies).'];
  if (f.industries?.length && !sics.length) notes.push(`No SIC mapping for "${f.industries.join(', ')}"; pass sic_codes explicitly.`);
  const ciks = new Set<string>();
  const combos: { State?: string; SIC?: string; company?: string }[] = [];
  for (const st of states.length ? states : [undefined]) for (const sic of sics.length ? sics : [undefined]) combos.push({ State: st, SIC: sic, company: f.keywords || undefined });
  if (!states.length && !sics.length && !f.keywords) throw new ProviderError('SEC EDGAR search needs a state, an industry/SIC code or a keyword');
  for (const c of combos) {
    if (ciks.size >= limit) break;
    const u = new URL('https://www.sec.gov/cgi-bin/browse-edgar');
    u.searchParams.set('action', 'getcompany');
    if (c.State) u.searchParams.set('State', c.State);
    if (c.SIC) u.searchParams.set('SIC', c.SIC);
    if (c.company) u.searchParams.set('company', c.company);
    u.searchParams.set('type', '');
    u.searchParams.set('owner', 'include');
    u.searchParams.set('count', '100');
    u.searchParams.set('output', 'atom');
    const res = await fetch(u, { headers: publicUA() });
    if (res.status === 403) throw new ProviderError('SEC EDGAR rejected the request; set LOAM_CONTACT_EMAIL to a real contact address', { status: 403 });
    if (!res.ok) throw new ProviderError(`SEC EDGAR returned ${res.status}`, { status: res.status });
    const xml = await res.text();
    for (const m of xml.matchAll(/<cik>(\d+)<\/cik>/g)) {
      ciks.add(m[1]);
      if (ciks.size >= limit) break;
    }
    await sleep(150);
  }
  const records: Record<string, any>[] = [];
  for (const cik of ciks) {
    try {
      records.push(await secSubmissions(cik));
    } catch (e: any) {
      notes.push(`CIK ${cik}: ${e.message}`);
    }
    await sleep(120); // stay well under SEC's 10 requests/second
  }
  return { records, total: null, source: 'sec_edgar', notes };
}

const secEdgar: ProviderDef = {
  id: 'sec_edgar',
  name: 'SEC EDGAR',
  categories: ['public_data', 'company_data'],
  description: 'US SEC registrant data: legal name, SIC industry, business address and phone, tickers, incorporation state and filings (8-K events).',
  website: 'https://www.sec.gov/edgar',
  auth: { type: 'none' },
  rateLimit: { perMinute: 300, concurrency: 2 },
  operations: [
    {
      id: 'company_filings',
      label: 'SEC company profile & filings',
      description: 'Look up a registrant by CIK, ticker or exact name; returns address, phone, SIC, tickers and recent filings.',
      kind: 'enrich',
      provides: ['company_profile', 'address', 'company_phone', 'industry'],
      inputs: [
        { key: 'cik', label: 'CIK' },
        { key: 'ticker', label: 'Ticker' },
        { key: 'company_name', label: 'Company name' },
      ],
      outputs: [
        { key: 'name', label: 'Registered name' },
        { key: 'sic_description', label: 'SIC industry' },
        { key: 'company_phone', label: 'Business phone', type: 'phone' },
        { key: 'address', label: 'Business address', type: 'json' },
        { key: 'tickers', label: 'Tickers', type: 'array' },
        { key: 'state_of_incorporation', label: 'Incorporated in' },
        { key: 'events_8k', label: 'Recent 8-K events', type: 'json' },
      ],
      credits: 0,
      async run(input) {
        let cik = input.cik ? String(input.cik) : null;
        if (!cik && (input.ticker || input.company_name)) {
          const rows = await tickers();
          const t = String(input.ticker ?? '').toUpperCase();
          const n = String(input.company_name ?? '').toLowerCase().replace(/[.,]/g, '').trim();
          const hit = rows.find((r) => (t && r.ticker === t) || (n && r.title.toLowerCase().replace(/[.,]/g, '') === n)) ?? rows.find((r) => n && r.title.toLowerCase().startsWith(n));
          cik = hit?.cik ?? null;
          // The ticker list only covers listed companies; fall back to EDGAR's registrant-name search.
          if (!cik && input.company_name) cik = await cikByName(String(input.company_name));
        }
        if (!cik) return notFound();
        const d = await secSubmissions(cik);
        return found(d, undefined, [d.sec_url]);
      },
    },
  ],
  search: [{ entity: 'companies', label: 'SEC EDGAR registrants', supports: ['states', 'industries', 'sic_codes', 'keywords', 'limit'], credits: 0, run: (f) => secSearch(f) }],
};

// ------------------------------------------------------------------------------------------------ GLEIF

function gleifRecord(d: any) {
  const e = d.attributes?.entity ?? {};
  const la = e.legalAddress ?? {};
  const hq = e.headquartersAddress ?? {};
  return compact({
    name: e.legalName?.name,
    legal_name: e.legalName?.name,
    lei: d.attributes?.lei,
    entity_status: e.status,
    registration_status: d.attributes?.registration?.status,
    legal_form: e.legalForm?.id,
    category: e.category,
    jurisdiction: e.jurisdiction,
    registered_as: e.registeredAs,
    street: (hq.addressLines ?? la.addressLines ?? []).join(', '),
    city: hq.city ?? la.city,
    state: (hq.region ?? la.region ?? '').replace(/^[A-Z]{2}-/, '') || null,
    country: hq.country ?? la.country,
    postal_code: hq.postalCode ?? la.postalCode,
    legal_address: compact({ lines: la.addressLines, city: la.city, region: la.region, country: la.country, postal_code: la.postalCode }),
    headquarters_address: compact({ lines: hq.addressLines, city: hq.city, region: hq.region, country: hq.country, postal_code: hq.postalCode }),
    other_names: (e.otherNames ?? []).map((n: any) => n.name),
    initial_registration: d.attributes?.registration?.initialRegistrationDate?.slice(0, 10),
    gleif_url: `https://search.gleif.org/#/record/${d.attributes?.lei}`,
    source: 'gleif',
  });
}

async function gleifSearch(f: SearchFilters): Promise<SearchResult> {
  if (!f.keywords && !f.names?.length) throw new ProviderError('GLEIF search needs keywords or a company name');
  const limit = Math.min(f.limit ?? 50, 500);
  const regions = (f.states ?? []).map((s) => {
    const c = stateCode(s);
    return c ? `${(f.countries?.[0] ?? 'US').toUpperCase()}-${c}` : s.toUpperCase();
  });
  const cities = (f.cities ?? []).map((c) => c.toLowerCase());
  const records: Record<string, any>[] = [];
  let page = f.page ?? 1;
  let total: number | null = null;
  for (let i = 0; i < 10 && records.length < limit; i++, page++) {
    const query: Record<string, any> = { 'filter[fulltext]': f.keywords ?? f.names![0], 'page[size]': 100, 'page[number]': page };
    if (f.countries?.length) query['filter[entity.legalAddress.country]'] = f.countries[0].toUpperCase().slice(0, 2);
    const j = await httpJson('https://api.gleif.org/api/v1/lei-records', { headers: { ...publicUA(), accept: 'application/vnd.api+json' }, query });
    total = j?.meta?.pagination?.total ?? total;
    for (const d of j?.data ?? []) {
      const e = d.attributes?.entity ?? {};
      const rs = [e.legalAddress?.region, e.headquartersAddress?.region].filter(Boolean);
      const cs = [e.legalAddress?.city, e.headquartersAddress?.city].filter(Boolean).map((c: string) => c.toLowerCase());
      if (regions.length && !rs.some((r: string) => regions.includes(r))) continue;
      if (cities.length && !cs.some((c: string) => cities.includes(c))) continue;
      if (e.status && e.status !== 'ACTIVE') continue;
      records.push(gleifRecord(d));
      if (records.length >= limit) break;
    }
    if (page >= (j?.meta?.pagination?.lastPage ?? page)) break;
  }
  return { records, total, source: 'gleif', notes: ['GLEIF lists legal entities that hold an LEI. State/city filters are applied to legal or headquarters addresses.'] };
}

const gleif: ProviderDef = {
  id: 'gleif',
  name: 'GLEIF (LEI registry)',
  categories: ['public_data', 'company_data'],
  description: 'Global Legal Entity Identifier registry: legal names, registered and headquarters addresses, legal form and status.',
  website: 'https://www.gleif.org',
  auth: { type: 'none' },
  rateLimit: { perMinute: 60, concurrency: 2 },
  operations: [
    {
      id: 'lei_lookup',
      label: 'Legal entity lookup (LEI)',
      description: 'Best LEI match for a company name; returns legal name, addresses, legal form and registration status.',
      kind: 'enrich',
      provides: ['address', 'ownership'],
      inputs: [
        { key: 'company_name', label: 'Company name', required: true },
        { key: 'country', label: 'Country (ISO-2)' },
      ],
      outputs: [
        { key: 'lei', label: 'LEI' },
        { key: 'legal_name', label: 'Legal name' },
        { key: 'headquarters_address', label: 'HQ address', type: 'json' },
        { key: 'legal_form', label: 'Legal form' },
        { key: 'entity_status', label: 'Status' },
      ],
      credits: 0,
      async run(input) {
        const query: Record<string, any> = { 'filter[fulltext]': input.company_name, 'page[size]': 5 };
        if (input.country) query['filter[entity.legalAddress.country]'] = String(input.country).toUpperCase().slice(0, 2);
        const j = await httpJson('https://api.gleif.org/api/v1/lei-records', { headers: { ...publicUA(), accept: 'application/vnd.api+json' }, query });
        const first = j?.data?.[0];
        if (!first) return notFound();
        const r = gleifRecord(first);
        return found(r, undefined, [r.gleif_url]);
      },
    },
  ],
  search: [{ entity: 'companies', label: 'GLEIF legal entities', supports: ['keywords', 'names', 'countries', 'states', 'cities', 'limit', 'page'], credits: 0, run: (f) => gleifSearch(f) }],
};

// ------------------------------------------------------------------------------------------------ ATS job boards

interface Posting {
  title: string;
  location?: string | null;
  department?: string | null;
  url?: string | null;
  posted_at?: string | null;
}

async function tryBoard(ats: string, slug: string): Promise<Posting[] | null> {
  try {
    if (ats === 'greenhouse') {
      const j = await httpJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`, { timeoutMs: 15_000 });
      return (j?.jobs ?? []).map((x: any) => ({ title: x.title, location: x.location?.name ?? null, department: x.departments?.[0]?.name ?? null, url: x.absolute_url, posted_at: x.first_published ?? x.updated_at ?? null }));
    }
    if (ats === 'lever') {
      const j = await httpJson(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}`, { query: { mode: 'json' }, timeoutMs: 15_000 });
      if (!Array.isArray(j)) return null;
      return j.map((x: any) => ({ title: x.text, location: x.categories?.location ?? null, department: x.categories?.department ?? x.categories?.team ?? null, url: x.hostedUrl, posted_at: x.createdAt ? new Date(x.createdAt).toISOString() : null }));
    }
    if (ats === 'ashby') {
      const j = await httpJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`, { timeoutMs: 15_000 });
      return (j?.jobs ?? []).map((x: any) => ({ title: x.title, location: x.location ?? null, department: x.department ?? null, url: x.jobUrl, posted_at: x.publishedAt ?? null }));
    }
  } catch (e: any) {
    if (e?.status === 404 || e?.status === 400) return null;
    throw e;
  }
  return null;
}

function boardFromUrl(u: string): { ats: string; slug: string } | null {
  const m = u.match(/(?:boards|job-boards)\.greenhouse\.io\/(?:embed\/job_board\?for=)?([A-Za-z0-9_\-]+)/i) ?? u.match(/greenhouse\.io\/([A-Za-z0-9_\-]+)/i);
  if (m) return { ats: 'greenhouse', slug: m[1] };
  const l = u.match(/jobs\.lever\.co\/([A-Za-z0-9_\-]+)/i);
  if (l) return { ats: 'lever', slug: l[1] };
  const a = u.match(/jobs\.ashbyhq\.com\/([A-Za-z0-9_\-%.]+)/i);
  if (a) return { ats: 'ashby', slug: decodeURIComponent(a[1]) };
  return null;
}

export async function findJobBoard(input: { domain?: string; careers_url?: string; board?: string }) {
  const tried: string[] = [];
  if (input.board) {
    const [ats, slug] = String(input.board).includes(':') ? String(input.board).split(':') : [null, String(input.board)];
    for (const a of ats ? [ats] : ['greenhouse', 'lever', 'ashby']) {
      const jobs = await tryBoard(a, slug);
      tried.push(`${a}:${slug}`);
      if (jobs) return { ats: a, slug, jobs, tried };
    }
  }
  if (input.careers_url) {
    const b = boardFromUrl(input.careers_url);
    if (b) {
      const jobs = await tryBoard(b.ats, b.slug);
      if (jobs) return { ...b, jobs, tried };
    }
  }
  const domain = toDomain(input.domain ?? input.careers_url);
  if (domain) {
    // Look for an ATS link on the homepage or careers page first; it is authoritative.
    try {
      const home = await fetchHtml(`https://${domain}`);
      const page = parsePage(home.text, home.url);
      let hrefs = page.links.map((l) => l.href);
      const careers = interestingLinks(page).careers;
      if (careers && !boardFromUrl(careers)) {
        try {
          const c = await fetchHtml(careers);
          hrefs = hrefs.concat(parsePage(c.text, c.url).links.map((l) => l.href), [c.url]);
          const embedded = c.text.match(/(?:boards|job-boards)\.greenhouse\.io\/embed\/job_board(?:\/js)?\?for=([A-Za-z0-9_\-]+)/i);
          if (embedded) hrefs.push(`https://boards.greenhouse.io/${embedded[1]}`);
        } catch {
          /* careers page optional */
        }
      } else if (careers) hrefs.push(careers);
      for (const h of hrefs) {
        const b = boardFromUrl(h);
        if (!b) continue;
        const jobs = await tryBoard(b.ats, b.slug);
        tried.push(`${b.ats}:${b.slug}`);
        if (jobs) return { ...b, jobs, tried };
      }
    } catch {
      /* website unreachable: fall back to slug guesses */
    }
    const base = domain.split('.')[0];
    for (const slug of [...new Set([base, base.replace(/-/g, ''), `${base}inc`, `${base}hq`])]) {
      for (const a of ['greenhouse', 'lever', 'ashby']) {
        tried.push(`${a}:${slug}`);
        const jobs = await tryBoard(a, slug);
        if (jobs && jobs.length) return { ats: a, slug, jobs, tried };
      }
    }
  }
  return { ats: null, slug: null, jobs: null, tried };
}

function summarizeJobs(jobs: Posting[]) {
  const departments: Record<string, number> = {};
  const locations: Record<string, number> = {};
  for (const j of jobs) {
    if (j.department) departments[j.department] = (departments[j.department] ?? 0) + 1;
    if (j.location) locations[j.location] = (locations[j.location] ?? 0) + 1;
  }
  const sorted = [...jobs].sort((a, b) => String(b.posted_at ?? '').localeCompare(String(a.posted_at ?? '')));
  return { departments, locations, newest_posted_at: sorted[0]?.posted_at ?? null, jobs: sorted };
}

const atsJobs: ProviderDef = {
  id: 'job_boards',
  name: 'Public Job Boards',
  categories: ['public_data', 'company_data'],
  description: 'Open job postings from public Greenhouse, Lever and Ashby boards, detected from the company website or board name.',
  auth: { type: 'none' },
  rateLimit: { perMinute: 120, concurrency: 4 },
  operations: [
    {
      id: 'job_postings',
      label: 'Open job postings',
      description: 'Finds the company’s public job board and returns open roles with department/location breakdowns.',
      kind: 'enrich',
      provides: ['job_postings'],
      inputs: [
        { key: 'domain', label: 'Company domain', type: 'url' },
        { key: 'careers_url', label: 'Careers page URL', type: 'url' },
        { key: 'board', label: 'Board name (e.g. greenhouse:acme)' },
      ],
      outputs: [
        { key: 'job_count', label: 'Open roles', type: 'number' },
        { key: 'hiring', label: 'Hiring', type: 'boolean' },
        { key: 'ats', label: 'ATS' },
        { key: 'departments', label: 'Roles by department', type: 'json' },
        { key: 'jobs', label: 'Postings', type: 'json' },
        { key: 'newest_posted_at', label: 'Newest posting', type: 'date' },
      ],
      credits: 0,
      async run(input) {
        if (!input.domain && !input.careers_url && !input.board) throw new ProviderError('Provide a domain, careers URL or board name');
        const r = await findJobBoard(input);
        if (!r.jobs) return notFound({ tried: r.tried });
        const s = summarizeJobs(r.jobs);
        const boardUrl = r.ats === 'greenhouse' ? `https://boards.greenhouse.io/${r.slug}` : r.ats === 'lever' ? `https://jobs.lever.co/${r.slug}` : `https://jobs.ashbyhq.com/${r.slug}`;
        return found({ ats: r.ats, board: r.slug, board_url: boardUrl, job_count: r.jobs.length, hiring: r.jobs.length > 0, departments: s.departments, locations: s.locations, newest_posted_at: s.newest_posted_at, jobs: s.jobs.slice(0, 100) }, undefined, [boardUrl]);
      },
    },
  ],
  search: [
    {
      entity: 'jobs',
      label: 'Job postings at given companies',
      supports: ['domains', 'names', 'job_titles', 'keywords', 'cities', 'limit'],
      credits: 0,
      async run(f) {
        const targets: { domain?: string; board?: string }[] = [...(f.domains ?? []).map((d) => ({ domain: d })), ...(f.names ?? []).map((n) => ({ board: n }))];
        if (!targets.length) throw new ProviderError('Job search needs company domains or board names');
        const records: Record<string, any>[] = [];
        const notes: string[] = [];
        for (const t of targets.slice(0, 50)) {
          const r = await findJobBoard(t);
          if (!r.jobs) {
            notes.push(`No public board found for ${t.domain ?? t.board}`);
            continue;
          }
          for (const j of r.jobs) {
            const title = j.title.toLowerCase();
            if (f.job_titles?.length && !f.job_titles.some((x) => title.includes(x.toLowerCase()))) continue;
            if (f.keywords && !title.includes(f.keywords.toLowerCase()) && !String(j.department ?? '').toLowerCase().includes(f.keywords.toLowerCase())) continue;
            if (f.cities?.length && !f.cities.some((c) => String(j.location ?? '').toLowerCase().includes(c.toLowerCase()))) continue;
            records.push(compact({ job_title: j.title, location: j.location, department: j.department, job_url: j.url, posted_at: j.posted_at, company_domain: t.domain ? toDomain(t.domain) : null, ats: r.ats, board: r.slug, source: 'job_boards' }));
            if (records.length >= (f.limit ?? 200)) return { records, source: 'job_boards', notes };
          }
        }
        return { records, source: 'job_boards', notes };
      },
    },
  ],
};

// ------------------------------------------------------------------------------------------------ news

const SIGNAL_PATTERNS: [string, RegExp][] = [
  ['funding', /\b(raises?|raised|funding|series [a-h]\b|seed round|pre-seed|venture round|investment led by|secures \$|closes \$[\d.]+ ?(?:m|b|million|billion))/i],
  ['acquisition', /\b(acquires?|acquired|acquisition|merger|merges with|to buy)\b/i],
  ['leadership_change', /\b(appoints?|names? (?:new )?(?:ceo|cfo|cto|coo|cmo|president|chief)|joins as|hires .{0,40}(?:chief|vp|head of)|steps down|new (?:ceo|chief executive))\b/i],
  ['expansion', /\b(expands?|expansion|opens? (?:a )?(?:new )?(?:office|facility|plant|headquarters|location)|launches in|enters .{0,20}market)\b/i],
  ['layoffs', /\b(layoffs?|lays off|job cuts|cuts \d+ jobs|restructuring)\b/i],
  ['product_launch', /\b(launches|unveils|introduces|announces (?:new|the)|releases)\b/i],
  ['partnership', /\b(partners? with|partnership|teams up with|collaborat)/i],
];

export function classifyHeadline(title: string): string[] {
  return SIGNAL_PATTERNS.filter(([, re]) => re.test(title)).map(([k]) => k);
}

function amountFrom(title: string): string | null {
  return title.match(/\$\s?[\d.,]+\s?(?:m|b|k|million|billion)\b/i)?.[0] ?? null;
}

export async function newsFor(name: string, days = 30): Promise<{ title: string; url: string; source: string | null; published_at: string | null; signals: string[] }[]> {
  const q = `"${name.replace(/"/g, '')}" when:${Math.max(1, Math.min(days, 365))}d`;
  const res = await safeFetch(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, { timeoutMs: 15_000, headers: { accept: 'application/rss+xml, application/xml' } });
  if (!res.ok) throw new ProviderError(`News feed returned ${res.status}`, { status: res.status });
  const items: any[] = [];
  for (const m of res.text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const x = m[1];
    const get = (tag: string) => decodeEntities(x.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`))?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, '') ?? '').trim();
    const title = htmlToText(get('title'), 500);
    const source = get('source') || null;
    items.push({
      title: source && title.endsWith(` - ${source}`) ? title.slice(0, -(source.length + 3)) : title,
      url: get('link'),
      source,
      published_at: get('pubDate') ? new Date(get('pubDate')).toISOString() : null,
    });
  }
  return items.slice(0, 50).map((i) => ({ ...i, signals: classifyHeadline(i.title) }));
}

const news: ProviderDef = {
  id: 'news',
  name: 'Company News',
  categories: ['public_data', 'web'],
  description: 'Recent news coverage of a company with headline classification (funding, acquisitions, leadership changes, expansion, layoffs, launches, partnerships).',
  auth: { type: 'none' },
  rateLimit: { perMinute: 30, concurrency: 2 },
  operations: [
    {
      id: 'company_news',
      label: 'Recent company news',
      description: 'Articles mentioning the company in the last N days, each tagged with detected signal types.',
      kind: 'enrich',
      provides: ['news', 'funding'],
      inputs: [
        { key: 'company_name', label: 'Company name', required: true },
        { key: 'days', label: 'Lookback days', type: 'number' },
      ],
      outputs: [
        { key: 'article_count', label: 'Articles', type: 'number' },
        { key: 'articles', label: 'Articles', type: 'json' },
        { key: 'latest_headline', label: 'Latest headline' },
        { key: 'funding_news', label: 'Funding news', type: 'json' },
        { key: 'latest_funding_amount', label: 'Latest funding amount' },
        { key: 'signal_types', label: 'Signals detected', type: 'array' },
      ],
      credits: 0,
      async run(input) {
        const items = await newsFor(String(input.company_name), Number(input.days) || 30);
        if (!items.length) return notFound({ article_count: 0 });
        const funding = items.filter((i) => i.signals.includes('funding'));
        return found(
          compact({
            article_count: items.length,
            articles: items.slice(0, 20),
            latest_headline: items[0].title,
            latest_url: items[0].url,
            funding_news: funding.slice(0, 5),
            latest_funding_amount: funding.map((f) => amountFrom(f.title)).find(Boolean) ?? null,
            signal_types: [...new Set(items.flatMap((i) => i.signals))],
          }),
          undefined,
          items.slice(0, 5).map((i) => i.url),
        );
      },
    },
  ],
};

// ------------------------------------------------------------------------------------------------ Wikipedia

export async function wikipediaSearch(query: string, limit = 5) {
  const j = await httpJson('https://en.wikipedia.org/w/api.php', { headers: publicUA(), query: { action: 'query', list: 'search', srsearch: query, format: 'json', srlimit: limit } });
  return (j?.query?.search ?? []).map((s: any) => ({ title: s.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, '_'))}`, snippet: htmlToText(s.snippet, 400) }));
}

const wikipedia: ProviderDef = {
  id: 'wikipedia',
  name: 'Wikipedia',
  categories: ['public_data', 'web', 'search'],
  description: 'Encyclopedia summaries for notable companies and people, and keyless article search.',
  auth: { type: 'none' },
  rateLimit: { perMinute: 100, concurrency: 4 },
  operations: [
    {
      id: 'company_summary',
      label: 'Wikipedia summary',
      description: 'Lead-section summary of the best-matching Wikipedia article.',
      kind: 'enrich',
      provides: ['description'],
      inputs: [{ key: 'query', label: 'Company or topic', required: true }],
      outputs: [
        { key: 'summary', label: 'Summary' },
        { key: 'url', label: 'Article URL', type: 'url' },
      ],
      credits: 0,
      async run(input) {
        const hits = await wikipediaSearch(String(input.query), 1);
        if (!hits.length) return notFound();
        const j = await httpJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(hits[0].title.replace(/ /g, '_'))}`, { headers: publicUA() });
        return j?.extract ? found({ title: j.title, summary: j.extract, url: j.content_urls?.desktop?.page ?? hits[0].url }, undefined, [hits[0].url]) : notFound();
      },
    },
    {
      id: 'web_search',
      label: 'Search Wikipedia',
      description: 'Keyless article search (titles, URLs, snippets).',
      kind: 'search',
      provides: ['web_search'],
      inputs: [{ key: 'query', label: 'Query', required: true }],
      outputs: [{ key: 'results', label: 'Results', type: 'json' }],
      credits: 0,
      async run(input) {
        const results = await wikipediaSearch(String(input.query), 8);
        return results.length ? found({ results }) : notFound({ results: [] });
      },
    },
  ],
};

// ------------------------------------------------------------------------------------------------ IP → company

const ipinfo: ProviderDef = {
  id: 'ipinfo',
  name: 'IPinfo',
  categories: ['company_data'],
  description: 'Resolves visitor IP addresses to the owning organization (used by web intent). Company domains require an IPinfo plan that includes company data.',
  website: 'https://ipinfo.io',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'Access token', secret: true }], docsUrl: 'https://ipinfo.io/developers' },
  rateLimit: { perMinute: 600, concurrency: 8 },
  notes: 'Implemented from vendor API docs; not yet exercised against the live API.',
  operations: [
    {
      id: 'ip_company',
      label: 'IP to company',
      description: 'Organization, company name/domain (plan-dependent) and location for an IP address.',
      kind: 'enrich',
      provides: ['company_domain'],
      inputs: [{ key: 'ip', label: 'IP address', required: true }],
      outputs: [
        { key: 'org', label: 'Network owner' },
        { key: 'company_name', label: 'Company' },
        { key: 'company_domain', label: 'Domain' },
        { key: 'company_type', label: 'Type' },
        { key: 'city', label: 'City' },
        { key: 'country', label: 'Country' },
      ],
      credits: 0.2,
      async run(input, ctx) {
        const j = await httpJson(`https://ipinfo.io/${encodeURIComponent(String(input.ip))}`, { query: { token: ctx.secret.api_key } });
        const d = compact({ org: j.org, company_name: j.company?.name, company_domain: j.company?.domain, company_type: j.company?.type, city: j.city, region: j.region, country: j.country });
        return d.company_domain || d.company_name ? found(d) : notFound(d);
      },
    },
  ],
  async test(ctx) {
    const j = await httpJson('https://ipinfo.io/8.8.8.8', { query: { token: ctx.secret.api_key } });
    return { ok: !!j?.ip, detail: j?.ip ? 'Token accepted' : 'Unexpected response' };
  },
};

export const publicProviders: ProviderDef[] = [website, dnsProvider, wikidata, secEdgar, gleif, atsJobs, news, wikipedia, ipinfo];
export { USER_AGENT };
