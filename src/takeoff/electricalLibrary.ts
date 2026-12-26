/**
 * Electrical starter library: items to count or measure, assembly allowances and the scope checklist.
 * Assembly ratios, scope rows and length rules come from the electrical-takeoff skill. Items follow its scope categories and the
 * label style used in past jobs ("CODE - description"); they are a starting list, the drawing's own legend and schedule decide.
 * No prices in here: rates belong in the pricing library.
 */
import type { LineStyle, MarkerShape } from '../api';

export interface LibItem { code: string; desc: string; kind: 'count' | 'linear'; marker?: MarkerShape; line?: LineStyle }
export interface LibGroup { subject: string; source: string; items: LibItem[] }

const n = (code: string, desc: string, marker: MarkerShape = 'circle'): LibItem => ({ code, desc, kind: 'count', marker });
const l = (code: string, desc: string, line: LineStyle = 'solid'): LibItem => ({ code, desc, kind: 'linear', line });

export const ITEM_GROUPS: LibGroup[] = [
  { subject: 'Lighting', source: 'Lighting plans and fixture schedule. Rename the code to the schedule type (A, B1...).', items: [
    n('TROF-24', '2x4 LED troffer or flat panel', 'square'), n('TROF-24E', '2x4 LED troffer, emergency version', 'square'),
    n('TROF-22', '2x2 LED troffer or flat panel', 'square'), n('TROF-22E', '2x2 LED troffer, emergency version', 'square'),
    n('DL', 'Recessed downlight'), n('DLE', 'Recessed downlight, emergency version'),
    n('HB', 'High bay'), n('HBE', 'High bay, emergency version'),
    n('STRIP', '4 ft LED strip or wraparound', 'diamond'), n('STRIPE', '4 ft LED strip, emergency version', 'diamond'),
    n('PEND', 'Pendant or linear suspended fixture', 'diamond'), n('UC', 'Undercabinet light', 'diamond'), n('VAN', 'Vanity or wall bracket light', 'triangle'),
    n('WP', 'Exterior wall pack or sconce', 'triangle'), n('TH', 'Track head'), l('TRK', 'Lighting track'),
  ] },
  { subject: 'Exit and emergency', source: 'Lighting plans, fixture schedule and the life safety plan. Compare both plans.', items: [
    n('X1', 'Exit sign, single face', 'star'), n('X2', 'Exit sign, double face', 'star'), n('XC', 'Combination exit sign and emergency light', 'star'),
    n('EM', 'Emergency light unit, two heads', 'diamond'), n('RH', 'Remote emergency head', 'triangle'), n('INV', 'Central lighting inverter', 'square'),
  ] },
  { subject: 'Lighting controls', source: 'Lighting plans and control schedule.', items: [
    n('SW', 'Switch, single pole', 'square'), n('SW3', 'Switch, 3-way', 'square'), n('SW4', 'Switch, 4-way', 'square'), n('SWD', 'Dimmer switch', 'square'),
    n('SW3D', 'Dimmer switch, 3-way', 'square'), n('SWLV', 'Low voltage wall station', 'square'), n('SWOS', 'Wall switch with occupancy sensor', 'diamond'),
    n('OS', 'Ceiling occupancy sensor', 'diamond'), n('DS', 'Daylight sensor', 'triangle'), n('PC', 'Photocell, exterior', 'triangle'),
    n('PP', 'Power or relay pack', 'cross'), n('CONT', 'Lighting contactor', 'cross'), n('TS', 'Time switch', 'cross'),
  ] },
  { subject: 'Receptacles', source: 'Power plans and legend. A changed letter, fill or stroke is a different item.', items: [
    n('REC-D', 'Duplex receptacle, 20A 125V'), n('REC-GF', 'GFCI duplex receptacle'), n('REC-WP', 'GFCI duplex receptacle, weatherproof in-use cover', 'triangle'),
    n('REC-Q', 'Double duplex (quad) receptacle', 'square'), n('REC-AC', 'Duplex receptacle above counter'), n('REC-HC', 'Duplex receptacle, half controlled', 'diamond'),
    n('REC-USB', 'Duplex receptacle with USB'), n('REC-IG', 'Duplex receptacle, isolated ground', 'triangle'), n('REC-S', 'Single receptacle'),
    n('REC-SP', 'Special purpose receptacle (note the NEMA type)', 'star'), n('FB', 'Floor box', 'square'), n('PT', 'Poke-through', 'cross'), n('CR', 'Cord reel', 'cross'),
  ] },
  { subject: 'Equipment connections', source: 'Equipment schedule, power, mechanical and plumbing sheets. Some have no electrical symbol.', items: [
    n('EQ-120', 'Equipment connection, 120V', 'diamond'), n('EQ-1PH', 'Equipment connection, 208/240V 1 phase', 'diamond'), n('EQ-3PH', 'Equipment connection, 3 phase', 'diamond'),
    n('EQ-RTU', 'Rooftop unit connection', 'star'), n('EQ-WH', 'Water heater connection', 'diamond'), n('EQ-EF', 'Exhaust fan connection', 'diamond'), n('EQ-HD', 'Hand dryer connection', 'diamond'),
    n('DISC-NF', 'Disconnect, non-fused', 'square'), n('DISC-F', 'Disconnect, fused', 'square'), n('DISC-WP', 'Disconnect, NEMA 3R', 'square'),
    n('MSTR', 'Motor starter', 'square'), n('VFD', 'VFD connection', 'square'), n('MRS', 'Motor rated switch', 'cross'), n('TSTAT', 'Line voltage thermostat', 'cross'), n('JB', 'Junction box'),
  ] },
  { subject: 'Service and distribution', source: 'One-line diagram and panel schedules. Send these to a supplier for a quote.', items: [
    n('SWBD', 'Switchboard or switchgear', 'square'), n('PNL', 'Panelboard with breakers per schedule', 'square'), n('CB', 'Breaker in existing gear', 'cross'), n('XF', 'Dry type transformer', 'triangle'),
    n('SVC', 'Service disconnect', 'square'), n('METER', 'Meter base or CT cabinet'), n('ATS', 'Automatic transfer switch', 'diamond'), n('GEN', 'Generator', 'star'), n('UPS', 'UPS', 'star'), n('SPD', 'Surge protective device', 'cross'),
  ] },
  { subject: 'Feeders', source: 'One-line diagram and feeder schedule. One label per size, plan length only.', items: [
    l('FDR-1', 'Feeder, size per schedule'), l('FDR-2', 'Feeder, second size per schedule', 'dashed'),
  ] },
  { subject: 'Containment', source: 'Power and tray plans, details.', items: [
    l('TRAY', 'Cable tray'), l('EMT', 'Conduit, exposed or above ceiling'), l('UG-C', 'Conduit, underslab or underground', 'dashed'), l('RWY', 'Surface raceway', 'dotted'), n('SLV', 'Sleeve through wall or floor, with firestop', 'cross'),
  ] },
  { subject: 'Communications outlets', source: 'Technology sheets. Check who does cabling and who does pathway only.', items: [
    n('TO-1', 'Data outlet, 1 port', 'triangle'), n('TO-2', 'Data outlet, 2 ports', 'triangle'), n('WAP', 'Wireless access point outlet', 'star'), n('CAM', 'Camera outlet', 'diamond'),
    n('TV', 'TV outlet', 'square'), n('CRDR', 'Card reader or door access device', 'cross'), n('TTB', 'Telephone terminal board or rack', 'square'),
  ] },
  { subject: 'Fire alarm', source: 'Fire alarm sheets; duct detectors also on the mechanical sheets.', items: [
    n('FA-SD', 'Smoke detector'), n('FA-HD', 'Heat detector'), n('FA-DD', 'Duct smoke detector', 'diamond'), n('FA-PS', 'Manual pull station', 'square'), n('FA-HS', 'Horn/strobe', 'triangle'),
    n('FA-S', 'Strobe', 'triangle'), n('FA-MOD', 'Monitor or control module', 'cross'), n('FA-FS', 'Flow or tamper switch connection', 'cross'), n('FACP', 'Fire alarm control panel', 'star'), n('FA-ANN', 'Annunciator', 'star'),
  ] },
  { subject: 'Grounding', source: 'Grounding details and one-line diagram.', items: [
    n('GND-ROD', 'Ground rod', 'cross'), n('GND-BOND', 'Bonding connection', 'cross'), n('GB', 'Ground bar', 'square'), l('GND-C', 'Bare copper ground conductor', 'dotted'),
  ] },
  { subject: 'Site and underground', source: 'Site plan, one-line diagram and trench details.', items: [
    n('POLE', 'Site light pole with fixture and base', 'star'), n('BOL', 'Bollard light'), n('HH', 'Handhole or pull box', 'square'), n('PAD', 'Equipment pad', 'square'), l('TRENCH', 'Trench with underground conduit', 'dashed'), l('DB', 'Duct bank'),
  ] },
  { subject: 'Demolition', source: 'Demolition plans. Circuits are traced back and made safe.', items: [
    n('DEMO-L', 'Remove light fixture', 'cross'), n('DEMO-D', 'Remove device', 'cross'), n('DEMO-P', 'Remove panel or equipment', 'cross'),
  ] },
];

export const labelName = (i: LibItem) => `${i.code} - ${i.desc}`;

// ---------- assemblies ----------
export type PartType = 'material' | 'labor' | 'plant';
export interface Part {
  name: string; type: PartType; unit: string;
  /** Per one counted item, or per foot of a measured one. null: the source gives no number, the estimator has to type it. */
  per: number | null;
  /** Waste on material only, percent. */
  waste?: number;
  /** Round the total up to this step (stock lengths, whole pieces). */
  round?: number;
  basis: string;
}
export interface Assembly { id: string; name: string; kind: 'count' | 'linear'; match: RegExp; parts: Part[]; note?: string }

const V = 'Training video allowance';
const pc = { unit: 'EA', round: 1 } as const;
/** Metric source figures are converted at 1 m = 3.28 ft. */
export const ASSEMBLIES: Assembly[] = [
  { id: 'fixture', name: 'Light fixture', kind: 'count', match: /troffer|panel light|strip|pendant|wraparound|flat panel|\blight\b/i, parts: [
    { name: 'Junction box', type: 'material', per: 1, ...pc, basis: V }, { name: 'Flexible whip', type: 'material', per: 4.9, unit: 'LF', round: 1, basis: `${V}: 1.5 m` },
    { name: 'Circuit cable', type: 'material', per: 26.2, unit: 'LF', round: 1, basis: `${V}: 8 m` }, { name: 'Clips and connectors, set', type: 'material', per: 1, ...pc, basis: V },
    { name: 'Share of a breaker', type: 'material', per: 0.1, ...pc, basis: V }, { name: 'Electrician, install', type: 'labor', per: 0.5, unit: 'HR', basis: `${V}: 0.5 h` },
    { name: 'Electrician, test', type: 'labor', per: 0.15, unit: 'HR', basis: `${V}: 0.15 h` }, { name: 'Helper', type: 'labor', per: 0.25, unit: 'HR', basis: `${V}: 0.25 h` },
    { name: 'Scissor lift', type: 'plant', per: 0.4, unit: 'HR', basis: `${V}: 0.4 h` },
  ] },
  { id: 'downlight', name: 'Downlight', kind: 'count', match: /down ?light|can light/i, parts: [
    { name: 'Circuit cable', type: 'material', per: 19.7, unit: 'LF', round: 1, basis: `${V}: 6 m` }, { name: 'Electrician, install', type: 'labor', per: 0.35, unit: 'HR', basis: `${V}: 0.35 h` },
  ] },
  { id: 'highbay', name: 'High bay', kind: 'count', match: /high ?bay/i, note: 'Needs a rigger, boom lift and harness. The source gives no hours for them.', parts: [
    { name: 'Circuit cable', type: 'material', per: 49.2, unit: 'LF', round: 1, basis: `${V}: 15 m` }, { name: 'Electrician, install', type: 'labor', per: 1, unit: 'HR', basis: `${V}: 1 h` },
    { name: 'Rigger', type: 'labor', per: null, unit: 'HR', basis: 'No figure in the source' }, { name: 'Boom lift', type: 'plant', per: null, unit: 'HR', basis: 'No figure in the source' },
  ] },
  { id: 'receptacle', name: 'Receptacle', kind: 'count', match: /receptacle|outlet/i, note: 'The source separates rough-in, finish and test, but gives no hours.', parts: [
    { name: 'Device box', type: 'material', per: 1, ...pc, basis: V }, { name: 'Circuit cable', type: 'material', per: 39.4, unit: 'LF', round: 1, basis: `${V}: 12 m` },
    { name: 'Conduit for part of the run', type: 'material', per: 11.8, unit: 'LF', round: 10, basis: `${V}: 30% of 12 m, 10 ft lengths` }, { name: 'Clips and connectors, set', type: 'material', per: 1, ...pc, basis: V },
    { name: 'Share of a breaker', type: 'material', per: 0.15, ...pc, basis: V },
    { name: 'Electrician, rough-in', type: 'labor', per: null, unit: 'HR', basis: 'No figure in the source' }, { name: 'Electrician, finish', type: 'labor', per: null, unit: 'HR', basis: 'No figure in the source' },
    { name: 'Electrician, test', type: 'labor', per: null, unit: 'HR', basis: 'No figure in the source' },
  ] },
  { id: 'panel', name: 'Panelboard', kind: 'count', match: /^[\w-]+ - (panelboard|panel [\w-]+:)|distribution board/i, note: 'Take the breakers from the panel schedule and get a supplier quote for the board itself.', parts: [
    { name: 'Labels, glands and frame, set', type: 'material', per: 1, ...pc, basis: V }, { name: 'Electrician, install', type: 'labor', per: 4, unit: 'HR', basis: `${V}: 4 h` }, { name: 'Electrician, test', type: 'labor', per: 3, unit: 'HR', basis: `${V}: 3 h` },
  ] },
  { id: 'tray', name: 'Cable tray', kind: 'linear', match: /\btray\b/i, note: 'Add 10% to the tray itself and round up to its stock length.', parts: [
    { name: 'Coupler', type: 'material', per: 0.102, ...pc, basis: `${V}: 1 per 3 m` }, { name: 'Bracket', type: 'material', per: 0.152, waste: 5, ...pc, basis: `${V}: 1 per 2 m, 5% waste` },
    { name: 'Electrician and helper', type: 'labor', per: null, unit: 'HR', basis: 'No figure in the source' }, { name: 'Lift', type: 'plant', per: null, unit: 'HR', basis: 'No figure in the source' },
  ] },
  { id: 'trench', name: 'Trench and underground conduit', kind: 'linear', match: /trench|underground|duct ?bank/i, note: 'Check first who does the trenching.', parts: [
    { name: 'Warning tape', type: 'material', per: 1, unit: 'LF', round: 1, basis: `${V}: 1 to 1` }, { name: 'Sand bedding', type: 'material', per: 0.02, unit: 'CY', basis: `${V}: 0.05 m³ per m` },
    { name: 'Pull rope', type: 'material', per: 1, waste: 10, unit: 'LF', round: 1, basis: `${V}: plus 10%` }, { name: 'Lay conduit', type: 'labor', per: 0.046, unit: 'HR', basis: `${V}: 0.15 h per m` },
    { name: 'Trenching labor', type: 'labor', per: 0.091, unit: 'HR', basis: `${V}: 0.30 h per m` }, { name: 'Excavator and compactor', type: 'plant', per: null, unit: 'HR', basis: 'No figure in the source' },
  ] },
];

/** The assembly that fits a label, if any; the specific ones win over the general light fixture. */
export function assemblyFor(c: { name: string; kind: string }): Assembly | undefined {
  const panel = ASSEMBLIES.find((x) => x.id === 'panel')!;
  if (c.kind === 'count' && panel.match.test(c.name)) return panel;
  // Exit signs, removals, controls and parts of panels look like fixtures or panels by name but are not.
  if (/\bremove\b|\bdemo|exit sign|switch|sensor|photocell|track|connection|breaker|relay|contactor|annunciator|control panel|data|telecom|\bTV\b|camera|access point|surge|\bfan\b|\bpole\b|flagpole|cord reel|dryer|\brange\b|bollard/i.test(c.name)) return undefined;
  return [...ASSEMBLIES.slice(1), ASSEMBLIES[0]].find((a) => a.kind === c.kind && a.match.test(c.name));
}

/** Primary quantity x ratio x waste, rounded up to the stock step. The small term keeps 59 x 1.0 from rounding up to 60. */
export function partQty(primary: number, per: number, p: Pick<Part, 'waste' | 'round'>): number {
  const q = primary * per * (1 + (p.waste ?? 0) / 100);
  return p.round ? Math.ceil(q / p.round - 1e-9) * p.round : Math.round(q * 100) / 100;
}

// ---------- scope checklist ----------
export const SCOPE: { id: string; name: string; items: string; source: string }[] = [
  { id: 'design', name: 'Design and engineering', items: 'Shop drawings, calculations, permits, as-builts', source: 'Scope of work, spec Div 01 and 26' },
  { id: 'demo', name: 'Demolition', items: 'Fixtures and devices removed, made safe, stored, disposed; circuits traced back', source: 'Demolition plans' },
  { id: 'civil', name: 'Civil interface', items: 'Trench, duct bank, pads, pole bases, pits, backfill', source: 'Site plan, one-line' },
  { id: 'contain', name: 'Containment', items: 'Tray, conduit, surface raceway, floor boxes, sleeves, fire stopping', source: 'Power plans, details' },
  { id: 'service', name: 'Service and distribution', items: 'Switchgear, transformers, panels, breakers, disconnects, ATS, generator, UPS, SPD, metering', source: 'One-line, panel schedules' },
  { id: 'feeders', name: 'Feeders', items: 'Cable or conduit and wire, terminations at both ends', source: 'One-line, feeder schedule' },
  { id: 'branch', name: 'Branch circuits', items: 'Homeruns, circuit wiring, whips', source: 'Plans, notes (minimum sizes)' },
  { id: 'lighting', name: 'Lighting', items: 'Fixtures by type including emergency versions, poles, exit signs', source: 'Lighting plans, fixture schedule, life safety plan' },
  { id: 'controls', name: 'Lighting controls', items: 'Switches, dimmers, occupancy and daylight sensors, power packs, relay panels', source: 'Lighting plans, control schedule' },
  { id: 'devices', name: 'Devices', items: 'Receptacles by type, floor boxes, poke-throughs, equipment connections', source: 'Power plans, legend' },
  { id: 'mech', name: 'Mechanical connections', items: 'Disconnects, starters, VFD connections, control wiring', source: 'Equipment schedule, mechanical sheets' },
  { id: 'lv', name: 'Low voltage', items: 'Data outlets, cable, racks, AV, security, access control', source: 'Technology sheets' },
  { id: 'fa', name: 'Fire alarm', items: 'Detectors, pull stations, notification devices, modules, panel, programming', source: 'Fire alarm sheets' },
  { id: 'gnd', name: 'Grounding and lightning protection', items: 'Electrodes, bonding, bars, down conductors', source: 'Grounding details, one-line' },
  { id: 'test', name: 'Testing and commissioning', items: 'Megger, torque, functional and third-party tests, thermography', source: 'Spec' },
  { id: 'prelim', name: 'Preliminaries', items: 'Supervision, lifts, temporary power, freight, duration', source: 'Scope of work' },
  { id: 'q-gear', name: 'Who supplies the gear, generator, UPS and fixtures?', items: 'Contractor, or owner-furnished and contractor-installed', source: 'Scope of work' },
  { id: 'q-trench', name: 'Who does trenching, pads and cast-in conduit?', items: 'And where is the handover point', source: 'Scope of work, site plan' },
  { id: 'q-lv', name: 'Low voltage and fire alarm: how much is ours?', items: 'Full system, pathway only, or by others', source: 'Scope of work, spec' },
  { id: 'q-design', name: 'How much design is ours?', items: 'Factory tests, spares, storage, warranty start', source: 'Spec' },
  { id: 'q-mech', name: 'Who wires and controls mechanical equipment?', items: 'And who supplies the disconnects', source: 'Mechanical schedule notes' },
  { id: 'q-work', name: 'What are the working constraints?', items: 'Occupied building, nights, phasing, access equipment', source: 'Scope of work' },
];
export const ADVICE = [
  'Count each device on one plan only. The same device on an enlarged plan is not a second one.',
  'Look for quantities in words: "TYP OF 4", "each office", schedule remarks, spares and attic stock.',
  'Lengths drawn on the plan leave out the ends: add drops, rises and slack separately.',
  'Hours are raw hours at the work face. Apply a productivity factor once, in the estimate (about 1.3 on a large job).',
];
