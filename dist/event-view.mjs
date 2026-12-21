import { GAMES, MODES, evaluate } from './rules.mjs';
import { CALLS, editableResult, engageFinals, eventChampion, finalsEligible, matchPoints, matchSlots, minimumTeams, nextMatch, pendingQualifications, qualificationCounts,
  qualifierMatches, redCards, resolvePlayoff, rosterTeam, slotTime, soloScore, soloStandings, standings } from './event.mjs';
import { badge, button, dateText, empty, escapeHTML, icon, matchCall, segmentation } from './ui.mjs';

const TABS = { desk: 'Match desk', schedule: 'Schedule', teams: 'Teams', standings: 'Rankings' };

const attrib = (id, extra = '') => `data-id="${escapeHTML(id)}" ${extra}`;
const showNum = result => `<span class="num">${escapeHTML(result)}</span>`;
const roundNumber = value => value.toFixed(2);
const statusFor = match => match.results.length ? badge('Scored', 'complete') : badge('Scheduled', 'pending');
const customMatchButton = event => !event.playoffs && event.matches.length < 1600
  ? button('Add custom match', 'new-custom-match', 'plus', 'small', event.teams.length < minimumTeams(event.game) ? 'disabled' : '') : '';
const qualificationStatus = pending => pending
  ? `<span class="desk-status">${pending} qualification ${pending === 1 ? 'match' : 'matches'} left</span>`
  : '';

const rosterNumbers = (event, ids, extras = []) => ids.map(id => `${rosterTeam(event, id)?.number ?? '—'}${extras.includes(id) ? '*' : ''}`);
export const teamNumbers = (event, ids, extras) => rosterNumbers(event, ids, extras).join(' / ');

function tokens(event, ids, side = '', extras = []) {
  if (!ids.length) return '<span class="dash">—</span>';
  return `<span class="teams-token ${side}">${ids.map(id => {
    const team = rosterTeam(event, id);
    return `<span class="team-token" title="${escapeHTML(team?.name || team?.number)}">${escapeHTML(team?.number || '—')}${extras.includes(id) ? '*' : ''}</span>`;
  }).join('')}</span>`;
}

function scorePair(points) {
  if (!points) return '<span class="dash">—</span>';
  return points.total !== undefined ? showNum(points.total)
    : `<span class="num"><span class="red-text">${points.red}</span> <span class="dash">–</span> <span class="blue-text">${points.blue}</span></span>`;
}

function table(headers, rows) {
  return `<div class="table-scroll"><table class="data-table"><thead><tr>${headers.map(header => `<th scope="col">${header}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function playoffSetup(event) {
  const engage = event.game === 'engage';
  if (finalsEligible(event).length < minimumTeams(event.game)) {
    return `<div class="panel playoff-unavailable"><h3>Too few eligible teams for playoffs</h3>
      ${button('View standings', 'event-tab', 'next', 'small', 'data-value="standings"')}</div>`;
  }
  return `<div class="playoff-setup"><div><h3>Set up playoffs</h3>
    <p>${engage ? 'Seed the finals from the qualification standings.' : 'Choose alliance partners and build the elimination bracket.'}</p></div>
    ${button(engage ? 'Seed finals' : 'Select alliances', 'setup-playoffs', 'next', 'small')}</div>`;
}

function deskView(event, field) {
  if (!event.matches.length) {
    const minimum = minimumTeams(event.game);
    const remaining = minimum - event.teams.length;
    if (remaining > 0) return empty('teams', event.teams.length ? 'Add the rest of your teams' : 'Add your teams',
      `Add at least ${minimum} teams to start the ${GAMES[event.game].name} schedule.`,
      button('Add teams', 'bulk-teams', '', 'primary'));
    return scheduleView(event);
  }
  const match = nextMatch(event, field);
  const teams = match ? matchSlots(event, match) : null;
  const time = match ? slotTime(event, match) : '';
  const done = [...event.matches].filter(row => row.results.length).sort((a, b) => b.results.at(-1).at - a.results.at(-1).at).slice(0, 5);
  const qualifiers = qualifierMatches(event);
  const pending = qualifiers.filter(row => !row.results.length).length;
  const shared = event.game === 'engage';
  const fieldFilter = event.fields > 1 ? `<div class="match-field"><label for="desk-field">Field</label><select id="desk-field" data-desk-field>
      <option value="0">All fields</option>${Array.from({ length: event.fields }, (_, i) => `<option value="${i+1}" ${field === i+1 ? 'selected' : ''}>Field ${i+1}</option>`).join('')}</select></div>` : '';
  const queue = match ? matchCall({ ...match, time }, [
    { label: shared ? 'Team 1' : 'Red alliance', numbers: rosterNumbers(event, teams.red, match.extras) },
    { label: shared ? 'Team 2' : 'Blue alliance', numbers: rosterNumbers(event, teams.blue, match.extras) },
  ], button('Open scorecard', 'open-match', '', 'primary', attrib(match.id)))
    : qualifiers.length && !pending && !event.playoffs ? playoffSetup(event)
      : `<div class="queue-empty"><p>${field && nextMatch(event) ? 'No matches are queued on this field.' : 'No matches are ready to score.'}</p>
        ${event.playoffs ? button('View playoffs', 'event-tab', 'next', 'small', 'data-value="playoffs"') : ''}</div>`;
  return `<div class="stack desk-stack"><section class="match-desk"><div class="panel-head between">
    <div class="desk-heading"><h2>Up next</h2>${qualifiers.length ? qualificationStatus(pending) : ''}</div>
    <div class="actions">${fieldFilter}${customMatchButton(event)}</div></div>
    ${queue}
    </section>${done.length ? `<section class="panel recent-results"><div class="panel-head"><h2>Recently scored</h2></div>${table(['Match', 'Field', 'Score', 'Action'], done.map(row => `<tr>
      <td><b class="num">${escapeHTML(row.label)}</b></td><td class="num">${row.field}</td><td>${scorePair(matchPoints(event.game, row, matchSlots(event, row)))}</td>
      <td class="action-cell">${button('View', 'match-details', '', 'small', attrib(row.id))}</td></tr>`))}</section>` : ''}</div>`;
}

function scheduleView(event) {
  const matches = qualifierMatches(event);
  const addMatch = customMatchButton(event);
  if (!matches.length) {
    const minimum = minimumTeams(event.game);
    const ready = event.teams.length >= minimum;
    return empty('calendar', 'Build the match schedule', ready
      ? `Schedule ${event.rounds} ranked matches per team across ${event.fields} ${event.fields === 1 ? 'field' : 'fields'}.`
      : `Add at least ${minimum} teams to schedule or assign ${GAMES[event.game].name} matches.`,
    ready ? button('Generate schedule', 'make-schedule', 'calendar', 'primary') + addMatch
      : button('Add team', 'new-team', 'plus', 'primary') + addMatch);
  }
  const unscored = pendingQualifications(event);
  const rows = matches.map(match => {
    const points = matchPoints(event.game, match, match);
    const click = match.results.length ? (editableResult(event, match) ? button('Edit score', 'open-match', '', 'small', attrib(match.id))
      : button('View', 'match-details', '', 'small', attrib(match.id))) : button('Score match', 'open-match', 'next', 'small tinted', attrib(match.id));
    const time = slotTime(event, match);
    const calls = Object.values(match.results[0]?.calls ?? {}).filter(call => call.status !== 'clear');
    const tools = !event.playoffs && !match.results.length ? button('Edit match', 'edit-custom-match', '', 'small ghost', attrib(match.id)) : '';
    return `<tr><td><b class="num">${escapeHTML(match.label)}</b><span class="table-sub">${match.custom ? 'Custom match' : `Round ${showNum(match.round)}`}</span></td>
      <td>Field ${showNum(match.field)}${time ? `<span class="table-sub num">${escapeHTML(time)}</span>` : ''}</td>
      <td>${tokens(event, match.red, 'red', match.extras)}</td><td>${tokens(event, match.blue, 'blue', match.extras)}</td>
      <td>${scorePair(points)}${calls.length ? `<span class="table-sub">${calls.length} ${calls.length === 1 ? 'call' : 'calls'}</span>` : ''}</td>
      <td>${statusFor(match)}</td><td class="action-cell"><div class="schedule-actions">${click}${tools}</div></td></tr>`;
  });
  const [next] = unscored;
  const extras = matches.some(match => match.extras.length);
  const counts = [...qualificationCounts(event).values()];
  const low = Math.min(...counts);
  const high = Math.max(...counts);
  const balance = low === high ? `${high} ranked matches per team` : `${low}–${high} ranked matches per team`;
  return `<section class="panel"><div class="panel-head between"><div><div class="desk-heading"><h2>Qualification schedule</h2>${qualificationStatus(unscored.length)}</div>
    <p>${balance}${extras ? ' · * Extra match excluded from that team’s standings.' : ''}</p></div>
    <div class="actions">${addMatch}
    ${next ? button('Score next', 'open-match', 'next', 'primary small', attrib(next.id))
      : button('Go to playoffs', 'event-tab', 'next', 'primary small', 'data-value="playoffs"')}</div></div>
    ${table(['Match', 'Field', 'Red', 'Blue', 'Score', 'Status', 'Action'], rows)}</section>`;
}

function teamView(event) {
  if (!event.teams.length) return empty('teams', 'Add your teams', 'Enter team numbers or paste a roster. Track check-in and robot inspection here.', button('Add team', 'new-team', 'plus', 'primary') + button('Paste roster', 'bulk-teams', 'teams'));
  const locked = qualifierMatches(event).length > 0;
  const rows = [...event.teams].sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true })).map(team => {
    const cards = redCards(event, team.id);
    return `<tr>
      <td><b class="num">${escapeHTML(team.number)}</b></td><td>${escapeHTML(team.name) || '<span class="dash">—</span>'}</td>
      <td>${button(team.checked ? 'Checked in' : 'Check in', 'check-in', team.checked ? 'check' : '', team.checked ? 'small tinted' : 'small', attrib(team.id, `aria-pressed="${team.checked}"`))}</td>
      <td>${button(team.inspected ? 'Passed' : 'Mark passed', 'inspect', team.inspected ? 'check' : '', team.inspected ? 'small tinted' : 'small', attrib(team.id, `aria-pressed="${team.inspected}"`))}</td>
      <td>${cards ? badge(`${cards} red`, 'blocked') : '<span class="dash">—</span>'}</td>
      <td class="action-cell">${button('Edit', 'edit-team', 'edit', 'small', attrib(team.id))}</td></tr>`;
  });
  return `<section class="panel"><div class="panel-head between"><div><h2>Team roster</h2><p>${locked ? 'Team numbers, check-in, and inspection can still be updated.' : 'Add all participating teams before generating the schedule.'}</p></div>
    ${locked ? '' : `<div class="actions">${button('Paste roster', 'bulk-teams', 'teams', 'small')}${button('Add team', 'new-team', 'plus', 'primary small')}</div>`}</div>${table(['Team #', 'Name', 'Check-in', 'Inspection', 'Cards', 'Action'], rows)}</section>`;
}

function standingsView(event) {
  const ranked = standings(event);
  if (!ranked.some(row => row.played)) return empty('trophy', 'Standings appear after the first score', 'Score a qualification match to see teams ranked here.', button('View schedule', 'event-tab', 'next', '', 'data-value="schedule"'));
  const engage = event.game === 'engage';
  const rows = ranked.map((row, index) => {
    const team = row.team;
    const teamName = `<b class="num">${escapeHTML(team.number)}</b>${team.name ? `<span class="table-sub">${escapeHTML(team.name)}</span>` : ''}`;
    const stat = key => row.played ? showNum(roundNumber(row[key])) : '<span class="dash">—</span>';
    return `<tr><td>${row.played ? showNum(index + 1) : '—'}</td><td>${teamName}</td><td>${row.played} / ${event.rounds}</td>
      <td>${stat(engage ? 'avgScore' : 'avgRP')}</td>
      ${engage ? `<td>${row.dropped ?? '—'}</td><td>${row.scores[0] ?? '—'}</td>` : `<td>${stat('avgAuto')}</td><td>${stat('avgEnd')}</td><td>${stat('avgWins')}</td>`}</tr>`;
  });
  return `<section class="panel"><div class="panel-head"><h2>Qualification standings</h2><p>${engage ? 'Ranked by average score after dropping each team’s lowest result.' : 'Ranked by average ranking points, then autonomous, endgame, and match RP.'}</p></div>
    ${table(['Rank', 'Team', 'Played', engage ? 'Average score' : 'Average RP', ...(engage ? ['Dropped', 'Best'] : ['Auton RP', 'Endgame RP', 'Match RP'])], rows)}</section>`;
}

function soloView(event) {
  if (!event.teams.length) return empty('drive', 'Solo skills', 'Add teams to log solo driving and coding attempts.', button('Add team', 'new-team', 'plus', 'primary'));
  const overview = soloStandings(event).map(({ team, place, driving, coding, total, attempts }) => `<tr>
    <td>${place ?? '—'}</td><td><b class="num">${escapeHTML(team.number)}</b>${team.name ? `<span class="table-sub">${escapeHTML(team.name)}</span>` : ''}</td>
    <td>${driving[0]?.score ?? '—'}</td><td>${coding[0]?.score ?? '—'}</td><td>${attempts ? showNum(total) : '—'}</td><td>${attempts} / 5</td></tr>`);
  const attempts = [...event.solo].reverse().map(attempt => {
    const result = soloScore(event.game, attempt);
    const call = attempt.result.calls?.[attempt.teamId];
    return `<tr><td class="num">${escapeHTML(teamNumbers(event, [attempt.teamId]))}</td>
      <td>${MODES[attempt.mode]}${call?.status && call.status !== 'clear' ? `<span class="table-sub">${CALLS[call.status]}</span>` : ''}</td>
      <td>${showNum(result.score)}</td><td>${result.stop}s</td><td>${dateText(attempt.result.at)}</td>
      <td class="action-cell">${button('Edit score', 'edit-solo', '', 'small', attrib(attempt.id))}</td></tr>`;
  });
  return `<div class="stack"><section class="panel"><div class="panel-head between"><div><h2>Solo skills standings</h2><p>Each team’s best driving and best coding scores are added together.</p></div>
    ${button('Add solo run', 'new-solo', 'plus', 'primary small')}</div>${table(['Rank', 'Team', 'Best driving', 'Best coding', 'Total', 'Attempts'], overview)}</section>
    ${attempts.length ? `<section class="panel"><div class="panel-head"><h2>Recorded attempts</h2></div>${table(['Team', 'Type', 'Score', 'Stop time left', 'Recorded', 'Action'], attempts)}</section>` : ''}</div>`;
}

function champion(event, winner) {
  return winner ? `<div class="champion">${icon('trophy')}<div><b>Tournament champions</b>${escapeHTML(teamNumbers(event, winner.teams))}</div></div>` : '';
}

function engagePlayoffs(event) {
  const results = engageFinals(event);
  const matches = event.matches.filter(match => match.stage === 'finals');
  const rows = matches.map(match => {
    const points = matchPoints(event.game, match, match);
    const editable = editableResult(event, match);
    const action = editable
      ? button(points ? 'Edit score' : 'Score match', 'open-match', points ? '' : 'next', points ? 'small' : 'small tinted', attrib(match.id))
      : button('View', 'match-details', '', 'small', attrib(match.id));
    return `<tr><td><b class="num">${escapeHTML(match.label)}</b></td><td class="num">${match.seed}</td><td>${tokens(event, [...match.red, ...match.blue])}</td>
      <td>${scorePair(points)}</td><td>${match.round >= 3 && points ? `${match.results[0].card.stop}s` : '—'}</td>
      <td class="action-cell">${action}</td></tr>`;
  });
  return `${champion(event, results.champion)}<section class="panel"><div class="panel-head between"><div><h2>Tier Takeover finals</h2><p>${results.tied.length
    ? 'First place is tied. Schedule a tiebreaker for the leading alliances.'
    : 'Alliances play one at a time, lowest seed first.'}</p></div>
    ${results.tied.length ? button('Add tiebreaker', 'add-tiebreak', 'plus', 'primary small') : ''}</div>
    ${table(['Match', 'Seed', 'Alliance', 'Score', 'Stop time', 'Action'], rows)}</section>`;
}

function achievePlayoffs(event) {
  const final = event.matches.find(match => match.id === event.playoffs.finalId);
  const championPair = resolvePlayoff(event, final).winner;
  const bracket = event.playoffs.rounds.map(round => `<div class="bracket-round"><b class="micro">${round.label}</b>
    ${round.ids.map(id => {
      const match = event.matches.find(node => node.id === id);
      const { red, blue, winner, bye, ready, score } = resolvePlayoff(event, match);
      const replay = ready && match.results.length;
      return `<div class="bracket-node"><div class="between"><b class="num">${escapeHTML(match.label)}</b>${scorePair(score)}</div>
        ${[red, blue].map((pair, index) => pair ? tokens(event, pair.teams, index ? 'blue' : 'red') : `<p class="tiny-note">${bye ? 'Bye' : 'Waiting for winner'}</p>`).join('')}
        ${winner ? `<p class="tiny-note">${bye ? 'Advances on bye' : `Winner · Seed ${winner.seed}`}</p>` : ''}
        <div class="actions">
          ${ready ? button(replay ? `Score tiebreaker ${match.results.length}` : 'Score match', 'open-match', '', 'small tinted', attrib(id)) : ''}
          ${match.results.length ? (editableResult(event, match)
            ? button('Edit score', 'open-match', '', 'small', attrib(id, 'data-edit="true"'))
            : button('View', 'match-details', '', 'small', attrib(id))) : ''}
        </div></div>`;
    }).join('')}</div>`).join('');
  return `${champion(event, championPair)}<section class="panel"><div class="panel-head"><h2>Pinnacle elimination bracket</h2><p>Winning alliances advance. After three tied matches, the higher seed advances.</p></div><div class="bracket">${bracket}</div></section>`;
}

function playoffsView(event) {
  if (event.playoffs) return event.game === 'engage' ? engagePlayoffs(event) : achievePlayoffs(event);
  const qualifiers = qualifierMatches(event);
  if (!qualifiers.length || qualifiers.some(match => !match.results.length)) {
    return empty('flag', 'Finish qualifications to start playoffs', 'The qualification standings determine the playoff seeds.',
      button('View schedule', 'event-tab', 'next', '', 'data-value="schedule"'));
  }
  return playoffSetup(event);
}

export function eventView(events, event, tab, field = 0, awards = false) {
  if (!event) {
    return `<header class="event-heading"><h1>Competition</h1></header>
      <section class="event-start" aria-labelledby="event-start-title">
        <h2 id="event-start-title">Set up your match desk</h2>
        <p>Add teams, build a schedule, and score RECF Engage or Achieve matches.</p>
        <div class="actions">${button('New competition', 'new-event', 'plus', 'primary')}${button('Import backup', 'event-import', '', 'ghost')}${button('Try a sample', 'demo-event', '', 'ghost')}</div>
      </section>`;
  }
  const manageURL = `/account?competition=${encodeURIComponent(event.id)}`;
  const title = `<header class="event-heading between"><div><h1>${escapeHTML(event.name)}</h1>
    <p class="event-meta">${escapeHTML(GAMES[event.game].name)} <span aria-hidden="true">·</span> <span data-event-sync role="status"></span>
      <a href="${manageURL}" data-action="page" data-value="account" data-competition="${escapeHTML(event.id)}" data-sync-review hidden>Review sync</a></p></div>
    <div class="heading-actions"><a class="button tinted" href="${manageURL}" data-action="page" data-value="account" data-competition="${escapeHTML(event.id)}" data-open-invite="true">Invite editors</a>
    <details class="competition-menu"><summary class="button">Options</summary><div>
      ${button('Competition settings', 'event-settings')}
      ${eventChampion(event) ? button(awards ? 'End awards' : 'Show awards', 'awards') : ''}
      ${button('Export or import', 'event-export')}
      ${button('New competition', 'new-event')}</div></details></div></header>`;
  const sections = { desk: deskView, schedule: scheduleView, teams: teamView, standings: standingsView, solo: soloView, playoffs: playoffsView };
  const extra = { solo: 'Skills', playoffs: 'Playoffs' };
  return `${title}<div class="event-toolbar" role="group" aria-label="Competition views">
    <div class="event-tabs">${segmentation(TABS, tab, 'event-tab', 'Competition views')}
    <details class="competition-menu"><summary class="button" ${extra[tab] ? 'aria-current="true"' : ''}>${extra[tab] ?? 'More views'}</summary><div>
      ${Object.entries(extra).map(([key, name]) => button(name, 'event-tab', '', '', `data-value="${key}" ${tab === key ? 'aria-current="true"' : ''}`)).join('')}</div></details></div>
    ${events.length > 1 ? `<div class="event-switch"><label for="event-select">Competition</label><select id="event-select" data-event-select>${events.map(entry =>
      `<option value="${escapeHTML(entry.id)}" ${entry.id === event.id ? 'selected' : ''}>${escapeHTML(entry.name)}</option>`).join('')}</select></div>` : ''}
  </div>
  ${sections[tab](event, field)}`;
}

export function historyEntries(state) {
  const practice = state.history.map(entry => ({ ...entry, kind: 'history', teams: entry.team || '',
    label: 'Practice', points: evaluate(entry.game, entry.mode, entry.result.card) }));
  const eventRows = state.events.flatMap(event => [
    ...event.matches.flatMap(match => {
      const slots = matchSlots(event, match);
      const names = event.game === 'engage' ? teamNumbers(event, [...slots.red, ...slots.blue], match.extras)
        : `${teamNumbers(event, slots.red, match.extras)} vs ${teamNumbers(event, slots.blue, match.extras)}`;
      return match.results.map((result, index) => ({ kind: 'match', eventId: event.id, id: match.id, attempt: index,
        game: event.game, mode: 'alliance', teams: names, label: `${event.name} · ${match.label}${index ? ` (TB ${index})` : ''}`,
        result, points: matchPoints(event.game, match, slots, result) }));
    }),
    ...event.solo.map(entry => ({ ...entry, kind: 'solo', eventId: event.id, game: event.game, teams: teamNumbers(event, [entry.teamId]),
      label: event.name, points: { total: soloScore(event.game, entry).score } })),
  ]);
  return [...practice, ...eventRows].sort((a, b) => b.result.at - a.result.at);
}

export function historyView(state, filters) {
  const entries = historyEntries(state);
  const heading = `<header class="page-heading between"><h1>Match history</h1>
    <div class="heading-actions">${button('Export CSV', 'export-history', 'download', '', entries.length ? '' : 'disabled')}</div></header>`;
  if (!entries.length) return heading + empty('history', 'No saved results yet', 'Save a scorecard or score an event match to see it here.', button('Open scorekeeper', 'page', 'next', 'primary', 'data-value="score"'), true);
  const selected = (a, b) => a === b ? 'selected' : '';
  const filter = `<div class="filter">
    <select data-history-filter="game" aria-label="Filter by program"><option value="">All programs</option>${Object.entries(GAMES).map(([key, game]) => `<option value="${key}" ${selected(filters.game, key)}>${game.name}</option>`).join('')}</select>
    <select data-history-filter="kind" aria-label="Filter by result source"><option value="">All results</option>
      <option value="practice" ${selected(filters.kind, 'practice')}>Practice</option><option value="event" ${selected(filters.kind, 'event')}>Competitions</option></select>
  </div>`;
  const filtered = entries.filter(row => (!filters.game || row.game === filters.game)
    && (!filters.kind || (filters.kind === 'practice') === (row.kind === 'history')));
  if (!filtered.length) return heading + filter + empty('history', 'No matching results', 'Choose a different program or result source.');
  const rows = filtered.map(row => `<tr>
    <td><b>${escapeHTML(row.label)}</b><span class="table-sub">${dateText(row.result.at)}</span></td>
    <td>${GAMES[row.game].name}<span class="table-sub">${MODES[row.mode]}</span></td><td class="num">${escapeHTML(row.teams) || '—'}</td>
    <td>${scorePair(row.points)}</td><td class="action-cell">${button('Details', 'history-details', '', 'small',
      attrib(row.id, `data-kind="${row.kind}" data-event="${escapeHTML(row.eventId ?? '')}" data-attempt="${row.attempt ?? 0}"`))}</td></tr>`);
  return heading + filter + `<section class="panel">${table(['Result', 'Program', 'Teams', 'Score', 'Action'], rows)}</section>`;
}
