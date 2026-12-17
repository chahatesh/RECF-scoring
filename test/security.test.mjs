import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { siteServer } from '../server/index.mjs';
import { memoryRooms } from '../server/rooms.mjs';

test('pairing limits repeated attempts while preserving normal sessions', async t => {
  const app = siteServer({ store: memoryRooms(), env: { FIELDDESK_ORIGIN: 'https://fielddesk.example' } });
  app.listen(0, '127.0.0.1'); await once(app, 'listening'); t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = (op, body) => fetch(`${base}/api/remote/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const created = await post('create', { snapshot: { target: randomUUID() } });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal(created.headers.get('x-frame-options'), 'DENY');
  const { code } = await created.json();
  const token = randomBytes(32).toString('hex');
  for (let i = 0; i < 30; i++) assert.equal((await post('join', { code, token })).status, 200);
  const limited = await post('join', { code, token });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  const different = await post('create', { snapshot: { target: randomUUID() } });
  const otherCode = (await different.json()).code;
  assert.equal((await post('join', { code: otherCode, token })).status, 200);
});

test('rate buckets reset after expiration and block concurrent excess requests', async () => {
  const store = memoryRooms();
  const results = await Promise.all(Array.from({ length: 15 }, () => store.consume('pair', 10, 10)));
  assert.equal(results.filter(Boolean).length, 10);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await store.consume('pair', 10, 10), true);
});
