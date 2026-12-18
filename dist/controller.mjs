import { GAMES, MODES, cleanCard, evaluate, number, setCardValue } from './rules.mjs';
import { CALLS } from './event.mjs';
import { renderCounters } from './score-view.mjs';
import { button, escapeHTML, icon, matchCall, timeText } from './ui.mjs';
import { countdownView } from './timer.mjs';
import { scoreChanged } from './motion.mjs';
import { rankings } from './audience-tables.mjs';

const HOST_KEY = 'fielddesk-host-v1';
const PHONE_KEY = 'fielddesk-phone-v1';
const PAIR_CODE = /^[A-HJ-NP-Z2-9]{8}$/;
const HOST_HEARTBEAT_MS = 2400;
const PHONE_HEARTBEAT_MS = 4000;
const SCORE_ACTIONS = new Set(['step', 'set', 'toggle', 'roller', 'stop']);
const CLOCK_ACTIONS = { ready: 'Start timer', countdown: 'Starting…', running: 'Pause timer', paused: 'Resume timer', break: 'Start drivers', done: 'Restart timer' };
const access = (key, value) => {
  try {
    if (value === undefined) return JSON.parse(sessionStorage.getItem(key));
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    return null;
  }
};
const withCode = code => code.replace(/(.{4})(.{4})/, '$1 $2');
const normalizeCode = value => String(value || '').trim().toUpperCase().replace(/[\s-]/g, '');
const generateToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const sameRoom = (left, right) => left?.code === right?.code && left?.token === right?.token;

export async function remote(operation, payload) {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 7_000);
  try {
    const response = await fetch(`/api/remote/${operation}`, {
      method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || 'Controller connection unavailable. Try again.');
      error.status = response.status;
      throw error;
    }
    return result;
  } finally { clearTimeout(timeout); }
}

export function hostController(snapshot, runCommand, onStatus) {
  let room = access(HOST_KEY);
  let status = room ? 'waiting' : 'off';
  let timeout;
  let polling = false;
  let dirty = true;
  let publishedAt = 0;
  let competition = null;
  let competitionKey;
  let competitionPending = false;
  const acknowledgements = new Map();
  const seen = new Map();

  function report(next) {
    if (status === next) return;
    status = next;
    onStatus(next);
  }

  function schedule(delay) {
    clearTimeout(timeout);
    if (room) timeout = setTimeout(poll, delay);
  }

  async function poll() {
    if (!room || polling) return;
    polling = true;
    const current = room;
    const publish = dirty || competitionPending || acknowledgements.size || Date.now() - publishedAt >= HOST_HEARTBEAT_MS;
    const competitionUpdate = competitionPending ? competition : undefined;
    let delay;
    try {
      const credentials = { code: current.code, token: current.token };
      if (publish) dirty = false;
      const result = await remote(publish ? 'host' : 'peek', publish
        ? { ...credentials, snapshot: snapshot(), acks: [...acknowledgements.values()], competition: competitionUpdate } : credentials);
      if (!sameRoom(current, room)) return;
      if (publish) {
        acknowledgements.clear();
        if (competitionUpdate === competition) competitionPending = false;
        publishedAt = Date.now();
      }
      report(result.connected ? 'connected' : result.paired ? 'reconnecting' : 'waiting');
      for (const command of result.commands) {
        let ack = seen.get(command.id);
        if (!ack) {
          try {
            runCommand(command);
            ack = { id: command.id, ok: true };
          } catch (error) {
            ack = { id: command.id, ok: false, message: error.message };
          }
          seen.set(command.id, ack);
          if (seen.size > 150) seen.delete(seen.keys().next().value);
        }
        acknowledgements.set(command.id, ack);
      }
      delay = dirty || competitionPending || acknowledgements.size ? 0 : result.connected ? 140 : 400;
    } catch (error) {
      dirty = true;
      if (sameRoom(current, room) && error.status === 404) {
        room = null;
        access(HOST_KEY, null);
        report('expired');
      } else if (sameRoom(current, room)) {
        report('reconnecting');
        delay = 900;
      }
    } finally {
      polling = false;
      schedule(delay ?? 400);
    }
  }

  return {
    get room() { return room; },
    get status() { return status; },
    async connect() {
      if (!room) {
        const event = competition;
        room = await remote('create', { snapshot: snapshot(), competition: event ?? undefined });
        if (event === competition) competitionPending = false;
        access(HOST_KEY, room);
        seen.clear();
        acknowledgements.clear();
        dirty = true;
        report('waiting');
      }
      schedule(0);
      return room;
    },
    async close() {
      if (!room) return;
      const current = room;
      clearTimeout(timeout);
      try {
        await remote('close', { code: room.code, token: room.token });
      } catch (error) {
        if (error.status !== 404) { schedule(0); throw error; }
      }
      if (sameRoom(current, room)) {
        room = null;
        access(HOST_KEY, null);
        report('off');
      }
    },
    wake() {
      dirty = true;
      if (!polling) schedule(0);
    },
    setCompetition(next) {
      const key = JSON.stringify(next);
      if (competitionKey === key) return;
      competition = next;
      competitionKey = key;
      competitionPending = true;
      if (!polling) schedule(0);
    },
  };
}

const prettyStatus = status => ({
  off: 'Connect phone', waiting: 'Waiting for phone', connected: 'Phone connected',
  reconnecting: 'Reconnecting', expired: 'Connect phone',
})[status];

export function pairingPanel(room, status) {
  return `<div class="pair-grid"><div class="pair-image"><img class="pair-qr" src="${escapeHTML(room.qr)}" width="185" height="185" alt="Pairing QR code"></div>
    <div><p>Up to four scorekeepers can scan the same QR code or enter the pairing code.</p>
      <p class="pair-code">${withCode(room.code)}</p>
      <a href="?controller=1" target="_blank" rel="noopener">Open controller page ${icon('external')}</a>
      <p class="pair-status" data-pair-status role="status">${prettyStatus(status)}</p>
    </div></div><p>Keep the scoring desk open while you use the phone.</p>`;
}

function competitionPanels(event, skills, canOpen, nextId, allowed) {
  if (!event) return '';
  const rows = event.matches.map(match => {
    const teams = [match.red, match.blue].map(side => side.map(id => escapeHTML(event.teams[id]?.number ?? '—')).join(' / '));
    const promote = match.editable && match.id !== nextId;
    const attributes = `data-phone="${promote ? 'queue-match' : 'open-match'}" data-match="${escapeHTML(match.id)}" ${allowed}`;
    return `<li><div><strong>${escapeHTML(match.label)}</strong>${match.custom ? '<small>Custom match</small>' : ''}
      <p>Field ${escapeHTML(match.field)}${match.time ? ` at ${escapeHTML(match.time)}` : ''}</p>
      <p>${teams.join(event.game === 'engage' ? ' + ' : ' vs ')}</p></div>
      ${canOpen ? `<button type="button" class="button small" ${attributes}>${promote ? 'Move up next' : 'Open scorecard'}</button>` : ''}</li>`;
  }).join('');
  return `<details class="phone-competition" data-phone-panel="schedule"><summary>Upcoming matches</summary>
    ${rows ? `<ul class="phone-match-list">${rows}</ul>` : '<p class="arena-message">No matches queued.</p>'}</details>
    <details class="phone-competition" data-phone-panel="rankings"><summary>Rankings</summary>
      <div class="segmented" role="group" aria-label="Ranking type">
        <button type="button" data-phone="ranking-type" data-value="match" aria-pressed="${!skills}">Match</button>
        <button type="button" data-phone="ranking-type" data-value="skills" aria-pressed="${skills}">Skills</button></div>
      <div class="table-scroll">${rankings(event, skills)}</div></details>`;
}

export function startPhoneController(root) {
  const shell = document.querySelector('#app');
  const dialog = document.querySelector('#modal');
  const toast = document.querySelector('#toast');
  shell.classList.add('phone-shell');
  shell.querySelector('#topbar')?.remove();
  document.body.classList.add('phone-body');
  document.title = 'FieldDesk controller';
  let credentials = access(PHONE_KEY);
  let current;
  let competition;
  let competitionRevision = 0;
  let showSkillsRanking = false;
  let viewKey = '';
  let shownTarget;
  let loop;
  let checking = false;
  let heartbeatAt = 0;
  let sendTimer;
  let sending = false;
  const outgoing = [];
  const waiting = new Map();
  const groups = { engage: 'red', achieve: 'red' };
  let latestResponseAt = 0;
  let joining = false;
  let toastTimer;
  let rosterMarkup = '';
  const updateCountdown = countdownView(() => {
    if (current?.snapshot?.timer?.status === 'countdown') queue('clock', { value: 'countdown' });
  });

  function warn(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
  }

  function clearSession() {
    clearTimeout(loop);
    clearTimeout(sendTimer);
    sendTimer = undefined;
    outgoing.length = 0;
    heartbeatAt = 0;
    credentials = null;
    current = undefined;
    competition = undefined;
    competitionRevision = 0;
    showSkillsRanking = false;
    waiting.clear();
    access(PHONE_KEY, null);
    if (dialog.open) dialog.close();
    updateCountdown(0);
    viewKey = '';
    shownTarget = undefined;
  }

  function joinPage(code = '', error = '') {
    root.innerHTML = `<div class="phone-panel panel">
      <header><div class="phone-brand"><img src="./assets/fielddesk.svg" width="25" height="25" alt=""> FieldDesk</div><h1>Phone controller</h1><p>Enter the pairing code shown on the scoring desk.</p></header>
      <form data-pair-form>
        <label class="field">Pairing code <input name="code" value="${escapeHTML(code)}" maxlength="10" required autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="ABCD EFGH"></label>
        <button class="button primary" type="submit">Connect to desk</button>
        <p class="form-error" data-pair-error ${error ? '' : 'hidden'}>${escapeHTML(error)}</p>
      </form>
      <a href="./">Back to FieldDesk</a>
    </div>`;
  }

  async function join(code, approved) {
    if (joining) return;
    if (!PAIR_CODE.test(code)) {
      joinPage(code, 'Enter the eight-character code from the desk.');
      return;
    }
    joining = true;
    const token = approved?.token || generateToken();
    const submit = root.querySelector('[type=submit]');
    if (submit) { submit.disabled = true; submit.textContent = 'Connecting…'; }
    try {
      const data = await remote('join', { code, token });
      credentials = { code, token };
      heartbeatAt = Date.now();
      access(PHONE_KEY, credentials);
      history.replaceState({}, '', `${location.pathname}?controller=1`);
      accept(data);
      refresh();
    } catch (error) {
      clearSession();
      joinPage(withCode(code), error.message || 'Check your connection and try again.');
    } finally { joining = false; }
  }

  function accept(data) {
    if (Object.hasOwn(data, 'competition')) competition = data.competition;
    competitionRevision = data.competitionRevision ?? 0;
    current = data;
    latestResponseAt = Date.now();
    for (const entry of data.acknowledgements) {
      const sent = waiting.get(entry.id);
      if (!sent) continue;
      const { action } = sent.command;
      waiting.delete(entry.id);
      if (!entry.ok) {
        commandProblem(action, entry.message || 'The desk did not apply that change.');
      } else {
        if (dialog.open && dialog.querySelector(`[data-phone-form="${action}"]`)) dialog.close();
        if (action === 'save') warn('Result saved on the scoring desk');
        if (action === 'queue-match') warn('Match moved up next');
        if (action === 'edit-match-teams') warn('Match teams updated');
      }
    }
    for (const [id, sent] of waiting) {
      if (Date.now() - sent.at < 22_000) continue;
      waiting.delete(id);
      commandProblem(sent.command.action, 'The desk did not confirm the change. Check the desk before trying again.');
    }
    render();
  }

  function scheduleRefresh(delay) {
    if (checking || !credentials) return;
    clearTimeout(loop);
    loop = setTimeout(refresh, delay);
  }

  async function refresh() {
    const active = credentials;
    if (!active || checking) return;
    checking = true;
    const heartbeat = Date.now() - heartbeatAt >= PHONE_HEARTBEAT_MS;
    let retry = false;
    try {
      const data = await remote('read', { ...active, heartbeat, competitionRevision });
      if (!sameRoom(active, credentials)) return;
      if (heartbeat) heartbeatAt = Date.now();
      accept(data);
    } catch (error) {
      if (!sameRoom(active, credentials)) return;
      if (error.status === 404) {
        clearSession();
        joinPage('', 'This session ended. Enter a new code from the desk.');
        return;
      }
      if (current) {
        current = { ...current, hostOnline: false };
        render();
      }
      retry = true;
    } finally {
      checking = false;
      const delay = retry ? 750 : waiting.size ? 85 : 280;
      scheduleRefresh(sameRoom(active, credentials) ? delay : 0);
    }
  }

  function projectedCard(snap) {
    const card = cleanCard(snap.game, snap.mode, snap.card);
    for (const { command } of waiting.values()) {
      const { action, key, target, value } = command;
      if (target !== snap.target || !SCORE_ACTIONS.has(action)) continue;
      if (action === 'stop') card.stop = number(value, 0, 60);
      else {
        const old = card.values[key];
        const next = action === 'step' ? old + value : action === 'toggle' ? Number(!old) : value;
        setCardValue(snap.game, card, key, next);
      }
    }
    return card;
  }

  function online() { return current?.hostOnline && Date.now() - latestResponseAt < 6500; }
  function updateClock() {
    const display = root.querySelector('[data-phone-time]');
    const timing = current?.snapshot?.timer;
    const elapsed = Date.now() - latestResponseAt + (current?.snapshotAge || 0);
    updateCountdown(timing?.status === 'countdown' ? (timing.countdown || 0) - elapsed : 0);
    if (!display || !timing) return;
    const left = timing.status === 'running' ? timing.left - elapsed : timing.left;
    const formatted = timeText(Math.max(0, Math.ceil(left / 1000)));
    if (display.textContent !== formatted) display.textContent = formatted;
    display.classList.toggle('expiring', timing.status === 'running' && left <= 10_000);
  }

  function render() {
    const snap = current?.snapshot;
    if (!snap) return;
    const group = groups[snap.game];
    const isScore = snap.stage === 'score' && GAMES[snap.game] && MODES[snap.mode];
    const card = isScore ? projectedCard(snap) : null;
    const queuedActions = [...waiting.values()].map(entry => entry.command).filter(command => command.target === snap.target);
    const editsPending = queuedActions.some(command => SCORE_ACTIONS.has(command.action) || ['undo', 'save'].includes(command.action));
    const moving = queuedActions.some(command => ['next', 'open-match', 'queue-match', 'edit-match-teams', 'open-solo', 'awards'].includes(command.action));
    const skills = skillsTeams(snap);
    const key = JSON.stringify([snap.target, snap.stage, card, snap.timer?.status, snap.timer?.phase, snap.title,
      snap.subtitle, snap.queue, skills, snap.roster?.length, snap.awards, snap.canAdvance, snap.blocked, group, online(), editsPending, moving,
      competitionRevision, showSkillsRanking]);
    if (viewKey !== key) {
      const sameMatch = shownTarget === snap.target;
      const previousScores = sameMatch ? new Map([...root.querySelectorAll('[data-phone-score]')].map(node =>
        [node.dataset.phoneScore, node.textContent])) : new Map();
      const open = new Map([...root.querySelectorAll('details')].map((node, i) => [node.dataset.phonePanel ?? i, node.open]));
      const activeElement = document.activeElement;
      const focusSelector = activeElement?.dataset?.count ? `[data-count="${activeElement.dataset.count}"]` : null;
      const allowed = online() && !snap.blocked ? '' : 'disabled';
      let content;
      if (isScore) {
        const score = evaluate(snap.game, snap.mode, card);
        const duel = score.total === undefined;
        const choices = snap.game === 'engage' ? { red: 'Red bags', blue: 'Blue bags', yellow: 'Yellow bags' }
          : { red: 'Red goals', neutral: 'Neutral', blue: 'Blue goals', center: 'Center' };
        content = `<div class="phone-match"><h1>${escapeHTML(snap.title)}</h1><p>${escapeHTML(snap.subtitle || MODES[snap.mode])}</p></div>
          <div class="phone-scoreboard">
            <div class="phone-points ${duel ? 'phone-duel' : ''}">${duel
              ? `<div><span>Red</span><strong data-phone-score="red">${score.red}</strong></div><div><span>Blue</span><strong data-phone-score="blue">${score.blue}</strong></div>`
              : `<div><span>${snap.mode === 'alliance' ? 'Shared score' : 'Total score'}</span><strong data-phone-score="total">${score.total}</strong></div>`}</div>
            <div class="phone-clock"><span>${escapeHTML(snap.timer.phase)}</span><strong data-phone-time></strong></div>
            <div class="phone-clock-actions"><button class="button primary" type="button" data-phone="clock" ${snap.timer.status === 'countdown' ? 'disabled' : allowed}>
              ${icon(snap.timer.status === 'running' ? 'pause' : 'play')}${CLOCK_ACTIONS[snap.timer.status]}</button>
              <button class="button" type="button" data-phone="reset-clock" ${allowed} aria-label="Reset clock">${icon('reset')}</button>
            </div></div>
          ${snap.blocked ? '<p class="phone-message">The desk has a dialog open. Finish there to resume scoring.</p>' : ''}
          <div class="phone-group" role="group" aria-label="Scoring section">${Object.entries(choices).map(([value, label]) =>
            `<button class="button small ${group === value ? 'tinted' : ''}" type="button" data-phone="group" data-group="${value}" aria-pressed="${group === value}">${label}</button>`).join('')}</div>
          <fieldset class="phone-fields" data-${snap.game === 'engage' ? 'bag' : 'zone'}-filter="${group}" ${allowed}><legend>Scorecard</legend>${renderCounters(snap.game, snap.mode, card)}</fieldset>
          ${snap.mode !== 'alliance' || snap.showStop ? `<label class="stop-field">Seconds left at stop <input type="number" min="0" max="60" value="${card.stop}" data-phone-stop ${allowed}></label>` : ''}
          <div class="phone-savebar"><button class="button" type="button" data-phone="undo" ${allowed}>${icon('reset')} Undo</button>
            <button class="button primary" type="button" data-phone="review" ${editsPending ? 'disabled' : allowed}>${icon('save')} Review score</button></div>`;
      } else {
        const item = snap.queue;
        const match = competition?.matches.find(entry => entry.id === item?.id);
        const shared = competition?.game === 'engage';
        const sides = match ? [
          { label: shared ? 'Team 1' : 'Red alliance', numbers: match.red.map(id => competition.teams[id]?.number ?? '—') },
          { label: shared ? 'Team 2' : 'Blue alliance', numbers: match.blue.map(id => competition.teams[id]?.number ?? '—') },
        ] : [];
        const ready = moving ? 'disabled' : allowed;
        content = `<section class="phone-panel phone-queue">
          <header><h1>${item ? 'Up next' : 'Scoring desk'}</h1>${snap.title ? `<p>${escapeHTML(snap.title)}</p>` : ''}</header>
          ${item ? `${matchCall(item, sides)}<div class="phone-start">
            <button class="button primary" type="button" data-phone="next" ${ready}>Start next match</button>
            ${match?.editable ? `<button class="button" type="button" data-phone="edit-match-teams" ${ready}>Edit teams</button>` : ''}</div>` : '<p>No match queued.</p>'}
          <div class="phone-secondary">
            ${skills.length ? `<button class="button ghost" type="button" data-phone="skills" ${ready}>Add skills run</button>` : ''}
            ${snap.roster?.length ? `<button class="button ghost" type="button" data-phone="roster" ${ready}>Team check-in</button>` : ''}
            ${typeof snap.awards === 'boolean' ? `<button class="button ghost" type="button" data-phone="awards" ${ready}>${snap.awards ? 'End awards' : 'Show awards'}</button>` : ''}
          </div></section>`;
      }
      root.innerHTML = `<div class="phone-header"><div class="phone-brand"><img src="./assets/fielddesk.svg" width="25" height="25" alt=""> Controller</div>
        <span class="phone-connection ${online() ? 'online' : ''}">${online() ? 'Desk online' : 'Reconnecting'}</span>
        <button class="button small ghost" data-phone="disconnect" type="button">Leave</button></div>${content}
        ${competitionPanels(competition, showSkillsRanking, snap.stage === 'queue', snap.queue?.id, moving ? 'disabled' : allowed)}`;
      const details = [...root.querySelectorAll('details')];
      if (viewKey && open.size) details.forEach((node, i) => {
        const previous = open.get(node.dataset.phonePanel ?? i);
        if (previous !== undefined) node.open = previous;
      });
      if (focusSelector) root.querySelector(focusSelector)?.focus({ preventScroll: true });
      if (sameMatch) for (const node of root.querySelectorAll('[data-phone-score]')) {
        scoreChanged(node, previousScores.get(node.dataset.phoneScore), node.textContent);
      }
      shownTarget = snap.target;
      viewKey = key;
    }
    renderRoster();
    updateClock();
  }

  function queue(action, data = {}) {
    if (!online() || current.snapshot.blocked) return false;
    if (waiting.size >= 40) {
      commandProblem(action, 'The desk is catching up. Try again in a moment.');
      return false;
    }
    const command = { id: crypto.randomUUID(), target: current.snapshot.target, action, ...data };
    waiting.set(command.id, { at: Date.now(), command });
    outgoing.push(command);
    render();
    scheduleSend();
    return true;
  }

  function scheduleSend() {
    if (!credentials || sending || sendTimer !== undefined || !outgoing.length) return;
    sendTimer = setTimeout(() => {
      sendTimer = undefined;
      sendCommands();
    }, 16);
  }

  async function sendCommands() {
    const room = credentials;
    const target = outgoing[0]?.target;
    if (!room || !target) return;
    const boundary = outgoing.findIndex(command => command.target !== target);
    const count = boundary < 0 ? 20 : Math.min(20, boundary);
    const commands = outgoing.splice(0, count).filter(command => waiting.has(command.id));
    if (!commands.length) { scheduleSend(); return; }
    sending = true;
    try {
      try {
        await remote('command', { ...room, commands });
      } catch (error) {
        if (!sameRoom(room, credentials) || (error.status && error.status < 500)) throw error;
        await remote('command', { ...room, commands });
      }
    } catch (error) {
      if (!sameRoom(room, credentials)) return;
      if (error.status && error.status < 500) {
        for (const command of commands) {
          if (waiting.delete(command.id)) commandProblem(command.action, error.message);
        }
      } else {
        warn('Waiting for the desk to confirm the changes.');
      }
    } finally {
      sending = false;
      if (sameRoom(room, credentials)) {
        scheduleRefresh(0);
        render();
      }
      scheduleSend();
    }
  }

  function commandProblem(action, message) {
    const form = dialog.open && dialog.querySelector(`[data-phone-form="${action}"]`);
    if (!form) { warn(message); return; }
    const feedback = form.querySelector('.form-error');
    feedback.textContent = message;
    feedback.hidden = false;
    for (const input of form.querySelectorAll('[type=submit]')) input.disabled = false;
  }

  function skillsTeams(snap) {
    return (snap.roster ?? snap.skills ?? []).filter(team => team.attempts < 5);
  }

  function renderRoster() {
    const list = dialog.querySelector('[data-phone-roster]');
    if (!dialog.open || !list) return;
    const snap = current?.snapshot;
    if (snap?.stage !== 'queue' || !snap.roster) { dialog.close(); return; }
    const query = dialog.querySelector('[data-roster-search]').value.trim().toLowerCase();
    const teams = new Map(snap.roster.filter(team => team.number.toLowerCase().includes(query))
      .map(team => [team.id, { ...team }]));
    for (const { command } of waiting.values()) {
      if (command.action !== 'team-status' || command.target !== snap.target) continue;
      const { teamId, field, value } = command.value;
      if (teams.has(teamId)) teams.get(teamId)[field] = value;
    }
    const allowed = online() && !snap.blocked ? '' : 'disabled';
    const toggle = (team, field, off, on) => `<button type="button" class="button small ${team[field] ? 'tinted' : ''}" data-phone="team-status"
      data-team-id="${escapeHTML(team.id)}" data-team-field="${field}" data-team-value="${!team[field]}"
      aria-label="${escapeHTML(`${team[field] ? on : off} for ${team.number}`)}" aria-pressed="${Boolean(team[field])}" ${allowed}>${team[field] ? on : off}</button>`;
    const markup = [...teams.values()].map(team => `<div class="phone-team"><b class="num">${escapeHTML(team.number)}</b>
      <div class="actions">${toggle(team, 'checked', 'Check in', 'Checked in')}${toggle(team, 'inspected', 'Mark passed', 'Passed inspection')}</div></div>`).join('')
      || '<p>No teams match that number.</p>';
    if (markup === rosterMarkup) return;
    rosterMarkup = markup;
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null;
    list.innerHTML = markup;
    if (focused?.teamId) [...list.querySelectorAll('[data-team-id]')].find(node =>
      node.dataset.teamId === focused.teamId && node.dataset.teamField === focused.teamField)?.focus({ preventScroll: true });
  }

  function showRoster() {
    rosterMarkup = '';
    dialog.innerHTML = `<div class="modal-head"><h2 id="modal-heading">Team check-in</h2></div>
      <div class="modal-body"><label class="field">Find team <input type="search" data-roster-search autocomplete="off" placeholder="Team number"></label>
        <div class="phone-roster" data-phone-roster></div></div>
      <div class="modal-foot">${button('Close', 'unused', '', '', 'data-phone="cancel"')}</div>`;
    dialog.querySelector('[data-roster-search]').addEventListener('input', renderRoster);
    dialog.showModal();
    renderRoster();
  }

  function skillsForm() {
    const snap = current.snapshot;
    const skills = skillsTeams(snap);
    if (!skills.length) return;
    dialog.innerHTML = `<form data-phone-form="open-solo"><div class="modal-head"><h2 id="modal-heading">Add skills run</h2></div>
      <div class="modal-body">
        <div class="field"><label for="skills-team">Team</label>
          <select id="skills-team" name="team">${skills.map(team => `<option value="${escapeHTML(team.id)}">${escapeHTML(team.number)} (${team.attempts}/5)</option>`).join('')}</select></div>
        <div class="field"><label for="skills-mode">Run type</label>
          <select id="skills-mode" name="mode"><option value="driving">${MODES.driving}</option><option value="coding">${MODES.coding}</option></select></div>
        <p class="form-error" role="status" hidden></p>
      </div><div class="modal-foot">${button('Cancel', 'unused', '', '', 'data-phone="cancel"')}
        <button type="submit" class="button primary">Open scorecard</button></div></form>`;
    const form = dialog.querySelector('form');
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!online() || current.snapshot.target !== snap.target) {
        commandProblem('open-solo', 'The desk changed matches. Open the skills form again.');
        return;
      }
      const values = new FormData(form);
      if (!queue('open-solo', { value: { teamId: values.get('team'), mode: values.get('mode') } })) return;
      event.submitter.disabled = true;
      const feedback = form.querySelector('.form-error');
      feedback.textContent = 'Opening scorecard…';
      feedback.hidden = false;
    });
    dialog.showModal();
  }

  function queuedTeamsForm() {
    const snap = current.snapshot;
    const match = competition?.matches.find(item => item.id === snap.queue?.id && item.editable);
    if (!match) return;
    const teams = Object.entries(competition.teams).sort(([, a], [, b]) => a.number.localeCompare(b.number, undefined, { numeric: true }));
    const size = match.red.length;
    const sides = ['red', 'blue'];
    const fields = sides.flatMap((side, group) => match[side].map((selected, index) => {
      const label = size === 1 ? `Team ${group + 1}` : `${side === 'red' ? 'Red' : 'Blue'} alliance · Team ${index + 1}`;
      return `<label class="field">${label}<select name="${side}-${index}" required>${teams.map(([id, team]) =>
        `<option value="${escapeHTML(id)}" ${id === selected ? 'selected' : ''}>${escapeHTML(team.number)}${team.name ? ` · ${escapeHTML(team.name)}` : ''}</option>`).join('')}</select></label>`;
    })).join('');
    dialog.innerHTML = `<form data-phone-form="edit-match-teams"><div class="modal-head"><h2 id="modal-heading">Edit ${escapeHTML(match.label)} teams</h2></div>
      <div class="modal-body">${fields}<p class="form-error" role="alert" hidden></p></div>
      <div class="modal-foot">${button('Cancel', 'unused', '', '', 'data-phone="cancel"')}
        <button type="submit" class="button primary">Save teams</button></div></form>`;
    const form = dialog.querySelector('form');
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!online() || current.snapshot.target !== snap.target) {
        commandProblem('edit-match-teams', 'The match queue changed. Open the team assignments again.');
        return;
      }
      const data = new FormData(form);
      const selected = side => match[side].map((_, index) => data.get(`${side}-${index}`));
      const red = selected('red');
      const blue = selected('blue');
      if (new Set([...red, ...blue]).size !== red.length + blue.length) {
        commandProblem('edit-match-teams', 'Choose a different team for each spot.');
        return;
      }
      if (queue('edit-match-teams', { value: { matchId: match.id, red, blue } })) event.submitter.disabled = true;
    });
    dialog.showModal();
  }

  function review() {
    const snap = current.snapshot;
    const score = evaluate(snap.game, snap.mode, projectedCard(snap));
    const scoreText = score.total === undefined ? `Red ${score.red} · Blue ${score.blue}` : `${score.total} points`;
    dialog.innerHTML = `<form data-phone-form="save"><div class="modal-head"><h2 id="modal-heading">Review score</h2></div>
      <div class="modal-body"><h3>${scoreText}</h3><p>${escapeHTML(snap.title)}</p>
      ${(snap.teams || []).map(team => `<label class="field">Team ${escapeHTML(team.number)}
        <select name="call-${escapeHTML(team.id)}">${Object.entries(CALLS).map(([key, label]) => `<option value="${key}" ${key === team.call?.status ? 'selected' : ''}>${label}</option>`).join('')}</select>
        <input name="rule-${escapeHTML(team.id)}" value="${escapeHTML(team.call?.rule)}" maxlength="50" aria-label="Rule for team ${escapeHTML(team.number)}" placeholder="Rule or detail"></label>`).join('')}
      <label class="field">Notes <textarea name="note" maxlength="500">${escapeHTML(snap.note)}</textarea></label>
      <p class="form-error" role="alert" hidden></p></div>
      <div class="modal-foot">${button('Cancel', 'unused', '', '', 'data-phone="cancel"')}
      ${snap.canAdvance ? '<button type="submit" class="button" name="advance" value="1">Save &amp; next</button>' : ''}
      <button type="submit" class="button primary">Save score</button></div></form>`;
    const feedback = dialog.querySelector('.form-error');
    dialog.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      if (!online() || current.snapshot.target !== snap.target) {
        commandProblem('save', 'The desk has moved to another match. Open the current scorecard before saving.');
        return;
      }
      const form = new FormData(event.target, event.submitter);
      const calls = Object.fromEntries((snap.teams || []).map(team => [team.id, { status: form.get(`call-${team.id}`), rule: form.get(`rule-${team.id}`).trim() }]));
      if (!queue('save', { value: { calls, note: form.get('note').trim(), advance: form.get('advance') === '1' } })) return;
      for (const button of dialog.querySelectorAll('[type=submit]')) button.disabled = true;
      feedback.textContent = 'Waiting for the scoring desk…';
      feedback.hidden = false;
    });
    dialog.showModal();
  }

  root.addEventListener('submit', event => {
    if (!event.target.matches('[data-pair-form]')) return;
    event.preventDefault();
    join(normalizeCode(new FormData(event.target).get('code')));
  });
  document.addEventListener('click', async event => {
    const item = event.target.closest('[data-phone], [data-action="step"], [data-action="toggle-score"]');
    if (!item) return;
    const { phone, action, key, step } = item.dataset;
    if (phone === 'cancel') { dialog.close(); return; }
    if (phone === 'disconnect' && credentials) {
      const active = credentials;
      clearSession();
      joinPage();
      await remote('leave', active).catch(() => {});
      return;
    }
    if (phone === 'group') { groups[current.snapshot.game] = item.dataset.group; render(); return; }
    if (phone === 'ranking-type') { showSkillsRanking = item.dataset.value === 'skills'; render(); return; }
    if (!online()) return;
    if (phone === 'review') review();
    else if (phone === 'open-match' || phone === 'queue-match') queue(phone, { value: item.dataset.match });
    else if (phone === 'edit-match-teams') queuedTeamsForm();
    else if (phone === 'skills') skillsForm();
    else if (phone === 'roster') showRoster();
    else if (phone === 'team-status') queue(phone, { value: {
      teamId: item.dataset.teamId, field: item.dataset.teamField, value: item.dataset.teamValue === 'true',
    } });
    else if (phone === 'awards') queue(phone, { value: !current.snapshot.awards });
    else if (phone === 'clock') queue(phone, { value: current.snapshot.timer.status });
    else if (phone === 'reset-clock') {
      if (current.snapshot.timer.status === 'ready' || confirm('Reset the match clock?')) queue(phone);
    } else if (phone) queue(phone);
    else if (action === 'step') queue('step', { key, value: Number(step) });
    else if (action === 'toggle-score') queue('toggle', { key });
  });
  root.addEventListener('change', event => {
    const input = event.target;
    if (input.dataset.count) queue('set', { key: input.dataset.count, value: number(input.value, 0, 500) });
    if (input.dataset.roller) queue('roller', { key: `${input.dataset.roller}.roller`, value: input.value });
    if ('phoneStop' in input.dataset) queue('stop', { value: number(input.value, 0, 60) });
  });
  setInterval(updateClock, 100);
  const fromURL = normalizeCode(location.hash.slice(1));
  joinPage(fromURL ? withCode(fromURL) : '');
  if (fromURL) join(fromURL, credentials?.code === fromURL ? credentials : null);
  else if (credentials) refresh();
}
