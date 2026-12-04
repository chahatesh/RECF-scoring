import { eventChampion, matchPoints, matchSlots, slotTime, soloStandings, standings } from './event.mjs';
import { remote } from './controller.mjs';

const STORAGE_KEY = 'fielddesk-display-room-v1';
const HEARTBEAT = 4500;

export function audienceEvent(event) {
  if (!event) return null;
  return {
    id: event.id, name: event.name, game: event.game, champions: eventChampion(event)?.teams ?? [],
    teams: Object.fromEntries(event.teams.map(({ id, number, name }) => [id, { number, name }])),
    matches: event.matches.map(match => {
      const { id, label, field } = match;
      const { red, blue } = matchSlots(event, match);
      const points = matchPoints(event.game, match, { red, blue });
      const score = points ? points.total ?? `${points.red} – ${points.blue}` : '—';
      return { id, label, field, red, blue, score, time: slotTime(event, match) };
    }),
    ranks: standings(event).filter(row => row.played).map((row, index) =>
      [index + 1, row.team.id, (event.game === 'engage' ? row.avgScore : row.avgRP).toFixed(2)]),
    skills: soloStandings(event).filter(row => row.attempts).map(row => [row.place, row.team.id, row.total]),
  };
}

export function displayPublisher() {
  let room;
  try { room = JSON.parse(sessionStorage.getItem(STORAGE_KEY)); } catch { room = null; }
  let snapshot;
  let latestSource;
  let event;
  let eventKey = '';
  let snapshotKey = '';
  let syncLive = true;
  let syncEvent = true;
  let sending = false;
  let timer;

  function remember(value) {
    room = value;
    try {
      if (value) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch { /* The active link can still sync until this tab closes. */ }
  }

  function prepareSchedule() {
    const next = audienceEvent(latestSource);
    const key = JSON.stringify(next);
    if (eventKey === key) return;
    eventKey = key;
    event = next;
    syncEvent = true;
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (room) timer = setTimeout(publish, delay);
  }

  async function publish() {
    if (!room || !snapshot || sending) return;
    sending = true;
    const active = room;
    const liveChanged = syncLive;
    const scheduleChanged = syncEvent;
    syncLive = false;
    syncEvent = false;
    let retry = false;
    try {
      await remote('display-sync', {
        code: active.code, token: active.token, sentAt: Date.now(),
        snapshot: liveChanged ? snapshot : undefined, event: scheduleChanged ? event : undefined,
      });
    } catch (error) {
      if (active === room) {
        if (error.status === 404) remember(null);
        else {
          syncLive ||= liveChanged;
          syncEvent ||= scheduleChanged;
          retry = true;
        }
      }
    } finally {
      sending = false;
      schedule(retry ? 1200 : syncLive || syncEvent ? 0 : HEARTBEAT);
    }
  }

  return {
    get room() { return room; },
    update(next, source, refreshSchedule = false) {
      latestSource = source;
      const key = JSON.stringify(next);
      if (key !== snapshotKey) {
        snapshot = next;
        snapshotKey = key;
        syncLive = true;
      }
      if (!room) return;
      if (refreshSchedule || (source?.id ?? null) !== (event?.id ?? null)) prepareSchedule();
      if (!sending && (syncLive || syncEvent)) schedule(20);
    },
    async share() {
      if (room) return room;
      prepareSchedule();
      const created = await remote('display-create', { snapshot, event, sentAt: Date.now() });
      remember(created);
      prepareSchedule();
      schedule(0);
      return created;
    },
    async stop() {
      if (!room) return;
      try {
        await remote('display-close', { code: room.code, token: room.token });
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      remember(null);
      clearTimeout(timer);
    },
  };
}

export function followDisplay(hash, update) {
  const match = /^#([A-HJ-NP-Z2-9]{8})\.([a-f0-9]{64})$/.exec(hash);
  if (!match) {
    update({ status: 'invalid' });
    return;
  }
  const [, code, token] = match;
  let revision = 0;
  let eventRevision = 0;
  let status = 'connecting';
  let timer;
  let reading = false;

  async function read() {
    if (reading || status === 'ended') return;
    reading = true;
    const sentAt = Date.now();
    try {
      const data = await remote('display-read', { code, token, revision, eventRevision });
      const offset = (sentAt + Date.now()) / 2 - data.serverTime;
      revision = data.revision;
      eventRevision = data.eventRevision;
      status = data.online ? 'live' : 'offline';
      const snapshot = data.snapshot && { ...data.snapshot,
        deadline: data.snapshot.deadline ? data.snapshot.deadline + offset : null,
        countdownUntil: data.snapshot.countdownUntil ? data.snapshot.countdownUntil + offset : null };
      update({ snapshot, event: data.event, status });
    } catch (error) {
      status = error.status === 404 ? 'ended' : 'offline';
      update({ status });
    } finally {
      reading = false;
      if (status !== 'ended') timer = setTimeout(read, status === 'live' ? 500 : 1200);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !reading) { clearTimeout(timer); read(); }
  });
  read();
}
