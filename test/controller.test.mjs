import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { siteServer } from '../server/index.mjs';
import { memoryRooms } from '../server/rooms.mjs';
import { blankCard, cleanCard, evaluate, limitFor } from '../dist/rules.mjs';
import { createSchedule, makeEvent, matchPoints, moveQualification, nextMatch, parseRoster, promoteQualification, qualificationCounts, saveQualification } from '../dist/event.mjs';
import { MatchClock } from '../dist/timer.mjs';
import { participantSchedule } from '../dist/participant-sharing.mjs';
import { recordTimedScore, scoreAt, timelineCheckpoints, validTimeline } from '../dist/score-timeline.mjs';
import { readBackup } from '../dist/storage.mjs';

test('custom matches and reorders preserve recorded slots and prevent team and field conflicts', () => {
  const event = makeEvent('engage', 'Custom qualifiers', { fields: 2, start: '09:00' });
  event.teams = parseRoster('101A\n202B\n303C\n404D', []).teams;
  const [a, b, c, d] = event.teams.map(team => team.id);
  const add = (label, first, second, position, preferredField = 0) => saveQualification(event, {
    label, red: [first], blue: [second], position, preferredField,
  });
  add('Opening', a, b, 0, 1);
  add('Custom', c, d, 1, 2);
  add('Later', c, a, 2, 2);
  assert.deepEqual(event.matches.map(match => [match.label, match.slot, match.field]), [
    ['Opening', 0, 1], ['Custom', 0, 2], ['Later', 1, 2],
  ]);
  const recorded = event.matches[0];
  recorded.results.push({ at: Date.now(), card: blankCard('engage', 'alliance'), calls: {}, note: '' });
  moveQualification(event, event.matches[2].id, -1);
  assert.equal(event.matches[0], recorded);
  assert.deepEqual(event.matches.map(match => [match.label, match.slot, match.field]), [
    ['Opening', 0, 1], ['Later', 1, 2], ['Custom', 2, 2],
  ]);
  assert.equal(nextMatch(event).label, 'Later');
  assert.equal(qualificationCounts(event).get(a), 2);
  assert.throws(() => add('Duplicate team', a, a, 1), /different teams/);
  const imported = readBackup(JSON.stringify({ format: 'fielddesk-event', version: 1, event }));
  assert.equal(imported.matches[2].preferredField, 2);
});

test('promoting a later match and changing its teams reflows the queue around recorded matches', () => {
  const event = makeEvent('engage', 'Phone queue', { fields: 2, start: '09:00' });
  event.teams = parseRoster('101A\n202B\n303C\n404D', []).teams;
  const [a, b, c, d] = event.teams.map(team => team.id);
  const add = (label, red, blue, position) => saveQualification(event, { label, red: [red], blue: [blue], preferredField: 0, position });
  add('Opening', a, b, 0);
  add('Originally next', c, d, 1);
  add('Later', c, a, 2);
  const [recorded, skipped, later] = event.matches;
  recorded.results.push({ at: Date.now(), card: blankCard('engage', 'alliance'), calls: {}, note: '' });
  promoteQualification(event, later.id, 2);
  assert.equal(nextMatch(event, 2).id, later.id);
  assert.deepEqual(event.matches.map(match => match.id), [recorded.id, later.id, skipped.id]);
  saveQualification(event, { id: later.id, label: later.label, red: [c], blue: [d], preferredField: 2, position: 0 });
  assert.deepEqual(event.matches.map(match => [match.label, match.slot, match.field]), [
    ['Opening', 0, 1], ['Later', 0, 2], ['Originally next', 1, 1],
  ]);
  assert.equal(event.matches[0], recorded);
  assert.throws(() => promoteQualification(event, recorded.id, 2), /no longer queued/);
});

test('four controllers share a desk while acknowledgements and disconnects stay per device', async t => {
  const app = siteServer({ store: memoryRooms() });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const target = randomUUID();
  const snapshot = { target, stage: 'score' };
  const post = async (operation, data, headers = {}) => {
    const res = await fetch(`${base}/api/remote/${operation}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data),
    });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await post('create', { snapshot }, { Origin: 'https://elsewhere.example' })).status, 403);
  const created = await post('create', { snapshot });
  assert.equal(created.status, 201);
  assert.match(created.data.qr, /^data:image\//);
  const { code, token } = created.data;
  assert.equal(new URL(created.data.url).hash, `#${code}`);
  const controller = { code, token: randomBytes(32).toString('hex') };
  const host = { code, token };
  assert.equal((await post('read', controller)).status, 404);
  assert.equal((await post('join', controller)).status, 200);
  const matchId = randomUUID();
  const laterId = randomUUID();
  const redId = randomUUID();
  const blueId = randomUUID();
  const competition = { id: randomUUID(), name: 'Spring scrimmage', game: 'engage',
    teams: { [redId]: { number: '100A', name: '' }, [blueId]: { number: '200B', name: '' } },
    ranks: [[1, redId, 10]], skills: [],
    matches: [{ id: matchId, label: 'Custom qualifier', red: [redId], blue: [blueId], field: 1, time: '', custom: true, editable: true, status: 'scheduled' },
      { id: laterId, label: 'Later qualifier', red: [redId], blue: [blueId], field: 1, time: '', custom: false, editable: true, status: 'scheduled' }] };
  const second = { code, token: randomBytes(32).toString('hex') };
  assert.equal((await post('join', second)).status, 200);
  for (let index = 0; index < 2; index++) {
    assert.equal((await post('join', { code, token: randomBytes(32).toString('hex') })).status, 200);
  }
  assert.equal((await post('join', { code, token: randomBytes(32).toString('hex') })).status, 409);
  assert.equal((await post('host', { ...controller, acks: [], snapshot })).status, 404);
  assert.equal((await post('peek', controller)).status, 404);
  const command = { target, id: randomUUID(), action: 'step', key: 'bag.4.yellow', value: 1 };
  assert.equal((await post('command', { ...controller, command: { ...command, target: 'old' } })).status, 409);
  assert.equal((await post('command', { ...controller, command: { ...command, value: 12 } })).status, 400);
  await post('command', { ...controller, command });
  await post('command', { ...controller, command });
  const followup = { ...command, id: randomUUID(), key: 'bag.0.yellow' };
  assert.equal((await post('command', { ...controller, commands: [command, followup, followup] })).status, 200);
  const invalid = [{ ...command, id: randomUUID() }, { ...command, id: randomUUID(), target: 'old' }];
  assert.equal((await post('command', { ...controller, commands: invalid })).status, 409);
  const pending = await post('peek', host);
  assert.equal(pending.data.connected, true);
  assert.deepEqual(pending.data.commands.map(item => item.id), [command.id, followup.id]);
  const ack = { id: command.id, ok: true };
  const acks = [ack, { id: followup.id, ok: true }];
  assert.deepEqual((await post('host', { ...host, acks, snapshot })).data.commands, []);
  assert.deepEqual((await post('read', { ...controller, heartbeat: false })).data.acknowledgements.map(item => item.id),
    [command.id, followup.id]);
  assert.deepEqual((await post('read', { ...second, heartbeat: false })).data.acknowledgements, []);
  const solo = { target, id: randomUUID(), action: 'open-solo', value: { teamId: randomUUID(), mode: 'coding' } };
  assert.equal((await post('command', { ...controller, commands: [solo] })).status, 200);
  assert.equal((await post('peek', host)).data.commands[0].value.mode, 'coding');
  const checkIn = { target, id: randomUUID(), action: 'team-status', value: { teamId: randomUUID(), field: 'checked', value: true } };
  const invalidCheckIn = { ...checkIn, value: { ...checkIn.value, field: 'name' } };
  assert.equal((await post('command', { ...controller, command: invalidCheckIn })).status, 400);
  const awards = { target, id: randomUUID(), action: 'awards', value: true };
  assert.equal((await post('command', { ...controller, commands: [checkIn, awards] })).status, 200);
  assert.deepEqual((await post('peek', host)).data.commands.map(item => item.action), ['open-solo', 'team-status', 'awards']);
  const anotherStep = { ...command, id: randomUUID() };
  assert.equal((await post('command', { ...second, command: anotherStep })).status, 200);
  assert.equal((await post('leave', controller)).status, 200);
  assert.deepEqual((await post('peek', host)).data.commands.map(item => item.id), [anotherStep.id]);
  assert.equal((await post('host', { ...host, acks: [{ id: anotherStep.id, ok: true }], snapshot: { ...snapshot, stage: 'queue', queue: { id: matchId } }, competition })).status, 200);
  const overview = await post('read', { ...second, heartbeat: false });
  assert.deepEqual(overview.data.competition, competition);
  const unchanged = await post('read', { ...second, heartbeat: false, competitionRevision: overview.data.competitionRevision });
  assert.equal(Object.hasOwn(unchanged.data, 'competition'), false);
  const select = { target, id: randomUUID(), action: 'open-match', value: matchId };
  assert.equal((await post('command', { ...second, command: { ...select, value: randomUUID() } })).status, 409);
  assert.equal((await post('command', { ...second, command: select })).status, 200);
  assert.equal((await post('peek', host)).data.commands[0].value, matchId);
  const edit = { target, id: randomUUID(), action: 'edit-match-teams', value: { matchId, red: [blueId], blue: [redId] } };
  assert.equal((await post('command', { ...second, command: { ...edit, value: { ...edit.value, matchId: laterId } } })).status, 409);
  assert.equal((await post('command', { ...second, command: edit })).status, 200);
  const promote = { target, id: randomUUID(), action: 'queue-match', value: laterId };
  assert.equal((await post('command', { ...second, command: promote })).status, 200);
  assert.deepEqual((await post('peek', host)).data.commands.map(item => item.action), ['open-match', 'edit-match-teams', 'queue-match']);
  assert.equal((await post('close', host)).status, 200);
  assert.equal((await post('read', controller)).status, 404);
  assert.equal((await post('read', second)).status, 404);
});

test('a display link serves multiple viewers and can only be updated or stopped by the desk', async t => {
  const app = siteServer({ store: memoryRooms() });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = async (action, body) => {
    const response = await fetch(`${base}/api/remote/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return [response.status, await response.json()];
  };
  const event = { name: 'Test event', teams: {}, matches: [], ranks: [], skills: [] };
  const sentAt = Date.now();
  const snapshot = { title: 'Test match', total: 5, deadline: sentAt + 60_000 };
  const [created, room] = await post('display-create', { snapshot, event, sentAt });
  assert.equal(created, 201);
  const [code, token] = new URL(room.url).hash.slice(1).split('.');
  assert.equal(code, room.code);
  assert.notEqual(room.token, token);
  const viewer = { code, token };
  const desk = { code, token: room.token };
  const results = await Promise.all(Array.from({ length: 8 }, () => post('display-read', viewer)));
  for (const [status, data] of results) {
    assert.equal(status, 200);
    assert.equal(data.snapshot.total, 5);
    assert.equal(data.event.name, event.name);
    assert.ok(Math.abs(data.snapshot.deadline - data.serverTime - 60_000) < 1500);
  }
  assert.equal((await post('display-sync', { ...viewer, snapshot, sentAt }))[0], 404);
  assert.equal((await post('display-close', viewer))[0], 404);
  assert.equal((await post('join', viewer))[0], 404);
  assert.equal((await post('display-read', desk))[0], 404);
  assert.equal((await post('display-sync', { ...desk, snapshot: { ...snapshot, total: 20 }, sentAt }))[0], 200);
  const [, update] = await post('display-read', { ...viewer, revision: 1, eventRevision: 1 });
  assert.equal(update.snapshot.total, 20);
  assert.equal(Object.hasOwn(update, 'event'), false);
  assert.equal((await post('display-close', desk))[0], 200);
  assert.equal((await post('display-read', viewer))[0], 404);
});

test('participant links publish only the event schedule and rankings to independent viewers', async t => {
  const publicOrigin = 'https://fielddesk.example';
  const app = siteServer({ env: { FIELDDESK_ORIGIN: publicOrigin }, store: memoryRooms() });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  async function post(action, body) {
    const response = await fetch(`${base}/api/remote/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: publicOrigin }, body: JSON.stringify(body),
    });
    return [response.status, await response.json()];
  }

  const event = makeEvent('engage', 'Robotics day', { start: '09:00', rounds: 2 });
  event.teams = parseRoster('100A, Circuit Breakers\n200B, Bolts', []).teams;
  event.matches = createSchedule(event);
  const initial = participantSchedule(event);
  assert.deepEqual(initial.ranks, []);
  assert.equal(initial.matches[0].time, '9:00 AM');
  const { id: teamId } = event.teams[0];
  const [created, room] = await post('participants-create', { snapshot: { total: 100 }, event: { ...initial,
    officials: ['Unshared data'], teams: { ...initial.teams, [teamId]: { ...initial.teams[teamId], checked: true } },
    matches: initial.matches.map(match => ({ ...match, score: 100, note: 'Unshared note' })),
  } });
  assert.equal(created, 201);
  const url = new URL(room.url);
  assert.equal(url.origin, publicOrigin);
  assert.equal(url.pathname, '/participants');
  assert.match(room.qr, /^data:image\//);
  assert.equal((await fetch(`${base}${url.pathname}`)).status, 200);
  const [code, token] = url.hash.slice(1).split('.');
  const viewer = { code, token };
  const desk = { code, token: room.token };
  assert.notEqual(token, room.token);
  for (const [status, data] of await Promise.all([post('participants-read', viewer), post('participants-read', viewer)])) {
    assert.equal(status, 200);
    assert.deepEqual(data, { online: true, eventRevision: 1, event: initial });
  }
  for (const action of ['participants-sync', 'participants-close', 'display-read', 'join']) {
    assert.equal((await post(action, viewer))[0], 404);
  }
  assert.equal((await post('participants-read', desk))[0], 404);
  assert.equal((await post('participants-sync', { ...desk, event: { ...initial, id: randomUUID() } }))[0], 400);

  const card = blankCard(event.game, 'alliance');
  card.values['bag.1.red'] = 1;
  const at = Date.now();
  event.matches[0].results.push({ at, card, calls: {}, note: 'Desk note',
    timeline: { through: 19, samples: [[0, 0], [7, 5]] } });
  const updated = participantSchedule(event);
  assert.equal(updated.matches[0].status, 'complete');
  assert.equal(updated.ranks[0][2], 5);
  assert.deepEqual(updated.matches[0].result, { at, points: [5], timeline: { through: 19, samples: [[0, 0], [15, 5], [19, 5]] } });
  const withPrivateFields = { ...updated, matches: updated.matches.map(match => match.result ? {
    ...match, result: { ...match.result, note: 'Desk note', card, timeline: { ...match.result.timeline, scorer: 'Desk only' } },
  } : match) };
  assert.equal((await post('participants-sync', { ...desk, event: withPrivateFields }))[0], 200);
  const [, change] = await post('participants-read', { ...viewer, eventRevision: 1 });
  assert.deepEqual(change.event, updated);
  const [, current] = await post('participants-read', { ...viewer, eventRevision: 2 });
  assert.deepEqual(current, { online: true, eventRevision: 2 });
  assert.equal((await post('participants-close', desk))[0], 200);
  assert.equal((await post('participants-read', viewer))[0], 404);
});

test('score timelines keep the last entry in each second and preserve timed scores separately from the final result', () => {
  const samples = [];
  recordTimedScore(samples, 0, { red: 0, blue: 0 });
  recordTimedScore(samples, 6, { red: 3, blue: 0 });
  recordTimedScore(samples, 6, { red: 6, blue: 0 });
  recordTimedScore(samples, 21, { red: 3, blue: 5 });
  assert.equal(recordTimedScore(samples, 22, { red: 3, blue: 5 }), false);
  const timeline = { through: 23, samples };
  assert.equal(validTimeline(timeline, 'achieve', 'alliance'), true);
  assert.deepEqual(scoreAt(timeline, 5), [0, 0, 0]);
  assert.deepEqual(scoreAt(timeline, 20), [6, 6, 0]);
  assert.deepEqual(timelineCheckpoints(timeline, 'achieve'), { through: 23, samples: [[0, 0, 0], [15, 6, 0], [23, 3, 5]] });

  const event = makeEvent('achieve', 'Score review', { rounds: 2 });
  event.teams = parseRoster('101A\n202B\n303C\n404D', []).teams;
  event.matches = createSchedule(event);
  const card = blankCard(event.game, 'alliance');
  card.values['park.red1'] = 1;
  const saved = { at: Date.now(), card, calls: {}, note: '' };
  event.matches[0].results.push({ ...saved, timeline });
  event.matches[1].results.push(saved);
  const backup = () => readBackup(JSON.stringify({ format: 'fielddesk-event', version: 1, event }));
  const restored = backup();
  assert.deepEqual(restored.matches[0].results[0].timeline, timeline);
  assert.equal(restored.matches[0].results[0].card.values['park.red1'], 1);
  assert.equal(restored.matches[1].results[0].timeline, undefined);
  event.matches[0].results[0].timeline = { ...timeline, through: 4 };
  assert.equal(backup().matches[0].results[0].timeline, undefined);
});

test('Pinnacle calculates autonomous points, rejects a foul, and retains legacy awards', () => {
  const card = cleanCard('achieve', 'alliance', { values: { 'auto.red': 1 } });
  assert.equal(evaluate('achieve', 'alliance', card).ranking.red.auto, 1);
  Object.assign(card.values, {
    'auto.red.recorded': 1, 'auto.red.cups': 3, 'auto.red.pins': 4, 'auto.red.goals': 1, 'auto.red.roller': 1,
  });
  assert.equal(evaluate('achieve', 'alliance', card).ranking.red.auto, 0);
  card.values['auto.red.goals'] = 2;
  assert.equal(evaluate('achieve', 'alliance', card).ranking.red.auto, 1);
  card.values['auto.red.foul'] = 1;
  assert.equal(evaluate('achieve', 'alliance', card).ranking.red.auto, 0);
  assert.equal(cleanCard('achieve', 'alliance', card).values['auto.red.roller'], 1);
});

test('Pinnacle scores both neutral rollers independently and uses the shared alliance rollers', () => {
  const card = cleanCard('achieve', 'alliance', { values: {
    'red.red': 2, 'red.cup': 2, 'red.yellow': 4, 'red2.red': 1, 'red2.yellow': 1, 'red.roller': 'blue',
    'blue.blue': 1, 'blue2.yellow': 1, 'blue.roller': 'blue',
    'neutral.red': 1, 'neutral.blue': 1, 'neutral.yellow': 1, 'neutral.cup': 2, 'neutral.roller': 'red',
    'neutral2.red': 1, 'neutral2.yellow': 2, 'neutral2.cup': 1, 'neutral2.roller': 'blue',
    'center.red': 1, 'center.blue': 1, 'center.yellow': 1, 'center.cup': 2,
    'park.red1': 1, 'stack.red': 1,
  } });
  const score = evaluate('achieve', 'alliance', card);
  assert.deepEqual(score.goals, {
    red: { red: 12, blue: 0 }, red2: { red: 5, blue: 0 },
    blue: { red: 0, blue: 5 }, blue2: { red: 0, blue: 5 },
    neutral: { red: 16, blue: 7 }, neutral2: { red: 7, blue: 15 }, center: { red: 10, blue: 10 },
  });
  assert.deepEqual([score.red, score.blue, score.ranking.red.end], [71, 42, 1]);
  assert.equal(limitFor('achieve', card, 'red2.red'), 19);
});

test('Older Pinnacle cards retain their counts when new goal fields are added', () => {
  const legacy = { values: {
    'red.red': 2, 'red.roller': 'red', 'red.yellow': 1, 'neutral.blue': 1, 'neutral.yellow': 1,
    'neutral.roller': 'blue', 'neutral.cup': 1, 'center.yellow': 2, 'solo.moved': 1,
  }, stop: 7 };
  const upgraded = cleanCard('achieve', 'driving', legacy);
  assert.deepEqual(evaluate('achieve', 'driving', upgraded), evaluate('achieve', 'driving', legacy));
  assert.equal(evaluate('achieve', 'driving', upgraded).total, 41);
  assert.equal(upgraded.stop, 7);
  upgraded.values['neutral2.yellow'] = 2;
  upgraded.values['neutral2.roller'] = 'red';
  assert.equal(evaluate('achieve', 'driving', upgraded).total, 51);
});

test('The prestart countdown is separate from match time and can be canceled between phases', () => {
  const clock = new MatchClock(() => {}, false);
  clearInterval(clock.interval);
  clock.reset('achieve', 'alliance', false);
  clock.toggle();
  assert.equal(clock.status, 'countdown');
  assert.equal(clock.elapsedSeconds, 0);
  assert.equal(clock.remaining, 15);
  assert.equal(clock.deadline, null);
  assert.ok(clock.countdownLeft() > 2900 && clock.countdownLeft() <= 3000);
  clock.countdownUntil = Date.now() - 1;
  const start = clock.countdownUntil;
  clock.tick();
  assert.equal(clock.status, 'running');
  assert.equal(clock.deadline, start + 15_000);
  clock.deadline = Date.now() - 1;
  clock.tick();
  assert.equal(clock.status, 'break');
  assert.equal(clock.elapsedSeconds, 15);
  clock.toggle();
  assert.equal(clock.remaining, 105);
  clock.toggle();
  assert.equal(clock.status, 'break');
  assert.equal(clock.countdownLeft(), 0);
  assert.equal(clock.elapsedSeconds, 15);
});

test('pasted rosters deduplicate and desk queue follows field assignments', () => {
  const event = makeEvent('engage', 'QA', { rounds: 2, fields: 2, start: '08:30' });
  const { teams, skipped } = parseRoster('101a, Bolts\n202B\n303C\tRobits\n404D, Move\n101A', []);
  assert.equal(skipped, 1);
  assert.equal(teams.length, 4);
  assert.equal(teams[0].number, '101A');
  assert.equal(teams[2].name, 'Robits');
  assert.throws(() => parseRoster('<invalid>', []));
  event.teams.push(...teams);
  event.matches = createSchedule(event);
  const match = nextMatch(event, 2);
  assert.equal(match.field, 2);
  const card = blankCard('engage', 'alliance');
  card.values['bag.4.yellow'] = 1;
  match.results.push({ card, calls: {}, at: Date.now(), note: '' });
  assert.equal(matchPoints('engage', match, match).total, 50);
  assert.notEqual(nextMatch(event, 2).id, match.id);
});
