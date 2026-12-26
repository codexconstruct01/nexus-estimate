// HTML → text/metadata extraction and technology fingerprinting from public pages. Regex-based on purpose: it
// only needs to be robust enough for marketing sites and runs without a DOM.

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

export function htmlToText(html: string, maxChars = 60_000): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxChars);
}

function meta(html: string, name: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  if (!tag) return null;
  const c = tag.match(/content=["']([^"']*)["']/i)?.[1];
  return c ? decodeEntities(c).trim() : null;
}

export interface PageInfo {
  url: string;
  title: string | null;
  description: string | null;
  ogImage: string | null;
  lang: string | null;
  canonical: string | null;
  text: string;
  links: { href: string; text: string }[];
  emails: string[];
  phones: string[];
  socials: Record<string, string>;
  jsonLd: any[];
}

const SOCIAL_PATTERNS: [string, RegExp][] = [
  ['linkedin', /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|in|school)\/[A-Za-z0-9_\-%.]+/i],
  ['twitter', /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/(?!intent|share|home)[A-Za-z0-9_]{2,15}/i],
  ['facebook', /https?:\/\/(?:www\.)?facebook\.com\/(?!sharer|share|dialog)[A-Za-z0-9.\-]+/i],
  ['instagram', /https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9_.]+/i],
  ['youtube', /https?:\/\/(?:www\.)?youtube\.com\/(?:c\/|channel\/|@|user\/)[A-Za-z0-9_\-]+/i],
  ['github', /https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9\-]+/i],
  ['crunchbase', /https?:\/\/(?:www\.)?crunchbase\.com\/organization\/[A-Za-z0-9\-]+/i],
];

const EMAIL_RE = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,24}/g;
const IGNORED_EMAIL = /\.(png|jpe?g|gif|webp|svg|css|js)$|example\.(com|org)|sentry|wixpress|@2x|domain\.com|yourdomain|email\.com$/i;

export function parsePage(html: string, baseUrl: string): PageInfo {
  const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim() || null;
  const links: { href: string; text: string }[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const href = new URL(decodeEntities(m[1]), baseUrl).toString();
      links.push({ href, text: htmlToText(m[2], 200) });
    } catch {
      /* ignore bad hrefs */
    }
    if (links.length > 600) break;
  }
  const mailtos = [...html.matchAll(/mailto:([^"'?\s>]+)/gi)].map((m) => decodeURIComponent(m[1]));
  const text = htmlToText(html);
  const emails = [...new Set([...mailtos, ...(text.match(EMAIL_RE) ?? [])].map((e) => e.toLowerCase().replace(/[.,;:]+$/, '')))].filter((e) => !IGNORED_EMAIL.test(e)).slice(0, 25);
  const tels = [...html.matchAll(/href=["']tel:([^"']+)["']/gi)].map((m) => decodeURIComponent(m[1]).replace(/[^\d+]/g, ''));
  const textPhones = (text.match(/(?:\+?\d{1,3}[\s.\-]?)?\(?\d{3}\)?[\s.\-]\d{3}[\s.\-]\d{4}/g) ?? []).map((p) => p.trim());
  const phones = [...new Set([...tels, ...textPhones])].filter((p) => p.replace(/\D/g, '').length >= 10).slice(0, 10);
  const socials: Record<string, string> = {};
  const allHrefs = links.map((l) => l.href).join('\n');
  for (const [k, re] of SOCIAL_PATTERNS) {
    const m = allHrefs.match(re);
    if (m) socials[k] = m[0].replace(/\/$/, '');
  }
  const jsonLd: any[] = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      jsonLd.push(JSON.parse(m[1].trim()));
    } catch {
      /* ignore invalid JSON-LD */
    }
  }
  return {
    url: baseUrl,
    title,
    description: meta(html, 'description') ?? meta(html, 'og:description'),
    ogImage: meta(html, 'og:image'),
    lang: html.match(/<html[^>]+lang=["']([^"']+)["']/i)?.[1] ?? null,
    canonical: html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] ?? null,
    text,
    links,
    emails,
    phones,
    socials,
    jsonLd,
  };
}

// Organization facts from schema.org JSON-LD when a site publishes them.
export function orgFromJsonLd(jsonLd: any[]): Record<string, any> | null {
  const flat: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    flat.push(n);
    if (n['@graph']) walk(n['@graph']);
  };
  walk(jsonLd);
  const org = flat.find((n) => /Organization|Corporation|LocalBusiness|Company/i.test(String(n['@type'])));
  if (!org) return null;
  const addr = org.address && typeof org.address === 'object' ? org.address : null;
  return {
    name: org.name ?? null,
    legal_name: org.legalName ?? null,
    description: org.description ?? null,
    founding_date: org.foundingDate ?? null,
    telephone: org.telephone ?? null,
    email: org.email ?? null,
    logo: typeof org.logo === 'string' ? org.logo : org.logo?.url ?? null,
    same_as: Array.isArray(org.sameAs) ? org.sameAs : org.sameAs ? [org.sameAs] : [],
    address: addr
      ? {
          street: addr.streetAddress ?? null,
          city: addr.addressLocality ?? null,
          region: addr.addressRegion ?? null,
          postal_code: addr.postalCode ?? null,
          country: typeof addr.addressCountry === 'string' ? addr.addressCountry : addr.addressCountry?.name ?? null,
        }
      : null,
    employees: org.numberOfEmployees?.value ?? org.numberOfEmployees ?? null,
  };
}

// Technology fingerprints: [name, category, test over html/headers]. Original rule set; patterns match public
// script/style/meta markers that vendors document for installation.
const TECH: [string, string, RegExp, ('html' | 'headers')?][] = [
  ['Google Analytics', 'Analytics', /google-analytics\.com\/(?:analytics|ga)\.js|gtag\/js\?id=G-|googletagmanager\.com\/gtag/i],
  ['Google Tag Manager', 'Tag management', /googletagmanager\.com\/gtm\.js|GTM-[A-Z0-9]{4,}/],
  ['Segment', 'Analytics', /cdn\.segment\.com\/analytics\.js/i],
  ['Mixpanel', 'Analytics', /cdn\.mxpnl\.com|mixpanel\.init\(/i],
  ['Amplitude', 'Analytics', /cdn\.amplitude\.com|amplitude\.getInstance\(/i],
  ['Heap', 'Analytics', /heap-\d+\.js|heapanalytics\.com/i],
  ['Hotjar', 'Analytics', /static\.hotjar\.com|hotjar\.com\/c\/hotjar-/i],
  ['PostHog', 'Analytics', /posthog\.init\(|i\.posthog\.com|us\.posthog\.com/i],
  ['HubSpot', 'Marketing automation', /js\.hs-scripts\.com|js\.hsforms\.net|hs-analytics\.net|_hsq\.push/i],
  ['Marketo', 'Marketing automation', /munchkin\.marketo\.net|mktoForms2/i],
  ['Pardot', 'Marketing automation', /pi\.pardot\.com|piAId\s*=/i],
  ['Salesforce', 'CRM', /force\.com|salesforce\.com\/embeddedservice|webto(?:lead|case)/i],
  ['Intercom', 'Live chat', /widget\.intercom\.io|intercomSettings/i],
  ['Drift', 'Live chat', /js\.driftt\.com|drift\.load\(/i],
  ['Zendesk', 'Support', /static\.zdassets\.com|zendesk\.com\/embeddable/i],
  ['Crisp', 'Live chat', /client\.crisp\.chat/i],
  ['Qualified', 'Live chat', /js\.qualified\.com/i],
  ['Stripe', 'Payments', /js\.stripe\.com/i],
  ['PayPal', 'Payments', /paypal\.com\/sdk\/js|paypalobjects\.com/i],
  ['Shopify', 'Ecommerce', /cdn\.shopify\.com|Shopify\.theme/i],
  ['WooCommerce', 'Ecommerce', /woocommerce/i],
  ['Magento', 'Ecommerce', /Mage\.Cookies|\/static\/version\d+\/frontend\//i],
  ['BigCommerce', 'Ecommerce', /cdn\d*\.bigcommerce\.com/i],
  ['WordPress', 'CMS', /\/wp-content\/|\/wp-includes\/|<meta[^>]+generator["'][^>]+WordPress/i],
  ['Webflow', 'CMS', /website-files\.com|data-wf-site|webflow\.js/i],
  ['Squarespace', 'CMS', /static1\.squarespace\.com|squarespace-cdn/i],
  ['Wix', 'CMS', /static\.wixstatic\.com|wix-bolt|X-Wix/i],
  ['Drupal', 'CMS', /Drupal\.settings|\/sites\/default\/files\/|drupal\.js/i],
  ['Contentful', 'CMS', /ctfassets\.net/i],
  ['Framer', 'CMS', /framerusercontent\.com|framer\.com\/m\//i],
  ['Ghost', 'CMS', /ghost\.(?:io|org)|content=["']Ghost \d/i],
  ['Next.js', 'JavaScript framework', /\/_next\/static\/|__NEXT_DATA__/],
  ['Nuxt', 'JavaScript framework', /\/_nuxt\/|__NUXT__/],
  ['Gatsby', 'JavaScript framework', /___gatsby|\/page-data\/app-data\.json/],
  ['React', 'JavaScript framework', /data-reactroot|react(?:\.production)?\.min\.js|__REACT_DEVTOOLS/i],
  ['Vue.js', 'JavaScript framework', /vue(?:\.runtime)?(?:\.global)?(?:\.prod)?\.js|data-v-[0-9a-f]{8}/i],
  ['Angular', 'JavaScript framework', /ng-version=|angular(?:\.min)?\.js/i],
  ['jQuery', 'JavaScript library', /jquery(?:-\d[\d.]*)?(?:\.min)?\.js/i],
  ['Bootstrap', 'UI framework', /bootstrap(?:\.min)?\.(?:css|js)/i],
  ['Tailwind CSS', 'UI framework', /tailwind(?:css)?|class=["'][^"']*\b(?:px-\d|py-\d|flex-col|text-gray-\d00)\b/i],
  ['Cloudflare', 'CDN', /cdnjs\.cloudflare\.com|__cf_bm|cf-ray/i],
  ['Cloudflare', 'CDN', /cloudflare/i, 'headers'],
  ['Vercel', 'Hosting', /x-vercel-id|vercel/i, 'headers'],
  ['Netlify', 'Hosting', /netlify/i, 'headers'],
  ['Amazon CloudFront', 'CDN', /cloudfront/i, 'headers'],
  ['Fastly', 'CDN', /fastly/i, 'headers'],
  ['Akamai', 'CDN', /akamai/i, 'headers'],
  ['nginx', 'Web server', /nginx/i, 'headers'],
  ['Apache', 'Web server', /apache/i, 'headers'],
  ['Microsoft IIS', 'Web server', /microsoft-iis/i, 'headers'],
  ['Optimizely', 'A/B testing', /cdn\.optimizely\.com/i],
  ['VWO', 'A/B testing', /dev\.visualwebsiteoptimizer\.com/i],
  ['Calendly', 'Scheduling', /assets\.calendly\.com|calendly\.com\/[a-z0-9\-]+/i],
  ['Chili Piper', 'Scheduling', /js\.chilipiper\.com/i],
  ['Greenhouse', 'Recruiting', /boards\.greenhouse\.io|greenhouse\.io\/embed/i],
  ['Lever', 'Recruiting', /jobs\.lever\.co/i],
  ['Ashby', 'Recruiting', /jobs\.ashbyhq\.com/i],
  ['Workday', 'Recruiting', /myworkdayjobs\.com/i],
  ['LinkedIn Insight', 'Advertising', /snap\.licdn\.com\/li\.lms-analytics|_linkedin_partner_id/i],
  ['Meta Pixel', 'Advertising', /connect\.facebook\.net\/[a-z_]+\/fbevents\.js|fbq\(['"]init/i],
  ['Google Ads', 'Advertising', /googleadservices\.com|AW-\d{6,}/],
  ['Twitter Ads', 'Advertising', /static\.ads-twitter\.com/i],
  ['Clearbit Reveal', 'Visitor identification', /tag\.clearbitscripts\.com|reveal\.clearbit\.com/i],
  ['6sense', 'Intent data', /j\.6sc\.co|6sense/i],
  ['Demandbase', 'Intent data', /tag\.demandbase\.com/i],
  ['RB2B', 'Visitor identification', /rb2b\.com/i],
  ['OneTrust', 'Consent management', /cdn\.cookielaw\.org|onetrust/i],
  ['Cookiebot', 'Consent management', /consent\.cookiebot\.com/i],
  ['reCAPTCHA', 'Security', /google\.com\/recaptcha|grecaptcha/i],
  ['hCaptcha', 'Security', /hcaptcha\.com/i],
  ['Sentry', 'Monitoring', /browser\.sentry-cdn\.com|Sentry\.init\(/i],
  ['Datadog RUM', 'Monitoring', /datadoghq-browser-agent|DD_RUM/i],
  ['New Relic', 'Monitoring', /js-agent\.newrelic\.com|NREUM/i],
  ['FullStory', 'Analytics', /fullstory\.com\/s\/fs\.js|_fs_namespace/i],
  ['Typeform', 'Forms', /embed\.typeform\.com/i],
  ['Mailchimp', 'Email marketing', /chimpstatic\.com|list-manage\.com/i],
  ['Klaviyo', 'Email marketing', /static\.klaviyo\.com/i],
  ['Algolia', 'Search', /algolia(?:net)?\.(?:com|net)|algoliasearch/i],
  ['Auth0', 'Authentication', /cdn\.auth0\.com|auth0\.com\/js/i],
  ['Okta', 'Authentication', /okta(?:cdn)?\.com/i],
];

export function detectTech(html: string, headers: Record<string, string> = {}): { name: string; category: string }[] {
  const headerText = Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  const found = new Map<string, string>();
  for (const [name, cat, re, where] of TECH) {
    const hay = where === 'headers' ? headerText : html;
    if (re.test(hay)) found.set(name, cat);
  }
  return [...found].map(([name, category]) => ({ name, category }));
}

// Finds links to likely contact/about/careers pages on the same site.
export function interestingLinks(page: PageInfo): Record<string, string> {
  const base = new URL(page.url);
  const out: Record<string, string> = {};
  const want: [string, RegExp][] = [
    ['contact', /contact|get-in-touch|support/i],
    ['about', /about|company|who-we-are|our-story/i],
    ['careers', /careers|jobs|join-us|work-with-us|hiring/i],
    ['team', /team|leadership|people|management/i],
    ['pricing', /pricing|plans/i],
    ['blog', /blog|news|press/i],
  ];
  for (const l of page.links) {
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    const sameSite = u.hostname.replace(/^www\./, '') === base.hostname.replace(/^www\./, '');
    for (const [k, re] of want) {
      if (out[k]) continue;
      if (k === 'careers' && /greenhouse|lever\.co|ashbyhq|workday/i.test(u.hostname)) out[k] = u.toString();
      else if (sameSite && (re.test(u.pathname) || re.test(l.text))) out[k] = u.toString();
    }
  }
  return out;
}
