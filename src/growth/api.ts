// API client: JSON fetch with the CSRF client header, typed errors, workspace-scoped helpers, file uploads and
// the realtime (SSE) subscription hook.
import { useEffect, useRef, useState, useCallback } from 'react';

export class ApiError extends Error {
  status: number;
  code: string;
  details: any;
  constructor(status: number, code: string, message: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let currentWs = '';
export function setWorkspace(id: string) {
  currentWs = id;
  try {
    localStorage.setItem('loam.ws', id);
  } catch {
    /* storage unavailable */
  }
}
export function getWorkspace() {
  return currentWs;
}
export function storedWorkspace() {
  try {
    return localStorage.getItem('loam.ws') ?? '';
  } catch {
    return '';
  }
}

async function request<T = any>(method: string, url: string, body?: unknown, opts: { raw?: Blob | ArrayBuffer | string; contentType?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-loam-client': 'web' };
  let payload: any;
  if (opts.raw !== undefined) {
    payload = opts.raw;
    headers['content-type'] = opts.contentType ?? 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) {
    const e = json?.error ?? {};
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new CustomEvent('loam:unauthorized'));
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? `Request failed (${res.status})`, e.details);
  }
  return json as T;
}

export const raw = {
  get: <T = any>(url: string) => request<T>('GET', url),
  post: <T = any>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  patch: <T = any>(url: string, body: unknown) => request<T>('PATCH', url, body),
  put: <T = any>(url: string, body: unknown) => request<T>('PUT', url, body),
  del: <T = any>(url: string) => request<T>('DELETE', url),
};

const w = (path: string) => `/api/w/${currentWs}${path}`;
export const api = {
  get: <T = any>(path: string) => request<T>('GET', w(path)),
  post: <T = any>(path: string, body?: unknown) => request<T>('POST', w(path), body ?? {}),
  patch: <T = any>(path: string, body: unknown) => request<T>('PATCH', w(path), body),
  put: <T = any>(path: string, body: unknown) => request<T>('PUT', w(path), body),
  del: <T = any>(path: string) => request<T>('DELETE', w(path)),
  upload: <T = any>(path: string, file: Blob, contentType?: string) => request<T>('POST', w(path), undefined, { raw: file, contentType: contentType ?? (file as File).type ?? 'application/octet-stream' }),
  url: (path: string) => w(path),
};

// Data hook: load(path) with loading/error state and a reload function.
export function useApi<T = any>(path: string | null, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await api.get<T>(path);
      if (n === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e: any) {
      if (n === seq.current) setError(e);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [path, currentWs]);
  useEffect(() => {
    load();
  }, [load, ...deps]);
  return { data, error, loading, reload: load, setData };
}

type Handler = (type: string, payload: any) => void;
const listeners = new Set<{ channels: string[]; fn: Handler }>();
let source: EventSource | null = null;
let sourceWs = '';

function ensureSource() {
  if (source && sourceWs === currentWs) return;
  source?.close();
  if (!currentWs) return;
  sourceWs = currentWs;
  source = new EventSource(`/api/w/${currentWs}/events`);
  const dispatch = (type: string) => (e: MessageEvent) => {
    let payload: any = {};
    try {
      payload = JSON.parse(e.data);
    } catch {
      return;
    }
    for (const l of listeners) {
      if (!l.channels.length || l.channels.some((c) => payload.channel === c || (c.endsWith('*') && String(payload.channel).startsWith(c.slice(0, -1))))) l.fn(type, payload);
    }
  };
  for (const t of ['row', 'rows_added', 'rows_deleted', 'cell_meta', 'reload', 'schema', 'run', 'notification', 'balance', 'signal', 'step', 'sent', 'inbound', 'members_added']) source.addEventListener(t, dispatch(t) as any);
}

// Subscribe to realtime events on channels (e.g. "table:tbl_x", "notifications", "workflow:*").
export function useEvents(channels: string[], fn: Handler) {
  const ref = useRef(fn);
  ref.current = fn;
  const key = channels.join(',');
  useEffect(() => {
    ensureSource();
    const l = { channels, fn: (t: string, p: any) => ref.current(t, p) };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, [key, currentWs]);
}

export function resetEvents() {
  source?.close();
  source = null;
  sourceWs = '';
}

export function fmtNum(n: any, digits = 0) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  return v.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function fmtDate(s: any, withTime = true) {
  if (!s) return '—';
  const d = new Date(s);
  if (isNaN(d.getTime())) return String(s);
  return withTime ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export function ago(s: any) {
  if (!s) return '—';
  const diff = (Date.now() - new Date(s).getTime()) / 1000;
  if (diff < 0) return 'in ' + ago(new Date(Date.now() - diff * 1000 * 2).toISOString()).replace(' ago', '');
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  return fmtDate(s, false);
}

export function download(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
