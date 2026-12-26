// What a quote request says: default emails, the values behind {{variables}}, and the material list.
import crypto from 'node:crypto';
import { all, one, insert, json, getSetting } from '../db.js';
import { ensurePortal, portalLink, publicUrl } from './links.js';

export const DEFAULT_RULES = {
  stop_on_reply: true, stop_on_no_bid: true, pause_on_ooo: true, ooo_days: 3, stop_on_bounce: true, bounce_limit_pct: 5,
  trade_quotes: false, trade_quotes_n: 3, stop_on_bid_date: true, call_task: true,
};
export const rulesOf = (c) => ({ ...DEFAULT_RULES, ...json(c.rules, {}) });

export const newVariant = (subject = '', body = '') => ({ id: crypto.randomBytes(4).toString('hex'), subject, body, weight: 1, enabled: true });

const FIRST = `Hi {{first_name|there}},

{{our_company}} is bidding {{project_name}}{{project_in_location}}. Our bid date is {{bid_date}}.

We'd like {{company|your team}} to quote {{package}}{{spec_note}}:

{{material_list}}
{{plans_note}}{{quote_note}}
Please include unit pricing, lead times, freight to the jobsite and any exclusions or approved equals. Quotes are due {{quote_due}}.

Thanks,`;
const SECOND = `Hi {{first_name|there}},

Following up on our quote request for {{package}} on {{project_name}}. Quotes are due {{quote_due}}, and our bid date is {{bid_date}}.

If anything on the list is unclear, just reply and I'll answer.

Thanks,`;
const THIRD = `Hi {{first_name|there}},

Last call on {{project_name}}: we're comparing quotes for {{package}} now. Even budget pricing from {{company|your team}} helps us. If you're not quoting this one, a quick "no bid" is fine too.

Thanks,`;

export function ensureCampaign(projectId) {
  const existing = one('SELECT * FROM campaigns WHERE project_id = ?', projectId);
  if (existing) return existing;
  const id = insert('campaigns', { project_id: projectId });
  const step = (position, delay_days, ...v) => insert('campaign_steps', { campaign_id: id, position, delay_days, variants: JSON.stringify(v) });
  step(0, 0, newVariant('Quote request: {{package}} for {{project_name}}', FIRST));
  step(1, 2, newVariant('', SECOND));
  step(2, 3, newVariant('', THIRD));
  return one('SELECT * FROM campaigns WHERE id = ?', id);
}

export const stepsOf = (campaignId) => all('SELECT * FROM campaign_steps WHERE campaign_id = ? ORDER BY position', campaignId).map((s) => ({ ...s, variants: json(s.variants, []) }));
export const itemsOf = (packageId) => all('SELECT * FROM items WHERE package_id = ? ORDER BY sort, id', packageId);

const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
/** 2026-12-18 -> Fri, Dec 18. Dates have no time zone, so noon UTC keeps the day right everywhere. */
export const niceDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${d}T12:00:00Z`)) : '');

export const VARIABLES = ['first_name', 'last_name', 'company', 'title', 'package', 'spec_section', 'spec_note', 'material_list', 'quote_due',
  'project_name', 'project_location', 'project_in_location', 'bid_date', 'our_company', 'sender_name', 'plans_url', 'plans_note', 'quote_link', 'quote_note'];

export function varsFor({ supplier, pkg, project, campaign, mailbox }) {
  const co = getSetting('company', {});
  // The supplier's own page for this project, where prices can be typed in. Only when it can be opened from outside.
  const quoteLink = publicUrl() && supplier.id ? portalLink(ensurePortal({ project_id: project.id, kind: 'supplier', party: supplier.company, email: supplier.email, supplier_id: supplier.id })) : '';
  return {
    first_name: supplier.first_name, last_name: supplier.last_name, company: supplier.company, title: supplier.title,
    package: pkg.name, spec_section: pkg.spec_section, spec_note: pkg.spec_section ? ` (spec section ${pkg.spec_section})` : '',
    material_list: itemsOf(pkg.id).map((i) => `- ${i.description}: ${num(i.qty)} ${i.unit}`).join('\n'),
    quote_due: niceDate(pkg.quote_due), project_name: project.name, project_location: project.location,
    project_in_location: project.location ? ` in ${project.location}` : '', bid_date: niceDate(project.bid_due),
    our_company: co.name || '', sender_name: mailbox?.from_name || co.sender || '',
    plans_url: campaign.plans_url, plans_note: campaign.plans_url ? `\nDrawings and specs are here: ${campaign.plans_url}\n` : '',
    quote_link: quoteLink, quote_note: quoteLink ? `\nYou can also type your prices in here: ${quoteLink}\n` : '',
  };
}

/** The last line of every campaign email. Suppliers who answer "remove" are never written to again. */
export const FOOTER = 'If you\'d rather not get quote requests from us, reply with "remove".';

export function signatureFor(mailbox) {
  if (mailbox?.signature?.trim()) return mailbox.signature.trim();
  const co = getSetting('company', {});
  return [mailbox?.from_name || co.sender, [co.title, co.name].filter(Boolean).join(' | '), co.phone, co.address].filter(Boolean).join('\n');
}

const cell = (v) => {
  const s = String(v ?? '');
  // A leading = + - @ would run as a formula when the supplier opens the file in Excel.
  return `"${(/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
export const toCsv = (rows) => `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
export const listCsv = (pkg) => toCsv([['Item', 'Description', 'Quantity', 'Unit', 'Unit price', 'Notes'], ...itemsOf(pkg.id).map((i, n) => [n + 1, i.description, i.qty, i.unit, '', ''])]);
export const safeName = (s) => String(s).replace(/[^\p{L}\p{N}_ .()-]+/gu, '_').slice(0, 120).trim() || 'file';
