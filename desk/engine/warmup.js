// Warm-up itself runs in Growth (growth/server/outreach/engine/warmup.js). Here a young mailbox only sends fewer quote
// requests: five on the first day and three more each day, for two weeks.
const WARM_DAYS = 14;
const days = (since, now) => Math.max(0, Math.floor((now - Date.parse(since || new Date(now).toISOString())) / 86_400_000));
/** Quote requests a warming mailbox may send per day. */
export const rampLimit = (mb, now = Date.now()) => { const d = days(mb.warmup_started_at, now); return !mb.warmup_on || d >= WARM_DAYS ? mb.daily_limit : Math.min(mb.daily_limit, 5 + d * 3); };
