// Recurring platform maintenance: subscription renewals and credit grants, data retention, job cleanup,
// outbound webhook retries, and the ticks that drive signals, the sequencer and integration syncs.
import fs from 'node:fs';
import path from 'node:path';
import { all, run, now, getDb } from '../db/index.ts';
import { config } from '../config.ts';
import { every } from '../lib/scheduler.ts';
import { grantPlanCredits } from '../lib/credits.ts';
import { notify } from '../lib/audit.ts';

type Tick = { name: string; ms: number; fn: () => void };
const extra: Tick[] = [];
// Modules (signals, sequencer, integrations) add their recurring work here at import time.
export function addSystemTick(name: string, ms: number, fn: () => void) {
  extra.push({ name, ms, fn });
}

export function renewSubscriptions() {
  for (const s of all<any>("SELECT * FROM subscriptions WHERE status IN ('active','trialing','past_due') AND period_end <= ?", now())) {
    // Stripe-managed subscriptions renew through webhooks; manual ones renew here.
    if (s.stripe_subscription_id) continue;
    const start = new Date(s.period_end);
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 1);
    const plan = s.cancel_at_period_end ? 'free' : s.pending_plan_id ?? s.plan_id;
    run('UPDATE subscriptions SET plan_id = ?, pending_plan_id = NULL, cancel_at_period_end = 0, period_start = ?, period_end = ?, updated_at = ? WHERE id = ?', plan, start.toISOString(), end.toISOString(), now(), s.id);
    run('UPDATE workspaces SET plan_id = ? WHERE id = ?', plan, s.workspace_id);
    grantPlanCredits(s.workspace_id, plan);
    notify(s.workspace_id, { kind: 'billing', title: 'Credits renewed', body: `Your ${plan} plan credits for the new period have been added.`, link: '/billing' });
  }
}

// Rows older than the workspace retention window are deleted (tables, messages, signal events, runs).
export function applyRetention() {
  for (const w of all<any>("SELECT id, settings FROM workspaces WHERE deleted_at IS NULL AND json_extract(settings, '$.data_retention_days') IS NOT NULL")) {
    const days = Number(JSON.parse(w.settings).data_retention_days);
    if (!days) continue;
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    run('DELETE FROM rows WHERE created_at < ? AND table_id IN (SELECT id FROM tables WHERE workspace_id = ?)', cutoff, w.id);
    run('UPDATE tables SET row_count = (SELECT COUNT(*) FROM rows WHERE rows.table_id = tables.id) WHERE workspace_id = ?', w.id);
    run('DELETE FROM cell_runs WHERE workspace_id = ? AND created_at < ?', w.id, cutoff);
    run('DELETE FROM email_messages WHERE workspace_id = ? AND created_at < ?', w.id, cutoff);
    run('DELETE FROM signal_events WHERE workspace_id = ? AND detected_at < ?', w.id, cutoff);
    run('DELETE FROM agent_runs WHERE workspace_id = ? AND started_at < ?', w.id, cutoff);
    run('DELETE FROM workflow_runs WHERE workspace_id = ? AND started_at < ?', w.id, cutoff);
    run('DELETE FROM web_visits WHERE workspace_id = ? AND created_at < ?', w.id, cutoff);
  }
  // Purge soft-deleted workspaces after 30 days.
  run('DELETE FROM workspaces WHERE deleted_at IS NOT NULL AND deleted_at < ?', new Date(Date.now() - 30 * 86400_000).toISOString());
}

export function cleanupJobs() {
  run("DELETE FROM jobs WHERE status IN ('succeeded','cancelled') AND finished_at < ?", new Date(Date.now() - 3 * 86400_000).toISOString());
  run("DELETE FROM jobs WHERE status = 'dead' AND finished_at < ?", new Date(Date.now() - 30 * 86400_000).toISOString());
  run('DELETE FROM request_metrics WHERE bucket < ?', new Date(Date.now() - 14 * 86400_000).toISOString());
  run('DELETE FROM sessions WHERE expires_at < ?', now());
  run('DELETE FROM auth_tokens WHERE expires_at < ?', new Date(Date.now() - 86400_000).toISOString());
}

// Consistent online backup of the database file; the newest 14 are kept.
export function createBackup() {
  const file = path.join(config.backupsDir, `loam-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  getDb().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const keep = fs.readdirSync(config.backupsDir).filter((f) => f.endsWith('.db')).sort().reverse();
  for (const old of keep.slice(14)) fs.rmSync(path.join(config.backupsDir, old));
  return { file: path.basename(file), bytes: fs.statSync(file).size };
}

let lastBackupDay = '';
function dailyBackup() {
  const day = new Date().toISOString().slice(0, 10);
  if (day === lastBackupDay || process.env.LOAM_BACKUPS === 'off') return;
  lastBackupDay = day;
  try {
    createBackup();
  } catch (e) {
    console.error('[backup] failed', e);
  }
}

export function registerSystemTicks() {
  every(60_000, renewSubscriptions);
  every(3600_000, applyRetention);
  every(3600_000, cleanupJobs);
  every(3600_000, dailyBackup);
  for (const t of extra) every(t.ms, t.fn);
}
