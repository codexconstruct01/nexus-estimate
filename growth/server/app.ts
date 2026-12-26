// Express application: middleware, API routers, public endpoints and the SPA.
import express from 'express5';
import path from 'node:path';
import fs from 'node:fs';
import { ROOT, config } from './config.ts';
import { authenticate } from './lib/auth.ts';
import { errorMiddleware, notFound } from './lib/http.ts';
import { run } from './db/index.ts';
import { authRouter, siosRouter } from './routes/auth.ts';
import { workspaceRouter } from './routes/workspace.ts';
import { tablesRouter } from './routes/tables.ts';
import { dataRouter } from './routes/data.ts';
import { aiRouter } from './routes/ai.ts';
import { gtmRouter } from './routes/gtm.ts';
import { platformRouter } from './routes/platform.ts';
import { publicRouter } from './routes/public.ts';
import { docsRouter } from './routes/docs.ts';
import { outreachApi, outreachPublic } from './outreach/index.js';
import { outreachDown } from './outreach/move.js';

function metrics(req: express.Request, res: express.Response, next: express.NextFunction) {
  const started = Date.now();
  res.on('finish', () => {
    if (!req.path.startsWith('/api/')) return;
    const route = `${req.method} ${(req.route?.path ? req.baseUrl + req.route.path : req.path).replace(/\/(?:[a-z]{2,4}_[a-z0-9]{14})/g, '/:id')}`;
    const ms = Date.now() - started;
    const bucket = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
    try {
      run(
        `INSERT INTO request_metrics (bucket, route, count, errors, total_ms, max_ms) VALUES (?,?,1,?,?,?)
         ON CONFLICT(bucket, route) DO UPDATE SET count = count + 1, errors = errors + excluded.errors, total_ms = total_ms + excluded.total_ms, max_ms = MAX(max_ms, excluded.max_ms)`,
        bucket,
        route.slice(0, 200),
        res.statusCode >= 500 ? 1 : 0,
        ms,
        ms,
      );
    } catch {
      /* metrics are best-effort */
    }
  });
  next();
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // With the SIOS proxy key set the app sits behind Caddy on loopback, so its X-Forwarded-* headers are the real client.
  app.set('trust proxy', config.sios.proxyKey ? 'loopback' : config.isProd ? 1 : false);
  app.use((req, res, next) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    // Framing is limited to this origin plus the SIOS Hub admin panel.
    res.setHeader('content-security-policy', `frame-ancestors 'self' ${process.env.LOAM_FRAME_ANCESTORS ?? 'http://localhost:8000 http://127.0.0.1:8000'}`);
    next();
  });
  app.use(metrics);
  // Ahead of Loam's parsers and session check: these take their own 25 MB limit and do their own caller checks.
  app.use('/outreach', outreachPublic);
  for (const base of ['/api/outreach/v1', '/api/outreach']) app.use(base, outreachApi);
  // Raw body is kept for webhook signature checks (Stripe, inbound mail providers).
  app.use(express.json({ limit: '10mb', verify: (req: any, _res, buf) => (req.rawBody = buf) }));
  app.use(express.urlencoded({ extended: false, limit: '5mb' }));
  app.use(authenticate);

  app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString(), outreach: outreachDown() ? 'error' : 'ok' }));
  app.use('/api/auth', authRouter);
  app.use('/api/sios', siosRouter);
  app.use('/api/w/:ws', workspaceRouter, tablesRouter, dataRouter, aiRouter, gtmRouter, platformRouter);
  app.use('/api/docs', docsRouter);
  app.use('/', publicRouter);
  app.use('/api', (_req, _res, next) => next(notFound('Endpoint')));

  const dist = path.join(ROOT, 'dist');
  // The build writes .br/.gz next to each bundle; send the smallest one the browser accepts.
  app.get(/^\/assets\/[\w.-]+\.(js|css)$/, (req, res, next) => {
    const accept = String(req.headers['accept-encoding'] ?? '');
    const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    const file = path.join(dist, req.path);
    const packed = enc && `${file}.${enc === 'br' ? 'br' : 'gz'}`;
    if (!packed || !fs.existsSync(packed)) return next();
    res.setHeader('content-encoding', enc!);
    res.setHeader('vary', 'Accept-Encoding');
    res.setHeader('cache-control', config.isProd ? 'public, max-age=3600' : 'no-cache');
    res.type(path.extname(file));
    res.sendFile(packed);
  });
  app.use(express.static(dist, { index: false, maxAge: config.isProd ? '1h' : 0 }));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    const index = path.join(dist, 'index.html');
    if (fs.existsSync(index)) res.sendFile(index);
    else res.status(503).send('Frontend not built. Run `npm run build`.');
  });
  app.use(errorMiddleware);
  return app;
}
