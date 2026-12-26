// What the rest of Nexus adds to Growth, and the one bridge inside Growth: tables, workflows and agents use the same
// campaigns and mailboxes as the Campaigns page. Their ids start with "ul_". Loam's older sequencer is not used in Nexus.
import { one, all, run, insert, nowIso } from './outreach/db.js';
import { createLead, loamWorkspaceOf } from './outreach/lib/leads.js';
import { isSuppressed } from './services/sequencer.ts';
import { sendMail } from './outreach/lib/mailer.js';
import { toHtmlBody } from './outreach/lib/template.js';
import { sentToday } from './outreach/engine/scheduler.js';
import { badRequest, notFound } from './lib/http.ts';

/** Filled in by desk/growth.js. */
export const hooks = {
  /** Emails another part of Nexus sent from this mailbox in the last day: they count toward the same limit. */
  alsoSent: (_mailboxId) => 0,
  /** When another part of Nexus last sent from this mailbox. */
  lastSent: (_mailboxId) => null,
  /** True once Nexus has a web address other people can open. Until then links in emails would lead nowhere. */
  isPublic: () => false,
  /** The company's name and postal address, for the foot of campaign emails. */
  sender: () => '',
  /** Somebody was put on the do-not-contact list, or taken off it, on a Growth page. */
  listChanged: () => {},
  allow: (_value) => {},
};
const wsOf = (loamWs) => {
  const w = one('SELECT id FROM ul_workspaces WHERE loam_workspace_id = ? OR loam_workspace_id IS NULL ORDER BY loam_workspace_id IS NULL, id LIMIT 1', loamWs);
  if (!w || loamWorkspaceOf(w.id) !== loamWs) throw notFound('Campaigns'); return w.id;
};
const idOf = (id) => Number(String(id ?? '').replace(/^ul_/, ''));
export const campaignList = (loamWs) => all("SELECT * FROM ul_campaigns WHERE workspace_id = ? AND status != 'completed' ORDER BY id DESC", wsOf(loamWs)).map((c) => ({ id: `ul_${c.id}`, name: c.name, status: c.status, steps: [], settings: {}, sender_ids: [] }));
export const senderList = (loamWs) => all('SELECT * FROM ul_mailboxes WHERE workspace_id = ? ORDER BY id', wsOf(loamWs)).map((m) => ({ id: `ul_${m.id}`, email: m.email, display_name: m.from_name ?? '', provider: m.provider, status: m.status, health: {}, daily_limit: m.daily_limit }));

function leadFor(ws, email, m = {}) {
  const old = one('SELECT * FROM ul_leads_view WHERE workspace_id = ? AND email = ?', ws, email); if (old) return old;
  const { first_name, last_name, title, linkedin, website, phone, location, list_id, company_name, company, ...custom } = m; delete custom.email; delete custom.full_name;
  const text = (v) => (v === null || v === undefined || typeof v === 'object' ? undefined : String(v));
  return one('SELECT * FROM ul_leads_view WHERE id = ?', createLead(ws, { email, first_name: text(first_name), last_name: text(last_name), title: text(title), linkedin: text(linkedin), website: text(website), phone: text(phone), location: text(location), company: text(company ?? company_name), list_id,
    custom: Object.fromEntries(Object.entries(custom).map(([k, v]) => [k.trim().toLowerCase().replace(/\W+/g, '_'), text(v)]).filter(([k, v]) => k && v !== undefined && v !== '')) }));
}
/** Adds contacts to a campaign. The same checks as on the Campaigns page: a valid address, not blocked, not already in it. */
export function enroll(loamWs, campaignId, contacts) {
  const ws = wsOf(loamWs); const c = one('SELECT * FROM ul_campaigns WHERE id = ? AND workspace_id = ?', idOf(campaignId), ws); if (!c) throw notFound('Campaign');
  const out = { enrolled: 0, skipped: 0, reasons: {} }; const skip = (r) => { out.skipped++; out.reasons[r] = (out.reasons[r] ?? 0) + 1; };
  for (const ct of contacts) {
    const email = String(ct.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { skip('invalid_email'); continue; }
    if (isSuppressed(loamWs, email)) { skip('suppressed'); continue; }
    const lead = leadFor(ws, email, ct.merge);
    if (lead.status !== 'active') { skip(lead.status); continue; }
    if (run('INSERT OR IGNORE INTO ul_campaign_leads (campaign_id, lead_id) VALUES (?, ?)', c.id, lead.id).changes) out.enrolled++; else skip('already_enrolled');
  }
  if (out.enrolled && c.status === 'completed') run("UPDATE ul_campaigns SET status = 'active' WHERE id = ?", c.id);
  return out;
}
const variant = (v) => ({ id: Math.random().toString(16).slice(2, 10), subject: v?.subject ?? '', body: v?.body ?? '', weight: 1, enabled: true });
export function draftCampaign(loamWs, { name, steps, timezone }) {
  const ws = wsOf(loamWs); const id = insert('ul_campaigns', { workspace_id: ws, name: name || 'Untitled campaign', timezone: timezone || 'America/Chicago', track_opens: hooks.isPublic() ? 1 : 0, track_clicks: hooks.isPublic() ? 1 : 0 });
  (steps ?? []).forEach((s, i) => insert('ul_campaign_steps', { campaign_id: id, position: i, delay_days: i ? s.delay_days ?? 3 : 0, variants: JSON.stringify((s.variants?.length ? s.variants : [s]).map(variant)) }));
  return { id, name, status: 'draft' };
}
/** A single email from a workflow. It shows in the Inbox with its answers, and counts toward the mailbox's daily limit. */
export async function sendSingle(loamWs, o) {
  const ws = wsOf(loamWs); const mb = one('SELECT * FROM ul_mailboxes WHERE id = ? AND workspace_id = ?', idOf(o.senderId), ws); if (!mb) throw notFound('Mailbox');
  if (mb.status !== 'active') throw badRequest(`The mailbox ${mb.email} is ${mb.status}`);
  const to = o.to.trim().toLowerCase(); if (isSuppressed(loamWs, to)) throw badRequest(`${to} is on the do-not-contact list`);
  if (o.test) return { test: true, delivered: false, to, from: mb.email, subject: o.subject, body: o.body, note: 'Test run: the email was written but not sent.' };
  if (sentToday(mb.id) >= mb.daily_limit) throw badRequest(`${mb.email} reached its daily limit`);
  const text = mb.signature ? `${o.body}\n\n${mb.signature}` : o.body; const html = toHtmlBody(text);
  const { messageId } = await sendMail(mb, { to, subject: o.subject, text, html, headers: { 'List-Unsubscribe': `<mailto:${mb.email}?subject=remove>` } });
  const lead = leadFor(ws, to); const id = insert('ul_messages', { workspace_id: ws, lead_id: lead.id, mailbox_id: mb.id, direction: 'out', message_id: messageId, subject: o.subject, body_text: text, body_html: html, from_addr: mb.email, to_addr: to, sent_at: nowIso(), is_read: 1 });
  run('UPDATE ul_mailboxes SET last_sent_at = ? WHERE id = ?', nowIso(), mb.id); return { message_id: messageId, id, to };
}
/** Workflows that start on a reply. */
export function replied(original, mail, category) {
  const loamWs = loamWorkspaceOf(original.workspace_id);
  void import('./services/workflows.ts').then((w) => w.fireEmailReplyTriggers(loamWs, { campaign_id: original.campaign_id ? `ul_${original.campaign_id}` : null, email: mail.from, from: mail.from, subject: mail.subject, text: mail.text, body: mail.text, category })).catch((e) => console.error('[growth] reply workflow', e));
}
