import { download, readBackup } from './storage.mjs';
import { escapeHTML } from './ui.mjs';

const firebaseCDN = 'https://www.gstatic.com/firebasejs/13.5.1';
const revisionKey = 'fielddesk-cloud-revisions-v1';
const maxBytes = 750_000;
const primary = 'button primary';
const closeButton = '<button type="button" class="button ghost" data-cloud-close>Close</button>';

async function firebaseSettings() {
  const response = await fetch('/api/firebase/config');
  if (!response.ok) throw new Error('Cloud services are temporarily unavailable.');
  return response.json();
}

async function connectFirebase(settings) {
  const [app, auth, db] = await Promise.all([
    import(`${firebaseCDN}/firebase-app.js`),
    import(`${firebaseCDN}/firebase-auth.js`),
    import(`${firebaseCDN}/firebase-firestore.js`),
  ]);
  const accountApp = app.initializeApp(settings.config);
  const adminApp = app.initializeApp(settings.config, 'fielddesk-admin');
  const account = auth.getAuth(accountApp);
  const administrator = auth.initializeAuth(adminApp, { persistence: auth.inMemoryPersistence });
  const events = db.getFirestore(accountApp);
  const visits = db.getFirestore(adminApp);
  if (settings.emulators) {
    for (const instance of [account, administrator]) auth.connectAuthEmulator(instance, 'http://127.0.0.1:9099');
    for (const instance of [events, visits]) db.connectFirestoreEmulator(instance, '127.0.0.1', 8180);
  }
  await auth.setPersistence(account, auth.browserLocalPersistence);
  await account.authStateReady();
  return { account, administrator, auth, db, events, visits, metrics: settings.metrics };
}

function errorMessage(error) {
  if (error.code === 'permission-denied') return 'This account does not have access to that data.';
  if (error.code === 'auth/popup-blocked') return 'Allow the Google sign-in popup and try again.';
  if (error.code === 'auth/account-exists-with-different-credential') return 'Sign in using the method already linked to this email.';
  if (error.code === 'auth/too-many-requests') return 'Too many attempts. Wait a few minutes and try again.';
  if (error.code === 'auth/weak-password') return 'Choose a stronger password.';
  if (error.code?.startsWith('auth/')) return 'Sign-in could not be completed. Check your details and try again.';
  if (error.code) return 'Firebase could not complete this request. Try again.';
  return error.message || 'Cloud services are temporarily unavailable.';
}

const hasAdminRole = claims => claims.email_verified === true && claims.fielddeskAdmin === true;
const eventPayload = event => JSON.stringify({ format: 'fielddesk-event', version: 1, event });

function revisionMap() {
  try {
    const saved = JSON.parse(localStorage.getItem(revisionKey));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  }
  catch { return {}; }
}

export function cloudFeatures({ getEvent, getEvents, restoreEvent, notify }) {
  const dialog = document.querySelector('#cloud-modal');
  const revisions = revisionMap();
  let settings;
  let connection;
  let sdk;
  let view = 0;
  let initializedAccount;
  let queue = Promise.resolve();
  const timers = new Map();
  const blocked = new Set();
  const lastContent = new Map();
  const bindingsKey = 'fielddesk-cloud-bindings-v1';
  function bindings() { try { return JSON.parse(localStorage.getItem(bindingsKey)) || {}; } catch { return {}; } }
  function boundPath(user, eventId) { return bindings()[`${user.uid}:${eventId}`]; }
  function bind(user, eventId, path) {
    const saved = bindings(); saved[`${user.uid}:${eventId}`] = path;
    try { localStorage.setItem(bindingsKey, JSON.stringify(saved)); } catch { /* This session can still save manually. */ }
  }
  async function saveCopy(event, path, automatic = false) {
    const { account, db, events } = sdk;
    const user = account.currentUser;
    if (!user?.emailVerified) return;
    const bytes = new TextEncoder().encode(eventPayload(event));
    if (bytes.byteLength > maxBytes) throw new Error('This event is too large for cloud storage. Export an event backup to save this copy.');
    const ref = db.doc(events, path);
    const revision = await db.runTransaction(events, async transaction => {
      const previous = await transaction.get(ref);
      const latest = previous.exists() ? previous.get('revision') : 0;
      if (latest !== (revisions[ref.path] ?? 0)) throw new Error('A newer cloud copy exists. Export your local changes before opening that copy.');
      const existing = previous.exists() ? previous.data() : {};
      transaction.set(ref, { ...existing, name: event.name, payload: db.Bytes.fromUint8Array(bytes), revision: latest + 1, updatedAt: db.serverTimestamp() });
      return latest + 1;
    });
    remember(ref.path, revision);
    lastContent.set(ref.path, eventPayload(event));
    if (!automatic || !boundPath(user, event.id) || boundPath(user, event.id) === ref.path) bind(user, event.id, ref.path);
    blocked.delete(ref.path);
    if (!blocked.size) document.querySelector('#cloud-sync-warning')?.remove();
    if (!automatic) notify('Event saved to the cloud');
  }
  function syncWarning(message) {
    let banner = document.querySelector('#cloud-sync-warning');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'cloud-sync-warning';
      banner.setAttribute('role', 'alert');
      banner.className = 'cloud-sync-warning';
      document.body.append(banner);
    }
    banner.textContent = message;
  }
  function changed(event) {
    if (!event || !sdk?.account.currentUser?.emailVerified) return;
    const snapshot = JSON.parse(JSON.stringify(event));
    const user = sdk.account.currentUser;
    const path = boundPath(user, event.id) || `fielddeskUsers/${user.uid}/events/${event.id}`;
    if (blocked.has(path) || lastContent.get(path) === eventPayload(snapshot)) return;
    clearTimeout(timers.get(path));
    timers.set(path, setTimeout(() => {
      timers.delete(path);
      queue = queue.then(async () => {
        if (sdk.account.currentUser?.uid !== user.uid) return;
        try { await saveCopy(snapshot, path, true); }
        catch (error) { blocked.add(path); syncWarning(`Cloud save paused for ${snapshot.name}. ${errorMessage(error)} Open Cloud events to resolve this. Your changes are still on this device.`); }
      });
    }, 800));
  }


  function config() { return settings ??= firebaseSettings().catch(error => { settings = undefined; throw error; }); }

  function show(title, body) {
    dialog.innerHTML = `<div class="modal-head"><h2 id="cloud-heading">${title}</h2></div>
      <div class="modal-body">${body}<p class="form-error" role="status" hidden></p></div>
      <div class="modal-foot">${closeButton}</div>`;
    if (!dialog.open) dialog.showModal();
    return dialog.querySelector('.modal-body');
  }

  const current = id => view === id && dialog.open;

  function feedback(body, message) {
    const output = body.querySelector('[role="status"]');
    output.textContent = message;
    output.hidden = false;
  }

  function onSubmit(body, work) {
    const form = body.querySelector('form');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(form, event.submitter);
      const buttons = [...form.querySelectorAll('button')];
      buttons.forEach(button => { button.disabled = true; });
      try { await work(data); }
      catch (error) { feedback(body, errorMessage(error)); }
      finally { buttons.forEach(button => { button.disabled = false; }); }
    });
  }

  function remember(path, revision) {
    revisions[path] = revision;
    try { localStorage.setItem(revisionKey, JSON.stringify({ ...revisionMap(), [path]: revision })); }
    catch { /* Cloud versions remain available for this visit. */ }
  }

  function sessionForm(admin, id) {
    const body = show(admin ? 'Admin sign-in' : 'Cloud events', `<form class="cloud-form">
      <label class="field">Email<input name="email" type="email" autocomplete="username" required></label>
      <label class="field">Password<input name="password" type="password" autocomplete="current-password" required></label>
      <div class="actions"><button class="${primary}" name="action" value="signin">Sign in</button>
      ${admin ? '' : '<button class="button" name="action" value="google" formnovalidate>Continue with Google</button>'}
      ${admin ? '' : '<button class="button ghost" name="action" value="create">Create account</button>'}
      <button class="button ghost" name="action" value="reset" formnovalidate>Reset password</button></div>
    </form>`);
    const { auth, account, administrator } = sdk;
    const instance = admin ? administrator : account;
    onSubmit(body, async values => {
      const action = values.get('action');
      const email = values.get('email').trim();
      const password = values.get('password');
      if (action === 'reset') {
        const emailField = body.querySelector('[name="email"]');
        if (!emailField.reportValidity()) return;
        try { await auth.sendPasswordResetEmail(instance, email); }
        catch (error) { if (error.code !== 'auth/user-not-found') throw error; }
        feedback(body, 'If that email has an account, check your inbox for a reset link.');
        return;
      }
      if (action === 'google') await auth.signInWithPopup(instance, new auth.GoogleAuthProvider());
      else if (action === 'create') {
        if (password.length < 12) throw new Error('Choose a password with at least 12 characters.');
        const result = await auth.createUserWithEmailAndPassword(instance, email, password);
        await auth.sendEmailVerification(result.user);
      } else await auth.signInWithEmailAndPassword(instance, email, password);
      if (!current(id)) {
        if (admin) await auth.signOut(instance);
        return;
      }
      if (admin) {
        const { claims } = await instance.currentUser.getIdTokenResult(true);
        if (!hasAdminRole(claims)) {
          await auth.signOut(instance);
          throw new Error('This account does not have admin access.');
        }
        if (current(id)) await statistics(id);
      } else await workspace(id);
    });
  }

  async function workspace(id, shared = false) {
    const { account, auth, db, events } = sdk;
    const user = account.currentUser;
    if (!user.emailVerified) {
      const body = show('Verify your email', `<p>Open the verification link sent to your email to use cloud events.</p>
        <form class="actions"><button class="${primary}" name="action" value="verify">I verified my email</button>
        <button class="button" name="action" value="resend">Send link again</button>
        <button class="button ghost" name="action" value="signout">Sign out</button></form>`);
      onSubmit(body, async data => {
        if (data.get('action') === 'signout') { await auth.signOut(account); if (current(id)) sessionForm(false, id); return; }
        if (data.get('action') === 'resend') { await auth.sendEmailVerification(user); feedback(body, 'Verification email sent.'); return; }
        await user.reload();
        if (!user.emailVerified) throw new Error('Open the link in your email, then try again.');
        await user.getIdToken(true);
        if (current(id)) await workspace(id);
      });
      return;
    }
    if (initializedAccount !== user.uid) {
      initializedAccount = user.uid;
      let previousAccount;
      try { previousAccount = localStorage.getItem('fielddesk-cloud-local-owner'); } catch { /* Storage may be unavailable. */ }
      if (!previousAccount || previousAccount === user.uid) {
        try { localStorage.setItem('fielddesk-cloud-local-owner', user.uid); } catch { /* Saving still works for this session. */ }
        getEvents().forEach(changed);
      }
    }
    const { claims } = await user.getIdTokenResult();
    if (!current(id)) return;
    const canShare = hasAdminRole(claims);
    const collaborative = shared === 'collaborative';
    const collection = collaborative ? db.collection(events, 'fielddeskCollaborations') : shared && canShare ? db.collection(events, 'fielddeskSharedEvents') : db.collection(events, 'fielddeskUsers', user.uid, 'events');
    const snapshot = collaborative
      ? await db.getDocsFromServer(db.query(collection, db.where('members', 'array-contains', user.email), db.limit(100)))
      : await db.getDocsFromServer(db.query(collection, db.orderBy('updatedAt', 'desc'), db.limit(100)));
    if (!current(id)) return;
    const event = getEvent();
    const rows = snapshot.docs.map(entry => `<li><span>${escapeHTML(entry.get('name'))}</span>
      <button class="button" name="action" value="${escapeHTML(entry.id)}">Open</button></li>`).join('');
    const body = show('Cloud events', `<p class="cloud-account">${escapeHTML(user.email)}</p>
      <form class="cloud-form">
        ${`<div class="actions"><button class="button ${shared ? '' : 'tinted'}" name="action" value="private" aria-pressed="${!shared}">My events</button>
          <button class="button ${collaborative ? 'tinted' : ''}" name="action" value="collaborative" aria-pressed="${collaborative}">Shared with me</button>${canShare ? `<button class="button ${shared === true ? 'tinted' : ''}" name="action" value="shared">Staff events</button>` : ''}</div>`}
        <p>${collaborative ? 'Open a shared competition to work on it. Changes save to the shared copy.' : shared ? 'Events in this list are shared with FieldDesk admins.' : 'Sign in on another device to open your cloud events.'}</p>
        ${!shared && getEvents().length ? '<button class="button" name="action" value="save-all">Save all competitions on this device</button>' : ''}
        ${event ? `${!collaborative ? `<button class="${primary}" name="action" value="save">Save ${escapeHTML(event.name)} to cloud</button>` : ''}<label class="field">Share this competition with an account email<input name="collaborator" type="email" placeholder="name@example.com"></label><button class="button" name="action" value="invite" formnovalidate>Share editing access</button>` : ''}
        ${rows ? `<ul class="cloud-entries">${rows}</ul>` : '<p>No cloud events yet.</p>'}
        <div class="actions"><button class="button ghost" name="action" value="signout">Sign out</button></div>
      </form>`);
    onSubmit(body, async data => {
      const action = data.get('action');
      if (action === 'signout') { await auth.signOut(account); initializedAccount = undefined; if (current(id)) sessionForm(false, id); return; }
      if (action === 'private' || action === 'shared' || action === 'collaborative') { await workspace(id, action === 'shared' ? true : action === 'collaborative' ? 'collaborative' : false); return; }
      if (action === 'save-all') {
        for (const local of getEvents()) {
          const path = boundPath(user, local.id) || `fielddeskUsers/${user.uid}/events/${local.id}`;
          await saveCopy(local, path, true);
        }
        try { localStorage.setItem('fielddesk-cloud-local-owner', user.uid); } catch { /* Saving still works for this session. */ }
        notify('Competitions saved to your account');
        await workspace(id); return;
      }
      if (action === 'invite') {
        const email = String(data.get('collaborator') || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254 || email === user.email) throw new Error('Enter the other person’s account email.');
        const ref = db.doc(events, 'fielddeskCollaborations', event.id);
        const bytes = new TextEncoder().encode(eventPayload(event));
        if (bytes.byteLength > maxBytes) throw new Error('This event is too large for cloud storage.');
        let revision = 1;
        try {
          await db.setDoc(ref, { name: event.name, payload: db.Bytes.fromUint8Array(bytes), revision, updatedAt: db.serverTimestamp(), owner: user.uid, members: [user.email, email] });
          lastContent.set(ref.path, eventPayload(event));
        } catch (error) {
          if (error.code !== 'permission-denied') throw error;
          revision = await db.runTransaction(events, async transaction => {
            const existing = await transaction.get(ref);
            if (!existing.exists() || existing.get('owner') !== user.uid) throw new Error('Only the owner can change who can edit this competition.');
            if (existing.get('revision') !== (revisions[ref.path] ?? 0)) throw new Error('A newer cloud copy exists. Export your local changes and open that copy first.');
            const next = existing.get('revision') + 1;
            transaction.update(ref, { members: [user.email, email], revision: next, updatedAt: db.serverTimestamp() });
            return next;
          });
        }
        remember(ref.path, revision); bind(user, event.id, ref.path);
        notify('Editing access shared. The other person can open Shared with me.');
        await workspace(id, 'collaborative'); return;
      }
      if (action === 'save') {
        await saveCopy(event, db.doc(collection, event.id).path);
        if (current(id)) await workspace(id, shared);
        return;
      }
      const ref = db.doc(collection, action);
      const saved = await db.getDocFromServer(ref);
      if (!saved.exists()) throw new Error('That cloud event is no longer available.');
      const restored = readBackup(new TextDecoder().decode(saved.get('payload').toUint8Array()));
      if (restored.id !== saved.id) throw new Error('This cloud event has an invalid ID.');
      if (current(id) && restoreEvent(restored)) { remember(ref.path, saved.get('revision')); lastContent.set(ref.path, eventPayload(restored)); bind(user, restored.id, ref.path); blocked.delete(ref.path); if (!blocked.size) document.querySelector('#cloud-sync-warning')?.remove(); dialog.close(); }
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

  async function open(admin = false) {
    const id = ++view;
    const title = admin ? 'Admin sign-in' : 'Cloud events';
    show(title, '<p>Connecting to Firebase…</p>');
    try {
      const configured = await config();
      if (!current(id)) return;
      if (!configured.config) { show(title, '<p>Firebase has not been connected to this deployment.</p>'); return; }
      sdk = await (connection ??= connectFirebase(configured).catch(error => { connection = undefined; throw error; }));
      if (!current(id)) return;
      if (admin || !sdk.account.currentUser) sessionForm(admin, id);
      else await workspace(id);
    } catch (error) { if (current(id)) show(title, `<p role="alert">${escapeHTML(errorMessage(error))}</p>`); }
  }

  dialog.addEventListener('click', event => { if (event.target.closest('[data-cloud-close]')) dialog.close(); });
  dialog.addEventListener('close', () => {
    view++;
    dialog.replaceChildren();
    if (sdk?.administrator.currentUser) void sdk.auth.signOut(sdk.administrator).catch(() => {});
  });
  void config().then(configured => {
    if (configured.metrics) return fetch('/api/firebase/visit', { method: 'POST', keepalive: true });
  }).catch(() => {});
  void config().then(async configured => {
    if (!configured.config) return;
    sdk = await (connection ??= connectFirebase(configured).catch(error => { connection = undefined; throw error; }));

  }).catch(() => {});
  return { open, changed };
}
