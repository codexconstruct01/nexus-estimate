import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, CSI, type Drawing, type Estimate, type PagesInfo } from '../../api';
import { useAsync } from '../../useAsync';
import '../../schedules.css';

/** match: PDF text and OCR agree. differs: they do not. ocr: drawn lettering, the OCR models agree. unsure: they do not.
 *  blank: nothing drawn. ok: confirmed or typed by a person. */
type CellStatus = 'match' | 'differs' | 'ocr' | 'unsure' | 'blank' | 'ok';
type Box = [number, number, number, number];
interface Cell { v: string; s: CellStatus; alt: string[]; cs: number; rs: number; g: number; box: Box | null }
interface ScheduleInfo { id: number; drawing_id: number; page: number; box: Box; title: string; method: string; row_count: number; open_cells: number; created_at: string }
interface Schedule extends ScheduleInfo { columns: string[]; rows: Cell[][]; notes: string; cut: string[] }
interface Found { box: Box; rows: number; cols: number; title: string }

const OPEN: CellStatus[] = ['differs', 'ocr', 'unsure'];
const isOpen = (c: Cell) => OPEN.includes(c.s);
const WHY: Record<CellStatus, string> = {
  match: 'The PDF text and the picture agree',
  differs: 'The PDF text and the picture do not agree',
  ocr: 'Read from the picture only: the PDF has no text here',
  unsure: 'Read from the picture only, and the readings do not agree',
  blank: 'Nothing is drawn in this cell',
  ok: 'Confirmed by a person',
};
const img = (d: number, p: number, w: number, box?: Box) => `/api/schedules/image/${d}/${p}?w=${w}${box ? `&box=${box.join(',')}` : ''}`;

export default function SchedulesTab({ pid }: { pid: number }) {
  const drawings = useAsync(() => api<Drawing[]>(`/projects/${pid}/drawings`), [pid]);
  const names = useAsync(() => api<PagesInfo>(`/projects/${pid}/pages`), [pid]);
  const saved = useAsync(() => api<ScheduleInfo[]>(`/schedules/project/${pid}`), [pid]);
  const [open, setOpen] = useState<Schedule | null>(null);
  const [error, setError] = useState('');

  const sheet = useCallback((d: number, p: number) => {
    const n = names.data?.names.find((x) => x.drawing_id === d && x.page === p);
    return n && (n.sheet_number || n.title) ? `${n.sheet_number} ${n.title}`.trim() : `Page ${p}`;
  }, [names.data]);
  const show = async (id: number) => { try { setError(''); setOpen(await api<Schedule>(`/schedules/${id}`)); } catch (e) { setError((e as Error).message); } };
  const close = () => { setOpen(null); void saved.reload(); };

  if (saved.error) {
    return (
      <div className="error">
        The schedule reader is not answering ({saved.error}). Start the app with <code>npm run dev</code>, which also starts the reader,
        then <button className="btn sm" onClick={() => void saved.reload()}>Try again</button>
      </div>
    );
  }
  if (open) return <Review key={open.id} pid={pid} schedule={open} sheet={sheet(open.drawing_id, open.page)} onClose={close} />;

  return (
    <>
      {error && <div className="error">{error}</div>}
      {drawings.data?.length
        ? <Picker drawings={drawings.data} sheet={sheet} onRead={(s) => setOpen(s)} />
        : <div className="card empty">{drawings.data ? 'Upload a drawing on the Takeoff tab first.' : 'Loading…'}</div>}
      <h2 style={{ margin: '20px 0 8px' }}>Saved schedules</h2>
      <div className="card table-wrap">
        <table className="tbl">
          <thead><tr><th>Schedule</th><th>Sheet</th><th className="num">Rows</th><th>Check</th><th /></tr></thead>
          <tbody>
            {saved.data?.map((s) => (
              <tr key={s.id}>
                <td><button className="sch-link" onClick={() => void show(s.id)}>{s.title || 'Untitled schedule'}</button></td>
                <td>{sheet(s.drawing_id, s.page)}</td>
                <td className="num">{s.row_count}</td>
                <td>{s.open_cells ? <span className="badge warn">{s.open_cells} to check</span> : <span className="badge ok">Checked</span>}</td>
                <td className="num"><button className="btn sm danger" onClick={() => {
                  if (window.confirm(`Delete "${s.title || 'Untitled schedule'}"? Your corrections to it are lost.`)) {
                    void api(`/schedules/${s.id}`, { method: 'DELETE' }).then(saved.reload).catch((e: Error) => setError(e.message));
                  }
                }}>Delete</button></td>
              </tr>
            ))}
            {saved.data?.length === 0 && <tr><td colSpan={5} className="empty">None yet. Pick a sheet above and choose a schedule on it.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Picker({ drawings, sheet, onRead }: { drawings: Drawing[]; sheet: (d: number, p: number) => string; onRead: (s: Schedule) => void }) {
  const [did, setDid] = useState(drawings[0].id);
  const [page, setPage] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<{ a: [number, number]; b: [number, number] } | null>(null);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  const list = useAsync(() => api<{ count: number; pages: { page: number; titles: string[] }[] }>(`/schedules/pages/${did}`), [did]);
  const current = page ?? list.data?.pages[0]?.page ?? 1;
  const found = useAsync(() => (list.data ? api<{ size: [number, number]; tables: Found[] }>(`/schedules/find/${did}/${current}`) : Promise.resolve(null)), [did, current, !!list.data]);
  const svg = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setBusy((b) => (b ? b + 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [busy > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const read = async (box: Box) => {
    if (busy) return;
    setBusy(1); setError('');
    try { onRead(await api<Schedule>('/schedules/read', { method: 'POST', json: { drawing_id: did, page: current, box } })); } catch (e) { setError((e as Error).message); setBusy(0); }
  };
  const at = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect(); const [w, h] = found.data!.size;
    return [((e.clientX - r.left) / r.width) * w, ((e.clientY - r.top) / r.height) * h];
  };
  const rect = (d: { a: [number, number]; b: [number, number] }): Box => [Math.min(d.a[0], d.b[0]), Math.min(d.a[1], d.b[1]), Math.max(d.a[0], d.b[0]), Math.max(d.a[1], d.b[1])];
  const size = found.data?.size;

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <select aria-label="Drawing" value={did} onChange={(e) => { setDid(Number(e.target.value)); setPage(null); }} style={{ maxWidth: 340 }}>
          {drawings.map((d) => <option key={d.id} value={d.id}>{d.filename}</option>)}
        </select>
        <select aria-label="Sheet" value={current} onChange={(e) => setPage(Number(e.target.value))} style={{ maxWidth: 380 }}>
          {!!list.data?.pages.length && <optgroup label="Sheets with schedules">
            {list.data.pages.map((p) => <option key={`s${p.page}`} value={p.page}>{sheet(did, p.page)} · {p.titles.slice(0, 2).join(', ')}</option>)}
          </optgroup>}
          <optgroup label="Other sheets">
            {Array.from({ length: list.data?.count ?? 1 }, (_, i) => i + 1).filter((n) => !list.data?.pages.some((p) => p.page === n)).map((n) => <option key={n} value={n}>{sheet(did, n)}</option>)}
          </optgroup>
        </select>
        <span className="spacer" />
        <button className="btn sm" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z / 1.5))}>Zoom out</button>
        <button className="btn sm" disabled={zoom >= 5} onClick={() => setZoom((z) => Math.min(5, z * 1.5))}>Zoom in</button>
      </div>
      {(error || list.error || found.error) && <div className="error">{error || list.error || found.error}</div>}
      <div className="sch-pick">
        <div className="card sch-sheet">
          {size && !found.loading ? (
            <div style={{ position: 'relative', width: `${zoom * 100}%` }}>
              <img src={img(did, current, Math.min(4000, 1400 * zoom))} alt={sheet(did, current)} style={{ aspectRatio: `${size[0]} / ${size[1]}` }} draggable={false} />
              <svg ref={svg} viewBox={`0 0 ${size[0]} ${size[1]}`}
                onPointerDown={(e) => { if (e.button === 0 && !busy) { e.currentTarget.setPointerCapture(e.pointerId); const p = at(e); setDrag({ a: p, b: p }); } }}
                onPointerMove={(e) => { if (drag) setDrag({ ...drag, b: at(e) }); }}
                onPointerUp={(e) => {
                  if (!drag) return;
                  const b = rect({ ...drag, b: at(e) }); setDrag(null);
                  if (b[2] - b[0] > 30 && b[3] - b[1] > 20) { void read(b); return; }
                  const hit = found.data!.tables.find((t) => b[0] >= t.box[0] && b[0] <= t.box[2] && b[1] >= t.box[1] && b[1] <= t.box[3]);
                  if (hit) void read(hit.box);
                }}>
                {found.data!.tables.map((t, i) => <rect key={i} className="sch-found" x={t.box[0]} y={t.box[1]} width={t.box[2] - t.box[0]} height={t.box[3] - t.box[1]}><title>{t.title || 'Table'}</title></rect>)}
                {drag && (() => { const b = rect(drag); return <rect className="sch-drag" x={b[0]} y={b[1]} width={b[2] - b[0]} height={b[3] - b[1]} />; })()}
              </svg>
            </div>
          ) : <div className="empty">Looking for schedules on this sheet…</div>}
          {busy > 0 && <div className="sch-busy" role="status"><b>Reading every cell twice…</b><span>{busy}s. A large schedule can take a minute or two.</span></div>}
        </div>
        <div className="card">
          <div className="pane-head"><h3>On this sheet</h3></div>
          {found.data?.tables.map((t, i) => (
            <button key={i} className="sch-item" disabled={busy > 0} onClick={() => void read(t.box)}>
              <b>{t.title || 'Table'}</b><span className="small muted">{t.rows} × {t.cols} · Read</span>
            </button>
          ))}
          <p className="small muted" style={{ padding: '10px 12px', margin: 0 }}>
            {found.data?.tables.length ? 'Choose a schedule, or drag' : 'Drag'} a box around any schedule on the sheet, title included.
          </p>
        </div>
      </div>
    </>
  );
}

function Review({ pid, schedule, sheet, onClose }: { pid: number; schedule: Schedule; sheet: string; onClose: () => void }) {
  const [s, setS] = useState(schedule);
  const [sel, setSel] = useState<[number, number] | null>(() => nextOpen(schedule.rows, [0, -1]));
  const [text, setText] = useState('');
  const [state, setState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [push, setPush] = useState(false);
  const left = useMemo(() => s.rows.flat().filter(isOpen).length, [s.rows]);
  const filled = useMemo(() => s.rows.flat().filter((c) => c.s !== 'blank').length, [s.rows]);
  const ready = left === 0 && s.cut.length === 0 && s.rows.length > 0;
  const cell = sel ? s.rows[sel[0]][sel[1]] : null;
  const same = cell && sel && cell.g > 0 ? s.rows.flatMap((row, i) => row.filter((x, j) => x.g === cell.g && isOpen(x) && !(i === sel[0] && j === sel[1]))).length : 0;
  const input = useRef<HTMLTextAreaElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const latest = useRef<Schedule | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    setText(cell?.v ?? '');
    table.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (cell && isOpen(cell)) input.current?.focus({ preventScroll: true });
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (next: Schedule) => {
    setS(next); setState('saving');
    // One save at a time, always the newest state: quick checking does not pile up saves, and none lands out of order.
    latest.current = next;
    queue.current = queue.current.then(async () => {
      const now = latest.current;
      if (!now) return;
      latest.current = null;
      try {
        await api(`/schedules/${now.id}`, { method: 'PATCH', json: { title: now.title, columns: now.columns, rows: now.rows } });
        if (!latest.current) setState('saved');
      } catch { setState('error'); }
    });
  };
  /** Sets a cell, and every unchecked cell whose lettering is drawn exactly the same. */
  const setCell = (r: number, c: number, v: string) => {
    const g = s.rows[r][c].g;
    const rows = s.rows.map((row, i) => row.map((x, j) => ((i === r && j === c) || (g > 0 && x.g === g && isOpen(x)) ? { ...x, v, s: 'ok' as const, alt: [] } : x)));
    save({ ...s, rows });
    return rows;
  };
  const confirm = (v: string) => { if (sel) setSel(nextOpen(setCell(sel[0], sel[1], v), sel) ?? sel); };
  const promote = () => {
    save({ ...s, columns: s.rows[0].map((c, i) => c.v.replace(/\s+/g, ' ') || s.columns[i]), rows: s.rows.slice(1) });
    setSel(null);
  };
  const csv = () => {
    // A leading =, +, - or @ would run as a formula in Excel.
    const q = (v: string) => `"${(/^[=+\-@]/.test(v) && !/^[-+]?[\d.,]*$/.test(v) ? `'${v}` : v).replace(/\s*\n\s*/g, ' ').replace(/"/g, '""')}"`;
    const body = [s.columns, ...s.rows.map((r) => r.map((c) => c.v))].map((r) => r.map(q).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿', body], { type: 'text/csv' }));
    a.download = `${(s.title || 'schedule').replace(/[^\w -]+/g, '')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const pic: Box = cell?.box ? [cell.box[0] - 6, cell.box[1] - 5, cell.box[2] + 6, cell.box[3] + 5] : s.box;

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="btn" onClick={() => void queue.current.then(onClose)}>← Schedules</button>
        <input className="sch-title" aria-label="Schedule name" value={s.title} placeholder="Schedule name" onChange={(e) => setS({ ...s, title: e.target.value })} onBlur={() => save(s)} />
        <span className="muted">{sheet}</span>
        <span className="spacer" />
        <span className={`small ${state === 'error' ? 'sch-bad' : 'muted'}`} role="status">{state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving…' : 'Not saved. Is the app still running?'}</span>
        <button className="btn" onClick={csv} disabled={!ready} title={ready ? '' : 'Finish the checks first'}>Export CSV (Excel)</button>
        <button className="btn primary" onClick={() => setPush(true)} disabled={!ready} title={ready ? '' : 'Finish the checks first'}>Add to estimate</button>
      </div>
      {s.cut.length > 0 && (
        <div className="sch-sum cut">
          <span><b>The table may go on past your box</b> ({s.cut.join(', ')}). It was read from
            “{s.rows[0]?.[0]?.v}” to “{s.rows[s.rows.length - 1]?.[0]?.v}”. If rows or columns are missing, go back and draw a larger box.</span>
          <button className="btn sm" onClick={() => {
            setState('saving');
            queue.current = queue.current.then(() => api(`/schedules/${s.id}`, { method: 'PATCH', json: { cut_ok: true } }))
              .then(() => { setS((x) => ({ ...x, cut: [] })); setState('saved'); }, () => setState('error'));
          }}>Nothing is missing</button>
        </div>
      )}
      {s.rows.length > 0 && (
        <div className={`sch-sum ${left ? 'open' : 'done'}`}>
          {left > 0
            ? <><b>{left} of {filled} cells need your check.</b> {s.rows.flat().some((c) => c.s === 'match') ? 'The rest read the same from the PDF text and from the picture.' : 'This schedule is drawn as lines, so every value needs a look. Identical values are confirmed together.'}</>
            : <><b>Every cell is checked.</b> You can export it or add it to the estimate.</>}
        </div>
      )}
      {push && <PushDialog pid={pid} s={s} onClose={() => setPush(false)} />}
      <div className="sch-review">
        <div className="card table-wrap sch-table">
          {s.rows.length === 0 ? <pre className="sch-notes">{s.notes || 'Nothing could be read in that box.'}</pre> : (
            <table ref={table}>
              <thead><tr>{s.columns.map((c, i) => (
                <th key={i}><textarea rows={2} aria-label={`Column ${i + 1} name`} value={c} placeholder={`Column ${i + 1}`} title={c}
                  onChange={(e) => setS({ ...s, columns: s.columns.map((x, j) => (j === i ? e.target.value : x)) })} onBlur={() => save(s)} /></th>
              ))}</tr></thead>
              <tbody>{s.rows.map((row, r) => (
                <tr key={r}>{row.map((c, j) => (c.cs === 0 ? null : (
                  <td key={j} colSpan={c.cs} rowSpan={c.rs} className={`${c.s}${sel?.[0] === r && sel[1] === j ? ' sel' : ''}`} title={WHY[c.s]} onClick={() => setSel([r, j])}>{c.v}</td>
                )))}</tr>
              ))}</tbody>
            </table>
          )}
        </div>
        <div className="card sch-side">
          <img key={pic.join()} src={img(s.drawing_id, s.page, 900, pic)} alt={cell ? 'This cell on the sheet' : 'The schedule on the sheet'} />
          {cell && sel ? (
            <form onSubmit={(e) => { e.preventDefault(); confirm(text); }}>
              <div className="small muted">{[s.rows[sel[0]][0]?.v, s.columns[sel[1]]].filter(Boolean).join(' · ')}</div>
              <div className={isOpen(cell) ? 'sch-why' : 'small muted'}>{WHY[cell.s]}</div>
              {same > 0 && <div className="small">Also applies to {same} other {same === 1 ? 'cell' : 'cells'} drawn exactly the same.</div>}
              <textarea ref={input} aria-label="Cell value" rows={Math.min(6, Math.max(2, text.split('\n').length))} value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); confirm(text); } }} />
              {cell.alt.length > 0 && <div className="sch-alts"><span className="small muted">Read from the picture:</span>{cell.alt.map((a) => <button type="button" key={a} className="btn sm" onClick={() => setText(a)}>{a}</button>)}</div>}
              <div className="row">
                <button className="btn primary" type="submit">{text === cell.v ? 'Correct' : 'Save'}{left > 0 ? ', next' : ''}</button>
                <button className="btn" type="button" disabled={!left} onClick={() => setSel(nextOpen(s.rows, sel) ?? sel)}>Skip</button>
                <span className="small muted">Enter = {text === cell.v ? 'correct' : 'save'}</span>
              </div>
            </form>
          ) : <p className="small muted">Click a cell to see it on the sheet.</p>}
          {s.rows.length > 1 && s.columns.every((c) => !c) && <button className="btn sm" onClick={promote}>Use the first row as column names</button>}
          {s.notes && s.rows.length > 0 && <details><summary>Notes read from the sheet</summary><pre className="sch-notes">{s.notes}</pre></details>}
        </div>
      </div>
    </>
  );
}

/** The next cell to check after [r, c], wrapping around; null when none is left. */
function nextOpen(rows: Cell[][], [r, c]: [number, number]): [number, number] | null {
  const list = rows.flatMap((row, i) => row.flatMap((x, j) => (isOpen(x) ? [[i, j] as [number, number]] : [])));
  return list.find(([i, j]) => i > r || (i === r && j > c)) ?? list[0] ?? null;
}

const toNumber = (v: string) => { const m = v.replace(/,/g, '').match(/^\s*(\d+(?:\.\d+)?)\s*(?:EA|SF|LF|CY|SY)?\.?\s*$/i); return m ? Number(m[1]) : null; };

/** CSI division suggested from the schedule's name. */
const DIVISIONS: [RegExp, string][] = [
  [/PLUMB|WATER|DRAIN|PIPE/i, '22'], [/LIGHT|ELECTR|PANEL|FIXTURE|CABLE|CLOCK/i, '26'], [/FIRE ALARM/i, '26'], [/MECH|DUCT|FAN|AIR|LOUVER|VENT|HEAT|COOL|VANE/i, '23'],
  [/DOOR|WINDOW|HARDWARE|GLAZ/i, '08'], [/INSULATION/i, '07'], [/FINISH|PARTITION|CEILING/i, '09'], [/ACCESSOR/i, '10'],
];

function PushDialog({ pid, s, onClose }: { pid: number; s: Schedule; onClose: () => void }) {
  const guess = s.columns.findIndex((c) => /\b(QTY|QUANTITY|COUNT)\b/i.test(c));
  const [cols, setCols] = useState<number[]>([0, 1].filter((i) => i < s.columns.length && i !== guess));
  // A schedule of doors or rooms has one row per item. Most others list types, whose count is on the plans: start those at 0.
  const [qty, setQty] = useState(guess >= 0 ? guess : /\b(DOOR|OPENING|ROOM)\b/i.test(s.title) && !/TYPE/i.test(s.title) ? -1 : -2);
  const [unit, setUnit] = useState('EA');
  const [div, setDiv] = useState(() => DIVISIONS.find(([re]) => re.test(s.title))?.[1] ?? '01');
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [state, setState] = useState<{ busy?: boolean; done?: number; error?: string }>({});
  const lines = s.rows.map((r, i) => ({
    i, description: cols.map((c) => r[c].v.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join(' - '), qty: qty === -1 ? 1 : qty === -2 ? 0 : toNumber(r[qty].v),
  })).filter((l) => l.description);
  const use = lines.filter((l) => !skip.has(l.i));
  const bad = use.filter((l) => l.qty === null);

  const add = async () => {
    setState({ busy: true });
    let n = 0;
    try {
      for (const l of use) {
        await api<Estimate>(`/projects/${pid}/estimate/lines`, { method: 'POST', json: { division: div, description: l.description, qty: l.qty, unit, price_source: 'schedule' } });
        n += 1;
      }
      setState({ done: n });
    } catch (e) { setState({ error: `${(e as Error).message}. ${n} of ${use.length} lines were added; remove them on the Estimate tab before trying again.` }); }
  };

  return (
    <div className="card card-pad" style={{ marginBottom: 12 }}>
      <div className="row"><h2>Add to estimate</h2><span className="spacer" /><button className="btn sm" onClick={onClose}>Close</button></div>
      {state.done !== undefined ? <p>Added {state.done} lines to division {div}. Set their rates on the Estimate tab.</p> : (
        <>
          <p className="muted">Each row becomes one line. Prices start at $0.{qty === -2 && ' This schedule seems to list types, not counts, so quantities start at 0: count them on the plans.'}</p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="field">Division<select value={div} onChange={(e) => setDiv(e.target.value)}>{Object.entries(CSI).sort().map(([k, v]) => <option key={k} value={k}>{k} {v}</option>)}</select></label>
            <label className="field">Quantity<select value={qty} onChange={(e) => setQty(Number(e.target.value))}><option value={-2}>0, to fill in later</option><option value={-1}>1 for each row</option>{s.columns.map((c, i) => <option key={i} value={i}>{c || `Column ${i + 1}`}</option>)}</select></label>
            <label className="field">Unit<input value={unit} onChange={(e) => setUnit(e.target.value)} style={{ width: 70 }} /></label>
          </div>
          <div className="sch-cols"><span className="small muted">Description from:</span>{s.columns.map((c, i) => (
            <label key={i} className="small"><input type="checkbox" checked={cols.includes(i)} onChange={() => setCols((x) => (x.includes(i) ? x.filter((k) => k !== i) : [...x, i].sort((a, b) => a - b)))} /> {c || `Column ${i + 1}`}</label>
          ))}</div>
          <div className="table-wrap" style={{ maxHeight: 260 }}><table className="tbl"><tbody>{lines.map((l) => (
            <tr key={l.i} style={{ opacity: skip.has(l.i) ? 0.45 : 1 }}>
              <td style={{ width: 30 }}><input type="checkbox" aria-label={`Include ${l.description}`} checked={!skip.has(l.i)} onChange={() => setSkip((x) => { const n = new Set(x); if (!n.delete(l.i)) n.add(l.i); return n; })} /></td>
              <td>{l.description}</td><td className="num">{l.qty === null ? <span className="badge danger">not a number</span> : `${l.qty} ${unit}`}</td></tr>
          ))}</tbody></table></div>
          {state.error && <div className="error" style={{ marginTop: 10 }}>{state.error}</div>}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn primary" disabled={!use.length || bad.length > 0 || state.busy} onClick={() => void add()}>{state.busy ? 'Adding…' : `Add ${use.length} lines`}</button>
            {bad.length > 0 && <span className="small sch-bad">{bad.length} rows have no usable quantity. Untick them or pick another quantity.</span>}
          </div>
        </>
      )}
    </div>
  );
}
