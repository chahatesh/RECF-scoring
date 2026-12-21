import { download } from './storage.mjs';
import { escapeHTML } from './ui.mjs';
import { authForm, handleAuth, cloudError, adminRole } from './cloud.mjs';

export function adminPanel(dialog, connect) {
  let sdk;
  let view = 0;
  const current = id => view === id && dialog.open;

  function show(title, markup) {
    dialog.innerHTML = `<div class="modal-head"><h2 id="cloud-heading">${title}</h2></div>
      <div class="modal-body">${markup}<p class="form-error" role="status" hidden></p></div>
      <div class="modal-foot"><button type="button" class="button ghost" data-admin-close>Close</button></div>`;
    if (!dialog.open) dialog.showModal();
    return dialog.querySelector('.modal-body');
  }

  function onSubmit(body, handler) {
    const form = body.querySelector('form');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(form, event.submitter);
      const buttons = [...form.querySelectorAll('button')];
      buttons.forEach(button => { button.disabled = true; });
      const feedback = message => {
        const output = body.querySelector('[role="status"]');
        output.textContent = message;
        output.hidden = false;
      };
      try { await handler(data, feedback); }
      catch (error) { feedback(cloudError(error)); }
      finally { buttons.forEach(button => { button.disabled = false; }); }
    });
  }

  async function statistics(id) {
    const { db, visits, metrics } = sdk;
    const now = Date.now();
    const dates = Array.from({ length: 30 }, (_, index) => {
      const date = new Date(now - index * 86_400_000);
      return { key: date.toISOString().slice(0, 10),
        label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }) };
    });
    const [visitResult, remoteResult, staffResult] = await Promise.allSettled([
      metrics ? Promise.all(dates.map(async day => {
        const snapshot = await db.getDocFromServer(db.doc(visits, 'fielddeskVisits', day.key));
        const count = snapshot.get('visits');
        return { ...day, visits: Number.isSafeInteger(count) && count >= 0 ? count : 0 };
      })) : Promise.resolve(null),
      fetch('/api/remote/ready', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
        .then(async response => response.ok && (await response.json()).ready === true),
      db.getDocsFromServer(db.query(db.collection(visits, 'fielddeskSharedEvents'), db.orderBy('updatedAt', 'desc'), db.limit(5))),
    ]);
    if (!current(id)) return;
    const days = visitResult.status === 'fulfilled' ? visitResult.value : null;
    const total = entries => entries.reduce((sum, day) => sum + day.visits, 0);
    const week = days?.slice(0, 7) ?? [];
    const previousWeek = days?.slice(7, 14) ?? [];
    const difference = total(week) - total(previousWeek);
    const peak = days?.reduce((best, day) => day.visits > best.visits ? day : best, days[0]);
    const chartRows = entries => {
      const maximum = Math.max(1, ...entries.map(day => day.visits));
      return [...entries].reverse().map(day => `<li><span>${escapeHTML(day.label)}</span><meter min="0" max="${maximum}" value="${day.visits}" aria-label="${escapeHTML(day.label)}: ${day.visits} visits"></meter><strong>${day.visits.toLocaleString()}</strong></li>`).join('');
    };
    const staff = staffResult.status === 'fulfilled' ? staffResult.value.docs : null;
    const staffRows = staff?.map(entry => {
      const timestamp = entry.get('updatedAt')?.toDate();
      const date = timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'Date unavailable';
      return `<li><span>${escapeHTML(entry.get('name'))}</span><time>${escapeHTML(date)}</time></li>`;
    }).join('');
    const remoteReady = remoteResult.status === 'fulfilled' && remoteResult.value;
    const traffic = days ? `<dl class="visit-totals">
        <div><dt>Today (UTC)</dt><dd>${days[0].visits.toLocaleString()}</dd></div>
        <div><dt>Last 7 days</dt><dd>${total(week).toLocaleString()}</dd></div>
        <div><dt>Last 30 days</dt><dd>${total(days).toLocaleString()}</dd></div>
      </dl>
      <p class="admin-note">Visits are counted per browser session, with repeat visits within 30 minutes grouped together. Dates use UTC.</p>
      <div class="admin-insights"><p><strong>${difference > 0 ? '+' : ''}${difference.toLocaleString()}</strong> visits compared with the previous 7 days</p>
      <p><strong>${peak.visits ? `${escapeHTML(peak.label)} · ${peak.visits.toLocaleString()}` : 'No visits yet'}</strong> busiest day in the last 30 days</p>
      <p><strong>${(total(days) / 30).toLocaleString(undefined, { maximumFractionDigits: 1 })}</strong> average visits per day over the last 30 days</p></div>
      <h3>Visit activity</h3><div class="actions admin-chart-controls" aria-label="Chart date range">
        <button type="button" class="button tinted" data-admin-range="7" aria-pressed="true">7 days</button>
        <button type="button" class="button" data-admin-range="30" aria-pressed="false">30 days</button></div>
      <ul class="visit-chart">${chartRows(week)}</ul>
      <details class="admin-history"><summary>View the last 30 days</summary>
        <table class="data-table visit-table"><thead><tr><th scope="col">Date (UTC)</th><th scope="col">Visits</th></tr></thead>
        <tbody>${days.map(day => `<tr><th scope="row">${escapeHTML(day.key)}</th><td>${day.visits.toLocaleString()}</td></tr>`).join('')}</tbody></table></details>`
      : `<p class="admin-note">${metrics ? 'Visit data could not be loaded. Refresh or sign in again.' : 'Visit tracking is disabled on this deployment.'}</p>`;
    const body = show('Admin panel', `<div class="admin-status"><h3>Service status</h3><ul>
      <li><span>Phone pairing and shared screens</span><strong>${remoteReady ? 'Available' : 'Unavailable'}</strong></li>
      <li><span>Visit data</span><strong>${days ? 'Available' : metrics ? 'Unavailable' : 'Disabled'}</strong></li>
      </ul></div><h3>Visits</h3>${traffic}
      <section class="admin-section"><h3>Recent staff events</h3>
      <p class="admin-note">The five most recently updated events in the Staff events folder.</p>
      ${staff ? staff.length ? `<ul class="admin-events">${staffRows}</ul>` : '<p>No staff events yet.</p>' : '<p>Staff events could not be loaded.</p>'}</section>
      <section class="admin-section"><h3>Management links</h3><div class="actions">
      <a class="button" href="https://console.firebase.google.com/project/recf-feld-desk/overview" target="_blank" rel="noopener noreferrer">Firebase console</a>
      <a class="button" href="https://wasmer.io/apps/chahatesh/fielddesk-recf" target="_blank" rel="noopener noreferrer">Wasmer app</a>
      <a class="button" href="https://github.com/chahatesh/RECF-scoring" target="_blank" rel="noopener noreferrer">GitHub repository</a></div></section>
      <form class="actions"><button class="button" name="action" value="refresh">Refresh</button>
      ${days ? '<button class="button ghost" name="action" value="export">Download visit data</button>' : ''}</form>`);
    body.querySelectorAll('[data-admin-range]').forEach(button => button.addEventListener('click', () => {
      body.querySelectorAll('[data-admin-range]').forEach(option => {
        const selected = option === button;
        option.setAttribute('aria-pressed', String(selected));
        option.classList.toggle('tinted', selected);
      });
      body.querySelector('.visit-chart').innerHTML = chartRows(days.slice(0, Number(button.dataset.adminRange)));
    }));
    onSubmit(body, async data => {
      if (data.get('action') === 'refresh') { await statistics(id); return; }
      if (data.get('action') === 'export' && days) {
        download('fielddesk-visits.csv', 'text/csv;charset=utf-8',
          'Date (UTC),Visits\r\n' + days.map(day => `${day.key},${day.visits}`).join('\r\n'));
      }
    });
  }

  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-admin-close]')) dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    view++;
    dialog.replaceChildren();
    if (sdk?.administrator.currentUser) void sdk.auth.signOut(sdk.administrator).catch(() => {});
  });

  return async function open() {
    const id = ++view;
    show('Admin sign-in', '<p>Connecting…</p>');
    try {
      sdk = await connect();
      if (!current(id)) return;
      if (!sdk) throw new Error('Firebase is unavailable.');
      const { auth, administrator } = sdk;
      const body = show('Admin sign-in', authForm('admin'));
      onSubmit(body, async (data, feedback) => {
        const message = await handleAuth(auth, administrator, data);
        if (message) { feedback(message); return; }
        const { claims } = await administrator.currentUser.getIdTokenResult(true);
        if (!current(id) || !adminRole(claims)) {
          await auth.signOut(administrator);
          if (current(id)) throw new Error('This account does not have admin access.');
          return;
        }
        await statistics(id);
      });
    } catch (error) {
      if (current(id)) show('Admin sign-in', `<p role="alert">${escapeHTML(cloudError(error))}</p>`);
    }
  };
}
