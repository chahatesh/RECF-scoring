import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remoteAPI } from './remote.mjs';
import { firebaseBackend } from './firebase.mjs';

const mime = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.png': 'image/png',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

const documents = new Map([['/', '/index.html'], ['/account', '/index.html'], ['/join', '/index.html'], ['/help', '/help.html'], ['/terms', '/terms.html'],
  ['/privacy', '/privacy.html'], ['/participants', '/participants.html']]);
const staticFile = /^\/(?:[a-z0-9-]+\.(?:html|mjs|css)|assets\/[a-z0-9-]+\.(?:webp|svg|jpg|png|woff2|txt))$/;
const qrPath = '/qrcode-2-0-4.mjs';
const qrFile = fileURLToPath(new URL('../node_modules/qrcode-generator/dist/qrcode.mjs', import.meta.url));

export function siteServer(options = {}) {
  const env = options.env ?? process.env;
  const directory = options.directory ?? env.FIELDDESK_PUBLIC ?? fileURLToPath(new URL('../dist/', import.meta.url));
  const api = remoteAPI(env, options.store);
  const firebase = firebaseBackend(env);
  return createServer(async (req, res) => {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      if ((env.FIELDDESK_ORIGIN ?? '').startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      const path = new URL(req.url, 'http://fielddesk.local').pathname;
      if (path.startsWith('/api/remote/')) return void await api(req, res, path);
      if (path.startsWith('/api/firebase/')) return void await firebase.handle(req, res, path);
      const requested = documents.get(path.replace(/(.+)\/$/, '$1')) ?? path;
      if (!['GET', 'HEAD'].includes(req.method) || !staticFile.test(requested)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Page not found');
        return;
      }
      const data = await readFile(requested === qrPath ? qrFile : join(directory, requested.slice(1)));
      res.writeHead(200, {
        'Content-Type': mime[extname(requested)], 'X-Content-Type-Options': 'nosniff',
        'Content-Length': data.length,
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Cache-Control': requested === qrPath || requested.startsWith('/assets/') ? 'public, max-age=3600' : 'no-cache',
        'Content-Security-Policy': firebase.policy,
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain' });
      res.end(error.code === 'ENOENT' ? 'Page not found' : 'Could not load this page');
    }
  });
}

if (!process.env.NODE_TEST_CONTEXT) {
  const port = Number(process.env.PORT || 8080);
  siteServer().listen(port, process.env.FIELDDESK_BIND || '0.0.0.0', () => console.log(`FieldDesk listening on ${port}`));
}
