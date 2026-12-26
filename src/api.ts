export async function api<T = unknown>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(`/api${path}`, {
    ...rest,
    headers: json !== undefined ? { 'Content-Type': 'application/json', ...(rest.headers ?? {}) } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (!res.ok) {
    const msg = await res.json().then((j) => j.error).catch(() => res.statusText);
    throw new Error(msg || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export const money = (n: number | null | undefined, digits = 0) =>
  (n ?? 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
export const num = (n: number | null | undefined, digits = 0) =>
  (n ?? 0).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export interface Project {
  id: number; name: string; client: string; location: string; bid_due: string; status: string; notes: string;
  overhead_pct: number; profit_pct: number; contingency_pct: number; bond_pct: number; created_at: string;
}
export interface Drawing { id: number; project_id: number; filename: string; mime: string; uploaded_at: string; page_count: number }
/** A takeoff label (what is measured). Labels are grouped under a subject. */
export type LineStyle = 'solid' | 'dashed' | 'dotted';
export interface Condition {
  id: number; project_id: number; name: string; subject: string; trade: string; kind: 'area' | 'linear' | 'count'; color: string;
  height_ft: number; waste_pct: number; marker: MarkerShape; marker_size: number; depth_in: number; pitch_rise: number;
  measure_by: string; material_rate: number; labor_rate: number; freight_rate: number; notes: string; include_export: number; sort: number;
  /** Line width in screen px, line style, and area fill opacity (0–1). */
  line_width: number; line_style: LineStyle; fill_opacity: number;
  /** 1 = finished / checked: its marks cannot be drawn, moved, reshaped or deleted. */
  locked: number;
  /** Measured unit: SF / LF / EA. */
  unit: string; measurements: number; net_qty: number;
  /** Net quantity plus waste, in the measured unit. */
  qty: number; wall_sf: number | null;
  /** Quantity in the unit chosen by "measure by" (e.g. wall SF, sloped SF, CY). */
  report_qty: number; report_unit: string; cost: number;
}
export type MarkerShape = 'circle' | 'square' | 'triangle' | 'diamond' | 'cross' | 'star';
export interface Pt { x: number; y: number }
/** One takeoff mark. Points are PDF-point page units; value is in the label's measured unit before the repeat multiplier. */
export interface Measurement {
  id: number; project_id: number; drawing_id: number; page: number; condition_id: number; points: Pt[]; holes: Pt[][];
  value: number; perimeter: number; multiplier: number; deduct: number; author: string; created_at: string;
  tag_id: number | null; name: string; notes: string; space: string; deleted_at: string | null; deleted_by: string;
  /** The space the mark was drawn in (project list only); `space` typed by the estimator overrides it. */
  space_auto?: string;
  /** QC review state: '' (not reviewed), checked, question or fix; who set it and when. */
  status: MarkStatus; status_by: string; status_at: string;
  /** Values of the project's custom fields: { [fieldId]: value }. */
  fields?: Record<string, string | number | boolean>;
}
export type MarkStatus = '' | 'checked' | 'question' | 'fix';
/** A named region on a sheet (level, unit, room). Spaces nest by geometry. */
export interface Space {
  id: number; project_id: number; drawing_id: number; page: number; name: string; color: string; points: Pt[];
  author: string; created_at: string; deleted_at: string | null; deleted_by: string;
}
export type AnnotationKind = 'text' | 'callout' | 'note' | 'highlight' | 'dimension' | 'cloud' | 'arrow' | 'box' | 'ellipse';
export interface Annotation {
  id: number; project_id: number; drawing_id: number; page: number; kind: AnnotationKind; points: Pt[]; text: string; color: string;
  /** width: line width in screen px; dash: dashed line; fill: tinted inside (box / ellipse / cloud); both: arrowhead at both ends. */
  style: { fontSize?: number; line?: boolean; expanded?: boolean; opacity?: number; width?: number; dash?: boolean; fill?: boolean; both?: boolean };
  author: string; created_at: string; deleted_at: string | null; deleted_by: string;
}
export interface Tag { id: number; project_id: number; name: string; color: string; sort: number }
export interface PageScale { drawing_id: number; page: number; ft_per_unit: number; ft_per_unit_y: number | null; label: string }
export interface Viewport { id: number; drawing_id: number; page: number; rect: [number, number, number, number]; ft_per_unit: number; ft_per_unit_y: number | null; label: string }
export interface PageName { drawing_id: number; page: number; sheet_number: string; title: string; flag: string; bookmarked: number }
export interface PagesInfo { names: PageName[]; counts: { drawing_id: number; page: number; n: number }[]; scaled: { drawing_id: number; page: number; label: string }[] }
export interface PageData { scale: PageScale | null; viewports: Viewport[]; measurements: Measurement[]; annotations: Annotation[]; spaces?: Space[] }
export interface ActivityEntry { id: number; drawing_id: number | null; page: number | null; action: string; summary: string; author: string; created_at: string; undone: number }
export interface BulkOps<T> { create?: Partial<T>[]; update?: (Partial<T> & { id: number })[]; remove?: number[]; restore?: number[] }
export interface BulkRequest {
  measurements?: BulkOps<Measurement>; annotations?: BulkOps<Annotation & { style_merge?: Annotation['style'] }>; spaces?: BulkOps<Space>;
  action: string; summary: string; author: string; drawing_id?: number; page?: number;
}
export interface BulkResult {
  measurements: { created: Measurement[]; updated: Measurement[] };
  annotations: { created: Annotation[]; updated: Annotation[] };
  spaces?: { created: Space[]; updated: Space[] };
  activity_id: number | null;
}

export interface EstimateLine {
  id: number; division: string; description: string; condition_id: number | null; qty: number; unit: string;
  material_rate: number; labor_rate: number; equipment_rate: number; sub_amount: number; markup_pct: number; price_source: string;
  linked: boolean; condition_name: string | null; material: number; labor: number; equipment: number; direct: number; total: number;
}
export interface Estimate {
  lines: EstimateLine[];
  divisions: { division: string; total: number }[];
  summary: { direct: number; subtotal: number; overhead: number; contingency: number; profit: number; bond: number; total: number };
}
export interface PricingItem { id: number; division: string; description: string; unit: string; material_rate: number; labor_rate: number; region: string; source: string }
export interface Sub {
  id: number; company: string; trade: string; contact: string; email: string; phone: string; city: string; state: string;
  license_no: string; rating: number; notes: string; bid_count: number; award_count: number;
}
export interface Invitation { id: number; sub_id: number; trade: string; status: string; followups: number; updated_at: string; company: string; email: string; rating: number }
export interface Leveling {
  trade: string;
  rows: { scope: string; cells: (number | null)[]; plug: number }[];
  columns: { bid_id: number; sub_id: number; company: string; exclusions: string; awarded: boolean; base: number; gaps: string[]; adjusted: number }[];
  recommended_bid_id: number | null;
}
export interface Qc { score: number; blocked: boolean; items: { id: string; severity: 'critical' | 'warning' | 'ok'; title: string; detail: string }[] }
export interface Proposal { intro: string; inclusions: string; exclusions: string; alternates: { label: string; amount: number }[]; valid_days: number }

export const TRADES = ['General', 'Sitework', 'Demolition', 'Concrete', 'Masonry', 'Metals', 'Lumber', 'Framing', 'Insulation', 'Roofing', 'Siding',
  'Doors', 'Drywall', 'Painting', 'Flooring', 'Countertops', 'Plumbing', 'HVAC', 'Electrical'];

export const CSI: Record<string, string> = {
  '01': 'General Requirements', '02': 'Existing Conditions', '03': 'Concrete', '04': 'Masonry', '05': 'Metals', '06': 'Wood & Plastics',
  '07': 'Thermal & Moisture', '08': 'Openings', '09': 'Finishes', '10': 'Specialties', '11': 'Equipment', '12': 'Furnishings',
  '21': 'Fire Suppression', '22': 'Plumbing', '23': 'HVAC', '26': 'Electrical', '27': 'Communications', '31': 'Earthwork', '32': 'Exterior Improvements', '33': 'Utilities',
};

export const STATUS_LABEL: Record<string, string> = { bidding: 'Bidding', submitted: 'Submitted', won: 'Won', lost: 'Lost', 'no-go': 'No-go' };
