// Email sequencer: sender accounts, campaigns with multi-step A/B sequences, enrollment from audiences/tables,
// sending windows and limits, threading, unsubscribe (link + RFC 8058 one-click), suppression, bounce and reply
// detection (IMAP polling, inbound webhook, local dev mailbox), deliverability checks, safeguards and analytics.
import crypto from 'node:crypto';
import { campaignList, senderList, enroll, sendSingle } from '../nexus.js';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { one, all, run, insert, update, newId, now, parseJson, tx } from '../db/index.ts';
import { badRequest, notFound, conflict, HttpError } from '../lib/http.ts';
import { registerJob, enqueue, RetryLater } from '../lib/queue.ts';
import { renderTemplate, stringify } from '../lib/formula.ts';
import { signToken } from '../lib/crypto.ts';
import { notify, audit, recordEvent } from '../lib/audit.ts';
import { publish } from '../lib/events.ts';
import { config } from '../config.ts';
import { decryptJson, encryptJson } from '../lib/crypto.ts';
import { devSinkTransport, onDevMail } from '../lib/mailer.ts';
import { freshAccessToken } from '../providers/mailbox.ts';
import { assertCanSpend, spend } from '../lib/credits.ts';
import { domainRecords } from '../providers/public.ts';
import { addSystemTick } from './system.ts';
import { getAudience } from './audiences.ts';
import { getTable, listColumns, queryRows } from './tables.ts';
import { execAI } from './executors.ts';

export const LIMITS = { steps: 8, variants: 4, minDelayDays: 0, maxDelayDays: 30, bodyBytes: 32_000 };

// ------------------------------------------------------------------------------------------- senders

export function listSenders(workspaceId: string) {
  return senderList(workspaceId);
}

export function getSender(workspaceId: string, id: string) {
  const s = one<any>('SELECT * FROM sender_accounts WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!s) throw notFound('Sender');
  return { ...s, health: parseJson(s.health, {}) };
}

export function saveSender(workspaceId: string, data: any) {
  if (data.provider === 'dev_sink' && config.isProd) throw badRequest('The local test mailbox is only available in development');
  if (data.provider !== 'dev_sink') {
    const cred = one<any>('SELECT provider FROM credentials WHERE id = ? AND workspace_id = ?', data.credential_id, workspaceId);
    if (!cred) throw badRequest('Choose the mailbox connection (SMTP, Gmail or Microsoft)');
  }
  const fields = { email: String(data.email).trim().toLowerCase(), display_name: data.display_name ?? '', provider: data.provider, credential_id: data.credential_id ?? null, daily_limit: Math.min(Number(data.daily_limit ?? 50), 2000), min_interval_seconds: Math.max(Number(data.min_interval_seconds ?? 120), 1), signature: data.signature ?? '' };
  if (data.id) {
    getSender(workspaceId, data.id);
    update('sender_accounts', data.id, fields);
    return getSender(workspaceId, data.id);
  }
  if (one('SELECT 1 FROM sender_accounts WHERE workspace_id = ? AND email = ?', workspaceId, fields.email)) throw conflict('That sender already exists');
  const id = newId('snd');
  insert('sender_accounts', { id, workspace_id: workspaceId, ...fields, status: 'active', health: {}, created_at: now() });
  return getSender(workspaceId, id);
}

function mailboxSecret(credId: string) {
  const cred = one<any>('SELECT * FROM credentials WHERE id = ?', credId);
  if (!cred) return null;
  const secret = decryptJson<Record<string, string>>(cred.secret_enc);
  const save = (next: Record<string, string>) => run('UPDATE credentials SET secret_enc = ?, updated_at = ? WHERE id = ?', encryptJson(next), now(), cred.id);
  return { cred, secret, save };
}

async function transportFor(sender: any) {
  if (sender.provider === 'dev_sink') return devSinkTransport();
  const m = mailboxSecret(sender.credential_id);
  if (!m) throw new HttpError(424, 'sender_unavailable', `Mailbox connection for ${sender.email} was removed`);
  const s = m.secret;
  if (m.cred.provider === 'gmail' || m.cred.provider === 'microsoft365') {
    const accessToken = await freshAccessToken(m.cred.provider, s, m.save);
    return m.cred.provider === 'gmail'
      ? nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { type: 'OAuth2', user: sender.email, accessToken } as any })
      : nodemailer.createTransport({ host: 'smtp.office365.com', port: 587, secure: false, auth: { type: 'OAuth2', user: sender.email, accessToken } as any });
  }
  return nodemailer.createTransport({ host: s.smtp_host, port: Number(s.smtp_port ?? 587), secure: String(s.smtp_secure ?? '') === 'true' || Number(s.smtp_port) === 465, auth: { user: s.username ?? sender.email, pass: s.password } });
}

export async function verifySender(workspaceId: string, id: string) {
  const s = getSender(workspaceId, id);
  const checks: Record<string, any> = {};
  try {
    await (await transportFor(s)).verify();
    checks.smtp = { ok: true };
  } catch (e: any) {
    checks.smtp = { ok: false, error: e.message };
  }
  if (s.provider !== 'dev_sink') {
    const domain = s.email.split('@')[1];
    try {
      const r = await domainRecords(domain);
      checks.dns = { mx: r.has_mx, spf: r.has_spf, dmarc: r.has_dmarc, dmarc_policy: r.dmarc_policy, mail_provider: r.mail_provider };
    } catch (e: any) {
      checks.dns = { error: e.message };
    }
  } else checks.dns = { note: 'Local test mailbox: no DNS checks' };
  const health = { ...s.health, checks, verified_at: now() };
  update('sender_accounts', id, { health: JSON.stringify(health), status: checks.smtp.ok ? 'active' : 'error', last_error: checks.smtp.ok ? null : checks.smtp.error });
  return getSender(workspaceId, id);
}

// ------------------------------------------------------------------------------------------- campaigns

function hydrateCampaign(c: any) {
  return c && { ...c, settings: parseJson(c.settings, {}), sender_ids: parseJson(c.sender_ids, []), launch_confirmation: parseJson(c.launch_confirmation, null) };
}

export function listCampaigns(workspaceId: string) {
  return campaignList(workspaceId);
}

export function getCampaign(workspaceId: string, id: string) {
  const c = one<any>('SELECT * FROM campaigns WHERE id = ? AND workspace_id = ?', id, workspaceId);
  if (!c) throw notFound('Campaign');
  return { ...hydrateCampaign(c), steps: all<any>('SELECT * FROM campaign_steps WHERE campaign_id = ? ORDER BY position', id).map((s) => ({ ...s, variants: parseJson(s.variants, []) })) };
}

const DEFAULT_SETTINGS = { timezone: 'UTC', days: [1, 2, 3, 4, 5], start_hour: 9, end_hour: 17, daily_limit: 200, stop_on_reply: true, stop_on_company_reply: false, track_opens: false, track_clicks: false, ai_snippets: [] as { key: string; prompt: string }[] };

export function saveCampaign(workspaceId: string, data: any, userId: string | null) {
  const settings = { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) };
  if (!settings.days.length) throw badRequest('Choose at least one sending day');
  if (settings.start_hour >= settings.end_hour) throw badRequest('The sending window must end after it starts');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: settings.timezone });
  } catch {
    throw badRequest(`Unknown timezone ${settings.timezone}`);
  }
  for (const sid of data.sender_ids ?? []) getSender(workspaceId, sid);
  let id = data.id;
  if (id) {
    const c = getCampaign(workspaceId, id);
    if (c.status === 'active') throw conflict('Pause the campaign before editing it');
    update('campaigns', id, { name: data.name, settings: JSON.stringify(settings), sender_ids: JSON.stringify(data.sender_ids ?? c.sender_ids), source_type: data.source_type ?? c.source_type, source_id: data.source_id ?? c.source_id, updated_at: now() });
  } else {
    id = newId('cmp');
    insert('campaigns', { id, workspace_id: workspaceId, name: data.name, status: 'draft', source_type: data.source_type ?? 'manual', source_id: data.source_id ?? null, settings, sender_ids: data.sender_ids ?? [], created_by: userId, created_at: now(), updated_at: now() });
  }
  if (data.steps) setSteps(workspaceId, id, data.steps);
  return getCampaign(workspaceId, id);
}

export function setSteps(workspaceId: string, campaignId: string, steps: any[]) {
  const c = getCampaign(workspaceId, campaignId);
  const launched = !!c.launched_at;
  if (steps.length > LIMITS.steps) throw badRequest(`Sequences are limited to ${LIMITS.steps} steps`);
  if (launched && steps.length !== c.steps.length) throw conflict('Step count and order are locked after launch; edit content only');
  for (const [i, s] of steps.entries()) {
    if (!s.variants?.length) throw badRequest(`Step ${i + 1} needs at least one variant`);
    if (s.variants.length > LIMITS.variants) throw badRequest(`Up to ${LIMITS.variants} variants per step`);
    if (Number(s.delay_days ?? 0) < 0 || Number(s.delay_days ?? 0) > LIMITS.maxDelayDays) throw badRequest(`Delays must be 0–${LIMITS.maxDelayDays} days`);
    for (const v of s.variants) {
      if (!v.body?.trim()) throw badRequest(`Step ${i + 1}: every variant needs a body`);
      if (i === 0 && !v.subject?.trim()) throw badRequest('The first email needs a subject');
      if (Buffer.byteLength(v.body) > LIMITS.bodyBytes) throw badRequest(`Step ${i + 1}: body exceeds ${LIMITS.bodyBytes} bytes`);
    }
  }
  tx(() => {
    if (launched) {
      // Content edits after launch apply to emails not yet sent.
      steps.forEach((s, i) => run('UPDATE campaign_steps SET variants = ?, delay_days = ?, same_thread = ? WHERE id = ?', JSON.stringify(s.variants.map((v: any, j: number) => ({ id: v.id ?? `v${j + 1}`, subject: v.subject ?? '', body: v.body, weight: Number(v.weight ?? 1) }))), Number(s.delay_days ?? 0), s.same_thread === false ? 0 : 1, c.steps[i].id));
    } else {
      run('DELETE FROM campaign_steps WHERE campaign_id = ?', campaignId);
      steps.forEach((s, i) =>
        insert('campaign_steps', { id: newId('stp'), campaign_id: campaignId, position: i, delay_days: Number(s.delay_days ?? (i === 0 ? 0 : 3)), variants: s.variants.map((v: any, j: number) => ({ id: v.id ?? `v${j + 1}`, subject: v.subject ?? '', body: v.body, weight: Number(v.weight ?? 1) })), same_thread: s.same_thread === false ? 0 : 1, created_at: now() }),
      );
    }
    run('UPDATE campaigns SET updated_at = ? WHERE id = ?', now(), campaignId);
  });
  return getCampaign(workspaceId, campaignId).steps;
}

export function isSuppressed(workspaceId: string, email: string) {
  const e = email.toLowerCase();
  return one<any>('SELECT reason FROM suppressions WHERE workspace_id = ? AND (value = ? OR value = ?)', workspaceId, e, '@' + e.split('@')[1])?.reason ?? null;
}

// Adds contacts; merge data (including AI snippets) is frozen at enrollment.
export function enrollContacts(workspaceId: string, campaignId: string, contacts: { email: string; person_id?: string | null; merge?: Record<string, any> }[]) {
  if (/^ul_/.test(campaignId)) return enroll(workspaceId, campaignId, contacts);
  const c = getCampaign(workspaceId, campaignId);
  if (['archived', 'completed'].includes(c.status)) throw conflict('Campaign is closed');
  let enrolled = 0;
  let skipped = 0;
  const reasons: Record<string, number> = {};
  const skip = (r: string) => {
    skipped++;
    reasons[r] = (reasons[r] ?? 0) + 1;
  };
  const ids: string[] = [];
  tx(() => {
    for (const ct of contacts) {
      const email = String(ct.email ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        skip('invalid_email');
        continue;
      }
      if (isSuppressed(workspaceId, email)) {
        skip('suppressed');
        continue;
      }
      if (one('SELECT 1 FROM campaign_enrollments WHERE campaign_id = ? AND email = ?', campaignId, email)) {
        skip('already_enrolled');
        continue;
      }
      const person = ct.person_id ? one<any>('SELECT * FROM people WHERE id = ? AND workspace_id = ?', ct.person_id, workspaceId) : one<any>('SELECT * FROM people WHERE workspace_id = ? AND email = ?', workspaceId, email);
      const company = person?.company_id ? one<any>('SELECT * FROM companies WHERE id = ?', person.company_id) : null;
      const merge = {
        email,
        first_name: person?.first_name ?? null,
        last_name: person?.last_name ?? null,
        full_name: person?.full_name ?? null,
        title: person?.title ?? null,
        company_name: company?.name ?? null,
        company_domain: company?.domain ?? email.split('@')[1],
        ...parseJson(person?.data, {}),
        ...(ct.merge ?? {}),
      };
      const id = newId('enr');
      insert('campaign_enrollments', { id, campaign_id: campaignId, workspace_id: workspaceId, person_id: person?.id ?? null, email, merge, status: c.settings.ai_snippets?.length ? 'pending_ai' : 'active', step_index: 0, next_send_at: null, enrolled_at: now() });
      ids.push(id);
      enrolled++;
    }
  });
  if (c.settings.ai_snippets?.length) for (const id of ids) enqueue('sequencer.ai_snippets', { workspaceId, enrollmentId: id }, { workspaceId, groupKey: 'provider:ai', maxAttempts: 3 });
  if (c.status === 'active') scheduleFirstSends(workspaceId, campaignId);
  return { enrolled, skipped, reasons };
}

registerJob('sequencer.ai_snippets', async (p: { workspaceId: string; enrollmentId: string }) => {
  const e = one<any>('SELECT * FROM campaign_enrollments WHERE id = ?', p.enrollmentId);
  if (!e || e.status !== 'pending_ai') return;
  const c = getCampaign(p.workspaceId, e.campaign_id);
  const merge = parseJson<any>(e.merge, {});
  try {
    for (const s of c.settings.ai_snippets ?? []) {
      const r = await execAI(p.workspaceId, { prompt: s.prompt, effort: 'low', max_tokens: 1000, system: 'Write a short, specific, factual line for a cold email. Use only the provided data. No greetings, no sign-off, no placeholders.' }, (k) => merge[k] ?? null, `enr:${e.id}`);
      merge[s.key] = r.value ?? '';
    }
    run("UPDATE campaign_enrollments SET merge = ?, status = 'active' WHERE id = ?", JSON.stringify(merge), e.id);
    if (c.status === 'active') scheduleFirstSends(p.workspaceId, c.id);
  } catch (err: any) {
    run("UPDATE campaign_enrollments SET status = 'failed', last_error = ? WHERE id = ?", `AI personalization failed: ${err.message}`, e.id);
  }
});

export function enrollFromSource(workspaceId: string, campaignId: string, source: { type: 'audience' | 'table'; id: string; email_column?: string }) {
  if (source.type === 'audience') {
    const a = getAudience(workspaceId, source.id);
    if (a.entity !== 'people') throw badRequest('Choose a people audience');
    const people = all<any>("SELECT p.id, p.email FROM people p JOIN audience_members m ON m.entity_id = p.id WHERE m.audience_id = ? AND p.email IS NOT NULL", a.id);
    run('UPDATE campaigns SET source_type = ?, source_id = ? WHERE id = ?', 'audience', a.id, campaignId);
    return enrollContacts(workspaceId, campaignId, people.map((p) => ({ email: p.email, person_id: p.id })));
  }
  const t = getTable(workspaceId, source.id);
  const cols = listColumns(t.id);
  const emailCol = cols.find((c) => c.id === source.email_column || c.name === source.email_column) ?? cols.find((c) => c.data_type === 'email') ?? cols.find((c) => /email/i.test(c.name));
  if (!emailCol) throw badRequest('Pick the column that holds email addresses');
  const rows = queryRows(t.id, { limit: 5000 }).rows;
  const keyOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  run('UPDATE campaigns SET source_type = ?, source_id = ? WHERE id = ?', 'table', t.id, campaignId);
  return enrollContacts(
    workspaceId,
    campaignId,
    rows.map((r) => {
      const raw = r.data[emailCol.id];
      const email = typeof raw === 'object' && raw ? raw.value ?? raw.email ?? '' : raw;
      return { email: String(email ?? ''), merge: Object.fromEntries(cols.map((c) => [keyOf(c.name), r.data[c.id] !== null && typeof r.data[c.id] === 'object' ? stringify(r.data[c.id]) : r.data[c.id]])) };
    }),
  );
}

export function listEnrollments(workspaceId: string, campaignId: string, opts: { status?: string; limit?: number; offset?: number } = {}) {
  getCampaign(workspaceId, campaignId);
  const where = `campaign_id = ? ${opts.status ? 'AND status = ?' : ''}`;
  const args = [campaignId, ...(opts.status ? [opts.status] : [])];
  const rows = all<any>(`SELECT * FROM campaign_enrollments WHERE ${where} ORDER BY enrolled_at DESC LIMIT ? OFFSET ?`, ...args, opts.limit ?? 100, opts.offset ?? 0).map((e) => ({ ...e, merge: parseJson(e.merge, {}) }));
  return { rows, total: one<any>(`SELECT COUNT(*) AS n FROM campaign_enrollments WHERE ${where}`, ...args)!.n as number };
}

// ------------------------------------------------------------------------------------------- rendering

export function renderEmail(text: string, merge: Record<string, any>) {
  return renderTemplate(text, (k) => merge[k.trim()] ?? merge[k.trim().toLowerCase()] ?? null);
}

function pickVariant(step: any, enrollment: any) {
  const map = parseJson<any>(enrollment.variant_map, {});
  if (map[step.id]) return step.variants.find((v: any) => v.id === map[step.id]) ?? step.variants[0];
  const total = step.variants.reduce((s: number, v: any) => s + Math.max(0, Number(v.weight ?? 1)), 0) || 1;
  let r = Math.random() * total;
  let chosen = step.variants[0];
  for (const v of step.variants) {
    r -= Math.max(0, Number(v.weight ?? 1));
    if (r <= 0) {
      chosen = v;
      break;
    }
  }
  map[step.id] = chosen.id;
  run('UPDATE campaign_enrollments SET variant_map = ? WHERE id = ?', JSON.stringify(map), enrollment.id);
  return chosen;
}

function toHtml(text: string) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

export function buildMessage(c: any, step: any, variant: any, enrollment: any, sender: any, opts: { test?: boolean } = {}) {
  const merge = { ...parseJson<any>(enrollment.merge, {}), sender_name: sender.display_name, sender_email: sender.email };
  let subject = renderEmail(variant.subject || '', merge).trim();
  if (step.position > 0 && step.same_thread && enrollment.thread_subject) subject = enrollment.thread_subject.startsWith('Re:') ? enrollment.thread_subject : `Re: ${enrollment.thread_subject}`;
  if (!subject) subject = '(no subject)';
  const body = renderEmail(variant.body, merge).trim() + (sender.signature ? `\n\n${renderEmail(sender.signature, merge)}` : '');
  const token = signToken({ w: c.workspace_id, e: enrollment.email, n: enrollment.id, c: c.id });
  const unsubUrl = `${config.publicUrl}/u/${token}`;
  const footer = `\n\n—\n${c.settings.physical_address ?? ''}\nDon't want these emails? Unsubscribe: ${unsubUrl}`;
  let html = toHtml(body + footer);
  const messageId = `<${newId('msg')}@${config.publicUrl.replace(/^https?:\/\//, '').replace(/[:/].*$/, '') || 'loam.local'}>`;
  if (c.settings.track_clicks && !opts.test) {
    html = html.replace(/href="(https?:\/\/[^"]+)"/g, (m, u) => (u === unsubUrl ? m : `href="${config.publicUrl}/t/c/${signToken({ m: messageId, u })}"`));
  }
  if (c.settings.track_opens && !opts.test) html += `<img src="${config.publicUrl}/t/o/${signToken({ m: messageId })}.gif" width="1" height="1" alt="">`;
  return {
    messageId,
    subject,
    text: body + footer,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubUrl}>, <mailto:${sender.email}?subject=unsubscribe>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      'X-Loam-Campaign': c.id,
    } as Record<string, string>,
    inReplyTo: step.position > 0 && step.same_thread ? enrollment.thread_message_id : null,
  };
}

// ------------------------------------------------------------------------------------------- deliverability

const SPAM_WORDS = ['free', 'guarantee', 'act now', 'limited time', 'click here', 'buy now', 'winner', 'cash', '100%', 'risk-free', 'no obligation', 'urgent', 'congratulations', 'earn money', 'double your', 'best price', 'cheap', 'order now', 'special promotion', 'dear friend', 'increase sales', 'once in a lifetime'];

export function deliverabilityCheck(subject: string, body: string) {
  const issues: { level: 'warn' | 'error'; message: string }[] = [];
  const s = subject ?? '';
  const lower = `${s} ${body}`.toLowerCase();
  const hits = SPAM_WORDS.filter((w) => lower.includes(w));
  if (hits.length) issues.push({ level: hits.length > 2 ? 'error' : 'warn', message: `Spam-trigger phrases: ${hits.join(', ')}` });
  if (s.length > 70) issues.push({ level: 'warn', message: 'Subject is longer than 70 characters' });
  if (s && s === s.toUpperCase() && /[A-Z]{4,}/.test(s)) issues.push({ level: 'error', message: 'Subject is all caps' });
  if ((lower.match(/!/g) ?? []).length > 3) issues.push({ level: 'warn', message: 'Many exclamation marks' });
  const links = (body.match(/https?:\/\//g) ?? []).length;
  if (links > 3) issues.push({ level: 'warn', message: `${links} links; cold emails perform best with 0–2` });
  if (/<img/i.test(body)) issues.push({ level: 'warn', message: 'Images in cold email lower deliverability' });
  const words = body.split(/\s+/).filter(Boolean).length;
  if (words > 200) issues.push({ level: 'warn', message: `${words} words; keep first touches under ~125` });
  if (/\{\{[^}]+\}\}/.test(s + body) === false && words > 0) issues.push({ level: 'warn', message: 'No personalization merge fields' });
  const score = Math.max(0, 100 - issues.reduce((t, i) => t + (i.level === 'error' ? 25 : 10), 0));
  return { score, issues };
}

// ------------------------------------------------------------------------------------------- launch & control

export function launchCheck(workspaceId: string, campaignId: string) {
  const c = getCampaign(workspaceId, campaignId);
  const problems: string[] = [];
  if (!c.steps.length) problems.push('Add at least one email step');
  const senders = c.sender_ids.map((id: string) => one<any>('SELECT * FROM sender_accounts WHERE id = ?', id)).filter(Boolean);
  if (!senders.length) problems.push('Choose at least one sender account');
  if (senders.length && !senders.some((s: any) => s.status === 'active')) problems.push('No sender account is active; verify a sender first');
  if (!c.settings.physical_address?.trim()) problems.push('Add a postal address for the email footer (required by anti-spam laws)');
  const active = one<any>("SELECT COUNT(*) AS n FROM campaign_enrollments WHERE campaign_id = ? AND status IN ('active','pending_ai')", campaignId)!.n;
  if (!active) problems.push('Enroll at least one contact');
  const capacity = senders.filter((s: any) => s.status === 'active').reduce((t: number, s: any) => t + s.daily_limit, 0);
  const checks = c.steps.flatMap((s: any) => s.variants.map((v: any) => ({ step: s.position + 1, variant: v.id, ...deliverabilityCheck(v.subject, v.body) })));
  return { ok: problems.length === 0, problems, enrollments: active, steps: c.steps.length, daily_capacity: Math.min(capacity, c.settings.daily_limit ?? capacity), estimated_days: capacity ? Math.ceil((active * c.steps.length) / Math.max(1, Math.min(capacity, c.settings.daily_limit ?? capacity))) : null, deliverability: checks };
}

export function launchCampaign(workspaceId: string, campaignId: string, confirmation: { confirm: boolean; typed_name: string }, userId: string) {
  const c = getCampaign(workspaceId, campaignId);
  if (!['draft', 'paused'].includes(c.status)) throw conflict(`Campaign is ${c.status}`);
  const check = launchCheck(workspaceId, campaignId);
  if (!check.ok) throw new HttpError(422, 'launch_blocked', check.problems.join('; '), check);
  if (!confirmation.confirm || confirmation.typed_name.trim() !== c.name.trim()) throw new HttpError(409, 'confirmation_required', `Type the campaign name "${c.name}" to confirm sending ${check.enrollments} contact(s) up to ${check.steps} email(s) each.`, check);
  tx(() => {
    update('campaigns', campaignId, { status: 'active', launched_at: c.launched_at ?? now(), launched_by: userId, launch_confirmation: JSON.stringify({ by: userId, at: now(), enrollments: check.enrollments, steps: check.steps, daily_capacity: check.daily_capacity }), updated_at: now() });
  });
  scheduleFirstSends(workspaceId, campaignId);
  audit(workspaceId, { type: 'user', id: userId }, 'campaign.launched', { type: 'campaign', id: campaignId }, { enrollments: check.enrollments });
  return getCampaign(workspaceId, campaignId);
}

export function setCampaignStatus(workspaceId: string, campaignId: string, status: 'paused' | 'active' | 'archived', userId: string) {
  const c = getCampaign(workspaceId, campaignId);
  if (status === 'active') throw badRequest('Use launch to (re)start sending');
  if (status === 'paused' && c.status !== 'active') throw conflict('Only active campaigns can be paused');
  update('campaigns', campaignId, { status, updated_at: now() });
  audit(workspaceId, { type: 'user', id: userId }, `campaign.${status}`, { type: 'campaign', id: campaignId });
  return getCampaign(workspaceId, campaignId);
}

function scheduleFirstSends(workspaceId: string, campaignId: string) {
  const c = getCampaign(workspaceId, campaignId);
  const at = nextWindowTime(new Date(), c.settings).toISOString();
  run("UPDATE campaign_enrollments SET next_send_at = ? WHERE campaign_id = ? AND status = 'active' AND step_index = 0 AND next_send_at IS NULL", at, campaignId);
}

// Earliest instant ≥ from that falls inside the campaign's days/hours in its timezone.
export function nextWindowTime(from: Date, s: { timezone: string; days: number[]; start_hour: number; end_hour: number }) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: s.timezone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const dayIdx: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  let t = new Date(from);
  for (let i = 0; i < 24 * 8 * 4; i++) {
    const parts = Object.fromEntries(fmt.formatToParts(t).map((p) => [p.type, p.value]));
    const dow = dayIdx[parts.weekday];
    const hour = Number(parts.hour);
    if (s.days.includes(dow) && hour >= s.start_hour && hour < s.end_hour) return t;
    // Advance to the next quarter hour boundary.
    t = new Date(Math.floor(t.getTime() / 900_000) * 900_000 + 900_000);
  }
  return t;
}

// ------------------------------------------------------------------------------------------- sending

function senderCapacity(s: any) {
  const today = new Date().toISOString().slice(0, 10);
  const sentToday = s.sent_today_date === today ? s.sent_today : 0;
  return { remaining: s.daily_limit - sentToday, ready: !s.last_sent_at || Date.parse(s.last_sent_at) + s.min_interval_seconds * 1000 <= Date.now() };
}

export function tick() {
  for (const c of all<any>("SELECT * FROM campaigns WHERE status = 'active'").map(hydrateCampaign)) {
    const nowD = new Date();
    if (nextWindowTime(nowD, c.settings).getTime() > nowD.getTime() + 1000) continue;
    const sentToday = one<any>("SELECT COUNT(*) AS n FROM email_messages WHERE campaign_id = ? AND direction = 'out' AND created_at >= ?", c.id, new Date().toISOString().slice(0, 10))!.n;
    let budget = Math.max(0, (c.settings.daily_limit ?? 200) - sentToday);
    if (!budget) continue;
    const senders = c.sender_ids.map((id: string) => one<any>("SELECT * FROM sender_accounts WHERE id = ? AND status = 'active'", id)).filter(Boolean);
    const due = all<any>("SELECT * FROM campaign_enrollments WHERE campaign_id = ? AND status = 'active' AND next_send_at IS NOT NULL AND next_send_at <= ? ORDER BY next_send_at LIMIT 200", c.id, now());
    for (const e of due) {
      if (!budget) break;
      // Follow-ups stay on the sender that started the thread.
      const pool = e.sender_id ? senders.filter((s: any) => s.id === e.sender_id) : senders;
      const s = pool.find((x: any) => {
        const cap = senderCapacity(x);
        return cap.remaining > 0 && cap.ready;
      });
      if (!s) continue;
      // Reserve the sender slot now so the next enrollment in this tick picks another sender or waits.
      const today = new Date().toISOString().slice(0, 10);
      run('UPDATE sender_accounts SET last_sent_at = ?, sent_today = CASE WHEN sent_today_date = ? THEN sent_today + 1 ELSE 1 END, sent_today_date = ? WHERE id = ?', now(), today, today, s.id);
      s.last_sent_at = now();
      s.sent_today = (s.sent_today_date === today ? s.sent_today : 0) + 1;
      s.sent_today_date = today;
      run('UPDATE campaign_enrollments SET next_send_at = NULL, sender_id = ? WHERE id = ?', s.id, e.id);
      enqueue('sequencer.send', { enrollmentId: e.id, senderId: s.id, stepIndex: e.step_index }, { workspaceId: c.workspace_id, maxAttempts: 3, dedupeKey: `send:${e.id}:${e.step_index}` });
      budget--;
    }
  }
}

addSystemTick('sequencer.tick', 20_000, tick);
addSystemTick('sequencer.poll', 120_000, () => {
  for (const s of all<any>("SELECT id, workspace_id FROM sender_accounts WHERE status = 'active' AND provider <> 'dev_sink' AND credential_id IS NOT NULL")) {
    enqueue('sequencer.poll_inbox', { senderId: s.id }, { workspaceId: s.workspace_id, dedupeKey: `poll:${s.id}`, maxAttempts: 1 });
  }
});

registerJob('sequencer.send', async (p: { enrollmentId: string; senderId: string; stepIndex: number }) => {
  const e = one<any>('SELECT * FROM campaign_enrollments WHERE id = ?', p.enrollmentId);
  if (!e || e.status !== 'active' || e.step_index !== p.stepIndex) return { skipped: 'enrollment changed' };
  const c = getCampaign(e.workspace_id, e.campaign_id);
  if (c.status !== 'active') {
    run('UPDATE campaign_enrollments SET next_send_at = ? WHERE id = ?', now(), e.id);
    return { skipped: 'campaign paused' };
  }
  const supp = isSuppressed(e.workspace_id, e.email);
  if (supp) {
    run("UPDATE campaign_enrollments SET status = 'suppressed', last_error = ? WHERE id = ?", `Suppressed (${supp})`, e.id);
    return { skipped: 'suppressed' };
  }
  const step = c.steps[e.step_index];
  if (!step) {
    run("UPDATE campaign_enrollments SET status = 'completed' WHERE id = ?", e.id);
    return;
  }
  const sender = getSender(e.workspace_id, p.senderId);
  assertCanSpend(e.workspace_id, 'actions', 1);
  const variant = pickVariant(step, e);
  const msg = buildMessage(c, step, variant, e, sender);
  const mid = newId('eml');
  insert('email_messages', { id: mid, workspace_id: e.workspace_id, campaign_id: c.id, enrollment_id: e.id, step_id: step.id, variant_id: variant.id, sender_id: sender.id, direction: 'out', from_email: sender.email, to_email: e.email, subject: msg.subject, body_html: msg.html, body_text: msg.text, message_id: msg.messageId, in_reply_to: msg.inReplyTo, status: 'queued', created_at: now() });
  try {
    await (await transportFor(sender)).sendMail({
      from: sender.display_name ? `"${sender.display_name.replace(/"/g, '')}" <${sender.email}>` : sender.email,
      to: e.email,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      messageId: msg.messageId,
      inReplyTo: msg.inReplyTo ?? undefined,
      references: msg.inReplyTo ?? undefined,
      headers: msg.headers,
    });
  } catch (err: any) {
    const code = Number(err?.responseCode ?? 0);
    const text = String(err?.message ?? err);
    if (code >= 500 && code < 600 && /recipient|mailbox|user unknown|does not exist|no such user|address rejected/i.test(text)) {
      run("UPDATE email_messages SET status = 'bounced', error = ? WHERE id = ?", text.slice(0, 500), mid);
      handleBounce(e.workspace_id, e.email, mid, 'hard', text);
      return { bounced: true };
    }
    run("UPDATE email_messages SET status = 'failed', error = ? WHERE id = ?", text.slice(0, 500), mid);
    if (code === 535 || /auth|credentials|login/i.test(text)) {
      update('sender_accounts', sender.id, { status: 'error', last_error: text.slice(0, 300) });
      notify(e.workspace_id, { kind: 'sender_error', title: `Sender ${sender.email} failed to authenticate`, body: text.slice(0, 200), link: '/sequencer/senders' });
      run('UPDATE campaign_enrollments SET next_send_at = ?, sender_id = NULL WHERE id = ?', now(), e.id);
      return { sender_error: true };
    }
    run('UPDATE campaign_enrollments SET next_send_at = ? WHERE id = ?', new Date(Date.now() + 30 * 60_000).toISOString(), e.id);
    throw new RetryLater(`Temporary send failure: ${text}`, 60_000);
  }
  spend(e.workspace_id, 'actions', 1, { provider: 'sequencer', refType: 'campaign', refId: c.id, description: `Email to ${e.email}` });
  tx(() => {
    run("UPDATE email_messages SET status = 'sent', sent_at = ? WHERE id = ?", now(), mid);
    insert('email_events', { id: newId('eev'), workspace_id: e.workspace_id, message_id: mid, campaign_id: c.id, enrollment_id: e.id, type: 'sent', data: { step: step.position, variant: variant.id }, created_at: now() });
    const next = c.steps[e.step_index + 1];
    const threadId = e.step_index === 0 ? msg.messageId : e.thread_message_id;
    const threadSubject = e.step_index === 0 ? msg.subject : e.thread_subject ?? msg.subject;
    if (next) {
      const at = nextWindowTime(new Date(Date.now() + Number(next.delay_days ?? 0) * 86400_000), c.settings);
      run('UPDATE campaign_enrollments SET step_index = step_index + 1, next_send_at = ?, thread_message_id = ?, thread_subject = ? WHERE id = ?', at.toISOString(), threadId, threadSubject, e.id);
    } else run("UPDATE campaign_enrollments SET status = 'completed', step_index = step_index + 1, next_send_at = NULL, thread_message_id = ?, thread_subject = ? WHERE id = ?", threadId, threadSubject, e.id);
  });
  if (e.person_id) recordEvent(e.workspace_id, { type: 'person', id: e.person_id }, 'email_sent', `Sent "${msg.subject}" (${c.name}, step ${step.position + 1})`, { campaign_id: c.id, message_id: mid });
  publish(e.workspace_id, { channel: `campaign:${c.id}`, type: 'sent', data: { enrollment_id: e.id } });
  safeguard(e.workspace_id, sender.id, c.id);
  return { sent: true, message_id: msg.messageId };
});

// Reputation safeguards: pause a sender (and campaign) whose recent bounce rate is too high.
function safeguard(workspaceId: string, senderId: string, campaignId: string) {
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const r = one<any>("SELECT COUNT(*) AS sent, SUM(status = 'bounced') AS bounced FROM email_messages WHERE sender_id = ? AND direction = 'out' AND created_at >= ? AND status IN ('sent','bounced')", senderId, since)!;
  if (r.sent >= 20 && r.bounced / r.sent > 0.05) {
    update('sender_accounts', senderId, { status: 'paused', last_error: `Auto-paused: bounce rate ${Math.round((r.bounced / r.sent) * 100)}% over the last 7 days` });
    notify(workspaceId, { kind: 'sender_paused', title: 'A sender was auto-paused for bounces', body: `Bounce rate ${Math.round((r.bounced / r.sent) * 100)}% (${r.bounced}/${r.sent}). Clean the list before resuming.`, link: '/sequencer/senders' });
  }
  const c = one<any>("SELECT COUNT(*) AS sent, SUM(status = 'bounced') AS bounced FROM email_messages WHERE campaign_id = ? AND direction = 'out' AND status IN ('sent','bounced')", campaignId)!;
  if (c.sent >= 30 && c.bounced / c.sent > 0.08) {
    run("UPDATE campaigns SET status = 'paused' WHERE id = ? AND status = 'active'", campaignId);
    notify(workspaceId, { kind: 'campaign_paused', title: 'Campaign auto-paused for bounces', body: `${c.bounced} of ${c.sent} emails bounced.`, link: `/sequencer/campaigns/${campaignId}` });
  }
}

function suppress(workspaceId: string, value: string, reason: string, source: string) {
  run('INSERT OR IGNORE INTO suppressions (id, workspace_id, value, reason, source, created_at) VALUES (?,?,?,?,?,?)', newId('sup'), workspaceId, value.toLowerCase(), reason, source, now());
}

function handleBounce(workspaceId: string, email: string, messageId: string | null, kind: 'hard' | 'soft', detail: string) {
  const msg = messageId ? one<any>('SELECT * FROM email_messages WHERE id = ?', messageId) : one<any>("SELECT * FROM email_messages WHERE workspace_id = ? AND to_email = ? AND direction = 'out' ORDER BY created_at DESC LIMIT 1", workspaceId, email.toLowerCase());
  if (kind === 'hard') suppress(workspaceId, email, 'bounce', detail.slice(0, 200));
  if (msg) {
    run("UPDATE email_messages SET status = 'bounced', error = ? WHERE id = ?", detail.slice(0, 500), msg.id);
    if (kind === 'hard') run("UPDATE campaign_enrollments SET status = 'bounced', next_send_at = NULL WHERE id = ?", msg.enrollment_id);
    insert('email_events', { id: newId('eev'), workspace_id: workspaceId, message_id: msg.id, campaign_id: msg.campaign_id, enrollment_id: msg.enrollment_id, type: 'bounce', data: { kind, detail: detail.slice(0, 500) }, created_at: now() });
  }
  import('./integrations.ts').then((m) => m.emitEvent(workspaceId, 'campaign.bounce', { email, kind, campaign_id: msg?.campaign_id ?? null }));
}

export function unsubscribe(workspaceId: string, email: string, enrollmentId: string | null, source: string) {
  suppress(workspaceId, email, 'unsubscribe', source);
  tx(() => {
    for (const e of all<any>("SELECT id, campaign_id, person_id FROM campaign_enrollments WHERE workspace_id = ? AND email = ? AND status IN ('active','pending_ai','paused')", workspaceId, email.toLowerCase())) {
      run("UPDATE campaign_enrollments SET status = 'unsubscribed', next_send_at = NULL WHERE id = ?", e.id);
      insert('email_events', { id: newId('eev'), workspace_id: workspaceId, campaign_id: e.campaign_id, enrollment_id: e.id, type: 'unsubscribe', data: { source }, created_at: now() });
      if (e.person_id) recordEvent(workspaceId, { type: 'person', id: e.person_id }, 'unsubscribed', 'Unsubscribed from email', { source });
    }
  });
  import('./integrations.ts').then((m) => m.emitEvent(workspaceId, 'campaign.unsubscribe', { email, source }));
}

export async function sendTransactional(workspaceId: string, o: { senderId: string; to: string; subject: string; body: string; test?: boolean }) {
  if (/^ul_/.test(o.senderId)) return sendSingle(workspaceId, o);
  const sender = getSender(workspaceId, o.senderId);
  if (sender.status !== 'active') throw badRequest(`Sender ${sender.email} is ${sender.status}`);
  const to = o.to.trim().toLowerCase();
  if (isSuppressed(workspaceId, to)) throw badRequest(`${to} is on the suppression list`);
  // Workflow test runs and step tests preview the email without delivering it.
  if (o.test) return { test: true, delivered: false, to, from: sender.email, subject: o.subject, body: o.body, note: 'Test run: the email was rendered but not sent.' };
  const cap = senderCapacity(sender);
  if (cap.remaining <= 0) throw new RetryLater('Sender daily limit reached', 3600_000);
  assertCanSpend(workspaceId, 'actions', 1);
  const messageId = `<${newId('msg')}@loam.local>`;
  const token = signToken({ w: workspaceId, e: to, n: null, c: null });
  const text = `${o.body}\n\n—\nUnsubscribe: ${config.publicUrl}/u/${token}`;
  await (await transportFor(sender)).sendMail({ from: sender.email, to, subject: o.subject, text, html: toHtml(text), messageId, headers: { 'List-Unsubscribe': `<${config.publicUrl}/u/${token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
  const today = new Date().toISOString().slice(0, 10);
  run('UPDATE sender_accounts SET last_sent_at = ?, sent_today = CASE WHEN sent_today_date = ? THEN sent_today + 1 ELSE 1 END, sent_today_date = ? WHERE id = ?', now(), today, today, sender.id);
  const id = newId('eml');
  insert('email_messages', { id, workspace_id: workspaceId, sender_id: sender.id, direction: 'out', from_email: sender.email, to_email: to, subject: o.subject, body_text: text, message_id: messageId, status: 'sent', sent_at: now(), created_at: now() });
  spend(workspaceId, 'actions', 1, { provider: 'email', description: `Email to ${to}` });
  return { message_id: messageId, id, to };
}

export async function testSend(workspaceId: string, campaignId: string, o: { to: string; step_index: number; variant_id?: string; sample_enrollment_id?: string }) {
  const c = getCampaign(workspaceId, campaignId);
  const step = c.steps[o.step_index ?? 0];
  if (!step) throw badRequest('No such step');
  const variant = step.variants.find((v: any) => v.id === o.variant_id) ?? step.variants[0];
  const sender = c.sender_ids.map((id: string) => one<any>("SELECT * FROM sender_accounts WHERE id = ? AND status = 'active'", id)).find(Boolean);
  if (!sender) throw badRequest('Add an active sender to the campaign first');
  const sample = o.sample_enrollment_id ? one<any>('SELECT * FROM campaign_enrollments WHERE id = ? AND campaign_id = ?', o.sample_enrollment_id, campaignId) : one<any>('SELECT * FROM campaign_enrollments WHERE campaign_id = ? ORDER BY enrolled_at LIMIT 1', campaignId);
  const enrollment = sample ?? { id: 'test', email: o.to, merge: JSON.stringify({ first_name: 'Sample', company_name: 'Sample Co' }), variant_map: '{}' };
  const msg = buildMessage(c, step, variant, { ...enrollment, variant_map: '{}' }, sender, { test: true });
  await (await transportFor(sender)).sendMail({ from: sender.email, to: o.to, subject: `[Test] ${msg.subject}`, text: msg.text, html: msg.html, messageId: msg.messageId, headers: msg.headers });
  return { sent_to: o.to, subject: `[Test] ${msg.subject}`, preview: msg.text };
}

export function previewStep(workspaceId: string, campaignId: string, stepIndex: number, enrollmentId?: string) {
  const c = getCampaign(workspaceId, campaignId);
  const step = c.steps[stepIndex];
  if (!step) throw badRequest('No such step');
  const e = enrollmentId ? one<any>('SELECT * FROM campaign_enrollments WHERE id = ? AND campaign_id = ?', enrollmentId, campaignId) : one<any>('SELECT * FROM campaign_enrollments WHERE campaign_id = ? ORDER BY enrolled_at LIMIT 1', campaignId);
  const sender = c.sender_ids.map((id: string) => one<any>('SELECT * FROM sender_accounts WHERE id = ?', id)).find(Boolean) ?? { email: 'sender@example.com', display_name: 'Sender', signature: '' };
  const enrollment = e ?? { id: 'preview', email: 'prospect@example.com', merge: JSON.stringify({ first_name: 'Alex', company_name: 'Example Co' }), variant_map: '{}' };
  return step.variants.map((v: any) => {
    const m = buildMessage(c, step, v, { ...enrollment, variant_map: '{}' }, sender, { test: true });
    // sender_name / sender_email are filled from the sending mailbox at send time.
    const available = { ...parseJson<any>(enrollment.merge, {}), sender_name: sender.display_name || sender.email, sender_email: sender.email };
    const missing = [...new Set([...`${v.subject} ${v.body}`.matchAll(/\{\{\s*([^}|]+?)\s*\}\}/g)].map((x) => x[1]).filter((k) => !available[k] && !available[k.toLowerCase()]))];
    return { variant_id: v.id, subject: m.subject, text: m.text, missing_merge_fields: missing, deliverability: deliverabilityCheck(v.subject, v.body) };
  });
}

// ------------------------------------------------------------------------------------------- inbound processing

export async function processInbound(workspaceId: string | null, raw: string | Buffer, via: string) {
  const parsed = await simpleParser(raw);
  const from = (parsed.from?.value?.[0]?.address ?? '').toLowerCase();
  const refs = [parsed.inReplyTo, ...(Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [])].filter(Boolean) as string[];
  const subject = parsed.subject ?? '';
  const text = parsed.text ?? '';
  const isDsn = /multipart\/report/i.test(String(parsed.headers.get('content-type') && (parsed.headers.get('content-type') as any).value)) || /mailer-daemon|postmaster/i.test(from) || /delivery status notification|undeliverable|returned mail|delivery failure/i.test(subject);
  if (isDsn) {
    const failed = (text.match(/(?:Final-Recipient|Original-Recipient):\s*rfc822;\s*([^\s]+)/i)?.[1] ?? text.match(/<([^>\s]+@[^>\s]+)>/)?.[1] ?? '').toLowerCase();
    const orig = refs.length ? one<any>('SELECT * FROM email_messages WHERE message_id IN (' + refs.map(() => '?').join(',') + ") AND direction = 'out' LIMIT 1", ...refs) : failed ? one<any>("SELECT * FROM email_messages WHERE to_email = ? AND direction = 'out' ORDER BY created_at DESC LIMIT 1", failed) : null;
    if (!orig) return { classification: 'bounce', matched: false };
    const hard = /5\.\d\.\d|permanent|does not exist|user unknown|no such user/i.test(text);
    handleBounce(orig.workspace_id, failed || orig.to_email, orig.id, hard ? 'hard' : 'soft', text.slice(0, 500));
    // Keep the notice itself in the inbox (Bounces filter) next to replies.
    const inId = newId('eml');
    insert('email_messages', { id: inId, workspace_id: orig.workspace_id, campaign_id: orig.campaign_id, enrollment_id: orig.enrollment_id, sender_id: orig.sender_id, direction: 'in', from_email: from, to_email: orig.from_email, subject, body_text: text.slice(0, 50_000), message_id: parsed.messageId ?? null, in_reply_to: parsed.inReplyTo ?? null, status: 'received', classification: 'bounce', created_at: now() });
    publish(orig.workspace_id, { channel: orig.campaign_id ? `campaign:${orig.campaign_id}` : 'inbox', type: 'inbound', data: { classification: 'bounce' } });
    return { classification: 'bounce', matched: true, hard, message_id: inId };
  }
  const orig = refs.length ? one<any>('SELECT * FROM email_messages WHERE message_id IN (' + refs.map(() => '?').join(',') + ") AND direction = 'out' ORDER BY created_at DESC LIMIT 1", ...refs) : null;
  const match = orig ?? (from ? one<any>("SELECT * FROM email_messages WHERE to_email = ? AND direction = 'out' AND campaign_id IS NOT NULL ORDER BY created_at DESC LIMIT 1", from) : null);
  if (!match || (workspaceId && match.workspace_id !== workspaceId)) return { classification: 'unmatched', matched: false };
  const ws = match.workspace_id;
  const auto = /^auto-(replied|generated)/i.test(String(parsed.headers.get('auto-submitted') ?? '')) || /out of (the )?office|automatic reply|auto(matic)?[- ]?reply|on vacation|away from/i.test(subject);
  const wantsOut = /\b(unsubscribe|remove me|stop emailing|take me off|opt[- ]?out)\b/i.test(text.slice(0, 500)) || /^unsubscribe$/i.test(subject.trim());
  const classification = auto ? 'auto_reply' : wantsOut ? 'unsubscribe' : 'reply';
  const inId = newId('eml');
  insert('email_messages', { id: inId, workspace_id: ws, campaign_id: match.campaign_id, enrollment_id: match.enrollment_id, sender_id: match.sender_id, direction: 'in', from_email: from, to_email: match.from_email, subject, body_text: text.slice(0, 50_000), message_id: parsed.messageId ?? null, in_reply_to: parsed.inReplyTo ?? null, status: 'received', classification, created_at: now() });
  insert('email_events', { id: newId('eev'), workspace_id: ws, message_id: match.id, campaign_id: match.campaign_id, enrollment_id: match.enrollment_id, type: classification === 'reply' ? 'reply' : classification, data: { via, inbound_id: inId }, created_at: now() });
  if (classification === 'unsubscribe') unsubscribe(ws, from, match.enrollment_id, 'reply');
  if (classification === 'reply') {
    run("UPDATE email_messages SET replied_at = ? WHERE id = ?", now(), match.id);
    const c = match.campaign_id ? hydrateCampaign(one<any>('SELECT * FROM campaigns WHERE id = ?', match.campaign_id)) : null;
    if (c?.settings.stop_on_reply !== false && match.enrollment_id) run("UPDATE campaign_enrollments SET status = 'replied', next_send_at = NULL WHERE id = ?", match.enrollment_id);
    if (c?.settings.stop_on_company_reply) {
      const domain = from.split('@')[1];
      run("UPDATE campaign_enrollments SET status = 'replied', next_send_at = NULL WHERE campaign_id = ? AND email LIKE ? AND status = 'active'", c.id, `%@${domain}`);
    }
    const enr = match.enrollment_id ? one<any>('SELECT person_id FROM campaign_enrollments WHERE id = ?', match.enrollment_id) : null;
    if (enr?.person_id) recordEvent(ws, { type: 'person', id: enr.person_id }, 'email_reply', `Replied: "${subject}"`, { campaign_id: match.campaign_id, message_id: inId });
    notify(ws, { userId: c?.created_by ?? null, kind: 'reply', title: `Reply from ${from}`, body: text.slice(0, 200), link: `/sequencer/inbox?message=${inId}` });
    const { fireEmailReplyTriggers } = await import('./workflows.ts');
    fireEmailReplyTriggers(ws, { from, subject, text: text.slice(0, 5000), campaign_id: match.campaign_id, enrollment_id: match.enrollment_id, message_id: inId });
    import('./integrations.ts').then((m) => m.emitEvent(ws, 'campaign.reply', { from, subject, campaign_id: match.campaign_id }));
  }
  publish(ws, { channel: match.campaign_id ? `campaign:${match.campaign_id}` : 'inbox', type: 'inbound', data: { classification } });
  return { classification, matched: true, message_id: inId };
}

// Replies written in the local dev mailbox to a dev_sink sender are processed like real inbound mail.
onDevMail((m) => {
  const to = m.to.split(',').map((x) => x.trim().toLowerCase());
  if (!to.some((addr) => one("SELECT 1 FROM sender_accounts WHERE email = ? AND provider = 'dev_sink'", addr))) return;
  processInbound(null, m.raw, 'dev_mailbox').catch((e) => console.error('[sequencer] dev inbound failed', e));
});

registerJob('sequencer.poll_inbox', async (p: { senderId: string }) => {
  const s = one<any>('SELECT * FROM sender_accounts WHERE id = ?', p.senderId);
  if (!s || s.status !== 'active' || !s.credential_id) return;
  const m = mailboxSecret(s.credential_id);
  if (!m) return;
  const { cred, secret: sec } = m;
  const { ImapFlow } = await import('imapflow');
  const host = cred.provider === 'gmail' ? 'imap.gmail.com' : cred.provider === 'microsoft365' ? 'outlook.office365.com' : sec.imap_host;
  if (!host) return { skipped: 'no IMAP host configured' };
  const auth: any = cred.provider === 'gmail' || cred.provider === 'microsoft365' ? { user: s.email, accessToken: await freshAccessToken(cred.provider, sec, m.save) } : { user: sec.username ?? s.email, pass: sec.password };
  const client = new ImapFlow({ host, port: Number(sec.imap_port ?? 993), secure: true, auth, logger: false });
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  let processed = 0;
  try {
    const cursor = parseJson<any>(s.imap_cursor, {});
    const since = cursor.last_uid ? `${Number(cursor.last_uid) + 1}:*` : null;
    const range = since ?? { since: new Date(Date.now() - 2 * 86400_000) };
    let maxUid = Number(cursor.last_uid ?? 0);
    for await (const msg of client.fetch(range as any, { uid: true, source: true }, { uid: !!since })) {
      if (msg.uid <= maxUid) continue;
      maxUid = Math.max(maxUid, msg.uid);
      if (msg.source) {
        await processInbound(s.workspace_id, msg.source as Buffer, 'imap');
        processed++;
      }
    }
    update('sender_accounts', s.id, { imap_cursor: JSON.stringify({ last_uid: maxUid, polled_at: now() }) });
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
  return { processed };
});

export function recordOpen(messageId: string) {
  const m = one<any>('SELECT * FROM email_messages WHERE message_id = ?', messageId);
  if (!m) return;
  if (!m.opened_at) run('UPDATE email_messages SET opened_at = ? WHERE id = ?', now(), m.id);
  insert('email_events', { id: newId('eev'), workspace_id: m.workspace_id, message_id: m.id, campaign_id: m.campaign_id, enrollment_id: m.enrollment_id, type: 'open', data: {}, created_at: now() });
}

export function recordClick(messageId: string, url: string) {
  const m = one<any>('SELECT * FROM email_messages WHERE message_id = ?', messageId);
  if (!m) return;
  if (!m.clicked_at) run('UPDATE email_messages SET clicked_at = ? WHERE id = ?', now(), m.id);
  insert('email_events', { id: newId('eev'), workspace_id: m.workspace_id, message_id: m.id, campaign_id: m.campaign_id, enrollment_id: m.enrollment_id, type: 'click', data: { url }, created_at: now() });
}

// ------------------------------------------------------------------------------------------- analytics & inbox

export function campaignAnalytics(workspaceId: string, campaignId: string) {
  const c = getCampaign(workspaceId, campaignId);
  const status = Object.fromEntries(all<any>('SELECT status, COUNT(*) AS n FROM campaign_enrollments WHERE campaign_id = ? GROUP BY status', campaignId).map((r) => [r.status, r.n]));
  const sent = one<any>("SELECT COUNT(*) AS n FROM email_messages WHERE campaign_id = ? AND direction = 'out' AND status IN ('sent','bounced')", campaignId)!.n;
  const ev = Object.fromEntries(all<any>('SELECT type, COUNT(DISTINCT COALESCE(enrollment_id, message_id)) AS n FROM email_events WHERE campaign_id = ? GROUP BY type', campaignId).map((r) => [r.type, r.n]));
  const pct = (n: number) => (sent ? Math.round((n / sent) * 1000) / 10 : 0);
  const steps = c.steps.map((s: any) => ({
    position: s.position,
    variants: s.variants.map((v: any) => {
      const vs = one<any>("SELECT COUNT(*) AS sent, SUM(replied_at IS NOT NULL) AS replies, SUM(opened_at IS NOT NULL) AS opens, SUM(clicked_at IS NOT NULL) AS clicks, SUM(status = 'bounced') AS bounces FROM email_messages WHERE campaign_id = ? AND step_id = ? AND variant_id = ? AND direction = 'out' AND status IN ('sent','bounced')", campaignId, s.id, v.id)!;
      return { id: v.id, subject: v.subject, sent: vs.sent, replies: vs.replies ?? 0, opens: vs.opens ?? 0, clicks: vs.clicks ?? 0, bounces: vs.bounces ?? 0, reply_rate: vs.sent ? Math.round(((vs.replies ?? 0) / vs.sent) * 1000) / 10 : 0 };
    }),
  }));
  // A/B: declare a leader only with ≥ 30 sends per variant.
  for (const s of steps) {
    const eligible = s.variants.filter((v: any) => v.sent >= 30);
    if (eligible.length >= 2) s.leader = eligible.sort((a: any, b: any) => b.reply_rate - a.reply_rate)[0].id;
  }
  return {
    enrolled: Object.values(status).reduce((t: number, n: any) => t + n, 0),
    by_status: status,
    sent,
    delivered: sent - (ev.bounce ?? 0),
    replies: ev.reply ?? 0,
    auto_replies: ev.auto_reply ?? 0,
    bounces: ev.bounce ?? 0,
    unsubscribes: ev.unsubscribe ?? 0,
    opens: ev.open ?? 0,
    clicks: ev.click ?? 0,
    rates: { reply: pct(ev.reply ?? 0), bounce: pct(ev.bounce ?? 0), unsubscribe: pct(ev.unsubscribe ?? 0), open: c.settings.track_opens ? pct(ev.open ?? 0) : null, click: c.settings.track_clicks ? pct(ev.click ?? 0) : null },
    daily: all<any>("SELECT substr(created_at,1,10) AS day, type, COUNT(*) AS n FROM email_events WHERE campaign_id = ? GROUP BY day, type ORDER BY day", campaignId),
    steps,
  };
}

export function inbox(workspaceId: string, opts: { campaign_id?: string; classification?: string; limit?: number }) {
  return all<any>(
    `SELECT m.*, c.name AS campaign_name FROM email_messages m LEFT JOIN campaigns c ON c.id = m.campaign_id WHERE m.workspace_id = ? AND m.direction = 'in' ${opts.campaign_id ? 'AND m.campaign_id = ?' : ''} ${opts.classification ? 'AND m.classification = ?' : ''} ORDER BY m.created_at DESC LIMIT ?`,
    ...[workspaceId, ...(opts.campaign_id ? [opts.campaign_id] : []), ...(opts.classification ? [opts.classification] : []), opts.limit ?? 100],
  );
}

export function thread(workspaceId: string, enrollmentId: string) {
  return all<any>('SELECT id, direction, from_email, to_email, subject, body_text, status, classification, sent_at, created_at FROM email_messages WHERE workspace_id = ? AND enrollment_id = ? ORDER BY created_at', workspaceId, enrollmentId);
}

export function listSuppressions(workspaceId: string, q?: string) {
  return all<any>(`SELECT * FROM suppressions WHERE workspace_id = ? ${q ? 'AND value LIKE ?' : ''} ORDER BY created_at DESC LIMIT 1000`, ...[workspaceId, ...(q ? [`%${q.toLowerCase()}%`] : [])]);
}

export function addSuppressions(workspaceId: string, values: string[], reason = 'manual', source = 'manual') {
  let added = 0;
  for (const v of values) {
    const val = v.trim().toLowerCase();
    if (!val || (!val.includes('@'))) continue;
    if (run('INSERT OR IGNORE INTO suppressions (id, workspace_id, value, reason, source, created_at) VALUES (?,?,?,?,?,?)', newId('sup'), workspaceId, val, reason, source, now()).changes) added++;
  }
  return { added };
}

export function removeSuppression(workspaceId: string, id: string) {
  if (!run('DELETE FROM suppressions WHERE id = ? AND workspace_id = ?', id, workspaceId).changes) throw notFound('Suppression');
}

// The local mailbox is shared by the whole dev server, so a workspace sees only mail sent from or to its own
// dev_sink senders (never system mail such as other users' verification links).
const DEV_SCOPE = `EXISTS (SELECT 1 FROM sender_accounts s WHERE s.workspace_id = ? AND s.provider = 'dev_sink'
  AND (lower(dev_mailbox.envelope_from) = s.email OR (',' || replace(lower(dev_mailbox.envelope_to), ' ', '') || ',') LIKE '%,' || s.email || ',%'))`;

export function devMailbox(workspaceId: string, limit = 100) {
  return all<any>(`SELECT id, envelope_from, envelope_to, subject, message_id, in_reply_to, headers, text, html, received_at FROM dev_mailbox WHERE ${DEV_SCOPE} ORDER BY received_at DESC LIMIT ?`, workspaceId, limit).map((m) => ({ ...m, headers: parseJson(m.headers, {}) }));
}

// Writes a reply from the prospect's side in the local test mailbox (development only).
export async function devReply(workspaceId: string, messageRowId: string, body: string) {
  if (config.isProd) throw badRequest('Not available in production');
  const m = one<any>(`SELECT * FROM dev_mailbox WHERE id = ? AND ${DEV_SCOPE}`, messageRowId, workspaceId);
  if (!m) throw notFound('Message');
  const to = m.envelope_from;
  const from = m.envelope_to.split(',')[0].trim();
  await devSinkTransport().sendMail({ from, to, subject: m.subject?.startsWith('Re:') ? m.subject : `Re: ${m.subject}`, text: body, inReplyTo: m.message_id ?? undefined, references: m.message_id ?? undefined, messageId: `<${crypto.randomBytes(8).toString('hex')}@prospect.test>` });
  return { ok: true };
}
