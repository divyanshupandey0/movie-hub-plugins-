import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import manifestHandler from './api/manifest.js';
import streamHandler from './api/stream.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', true);

  // Mirror Vercel rewrites locally so Stremio clients and the UI test console
  // hit the exact same serverless handlers on port 3000.
  app.all('/manifest.json', (req, res) => manifestHandler(req, res));
  app.all('/api/manifest', (req, res) => manifestHandler(req, res));

  app.all('/stream/:type/:id.json', (req, res) => {
    req.query.type = req.params.type;
    req.query.id = req.params.id;
    return streamHandler(req, res);
  });
  app.all('/api/stream', (req, res) => streamHandler(req, res));

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return res.sendFile(indexHtml);
      }
      return res.status(404).send('Not found');
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Movie Hub Hindi Stremio add-on server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
