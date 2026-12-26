// Web search APIs: Brave, Tavily (search + URL extract) and Serper (Google results).
import type { ProviderDef, ProviderCtx, FieldDef } from './types.ts';
import { httpJson, apiBase, found, notFound, compact, ProviderError } from './types.ts';

const NOTES = 'Implemented from vendor API docs; not yet exercised against the live API.';

function secretOf(ctx: ProviderCtx, provider: string, ...keys: string[]): string {
  for (const k of keys) {
    const v = ctx.secret?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  throw new ProviderError(`${provider} credential is missing "${keys[0]}"`);
}

const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : dflt;
};

// Brave wraps matched terms in <strong>; results are plain text everywhere else in Loam.
const plain = (s: unknown) =>
  typeof s === 'string'
    ? s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim()
    : '';

const searchInputs: FieldDef[] = [
  { key: 'query', label: 'Search query', required: true },
  { key: 'limit', label: 'Max results (1-20)', type: 'number' },
  { key: 'country', label: 'Country (2-letter code)' },
];
const searchOutputs: FieldDef[] = [{ key: 'results', label: 'Results', type: 'json', description: '[{ title, url, snippet }]' }];

type Hit = { title: string; url: string; snippet: string };
const hits = (rows: Hit[], raw: unknown, source: string) => {
  const results = rows.filter((r) => r.url);
  return results.length ? found({ results }, raw, [source]) : notFound({ results: [] }, raw);
};
const query = (input: Record<string, any>) => {
  const q = typeof input.query === 'string' ? input.query.trim() : '';
  if (!q) throw new ProviderError('A search query is required');
  return q;
};
const country = (input: Record<string, any>) => (typeof input.country === 'string' && /^[a-z]{2}$/i.test(input.country.trim()) ? input.country.trim().toLowerCase() : undefined);

// ---------------------------------------------------------------- Brave

const BRAVE = 'https://api.search.brave.com';

async function braveSearch(ctx: ProviderCtx, q: string, count: number, cc?: string) {
  return httpJson(`${apiBase(ctx, BRAVE)}/res/v1/web/search`, {
    query: { q, count, country: cc },
    headers: { 'x-subscription-token': secretOf(ctx, 'Brave Search', 'api_key') },
  });
}

const braveProvider: ProviderDef = {
  id: 'brave',
  name: 'Brave Search',
  categories: ['search', 'web'],
  description: 'Independent-index web search results.',
  website: 'https://brave.com/search/api/',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'Subscription token', secret: true }], docsUrl: 'https://api-dashboard.search.brave.com/app/documentation/web-search/get-started' },
  rateLimit: { perMinute: 60, concurrency: 2 },
  notes: NOTES,
  operations: [
    {
      id: 'web_search',
      label: 'Web search',
      description: 'Top web results for a query.',
      kind: 'search',
      provides: ['web_search'],
      inputs: searchInputs,
      outputs: searchOutputs,
      credits: 0.5,
      async run(input, ctx) {
        const res = await braveSearch(ctx, query(input), clamp(input.limit, 1, 20, 10), country(input));
        const rows: any[] = res?.web?.results ?? [];
        return hits(rows.map((r) => ({ title: plain(r.title), url: String(r.url ?? ''), snippet: plain(r.description) })), res, 'brave');
      },
    },
  ],
  async test(ctx) {
    await braveSearch(ctx, 'loam', 1);
    return { ok: true, detail: 'Brave Search token accepted' };
  },
};

// ---------------------------------------------------------------- Tavily

const TAVILY = 'https://api.tavily.com';

function tavily(ctx: ProviderCtx, path: string, body: Record<string, any>) {
  return httpJson(`${apiBase(ctx, TAVILY)}${path}`, { method: 'POST', body, headers: { authorization: `Bearer ${secretOf(ctx, 'Tavily', 'api_key')}` } });
}

const tavilyProvider: ProviderDef = {
  id: 'tavily',
  name: 'Tavily',
  categories: ['search', 'web'],
  description: 'Search API built for LLM agents, plus clean-content extraction from URLs.',
  website: 'https://tavily.com',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true, placeholder: 'tvly-...' }], docsUrl: 'https://docs.tavily.com/documentation/api-reference/endpoint/search' },
  rateLimit: { perMinute: 100, concurrency: 5 },
  notes: NOTES,
  operations: [
    {
      id: 'web_search',
      label: 'Web search',
      description: 'Ranked web results with extracted content snippets.',
      kind: 'search',
      provides: ['web_search'],
      inputs: [
        { key: 'query', label: 'Search query', required: true },
        { key: 'limit', label: 'Max results (1-20)', type: 'number' },
        { key: 'topic', label: 'Topic (general, news, finance)' },
        { key: 'search_depth', label: 'Depth (basic or advanced)' },
      ],
      outputs: [...searchOutputs, { key: 'answer', label: 'Answer' }],
      credits: 0.5,
      async run(input, ctx) {
        const topic = ['general', 'news', 'finance'].includes(input.topic) ? input.topic : undefined;
        const depth = input.search_depth === 'advanced' ? 'advanced' : 'basic';
        const res = await tavily(ctx, '/search', compact({ query: query(input), max_results: clamp(input.limit, 1, 20, 10), topic, search_depth: depth }));
        const rows: any[] = res?.results ?? [];
        const out = hits(rows.map((r) => ({ title: String(r.title ?? ''), url: String(r.url ?? ''), snippet: String(r.content ?? '').trim() })), res, 'tavily');
        if (res?.answer) out.data.answer = res.answer;
        return out;
      },
    },
    {
      id: 'extract',
      label: 'Extract page content',
      description: 'Main content of a web page as markdown.',
      kind: 'enrich',
      provides: ['web_page'],
      inputs: [
        { key: 'url', label: 'URL', type: 'url', required: true },
        { key: 'extract_depth', label: 'Depth (basic or advanced)' },
      ],
      outputs: [
        { key: 'url', label: 'URL', type: 'url' },
        { key: 'content', label: 'Content (markdown)' },
      ],
      credits: 0.5,
      async run(input, ctx) {
        const url = String(input.url ?? '').trim();
        if (!/^https?:\/\//i.test(url)) throw new ProviderError('An http(s) URL is required');
        const res = await tavily(ctx, '/extract', { urls: [url], extract_depth: input.extract_depth === 'advanced' ? 'advanced' : 'basic', format: 'markdown' });
        const hit = (res?.results ?? []).find((r: any) => typeof r?.raw_content === 'string' && r.raw_content.trim());
        if (!hit) {
          const failed = (res?.failed_results ?? [])[0];
          return notFound(failed?.error ? { error: String(failed.error) } : {}, res);
        }
        return found({ url: hit.url ?? url, content: hit.raw_content.slice(0, 200_000) }, res, ['tavily']);
      },
    },
  ],
  async test(ctx) {
    await tavily(ctx, '/search', { query: 'loam', max_results: 1, search_depth: 'basic' });
    return { ok: true, detail: 'Tavily API key accepted' };
  },
};

// ---------------------------------------------------------------- Serper

const SERPER = 'https://google.serper.dev';

function serper(ctx: ProviderCtx, body: Record<string, any>) {
  return httpJson(`${apiBase(ctx, SERPER)}/search`, { method: 'POST', body, headers: { 'x-api-key': secretOf(ctx, 'Serper', 'api_key') } });
}

const serperProvider: ProviderDef = {
  id: 'serper',
  name: 'Serper',
  categories: ['search', 'web'],
  description: 'Google search results (organic, knowledge graph, answer box).',
  website: 'https://serper.dev',
  auth: { type: 'api_key', fields: [{ key: 'api_key', label: 'API key', secret: true }], docsUrl: 'https://serper.dev/playground' },
  rateLimit: { perMinute: 300, concurrency: 10 },
  notes: NOTES,
  operations: [
    {
      id: 'web_search',
      label: 'Google search',
      description: 'Organic Google results for a query.',
      kind: 'search',
      provides: ['web_search'],
      inputs: [...searchInputs, { key: 'language', label: 'Language (e.g. en)' }],
      outputs: [...searchOutputs, { key: 'knowledge_graph', label: 'Knowledge graph', type: 'json' }],
      credits: 0.5,
      async run(input, ctx) {
        const hl = typeof input.language === 'string' && /^[a-z]{2}(-[a-z]{2})?$/i.test(input.language.trim()) ? input.language.trim().toLowerCase() : undefined;
        const res = await serper(ctx, compact({ q: query(input), num: clamp(input.limit, 1, 20, 10), gl: country(input), hl }));
        const rows: any[] = res?.organic ?? [];
        const out = hits(rows.map((r) => ({ title: String(r.title ?? ''), url: String(r.link ?? ''), snippet: String(r.snippet ?? '') })), res, 'serper');
        if (res?.knowledgeGraph && out.status === 'found') out.data.knowledge_graph = res.knowledgeGraph;
        return out;
      },
    },
  ],
  async test(ctx) {
    await serper(ctx, { q: 'loam', num: 1 });
    return { ok: true, detail: 'Serper API key accepted' };
  },
};

export const searchProviders: ProviderDef[] = [braveProvider, tavilyProvider, serperProvider];
