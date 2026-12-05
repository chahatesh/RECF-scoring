import { escapeHTML } from './ui.mjs';

export function audienceTable(headers, rows) {
  return `<table class="arena-table"><thead><tr>${headers.map(header => `<th scope="col">${header}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table>`;
}

export function rankings(event, skills) {
  if (!event) return '<p class="arena-message">No rankings yet.</p>';
  const rows = skills ? event.skills : event.ranks;
  if (!rows.length) return `<p class="arena-message">${skills ? 'No skills scores yet.' : 'No match scores yet.'}</p>`;
  const column = skills ? 'Total' : event.game === 'engage' ? 'Avg score' : 'Avg RP';
  return audienceTable(['Rank', 'Team', column], rows.map(([place, id, points]) => {
    const team = event.teams[id];
    const formatted = !skills && typeof points === 'number' ? points.toFixed(2) : points;
    return `<tr><td class="num">${escapeHTML(place)}</td><th scope="row">${escapeHTML(team?.number ?? '—')}
      ${team?.name ? `<small>${escapeHTML(team.name)}</small>` : ''}</th><td class="num">${escapeHTML(formatted)}</td></tr>`;
  }));
}
