const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const active = new WeakMap();
const easing = 'cubic-bezier(.19, .82, .24, 1)';

function play(node, frames, duration, id) {
  if (!node?.animate || reduced?.matches) return;
  active.get(node)?.cancel();
  const animation = node.animate(frames, { duration, easing });
  animation.id = id;
  active.set(node, animation);
  return animation;
}

export function enterView(node) {
  play(node, [
    { transform: 'translateY(8px)', opacity: .64 },
    { transform: 'translateY(0)', opacity: 1 },
  ], 280, 'view-enter');
}

export function scoreChanged(node, previous, current) {
  const difference = Number(current) - Number(previous);
  if (!Number.isFinite(difference) || !difference) return;
  const hit = play(node, [
    { transform: 'translateY(4px) scale(.88)' },
    { transform: 'translateY(-2px) scale(1.12)', offset: .54 },
    { transform: 'translateY(0) scale(1)' },
  ], 280, 'score-change');
  const delta = node?.nextElementSibling;
  if (!hit || !delta?.matches('[data-score-delta]')) return;
  delta.textContent = difference > 0 ? `+${difference}` : `−${Math.abs(difference)}`;
  delta.hidden = false;
  const rise = play(delta, [
    { transform: 'translateY(7px) scale(.86)', opacity: 0 },
    { transform: 'translateY(0) scale(1)', opacity: 1, offset: .22 },
    { transform: 'translateY(-7px)', opacity: 1, offset: .66 },
    { transform: 'translateY(-15px)', opacity: 0 },
  ], 780, 'score-delta');
  rise.onfinish = () => { delta.hidden = true; };
}

export function countdownBeat(node) {
  play(node, [
    { transform: 'translateY(-9px) scale(1.17)', opacity: .48 },
    { transform: 'translateY(2px) scale(.98)', opacity: 1, offset: .65 },
    { transform: 'translateY(0) scale(1)', opacity: 1 },
  ], 330, 'countdown-beat');
}
