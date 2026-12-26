// Between Growth and the rest of Nexus: suppliers and clients go into a table to be completed, rows come back, and both can
// be put in an email campaign.
import { Router } from 'express';
import { all, one, insert, update, tx, nowIso, getSetting, setSetting, bad, found } from '../db.js';
import { link } from '../lib/growthlink.js';
import { nexus } from '../lib/nexus.js';

export const growth = Router();
const h = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).then((out) => { if (out !== undefined && !res.headersSent) res.json(out); }).catch(next);
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;
const G = () => { if (!link.ready) throw Object.assign(bad('Growth is still starting. Try again in a moment'), { status: 503 }); return link.parts; };

/** What each list looks like as a table. "Nexus ID" ties a row to its record, so it is updated and never added twice. */
const KINDS = {
  suppliers: { table: 'Suppliers', sql: 'SELECT * FROM suppliers', columns: [['Company Name', 'company'], ['Website', 'website', 'url'], ['Email', 'email', 'email'], ['Phone', 'phone'], ['First Name', 'first_name'], ['Last Name', 'last_name'], ['Job Title', 'title'], ['Location', 'location'], ['Supplies', 'trade']] },
  clients: { table: 'Clients', sql: 'SELECT * FROM crm_contacts', columns: [['Full Name', 'name'], ['Company Name', 'company'], ['Email', 'email', 'email'], ['Phone', 'phone'], ['Address', 'address']] },
};
const kindOf = (k) => found(KINDS[k], 'List');

growth.get('/growth/campaigns', h(() => { const g = G(); return g.db.all("SELECT id, name, status FROM ul_campaigns WHERE workspace_id = ? AND status != 'completed' ORDER BY id DESC", g.ul); }));
growth.get('/growth/quote-campaigns', h(async () => {
  const projects = await nexus('/projects'); const name = (id) => projects.find((p) => p.id === id);
  return { projects: projects.map((p) => ({ id: p.id, name: p.name })), campaigns: all('SELECT * FROM campaigns ORDER BY id DESC').filter((c) => name(c.project_id)).map((c) => ({ id: c.id, project_id: c.project_id, project: name(c.project_id).name, due: name(c.project_id).bid_date || '', status: c.status,
    packages: one('SELECT COUNT(*) n FROM packages WHERE project_id = ?', c.project_id).n, suppliers: one('SELECT COUNT(*) n FROM vendors WHERE campaign_id = ?', c.id).n, sent: one("SELECT COUNT(*) n FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.campaign_id = ? AND m.direction = 'out'", c.id).n,
    answered: one("SELECT COUNT(DISTINCT m.vendor_id) n FROM messages m JOIN vendors v ON v.id = m.vendor_id WHERE v.campaign_id = ? AND m.direction = 'in'", c.id).n, quotes: one('SELECT COUNT(*) n FROM quotes q JOIN packages p ON p.id = q.package_id WHERE p.project_id = ?', c.project_id).n })).filter((c) => c.suppliers || c.packages) };
}));

/** Puts a list, or some of it, in its table. Rows already there get new values from Nexus only where Nexus has one. */
growth.post('/growth/to-table', h((req) => {
  const g = G(); const k = kindOf(req.body.kind); const T = g.tables; const key = `growth_table_${req.body.kind}`;
  const ids = Array.isArray(req.body.ids) ? new Set(req.body.ids.map(Number)) : null; const list = all(k.sql).filter((r) => !ids || ids.has(r.id)); if (!list.length) throw bad('There is nobody in this list yet');
  let id = getSetting(key, ''); try { T.getTable(g.w, id); } catch { id = ''; }
  if (!id) { id = T.createTable(g.w, { name: k.table, workbookName: 'From Nexus', entity: req.body.kind === 'suppliers' ? 'companies' : 'people', userId: g.user, columns: [...k.columns.map(([name, , data_type]) => ({ name, data_type: data_type ?? 'text' })), { name: 'Nexus ID', data_type: 'text' }] }).id; setSetting(key, id); }
  const cols = T.listColumns(id); for (const name of [...k.columns.map((c) => c[0]), 'Nexus ID']) if (!cols.some((c) => c.name === name)) T.addColumn(g.w, id, { name });
  const at = T.listColumns(id).find((c) => c.name === 'Nexus ID').id; const there = new Map(); for (let o = 0; ; o += 5000) { const { rows } = T.queryRows(id, { limit: 5000, offset: o }); rows.forEach((r) => there.set(String(r.data[at] ?? ''), r.id)); if (rows.length < 5000) break; }
  const fresh = []; let updated = 0;
  for (const r of list) { const v = Object.fromEntries(k.columns.map(([name, f]) => [name, r[f]]).filter(([, x]) => String(x ?? '').trim())); const row = there.get(String(r.id)); if (row) { T.updateCells(g.w, id, row, v, g.user, { record: false }); updated++; } else fresh.push({ ...v, 'Nexus ID': String(r.id) }); }
  if (fresh.length) T.insertRows(g.w, id, fresh, { byName: true, userId: g.user });
  return { table_id: id, added: fresh.length, updated };
}));

const textOf = (v) => { if (v === null || v === undefined) return ''; if (Array.isArray(v)) return textOf(v[0]); if (typeof v === 'object') return textOf(v.value ?? v.name ?? v.email ?? v.text ?? ''); return String(v).trim(); };
/** Rows of any table become suppliers, clients or contacts of a campaign. A record already in Nexus only gets its gaps filled. */
growth.post('/growth/from-table', h((req) => {
  const g = G(); const b = req.body; const T = g.tables; T.getTable(g.w, b.table_id); const cols = T.listColumns(b.table_id); const idCol = cols.find((c) => c.name === 'Nexus ID')?.id;
  const map = Object.fromEntries(Object.entries(b.map || {}).filter(([, c]) => cols.some((x) => x.id === c))); const ids = (b.row_ids || []).map(String); if (!ids.length) throw bad('Select the rows first'); if (ids.length > 5000) throw bad('Take at most 5,000 rows at a time');
  const rows = []; for (let i = 0; i < ids.length; i += 500) rows.push(...T.queryRows(b.table_id, { rowIds: ids.slice(i, i + 500), limit: 5000 }).rows);
  const own = T.getTable(g.w, b.table_id).id === getSetting(`growth_table_${b.kind}`, '');
  const out = { added: 0, merged: 0, problems: [], to: '/' }; const people = rows.map((r, i) => ({ ...Object.fromEntries(Object.entries(map).map(([f, c]) => [f, textOf(r.data[c])])), _id: own && idCol ? Number(r.data[idCol]) || 0 : 0, _n: i + 1 }));
  if (b.kind === 'campaign') { const r = toCampaign(g, people, b.campaign_id, b.name); return { ...out, ...r }; }
  const k = kindOf(b.kind); const table = b.kind === 'suppliers' ? 'suppliers' : 'crm_contacts'; const fields = k.columns.map((c) => c[1]);
  tx(() => { for (const p of people) {
    const label = p.company || p.name || p.email || `row ${p._n}`; const s = Object.fromEntries(fields.map((f) => [f, (p[f] || '').slice(0, 500)]));
    const old = (p._id && one(`SELECT * FROM ${table} WHERE id = ?`, p._id)) || (s.email && one(`SELECT * FROM ${table} WHERE email = ?`, s.email));
    if (s.email && !EMAIL.test(s.email)) { if (!old) { out.problems.push(`${label}: the email address is not valid`); continue; } s.email = ''; }
    if (old) { const gaps = Object.fromEntries(Object.entries(s).filter(([f, v]) => v && !old[f])); if (Object.keys(gaps).length) update(table, old.id, gaps, fields); out.merged++; continue; }
    if (b.kind === 'suppliers') { if (!s.company) { out.problems.push(`${label}: no company name`); continue; } if (!s.email) { out.problems.push(`${label}: no email address`); continue; } insert('suppliers', { ...s, status: link.blocked(s.email) ? 'do not contact' : 'active' }); }
    else { if (!s.name && !s.company) { out.problems.push(`${label}: no name and no company`); continue; } insert('crm_contacts', { ...s, source: 'From a table', created_at: nowIso() }); }
    out.added++;
  } });
  return { ...out, to: b.kind === 'suppliers' ? '/suppliers' : '/crm' };
}));

const FIRST = [{ subject: 'Electrical work at {{company|your company}}', body: 'Hi {{first_name|there}},\n\n[Write in one or two sentences why you contact {{company|them}} and what you do.]\n\nWould a short call next week make sense?' }, { subject: '', delay_days: 4, body: 'Hi {{first_name|there}},\n\nI wanted to make sure my note reached you. Is there somebody else I should ask?' }];
function toCampaign(g, people, campaignId, name) {
  const ready = people.filter((p) => EMAIL.test(p.email || '')); const problems = people.filter((p) => !EMAIL.test(p.email || '')).map((p) => `${p.company || p.name || `row ${p._n}`}: no valid email address`);
  if (!ready.length) throw bad('None of them has a valid email address');
  const c = campaignId ? found(g.db.one('SELECT id FROM ul_campaigns WHERE id = ? AND workspace_id = ?', campaignId, g.ul), 'Campaign') : g.nexus.draftCampaign(g.w, { name: name || `Campaign ${nowIso().slice(0, 10)}`, steps: FIRST, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const r = g.nexus.enroll(g.w, c.id, ready.map(({ _id, _n, name: full, ...p }) => ({ email: p.email, merge: { ...p, first_name: p.first_name || (full || '').split(' ')[0], last_name: p.last_name || (full || '').split(' ').slice(1).join(' ') } })));
  const WHY = { suppressed: 'on the do-not-contact list', already_enrolled: 'already in this campaign', bounced: 'address bounced', unsubscribed: 'unsubscribed', invalid_email: 'address not valid' };
  for (const [k, n] of Object.entries(r.reasons)) problems.push(`${n} ${WHY[k] ?? k}`);
  return { added: r.enrolled, problems, to: `/campaigns/${c.id}`, campaign_id: c.id };
}
/** Suppliers or clients straight into a new campaign. It starts as a draft: nothing is sent until somebody launches it. */
growth.post('/growth/campaign', h((req) => {
  const g = G(); const k = kindOf(req.body.kind); const ids = Array.isArray(req.body.ids) ? new Set(req.body.ids.map(Number)) : null;
  return toCampaign(g, all(k.sql).filter((r) => (!ids || ids.has(r.id)) && (!r.status || r.status === 'active')).map(({ company, email, phone, first_name, last_name, title, location, website, name, address }, i) => ({ company, email, phone, first_name, last_name, title, website, name, location: location || address, _n: i + 1 })), null, req.body.name || `${k.table} ${nowIso().slice(0, 10)}`);
}));
