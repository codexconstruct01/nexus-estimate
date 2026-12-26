// Subscriptions, plan changes, top-ups, invoices and Stripe. Without STRIPE_SECRET_KEY the platform runs in manual
// billing mode: plan changes and top-ups are applied by workspace owners (and platform admins) and recorded as
// manual invoices; with Stripe configured, checkout and webhooks drive the same records.
import crypto from 'node:crypto';
import { one, all, run, insert, update, newId, now, tx, parseJson } from '../db/index.ts';
import { badRequest, notFound, HttpError } from '../lib/http.ts';
import { config } from '../config.ts';
import { PLANS, TOPUPS, getPlan, ledger, balances, grantPlanCredits, usageSummary, spentThisPeriod } from '../lib/credits.ts';
import { audit, notify } from '../lib/audit.ts';

export const stripeEnabled = () => !!config.stripe.secretKey;

async function stripe(path: string, form: Record<string, string> | null) {
  // Contract tests point this at a local double; production always talks to api.stripe.com.
  const base = process.env.LOAM_TEST_PROVIDER_OVERRIDES === '1' && process.env.LOAM_STRIPE_BASE_URL ? process.env.LOAM_STRIPE_BASE_URL : 'https://api.stripe.com';
  const res = await fetch(`${base}/v1/${path}`, {
    method: form ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${config.stripe.secretKey}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const j: any = await res.json();
  if (!res.ok) throw new HttpError(502, 'stripe_error', j?.error?.message ?? `Stripe returned ${res.status}`);
  return j;
}

export function billingOverview(workspaceId: string) {
  const sub = one<any>('SELECT * FROM subscriptions WHERE workspace_id = ?', workspaceId);
  const plan = getPlan(sub?.plan_id ?? 'free');
  const seats = one<any>('SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ?', workspaceId)!.n;
  const tables = one<any>('SELECT COUNT(*) AS n FROM tables WHERE workspace_id = ?', workspaceId)!.n;
  return {
    mode: stripeEnabled() ? 'stripe' : 'manual',
    plan,
    subscription: sub,
    pending_plan: sub?.pending_plan_id ? getPlan(sub.pending_plan_id) : null,
    balances: balances(workspaceId),
    usage: { seats, tables, data_spent_period: spentThisPeriod(workspaceId, 'data'), actions_spent_period: spentThisPeriod(workspaceId, 'actions') },
    plans: PLANS,
    topups: TOPUPS,
    invoices: all<any>('SELECT * FROM invoices WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50', workspaceId).map((i) => ({ ...i, lines: parseJson(i.lines, []) })),
  };
}

function nextInvoiceNumber() {
  const n = one<any>('SELECT COUNT(*) AS n FROM invoices')!.n + 1;
  return `LOAM-${new Date().getUTCFullYear()}-${String(n).padStart(5, '0')}`;
}

export function createInvoice(workspaceId: string, lines: { description: string; amount_cents: number; quantity?: number }[], opts: { status?: 'open' | 'paid'; provider?: string; providerRef?: string | null; hostedUrl?: string | null; periodStart?: string; periodEnd?: string } = {}) {
  const amount = lines.reduce((t, l) => t + l.amount_cents * (l.quantity ?? 1), 0);
  return insert('invoices', {
    id: newId('inv'),
    workspace_id: workspaceId,
    number: nextInvoiceNumber(),
    status: opts.status ?? 'paid',
    currency: 'usd',
    amount_cents: amount,
    lines,
    period_start: opts.periodStart ?? null,
    period_end: opts.periodEnd ?? null,
    provider: opts.provider ?? 'manual',
    provider_ref: opts.providerRef ?? null,
    hosted_url: opts.hostedUrl ?? null,
    created_at: now(),
    paid_at: opts.status === 'open' ? null : now(),
  });
}

// Upgrades apply immediately (with the new plan's credits); downgrades take effect at the end of the period.
export function applyPlanChange(workspaceId: string, planId: string, actorId: string | null, opts: { immediate?: boolean; providerRef?: string } = {}) {
  const plan = PLANS.find((p) => p.id === planId);
  if (!plan) throw badRequest('Unknown plan');
  const sub = one<any>('SELECT * FROM subscriptions WHERE workspace_id = ?', workspaceId)!;
  const current = getPlan(sub.plan_id);
  if (plan.id === current.id) {
    run('UPDATE subscriptions SET pending_plan_id = NULL, cancel_at_period_end = 0 WHERE id = ?', sub.id);
    return billingOverview(workspaceId);
  }
  const upgrade = plan.priceMonthlyCents > current.priceMonthlyCents || plan.id === 'enterprise';
  if (upgrade || opts.immediate) {
    tx(() => {
      const start = new Date();
      const end = new Date(start);
      end.setUTCMonth(end.getUTCMonth() + 1);
      run('UPDATE subscriptions SET plan_id = ?, pending_plan_id = NULL, cancel_at_period_end = 0, status = ?, period_start = ?, period_end = ?, updated_at = ? WHERE id = ?', plan.id, 'active', start.toISOString(), end.toISOString(), now(), sub.id);
      run('UPDATE workspaces SET plan_id = ? WHERE id = ?', plan.id, workspaceId);
      grantPlanCredits(workspaceId, plan.id, actorId);
      if (plan.priceMonthlyCents > 0 && !opts.providerRef) createInvoice(workspaceId, [{ description: `${plan.name} plan (monthly)`, amount_cents: plan.priceMonthlyCents }], { periodStart: start.toISOString(), periodEnd: end.toISOString() });
    });
    audit(workspaceId, { type: actorId ? 'user' : 'system', id: actorId }, 'billing.plan_changed', { type: 'workspace', id: workspaceId }, { from: current.id, to: plan.id });
  } else {
    run('UPDATE subscriptions SET pending_plan_id = ?, updated_at = ? WHERE id = ?', plan.id, now(), sub.id);
    audit(workspaceId, { type: actorId ? 'user' : 'system', id: actorId }, 'billing.downgrade_scheduled', { type: 'workspace', id: workspaceId }, { from: current.id, to: plan.id, effective: sub.period_end });
  }
  return billingOverview(workspaceId);
}

export async function cancelSubscription(workspaceId: string, actorId: string) {
  const sub = one<any>('SELECT * FROM subscriptions WHERE workspace_id = ?', workspaceId)!;
  // Stripe stops billing at period end and sends customer.subscription.deleted, which moves the workspace to Free.
  if (sub.stripe_subscription_id && stripeEnabled()) await stripe(`subscriptions/${sub.stripe_subscription_id}`, { cancel_at_period_end: 'true' });
  run('UPDATE subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE workspace_id = ?', now(), workspaceId);
  audit(workspaceId, { type: 'user', id: actorId }, 'billing.cancel_scheduled', { type: 'workspace', id: workspaceId });
  return billingOverview(workspaceId);
}

function stripePrice(planId: string) {
  const plan = getPlan(planId);
  const price = plan.stripePriceEnv ? (config.stripe.prices as any)[plan.stripePriceEnv] : null;
  if (!price) throw badRequest(`No Stripe price configured for the ${plan.name} plan`);
  return price as string;
}

// Plan changes in Stripe mode. Without a Stripe subscription a paid plan goes through Checkout. With one, the
// existing subscription is updated (never a second checkout): upgrades switch price now with a prorated invoice,
// downgrades switch price without proration (the next invoice is at the new price) and apply locally at renewal,
// Free cancels at period end, and choosing the current plan undoes a scheduled downgrade or cancellation.
export async function changePlanStripe(workspaceId: string, planId: string, actorId: string, email: string) {
  const sub = one<any>('SELECT * FROM subscriptions WHERE workspace_id = ?', workspaceId)!;
  const current = getPlan(sub.plan_id);
  const plan = getPlan(planId);
  if (!sub.stripe_subscription_id) {
    if (plan.id === 'free' || plan.id === current.id) return applyPlanChange(workspaceId, plan.id, actorId);
    return { checkout: await checkout(workspaceId, { plan_id: plan.id }, email) };
  }
  const path = `subscriptions/${sub.stripe_subscription_id}`;
  if (plan.id === 'free') return cancelSubscription(workspaceId, actorId);
  const s = await stripe(path, null);
  const itemId = s?.items?.data?.[0]?.id;
  if (!itemId) throw new HttpError(502, 'stripe_error', 'Stripe subscription has no items');
  if (plan.id === current.id) {
    await stripe(path, { cancel_at_period_end: 'false', ...(sub.pending_plan_id ? { 'items[0][id]': itemId, 'items[0][price]': stripePrice(current.id), proration_behavior: 'none' } : {}) });
    return applyPlanChange(workspaceId, plan.id, actorId);
  }
  const upgrade = plan.priceMonthlyCents > current.priceMonthlyCents;
  await stripe(path, { 'items[0][id]': itemId, 'items[0][price]': stripePrice(plan.id), proration_behavior: upgrade ? 'always_invoice' : 'none', cancel_at_period_end: 'false', 'metadata[plan_id]': plan.id });
  return applyPlanChange(workspaceId, plan.id, actorId, { providerRef: sub.stripe_subscription_id });
}

export function applyTopup(workspaceId: string, topupId: string, actorId: string | null, providerRef?: string) {
  const t = TOPUPS.find((x) => x.id === topupId);
  if (!t) throw badRequest('Unknown top-up');
  tx(() => {
    ledger(workspaceId, 'data', t.credits, 'topup', { description: `Top-up: ${t.credits} data credits`, userId: actorId, refType: providerRef ? 'stripe' : 'manual', refId: providerRef });
    createInvoice(workspaceId, [{ description: `${t.credits} data credits top-up`, amount_cents: t.priceCents }], { provider: providerRef ? 'stripe' : 'manual', providerRef: providerRef ?? null });
  });
  notify(workspaceId, { kind: 'billing', title: `${t.credits} data credits added`, link: '/billing' });
  return billingOverview(workspaceId);
}

export async function checkout(workspaceId: string, item: { plan_id?: string; topup_id?: string }, email: string) {
  if (!stripeEnabled()) throw badRequest('Stripe is not configured; billing is in manual mode');
  const sub = one<any>('SELECT * FROM subscriptions WHERE workspace_id = ?', workspaceId)!;
  const form: Record<string, string> = {
    success_url: `${config.publicUrl}/billing?checkout=success`,
    cancel_url: `${config.publicUrl}/billing?checkout=cancelled`,
    client_reference_id: workspaceId,
    'metadata[workspace_id]': workspaceId,
  };
  if (sub.stripe_customer_id) form.customer = sub.stripe_customer_id;
  else form.customer_email = email;
  if (item.plan_id) {
    const plan = getPlan(item.plan_id);
    const price = plan.stripePriceEnv ? (config.stripe.prices as any)[plan.stripePriceEnv] : null;
    if (!price) throw badRequest(`No Stripe price configured for the ${plan.name} plan`);
    Object.assign(form, { mode: 'subscription', 'line_items[0][price]': price, 'line_items[0][quantity]': '1', 'metadata[plan_id]': plan.id, 'subscription_data[metadata][workspace_id]': workspaceId, 'subscription_data[metadata][plan_id]': plan.id });
  } else if (item.topup_id) {
    const t = TOPUPS.find((x) => x.id === item.topup_id);
    if (!t) throw badRequest('Unknown top-up');
    const price = t.stripePriceEnv ? (config.stripe.prices as any)[t.stripePriceEnv] : null;
    Object.assign(form, { mode: 'payment', 'metadata[topup_id]': t.id, ...(price ? { 'line_items[0][price]': price } : { 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(t.priceCents), 'line_items[0][price_data][product_data][name]': `${t.credits} data credits` }), 'line_items[0][quantity]': '1' });
  } else throw badRequest('Choose a plan or top-up');
  const s = await stripe('checkout/sessions', form);
  return { url: s.url, id: s.id };
}

export function verifyStripeSignature(rawBody: Buffer, header: string | undefined) {
  if (!config.stripe.webhookSecret) throw badRequest('STRIPE_WEBHOOK_SECRET is not configured');
  const parts = Object.fromEntries(String(header ?? '').split(',').map((p) => p.split('=') as [string, string]));
  const ts = Number(parts.t);
  if (!ts || Math.abs(Date.now() / 1000 - ts) > 300) throw badRequest('Stale or missing Stripe signature timestamp');
  const expected = crypto.createHmac('sha256', config.stripe.webhookSecret).update(`${ts}.${rawBody.toString('utf8')}`).digest('hex');
  const sigs = String(header).split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)))) throw badRequest('Invalid Stripe signature');
}

export function handleStripeEvent(ev: any) {
  if (one('SELECT 1 FROM billing_events WHERE id = ?', ev.id)) return { duplicate: true };
  insert('billing_events', { id: ev.id, provider: 'stripe', type: ev.type, payload: ev, processed_at: now() });
  const o = ev.data?.object ?? {};
  const ws = o.metadata?.workspace_id ?? o.client_reference_id ?? null;
  switch (ev.type) {
    case 'checkout.session.completed': {
      if (!ws || !one('SELECT 1 FROM workspaces WHERE id = ?', ws)) return { ignored: 'unknown workspace' };
      run('UPDATE subscriptions SET stripe_customer_id = COALESCE(?, stripe_customer_id) WHERE workspace_id = ?', o.customer ?? null, ws);
      if (o.mode === 'payment' && o.metadata?.topup_id) applyTopup(ws, o.metadata.topup_id, null, o.payment_intent ?? o.id);
      if (o.mode === 'subscription' && o.metadata?.plan_id) {
        run('UPDATE subscriptions SET stripe_subscription_id = ? WHERE workspace_id = ?', o.subscription ?? null, ws);
        applyPlanChange(ws, o.metadata.plan_id, null, { immediate: true, providerRef: o.subscription });
      }
      return { ok: true };
    }
    case 'invoice.paid': {
      const sub = one<any>('SELECT * FROM subscriptions WHERE stripe_subscription_id = ? OR stripe_customer_id = ?', o.subscription ?? '-', o.customer ?? '-');
      if (!sub) return { ignored: 'unknown subscription' };
      createInvoice(sub.workspace_id, (o.lines?.data ?? []).map((l: any) => ({ description: l.description ?? 'Subscription', amount_cents: l.amount ?? 0 })), { provider: 'stripe', providerRef: o.id, hostedUrl: o.hosted_invoice_url ?? null, periodStart: o.period_start ? new Date(o.period_start * 1000).toISOString() : undefined, periodEnd: o.period_end ? new Date(o.period_end * 1000).toISOString() : undefined });
      if (o.billing_reason === 'subscription_cycle') {
        const start = new Date((o.lines?.data?.[0]?.period?.start ?? Date.now() / 1000) * 1000);
        const end = new Date((o.lines?.data?.[0]?.period?.end ?? Date.now() / 1000 + 2592000) * 1000);
        // A downgrade scheduled for period end takes effect with the first invoice at the new price.
        const planId = sub.pending_plan_id ?? sub.plan_id;
        run('UPDATE subscriptions SET plan_id = ?, pending_plan_id = NULL, period_start = ?, period_end = ?, status = ? WHERE id = ?', planId, start.toISOString(), end.toISOString(), 'active', sub.id);
        run('UPDATE workspaces SET plan_id = ? WHERE id = ?', planId, sub.workspace_id);
        grantPlanCredits(sub.workspace_id, planId);
      }
      return { ok: true };
    }
    case 'invoice.payment_failed': {
      const sub = one<any>('SELECT * FROM subscriptions WHERE stripe_customer_id = ?', o.customer ?? '-');
      if (sub) {
        run("UPDATE subscriptions SET status = 'past_due' WHERE id = ?", sub.id);
        notify(sub.workspace_id, { kind: 'billing', title: 'Payment failed', body: 'Update your payment method to keep your plan.', link: '/billing' });
      }
      return { ok: true };
    }
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const sub = one<any>('SELECT * FROM subscriptions WHERE stripe_subscription_id = ?', o.id ?? '-');
      if (!sub) return { ignored: 'unknown subscription' };
      if (ev.type === 'customer.subscription.deleted' || o.status === 'canceled') applyPlanChange(sub.workspace_id, 'free', null, { immediate: true });
      else run('UPDATE subscriptions SET cancel_at_period_end = ?, status = ? WHERE id = ?', o.cancel_at_period_end ? 1 : 0, o.status === 'past_due' ? 'past_due' : 'active', sub.id);
      return { ok: true };
    }
  }
  return { ignored: ev.type };
}

export function usage(workspaceId: string, sinceIso: string) {
  return {
    ...usageSummary(workspaceId, sinceIso),
    ledger: all<any>('SELECT * FROM credit_ledger WHERE workspace_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 500', workspaceId, sinceIso),
  };
}

// Platform operator view across workspaces.
export function adminBillingDashboard() {
  return {
    workspaces: all<any>(
      `SELECT w.id, w.name, w.plan_id, w.data_credits, w.action_credits, w.created_at, s.status, s.period_end, s.cancel_at_period_end,
        (SELECT COUNT(*) FROM memberships m WHERE m.workspace_id = w.id) AS seats,
        (SELECT -COALESCE(SUM(delta),0) FROM credit_ledger l WHERE l.workspace_id = w.id AND l.reason = 'spend' AND l.bucket = 'data' AND l.created_at >= ?) AS data_spent_30d
       FROM workspaces w LEFT JOIN subscriptions s ON s.workspace_id = w.id WHERE w.deleted_at IS NULL ORDER BY w.created_at DESC`,
      new Date(Date.now() - 30 * 86400_000).toISOString(),
    ),
    revenue_30d_cents: one<any>("SELECT COALESCE(SUM(amount_cents),0) AS c FROM invoices WHERE status = 'paid' AND created_at >= ?", new Date(Date.now() - 30 * 86400_000).toISOString())!.c,
    by_plan: all<any>('SELECT plan_id, COUNT(*) AS n FROM workspaces WHERE deleted_at IS NULL GROUP BY plan_id'),
  };
}

export function adminAdjustCredits(workspaceId: string, bucket: 'data' | 'actions', delta: number, reason: string, adminId: string) {
  if (!one('SELECT 1 FROM workspaces WHERE id = ?', workspaceId)) throw notFound('Workspace');
  ledger(workspaceId, bucket, delta, 'adjustment', { description: reason, userId: adminId });
  audit(workspaceId, { type: 'user', id: adminId }, 'billing.credits_adjusted', { type: 'workspace', id: workspaceId }, { bucket, delta, reason });
  return balances(workspaceId);
}
