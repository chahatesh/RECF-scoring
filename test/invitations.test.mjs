import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteCode, inviteLink } from '../dist/invitations.mjs';

const origin = 'https://fielddesk-recf.wasmer.app';
const code = '0123ABCDEFGH';

test('invite links keep the code in the fragment and accept printed codes', () => {
  const link = new URL(inviteLink(code, origin));
  assert.equal(link.pathname, '/join');
  assert.equal(link.search, '');
  assert.equal(link.hash, '#0123-ABCD-EFGH');
  assert.equal(inviteCode(link.href, origin), code);
  assert.equal(inviteCode(' ol23 abcd efgh '), code);
  assert.equal(inviteCode('ABCDEF0123456789ABCDEF0123456789'), 'abcdef0123456789abcdef0123456789');
});

test('only FieldDesk join links are accepted as invite links', () => {
  assert.equal(inviteCode(`https://example.com/join#${code}`, origin), '');
  assert.equal(inviteCode(`${origin}/account#${code}`, origin), '');
  assert.equal(inviteCode(`${origin}/join?code=${code}`, origin), '');
  assert.equal(inviteCode('an event name'), '');
});
