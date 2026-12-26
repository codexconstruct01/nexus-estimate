// Global search index (SQLite FTS5) over workspace entities: tables, workbooks, workflows, agents, audiences,
// companies, people, campaigns, functions and knowledge docs. Powers the command palette.
import { all, run } from '../db/index.ts';

export function indexEntity(workspaceId: string, type: string, id: string, title: string, body = '', link = '') {
  run('DELETE FROM search_index WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?', workspaceId, type, id);
  run('INSERT INTO search_index (workspace_id, entity_type, entity_id, title, body, link) VALUES (?,?,?,?,?,?)', workspaceId, type, id, title ?? '', String(body ?? '').slice(0, 5000), link);
}

export function removeFromIndex(workspaceId: string, type: string, id: string) {
  run('DELETE FROM search_index WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?', workspaceId, type, id);
}

export function searchIndex(workspaceId: string, q: string, limit = 20) {
  const terms = q
    .replace(/["*():^]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((t) => `"${t}"*`)
    .join(' ');
  if (!terms) return [];
  return all<any>(
    `SELECT entity_type AS type, entity_id AS id, title, snippet(search_index, 4, '[', ']', '…', 12) AS snippet, link
     FROM search_index WHERE search_index MATCH ? AND workspace_id = ? ORDER BY rank LIMIT ?`,
    terms,
    workspaceId,
    limit,
  );
}
