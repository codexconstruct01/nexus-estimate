// Table view: the virtualized spreadsheet grid with inline editing, keyboard navigation, paste, selection,
// filters/sorts/saved views, realtime cell updates and run controls.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api, useEvents, fmtNum, download } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { UseRows } from './use-rows.tsx';
import { Button, Input, Icon, Menu, Badge, Spinner, ErrorBox, Loading, FilterBuilder, useAction, useConfirm, useToast, Seg, Select } from '../../ui.tsx';
import { ColumnDrawer, KIND_META } from './columns.tsx';
import { CellDrawer, RunDialog, ImportDialog, DedupeDialog, FindReplaceDialog, ScheduleDialog, WebhookDialog, RunsDrawer, SettingsDialog, FieldsDialog, ErrorsDialog } from './dialogs.tsx';

const ROW_H = 34;
const BLOCK = 200;
const RUNNABLE = new Set(['enrichment', 'waterfall', 'ai', 'agent', 'http', 'lookup', 'function', 'action', 'send_to_table']);

export interface Col {
  id: string;
  name: string;
  data_type: string;
  kind: string;
  config: any;
  width: number;
  hidden: number;
  pinned: number;
  auto_run: number;
  parent_column_id: string | null;
  position: number;
  validation: any;
}

function display(col: Col, v: any): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'object' && !Array.isArray(v)) {
    const k = col.config?.display_key;
    if (k && v[k] !== undefined && v[k] !== null) return typeof v[k] === 'object' ? JSON.stringify(v[k]) : String(v[k]);
    const first = Object.entries(v).find(([key, x]) => !key.startsWith('_') && x !== null && typeof x !== 'object');
    return first ? String(first[1]) : `${Object.keys(v).length} fields`;
  }
  if (Array.isArray(v)) return v.every((x) => typeof x !== 'object') ? v.join(', ') : `${v.length} items`;
  if (typeof v === 'boolean') return v ? '✓' : '';
  if (col.data_type === 'number' || col.data_type === 'currency') return typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 4 }) : String(v);
  if (col.data_type === 'date' && /^\d{4}-\d{2}-\d{2}T/.test(String(v))) return new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return String(v);
}

function CellState({ meta }: { meta: any }) {
  if (!meta?.s) return null;
  if (meta.s === 'queued') return <span className="cstate queued" title={meta.e ?? 'Queued'}><Icon name="clock" size={12} />{meta.e ? 'Retrying' : 'Queued'}</span>;
  if (meta.s === 'running') return <span className="cstate queued"><Spinner />Running</span>;
  if (meta.s === 'error') return <span className="cstate err" title={meta.e}><Icon name="warn" size={12} />{meta.code === 'provider_unavailable' ? 'Not connected' : meta.code === 'insufficient_credits' ? 'Out of credits' : 'Error'}</span>;
  if (meta.s === 'skipped') return <span className="cstate skipped" title="The run condition was not met; no credits were used">Condition not met</span>;
  if (meta.s === 'no_result') return <span className="cstate" title="The provider returned no data">No result</span>;
  if (meta.s === 'cancelled') return <span className="cstate">Cancelled</span>;
  return null;
}

export function TablePage() {
  const { id } = useParams();
  const tableId = String(id);
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { run } = useAction();
  const [table, setTable] = useState<any>(null);
  const [err, setErr] = useState<any>(null);
  const [total, setTotal] = useState(0);
  const blocks = useRef(new Map<number, any[]>());
  const loadingBlocks = useRef(new Set<number>());
  const [, force] = useState(0);
  const rerender = () => force((n) => n + 1);
  const [viewId, setViewId] = useState<string>('');
  const [filter, setFilter] = useState<any>({ op: 'and', rules: [] });
  const [sorts, setSorts] = useState<{ column_id: string; dir: 'asc' | 'desc' }[]>([]);
  const [search, setSearch] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [viewHidden, setViewHidden] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [using, setUsing] = useState(false);
  const [active, setActive] = useState<{ r: number; c: number } | null>(null);
  const [editing, setEditing] = useState<{ r: number; c: number; value: string } | null>(null);
  const [panel, setPanel] = useState<null | { kind: string; data?: any }>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLInputElement>(null);
  const qkey = JSON.stringify({ viewId, filter, sorts, search });

  const loadTable = useCallback(async () => {
    try {
      const t = await api.get(`/tables/${tableId}`);
      setTable(t);
      setRuns(t.active_runs ?? []);
      setErr(null);
      return t;
    } catch (e) {
      setErr(e);
    }
  }, [tableId]);

  const queryBody = useCallback((offset: number) => ({ filter: filter.rules.length ? filter : null, sorts, search: search || undefined, limit: BLOCK, offset }), [filter, sorts, search]);

  const fetchBlock = useCallback(
    async (b: number, replace = false) => {
      if (loadingBlocks.current.has(b) && !replace) return;
      loadingBlocks.current.add(b);
      try {
        const r = await api.post(`/tables/${tableId}/rows/query`, queryBody(b * BLOCK));
        blocks.current.set(b, r.rows);
        setTotal(r.total);
        rerender();
      } catch (e: any) {
        toast(e.message, 'err');
      } finally {
        loadingBlocks.current.delete(b);
      }
    },
    [tableId, queryBody],
  );

  const reloadRows = useCallback(() => {
    const keep = [...blocks.current.keys()];
    blocks.current.clear();
    (keep.length ? keep : [0]).forEach((b) => fetchBlock(b, true));
  }, [fetchBlock]);

  useEffect(() => {
    blocks.current.clear();
    loadTable();
  }, [tableId]);
  useEffect(() => {
    blocks.current.clear();
    fetchBlock(0, true);
    setSelected(new Set());
  }, [qkey, tableId]);

  const columns: Col[] = useMemo(() => {
    if (!table) return [];
    return [...table.columns].sort((a, b) => (b.pinned - a.pinned) || a.position - b.position).filter((c) => !c.hidden && !viewHidden.includes(c.id));
  }, [table, viewHidden]);

  const rowAt = (i: number) => blocks.current.get(Math.floor(i / BLOCK))?.[i % BLOCK];
  const locate = (rowId: string) => {
    for (const [b, rows] of blocks.current) {
      const j = rows.findIndex((r) => r.id === rowId);
      if (j >= 0) return { b, j };
    }
    return null;
  };

  // Realtime: patch rows in place; reload on structural changes.
  const pendingReload = useRef<any>(null);
  const softReload = () => {
    clearTimeout(pendingReload.current);
    pendingReload.current = setTimeout(reloadRows, 300);
  };
  useEvents([`table:${tableId}`], (type, p) => {
    if (type === 'row' && p.data) {
      const at = locate(p.data.id);
      if (at) {
        const rows = blocks.current.get(at.b)!;
        rows[at.j] = { ...rows[at.j], data: p.data.data, cells: p.data.cells };
        rerender();
      }
    } else if (type === 'cell_meta') {
      const ids: string[] | null = p.data?.rowIds ?? null;
      if (!ids) return softReload();
      let touched = false;
      for (const rid of ids) {
        const at = locate(rid);
        if (!at) continue;
        const rows = blocks.current.get(at.b)!;
        rows[at.j] = { ...rows[at.j], cells: { ...rows[at.j].cells, [p.data.columnId]: { ...(rows[at.j].cells[p.data.columnId] ?? {}), ...p.data.meta } } };
        touched = true;
      }
      if (touched) rerender();
    } else if (type === 'rows_added' || type === 'rows_deleted' || type === 'reload') softReload();
    else if (type === 'schema') loadTable();
    else if (type === 'run' && p.data) {
      setRuns((rs) => {
        const others = rs.filter((r) => r.id !== p.data.id);
        return p.data.status === 'running' ? [p.data, ...others] : others;
      });
      if (p.data.status === 'completed' && p.data.total >= 1) toast(`Run finished: ${p.data.done} done · ${p.data.failed} failed · ${p.data.skipped} skipped`);
    }
  });

  const virt = useVirtualizer({ count: total, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 12 });
  const items = virt.getVirtualItems();
  useEffect(() => {
    if (!items.length) return;
    const first = Math.floor(items[0].index / BLOCK);
    const last = Math.floor(items[items.length - 1].index / BLOCK);
    for (let b = first; b <= last; b++) if (!blocks.current.has(b)) fetchBlock(b);
  }, [items[0]?.index, items[items.length - 1]?.index, qkey]);

  // Column geometry (sticky row-number column + pinned columns).
  const NUM_W = 64;
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = NUM_W;
    for (const c of columns) {
      out.push(x);
      x += c.width;
    }
    return out;
  }, [columns]);
  const totalWidth = NUM_W + columns.reduce((s, c) => s + c.width, 0) + 120;

  const saveCell = async (r: number, c: number, value: any) => {
    const row = rowAt(r);
    const col = columns[c];
    if (!row || !col) return;
    try {
      const updated = await api.patch(`/tables/${tableId}/rows/${row.id}`, { values: { [col.id]: value } });
      const at = locate(row.id);
      if (at) {
        blocks.current.get(at.b)![at.j] = { ...row, data: updated.data, cells: updated.cells };
        rerender();
      }
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  const startEdit = (r: number, c: number, initial?: string) => {
    const col = columns[c];
    if (!can('editor') || !col || col.kind !== 'input') {
      if (col && col.kind !== 'input' && rowAt(r)) setPanel({ kind: 'cell', data: { row: rowAt(r), col } });
      return;
    }
    if (col.data_type === 'checkbox') {
      saveCell(r, c, !rowAt(r)?.data[col.id]);
      return;
    }
    const v = rowAt(r)?.data[col.id];
    setEditing({ r, c, value: initial ?? (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)) });
    setTimeout(() => editRef.current?.focus(), 0);
  };

  const commitEdit = async (move?: 'down' | 'right') => {
    if (!editing) return;
    const e = editing;
    setEditing(null);
    const prev = rowAt(e.r)?.data[columns[e.c]?.id];
    const prevStr = prev === null || prev === undefined ? '' : typeof prev === 'object' ? JSON.stringify(prev) : String(prev);
    if (e.value !== prevStr) await saveCell(e.r, e.c, e.value === '' ? null : e.value);
    if (move === 'down') setActive({ r: Math.min(total - 1, e.r + 1), c: e.c });
    if (move === 'right') setActive({ r: e.r, c: Math.min(columns.length - 1, e.c + 1) });
  };

  const addRows = async (n = 1) => {
    await run(async () => {
      await api.post(`/tables/${tableId}/rows`, { rows: Array.from({ length: n }, () => ({})) });
      const r = await api.post(`/tables/${tableId}/rows/query`, { ...queryBody(0), limit: 1 });
      setTotal(r.total);
      reloadRows();
      setTimeout(() => virt.scrollToIndex(r.total - 1), 100);
    });
  };

  // Paste TSV/CSV-ish text starting at the active cell; extra lines become new rows.
  const pasteAt = async (text: string) => {
    if (!active || !can('editor')) return;
    const lines = text.replace(/\r/g, '').split('\n').filter((l, i, a) => l.length || i < a.length - 1);
    if (!lines.length) return;
    const grid = lines.map((l) => l.split('\t'));
    const targets = columns.slice(active.c).filter((c) => c.kind === 'input');
    if (!targets.length) return toast('Paste into an input column', 'err');
    const existing: { id: string; values: Record<string, any> }[] = [];
    const extra: Record<string, any>[] = [];
    grid.forEach((cells, i) => {
      const values: Record<string, any> = {};
      cells.forEach((v, j) => {
        if (targets[j]) values[targets[j].id] = v.trim() === '' ? null : v.trim();
      });
      const row = rowAt(active.r + i);
      if (row) existing.push({ id: row.id, values });
      else extra.push(values);
    });
    await run(async () => {
      for (const e of existing) await api.patch(`/tables/${tableId}/rows/${e.id}`, { values: e.values });
      if (extra.length) await api.post(`/tables/${tableId}/rows`, { rows: extra });
      reloadRows();
    }, `Pasted ${grid.length} row${grid.length === 1 ? '' : 's'}`);
  };

  const undo = () => run(async () => { const r = await api.post(`/tables/${tableId}/undo`); toast(r.ok ? `Undid: ${r.label}` : r.message); });
  const redo = () => run(async () => { const r = await api.post(`/tables/${tableId}/redo`); toast(r.ok ? `Redid: ${r.label}` : r.message); });

  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (!active) return;
    const { r, c } = active;
    const go = (nr: number, nc: number) => {
      const rr = Math.max(0, Math.min(total - 1, nr));
      const cc = Math.max(0, Math.min(columns.length - 1, nc));
      setActive({ r: rr, c: cc });
      virt.scrollToIndex(rr);
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(r + 1, c); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(r - 1, c); }
    else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); go(r, c + 1); }
    else if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) { e.preventDefault(); go(r, c - 1); }
    else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(r, c); }
    else if (e.key === ' ' && rowAt(r)) { e.preventDefault(); setPanel({ kind: 'cell', data: { row: rowAt(r), col: columns[c] } }); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && columns[c]?.kind === 'input' && can('editor')) { e.preventDefault(); saveCell(r, c, null); }
    else if (mod && e.key.toLowerCase() === 'c') {
      const v = rowAt(r)?.data[columns[c]?.id];
      navigator.clipboard?.writeText(v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    } else if (e.key.length === 1 && !mod && columns[c]?.kind === 'input' && columns[c]?.data_type !== 'checkbox') startEdit(r, c, e.key);
  };

  const toggleRow = (rid: string, shift: boolean, index: number) => {
    setSelected((s) => {
      const n = new Set(s);
      if (shift && lastSel.current !== null) {
        const [a, b] = [Math.min(lastSel.current, index), Math.max(lastSel.current, index)];
        for (let i = a; i <= b; i++) {
          const rr = rowAt(i);
          if (rr) n.add(rr.id);
        }
      } else if (n.has(rid)) n.delete(rid);
      else n.add(rid);
      return n;
    });
    lastSel.current = index;
  };
  const lastSel = useRef<number | null>(null);

  const deleteSelected = async () => {
    if (!(await confirm({ title: `Delete ${selected.size} row${selected.size === 1 ? '' : 's'}?`, body: 'You can undo this from the table menu.', danger: true, confirmLabel: 'Delete' }))) return;
    run(async () => {
      await api.post(`/tables/${tableId}/rows/delete`, { row_ids: [...selected] });
      setSelected(new Set());
      reloadRows();
    }, 'Rows deleted');
  };

  const applyView = (vid: string) => {
    setViewId(vid);
    const v = table.views.find((x: any) => x.id === vid);
    const cfg = v?.config ?? {};
    setFilter(cfg.filter ?? { op: 'and', rules: [] });
    setSorts(cfg.sorts ?? []);
    setViewHidden(cfg.hidden ?? []);
    setSearch(cfg.search ?? '');
    setSearchDraft(cfg.search ?? '');
  };

  const saveView = async (asNew: boolean) => {
    const config = { filter: filter.rules.length ? filter : null, sorts, hidden: viewHidden, search };
    if (asNew || !viewId) {
      const name = prompt('View name');
      if (!name) return;
      const v = await api.post(`/tables/${tableId}/views`, { name, config });
      await loadTable();
      setViewId(v.id);
      toast('View saved');
    } else {
      const v = table.views.find((x: any) => x.id === viewId);
      await api.put(`/tables/${tableId}/views/${viewId}`, { name: v.name, config });
      await loadTable();
      toast('View updated');
    }
  };

  const fieldOptions = useMemo(() => {
    const cols = table?.columns ?? [];
    return [...cols.map((c: Col) => ({ value: c.id, label: c.name })), ...cols.filter((c: Col) => RUNNABLE.has(c.kind)).map((c: Col) => ({ value: `status:${c.id}`, label: `${c.name} (status)` })), { value: 'source', label: 'Row source' }, { value: 'created_at', label: 'Created at' }];
  }, [table]);

  if (err && !table) return <div className="page"><ErrorBox error={err} onRetry={loadTable} /></div>;
  if (!table) return <Loading />;

  const runnable = table.columns.filter((c: Col) => RUNNABLE.has(c.kind));
  const runProgress = runs[0];

  return (
    <div className="sheet-wrap">
      <div className="sheet-bar">
        <Button variant="ghost" size="sm" iconOnly icon="chevLeft" onClick={() => nav('/tables')} aria-label="Back to tables" />
        <div className="col" style={{ gap: 0, minWidth: 0 }}>
          <b className="ellipsis" style={{ maxWidth: 280 }}>{table.name}</b>
          <span className="tiny faint">{fmtNum(table.row_count)} rows · {table.columns.length} columns{table.settings?.auto_run === false ? ' · auto-run off' : ''}</span>
        </div>
        <div className="grow" />
        <select className="select sm" style={{ width: 150 }} value={viewId} onChange={(e) => applyView(e.target.value)} aria-label="View">
          <option value="">All rows</option>
          {table.views.filter((v: any) => !v.is_default).map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        <Input sm placeholder="Search rows" value={searchDraft} onChange={(e) => setSearchDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setSearch(searchDraft)} onBlur={() => setSearch(searchDraft)} style={{ width: 160 }} />
        <Button size="sm" icon="filter" onClick={() => setPanel({ kind: 'filter' })} variant={filter.rules.length ? 'primary' : undefined}>{filter.rules.length ? `${filter.rules.length} filter${filter.rules.length > 1 ? 's' : ''}` : 'Filter'}</Button>
        <Button size="sm" icon="sort" onClick={() => setPanel({ kind: 'sort' })} variant={sorts.length ? 'primary' : undefined}>{sorts.length ? `${sorts.length} sort` : 'Sort'}</Button>
        <Button size="sm" icon="eye" onClick={() => setPanel({ kind: 'columns' })}>Columns</Button>
        {(filter.rules.length > 0 || sorts.length > 0 || viewHidden.length > 0 || search) && can('editor') && (
          <Menu trigger={(o) => <Button size="sm" onClick={o}>Save view</Button>} items={[...(viewId ? [{ label: 'Update this view', onClick: () => saveView(false) }] : []), { label: 'Save as new view', onClick: () => saveView(true) }]} />
        )}
        {can('editor') && (
          <>
            <Button size="sm" variant="primary" icon="play" disabled={!runnable.length} onClick={() => setPanel({ kind: 'run', data: { columnIds: runnable.map((c: Col) => c.id), rowIds: selected.size ? [...selected] : null } })}>Run</Button>
            <Button size="sm" icon="plus" onClick={() => setPanel({ kind: 'column' })}>Column</Button>
          </>
        )}
        <Menu
          align="right"
          trigger={(o) => <Button size="sm" iconOnly icon="more" onClick={o} aria-label="Table menu" />}
          items={[
            ...(can('editor') ? [
              { label: 'Undo (Ctrl+Z)', icon: 'undo', onClick: undo },
              { label: 'Redo (Ctrl+Y)', icon: 'redo', onClick: redo },
              'sep' as const,
              { label: 'Add 10 rows', icon: 'plus', onClick: () => addRows(10) },
              { label: 'Import CSV / XLSX', icon: 'upload', onClick: () => setPanel({ kind: 'import' }) },
            ] : []),
            { label: 'Export CSV', icon: 'download', onClick: () => download(api.url(`/tables/${tableId}/export?format=csv${viewId ? `&view_id=${viewId}` : ''}`)) },
            { label: 'Export Excel (.xlsx)', icon: 'download', onClick: () => download(api.url(`/tables/${tableId}/export?format=xlsx${viewId ? `&view_id=${viewId}` : ''}`)) },
            ...(can('editor') ? [
              'sep' as const,
              { label: 'Find & replace', icon: 'search', onClick: () => setPanel({ kind: 'findreplace' }) },
              { label: 'Remove duplicates', icon: 'layers', onClick: () => setPanel({ kind: 'dedupe' }) },
              { label: 'Schedule runs', icon: 'clock', onClick: () => setPanel({ kind: 'schedule' }) },
              { label: 'Webhook source', icon: 'link', onClick: () => setPanel({ kind: 'webhook' }) },
              { label: 'Table settings', icon: 'gear', onClick: () => setPanel({ kind: 'settings' }) },
            ] : []),
            { label: 'Run history', icon: 'history', onClick: () => setPanel({ kind: 'runs' }) },
          ]}
        />
      </div>
      {using && <UseRows tableId={tableId} columns={table.columns} rowIds={[...selected]} onClose={() => setUsing(false)} />}
      {(runProgress || selected.size > 0) && (
        <div className="sheet-bar" style={{ paddingTop: 6, paddingBottom: 6 }}>
          {runProgress && (
            <div className="row grow" style={{ minWidth: 220 }}>
              <Spinner />
              <span className="small">Running {runProgress.done + runProgress.failed + runProgress.skipped}/{runProgress.total} cells{runProgress.failed ? ` · ${runProgress.failed} failed` : ''}</span>
              <div className="progress grow" style={{ maxWidth: 260 }}><div style={{ width: `${runProgress.total ? ((runProgress.done + runProgress.failed + runProgress.skipped) / runProgress.total) * 100 : 0}%` }} /></div>
              {can('editor') && <Button size="sm" icon="stop" onClick={() => run(() => api.post(`/runs/${runProgress.id}/cancel`).then(() => setRuns((r) => r.slice(1))), 'Run cancelled')}>Stop</Button>}
            </div>
          )}
          {selected.size > 0 && (
            <div className="row">
              <Badge tone="accent">{selected.size} selected</Badge>
              {can('editor') && runnable.length > 0 && <Button size="sm" icon="play" onClick={() => setPanel({ kind: 'run', data: { columnIds: runnable.map((c: Col) => c.id), rowIds: [...selected] } })}>Run on selected</Button>}
              {can('editor') && <Button size="sm" variant="primary" icon="send" onClick={() => setUsing(true)}>Use these rows</Button>}
          {can('editor') && <Button size="sm" variant="danger" icon="trash" onClick={deleteSelected}>Delete</Button>}
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
            </div>
          )}
        </div>
      )}
      <div className="sheet" ref={scrollRef} tabIndex={0} onKeyDown={onKey} onPaste={(e) => { if (!editing) { e.preventDefault(); pasteAt(e.clipboardData.getData('text')); } }} aria-label={`${table.name} grid`} role="grid">
        <div style={{ width: totalWidth, minHeight: '100%' }}>
          <div className="hrow" role="row">
            <div className="hcell sticky" style={{ width: NUM_W }}>
              <input type="checkbox" aria-label="Select all loaded rows" checked={selected.size > 0 && selected.size >= Math.min(total, BLOCK)} onChange={(e) => setSelected(e.target.checked ? new Set((blocks.current.get(0) ?? []).map((r) => r.id)) : new Set())} />
            </div>
            {columns.map((c, ci) => (
              <HeaderCell
                key={c.id}
                col={c}
                left={c.pinned ? lefts[ci] : undefined}
                canEdit={can('editor')}
                sortDir={sorts.find((s) => s.column_id === c.id)?.dir}
                onResize={(w) => {
                  setTable((t: any) => ({ ...t, columns: t.columns.map((x: Col) => (x.id === c.id ? { ...x, width: w } : x)) }));
                }}
                onResizeEnd={(w) => api.patch(`/tables/${tableId}/columns/${c.id}`, { width: w }).catch(() => {})}
                onAction={(a) => {
                  if (a === 'edit') setPanel({ kind: 'column', data: c });
                  if (a === 'run') setPanel({ kind: 'run', data: { columnIds: [c.id], rowIds: selected.size ? [...selected] : null } });
                  if (a === 'sort_asc') setSorts([{ column_id: c.id, dir: 'asc' }]);
                  if (a === 'sort_desc') setSorts([{ column_id: c.id, dir: 'desc' }]);
                  if (a === 'hide') setViewHidden((h) => [...h, c.id]);
                  if (a === 'pin') api.patch(`/tables/${tableId}/columns/${c.id}`, { pinned: !c.pinned }).then(loadTable);
                  if (a === 'fields') setPanel({ kind: 'fields', data: c });
                  if (a === 'errors') setPanel({ kind: 'errors', data: c });
                  if (a === 'filter') { setFilter({ op: 'and', rules: [...filter.rules, { field: c.id, cmp: 'not_empty' }] }); setPanel({ kind: 'filter' }); }
                  if (a === 'left' || a === 'right') {
                    const order = [...table.columns].sort((x: Col, y: Col) => x.position - y.position).map((x: Col) => x.id);
                    const i = order.indexOf(c.id);
                    const j = a === 'left' ? i - 1 : i + 1;
                    if (j < 0 || j >= order.length) return;
                    [order[i], order[j]] = [order[j], order[i]];
                    api.post(`/tables/${tableId}/columns/reorder`, { order }).then(loadTable);
                  }
                  if (a === 'delete') confirm({ title: `Delete column "${c.name}"?`, body: 'Its values in every row are removed.', danger: true, confirmLabel: 'Delete' }).then((ok) => ok && run(() => api.del(`/tables/${tableId}/columns/${c.id}`).then(loadTable).then(reloadRows), 'Column deleted'));
                }}
              />
            ))}
            {can('editor') && <div className="add-col" onClick={() => setPanel({ kind: 'column' })} role="button"><Icon name="plus" size={14} />Add column</div>}
          </div>
          <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
            {items.map((vi) => {
              const row = rowAt(vi.index);
              return (
                <div key={vi.key} className={`drow ${row && selected.has(row.id) ? 'selected' : ''}`} style={{ top: vi.start, height: ROW_H, width: totalWidth }} role="row">
                  <div className="cell rownum sticky" style={{ width: NUM_W }}>
                    {row ? (
                      <>
                        <input type="checkbox" checked={selected.has(row.id)} onChange={(e) => toggleRow(row.id, (e.nativeEvent as MouseEvent).shiftKey, vi.index)} aria-label={`Select row ${vi.index + 1}`} />
                        <span>{vi.index + 1}</span>
                      </>
                    ) : (
                      <span className="skeleton" style={{ width: 30, height: 10 }} />
                    )}
                  </div>
                  {columns.map((c, ci) => {
                    const isActive = active?.r === vi.index && active?.c === ci;
                    const isEditing = editing?.r === vi.index && editing?.c === ci;
                    const v = row?.data[c.id];
                    const meta = row?.cells[c.id];
                    const text = row ? display(c, v) : '';
                    return (
                      <div
                        key={c.id}
                        className={`cell ${isActive ? 'active' : ''} ${c.data_type === 'number' || c.data_type === 'currency' ? 'num' : ''} ${c.pinned ? 'sticky' : ''}`}
                        style={{ width: c.width, left: c.pinned ? lefts[ci] : undefined }}
                        onClick={() => setActive({ r: vi.index, c: ci })}
                        onDoubleClick={() => startEdit(vi.index, ci)}
                        role="gridcell"
                        title={meta?.e ? meta.e : text.length > 30 ? text : undefined}
                      >
                        {!row ? (
                          <span className="skeleton" style={{ width: '60%', height: 10 }} />
                        ) : isEditing ? (
                          <input
                            ref={editRef}
                            className="edit"
                            value={editing!.value}
                            onChange={(e) => setEditing({ ...editing!, value: e.target.value })}
                            onBlur={() => commitEdit()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') { e.preventDefault(); commitEdit('down'); scrollRef.current?.focus(); }
                              if (e.key === 'Tab') { e.preventDefault(); commitEdit('right'); scrollRef.current?.focus(); }
                              if (e.key === 'Escape') { setEditing(null); scrollRef.current?.focus(); }
                              e.stopPropagation();
                            }}
                          />
                        ) : (
                          <>
                            {meta?.stale && <span className="dot warn" title="Configuration changed since this ran; re-run to refresh" />}
                            {meta?.s && meta.s !== 'success' ? <CellState meta={meta} /> : c.data_type === 'url' && text && /^(https?:\/\/|[\w-]+\.[\w.]+)/.test(text) ? <a className="v" href={/^https?:/.test(text) ? text : `https://${text}`} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>{text}</a> : <span className="v">{text}</span>}
                            {RUNNABLE.has(c.kind) && (v !== null && v !== undefined || meta?.s) && (
                              <button className="btn ghost sm icon" style={{ marginLeft: 'auto', width: 20, height: 20 }} onClick={(e) => { e.stopPropagation(); setPanel({ kind: 'cell', data: { row, col: c } }); }} aria-label="Open cell details"><Icon name="chevRight" size={12} /></button>
                            )}
                            {RUNNABLE.has(c.kind) && !meta?.s && (v === null || v === undefined) && can('editor') && (
                              <button className="btn ghost sm icon" style={{ marginLeft: 'auto', width: 20, height: 20 }} title="Run this cell" onClick={(e) => { e.stopPropagation(); run(() => api.post(`/tables/${tableId}/runs`, { column_ids: [c.id], scope: { type: 'rows', row_ids: [row.id], force: true }, confirm: true })); }} aria-label="Run this cell"><Icon name="play" size={11} /></button>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          {can('editor') && (
            <div className="row" style={{ padding: '6px 8px', position: 'sticky', left: 0 }}>
              <Button size="sm" variant="ghost" icon="plus" onClick={() => addRows(1)}>New row</Button>
              {total === 0 && <span className="small faint">Empty table — add rows, paste data (Ctrl+V into a cell), import a file or send results from Find leads.</span>}
            </div>
          )}
        </div>
      </div>

      {panel?.kind === 'column' && <ColumnDrawer table={table} column={panel.data} onClose={() => setPanel(null)} onSaved={async (c, runNow) => { await loadTable(); reloadRows(); setPanel(runNow ? { kind: 'run', data: { columnIds: [c.id], rowIds: null } } : null); }} />}
      {panel?.kind === 'cell' && <CellDrawer table={table} row={panel.data.row} col={panel.data.col} onClose={() => setPanel(null)} />}
      {panel?.kind === 'run' && <RunDialog table={table} columnIds={panel.data.columnIds} rowIds={panel.data.rowIds} filter={filter.rules.length ? filter : null} onClose={() => setPanel(null)} onStarted={(r) => { if (r.total) setRuns((rs) => [r, ...rs]); setPanel(null); }} />}
      {panel?.kind === 'import' && <ImportDialog table={table} onClose={() => setPanel(null)} onDone={() => { loadTable(); reloadRows(); }} />}
      {panel?.kind === 'dedupe' && <DedupeDialog table={table} onClose={() => setPanel(null)} onDone={reloadRows} />}
      {panel?.kind === 'findreplace' && <FindReplaceDialog table={table} onClose={() => setPanel(null)} onDone={reloadRows} />}
      {panel?.kind === 'schedule' && <ScheduleDialog table={table} onClose={() => setPanel(null)} onDone={loadTable} />}
      {panel?.kind === 'webhook' && <WebhookDialog table={table} onClose={() => setPanel(null)} onDone={loadTable} />}
      {panel?.kind === 'runs' && <RunsDrawer table={table} onClose={() => setPanel(null)} />}
      {panel?.kind === 'settings' && <SettingsDialog table={table} onClose={() => setPanel(null)} onDone={loadTable} />}
      {panel?.kind === 'fields' && <FieldsDialog table={table} col={panel.data} sample={(blocks.current.get(0) ?? []).map((r) => r.data[panel.data.id]).find((v) => v && typeof v === 'object')} onClose={() => setPanel(null)} onDone={() => { loadTable(); reloadRows(); }} />}
      {panel?.kind === 'errors' && <ErrorsDialog table={table} col={panel.data} onClose={() => setPanel(null)} onRetry={(ids) => setPanel({ kind: 'run', data: { columnIds: [panel.data.id], rowIds: ids } })} />}
      {panel?.kind === 'filter' && (
        <Popover title="Filter rows" onClose={() => setPanel(null)}>
          <FilterBuilder value={filter} onChange={setFilter} fields={fieldOptions} />
          <div className="row"><Button size="sm" onClick={() => setFilter({ op: 'and', rules: [] })}>Clear</Button><Button size="sm" variant="primary" onClick={() => setPanel(null)}>Done</Button></div>
        </Popover>
      )}
      {panel?.kind === 'sort' && (
        <Popover title="Sort rows" onClose={() => setPanel(null)}>
          {sorts.map((s, i) => (
            <div key={i} className="row">
              <Select sm value={s.column_id} onChange={(e) => setSorts(sorts.map((x, j) => (j === i ? { ...x, column_id: e.target.value } : x)))} options={table.columns.map((c: Col) => ({ value: c.id, label: c.name }))} />
              <Seg value={s.dir} onChange={(d) => setSorts(sorts.map((x, j) => (j === i ? { ...x, dir: d } : x)))} options={[{ value: 'asc', label: 'A→Z' }, { value: 'desc', label: 'Z→A' }]} />
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setSorts(sorts.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className="row"><Button size="sm" icon="plus" onClick={() => setSorts([...sorts, { column_id: table.columns[0]?.id, dir: 'asc' }])}>Add sort</Button><Button size="sm" variant="primary" onClick={() => setPanel(null)}>Done</Button></div>
        </Popover>
      )}
      {panel?.kind === 'columns' && (
        <Popover title="Columns" onClose={() => setPanel(null)}>
          <div className="col" style={{ gap: 4, maxHeight: 360, overflow: 'auto' }}>
            {[...table.columns].sort((a: Col, b: Col) => a.position - b.position).map((c: Col) => (
              <label key={c.id} className="check" title={c.hidden ? 'Hidden for everyone' : undefined}>
                <input type="checkbox" checked={!c.hidden && !viewHidden.includes(c.id)} onChange={(e) => {
                  if (c.hidden && e.target.checked) api.patch(`/tables/${tableId}/columns/${c.id}`, { hidden: false }).then(loadTable);
                  else setViewHidden((h) => (e.target.checked ? h.filter((x) => x !== c.id) : [...h, c.id]));
                }} />
                <span className={`kind kind-${c.kind}`} style={{ width: 16, height: 16, borderRadius: 4, display: 'inline-grid', placeItems: 'center', fontSize: 9 }}>{KIND_META[c.kind]?.short}</span>
                {c.name}
              </label>
            ))}
          </div>
          <div className="row"><Button size="sm" onClick={() => setViewHidden([])}>Show all</Button><Button size="sm" variant="primary" onClick={() => setPanel(null)}>Done</Button></div>
        </Popover>
      )}
    </div>
  );
}

function Popover({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="backdrop" style={{ background: 'transparent', placeItems: 'start end', paddingTop: 100 }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card pad col" style={{ width: 'min(640px, 100%)', boxShadow: 'var(--shadow-lg)', gap: 10 }}>
        <div className="row between"><h3>{title}</h3><Button size="sm" variant="ghost" iconOnly icon="x" onClick={onClose} /></div>
        {children}
      </div>
    </div>
  );
}

function HeaderCell({ col, left, onAction, onResize, onResizeEnd, canEdit, sortDir }: { col: Col; left?: number; onAction: (a: string) => void; onResize: (w: number) => void; onResizeEnd: (w: number) => void; canEdit: boolean; sortDir?: string }) {
  const meta = KIND_META[col.kind] ?? KIND_META.input;
  const startX = useRef(0);
  const startW = useRef(0);
  const onDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    startX.current = e.clientX;
    startW.current = col.width;
    let w = col.width;
    const move = (ev: MouseEvent) => {
      w = Math.max(70, Math.min(900, startW.current + ev.clientX - startX.current));
      onResize(w);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      onResizeEnd(w);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const runnable = RUNNABLE.has(col.kind);
  return (
    <Menu
      trigger={(open) => (
        <div className={`hcell ${left !== undefined ? 'sticky' : ''}`} style={{ width: col.width, left }} onClick={open} title={`${col.name} · ${meta.label}${col.auto_run && runnable ? ' · auto-runs' : ''}`} role="columnheader">
          <span className={`kind kind-${col.kind}`}>{meta.short}</span>
          <span className="ellipsis grow">{col.name}</span>
          {sortDir && <Icon name="sort" size={12} />}
          {runnable && col.auto_run ? <Icon name="bolt" size={12} style={{ color: 'var(--accent)' }} /> : null}
          <span className="resize" onMouseDown={onDown} onClick={(e) => e.stopPropagation()} />
        </div>
      )}
      items={[
        ...(canEdit ? [{ label: 'Edit column', icon: 'edit', onClick: () => onAction('edit') }] : []),
        ...(canEdit && runnable ? [{ label: 'Run column…', icon: 'play', onClick: () => onAction('run') }, { label: 'Add result fields as columns', icon: 'layers', onClick: () => onAction('fields') }, { label: 'View errors', icon: 'warn', onClick: () => onAction('errors') }] : []),
        'sep' as const,
        { label: 'Sort A → Z', icon: 'sort', onClick: () => onAction('sort_asc') },
        { label: 'Sort Z → A', icon: 'sort', onClick: () => onAction('sort_desc') },
        { label: 'Filter on this column', icon: 'filter', onClick: () => onAction('filter') },
        { label: 'Hide in this view', icon: 'eyeOff', onClick: () => onAction('hide') },
        ...(canEdit ? [
          { label: col.pinned ? 'Unpin' : 'Pin to left', icon: 'sidebar', onClick: () => onAction('pin') },
          { label: 'Move left', icon: 'chevLeft', onClick: () => onAction('left') },
          { label: 'Move right', icon: 'chevRight', onClick: () => onAction('right') },
          'sep' as const,
          { label: 'Delete column', icon: 'trash', danger: true, onClick: () => onAction('delete') },
        ] : []),
      ]}
    />
  );
}
