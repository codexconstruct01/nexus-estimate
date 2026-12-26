import { useEffect, useRef, useState } from 'react';
import { evaluate, fmtFeet } from './calcExpr';
import './subjects.css';

interface Hist { expr: string; value: number; feet: boolean }
const fmtVal = (v: number) => String(Math.round(v * 1e6) / 1e6);
const show = (h: { value: number; feet: boolean }) => (h.feet ? `${fmtFeet(h.value)}  (${fmtVal(h.value)} ft)` : fmtVal(h.value));

export default function QuickCalc({ open, onClose, onInsert }: { open: boolean; onClose(): void; onInsert?(value: number): void }) {
  const [expr, setExpr] = useState('');
  const [history, setHistory] = useState<Hist[]>([]);
  const [error, setError] = useState('');
  const [last, setLast] = useState<Hist | null>(null);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) setTimeout(() => ref.current?.focus(), 0); }, [open]);

  if (!open) return null;
  const run = () => {
    const r = evaluate(expr);
    if ('error' in r) { setError(r.error); return; }
    setError('');
    const h = { expr: expr.trim(), value: r.value, feet: r.feet };
    setLast(h);
    setHistory((p) => [h, ...p.filter((x) => x.expr !== h.expr)].slice(0, 10));
  };
  const copy = async () => {
    if (!last) return;
    try { await navigator.clipboard.writeText(fmtVal(last.value)); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* ignore */ }
  };
  return (
    <div className="sj-calc" role="dialog" aria-label="Quick calculator">
      <div className="row" style={{ marginBottom: 6 }}>
        <b>Quick calculator</b><span className="spacer" />
        <button className="btn sm icon" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <input ref={ref} value={expr} placeholder={`e.g. 12'6" * 3 + 4`} style={{ width: '100%' }}
        onChange={(e) => { setExpr(e.target.value); setError(''); }}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') run(); else if (e.key === 'Escape') onClose(); }} />
      {error && <div className="sj-err" style={{ marginTop: 6 }}>{error}</div>}
      {last && !error && (
        <div className="sj-calc-result">
          <div><div className="sj-calc-val">{show(last)}</div></div>
          <span className="spacer" />
          <button className="btn sm" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          {onInsert && <button className="btn sm primary" onClick={() => onInsert(last.value)}>Use</button>}
        </div>
      )}
      {history.length > 0 && (
        <div className="sj-calc-hist">
          <div className="muted small">Recent</div>
          {history.map((h, i) => (
            <button key={i} className="sj-calc-h" onClick={() => { setExpr(h.expr); setLast(h); setError(''); ref.current?.focus(); }}>
              <span className="muted">{h.expr}</span><span>= {show(h)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
