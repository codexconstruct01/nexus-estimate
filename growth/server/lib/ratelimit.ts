// In-memory rate limiting: fixed-window counters for API callers and token buckets + concurrency gates for
// outbound provider calls. Limits are per process; multi-process deployments should front the API with a gateway.

const windows = new Map<string, { start: number; count: number }>();

export function checkRate(key: string, limit: number, windowMs: number): { ok: boolean; retryMs: number } {
  const t = Date.now();
  const w = windows.get(key);
  if (!w || t - w.start >= windowMs) {
    windows.set(key, { start: t, count: 1 });
    return { ok: true, retryMs: 0 };
  }
  if (w.count >= limit) return { ok: false, retryMs: windowMs - (t - w.start) };
  w.count++;
  return { ok: true, retryMs: 0 };
}

interface Bucket {
  tokens: number;
  last: number;
  perMinute: number;
  active: number;
  concurrency: number;
  waiters: (() => void)[];
}
const buckets = new Map<string, Bucket>();

function bucket(key: string, perMinute: number, concurrency: number): Bucket {
  let b = buckets.get(key);
  if (!b) {
    b = { tokens: Math.min(perMinute, Math.max(1, Math.ceil(perMinute / 6))), last: Date.now(), perMinute, active: 0, concurrency, waiters: [] };
    buckets.set(key, b);
  }
  b.perMinute = perMinute;
  b.concurrency = concurrency;
  return b;
}

function refill(b: Bucket) {
  const t = Date.now();
  b.tokens = Math.min(b.perMinute, b.tokens + ((t - b.last) / 60_000) * b.perMinute);
  b.last = t;
}

// Waits for a provider slot (token + concurrency) then runs fn. Throws if the wait would exceed maxWaitMs.
export async function withProviderLimit<T>(key: string, perMinute: number, concurrency: number, fn: () => Promise<T>, maxWaitMs = 120_000): Promise<T> {
  const b = bucket(key, perMinute, concurrency);
  const started = Date.now();
  for (;;) {
    refill(b);
    if (b.tokens >= 1 && b.active < b.concurrency) break;
    if (Date.now() - started > maxWaitMs) throw new Error(`Rate limit wait exceeded for ${key}`);
    const waitForToken = b.tokens >= 1 ? 50 : Math.ceil(((1 - b.tokens) / b.perMinute) * 60_000);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(Math.max(waitForToken, 25), 2000));
      b.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  b.tokens -= 1;
  b.active++;
  try {
    return await fn();
  } finally {
    b.active--;
    const w = b.waiters.shift();
    if (w) w();
  }
}

export function providerLimitState() {
  const out: Record<string, { tokens: number; active: number; perMinute: number; concurrency: number }> = {};
  for (const [k, b] of buckets) {
    refill(b);
    out[k] = { tokens: Math.floor(b.tokens), active: b.active, perMinute: b.perMinute, concurrency: b.concurrency };
  }
  return out;
}
