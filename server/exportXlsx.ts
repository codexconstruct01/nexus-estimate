/**
 * Takeoff workbook export: GET /api/projects/:id/takeoff.xlsx
 * Sheets: Summary (per label, with waste and cost), Measurements (every live mark), By tag (tag x label), By page.
 */
import type { Express, NextFunction, Request, Response } from 'express';
import type ExcelJS from 'exceljs';

// exceljs is large; load it on first export so the API starts quickly.
let excel: Promise<typeof import('exceljs')> | null = null;
const loadExcel = () => (excel ??= import('exceljs').then((m) => ((m as { default?: typeof import('exceljs') }).default ?? m)));
import { all, get } from './db.ts';
import { conditionQuantities } from './calc.ts';
import { withSpaces } from './takeoff.ts';
import { effectiveSpace } from '../shared/spaces.ts';
import { fieldText, fieldValue, type FieldValues, type MarkField } from '../shared/fields.ts';

interface MarkRow {
  id: number; drawing_id: number; page: number; condition_id: number; value: number; perimeter: number; multiplier: number; deduct: number;
  author: string; created_at: string; tag_id: number | null; name: string; notes: string; space: string; space_auto?: string; status?: string; status_by?: string; fields?: FieldValues;
}
interface ColSpec { header: string; key: string; width: number; numFmt?: string }

const QTY = '#,##0.00';
const MONEY = '$#,##0.00';
const KIND_NAME: Record<string, string> = { area: 'Area', linear: 'Linear', count: 'Count' };
const signed = (m: MarkRow) => (m.deduct ? -1 : 1) * m.value * (m.multiplier || 1);
const REVIEW_NAME: Record<string, string> = { '': '', checked: 'Checked', question: 'Question', fix: 'Needs fix' };
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Adds a sheet with a bold frozen header row, an auto-filter over the header and per-column number formats. */
function sheet(wb: ExcelJS.Workbook, name: string, cols: ColSpec[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.numFmt ? { numFmt: c.numFmt } : {} }));
  const head = ws.getRow(1);
  head.font = { bold: true };
  head.alignment = { vertical: 'middle' };
  head.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8ECF1' } };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF9AA4B2' } } };
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}
function boldRow(row: ExcelJS.Row, shade = false) {
  row.font = { bold: true };
  if (shade) row.eachCell({ includeEmpty: true }, (cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F5F8' } }; });
}

function buildWorkbook(ExcelJS: typeof import('exceljs'), pid: number) {
  const conds = conditionQuantities(pid);
  const condById = new Map(conds.map((c) => [c.id, c]));
  const condOrder = new Map(conds.map((c, i) => [c.id, i]));
  const tags = all<{ id: number; name: string }>('SELECT id, name FROM tags WHERE project_id = ? ORDER BY sort, id', pid);
  const tagOrder = new Map(tags.map((t, i) => [t.id, i]));
  const tagName = new Map(tags.map((t) => [t.id, t.name]));
  const drawings = all<{ id: number; filename: string }>('SELECT id, filename FROM drawings WHERE project_id = ? ORDER BY uploaded_at, id', pid);
  const drawingOrder = new Map(drawings.map((d, i) => [d.id, i]));
  const drawingName = new Map(drawings.map((d) => [d.id, d.filename]));
  const names = all<{ drawing_id: number; page: number; sheet_number: string; title: string }>(
    'SELECT p.drawing_id, p.page, p.sheet_number, p.title FROM page_names p JOIN drawings d ON d.id = p.drawing_id WHERE d.project_id = ?', pid);
  const nameByPage = new Map(names.map((n) => [`${n.drawing_id}:${n.page}`, n]));
  const pageLabel = (drawingId: number, page: number) => {
    const n = nameByPage.get(`${drawingId}:${page}`);
    const named = [n?.sheet_number, n?.title].filter(Boolean).join(' - ');
    return named || `${drawingName.get(drawingId) ?? 'Drawing'} p.${page}`;
  };
  const rawMarks = all<MarkRow & { points: string }>('SELECT * FROM measurements WHERE project_id = ? AND deleted_at IS NULL ORDER BY id', pid)
    .filter((m) => condById.has(m.condition_id));
  // The Space column shows the space a mark was drawn in unless the estimator typed one.
  const marks = withSpaces(pid, rawMarks.map((m) => ({ ...m, id: Number(m.id), points: JSON.parse(m.points), fields: JSON.parse(String((m as { fields?: string }).fields || '{}')) }))) as unknown as MarkRow[];
  const fields = all<{ id: number; project_id: number; name: string; type: string; options: string; sort: number }>('SELECT * FROM mark_fields WHERE project_id = ? ORDER BY sort, id', pid)
    .map((f) => ({ ...f, options: JSON.parse(f.options || '{}') })) as unknown as MarkField[];
  const tagRank = (m: MarkRow) => (m.tag_id != null && tagOrder.has(m.tag_id) ? tagOrder.get(m.tag_id)! : tags.length);
  const tagOf = (m: MarkRow) => (m.tag_id != null ? tagName.get(m.tag_id) ?? '' : '');

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Nexus Estimate';
  wb.created = new Date();

  // ----- Summary -----
  const sum = sheet(wb, 'Summary', [
    { header: 'Subject', key: 'subject', width: 24 },
    { header: 'Label', key: 'label', width: 34 },
    { header: 'Type', key: 'type', width: 10 },
    { header: 'Measured qty', key: 'net', width: 15, numFmt: QTY },
    { header: 'Unit', key: 'unit', width: 8 },
    { header: 'Waste %', key: 'waste', width: 10, numFmt: '0.0' },
    { header: 'Qty with waste', key: 'qty', width: 16, numFmt: QTY },
    { header: 'Reported qty', key: 'report', width: 15, numFmt: QTY },
    { header: 'Reported unit', key: 'report_unit', width: 14 },
    { header: 'Material $/unit', key: 'material', width: 16, numFmt: MONEY },
    { header: 'Labor $/unit', key: 'labor', width: 14, numFmt: MONEY },
    { header: 'Freight $/unit', key: 'freight', width: 15, numFmt: MONEY },
    { header: 'Cost', key: 'cost', width: 16, numFmt: MONEY },
  ]);
  const exported = conds.filter((c) => Number(c.include_export) === 1);
  const subjects: string[] = [];
  for (const c of exported) if (!subjects.includes(c.subject || '')) subjects.push(c.subject || '');
  let grand = 0;
  for (const s of subjects) {
    let sub = 0;
    for (const c of exported.filter((x) => (x.subject || '') === s)) {
      sum.addRow({
        subject: s || '(No subject)', label: c.name, type: KIND_NAME[c.kind] ?? c.kind, net: c.net_qty, unit: c.unit, waste: c.waste_pct || 0, qty: c.qty,
        report: c.report_qty, report_unit: c.report_unit, material: c.material_rate || 0, labor: c.labor_rate || 0, freight: c.freight_rate || 0, cost: c.cost,
      });
      sub += c.cost;
    }
    boldRow(sum.addRow({ subject: `${s || '(No subject)'} subtotal`, cost: round2(sub) }), true);
    grand += sub;
  }
  const totalRow = sum.addRow({ subject: 'Grand total', cost: round2(grand) });
  boldRow(totalRow);
  totalRow.eachCell({ includeEmpty: true }, (cell) => { cell.border = { top: { style: 'double', color: { argb: 'FF4B5563' } } }; });

  // ----- Measurements -----
  const ms = sheet(wb, 'Measurements', [
    { header: 'Tag', key: 'tag', width: 18 },
    { header: 'Subject', key: 'subject', width: 22 },
    { header: 'Label', key: 'label', width: 30 },
    { header: 'Name', key: 'name', width: 24 },
    { header: 'Page / sheet', key: 'page', width: 32 },
    { header: 'Qty', key: 'qty', width: 14, numFmt: QTY },
    { header: 'Unit', key: 'unit', width: 8 },
    { header: 'Repeat', key: 'repeat', width: 9, numFmt: '0.##' },
    { header: 'Perimeter (LF)', key: 'perimeter', width: 15, numFmt: QTY },
    { header: 'Space', key: 'space', width: 18 },
    { header: 'Review', key: 'review', width: 14 },
    { header: 'Reviewed by', key: 'reviewed_by', width: 16 },
    ...fields.map((f) => ({ header: f.name, key: `f${f.id}`, width: Math.max(12, Math.min(28, f.name.length + 4)), numFmt: f.type === 'number' || f.type === 'formula' ? QTY : undefined })),
    { header: 'Notes', key: 'notes', width: 36 },
    { header: 'Author', key: 'author', width: 16 },
    { header: 'Created', key: 'created', width: 20 },
  ]);
  const sorted = [...marks].sort((a, b) =>
    tagRank(a) - tagRank(b)
    || (condOrder.get(a.condition_id) ?? 0) - (condOrder.get(b.condition_id) ?? 0)
    || (drawingOrder.get(a.drawing_id) ?? 0) - (drawingOrder.get(b.drawing_id) ?? 0)
    || a.page - b.page || a.id - b.id);
  for (const m of sorted) {
    const c = condById.get(m.condition_id)!;
    ms.addRow({
      tag: tagOf(m), subject: c.subject || '', label: c.name, name: m.name || '', page: pageLabel(m.drawing_id, m.page), qty: round2(signed(m)), unit: c.unit,
      repeat: m.multiplier || 1, perimeter: c.kind === 'area' ? round2((m.perimeter || 0) * (m.multiplier || 1)) : null,
      ...Object.fromEntries(fields.map((f) => {
        const ctx = { qty: signed(m), net: m.value * (m.multiplier || 1), repeat: m.multiplier || 1, height: Number(c.height_ft) || 0, depth: Number(c.depth_in) || 0, perimeter: (m.perimeter || 0) * (m.multiplier || 1) };
        const v = fieldValue(f, m.fields ?? {}, fields, ctx);
        return [`f${f.id}`, v === null ? null : f.type === 'number' || f.type === 'formula' ? round2(Number(v)) : fieldText(f, v)];
      })),
      space: effectiveSpace(m), review: REVIEW_NAME[m.status ?? ''] ?? '', reviewed_by: m.status ? m.status_by ?? '' : '', notes: m.notes || '', author: m.author || '', created: m.created_at || '',
    });
  }

  // ----- By tag (tag x label pivot of signed quantities) -----
  const usedTags = tags.filter((t) => marks.some((m) => m.tag_id === t.id));
  const hasUntagged = marks.some((m) => m.tag_id == null || !tagName.has(m.tag_id));
  const tagCols = [...usedTags.map((t) => ({ key: `t${t.id}`, header: t.name })), ...(hasUntagged || !usedTags.length ? [{ key: 'none', header: 'No tag' }] : [])];
  const bt = sheet(wb, 'By tag', [
    { header: 'Subject', key: 'subject', width: 22 },
    { header: 'Label', key: 'label', width: 30 },
    { header: 'Unit', key: 'unit', width: 8 },
    ...tagCols.map((t) => ({ header: t.header, key: t.key, width: Math.max(12, Math.min(28, t.header.length + 4)), numFmt: QTY })),
    { header: 'Total', key: 'total', width: 14, numFmt: QTY },
  ]);
  const pivot = new Map<number, Map<string, number>>();
  for (const m of marks) {
    const key = m.tag_id != null && tagName.has(m.tag_id) ? `t${m.tag_id}` : 'none';
    const row = pivot.get(m.condition_id) ?? new Map<string, number>();
    row.set(key, (row.get(key) ?? 0) + signed(m));
    pivot.set(m.condition_id, row);
  }
  for (const c of conds) {
    const row = pivot.get(c.id);
    if (!row) continue;
    const out: Record<string, string | number> = { subject: c.subject || '', label: c.name, unit: c.unit };
    let total = 0;
    for (const [k, v] of row) { out[k] = round2(v); total += v; }
    out.total = round2(total);
    bt.addRow(out);
  }
  bt.getColumn('total').font = { bold: true };

  // ----- By page -----
  const bp = sheet(wb, 'By page', [
    { header: 'Page / sheet', key: 'page', width: 34 },
    { header: 'Subject', key: 'subject', width: 22 },
    { header: 'Label', key: 'label', width: 30 },
    { header: 'Marks', key: 'n', width: 9, numFmt: '#,##0' },
    { header: 'Qty', key: 'qty', width: 14, numFmt: QTY },
    { header: 'Unit', key: 'unit', width: 8 },
  ]);
  const perPage = new Map<string, { drawing_id: number; page: number; condition_id: number; n: number; qty: number }>();
  for (const m of marks) {
    const key = `${m.drawing_id}:${m.page}:${m.condition_id}`;
    const e = perPage.get(key) ?? { drawing_id: m.drawing_id, page: m.page, condition_id: m.condition_id, n: 0, qty: 0 };
    e.n += 1; e.qty += signed(m);
    perPage.set(key, e);
  }
  const pageRows = [...perPage.values()].sort((a, b) =>
    (drawingOrder.get(a.drawing_id) ?? 0) - (drawingOrder.get(b.drawing_id) ?? 0) || a.page - b.page
    || (condOrder.get(a.condition_id) ?? 0) - (condOrder.get(b.condition_id) ?? 0));
  for (const e of pageRows) {
    const c = condById.get(e.condition_id)!;
    bp.addRow({ page: pageLabel(e.drawing_id, e.page), subject: c.subject || '', label: c.name, n: e.n, qty: round2(e.qty), unit: c.unit });
  }
  return wb;
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9 ._()-]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'project';

export function registerExportRoutes(app: Express): void {
  app.get('/api/projects/:id/takeoff.xlsx', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const pid = Number(req.params.id);
      const project = get<{ name: string }>('SELECT name FROM projects WHERE id = ?', pid);
      if (!project) { res.status(404).json({ error: 'not found' }); return; }
      const data = await buildWorkbook(await loadExcel(), pid).xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName(project.name)}-takeoff.xlsx"`);
      res.setHeader('Cache-Control', 'no-store');
      res.end(Buffer.from(data as ArrayBuffer));
    } catch (e) { next(e); }
  });
}
