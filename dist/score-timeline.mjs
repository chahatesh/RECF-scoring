import { phases } from './rules.mjs';
import { timeText } from './ui.mjs';

const scoreValues = score => score.total === undefined ? [score.red, score.blue] : [score.total];

export function recordTimedScore(samples, elapsed, score) {
  const points = scoreValues(score);
  const previous = samples.at(-1);
  if (previous && points.every((value, index) => value === previous[index + 1])) return false;
  elapsed = Math.max(elapsed, previous?.[0] ?? 0);
  const sample = [elapsed, ...points];
  if (previous?.[0] === elapsed) samples[samples.length - 1] = sample;
  else samples.push(sample);
  return true;
}

export function scoreAt(timeline, elapsed) {
  return timeline.samples.findLast(([second]) => second <= elapsed);
}

export function validTimeline(timeline, game, mode) {
  const duration = phases(game, mode).reduce((sum, phase) => sum + phase.seconds, 0);
  const columns = game === 'achieve' && mode === 'alliance' ? 3 : 2;
  if (!Number.isInteger(timeline?.through) || timeline.through < 0 || timeline.through > duration
    || !Array.isArray(timeline.samples) || timeline.samples.length > timeline.through + 1
    || timeline.samples[0]?.[0] !== 0) return false;
  return timeline.samples.every((sample, index) => Array.isArray(sample) && sample.length === columns
    && sample.every(value => Number.isSafeInteger(value) && value >= 0) && sample[0] <= timeline.through
    && (index === 0 || sample[0] > timeline.samples[index - 1][0]));
}

export function timelineCheckpoints(timeline, game) {
  if (!validTimeline(timeline, game, 'alliance')) return undefined;
  const samples = Array.from({ length: Math.floor(timeline.through / 15) + 1 }, (_, index) => index * 15);
  if (samples.at(-1) !== timeline.through) samples.push(timeline.through);
  return { through: timeline.through, samples: samples.map(second => [second, ...scoreAt(timeline, second).slice(1)]) };
}

export function timelineView(timeline) {
  if (!timeline) return '';
  const points = scoreAt(timeline, timeline.through).slice(1);
  const labels = points.length === 1 ? ['Score'] : ['Red', 'Blue'];
  return `<section class="score-history" aria-label="Score over time">
    <h3>Score over time</h3>
    <p>Values reflect when the desk entered scores. The saved result can include later changes.</p>
    <dl class="score-history-readout"><div><dt>Elapsed</dt><dd data-timeline-elapsed>${timeText(timeline.through)}</dd></div>
      ${labels.map((label, index) => `<div><dt>${label}</dt><dd data-timeline-points>${points[index]}</dd></div>`).join('')}</dl>
    ${timeline.through ? `<label class="field">Move through match time <input type="range" min="0" max="${timeline.through}"
      value="${timeline.through}" data-timeline-slider aria-valuetext="${describe(timeline.through, points, labels)}"></label>` : ''}
    <details><summary>Recorded score changes</summary><div class="table-scroll">
      <table><thead><tr><th scope="col">Elapsed</th>${labels.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>
      ${timeline.samples.map(([at, ...values]) => `<tr><th scope="row">${timeText(at)}</th>${values.map(value => `<td>${value}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div></details>
  </section>`;
}

function describe(elapsed, values, labels) {
  return `${timeText(elapsed)} elapsed, ${values.map((value, index) => `${labels[index]} ${value}`).join(', ')}`;
}

export function bindTimeline(root, timeline) {
  const slider = root.querySelector('[data-timeline-slider]');
  if (!slider) return;
  const elapsed = root.querySelector('[data-timeline-elapsed]');
  const scores = [...root.querySelectorAll('[data-timeline-points]')];
  const labels = scores.length === 1 ? ['Score'] : ['Red', 'Blue'];
  slider.addEventListener('input', () => {
    const at = Number(slider.value);
    const values = scoreAt(timeline, at).slice(1);
    elapsed.textContent = timeText(at);
    scores.forEach((score, index) => { score.textContent = values[index]; });
    slider.setAttribute('aria-valuetext', describe(at, values, labels));
  });
}
