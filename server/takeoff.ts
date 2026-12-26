/**
 * Takeoff API: labels (conditions), tags, pages, marks (measurements), annotations, viewports,
 * scales, activity log with undo / redo, and trash. Mark quantities are always computed here from
 * geometry and the page / viewport scale, so the server is the single source of truth.
 */
import type { Express, NextFunction, Request, Response } from 'express';
import { all, get, run } from './db.ts';
import { conditionQuantities, MEASURE_BY } from './calc.ts';
import { markValue, scaledLen, scaleAt, type Kind, type Pt, type Rect, type Scale } from '../shared/geometry.ts';
import { spaceResolver, type SpaceShape } from '../shared/spaces.ts';

type Row = Record<string, unknown>;
const id = (req: Request, key = 'id') => Number(req.params[key]);
const h = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => {
  try { const out = fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (e) { next(e); }
};
const bad = (msg: string) => Object.assign(new Error(msg), { status: 400 });

function patch(table: string, rowId: number, body: Row, allowed: string[]) {
  const keys = Object.keys(body).filter((k) => allowed.includes(k));
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => body[k] as never), rowId);
}
const tx = <T>(fn: () => T): T => {
  run('BEGIN');
  try { const out = fn(); run('COMMIT'); return out; } catch (e) { run('ROLLBACK'); throw e; }
};

// ---------- scale lookup + quantity computation ----------
interface PageScales { page: Scale | null; viewports: { rect: Rect; scale: Scale }[] }
function pageScales(drawingId: number, page: number): PageScales {
  const s = get<{ ft_per_unit: number; ft_per_unit_y: number | null }>('SELECT * FROM scales WHERE drawing_id = ? AND page = ?', drawingId, page);
  const vps = all<{ rect: string; ft_per_unit: number; ft_per_unit_y: number | null }>('SELECT * FROM viewports WHERE drawing_id = ? AND page = ?', drawingId, page);
  return {
    page: s ? { sx: s.ft_per_unit, sy: s.ft_per_unit_y ?? s.ft_per_unit } : null,
    viewports: vps.map((v) => ({ rect: JSON.parse(v.rect) as Rect, scale: { sx: v.ft_per_unit, sy: v.ft_per_unit_y ?? v.ft_per_unit } })),
  };
}
function quantities(kind: Kind, points: Pt[], holes: Pt[][], ps: PageScales) {
  const s = scaleAt(points[0], ps.page, ps.viewports);
  const value = markValue(kind, points, holes, s);
  const perimeter = kind === 'area' && s && points.length > 2 ? scaledLen([...points, points[0]], s) : 0;
  return { value, perimeter };
}
const kindOf = (conditionId: number) => get<{ kind: Kind }>('SELECT kind FROM conditions WHERE id = ?', conditionId)?.kind;

/** Recomputes every mark on a page after its scale or viewports change. */
function recomputePage(drawingId: number, page: number) {
  const ps = pageScales(drawingId, page);
  const rows = all<{ id: number; condition_id: number; points: string; holes: string }>(
    'SELECT id, condition_id, points, holes FROM measurements WHERE drawing_id = ? AND page = ?', drawingId, page);
  for (const r of rows) {
    const kind = kindOf(r.condition_id); if (!kind) continue;
    const q = quantities(kind, JSON.parse(r.points), JSON.parse(r.holes || '[]'), ps);
    run('UPDATE measurements SET value = ?, perimeter = ? WHERE id = ?', q.value, q.perimeter, r.id);
  }
}

// ---------- row (de)serialization ----------
const markOut = (m: Row): Row & { id: number } => ({ ...m, id: Number(m.id), points: JSON.parse(String(m.points)), holes: JSON.parse(String(m.holes ?? '[]')), fields: JSON.parse(String(m.fields ?? '{}')) });
const annOut = (a: Row): Row & { id: number } => ({ ...a, id: Number(a.id), points: JSON.parse(String(a.points)), style: JSON.parse(String(a.style ?? '{}')) });
const getMark = (mid: number) => { const r = get<Row>('SELECT * FROM measurements WHERE id = ?', mid); return r ? markOut(r) : null; };
const getAnn = (aid: number) => { const r = get<Row>('SELECT * FROM annotations WHERE id = ?', aid); return r ? annOut(r) : null; };
const spaceOut = (s: Row): Row & { id: number } => ({ ...s, id: Number(s.id), points: JSON.parse(String(s.points)) });
const getSpace = (sid: number) => { const r = get<Row>('SELECT * FROM spaces WHERE id = ?', sid); return r ? spaceOut(r) : null; };
/** Live spaces of a project, for working out which space each mark sits in. */
const liveSpaces = (pid: number) => all<Row>('SELECT * FROM spaces WHERE project_id = ? AND deleted_at IS NULL ORDER BY id', pid).map(spaceOut) as unknown as SpaceShape[];
/** Adds space_auto (the space a mark was drawn in) to mark rows. */
function withSpaces(pid: number, rows: (Row & { id: number })[]) {
  const resolve = spaceResolver(liveSpaces(pid));
  const kinds = new Map(all<{ id: number; kind: Kind }>('SELECT id, kind FROM conditions WHERE project_id = ?', pid).map((c) => [Number(c.id), c.kind]));
  return rows.map((m) => {
    const kind = kinds.get(Number(m.condition_id));
    return { ...m, space_auto: kind ? resolve(m as unknown as { drawing_id: number; page: number; points: Pt[] }, kind) : '' };
  });
}
export { withSpaces };

const MARK_FIELDS = ['points', 'holes', 'multiplier', 'deduct', 'condition_id', 'tag_id', 'name', 'notes', 'space', 'status', 'status_by', 'status_at', 'fields'];
export const MARK_STATUSES = ['', 'checked', 'question', 'fix'];
const COND_FIELDS = ['name', 'subject', 'trade', 'color', 'height_ft', 'waste_pct', 'marker', 'marker_size', 'depth_in', 'pitch_rise',
  'measure_by', 'material_rate', 'labor_rate', 'freight_rate', 'notes', 'include_export', 'sort', 'kind', 'line_width', 'line_style', 'fill_opacity', 'locked'];
const COND_NUM_FIELDS = new Set(['height_ft', 'waste_pct', 'marker_size', 'depth_in', 'pitch_rise', 'material_rate', 'labor_rate', 'freight_rate',
  'include_export', 'sort', 'line_width', 'fill_opacity', 'locked']);
const ANN_FIELDS = ['points', 'text', 'color', 'style'];
const ANN_KINDS = ['text', 'callout', 'note', 'highlight', 'dimension', 'cloud', 'arrow', 'box', 'ellipse'];
const SPACE_FIELDS = ['points', 'name', 'color'];

function createMark(pid: number, b: Row) {
  const kind = kindOf(Number(b.condition_id));
  if (!kind) throw bad('Unknown label');
  const points = b.points as Pt[]; const holes = (b.holes as Pt[][]) ?? [];
  if (!Array.isArray(points) || points.length < (kind === 'count' ? 1 : 2)) throw bad('A mark needs more points');
  const q = quantities(kind, points, holes, pageScales(Number(b.drawing_id), Number(b.page)));
  const r = run(`INSERT INTO measurements (project_id, drawing_id, page, condition_id, points, holes, value, perimeter, multiplier, deduct, author, tag_id, name, notes, space, fields)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    pid, Number(b.drawing_id), Number(b.page), Number(b.condition_id), JSON.stringify(points), JSON.stringify(holes), q.value, q.perimeter,
    Number(b.multiplier) > 0 ? Number(b.multiplier) : 1, b.deduct ? 1 : 0, String(b.author ?? ''),
    b.tag_id ? Number(b.tag_id) : null, String(b.name ?? ''), String(b.notes ?? ''), String(b.space ?? ''), JSON.stringify(b.fields && typeof b.fields === 'object' ? b.fields : {}));
  return getMark(Number(r.lastInsertRowid))!;
}
function updateMark(pid: number, b: Row) {
  const before = get<Row>('SELECT * FROM measurements WHERE id = ? AND project_id = ?', Number(b.id), pid);
  if (!before) return null;
  const body: Row = {};
  for (const k of MARK_FIELDS) if (b[k] !== undefined) body[k] = b[k];
  if (body.points !== undefined) body.points = JSON.stringify(body.points);
  if (body.holes !== undefined) body.holes = JSON.stringify(body.holes);
  if (body.fields !== undefined) body.fields = JSON.stringify(body.fields && typeof body.fields === 'object' ? body.fields : {});
  if (body.deduct !== undefined) body.deduct = body.deduct ? 1 : 0;
  if (body.multiplier !== undefined && !(Number(body.multiplier) > 0)) body.multiplier = 1;
  if (body.tag_id !== undefined) body.tag_id = body.tag_id ? Number(body.tag_id) : null;
  // A tag or label may have been deleted since this change was logged: never let undo / redo point a mark at it.
  if (body.tag_id != null && !get('SELECT id FROM tags WHERE id = ? AND project_id = ?', Number(body.tag_id), pid)) body.tag_id = null;
  if (body.condition_id !== undefined && !get('SELECT id FROM conditions WHERE id = ? AND project_id = ?', Number(body.condition_id), pid)) delete body.condition_id;
  if (body.status !== undefined && !MARK_STATUSES.includes(String(body.status))) throw bad('Unknown review status');
  patch('measurements', Number(b.id), body, MARK_FIELDS);
  const after = get<{ drawing_id: number; page: number; condition_id: number; points: string; holes: string }>('SELECT * FROM measurements WHERE id = ?', Number(b.id))!;
  const kind = kindOf(after.condition_id);
  if (kind) {
    const q = quantities(kind, JSON.parse(after.points), JSON.parse(after.holes || '[]'), pageScales(after.drawing_id, after.page));
    run('UPDATE measurements SET value = ?, perimeter = ? WHERE id = ?', q.value, q.perimeter, Number(b.id));
  }
  return { before: markOut(before), after: getMark(Number(b.id))! };
}
function createAnn(pid: number, b: Row) {
  if (!ANN_KINDS.includes(String(b.kind))) throw bad('Unknown annotation kind');
  const r = run(`INSERT INTO annotations (project_id, drawing_id, page, kind, points, text, color, style, author) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    pid, Number(b.drawing_id), Number(b.page), String(b.kind), JSON.stringify(b.points ?? []), String(b.text ?? ''), String(b.color ?? '#dc2626'),
    JSON.stringify(b.style ?? {}), String(b.author ?? ''));
  return getAnn(Number(r.lastInsertRowid))!;
}
function updateAnn(pid: number, b: Row) {
  const before = get<Row>('SELECT * FROM annotations WHERE id = ? AND project_id = ?', Number(b.id), pid);
  if (!before) return null;
  const body: Row = {};
  for (const k of ANN_FIELDS) if (b[k] !== undefined) body[k] = b[k];
  if (body.points !== undefined) body.points = JSON.stringify(body.points);
  if (body.style !== undefined) body.style = JSON.stringify(body.style);
  // style_merge changes some style keys and keeps the rest, so quick successive edits (weight, then fill) don't undo each other.
  if (b.style_merge && typeof b.style_merge === 'object') {
    let cur: Row = {};
    try { cur = JSON.parse(String(body.style ?? before.style ?? '{}')) as Row; } catch { /* keep {} */ }
    body.style = JSON.stringify({ ...cur, ...(b.style_merge as Row) });
  }
  patch('annotations', Number(b.id), body, ANN_FIELDS);
  return { before: annOut(before), after: getAnn(Number(b.id))! };
}

function createSpace(pid: number, b: Row) {
  const points = b.points as Pt[];
  if (!Array.isArray(points) || points.length < 3) throw bad('A space needs at least three corners');
  const r = run('INSERT INTO spaces (project_id, drawing_id, page, name, color, points, author) VALUES (?, ?, ?, ?, ?, ?, ?)',
    pid, Number(b.drawing_id), Number(b.page), String(b.name ?? '').trim(), String(b.color ?? '#6366f1'), JSON.stringify(points), String(b.author ?? ''));
  return getSpace(Number(r.lastInsertRowid))!;
}
function updateSpace(pid: number, b: Row) {
  const before = get<Row>('SELECT * FROM spaces WHERE id = ? AND project_id = ?', Number(b.id), pid);
  if (!before) return null;
  const body: Row = {};
  for (const k of SPACE_FIELDS) if (b[k] !== undefined) body[k] = b[k];
  if (body.points !== undefined) body.points = JSON.stringify(body.points);
  if (body.name !== undefined) body.name = String(body.name).trim();
  patch('spaces', Number(b.id), body, SPACE_FIELDS);
  return { before: spaceOut(before), after: getSpace(Number(b.id))! };
}

// ---------- bulk change set (every canvas edit goes through here and is logged for undo) ----------
interface OpSet { create?: Row[]; update?: Row[]; remove?: number[]; restore?: number[] }
interface Payload {
  m: { created: number[]; removed: number[]; restored: number[]; before: Row[]; after: Row[] };
  a: { created: number[]; removed: number[]; restored: number[]; before: Row[]; after: Row[] };
  /** Label (condition) settings changes: the changed fields before and after. */
  c?: { before: Row[]; after: Row[] };
  /** Spaces (named regions); absent in entries logged before spaces existed. */
  s?: { created: number[]; removed: number[]; restored: number[]; before: Row[]; after: Row[] };
}

/** Mark fields that change a quantity; a locked label refuses them. Notes, name, space and tag stay editable. */
const GEOMETRY_FIELDS = ['points', 'holes', 'multiplier', 'deduct', 'condition_id'];
function lockedLabel(conditionId: number) {
  return get<{ name: string }>('SELECT name FROM conditions WHERE id = ? AND locked = 1', conditionId) ?? null;
}
const lockedError = (name: string) => bad(`"${name}" is locked. Unlock it in Label settings to change its marks.`);
/** Refuses a change set that would alter the quantity of a locked label. Undo / redo replays are not checked. */
function checkLocks(pid: number, m: OpSet) {
  const condOfMark = (mid: number) => get<{ condition_id: number }>('SELECT condition_id FROM measurements WHERE id = ? AND project_id = ?', Number(mid), pid)?.condition_id;
  for (const r of m.create ?? []) { const l = lockedLabel(Number(r.condition_id)); if (l) throw lockedError(l.name); }
  for (const r of m.update ?? []) {
    if (!GEOMETRY_FIELDS.some((k) => r[k] !== undefined)) continue;
    for (const cid of [condOfMark(Number(r.id)), r.condition_id !== undefined ? Number(r.condition_id) : undefined]) {
      const l = cid ? lockedLabel(cid) : null; if (l) throw lockedError(l.name);
    }
  }
  for (const x of [...(m.remove ?? []), ...(m.restore ?? [])]) { const cid = condOfMark(x); const l = cid ? lockedLabel(cid) : null; if (l) throw lockedError(l.name); }
}
const emptyPart = () => ({ created: [] as number[], removed: [] as number[], restored: [] as number[], before: [] as Row[], after: [] as Row[] });

function softDelete(table: 'measurements' | 'annotations' | 'spaces', pid: number, ids: number[], who: string) {
  const done: number[] = [];
  for (const x of ids) {
    const r = run(`UPDATE ${table} SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ? AND project_id = ? AND deleted_at IS NULL`, who, Number(x), pid);
    if (Number(r.changes)) done.push(Number(x));
  }
  return done;
}
function restore(table: 'measurements' | 'annotations' | 'spaces', pid: number, ids: number[]) {
  const done: number[] = [];
  for (const x of ids) {
    const r = run(`UPDATE ${table} SET deleted_at = NULL, deleted_by = '' WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL`, Number(x), pid);
    if (Number(r.changes)) done.push(Number(x));
  }
  return done;
}

function applyBulk(pid: number, body: { measurements?: OpSet; annotations?: OpSet; spaces?: OpSet; author?: string }) {
  const who = String(body.author ?? '');
  const payload: Payload = { m: emptyPart(), a: emptyPart(), s: emptyPart() };
  const out = { measurements: { created: [] as Row[], updated: [] as Row[] }, annotations: { created: [] as Row[], updated: [] as Row[] }, spaces: { created: [] as Row[], updated: [] as Row[] } };
  const m = body.measurements ?? {}; const a = body.annotations ?? {};
  checkLocks(pid, m);
  for (const r of m.create ?? []) { const c = createMark(pid, { ...r, author: r.author ?? who }); out.measurements.created.push(c); payload.m.created.push(Number(c.id)); }
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  // A review status records who set it and when (undo restores the previous reviewer).
  const reviewOf = (r: Row): Row => {
    if (r.status !== undefined && r.status_by === undefined) return { ...r, status_by: r.status ? who : '', status_at: r.status ? now : '' };
    // A sign-off covers the geometry that was checked: moving, reshaping, relabelling or (un)deducting a checked mark clears it.
    if (r.status === undefined && GEOMETRY_FIELDS.some((k) => r[k] !== undefined)
      && get('SELECT id FROM measurements WHERE id = ? AND project_id = ? AND status = ?', Number(r.id), pid, 'checked')) return { ...r, status: '', status_by: '', status_at: '' };
    return r;
  };
  for (const r of m.update ?? []) { const u = updateMark(pid, reviewOf(r)); if (u) { out.measurements.updated.push(u.after); payload.m.before.push(u.before); payload.m.after.push(u.after); } }
  payload.m.removed = softDelete('measurements', pid, m.remove ?? [], who);
  payload.m.restored = restore('measurements', pid, m.restore ?? []);
  for (const r of a.create ?? []) { const c = createAnn(pid, { ...r, author: r.author ?? who }); out.annotations.created.push(c); payload.a.created.push(Number(c.id)); }
  for (const r of a.update ?? []) { const u = updateAnn(pid, r); if (u) { out.annotations.updated.push(u.after); payload.a.before.push(u.before); payload.a.after.push(u.after); } }
  payload.a.removed = softDelete('annotations', pid, a.remove ?? [], who);
  payload.a.restored = restore('annotations', pid, a.restore ?? []);
  const sp = body.spaces ?? {}; const ps = payload.s!;
  for (const r of sp.create ?? []) { const c = createSpace(pid, { ...r, author: r.author ?? who }); out.spaces.created.push(c); ps.created.push(Number(c.id)); }
  for (const r of sp.update ?? []) { const u = updateSpace(pid, r); if (u) { out.spaces.updated.push(u.after); ps.before.push(u.before); ps.after.push(u.after); } }
  ps.removed = softDelete('spaces', pid, sp.remove ?? [], who);
  ps.restored = restore('spaces', pid, sp.restore ?? []);
  return { out, payload };
}

/** Plays a logged change set backwards (undo) or forwards again (redo). */
function replay(pid: number, p: Payload, dir: 'undo' | 'redo', who: string) {
  const strip = (rows: Row[], fields: string[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k === 'id' || fields.includes(k))));
  if (p.c) {
    for (const r of dir === 'undo' ? p.c.before : p.c.after) {
      const { id: cid, ...vals } = r;
      if (get('SELECT id FROM conditions WHERE id = ? AND project_id = ?', Number(cid), pid)) patch('conditions', Number(cid), vals, COND_FIELDS);
    }
  }
  for (const [table, part, fields, upd] of [
    ['measurements', p.m, MARK_FIELDS, updateMark] as const,
    ['annotations', p.a, ANN_FIELDS, updateAnn] as const,
    ['spaces', p.s ?? emptyPart(), SPACE_FIELDS, updateSpace] as const,
  ]) {
    if (dir === 'undo') {
      softDelete(table, pid, part.created, who);
      restore(table, pid, part.removed);
      softDelete(table, pid, part.restored, who);
      for (const r of strip(part.before, fields)) upd(pid, r);
    } else {
      restore(table, pid, part.created);
      softDelete(table, pid, part.removed, who);
      restore(table, pid, part.restored);
      for (const r of strip(part.after, fields)) upd(pid, r);
    }
  }
}

const FIELD_NAMES: Record<string, string> = {
  height_ft: 'height', measure_by: 'measure by', pitch_rise: 'pitch', depth_in: 'depth', waste_pct: 'waste', include_export: 'in export',
  material_rate: 'material $', labor_rate: 'labor $', freight_rate: 'freight $', line_width: 'line width', line_style: 'line style',
  fill_opacity: 'fill', marker_size: 'marker size', locked: 'lock',
};
function fieldValue(k: string, v: unknown) {
  if (k === 'height_ft') return Number(v) ? `${Number(v).toFixed(2)} ft` : 'none';
  if (k === 'include_export' || k === 'locked') return Number(v) ? 'on' : 'off';
  if (k === 'measure_by') return String(v || 'default').replace(/_/g, ' ');
  if (k === 'notes') return `"${String(v).slice(0, 30)}${String(v).length > 30 ? '…' : ''}"`;
  return String(v ?? '') || '—';
}
/** e.g. Label "Exterior wall – north": height none → 18.34 ft; measure by length → wall area */
function labelSummary(name: string, keys: string[], before: Row, after: Row) {
  const parts = keys.map((k) => (k === 'color' ? 'colour' : `${FIELD_NAMES[k] ?? k} ${fieldValue(k, before[k])} → ${fieldValue(k, after[k])}`));
  const s = `Label "${name}": ${parts.join('; ')}`;
  return s.length > 300 ? `${s.slice(0, 297)}…` : s;
}

/** Applies the same label fields to many labels and logs ONE undoable entry for all of them. */
function patchLabelsLogged(pid: number, items: { id: number; b: Row }[], author: string, summary?: (n: number, names: string[]) => string) {
  return tx(() => {
    const before: Row[] = []; const after: Row[] = []; const names: string[] = []; const keys = new Set<string>();
    for (const { id: cid, b } of items) {
      const cur = get<Row>('SELECT * FROM conditions WHERE id = ? AND project_id = ?', Number(cid), pid);
      if (!cur) continue;
      patch('conditions', Number(cid), b, COND_FIELDS);
      const now = get<Row>('SELECT * FROM conditions WHERE id = ?', Number(cid))!;
      const changed = COND_FIELDS.filter((k) => k in b && String(cur[k] ?? '') !== String(now[k] ?? ''));
      if (!changed.length) continue;
      changed.forEach((k) => keys.add(k));
      before.push({ id: cur.id, ...Object.fromEntries(changed.map((k) => [k, cur[k]])) });
      after.push({ id: cur.id, ...Object.fromEntries(changed.map((k) => [k, now[k]])) });
      names.push(String(now.name));
    }
    const logged = [...keys].filter((k) => k !== 'sort');
    if (!before.length || !logged.length) return { ok: true, activity_id: null as number | null };
    const text = summary ? summary(before.length, names)
      : before.length === 1 ? labelSummary(names[0], logged, before[0], after[0])
      : `${before.length} labels: ${logged.map((k) => (k === 'color' ? 'colour' : FIELD_NAMES[k] ?? k)).join(', ')} changed`;
    const payload: Payload = { m: emptyPart(), a: emptyPart(), c: { before, after } };
    const r = run('INSERT INTO activity (project_id, drawing_id, page, action, summary, payload, author) VALUES (?, ?, ?, ?, ?, ?, ?)',
      pid, null, null, 'label', text.length > 300 ? `${text.slice(0, 297)}…` : text, JSON.stringify(payload), author);
    return { ok: true, activity_id: Number(r.lastInsertRowid) as number | null };
  });
}

export function registerTakeoffRoutes(app: Express) {
  // ----- labels (conditions) -----
  const condBody = (b: Row) => Object.fromEntries(Object.entries(b).filter(([k]) => COND_FIELDS.includes(k)).map(([k, v]) => [k, COND_NUM_FIELDS.has(k) ? Number(v) || 0 : v]));

  app.get('/api/projects/:id/conditions', h((req) => conditionQuantities(id(req))));
  app.get('/api/measure-by', h(() => MEASURE_BY));
  app.post('/api/projects/:id/conditions', h((req) => {
    const b = condBody(req.body);
    if (!['area', 'linear', 'count'].includes(String(b.kind))) throw bad('kind must be area, linear or count');
    const r = run(`INSERT INTO conditions (project_id, name, kind) VALUES (?, ?, ?)`, id(req), String(b.name || 'New label'), String(b.kind));
    patch('conditions', Number(r.lastInsertRowid), b, COND_FIELDS.filter((k) => k !== 'kind'));
    return { id: Number(r.lastInsertRowid), conditions: conditionQuantities(id(req)) };
  }));
  app.patch('/api/conditions/:id', h((req) => {
    const b = condBody(req.body);
    if (b.kind !== undefined) {
      const used = get<{ n: number }>('SELECT COUNT(*) AS n FROM measurements WHERE condition_id = ?', id(req))!.n;
      const cur = get<{ kind: string }>('SELECT kind FROM conditions WHERE id = ?', id(req));
      if (used > 0 && cur && cur.kind !== b.kind) throw bad('The measurement type is locked once a label has marks.');
    }
    return tx(() => {
      const cur = get<Row>('SELECT * FROM conditions WHERE id = ?', id(req));
      if (!cur) throw bad('Unknown label');
      patch('conditions', id(req), b, COND_FIELDS);
      const after = get<Row>('SELECT * FROM conditions WHERE id = ?', id(req))!;
      // Log what changed (before / after) so a height or measure-by change that moves the total is on record and undoable.
      const changed = COND_FIELDS.filter((k) => k in b && String(cur[k] ?? '') !== String(after[k] ?? ''));
      const logged = changed.filter((k) => k !== 'sort');
      if (!logged.length) return { ok: true, activity_id: null };
      const payload: Payload = {
        m: emptyPart(), a: emptyPart(),
        c: { before: [{ id: cur.id, ...Object.fromEntries(changed.map((k) => [k, cur[k]])) }], after: [{ id: cur.id, ...Object.fromEntries(changed.map((k) => [k, after[k]])) }] },
      };
      const r = run('INSERT INTO activity (project_id, drawing_id, page, action, summary, payload, author) VALUES (?, ?, ?, ?, ?, ?, ?)',
        Number(cur.project_id), null, null, 'label', labelSummary(String(after.name), logged, cur, after), JSON.stringify(payload), String(req.body.author ?? ''));
      return { ok: true, activity_id: Number(r.lastInsertRowid) };
    });
  }));
  /** Same fields on many labels (style, lock, colour family) as one undo step. */
  app.patch('/api/projects/:id/conditions', h((req) => {
    // Either the same fields for every id ({ids, ...fields}) or different fields per label ({items: [{id, ...fields}]}).
    const clean = (x: Row) => { const b = condBody(x); delete b.kind; return b; };
    const items = Array.isArray(req.body.items)
      ? (req.body.items as Row[]).map((x) => ({ id: Number(x.id), b: clean(x) })).filter((x) => x.id)
      : (Array.isArray(req.body.ids) ? (req.body.ids as unknown[]).map(Number).filter(Boolean) : []).map((cid) => ({ id: cid, b: clean(req.body) }));
    return patchLabelsLogged(id(req), items, String(req.body.author ?? ''));
  }));
  app.post('/api/conditions/:id/duplicate', h((req) => {
    const c = get<Row>('SELECT * FROM conditions WHERE id = ?', id(req));
    if (!c) throw bad('Unknown label');
    const r = run('INSERT INTO conditions (project_id, name, kind) VALUES (?, ?, ?)', c.project_id as number, `${c.name} (copy)`, c.kind as string);
    patch('conditions', Number(r.lastInsertRowid), c, COND_FIELDS.filter((k) => k !== 'kind' && k !== 'name'));
    return { id: Number(r.lastInsertRowid) };
  }));
  /** Moves labels to another subject (drag-to-regroup). */
  app.post('/api/projects/:id/conditions/regroup', h((req) => {
    const { ids, subject } = req.body as { ids: number[]; subject: string };
    const to = String(subject ?? '');
    const r = patchLabelsLogged(id(req), (ids ?? []).map((x) => ({ id: Number(x), b: { subject: to } })), String(req.body.author ?? ''),
      (n, names) => (n === 1 ? `Label "${names[0]}" moved to ${to ? `"${to}"` : 'no subject'}` : `${n} labels moved to ${to ? `"${to}"` : 'no subject'}`));
    return { conditions: conditionQuantities(id(req)), activity_id: r.activity_id };
  }));
  /** Renames a subject across all its labels. */
  app.post('/api/projects/:id/subjects/rename', h((req) => {
    const from = String(req.body.from ?? ''); const to = String(req.body.to ?? '').trim();
    if (!to) throw bad('A subject needs a name');
    const ids = all<{ id: number }>('SELECT id FROM conditions WHERE project_id = ? AND subject = ?', id(req), from).map((r) => r.id);
    const r = patchLabelsLogged(id(req), ids.map((x) => ({ id: x, b: { subject: to } })), String(req.body.author ?? ''), () => `Subject "${from}" renamed to "${to}"`);
    return { conditions: conditionQuantities(id(req)), activity_id: r.activity_id };
  }));
  app.delete('/api/conditions/:id', h((req) => {
    const l = lockedLabel(id(req)); if (l) throw bad(`"${l.name}" is locked. Unlock it in Label settings before deleting it.`);
    run('DELETE FROM conditions WHERE id = ?', id(req)); return { ok: true };
  }));

  // ----- tags (floors / areas / phases), set per mark -----
  // ----- custom fields (columns) on marks -----
  const fieldOut = (f: Row) => ({ ...f, id: Number(f.id), options: JSON.parse(String(f.options || '{}')) });
  const FIELD_TYPES = ['text', 'number', 'choice', 'date', 'check', 'formula'];
  const cleanField = (b: Row) => {
    const out: Row = {};
    if (b.name !== undefined) { const n = String(b.name).trim(); if (!n) throw bad('A field needs a name'); if (/[{}]/.test(n)) throw bad('Field names cannot contain { or }'); out.name = n; }
    if (b.type !== undefined) { if (!FIELD_TYPES.includes(String(b.type))) throw bad('Unknown field type'); out.type = String(b.type); }
    if (b.options !== undefined) out.options = JSON.stringify(b.options && typeof b.options === 'object' ? b.options : {});
    if (b.sort !== undefined) out.sort = Number(b.sort) || 0;
    return out;
  };
  app.get('/api/projects/:id/fields', h((req) => all<Row>('SELECT * FROM mark_fields WHERE project_id = ? ORDER BY sort, id', id(req)).map(fieldOut)));
  app.post('/api/projects/:id/fields', h((req) => {
    const f = cleanField({ type: 'text', options: {}, ...req.body });
    if (!f.name) throw bad('A field needs a name');
    if (get('SELECT id FROM mark_fields WHERE project_id = ? AND lower(name) = lower(?)', id(req), f.name)) throw bad(`There is already a field called "${String(f.name)}"`);
    const sort = (get<{ s: number }>('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM mark_fields WHERE project_id = ?', id(req))?.s) ?? 1;
    const r = run('INSERT INTO mark_fields (project_id, name, type, options, sort) VALUES (?, ?, ?, ?, ?)', id(req), f.name, f.type, f.options, sort);
    return fieldOut(get<Row>('SELECT * FROM mark_fields WHERE id = ?', Number(r.lastInsertRowid))!);
  }));
  app.patch('/api/fields/:id', h((req) => {
    const f = cleanField(req.body);
    const cur = get<Row>('SELECT * FROM mark_fields WHERE id = ?', id(req)); if (!cur) throw bad('Unknown field');
    if (f.name && get('SELECT id FROM mark_fields WHERE project_id = ? AND lower(name) = lower(?) AND id <> ?', Number(cur.project_id), f.name, id(req))) throw bad(`There is already a field called "${String(f.name)}"`);
    patch('mark_fields', id(req), f, ['name', 'type', 'options', 'sort']);
    return fieldOut(get<Row>('SELECT * FROM mark_fields WHERE id = ?', id(req))!);
  }));
  /** Removes the field; values stay on the marks (harmless) so re-adding nothing loses data by accident. */
  app.delete('/api/fields/:id', h((req) => { run('DELETE FROM mark_fields WHERE id = ?', id(req)); return { ok: true }; }));

  app.get('/api/projects/:id/tags', h((req) => all('SELECT * FROM tags WHERE project_id = ? ORDER BY sort, id', id(req))));
  app.post('/api/projects/:id/tags', h((req) => {
    const name = String(req.body.name ?? '').trim(); if (!name) throw bad('Tag name is required');
    const sort = get<{ s: number }>('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM tags WHERE project_id = ?', id(req))!.s;
    const r = run('INSERT INTO tags (project_id, name, color, sort) VALUES (?, ?, ?, ?)', id(req), name, String(req.body.color ?? '#64748b'), sort);
    return get('SELECT * FROM tags WHERE id = ?', r.lastInsertRowid);
  }));
  app.patch('/api/tags/:id', h((req) => { patch('tags', id(req), req.body, ['name', 'color', 'sort']); return get('SELECT * FROM tags WHERE id = ?', id(req)); }));
  app.delete('/api/tags/:id', h((req) => tx(() => {
    run('UPDATE measurements SET tag_id = NULL WHERE tag_id = ?', id(req));
    run('DELETE FROM tags WHERE id = ?', id(req));
    return { ok: true };
  })));

  // ----- pages: sheet number / title, colour flag, bookmark, mark counts -----
  app.patch('/api/drawings/:id', h((req) => { patch('drawings', id(req), req.body, ['page_count', 'filename']); return get('SELECT * FROM drawings WHERE id = ?', id(req)); }));
  app.get('/api/projects/:id/pages', h((req) => {
    const pid = id(req);
    const names = all<Row>(`SELECT p.* FROM page_names p JOIN drawings d ON d.id = p.drawing_id WHERE d.project_id = ?`, pid);
    const counts = all<{ drawing_id: number; page: number; n: number }>(
      'SELECT drawing_id, page, COUNT(*) AS n FROM measurements WHERE project_id = ? AND deleted_at IS NULL GROUP BY drawing_id, page', pid);
    const scaled = all<{ drawing_id: number; page: number; label: string }>(
      'SELECT s.drawing_id, s.page, s.label FROM scales s JOIN drawings d ON d.id = s.drawing_id WHERE d.project_id = ?', pid);
    return { names, counts, scaled };
  }));
  const upsertPage = (drawingId: number, page: number, b: Row) => {
    run('INSERT INTO page_names (drawing_id, page) VALUES (?, ?) ON CONFLICT (drawing_id, page) DO NOTHING', drawingId, page);
    const keys = ['sheet_number', 'title', 'flag', 'bookmarked'].filter((k) => b[k] !== undefined);
    if (keys.length) {
      run(`UPDATE page_names SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE drawing_id = ? AND page = ?`,
        ...keys.map((k) => (k === 'bookmarked' ? (b[k] ? 1 : 0) : String(b[k]))), drawingId, page);
    }
    return get('SELECT * FROM page_names WHERE drawing_id = ? AND page = ?', drawingId, page);
  };
  app.put('/api/drawings/:id/pages/:page', h((req) => upsertPage(id(req), Number(req.params.page), req.body)));
  /** Fills detected sheet numbers / titles without overwriting names the user typed. */
  app.post('/api/drawings/:id/pages/detected', h((req) => tx(() => {
    for (const p of (req.body as { page: number; sheet_number: string; title: string }[]) ?? []) {
      const cur = get<{ sheet_number: string; title: string }>('SELECT * FROM page_names WHERE drawing_id = ? AND page = ?', id(req), Number(p.page));
      upsertPage(id(req), Number(p.page), {
        sheet_number: cur?.sheet_number || String(p.sheet_number ?? ''),
        title: cur?.title || String(p.title ?? ''),
      });
    }
    return all('SELECT * FROM page_names WHERE drawing_id = ?', id(req));
  })));

  // ----- scale + viewports (any change recomputes the page's marks) -----
  app.get('/api/drawings/:id/scales', h((req) => all('SELECT * FROM scales WHERE drawing_id = ?', id(req))));
  app.put('/api/drawings/:id/scales/:page', h((req) => {
    const page = Number(req.params.page);
    const fx = Number(req.body.ft_per_unit);
    if (!(fx > 0)) throw bad('Scale must be above zero');
    const fy = Number(req.body.ft_per_unit_y) > 0 ? Number(req.body.ft_per_unit_y) : null;
    run(`INSERT INTO scales (drawing_id, page, ft_per_unit, ft_per_unit_y, label) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (drawing_id, page) DO UPDATE SET ft_per_unit = excluded.ft_per_unit, ft_per_unit_y = excluded.ft_per_unit_y, label = excluded.label`,
    id(req), page, fx, fy, String(req.body.label ?? ''));
    recomputePage(id(req), page);
    return get('SELECT * FROM scales WHERE drawing_id = ? AND page = ?', id(req), page);
  }));
  /** Copies one page's scale to other pages of the same drawing. */
  app.post('/api/drawings/:id/scales/:page/copy', h((req) => {
    const src = get<{ ft_per_unit: number; ft_per_unit_y: number | null; label: string }>('SELECT * FROM scales WHERE drawing_id = ? AND page = ?', id(req), Number(req.params.page));
    if (!src) throw bad('That page has no scale yet');
    tx(() => {
      for (const p of (req.body.pages as number[]) ?? []) {
        run(`INSERT INTO scales (drawing_id, page, ft_per_unit, ft_per_unit_y, label) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (drawing_id, page) DO UPDATE SET ft_per_unit = excluded.ft_per_unit, ft_per_unit_y = excluded.ft_per_unit_y, label = excluded.label`,
        id(req), Number(p), src.ft_per_unit, src.ft_per_unit_y, src.label);
        recomputePage(id(req), Number(p));
      }
    });
    return all('SELECT * FROM scales WHERE drawing_id = ?', id(req));
  }));
  const vpOut = (v: Row) => ({ ...v, rect: JSON.parse(String(v.rect)) });
  app.post('/api/drawings/:id/viewports', h((req) => {
    const b = req.body;
    if (!(Number(b.ft_per_unit) > 0)) throw bad('Viewport scale must be above zero');
    const r = run('INSERT INTO viewports (drawing_id, page, rect, ft_per_unit, ft_per_unit_y, label) VALUES (?, ?, ?, ?, ?, ?)',
      id(req), Number(b.page), JSON.stringify(b.rect), Number(b.ft_per_unit), Number(b.ft_per_unit_y) > 0 ? Number(b.ft_per_unit_y) : null, String(b.label ?? ''));
    recomputePage(id(req), Number(b.page));
    return vpOut(get<Row>('SELECT * FROM viewports WHERE id = ?', r.lastInsertRowid)!);
  }));
  app.patch('/api/viewports/:id', h((req) => {
    const body: Row = { ...req.body };
    if (body.rect !== undefined) body.rect = JSON.stringify(body.rect);
    patch('viewports', id(req), body, ['rect', 'ft_per_unit', 'ft_per_unit_y', 'label']);
    const v = get<Row>('SELECT * FROM viewports WHERE id = ?', id(req));
    if (!v) throw bad('Unknown viewport');
    recomputePage(Number(v.drawing_id), Number(v.page));
    return vpOut(v);
  }));
  app.delete('/api/viewports/:id', h((req) => {
    const v = get<{ drawing_id: number; page: number }>('SELECT * FROM viewports WHERE id = ?', id(req));
    run('DELETE FROM viewports WHERE id = ?', id(req));
    if (v) recomputePage(v.drawing_id, v.page);
    return { ok: true };
  }));

  // ----- everything the canvas needs for one page, in one request -----
  app.get('/api/projects/:id/page-data', h((req) => {
    const pid = id(req); const d = Number(req.query.drawing_id); const p = Number(req.query.page ?? 1);
    return {
      scale: get('SELECT * FROM scales WHERE drawing_id = ? AND page = ?', d, p) ?? null,
      viewports: all<Row>('SELECT * FROM viewports WHERE drawing_id = ? AND page = ? ORDER BY id', d, p).map(vpOut),
      measurements: all<Row>('SELECT * FROM measurements WHERE project_id = ? AND drawing_id = ? AND page = ? AND deleted_at IS NULL ORDER BY id', pid, d, p).map(markOut),
      annotations: all<Row>('SELECT * FROM annotations WHERE project_id = ? AND drawing_id = ? AND page = ? AND deleted_at IS NULL ORDER BY id', pid, d, p).map(annOut),
      spaces: all<Row>('SELECT * FROM spaces WHERE project_id = ? AND drawing_id = ? AND page = ? AND deleted_at IS NULL ORDER BY id', pid, d, p).map(spaceOut),
    };
  }));
  /** All live marks of the project (measurements drawer, exports). */
  app.get('/api/projects/:id/measurements', h((req) => {
    const q = req.query as Record<string, string>;
    const rows = q.drawing_id
      ? all<Row>('SELECT * FROM measurements WHERE project_id = ? AND drawing_id = ? AND page = ? AND deleted_at IS NULL ORDER BY id', id(req), Number(q.drawing_id), Number(q.page ?? 1))
      : all<Row>('SELECT * FROM measurements WHERE project_id = ? AND deleted_at IS NULL ORDER BY id', id(req));
    return withSpaces(id(req), rows.map(markOut));
  }));
  /** All live spaces of the project (Spaces tab, space roll-ups). */
  app.get('/api/projects/:id/spaces', h((req) => liveSpaces(id(req))));

  // ----- bulk edits, activity log, undo / redo, trash -----
  app.post('/api/projects/:id/takeoff/bulk', h((req) => {
    const pid = id(req);
    const b = req.body as { measurements?: OpSet; annotations?: OpSet; spaces?: OpSet; author?: string; action?: string; summary?: string; drawing_id?: number; page?: number };
    return tx(() => {
      const { out, payload } = applyBulk(pid, b);
      const changed = [payload.m, payload.a, payload.s!].some((part) => part.created.length || part.removed.length || part.restored.length || part.after.length);
      let activityId: number | null = null;
      if (changed) {
        const r = run('INSERT INTO activity (project_id, drawing_id, page, action, summary, payload, author) VALUES (?, ?, ?, ?, ?, ?, ?)',
          pid, b.drawing_id ?? null, b.page ?? null, String(b.action ?? 'edit'), String(b.summary ?? ''), JSON.stringify(payload), String(b.author ?? ''));
        activityId = Number(r.lastInsertRowid);
      }
      return { ...out, activity_id: activityId };
    });
  }));
  app.get('/api/projects/:id/activity', h((req) => all(
    'SELECT id, drawing_id, page, action, summary, author, created_at, undone FROM activity WHERE project_id = ? ORDER BY id DESC LIMIT ?',
    id(req), Math.min(1000, Number(req.query.limit ?? 300)))));
  const replayRoute = (dir: 'undo' | 'redo') => h((req) => {
    const a = get<{ id: number; project_id: number; payload: string; undone: number }>('SELECT * FROM activity WHERE id = ?', id(req));
    if (!a) throw bad('Unknown activity');
    if ((dir === 'undo') === Boolean(a.undone)) return { ok: true, already: true };
    tx(() => {
      replay(a.project_id, JSON.parse(a.payload) as Payload, dir, String(req.body?.author ?? ''));
      run('UPDATE activity SET undone = ? WHERE id = ?', dir === 'undo' ? 1 : 0, a.id);
    });
    return { ok: true };
  });
  app.post('/api/activity/:id/undo', replayRoute('undo'));
  app.post('/api/activity/:id/redo', replayRoute('redo'));
  app.get('/api/projects/:id/takeoff/trash', h((req) => ({
    measurements: all<Row>('SELECT * FROM measurements WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', id(req)).map(markOut),
    annotations: all<Row>('SELECT * FROM annotations WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', id(req)).map(annOut),
  })));
}
