import { overlayRoot } from './overlay.ts';
// Shared UI kit: icons, controls, overlays, feedback, data display, filter builder, template input and charts.
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// ------------------------------------------------------------------------------------------------ icons

const P: Record<string, string> = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  table: 'M3 5h18v14H3zM3 10h18M3 15h18M9 5v14',
  search: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-4-4',
  bot: 'M12 3v3M7 8h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3zM9 13h.01M15 13h.01M9 17h6',
  flow: 'M5 5h5v5H5zM14 14h5v5h-5zM7.5 10v4a2 2 0 0 0 2 2H14M14 7.5h3a2 2 0 0 1 2 2V14',
  fn: 'M9 4H8a3 3 0 0 0-3 3v1a2 2 0 0 1-2 2 2 2 0 0 1 2 2v1a3 3 0 0 0 3 3h1M15 4h1a3 3 0 0 1 3 3v1a2 2 0 0 0 2 2 2 2 0 0 0-2 2v1a3 3 0 0 1-3 3h-1',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 3.5a4 4 0 0 1 0 7M22 21a7 7 0 0 0-4-6.3',
  signal: 'M2 12h4l3-8 4 16 3-8h6',
  target: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 12h.01',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  plug: 'M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  card: 'M2 6h20v12H2zM2 10h20M6 15h4',
  gear: 'M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  plus: 'M12 5v14M5 12h14',
  x: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  chevDown: 'M6 9l6 6 6-6',
  chevRight: 'M9 6l6 6-6 6',
  chevLeft: 'M15 6l-6 6 6 6',
  play: 'M6 4l14 8-14 8z',
  pause: 'M7 4h4v16H7zM13 4h4v16h-4z',
  stop: 'M6 6h12v12H6z',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  // Small stroked circles read as solid dots; zero-length segments were too faint.
  more: 'M3.8 12a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0M10.8 12a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0M17.8 12a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0',
  filter: 'M3 5h18l-7 8v6l-4 2v-8z',
  sort: 'M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  eyeOff: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.4 5.2A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3 3.8M6.1 6.1C3.6 7.9 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 4.4-1',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  refresh: 'M20 11a8 8 0 0 0-14.9-3M4 5v3h3M4 13a8 8 0 0 0 14.9 3M20 19v-3h-3',
  undo: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  redo: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3',
  folder: 'M3 6h6l2 2h10v11H3z',
  book: 'M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3zM18 20a2 2 0 0 0 2-2V6',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  globe: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  key: 'M15 3a6 6 0 1 1-5.3 8.8L3 18.5V21h3v-2h2v-2h2l1.2-1.2A6 6 0 0 1 15 3zM16 8h.01',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  phone: 'M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.4 1.8.7 2.7a2 2 0 01-.5 2.1L8 9.8a16 16 0 006 6l1.3-1.3a2 2 0 012.1-.4c.9.3 1.8.6 2.7.7a2 2 0 011.7 2z',
  clock: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 7v5l3 2',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  inbox: 'M3 13h5l1 3h6l1-3h5M5 5h14l2 8v6H3v-6z',
  menu: 'M3 6h18M3 12h18M3 18h18',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  sidebar: 'M3 4h18v16H3zM9 4v16',
  building: 'M4 21V5l8-3v19M12 9h8v12M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  warn: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  info: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 11v6M12 7.5h.01',
  waterfall: 'M4 4h6v4H4zM8 8v4h6v4h6M14 12h6',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5',
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  grid: 'M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3zM13 13h8v8h-8z',
  sun: 'M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z',
};

export function Icon({ name, size = 16, className, style }: { name: string; size?: number; className?: string; style?: React.CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} style={style} aria-hidden="true">
      <path d={P[name] ?? P.info} />
    </svg>
  );
}

// ------------------------------------------------------------------------------------------------ controls

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'danger-solid'; size?: 'sm'; icon?: string; loading?: boolean; iconOnly?: boolean };
export function Button({ variant, size, icon, loading, iconOnly, className, children, ...rest }: BtnProps) {
  const cls = ['btn', variant === 'danger-solid' ? 'danger solid' : variant, size, iconOnly ? 'icon' : '', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} disabled={loading || rest.disabled} {...rest}>
      {loading ? <span className="spinner" /> : icon ? <Icon name={icon} size={size === 'sm' ? 14 : 16} /> : null}
      {children}
    </button>
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { sm?: boolean }>(function Input({ sm, className, ...rest }, ref) {
  return <input ref={ref} className={['input', sm ? 'sm' : '', className].filter(Boolean).join(' ')} {...rest} />;
});

export function Textarea({ className, code, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { code?: boolean }) {
  return <textarea className={['textarea', code ? 'code' : '', className].filter(Boolean).join(' ')} {...rest} />;
}

export function Select({ options, sm, className, placeholder, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement> & { options: (string | { value: string; label: string; disabled?: boolean })[]; sm?: boolean; placeholder?: string }) {
  return (
    <select className={['select', sm ? 'sm' : '', className].filter(Boolean).join(' ')} {...rest}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>))}
    </select>
  );
}

export function Field({ label, hint, error, children, className }: { label?: React.ReactNode; hint?: React.ReactNode; error?: string | null; children: React.ReactNode; className?: string }) {
  return (
    <div className={['field', className].filter(Boolean).join(' ')}>
      {label && <label>{label}</label>}
      {children}
      {error ? <div className="error">{error}</div> : hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; disabled?: boolean }) {
  return (
    <label className="check" style={{ opacity: disabled ? 0.6 : 1 }}>
      <button type="button" role="switch" aria-checked={on} className={`switch ${on ? 'on' : ''}`} onClick={() => !disabled && onChange(!on)} disabled={disabled} />
      {label}
    </label>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: React.ReactNode }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} className={t.id === value ? 'on' : ''} onClick={() => onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ feedback

export function Badge({ tone, children, title }: { tone?: 'ok' | 'warn' | 'err' | 'info' | 'accent' | 'violet'; children: React.ReactNode; title?: string }) {
  return (
    <span className={`badge ${tone ?? ''}`} title={title}>
      {children}
    </span>
  );
}

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'err' | 'info' | 'accent' | 'violet' | undefined> = {
  active: 'ok', succeeded: 'ok', success: 'ok', completed: 'ok', valid: 'ok', connected: 'ok', executed: 'ok', delivered: 'ok', sent: 'ok', found: 'ok', ok: 'ok', replied: 'ok', keyless: 'info',
  running: 'info', queued: 'info', pending: 'warn', pending_approval: 'warn', waiting: 'warn', paused: 'warn', draft: undefined, unverified: 'warn', platform: 'violet', partial: 'warn', no_result: undefined,
  failed: 'err', error: 'err', invalid: 'err', dead: 'err', bounced: 'err', rejected: 'err', not_configured: undefined, cancelled: undefined, unsubscribed: 'warn', suppressed: 'warn', high: 'err', medium: 'warn', low: 'info',
};
export function StatusBadge({ status, label }: { status: string | null | undefined; label?: string }) {
  const s = String(status ?? 'unknown');
  return <Badge tone={STATUS_TONE[s]}>{label ?? s.replace(/_/g, ' ')}</Badge>;
}

export function Spinner({ lg }: { lg?: boolean }) {
  return <span className={`spinner ${lg ? 'lg' : ''}`} role="status" aria-label="Loading" />;
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="empty">
      <Spinner lg />
      <div className="muted">{label}</div>
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: any; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="callout err">
      <Icon name="warn" />
      <div className="grow">
        <div className="bold">{error.status === 424 ? 'Not connected' : error.status === 402 ? 'Plan or credit limit' : 'Something went wrong'}</div>
        <div>{error.message ?? String(error)}</div>
      </div>
      {onRetry && <Button size="sm" onClick={onRetry}>Retry</Button>}
    </div>
  );
}

export function Empty({ icon = 'layers', title, children, action }: { icon?: string; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <div className="icon">
        <Icon name={icon} size={22} />
      </div>
      <div className="bold" style={{ color: 'var(--text)' }}>{title}</div>
      {children && <div className="muted small" style={{ maxWidth: 460 }}>{children}</div>}
      {action}
    </div>
  );
}

export function Callout({ tone = 'info', icon, children }: { tone?: 'info' | 'warn' | 'err' | 'ok'; icon?: string; children: React.ReactNode }) {
  return (
    <div className={`callout ${tone}`}>
      <Icon name={icon ?? (tone === 'err' || tone === 'warn' ? 'warn' : tone === 'ok' ? 'check' : 'info')} />
      <div className="grow">{children}</div>
    </div>
  );
}

// Toasts
type Toast = { id: number; text: string; tone?: 'err' };
const ToastCtx = createContext<(text: string, tone?: 'err') => void>(() => {});
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone?: 'err') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'err' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone ?? ''}`}>
            <Icon name={t.tone === 'err' ? 'warn' : 'check'} />
            <div>{t.text}</div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// Wraps an async action: shows a toast on error, returns the result.
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        if (ok) toast(ok);
        return r;
      } catch (e: any) {
        toast(e?.message ?? String(e), 'err');
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { run, busy };
}

// ------------------------------------------------------------------------------------------------ overlays

export function Modal({ title, onClose, children, footer, size }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; size?: 'lg' | 'xl' }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${size ?? ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>{title}</h2>
          <Button variant="ghost" iconOnly icon="x" onClick={onClose} aria-label="Close" />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    overlayRoot(),
  );
}

export function Drawer({ title, onClose, children, footer, wide, actions }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean; actions?: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className={`drawer ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2 className="ellipsis">{title}</h2>
          <div className="row">
            {actions}
            <Button variant="ghost" iconOnly icon="x" onClick={onClose} aria-label="Close" />
          </div>
        </div>
        <div className="modal-body" style={{ flex: 1 }}>{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </aside>
    </>,
    overlayRoot(),
  );
}

export function Menu({ trigger, items, align = 'left' }: { trigger: (open: () => void) => React.ReactNode; items: ({ label: string; icon?: string; onClick: () => void; danger?: boolean; disabled?: boolean } | 'sep')[]; align?: 'left' | 'right' }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pos) return;
    const close = () => setPos(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [pos]);
  const open = () => {
    const r = ref.current!.getBoundingClientRect();
    setPos({ x: align === 'right' ? r.right : r.left, y: r.bottom + 4 });
  };
  return (
    <span ref={ref} style={{ display: 'inline-flex' }}>
      {trigger(open)}
      {pos &&
        createPortal(
          <div className="menu" style={{ position: 'fixed', top: Math.min(pos.y, window.innerHeight - 320), left: align === 'right' ? undefined : Math.min(pos.x, window.innerWidth - 200), right: align === 'right' ? window.innerWidth - pos.x : undefined }} onMouseDown={(e) => e.stopPropagation()}>
            {items.map((it, i) =>
              it === 'sep' ? (
                <hr key={i} />
              ) : (
                <button
                  key={i}
                  className={it.danger ? 'danger' : ''}
                  disabled={it.disabled}
                  onClick={() => {
                    setPos(null);
                    it.onClick();
                  }}
                >
                  {it.icon && <Icon name={it.icon} size={14} />}
                  {it.label}
                </button>
              ),
            )}
          </div>,
          overlayRoot(),
        )}
    </span>
  );
}

// Promise-based confirm dialog: const ok = await confirm({...})
type ConfirmOpts = { title: string; body?: React.ReactNode; confirmLabel?: string; danger?: boolean; typeToConfirm?: string };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [typed, setTyped] = useState('');
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => {
    setTyped('');
    setState({ ...o, resolve });
  }), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {state && (
        <Modal
          title={state.title}
          onClose={() => close(false)}
          footer={
            <>
              <Button onClick={() => close(false)}>Cancel</Button>
              <Button variant={state.danger ? 'danger-solid' : 'primary'} disabled={!!state.typeToConfirm && typed.trim() !== state.typeToConfirm.trim()} onClick={() => close(true)}>
                {state.confirmLabel ?? 'Confirm'}
              </Button>
            </>
          }
        >
          {state.body && <div className="muted">{state.body}</div>}
          {state.typeToConfirm && (
            <Field label={<>Type <b>{state.typeToConfirm}</b> to confirm</>}>
              <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
            </Field>
          )}
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmCtx);

// ------------------------------------------------------------------------------------------------ data display

export function Card({ title, actions, children, pad = true, className }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; pad?: boolean; className?: string }) {
  return (
    <section className={['card', className].filter(Boolean).join(' ')}>
      {(title || actions) && (
        <div className="card-head">
          <h3>{title}</h3>
          <div className="row">{actions}</div>
        </div>
      )}
      <div className={pad ? 'card-body' : ''}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, sub, onClick }: { label: string; value: React.ReactNode; sub?: React.ReactNode; onClick?: () => void }) {
  return (
    <div className="card stat" onClick={onClick} style={{ cursor: onClick ? 'pointer' : undefined }}>
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {sub && <div className="delta">{sub}</div>}
    </div>
  );
}

export function JsonView({ value, max = 6000 }: { value: any; max?: number }) {
  const html = useMemo(() => {
    let s = JSON.stringify(value, null, 2) ?? 'null';
    if (s.length > max) s = s.slice(0, max) + '\n…';
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, (m) => {
        const cls = /^"/.test(m) ? (/:$/.test(m) ? 'k' : 's') : /true|false|null/.test(m) ? 'b' : 'n';
        return `<span class="${cls}">${m}</span>`;
      });
  }, [value, max]);
  return <pre className="json" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function KV({ items }: { items: [React.ReactNode, React.ReactNode][] }) {
  return (
    <div className="kv">
      {items.map(([k, v], i) => (
        <React.Fragment key={i}>
          <div>{k}</div>
          <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{v ?? <span className="faint">—</span>}</div>
        </React.Fragment>
      ))}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      icon={done ? 'check' : 'copy'}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? 'Copied' : label}
    </Button>
  );
}

// Displays any cell/record value compactly.
export function ValueText({ value, max = 140 }: { value: any; max?: number }) {
  if (value === null || value === undefined || value === '') return <span className="faint">—</span>;
  if (typeof value === 'boolean') return <span>{value ? '✓ true' : '✗ false'}</span>;
  if (Array.isArray(value)) return <span className="chip" title={JSON.stringify(value).slice(0, 500)}>{value.length} item{value.length === 1 ? '' : 's'}</span>;
  if (typeof value === 'object') return <span className="chip" title={JSON.stringify(value).slice(0, 500)}>{Object.keys(value).length} fields</span>;
  const s = String(value);
  if (/^https?:\/\//.test(s)) return <a href={s} target="_blank" rel="noreferrer noopener">{s.length > max ? s.slice(0, max) + '…' : s}</a>;
  return <span title={s.length > max ? s : undefined}>{s.length > max ? s.slice(0, max) + '…' : s}</span>;
}

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (offset: number) => void }) {
  if (total <= limit) return null;
  return (
    <div className="row" style={{ justifyContent: 'flex-end', padding: 8 }}>
      <span className="small muted">
        {offset + 1}–{Math.min(total, offset + limit)} of {total.toLocaleString()}
      </span>
      <Button size="sm" iconOnly icon="chevLeft" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))} />
      <Button size="sm" iconOnly icon="chevRight" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ filter builder

export const CMP_LABELS: Record<string, string> = {
  eq: 'is', neq: 'is not', contains: 'contains', not_contains: 'does not contain', starts_with: 'starts with', ends_with: 'ends with', gt: '>', gte: '≥', lt: '<', lte: '≤', between: 'between',
  empty: 'is empty', not_empty: 'is not empty', in: 'is any of', not_in: 'is none of', regex: 'matches regex', is_true: 'is true', is_false: 'is false', before: 'before', after: 'after', within_days: 'within last N days',
};
const NO_VALUE = new Set(['empty', 'not_empty', 'is_true', 'is_false']);

export interface FG {
  op: 'and' | 'or';
  rules: any[];
}

export function FilterBuilder({ value, onChange, fields, depth = 0 }: { value: FG; onChange: (v: FG) => void; fields: { value: string; label: string }[]; depth?: number }) {
  const set = (rules: any[]) => onChange({ ...value, rules });
  return (
    <div className="col" style={{ gap: 6, padding: depth ? 8 : 0, border: depth ? '1px dashed var(--border-strong)' : undefined, borderRadius: 8 }}>
      {value.rules.map((r, i) => (
        <div key={i} className="row wrap" style={{ gap: 6 }}>
          <span className="small muted" style={{ width: 44 }}>
            {i === 0 ? 'Where' : (
              <select className="select sm" value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as any })} style={{ width: 58 }}>
                <option value="and">and</option>
                <option value="or">or</option>
              </select>
            )}
          </span>
          {r.rules ? (
            <div className="grow">
              <FilterBuilder value={r} fields={fields} depth={depth + 1} onChange={(nv) => set(value.rules.map((x, j) => (j === i ? nv : x)))} />
            </div>
          ) : (
            <>
              <select className="select sm" style={{ width: 180 }} value={r.field} onChange={(e) => set(value.rules.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))}>
                {!fields.some((f) => f.value === r.field) && <option value={r.field}>{r.field}</option>}
                {fields.map((f) => (
                  <option key={f.value} value={f.value}>{f.label}</option>
                ))}
              </select>
              <select className="select sm" style={{ width: 150 }} value={r.cmp} onChange={(e) => set(value.rules.map((x, j) => (j === i ? { ...x, cmp: e.target.value } : x)))}>
                {Object.entries(CMP_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
              </select>
              {!NO_VALUE.has(r.cmp) &&
                (r.cmp === 'between' ? (
                  <>
                    <input className="input sm" style={{ width: 80 }} value={r.value?.[0] ?? ''} onChange={(e) => set(value.rules.map((x, j) => (j === i ? { ...x, value: [e.target.value, x.value?.[1] ?? ''] } : x)))} />
                    <span className="small muted">and</span>
                    <input className="input sm" style={{ width: 80 }} value={r.value?.[1] ?? ''} onChange={(e) => set(value.rules.map((x, j) => (j === i ? { ...x, value: [x.value?.[0] ?? '', e.target.value] } : x)))} />
                  </>
                ) : (
                  <input
                    className="input sm grow"
                    style={{ minWidth: 120 }}
                    placeholder={r.cmp === 'in' || r.cmp === 'not_in' ? 'comma,separated' : 'value'}
                    value={Array.isArray(r.value) ? r.value.join(',') : r.value ?? ''}
                    onChange={(e) => set(value.rules.map((x, j) => (j === i ? { ...x, value: r.cmp === 'in' || r.cmp === 'not_in' ? e.target.value.split(',').map((s) => s.trim()) : e.target.value } : x)))}
                  />
                ))}
            </>
          )}
          <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => set(value.rules.filter((_, j) => j !== i))} aria-label="Remove condition" />
        </div>
      ))}
      <div className="row">
        <Button size="sm" variant="ghost" icon="plus" onClick={() => set([...value.rules, { field: fields[0]?.value ?? '', cmp: 'contains', value: '' }])}>
          Add condition
        </Button>
        {depth < 2 && (
          <Button size="sm" variant="ghost" icon="layers" onClick={() => set([...value.rules, { op: value.op === 'and' ? 'or' : 'and', rules: [{ field: fields[0]?.value ?? '', cmp: 'contains', value: '' }] }])}>
            Add group
          </Button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ template input

// Text input/textarea with {{reference}} autocomplete for column names or context paths.
export function TemplateInput({ value, onChange, suggestions, multiline, placeholder, rows = 4, code }: { value: string; onChange: (v: string) => void; suggestions: string[]; multiline?: boolean; placeholder?: string; rows?: number; code?: boolean }) {
  const ref = useRef<any>(null);
  const [open, setOpen] = useState<{ q: string; start: number } | null>(null);
  const [idx, setIdx] = useState(0);
  const matches = open ? suggestions.filter((s) => s.toLowerCase().includes(open.q.toLowerCase())).slice(0, 8) : [];
  const onInput = (v: string, caret: number) => {
    onChange(v);
    const before = v.slice(0, caret);
    const m = before.match(/\{\{([^}]*)$/);
    if (m) {
      setOpen({ q: m[1], start: caret - m[1].length });
      setIdx(0);
    } else setOpen(null);
  };
  const pick = (s: string) => {
    if (!open) return;
    const caret = ref.current.selectionStart;
    const next = value.slice(0, open.start) + s + '}}' + value.slice(caret).replace(/^\}\}/, '');
    onChange(next);
    setOpen(null);
    requestAnimationFrame(() => {
      ref.current.focus();
      const p = open.start + s.length + 2;
      ref.current.setSelectionRange(p, p);
    });
  };
  const props = {
    ref,
    value,
    placeholder,
    onChange: (e: any) => onInput(e.target.value, e.target.selectionStart),
    onKeyDown: (e: any) => {
      if (!open || !matches.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setIdx((i) => (i + 1) % matches.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setIdx((i) => (i - 1 + matches.length) % matches.length);
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(matches[idx]);
      } else if (e.key === 'Escape') setOpen(null);
    },
    onBlur: () => setTimeout(() => setOpen(null), 150),
  };
  return (
    <div style={{ position: 'relative' }}>
      {multiline ? <textarea className={`textarea ${code ? 'code' : ''}`} rows={rows} {...props} /> : <input className={`input ${code ? 'code' : ''}`} {...props} />}
      {open && matches.length > 0 && (
        <div className="menu" style={{ top: '100%', left: 0, marginTop: 2, maxHeight: 240, overflow: 'auto' }}>
          {matches.map((m, i) => (
            <button key={m} onMouseDown={(e) => { e.preventDefault(); pick(m); }} style={{ background: i === idx ? 'var(--surface-2)' : undefined }}>
              <span className="mono">{`{{${m}}}`}</span>
            </button>
          ))}
        </div>
      )}
      <div className="hint" style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 3 }}>Type {'{{'} to insert a reference</div>
    </div>
  );
}

// Editable list of {key, value} pairs.
export function KeyValueEditor({ value, onChange, keyPlaceholder = 'key', valuePlaceholder = 'value', suggestions = [] }: { value: { key: string; value: string }[]; onChange: (v: { key: string; value: string }[]) => void; keyPlaceholder?: string; valuePlaceholder?: string; suggestions?: string[] }) {
  return (
    <div className="col" style={{ gap: 6 }}>
      {value.map((kv, i) => (
        <div key={i} className="row">
          <Input sm placeholder={keyPlaceholder} value={kv.key} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} style={{ width: '35%' }} />
          <div className="grow">
            <Input sm placeholder={valuePlaceholder} value={kv.value} list={suggestions.length ? 'kv-suggest' : undefined} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          </div>
          <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange(value.filter((_, j) => j !== i))} />
        </div>
      ))}
      {suggestions.length > 0 && (
        <datalist id="kv-suggest">
          {suggestions.map((s) => (
            <option key={s} value={`{{${s}}}`} />
          ))}
        </datalist>
      )}
      <div>
        <Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...value, { key: '', value: '' }])}>
          Add
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ charts

const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)'];

export function seriesColor(i: number) {
  return SERIES[i % SERIES.length];
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((e) => setW(Math.max(240, e[0].contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

function Legend({ series }: { series: { key: string; label: string }[] }) {
  if (series.length < 2) return null;
  return (
    <div className="legend" style={{ marginBottom: 6 }}>
      {series.map((s, i) => (
        <span key={s.key}>
          <i style={{ background: seriesColor(i) }} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

// Bar chart over categories; multiple series stack. data: [{x, [seriesKey]: number}]
export function BarChart({ data, series, height = 180, format = (v: number) => v.toLocaleString(), xFormat = (x: string) => x }: { data: Record<string, any>[]; series: { key: string; label: string }[]; height?: number; format?: (v: number) => string; xFormat?: (x: string) => string }) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 40, r: 8, t: 8, b: 22 };
  const totals = data.map((d) => series.reduce((s, k) => s + (Number(d[k.key]) || 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const iw = w - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const bw = data.length ? Math.max(2, Math.min(36, (iw / data.length) * 0.66)) : 0;
  const step = data.length ? iw / data.length : 0;
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const labelEvery = Math.ceil(data.length / Math.max(1, Math.floor(iw / 60)));
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <Legend series={series} />
      <svg className="chart" width={w} height={height} role="img" aria-label={`Bar chart of ${series.map((s) => s.label).join(', ')}`}>
        {ticks.map((t) => {
          const y = pad.t + ih - (t / max) * ih;
          return (
            <g key={t}>
              <line x1={pad.l} x2={w - pad.r} y1={y} y2={y} stroke={t === 0 ? 'var(--chart-axis)' : 'var(--chart-grid)'} strokeWidth={1} />
              <text x={pad.l - 6} y={y + 3} textAnchor="end">{format(t)}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          let acc = 0;
          const cx = pad.l + step * i + step / 2;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad.l + step * i} y={pad.t} width={step} height={ih} fill="transparent" />
              {series.map((s, si) => {
                const v = Number(d[s.key]) || 0;
                if (!v) return null;
                const h = (v / max) * ih;
                const y = pad.t + ih - acc - h;
                acc += h;
                const top = si === series.length - 1 || series.slice(si + 1).every((n) => !(Number(d[n.key]) || 0));
                // 2px surface gap between stacked segments; only the top segment gets rounded ends.
                return <rect key={s.key} x={cx - bw / 2} y={y + (si > 0 ? 0 : 0)} width={bw} height={Math.max(1, h - (acc < (totals[i] / max) * ih ? 2 : 0))} rx={top ? Math.min(4, bw / 2) : 0} fill={seriesColor(si)} opacity={hover === null || hover === i ? 1 : 0.55} />;
              })}
              {i % labelEvery === 0 && (
                <text x={cx} y={height - 6} textAnchor="middle">
                  {xFormat(String(d.x))}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && data[hover] && (
        <div className="popover small" style={{ position: 'absolute', top: 24, left: Math.min(w - 180, Math.max(0, pad.l + step * hover + step / 2 - 80)), pointerEvents: 'none', minWidth: 150 }}>
          <div className="bold">{xFormat(String(data[hover].x))}</div>
          {series.map((s, si) => (
            <div key={s.key} className="row between">
              <span><span className="dot" style={{ background: seriesColor(si), marginRight: 6 }} />{s.label}</span>
              <span className="bold">{format(Number(data[hover][s.key]) || 0)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Line chart with crosshair tooltip. data: [{x, [seriesKey]: number}]
export function LineChart({ data, series, height = 180, format = (v: number) => v.toLocaleString(), xFormat = (x: string) => x }: { data: Record<string, any>[]; series: { key: string; label: string }[]; height?: number; format?: (v: number) => string; xFormat?: (x: string) => string }) {
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 40, r: 10, t: 8, b: 22 };
  const iw = w - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const max = niceMax(Math.max(0, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0))));
  const x = (i: number) => pad.l + (data.length <= 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const labelEvery = Math.ceil(data.length / Math.max(1, Math.floor(iw / 70)));
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <Legend series={series} />
      <svg
        className="chart"
        width={w}
        height={height}
        role="img"
        aria-label={`Line chart of ${series.map((s) => s.label).join(', ')}`}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = e.clientX - r.left - pad.l;
          if (!data.length) return;
          setHover(Math.max(0, Math.min(data.length - 1, Math.round((px / iw) * (data.length - 1)))));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={w - pad.r} y1={y(f * max)} y2={y(f * max)} stroke={f === 0 ? 'var(--chart-axis)' : 'var(--chart-grid)'} />
            <text x={pad.l - 6} y={y(f * max) + 3} textAnchor="end">{format(f * max)}</text>
          </g>
        ))}
        {series.map((s, si) => (
          <path key={s.key} d={data.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(Number(d[s.key]) || 0)}`).join(' ')} fill="none" stroke={seriesColor(si)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {data.map((d, i) => i % labelEvery === 0 && <text key={i} x={x(i)} y={height - 6} textAnchor="middle">{xFormat(String(d.x))}</text>)}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + ih} stroke="var(--chart-axis)" strokeDasharray="3 3" />
            {series.map((s, si) => (
              <circle key={s.key} cx={x(hover)} cy={y(Number(data[hover][s.key]) || 0)} r={4} fill={seriesColor(si)} stroke="var(--surface)" strokeWidth={2} />
            ))}
          </g>
        )}
      </svg>
      {hover !== null && data[hover] && (
        <div className="popover small" style={{ position: 'absolute', top: 24, left: Math.min(w - 180, Math.max(0, x(hover) - 80)), pointerEvents: 'none', minWidth: 150 }}>
          <div className="bold">{xFormat(String(data[hover].x))}</div>
          {series.map((s, si) => (
            <div key={s.key} className="row between">
              <span><span className="dot" style={{ background: seriesColor(si), marginRight: 6 }} />{s.label}</span>
              <span className="bold">{format(Number(data[hover][s.key]) || 0)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Horizontal bars for ranked categories (single series; values labeled at the bar end).
export function HBars({ items, format = (v: number) => v.toLocaleString(), max }: { items: { label: string; value: number; sub?: string }[]; format?: (v: number) => string; max?: number }) {
  const m = max ?? Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="col" style={{ gap: 6 }}>
      {items.map((it) => (
        <div key={it.label} title={`${it.label}: ${format(it.value)}`}>
          <div className="row between small">
            <span className="ellipsis">{it.label}</span>
            <span className="bold nowrap">{format(it.value)}{it.sub ? <span className="faint"> · {it.sub}</span> : null}</span>
          </div>
          <div className="progress" style={{ height: 6 }}>
            <div style={{ width: `${(it.value / m) * 100}%`, background: 'var(--series-1)' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

// Chart + "view as table" toggle (accessibility relief for low-contrast series colors).
export function ChartCard({ title, children, table, actions }: { title: string; children: React.ReactNode; table: { columns: string[]; rows: any[][] }; actions?: React.ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card
      title={title}
      actions={
        <>
          {actions}
          <Button size="sm" variant="ghost" icon={asTable ? 'chart' : 'table'} onClick={() => setAsTable(!asTable)}>
            {asTable ? 'Chart' : 'Table'}
          </Button>
        </>
      }
    >
      {asTable ? (
        <div className="table-wrap" style={{ maxHeight: 260 }}>
          <table className="list">
            <thead>
              <tr>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => (
                <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : table.rows.length ? (
        children
      ) : (
        <div className="faint small" style={{ padding: 24, textAlign: 'center' }}>No data in this range</div>
      )}
    </Card>
  );
}
