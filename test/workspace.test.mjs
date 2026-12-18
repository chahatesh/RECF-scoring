import test from 'node:test';
import assert from 'node:assert/strict';
import { accountWorkspace, freshState, loadState, saveState } from '../dist/storage.mjs';

function workspaceStorage(t) {
  const items = new Map();
  const storage = {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  return storage;
}

test('a legacy account workspace goes only to its owner and keeps its sync revision', t => {
  const storage = workspaceStorage(t);
  const id = '6b6b4dc0-b83e-4546-9f0b-208ea2f7539d';
  const path = `fielddeskCollaborations/${id}`;
  storage.setItem('fielddesk-2026-v1', JSON.stringify({ ...freshState(), events: [{ id }] }));
  storage.setItem('fielddesk-cloud-local-owner', 'owner');
  storage.setItem('fielddesk-cloud-bindings-v1', JSON.stringify({ [`owner:${id}`]: path }));
  storage.setItem('fielddesk-cloud-revisions-v1', JSON.stringify({ [path]: 7 }));
  assert.deepEqual(loadState().events, []);
  assert.deepEqual(accountWorkspace('visitor').events, []);
  assert.deepEqual(accountWorkspace('owner').cloud[id], { path, revision: 7 });
  assert.deepEqual(loadState('owner').events, [{ id }]);
  assert.deepEqual(loadState().events, []);
});

test('a signed-in account can keep local competitions without exposing them to the next account', t => {
  workspaceStorage(t);
  saveState({ ...freshState(), events: [{ id: 'local-event' }] });
  assert.deepEqual(accountWorkspace('first').events, [{ id: 'local-event' }]);
  assert.deepEqual(loadState().events, []);
  assert.deepEqual(accountWorkspace('second').events, []);
  assert.deepEqual(loadState('first').events, [{ id: 'local-event' }]);
});
