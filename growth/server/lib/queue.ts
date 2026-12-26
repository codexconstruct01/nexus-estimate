// Durable background jobs stored in SQLite. Workers claim jobs with a lease (locked_until); a crashed worker's
// jobs become claimable again once the lease expires. Retries use exponential backoff; jobs that exhaust their
// attempts are marked 'dead' and kept for inspection. Jobs survive restarts and run with no browser attached.
import os from 'node:os';
import { one, all, run, insert, newId, now, getDb } from '../db/index.ts';

export interface JobRow {
  id: string;
  workspace_id: string | null;
  queue: string;
  type: string;
  payload: any;
  attempts: number;
  max_attempts: number;
  group_key: string | null;
}

export interface JobContext {
  job: JobRow;
  // Extends the lease for long-running jobs.
  heartbeat(): void;
  isCancelled(): boolean;
}

export class RetryLater extends Error {
  delayMs: number;
  constructor(message: string, delayMs: number) {
    super(message);
    this.delayMs = delayMs;
  }
}

// Permanent failures skip remaining retries.
export class PermanentError extends Error {}

type JobHandler = (payload: any, ctx: JobContext) => Promise<unknown> | unknown;
const handlers = new Map<string, JobHandler>();

export function registerJob(type: string, fn: JobHandler) {
  handlers.set(type, fn);
}

export interface EnqueueOpts {
  workspaceId?: string | null;
  queue?: string;
  priority?: number;
  delayMs?: number;
  runAt?: string;
  maxAttempts?: number;
  groupKey?: string;
  dedupeKey?: string;
}

export function enqueue(type: string, payload: unknown, opts: EnqueueOpts = {}): string | null {
  const id = newId('job');
  const ts = now();
  if (opts.dedupeKey) {
    const existing = one<{ id: string }>("SELECT id FROM jobs WHERE dedupe_key = ? AND status IN ('queued','running')", opts.dedupeKey);
    if (existing) return existing.id;
  }
  insert('jobs', {
    id,
    workspace_id: opts.workspaceId ?? null,
    queue: opts.queue ?? 'default',
    type,
    payload: payload ?? {},
    status: 'queued',
    priority: opts.priority ?? 0,
    attempts: 0,
    max_attempts: opts.maxAttempts ?? 3,
    run_at: opts.runAt ?? new Date(Date.now() + (opts.delayMs ?? 0)).toISOString(),
    group_key: opts.groupKey ?? null,
    dedupe_key: opts.dedupeKey ?? null,
    created_at: ts,
    updated_at: ts,
  });
  wake();
  return id;
}

export function cancelJobs(where: { type?: string; payloadLike?: string; ids?: string[] }) {
  if (where.ids?.length) {
    const ph = where.ids.map(() => '?').join(',');
    return run(`UPDATE jobs SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE status = 'queued' AND id IN (${ph})`, now(), now(), ...where.ids).changes;
  }
  return run(
    `UPDATE jobs SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE status = 'queued' AND type = ? AND payload LIKE ?`,
    now(),
    now(),
    where.type ?? '',
    where.payloadLike ?? '%',
  ).changes;
}

const workerId = `${os.hostname()}:${process.pid}`;
const LEASE_MS = 5 * 60_000;
let running = 0;
let stopped = true;
let wakeTimer: NodeJS.Timeout | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let concurrency = 8;
const groupActive = new Map<string, number>();
const groupLimits = new Map<string, number>();

// Caps how many jobs with the same group_key (e.g. a provider) run at once in this worker.
export function setGroupLimit(prefix: string, limit: number) {
  groupLimits.set(prefix, limit);
}
function groupLimit(key: string): number {
  for (const [p, l] of groupLimits) if (key.startsWith(p)) return l;
  return Infinity;
}

function claim(): JobRow | null {
  const db = getDb();
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const busy = [...groupActive.entries()].filter(([k, n]) => n >= groupLimit(k)).map(([k]) => k);
    const excl = busy.length ? `AND (group_key IS NULL OR group_key NOT IN (${busy.map(() => '?').join(',')}))` : '';
    const row = one<any>(
      `SELECT * FROM jobs WHERE ((status = 'queued' AND run_at <= ?) OR (status = 'running' AND locked_until < ?)) ${excl}
       ORDER BY priority DESC, run_at ASC LIMIT 1`,
      ts,
      ts,
      ...busy,
    );
    if (!row) {
      db.exec('COMMIT');
      return null;
    }
    run(
      `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = ?, locked_until = ?, updated_at = ? WHERE id = ?`,
      workerId,
      new Date(Date.now() + LEASE_MS).toISOString(),
      ts,
      row.id,
    );
    db.exec('COMMIT');
    return { ...row, attempts: row.attempts + 1, payload: JSON.parse(row.payload) };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

async function execute(job: JobRow) {
  const fn = handlers.get(job.type);
  const ctx: JobContext = {
    job,
    heartbeat: () => run('UPDATE jobs SET locked_until = ? WHERE id = ?', new Date(Date.now() + LEASE_MS).toISOString(), job.id),
    isCancelled: () => one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', job.id)?.status === 'cancelled',
  };
  try {
    if (!fn) throw new PermanentError(`No handler registered for job type ${job.type}`);
    const result = await fn(job.payload, ctx);
    run(
      `UPDATE jobs SET status = 'succeeded', result = ?, locked_by = NULL, locked_until = NULL, updated_at = ?, finished_at = ? WHERE id = ? AND status = 'running'`,
      JSON.stringify(result ?? null),
      now(),
      now(),
      job.id,
    );
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 2000);
    const permanent = e instanceof PermanentError;
    if (e instanceof RetryLater) {
      // Rate limits and waits do not consume an attempt.
      run(
        `UPDATE jobs SET status = 'queued', attempts = attempts - 1, run_at = ?, last_error = ?, locked_by = NULL, locked_until = NULL, updated_at = ? WHERE id = ?`,
        new Date(Date.now() + e.delayMs).toISOString(),
        msg,
        now(),
        job.id,
      );
    } else if (!permanent && job.attempts < job.max_attempts) {
      const backoff = Math.min(2 ** job.attempts * 1000 + Math.random() * 500, 10 * 60_000);
      run(
        `UPDATE jobs SET status = 'queued', run_at = ?, last_error = ?, locked_by = NULL, locked_until = NULL, updated_at = ? WHERE id = ?`,
        new Date(Date.now() + backoff).toISOString(),
        msg,
        now(),
        job.id,
      );
    } else {
      run(
        `UPDATE jobs SET status = 'dead', last_error = ?, locked_by = NULL, locked_until = NULL, updated_at = ?, finished_at = ? WHERE id = ?`,
        msg,
        now(),
        now(),
        job.id,
      );
      const onDead = handlers.get(`${job.type}:dead`);
      if (onDead) await Promise.resolve(onDead(job.payload, ctx)).catch(() => {});
    }
  }
}

function pump() {
  if (stopped) return;
  while (running < concurrency) {
    let job: JobRow | null;
    try {
      job = claim();
    } catch (e: any) {
      if (String(e?.message).includes('locked') || String(e?.message).includes('busy')) return;
      throw e;
    }
    if (!job) return;
    running++;
    const g = job.group_key;
    if (g) groupActive.set(g, (groupActive.get(g) ?? 0) + 1);
    execute(job).finally(() => {
      running--;
      if (g) groupActive.set(g, (groupActive.get(g) ?? 1) - 1);
      setImmediate(pump);
    });
  }
}

export function wake() {
  if (stopped || wakeTimer) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    pump();
  }, 5);
}

export function startWorker(opts: { concurrency?: number; pollMs?: number } = {}) {
  concurrency = opts.concurrency ?? 8;
  stopped = false;
  pollTimer = setInterval(pump, opts.pollMs ?? 500);
  pump();
}

export async function stopWorker(timeoutMs = 10_000) {
  stopped = true;
  if (pollTimer) clearInterval(pollTimer);
  const t = Date.now();
  while (running > 0 && Date.now() - t < timeoutMs) await new Promise((r) => setTimeout(r, 50));
}

// Waits until no queued/running jobs match (used by tests and synchronous API helpers).
export async function drain(timeoutMs = 60_000, filter?: (j: { type: string }) => boolean) {
  const t = Date.now();
  for (;;) {
    const pending = all<{ type: string; run_at: string }>("SELECT type, run_at FROM jobs WHERE status IN ('queued','running')");
    const relevant = pending.filter((j) => (filter ? filter(j) : true) && j.run_at <= new Date(Date.now() + 1000).toISOString());
    if (!relevant.length) return;
    if (Date.now() - t > timeoutMs) throw new Error(`drain timeout; ${relevant.length} job(s) pending`);
    pump();
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function queueStats() {
  return {
    worker: workerId,
    running,
    concurrency,
    byStatus: all<any>('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status'),
    byType: all<any>("SELECT type, status, COUNT(*) AS n FROM jobs WHERE created_at > ? GROUP BY type, status", new Date(Date.now() - 86400_000).toISOString()),
  };
}
