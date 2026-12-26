// Plans, credit balances and the credit ledger. Two buckets: "data" credits pay for data returned by
// platform-keyed providers; "actions" meter every executed operation (enrichment, AI, HTTP, CRM write, email).
// Workspaces using their own provider keys (BYOK) spend actions but no data credits.
import { one, run, insert, newId, now, tx, all } from '../db/index.ts';
import { paymentRequired } from './http.ts';
import { publish } from './events.ts';

export interface Plan {
  id: string;
  name: string;
  priceMonthlyCents: number;
  dataCredits: number;
  actions: number;
  seats: number;
  tables: number;
  rowsPerTable: number;
  features: string[];
  stripePriceEnv?: string;
}

export const PLANS: Plan[] = [
  { id: 'free', name: 'Free', priceMonthlyCents: 0, dataCredits: 100, actions: 500, seats: 2, tables: 10, rowsPerTable: 1000, features: ['tables', 'formulas', 'public_sources', 'csv'] },
  { id: 'pro', name: 'Pro', priceMonthlyCents: 14900, dataCredits: 2500, actions: 15000, seats: 5, tables: 200, rowsPerTable: 25000, features: ['tables', 'formulas', 'public_sources', 'csv', 'byok', 'ai', 'waterfalls', 'workflows', 'signals', 'sequencer', 'crm', 'api'], stripePriceEnv: 'pro' },
  { id: 'team', name: 'Team', priceMonthlyCents: 49900, dataCredits: 12000, actions: 60000, seats: 25, tables: 2000, rowsPerTable: 100000, features: ['tables', 'formulas', 'public_sources', 'csv', 'byok', 'ai', 'waterfalls', 'workflows', 'signals', 'sequencer', 'crm', 'api', 'account_agents', 'warehouses', 'ads', 'audit_log', 'roles'], stripePriceEnv: 'team' },
  { id: 'enterprise', name: 'Enterprise', priceMonthlyCents: 0, dataCredits: 100000, actions: 500000, seats: 1000, tables: 100000, rowsPerTable: 1000000, features: ['*'] },
];

export const TOPUPS = [
  { id: 'topup_1000', credits: 1000, priceCents: 7900, stripePriceEnv: 'topup1000' },
  { id: 'topup_5000', credits: 5000, priceCents: 34900 },
];

export function getPlan(id: string): Plan {
  return PLANS.find((p) => p.id === id) ?? PLANS[0];
}

export function planAllows(planId: string, feature: string) {
  const p = getPlan(planId);
  return p.features.includes('*') || p.features.includes(feature);
}

export type Bucket = 'data' | 'actions';
const COL: Record<Bucket, string> = { data: 'data_credits', actions: 'action_credits' };

export function balances(workspaceId: string) {
  const w = one<any>('SELECT data_credits, action_credits, plan_id, settings FROM workspaces WHERE id = ?', workspaceId);
  return { data: w?.data_credits ?? 0, actions: w?.action_credits ?? 0, plan: w?.plan_id ?? 'free' };
}

export function ledger(
  workspaceId: string,
  bucket: Bucket,
  delta: number,
  reason: string,
  meta: { refType?: string; refId?: string; provider?: string; description?: string; userId?: string | null } = {},
) {
  return tx(() => {
    run(`UPDATE workspaces SET ${COL[bucket]} = ${COL[bucket]} + ? WHERE id = ?`, delta, workspaceId);
    const bal = one<any>(`SELECT ${COL[bucket]} AS b FROM workspaces WHERE id = ?`, workspaceId)?.b ?? 0;
    insert('credit_ledger', {
      id: newId('crd'),
      workspace_id: workspaceId,
      bucket,
      delta,
      balance_after: bal,
      reason,
      ref_type: meta.refType ?? null,
      ref_id: meta.refId ?? null,
      provider: meta.provider ?? null,
      description: meta.description ?? '',
      created_by: meta.userId ?? null,
      created_at: now(),
    });
    publish(workspaceId, { channel: 'credits', type: 'balance', data: balances(workspaceId) });
    return bal;
  });
}

// Monthly spend so far in a bucket (positive number).
export function spentThisPeriod(workspaceId: string, bucket: Bucket) {
  const sub = one<any>('SELECT period_start FROM subscriptions WHERE workspace_id = ?', workspaceId);
  const since = sub?.period_start ?? new Date(Date.now() - 30 * 86400_000).toISOString();
  return -(one<any>("SELECT COALESCE(SUM(delta),0) AS s FROM credit_ledger WHERE workspace_id = ? AND bucket = ? AND reason = 'spend' AND created_at >= ?", workspaceId, bucket, since)?.s ?? 0);
}

// Throws 402 if the workspace cannot afford `amount` (balance or budget cap).
export function assertCanSpend(workspaceId: string, bucket: Bucket, amount: number) {
  if (amount <= 0) return;
  const b = balances(workspaceId);
  const have = bucket === 'data' ? b.data : b.actions;
  if (have < amount) {
    throw paymentRequired(`Not enough ${bucket === 'data' ? 'data credits' : 'actions'}: need ${round(amount)}, have ${round(have)}`, { bucket, need: amount, have });
  }
  const settings = JSON.parse(one<any>('SELECT settings FROM workspaces WHERE id = ?', workspaceId)?.settings ?? '{}');
  const cap = bucket === 'data' ? settings.monthly_data_budget : settings.monthly_action_budget;
  if (cap && spentThisPeriod(workspaceId, bucket) + amount > cap) {
    throw paymentRequired(`Monthly ${bucket} budget of ${cap} would be exceeded`, { bucket, budget: cap });
  }
}

export function spend(workspaceId: string, bucket: Bucket, amount: number, meta: Parameters<typeof ledger>[4] = {}) {
  if (amount <= 0) return balances(workspaceId)[bucket];
  return ledger(workspaceId, bucket, -amount, 'spend', meta);
}

// Monthly grant. Unused data credits roll over up to 2x the plan allowance (top-ups are never clawed back, so a
// balance already above the cap receives no grant that period). Actions do not roll over: they reset.
export function grantPlanCredits(workspaceId: string, planId: string, userId?: string | null) {
  const p = getPlan(planId);
  const b = balances(workspaceId);
  const dataGrant = Math.max(0, Math.min(p.dataCredits, 2 * p.dataCredits - b.data));
  if (dataGrant) ledger(workspaceId, 'data', dataGrant, 'plan_grant', { description: `${p.name} plan monthly data credits`, userId });
  if (p.actions !== b.actions) ledger(workspaceId, 'actions', p.actions - b.actions, b.actions > 0 ? 'reset' : 'plan_grant', { description: `${p.name} plan monthly actions (actions reset each period)`, userId });
}

export function usageSummary(workspaceId: string, sinceIso: string) {
  return {
    byProvider: all<any>(
      `SELECT provider, bucket, -SUM(delta) AS spent, COUNT(*) AS n FROM credit_ledger WHERE workspace_id = ? AND reason = 'spend' AND created_at >= ? GROUP BY provider, bucket ORDER BY spent DESC`,
      workspaceId,
      sinceIso,
    ),
    byDay: all<any>(
      `SELECT substr(created_at, 1, 10) AS day, bucket, -SUM(delta) AS spent FROM credit_ledger WHERE workspace_id = ? AND reason = 'spend' AND created_at >= ? GROUP BY day, bucket ORDER BY day`,
      workspaceId,
      sinceIso,
    ),
  };
}

export function round(n: number) {
  return Math.round(n * 100) / 100;
}
