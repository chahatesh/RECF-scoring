import { GAMES, MODES, cleanCard } from './rules.mjs';
import { CALLS } from './event.mjs';
import { validTimeline } from './score-timeline.mjs';

const STORE = 'fielddesk-2026-v1';
const GUEST = `${STORE}:guest`;
const LEGACY_OWNER = 'fielddesk-cloud-local-owner';
const workspaceKey = uid => uid ? `${STORE}:${uid}` : GUEST;
export const FIELD_DISPLAY = 'fielddesk-field-display-v1';
export const freshState = () => ({ game: 'engage', mode: 'alliance', active: null, events: [], history: [], drafts: {}, practiceTeams: {}, sound: true, cloud: {} });

function stored(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch { return null; }
}

function savedWorkspace(key) {
  const saved = stored(key);
  if (Array.isArray(saved?.events) && Array.isArray(saved.history) && saved.drafts) return { ...freshState(), ...saved };
}

function legacyOwner() {
  try { return localStorage.getItem(LEGACY_OWNER); } catch { return null; }
}

export function loadState(uid = '') {
  return savedWorkspace(workspaceKey(uid)) ?? (!uid && !legacyOwner() ? savedWorkspace(STORE) : undefined) ?? freshState();
}

export function accountWorkspace(uid) {
  const saved = savedWorkspace(workspaceKey(uid));
  if (saved) return saved;
  const previousOwner = legacyOwner();
  const legacy = savedWorkspace(STORE);
  const guest = savedWorkspace(GUEST);
  const migrateLegacy = legacy && (previousOwner === uid || (!previousOwner && !guest));
  const state = (migrateLegacy && legacy) || guest || freshState();
  if (migrateLegacy && previousOwner === uid) {
    const paths = stored('fielddesk-cloud-bindings-v1') ?? {};
    const revisions = stored('fielddesk-cloud-revisions-v1') ?? {};
    for (const { id } of state.events) {
      const path = paths[`${uid}:${id}`] ?? `fielddeskUsers/${uid}/events/${id}`;
      if (Number.isInteger(revisions[path])) state.cloud[id] = { path, revision: revisions[path] };
    }
  }
  if (saveState(state, uid)) {
    try {
      if (migrateLegacy || !previousOwner) localStorage.removeItem(STORE);
      if (migrateLegacy && previousOwner === uid) localStorage.removeItem(LEGACY_OWNER);
      if (state === guest) localStorage.removeItem(GUEST);
    } catch { /* The scoped copy already exists. */ }
  }
  return state;
}

export function saveState(state, uid = '') {
  try {
    localStorage.setItem(workspaceKey(uid), JSON.stringify(state));
    return true;
  } catch { return false; }
}

export const isWorkspaceUpdate = event => event.key === GUEST;

const idOK = id => typeof id === 'string' && /^[\da-f-]{36}$/i.test(id);
const textOK = (value, size) => typeof value === 'string' && value.length <= size;
const countOK = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const listOK = (value, max) => Array.isArray(value) && value.length <= max;
function assert(check) { if (!check) throw new Error('Choose a valid FieldDesk event backup.'); }

export function readBackup(raw) {
  const file = JSON.parse(raw);
  assert(file?.format === 'fielddesk-event' && file.version === 1);
  const event = file.event;
  assert(event && Object.hasOwn(GAMES, event.game) && textOK(event.name, 100) && event.name.trim()
    && countOK(event.created, 0, 8.64e15) && countOK(event.rounds, 2, 8) && countOK(event.interval, 2, 30)
    && countOK(event.fields, 1, 4) && typeof event.start === 'string' && /^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(event.start)
    && listOK(event.teams, 128) && listOK(event.matches, 1600) && listOK(event.solo, 640));
  const ids = new Set();
  const numbers = new Set();
  for (const team of event.teams) {
    assert(team && idOK(team.id) && !ids.has(team.id) && textOK(team.number, 18) && team.number.trim()
      && !numbers.has(team.number.toUpperCase()) && textOK(team.name, 80) && typeof team.checked === 'boolean'
      && typeof team.inspected === 'boolean' && countOK(team.draw, 0, 2 ** 32 - 1));
    ids.add(team.id);
    numbers.add(team.number.toUpperCase());
  }

  function checkResult(result, mode) {
    assert(result && countOK(result.at, 0, 8.64e15) && textOK(result.note, 500)
      && result.calls && typeof result.calls === 'object' && !Array.isArray(result.calls));
    for (const [id, call] of Object.entries(result.calls)) {
      assert(ids.has(id) && call && Object.hasOwn(CALLS, call.status) && textOK(call.rule, 50));
    }
    result.card = cleanCard(event.game, mode, result.card);
    if (result.timeline !== undefined && !validTimeline(result.timeline, event.game, mode)) delete result.timeline;
  }

  const soloIds = new Set();
  const soloCounts = new Map();
  for (const entry of event.solo) {
    assert(entry && idOK(entry.id) && !soloIds.has(entry.id) && ids.has(entry.teamId) && ['driving', 'coding'].includes(entry.mode));
    soloIds.add(entry.id);
    const attempts = (soloCounts.get(entry.teamId) || 0) + 1;
    assert(attempts <= 5);
    soloCounts.set(entry.teamId, attempts);
    checkResult(entry.result, entry.mode);
  }
  const priorNodes = new Set();
  const matchIds = new Set();
  for (const match of event.matches) {
    assert(match && idOK(match.id) && !matchIds.has(match.id) && textOK(match.label, 42) && countOK(match.field, 1, 4)
      && ['qual', 'finals', 'playoff'].includes(match.stage) && listOK(match.results, match.stage === 'playoff' ? 3 : 1)
      && listOK(match.extras, 3));
    const checkSide = side => listOK(side, 2) && side.length === (event.game === 'engage' ? 1 : 2) && side.every(id => ids.has(id));
    if (match.stage === 'playoff') {
      assert(event.game === 'achieve' && !!event.playoffs && match.sources);
      for (const source of [match.sources.red, match.sources.blue]) {
        assert(source && (Object.hasOwn(source, 'seed') ? countOK(source.seed, 1, 16) : priorNodes.has(source.from)));
      }
      priorNodes.add(match.id);
    } else {
      assert(checkSide(match.red) && checkSide(match.blue)
        && new Set([...match.red, ...match.blue]).size === match.red.length + match.blue.length
        && match.extras.every(id => match.red.includes(id) || match.blue.includes(id)));
      assert(countOK(match.round, 1, 1600));
      if (match.stage === 'qual') assert(countOK(match.slot, 0, 1600)
        && (match.preferredField === undefined || countOK(match.preferredField, 0, event.fields))
        && (match.custom === undefined || typeof match.custom === 'boolean'));
      if (match.stage === 'finals') assert(event.game === 'engage' && !!event.playoffs && countOK(match.seed, 1, 64));
    }
    matchIds.add(match.id);
    match.results.forEach(result => checkResult(result, 'alliance'));
  }
  if (event.playoffs) {
    const { pairs, rounds, finalId } = event.playoffs;
    assert(listOK(pairs, 64) && pairs.length >= (event.game === 'engage' ? 1 : 2));
    const assigned = new Set();
    pairs.forEach((pair, i) => {
      assert(pair && pair.seed === i + 1 && listOK(pair.teams, 2) && pair.teams.length === 2);
      for (const id of pair.teams) {
        assert(ids.has(id) && !assigned.has(id));
        assigned.add(id);
      }
    });
    if (event.game === 'engage') {
      assert(event.matches.filter(match => match.stage === 'finals').every(match => pairs.some(pair => pair.seed === match.seed)));
    } else {
      assert(listOK(rounds, 8) && priorNodes.has(finalId));
      assert(rounds.every(round => round && textOK(round.label, 30) && listOK(round.ids, 16) && round.ids.every(id => priorNodes.has(id))));
    }
  }
  return event;
}

export function download(filename, mediaType, content) {
  const url = URL.createObjectURL(new Blob([content], { type: mediaType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const csvCell = value => {
  let data = String(value ?? '');
  if (/^\s*[=+@-]/.test(data)) data = "'" + data;
  return `"${data.replaceAll('"', '""')}"`;
};

export function exportScores(name, rows, describeCall) {
  const headers = ['Date', 'Program', 'Match type', 'Event / match', 'Team(s)', 'Score', 'Red score', 'Blue score',
    'Red autonomous RP', 'Red endgame RP', 'Red match RP', 'Blue autonomous RP', 'Blue endgame RP', 'Blue match RP',
    'Stop time left (s)', 'Referee calls', 'Notes'];
  const cells = rows.map(row => {
    const { points, result } = row;
    return [new Date(result.at).toISOString(), GAMES[row.game].name, MODES[row.mode], row.label, row.teams,
      points.total, points.red, points.blue, points.redRP?.auto, points.redRP?.end, points.redRP?.match,
      points.blueRP?.auto, points.blueRP?.end, points.blueRP?.match, result.card.stop || '', describeCall(row), result.note];
  });
  download(`${name}.csv`, 'text/csv;charset=utf-8', '\ufeff' + [headers, ...cells].map(row => row.map(csvCell).join(',')).join('\r\n'));
}
