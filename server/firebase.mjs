import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

export const FIREBASE_PROJECT = 'recf-feld-desk';
const VISIT_COOKIE = 'fielddesk_visit=1';

export function firebaseAdmin(env = process.env, projectId = FIREBASE_PROJECT) {
  const name = `fielddesk-${projectId}`;
  const existing = getApps().find(app => app.name === name);
  if (existing) return existing;
  let serviceAccount;
  if (env.FIELDDESK_FIREBASE_CREDENTIALS) {
    try { serviceAccount = JSON.parse(env.FIELDDESK_FIREBASE_CREDENTIALS); }
    catch { throw new Error('The Firebase service account secret must be JSON.'); }
  }
  if (serviceAccount && serviceAccount.project_id !== projectId) throw new Error('Firebase service account project mismatch');
  const credential = serviceAccount ? cert(serviceAccount) : applicationDefault();
  return initializeApp({ projectId, credential }, name);
}

export function firebaseBackend(env) {
  const emulators = env.FIELDDESK_DEV === '1' && env.FIELDDESK_FIREBASE_EMULATORS === '1';
  const projectId = emulators ? 'demo-fielddesk' : FIREBASE_PROJECT;
  const apiKey = emulators ? 'demo-fielddesk-key' : env.FIELDDESK_FIREBASE_API_KEY;
  const appId = emulators ? '1:000000000000:web:0000000000000000' : env.FIELDDESK_FIREBASE_APP_ID;
  const enabled = Boolean(emulators || (/^[\w-]{20,100}$/.test(apiKey ?? '') && /^1:\d+:web:[\da-f]+$/i.test(appId ?? '')));
  const authDomain = `${projectId}.firebaseapp.com`;
  const metrics = enabled && env.FIELDDESK_FIREBASE_METRICS === '1';
  const publicConfig = enabled ? { config: { projectId, apiKey, appId, authDomain }, emulators, metrics } : { config: null };
  const script = enabled ? ' https://www.gstatic.com https://apis.google.com' : '';
  const connections = enabled ? ` https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://www.googleapis.com https://${authDomain}` : '';
  const frames = enabled ? ` frame-src https://${authDomain} https://accounts.google.com${emulators ? ' http://127.0.0.1:9099' : ''};` : '';
  const local = emulators ? ' http://127.0.0.1:9099 http://127.0.0.1:8180' : '';
  const policy = `default-src 'self'; img-src 'self' data:; script-src 'self'${script}; style-src 'self'; font-src 'self'; connect-src 'self'${connections}${local};${frames} object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;
  let minute = -1;
  let writes = 0;

  async function handle(req, res, path) {
    res.setHeader('Cache-Control', 'no-store');
    if (path === '/api/firebase/config' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(publicConfig));
      return;
    }
    if (path !== '/api/firebase/visit' || req.method !== 'POST') return void res.writeHead(404).end();
    if (!metrics) return void res.writeHead(204).end();
    if (req.headers['sec-fetch-site'] !== 'same-origin' ||
      (env.FIELDDESK_ORIGIN && req.headers.origin !== env.FIELDDESK_ORIGIN)) return void res.writeHead(403).end();
    if (req.headers.cookie?.split(/;\s*/).includes(VISIT_COOKIE)) return void res.writeHead(204).end();

    const now = Date.now();
    const currentMinute = Math.floor(now / 60_000);
    if (minute !== currentMinute) { minute = currentMinute; writes = 0; }
    if (writes >= 120) return void res.writeHead(429).end();
    writes++;
    try {
      const day = new Date(now).toISOString().slice(0, 10);
      const db = getFirestore(firebaseAdmin(env, projectId));
      await db.collection('fielddeskVisits').doc(day).set({ visits: FieldValue.increment(1) }, { merge: true });
      const secure = env.FIELDDESK_DEV === '1' ? '' : '; Secure';
      res.setHeader('Set-Cookie', `${VISIT_COOKIE}; Max-Age=1800; Path=/api/firebase; HttpOnly; SameSite=Strict${secure}`);
      res.writeHead(204).end();
    } catch (error) {
      console.error('Could not record a FieldDesk visit', error.code ?? 'firebase-error');
      res.writeHead(503).end();
    }
  }
  return { handle, policy };
}
