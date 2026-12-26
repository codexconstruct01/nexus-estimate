// Express helpers shared by the route modules.
export const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const bad = msg => new HttpError(400, msg);
export const notFound = (what = 'Not found') => new HttpError(404, what);

/** Throws 404 unless the row exists and belongs to the caller's workspace. */
export function owned(row, req, what) {
  if (!row || row.workspace_id !== req.ws) throw notFound(`${what || 'Item'} not found`);
  return row;
}

export const bool = v => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
export const pageArgs = q => ({ limit: Math.min(500, Number(q.limit) || 50), offset: Math.max(0, Number(q.offset) || 0) });
