import { GAMES, MODES, TIERS, ZONES, blankCard, cleanCard, evaluate, goalName, number, setCardValue } from './rules.mjs';
import { CALLS, addEngageTiebreak, beginAchievePlayoffs, beginEngageFinals, createSchedule, editableResult, eventChampion, finalsEligible,
  makeEvent, makeTeam, matchReady, matchSlots, minimumTeams, nextMatch, parseRoster, pendingQualifications,
  promoteQualification, qualificationCounts, qualifierMatches, resolvePlayoff, rosterTeam, saveQualification, slotTime, uid } from './event.mjs';
import { badge, brandButton, button, dateText, escapeHTML, icon } from './ui.mjs';
import { scoreView, refreshScore } from './score-view.mjs';
import { eventView, historyEntries, historyView, teamNumbers } from './event-view.mjs';
import { FIELD_DISPLAY, accountWorkspace, download, exportScores, isWorkspaceUpdate, loadState, readBackup, saveState } from './storage.mjs';
import { MatchClock, countdownView, refreshClock } from './timer.mjs';
import { bindTimeline, recordTimedScore, timelineView, validTimeline } from './score-timeline.mjs';
import { hostController, pairingPanel, startPhoneController } from './controller.mjs';
import { showFieldDisplay } from './field-display.mjs';
import { displayPublisher } from './display-sharing.mjs';
import { participantPublisher, participantRankings } from './participant-sharing.mjs';
import { cloudFeatures } from './cloud.mjs';

const $ = selector => document.querySelector(selector);
const root = $('#main-content');
const modal = $('#modal');
const NAV = { score: 'Scorekeeper', event: 'Competition', history: 'History' };
const route = () => /^\/(account|join)\/?$/.test(location.pathname) || location.hash === '#account'
  ? 'account' : Object.keys(NAV).find(view => `#${view}` === location.hash) || 'score';
const pageURL = (view, { competition, join } = {}) => view === 'account'
  ? (join ? `/join#${encodeURIComponent(join)}` : competition ? `/account?competition=${encodeURIComponent(competition)}` : '/account') : `/#${view}`;
const EVENT_TABS = ['desk', 'schedule', 'teams', 'standings', 'solo', 'playoffs'];

let state = loadState();
let cloud;
let account;
let accountModule;
let inviteTarget;
let workspaceUid = '';
let storageReady = true;
let page = route();
let workPage = page === 'account' ? 'score' : page;
let eventTab = 'desk';
let deskField = 0;
let context = null;
let controlTarget = crypto.randomUUID();
let toastTimeout;
let updateCountdown;
let awardsEvent;
let recordedRun;
let timedSamples = [];
let scoreChangedDuringRun = false;
const undoStacks = new Map();
const historyFilters = { game: '', kind: '' };
const clock = new MatchClock(syncClock, state.sound);
const phoneHost = hostController(controlSnapshot, runPhoneAction, updateConnectionStatus);
const displayShare = displayPublisher();

const gameKey = () => context?.game ?? state.game;
const modeKey = () => context?.mode ?? state.mode;
const draftKey = () => context?.key ?? `practice:${gameKey()}:${modeKey()}`;
const scorecard = () => cleanCard(gameKey(), modeKey(), state.drafts[draftKey()] ?? context?.original?.card);
const activeEvent = () => state.events.find(event => event.id === state.active) ?? state.events.at(-1);
const byId = (entries, id) => entries.find(entry => entry.id === id);
const participantShare = participantPublisher(id => byId(state.events, id), id =>
  workPage === 'score' && context?.kind === 'match' && context.eventId === id && !context.editing ? context.id : undefined);
const labelAttr = value => escapeHTML(value ?? '');
const cleanText = (value, length) => String(value ?? '').trim().slice(0, length);
const options = (map, selected) => Object.entries(map).map(([key, label]) => `<option value="${labelAttr(key)}" ${key === selected ? 'selected' : ''}>${escapeHTML(label)}</option>`).join('');

function notify(message) {
  const toast = $('#toast');
  clearTimeout(toastTimeout);
  toast.textContent = message;
  toast.classList.add('show');
  toastTimeout = setTimeout(() => toast.classList.remove('show'), 2850);
}

function statusBar() {
  const signedIn = cloud?.signedIn();
  const devices = page === 'score' || (page === 'event' && activeEvent())
    ? '<button class="button ghost device-button" type="button" data-action="share-devices">Devices</button>' : '';
  return `<div class="topbar-inner">${brandButton()}
    <nav class="nav" aria-label="Main navigation">${Object.entries(NAV).map(([view, label]) =>
      `<a class="nav-item" href="${pageURL(view)}" data-action="page" data-value="${view}" ${view === page ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
    <div class="topbar-actions">${devices}<a class="button account-button" href="/account" data-action="page" data-value="account"
      data-account-link ${page === 'account' ? 'aria-current="page"' : ''}>${signedIn ? 'Account' : 'Sign in'}</a></div>
    ${storageReady ? '' : '<p class="storage-error" role="alert">Browser storage unavailable</p>'}</div>`;
}

function persist(message, sync = true) {
  const before = storageReady;
  storageReady = saveState(state, workspaceUid);
  if (sync) cloud?.changed((context?.eventId && byId(state.events, context.eventId)) || activeEvent());
  if (before !== storageReady) $('#topbar').innerHTML = statusBar();
  if (message || before !== storageReady) notify(storageReady ? (message || 'Storage is available again') : 'Browser storage is full or unavailable. Export your event to keep a copy.');
}

function render({ moveFocus = false, preserve = false } = {}) {
  const selected = preserve ? document.activeElement?.dataset : null;
  const focusData = selected && { ...selected };
  document.body.dataset.page = page;
  $('#topbar').innerHTML = statusBar();
  if (page === 'score') {
    root.innerHTML = scoreView(gameKey(), modeKey(), scorecard(), clock, context, state.sound);
    updateUndo();
    syncClock(true, true);
  } else if (page === 'event') {
    const event = activeEvent();
    root.innerHTML = eventView(state.events, event, eventTab, deskField, awardsEvent === event?.id);
    refreshCloud();
  } else if (page === 'account') {
    renderAccount();
  } else {
    root.innerHTML = historyView(state, historyFilters);
  }
  if (page !== 'score') {
    if (workPage !== 'score') updateCountdown?.(0);
    relayDisplay(true);
  }
  if (moveFocus) {
    root.focus({ preventScroll: true });
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  } else if (focusData?.action) {
    const target = [...root.querySelectorAll('[data-action]')].find(node => node.dataset.action === focusData.action
      && node.dataset.value === focusData.value && node.dataset.id === focusData.id);
    target?.focus({ preventScroll: true });
  }
  phoneHost.wake();
  participantShare.refresh();
  if (phoneHost.room) phoneHost.setCompetition(phoneCompetition());
}

function go(view, clear = true, { competition, join, invite, push = true } = {}) {
  if (!NAV[view] && view !== 'account') return;
  const returningToDesk = page === 'account' && view === workPage;
  if (page === 'account' && view !== 'account') account?.stop();
  if (clear && context && view !== 'account' && !returningToDesk) {
    context = null;
    clock.reset(state.game, state.mode, false);
  }
  page = view;
  inviteTarget = invite ? competition : undefined;
  if (view !== 'account') {
    workPage = view;
    if (view !== 'event') awardsEvent = undefined;
    if (!returningToDesk) controlTarget = crypto.randomUUID();
  }
  const url = pageURL(view, { competition, join });
  if (push && location.pathname + location.search + location.hash !== url) history.pushState({}, '', url);
  document.title = view === 'account' ? `${/^\/join\/?$/.test(location.pathname) ? 'Join competition' : 'Account'} · FieldDesk` : 'FieldDesk';
  render({ moveFocus: true });
  cloud?.wake(0);
}

function relayDisplay(refreshSchedule = false) {
  const event = context?.eventId ? byId(state.events, context.eventId) : workPage === 'event' ? activeEvent() : null;
  let relay = { eventId: event?.id, filterField: deskField };
  if (workPage === 'score') {
    const { total, red, blue } = evaluate(gameKey(), modeKey(), scorecard());
    const match = context?.kind === 'match' && event ? byId(event.matches, context.id) : null;
    relay = { ...relay, game: gameKey(), matchId: match?.id, field: match?.field, teamIds: context?.teamIds,
      teamNames: context ? undefined : state.practiceTeams[draftKey()],
      title: match ? `${match.label}${context.attempt ? ` · Tiebreak ${context.attempt}` : ''}` : context ? MODES[modeKey()] : GAMES[gameKey()].title,
      mode: MODES[modeKey()], total, red, blue, remaining: clock.remaining, deadline: clock.deadline,
      countdownUntil: clock.countdownUntil, phase: clock.phaseLabel(), status: clock.status,
      finalPhase: clock.finalPhase,
      endgame: clock.phases.length > 1 && clock.phase === 1 && clock.status === 'running' };
  } else {
    const queued = event && nextMatch(event, deskField);
    relay = { ...relay, game: event?.game, matchId: queued?.id, field: queued?.field,
      title: queued?.label ?? 'No match queued', mode: queued ? MODES.alliance : '', status: 'queued', phase: queued ? 'Up next' : '' };
    if (event && awardsEvent === event.id) relay.ceremony = true;
  }
  try {
    localStorage.setItem(FIELD_DISPLAY, JSON.stringify(relay));
  } catch {
    // The scorekeeper and timer can still run with storage disabled.
  }
  displayShare.update(relay, event, refreshSchedule);
}

function syncClock(relay, refreshSchedule = false) {
  if (workPage === 'score') {
    if (clock.run !== recordedRun) {
      recordedRun = clock.run;
      timedSamples = [];
      scoreChangedDuringRun = false;
    }
    if (!timedSamples.length && clock.status === 'running') {
      recordTimedScore(timedSamples, 0, evaluate(gameKey(), modeKey(), scorecard()));
    }
    refreshClock(root, clock);
    updateCountdown?.(clock.countdownLeft());
  }
  if (relay) { relayDisplay(refreshSchedule); phoneHost.wake(); }
}

function trackScore(score) {
  if (recordedRun !== clock.run || !timedSamples.length || !['running', 'paused', 'break'].includes(clock.status)) return;
  if (recordTimedScore(timedSamples, clock.elapsedSeconds, score)) scoreChangedDuringRun = true;
}

function resultTimeline() {
  if (recordedRun === clock.run && scoreChangedDuringRun) {
    return { through: Math.max(clock.elapsedSeconds, timedSamples.at(-1)[0]), samples: [...timedSamples] };
  }
  const prior = context?.original?.timeline;
  return validTimeline(prior, gameKey(), modeKey()) ? prior : undefined;
}

function phoneCompetition() {
  const event = workPage === 'event' ? activeEvent() : byId(state.events, context?.eventId);
  if (!event) return null;
  const matches = event.matches.filter(match => (!deskField || match.field === deskField) && matchReady(event, match)
    && !(context?.kind === 'match' && context.id === match.id));
  return { id: event.id, name: event.name, ...participantRankings(event), matches: matches.map(match => ({
    id: match.id, label: match.label, field: match.field, time: slotTime(event, match), ...matchSlots(event, match),
    custom: Boolean(match.custom), editable: match.stage === 'qual' && !event.playoffs, status: 'scheduled',
  })) };
}

function controlSnapshot() {
  const blocked = modal.open && !modal.querySelector('[data-pair-status], [data-display-share], [data-participants-share]');
  if (workPage !== 'score') {
    const event = workPage === 'event' ? activeEvent() : null;
    const pending = event && nextMatch(event, deskField);
    const teams = pending ? matchSlots(event, pending) : null;
    const red = teams ? teamNumbers(event, teams.red) : '';
    const blue = teams ? teamNumbers(event, teams.blue) : '';
    return { target: `${controlTarget}:${event?.id ?? ''}:${pending?.id ?? ''}`, stage: event ? 'queue' : 'idle', title: event?.name, blocked,
      roster: event ? teamsWithAttempts(event).map(({ team, attempts }) => ({
        id: team.id, number: team.number, checked: team.checked, inspected: team.inspected, attempts,
      })) : undefined,
      awards: eventChampion(event) ? awardsEvent === event.id : undefined,
      queue: pending ? { id: pending.id, label: pending.label, field: pending.field, time: slotTime(event, pending), custom: Boolean(pending.custom),
        teams: `${red}${event.game === 'engage' ? ' + ' : ' vs '}${blue}` } : null };
  }
  const game = gameKey();
  const mode = modeKey();
  const event = context?.eventId && byId(state.events, context.eventId);
  const teams = event ? context.teamIds.map(id => ({ id, number: rosterTeam(event, id).number, call: context.original?.calls?.[id] })) : [];
  return { target: controlTarget, stage: 'score', game, mode, blocked, teams, card: scorecard(),
    title: context?.title ?? GAMES[game].title, subtitle: context?.subtitle ?? MODES[mode],
    note: context?.original?.note ?? '', showStop: Boolean(context?.showStop), canAdvance: canAdvance(),
    timer: { status: clock.status, phase: clock.phaseLabel(), countdown: clock.countdownLeft(),
      left: clock.deadline ? Math.max(0, clock.deadline - Date.now()) : clock.remaining * 1000 } };
}

function updateConnectionStatus(status) {
  const holder = $('#topbar [data-action="share-devices"]');
  if (holder) holder.setAttribute('aria-label', status === 'connected' ? 'Devices, phone connected' : 'Devices');
  const label = modal.querySelector('[data-pair-status]');
  if (label) label.textContent = status === 'connected' ? 'Phone connected' : status === 'waiting' ? 'Waiting for phone' : 'Reconnecting';
}

function changePhoneQueue(action, value, next) {
  const event = activeEvent();
  const id = action === 'queue-match' ? value : value.matchId;
  const pending = pendingQualifications(event);
  const match = byId(pending, id);
  if (!match || event.playoffs || (deskField && match.field !== deskField)) throw new Error('That qualification match is no longer queued.');
  if (action === 'queue-match') {
    promoteQualification(event, id, deskField);
  } else {
    if (id !== next?.id) throw new Error('The next match changed. Open its team assignments again.');
    const { red, blue } = value;
    if (JSON.stringify([red, blue]) === JSON.stringify([match.red, match.blue])) return;
    const draft = state.drafts[`match:${event.id}:${id}:0`];
    if (draft && JSON.stringify(cleanCard(event.game, 'alliance', draft)) !== JSON.stringify(blankCard(event.game, 'alliance'))) {
      throw new Error('Clear the draft score at the desk before changing the teams.');
    }
    saveQualification(event, { id, label: match.label, red, blue,
      preferredField: deskField || match.preferredField || 0, position: pending.indexOf(match) });
  }
  controlTarget = crypto.randomUUID();
  persist(action === 'queue-match' ? `${match.label} is up next` : 'Match teams updated');
  render();
}

function runPhoneAction(command) {
  const current = controlSnapshot();
  if (command.target !== current.target) throw new Error('The desk moved to another match. Check the current scorecard.');
  if (current.blocked) throw new Error('Finish the open dialog at the scoring desk.');
  if (['queue-match', 'edit-match-teams'].includes(command.action) && current.stage === 'queue') {
    changePhoneQueue(command.action, command.value, current.queue);
    return;
  }
  if (['next', 'open-match'].includes(command.action) && current.stage === 'queue') {
    const event = activeEvent();
    const match = command.action === 'next' ? nextMatch(event, deskField) : byId(event.matches, command.value);
    if (!match || (deskField && match.field !== deskField) || !matchReady(event, match)) throw new Error('That match is no longer ready to score.');
    openMatch(event, match);
    if (context?.id !== match.id) throw new Error('This match cannot be started.');
    if (command.action === 'next') controlClock();
    return;
  }
  if (command.action === 'open-solo' && current.stage === 'queue') {
    const event = activeEvent();
    const { teamId, mode } = command.value;
    if (!current.roster.some(team => team.id === teamId && team.attempts < 5)) throw new Error('This team has used its solo attempts or left the event.');
    eventTab = 'solo';
    openSolo(event, rosterTeam(event, teamId), mode);
    return;
  }
  if (command.action === 'team-status' && current.stage === 'queue') {
    const { teamId, field, value } = command.value;
    setTeamStatus(rosterTeam(activeEvent(), teamId), field, value);
    return;
  }
  if (command.action === 'awards' && current.stage === 'queue') {
    setAwards(command.value);
    return;
  }
  if (current.stage !== 'score') throw new Error('Open a scorecard at the desk.');
  const { action, key, value } = command;
  if (action === 'clock') {
    if (clock.status !== value) throw new Error('The clock phase changed. Check the timer.');
    controlClock();
  } else if (action === 'reset-clock') clock.reset();
  else if (clock.status === 'countdown') throw new Error('Wait for the match to start.');
  else if (action === 'stop') setStop(value);
  else if (action === 'undo') undoScore();
  else if (action === 'save') commitScore(value);
  else if (Object.hasOwn(current.card.values, key)) {
    const old = current.card.values[key];
    if (action === 'step') changeCard(key, old + value);
    if (action === 'set' || action === 'roller') changeCard(key, value);
    if (action === 'toggle') changeCard(key, old ? 0 : 1);
  } else throw new Error('That counter is unavailable for this match.');
}

function updateUndo() {
  const undo = root.querySelector('[data-score-undo]');
  if (undo) undo.disabled = !undoStacks.get(draftKey())?.length;
}

function rememberScore(card) {
  const key = draftKey();
  const stack = undoStacks.get(key) ?? [];
  stack.push(card);
  undoStacks.set(key, stack.slice(-30));
}

function undoScore() {
  const card = undoStacks.get(draftKey())?.pop();
  if (!card) return;
  card.stop = scorecard().stop;
  state.drafts[draftKey()] = card;
  trackScore(evaluate(gameKey(), modeKey(), card));
  render({ preserve: true });
  persist('Last score change undone', false);
}

function changeCard(key, nextValue, activeInput = null) {
  const card = scorecard();
  if (!Object.hasOwn(card.values, key)) return;
  const game = gameKey();
  const mode = modeKey();
  const previous = structuredClone(card);
  const changed = setCardValue(game, card, key, nextValue);
  if (activeInput && activeInput.value !== '' && String(card.values[key]) !== activeInput.value) activeInput.value = card.values[key];
  if (!changed) return;
  rememberScore(previous);
  state.drafts[draftKey()] = card;
  trackScore(refreshScore(root, game, mode, card, activeInput));
  updateUndo();
  persist(undefined, false);
  relayDisplay();
  phoneHost.wake();
}

function setStop(value) {
  const stop = root.querySelector('[data-stop]');
  if (!stop && !(page === 'account' && context?.showStop)) return;
  const card = scorecard();
  card.stop = number(value, 0, 60);
  if (stop) stop.value = card.stop;
  state.drafts[draftKey()] = card;
  persist(undefined, false);
  phoneHost.wake();
}

function dialog(title, content, submit, saveLabel = 'Save', extra = '') {
  modal.innerHTML = `<form>
    <div class="modal-head between"><h2 id="modal-heading">${escapeHTML(title)}</h2></div>
    <div class="modal-body">${content}<div class="form-error" role="alert" hidden></div></div>
    <div class="modal-foot">${extra}${button(submit ? 'Cancel' : 'Close', 'close-modal')}
      ${submit ? `<button type="submit" class="button primary">${escapeHTML(saveLabel)}</button>` : ''}</div></form>`;
  const form = modal.querySelector('form');
  const error = modal.querySelector('.form-error');
  let saving = false;
  if (submit) form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const values = new FormData(form, event.submitter);
    const buttons = [...form.querySelectorAll('button[type=submit]')];
    buttons.forEach(button => { button.disabled = true; });
    saving = true;
    error.hidden = true;
    try {
      await submit(values);
      if (modal.contains(form)) modal.close();
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
      buttons.forEach(button => { button.disabled = false; });
      saving = false;
    }
  });
  if (!modal.open) modal.showModal();
  else (form.querySelector('input, select, textarea') || form.querySelector('button'))?.focus();
  phoneHost.wake();
  return form;
}

const field = (label, markup) => `<label class="field"><span>${label}</span>${markup}</label>`;
const asFile = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'fielddesk';

function practiceTeamForm() {
  if (context) return;
  const key = draftKey();
  const teams = state.practiceTeams[key] ?? [];
  const labels = modeKey() !== 'alliance' ? ['Team']
    : gameKey() === 'achieve' ? ['Red alliance', 'Blue alliance'] : ['Team 1', 'Team 2'];
  const fields = labels.map((label, index) => field(label,
    `<input name="team-${index}" maxlength="80" value="${labelAttr(teams[index])}" placeholder="Team name or number">`)).join('');
  dialog('Match teams', fields, values => {
    state.practiceTeams[key] = labels.map((_, index) => cleanText(values.get(`team-${index}`), 80));
    persist(undefined, false);
    relayDisplay();
  }, 'Save teams');
}

function eventForm(event = null) {
  const locked = event && qualifierMatches(event).length;
  const selected = event?.game ?? state.game;
  const fields = field('Event name', `<input name="name" maxlength="100" value="${labelAttr(event?.name)}" placeholder="Saturday scrimmage" required>`)
    + field('RECF program', `<select name="game" ${event ? 'disabled' : ''}>${options(Object.fromEntries(Object.entries(GAMES).map(([key, game]) => [key, `${game.name} · ${game.title}`])), selected)}</select>`)
    + `<div class="field-row">${field('Matches per team', `<input name="rounds" type="number" min="2" max="8" value="${event?.rounds ?? 3}" ${locked ? 'disabled' : ''} required>`)}
       ${field('Fields', `<input name="fields" type="number" min="1" max="4" value="${event?.fields ?? 1}" ${locked ? 'disabled' : ''} required>`)}</div>
       <div class="field-row">${field('First match time (optional)', `<input name="start" type="time" value="${labelAttr(event?.start)}">`)}
       ${field('Minutes between match slots', `<input name="interval" type="number" min="2" max="30" value="${event?.interval ?? (selected === 'engage' ? 3 : 5)}" required>`)}</div>`;
  const form = dialog(event ? 'Event settings' : 'Create a mini competition', fields, async values => {
    const name = cleanText(values.get('name'), 100);
    if (!name) throw new Error('Enter an event name.');
    const settings = { rounds: values.get('rounds'), fields: values.get('fields'), start: values.get('start'), interval: values.get('interval') };
    if (event) {
      event.name = name;
      event.start = settings.start;
      event.interval = number(settings.interval, 2, 30);
      if (!locked) {
        event.rounds = number(settings.rounds, 2, 8);
        event.fields = number(settings.fields, 1, 4);
      }
      persist('Event settings saved');
      render();
    } else {
      const created = makeEvent(values.get('game'), name, settings);
      await cloud.createCompetition(created);
      state.active = created.id;
      eventTab = 'desk';
      persist('Event created');
      go('event');
    }
  }, event ? 'Save settings' : 'Create competition');
  if (!event) form.elements.game.addEventListener('change', () => {
    form.elements.interval.value = form.elements.game.value === 'engage' ? '3' : '5';
  });
}

function teamForm(event, team = null) {
  if (!team && qualifierMatches(event).length) return;
  const fields = field('Team number', `<input name="number" maxlength="18" value="${labelAttr(team?.number)}" placeholder="1234A" required>`)
    + field('Team name (optional)', `<input name="name" maxlength="80" value="${labelAttr(team?.name)}" placeholder="Circuit Breakers">`);
  const removable = team && !event.matches.length && !event.solo.some(attempt => attempt.teamId === team.id);
  dialog(team ? 'Edit team' : 'Add a team', fields, values => {
    const code = cleanText(values.get('number'), 18).toUpperCase();
    const name = cleanText(values.get('name'), 80);
    if (!code) throw new Error('Enter a team number.');
    if (event.teams.some(row => row.number === code && row.id !== team?.id)) throw new Error('A team already has that number.');
    if (team) Object.assign(team, { number: code, name });
    else {
      if (event.teams.length >= 128) throw new Error('This event already has 128 teams.');
      event.teams.push(makeTeam(code, name));
    }
    eventTab = 'teams';
    persist(team ? 'Team updated' : 'Team added');
    render();
  }, team ? 'Save team' : 'Add team', removable ? `<span class="modal-extra">${button('Remove team', 'remove-team', '', 'danger ghost', `data-id="${team.id}"`)}</span>` : '');
}

function enterContext(next) {
  context = next;
  clock.reset(next.game, next.mode, false);
  go('score', false);
}

function backContext() {
  if (!context) return;
  if (context.eventId) state.active = context.eventId;
  const view = context.returnTo;
  go(view);
}

function openMatch(event, match, edit = false, returnTo = 'event') {
  if (!match || !editableResult(event, match)) return;
  if (match.stage === 'playoff' && !edit && !resolvePlayoff(event, match).ready) return;
  const slots = matchSlots(event, match);
  const attempt = match.stage === 'playoff' ? Math.max(0, match.results.length - (edit ? 1 : 0)) : 0;
  const names = event.game === 'engage' ? teamNumbers(event, [...slots.red, ...slots.blue], match.extras)
    : `${teamNumbers(event, slots.red, match.extras)} vs ${teamNumbers(event, slots.blue, match.extras)}`;
  const original = match.results[attempt];
  enterContext({ kind: 'match', key: `match:${event.id}:${match.id}:${attempt}`, game: event.game, mode: 'alliance',
    eventId: event.id, id: match.id, attempt, original, teamIds: [...slots.red, ...slots.blue], showStop: match.stage === 'finals' && match.round >= 3,
    editing: Boolean(original), title: `${match.label}${attempt ? ` · Tiebreak ${attempt}` : ''} · ${event.name}`,
    subtitle: `${names} · Field ${match.field}`, returnTo });
}

function openSolo(event, team, mode, entry = null, returnTo = 'event') {
  const original = entry?.result;
  enterContext({ kind: 'solo', key: `solo:${event.id}:${entry?.id ?? `${team.id}:${mode}`}`, game: event.game, mode,
    eventId: event.id, id: entry?.id, original, teamIds: [team.id], editing: Boolean(original),
    title: `${MODES[mode]} · ${event.name}`, subtitle: `Team ${team.number}${team.name ? ` · ${team.name}` : ''}`, returnTo });
}

function teamsWithAttempts(event) {
  const totals = new Map();
  for (const run of event.solo) totals.set(run.teamId, (totals.get(run.teamId) ?? 0) + 1);
  return event.teams.map(team => ({ team, attempts: totals.get(team.id) ?? 0 }));
}

function soloForm(event) {
  const available = teamsWithAttempts(event).filter(({ attempts }) => attempts < 5);
  if (!available.length) {
    dialog('Solo attempts complete', '<p>Every team has used its five solo attempts.</p>');
    return;
  }
  const teamChoices = Object.fromEntries(available.map(({ team, attempts }) => [team.id, `${team.number}${team.name ? ` · ${team.name}` : ''} (${attempts}/5)`]));
  dialog('Add a solo run', field('Team', `<select name="team">${options(teamChoices)}</select>`)
    + field('Run type', `<select name="mode">${options({ driving: MODES.driving, coding: MODES.coding })}</select>`), data => {
    openSolo(event, rosterTeam(event, data.get('team')), data.get('mode'));
  }, 'Open scorecard');
}

function canAdvance() {
  const event = context?.kind === 'match' && byId(state.events, context.eventId);
  return Boolean(event && (nextMatch(event, deskField, context.id) || byId(event.matches, context.id)?.stage === 'playoff'));
}

function commitScore(input) {
  const attached = context;
  const event = attached?.eventId ? byId(state.events, attached.eventId) : null;
  const key = draftKey();
  const calls = {};
  for (const id of attached?.teamIds ?? []) {
    const call = input.calls?.[id];
    if (call && Object.hasOwn(CALLS, call.status) && call.status !== 'clear') calls[id] = { status: call.status, rule: cleanText(call.rule, 50) };
  }
  const result = { card: scorecard(), at: Date.now(), note: cleanText(input.note, 500), calls };
  const timeline = resultTimeline();
  if (timeline) result.timeline = timeline;
  if (!attached || attached.kind === 'history') {
    const existing = attached && byId(state.history, attached.id);
    const team = cleanText(input.team ?? existing?.team, 80);
    if (existing) Object.assign(existing, { result, team });
    else state.history.push({ id: uid(), game: gameKey(), mode: modeKey(), result, team });
  } else if (attached.kind === 'match' && event) {
    const match = byId(event.matches, attached.id);
    if (!match || !editableResult(event, match)) throw new Error('This score is locked because a later round has started.');
    match.results[attached.attempt] = result;
  } else if (attached.kind === 'solo' && event) {
    const entry = byId(event.solo, attached.id);
    if (entry) entry.result = result;
    else {
      const teamId = attached.teamIds[0];
      if (event.solo.filter(run => run.teamId === teamId).length >= 5) throw new Error('This team has used all five solo attempts.');
      event.solo.push({ id: uid(), teamId, mode: attached.mode, result });
    }
  } else throw new Error('This event is no longer open.');
  if (attached) delete state.drafts[key];
  undoStacks.delete(key);
  controlTarget = crypto.randomUUID();
  persist(attached?.editing ? 'Score updated' : 'Result saved', Boolean(event));
  const following = input.advance && event && nextMatch(event, deskField);
  if (following) openMatch(event, following);
  else if (attached) backContext();
  else { updateUndo(); phoneHost.wake(); }
}

function saveResult() {
  const attached = context;
  const original = attached?.original;
  const event = attached?.eventId ? byId(state.events, attached.eventId) : null;
  const score = evaluate(gameKey(), modeKey(), scorecard());
  const forPractice = !attached || attached.kind === 'history';
  const callFields = event && `<div class="calls"><h3 class="section-label">Referee calls</h3>${attached.teamIds.map(id => {
    const team = rosterTeam(event, id);
    const call = original?.calls?.[id];
    return `<div class="call-row"><b>${escapeHTML(team.number)}</b>
      <select name="call-${id}" aria-label="Referee call for ${labelAttr(team.number)}">${options(CALLS, call?.status ?? 'clear')}</select>
      <input name="rule-${id}" maxlength="50" placeholder="Rule or detail" aria-label="Rule for ${labelAttr(team.number)}" value="${labelAttr(call?.rule)}"></div>`;
  }).join('')}</div>`;
  const initialTeam = attached?.team || '';
  const scoreText = score.total === undefined ? `Red ${score.red} · Blue ${score.blue}` : `${score.total} points`;
  const timeline = resultTimeline();
  const timedScores = timeline ? timelineView(timeline) : '<p>Enter score changes while the match clock is active to record score over time.</p>';
  const content = `<div class="review-score"><strong>${scoreText}</strong>${attached ? `<span>${escapeHTML(attached.subtitle)}</span>` : ''}</div>${timedScores}` + (forPractice
    ? field('Team or label (optional)', `<input name="team" maxlength="80" value="${labelAttr(initialTeam)}" placeholder="Practice run">`) : callFields)
    + field('Notes (optional)', `<textarea name="note" maxlength="500" placeholder="Add a note about the match">${escapeHTML(original?.note)}</textarea>`);
  const form = dialog(attached?.editing ? 'Review score changes' : 'Review match result', content, values => {
    const calls = Object.fromEntries((attached?.teamIds ?? []).map(id => [id, { status: values.get(`call-${id}`), rule: values.get(`rule-${id}`) }]));
    commitScore({ calls, note: values.get('note'), team: values.get('team'), advance: values.get('advance') === '1' });
  }, attached?.editing ? 'Save changes' : 'Save result', canAdvance()
    ? '<span class="modal-extra"><button type="submit" class="button tinted" name="advance" value="1">Save &amp; next</button></span>' : '');
  bindTimeline(form, timeline);
}

function setupPlayoffs(event) {
  const qualifying = qualifierMatches(event);
  if (event.playoffs || !qualifying.length || qualifying.some(match => !match.results.length)) return;
  const teams = finalsEligible(event);
  if (teams.length < minimumTeams(event.game)) return;
  const engage = event.game === 'engage';
  const cap = Math.min(engage ? 64 : 16, Math.floor(teams.length / 2));
  const minimum = engage ? 1 : 2;
  const recommended = !engage && teams.length < 18 && teams.length % 2 ? Math.max(2, cap - 1) : cap;
  const countOptions = Object.fromEntries(Array.from({ length: cap - minimum + 1 }, (_, i) => [String(i + minimum), i + minimum]));
  const count = field('Number of alliances', `<select name="count">${options(countOptions, String(recommended))}</select>`);
  const choices = Object.fromEntries(teams.map((team, i) => [team.id, `#${i + 1} · ${team.number}${team.name ? ` · ${team.name}` : ''}`]));
  const picks = engage ? '' : Array.from({ length: cap }, (_, index) => `<div class="field-row" data-pair="${index}">
    ${field(`Captain ${index + 1}`, `<select name="captain-${index}">${options(choices, teams[index].id)}</select>`)}
    ${field('Partner', `<select name="partner-${index}">${options(choices, teams.at(-1 - index).id)}</select>`)}</div>`).join('');
  const form = dialog(engage ? 'Seed finals matches' : 'Select playoff alliances',
    `<p>${engage ? 'Teams pair in qualification rank order. Scores are kept for one finals match per alliance.'
      : 'Enter the captain and partner from each accepted invitation. The bracket will use qualification rank for seeding.'}</p>${count}${picks}`, data => {
      const size = number(data.get('count'), minimum, cap);
      const rank = id => teams.findIndex(team => team.id === id);
      const pairs = Array.from({ length: size }, (_, i) => ({ seed: i + 1, teams: engage
        ? [teams[2 * i].id, teams[2 * i + 1].id] : [data.get(`captain-${i}`), data.get(`partner-${i}`)] }));
      if (new Set(pairs.flatMap(pair => pair.teams)).size !== size * 2) throw new Error('Each team can be on only one playoff alliance.');
      if (engage) beginEngageFinals(event, pairs);
      else {
        const best = pair => Math.min(...pair.teams.map(rank));
        pairs.sort((a, b) => best(a) - best(b)).forEach((pair, index) => { pair.seed = index + 1; });
        beginAchievePlayoffs(event, pairs);
      }
      persist(engage ? 'Finals matches seeded' : 'Elimination bracket created');
      render();
    }, engage ? 'Seed finals' : 'Create bracket');
  const updateRows = () => {
    for (const row of form.querySelectorAll('[data-pair]')) row.hidden = Number(row.dataset.pair) >= Number(form.elements.count.value);
  };
  form.elements.count.addEventListener('change', updateRows);
  updateRows();
}

async function createDemo() {
  const game = state.game;
  const existing = state.events.find(event => event.demo && event.game === game);
  const event = existing ?? makeEvent(game, `${GAMES[game].name} sample scrimmage`, { start: '09:00' });
  if (!existing) {
    const teams = { '241A': 'Copperheads', '318B': 'Blue Bolts', '547C': 'Circuit Cats', '628A': 'Torque Club', '792D': 'Gearworks', '830E': 'Byte Builders' };
    for (const [num, name] of Object.entries(teams)) {
      event.teams.push({ ...makeTeam(num, name), checked: true, inspected: true });
    }
    event.matches = createSchedule(event);
    event.matches.slice(0, 2).forEach((match, index) => {
      const card = blankCard(game, 'alliance');
      const values = game === 'engage' ? { 'bag.2.red': 3 + index, 'bag.3.blue': 3, 'bag.4.yellow': 2, 'park.red': 1, 'park.blue': index }
        : { 'red.red': 7 + index, 'red.cup': 7, 'neutral.red': 5, 'neutral.blue': 7 + index, 'blue.blue': 6,
          'blue.roller': 'blue', 'blue.cup': 6, 'center.blue': 2, 'center.red': 4, 'park.red1': 1, 'auto.blue': 1 };
      Object.assign(card.values, values);
      match.results.push({ card, at: Date.now() - (2 - index) * 60000, calls: {}, note: 'Sample result' });
    });
    event.demo = true;
    try { await cloud.createCompetition(event); } catch (error) { notify(error.message); return; }
  }
  state.active = event.id;
  eventTab = 'schedule';
  persist('Sample event opened');
  go('event');
}

function resultNotes(entry) {
  const event = byId(state.events, entry.eventId);
  return Object.entries(entry.result.calls).map(([id, call]) =>
    `${rosterTeam(event, id)?.number ?? ''} ${CALLS[call.status]}${call.rule ? ` (${call.rule})` : ''}`).join(', ');
}

function resultDialog(entry) {
  const score = evaluate(entry.game, entry.mode, entry.result.card);
  const event = byId(state.events, entry.eventId);
  const match = entry.kind === 'match' ? byId(event.matches, entry.id) : null;
  const canEdit = !match || (editableResult(event, match) && entry.attempt === match.results.length - 1);
  const points = entry.points.total !== undefined ? `${entry.points.total} points` : `Red ${entry.points.red} · Blue ${entry.points.blue}`;
  const calls = resultNotes(entry);
  const breakdown = entry.game === 'engage' ? TIERS.map((tier, index) => `${tier.label} ${score.tiers[index]}`).join(' · ') + ` · Parking ${score.parking}`
    : ZONES.flatMap(zone => zone.goals.map((id, index) => {
      const points = score.goals[id];
      return `${goalName(zone, index)} ${points.total ?? `${points.red} R / ${points.blue} B`}`;
    })).join(' · ');
  const rp = entry.points.redRP ? `<p>Red RP ${Object.values(entry.points.redRP).reduce((tot, value) => tot + value, 0)} · Blue RP ${Object.values(entry.points.blueRP).reduce((tot, value) => tot + value, 0)}</p>` : '';
  const timeline = validTimeline(entry.result.timeline, entry.game, entry.mode) ? entry.result.timeline : undefined;
  const content = `<div class="between">${badge(GAMES[entry.game].name)}<time class="tiny-note" datetime="${new Date(entry.result.at).toISOString()}">${dateText(entry.result.at)}</time></div>
    <h3>${points}</h3><p>${escapeHTML(entry.teams || MODES[entry.mode])}</p><p>${breakdown}</p>${rp}
    ${entry.result.card.stop ? `<p>${entry.result.card.stop}s left at stop</p>` : ''}
    ${calls ? `<p>${escapeHTML(calls)}</p>` : ''}${entry.result.note ? `<p>${escapeHTML(entry.result.note)}</p>` : ''}
    ${timelineView(timeline)}`;
  const detail = `data-kind="${entry.kind}" data-id="${entry.id}" data-event="${entry.eventId ?? ''}"`;
  const form = dialog(entry.label, content, null, '', canEdit ? button('Edit scorecard', 'edit-detail', 'edit', 'tinted', detail) : '');
  bindTimeline(form, timeline);
}

function findHistory(data) {
  return historyEntries(state).find(entry => entry.kind === data.kind && entry.id === data.id
    && (entry.eventId ?? '') === data.event && (entry.attempt ?? 0) === Number(data.attempt ?? 0));
}

function editDetail(data) {
  const from = page;
  modal.close();
  if (data.kind === 'history') {
    const entry = byId(state.history, data.id);
    enterContext({ ...entry, kind: 'history', key: `history:${entry.id}`, original: entry.result, editing: true,
      title: 'Editing a saved score', subtitle: entry.team || GAMES[entry.game].title, returnTo: from });
    return;
  }
  const event = byId(state.events, data.event);
  if (data.kind === 'match') {
    openMatch(event, byId(event.matches, data.id), true, from);
  } else {
    const entry = byId(event.solo, data.id);
    openSolo(event, rosterTeam(event, entry.teamId), entry.mode, entry, from);
  }
}

function importEvent() {
  dialog('Import event backup', '<p>Import a FieldDesk backup as a separate event in this browser.</p>'
    + field('Backup file', '<input name="backup" type="file" accept=".json,application/json" required>'), async data => {
    const file = data.get('backup');
    if (!file?.size || file.size > 4 * 1024 * 1024) throw new Error('Choose a FieldDesk JSON backup smaller than 4 MB.');
    let event;
    try { event = readBackup(await file.text()); }
    catch { throw new Error('Choose a valid FieldDesk event backup.'); }
    event.id = uid();
    await cloud.createCompetition(event);
    state.active = event.id;
    eventTab = 'schedule';
    persist('Event imported');
    go('event');
  }, 'Import event');
}

function exportEvent(event) {
  dialog('Export event', '<p>Download results as a CSV or back up the whole event, including its teams, schedule, and original scorecards.</p>'
    + `<div class="actions">${button('Download results CSV', 'event-csv', 'download', 'tinted')}
      ${button('Download event backup', 'event-backup', 'download', 'tinted')}
      ${button('Import backup', 'event-import', 'upload')}</div>`);
}

function hideModal() { if (modal.open) modal.close(); }

function deviceMenu() {
  const choices = [
    ['Connect a scoring phone', 'pair-phone', 'phone', 'Enter scores and run the clock from another device.'],
    ['Share the scoreboard', 'share-display', 'display', 'Show live scores and the clock on a separate screen.'],
  ];
  if (workPage === 'event' && activeEvent()) choices.push(['Share schedule and standings', 'share-participants', 'flag', 'Give teams a link to follow the competition.']);
  dialog('Devices', `<ul class="device-choices">${choices.map(([label, action, glyph, text]) =>
    `<li><div>${button(label, action, glyph, 'tinted')}<p>${text}</p></div></li>`).join('')}</ul>
    <a class="button ghost local-display-link" href="/?display=1" target="_blank" rel="noopener" data-display-link>Open scoreboard on this device ${icon('external')}</a>`);
}

function qualificationForm(event, id) {
  if (!event || event.playoffs || event.teams.length < minimumTeams(event.game)) return;
  const pending = pendingQualifications(event);
  const current = id ? byId(pending, id) : undefined;
  if (id && !current) return;
  const count = qualificationCounts(event, id);
  const size = minimumTeams(event.game) / 2;
  const teams = [...event.teams].sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  const teamOptions = Object.fromEntries(teams.map(team => [team.id, `${team.number}${team.name ? ` · ${team.name}` : ''} (${count.get(team.id)} assigned)`]));
  const sides = ['red', 'blue'];
  const fields = sides.map((side, group) => `<div class="field-row">${Array.from({ length: size }, (_, index) => {
    const label = size === 1 ? `Team ${group + 1}` : `${side === 'red' ? 'Red' : 'Blue'} alliance · Team ${index + 1}`;
    return field(label, `<select required name="${side}-${index}"><option value="">Choose team</option>${options(teamOptions, current?.[side][index])}</select>`);
  }).join('')}</div>`).join('');
  const total = pending.length + (current ? 0 : 1);
  const position = current ? pending.indexOf(current) : pending.length;
  const positions = Object.fromEntries(Array.from({ length: total }, (_, index) => [index, `${index + 1}${index === 0 ? ' · Next' : ''}`]));
  const fieldChoices = Object.fromEntries([[0, 'Automatic'], ...Array.from({ length: event.fields }, (_, index) => [index + 1, `Field ${index + 1}`])]);
  const names = new Set(qualifierMatches(event).map(match => match.label.toUpperCase()));
  let number = names.size + 1;
  while (names.has(`Q${number}`)) number++;
  const label = current?.label ?? `Q${number}`;
  dialog(current ? `Edit ${current.label}` : 'Add a custom match',
    '<p>Use the assignment counts to spot teams with fewer matches. Field times adjust to keep teams from playing two matches at once.</p>'
    + field('Match name', `<input type="text" name="name" value="${labelAttr(label)}" maxlength="42" required>`)
    + fields + `<div class="field-row">${field('Position in remaining matches', `<select name="position">${options(positions, String(position))}</select>`)}
    ${field('Field', `<select name="field">${options(fieldChoices, String(current?.preferredField ?? 0))}</select>`)}</div>`, data => {
    const selected = side => Array.from({ length: size }, (_, index) => data.get(`${side}-${index}`));
    saveQualification(event, { id, label: cleanText(data.get('name'), 42), red: selected('red'), blue: selected('blue'),
      preferredField: Number(data.get('field')), position: Number(data.get('position')) });
    eventTab = 'schedule';
    controlTarget = crypto.randomUUID();
    persist(current ? 'Match updated' : 'Custom match added');
    render();
  }, current ? 'Save match' : 'Add match');
}

function controlClock() {
  const previous = clock.status;
  clock.toggle();
  if (clock.status === 'paused') setStop(clock.remaining);
  if (previous === 'paused' && clock.status === 'running') setStop(0);
}

async function connectPhone() {
  hideModal();
  const trigger = $('#topbar [data-action="share-devices"]');
  if (trigger?.disabled) return;
  clock.setSound(state.sound);
  if (trigger) trigger.disabled = true;
  try {
    phoneHost.setCompetition(phoneCompetition());
    const room = await phoneHost.connect();
    phoneHost.setCompetition(phoneCompetition());
    dialog('Connect phones', pairingPanel(room, phoneHost.status), null, '',
      `<span class="modal-extra">${button('End all pairing', 'end-pairing', '', 'danger ghost')}</span>`);
  } catch (error) {
    notify(error.message || 'Could not connect. Check the network and try again.');
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

async function shareDisplays() {
  hideModal();
  const trigger = $('#topbar [data-action="share-devices"]');
  if (trigger?.disabled) return;
  if (trigger) trigger.disabled = true;
  clock.setSound(state.sound);
  relayDisplay(true);
  try {
    const room = await displayShare.share();
    const url = labelAttr(room.url);
    dialog('Share display', `<div class="pair-grid" data-display-share>
      <div class="pair-image"><img class="pair-qr" src="${labelAttr(room.qr)}" width="185" height="185" alt="Shared display QR code"></div>
      <div class="share-controls"><p>Scan the QR code or open the link on any screen.</p>
        <label class="field">Display link <input readonly data-display-url value="${url}"></label>
        <div class="actions">${button('Copy link', 'copy-display', 'link', 'small tinted')}
          <a class="button small" href="${url}" target="_blank" rel="noopener">Open display ${icon('external')}</a></div>
      </div></div>`, null, '', `<span class="modal-extra">${button('Stop sharing', 'stop-display', '', 'danger ghost')}</span>`);
  } catch (error) {
    notify(error.message || 'Could not create a shared display.');
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

async function shareParticipants() {
  hideModal();
  const event = activeEvent();
  const trigger = root.querySelector('[data-action="share-participants"]');
  if (!event || trigger?.disabled) return;
  if (trigger) trigger.disabled = true;
  try {
    const room = await participantShare.share(event);
    if (activeEvent()?.id !== event.id || page !== 'event' || modal.open) return;
    const url = labelAttr(room.url);
    dialog('Share stats and up next', `<div class="pair-grid" data-participants-share>
      <div class="pair-image"><img class="pair-qr" src="${labelAttr(room.qr)}" width="185" height="185" alt="Participant link QR code"></div>
      <div class="share-controls"><p>Anyone with the link can view the next match, standings, and results for ${escapeHTML(event.name)}. Keep this desk open and online to send updates.</p>
        <label class="field">Participant link <input readonly data-participant-url value="${url}"></label>
        <div class="actions">${button('Copy link', 'copy-participant-link', 'link', 'small tinted')}
          <a class="button small" href="${url}" target="_blank" rel="noopener">Open participant view</a></div>
      </div></div>`, null, '', `<span class="modal-extra">${button('Stop sharing', 'stop-participants', '', 'danger ghost', `data-id="${labelAttr(event.id)}"`)}</span>`);
  } catch (error) {
    notify(error.message || 'Could not create a participant link.');
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

function setTeamStatus(team, field, value) {
  if (!team) throw new Error('This team is no longer in the event.');
  if (team[field] === value) return;
  team[field] = value;
  persist();
  render({ preserve: true });
}

function setAwards(show) {
  const event = activeEvent();
  if (!eventChampion(event)) throw new Error('Finish the finals to show awards.');
  const alreadyShowing = awardsEvent === event.id;
  awardsEvent = show ? event.id : undefined;
  if (show && !alreadyShowing) clock.playAwards();
  render({ preserve: true });
}

function bulkTeams() {
  const event = activeEvent();
  if (!event || event.matches.length) return;
  dialog('Paste a roster', `<p>Put one team per line. Add a comma and a team name if you have one.</p>
    ${field('Team roster', '<textarea rows="7" name="roster" required maxlength="16000" placeholder="1234A, Circuit Breakers&#10;4321B, Bolts"></textarea>')}`, values => {
    const { teams, skipped } = parseRoster(values.get('roster'), event.teams);
    if (!teams.length) throw new Error('Enter at least one new team.');
    if (event.teams.length + teams.length > 128) throw new Error('This event can have up to 128 teams.');
    event.teams.push(...teams);
    if (eventTab !== 'desk') eventTab = 'teams';
    persist(`${teams.length} ${teams.length === 1 ? 'team' : 'teams'} added${skipped ? ` · ${skipped} existing skipped` : ''}`);
    render();
  }, 'Add teams');
}

const handlers = {
  page: data => go(data.value, true, { competition: data.competition, invite: data.openInvite === 'true' }),
  game: data => {
    if (state.game === data.value || !GAMES[data.value] || context) return;
    state.game = data.value;
    controlTarget = crypto.randomUUID();
    clock.reset(gameKey(), modeKey(), false);
    persist(undefined, false);
    render({ preserve: true });
  },
  mode: data => {
    if (state.mode === data.value || !MODES[data.value] || context) return;
    state.mode = data.value;
    controlTarget = crypto.randomUUID();
    clock.reset(gameKey(), modeKey(), false);
    persist(undefined, false);
    render({ preserve: true });
  },
  step: data => changeCard(data.key, scorecard().values[data.key] + Number(data.step)),
  'toggle-score': data => changeCard(data.key, scorecard().values[data.key] ? 0 : 1),
  'undo-score': undoScore,
  'practice-teams': practiceTeamForm,
  'share-devices': deviceMenu,
  'pair-phone': connectPhone,
  'share-display': shareDisplays,
  'copy-display': async () => {
    const field = modal.querySelector('[data-display-url]');
    if (!field) return;
    try { await navigator.clipboard.writeText(field.value); notify('Display link copied'); }
    catch { field.select(); }
  },
  'stop-display': async () => {
    try { await displayShare.stop(); hideModal(); notify('Display sharing ended'); }
    catch (error) { notify(error.message || 'Could not stop sharing. Try again.'); }
  },
  'share-participants': shareParticipants,
  'copy-participant-link': async () => {
    const field = modal.querySelector('[data-participant-url]');
    if (!field) return;
    try { await navigator.clipboard.writeText(field.value); notify('Participant link copied'); }
    catch { field.select(); }
  },
  'stop-participants': async data => {
    try { await participantShare.stop(data.id); hideModal(); notify('Participant sharing ended'); }
    catch (error) { notify(error.message || 'Could not stop sharing. Try again.'); }
  },
  awards: () => setAwards(awardsEvent !== activeEvent()?.id),
  'end-pairing': async () => {
    try { await phoneHost.close(); hideModal(); notify('Phone disconnected'); }
    catch (error) { notify(error.message || 'Could not end pairing. Try again.'); }
  },
  'save-score': saveResult,
  'reset-score': () => dialog('Reset this scorecard?', '<p>Clear the current counters, parking, and timer.</p>', () => {
    rememberScore(scorecard());
    state.drafts[draftKey()] = blankCard(gameKey(), modeKey());
    clock.reset(gameKey(), modeKey(), false);
    persist('Scorecard reset', false);
    render();
  }, 'Reset card'),
  'timer-main': controlClock,
  'timer-reset': () => clock.reset(),
  'timer-sound': () => {
    state.sound = !state.sound;
    clock.setSound(state.sound);
    const element = root.querySelector('[data-action="timer-sound"]');
    element.innerHTML = icon(state.sound ? 'volume' : 'muted');
    element.title = state.sound ? 'Mute timer' : 'Unmute timer';
    element.setAttribute('aria-label', element.title);
    persist(undefined, false);
  },
  'back-context': backContext,
  'new-event': () => { if (page !== 'account' || canLeaveScore()) eventForm(); },
  'demo-event': createDemo,
  'event-settings': () => eventForm(activeEvent()),
  'event-tab': data => {
    if (!EVENT_TABS.includes(data.value)) return;
    eventTab = data.value;
    render({ preserve: true });
  },
  'new-team': () => teamForm(activeEvent()),
  'bulk-teams': bulkTeams,
  'edit-team': data => teamForm(activeEvent(), rosterTeam(activeEvent(), data.id)),
  'remove-team': data => {
    const event = activeEvent();
    const team = rosterTeam(event, data.id);
    if (!team || event.matches.length || event.solo.some(run => run.teamId === team.id)) return;
    dialog(`Remove team ${team.number}?`, '<p>Remove this team from the event roster.</p>', () => {
      event.teams = event.teams.filter(row => row.id !== team.id);
      persist('Team removed');
      render();
    }, 'Remove team');
  },
  'check-in': data => {
    const team = rosterTeam(activeEvent(), data.id);
    setTeamStatus(team, 'checked', !team?.checked);
  },
  inspect: data => {
    const team = rosterTeam(activeEvent(), data.id);
    setTeamStatus(team, 'inspected', !team?.inspected);
  },
  'make-schedule': () => {
    const event = activeEvent();
    if (qualifierMatches(event).length || event.teams.length < minimumTeams(event.game)) return;
    event.matches.push(...createSchedule(event));
    persist('Match schedule generated');
    render();
  },
  'new-custom-match': () => qualificationForm(activeEvent()),
  'edit-custom-match': data => qualificationForm(activeEvent(), data.id),
  'open-match': data => openMatch(activeEvent(), byId(activeEvent().matches, data.id), data.edit === 'true'),
  'match-details': data => {
    const event = activeEvent();
    const match = byId(event.matches, data.id);
    const entry = historyEntries(state).find(row => row.kind === 'match' && row.eventId === event.id
      && row.id === match.id && row.attempt === match.results.length - 1);
    if (entry) resultDialog(entry);
  },
  'new-solo': () => soloForm(activeEvent()),
  'edit-solo': data => {
    const event = activeEvent();
    const entry = byId(event.solo, data.id);
    openSolo(event, rosterTeam(event, entry.teamId), entry.mode, entry);
  },
  'setup-playoffs': () => setupPlayoffs(activeEvent()),
  'add-tiebreak': () => {
    addEngageTiebreak(activeEvent());
    persist('Tiebreaker scheduled');
    render();
  },
  'event-export': () => exportEvent(activeEvent()),
  'event-import': importEvent,
  'event-csv': () => {
    const event = activeEvent();
    exportScores(asFile(event.name), historyEntries(state).filter(row => row.eventId === event.id), resultNotes);
  },
  'event-backup': () => {
    const event = activeEvent();
    download(`${asFile(event.name)}-backup.json`, 'application/json', JSON.stringify({ format: 'fielddesk-event', version: 1, event }, null, 2));
  },
  'export-history': () => {
    const filtered = historyEntries(state).filter(row => (!historyFilters.game || row.game === historyFilters.game)
      && (!historyFilters.kind || (historyFilters.kind === 'practice') === (row.kind === 'history')));
    if (filtered.length) exportScores('fielddesk-results', filtered, resultNotes);
    else notify('No results match these filters');
  },
  'history-details': data => {
    const entry = findHistory(data);
    if (entry) resultDialog(entry);
  },
  'edit-detail': editDetail,
  'close-modal': hideModal,
};

function refreshCloud() {
  if (!cloud) return;
  const view = cloud.info();
  const link = $('#topbar [data-account-link]');
  const label = view.user ? 'Account' : 'Sign in';
  if (link && link.textContent !== label) link.textContent = label;
  const sync = root.querySelector('[data-event-sync]');
  if (sync) {
    const item = view.items.find(item => item.event.id === activeEvent()?.id);
    const issue = item?.issue;
    const status = issue?.text ?? view.status;
    if (sync.textContent !== status) sync.textContent = status;
    root.querySelector('[data-sync-review]').hidden = !issue;
    const invite = root.querySelector('[data-open-invite]');
    if (invite) invite.hidden = item?.kind === 'joined' || item?.kind === 'staff';
  }
  if (page === 'account') account?.refresh();
}

function renderAccount() {
  if (account) {
    account.render();
    if (inviteTarget) { account.prepareInvite(inviteTarget); inviteTarget = undefined; }
    return;
  }
  root.innerHTML = '<p role="status">Loading Account…</p>';
  accountModule ??= import('./account.mjs').then(({ accountPage }) => {
    account = accountPage(root, { cloud, openCompetition, openJoin: join => go('account', true, { join }),
      currentCompetition: activeEvent, canLeaveScore });
    if (page === 'account') renderAccount();
  }).catch(() => {
    accountModule = undefined;
    if (page === 'account') root.innerHTML = '<p role="alert">Account could not load. Reload this page to try again.</p>';
  });
}

function canLeaveScore() {
  if (!context && !['countdown', 'running', 'paused', 'break'].includes(clock.status)) return true;
  notify('Finish the current scorecard first.');
  return false;
}

function openCompetition(id) {
  if (!canLeaveScore() || !byId(state.events, id)) return;
  state.active = id;
  deskField = 0;
  eventTab = 'desk';
  persist(undefined, false);
  go('event');
}

function startApp() {
  cloud = cloudFeatures({
    workspace: () => state,
    useWorkspace(uid) {
      workspaceUid = uid;
      state = uid ? accountWorkspace(uid) : loadState();
      context = null;
      undoStacks.clear();
      controlTarget = crypto.randomUUID();
      awardsEvent = undefined;
      deskField = 0;
      clock.reset(state.game, state.mode, false);
      clock.setSound(state.sound);
      if (modal.open) modal.close();
      render();
    },
    canReplace: id => context?.eventId !== id && !(modal.open && activeEvent()?.id === id),
    commit(eventsChanged) {
      persist(undefined, false);
      if (eventsChanged && (page === 'event' || page === 'history')) render({ preserve: true });
      else {
        refreshCloud();
        if (eventsChanged) {
          relayDisplay(true);
          participantShare.refresh();
          if (phoneHost.room) phoneHost.setCompetition(phoneCompetition());
        }
      }
    },
    refresh: refreshCloud,
  });
  let adminModule;
  async function openAdmin() {
    try {
      adminModule ??= import('./admin.mjs').then(({ adminPanel }) => adminPanel($('#cloud-modal'), cloud.connect));
      await (await adminModule)();
    } catch {
      adminModule = undefined;
      notify('Admin panel could not load. Try again.');
    }
  }
  const prompt = $('#github-star');
  const starPromptKey = 'fielddesk-github-star-dismissed';
  function hideStarPrompt() {
    prompt.hidden = true;
    try { localStorage.setItem(starPromptKey, '1'); } catch { /* The prompt stays closed for this visit. */ }
  }
  try { prompt.hidden = localStorage.getItem(starPromptKey) === '1'; }
  catch { prompt.hidden = false; }
  prompt.querySelector('a').addEventListener('click', hideStarPrompt);
  prompt.querySelector('button').addEventListener('click', () => {
    hideStarPrompt();
    root.focus({ preventScroll: true });
  });
  updateCountdown = countdownView(() => {
    if (clock.status === 'countdown') controlClock();
  });
  modal.addEventListener('close', () => { phoneHost.wake(); cloud.wake(0); });
  let brandClicks = 0;
  let brandTimer;
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-action]');
    clearTimeout(brandTimer);
    if (target?.dataset.action === 'brand' && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (++brandClicks === 3) { brandClicks = 0; void openAdmin(); }
      else brandTimer = setTimeout(() => { brandClicks = 0; handlers.page({ value: 'score' }); }, 500);
      return;
    }
    brandClicks = 0;
    if (target?.matches('.competition-menu button, .competition-menu a')) target.closest('details').open = false;
    if (target?.tagName === 'A' && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    if (target && handlers[target.dataset.action]) {
      event.preventDefault();
      handlers[target.dataset.action](target.dataset);
    }
    if (event.target.closest('[data-display-link]')) {
      clock.setSound(state.sound);
      relayDisplay();
    }
  });

  root.addEventListener('input', event => {
    const input = event.target;
    if (input.dataset.count) changeCard(input.dataset.count, input.value.trim(), input);
  });
  root.addEventListener('change', event => {
    const input = event.target;
    if (input.dataset.count) input.value = scorecard().values[input.dataset.count];
    if (input.dataset.roller) changeCard(`${input.dataset.roller}.roller`, input.value);
    if ('stop' in input.dataset) setStop(input.value);
    if ('eventSelect' in input.dataset) {
      awardsEvent = undefined;
      state.active = input.value;
      eventTab = 'desk';
      deskField = 0;
      persist(undefined, false);
      render();
      root.querySelector('[data-event-select]')?.focus({ preventScroll: true });
    }
    if ('deskField' in input.dataset) {
      deskField = number(input.value, 0, activeEvent().fields);
      render();
      root.querySelector('[data-desk-field]')?.focus({ preventScroll: true });
    }
    if (input.dataset.historyFilter) {
      historyFilters[input.dataset.historyFilter] = input.value;
      render();
      root.querySelector(`[data-history-filter="${input.dataset.historyFilter}"]`)?.focus({ preventScroll: true });
    }
  });
  root.addEventListener('keydown', event => {
    const key = event.target.dataset.count;
    if (!key || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    changeCard(key, scorecard().values[key] + (event.key === 'ArrowUp' ? 1 : -1));
  });
  const restoreRoute = () => {
    if (route() !== page) go(route(), true, { push: false });
    else if (page === 'account') account?.refresh();
  };
  addEventListener('hashchange', restoreRoute);
  addEventListener('popstate', restoreRoute);
  addEventListener('storage', event => {
    if (!workspaceUid && isWorkspaceUpdate(event) && !modal.open && !context && page !== 'score') {
      state = loadState();
      render();
    }
  });
  storageReady = saveState(state);
  clock.reset(gameKey(), modeKey(), false);
  document.title = page === 'account' ? `${/^\/join\/?$/.test(location.pathname) ? 'Join competition' : 'Account'} · FieldDesk` : 'FieldDesk';
  render();
  void cloud.start();

}

if (new URLSearchParams(location.search).has('controller')) startPhoneController(root);
else if (new URLSearchParams(location.search).has('display')) showFieldDisplay();
else startApp();
