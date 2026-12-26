// Realtime fan-out to SSE subscribers. In-process publishes go straight to subscribers; when the worker runs as a
// separate process it writes to realtime_events and the web process tails that table.
import { EventEmitter } from 'node:events';
import { all, one, run, now } from '../db/index.ts';

const bus = new EventEmitter();
bus.setMaxListeners(0);

let relayToDb = false;
export function enableDbRelay() {
  relayToDb = true;
}

export interface RealtimeEvent {
  channel: string; // e.g. table:tbl_x, run:wfr_x, notifications, credits
  type: string;
  data?: unknown;
}

export function publish(workspaceId: string, ev: RealtimeEvent) {
  if (relayToDb) {
    run('INSERT INTO realtime_events (workspace_id, channel, payload, created_at) VALUES (?,?,?,?)', workspaceId, ev.channel, ev, now());
    return;
  }
  bus.emit(workspaceId, ev);
}

export function subscribe(workspaceId: string, fn: (ev: RealtimeEvent) => void): () => void {
  bus.on(workspaceId, fn);
  return () => bus.off(workspaceId, fn);
}

// Web-process side of the relay: poll new rows and emit them on the local bus.
export function startDbRelayTail(intervalMs = 300) {
  let last = one<{ seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM realtime_events')?.seq ?? 0;
  const t = setInterval(() => {
    const rows = all<{ seq: number; workspace_id: string; payload: string }>('SELECT seq, workspace_id, payload FROM realtime_events WHERE seq > ? ORDER BY seq LIMIT 1000', last);
    for (const r of rows) {
      last = r.seq;
      try {
        bus.emit(r.workspace_id, JSON.parse(r.payload));
      } catch {
        /* skip malformed */
      }
    }
    if (rows.length) run('DELETE FROM realtime_events WHERE created_at < ?', new Date(Date.now() - 5 * 60_000).toISOString());
  }, intervalMs);
  t.unref();
  return () => clearInterval(t);
}
