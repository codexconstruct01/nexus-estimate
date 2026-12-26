import { useEffect, useState } from 'react';
import { ACTION_LABELS, CUSTOMIZABLE, DEFAULT_KEYS, useKeymap } from './shortcuts';
import type { ShortcutAction } from './shortcuts';
import './subjects.css';

export default function CustomizeShortcuts({ open, onClose }: { open: boolean; onClose(): void }) {
  const km = useKeymap();
  const [capturing, setCapturing] = useState<ShortcutAction | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => { if (!open) { setCapturing(null); setMsg(null); } }, [open]);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { if (capturing) setCapturing(null); else onClose(); return; }
      if (!capturing) return;
      if (e.ctrlKey || e.metaKey || e.altKey) { setMsg('Use a single key without Ctrl or Alt.'); return; }
      const err = km.setKey(capturing as (typeof CUSTOMIZABLE)[number], e.key);
      setMsg(err);
      if (!err) setCapturing(null);
    };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [open, capturing, km, onClose]);

  if (!open) return null;
  return (
    <div className="sj-modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sj-modal" role="dialog" aria-label="Customize shortcuts" style={{ width: 460 }}>
        <div className="sj-modal-head">
          <b>Customize shortcuts</b>
          <span className="spacer" />
          <button className="btn sm icon" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="sj-modal-body">
          <p className="muted small" style={{ marginTop: 0 }}>Click a key, then press the new one. Esc cancels.</p>
          {msg && <div className="sj-err">{msg}</div>}
          <div className="sj-keylist">
            {CUSTOMIZABLE.map((a) => (
              <div className="sj-help-row" key={a}>
                <span>{ACTION_LABELS[a]}</span>
                <button className={`sj-keychip${capturing === a ? ' cap' : ''}${km.keys[a] !== DEFAULT_KEYS[a] ? ' changed' : ''}`}
                  onClick={() => { setMsg(null); setCapturing(capturing === a ? null : a); }}>
                  {capturing === a ? 'Press a key…' : <kbd>{km.keyLabel(a)}</kbd>}
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="sj-modal-foot">
          <button className="btn" onClick={() => { km.reset(); setMsg(null); setCapturing(null); }}>Reset to defaults</button>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
