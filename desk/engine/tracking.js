// Opens and clicks on campaign emails, from Loam (server/outreach/engine/tracking.js). Only with a public address, and only
// when the campaign has it switched on. A click goes to the address saved with the email, never to one given in the link.
import { one, run, nowIso } from '../db.js';
import { escapeHtml } from '../lib/template.js';
import { base } from '../lib/links.js';

const URLS = /https?:\/\/[^\s<]+/g;
export function trackedHtml(text, track) {
  const links = [];
  const html = escapeHtml(text).replace(URLS, (m) => {
    // Punctuation after a link belongs to the sentence.
    const url = m.replace(/(?:&quot;|&#39;|[.,;:!?)])+$/, ''); const rest = m.slice(url.length);
    links.push(url.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'));
    return `<a href="${base()}/l/${track}/${links.length - 1}">${url}</a>${rest}`;
  }).replace(/\r?\n/g, '<br>');
  return { links, html: `${html}<img src="${base()}/o/${track}.gif" width="1" height="1" alt="">` };
}
export function recordOpen(track) { run('UPDATE messages SET opens = opens + 1, opened_at = COALESCE(opened_at, ?) WHERE track = ?', nowIso(), track); }
export function recordClick(track, n) {
  const m = one('SELECT id, links FROM messages WHERE track = ?', track);
  const url = m && JSON.parse(m.links)[n];
  if (!url || !/^https?:\/\//.test(url)) return null;
  run('UPDATE messages SET clicks = clicks + 1, clicked_at = COALESCE(clicked_at, ?) WHERE id = ?', nowIso(), m.id);
  return url;
}