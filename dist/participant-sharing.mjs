import { remote } from './controller.mjs';
import { matchPoints, matchSlots, resolvePlayoff, slotTime, soloStandings, standings } from './event.mjs';
import { timelineCheckpoints } from './score-timeline.mjs';

const STORAGE_KEY = 'fielddesk-participant-links-v1';
const HEARTBEAT = 5000;

export function participantRankings(event) {
  const { game } = event;
  const teams = Object.fromEntries(event.teams.map(team => [team.id, { number: team.number, name: team.name }]));
  const ranks = standings(event).filter(row => row.played).map((row, index) =>
    [index + 1, row.team.id, game === 'engage' ? row.avgScore : row.avgRP]);
  const skills = soloStandings(event).filter(row => row.attempts).map(row => [row.place, row.team.id, row.total]);
  return { game, teams, ranks, skills };
}

export function participantSchedule(event, activeMatch) {
  const { id, name, game } = event;
  const matches = event.matches.map(match => {
    const playoff = match.stage === 'playoff' ? resolvePlayoff(event, match) : null;
    const { red, blue } = playoff?.slots ?? matchSlots(event, match);
    let status = match.results.length ? 'complete' : 'scheduled';
    if (playoff) {
      status = playoff.bye ? 'bye' : playoff.winner ? 'complete' : playoff.ready ? 'scheduled' : 'waiting';
    }
    if (status === 'scheduled' && match.id === activeMatch) status = 'scoring';
    const saved = status === 'complete' ? match.results.at(-1) : undefined;
    const points = saved && matchPoints(game, match, { red, blue }, saved);
    const timeline = points && timelineCheckpoints(saved.timeline, game);
    const result = points ? { at: saved.at, points: points.total === undefined ? [points.red, points.blue] : [points.total],
      ...(timeline && { timeline }) } : undefined;
    return { label: match.label, field: match.field, time: slotTime(event, match), red, blue, status, ...(result && { result }) };
  });
  return { id, name, ...participantRankings(event), matches };
}

export function participantPublisher(findEvent, findActiveMatch) {
  let rooms;
  try { rooms = new Map(JSON.parse(sessionStorage.getItem(STORAGE_KEY)) ?? []); }
  catch { rooms = new Map(); }
  const payloads = new Map();
  const published = new Map();
  const creating = new Map();
  let timer;
  let sending = false;

  function remember(id, room) {
    if (room) rooms.set(id, room);
    else {
      rooms.delete(id);
      payloads.delete(id);
      published.delete(id);
    }
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...rooms])); }
    catch { /* Sharing still works for this tab. */ }
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (rooms.size && !sending) timer = setTimeout(publish, delay);
  }

  function refresh() {
    let changed = false;
    for (const id of rooms.keys()) {
      const event = findEvent(id);
      const snapshot = event ? participantSchedule(event, findActiveMatch?.(id)) : null;
      const json = snapshot && JSON.stringify(snapshot);
      if (payloads.get(id)?.json === json) continue;
      payloads.set(id, { event: snapshot, json });
      changed = true;
    }
    if (changed) schedule(0);
  }

  async function stop(id) {
    const room = rooms.get(id);
    if (!room) return;
    try { await remote('participants-close', { code: room.code, token: room.token }); }
    catch (error) { if (error.status !== 404) throw error; }
    if (rooms.get(id) === room) remember(id, null);
  }

  async function publish() {
    sending = true;
    await Promise.all([...rooms].map(async ([id, room]) => {
      const entry = payloads.get(id);
      try {
        if (!entry?.event) {
          await stop(id);
          return;
        }
        await remote('participants-sync', { code: room.code, token: room.token,
          event: published.get(id) === entry.json ? undefined : entry.event });
        if (rooms.get(id) === room) published.set(id, entry.json);
      } catch (error) {
        if (error.status === 404 && rooms.get(id) === room) remember(id, null);
      }
    }));
    sending = false;
    schedule(HEARTBEAT);
  }

  function share(event) {
    const { id } = event;
    if (rooms.has(id)) return Promise.resolve(rooms.get(id));
    if (creating.has(id)) return creating.get(id);
    const data = participantSchedule(event, findActiveMatch?.(id));
    const request = remote('participants-create', { event: data }).then(room => {
      published.set(id, JSON.stringify(data));
      remember(id, room);
      refresh();
      return room;
    }).finally(() => creating.delete(id));
    creating.set(id, request);
    return request;
  }

  return { refresh, share, stop };
}
