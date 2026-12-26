// Finding suppliers near a job, and finding work to bid. Public sources only, searched when the user asks (or once a day when
// switched on). What is sent out is the search itself: a trade, a place, or nothing. Never a project name or a price.
import { Router } from 'express';
import { one, all, insert, update, run, found, bad, getSetting, setSetting } from '../db.js';
import { nexus } from '../lib/nexus.js';
import { decrypt } from '../lib/security.js';
import { getPage, siteContacts, toText, decode } from '../lib/web.js';

export const find = Router();
const h = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).then((out) => { if (out !== undefined && !res.headersSent) res.json(out); }).catch(next);
const UA = { 'user-agent': 'estimating-desktop/1.0' };
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
async function ask(url, init, who) {
  let r; for (let go = 0; go < 3; go++) { if (go) await new Promise((x) => setTimeout(x, 6000)); try { r = await fetch(url, { ...init, headers: { ...UA, ...init?.headers }, signal: AbortSignal.timeout(60_000) }); } catch { throw bad(`${who} did not answer. Try again in a minute`); } if (![429, 502, 503, 504].includes(r.status)) break; }
  if (!r.ok) throw bad([429, 502, 503, 504].includes(r.status) ? `${who} is busy right now. Try again in a few minutes` : `${who} answered with error ${r.status}`);
  return r.json();
}

// ---------- Suppliers ----------
/** Which shops count for a trade on the map, by kind and by the words in their names. */
export const TRADES = {
  Electrical: ['electrical|lighting', 'electric(al)? (supply|supplies|distribut|wholesale)|graybar|rexel|\\bced\\b|consolidated electrical|wesco|city electric|elliott electric|crescent electric|platt electric|lighting'],
  Insulation: ['insulation', 'insulation|service partners|idi distributors|l&w supply|foundation building|\\bfbm\\b|gypsum|\\bgms\\b'],
  Plumbing: ['bathroom_furnishing|plumbing', 'plumbing (supply|supplies)|ferguson|winsupply|hajoca|pipe (and|&) supply'],
  HVAC: ['hvac', 'hvac|johnstone|united refrigeration|baker distributing|\\bac supply|air conditioning supply|sheet metal'],
  Drywall: ['building_materials', 'gypsum|drywall|l&w supply|foundation building|\\bgms\\b|building (supply|materials|products)'],
  Roofing: ['roofing', 'roofing (supply|materials)|abc supply|beacon|srs distribution|gulfeagle'],
  Lumber: ['timber|wood|building_materials', 'lumber|84 lumber|builders firstsource|building (supply|materials)'],
  'Paint and coatings': ['paint', 'sherwin|benjamin moore|ppg|paint'],
  Fasteners: ['hardware|tools', 'fastenal|grainger|hilti|white cap|fastener|bolt (and|&) supply'],
};
const KM = 1.609344;
const distance = (a, b, c, d) => { const r = Math.PI / 180; const x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 3958.8 * 2 * Math.asin(Math.sqrt(x)); };
export function fromMap(elements, lat, lon) {
  const seen = new Set();
  return elements.map((e) => { const t = e.tags || {}; const at = e.center || e; return { company: t.name || t.brand, phone: t['contact:phone'] || t.phone || '', website: t['contact:website'] || t.website || '', email: t['contact:email'] || t.email || '',
    location: [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city'], t['addr:state']].filter(Boolean).join(', '), miles: Math.round(distance(lat, lon, at.lat, at.lon)) }; })
    .filter((s) => s.company && Number.isFinite(s.miles)).sort((a, b) => a.miles - b.miles).filter((s) => { const k = `${s.company.toLowerCase()}|${s.location || s.miles}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
async function place(q) {
  const hit = (await ask(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`, {}, 'The map service'))[0];
  if (!hit) throw bad(`"${q}" was not found on the map. Try a city and state, such as Franklin, TN`);
  return { lat: Number(hit.lat), lon: Number(hit.lon), name: hit.display_name };
}
find.get('/finder', h(() => ({ trades: Object.keys(TRADES), google: !!getSetting('places_key', '') })));
find.post('/finder/search', h(async (req) => {
  const where = String(req.body.where || '').trim(); const miles = Math.min(60, Math.max(5, Number(req.body.miles) || 25)); const trade = String(req.body.trade || '');
  if (!where) throw bad('Enter a city and state'); if (!Object.hasOwn(TRADES, trade)) throw bad('Choose a trade');
  const at = await place(where); const m = Math.round(miles * KM * 1000); let list; let source;
  const key = decrypt(getSetting('places_key', ''));
  if (key && req.body.source === 'google') {
    const r = await ask('https://places.googleapis.com/v1/places:searchText', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri,places.location' },
      body: JSON.stringify({ textQuery: `${trade} supply distributor`, maxResultCount: 20, locationBias: { circle: { center: { latitude: at.lat, longitude: at.lon }, radius: Math.min(50_000, m) } } }) }, 'Google Places');
    list = (r.places || []).map((p) => ({ company: p.displayName?.text, phone: p.nationalPhoneNumber || '', website: p.websiteUri || '', email: '', location: p.formattedAddress || '', miles: Math.round(distance(at.lat, at.lon, p.location.latitude, p.location.longitude)) })).sort((a, b) => a.miles - b.miles);
    source = 'Google Places';
  } else {
    const [shop, words] = TRADES[trade]; const dLat = miles / 69; const dLon = dLat / Math.cos(at.lat * Math.PI / 180); const box = [at.lat - dLat, at.lon - dLon, at.lat + dLat, at.lon + dLon].map((n) => n.toFixed(4)).join(',');
    // The server is asked for trade shops only; names are compared here, because it is slow at that.
    const q = `[out:json][timeout:40][bbox:${box}];(nwr["shop"~"^(${shop}|trade|wholesale|building_materials|hardware|tools)$"]["name"];nwr["trade"]["name"];nwr["wholesale"]["name"];);out center tags 900;`;
    const r = await ask('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(q)}` }, 'The map service');
    if (r.remark && !r.elements?.length) throw bad('The map service is busy. Try again in a minute, or with fewer miles');
    const kind = new RegExp(`^(${shop})$`); const named = new RegExp(words, 'i'); r.elements = (r.elements || []).filter((x) => (kind.test(x.tags?.shop || '') && x.tags.shop !== 'building_materials') || named.test(x.tags?.name || '') || named.test(x.tags?.trade || '') || named.test(x.tags?.wholesale || ''));
    list = fromMap(r.elements, at.lat, at.lon).filter((s) => s.miles <= miles); source = 'OpenStreetMap contributors';
  }
  const known = new Set(all('SELECT company FROM suppliers').map((s) => s.company.toLowerCase()));
  return { place: at.name, source, list: list.slice(0, 60).map((s) => ({ ...s, known: known.has(s.company.toLowerCase()) })) };
}));
/** Looks on the company's own website for the addresses it publishes. */
find.post('/finder/contacts', h(async (req) => {
  const site = String(req.body.website || '').trim(); if (!site) throw bad('This company has no website on the map');
  try { return await siteContacts(site); } catch (e) { throw bad(e.message); }
}));

// ---------- Work to bid ----------
const DEFAULT = { words: [], places: [], naics: [], min_days: 5, min_value: 0, sam: true, nyc: true, feeds: [], daily: false };
export const profile = () => ({ ...DEFAULT, ...getSetting('hunt', {}) });
const has = (text, word) => new RegExp(`(^|[^a-z0-9])${word.toLowerCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text.toLowerCase());

/** 0 to 100, with the reason for every point, so the order of the list can be checked. */
export function scoreOf(o, p = profile(), today = localDay()) {
  const why = []; let score = 0; const add = (n, t) => { score += n; why.push([n, t]); };
  const text = `${o.title} ${o.scope}`; const hits = p.words.filter((w) => w.trim() && has(text, w));
  if (!p.words.length) add(20, 'No trade words set yet'); else if (hits.length) add(Math.min(45, 30 + hits.length * 5) + (hits.some((w) => has(o.title, w)) ? 5 : 0), `Mentions ${hits.slice(0, 4).join(', ')}`); else add(0, 'None of your trade words');
  if (!p.places.length) add(10, 'No service area set yet'); else if (!o.location) add(8, 'Location not given'); else if (p.places.some((x) => has(o.location, x))) add(20, 'In your area'); else add(0, 'Outside your area');
  const days = o.due ? Math.round((Date.parse(o.due) - Date.parse(today)) / 86_400_000) : null;
  if (days === null) add(7, 'No due date given'); else if (days < 0) add(0, 'Already due'); else if (days >= p.min_days) add(15, `${days} days to bid`); else add(4, `Only ${days} day${days === 1 ? '' : 's'} to bid`);
  if (!o.value) add(4, 'Value not given'); else if (o.value >= p.min_value) add(8, 'Big enough'); else add(0, 'Smaller than you want');
  if (o.contact || o.url) add(o.contact ? 7 : 4, o.contact ? 'Has a contact' : 'Has a listing to open');
  return { score: Math.min(100, score), why };
}
export function rescore(id) { const o = one('SELECT * FROM opportunities WHERE id = ?', id); if (o) { const s = scoreOf(o); run('UPDATE opportunities SET score = ?, why = ? WHERE id = ?', s.score, JSON.stringify(s.why), id); } }

const us = (iso) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const SOURCES = {
  async sam(p) {
    const key = decrypt(getSetting('sam_key', ''));
    if (!key) return { note: 'Needs a free key from SAM.gov. Add it on the Connections page', rows: [] };
    const rows = []; const states = p.places.filter((x) => /^[A-Z]{2}$/.test(x)); const codes = p.naics.length ? p.naics : [''];
    for (const st of states.length ? states.slice(0, 5) : ['']) for (const code of codes.slice(0, 5)) {
      const q = new URLSearchParams({ api_key: key, limit: '200', postedFrom: us(new Date(Date.now() - 45 * 86_400_000).toISOString()), postedTo: us(new Date().toISOString()), ptype: 'o,k,p', ...(code ? { ncode: code } : {}), ...(st ? { state: st } : {}) });
      const r = await ask(`https://api.sam.gov/opportunities/v2/search?${q}`, {}, 'SAM.gov');
      for (const o of r.opportunitiesData || []) { const c = (o.pointOfContact || [])[0]; const pl = o.placeOfPerformance || {}; rows.push({ ext_id: `sam:${o.noticeId}`, title: o.title, owner: String(o.fullParentPathName || '').split('.').slice(0, 2).join(', '), location: [pl.city?.name, pl.state?.code].filter(Boolean).join(', '), scope: [o.type, o.naicsCode && `NAICS ${o.naicsCode}`, o.solicitationNumber].filter(Boolean).join(' · '), due: String(o.responseDeadLine || '').slice(0, 10), contact: c ? [c.fullName, c.email, c.phone].filter(Boolean).join(' · ') : '', url: o.uiLink || '', source: 'SAM.gov' }); }
    }
    return { rows };
  },
  async nyc(p) {
    if (p.places.length && !p.places.some((x) => has('New York, NY', x))) return { note: 'Lists New York City only, which is not in your area', rows: [] };
    const where = `type_of_notice_description='Solicitation' AND category_description like 'Construction%' AND due_date > '${localDay()}'`;
    const r = await ask(`https://data.cityofnewyork.us/resource/dg92-zbpx.json?$limit=200&$order=start_date DESC&$where=${encodeURIComponent(where)}`, {}, 'The City Record');
    return { rows: r.map((o) => ({ ext_id: `nyc:${o.request_id}`, title: o.short_title, owner: o.agency_name, location: 'New York, NY', scope: toText(o.additional_description_1 || '', 1500), due: String(o.due_date || '').slice(0, 10), contact: [o.contact_name, o.email, o.contact_phone].filter(Boolean).join(' · '), url: `https://a856-cityrecord.nyc.gov/RequestDetail/${o.request_id}`, source: 'NYC City Record' })) };
  },
};
/** RSS or Atom, as most bid boards offer for a saved search. */
export function readFeed(xml, url) {
  const tag = (s, t) => { const m = s.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`, 'i')); return m ? decode(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : ''; };
  return [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].slice(0, 200).map(([s]) => { const link = tag(s, 'link') || decode(s.match(/<link\b[^>]*href=["']([^"']+)["']/i)?.[1] || ''); const id = tag(s, 'guid') || tag(s, 'id') || link || tag(s, 'title');
    return { ext_id: `feed:${id}`.slice(0, 500), title: toText(tag(s, 'title'), 300), scope: toText(tag(s, 'description') || tag(s, 'summary') || tag(s, 'content'), 1500), location: '', due: '', owner: '', contact: '', url: /^https?:\/\//.test(link) ? link : '', source: new URL(url).hostname.replace(/^www\./, '') }; }).filter((o) => o.title);
}
let hunting = false;
export async function hunt() {
  if (hunting) throw bad('A search is already running'); hunting = true;
  try {
    const p = profile(); const report = []; let added = 0; const today = localDay();
    const jobs = [...(p.sam ? [['SAM.gov', () => SOURCES.sam(p)]] : []), ...(p.nyc ? [['NYC City Record', () => SOURCES.nyc(p)]] : []), ...p.feeds.map((f) => [new URL(f).hostname, async () => { const x = await getPage(f); const rows = readFeed(x.text, f); return { rows, note: rows.length ? undefined : 'This address is not a feed' }; }])];
    for (const [name, get] of jobs) {
      let r; try { r = await get(); } catch (e) { report.push({ name, ok: false, note: e.message, matches: 0, added: 0 }); continue; }
      let matches = 0; let mine = 0;
      for (const o of r.rows) {
        if (o.due && o.due < today) continue;
        if (p.words.length && !p.words.some((w) => w.trim() && has(`${o.title} ${o.scope}`, w))) continue;
        matches++;
        if (one('SELECT 1 x FROM opportunities WHERE ext_id = ? OR (title = ? COLLATE NOCASE AND due = ?)', o.ext_id, toText(o.title, 300), o.due)) continue;
        const s = scoreOf(o, p, today); insert('opportunities', { ...o, title: toText(o.title, 300), score: s.score, why: JSON.stringify(s.why) }); mine++;
      }
      added += mine; report.push({ name, ok: !r.note, note: r.note || '', matches, added: mine });
    }
    const out = { at: new Date().toISOString(), added, report }; setSetting('hunt_last', out); return out;
  } finally { hunting = false; }
}
export function dailyHunt() { const p = profile(); const last = getSetting('hunt_last', null); if (p.daily && new Date().getHours() >= 6 && (!last || localDay() !== new Date(last.at).toLocaleDateString('en-CA'))) hunt().catch((e) => console.error('[desk] find work', e.message)); }
find.get('/hunt', h(() => ({ profile: profile(), last: getSetting('hunt_last', null), has_sam_key: !!getSetting('sam_key', '') })));
find.put('/hunt', h((req) => {
  const b = req.body; const list = (v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[,\n]/)).map((s) => String(s).trim()).filter(Boolean))].slice(0, 40);
  const p = { ...profile() };
  for (const k of ['words', 'places', 'naics', 'feeds']) if (k in b) p[k] = list(b[k]);
  p.places = p.places.map((x) => (/^[a-z]{2}$/i.test(x) ? x.toUpperCase() : x));
  if (p.naics.some((n) => !/^\d{2,6}$/.test(n))) throw bad('NAICS codes are 2 to 6 digits, for example 238210 for electrical');
  for (const f of p.feeds) { try { if (!/^https?:$/.test(new URL(f).protocol)) throw 0; } catch { throw bad(`"${f}" is not a web address`); } }
  for (const k of ['sam', 'nyc', 'daily']) if (k in b) p[k] = !!b[k];
  for (const k of ['min_days', 'min_value']) if (k in b) p[k] = Math.max(0, Number(b[k]) || 0);
  setSetting('hunt', p); for (const o of all('SELECT id FROM opportunities')) rescore(o.id); return p;
}));
find.post('/hunt/run', h(() => hunt()));

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Reads a pasted invitation email. Only what it finds in the text; the rest stays empty for the person to fill in. */
export function readInvite(text, today = localDay()) {
  const t = String(text).replace(/\r/g, ''); const line = (re) => t.match(re)?.[1]?.trim().slice(0, 200) ?? '';
  const day = (s) => { let m = s.match(/(\d{4})-(\d\d)-(\d\d)/); if (m) return m[0]; m = s.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/); let y; let mo; let d;
    if (m) { mo = +m[1]; d = +m[2]; y = m[3] && +m[3]; } else { m = s.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/g)?.map((x) => x.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/)).find((x) => MONTHS.includes(x[1].slice(0, 3).toLowerCase())); if (!m) return ''; mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1; d = +m[2]; y = m[3] && +m[3]; }
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return ''; const p = (n) => String(n).padStart(2, '0'); if (y && y < 100) y += 2000;
    if (!y) { y = +today.slice(0, 4); if (`${y}-${p(mo)}-${p(d)}` < today) y++; } return `${y}-${p(mo)}-${p(d)}`; };
  const due = t.split('\n').find((l) => /\b(due|deadline|bid date|closing)\b/i.test(l) && day(l)) ?? '';
  return { title: line(/^\s*(?:project(?: name)?|job|subject|re)\s*:\s*(.+)$/im).replace(/^(re|fw|fwd):\s*/i, ''), gc: line(/^\s*(?:general contractor|gc|company|contractor)\s*:\s*(.+)$/im), location: line(/^\s*(?:location|address|project address|city)\s*:\s*(.+)$/im), scope: line(/^\s*(?:scope|trade|bid package|trades)\s*:\s*(.+)$/im),
    due: day(due), contact: [...new Set(t.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) || [])][0] ?? '', url: t.match(/https?:\/\/[^\s<>"]+/)?.[0].replace(/[).,]+$/, '') ?? '', notes: t.trim().slice(0, 4000) };
}
find.post('/opportunities/read', h((req) => { if (!String(req.body.text || '').trim()) throw bad('Paste the invitation first'); return readInvite(req.body.text); }));
/** "Bid" makes the project in Nexus, once. */
find.post('/opportunities/:id/project', h(async (req) => {
  const o = found(one('SELECT * FROM opportunities WHERE id = ?', req.params.id), 'Opportunity');
  if (o.nexus_id) { const p = await nexus(`/projects/${o.nexus_id}`).catch(() => null); if (p) return { project_id: p.id, existing: true }; }
  const p = await nexus('/projects', { method: 'POST', json: { name: o.title, client: o.gc || o.owner, location: o.location, bid_due: o.due } });
  if (o.notes || o.url || o.scope) await nexus(`/projects/${p.id}`, { method: 'PATCH', json: { notes: [o.scope, o.contact, o.url, o.notes].filter(Boolean).join('\n\n').slice(0, 8000) } });
  update('opportunities', o.id, { status: 'Bidding', nexus_id: p.id }, ['status', 'nexus_id']);
  return { project_id: p.id };
}));
