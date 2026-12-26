// AI features: reply categorisation and email writing via the Claude API.
// Without credentials every function falls back to deterministic heuristics.
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';

export const CATEGORIES = ['interested', 'meeting_request', 'information_request', 'not_interested',
  'out_of_office', 'wrong_person', 'do_not_contact', 'other'];

let client;
const getClient = () => (client ??= new Anthropic());

// Server-side fallback reroutes a declined request to another model instead of failing.
async function ask({ system, prompt, effort, schema, maxTokens = 4000 }) {
  const response = await getClient().beta.messages.create({
    model: config.aiModel,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system,
    messages: [{ role: 'user', content: prompt }],
    output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
  });
  if (response.stop_reason === 'refusal') throw new Error('Model declined the request');
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  return schema ? JSON.parse(text) : text;
}

const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: CATEGORIES },
    sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
    summary: { type: 'string' },
  },
  required: ['category', 'sentiment', 'summary'],
  additionalProperties: false,
};

export async function classifyReply({ subject, body }) {
  if (config.aiEnabled) {
    try {
      return await ask({
        effort: 'low',
        maxTokens: 1000,
        schema: CLASSIFY_SCHEMA,
        system: 'You triage replies to B2B cold emails for a sales team. Classify the reply by the sender\'s intent. ' +
          'meeting_request = they propose or accept a call/meeting; interested = positive but no meeting yet; ' +
          'information_request = asks for pricing, details or materials; do_not_contact = asks to be removed or threatens complaint; ' +
          'wrong_person = says they are not the right contact or refers someone else. Summary: one short sentence.',
        prompt: `Subject: ${subject || ''}\n\n${String(body || '').slice(0, 6000)}`,
      });
    } catch (e) {
      console.warn('[ai] classify fell back to heuristics:', e.message);
    }
  }
  return heuristicClassify(`${subject || ''}\n${body || ''}`);
}

export function heuristicClassify(text) {
  const t = text.toLowerCase();
  const rules = [
    ['out_of_office', /out of (the )?office|on vacation|annual leave|auto(matic)? reply|away until|limited access to email/],
    ['do_not_contact', /unsubscribe|remove me|stop emailing|do not contact|don't contact|take me off|spam|gdpr/],
    ['wrong_person', /wrong person|not the right (person|contact)|no longer (with|at)|reach out to|better contact|left the company/],
    ['meeting_request', /calendly|book a (call|time|meeting)|schedule a|let'?s (talk|chat|meet)|send (me )?an? invite|(free|available|works?|how about) (on |at |this |next )?(mon|tue|wed|thu|fri|sat|sun|tomorrow|today|next week)|\b\d{1,2}(:\d\d)?\s?(am|pm)\b/],
    ['information_request', /pricing|how much|more (info|information|details)|send (over|me)|case stud|deck|brochure|what does it cost/],
    ['not_interested', /not interested|no thanks|no thank you|not a fit|we'?re (all )?set|not right now|pass on this|not looking/],
    ['interested', /interested|sounds (good|great)|tell me more|curious|yes|would love|keen/],
  ];
  const hit = rules.find(([, re]) => re.test(t));
  const category = hit ? hit[0] : 'other';
  const sentiment = ['interested', 'meeting_request', 'information_request'].includes(category) ? 'positive'
    : ['not_interested', 'do_not_contact'].includes(category) ? 'negative' : 'neutral';
  return { category, sentiment, summary: text.trim().split(/\n/).find(Boolean)?.slice(0, 140) || '' };
}

const DRAFT_SCHEMA = {
  type: 'object',
  properties: { subject: { type: 'string' }, body: { type: 'string' } },
  required: ['subject', 'body'],
  additionalProperties: false,
};

/** Writes a cold email (or follow-up) from a short brief. */
export async function writeEmail({ brief, tone = 'friendly', step = 1, lead = {}, previous = '' }) {
  if (!config.aiEnabled) {
    return {
      subject: step > 1 ? '' : `Quick question, {{first_name|there}}`,
      body: `Hi {{first_name|there}},\n\n${brief || 'I noticed {{company}} is growing fast and thought this might help.'}\n\n` +
        `Would it be worth a quick 15-minute chat next week?\n\nBest,\n{{sender_name}}`,
      ai: false,
    };
  }
  const out = await ask({
    effort: 'medium',
    schema: DRAFT_SCHEMA,
    system: 'You write short B2B cold emails that get replies: 50-120 words, plain language, one clear ask, no hype, ' +
      'no spam trigger words, no links unless asked. Use merge tags exactly like {{first_name}}, {{company}} where personal ' +
      'details belong, and {{sender_name}} for the signature. You may use spintax like {Hi|Hello} for greetings. ' +
      'For follow-ups (step > 1) return an empty subject so the email threads under the first message.',
    prompt: `Brief: ${brief}\nTone: ${tone}\nSequence step: ${step}\n` +
      (previous ? `Previous email in the sequence:\n${previous}\n` : '') +
      (Object.keys(lead).length ? `Example lead: ${JSON.stringify(lead)}\n` : ''),
  });
  return { ...out, ai: true };
}

/** Suggests a reply to an inbound message, given the thread. */
export async function suggestReply({ thread, goal = 'book a meeting' }) {
  if (!config.aiEnabled) {
    return { body: 'Thanks for getting back to me! Would Tuesday or Wednesday at 10am work for a quick 15-minute call?', ai: false };
  }
  const body = await ask({
    effort: 'medium',
    system: 'You are an SDR replying to a prospect. Write only the reply body: under 90 words, warm, direct, ' +
      `aimed at this goal: ${goal}. Answer any question they asked. Do not invent prices or facts not in the thread.`,
    prompt: thread.map(m => `${m.direction === 'in' ? 'PROSPECT' : 'US'}: ${m.body_text}`).join('\n\n---\n\n').slice(-12000),
  });
  return { body, ai: true };
}
