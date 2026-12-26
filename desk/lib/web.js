// Reads public web pages for company contact details. From Loam (server/lib/fetcher.ts and html.ts), cut to what is needed.
// Addresses on this computer or network are refused at every redirect, and size and time are capped.
import dns from 'node:dns/promises';
import net from 'node:net';

const UA = 'Mozilla/5.0 (compatible; estimating-desktop/1.0)';
function isPrivate(ip) {
  if (net.isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; }
  const v = ip.toLowerCase(); return v.startsWith('::ffff:') ? isPrivate(v.slice(7)) : v === '::1' || v === '::' || /^(fc|fd|fe8|fe9|fea|feb)/.test(v);
}
async function assertPublic(url) {
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https addresses can be read');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.localhost$|\.internal$|\.local$/.test(host)) throw new Error('That address is on this network');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => { throw new Error(`${host} does not exist`); })).map((a) => a.address);
  if (ips.some(isPrivate)) throw new Error('That address is on this network');
}
export async function getPage(raw, { max = 2_000_000, timeout = 15_000 } = {}) {
  let url = new URL(raw);
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(url);
    let res;
    try { res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml,text/xml,*/*' }, redirect: 'manual', signal: AbortSignal.timeout(timeout) }); } catch (e) { throw new Error(`${url.hostname} did not answer${e.name === 'TimeoutError' ? ' in time' : ''}`); }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), url); continue; }
    if (!res.ok) throw new Error(`${url.hostname} answered with error ${res.status}`);
    const parts = []; let size = 0;
    for await (const c of res.body) { parts.push(c); size += c.length; if (size > max) break; }
    return { url: url.href, text: new TextDecoder().decode(Buffer.concat(parts)) };
  }
  throw new Error('Too many redirects');
}

export const decode = (s) => String(s).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ''; } }).replace(/&#x([0-9a-f]+);/gi, (_, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return ''; } }).replace(/&amp;/g, '&');
export const toText = (html, max = 60_000) => decode(String(html).replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[^\S\n]+/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f]/g, "'").replace(/\s*\n\s*/g, '\n').trim().slice(0, max);

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g;
const NOT_EMAIL = /\.(png|jpe?g|gif|webp|svg|css|js)$|example\.(com|org)|sentry|wixpress|@2x|domain\.com|yourdomain|@email\.com$/i;
/** Emails and phone numbers a page shows, and its links. */
export function readPage(html, url) {
  const mailtos = [...html.matchAll(/mailto:([^"'?\s>]+)/gi)].map((m) => { try { return decodeURIComponent(m[1]); } catch { return m[1]; } });
  const text = toText(html);
  const emails = [...new Set([...mailtos, ...(text.match(EMAIL_RE) || [])].map((e) => e.toLowerCase().replace(/[.,;:]+$/, '')))].filter((e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e) && !NOT_EMAIL.test(e));
  const tels = [...html.matchAll(/href=["']tel:([^"']+)["']/gi)].map((m) => decode(m[1]));
  const phones = [...new Set([...tels, ...(text.match(/\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/g) || [])])].filter((p) => p.replace(/\D/g, '').length >= 10);
  const links = [...html.matchAll(/<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 500).flatMap((m) => { try { return [{ href: new URL(decode(m[1]), url).href, text: toText(m[2], 100) }]; } catch { return []; } });
  return { emails, phones, links };
}
const RANK = [/^(quotes?|rfq|bids?|estimating|quotations?)/, /^(sales|inside\.?sales|orders?)/, /^(info|contact|office|hello|customerservice)/];
/** The contact details a company publishes on its own site: the front page and its contact page. */
export async function siteContacts(website) {
  const start = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
  const home = await getPage(start.href); const a = readPage(home.text, home.url); const host = new URL(home.url).hostname.replace(/^www\./, '');
  const pages = [...new Set(a.links.filter((l) => { const u = new URL(l.href); return u.hostname.replace(/^www\./, '') === host && (/contact|locations?|branch/i.test(u.pathname) || /contact/i.test(l.text)); }).map((l) => l.href.split('#')[0]))].slice(0, 2);
  const emails = [...a.emails]; const phones = [...a.phones]; let source = a.emails.length ? home.url : '';
  for (const p of pages) { try { const r = await getPage(p); const b = readPage(r.text, r.url); if (b.emails.length && !source) source = r.url; emails.push(...b.emails); phones.push(...b.phones); } catch { /* the front page may be enough */ } }
  const own = (e) => (e.split('@')[1].endsWith(host.split('.').slice(-2).join('.')) ? 0 : 10);
  const rank = (e) => { const i = RANK.findIndex((r) => r.test(e)); return own(e) + (i < 0 ? 3 : i); };
  return { emails: [...new Set(emails)].sort((x, y) => rank(x) - rank(y)).slice(0, 8), phones: [...new Set(phones)].slice(0, 4), source };
}