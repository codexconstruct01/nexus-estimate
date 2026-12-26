import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Runs actions one after another and shows what went wrong. Queued, not dropped: leaving two fields quickly saves both. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const run = (fn: () => Promise<string | void>) => {
    waiting.current += 1; setBusy(true);
    queue.current = queue.current.then(async () => {
      setError(''); setNote('');
      try { const msg = await fn(); if (msg) setNote(msg); } catch (e) { setError((e as Error).message); } finally { waiting.current -= 1; if (!waiting.current) setBusy(false); }
    });
    return queue.current;
  };
  const view = error ? <div className="error" role="alert">{error}</div> : note ? <div className="dk-note" role="status">{note}</div> : null;
  return { busy, run, view };
}

export function Dialog({ title, wide, onClose, children, footer }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; d?.showModal(); return () => d?.close(); }, []);
  return (
    <dialog ref={ref} className={`dk-dialog${wide ? ' wide' : ''}`} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="dk-dialog-head"><h2>{title}</h2><button className="btn icon sm" aria-label="Close" onClick={onClose}>×</button></div>
      <div className="dk-dialog-body">{children}</div>
      {footer && <div className="dk-dialog-foot">{footer}</div>}
    </dialog>
  );
}

/** Puts a page's buttons on the right of the page title (ProjectView). */
export function PageActions({ children }: { children: ReactNode }) {
  const [to, setTo] = useState<HTMLElement | null>(null);
  useEffect(() => setTo(document.getElementById('page-acts')), []);
  return to && createPortal(children, to);
}

/** An input that saves when you leave it, and only if it changed. */
export function Cell({ value, onSave, type = 'text', label, className = '', ...rest }: { value: string | number | null; onSave: (v: string) => void; type?: string; label: string; className?: string; list?: string; placeholder?: string }) {
  const start = String(value ?? '');
  return <input key={start} className={`cell ${className}`} type={type} step={type === 'number' ? 'any' : undefined} aria-label={label} defaultValue={start} {...rest}
    onBlur={(e) => { if (e.target.value !== start) onSave(e.target.value); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

export function Stats({ items }: { items: [label: string, value: ReactNode, small?: ReactNode][] }) {
  return <div className="card kpis">{items.map(([l, v, s]) => <div key={l}><span>{l}</span><b>{v}</b><small>{s}</small></div>)}</div>;
}
