// Outbound HTTP for user-supplied URLs (HTTP columns, website research, monitors, webhooks). Blocks private and
// link-local destinations unless LOAM_ALLOW_PRIVATE_FETCH is set, re-checks every redirect hop, caps size and time.
import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from '../config.ts';

export const USER_AGENT = `LoamBot/0.1 (+${config.publicUrl}; ${config.contactEmail})`;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

export class FetchBlockedError extends Error {}

async function assertPublic(url: URL, allowPrivate: boolean) {
  if (!['http:', 'https:'].includes(url.protocol)) throw new FetchBlockedError(`Unsupported protocol ${url.protocol}`);
  if (allowPrivate || config.allowPrivateFetch) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) throw new FetchBlockedError(`Blocked private host ${host}`);
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (addrs.some(isPrivateIp)) throw new FetchBlockedError(`Blocked private address for ${host}`);
}

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  allowPrivate?: boolean;
}

export interface SafeFetchResult {
  url: string;
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  contentType: string;
  text: string;
  bytes: Uint8Array;
  truncated: boolean;
  ms: number;
}

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const started = Date.now();
  let url = new URL(rawUrl);
  const maxBytes = opts.maxBytes ?? 3_000_000;
  let method = opts.method ?? 'GET';
  let body = opts.body;
  for (let hop = 0; hop <= (opts.maxRedirects ?? 5); hop++) {
    await assertPublic(url, !!opts.allowPrivate);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 20_000);
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: { 'user-agent': USER_AGENT, accept: '*/*', ...(opts.headers ?? {}) },
        body: body as any,
        redirect: 'manual',
        signal: ctl.signal,
      });
    } catch (e: any) {
      clearTimeout(timer);
      if (e?.name === 'AbortError') throw new Error(`Request to ${url.host} timed out`);
      throw new Error(`Request to ${url.host} failed: ${e?.cause?.code ?? e?.message ?? e}`);
    }
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
      clearTimeout(timer);
      url = new URL(res.headers.get('location')!, url);
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          truncated = true;
          chunks.push(value.slice(0, value.byteLength - (size - maxBytes)));
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    }
    clearTimeout(timer);
    const bytes = Buffer.concat(chunks);
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k] = v));
    const contentType = headers['content-type'] ?? '';
    return {
      url: url.toString(),
      status: res.status,
      ok: res.ok,
      headers,
      contentType,
      text: /pdf|octet-stream|image\//.test(contentType) ? '' : new TextDecoder().decode(bytes),
      bytes,
      truncated,
      ms: Date.now() - started,
    };
  }
  throw new Error('Too many redirects');
}

// Normalizes a domain or URL to a bare lowercase host without www.
export function toDomain(input: unknown): string | null {
  if (typeof input !== 'string' || !input.trim()) return null;
  let s = input.trim().toLowerCase();
  if (s.includes('@') && !s.includes('/')) s = s.split('@').pop()!;
  try {
    const u = new URL(s.includes('://') ? s : `https://${s}`);
    const host = u.hostname.replace(/^www\./, '');
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
}

export function toUrl(input: unknown): string | null {
  if (typeof input !== 'string' || !input.trim()) return null;
  const s = input.trim();
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).toString();
  } catch {
    return null;
  }
}
