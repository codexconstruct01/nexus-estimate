import { useEffect, useMemo, useRef, useState } from 'react';
import { ACTION_LABELS, useKeymap } from './shortcuts';
import type { ShortcutAction } from './shortcuts';
import './subjects.css';

interface Entry { keys: string[][]; text: string; action?: ShortcutAction }
interface Group { title: string; items: Entry[] }

export interface ShortcutsHelpProps { open: boolean; onClose(): void; onCustomize(): void }

export default function ShortcutsHelp({ open, onClose, onCustomize }: ShortcutsHelpProps) {
  const km = useKeymap();
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setQ(''); setTimeout(() => input.current?.focus(), 0); } }, [open]);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [open, onClose]);

  const groups = useMemo<Group[]>(() => {
    const a = (act: ShortcutAction, text?: string): Entry => ({ keys: [[km.keyLabel(act)]], text: text ?? ACTION_LABELS[act], action: act });
    const g = (...x: Entry[]) => x;
    return [
      { title: 'Tools', items: g(a('select'), a('pan'), a('area'), a('rectangle'), a('linear'), a('count'), a('dimension'), a('text'), a('callout'), a('note'),
        a('highlighter'), a('cloud'), a('arrow'), a('box'), a('ellipse'), a('cutout'), a('split'), a('viewport'), a('zoomArea'), a('scale'),
        { keys: [['1']], text: 'Linear (quick key)' }, { keys: [['2']], text: 'Count (quick key)' }, { keys: [['3']], text: 'Area (quick key)' }, { keys: [['4']], text: 'Select (quick key)' }) },
      { title: 'Drawing', items: g(
        { keys: [['Click']], text: 'Add a point' },
        { keys: [['Drag']], text: 'With a drawing tool, drag to draw a rectangle' },
        { keys: [['Shift']], text: 'Hold to lock to 45 / 90 degree angles' },
        { keys: [['Alt']], text: 'Hold to turn snapping off' },
        { keys: [['A', 'Click']], text: 'Hold A while clicking to place an arc point' },
        { keys: [['Backspace']], text: 'While drawing, remove the last point' },
        { keys: [['Double-click'], ['Enter']], text: 'Finish the shape' },
        { keys: [['Ctrl', 'Drag']], text: 'With the highlighter, draw a straight line' },
        a('snap'), a('ortho'), a('escape')) },
      { title: 'Mouse', items: g(
        { keys: [['Space', 'Drag'], ['Right-drag'], ['Middle-drag']], text: 'Pan the page' },
        { keys: [['Wheel']], text: 'Zoom at the cursor' },
        { keys: [['Click']], text: 'Select a mark' },
        { keys: [['Click', 'again']], text: 'Select the next mark, note or space stacked under the pointer' },
        { keys: [['←'], ['→'], ['↑'], ['↓']], text: 'Nudge the selection (Shift = 10×)' },
        { keys: [['Shift', 'Click']], text: 'Add to or remove from the selection' },
        { keys: [['Drag']], text: 'On empty space, box-select marks' },
        { keys: [['Double-click']], text: 'On text, edit it' }) },
      { title: 'View & navigation', items: g(a('fit'), a('zoom100'), a('zoomIn'), a('zoomOut'), a('nextPage'), a('prevPage'), a('search'), a('legend'), a('labels'), a('spaces')) },
      { title: 'Editing', items: g(a('undo'), a('redo'), a('copy'), a('cut'), a('paste'), a('pasteInPlace'), a('selectAll'), a('delete'), a('finish')) },
      { title: 'Panels', items: g(a('layout'), a('splitView'), a('quickCalc')) },
      { title: 'Help', items: g(a('help')) },
    ];
  }, [km]);

  if (!open) return null;
  const needle = q.trim().toLowerCase();
  const shown = groups
    .map((gr) => ({ ...gr, items: gr.items.filter((it) => !needle || `${it.text} ${gr.title} ${it.keys.flat().join(' ')}`.toLowerCase().includes(needle)) }))
    .filter((gr) => gr.items.length);

  return (
    <div className="sj-modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sj-modal sj-help" role="dialog" aria-label="Keyboard shortcuts">
        <div className="sj-modal-head">
          <b>Keyboard shortcuts and gestures</b>
          <span className="spacer" />
          <button className="btn sm" onClick={onCustomize}>Customize keys</button>
          <button className="btn sm icon" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="sj-modal-body">
          <input ref={input} placeholder="Search shortcuts" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', marginBottom: 10 }} />
          {shown.length === 0 && <div className="empty">Nothing matches "{q}".</div>}
          <div className="sj-help-grid">
            {shown.map((gr) => (
              <section key={gr.title}>
                <h4>{gr.title}</h4>
                {gr.items.map((it, i) => (
                  <div className="sj-help-row" key={i}>
                    <span>{it.text}</span>
                    <span className="sj-help-keys">
                      {it.keys.map((alt, ai) => (
                        <span key={ai}>
                          {ai > 0 && <span className="muted small"> or </span>}
                          {alt.map((k, ki) => <span key={ki}>{ki > 0 && <span className="muted small">+</span>}<kbd>{k}</kbd></span>)}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
