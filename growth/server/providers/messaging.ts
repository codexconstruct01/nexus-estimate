// Messaging and automation webhooks: Slack, Microsoft Teams, Zapier, Make, n8n and generic webhooks.
// User-supplied URLs always go through safeFetch (SSRF guard); only Slack's Web API host uses httpJson.
import { createHmac } from 'node:crypto';
import type { ProviderDef, ProviderCtx, MessagingAdapter, OperationDef } from './types.ts';
import { httpJson, apiBase, found, ProviderError, ProviderRateLimited } from './types.ts';
import { safeFetch, FetchBlockedError } from '../lib/fetcher.ts';

const NOTES = 'Implemented from vendor API docs; not yet exercised against the live API.';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function parseUrl(raw: string | undefined, label: string, check?: (u: URL) => boolean, hint?: string): URL {
  if (!raw) throw new ProviderError(`${label} is not configured`);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ProviderError(`${label} is not a valid URL`);
  }
  if (!['https:', 'http:'].includes(u.protocol)) throw new ProviderError(`${label} must be an http(s) URL`);
  if (check && !check(u)) throw new ProviderError(`${label} ${hint ?? 'is not an accepted host'}`);
  return u;
}

export function signBody(secret: string, body: string) {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

// POSTs JSON to a user-supplied URL and maps HTTP failures onto provider errors.
async function postJson(url: URL, payload: unknown, opts: { secret?: string; headers?: Record<string, string> } = {}) {
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/plain, */*', ...(opts.headers ?? {}) };
  if (opts.secret) headers['x-loam-signature'] = signBody(opts.secret, body);
  let res;
  try {
    res = await safeFetch(url.toString(), { method: 'POST', headers, body, timeoutMs: 15_000, maxBytes: 256_000, maxRedirects: 3 });
  } catch (e: any) {
    if (e instanceof FetchBlockedError) throw new ProviderError(`Webhook URL rejected: ${e.message}`);
    throw new ProviderError(String(e?.message ?? e), { retryable: true });
  }
  if (res.status === 429) {
    const ra = Number(res.headers['retry-after']);
    throw new ProviderRateLimited(`${url.host} rate limited the request`, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 30_000);
  }
  if (!res.ok) throw new ProviderError(`${url.host} returned ${res.status}: ${res.text.slice(0, 300)}`, { status: res.status });
  let response: unknown = res.text;
  try {
    response = res.text ? JSON.parse(res.text) : null;
  } catch {
    response = res.text.slice(0, 2000);
  }
  return { status: res.status, response, text: res.text };
}

// ---------------------------------------------------------------- Slack

const SLACK = 'https://slack.com';
const SLACK_AUTH_ERRORS = ['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'no_permission', 'missing_scope', 'not_allowed_token_type'];
const slackHook = (u: URL) => u.protocol === 'https:' && (u.hostname === 'hooks.slack.com' || u.hostname === 'hooks.slack-gov.com');

async function slackApi(ctx: ProviderCtx, method: string, token: string, body: Record<string, any>) {
  const res = await httpJson(`${apiBase(ctx, SLACK)}/api/${method}`, {
    method: 'POST',
    body,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
  });
  if (res?.ok) return res;
  const err = String(res?.error ?? 'unknown_error');
  if (err === 'ratelimited') throw new ProviderRateLimited('Slack rate limited the request');
  if (SLACK_AUTH_ERRORS.includes(err)) throw new ProviderError(`Slack rejected the token: ${err}`, { status: err === 'missing_scope' || err === 'no_permission' ? 403 : 401 });
  throw new ProviderError(`Slack error: ${err}`, { status: 400 });
}

const slackToken = (ctx: ProviderCtx) => str(ctx.secret?.bot_token) ?? str(ctx.secret?.api_key);

const slackMessaging: MessagingAdapter = {
  async send(ctx, msg) {
    const text = String(msg.text ?? '');
    const token = slackToken(ctx);
    if (token) {
      const channel = str(msg.channel) ?? str(ctx.secret?.default_channel);
      if (!channel) throw new ProviderError('Slack needs a channel (set one on the message or a default channel on the connection)');
      const res = await slackApi(ctx, 'chat.postMessage', token, { channel, text, ...(msg.blocks ? { blocks: msg.blocks } : {}) });
      return { ok: true, id: res.ts ? `${res.channel}:${res.ts}` : undefined };
    }
    // Incoming webhooks post to the channel chosen when the webhook was created; msg.channel is ignored.
    const url = parseUrl(str(ctx.secret?.webhook_url), 'Slack webhook URL', slackHook, 'must be an https://hooks.slack.com/ URL');
    await postJson(url, { text, ...(msg.blocks ? { blocks: msg.blocks } : {}) });
    return { ok: true };
  },
};

function sendMessageOp(name: string, adapter: MessagingAdapter, withChannel: boolean): OperationDef {
  return {
    id: 'send_message',
    label: `Send ${name} message`,
    description: `Post a message to ${name}.`,
    kind: 'action',
    inputs: [
      { key: 'text', label: 'Message', required: true },
      ...(withChannel ? [{ key: 'channel', label: 'Channel (ID or #name)' }] : []),
    ],
    outputs: [
      { key: 'ok', label: 'Sent', type: 'boolean' },
      { key: 'message_id', label: 'Message ID' },
    ],
    credits: 0,
    async run(input, ctx) {
      const r = await adapter.send(ctx, { channel: str(input.channel), text: String(input.text) });
      return found({ ok: r.ok, ...(r.id ? { message_id: r.id } : {}) });
    },
  };
}

const slackProvider: ProviderDef = {
  id: 'slack',
  name: 'Slack',
  categories: ['messaging'],
  description: 'Post messages to Slack channels with a bot token or an incoming webhook.',
  website: 'https://slack.com',
  auth: {
    type: 'custom',
    fields: [
      { key: 'bot_token', label: 'Bot token', secret: true, optional: true, placeholder: 'xoxb-...', help: 'Needs chat:write. Use this to choose the channel per message.' },
      { key: 'default_channel', label: 'Default channel', optional: true, placeholder: '#gtm-alerts or C0123456' },
      { key: 'webhook_url', label: 'Incoming webhook URL', secret: true, optional: true, placeholder: 'https://hooks.slack.com/services/...', help: 'Alternative to a bot token; posts to one fixed channel.' },
    ],
    docsUrl: 'https://api.slack.com/methods/chat.postMessage',
  },
  rateLimit: { perMinute: 60, concurrency: 2 },
  notes: NOTES,
  messaging: slackMessaging,
  operations: [sendMessageOp('Slack', slackMessaging, true)],
  async test(ctx) {
    const token = slackToken(ctx);
    if (token) {
      const res = await slackApi(ctx, 'auth.test', token, {});
      return { ok: true, detail: `Slack connected to ${res.team ?? 'workspace'} as ${res.user ?? 'bot'}` };
    }
    // An empty payload is rejected by a live webhook with 400 no_text/invalid_payload without posting anything.
    const url = parseUrl(str(ctx.secret?.webhook_url), 'Slack webhook URL', slackHook, 'must be an https://hooks.slack.com/ URL');
    try {
      await postJson(url, {});
      return { ok: true, detail: 'Slack webhook reachable' };
    } catch (e: any) {
      if (e instanceof ProviderError && e.status === 400 && /no_text|invalid_payload|missing_text/.test(e.message)) return { ok: true, detail: 'Slack webhook is live (checked without posting)' };
      return { ok: false, detail: String(e?.message ?? e) };
    }
  },
};

// ---------------------------------------------------------------- Microsoft Teams

// Teams incoming webhooks now come from the Workflows app (Office 365 connectors were retired); both accept Adaptive Cards.
function teamsCard(text: string, blocks?: unknown) {
  const content = blocks && typeof blocks === 'object' && (blocks as any).type === 'AdaptiveCard'
    ? blocks
    : { $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body: [{ type: 'TextBlock', text, wrap: true }] };
  return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content }] };
}
const teamsUrl = (ctx: ProviderCtx) => parseUrl(str(ctx.secret?.webhook_url ?? ctx.secret?.url), 'Teams webhook URL', (u) => u.protocol === 'https:', 'must use https');

const teamsMessaging: MessagingAdapter = {
  async send(ctx, msg) {
    await postJson(teamsUrl(ctx), teamsCard(String(msg.text ?? ''), msg.blocks));
    return { ok: true };
  },
};

const teamsProvider: ProviderDef = {
  id: 'microsoft_teams',
  name: 'Microsoft Teams',
  categories: ['messaging'],
  description: 'Post Adaptive Card messages to a Teams channel or chat through a Workflows webhook.',
  website: 'https://www.microsoft.com/microsoft-teams',
  auth: {
    type: 'custom',
    fields: [{ key: 'webhook_url', label: 'Workflow webhook URL', secret: true, help: 'Channel > Workflows > "Send webhook alerts to a channel", then copy the URL.' }],
    docsUrl: 'https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook',
  },
  rateLimit: { perMinute: 60, concurrency: 2 },
  notes: NOTES,
  messaging: teamsMessaging,
  operations: [sendMessageOp('Teams', teamsMessaging, false)],
  async test(ctx) {
    // A Teams webhook cannot be checked without running the workflow, so the test posts a short visible message.
    const r = await postJson(teamsUrl(ctx), teamsCard('Loam connection test'));
    return { ok: true, detail: `Posted a test message (HTTP ${r.status})` };
  },
};

// ---------------------------------------------------------------- automation webhooks

function webhookProvider(spec: { id: string; name: string; description: string; website?: string; docsUrl?: string; placeholder: string; check?: (u: URL) => boolean; hint?: string }): ProviderDef {
  const target = (ctx: ProviderCtx) => parseUrl(str(ctx.secret?.url), `${spec.name} webhook URL`, spec.check, spec.hint);
  return {
    id: spec.id,
    name: spec.name,
    categories: ['automation'],
    description: spec.description,
    website: spec.website,
    auth: {
      type: 'custom',
      fields: [
        { key: 'url', label: 'Webhook URL', secret: true, placeholder: spec.placeholder },
        { key: 'secret', label: 'Signing secret', secret: true, optional: true, help: 'When set, requests carry x-loam-signature: sha256=<hex HMAC-SHA256 of the raw body>.' },
      ],
      docsUrl: spec.docsUrl,
    },
    rateLimit: { perMinute: 120, concurrency: 4 },
    notes: NOTES,
    operations: [
      {
        id: 'send_webhook',
        label: `Send to ${spec.name}`,
        description: `POST a JSON payload to the ${spec.name} webhook.`,
        kind: 'action',
        inputs: [
          { key: 'payload', label: 'Payload', type: 'json', required: true, description: 'JSON object (or any JSON value) sent as the request body.' },
          { key: 'event', label: 'Event name', description: 'Sent in the x-loam-event header.' },
        ],
        outputs: [
          { key: 'status', label: 'HTTP status', type: 'number' },
          { key: 'response', label: 'Response', type: 'json' },
        ],
        credits: 0,
        async run(input, ctx) {
          let payload = input.payload;
          if (typeof payload === 'string') {
            try {
              payload = JSON.parse(payload);
            } catch {
              payload = { value: payload };
            }
          }
          const event = str(input.event);
          const r = await postJson(target(ctx), payload ?? null, { secret: str(ctx.secret?.secret), headers: event ? { 'x-loam-event': event } : {} });
          return found({ status: r.status, response: r.response });
        },
      },
    ],
    async test(ctx) {
      // Sends a recognisable ping event; Zapier and Make use it as the sample payload when mapping fields.
      const r = await postJson(target(ctx), { event: 'loam.connection_test', sent_at: new Date().toISOString() }, { secret: str(ctx.secret?.secret), headers: { 'x-loam-event': 'loam.connection_test' } });
      return { ok: true, detail: `Webhook accepted a test event (HTTP ${r.status})` };
    },
  };
}

const zapierProvider = webhookProvider({
  id: 'zapier',
  name: 'Zapier',
  description: 'Trigger a Zap with a "Webhooks by Zapier" catch hook.',
  website: 'https://zapier.com',
  docsUrl: 'https://help.zapier.com/hc/en-us/articles/8496288690317',
  placeholder: 'https://hooks.zapier.com/hooks/catch/...',
  check: (u) => u.protocol === 'https:' && u.hostname === 'hooks.zapier.com',
  hint: 'must be an https://hooks.zapier.com/ URL',
});
const makeProvider = webhookProvider({
  id: 'make',
  name: 'Make',
  description: 'Trigger a Make scenario through a custom webhook.',
  website: 'https://www.make.com',
  docsUrl: 'https://www.make.com/en/help/tools/webhooks',
  placeholder: 'https://hook.us1.make.com/...',
  check: (u) => u.protocol === 'https:' && (u.hostname.endsWith('.make.com') || u.hostname === 'hook.integromat.com'),
  hint: 'must be an https Make webhook URL (hook.<region>.make.com)',
});
const n8nProvider = webhookProvider({
  id: 'n8n',
  name: 'n8n',
  description: 'Trigger an n8n workflow through its Webhook node (cloud or self-hosted on a public address).',
  website: 'https://n8n.io',
  docsUrl: 'https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/',
  placeholder: 'https://your-n8n.example.com/webhook/...',
});
const genericWebhookProvider = webhookProvider({
  id: 'webhook',
  name: 'Webhook',
  description: 'POST JSON to any public HTTPS endpoint, optionally HMAC-signed.',
  placeholder: 'https://example.com/hooks/loam',
});

export const messagingProviders: ProviderDef[] = [slackProvider, teamsProvider, zapierProvider, makeProvider, n8nProvider, genericWebhookProvider];
