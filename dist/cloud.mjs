import { readBackup } from './storage.mjs';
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
  await auth.setPersistence(account, auth.browserSessionPersistence);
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

export function cloudFeatures({ getEvent, restoreEvent, notify }) {
  const dialog = document.querySelector('#cloud-modal');
  const revisions = revisionMap();
  let settings;
  let connection;
  let sdk;
  let view = 0;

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
    const { claims } = await user.getIdTokenResult();
    if (!current(id)) return;
    const canShare = hasAdminRole(claims);
    const collection = shared && canShare ? db.collection(events, 'fielddeskSharedEvents') : db.collection(events, 'fielddeskUsers', user.uid, 'events');
    const snapshot = await db.getDocsFromServer(db.query(collection, db.orderBy('updatedAt', 'desc'), db.limit(20)));
    if (!current(id)) return;
    const event = getEvent();
    const rows = snapshot.docs.map(entry => `<li><span>${escapeHTML(entry.get('name'))}</span>
      <button class="button" name="action" value="${escapeHTML(entry.id)}">Open</button></li>`).join('');
    const body = show('Cloud events', `<p class="cloud-account">${escapeHTML(user.email)}</p>
      <form class="cloud-form">
        ${canShare ? `<div class="actions"><button class="button ${shared ? '' : 'tinted'}" name="action" value="private" aria-pressed="${!shared}">My events</button>
          <button class="button ${shared ? 'tinted' : ''}" name="action" value="shared" aria-pressed="${shared}">Staff events</button></div>` : ''}
        <p>${shared ? 'Events in this list are shared with FieldDesk admins.' : 'Sign in on another device to open your cloud events.'}</p>
        ${event ? `<button class="${primary}" name="action" value="save">Save ${escapeHTML(event.name)} to cloud</button>` : ''}
        ${rows ? `<ul class="cloud-entries">${rows}</ul>` : '<p>No cloud events yet.</p>'}
        <div class="actions"><button class="button ghost" name="action" value="signout">Sign out</button></div>
      </form>`);
    onSubmit(body, async data => {
      const action = data.get('action');
      if (action === 'signout') { await auth.signOut(account); if (current(id)) sessionForm(false, id); return; }
      if (action === 'private' || action === 'shared') { await workspace(id, action === 'shared'); return; }
      if (action === 'save') {
        const bytes = new TextEncoder().encode(eventPayload(event));
        if (bytes.byteLength > maxBytes) throw new Error('This event is too large for cloud storage. Export an event backup to save this copy.');
        const ref = db.doc(collection, event.id);
        const revision = await db.runTransaction(events, async transaction => {
          const previous = await transaction.get(ref);
          const latest = previous.exists() ? previous.get('revision') : 0;
          if (latest !== (revisions[ref.path] ?? 0)) {
            throw new Error('A newer cloud copy exists. Export your local changes before opening that copy.');
          }
          transaction.set(ref, { name: event.name, payload: db.Bytes.fromUint8Array(bytes), revision: latest + 1, updatedAt: db.serverTimestamp() });
          return latest + 1;
        });
        remember(ref.path, revision);
        notify('Event saved to the cloud');
        if (current(id)) await workspace(id, shared);
        return;
      }
      const ref = db.doc(collection, action);
      const saved = await db.getDocFromServer(ref);
      if (!saved.exists()) throw new Error('That cloud event is no longer available.');
      const restored = readBackup(new TextDecoder().decode(saved.get('payload').toUint8Array()));
      if (restored.id !== saved.id) throw new Error('This cloud event has an invalid ID.');
      if (current(id) && restoreEvent(restored)) { remember(ref.path, saved.get('revision')); dialog.close(); }
    });
  }

  async function statistics(id) {
    const { db, visits, metrics } = sdk;
    if (!metrics) { show('Admin panel', '<p>Visit tracking is disabled on this deployment.</p>'); return; }
    const now = Date.now();
    const days = await Promise.all(Array.from({ length: 7 }, async (_, index) => {
      const date = new Date(now - index * 86_400_000);
      const ref = db.doc(visits, 'fielddeskVisits', date.toISOString().slice(0, 10));
      const day = await db.getDocFromServer(ref);
      return { label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }), visits: day.get('visits') ?? 0 };
    }));
    if (!current(id)) return;
    const total = days.reduce((sum, day) => sum + day.visits, 0);
    show('Admin panel', `<dl class="visit-totals"><div><dt>Today (UTC)</dt><dd>${days[0].visits.toLocaleString()}</dd></div>
      <div><dt>Last 7 days</dt><dd>${total.toLocaleString()}</dd></div></dl>
      <table class="data-table visit-table"><thead><tr><th scope="col">Date (UTC)</th><th scope="col">Visits</th></tr></thead>
      <tbody>${days.map(day => `<tr><th scope="row">${escapeHTML(day.label)}</th><td>${day.visits.toLocaleString()}</td></tr>`).join('')}</tbody></table>`);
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
  return { open };
}
