import { evaluate, number } from './rules.mjs';

export const SIDES = ['red', 'blue'];
export const CALLS = { clear: 'No call', warning: 'Official warning', yellow: 'Yellow card', red: 'Red card', absent: 'Absent' };
export const uid = () => globalThis.crypto.randomUUID();
const draw = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
const compareText = (a, b) => a.localeCompare(b, undefined, { numeric: true });

export function makeEvent(game, name, settings = {}) {
  return {
    id: uid(), game, name, created: Date.now(), teams: [], matches: [], solo: [], playoffs: null,
    rounds: number(settings.rounds ?? 3, 2, 8), fields: number(settings.fields ?? 1, 1, 4),
    start: settings.start || '', interval: number(settings.interval ?? (game === 'engage' ? 3 : 5), 2, 30),
  };
}

export function makeTeam(teamNumber, name) {
  return { id: uid(), number: teamNumber, name, checked: false, inspected: false, draw: draw() };
}

export const qualifierMatches = event => event.matches.filter(match => match.stage === 'qual');
export const minimumTeams = game => game === 'engage' ? 2 : 4;
export const rosterTeam = (event, id) => event.teams.find(team => team.id === id);
export const matchReady = (event, match) => match.stage === 'playoff' ? resolvePlayoff(event, match).ready : match.results.length === 0;

export function nextMatch(event, field = 0, skip = '') {
  if (!event) return null;
  return event.matches.find(match => {
    if (match.id === skip || (field && match.field !== field)) return false;
    return matchReady(event, match);
  }) ?? null;
}

export function parseRoster(source, existing) {
  const known = new Set(existing.map(team => team.number.toUpperCase()));
  const teams = [];
  let skipped = 0;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [, number, name = ''] = line.match(/^([a-z0-9][a-z0-9-]{0,17})(?:[\s,]+(.*))?$/i) ?? [];
    if (!number) throw new Error(`Check the team number on this line: ${line.slice(0, 40)}`);
    const code = number.toUpperCase();
    if (known.has(code)) { skipped++; continue; }
    known.add(code);
    teams.push(makeTeam(code, name.trim().slice(0, 80)));
  }
  return { teams, skipped };
}

function pairKey(a, b) { return [a, b].sort().join('/'); }

export function createSchedule(event) {
  const teamIds = [...event.teams].sort((a, b) => a.draw - b.draw).map(team => team.id);
  const groupSize = minimumTeams(event.game);
  if (teamIds.length < groupSize) return [];
  const partners = new Map();
  const opponents = new Map();
  const colorBalance = new Map(teamIds.map(id => [id, 0]));
  const extraCount = new Map(teamIds.map(id => [id, 0]));
  const matches = [];

  function pairingCost(team, current) {
    const sameSide = event.game === 'engage' ? current : current.slice(2);
    const otherSide = event.game === 'engage' || current.length < 2 ? [] : current.slice(0, 2);
    const firstPair = current.length < 2 ? current : sameSide;
    return firstPair.reduce((cost, id) => cost + 5 * (partners.get(pairKey(team, id)) || 0), 0)
      + otherSide.reduce((cost, id) => cost + (opponents.get(pairKey(team, id)) || 0), 0);
  }

  for (let round = 1; round <= event.rounds; round++) {
    const shift = (round - 1) % teamIds.length;
    const pending = [...teamIds.slice(shift), ...teamIds.slice(0, shift)];
    while (pending.length) {
      const group = [pending.shift()];
      const extras = [];
      while (group.length < groupSize && pending.length) {
        let best = 0;
        for (let index = 1; index < pending.length; index++) {
          if (pairingCost(pending[index], group) < pairingCost(pending[best], group)) best = index;
        }
        group.push(pending.splice(best, 1)[0]);
      }
      while (group.length < groupSize) {
        const candidates = teamIds.filter(id => !group.includes(id));
        candidates.sort((a, b) => extraCount.get(a) - extraCount.get(b)
          || Number(matches.at(-1)?.red.includes(a) || matches.at(-1)?.blue.includes(a) || false)
          - Number(matches.at(-1)?.red.includes(b) || matches.at(-1)?.blue.includes(b) || false)
          || pairingCost(a, group) - pairingCost(b, group));
        const extra = candidates[0];
        group.push(extra);
        extras.push(extra);
        extraCount.set(extra, extraCount.get(extra) + 1);
      }
      let red = group.slice(0, groupSize / 2);
      let blue = group.slice(groupSize / 2);
      const balance = group => group.reduce((sum, id) => sum + colorBalance.get(id), 0);
      if (balance(red) > balance(blue) || (balance(red) === balance(blue) && matches.length % 2)) [red, blue] = [blue, red];
      for (const id of red) colorBalance.set(id, colorBalance.get(id) + 1);
      for (const id of blue) colorBalance.set(id, colorBalance.get(id) - 1);
      if (event.game === 'engage') {
        const key = pairKey(...group);
        partners.set(key, (partners.get(key) || 0) + 1);
      } else {
        for (const side of [red, blue]) {
          const key = pairKey(...side);
          partners.set(key, (partners.get(key) || 0) + 1);
        }
        for (const a of red) for (const b of blue) {
          const key = pairKey(a, b);
          opponents.set(key, (opponents.get(key) || 0) + 1);
        }
      }
      matches.push({ id: uid(), stage: 'qual', label: `Q${matches.length + 1}`, round, red, blue, extras, results: [] });
    }
  }

  return assignSlots(event.fields, [], matches);
}

function assignSlots(fieldCount, scored, pending) {
  let slot = Math.max(0, ...scored.map(match => match.slot));
  const current = scored.filter(match => match.slot === slot);
  const teams = new Set(current.flatMap(match => [...match.red, ...match.blue]));
  const fields = new Set(current.map(match => match.field));
  const available = Array.from({ length: fieldCount }, (_, i) => i + 1);
  return pending.map(match => {
    const participants = [...match.red, ...match.blue];
    const preferred = match.preferredField || 0;
    let field = preferred ? (fields.has(preferred) ? undefined : preferred) : available.find(value => !fields.has(value));
    if (!field || participants.some(id => teams.has(id))) {
      if (++slot > 1600) throw new Error('The schedule has no more available time slots.');
      teams.clear();
      fields.clear();
      field = preferred || 1;
    }
    participants.forEach(id => teams.add(id));
    fields.add(field);
    return { ...match, slot, field };
  });
}

export function qualificationCounts(event, exclude) {
  const counts = new Map(event.teams.map(team => [team.id, 0]));
  for (const match of qualifierMatches(event)) {
    if (match.id === exclude) continue;
    for (const id of [...match.red, ...match.blue]) {
      if (!match.extras.includes(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

export function pendingQualifications(event) {
  return qualifierMatches(event).filter(match => !match.results.length);
}

function applyQualificationOrder(event, pending) {
  if (event.playoffs) throw new Error('The qualification schedule is locked after playoffs are seeded.');
  const scored = qualifierMatches(event).filter(match => match.results.length);
  const other = event.matches.filter(match => match.stage !== 'qual');
  event.matches = [...scored, ...assignSlots(event.fields, scored, pending), ...other];
}

export function saveQualification(event, { id, label, red, blue, preferredField, position }) {
  const matches = qualifierMatches(event);
  const pending = pendingQualifications(event);
  const existing = id ? pending.find(match => match.id === id) : null;
  if (id && !existing) throw new Error('Only unscored qualification matches can be edited.');
  if (!existing && event.matches.length >= 1600) throw new Error('This event already has 1,600 matches.');
  if (!label || label.length > 42 || matches.some(match => match.id !== id && match.label.toLowerCase() === label.toLowerCase())) {
    throw new Error('Enter a unique match name.');
  }
  const size = minimumTeams(event.game) / 2;
  const selected = [...red, ...blue];
  if (red.length !== size || blue.length !== size || selected.some(team => !rosterTeam(event, team))
    || new Set(selected).size !== selected.length) throw new Error(`Choose ${size * 2} different teams from the roster.`);
  if (!Number.isInteger(preferredField) || preferredField < 0 || preferredField > event.fields) throw new Error('Choose a field from this event.');
  const ordered = pending.filter(match => match.id !== id);
  if (!Number.isInteger(position) || position < 0 || position > ordered.length) throw new Error('Choose a position in the remaining schedule.');
  const original = existing ?? { id: uid(), stage: 'qual', custom: true, round: Math.max(1, ...matches.map(match => match.round)), extras: [], results: [] };
  ordered.splice(position, 0, { ...original, label, red, blue, preferredField, extras: original.extras.filter(team => selected.includes(team)) });
  applyQualificationOrder(event, ordered);
}

export function moveQualification(event, id, offset) {
  const pending = pendingQualifications(event);
  const index = pending.findIndex(match => match.id === id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= pending.length) return;
  [pending[index], pending[target]] = [pending[target], pending[index]];
  applyQualificationOrder(event, pending);
}

export function promoteQualification(event, id, field = 0) {
  const pending = pendingQualifications(event);
  const index = pending.findIndex(match => match.id === id);
  if (index < 0) throw new Error('That qualification match is no longer queued.');
  const [match] = pending.splice(index, 1);
  pending.unshift(field ? { ...match, preferredField: field } : match);
  applyQualificationOrder(event, pending);
}

export function slotTime(event, match) {
  if (!event.start || match.slot === undefined) return '';
  const [hour, minutes] = event.start.split(':').map(Number);
  const total = (hour * 60 + minutes + match.slot * event.interval) % 1440;
  return `${Math.floor(total / 60) % 12 || 12}:${String(total % 60).padStart(2, '0')} ${total < 720 ? 'AM' : 'PM'}`;
}

function ruling(result, id) { return result?.calls?.[id]?.status ?? 'clear'; }
const lostScore = (result, id) => ['red', 'absent'].includes(ruling(result, id));
const latest = match => match.results.at(-1);

export function matchPoints(game, match, slots, result = latest(match)) {
  if (!result) return null;
  const score = evaluate(game, 'alliance', result.card);
  const dqs = Object.fromEntries(SIDES.map(side => [side, slots[side].some(team => ruling(result, team) === 'red')]));
  if (game === 'engage') {
    return { total: match.stage === 'finals' && (dqs.red || dqs.blue) ? 0 : score.total };
  }
  const points = {};
  for (const side of SIDES) {
    const opponent = side === 'red' ? 'blue' : 'red';
    points[side] = match.stage === 'playoff' && dqs[side] ? 0 : score[side];
    const earned = score[side] === score[opponent] ? 1 : score[side] > score[opponent] ? 2 : 0;
    points[`${side}RP`] = { ...score.ranking[side], match: dqs[opponent] && !dqs[side] ? 2 : earned };
  }
  return points;
}

const descending = (a, b) => b - a;
const sum = values => values.reduce((total, value) => total + value, 0);
const average = (values, length = values.length) => length ? sum(values) / length : 0;

export function redCards(event, id) {
  const results = [...event.matches.flatMap(match => match.results), ...event.solo.map(attempt => attempt.result)];
  return results.filter(result => ruling(result, id) === 'red').length;
}

export function standings(event) {
  const rows = new Map(event.teams.map(team => [team.id, { team, scores: [], rp: [], auto: [], end: [], wins: [] }]));
  for (const match of qualifierMatches(event)) {
    const result = latest(match);
    const points = matchPoints(event.game, match, match, result);
    if (!points) continue;
    for (const side of SIDES) for (const id of match[side]) {
      if (match.extras.includes(id)) continue;
      const row = rows.get(id);
      const excluded = lostScore(result, id);
      row.scores.push(excluded ? 0 : points.total ?? points[side]);
      if (event.game === 'achieve') {
        const rp = points[`${side}RP`];
        row.auto.push(excluded ? 0 : rp.auto);
        row.end.push(excluded ? 0 : rp.end);
        row.wins.push(excluded ? 0 : rp.match);
        row.rp.push(excluded ? 0 : rp.auto + rp.end + rp.match);
      }
    }
  }

  const ranked = [...rows.values()];
  for (const row of ranked) {
    row.scores.sort(descending);
    row.played = row.scores.length;
    row.dropped = event.game === 'engage' && row.played > 1 ? row.scores.at(-1) : null;
    row.avgScore = average(row.dropped === null ? row.scores : row.scores.slice(0, -1));
    row.avgRP = average(row.rp);
    row.avgAuto = average(row.auto);
    row.avgEnd = average(row.end);
    row.avgWins = average(row.wins);
  }

  ranked.sort((a, b) => Number(b.played > 0) - Number(a.played > 0) || (event.game === 'engage'
    ? b.avgScore - a.avgScore || (b.scores[1] ?? -1) - (a.scores[1] ?? -1)
      || (b.scores[2] ?? -1) - (a.scores[2] ?? -1) || (b.scores[3] ?? -1) - (a.scores[3] ?? -1)
    : b.avgRP - a.avgRP || b.avgAuto - a.avgAuto || b.avgEnd - a.avgEnd || b.avgWins - a.avgWins)
    || (a.played && b.played ? a.team.draw - b.team.draw : compareText(a.team.number, b.team.number)));
  return ranked;
}

export function soloScore(game, attempt) {
  if (lostScore(attempt.result, attempt.teamId)) return { score: 0, stop: 0 };
  return { score: evaluate(game, attempt.mode, attempt.result.card).total, stop: attempt.result.card.stop };
}

export function soloStandings(event) {
  const rows = new Map(event.teams.map(team => [team.id, { team, driving: [], coding: [] }]));
  for (const attempt of event.solo) rows.get(attempt.teamId)[attempt.mode].push(soloScore(event.game, attempt));
  const result = [...rows.values()];
  for (const row of result) {
    row.driving.sort((a, b) => b.score - a.score || b.stop - a.stop);
    row.coding.sort((a, b) => b.score - a.score || b.stop - a.stop);
    row.total = (row.driving[0]?.score || 0) + (row.coding[0]?.score || 0);
    row.attempts = row.driving.length + row.coding.length;
    const drive = index => row.driving[index]?.score ?? 0;
    const code = index => row.coding[index]?.score ?? 0;
    const engageTie = index => [code(index), code(index + 1), drive(index + 1), row.driving[index]?.stop ?? 0];
    row.tiebreak = event.game === 'engage'
      ? [...engageTie(0), code(2), drive(2), ...engageTie(1), ...engageTie(2)]
      : [0, 1, 2].flatMap(index => [code(index), drive(index), row.coding[index]?.stop ?? 0, row.driving[index]?.stop ?? 0]);
  }
  result.sort((a, b) => Number(b.attempts > 0) - Number(a.attempts > 0) || b.total - a.total
    || (b.tiebreak.map((point, index) => point - a.tiebreak[index]).find(Boolean) || 0)
    || compareText(a.team.number, b.team.number));
  let place = 0;
  result.forEach((row, index) => {
    const previous = result[index - 1];
    if (!previous || row.total !== previous.total || row.tiebreak.some((point, rank) => point !== previous.tiebreak[rank])) place = index + 1;
    row.place = row.attempts ? place : null;
  });
  return result;
}

export function finalsEligible(event) {
  return standings(event).filter(({ team, played }) => played && redCards(event, team.id) < 3).map(row => row.team);
}

function addEngageRound(event, pairs, round) {
  const added = pairs.map(({ seed, teams }) => ({
    id: uid(), stage: 'finals', label: round === 1 ? `F${seed}` : `TB${round - 1} · Seed ${seed}`,
    seed, round, red: [teams[0]], blue: [teams[1]], extras: [], field: 1, results: [],
  }));
  event.matches.push(...added.sort((a, b) => b.seed - a.seed));
}

export function beginEngageFinals(event, pairs) {
  event.playoffs = { pairs };
  addEngageRound(event, pairs, 1);
}

export function engageFinals(event) {
  const all = event.matches.filter(match => match.stage === 'finals');
  const round = Math.max(1, ...all.map(match => match.round));
  const current = all.filter(match => match.round === round);
  if (!current.length || current.some(match => !latest(match))) return { round, waiting: true, tied: [], champion: null };
  const bestScore = Math.max(...current.map(match => matchPoints(event.game, match, match).total));
  let leaders = current.filter(match => matchPoints(event.game, match, match).total === bestScore);
  if (round >= 3 && leaders.length > 1) {
    const bestTime = Math.max(...leaders.map(match => latest(match).card.stop));
    leaders = leaders.filter(match => latest(match).card.stop === bestTime);
  }
  const pairs = leaders.map(match => event.playoffs.pairs.find(pair => pair.seed === match.seed));
  return { round, waiting: false, tied: pairs.length > 1 ? pairs : [], champion: pairs.length === 1 ? pairs[0] : null };
}

export function addEngageTiebreak(event) {
  const { round, tied } = engageFinals(event);
  if (tied.length) addEngageRound(event, tied, round + 1);
}

export function beginAchievePlayoffs(event, pairs) {
  const size = 2 ** Math.ceil(Math.log2(pairs.length));
  let order = [1, 2];
  while (order.length < size) order = order.flatMap(seed => [seed, order.length * 2 + 1 - seed]);
  let sources = order.map(seed => ({ seed }));
  const rounds = [];
  while (sources.length > 1) {
    const label = sources.length === 2 ? 'Final' : sources.length === 4 ? 'Semifinal' : sources.length === 8 ? 'Quarterfinal' : 'Elimination';
    const nodes = [];
    for (let i = 0; i < sources.length; i += 2) {
      nodes.push({ id: uid(), stage: 'playoff', label: sources.length === 2 ? label : `${label} ${i / 2 + 1}`,
        sources: { red: sources[i], blue: sources[i + 1] }, extras: [], field: 1, results: [] });
    }
    rounds.push({ label: sources.length === 2 ? 'Final' : `${label}s`, ids: nodes.map(node => node.id) });
    event.matches.push(...nodes);
    sources = nodes.map(node => ({ from: node.id }));
  }
  event.playoffs = { pairs, rounds, finalId: sources[0].from };
}

export function resolvePlayoff(event, match) {
  function resolveSource(source) {
    if ('seed' in source) return event.playoffs.pairs.find(pair => pair.seed === source.seed) ?? null;
    return resolvePlayoff(event, event.matches.find(node => node.id === source.from)).winner;
  }
  const red = resolveSource(match.sources.red);
  const blue = resolveSource(match.sources.blue);
  const slots = { red: red?.teams ?? [], blue: blue?.teams ?? [] };
  if (red && !blue && 'seed' in match.sources.blue) return { slots, red, blue, winner: red, bye: true };
  if (blue && !red && 'seed' in match.sources.red) return { slots, red, blue, winner: blue, bye: true };
  if (!red || !blue) return { slots, red, blue, ready: false, winner: null };
  const score = matchPoints(event.game, match, slots);
  let winner = null;
  if (score) {
    if (score.red > score.blue) winner = red;
    else if (score.blue > score.red) winner = blue;
    else if (match.results.length >= 3) winner = red.seed < blue.seed ? red : blue;
  }
  return { slots, red, blue, ready: !winner, winner, score };
}

export function eventChampion(event) {
  if (!event?.playoffs) return null;
  if (event.game === 'engage') return engageFinals(event).champion;
  const final = event.matches.find(match => match.id === event.playoffs.finalId);
  return final ? resolvePlayoff(event, final).winner : null;
}

export function matchSlots(event, match) {
  return match.stage === 'playoff' ? resolvePlayoff(event, match).slots : { red: match.red, blue: match.blue };
}

export function editableResult(event, match) {
  if (match.stage === 'qual') return !event.playoffs;
  if (match.stage === 'finals') return !event.matches.some(node => node.stage === 'finals' && node.round > match.round);
  function hasScoredDescendant(id) {
    const next = event.matches.find(node => node.sources && Object.values(node.sources).some(source => source.from === id));
    return next && (next.results.length || hasScoredDescendant(next.id));
  }
  return !hasScoredDescendant(match.id);
}
