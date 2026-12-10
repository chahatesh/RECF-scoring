import { audienceTable, rankings } from './audience-tables.mjs';
import { remote } from './controller.mjs';
import { badge, dateText, escapeHTML, timeText } from './ui.mjs';

const MATCH_STATES = { scheduled: 'Scheduled', scoring: 'At desk', complete: 'Complete', waiting: 'Awaiting teams', bye: 'Bye' };
const CONNECTION = {
  live: 'Live updates', offline: 'Updates paused. Reconnecting to the scoring desk…',
  ended: 'This participant link has expired or been closed. Ask the organizer for a new link.',
  invalid: 'Ask the organizer for a participant link to see the schedule and rankings.',
};

function scheduleView(event) {
  if (!event.matches.length) return '<p class="arena-message">No matches scheduled yet.</p>';
  const sides = event.game === 'engage' ? ['Team 1', 'Team 2'] : ['Red', 'Blue'];
  const teamNumbers = ids => ids.map(id => escapeHTML(event.teams[id]?.number ?? '—')).join(' / ') || 'TBD';
  return audienceTable(['Match', ...sides, 'Status'], event.matches.map(match => `<tr>
    <th scope="row">${escapeHTML(match.label)}<small>Field ${escapeHTML(match.field)}${match.time ? ` · ${escapeHTML(match.time)}` : ''}</small></th>
    <td class="num ${event.game === 'achieve' ? 'red-text' : ''}">${teamNumbers(match.red)}</td>
    <td class="num ${event.game === 'achieve' ? 'blue-text' : ''}">${teamNumbers(match.blue)}</td>
    <td>${badge(MATCH_STATES[match.status], match.status === 'complete' ? 'complete' : '')}</td></tr>`));
}

function resultsView(event, team, openMatch) {
  const matches = event.matches.map((match, index) => ({ match, index })).filter(({ match }) =>
    match.result && (match.red.includes(team) || match.blue.includes(team)));
  if (!matches.length) return '<p class="arena-message">This team has no saved match scores yet.</p>';
  const shared = event.game === 'engage';
  return audienceTable(['Match', shared ? 'Shared points' : 'Alliance points'], matches.map(({ match, index }) => {
    const side = shared || match.red.includes(team) ? 0 : 1;
    const { at, points, timeline } = match.result;
    const time = new Date(at);
    const timed = timeline ? `<details data-timed-match="${index}"${index === openMatch ? ' open' : ''}>
      <summary>Timed scores</summary><ul>${timeline.samples.map(sample =>
        `<li><span>${timeText(sample[0])} elapsed</span> <b>${sample[side + 1]}</b></li>`).join('')}</ul></details>` : '';
    return `<tr><th scope="row">${escapeHTML(match.label)}<small>Saved <time datetime="${time.toISOString()}">${dateText(at)}</time></small></th>
      <td><strong class="num">${points[side]}</strong>${timed}</td></tr>`;
  }));
}

const title = document.querySelector('#participant-event');
const status = document.querySelector('#participant-status');
const layout = document.querySelector('.participant-layout');
const jumps = document.querySelector('.participant-jumps');
const upcoming = document.querySelector('[data-participant-next]');
const schedulePane = document.querySelector('[data-schedule]');
const ranksPane = document.querySelector('[data-standings]');
const rankButtons = [...document.querySelectorAll('[data-rankings]')];
const teamPicker = document.querySelector('[data-results-team]');
const teamResults = document.querySelector('[data-team-results]');

document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  document.querySelector('#main-content').focus();
});

function setStatus(current) {
  if (status.dataset.connection === current) return;
  status.dataset.connection = current;
  status.textContent = CONNECTION[current];
}

function follow(code, token) {
  let revision = 0;
  let currentEvent;
  let skills = false;
  let timer;
  let reading = false;
  let ended = false;

  function showTeamResults() {
    if (!teamPicker.value) {
      teamResults.innerHTML = '<p class="arena-message">Saved scores will appear after the first match.</p>';
      return;
    }
    const active = teamResults.querySelector('[data-timed-match][open]');
    teamResults.innerHTML = resultsView(currentEvent, teamPicker.value, Number(active?.dataset.timedMatch));
  }

  function showEvent(event) {
    currentEvent = event;
    title.textContent = event.name;
    document.title = `${event.name} · Schedule and rankings`;
    const next = event.matches.find(match => match.status === 'scheduled');
    const scoring = event.matches.find(match => match.status === 'scoring');
    const describe = match => {
      const sides = [match.red, match.blue].map(ids => ids.map(id => escapeHTML(event.teams[id]?.number ?? '—')).join(' / '));
      return `<strong>${escapeHTML(match.label)}</strong> <span>Field ${escapeHTML(match.field)}${match.time ? ` · ${escapeHTML(match.time)}` : ''}</span>
        <span>${sides.join(event.game === 'engage' ? ' + ' : ' vs ')}</span>`;
    };
    const completed = event.matches.filter(match => match.status === 'complete').length;
    upcoming.innerHTML = `<p>${next ? describe(next) : 'No match queued'}</p>
      ${scoring ? `<p>At the scoring desk · ${describe(scoring)}</p>` : ''}
      <p>${completed} of ${event.matches.filter(match => match.status !== 'bye').length} matches scored</p>`;
    upcoming.parentElement.hidden = false;
    schedulePane.innerHTML = scheduleView(event);
    ranksPane.innerHTML = rankings(event, skills);
    const previous = teamPicker.value;
    const teamsWithScores = new Set(event.matches.flatMap(match => match.result ? [...match.red, ...match.blue] : []));
    const teams = [...teamsWithScores].filter(id => Object.hasOwn(event.teams, id)).sort((a, b) =>
      event.teams[a].number.localeCompare(event.teams[b].number, undefined, { numeric: true }));
    teamPicker.innerHTML = teams.map(id => {
      const { number, name } = event.teams[id];
      return `<option value="${escapeHTML(id)}">${escapeHTML(number)}${name ? ` · ${escapeHTML(name)}` : ''}</option>`;
    }).join('');
    if (teams.includes(previous)) teamPicker.value = previous;
    teamPicker.parentElement.hidden = !teams.length;
    showTeamResults();
    layout.hidden = false;
    jumps.hidden = false;
  }

  async function read() {
    if (reading || ended || document.hidden) return;
    reading = true;
    try {
      const data = await remote('participants-read', { code, token, eventRevision: revision });
      if (data.event) showEvent(data.event);
      revision = data.eventRevision;
      setStatus(data.online ? 'live' : 'offline');
    } catch (error) {
      ended = error.status === 404;
      setStatus(ended ? 'ended' : 'offline');
      if (ended) {
        layout.hidden = true;
        jumps.hidden = true;
        upcoming.parentElement.hidden = true;
        schedulePane.replaceChildren();
        ranksPane.replaceChildren();
        teamPicker.replaceChildren();
        teamResults.replaceChildren();
        title.textContent = 'Schedule and rankings';
        document.title = 'Schedule and rankings · FieldDesk';
      }
    } finally {
      reading = false;
      if (!ended && !document.hidden) timer = setTimeout(read, 4000);
    }
  }

  document.addEventListener('visibilitychange', () => {
    clearTimeout(timer);
    if (!document.hidden) read();
  });
  teamPicker.addEventListener('change', showTeamResults);
  jumps.addEventListener('click', event => {
    const button = event.target.closest('[data-section]');
    if (button) document.getElementById(button.dataset.section)?.focus();
  });
  for (const button of rankButtons) button.addEventListener('click', () => {
    skills = button.dataset.rankings === 'skills';
    for (const option of rankButtons) option.setAttribute('aria-pressed', option === button);
    ranksPane.innerHTML = rankings(currentEvent, skills);
    ranksPane.scrollTop = 0;
  });
  read();
}

const link = location.hash.match(/^#([A-HJ-NP-Z2-9]{8})\.([a-f0-9]{64})$/);
if (link) follow(link[1], link[2]);
else setStatus('invalid');
