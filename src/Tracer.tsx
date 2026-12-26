import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api';
import { Icon } from './takeoff/icons';
import './tracer.css';

/** Tracer is the app's AI takeoff assistant: Claude marking through the Tracer MCP server (mcp/nexus_mcp.py). */
export interface AiStatus {
  project_id: number;
  agent: string;
  state: 'working' | 'done';
  message: string;
  drawing_id: number | null;
  page: number | null;
  sheet: string;
  marks_added: number;
  /** Increases with every update the assistant sends (any project). */
  seq: number;
  started_at: number;
  updated_at: number;
  project_name: string;
  /** Milliseconds since the last update, on the server's clock. */
  age_ms: number;
}

/** Polls what Tracer is doing (every 2 s while the tab is visible). */
export function useAiStatus(intervalMs = 2000) {
  const [list, setList] = useState<{ items: AiStatus[]; at: number }>({ items: [], at: 0 });
  useEffect(() => {
    let alive = true;
    const tick = () => {
      if (document.hidden) return;
      api<AiStatus[]>('/ai/status')
        .then((items) => { if (alive) setList({ items: Array.isArray(items) ? items : [], at: Date.now() }); })
        .catch(() => { if (alive) setList((l) => (l.items.length ? { items: [], at: Date.now() } : l)); });
    };
    tick();
    const t = setInterval(tick, intervalMs);
    const vis = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', vis);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [intervalMs]);
  return list;
}

const elapsed = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};

function TracerGlyph() {
  return <Icon name="tracer" size={16} className="tracer-glyph" />;
}

interface Props {
  statuses: { items: AiStatus[]; at: number };
  /** Inside a project's takeoff: that project's status gets Show sheet / Follow buttons. */
  projectId?: number;
  onShow?(drawingId: number, page: number): void;
  follow?: boolean;
  onFollow?(on: boolean): void;
  /** Sits under the takeoff top bar instead of at the top of the window. */
  placement?: 'top' | 'below-bar';
}

/** "Tracer is marking…" notification shown above the app while the AI assistant works. */
export function TracerBanner({ statuses, projectId, onShow, follow, onFollow, placement = 'top' }: Props) {
  const [now, setNow] = useState(Date.now());
  // Closed banners stay closed until Tracer starts a new run on that project.
  const [closed, setClosed] = useState<Record<number, number>>({});
  const live = statuses.items.some((s) => s.state === 'working');
  useEffect(() => {
    if (!statuses.items.length) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [statuses.items.length]);

  const shown = statuses.items
    .filter((s) => closed[s.project_id] !== s.started_at)
    // The project open here first.
    .sort((a, b) => Number(b.project_id === projectId) - Number(a.project_id === projectId));
  if (!shown.length) return null;

  return (
    <div className={`tracer-stack ${placement}`} role="status" aria-live="polite">
      {shown.slice(0, 3).map((s) => {
        const working = s.state === 'working';
        const here = s.project_id === projectId;
        const since = s.updated_at - s.started_at + s.age_ms + (now - statuses.at);
        const where = s.sheet || (s.page ? `Page ${s.page}` : '');
        return (
          <div key={s.project_id} className={`tracer-banner ${working ? 'working' : 'done'}`}>
            <span className="tracer-dot" aria-hidden>{working ? null : '✓'}</span>
            <TracerGlyph />
            <span className="tracer-title">
              <b>{s.agent || 'Tracer'}</b> {working ? 'is marking' : 'finished marking'}
            </span>
            {!here && s.project_name && <span className="tracer-chip" title={s.project_name}>{s.project_name}</span>}
            {where && <span className="tracer-chip sheet" title={where}>{where}</span>}
            {s.message && <span className="tracer-msg" title={s.message}>{s.message}</span>}
            <span className="tracer-meta">
              {s.marks_added > 0 && <span>{s.marks_added} mark{s.marks_added === 1 ? '' : 's'}</span>}
              {working && <span>{elapsed(since)}</span>}
            </span>
            {here && onShow && s.drawing_id && s.page ? (
              <button className="tracer-btn" onClick={() => onShow(s.drawing_id!, s.page!)} title="Open the sheet Tracer is on">Show sheet</button>
            ) : null}
            {here && onFollow && working ? (
              <button className={`tracer-btn${follow ? ' on' : ''}`} onClick={() => onFollow(!follow)}
                title="Keep this view on whatever sheet Tracer is working on">{follow ? 'Following' : 'Follow'}</button>
            ) : null}
            {!here && (
              <Link className="tracer-btn" to={`/projects/${s.project_id}/takeoff`} title="Open this project's takeoff to watch">Watch</Link>
            )}
            <button className="tracer-x" onClick={() => setClosed((c) => ({ ...c, [s.project_id]: s.started_at }))} title="Hide" aria-label="Hide">×</button>
          </div>
        );
      })}
      {live && <span className="tracer-sr">Tracer, the AI assistant, is marking.</span>}
    </div>
  );
}

/**
 * Takeoff-side wiring: calls `onChange` whenever Tracer reports progress on this project (so marks and labels
 * reload at once instead of on the next poll), and `onGoTo` with its sheet while following.
 */
export function useTracerSync(statuses: { items: AiStatus[] }, pid: number, follow: boolean,
  onChange: () => void, onGoTo: (drawingId: number, page: number) => void) {
  const mine = statuses.items.find((s) => s.project_id === pid);
  const lastSeq = useRef<number | null>(null);
  const cb = useRef({ onChange, onGoTo });
  cb.current = { onChange, onGoTo };
  useEffect(() => {
    if (!mine) return;
    if (lastSeq.current !== null && lastSeq.current !== mine.seq) cb.current.onChange();
    lastSeq.current = mine.seq;
  }, [mine?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (follow && mine && mine.state === 'working' && mine.drawing_id && mine.page) cb.current.onGoTo(mine.drawing_id, mine.page);
  }, [follow, mine?.drawing_id, mine?.page, mine?.state]); // eslint-disable-line react-hooks/exhaustive-deps
}
