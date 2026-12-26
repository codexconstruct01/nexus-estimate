/**
 * Nexus line icons for the takeoff workspace: drawn on a 20 × 20 grid, 1.6 stroke, round caps, currentColor.
 * Each entry is the inner SVG markup of one icon (static strings, never user data).
 */
const P = {
  pages: '<rect x="4" y="2.5" width="10" height="13" rx="1.5"/><path d="M7 17.5h8.5a1.5 1.5 0 0 0 1.5-1.5V6"/>',
  labels: '<path d="M3 6.5 10 3l7 3.5-7 3.5z"/><path d="m3 10 7 3.5 7-3.5"/><path d="m3 13.5 7 3.5 7-3.5"/>',
  spaces: '<rect x="3" y="3.5" width="14" height="13" rx="1"/><path d="M3 10h5.5v6.5M12 3.5V8h5"/>',
  tags: '<path d="M3 3.5h6.5l7.5 7.5-6 6-7.5-7.5z"/><circle cx="7" cy="7.5" r="1.3"/>',
  views: '<path d="M5.5 3h9a1 1 0 0 1 1 1v13l-5.5-3.5L4.5 17V4a1 1 0 0 1 1-1z"/>',
  eye: '<path d="M2.5 10s2.8-5.5 7.5-5.5 7.5 5.5 7.5 5.5-2.8 5.5-7.5 5.5S2.5 10 2.5 10z"/><circle cx="10" cy="10" r="2.3"/>',
  eyeOff: '<path d="M2.5 10s2.8-5.5 7.5-5.5c1.4 0 2.7.5 3.8 1.2M17.5 10s-2.8 5.5-7.5 5.5c-1.4 0-2.7-.5-3.8-1.2"/><path d="M3.5 16.5 16.5 3.5"/>',
  lock: '<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>',
  unlock: '<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 0 1 5.8-1.1"/>',
  more: '<circle cx="5" cy="10" r="1.1" fill="currentColor"/><circle cx="10" cy="10" r="1.1" fill="currentColor"/><circle cx="15" cy="10" r="1.1" fill="currentColor"/>',
  plus: '<path d="M10 4.5v11M4.5 10h11"/>',
  minus: '<path d="M4.5 10h11"/>',
  x: '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>',
  chevD: '<path d="m6 8 4 4 4-4"/>',
  chevR: '<path d="m8 6 4 4-4 4"/>',
  chevL: '<path d="m12 6-4 4 4 4"/>',
  chevU: '<path d="m6 12 4-4 4 4"/>',
  back: '<path d="M16 10H4.5M9 5.5 4.5 10 9 14.5"/>',
  undo: '<path d="M7.5 5 4 8.5 7.5 12"/><path d="M4 8.5h8a4 4 0 0 1 0 8H9"/>',
  redo: '<path d="M12.5 5 16 8.5 12.5 12"/><path d="M16 8.5H8a4 4 0 0 0 0 8h3"/>',
  search: '<circle cx="8.5" cy="8.5" r="5"/><path d="m12.2 12.2 4.3 4.3"/>',
  sigma: '<path d="M15 4.5H5.5L10.5 10l-5 5.5H15"/>',
  compare: '<rect x="2.5" y="4" width="9" height="11" rx="1"/><rect x="8.5" y="6" width="9" height="11" rx="1" stroke-dasharray="2.2 1.8"/>',
  split: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M10 3.5v13"/>',
  layout: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M7 3.5v13M13 3.5v13"/>',
  sliders: '<path d="M3.5 5.5h7M14.5 5.5h2M3.5 10h2M9.5 10h7M3.5 14.5h9"/><circle cx="12.5" cy="5.5" r="1.8"/><circle cx="7.5" cy="10" r="1.8"/><circle cx="14.5" cy="14.5" r="1.8"/>',
  moon: '<path d="M15.5 12.5A6.5 6.5 0 0 1 7.5 4.5a6.5 6.5 0 1 0 8 8z"/>',
  sun: '<circle cx="10" cy="10" r="3.2"/><path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M4.7 15.3 6 14M14 6l1.3-1.3"/>',
  keyboard: '<rect x="2" y="5" width="16" height="10" rx="1.5"/><path d="M5 8h1M8 8h1M11 8h1M14 8h1M6 12h8"/>',
  download: '<path d="M10 3v9.5M6 8.5l4 4 4-4M4 16.5h12"/>',
  push: '<path d="M3 10h10.5M10 6l4 4-4 4"/><path d="M17 4v12"/>',
  select: '<path d="M5 3.2 15 9.6l-4.6 1.1-2.2 4.4z"/>',
  pan: '<path d="M10 2.5v15M2.5 10h15"/><path d="M8 4.5 10 2.5l2 2M8 15.5l2 2 2-2M4.5 8 2.5 10l2 2M15.5 8l2 2-2 2"/>',
  zoomArea: '<circle cx="8.5" cy="8.5" r="5"/><path d="m12.2 12.2 4.3 4.3M8.5 6.5v4M6.5 8.5h4"/>',
  linear: '<path d="M3.5 15.5 8.5 8l3.5 3.5 4.5-7"/><circle cx="3.5" cy="15.5" r="1.4" fill="currentColor"/><circle cx="16.5" cy="4.5" r="1.4" fill="currentColor"/>',
  area: '<path d="M4 6.5 10 3l6.5 4-1.5 9.5H5.5z" fill="currentColor" fill-opacity=".16"/>',
  rect: '<rect x="3.5" y="5" width="13" height="10" rx=".5" fill="currentColor" fill-opacity=".16"/>',
  count: '<circle cx="6" cy="6.5" r="2.1" fill="currentColor"/><circle cx="14" cy="6.5" r="2.1" fill="currentColor"/><circle cx="10" cy="14" r="2.1" fill="currentColor"/>',
  dimension: '<path d="M3 6v8M17 6v8M3 10h14M5.5 7.5 3 10l2.5 2.5M14.5 7.5 17 10l-2.5 2.5"/>',
  cutout: '<rect x="3" y="3" width="14" height="14" rx="1" fill="currentColor" fill-opacity=".16"/><rect x="7" y="7" width="6" height="6" stroke-dasharray="1.8 1.5"/>',
  scissors: '<circle cx="5.5" cy="14.5" r="2.2"/><circle cx="14.5" cy="14.5" r="2.2"/><path d="M7 12.8 14 3M13 12.8 6 3"/>',
  text: '<path d="M4.5 5.5V3.5h11v2M10 3.5v13M7.5 16.5h5"/>',
  callout: '<rect x="8" y="3" width="9.5" height="6.5" rx="1"/><path d="M8.5 9.5 3 16.5M3 16.5l.4-2.8M3 16.5l2.7-.9"/>',
  note: '<path d="M4 3.5h12v9l-4 4H4z"/><path d="M12 16.5v-4h4"/>',
  highlight: '<path d="M11.5 3.5 16.5 8.5 9 16H4v-5z"/><path d="M3 18.2h14" stroke-width="2.4" stroke-opacity=".35"/>',
  cloud: '<path d="M6 15.5a3 3 0 0 1-.6-5.9 4 4 0 0 1 7.7-1.6A3.2 3.2 0 0 1 15 15.5z"/>',
  arrow: '<path d="M4 16 16 4M9 4h7v7"/>',
  box: '<rect x="3.5" y="4.5" width="13" height="11" rx="1"/>',
  ellipse: '<ellipse cx="10" cy="10" rx="7" ry="5.2"/>',
  snap: '<circle cx="10" cy="10" r="5.5"/><circle cx="10" cy="10" r="1.5" fill="currentColor"/><path d="M10 1.8v3M10 15.2v3M1.8 10h3M15.2 10h3"/>',
  ortho: '<path d="M4 3.5v12.5h12.5"/><path d="M4 12h4v4"/>',
  arc: '<path d="M3.5 16A12.5 12.5 0 0 1 16 3.5"/><circle cx="3.5" cy="16" r="1.4" fill="currentColor"/><circle cx="16" cy="3.5" r="1.4" fill="currentColor"/>',
  legend: '<rect x="3" y="3.5" width="14" height="13" rx="1.5"/><path d="M6 7.5h2M10.5 7.5H14M6 10h2M10.5 10H14M6 12.5h2M10.5 12.5H14"/>',
  qty: '<path d="M3 13.5h3.4M4.7 6.5v7l-1.5-1"/><path d="M8.6 8a1.8 1.8 0 1 1 3.2 1.1l-3.3 4.4h3.7"/><path d="M14 6.5h3.2l-1.7 2.4a2 2 0 1 1-1.6 3.4"/>',
  check: '<path d="m4.5 10.5 3.5 3.5 7.5-8"/>',
  question: '<path d="M7.5 7.5a2.6 2.6 0 1 1 3.7 2.4c-.8.4-1.2 1-1.2 1.8v.6"/><circle cx="10" cy="15.2" r=".9" fill="currentColor"/>',
  alert: '<path d="M10 3.2 17.8 16.5H2.2z"/><path d="M10 8.2v3.8"/><circle cx="10" cy="14.2" r=".8" fill="currentColor"/>',
  repeat: '<path d="M4 8.5V7a2 2 0 0 1 2-2h9.5M13 2.5 15.5 5 13 7.5M16 11.5V13a2 2 0 0 1-2 2H4.5M7 17.5 4.5 15 7 12.5"/>',
  deduct: '<circle cx="10" cy="10" r="7"/><path d="M6.5 10h7"/>',
  copy: '<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/>',
  paste: '<rect x="4.5" y="4" width="11" height="13.5" rx="1.5"/><path d="M7.5 4V2.8h5V4M7.5 9h5M7.5 12h5"/>',
  trash: '<path d="M3.5 5.5h13M8 5.5v-2h4v2M5 5.5l.8 11h8.4l.8-11M8.5 8.5v5M11.5 8.5v5"/>',
  gear: '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6"/>',
  filter: '<path d="M3 4h14l-5.5 6.5V16l-3 1.5v-7z"/>',
  columns: '<rect x="3" y="3.5" width="14" height="13" rx="1.5"/><path d="M7.7 3.5v13M12.3 3.5v13"/>',
  group: '<path d="M3.5 4.5h13M7 9.5h9.5M7 14.5h9.5M3.5 4.5v10h3.5M3.5 9.5H7"/>',
  ruler: '<path d="M2.5 13.5 13.5 2.5l4 4-11 11z"/><path d="M6 10l1.5 1.5M8.5 7.5 10 9M11 5l1.5 1.5"/>',
  viewport: '<path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4"/><rect x="7" y="7" width="6" height="6"/>',
  first: '<path d="M5.5 4.5v11M14.5 4.5 9 10l5.5 5.5"/>',
  last: '<path d="M14.5 4.5v11M5.5 4.5 11 10l-5.5 5.5"/>',
  fit: '<path d="M3 7.5V3h4.5M12.5 3H17v4.5M17 12.5V17h-4.5M7.5 17H3v-4.5"/>',
  star: '<path d="m10 2.8 2.2 4.6 5 .6-3.7 3.4 1 5-4.5-2.5-4.5 2.5 1-5L2.8 8l5-.6z"/>',
  flag: '<path d="M4.5 17.5V3M4.5 3.5h10l-2 3.5 2 3.5h-10"/>',
  pencil: '<path d="M13.5 3.5l3 3L7 16H4v-3z"/><path d="M11.5 5.5l3 3"/>',
  palette: '<path d="M10 2.5a7.5 7.5 0 1 0 0 15c1.2 0 1.6-.9 1.2-1.8-.5-1 .1-2.2 1.3-2.2H15a2.5 2.5 0 0 0 2.5-2.5c0-4.6-3.4-8.5-7.5-8.5z"/><circle cx="6.5" cy="9.5" r="1" fill="currentColor"/><circle cx="9" cy="6.2" r="1" fill="currentColor"/><circle cx="13" cy="6.8" r="1" fill="currentColor"/>',
  solo: '<circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="2.8" fill="currentColor"/>',
  list: '<path d="M7.5 5h9.5M7.5 10h9.5M7.5 15h9.5"/><circle cx="4" cy="5" r=".9" fill="currentColor"/><circle cx="4" cy="10" r=".9" fill="currentColor"/><circle cx="4" cy="15" r=".9" fill="currentColor"/>',
  grid: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="11" y="3" width="6" height="6" rx="1"/><rect x="3" y="11" width="6" height="6" rx="1"/><rect x="11" y="11" width="6" height="6" rx="1"/>',
  sort: '<path d="M6 4v12M3.5 13.5 6 16l2.5-2.5M14 16V4M11.5 6.5 14 4l2.5 2.5"/>',
  file: '<path d="M5 2.5h6.5l4 4v11H5z"/><path d="M11.5 2.5v4h4"/>',
  collapse: '<path d="M6 8.5 10 5l4 3.5M6 15l4-3.5 4 3.5"/>',
  expand: '<path d="M6 5l4 3.5L14 5M6 11.5l4 3.5 4-3.5"/>',
  panel: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M7.5 3.5v13"/>',
  activity: '<path d="M2.5 10h3.5l2-5 4 10 2-5h3.5"/>',
  sheet: '<rect x="2.5" y="4" width="15" height="12" rx="1"/><path d="M12.5 16v-3.5h5"/>',
  restore: '<path d="M4 10a6 6 0 1 0 1.8-4.3M4 3.5v3.5h3.5"/>',
  save: '<path d="M4 3.5h9.5l2.5 2.5v10.5H4z"/><path d="M7 3.5v4h6v-4M7 16.5v-5h6v5"/>',
  hash: '<path d="M8 3 6.5 17M13.5 3 12 17M3.5 7.5h13M3 12.5h13"/>',
  calc: '<rect x="4" y="2.5" width="12" height="15" rx="1.5"/><path d="M7 6h6M7 10h.5M10 10h.5M13 10h.5M7 13.5h.5M10 13.5h.5M13 13.5h.5"/>',
  dots6: '<circle cx="7.5" cy="5" r="1.1" fill="currentColor"/><circle cx="12.5" cy="5" r="1.1" fill="currentColor"/><circle cx="7.5" cy="10" r="1.1" fill="currentColor"/><circle cx="12.5" cy="10" r="1.1" fill="currentColor"/><circle cx="7.5" cy="15" r="1.1" fill="currentColor"/><circle cx="12.5" cy="15" r="1.1" fill="currentColor"/>',
  help: '<circle cx="10" cy="10" r="7.5"/><path d="M7.8 8a2.3 2.3 0 1 1 3.2 2.1c-.6.3-1 .8-1 1.5v.4"/><circle cx="10" cy="14.4" r=".8" fill="currentColor"/>',
  user: '<circle cx="10" cy="7" r="3.2"/><path d="M3.8 17a6.2 6.2 0 0 1 12.4 0"/>',
  upload: '<path d="M10 13V3.5M6 7.5l4-4 4 4M4 16.5h12"/>',
  info: '<circle cx="10" cy="10" r="7.5"/><path d="M10 9v5"/><circle cx="10" cy="6.4" r=".8" fill="currentColor"/>',
  layers: '<path d="M10 3 17 7l-7 4-7-4z"/><path d="m3 13 7 4 7-4"/>',
  dash: '<rect x="3" y="3" width="6" height="7" rx="1"/><rect x="11" y="3" width="6" height="4" rx="1"/><rect x="11" y="9" width="6" height="8" rx="1"/><rect x="3" y="12" width="6" height="5" rx="1"/>',
  price: '<path d="M4 4.5h12M4 10h12M4 15.5h7"/><path d="M15 13.2v4.6M16.4 14.2c-.3-.5-.8-.7-1.4-.7-.8 0-1.3.4-1.3 1s.6.8 1.3 1 1.4.4 1.4 1.1-.6 1-1.4 1c-.6 0-1.2-.3-1.5-.8"/>',
  people: '<circle cx="7.5" cy="7" r="2.8"/><path d="M2.5 16.5a5 5 0 0 1 10 0"/><path d="M13 4.6a2.6 2.6 0 0 1 0 5M14.5 12a4.6 4.6 0 0 1 3 4.5"/>',
  tracer: '<path d="M2.5 16 8 10.5l3.5 3L17.5 6"/><circle cx="17.5" cy="6" r="1.6" fill="currentColor"/><circle cx="2.5" cy="16" r="1.1" fill="currentColor"/>',
  plug: '<path d="M7 2.5v4M13 2.5v4M5 6.5h10v3a5 5 0 0 1-10 0z"/><path d="M10 14.5v3"/>',
  cart: '<path d="M2.5 3.5h2.2l2 9.2a1.4 1.4 0 0 0 1.4 1.1h6.3a1.4 1.4 0 0 0 1.4-1.1L17 6.5H5.4"/><circle cx="8.3" cy="16.8" r="1"/><circle cx="14.2" cy="16.8" r="1"/>',
  send: '<path d="M17.5 2.5 9 11M17.5 2.5 12 17.5l-3-6.5-6.5-3z"/>',
  pin: '<path d="M10 17.5s-5.5-5-5.5-9.5a5.5 5.5 0 0 1 11 0c0 4.500-5.500 9.500-5.500 9.500z"/><circle cx="10" cy="8" r="2"/>',
  clip: '<rect x="4" y="3.500" width="12" height="14" rx="1.500"/><path d="M7.500 2.500h5v3h-5zM7 10h6M7 13.500h4"/>',
  bell: '<path d="M5 8a5 5 0 0 1 10 0c0 5 2 6.500 2 6.500H3S5 13 5 8"/><path d="M8.500 17a1.700 1.700 0 0 0 3 0"/>',
} as const;

export type IconName = keyof typeof P;
/** Older names used around the app, mapped onto the set above. */
const ALIAS: Record<string, IconName> = { chevron: 'chevD', space: 'spaces', tag: 'tags', deduct: 'deduct' };

export function Icon({ name, size = 18, strokeWidth = 1.6, className }: { name: IconName | 'chevron' | 'space' | 'tag'; size?: number; strokeWidth?: number; className?: string }) {
  const n = (ALIAS[name] ?? name) as IconName;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden className={`ws-svg${className ? ` ${className}` : ''}`} dangerouslySetInnerHTML={{ __html: P[n] ?? '' }} />
  );
}

/** The Nexus mark used in the top bar. */
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden>
      <path d="M5 15.5v-11l10 11v-11" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
