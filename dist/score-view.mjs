import { BAGS, COLORS, GAMES, MODES, TIERS, ZONES, evaluate, goalName, limitFor } from './rules.mjs';
import { escapeHTML, named, icon, button, toolbarIcon, segmentation, timeText } from './ui.mjs';
import { scoreChanged } from './motion.mjs';

const FIELD_PHOTOS = {
  engage: { file: 'tier-takeover-field.png', alt: 'Tier Takeover field with bean bags, tiered goals and yellow towers', width: 1915, height: 762 },
  achieve: { file: 'pinnacle-field.webp', alt: 'Pinnacle field with red and blue alliance areas, posts and loaders', width: 1000, height: 1000 },
};
const PROGRAMS = Object.fromEntries(Object.entries(GAMES).map(([key, game]) => [key, game.name]));
const BAG_CAPACITY = Object.values(BAGS).reduce((total, count) => total + count, 0);
const TOWER_LEVELS = TIERS.map((tier, index) => ({ ...tier, index })).reverse();

function gameHeading(game) {
  const item = GAMES[game];
  const photo = FIELD_PHOTOS[game];
  const image = `./assets/${photo.file}`;
  return `<header class="game-heading">
    <div class="game-name">
      <p class="workspace-label">Practice scorecard</p>
      <h1>${item.title}</h1>
    </div>
    <div class="game-tools">
      ${segmentation(PROGRAMS, game, 'game', 'Game')}
      <a class="button" href="${item.manual}" target="_blank" rel="noopener" aria-label="Game manual">${icon('book')} Manual</a>
      <details class="field-reference">
        <summary class="button">${icon('grid')} Field photo</summary>
        <a class="field-photo" href="${image}" target="_blank" rel="noopener" aria-label="Open full-size ${item.title} field image">
          <img src="${image}" alt="${photo.alt}" width="${photo.width}" height="${photo.height}">
        </a>
      </details>
    </div>
  </header>`;
}

function counter(game, card, key, label) {
  const max = limitFor(game, card, key);
  const value = card.values[key];
  const controls = (direction, glyph, action, disabled) => `<button type="button" data-action="step" data-key="${key}" data-step="${direction}" aria-label="${action} ${label}" ${disabled ? 'disabled' : ''}>${glyph}</button>`;
  return `<span class="counter" data-counter="${key}">
    ${controls(-1, '−', 'Remove', value === 0)}
    <input data-count="${key}" aria-label="${label}" inputmode="numeric" autocomplete="off" value="${value}">
    ${controls(1, '+', 'Add', value >= max)}
  </span>`;
}

function toggle(card, key, label) {
  return `<button type="button" class="toggle-tile" data-action="toggle-score" data-key="${key}" aria-pressed="${Boolean(card.values[key])}"><span class="box">${icon('check')}</span>${label}</button>`;
}

const parkLabel = (side, text) => `<span class="bag-dot ${side}"></span>${text}`;

function engageScore(card, mode, score) {
  return `<section class="panel tower-scorecard">
    <div class="panel-head between"><div><h2>Bean bags</h2><p>Count each bag at its highest scoring tier.</p></div>
      <div class="bag-inventory"><b data-score="bags">${score.bags} / ${BAG_CAPACITY}</b><span>Bags counted</span></div></div>
    <table class="score-table">
      <thead><tr><th scope="col">Goal tier</th>${COLORS.map(color => `<th scope="col" data-bag-color="${color}"><span class="bag-dot ${color}"></span>${named(color)}</th>`).join('')}<th scope="col">Pts</th></tr></thead>
      <tbody>${TOWER_LEVELS.map(({ label, points, index }) => `<tr>
        <th scope="row">${label} <span class="goal-points">+${points} ${points === 1 ? 'pt' : 'pts'}</span></th>
        ${COLORS.map(color => `<td data-bag-color="${color}">${index === 4 && color !== 'yellow' ? '<span class="dash">—</span>' : counter('engage', card, `bag.${index}.${color}`, `${label} ${color} bags`)}</td>`).join('')}
        <td class="num tier-subtotal" data-score="tier${index}">${score.tiers[index]}</td>
      </tr>`).join('')}</tbody>
    </table>
    <div class="park-area">
      <div class="between"><h3>Parked robots</h3><p>+25 points each</p></div>
      <div class="park-buttons">
        ${toggle(card, 'park.red', mode === 'alliance' ? parkLabel('red', 'Red robot') : 'Robot parked')}
        ${mode === 'alliance' ? toggle(card, 'park.blue', parkLabel('blue', 'Blue robot')) : ''}
      </div>
    </div>
  </section>`;
}

const pieceName = piece => piece === 'cup' ? 'Cups' : `${named(piece)} halfpins`;
function goalPoints({ total, red, blue }, zone) {
  if (total !== undefined) return `${total} pts`;
  if (zone === 'red') return `${red} pts`;
  if (zone === 'blue') return `${blue} pts`;
  return `${red} R / ${blue} B`;
}

function goalZone(zone, card, score) {
  const { id, label, goals, pieces } = zone;
  const paired = goals.length === 2;
  const group = id === 'neutral2' ? 'neutral' : id;
  const heading = paired ? `${label} goals` : label;
  return `<section class="zone" data-goal-group="${group}" aria-labelledby="zone-${id}">
    <div class="zone-top"><h3 id="zone-${id}">${heading}</h3>
      ${id === 'center' ? '' : `<div class="roller"><label for="roller-${id}">Roller</label>
        <select id="roller-${id}" data-roller="${id}" aria-label="${heading} roller">${['yellow', 'red', 'blue'].map(color =>
          `<option value="${color}" ${card.values[`${id}.roller`] === color ? 'selected' : ''}>${named(color)}</option>`).join('')}</select></div>`}
    </div>
    <table class="goal-table" aria-labelledby="zone-${id}">
      <thead><tr><th scope="col">Piece</th>${goals.map((_, index) => `<th scope="col">${paired ? `Goal ${index + 1}` : 'Count'}</th>`).join('')}</tr></thead>
      <tbody>${pieces.map(piece => `<tr><th scope="row"><span class="bag-dot ${piece}"></span>${pieceName(piece)}</th>
        ${goals.map((goal, index) => `<td>${counter('achieve', card, `${goal}.${piece}`, `${goalName(zone, index)} ${pieceName(piece).toLowerCase()}`)}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row">Subtotal</th>${goals.map(goal => `<td class="num" data-goal-points="${goal}" data-zone-id="${id}">${goalPoints(score.goals[goal], id)}</td>`).join('')}</tr></tfoot>
    </table>
  </section>`;
}

function achieveScore(card, mode, score) {
  const headToHead = mode === 'alliance';
  return `<section class="panel">
    <div class="panel-head"><h2>Goals</h2><p>Count scored cups and visible halfpins.</p></div>
    <div class="zone-grid">${ZONES.map(zone => goalZone(zone, card, score)).join('')}</div>
    ${headToHead ? `<div class="park-area"><div class="between"><h3>Parked robots</h3><p>+21 points each</p></div>
      <div class="park-buttons">${['red', 'blue'].flatMap(side => [1, 2].map(i =>
        toggle(card, `park.${side}${i}`, parkLabel(side, `${named(side)} ${i}`)))).join('')}</div></div>
      <details class="detail-block" ${['red', 'blue'].some(side => card.values[`auto.${side}.recorded`] || card.values[`auto.${side}`] || card.values[`stack.${side}`]) ? 'open' : ''}>
      <summary>Ranking points</summary>
        <div class="rank-options">${['red', 'blue'].map(side => `<div>
          <div class="between"><b class="${side}-text">${named(side)}</b><span class="badge" data-score="${side}Bonus">${score.ranking[side].auto + score.ranking[side].end} RP</span></div>
          <div class="rank-counters">${[['cups','Cups · 3+'],['pins','Halfpins · 4+'],['goals','Goals · 2+']].map(([key, label]) =>
            `<label class="zone-row"><span>${label}</span>${counter('achieve', card, `auto.${side}.${key}`, `${named(side)} autonomous ${key}`)}</label>`).join('')}</div>
          ${toggle(card, `auto.${side}.roller`, 'Matching autonomous roller')}
          ${toggle(card, `auto.${side}.foul`, 'Autonomous foul')}
          ${!card.values[`auto.${side}.recorded`] && card.values[`auto.${side}`] ? toggle(card, `auto.${side}`, 'Previously awarded autonomous RP') : ''}
          ${toggle(card, `stack.${side}`, 'Endgame stack · 5+ matching halfpins')}
        </div>`).join('')}</div>
    </details>` : `<div class="park-area">
      ${toggle(card, 'solo.moved', 'Robot left the loader')}
    </div>`}
  </section>`;
}

function summary(game, mode, card, score, timer, context, sound) {
  const duel = mode === 'alliance' && game === 'achieve';
  const shared = mode === 'alliance' && game === 'engage';
  const stopField = mode !== 'alliance' || (game === 'engage' && context?.showStop);
  return `<section class="match-bar" aria-label="Match score and timer">
    <div class="match-points" aria-live="polite" aria-atomic="true">
      ${duel ? `<div class="red-text"><span>Red</span><strong data-score="red">${score.red}</strong></div>
        <div class="blue-text"><span>Blue</span><strong data-score="blue">${score.blue}</strong></div>`
        : `<div><span>${shared ? 'Shared score' : 'Score'}</span><strong data-score="total">${score.total}</strong></div>`}
    </div>
    <div class="timer-readout">
      <progress class="timer-meter" max="${timer.phases[timer.phase].seconds}" value="${timer.remaining}" aria-hidden="true"></progress>
      <div class="timer-value" data-time>${timeText(timer.remaining)}</div><div class="timer-phase" data-phase role="status"></div>
    </div>
    <div class="match-controls">
      <div class="timer-actions">
        ${button('Start timer', 'timer-main', 'play', 'tinted', 'data-timer-button')}
        ${toolbarIcon('Reset timer', 'timer-reset', 'reset')}
        ${toolbarIcon(sound ? 'Mute timer' : 'Unmute timer', 'timer-sound', sound ? 'volume' : 'muted')}
      </div>
      <div class="match-save">${stopField ? `<label class="stop-field">Stop time <input type="number" min="0" max="60" data-stop value="${card.stop}"> s left</label>` : ''}
        ${button('Review score', 'save-score', '', 'primary')}</div>
    </div>
  </section>`;
}

export function scoreView(game, mode, card, timer, context, sound) {
  const score = evaluate(game, mode, card);
  const heading = context ? `<div class="context"><div><h1>${escapeHTML(context.title)}</h1><p>${escapeHTML(context.subtitle)}</p></div>
    ${button(context.kind === 'history' ? 'Back to history' : 'Back to event', 'back-context', 'arrow', 'small')}</div>` : gameHeading(game);
  return `${heading}<div class="score-workspace">
    ${summary(game, mode, card, score, timer, context, sound)}
    <div class="score-entry">
      <div class="score-toolbar">
        ${context ? `<b class="section-label">${MODES[mode]}</b>` : segmentation(MODES, mode, 'mode', 'Match type')}
        <div class="actions">${context ? '' : button('Teams', 'practice-teams', 'teams')}${button('Undo', 'undo-score', 'undo', 'ghost', 'data-score-undo disabled')}${button('Reset card', 'reset-score', '', 'ghost')}</div>
      </div>
      ${game === 'engage' ? engageScore(card, mode, score) : achieveScore(card, mode, score)}
    </div>
  </div>`;
}

export function renderCounters(game, mode, card) {
  const score = evaluate(game, mode, card);
  return game === 'engage' ? engageScore(card, mode, score) : achieveScore(card, mode, score);
}

export function refreshScore(root, game, mode, card, activeInput = null) {
  const score = evaluate(game, mode, card);
  const values = {
    ...score, bags: `${score.bags} / ${BAG_CAPACITY}`,
    redBonus: score.ranking ? `${score.ranking.red.auto + score.ranking.red.end} RP` : '',
    blueBonus: score.ranking ? `${score.ranking.blue.auto + score.ranking.blue.end} RP` : '',
  };
  score.tiers?.forEach((points, index) => { values[`tier${index}`] = points; });
  for (const node of root.querySelectorAll('[data-score]')) {
    const value = String(values[node.dataset.score]);
    const previous = node.textContent;
    if (previous === value) continue;
    node.textContent = value;
    if (node.matches('.match-points strong')) scoreChanged(node, previous, value);
  }
  for (const node of root.querySelectorAll('[data-goal-points]')) {
    node.textContent = goalPoints(score.goals[node.dataset.goalPoints], node.dataset.zoneId);
  }
  for (const node of root.querySelectorAll('[data-counter]')) {
    const key = node.dataset.counter;
    const value = card.values[key];
    const input = node.querySelector('input');
    if (input !== activeInput) input.value = value;
    node.firstElementChild.disabled = value <= 0;
    node.lastElementChild.disabled = value >= limitFor(game, card, key);
  }
  for (const node of root.querySelectorAll('[data-action="toggle-score"]')) {
    node.setAttribute('aria-pressed', Boolean(card.values[node.dataset.key]));
  }
  return score;
}
