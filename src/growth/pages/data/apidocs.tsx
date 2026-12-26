// API reference rendered from the server's OpenAPI document: endpoints grouped by tag with method, path, summary,
// declared minimum role, request body schema and a curl example against this origin and workspace.
import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../../ctx.tsx';
import { Input, Select, Badge, Card, ErrorBox, Loading, CopyButton, Callout, Empty, Button } from '../../ui.tsx';
import { PageHead } from './shared.tsx';

const METHOD_TONE: Record<string, 'ok' | 'info' | 'warn' | 'err' | 'violet'> = { GET: 'info', POST: 'ok', PUT: 'warn', PATCH: 'violet', DELETE: 'err' };

// Resolves local refs ("#/$defs/x" or "#") against the root request schema.
function deref(s: any, root: any) {
  if (!s?.$ref) return s;
  if (s.$ref === '#') return root;
  const m = /^#\/\$defs\/(.+)$/.exec(s.$ref);
  return (m && root?.$defs?.[m[1]]) ?? {};
}

function typeOf(s: any, root: any, depth = 0): string {
  if (!s || depth > 4) return 'any';
  if (s.$ref) return depth > 1 ? 'object (recursive)' : typeOf(deref(s, root), root, depth + 1);
  if (s.enum) return s.enum.map((v: any) => JSON.stringify(v)).join(' | ');
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.anyOf || s.oneOf) return (s.anyOf ?? s.oneOf).map((x: any) => typeOf(x, root, depth + 1)).join(' | ');
  if (s.type === 'array') return `${typeOf(s.items, root, depth + 1)}[]`;
  if (Array.isArray(s.type)) return s.type.join(' | ');
  if (s.type === 'object' && !s.properties && s.additionalProperties) return `record<string, ${typeOf(s.additionalProperties, root, depth + 1)}>`;
  return s.type ?? (s.properties ? 'object' : 'any');
}

// Minimal example value for a JSON schema (required fields only; first 3 fields when none are required).
function example(s: any, root: any, seen: string[] = []): any {
  if (!s || seen.length > 6) return null;
  if (s.$ref) return seen.includes(s.$ref) ? {} : example(deref(s, root), root, [...seen, s.$ref]);
  if (s.default !== undefined) return s.default;
  if (s.enum) return s.enum[0];
  if (s.const !== undefined) return s.const;
  if (s.anyOf || s.oneOf) return example((s.anyOf ?? s.oneOf).find((x: any) => x.type !== 'null') ?? {}, root, seen);
  const t = Array.isArray(s.type) ? s.type.find((x: string) => x !== 'null') : s.type;
  if (t === 'object' || s.properties) {
    const props = s.properties ?? {};
    const keys: string[] = s.required?.length ? s.required : Object.keys(props).slice(0, 3);
    return Object.fromEntries(keys.map((k) => [k, example(props[k], root, [...seen, `p:${k}`])]));
  }
  if (t === 'array') return s.minItems ? [example(s.items, root, seen)] : [];
  if (t === 'string') return s.format === 'email' ? 'user@example.com' : s.format === 'uri' || s.format === 'url' ? 'https://example.com' : 'string';
  if (t === 'number' || t === 'integer') return s.minimum > 0 ? s.minimum : 0;
  if (t === 'boolean') return false;
  return null;
}

function SchemaView({ schema: raw, root, depth = 0 }: { schema: any; root: any; depth?: number }) {
  const schema = deref(raw, root);
  const props = schema?.properties ?? {};
  const req = new Set<string>(schema?.required ?? []);
  const keys = Object.keys(props);
  if (!keys.length) return <div className="mono small">{typeOf(schema, root)}</div>;
  return (
    <div className="col" style={{ gap: 2, paddingLeft: depth ? 14 : 0, borderLeft: depth ? '1px solid var(--border)' : undefined }}>
      {keys.map((k) => {
        const p = deref(props[k], root);
        const items = deref(p?.items, root);
        const inner = p?.type === 'object' && p.properties ? p : p?.type === 'array' && items?.properties ? items : null;
        return (
          <div key={k}>
            <div className="small" style={{ overflowWrap: 'anywhere' }}>
              <span className="mono bold">{k}</span>{req.has(k) && <span style={{ color: 'var(--err)' }}> *</span>} <span className="mono faint">{typeOf(props[k], root)}</span>
              {p?.description && <span className="muted"> — {p.description}</span>}
              {p?.default !== undefined && <span className="faint"> (default {JSON.stringify(p.default)})</span>}
            </div>
            {inner && depth < 2 && <SchemaView schema={inner} root={root} depth={depth + 1} />}
          </div>
        );
      })}
    </div>
  );
}

export function ApiDocsPage() {
  const { ws, can } = useApp();
  const [doc, setDoc] = useState<any>(null);
  const [error, setError] = useState<any>(null);
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const load = () => {
    setError(null);
    fetch('/api/docs/openapi.json', { credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Could not load the API reference (HTTP ${r.status})`);
        return r.json();
      })
      .then(setDoc)
      .catch(setError);
  };
  useEffect(load, []);
  const origin = window.location.origin;
  const ops = useMemo(() => {
    const out: { method: string; path: string; op: any; tag: string }[] = [];
    for (const [path, methods] of Object.entries<any>(doc?.paths ?? {})) for (const [m, op] of Object.entries<any>(methods)) out.push({ method: m.toUpperCase(), path, op, tag: op.tags?.[0] ?? 'Other' });
    return out;
  }, [doc]);
  const tags = [...new Set(ops.map((o) => o.tag))].sort();
  const ql = q.trim().toLowerCase();
  const shown = ops.filter((o) => (!tag || o.tag === tag) && (!ql || `${o.method} ${o.path} ${o.op.summary ?? ''}`.toLowerCase().includes(ql)));
  const groups = tags.map((t) => ({ tag: t, items: shown.filter((o) => o.tag === t) })).filter((g) => g.items.length);
  const wsBase = `${origin}/api/w/${ws?.id ?? '{ws}'}`;
  return (
    <div className="page">
      <PageHead title="API reference" sub={doc ? `${doc.info?.title ?? 'Growth API'} ${doc.info?.version ?? ''} · ${fmt(ops.length)} endpoints` : 'REST API for everything in the app.'}>
        <a className="btn" href="/api/docs/openapi.json" target="_blank" rel="noreferrer noopener">openapi.json</a>
      </PageHead>
      {error ? <ErrorBox error={error} onRetry={load} /> : !doc ? <Loading /> : (
        <div className="col gap-lg">
          <Card title="Authentication">
            <div className="col">
              <div className="small">{doc.info?.description}</div>
              <div className="small">
                Send a workspace API key as a bearer token: <span className="mono">Authorization: Bearer lk_…</span>. Create keys under{' '}
                {can('admin') ? <Link to="/settings?tab=api">Settings → API keys</Link> : <>Settings → API keys (admins only)</>}. A key is bound to one workspace and carries a role; it can call endpoints up to that role.
              </div>
              <div className="small">This workspace's base URL:</div>
              <div className="row"><code className="grow" style={{ overflowWrap: 'anywhere', padding: 8, background: 'var(--surface-2)', borderRadius: 6 }}>{wsBase}</code><CopyButton text={wsBase} /></div>
              <pre>{`export LOAM_API_KEY=lk_...\ncurl "${wsBase}" \\\n  -H "Authorization: Bearer $LOAM_API_KEY"`}</pre>
              <div className="tiny faint">Account endpoints under /api/auth use a signed-in browser session rather than API keys. Path parameters such as {'{id}'} must be replaced with real ids.</div>
            </div>
          </Card>
          <div className="row wrap">
            <div style={{ width: 300, maxWidth: '100%' }}><Input sm placeholder="Search paths and summaries" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search endpoints" /></div>
            <div style={{ width: 220 }}><Select sm value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Tag" options={[{ value: '', label: `All sections (${tags.length})` }, ...tags.map((t) => ({ value: t, label: `${t} (${ops.filter((o) => o.tag === t).length})` }))]} /></div>
            {(q || tag) && <Button size="sm" variant="ghost" onClick={() => { setQ(''); setTag(''); }}>Clear</Button>}
          </div>
          {!groups.length && <Empty icon="code" title="No endpoints match" />}
          {groups.map((g) => (
            <section key={g.tag} className="col">
              <h2>{g.tag}</h2>
              <Card pad={false}>
                {g.items.map((o) => <Endpoint key={`${o.method} ${o.path}`} o={o} origin={origin} wsId={ws?.id} />)}
              </Card>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

const fmt = (n: number) => n.toLocaleString();

function Endpoint({ o, origin, wsId }: { o: { method: string; path: string; op: any }; origin: string; wsId?: string }) {
  const body = o.op.requestBody?.content?.['application/json']?.schema;
  const role = o.op['x-min-role'];
  const session = o.path.startsWith('/api/auth');
  const url = origin + o.path.replace('{ws}', wsId ?? '{ws}');
  const curl = useMemo(() => {
    const lines = [`curl -X ${o.method} "${url}"`, session ? `  -b cookies.txt -H "X-Loam-Client: web"` : `  -H "Authorization: Bearer $LOAM_API_KEY"`];
    if (body && o.method !== 'GET') lines.push(`  -H "Content-Type: application/json"`, `  -d '${JSON.stringify(example(body, body) ?? {}).replace(/'/g, "'\\''")}'`);
    return lines.join(' \\\n');
  }, [o.method, url, body, session]);
  const params = (o.op.parameters ?? []).filter((p: any) => p.name !== 'ws');
  return (
    <details className="list-item" style={{ display: 'block' }}>
      <summary className="row wrap" style={{ cursor: 'pointer', gap: 8 }}>
        <Badge tone={METHOD_TONE[o.method]}>{o.method}</Badge>
        <span className="mono small" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{o.path}</span>
        <span className="small muted grow" style={{ minWidth: 160, overflowWrap: 'anywhere' }}>{o.op.summary}</span>
        {role && <Badge tone={role === 'owner' || role === 'admin' ? 'warn' : undefined}>{role}+</Badge>}
      </summary>
      <div className="col mt">
        {params.length > 0 && (
          <div className="small"><span className="label">Path parameters </span>{params.map((p: any) => <span key={p.name} className="chip mono" style={{ marginRight: 4 }}>{p.name}</span>)}</div>
        )}
        <div className="small"><span className="label">Minimum role </span>{role ?? (o.path.startsWith('/api/w/') ? 'not declared' : session ? 'signed-in session' : '—')}</div>
        {body ? (
          <div>
            <div className="label mb">Request body (JSON)</div>
            <SchemaView schema={body} root={body} />
          </div>
        ) : o.method !== 'GET' && o.method !== 'DELETE' ? <div className="small faint">No request body schema declared.</div> : null}
        <div>
          <div className="row between"><span className="label">Example</span><CopyButton text={curl} /></div>
          <pre className="mt" style={{ marginTop: 6 }}>{curl}</pre>
        </div>
        {session && <Callout tone="info">Session endpoint: call it from the browser app, not with an API key.</Callout>}
      </div>
    </details>
  );
}
