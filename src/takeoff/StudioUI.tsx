/** Small shared pieces of the Studio workspace: popovers, type icons, swatches, toggles, the label style picker. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Condition, LineStyle, MarkerShape } from '../api';
import { markerPath } from './MarkerIcon';
import { FAMILIES, FAMILY_IDS, type FamilyId } from './studio';
import { Icon } from './icons';

// ---------- popover ----------
export interface PopAnchor { x: number; y: number; w: number; h: number }
export const anchorOf = (el: Element): PopAnchor => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };

/** A floating panel under (or above) its anchor; closes on Escape or a press outside it. */
export function Popover({ at, onClose, children, wide, side = 'below' }: { at: PopAnchor; onClose(): void; children: ReactNode; wide?: boolean; side?: 'below' | 'right' }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const w = el.offsetWidth; const h = el.offsetHeight; const W = window.innerWidth; const H = window.innerHeight;
    let left = side === 'right' ? at.x + at.w + 6 : at.x; let top = side === 'right' ? at.y : at.y + at.h + 6;
    if (left + w > W - 8) left = side === 'right' ? at.x - w - 6 : W - w - 8;
    if (top + h > H - 8) top = side === 'right' ? H - h - 8 : Math.max(8, at.y - h - 6);
    setPos({ left: Math.max(8, left), top: Math.max(8, top) });
  }, [at.x, at.y, at.w, at.h, side, children]);
  // onClose is usually a new inline function each render: keep it in a ref so the listeners are set up once.
  const close = useRef(onClose); close.current = onClose;
  const anchor = useRef(at); anchor.current = at;
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current || ref.current.contains(e.target as Node)) return;
      // A press on the button that opened it closes it (and must not reopen it on the click that follows).
      const a = anchor.current;
      if (e.clientX >= a.x && e.clientX <= a.x + a.w && e.clientY >= a.y && e.clientY <= a.y + a.h) {
        const eat = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', eat, true), 400);
      }
      close.current();
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } };
    const t = setTimeout(() => window.addEventListener('pointerdown', down, true), 0);
    window.addEventListener('keydown', key, true);
    return () => { clearTimeout(t); window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); };
  }, []);
  return (
    <div ref={ref} className={`st-pop${wide ? ' wide' : ''}`} style={pos ?? { left: -9999, top: -9999 }} onPointerDown={(e) => e.stopPropagation()}>
      {children}
    </div>
  );
}

export function MenuItem({ icon, children, onClick, k, danger, on, disabled, check }: {
  icon?: Parameters<typeof Icon>[0]['name']; children: ReactNode; onClick(): void; k?: string; danger?: boolean; on?: boolean; disabled?: boolean; check?: boolean;
}) {
  return (
    <button className={`st-mi${danger ? ' danger' : ''}${on ? ' on' : ''}`} onClick={onClick} disabled={disabled}>
      {check !== undefined ? <span className="st-chk">{check && <Icon name="check" size={14} />}</span> : icon ? <Icon name={icon} size={15} /> : null}
      <span>{children}</span>
      {k && <span className="st-k">{k}</span>}
    </button>
  );
}

// ---------- type icons and swatches (shape tells the type, colour tells the label) ----------
function markerAt(shape: MarkerShape, x: number, y: number, r: number, color: string) {
  return <path d={markerPath(shape, x, y, r)} fill={color} />;
}
export function KindIcon({ c, color, size = 20 }: { c: Pick<Condition, 'kind' | 'marker' | 'line_style'>; color: string; size?: number }) {
  const dash = c.line_style === 'dashed' ? '3.2 2.6' : c.line_style === 'dotted' ? '0.1 3' : undefined;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden>
      {c.kind === 'linear' && (
        <>
          <path d="M3.5 15.5 8.5 8.5l3.5 3.5 4.5-7" fill="none" stroke={color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />
          <circle cx="3.5" cy="15.5" r="1.7" fill="#fff" stroke={color} strokeWidth={1.4} />
          <circle cx="16.5" cy="5" r="1.7" fill="#fff" stroke={color} strokeWidth={1.4} />
        </>
      )}
      {c.kind === 'area' && <path d="M3.5 6.5 10 3l6.5 3.5-1.5 10.5h-10z" fill={color} fillOpacity={0.3} stroke={color} strokeWidth={1.7} strokeLinejoin="round" strokeDasharray={dash} />}
      {c.kind === 'count' && (
        <>
          {markerAt(c.marker, 6, 7, 2.7, color)}{markerAt(c.marker, 14, 7, 2.7, color)}{markerAt(c.marker, 10, 14.5, 2.7, color)}
        </>
      )}
    </svg>
  );
}
export function Swatch({ kind, color, deduct, marker = 'circle' }: { kind: Condition['kind'] | 'space' | 'dot'; color: string; deduct?: boolean; marker?: MarkerShape }) {
  return (
    <svg className="st-swk" viewBox="0 0 16 12" aria-hidden>
      {kind === 'linear' && <path d="M1.5 9.5 6 4l3.5 3.5 5-5" fill="none" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={deduct ? '3 2.6' : undefined} />}
      {kind === 'area' && (
        <>
          <rect x="1.5" y="1.5" width="13" height="9" rx="1.5" fill={deduct ? 'none' : color} fillOpacity={0.32} stroke={color} strokeWidth={1.6} />
          {deduct && <path d="M4.5 10.5 10.5 1.5M9 10.5l5-7.5" stroke={color} strokeWidth={1.3} />}
        </>
      )}
      {kind === 'space' && <rect x="1.5" y="1.5" width="13" height="9" rx="1" fill={color} fillOpacity={0.1} stroke={color} strokeWidth={1.6} strokeDasharray="3 2" />}
      {kind === 'dot' && <circle cx="8" cy="6" r="4.5" fill={color} />}
      {kind === 'count' && (
        <>
          {markerAt(marker, 8, 6, 4.3, color)}
          {deduct && <path d="M5.6 6h4.8" stroke="#fff" strokeWidth={1.6} />}
        </>
      )}
    </svg>
  );
}

export function Toggle({ on, onChange, title }: { on: boolean; onChange(v: boolean): void; title?: string }) {
  return <button type="button" className={`st-tog${on ? ' on' : ''}`} role="switch" aria-checked={on} title={title} onClick={() => onChange(!on)} />;
}

export function Seg<T extends string | number>({ value, options, onChange }: { value: T; options: { id: T; name: ReactNode; title?: string }[]; onChange(v: T): void }) {
  return (
    <span className="st-seg">
      {options.map((o) => <button key={String(o.id)} type="button" className={o.id === value ? 'on' : ''} title={o.title} onClick={() => onChange(o.id)}>{o.name}</button>)}
    </span>
  );
}

// ---------- label style picker ----------
export interface LabelStyle { color?: string; line_width?: number; line_style?: LineStyle; fill_opacity?: number; marker?: MarkerShape; marker_size?: number; locked?: number }

/** Calls fn once the input has been still for a moment (sliders and the colour well fire on every move). */
/** Changes made in quick succession are merged, and anything still pending is saved when the picker closes. */
function useLater<A extends object>(fn: (a: A) => void, ms = 350) {
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<A | null>(null);
  const f = useRef(fn); f.current = fn;
  const flush = () => { if (t.current) clearTimeout(t.current); t.current = null; const a = pending.current; pending.current = null; if (a) f.current(a); };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (a: A) => { pending.current = { ...(pending.current ?? {}), ...a } as A; if (t.current) clearTimeout(t.current); t.current = setTimeout(flush, ms); };
}
const SHAPES: MarkerShape[] = ['circle', 'square', 'triangle', 'diamond', 'cross', 'star'];

/** Colour ramps by family plus line, fill and marker settings for one or more labels. */
export function StylePicker({ labels, colorOf, onApply, onFamily, family, note }: {
  labels: Condition[]; colorOf(c: Condition): string; onApply(s: LabelStyle): void;
  /** Shown under the title, e.g. when the sheet is drawn with a display scheme instead of the saved colours. */
  note?: string;
  /** When the picker is opened for a whole subject: pick the family and recolour its labels with it. */
  onFamily?(f: FamilyId): void; family?: FamilyId;
}) {
  const later = useLater<LabelStyle>(onApply);
  const first = labels[0];
  if (!first) return null;
  const same = <K extends keyof Condition>(k: K) => labels.every((c) => c[k] === first[k]);
  const cur = colorOf(first).toLowerCase();
  const kinds = new Set(labels.map((c) => c.kind));
  return (
    <>
      <div className="st-ph2">{onFamily ? 'Subject family' : 'Colour'}{labels.length > 1 && <span style={{ textTransform: 'none', letterSpacing: 0 }}>· {labels.length} labels</span>}</div>
      {FAMILY_IDS.map((f) => (
        <div key={f} className="st-ramp">
          <span className="st-rn">{FAMILIES[f].name}</span>
          {onFamily && (
            <button title={`Use the ${FAMILIES[f].name} family for this subject`} className={family === f ? 'on' : ''}
              style={{ background: `linear-gradient(90deg, ${FAMILIES[f].colors.slice(0, 4).join(',')})`, width: 34 }} onClick={() => onFamily(f)} />
          )}
          {FAMILIES[f].colors.map((c) => (
            <button key={c} title={c} style={{ background: c }} className={!onFamily && labels.length === 1 && cur === c ? 'on' : ''} onClick={() => onApply({ color: c })} />
          ))}
        </div>
      ))}
      {note && <div className="st-hint2" style={{ margin: '2px 10px 6px' }}>{note}</div>}
      <div className="st-prow"><span>Custom</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(cur) ? cur : '#0f766e'} onChange={(e) => later({ color: e.target.value })} /></div>
      <div className="st-hr" />
      {(kinds.has('linear') || kinds.has('area')) && (
        <>
          <div className="st-prow"><span>Line weight</span>
            <input type="range" min={1} max={10} step={0.5} defaultValue={first.line_width || 3} onChange={(e) => later({ line_width: Number(e.target.value) })} />
            <span className="num">{same('line_width') ? first.line_width || 3 : '–'}</span>
          </div>
          <div className="st-prow"><span>Line</span>
            <Seg<LineStyle> value={same('line_style') ? first.line_style || 'solid' : ('' as LineStyle)} onChange={(v) => onApply({ line_style: v })}
              options={[{ id: 'solid', name: 'Solid' }, { id: 'dashed', name: 'Dashed' }, { id: 'dotted', name: 'Dotted' }]} />
          </div>
        </>
      )}
      {kinds.has('area') && (
        <div className="st-prow"><span>Fill</span>
          <input type="range" min={0} max={0.8} step={0.05} defaultValue={first.fill_opacity ?? 0.3} onChange={(e) => later({ fill_opacity: Number(e.target.value) })} />
          <span className="num">{same('fill_opacity') ? `${Math.round((first.fill_opacity ?? 0.3) * 100)}%` : '–'}</span>
        </div>
      )}
      {kinds.has('count') && (
        <>
          <div className="st-prow"><span>Marker</span>
            <span className="st-chiprow">
              {SHAPES.map((s) => (
                <button key={s} className={`st-fopt${same('marker') && first.marker === s ? ' on' : ''}`} style={{ padding: '0 6px' }} title={s} onClick={() => onApply({ marker: s })}>
                  <svg width="14" height="14" viewBox="0 0 14 14"><path d={markerPath(s, 7, 7, 5.5)} fill={colorOf(first)} /></svg>
                </button>
              ))}
            </span>
          </div>
          <div className="st-prow"><span>Size</span>
            <input type="range" min={0.5} max={3} step={0.25} defaultValue={first.marker_size || 1} onChange={(e) => later({ marker_size: Number(e.target.value) })} />
            <span className="num">{same('marker_size') ? `×${first.marker_size || 1}` : '–'}</span>
          </div>
        </>
      )}
    </>
  );
}

/** Number box with − / + buttons (repeat counts, waste %). */
/** Number box with − / + buttons (repeat counts, waste %). `value` NaN means "mixed" (several marks with different values). */
export function Stepper({ value, onChange, min = 0, step = 1, width, integer }: { value: number; onChange(v: number): void; min?: number; step?: number; width?: number; integer?: boolean }) {
  const mixed = !Number.isFinite(value);
  const show = mixed ? '' : String(value);
  const [txt, setTxt] = useState(show);
  useEffect(() => setTxt(show), [show]);
  const parse = (t: string) => (/^\s*-?\d+(\.\d+)?\s*$/.test(t) ? Number(t) : NaN);
  const commit = (raw: number) => {
    const v = integer ? Math.round(raw) : raw;
    if (Number.isFinite(v) && v >= min && (mixed || v !== value)) onChange(v); else setTxt(show);
  };
  const base = mixed ? min : value;
  return (
    <span className="st-stepper">
      <button type="button" onClick={() => commit(Math.max(min, mixed ? min : base - step))} aria-label="Less"><Icon name="minus" size={13} /></button>
      <input value={txt} placeholder={mixed ? '–' : undefined} inputMode={integer ? 'numeric' : 'decimal'} style={width ? { width } : undefined} onChange={(e) => setTxt(e.target.value)} onBlur={() => commit(parse(txt))}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setTxt(show); }} />
      <button type="button" onClick={() => commit(base + step)} aria-label="More"><Icon name="plus" size={13} /></button>
    </span>
  );
}
