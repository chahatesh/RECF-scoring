export const GAMES = {
  engage: {
    name: 'Engage', title: 'Tier Takeover', manual: 'https://games.recf.org/engage/3.0',
  },
  achieve: {
    name: 'Achieve', title: 'Pinnacle', manual: 'https://games.recf.org/achieve/3.0',
  },
};

export const MODES = { alliance: 'Alliance match', driving: 'Solo driving', coding: 'Solo coding' };
export const COLORS = ['red', 'blue', 'yellow'];
export const TIERS = [
  { label: 'Floor', points: 1 }, { label: 'Level 1', points: 5 },
  { label: 'Level 2', points: 10 }, { label: 'Level 3', points: 25 },
  { label: 'Level 4', points: 50 },
];
export const BAGS = { red: 16, blue: 16, yellow: 6 };
export const PIECES = { red: 24, blue: 24, yellow: 78, cup: 56 };
export const ZONES = [
  { id: 'red', label: 'Red', goals: ['red', 'red2'], pieces: ['red', 'yellow', 'cup'] },
  { id: 'blue', label: 'Blue', goals: ['blue', 'blue2'], pieces: ['blue', 'yellow', 'cup'] },
  { id: 'neutral', label: 'Neutral goal 1', goals: ['neutral'], pieces: [...COLORS, 'cup'] },
  { id: 'neutral2', label: 'Neutral goal 2', goals: ['neutral2'], pieces: [...COLORS, 'cup'] },
  { id: 'center', label: 'Center goal', goals: ['center'], pieces: [...COLORS, 'cup'] },
];

export const goalName = (zone, index) => zone.goals.length > 1 ? `${zone.label} goal ${index + 1}` : zone.label;

export const number = (value, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Math.max(min, Math.min(max, Math.floor(Number(value)) || 0));

export function blankCard(game, mode) {
  const values = {};
  if (game === 'engage') {
    TIERS.forEach((_, tier) => {
      (tier === 4 ? ['yellow'] : COLORS).forEach(color => { values[`bag.${tier}.${color}`] = 0; });
    });
    values['park.red'] = 0;
    if (mode === 'alliance') values['park.blue'] = 0;
  } else {
    for (const { id, goals, pieces } of ZONES) {
      // The first goal in each zone keeps the keys used in earlier scorecards.
      for (const goal of goals) {
        for (const piece of pieces) values[`${goal}.${piece}`] = 0;
      }
      if (id !== 'center') values[`${id}.roller`] = 'yellow';
    }
    if (mode === 'alliance') {
      for (const color of ['red', 'blue']) {
        for (const flag of [`park.${color}1`, `park.${color}2`, `auto.${color}`, `stack.${color}`]) values[flag] = 0;
        for (const field of ['recorded', 'cups', 'pins', 'goals', 'roller', 'foul']) values[`auto.${color}.${field}`] = 0;
      }
    } else {
      values['solo.moved'] = 1;
    }
  }
  return { values, stop: 0 };
}

export function limitFor(game, card, key) {
  if (/^auto\.(red|blue)\./.test(key)) return { cups: 56, pins: 126, goals: 7 }[key.split('.').at(-1)] ?? 1;
  if (key.startsWith('park.') || key.startsWith('auto.') || key.startsWith('stack.') || key === 'solo.moved') return 1;
  const inventory = game === 'engage' ? BAGS : PIECES;
  const piece = key.split('.').at(-1);
  const used = Object.entries(card.values).reduce((sum, [other, count]) =>
    other !== key && other.endsWith(`.${piece}`) && !other.startsWith('park.') && !other.startsWith('auto.') && !other.startsWith('stack.')
      ? sum + count : sum, 0);
  return Math.max(0, (inventory[piece] ?? 0) - used);
}

export function cleanCard(game, mode, source) {
  const card = blankCard(game, mode);
  for (const key of Object.keys(card.values)) {
    const value = source?.values?.[key];
    if (value === undefined) continue;
    if (isZoneRoller(key)) {
      if (COLORS.includes(value)) card.values[key] = value;
    } else {
      card.values[key] = number(value, 0, limitFor(game, card, key));
    }
  }
  card.stop = number(source?.stop, 0, 60);
  return card;
}

export const isZoneRoller = key => /^(red|blue|neutral2?)\.roller$/.test(key);

export function setCardValue(game, card, key, value) {
  if (!Object.hasOwn(card.values, key)) return false;
  let next;
  if (isZoneRoller(key)) {
    if (!COLORS.includes(value)) return false;
    next = value;
  } else {
    next = number(value, 0, limitFor(game, card, key));
  }
  if (next === card.values[key]) return false;
  card.values[key] = next;
  if (/^auto\.(red|blue)\./.test(key)) card.values[`${key.split('.').slice(0, 2).join('.')}.recorded`] = 1;
  return true;
}

export function autoPoint(values, color) {
  const key = `auto.${color}`;
  if (!values[`${key}.recorded`]) return values[key] || 0;
  return Number(values[`${key}.cups`] >= 3 && values[`${key}.pins`] >= 4 && values[`${key}.goals`] >= 2
    && values[`${key}.roller`] && !values[`${key}.foul`]);
}

function pinnacleGoal(values, zone, goal, alliance) {
  const red = values[`${goal}.red`] || 0;
  const blue = values[`${goal}.blue`] || 0;
  const yellow = values[`${goal}.yellow`] || 0;
  const cups = values[`${goal}.cup`] || 0;
  if (zone === 'center') {
    const bonus = yellow * 10 + cups;
    return alliance ? { red: red * 10 + (red > blue ? bonus : 0), blue: blue * 10 + (blue > red ? bonus : 0) }
      : { total: (red + blue) * 10 + bonus };
  }
  const roller = values[`${zone}.roller`];
  if (zone === 'red' || zone === 'blue') {
    const total = (red + blue + (roller === zone ? yellow : 0)) * 5 + cups;
    return alliance ? { red: zone === 'red' ? total : 0, blue: zone === 'blue' ? total : 0 } : { total };
  }
  if (!alliance) return { total: (red + blue + (roller === 'red' ? yellow : 0)) * 5 + cups };
  return {
    red: red * 7 + (roller === 'red' ? yellow * 7 + cups : 0),
    blue: blue * 7 + (roller === 'blue' ? yellow * 7 + cups : 0),
  };
}

export function evaluate(game, mode, card) {
  const v = card.values;
  if (game === 'engage') {
    let bags = 0;
    const tiers = TIERS.map(({ points }, tier) => {
      const count = COLORS.reduce((sum, color) => sum + (v[`bag.${tier}.${color}`] || 0), 0);
      bags += count;
      return count * points;
    });
    const parking = (v['park.red'] + (v['park.blue'] || 0)) * 25;
    return { total: tiers.reduce((sum, points) => sum + points, parking), tiers, parking, bags };
  }

  const headToHead = mode === 'alliance';
  const goals = Object.fromEntries(ZONES.flatMap(zone => zone.goals.map(goal =>
    [goal, pinnacleGoal(v, zone.id, goal, headToHead)])));

  if (!headToHead) {
    const total = v['solo.moved'] !== 0 ? Object.values(goals).reduce((sum, points) => sum + points.total, 0) : 0;
    return { total, goals };
  }

  const result = { goals, ranking: {} };
  for (const side of ['red', 'blue']) {
    const parked = (v[`park.${side}1`] || 0) + (v[`park.${side}2`] || 0);
    result[side] = Object.values(goals).reduce((sum, points) => sum + points[side], parked * 21);
    result.ranking[side] = {
      auto: autoPoint(v, side),
      end: Number(!!(parked && v[`stack.${side}`] && ZONES.some(zone => v[`${zone.id}.roller`] === side))),
    };
  }
  return result;
}

export function phases(game, mode) {
  if (game === 'achieve' && mode === 'alliance') {
    return [{ label: 'Autonomous', seconds: 15 }, { label: 'Driver control', seconds: 105 }];
  }
  return [{ label: mode === 'coding' ? 'Autonomous' : 'Match', seconds: 60 }];
}
