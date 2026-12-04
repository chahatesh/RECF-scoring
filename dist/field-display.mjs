import { MODES } from './rules.mjs';
import { FIELD_DISPLAY, isWorkspaceUpdate, loadState } from './storage.mjs';
import { countdownView } from './timer.mjs';
import { escapeHTML, icon, timeText } from './ui.mjs';
import { enterView, scoreChanged } from './motion.mjs';
import { audienceEvent, followDisplay } from './display-sharing.mjs';
import { MatchSounds } from './match-sounds.mjs';

const RANKING_INTERVAL_MS = 12_000;

function fieldSnapshot() {
  try {
    return JSON.parse(localStorage.getItem(FIELD_DISPLAY));
  } catch {
    return null;
  }
}

function matchTeams(event, ids, name) {
  const teams = event && ids ? ids.map(id => event.teams[id]).filter(Boolean) : [];
  return teams.length || !name ? teams : [{ name }];
}

function liveScore(side, points) {
  return `<div class="arena-result">
    <strong class="arena-points" data-live-score="${side}" ${side === 'total' ? 'data-field-total' : ''}>${escapeHTML(points ?? '—')}</strong>
    <span class="arena-delta" data-score-delta aria-hidden="true" hidden></span>
  </div>`;
}

function teamCard(label, teams, side, points) {
  const list = teams.length ? `<ul class="arena-teams">${teams.map(team =>
    `<li>${team.number ? `<b class="arena-team-number">${escapeHTML(team.number)}</b>` : ''}
      ${team.name ? `<span class="arena-team-name">${escapeHTML(team.name)}</span>` : ''}</li>`).join('')}</ul>` : '';
  return `<div class="arena-score ${side}"><h2>${label}</h2>${list}
    ${points === undefined ? '' : liveScore(side, points)}</div>`;
}

function awardsScreen(event) {
  const teams = list => `<ul>${list.map(team => `<li><strong>${escapeHTML(team.number)}</strong>
    ${team.name ? `<span>${escapeHTML(team.name)}</span>` : ''}</li>`).join('')}</ul>`;
  const skills = matchTeams(event, event.skills.filter(([place]) => place === 1).map(([, id]) => id));
  return `<div class="arena-awards" data-awards>
    <span class="awards-medal">${icon('trophy')}</span><h1>Awards ceremony</h1>
    <div class="awards-winners">
      <section><h2>Champion alliance</h2>${teams(matchTeams(event, event.champions))}</section>
      ${skills.length ? `<section class="skills-award"><h2>Skills ${skills.length === 1 ? 'champion' : 'champions'}</h2>${teams(skills)}</section>` : ''}
    </div>
  </div>`;
}

function liveMatch(current, event) {
  if (current?.ceremony && event?.champions?.length) return awardsScreen(event);
  if (!current || (current.status === 'queued' && !current.matchId)) {
    return `<div class="arena-idle"><h1>${event ? 'No match queued' : 'No match open'}</h1>
      ${event ? '' : '<p>Open a scorecard or competition in FieldDesk.</p>'}</div>`;
  }
  const match = event?.matches.find(row => row.id === current.matchId);
  const slots = match;
  const duel = match ? event.game === 'achieve' : current.red !== undefined;
  const solo = !slots && !duel && current.mode !== MODES.alliance;
  const left = matchTeams(event, solo ? current.teamIds : slots?.red, current.teamNames?.[0]);
  const right = matchTeams(event, slots?.blue, current.teamNames?.[1]);
  return `<header class="arena-match-title">
      <h1>${escapeHTML(current.title)}</h1>
      <p>${escapeHTML(current.mode)}${current.field ? ` · Field ${escapeHTML(current.field)}` : ''}</p>
    </header>
    <div class="arena-scoreboard ${solo ? 'solo' : ''}">
      ${teamCard(solo ? 'Team' : duel ? 'Red alliance' : 'Team 1', left, solo ? 'solo' : 'red', duel ? current.red ?? null : undefined)}
      <div class="arena-center">
        ${duel ? '' : `<div class="arena-total"><h2>${solo ? 'Score' : 'Shared score'}</h2>${liveScore('total', current.total)}</div>`}
        <div class="arena-clock"><span data-field-phase></span><strong data-field-time></strong></div>
      </div>
      ${solo ? '' : teamCard(duel ? 'Blue alliance' : 'Team 2', right, 'blue', duel ? current.blue ?? null : undefined)}
    </div>`;
}

function table(headers, rows) {
  return `<table class="arena-table"><thead><tr>${headers.map(header => `<th scope="col">${header}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table>`;
}

function schedule(event, current) {
  const matches = event?.matches.filter(match => !current?.filterField || current.filterField === match.field);
  if (!matches?.length) return '<p class="arena-message">No matches scheduled.</p>';
  return table(['Match', 'Teams', 'Score'], matches.map(match => {
    const teams = side => match[side].map(id => escapeHTML(event.teams[id]?.number ?? '—')).join(' / ');
    const teamList = match.red.length || match.blue.length
      ? event.game === 'engage' ? `${teams('red')} + ${teams('blue')}`
        : `<span class="red-text">${teams('red')}</span> vs <span class="blue-text">${teams('blue')}</span>`
      : 'TBD';
    const active = match.id === current?.matchId;
    const time = match.time;
    return `<tr ${active ? 'aria-current="true"' : ''}><th scope="row">${escapeHTML(match.label)}
      <small>${active ? current.status === 'queued' ? 'Up next' : 'On field' : `Field ${escapeHTML(match.field)}${time ? ` · ${escapeHTML(time)}` : ''}`}</small></th>
      <td>${teamList}</td><td class="num">${escapeHTML(match.score)}</td></tr>`;
  }));
}

function rankings(event, skills) {
  if (!event) return '<p class="arena-message">No rankings yet.</p>';
  const rows = skills ? event.skills : event.ranks;
  if (!rows.length) return `<p class="arena-message">${skills ? 'No skills scores yet.' : 'No match scores yet.'}</p>`;
  const column = skills ? 'Total' : event.game === 'engage' ? 'Avg score' : 'Avg RP';
  return table(['Rank', 'Team', column], rows.map(([place, id, points]) => {
    const team = event.teams[id];
    return `<tr><td class="num">${escapeHTML(place)}</td><th scope="row">${escapeHTML(team?.number ?? '—')}
      ${team?.name ? `<small>${escapeHTML(team.name)}</small>` : ''}</th><td class="num">${escapeHTML(points)}</td></tr>`;
  }));
}

export function showFieldDisplay() {
  const shell = document.querySelector('#app');
  shell.className = '';
  document.title = 'Match · FieldDesk';
  shell.innerHTML = `<main id="main-content" class="arena" tabindex="-1">
    <header class="arena-header">
      <div class="arena-identity"><img src="./assets/fielddesk.svg" width="34" height="34" alt=""><b data-field-event>FieldDesk</b></div>
      <div class="arena-tools"><span class="arena-connection" data-display-connection role="status" hidden></span>
      <button class="button" type="button" data-display-sound aria-pressed="false">${icon('muted')} Sound off</button>
      <button class="button" type="button" data-fullscreen>${icon('expand')} Full screen</button>
      <details class="arena-info"><summary class="button" aria-label="Help and policies" title="Help and policies">${icon('help')}</summary>
        <nav aria-label="Help and policies">
          <a href="/help" target="_blank" rel="noopener">Help</a>
          <a href="/terms" target="_blank" rel="noopener">Terms</a>
          <a href="/privacy" target="_blank" rel="noopener">Privacy</a>
        </nav></details></div></header>
    <div class="arena-layout">
      <section class="arena-live" data-field-match aria-label="Current match"></section>
      <aside class="arena-side" hidden>
        <section class="panel"><h2 id="arena-schedule">Schedule</h2>
          <div class="arena-scroll" data-field-schedule tabindex="0" aria-labelledby="arena-schedule" role="region"></div></section>
        <section class="panel"><div class="between arena-rank-heading"><h2 id="arena-rankings">Match rankings</h2>
          <div class="segmented" role="group" aria-label="Ranking type">
            <button type="button" data-ranks="auto" aria-pressed="true">Auto</button>
            <button type="button" data-ranks="match" aria-pressed="false">Match</button>
            <button type="button" data-ranks="skills" aria-pressed="false">Skills</button>
          </div></div>
          <div class="arena-scroll" data-field-rankings tabindex="0" aria-labelledby="arena-rankings" role="region"></div></section>
      </aside>
    </div></main>`;

  const title = shell.querySelector('[data-field-event]');
  const layout = shell.querySelector('.arena-layout');
  const side = shell.querySelector('.arena-side');
  const live = shell.querySelector('[data-field-match]');
  const schedulePane = shell.querySelector('[data-field-schedule]');
  const rankingsPane = shell.querySelector('[data-field-rankings]');
  const rankingsTitle = shell.querySelector('#arena-rankings');
  const connection = shell.querySelector('[data-display-connection]');
  const soundButton = shell.querySelector('[data-display-sound]');
  const sounds = new MatchSounds();
  const updateCountdown = countdownView();
  const shared = Boolean(location.hash);
  let current;
  let event;
  let eventKey = '';
  let viewKey = '';
  let skills = false;
  let rankingMode = 'auto';
  let rotation;
  let connectionStatus = shared ? 'connecting' : 'live';
  let soundEnabled = false;
  let soundKey = '';
  let soundDeadline = null;

  const isSolo = () => Boolean(current?.mode && current.mode !== MODES.alliance);

  function showRankings(showSkills, animate = false) {
    skills = showSkills;
    rankingsTitle.textContent = skills ? 'Skills rankings' : 'Match rankings';
    rankingsPane.innerHTML = rankings(event, skills);
    if (animate) {
      rankingsPane.scrollTop = 0;
      enterView(rankingsPane.firstElementChild);
    }
  }

  function rotateRankings() {
    clearTimeout(rotation);
    if (!event || current?.ceremony || rankingMode !== 'auto') return;
    rotation = setTimeout(() => {
      showRankings(!skills, true);
      rotateRankings();
    }, RANKING_INTERVAL_MS);
  }

  function syncSound() {
    if (!soundEnabled) return;
    const clock = current?.clockKey ?? current?.countdownUntil ?? current?.deadline;
    const key = `${connectionStatus}:${Boolean(current?.ceremony)}:${current?.status}:${clock}`;
    if (key === soundKey) return;
    soundKey = key;
    if (connectionStatus === 'live' && ['done', 'break'].includes(current?.status)) return;
    if (connectionStatus === 'live' && current?.status === 'running' && soundDeadline
      && Math.abs(current.deadline - soundDeadline) < 750) return;
    sounds.cancel();
    soundDeadline = null;
    if (connectionStatus !== 'live' || !current) return;
    if (current.ceremony) sounds.awards();
    else if (current.countdownUntil) {
      sounds.start(current.countdownUntil);
      soundDeadline = current.countdownUntil + current.remaining * 1000;
      sounds.finish(soundDeadline, current.finalPhase);
    } else if (current.deadline) {
      soundDeadline = current.deadline;
      sounds.finish(soundDeadline, current.finalPhase);
    }
  }

  function tick() {
    const now = Date.now();
    updateCountdown((current?.countdownUntil || 0) - now);
    const time = live.querySelector('[data-field-time]');
    if (!time) return;
    const remaining = current.deadline ? Math.max(0, Math.ceil((current.deadline - now) / 1000)) : current.remaining;
    const formatted = remaining === undefined ? '—' : timeText(remaining);
    const phase = current.endgame && remaining <= 30 ? 'Endgame' : current.phase;
    if (time.textContent !== formatted) time.textContent = formatted;
    const status = live.querySelector('[data-field-phase]');
    if (status.textContent !== phase) status.textContent = phase;
    const clock = time.closest('.arena-center');
    const clockState = current.status === 'running' && remaining <= 10 ? 'closing' : (current.status ?? 'ready');
    if (clock.dataset.clock !== clockState) clock.dataset.clock = clockState;
  }

  function refresh(snapshot, next) {
    const previous = current;
    const readMatch = snapshot !== undefined;
    if (readMatch) current = snapshot;
    const eventChanged = next !== undefined;
    if (eventChanged) {
      event = next;
      title.textContent = event?.name || 'FieldDesk';
      layout.classList.toggle('has-event', Boolean(event));
    }
    side.hidden = !event || Boolean(current?.ceremony);
    layout.classList.toggle('ceremony', Boolean(current?.ceremony));
    const modeChanged = previous?.eventId !== current?.eventId || previous?.mode !== current?.mode;
    const followMatch = rankingMode === 'auto' && modeChanged;
    if (eventChanged || followMatch) showRankings(followMatch ? isSolo() : skills, followMatch);
    if (modeChanged || previous?.ceremony !== current?.ceremony) rotateRankings();
    const view = JSON.stringify([current?.eventId, current?.matchId, current?.game, current?.title, current?.mode,
      current?.field, current?.teamIds, current?.teamNames, current?.red !== undefined, current?.ceremony]);
    if (view !== viewKey || eventChanged) {
      live.innerHTML = liveMatch(current, event);
      if (view !== viewKey) enterView(live);
      viewKey = view;
    } else if (readMatch) {
      for (const node of live.querySelectorAll('[data-live-score]')) {
        const previousScore = node.textContent;
        const nextScore = String(current[node.dataset.liveScore] ?? '—');
        if (previousScore === nextScore) continue;
        node.textContent = nextScore;
        scoreChanged(node, previousScore, nextScore);
      }
    }
    const moved = previous?.matchId !== current?.matchId || previous?.filterField !== current?.filterField;
    const queued = (previous?.status === 'queued') !== (current?.status === 'queued');
    if (eventChanged || moved || queued) {
      const scroll = schedulePane.scrollTop;
      schedulePane.innerHTML = schedule(event, current);
      const active = schedulePane.querySelector('[aria-current]');
      schedulePane.scrollTop = moved && active ? Math.max(0, active.offsetTop - 42) : scroll;
    }
    syncSound();
    tick();
  }

  function refreshLocal(readMatch) {
    const snapshot = readMatch ? fieldSnapshot() : undefined;
    const active = readMatch ? snapshot : current;
    const source = active?.eventId ? loadState().events.find(candidate => candidate.id === active.eventId) : null;
    const key = JSON.stringify(source ?? null);
    const next = key === eventKey ? undefined : audienceEvent(source);
    eventKey = key;
    refresh(snapshot, next);
  }

  function showConnection(status) {
    connectionStatus = status;
    connection.hidden = !shared;
    connection.dataset.status = status;
    connection.textContent = { connecting: 'Connecting…', live: 'Live', offline: 'Desk offline',
      ended: 'Sharing ended', invalid: 'Invalid link' }[status];
  }

  shell.addEventListener('click', async interaction => {
    const rank = interaction.target.closest('[data-ranks]');
    if (rank && rank.dataset.ranks !== rankingMode) {
      rankingMode = rank.dataset.ranks;
      shell.querySelectorAll('[data-ranks]').forEach(button => button.setAttribute('aria-pressed', button === rank));
      showRankings(rankingMode === 'auto' ? isSolo() : rankingMode === 'skills', true);
      rotateRankings();
    }
    if (interaction.target.closest('[data-fullscreen]')) {
      if (document.fullscreenElement) document.exitFullscreen()?.catch(() => {});
      else document.documentElement.requestFullscreen?.().catch(() => {});
    }
    if (interaction.target.closest('[data-display-sound]')) {
      soundEnabled = !soundEnabled && await sounds.unlock();
      soundButton.setAttribute('aria-pressed', soundEnabled);
      soundButton.innerHTML = `${icon(soundEnabled ? 'volume' : 'muted')} Sound ${soundEnabled ? 'on' : 'off'}`;
      soundKey = '';
      if (soundEnabled) syncSound();
      else { sounds.cancel(); soundDeadline = null; }
    }
  });
  if (shared) {
    showConnection(connectionStatus);
    live.innerHTML = '<div class="arena-idle"><h1>Connecting to the desk</h1></div>';
    followDisplay(location.hash, ({ snapshot, event, status }) => {
      const changed = connectionStatus !== status;
      if (changed) showConnection(status);
      if (status === 'ended' || status === 'invalid') {
        refresh(null, null);
        live.innerHTML = `<div class="arena-idle"><h1>${status === 'ended' ? 'Display sharing ended' : 'This display link is invalid'}</h1>
          <p>Ask the scoring desk for a new link.</p></div>`;
      } else if (snapshot !== undefined || event !== undefined || current) {
        if (snapshot !== undefined || event !== undefined) refresh(snapshot, event);
        else if (changed) syncSound();
      } else if (status === 'offline') {
        live.innerHTML = '<div class="arena-idle"><h1>Waiting for the scoring desk</h1></div>';
      }
    });
  } else {
    addEventListener('storage', change => {
      if (change.key === FIELD_DISPLAY) refreshLocal(true);
      else if (isWorkspaceUpdate(change)) refreshLocal(false);
    });
    refreshLocal(true);
  }
  setInterval(tick, 100);
}
