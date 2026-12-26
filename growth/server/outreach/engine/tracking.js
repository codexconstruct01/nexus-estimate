import { one, run, nowIso } from '../db.js';
import { recordEvent } from '../lib/events.js';

export function recordOpen(trackingId) {
  const m = one('SELECT * FROM ul_messages WHERE tracking_id = ?', trackingId);
  if (!m) return;
  run('UPDATE ul_messages SET open_count = open_count + 1, opened_at = COALESCE(opened_at, ?) WHERE id = ?', nowIso(), m.id);
  if (!m.opened_at) recordEvent({ workspace_id: m.workspace_id, campaign_id: m.campaign_id, lead_id: m.lead_id, message_id: m.id, type: 'open' });
}

export function recordClick(trackingId, url) {
  const m = one('SELECT * FROM ul_messages WHERE tracking_id = ?', trackingId);
  if (!m) return;
  run('UPDATE ul_messages SET click_count = click_count + 1, clicked_at = COALESCE(clicked_at, ?) WHERE id = ?', nowIso(), m.id);
  if (!m.clicked_at) recordEvent({ workspace_id: m.workspace_id, campaign_id: m.campaign_id, lead_id: m.lead_id, message_id: m.id, type: 'click', meta: { url } });
}
