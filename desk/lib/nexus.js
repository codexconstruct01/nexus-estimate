// Projects and estimates live in the Nexus API (Rust, or the Node fallback). The desk reads and writes them only through it.
const BASE = `http://127.0.0.1:${process.env.API_PORT || 5174}/api`;

export async function nexus(path, init) {
  let res;
  try {
    res = await fetch(BASE + path, { ...init, headers: init?.json ? { 'Content-Type': 'application/json' } : undefined, body: init?.json ? JSON.stringify(init.json) : undefined, signal: AbortSignal.timeout(15_000) });
  } catch { throw Object.assign(new Error('The Nexus API is not running, so the project could not be read.'), { status: 503 }); }
  if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => null))?.error || `Nexus API answered ${res.status}`), { status: res.status });
  return res.json();
}
export const getProject = (id) => nexus(`/projects/${id}`);
export const getEstimate = (id) => nexus(`/projects/${id}/estimate`);
