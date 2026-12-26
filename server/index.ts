import express, { type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { all, get, run, UPLOAD_DIR } from './db.ts';
import { conditionQuantities, estimate, leveling, qc } from './calc.ts';
import { seedIfEmpty } from './seed.ts';
import { registerTakeoffRoutes } from './takeoff.ts';
import { registerExportRoutes } from './exportXlsx.ts';
import { registerTracerRoutes } from './tracer.ts';

seedIfEmpty();

const app = express();
app.use(express.json({ limit: '2mb' }));

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^(application\/pdf|image\/(png|jpeg|webp))$/.test(file.mimetype)),
});

const id = (req: Request, key = 'id') => Number(req.params[key]);
type Handler = (req: Request, res: Response) => unknown;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  try { const out = fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (e) { next(e); }
};

/** Picks only whitelisted keys from a body for UPDATE statements. */
function patch(table: string, rowId: number, body: Record<string, unknown>, allowed: string[]) {
  const keys = Object.keys(body).filter((k) => allowed.includes(k));
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => body[k]), rowId);
}

// ---------- Dashboard ----------
app.get('/api/dashboard', h(() => {
  const projects = all<Record<string, unknown> & { id: number; status: string }>('SELECT * FROM projects ORDER BY CASE WHEN bid_due = \'\' THEN 1 ELSE 0 END, bid_due');
  const withTotals = projects.map((p) => {
    const est = estimate(p.id);
    const q = qc(p.id);
    const inv = get<{ invited: number; responded: number }>(
      `SELECT COUNT(*) AS invited, SUM(CASE WHEN status IN ('responded','leveled','awarded') THEN 1 ELSE 0 END) AS responded
         FROM invitations WHERE project_id = ?`, p.id);
    return { ...p, total: est?.summary.total ?? 0, qc_score: q?.score ?? 0, invited: inv?.invited ?? 0, responded: inv?.responded ?? 0 };
  });
  const by = (s: string) => withTotals.filter((p) => p.status === s);
  const won = by('won').length; const lost = by('lost').length;
  return {
    projects: withTotals,
    kpis: {
      active: by('bidding').length,
      pipeline_value: withTotals.filter((p) => p.status === 'bidding' || p.status === 'submitted').reduce((t, p) => t + p.total, 0),
      win_rate: won + lost ? Math.round((won / (won + lost)) * 100) : null,
      subs: get<{ n: number }>('SELECT COUNT(*) AS n FROM subs')?.n ?? 0,
      pricing_items: get<{ n: number }>('SELECT COUNT(*) AS n FROM pricing_items')?.n ?? 0,
    },
  };
}));

// ---------- Projects ----------
const PROJECT_FIELDS = ['name', 'client', 'location', 'bid_due', 'status', 'notes', 'overhead_pct', 'profit_pct', 'contingency_pct', 'bond_pct'];
app.get('/api/projects', h(() => all('SELECT * FROM projects ORDER BY created_at DESC')));
app.post('/api/projects', h((req) => {
  const b = req.body;
  if (!b.name) throw Object.assign(new Error('name is required'), { status: 400 });
  const r = run('INSERT INTO projects (name, client, location, bid_due) VALUES (?, ?, ?, ?)', b.name, b.client ?? '', b.location ?? '', b.bid_due ?? '');
  return get('SELECT * FROM projects WHERE id = ?', r.lastInsertRowid);
}));
app.get('/api/projects/:id', h((req, res) => get('SELECT * FROM projects WHERE id = ?', id(req)) ?? res.status(404).json({ error: 'not found' })));
app.patch('/api/projects/:id', h((req) => { patch('projects', id(req), req.body, PROJECT_FIELDS); return get('SELECT * FROM projects WHERE id = ?', id(req)); }));
app.delete('/api/projects/:id', h((req) => { run('DELETE FROM projects WHERE id = ?', id(req)); return { ok: true }; }));

// ---------- Drawings & scale ----------
app.get('/api/projects/:id/drawings', h((req) => all('SELECT * FROM drawings WHERE project_id = ? ORDER BY uploaded_at', id(req))));
app.post('/api/projects/:id/drawings', upload.array('files', 20), h((req) => {
  const files = (req.files as Express.Multer.File[]) ?? [];
  if (!files.length) throw Object.assign(new Error('No file received - attach the drawing in the "files" field'), { status: 400 });
  for (const f of files) run('INSERT INTO drawings (project_id, filename, stored_name, mime) VALUES (?, ?, ?, ?)', id(req), f.originalname, f.filename, f.mimetype);
  return all('SELECT * FROM drawings WHERE project_id = ? ORDER BY uploaded_at', id(req));
}));
app.get('/api/drawings/:id/file', (req, res) => {
  const d = get<{ stored_name: string; mime: string }>('SELECT * FROM drawings WHERE id = ?', id(req));
  if (!d) return res.status(404).end();
  res.type(d.mime).sendFile(path.join(UPLOAD_DIR, d.stored_name));
});
app.delete('/api/drawings/:id', h((req) => {
  const d = get<{ stored_name: string }>('SELECT * FROM drawings WHERE id = ?', id(req));
  if (d) { fs.rmSync(path.join(UPLOAD_DIR, d.stored_name), { force: true }); run('DELETE FROM drawings WHERE id = ?', id(req)); }
  return { ok: true };
}));
// ---------- Takeoff (labels, tags, pages, marks, annotations, viewports, scales, activity, trash) ----------
registerTakeoffRoutes(app);
registerExportRoutes(app);

// ---------- Estimate ----------
const LINE_FIELDS = ['division', 'description', 'condition_id', 'qty', 'unit', 'material_rate', 'labor_rate', 'equipment_rate', 'sub_amount', 'markup_pct', 'price_source', 'sort'];
app.get('/api/projects/:id/estimate', h((req) => estimate(id(req))));
app.post('/api/projects/:id/estimate/lines', h((req) => {
  const b = req.body;
  run(`INSERT INTO estimate_lines (project_id, division, description, condition_id, qty, unit, material_rate, labor_rate, equipment_rate, sub_amount, markup_pct, price_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id(req), b.division ?? '01', b.description ?? '', b.condition_id ?? null, Number(b.qty) || 0, b.unit ?? 'EA',
  Number(b.material_rate) || 0, Number(b.labor_rate) || 0, Number(b.equipment_rate) || 0, Number(b.sub_amount) || 0, Number(b.markup_pct) || 0, b.price_source ?? 'manual');
  return estimate(id(req));
}));
app.patch('/api/estimate/lines/:id', h((req) => { patch('estimate_lines', id(req), req.body, LINE_FIELDS); return { ok: true }; }));
app.delete('/api/estimate/lines/:id', h((req) => { run('DELETE FROM estimate_lines WHERE id = ?', id(req)); return { ok: true }; }));

const TRADE_DIVISION: Record<string, string> = {
  General: '01', Sitework: '31', Demolition: '02', Concrete: '03', Masonry: '04', Metals: '05', Lumber: '06', Framing: '06',
  Insulation: '07', Roofing: '07', Siding: '07', Doors: '08', Drywall: '09', Painting: '09', Flooring: '09', Countertops: '12',
  Plumbing: '22', HVAC: '23', Electrical: '26',
};
/** Creates an estimate line for every measured condition not yet in the estimate, pricing it from the library (history first). */
app.post('/api/projects/:id/estimate/from-takeoff', h((req) => {
  const pid = id(req);
  const existing = new Set(all<{ condition_id: number }>('SELECT condition_id FROM estimate_lines WHERE project_id = ? AND condition_id IS NOT NULL', pid).map((r) => r.condition_id));
  for (const c of conditionQuantities(pid)) {
    if (existing.has(c.id) || c.measurements === 0) continue;
    const unit = c.report_unit;
    const description = c.subject ? `${c.subject} — ${c.name}` : c.name;
    // Rates typed on the label win; otherwise price from the library (history first).
    const own = c.material_rate > 0 || c.labor_rate > 0 || c.freight_rate > 0;
    const price = own ? null : get<{ material_rate: number; labor_rate: number; source: string }>(
      `SELECT * FROM pricing_items WHERE (lower(description) = lower(?) OR lower(description) = lower(?)) AND unit = ?
        ORDER BY CASE source WHEN 'history' THEN 0 WHEN 'market' THEN 1 ELSE 2 END LIMIT 1`, c.name, description, unit);
    run(`INSERT INTO estimate_lines (project_id, division, description, condition_id, unit, material_rate, labor_rate, equipment_rate, price_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, pid, TRADE_DIVISION[c.trade] ?? '01', description, c.id, unit,
    own ? c.material_rate + c.freight_rate : price?.material_rate ?? 0, own ? c.labor_rate : price?.labor_rate ?? 0, 0,
    own ? 'takeoff' : price?.source ?? 'manual');
  }
  return estimate(pid);
}));
app.get('/api/projects/:id/estimate.csv', (req, res) => {
  const est = estimate(id(req));
  if (!est) return res.status(404).end();
  const cols = ['division', 'description', 'qty', 'unit', 'material_rate', 'labor_rate', 'equipment_rate', 'sub_amount', 'markup_pct', 'material', 'labor', 'equipment', 'direct', 'total', 'price_source'] as const;
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [cols.join(','), ...est.lines.map((l) => cols.map((c) => esc(l[c])).join(','))];
  lines.push('', ...Object.entries(est.summary).map(([k, v]) => `${esc(k)},${v}`));
  res.type('text/csv').attachment('estimate.csv').send(lines.join('\r\n'));
});

// ---------- Pricing library ----------
const PRICE_FIELDS = ['division', 'description', 'unit', 'material_rate', 'labor_rate', 'region', 'source'];
app.get('/api/pricing', h((req) => {
  const q = `%${String(req.query.q ?? '')}%`;
  return all('SELECT * FROM pricing_items WHERE description LIKE ? OR division LIKE ? ORDER BY division, description', q, q);
}));
app.post('/api/pricing', h((req) => {
  const rows: Record<string, unknown>[] = Array.isArray(req.body) ? req.body : [req.body];
  for (const b of rows) {
    if (!b.description || !b.unit) continue;
    run('INSERT INTO pricing_items (division, description, unit, material_rate, labor_rate, region, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
      String(b.division ?? '01'), String(b.description), String(b.unit), Number(b.material_rate) || 0, Number(b.labor_rate) || 0, String(b.region ?? 'Default'), String(b.source ?? 'history'));
  }
  return { ok: true, imported: rows.length };
}));
app.patch('/api/pricing/:id', h((req) => { patch('pricing_items', id(req), { ...req.body, updated_at: undefined }, PRICE_FIELDS); return { ok: true }; }));
app.delete('/api/pricing/:id', h((req) => { run('DELETE FROM pricing_items WHERE id = ?', id(req)); return { ok: true }; }));

// ---------- Subcontractors & invitations ----------
const SUB_FIELDS = ['company', 'trade', 'contact', 'email', 'phone', 'city', 'state', 'license_no', 'rating', 'notes'];
app.get('/api/subs', h((req) => {
  const q = `%${String(req.query.q ?? '')}%`; const trade = String(req.query.trade ?? '');
  return all(`SELECT s.*, (SELECT COUNT(*) FROM bids b WHERE b.sub_id = s.id) AS bid_count,
                     (SELECT COUNT(*) FROM bids b WHERE b.sub_id = s.id AND b.awarded = 1) AS award_count
                FROM subs s WHERE (company LIKE ? OR city LIKE ? OR state LIKE ?) AND (? = '' OR trade = ?)
               ORDER BY rating DESC, company`, q, q, q, trade, trade);
}));
app.post('/api/subs', h((req) => {
  const b = req.body;
  const r = run('INSERT INTO subs (company, trade, contact, email, phone, city, state, license_no, rating, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    b.company, b.trade, b.contact ?? '', b.email ?? '', b.phone ?? '', b.city ?? '', b.state ?? '', b.license_no ?? '', Number(b.rating) || 3, b.notes ?? '');
  return get('SELECT * FROM subs WHERE id = ?', r.lastInsertRowid);
}));
app.patch('/api/subs/:id', h((req) => { patch('subs', id(req), req.body, SUB_FIELDS); return { ok: true }; }));
app.delete('/api/subs/:id', h((req) => { run('DELETE FROM subs WHERE id = ?', id(req)); return { ok: true }; }));

app.get('/api/projects/:id/invitations', h((req) => all(
  `SELECT i.*, s.company, s.email, s.rating FROM invitations i JOIN subs s ON s.id = i.sub_id
    WHERE i.project_id = ? ORDER BY i.trade, s.company`, id(req))));
app.post('/api/projects/:id/invitations', h((req) => {
  const { trade, sub_ids } = req.body as { trade: string; sub_ids: number[] };
  for (const sid of sub_ids ?? []) run('INSERT OR IGNORE INTO invitations (project_id, sub_id, trade) VALUES (?, ?, ?)', id(req), sid, trade);
  return { ok: true };
}));
const INVITE_STATUSES = ['draft', 'sent', 'opened', 'responded', 'leveled', 'awarded', 'declined'];
app.patch('/api/invitations/:id', h((req) => {
  const b = req.body;
  if (b.status && !INVITE_STATUSES.includes(b.status)) throw Object.assign(new Error('bad status'), { status: 400 });
  if (b.followup) run("UPDATE invitations SET followups = followups + 1, updated_at = datetime('now') WHERE id = ?", id(req));
  if (b.status) run("UPDATE invitations SET status = ?, updated_at = datetime('now') WHERE id = ?", b.status, id(req));
  return { ok: true };
}));
app.delete('/api/invitations/:id', h((req) => { run('DELETE FROM invitations WHERE id = ?', id(req)); return { ok: true }; }));

// ---------- Bids & leveling ----------
app.get('/api/projects/:id/bid-trades', h((req) => all<{ trade: string }>(
  'SELECT DISTINCT trade FROM bids WHERE project_id = ? UNION SELECT DISTINCT trade FROM invitations WHERE project_id = ? ORDER BY trade', id(req), id(req)).map((r) => r.trade)));
app.get('/api/projects/:id/leveling', h((req) => leveling(id(req), String(req.query.trade ?? ''))));
app.post('/api/projects/:id/bids', h((req) => {
  const b = req.body;
  const r = run('INSERT INTO bids (project_id, sub_id, trade, items, exclusions) VALUES (?, ?, ?, ?, ?)',
    id(req), b.sub_id, b.trade, JSON.stringify(b.items ?? []), b.exclusions ?? '');
  run("UPDATE invitations SET status = 'responded', updated_at = datetime('now') WHERE project_id = ? AND sub_id = ? AND trade = ? AND status NOT IN ('awarded')", id(req), b.sub_id, b.trade);
  return get('SELECT * FROM bids WHERE id = ?', r.lastInsertRowid);
}));
app.delete('/api/bids/:id', h((req) => { run('DELETE FROM bids WHERE id = ?', id(req)); return { ok: true }; }));
/** Awards one bid for its trade, clears other awards, and carries the adjusted number into the estimate as a sub line. */
app.post('/api/bids/:id/award', h((req) => {
  const bid = get<{ id: number; project_id: number; trade: string; sub_id: number }>('SELECT * FROM bids WHERE id = ?', id(req));
  if (!bid) throw Object.assign(new Error('bid not found'), { status: 404 });
  run('UPDATE bids SET awarded = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE project_id = ? AND trade = ?', bid.id, bid.project_id, bid.trade);
  run(`UPDATE invitations SET status = CASE WHEN sub_id = ? THEN 'awarded' ELSE CASE WHEN status = 'responded' THEN 'leveled' ELSE status END END,
       updated_at = datetime('now') WHERE project_id = ? AND trade = ?`, bid.sub_id, bid.project_id, bid.trade);
  const lv = leveling(bid.project_id, bid.trade);
  const col = lv.columns.find((c) => c.bid_id === bid.id)!;
  const desc = `${bid.trade} subcontract — ${col.company}`;
  run('DELETE FROM estimate_lines WHERE project_id = ? AND price_source = ? AND description LIKE ?', bid.project_id, 'sub-bid', `${bid.trade} subcontract — %`);
  run(`INSERT INTO estimate_lines (project_id, division, description, qty, unit, sub_amount, price_source) VALUES (?, ?, ?, 1, 'LS', ?, 'sub-bid')`,
    bid.project_id, TRADE_DIVISION[bid.trade] ?? '01', desc, col.adjusted);
  return lv;
}));

// ---------- QC & proposal ----------
app.get('/api/projects/:id/qc', h((req) => qc(id(req))));
app.get('/api/projects/:id/proposal', h((req) => {
  const p = get<Record<string, unknown>>('SELECT * FROM proposals WHERE project_id = ?', id(req))
    ?? { project_id: id(req), intro: '', inclusions: '', exclusions: '', alternates: '[]', valid_days: 30 };
  return { ...p, alternates: JSON.parse(String(p.alternates)) };
}));
app.put('/api/projects/:id/proposal', h((req) => {
  const b = req.body;
  run(`INSERT INTO proposals (project_id, intro, inclusions, exclusions, alternates, valid_days) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (project_id) DO UPDATE SET intro = excluded.intro, inclusions = excluded.inclusions, exclusions = excluded.exclusions,
       alternates = excluded.alternates, valid_days = excluded.valid_days`,
  id(req), b.intro ?? '', b.inclusions ?? '', b.exclusions ?? '', JSON.stringify(b.alternates ?? []), Number(b.valid_days) || 30);
  return { ok: true };
}));

// ---------- AI assistant status (Tracer, via the MCP server) ----------
// Kept in memory only: what the assistant is doing right now, per project. The app shows it as a banner.
type AiStatus = {
  project_id: number; agent: string; state: string; message: string; drawing_id: number | null; page: number | null;
  sheet: string; marks_added: number; seq: number; started_at: number; updated_at: number;
};
const aiStatus = new Map<number, AiStatus>();
let aiSeq = 0;
const AI_WORKING_MS = 120_000; // a 'working' status disappears 2 minutes after the last update
const AI_DONE_MS = 30_000; // a 'done' status shows for 30 seconds
/** First n UTF-16 units, without leaving half of a surrogate pair (emoji) at the end. */
const cut = (s: string, n: number) => {
  const t = s.slice(0, n);
  const last = t.charCodeAt(t.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? t.slice(0, -1) : t;
};
const numOrNull = (v: unknown) => {
  if (v === undefined || v === null || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
app.post('/api/ai/status', h((req) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const pid = Number(b.project_id);
  if (!Number.isInteger(pid) || pid <= 0) throw Object.assign(new Error('project_id is required'), { status: 400 });
  const now = Date.now();
  const state = b.state === 'done' ? 'done' : 'working';
  const prev = aiStatus.get(pid);
  const started = prev && prev.state === 'working' && now - prev.updated_at <= AI_WORKING_MS ? prev.started_at : now;
  aiSeq += 1;
  aiStatus.set(pid, {
    project_id: pid,
    agent: cut(String(b.agent || 'Tracer'), 40),
    state,
    message: cut(String(b.message ?? ''), 200),
    drawing_id: numOrNull(b.drawing_id),
    page: numOrNull(b.page),
    sheet: cut(String(b.sheet ?? ''), 120),
    marks_added: Number(b.marks_added) || 0,
    seq: aiSeq,
    started_at: started,
    updated_at: now,
  });
  return { ok: true, seq: aiSeq };
}));
app.get('/api/ai/status', h(() => {
  const now = Date.now();
  const out: (AiStatus & { project_name: string; age_ms: number })[] = [];
  for (const [pid, s] of aiStatus) {
    const age = now - s.updated_at;
    if (age > (s.state === 'done' ? AI_DONE_MS : AI_WORKING_MS)) { aiStatus.delete(pid); continue; }
    const p = get<{ name: string }>('SELECT name FROM projects WHERE id = ?', pid);
    out.push({ ...s, project_name: p ? String(p.name) : '', age_ms: age });
  }
  return out.sort((a, b) => b.updated_at - a.updated_at);
}));
registerTracerRoutes(app, Number(process.env.API_PORT ?? 5174));

app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(err.status ?? 500).json({ error: err.message });
});

const PORT = Number(process.env.API_PORT ?? 5174);
app.listen(PORT, '127.0.0.1', () => console.log(`Nexus Estimate API on http://127.0.0.1:${PORT}`));
