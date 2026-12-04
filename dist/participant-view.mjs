import { audienceTable, rankings } from './audience-tables.mjs';
import { remote } from './controller.mjs';
import { badge, escapeHTML } from './ui.mjs';

const MATCH_STATES = { scheduled: 'Scheduled', complete: 'Complete', waiting: 'Awaiting teams', bye: 'Bye' };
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

const title = document.querySelector('#participant-event');
const status = document.querySelector('#participant-status');
const layout = document.querySelector('.participant-layout');
const jumps = document.querySelector('.participant-jumps');
const schedulePane = document.querySelector('[data-schedule]');
const ranksPane = document.querySelector('[data-standings]');
const rankButtons = [...document.querySelectorAll('[data-rankings]')];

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

  function showEvent(event) {
    currentEvent = event;
    title.textContent = event.name;
    document.title = `${event.name} · Schedule and rankings`;
    schedulePane.innerHTML = scheduleView(event);
    ranksPane.innerHTML = rankings(event, skills);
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
        schedulePane.replaceChildren();
        ranksPane.replaceChildren();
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
