import { overlayRoot } from '../overlay.ts';
import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { useToast as useLoamToast } from '../ui.tsx';

// ---- Data hook ----
export function useApi(url, deps = []) {
  const [state, set] = useState({ data: null, error: null, loading: true });
  const load = useCallback(() => {
    if (!url) return Promise.resolve();
    set(s => ({ ...s, loading: true }));
    return api.get(url).then(data => set({ data, error: null, loading: false }), error => set({ data: null, error, loading: false }));
  }, [url, ...deps]);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load, setData: data => set(s => ({ ...s, data: typeof data === 'function' ? data(s.data) : data })) };
}

// ---- Toasts: Growth's own stack, so they look native and survive page changes ----
export function useToast() {
  const toast = useLoamToast();
  return useCallback((message, kind) => toast(message, kind === 'error' ? 'err' : undefined), [toast]);
}

/** Wraps an async action with error toasts and a busy flag. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, okMessage) => {
    setBusy(true);
    try { const r = await fn(); if (okMessage) toast(okMessage); return r; }
    catch (e) { toast(e.message, 'error'); throw e; }
    finally { setBusy(false); }
  }, [toast]);
  return [run, busy];
}

// ---- Layout pieces ----
// Modal and Drawer are portalled to <body> so a glass card (backdrop-filter) can't trap their position:fixed.
export function Modal({ title, onClose, children, footer, wide }) {
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="outreach">
      <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
        <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
          <div className="modal-head"><h2>{title}</h2><div className="spacer" /><button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
          <div className="modal-body">{children}</div>
          {footer && <div className="modal-foot">{footer}</div>}
        </div>
      </div>
    </div>,
    overlayRoot(),
  );
}

export function Drawer({ title, onClose, children, actions }) {
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="outreach">
      <div className="drawer-overlay" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={title}>
        <div className="modal-head"><h2 className="ellipsis">{title}</h2><div className="spacer" />{actions}<button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <div className="modal-body">{children}</div>
      </aside>
    </div>,
    overlayRoot(),
  );
}

export const Card = ({ title, actions, children, pad = true, className = '' }) => (
  <section className={`card ${className}`}>
    {title && <div className="card-head"><h3>{title}</h3><div className="spacer" />{actions}</div>}
    {pad ? <div className="card-body">{children}</div> : children}
  </section>
);

export const Stat = ({ label, value, hint }) => (
  <div className="card stat"><div className="label">{label}</div><div className="value">{value}</div>{hint && <div className="hint">{hint}</div>}</div>
);

export const Empty = ({ title, children, action }) => (
  <div className="empty"><h3>{title}</h3><p>{children}</p>{action && <div style={{ marginTop: 16 }}>{action}</div>}</div>
);

export const Toggle = ({ checked, onChange, label }) => (
  <label className="check">
    <span className="toggle"><input type="checkbox" checked={Boolean(checked)} onChange={e => onChange(e.target.checked)} /><span /></span>
    {label}
  </label>
);

export function Tabs({ tabs, value, onChange }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, label]) =>
    <button key={k} role="tab" aria-selected={value === k} className={value === k ? 'active' : ''} onClick={() => onChange(k)}>{label}</button>)}</div>;
}

export const Field = ({ label, help, children }) => <label className="field">{label}{children}{help && <span className="help">{help}</span>}</label>;

const STATUS_KIND = {
  active: 'good', completed: 'brand', paused: 'warn', draft: '', error: 'bad', queued: '', in_progress: 'brand', replied: 'good',
  bounced: 'bad', unsubscribed: 'bad', stopped: 'warn', blocked: 'bad', pending: 'warn', provisioning: 'brand', delivered: 'good',
};
export const StatusBadge = ({ status }) => <span className={`badge ${STATUS_KIND[status] ?? ''}`}>{String(status || '').replace(/_/g, ' ')}</span>;

export const CATEGORY_META = {
  interested: { label: 'Interested', kind: 'good' },
  meeting_request: { label: 'Meeting request', kind: 'good' },
  information_request: { label: 'Info request', kind: 'brand' },
  not_interested: { label: 'Not interested', kind: 'bad' },
  out_of_office: { label: 'Out of office', kind: '' },
  wrong_person: { label: 'Wrong person', kind: 'warn' },
  do_not_contact: { label: 'Do not contact', kind: 'bad' },
  other: { label: 'Other', kind: '' },
};
export const CategoryBadge = ({ category }) => category ? <span className={`badge ${CATEGORY_META[category]?.kind ?? ''}`}>{CATEGORY_META[category]?.label ?? category}</span> : null;

export function HealthMeter({ value }) {
  if (value == null) return <span className="muted small">No data yet</span>;
  const color = value >= 85 ? 'var(--good)' : value >= 65 ? 'var(--warn)' : 'var(--bad)';
  const label = value >= 85 ? 'Healthy' : value >= 65 ? 'Fair' : 'At risk';
  return <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><div className="meter" style={{ width: 70 }}><div style={{ width: `${value}%`, background: color }} /></div><span className="small num">{value}%</span><span className="small muted">{label}</span></div>;
}

// ---- Formatting ----
export const fmt = n => (n == null ? '-' : Number(n).toLocaleString());
export const pct = n => (n == null ? '-' : `${Number(n).toFixed(1).replace(/\.0$/, '')}%`);
export const fullName = l => [l?.first_name, l?.last_name].filter(Boolean).join(' ') || l?.email || '';
export function ago(iso) {
  if (!iso) return '';
  const t = Date.parse(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
  const s = (Date.now() - t) / 1000;
  if (s < 0) return `in ${Math.round(-s / 3600)}h`;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString();
}
export const date = iso => (iso ? new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z').toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

// ---- Icons (inline, stroke-based) ----
const PATHS = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10', send: 'M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z', inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v7H2v-7z',
  users: 'M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM23 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3', mail: 'M4 4h16v16H4zM22 6l-10 7L2 6', flame: 'M12 22c4 0 7-3 7-7 0-4-3-6-4-10-2 2-3 4-3 6-1-1-2-2-2-4-2 2-5 5-5 8 0 4 3 7 7 7z',
  kanban: 'M3 3h6v18H3zM10 3h5v11h-5zM16 3h5v7h-5z', phone: 'M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.4 1.8.7 2.7a2 2 0 01-.5 2.1L8 9.8a16 16 0 006 6l1.3-1.3a2 2 0 012.1-.4c.9.3 1.8.6 2.7.7a2 2 0 011.7 2z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', cart: 'M9 21a1 1 0 100-2 1 1 0 000 2zM20 21a1 1 0 100-2 1 1 0 000 2zM1 1h4l2.7 13.4a2 2 0 002 1.6h9.7a2 2 0 002-1.6L23 6H6',
  briefcase: 'M3 7h18v13H3zM16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2', settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  plus: 'M12 5v14M5 12h14', x: 'M18 6L6 18M6 6l12 12', check: 'M20 6L9 17l-5-5', sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z',
  play: 'M6 4l14 8-14 8z', pause: 'M7 4h4v16H7zM13 4h4v16h-4z', trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6', copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  upload: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12', download: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3',
  menu: 'M3 6h18M3 12h18M3 18h18', moon: 'M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z', logout: 'M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9',
  chart: 'M3 3v18h18M7 15l4-4 3 3 5-6', refresh: 'M23 4v6h-6M1 20v-6h6M3.5 9a9 9 0 0114.8-3.4L23 10M1 14l4.7 4.4A9 9 0 0020.5 15', archive: 'M21 8v13H3V8M1 3h22v5H1zM10 12h4',
  code: 'M16 18l6-6-6-6M8 6l-6 6 6 6', globe: 'M12 22a10 10 0 100-20 10 10 0 000 20zM2 12h20M12 2a15 15 0 010 20M12 2a15 15 0 000 20', clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2',
};
export const Icon = ({ name, size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[name] || PATHS.plus} />
  </svg>
);
