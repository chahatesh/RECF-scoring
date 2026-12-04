import { createHash, randomBytes } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { memoryRooms, postgresRooms } from './rooms.mjs';

const SYMBOLS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_MS = 2 * 60 * 60 * 1000;
const RECONNECT_MS = 15_000;
const REQUEST_LIMIT = 32 * 1024;
const DISPLAY_LIMIT = 1024 * 1024;
const COMMAND_TTL = 20_000;
const ACTIONS = new Set(['step', 'set', 'toggle', 'roller', 'stop', 'clock', 'reset-clock', 'undo', 'save', 'next', 'open-solo', 'team-status', 'awards']);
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

const phoneView = (room, now) => ({
  snapshot: room.snapshot, hostOnline: now - room.hostSeen < RECONNECT_MS,
  acknowledgements: room.acks, snapshotAge: now - room.hostSeen,
});
const hostView = (room, now) => ({
  connected: now - room.phoneSeen < RECONNECT_MS,
  paired: !!room.phone,
  commands: room.commands.filter(command => now - command.issued < COMMAND_TTL),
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

export function remoteAPI(env = process.env, suppliedStore) {
  const store = suppliedStore ?? (env.DB_HOST ? postgresRooms(env) : env.FIELDDESK_DEV === '1' ? memoryRooms() : REMOTE);
  let windowStart = 0;
  let attempts = 0;

  function limitCreation(now) {
    if (now - windowStart >= 60_000) { windowStart = now; attempts = 0; }
    if (++attempts > 20) reject(429, 'Too many new sessions. Try again in a minute.');
  }

  async function displayRequest(operation, body, origin, now) {
    if (operation === 'display-create') {
      const snapshot = displaySnapshot(body.snapshot, body.sentAt, now);
      const event = displayEvent(body.event);
      limitCreation(now);
      await store.ready();
      const token = newToken();
      const viewer = newToken();
      const code = newCode();
      const room = { kind: 'display', code, host: digest(token), viewer: digest(viewer), snapshot, event,
        revision: 1, eventRevision: 1, hostSeen: now, expires: now + SESSION_MS };
      if (!await store.create(room)) reject(429, 'Could not open a shared display. Try again.');
      const url = new URL('/?display=1', origin);
      url.hash = `${code}.${viewer}`;
      return { code, token, url: url.href, qr: pairingQR(url.href) };
    }
    if (!validCode(body.code) || !validToken(body.token)) noSession();
    const tokenHash = digest(body.token);
    if (operation === 'display-read') {
      return store.inspect(body.code, room => {
        if (room.kind !== 'display' || room.viewer !== tokenHash) noSession();
        return { revision: room.revision, eventRevision: room.eventRevision, serverTime: Date.now(),
          online: now - room.hostSeen < RECONNECT_MS,
          snapshot: room.revision === body.revision ? undefined : room.snapshot,
          event: room.eventRevision === body.eventRevision ? undefined : room.event };
      });
    }
    if (operation !== 'display-sync' && operation !== 'display-close') reject(404, 'Unknown display request.');
    return store.use(body.code, room => {
      if (room.kind !== 'display' || room.host !== tokenHash) noSession();
      if (operation === 'display-close') {
        room.closed = true;
        return { closed: true };
      }
      if (body.snapshot !== undefined) {
        room.snapshot = displaySnapshot(body.snapshot, body.sentAt, now);
        room.revision++;
      }
      if (body.event !== undefined) {
        room.event = displayEvent(body.event);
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
      const body = await readJSON(req, ['display-create', 'display-sync'].includes(operation) ? DISPLAY_LIMIT : REQUEST_LIMIT);
      const now = Date.now();
      if (operation.startsWith('display-')) {
        const result = await displayRequest(operation, body, origin, now);
        if (result === null) noSession();
        return send(res, operation === 'display-create' ? 201 : 200, result);
      }
      if (operation === 'create') {
        if (!validateSnapshot(body.snapshot)) reject(400, 'Open the scorekeeper and try again.');
        limitCreation(now);
        await store.ready();
        const token = newToken();
        const code = newCode();
        const room = {
          code, host: digest(token), phone: null, snapshot: body.snapshot,
          hostSeen: now, phoneSeen: 0, expires: now + SESSION_MS, commands: [], acks: [],
        };
        if (!await store.create(room)) reject(429, 'Could not create a session. Try connecting again.');
        const url = new URL('/?controller=1', origin);
        url.hash = code;
        send(res, 201, { code, token, url: url.href, qr: pairingQR(url.href) });
        return;
      }

      if (!validCode(body.code) || !validToken(body.token)) reject(400, 'Enter a valid pairing code.');
      if (!['join', 'host', 'peek', 'read', 'command', 'leave', 'close'].includes(operation)) reject(404, 'Unknown controller request.');
      const tokenHash = digest(body.token);
      if (operation === 'peek' || (operation === 'read' && body.heartbeat === false)) {
        const desk = operation === 'peek';
        const result = await store.inspect(body.code, room => {
          if (room.kind === 'display' || (desk ? room.host : room.phone) !== tokenHash) noSession();
          return desk ? hostView(room, now) : phoneView(room, now);
        });
        if (result === null) noSession();
        return send(res, 200, result);
      }
      const result = await store.use(body.code, room => {
        if (room.kind === 'display') noSession();
        if (operation === 'join') {
          if (now - room.hostSeen >= RECONNECT_MS) reject(409, 'The scoring desk is offline. Open it and try again.');
          if (room.phone && room.phone !== tokenHash) reject(409, 'A phone is already paired. End that session at the desk first.');
          room.phone = tokenHash;
          room.phoneSeen = now;
          return phoneView(room, now);
        }
        if (['host', 'close'].includes(operation)) {
          if (room.host !== tokenHash) noSession();
          if (operation === 'close') { room.closed = true; return { closed: true }; }
          if (!validateSnapshot(body.snapshot) || !Array.isArray(body.acks) || body.acks.length > 40) reject(400, 'Invalid desk update.');
          const acks = body.acks.filter(item => isObject(item) && validId(item.id) && typeof item.ok === 'boolean');
          const confirmed = new Set(acks.map(item => item.id));
          room.acks = [...room.acks, ...acks.filter(item => !room.acks.some(recent => recent.id === item.id))
            .map(item => ({ id: item.id, ok: item.ok, message: String(item.message ?? '').slice(0, 140) }))].slice(-40);
          room.commands = room.commands.filter(cmd => !confirmed.has(cmd.id) && now - cmd.issued < COMMAND_TTL);
          room.snapshot = body.snapshot;
          room.hostSeen = now;
          room.expires = now + SESSION_MS;
          return hostView(room, now);
        }
        if (room.phone !== tokenHash) noSession();
        if (operation === 'leave') {
          room.phone = null; room.phoneSeen = 0; room.commands = []; room.acks = [];
          return { left: true };
        }
        room.phoneSeen = now;
        if (operation === 'read') return phoneView(room, now);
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
          if (room.commands.length >= 40) reject(429, 'The desk is catching up. Try again in a moment.');
          room.commands.push({ id, action, key, value, target, issued: now });
          known.add(id);
        }
        return { queued: true };
      });
      if (result === null) noSession();
      send(res, 200, result);
    } catch (error) {
      if (error instanceof HttpIssue) send(res, error.status, { error: error.message });
      else {
        console.error('FieldDesk controller storage request failed', error.code || error.name);
        send(res, 503, { error: 'Controller service is temporarily unavailable. Try again shortly.' });
      }
    }
  };
}
