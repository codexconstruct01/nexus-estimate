import { all, get } from './db.ts';

export interface ConditionRow {
  id: number; project_id: number; name: string; trade: string;
  kind: 'area' | 'linear' | 'count'; color: string; height_ft: number; waste_pct: number;
  subject: string; marker: string; marker_size: number; depth_in: number; pitch_rise: number; measure_by: string;
  material_rate: number; labor_rate: number; freight_rate: number; notes: string; include_export: number; sort: number;
  line_width?: number; line_style?: string; fill_opacity?: number;
}
export interface LineRow {
  id: number; project_id: number; division: string; description: string; condition_id: number | null;
  qty: number; unit: string; material_rate: number; labor_rate: number; equipment_rate: number;
  sub_amount: number; markup_pct: number; price_source: string; sort: number;
}

export const UNIT_FOR_KIND = { area: 'SF', linear: 'LF', count: 'EA' } as const;

/** Quantity a label reports, by its "measure by" setting. Empty means the default for its kind. */
export const MEASURE_BY: Record<ConditionRow['kind'], { id: string; label: string; unit: string }[]> = {
  linear: [{ id: 'length', label: 'Length', unit: 'LF' }, { id: 'wall_area', label: 'Wall area (length × height)', unit: 'SF' }],
  area: [{ id: 'area', label: 'Plan area', unit: 'SF' }, { id: 'sloped', label: 'Sloped area (area × pitch factor)', unit: 'SF' }, { id: 'volume', label: 'Volume (area × depth)', unit: 'CY' }],
  count: [{ id: 'each', label: 'Each', unit: 'EA' }, { id: 'length', label: 'Length (count × height)', unit: 'LF' }],
};
export function measureBy(c: Pick<ConditionRow, 'kind' | 'measure_by' | 'height_ft'>) {
  const opts = MEASURE_BY[c.kind];
  const found = opts.find((o) => o.id === c.measure_by);
  if (found) return found;
  // Legacy default: a linear label with a height reports wall area.
  return c.kind === 'linear' && c.height_ft > 0 ? opts[1] : opts[0];
}
function reported(c: ConditionRow, qty: number) {
  switch (measureBy(c).id) {
    case 'wall_area': return qty * (c.height_ft || 0);
    case 'sloped': return qty * Math.sqrt(1 + ((c.pitch_rise || 0) / 12) ** 2);
    case 'volume': return (qty * (c.depth_in || 0)) / 12 / 27;
    case 'length': return c.kind === 'count' ? qty * (c.height_ft || 0) : qty;
    default: return qty;
  }
}

/**
 * Net quantity for every label of a project: adds − deducts (× repeat), then waste.
 * `qty` is in the measured unit (SF / LF / EA); `report_qty` / `report_unit` follow the label's "measure by".
 */
export function conditionQuantities(projectId: number) {
  const conds = all<ConditionRow>('SELECT * FROM conditions WHERE project_id = ? ORDER BY subject, sort, name', projectId);
  const sums = all<{ condition_id: number; net: number; n: number }>(
    `SELECT condition_id, SUM(CASE WHEN deduct = 1 THEN -value ELSE value END * multiplier) AS net, COUNT(*) AS n
       FROM measurements WHERE project_id = ? AND deleted_at IS NULL GROUP BY condition_id`, projectId);
  const byId = new Map(sums.map((s) => [s.condition_id, s]));
  return conds.map((c) => {
    const s = byId.get(c.id);
    const net = Math.max(0, s?.net ?? 0);
    const withWaste = net * (1 + (c.waste_pct || 0) / 100);
    const wallSf = c.kind === 'linear' && c.height_ft > 0 ? withWaste * c.height_ft : null;
    const mb = measureBy(c);
    const reportQty = reported(c, withWaste);
    const unitCost = (c.material_rate || 0) + (c.labor_rate || 0) + (c.freight_rate || 0);
    return {
      ...c,
      unit: UNIT_FOR_KIND[c.kind],
      measurements: s?.n ?? 0,
      net_qty: round(net),
      qty: round(withWaste),
      wall_sf: wallSf === null ? null : round(wallSf),
      measure_by: mb.id,
      report_qty: round(reportQty),
      report_unit: mb.unit,
      cost: round(reportQty * unitCost),
    };
  });
}

export function lineTotals(l: LineRow) {
  const material = l.qty * l.material_rate;
  const labor = l.qty * l.labor_rate;
  const equipment = l.qty * l.equipment_rate;
  const direct = material + labor + equipment + l.sub_amount;
  const total = direct * (1 + (l.markup_pct || 0) / 100);
  return { material: round(material), labor: round(labor), equipment: round(equipment), direct: round(direct), total: round(total) };
}

/** Estimate lines with linked condition quantities resolved, plus division subtotals and project summary. */
export function estimate(projectId: number) {
  const project = get<Record<string, number>>('SELECT * FROM projects WHERE id = ?', projectId);
  if (!project) return null;
  const qtys = new Map(conditionQuantities(projectId).map((c) => [c.id, c]));
  const lines = all<LineRow>('SELECT * FROM estimate_lines WHERE project_id = ? ORDER BY division, sort, id', projectId)
    .map((l) => {
      const cond = l.condition_id ? qtys.get(l.condition_id) : undefined;
      const qty = cond ? (l.unit === cond.report_unit ? cond.report_qty : l.unit === 'SF' && cond.wall_sf !== null ? cond.wall_sf : cond.qty) : l.qty;
      const resolved = { ...l, qty, linked: Boolean(cond), condition_name: cond?.name ?? null };
      return { ...resolved, ...lineTotals(resolved) };
    });
  const divisions = new Map<string, number>();
  let direct = 0; let subtotal = 0;
  for (const l of lines) {
    divisions.set(l.division, round((divisions.get(l.division) ?? 0) + l.total));
    direct += l.direct; subtotal += l.total;
  }
  const overhead = subtotal * project.overhead_pct / 100;
  const contingency = subtotal * project.contingency_pct / 100;
  const profit = (subtotal + overhead + contingency) * project.profit_pct / 100;
  const beforeBond = subtotal + overhead + contingency + profit;
  const bond = beforeBond * project.bond_pct / 100;
  return {
    lines,
    divisions: [...divisions.entries()].map(([division, total]) => ({ division, total })),
    summary: {
      direct: round(direct), subtotal: round(subtotal), overhead: round(overhead), contingency: round(contingency),
      profit: round(profit), bond: round(bond), total: round(beforeBond + bond),
    },
  };
}

interface BidItem { scope: string; amount: number | null }

/** Normalized leveling matrix per trade. Missing/excluded items are plugged with the average of the other bidders. */
export function leveling(projectId: number, trade: string) {
  const bids = all<{ id: number; sub_id: number; company: string; items: string; exclusions: string; awarded: number }>(
    `SELECT b.id, b.sub_id, s.company, b.items, b.exclusions, b.awarded FROM bids b JOIN subs s ON s.id = b.sub_id
      WHERE b.project_id = ? AND b.trade = ? ORDER BY s.company`, projectId, trade);
  const parsed = bids.map((b) => ({ ...b, items: JSON.parse(b.items) as BidItem[] }));
  const scopes: string[] = [];
  for (const b of parsed) for (const it of b.items) if (!scopes.includes(it.scope)) scopes.push(it.scope);
  const rows = scopes.map((scope) => {
    const cells = parsed.map((b) => {
      const it = b.items.find((i) => i.scope === scope);
      return it ? it.amount : null;
    });
    const priced = cells.filter((c): c is number => typeof c === 'number');
    const avg = priced.length ? priced.reduce((a, b) => a + b, 0) / priced.length : 0;
    return { scope, cells, plug: round(avg) };
  });
  const columns = parsed.map((b, i) => {
    const base = rows.reduce((t, r) => t + (r.cells[i] ?? 0), 0);
    const gaps = rows.filter((r) => r.cells[i] === null).map((r) => r.scope);
    const plugs = rows.reduce((t, r) => t + (r.cells[i] === null ? r.plug : 0), 0);
    return {
      bid_id: b.id, sub_id: b.sub_id, company: b.company, exclusions: b.exclusions, awarded: Boolean(b.awarded),
      base: round(base), gaps, adjusted: round(base + plugs),
    };
  });
  const best = columns.length ? columns.reduce((a, b) => (b.adjusted < a.adjusted ? b : a)) : null;
  return { trade, rows, columns, recommended_bid_id: best?.bid_id ?? null };
}

export interface QcItem { id: string; severity: 'critical' | 'warning' | 'ok'; title: string; detail: string }

/** Bid readiness checks; critical items block proposal export. */
export function qc(projectId: number) {
  const items: QcItem[] = [];
  const project = get<{ bid_due: string; name: string }>('SELECT * FROM projects WHERE id = ?', projectId);
  const est = estimate(projectId);
  if (!project || !est) return null;
  const conds = conditionQuantities(projectId);

  items.push(project.bid_due
    ? { id: 'due', severity: 'ok', title: 'Bid due date set', detail: project.bid_due }
    : { id: 'due', severity: 'warning', title: 'No bid due date', detail: 'Set a due date so deadline alerts work.' });

  if (est.lines.length === 0) items.push({ id: 'lines', severity: 'critical', title: 'Estimate is empty', detail: 'Add estimate lines or generate them from takeoff conditions.' });

  const unpriced = est.lines.filter((l) => l.total <= 0);
  items.push(unpriced.length
    ? { id: 'unpriced', severity: 'critical', title: `${unpriced.length} unpriced line(s)`, detail: unpriced.slice(0, 5).map((l) => l.description || '(no description)').join(', ') }
    : { id: 'unpriced', severity: 'ok', title: 'Every line is priced', detail: '' });

  const linkedIds = new Set(est.lines.map((l) => l.condition_id).filter(Boolean));
  const orphan = conds.filter((c) => c.measurements > 0 && !linkedIds.has(c.id));
  items.push(orphan.length
    ? { id: 'orphan', severity: 'critical', title: `${orphan.length} measured condition(s) not in estimate`, detail: orphan.map((c) => c.name).join(', ') }
    : { id: 'orphan', severity: 'ok', title: 'All takeoff quantities flow into the estimate', detail: '' });

  const zeroLinked = est.lines.filter((l) => l.linked && l.qty <= 0);
  if (zeroLinked.length) items.push({ id: 'zeroqty', severity: 'warning', title: `${zeroLinked.length} linked line(s) with zero quantity`, detail: zeroLinked.map((l) => l.description).join(', ') });

  const wasteRules: Record<string, number> = { Concrete: 5, Drywall: 10, Lumber: 10, Framing: 10, Flooring: 7, Insulation: 5 };
  for (const c of conds) {
    const min = wasteRules[c.trade];
    if (min !== undefined && c.measurements > 0 && c.waste_pct < min) {
      items.push({ id: `waste-${c.id}`, severity: 'warning', title: `Low waste factor: ${c.name}`, detail: `${c.waste_pct}% vs typical ${min}% for ${c.trade}.` });
    }
  }

  const lib = all<{ description: string; unit: string; material_rate: number; labor_rate: number }>('SELECT * FROM pricing_items');
  for (const l of est.lines) {
    const ref = lib.find((p) => p.description.toLowerCase() === l.description.toLowerCase() && p.unit === l.unit);
    if (!ref) continue;
    const refRate = ref.material_rate + ref.labor_rate;
    const rate = l.material_rate + l.labor_rate;
    if (refRate > 0 && Math.abs(rate - refRate) / refRate > 0.2) {
      items.push({ id: `outlier-${l.id}`, severity: 'warning', title: `Pricing outlier: ${l.description}`, detail: `$${rate.toFixed(2)}/${l.unit} vs library $${refRate.toFixed(2)} (${Math.round(((rate - refRate) / refRate) * 100)}%).` });
    }
  }

  const invitedTrades = all<{ trade: string }>('SELECT DISTINCT trade FROM invitations WHERE project_id = ?', projectId).map((r) => r.trade);
  const bidTrades = all<{ trade: string; awarded: number }>('SELECT trade, MAX(awarded) AS awarded FROM bids WHERE project_id = ? GROUP BY trade', projectId);
  for (const t of invitedTrades) {
    const b = bidTrades.find((x) => x.trade === t);
    if (!b) items.push({ id: `nobid-${t}`, severity: 'critical', title: `No sub bids received: ${t}`, detail: 'Chase invited subs or self-perform this scope.' });
    else if (!b.awarded) items.push({ id: `noaward-${t}`, severity: 'warning', title: `No award selected: ${t}`, detail: 'Level the bids and award a carrier number.' });
  }

  const penalty = items.reduce((p, i) => p + (i.severity === 'critical' ? 20 : i.severity === 'warning' ? 5 : 0), 0);
  const score = Math.max(0, 100 - penalty);
  const blocked = items.some((i) => i.severity === 'critical');
  return { score, blocked, items };
}

export const round = (n: number) => Math.round(n * 100) / 100;
