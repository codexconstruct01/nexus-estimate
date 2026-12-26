import { useRef, useState, type ReactNode } from 'react';
import { useAsync } from '../useAsync';
import { del, desk, patch, post, type Mailbox } from './desk';
import { Cell, Dialog, useAction } from './ui';

/** The rows of one list of a project (or of the company, with project 0), and how they are saved. */
export function useRecords<T extends { id: number }>(pid: number, name: string) {
  // The rows as last saved or loaded. Set where the answer arrives, inside the queue, so an older load cannot undo a newer save.
  const latest = useRef(new Map<number, T>());
  const list = useAsync(async () => {
    const rows = await desk<T[]>(`/projects/${pid}/records/${name}`);
    latest.current = new Map(rows.map((r) => [r.id, r]));
    return rows;
  }, [pid]);
  const act = useAction();
  // Saves wait for each other; one that changes part of a list works from the row as the previous save left it.
  const save = (id: number, f: object | ((row: T) => object)) => void act.run(async () => {
    const body = typeof f === 'function' ? (f as (row: T) => object)(latest.current.get(id)!) : f;
    latest.current.set(id, await patch<T>(`/records/${name}/${id}`, body));
    await list.reload();
  });
  const add = (f: object = {}) => act.run(async () => { await post(`/projects/${pid}/records/${name}`, f); await list.reload(); });
  const remove = (id: number, what: string) => { if (confirm(`Delete ${what}?`)) void act.run(async () => { await del(`/records/${name}/${id}`); await list.reload(); }); };
  const attach = (id: number, f: File) => void act.run(async () => { const body = new FormData(); body.append('file', f); await desk(`/records/${name}/${id}/file`, { method: 'POST', body }); await list.reload(); return `${f.name} attached.`; });
  return { rows: list.data ?? [], loaded: !!list.data, reload: list.reload, act, save, add, remove, attach, view: list.error ? <div className="error">{list.error}</div> : act.view };
}
export const Pick = ({ value, options, onChange, label, disabled }: { value: string; options: readonly string[]; onChange: (v: string) => void; label: string; disabled?: boolean }) => <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} style={{ padding: 4 }}>{!options.includes(value) && <option>{value}</option>}{options.map((o) => <option key={o}>{o}</option>)}</select>;
export const DateCell = ({ value, onSave, label }: { value: string; onSave: (v: string) => void; label: string }) => <Cell type="date" value={value} label={label} onSave={onSave} />;
/** A text field that saves when you leave it, and only if it changed. */
export const Area = ({ value, onSave, label, rows = 3, placeholder }: { value: string; onSave: (v: string) => void; label: string; rows?: number; placeholder?: string }) => <textarea key={value} rows={rows} aria-label={label} placeholder={placeholder} defaultValue={value} onBlur={(e) => e.target.value !== value && onSave(e.target.value)} />;
export const Kill = ({ label, onClick }: { label: string; onClick: () => void }) => <button className="btn icon sm" aria-label={label} onClick={onClick}>×</button>;
export interface Attached { attachment_id: number; id: number; name: string; size: number; source: string }
export const Upload = ({ label, onFile, accept }: { label: string; onFile: (f: File) => void; accept?: string }) => <label className="btn sm">{label}<input type="file" hidden accept={accept} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} /></label>;
export const Files = ({ files, onFile, label = 'Attach' }: { files: Attached[]; onFile: (f: File) => void; label?: string }) => <>{files.map((f) => <a key={f.attachment_id} className="small" href={`/api/desk/files/${f.id}`} title={f.source ? `Sent by ${f.source}` : undefined} style={{ marginRight: 8 }}>{f.name}</a>)}<Upload label={label} onFile={onFile} /></>;

export interface Mail { to: string; subject?: string; body?: string }
/** The last look at an email before it goes: who gets it, what it says, and which mailbox it leaves from. */
export function SendDialog({ title, draft, fixed, note, send, onClose, onSent }: { title: string; draft: Mail | (() => Promise<Mail>); fixed?: ReactNode; note?: ReactNode; send: (m: Mail & { mailbox_id: number }) => Promise<{ test?: boolean; from?: string } | void>; onClose: () => void; onSent: (msg: string) => void }) {
  const first = useAsync(() => (typeof draft === 'function' ? draft() : Promise.resolve(draft)), []);
  const boxes = useAsync(() => desk<Mailbox[]>('/mailboxes'), []);
  const [edit, setEdit] = useState<Partial<Mail>>({});
  const [box, setBox] = useState(0);
  const act = useAction();
  const m = { to: '', ...first.data, ...edit };
  const live = (boxes.data ?? []).filter((b) => b.status === 'active').sort((a, b) => Number(a.provider === 'test') - Number(b.provider === 'test'));
  const from = live.find((b) => b.id === box) ?? live[0];
  const test = from?.provider === 'test';
  return (
    <Dialog title={title} onClose={onClose} footer={<><span className="small muted" style={{ flex: 1 }}>{test ? 'A test mailbox sends nothing to anyone.' : from ? 'This sends a real email.' : ''}</span><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!from || !m.to.trim() || act.busy} onClick={() => void act.run(async () => { const r = await send({ ...m, mailbox_id: from.id }); onSent(r?.test ? `Test only: nothing was sent to ${m.to}.` : `Sent to ${m.to}.`); })}>{act.busy ? 'Sending…' : test ? 'Run the test' : 'Send'}</button></>}>
      {act.view}{first.error && <div className="error">{first.error}</div>}
      {boxes.data && !live.length && <div className="dk-warn">No mailbox is ready. Connect one on the Mailboxes page first.</div>}
      <div className="dk-form" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <label className="field">To<input type="email" value={m.to} onChange={(e) => setEdit({ ...edit, to: e.target.value })} /></label>
        {live.length > 0 && <label className="field">From<select value={from?.id} onChange={(e) => setBox(Number(e.target.value))}>{live.map((b) => <option key={b.id} value={b.id}>{b.email}{b.provider === 'test' ? ' (test, sends nothing)' : ''}</option>)}</select></label>}
        {m.subject !== undefined && <label className="field">Subject<input value={m.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} /></label>}
        {m.body !== undefined && <label className="field">Text<textarea rows={11} value={m.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>}
        {fixed}{note && <p className="small muted" style={{ margin: 0 }}>{note}</p>}
      </div>
    </Dialog>
  );
}
/** Opens a page next to the app without giving it any hold on this one. */
export const openOut = (url: string) => { window.open(url, '_blank', 'noopener'); };
export const copy = async (text: string) => { await navigator.clipboard.writeText(text); return 'Link copied.'; };
