import express from 'express';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';
import { sql } from 'drizzle-orm';
import { createServer as createViteServer } from 'vite';
import { db } from './src/db/index.ts';
import { requestIdMiddleware, verifyOriginMiddleware, type AppRequest } from './src/server/middleware.ts';
import { aiRouter } from './src/server/routes/aiRoutes.ts';
import { authSecurityRouter } from './src/server/routes/authSecurityRoutes.ts';
import { hrRouter } from './src/server/routes/hrRoutes.ts';
import { ensureSystemSeeded } from './src/server/seed.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    }),
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use(requestIdMiddleware);

  // Structured JSON API latency logger
  app.use('/api', (req: AppRequest, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      console.log(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          requestId: req.requestId,
          method: req.method,
          path: req.originalUrl,
          status: res.statusCode,
          latencyMs: Date.now() - start,
        }),
      );
    });
    next();
  });

  // Operational Health Endpoints (no sensitive infrastructure exposure)
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'aegis-hr-platform', timestamp: new Date().toISOString() });
  });

  app.get('/ready', (_req, res) => {
    res.json({ status: 'ready', timestamp: new Date().toISOString() });
  });

  app.get('/health/database', async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.json({ status: 'healthy', engine: 'postgresql', timestamp: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // Lazy one-time seed on first API call (no eager startup probe loops)
  app.use('/api', async (_req, res, next) => {
    try {
      await ensureSystemSeeded();
      next();
    } catch (err) {
      console.error('System seed initialization error:', err);
      res.status(500).json({ error: 'Database initialization error. Please retry.' });
    }
  });

  app.use('/api', verifyOriginMiddleware);
  app.use('/api', authSecurityRouter);
  app.use('/api', hrRouter);
  app.use('/api', aiRouter);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(
      JSON.stringify({
        event: 'server_started',
        port,
        mode: process.env.NODE_ENV || 'development',
      }),
    );
  });
}

startServer();
