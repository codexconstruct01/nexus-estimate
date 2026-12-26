// Event log + outbound webhooks. Every tracked action goes through recordEvent.
import { all, insert, json } from '../db.js';
import { hmac } from './security.js';

export const WEBHOOK_EVENTS = ['email.sent', 'email.opened', 'email.clicked', 'email.replied', 'email.bounced',
  'lead.unsubscribed', 'lead.category_updated', 'campaign.completed', 'deal.stage_changed', 'call.completed'];

export function recordEvent({ workspace_id, campaign_id = null, lead_id = null, message_id = null, type, meta = {} }) {
  insert('ul_events', { workspace_id, campaign_id, lead_id, message_id, type, meta: JSON.stringify(meta) });
  const hookType = { sent: 'email.sent', open: 'email.opened', click: 'email.clicked', reply: 'email.replied',
    bounce: 'email.bounced', unsubscribe: 'lead.unsubscribed' }[type] || type;
  dispatch(workspace_id, hookType, { campaign_id, lead_id, message_id, ...meta }).catch(() => {});
}

export async function dispatch(workspaceId, event, data) {
  const hooks = all('SELECT * FROM ul_webhooks WHERE workspace_id = ? AND active = 1', workspaceId)
    .filter(h => { const ev = json(h.events, ['*']); return ev.includes('*') || ev.includes(event); });
  await Promise.all(hooks.map(async h => {
    const body = JSON.stringify({ event, created_at: new Date().toISOString(), data });
    let status_code = null, error = null;
    try {
      const res = await fetch(h.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-upscale-signature': hmac(h.secret, body), 'x-upscale-event': event },
        body, signal: AbortSignal.timeout(10_000),
      });
      status_code = res.status;
    } catch (e) { error = e.message; }
    insert('ul_webhook_deliveries', { webhook_id: h.id, event, status_code, error });
  }));
}
