// The desk: supplier quote requests and everything between the bid and the schedule. A small service next to the Nexus API.
// See desk/README.md. Listens on this computer only.
import express from 'express';
import { HttpError } from './db.js';
import { rfq } from './routes/rfq.js';
import { job } from './routes/job.js';
import { office, syncAllSigns } from './routes/office.js';
import { build } from './routes/build.js';
import { find, dailyHunt } from './routes/find.js';
import { manage, documentControl, fileMail } from './routes/manage.js';
import { crm, coolDown, fileCustomerMail } from './routes/crm.js';
import { startGrowth, growthApp, stopGrowth } from './growth.js';
import { growth } from './routes/growth.js';
import { chat } from './routes/chat.js';
import { startPublic } from './public.js';
import { tick, recoverInterrupted } from './engine/scheduler.js';
import { pollAll, alsoGets } from './engine/imap.js';

const PORT = Number(process.env.DESK_PORT || 5176);
const app = express();

// This service can send email, so a web page open in the same browser must not be able to call it.
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
app.use((req, _res, next) => {
  const origin = req.headers.origin;
  let ok = LOCAL.test(req.headers.host || '');
  if (ok && origin) { try { ok = LOCAL.test(new URL(origin).host); } catch { ok = false; } }
  if (ok && req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET') ok = false;
  next(ok ? undefined : new HttpError(403, 'Only the Nexus app on this computer can use this service'));
});
// Growth answers its own addresses and reads the request itself, so it comes before our own parser.
app.use(growthApp);
app.use(express.json({ limit: '5mb' }));
app.get('/api/desk/health', (_req, res) => res.json({ ok: true }));
app.use('/api/desk', rfq, job, office, build, find, manage, crm, chat, growth);
app.use((_req, _res, next) => next(new HttpError(404, 'Not found')));
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500 && status !== 503) console.error('[desk]', err);
  res.status(status).json({ error: err.message });
});

alsoGets.push(fileMail, fileCustomerMail);
recoverInterrupted();
app.listen(PORT, '127.0.0.1', () => console.log(`Nexus desk on http://127.0.0.1:${PORT}`));
setInterval(tick, 30_000);
setInterval(() => pollAll().catch((e) => console.error('[desk] mail check', e)), 120_000);
setInterval(dailyHunt, 10 * 60_000);
setInterval(() => { void documentControl(); coolDown(); }, 60 * 60_000);
startPublic();
startGrowth().catch((e) => console.error('[desk] Growth did not start; the rest of the desk works:', e));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { void Promise.resolve(stopGrowth()).finally(() => process.exit(0)); });
void syncAllSigns();
setTimeout(() => { void tick(); pollAll().catch(() => {}); }, 4000);
