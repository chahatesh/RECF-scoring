import { createHash, randomBytes } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { memoryRooms, postgresRooms } from './rooms.mjs';
import { validTimeline } from '../dist/score-timeline.mjs';

const SYMBOLS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_MS = 2 * 60 * 60 * 1000;
const RECONNECT_MS = 15_000;
const REQUEST_LIMIT = 32 * 1024;
const DISPLAY_LIMIT = 1024 * 1024;
const COMMAND_TTL = 20_000;
const ACTIONS = new Set(['step', 'set', 'toggle', 'roller', 'stop', 'clock', 'reset-clock', 'undo', 'save', 'next', 'open-match', 'queue-match', 'edit-match-teams', 'open-solo', 'team-status', 'awards']);
const REMOTE = {
  ready: async () => { throw new Error('Controller storage unavailable'); },
};
const digest = token => createHash('sha256').update(token).digest('hex');
const validToken = token => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
const validId = id => typeof id === 'string' && /^[\da-f-]{36}$/i.test(id);
const validCode = code => typeof code === 'string' && /^[A-HJ-NP-Z2-9]{8}$/.test(code);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const newToken = () => randomBytes(32).toString('hex');
const newCode = () => [...randomBytes(8)].map(byte => SYMBOLS[byte % SYMBOLS.length]).join('');

function pairingQR(url) {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  return qr.createDataURL(5, 15);
}

class HttpIssue extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const reject = (status, message) => { throw new HttpIssue(status, message); };
const noSession = () => reject(404, 'Pairing session expired. Ask the desk for a new code.');
const validateSnapshot = value => isObject(value) && typeof value.target === 'string' && value.target.length <= 160;

function validateCommand(cmd) {
  if (!isObject(cmd) || !validId(cmd.id) || !ACTIONS.has(cmd.action) || typeof cmd.target !== 'string' || cmd.target.length > 160) return false;
  if (['step', 'set', 'toggle', 'roller'].includes(cmd.action) && (typeof cmd.key !== 'string' || !/^[a-z0-9.]{1,42}$/.test(cmd.key))) return false;
  if (cmd.action === 'step') return cmd.value === 1 || cmd.value === -1;
  if (cmd.action === 'set' || cmd.action === 'stop') return Number.isInteger(cmd.value) && cmd.value >= 0 && cmd.value <= 500;
  if (cmd.action === 'clock') return ['ready', 'countdown', 'running', 'paused', 'break', 'done'].includes(cmd.value);
  if (cmd.action === 'roller') return ['red', 'blue', 'yellow'].includes(cmd.value);
  if (['open-match', 'queue-match'].includes(cmd.action)) return validId(cmd.value);
  if (cmd.action === 'edit-match-teams') {
    const change = cmd.value;
    const side = ids => Array.isArray(ids) && ids.length >= 1 && ids.length <= 2 && ids.every(validId);
    return isObject(change) && validId(change.matchId) && side(change.red) && side(change.blue);
  }
  if (cmd.action === 'open-solo') return isObject(cmd.value) && validId(cmd.value.teamId) && ['driving', 'coding'].includes(cmd.value.mode);
  if (cmd.action === 'team-status') return isObject(cmd.value) && validId(cmd.value.teamId)
    && ['checked', 'inspected'].includes(cmd.value.field) && typeof cmd.value.value === 'boolean';
  if (cmd.action === 'awards') return typeof cmd.value === 'boolean';
  if (cmd.action === 'save') {
    const data = cmd.value;
    return isObject(data) && typeof data.note === 'string' && data.note.length <= 500 && typeof data.advance === 'boolean'
      && isObject(data.calls) && Object.entries(data.calls).length <= 4
      && Object.entries(data.calls).every(([id, call]) => validId(id) && isObject(call)
        && ['clear', 'warning', 'yellow', 'red', 'absent'].includes(call.status)
        && typeof call.rule === 'string' && call.rule.length <= 50);
  }
  return true;
}

async function readJSON(req, limit = REQUEST_LIMIT) {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) reject(415, 'Use JSON for controller requests.');
  if (Number(req.headers['content-length']) > limit) reject(413, 'Request is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) reject(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!isObject(parsed)) throw new Error();
    return parsed;
  } catch {
    reject(400, 'Invalid controller request.');
  }
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}

const phones = room => room.phones ?? (room.phone ? { [room.phone]: room.phoneSeen } : {});

function phoneRoom(room) {
  if (room.phones) return;
  room.phones = phones(room);
  const attach = entry => ({ ...entry, phone: room.phone });
  room.commands = room.commands.map(attach);
  room.acks = room.acks.map(attach);
  delete room.phone;
  delete room.phoneSeen;
}

function phoneView(room, now, token, knownRevision = 0) {
  const competitionRevision = room.competitionRevision ?? 0;
  return {
    snapshot: room.snapshot, hostOnline: now - room.hostSeen < RECONNECT_MS,
    acknowledgements: room.acks.filter(entry => (entry.phone ?? room.phone) === token).map(({ phone, ...entry }) => entry),
    snapshotAge: now - room.hostSeen, competitionRevision,
    ...(competitionRevision !== knownRevision && { competition: room.competition ?? null }),
  };
}
const hostView = (room, now) => ({
  connected: Object.values(phones(room)).some(seen => now - seen < RECONNECT_MS),
  paired: Object.keys(phones(room)).length > 0,
  commands: room.commands.filter(command => now - command.issued < COMMAND_TTL).map(({ phone, ...command }) => command),
});

function displaySnapshot(snapshot, sentAt, now) {
  if (!isObject(snapshot) || typeof snapshot.title !== 'string' || snapshot.title.length > 250 || !Number.isFinite(sentAt)) {
    reject(400, 'Invalid field display update.');
  }
  const rebase = stamp => Number.isFinite(stamp) ? now + Math.min(125_000, Math.max(-5_000, stamp - sentAt)) : null;
  return { ...snapshot, clockKey: snapshot.deadline || snapshot.countdownUntil || null,
    deadline: rebase(snapshot.deadline), countdownUntil: rebase(snapshot.countdownUntil) };
}

function displayEvent(event) {
  if (event === null) return null;
  if (!isObject(event) || !isObject(event.teams) || !Array.isArray(event.matches)
    || !Array.isArray(event.ranks) || !Array.isArray(event.skills)) reject(400, 'Invalid display schedule.');
  return event;
}

function participantEvent(event, controller = false) {
  if (!displayEvent(event) || !validId(event.id) || !['engage', 'achieve'].includes(event.game)
    || typeof event.name !== 'string' || !event.name.trim() || event.name.length > 100
    || Object.keys(event.teams).length > 128 || event.matches.length > 1600
    || event.ranks.length > 128 || event.skills.length > 128) reject(400, 'Invalid participant schedule.');
  const cleanText = (value, limit) => {
    if (typeof value !== 'string' || value.length > limit) reject(400, 'Invalid participant schedule.');
    return value;
  };
  const teams = Object.fromEntries(Object.entries(event.teams).map(([id, team]) => {
    if (!validId(id) || !isObject(team)) reject(400, 'Invalid participant team.');
    return [id, { number: cleanText(team.number, 18), name: cleanText(team.name, 80) }];
  }));
  const side = ids => {
    if (!Array.isArray(ids) || ids.length > 2 || !ids.every(id => typeof id === 'string' && Object.hasOwn(teams, id))) {
      reject(400, 'Invalid participant match teams.');
    }
    return ids;
  };
  function publicResult(result) {
    if (!isObject(result) || !Number.isSafeInteger(result.at) || result.at < 0 || result.at > 8.64e15
      || !Array.isArray(result.points) || result.points.length !== (event.game === 'engage' ? 1 : 2)
      || !result.points.every(value => Number.isSafeInteger(value) && value >= 0)) reject(400, 'Invalid participant score.');
    const timeline = result.timeline;
    if (timeline !== undefined && (!validTimeline(timeline, event.game, 'alliance') || timeline.samples.length > 9)) {
      reject(400, 'Invalid participant score timeline.');
    }
    return { at: result.at, points: result.points,
      ...(timeline && { timeline: { through: timeline.through, samples: timeline.samples } }) };
  }
  const matches = event.matches.map(match => {
    if (!isObject(match) || !Number.isInteger(match.field) || match.field < 1 || match.field > 4
      || !['scheduled', 'scoring', 'complete', 'waiting', 'bye'].includes(match.status)) reject(400, 'Invalid participant match.');
    const result = match.status === 'complete' && match.result !== undefined ? publicResult(match.result) : undefined;
    if (controller && (!validId(match.id) || typeof match.custom !== 'boolean'
      || (match.editable !== undefined && typeof match.editable !== 'boolean'))) reject(400, 'Invalid controller match.');
    return { label: cleanText(match.label, 42), field: match.field, time: cleanText(match.time, 12),
      red: side(match.red), blue: side(match.blue), status: match.status, ...(result && { result }),
      ...(controller && { id: match.id, custom: match.custom, ...(match.editable !== undefined && { editable: match.editable }) }) };
  });
  const ranking = row => {
    if (!Array.isArray(row) || !Number.isInteger(row[0]) || row[0] < 1 || row[0] > 128
      || typeof row[1] !== 'string' || !Object.hasOwn(teams, row[1]) || !Number.isFinite(row[2]) || row[2] < 0) {
      reject(400, 'Invalid participant ranking.');
    }
    return [row[0], row[1], row[2]];
  };
  return { id: event.id, name: event.name, game: event.game, teams, matches,
    ranks: event.ranks.map(ranking), skills: event.skills.map(ranking) };
}

function updateCompetition(room, data) {
  if (data === undefined) return;
  room.competition = data === null ? null : participantEvent(data, true);
  room.competitionRevision = (room.competitionRevision ?? 0) + 1;
}

export function remoteAPI(env = process.env, suppliedStore) {
  const store = suppliedStore ?? (env.DB_HOST ? postgresRooms(env) : env.FIELDDESK_DEV === '1' ? memoryRooms() : REMOTE);
  async function limit(key, maximum) {
    if (!await store.consume(key, maximum, 60_000)) reject(429, 'Too many requests. Try again in a minute.');
  }

  async function audienceRequest(kind, action, body, origin, now) {
    const projector = kind === 'display';
    const parseEvent = projector ? displayEvent : participantEvent;
    if (action === 'create') {
      const event = parseEvent(body.event);
      const live = projector ? { snapshot: displaySnapshot(body.snapshot, body.sentAt, now), revision: 1 } : {};
      await limit('create', 60);
      await store.ready();
      const token = newToken();
      const viewer = newToken();
      const code = newCode();
      const room = { kind, code, host: digest(token), viewer: digest(viewer), event, ...live,
        eventRevision: 1, hostSeen: now, expires: now + SESSION_MS };
      if (!await store.create(room)) reject(429, 'Could not create a sharing link. Try again.');
      const url = new URL(projector ? '/?display=1' : '/participants', origin);
      url.hash = `${code}.${viewer}`;
      return { code, token, url: url.href, qr: pairingQR(url.href) };
    }
    if (!validCode(body.code) || !validToken(body.token)) noSession();
    const tokenHash = digest(body.token);
    if (action === 'read') {
      return store.inspect(body.code, room => {
        if (room.kind !== kind || room.viewer !== tokenHash) noSession();
        const live = projector ? { revision: room.revision, serverTime: Date.now(),
          snapshot: room.revision === body.revision ? undefined : room.snapshot } : {};
        return { ...live, eventRevision: room.eventRevision,
          online: now - room.hostSeen < RECONNECT_MS,
          event: room.eventRevision === body.eventRevision ? undefined : room.event };
      });
    }
    if (action !== 'sync' && action !== 'close') reject(404, 'Unknown sharing request.');
    return store.use(body.code, room => {
      if (room.kind !== kind || room.host !== tokenHash) noSession();
      if (action === 'close') {
        room.closed = true;
        return { closed: true };
      }
      if (projector && body.snapshot !== undefined) {
        room.snapshot = displaySnapshot(body.snapshot, body.sentAt, now);
        room.revision++;
      }
      if (body.event !== undefined) {
        const event = parseEvent(body.event);
        if (!projector && event.id !== room.event.id) reject(400, 'This link belongs to a different event.');
        room.event = event;
        room.eventRevision++;
      }
      room.hostSeen = now;
      room.expires = now + SESSION_MS;
      return { synced: true };
    });
  }

  return async function route(req, res, path) {
    try {
      if (path === '/api/remote/ready' && req.method === 'GET') {
        await store.ready();
        return send(res, 200, { ready: true });
      }
      if (req.method !== 'POST') reject(405, 'Unsupported controller request.');
      const origin = env.FIELDDESK_ORIGIN || `http://${req.headers.host}`;
      if (req.headers.origin && req.headers.origin !== origin) reject(403, 'Open the controller from FieldDesk.');
      const operation = path.slice('/api/remote/'.length);
      const audience = /^(display|participants)-(create|sync|read|close)$/.exec(operation);
      const largeRequest = ['create', 'host'].includes(operation) || (audience && ['create', 'sync'].includes(audience[2]));
      const body = await readJSON(req, largeRequest ? DISPLAY_LIMIT : REQUEST_LIMIT);
      if (['create', 'host'].includes(operation) && Buffer.byteLength(JSON.stringify(body.snapshot ?? null)) > REQUEST_LIMIT) {
        reject(413, 'The controller snapshot is too large.');
      }
      const now = Date.now();
      if (audience) {
        const [, kind, action] = audience;
        const result = await audienceRequest(kind, action, body, origin, now);
        if (result === null) noSession();
        return send(res, action === 'create' ? 201 : 200, result);
      }
      if (operation === 'create') {
        if (!validateSnapshot(body.snapshot)) reject(400, 'Open the scorekeeper and try again.');
        await limit('create', 60);
        await store.ready();
        const token = newToken();
        const code = newCode();
        const room = {
          code, host: digest(token), phones: {}, snapshot: body.snapshot,
          hostSeen: now, expires: now + SESSION_MS, commands: [], acks: [],
        };
        updateCompetition(room, body.competition);
        if (!await store.create(room)) reject(429, 'Could not create a session. Try connecting again.');
        const url = new URL('/?controller=1', origin);
        url.hash = code;
        send(res, 201, { code, token, url: url.href, qr: pairingQR(url.href) });
        return;
      }

      if (!validCode(body.code) || !validToken(body.token)) reject(400, 'Enter a valid pairing code.');
      if (!['join', 'host', 'peek', 'read', 'command', 'leave', 'close'].includes(operation)) reject(404, 'Unknown controller request.');
      if (operation === 'join') {
        await limit('join:global', 600);
        await limit(`join:${digest(body.code)}`, 30);
      }
      const tokenHash = digest(body.token);
      if (operation === 'peek' || (operation === 'read' && body.heartbeat === false)) {
        const desk = operation === 'peek';
        const result = await store.inspect(body.code, room => {
          if (room.kind || (desk ? room.host !== tokenHash : !Object.hasOwn(phones(room), tokenHash))) noSession();
          return desk ? hostView(room, now) : phoneView(room, now, tokenHash, body.competitionRevision);
        });
        if (result === null) noSession();
        return send(res, 200, result);
      }
      const result = await store.use(body.code, room => {
        if (room.kind) noSession();
        phoneRoom(room);
        if (operation === 'join') {
          if (now - room.hostSeen >= RECONNECT_MS) reject(409, 'The scoring desk is offline. Open it and try again.');
          if (!Object.hasOwn(room.phones, tokenHash) && Object.keys(room.phones).length >= 4) {
            reject(409, 'Four controllers are already paired. Have a controller leave or end pairing at the desk.');
          }
          room.phones[tokenHash] = now;
          return phoneView(room, now, tokenHash);
        }
        if (['host', 'close'].includes(operation)) {
          if (room.host !== tokenHash) noSession();
          if (operation === 'close') { room.closed = true; return { closed: true }; }
          if (!validateSnapshot(body.snapshot) || !Array.isArray(body.acks) || body.acks.length > 40) reject(400, 'Invalid desk update.');
          updateCompetition(room, body.competition);
          const queued = new Map(room.commands.map(command => [command.id, command.phone]));
          const acks = body.acks.filter(item => isObject(item) && validId(item.id) && typeof item.ok === 'boolean' && queued.has(item.id));
          const confirmed = new Set(acks.map(item => item.id));
          room.acks = [...room.acks, ...acks.filter(item => !room.acks.some(recent => recent.id === item.id))
            .map(item => ({ id: item.id, ok: item.ok, phone: queued.get(item.id), message: String(item.message ?? '').slice(0, 140) }))].slice(-160);
          room.commands = room.commands.filter(cmd => !confirmed.has(cmd.id) && now - cmd.issued < COMMAND_TTL);
          room.snapshot = body.snapshot;
          room.hostSeen = now;
          room.expires = now + SESSION_MS;
          return hostView(room, now);
        }
        if (!Object.hasOwn(room.phones, tokenHash)) noSession();
        if (operation === 'leave') {
          delete room.phones[tokenHash];
          room.commands = room.commands.filter(command => command.phone !== tokenHash);
          room.acks = room.acks.filter(entry => entry.phone !== tokenHash);
          return { left: true };
        }
        room.phones[tokenHash] = now;
        if (operation === 'read') return phoneView(room, now, tokenHash, body.competitionRevision);
        if (now - room.hostSeen >= RECONNECT_MS) reject(409, 'The scoring desk is offline. Please retry after it reconnects.');
        const commands = body.commands ?? [body.command];
        if (!Array.isArray(commands) || !commands.length || commands.length > 40 || !commands.every(validateCommand)) {
          reject(400, 'Invalid controller action.');
        }
        room.commands = room.commands.filter(item => now - item.issued < COMMAND_TTL);
        const known = new Set([...room.commands, ...room.acks].map(item => item.id));
        for (const { id, action, key, value, target } of commands) {
          if (known.has(id)) continue;
          if (target !== room.snapshot.target) reject(409, 'The desk changed matches. Check the current scorecard.');
          if (['open-match', 'queue-match', 'edit-match-teams'].includes(action)) {
            const matchId = action === 'edit-match-teams' ? value.matchId : value;
            const match = room.competition?.matches.find(item => item.id === matchId);
            if (room.snapshot.stage !== 'queue' || !match || (action !== 'open-match' && !match.editable)
              || (action === 'edit-match-teams' && room.snapshot.queue?.id !== matchId)) {
              reject(409, 'That match is no longer available in the queue.');
            }
          }
          if (room.commands.length >= 40) reject(429, 'The desk is catching up. Try again in a moment.');
          room.commands.push({ id, action, key, value, target, issued: now, phone: tokenHash });
          known.add(id);
        }
        return { queued: true };
      });
      if (result === null) noSession();
      send(res, 200, result);
    } catch (error) {
      if (error instanceof HttpIssue) { if (error.status === 429) res.setHeader('Retry-After', '60'); send(res, error.status, { error: error.message }); }
      else {
        console.error('FieldDesk controller storage request failed', error.code || error.name);
        send(res, 503, { error: 'Controller service is temporarily unavailable. Try again shortly.' });
      }
    }
  };
}
