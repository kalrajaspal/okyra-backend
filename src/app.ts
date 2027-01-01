import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { logger } from './logger.js';
import { healthRouter } from './routes/health.js';
import { apiRouter } from './routes/index.js';
import { errorHandler, notFound } from './middleware/error.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');

  // The AWS Face Liveness page the mobile app opens in a WebView (built from liveness-page/, see its README). It streams video to AWS,
  // so it is served before helmet's strict content-security-policy, with only the headers it needs. The camera may be used by this page only.
  app.use(
    '/liveness',
    (_req, res, next) => {
      res.setHeader('Permissions-Policy', 'camera=(self)');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', 'no-cache');
      next();
    },
    express.static(fileURLToPath(new URL('../public/liveness', import.meta.url))),
  );

  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN }));
  app.use(express.json({ limit: '10mb' }));
  app.use(pinoHttp({ logger, redact: { paths: ['req.headers.authorization', 'req.headers.cookie'], censor: '[hidden]' } }));

  app.use('/health', healthRouter);
  app.use('/api/v1', apiRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
