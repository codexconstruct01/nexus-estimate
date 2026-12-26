// Email templating: {{variable|fallback}}, {spin|tax} and tracking injection.
import { config } from '../config.js';
import { signId } from './security.js';
import { hooks } from '../../nexus.js';

export function leadVars(lead) {
  const custom = typeof lead.custom === 'string' ? safeJson(lead.custom) : (lead.custom || {});
  return {
    email: lead.email, first_name: lead.first_name, last_name: lead.last_name,
    full_name: [lead.first_name, lead.last_name].filter(Boolean).join(' '),
    company: lead.company, company_name: lead.company, title: lead.title, website: lead.website,
    linkedin: lead.linkedin, phone: lead.phone, location: lead.location, ...custom,
  };
}

const safeJson = s => { try { return JSON.parse(s); } catch { return {}; } };

export function renderVars(text, vars) {
  return String(text || '').replace(/\{\{\s*([\w.-]+)\s*(?:\|([^}]*))?\}\}/g, (_, name, fallback) => {
    const v = vars[name] ?? vars[name.toLowerCase()];
    return v != null && v !== '' ? String(v) : (fallback ?? '').trim();
  });
}

// Innermost-first so nested spintax like {Hi {there|friend}|Hello} works.
export function spin(text, rand = Math.random) {
  let out = String(text || '');
  const re = /\{([^{}]*\|[^{}]*)\}/;
  for (let guard = 0; guard < 200 && re.test(out); guard++) {
    out = out.replace(re, (_, body) => { const opts = body.split('|'); return opts[Math.floor(rand() * opts.length)]; });
  }
  return out;
}

export const render = (text, vars) => spin(renderVars(text, vars));

export function pickVariant(variants, rand = Math.random) {
  const live = variants.filter(v => v.enabled !== false);
  if (!live.length) return null;
  const total = live.reduce((s, v) => s + (Number(v.weight) || 1), 0);
  let r = rand() * total;
  for (const v of live) { r -= Number(v.weight) || 1; if (r <= 0) return v; }
  return live[live.length - 1];
}

export const textToHtml = t => escapeHtml(t).replace(/\r?\n/g, '<br>');
export const htmlToText = h => String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n')
  .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
export const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Body is authored as HTML-ish text; plain newlines become <br>.
export function toHtmlBody(body) {
  return /<(p|div|br|a|ul|ol|table)\b/i.test(body) ? body : textToHtml(body).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
}

export function addTracking(html, trackingId, { opens, clicks, unsubscribe }) {
  let out = html;
  // Without a public web address nobody could open these links, so nothing is tracked and people are asked to reply instead.
  const live = hooks.isPublic();
  if (clicks && live) {
    out = out.replace(/href="(https?:\/\/[^"]+)"/gi, (_, url) =>
      `href="${config.publicUrl}/t/c/${trackingId}?u=${encodeURIComponent(url)}"`);
  }
  if (unsubscribe) {
    const us = hooks.sender();
    out += `<br><br><span style="font-size:11px;color:#888">If you'd rather not hear from me, ${live ? `<a href="${config.publicUrl}/u/${signId(trackingId)}">unsubscribe here</a>` : 'reply with "remove me"'}.${us ? `<br>${escapeHtml(us)}` : ''}</span>`;
  }
  if (opens && live) out += `<img src="${config.publicUrl}/t/o/${trackingId}.gif" width="1" height="1" alt="" style="display:none">`;
  return out;
}

const SPAM_WORDS = ['100% free', 'act now', 'apply now', 'buy now', 'cash bonus', 'click here', 'congratulations',
  'credit card', 'dear friend', 'double your', 'earn money', 'exclusive deal', 'free gift', 'free trial', 'guarantee',
  'increase sales', 'limited time', 'lowest price', 'make money', 'no cost', 'no obligation', 'risk-free', 'urgent',
  'winner', 'you have been selected', 'once in a lifetime', 'cheap', 'discount', 'save big', 'order now', 'special promotion',
  'this is not spam', 'unsubscribe', '$$$', 'instant', 'miracle', 'amazing offer'];

// Quick copy linter used by the sequence editor.
export function spamCheck(subject = '', body = '') {
  const text = `${subject}\n${htmlToText(body)}`;
  const lower = text.toLowerCase();
  const hits = SPAM_WORDS.filter(w => lower.includes(w));
  const links = (body.match(/https?:\/\//g) || []).length;
  const words = text.split(/\s+/).filter(Boolean).length;
  const caps = (subject.match(/[A-Z]/g) || []).length / Math.max(1, subject.replace(/\s/g, '').length);
  const issues = [];
  if (hits.length) issues.push(`Spam trigger words: ${hits.join(', ')}`);
  if (links > 2) issues.push(`${links} links - keep cold emails to 0-1 links`);
  if (words > 180) issues.push(`${words} words - shorter emails (50-125 words) get more replies`);
  if (caps > 0.4 && subject.length > 4) issues.push('Subject line is mostly capital letters');
  if (/!{2,}/.test(text)) issues.push('Multiple exclamation marks');
  if (subject.length > 60) issues.push('Subject longer than 60 characters');
  const score = Math.max(0, 100 - hits.length * 12 - Math.max(0, links - 1) * 10 - (words > 180 ? 10 : 0) - issues.length * 3);
  return { score, words, links, spam_words: hits, issues };
}
