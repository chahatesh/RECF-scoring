const icons = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
  trophy: '<path d="M8 21h8m-4-4v4m-5-17h10v8a5 5 0 0 1-10 0zM7 6H4v3c0 2 1 3 3 3m10-6h3v3c0 2-1 3-3 3"/>',
  history: '<path d="M3 12a9 9 0 1 0 2.4-6.1L3 8m0-5v5h5m4 0v5l3 2"/>',
  layers: '<path d="m3 8 9-5 9 5-9 5zm0 4 9 5 9-5M3 16l9 5 9-5"/>',
  peak: '<path d="m2.7 19 7-13.4L14 13l2.6-4 4.7 10zM7.2 10.7l2.5 2.1 2.6-2"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  book: '<path d="M12 7a5 5 0 0 0-5-3H3v14h4a5 5 0 0 1 5 3 5 5 0 0 1 5-3h4V4h-4a5 5 0 0 0-5 3zm0 0v14"/>',
  external: '<path d="M14 4h6v6m0-6-9 9m7 0v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6"/>',
  link: '<path d="M10 13a4 4 0 0 0 5.7 0l3.6-3.6a4 4 0 0 0-5.7-5.7l-2 2m2.4 5.3a4 4 0 0 0-5.7 0l-3.6 3.6a4 4 0 0 0 5.7 5.7l2-2"/>',
  teams: '<path d="M16 20v-2a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v2m16 0v-2c0-1.5-1-2.7-2.3-3M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm7-6.6a3.2 3.2 0 0 1 0 6.2"/>',
  drive: '<rect x="3" y="6" width="18" height="12" rx="4"/><path d="M7 12h4m-2-2v4m6-2h.01m3 0h.01"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16"/>',
  reset: '<path d="M3 10a9 9 0 1 1 .8 6m-.8-6V4m0 6h6"/>',
  total: '<path d="M17 5H7l7 7-7 7h10m-1-14h2m-2 14h2"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M9 2h6m-3 7v4l2 2m5.4-8.4L21 5"/>',
  play: '<path d="m8 5 12 7-12 7z"/>',
  pause: '<path d="M9 5v14m6-14v14"/>',
  display: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  save: '<path d="M4 4h12l4 4v12H4zm4 0v6h8V4m-7 16v-6h6v6"/>',
  arrow: '<path d="M20 12H4m7 7-7-7 7-7"/>',
  next: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  upload: '<path d="M12 15V3m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>',
  flag: '<path d="M5 21V4m0 1c5-4 9 4 15 0v10c-6 4-10-4-15 0"/>',
  edit: '<path d="M13.5 6.5 17.5 10.5M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11zm10 0h6"/>',
  expand: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/>',
  volume: '<path d="M3 9h4l5-4v14l-5-4H3zm12 0a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/>',
  muted: '<path d="M3 9h4l5-4v14l-5-4H3zm13 1 5 5m0-5-5 5"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
  undo: '<path d="M8 6 4 10l4 4m-4-4h10a5 5 0 0 1 0 10h-2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 0 1 6 0c0 1.5-1 2-2 2.7-.7.5-1 1-1 1.8m0 3h.01"/>',
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`;
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const named = value => value.charAt(0).toUpperCase() + value.slice(1);
export const brandButton = () => '<a class="brand" href="/#score" data-action="brand">FieldDesk</a>';
export const badge = (text, style = '') => `<span class="badge ${style}">${escapeHTML(text)}</span>`;
export const button = (label, action, glyph = '', style = '', attributes = '') =>
  `<button type="button" class="button ${style}" data-action="${action}" ${attributes}>${glyph ? icon(glyph) : ''}${escapeHTML(label)}</button>`;
export const toolbarIcon = (label, action, glyph) =>
  `<button type="button" class="icon-button" data-action="${action}" aria-label="${label}" title="${label}">${icon(glyph)}</button>`;
export const segmentation = (values, current, action, names = null) =>
  `<div class="segmented" role="group" aria-label="${names || 'View'}">${Object.entries(values).map(([key, value]) => {
    const [label, glyph] = Array.isArray(value) ? value : [value, ''];
    return `<button type="button" data-action="${action}" data-value="${key}" aria-pressed="${key === current}">${glyph ? icon(glyph) : ''}${label}</button>`;
  }).join('')}</div>`;
export const empty = (glyph, title, detail, actions = '', large = false) =>
  `<section class="panel empty ${large ? 'large' : ''}"><div class="empty-mark">${icon(glyph)}</div><h2>${escapeHTML(title)}</h2><p>${escapeHTML(detail)}</p>${actions ? `<div class="actions">${actions}</div>` : ''}</section>`;
export function matchCall(match, teams, action = '') {
  return `<div class="match-call">
    <div class="match-call-info"><strong>${escapeHTML(match.label)}</strong>
      <p>Field ${escapeHTML(match.field)}${match.time ? ` at ${escapeHTML(match.time)}` : ''}</p>
      ${match.custom ? '<p>Custom match</p>' : ''}</div>
    ${teams.length ? teams.map(({ label, numbers }) => `<div class="match-call-side"><span>${escapeHTML(label)}</span>
      <b>${numbers.map(number => `<span>${escapeHTML(number)}</span>`).join('')}</b></div>`).join('')
    : `<b class="match-call-fallback">${escapeHTML(match.teams)}</b>`}
    ${action}
  </div>`;
}
export const dateText = time => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(time);
export const timeText = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
