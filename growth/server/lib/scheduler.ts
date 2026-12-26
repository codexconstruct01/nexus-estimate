// Cron scheduler: every tick finds due rows in `schedules`, enqueues their job, and computes the next run.
import { CronExpressionParser } from 'cron-parser';
import { all, run, insert, newId, now, one } from '../db/index.ts';
import { enqueue } from './queue.ts';

const KIND_TO_JOB: Record<string, string> = {
  table_run: 'table.scheduled_run',
  workflow: 'workflow.scheduled_trigger',
  integration_sync: 'integration.sync',
  account_agent: 'account_agent.run_program',
  signal: 'signal.run_monitor',
  report: 'report.scheduled',
};

export function nextRun(cron: string, timezone = 'UTC', from = new Date()): string {
  const it = CronExpressionParser.parse(cron, { currentDate: from, tz: timezone });
  return it.next().toDate().toISOString();
}

export function validateCron(cron: string, timezone = 'UTC'): string | null {
  try {
    nextRun(cron, timezone);
    return null;
  } catch (e: any) {
    return e?.message ?? 'Invalid cron expression';
  }
}

export function upsertSchedule(s: {
  workspaceId: string;
  kind: keyof typeof KIND_TO_JOB;
  targetId: string;
  cron: string;
  timezone?: string;
  payload?: Record<string, unknown>;
  enabled?: boolean;
  userId?: string | null;
}) {
  const existing = one<any>('SELECT id FROM schedules WHERE workspace_id = ? AND kind = ? AND target_id = ?', s.workspaceId, s.kind, s.targetId);
  const next = nextRun(s.cron, s.timezone ?? 'UTC');
  if (existing) {
    run(
      'UPDATE schedules SET cron = ?, timezone = ?, payload = ?, enabled = ?, next_run_at = ? WHERE id = ?',
      s.cron,
      s.timezone ?? 'UTC',
      JSON.stringify(s.payload ?? {}),
      s.enabled === false ? 0 : 1,
      next,
      existing.id,
    );
    return existing.id as string;
  }
  const id = newId('sch');
  insert('schedules', {
    id,
    workspace_id: s.workspaceId,
    kind: s.kind,
    target_id: s.targetId,
    cron: s.cron,
    timezone: s.timezone ?? 'UTC',
    payload: s.payload ?? {},
    enabled: s.enabled === false ? 0 : 1,
    next_run_at: next,
    created_by: s.userId ?? null,
    created_at: now(),
  });
  return id;
}

export function removeSchedule(workspaceId: string, kind: string, targetId: string) {
  run('DELETE FROM schedules WHERE workspace_id = ? AND kind = ? AND target_id = ?', workspaceId, kind, targetId);
}

export function getSchedule(workspaceId: string, kind: string, targetId: string) {
  return one<any>('SELECT * FROM schedules WHERE workspace_id = ? AND kind = ? AND target_id = ?', workspaceId, kind, targetId);
}

export function tick() {
  const due = all<any>('SELECT * FROM schedules WHERE enabled = 1 AND next_run_at <= ?', now());
  for (const s of due) {
    const jobType = KIND_TO_JOB[s.kind];
    let next: string | null = null;
    try {
      next = nextRun(s.cron, s.timezone);
    } catch {
      next = null;
    }
    run('UPDATE schedules SET last_run_at = ?, next_run_at = ?, enabled = ? WHERE id = ?', now(), next, next ? 1 : 0, s.id);
    if (jobType) {
      enqueue(jobType, { scheduleId: s.id, targetId: s.target_id, ...JSON.parse(s.payload) }, { workspaceId: s.workspace_id, dedupeKey: `schedule:${s.id}` });
    }
  }
  return due.length;
}

// Built-in recurring maintenance work (signal monitors, sequencer sending, sync retries, retention).
const systemTicks: { every: number; last: number; fn: () => void }[] = [];
export function every(ms: number, fn: () => void) {
  systemTicks.push({ every: ms, last: 0, fn });
}

let timer: NodeJS.Timeout | null = null;
export function startScheduler(intervalMs = 5000) {
  const loop = () => {
    try {
      tick();
      const t = Date.now();
      for (const s of systemTicks) {
        if (t - s.last >= s.every) {
          s.last = t;
          try {
            s.fn();
          } catch (e) {
            console.error('[scheduler] system tick failed', e);
          }
        }
      }
    } catch (e) {
      console.error('[scheduler] tick failed', e);
    }
  };
  timer = setInterval(loop, intervalMs);
  timer.unref();
  loop();
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
}
