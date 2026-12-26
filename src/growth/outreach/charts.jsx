import React, { useMemo, useRef, useState } from 'react';

/** Fills missing days so a sparse daily series draws an honest x-axis. */
export function fillDays(rows, days, keys) {
  const byDay = Object.fromEntries((rows || []).map(r => [r.day, r]));
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ day: d, ...Object.fromEntries(keys.map(k => [k, Number(byDay[d]?.[k] || 0)])) });
  }
  return out;
}

const niceMax = v => {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / p / (v / p > 5 ? 2 : 1)) * p * (v / p > 5 ? 2 : 1);
};
const shortDay = d => new Date(d + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });

function Legend({ series }) {
  if (series.length < 2) return null;
  return <div className="legend">{series.map(s => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}</div>;
}

function useHover() {
  const [hover, setHover] = useState(null);
  return [hover, setHover];
}

/** Multi-series line chart with a crosshair tooltip. */
export function LineChart({ data, series, height = 220 }) {
  const ref = useRef(null);
  const [hover, setHover] = useHover();
  const W = 720, H = height, P = { l: 36, r: 70, t: 12, b: 26 };
  const max = niceMax(Math.max(1, ...data.flatMap(d => series.map(s => d[s.key]))));
  const x = i => P.l + (data.length < 2 ? 0 : (i / (data.length - 1)) * (W - P.l - P.r));
  const y = v => P.t + (1 - v / max) * (H - P.t - P.b);
  const ticks = [0, max / 4, max / 2, (3 * max) / 4, max];
  const every = Math.ceil(data.length / 6);

  const onMove = e => {
    const r = ref.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round(((px - P.l) / (W - P.l - P.r)) * (data.length - 1));
    setHover(i >= 0 && i < data.length ? { i, left: (x(i) / W) * r.width } : null);
  };

  // End labels sit at the last point; nudge apart when values collide.
  const ends = useMemo(() => {
    const last = data[data.length - 1] || {};
    const items = series.map(s => ({ ...s, yy: y(last[s.key] || 0), v: last[s.key] || 0 })).sort((a, b) => a.yy - b.yy);
    for (let k = 1; k < items.length; k++) if (items[k].yy - items[k - 1].yy < 13) items[k].yy = items[k - 1].yy + 13;
    return items;
  }, [data, series, max]);

  return (
    <div className="col" style={{ gap: 10 }}>
      <Legend series={series} />
      <div style={{ position: 'relative' }}>
        <svg ref={ref} className="chart" viewBox={`0 0 ${W} ${H}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img"
          aria-label={`Line chart of ${series.map(s => s.label).join(', ')} per day`}>
          <g className="grid">{ticks.map(t => <line key={t} x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} />)}</g>
          {ticks.map(t => <text key={t} x={P.l - 8} y={y(t) + 4} textAnchor="end" className="num">{Math.round(t)}</text>)}
          {data.map((d, i) => i % every === 0 && <text key={d.day} x={x(i)} y={H - 6} textAnchor="middle">{shortDay(d.day)}</text>)}
          <line className="baseline" x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} />
          {series.map(s => (
            <path key={s.key} d={data.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(d[s.key])}`).join('')} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {ends.map(s => <text key={s.key} x={W - P.r + 8} y={s.yy + 4} style={{ fill: 'var(--text-2)' }}>{s.label} {s.v}</text>)}
          {hover && (
            <g>
              <line x1={x(hover.i)} x2={x(hover.i)} y1={P.t} y2={H - P.b} stroke="var(--axis)" strokeWidth="1" />
              {series.map(s => <circle key={s.key} cx={x(hover.i)} cy={y(data[hover.i][s.key])} r="4.5" fill={s.color} stroke="var(--surface)" strokeWidth="2" />)}
            </g>
          )}
        </svg>
        {hover && (
          <div className="tooltip" style={{ left: Math.min(hover.left + 12, (ref.current?.getBoundingClientRect().width || 600) - 160), top: 8 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{shortDay(data[hover.i].day)}</div>
            {series.map(s => <div key={s.key} className="t-row"><span className="row" style={{ gap: 6 }}><i className="dot" style={{ background: s.color }} />{s.label}</span><b className="num">{data[hover.i][s.key]}</b></div>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Stacked daily bars (e.g. warm-up inbox vs spam). */
export function StackedBars({ data, series, height = 180 }) {
  const ref = useRef(null);
  const [hover, setHover] = useHover();
  const W = 720, H = height, P = { l: 32, r: 8, t: 10, b: 26 };
  const totals = data.map(d => series.reduce((s, k) => s + d[k.key], 0));
  const max = niceMax(Math.max(1, ...totals));
  const bw = (W - P.l - P.r) / data.length;
  const y = v => P.t + (1 - v / max) * (H - P.t - P.b);
  const every = Math.ceil(data.length / 7);
  return (
    <div className="col" style={{ gap: 10 }}>
      <Legend series={series} />
      <div style={{ position: 'relative' }}>
        <svg ref={ref} className="chart" viewBox={`0 0 ${W} ${H}`} onMouseLeave={() => setHover(null)} role="img" aria-label="Stacked bar chart per day">
          <g className="grid">{[0, max / 2, max].map(t => <line key={t} x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} />)}</g>
          {[0, max / 2, max].map(t => <text key={t} x={P.l - 6} y={y(t) + 4} textAnchor="end" className="num">{Math.round(t)}</text>)}
          {data.map((d, i) => {
            let acc = 0;
            const x0 = P.l + i * bw + bw * 0.18, w = bw * 0.64;
            return (
              <g key={d.day} onMouseEnter={e => setHover({ i, left: ((x0 + w / 2) / W) * ref.current.getBoundingClientRect().width })}>
                <rect x={P.l + i * bw} y={P.t} width={bw} height={H - P.t - P.b} fill="transparent" />
                {series.map((s, k) => {
                  const v = d[s.key]; if (!v) return null;
                  const top = y(acc + v), bottom = y(acc); acc += v;
                  const isTop = series.slice(k + 1).every(n => !d[n.key]);
                  // 2px surface gap between stacked segments; rounded data-end only on the top segment.
                  const h = Math.max(0, bottom - top - (k > 0 ? 2 : 0));
                  return isTop
                    ? <path key={s.key} d={`M${x0},${top + h}V${top + 4}Q${x0},${top} ${x0 + 4},${top}H${x0 + w - 4}Q${x0 + w},${top} ${x0 + w},${top + 4}V${top + h}Z`} fill={s.color} />
                    : <rect key={s.key} x={x0} y={top} width={w} height={h} fill={s.color} />;
                })}
                {i % every === 0 && <text x={x0 + w / 2} y={H - 6} textAnchor="middle">{shortDay(d.day)}</text>}
              </g>
            );
          })}
          <line className="baseline" x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} />
        </svg>
        {hover && (
          <div className="tooltip" style={{ left: Math.min(hover.left + 10, (ref.current?.getBoundingClientRect().width || 600) - 160), top: 4 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{shortDay(data[hover.i].day)}</div>
            {series.map(s => <div key={s.key} className="t-row"><span className="row" style={{ gap: 6 }}><i className="dot" style={{ background: s.color }} />{s.label}</span><b className="num">{data[hover.i][s.key]}</b></div>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Ranked horizontal bars with direct value labels (single series). */
export function BarList({ items, format = v => v }) {
  const max = Math.max(1, ...items.map(i => i.value));
  if (!items.length) return <p className="muted small">No data yet.</p>;
  return (
    <div className="col" style={{ gap: 10 }}>
      {items.map(i => (
        <div key={i.label} className="bar-row" title={`${i.label}: ${format(i.value)}`}>
          <span className="ellipsis text-2">{i.label}</span>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${(i.value / max) * 100}%` }} /></div>
          <span className="right num">{format(i.value)}</span>
        </div>
      ))}
    </div>
  );
}

export const SERIES = { s1: 'var(--series-1)', s2: 'var(--series-2)', s3: 'var(--series-3)' };
