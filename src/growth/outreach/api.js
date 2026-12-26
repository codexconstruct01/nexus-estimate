// Client for the Outreach API at /api/outreach. A failed call here never signs the user out of Growth: Loam's session
// is judged by Loam's own API, not by this one.
export class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

async function request(method, url, body) {
  const res = await fetch(`/api/outreach${url}`, {
    method,
    // Loam's cookie auth requires this header on writes.
    headers: { 'x-loam-client': 'web', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    const err = data?.error;
    throw new ApiError(res.status, (typeof err === 'string' ? err : err?.message) || `Request failed (${res.status})`, err?.code);
  }
  return data;
}

export const api = {
  get: url => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  patch: (url, body = {}) => request('PATCH', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  del: url => request('DELETE', url),
};

export const qs = obj => {
  const p = new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v != null && v !== false));
  const s = p.toString();
  return s ? `?${s}` : '';
};
