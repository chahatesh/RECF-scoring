import { readBackup } from './storage.mjs';

const firebaseCDN = 'https://www.gstatic.com/firebasejs/13.5.1';
const ownerLimit = 3;
const pageSize = 100;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ownPath = (uid, id) => `fielddeskUsers/${uid}/events/${id}`;
const sharedPath = id => `fielddeskCollaborations/${id}`;
const quotaPath = uid => `fielddeskQuotas/${uid}`;
const isStaff = path => path?.startsWith('fielddeskSharedEvents/');
const backup = event => JSON.stringify({ format: 'fielddesk-event', version: 1, event });
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const hash = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
const sameRevision = (version, doc) => version?.path === doc.ref.path && version.revision === doc.get('revision');

export const adminRole = claims => claims.email_verified === true && claims.fielddeskAdmin === true;

export function cloudError(error) {
  const messages = {
    'permission-denied': 'This account does not have access.',
    'unavailable': 'Firebase is offline. Try again when you’re connected.',
    'auth/popup-blocked': 'Your browser blocked Google sign-in. Allow the popup or sign in with email below.',
    'auth/popup-closed-by-user': 'The Google window was closed. You can try again.',
    'auth/network-request-failed': 'Check your internet connection and try again.',
    'auth/account-exists-with-different-credential': 'Sign in with the method you used for this account before.',
    'auth/invalid-credential': 'Check your email and password and try again.',
    'auth/email-already-in-use': 'This email already has an account. Sign in or reset your password.',
    'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
    'auth/weak-password': 'Choose a password with at least 12 characters.',
  };
  return messages[error.code] ?? (error.code?.startsWith('auth/') ? 'Could not sign in. Try again.' : error.message);
}

export function authForm(mode = 'signin') {
  const admin = mode === 'admin';
  const action = admin ? 'signin' : mode;
  const create = action === 'create';
  const reset = action === 'reset';
  return `<form class="cloud-form" data-account-form="auth">
    <label class="field">Email<input name="email" type="email" autocomplete="username" required></label>
    ${reset ? '' : `<label class="field">Password<input name="password" type="password"
      autocomplete="${create ? 'new-password' : 'current-password'}" ${create ? 'minlength="12"' : ''} required></label>`}
    ${create ? '<p class="account-note">Use at least 12 characters.</p>' : ''}
    <div class="actions"><button class="button ${admin || action !== 'signin' ? 'primary' : ''}" name="action" value="${action}">
      ${create ? 'Create account' : reset ? 'Send reset link' : 'Sign in'}</button>
    ${admin ? '<button class="button ghost" name="action" value="reset" formnovalidate>Reset password</button>' : ''}</div>
  </form>`;
}

export async function handleAuth(auth, instance, data) {
  const action = data.get('action');
  const email = String(data.get('email') ?? '').trim();
  const password = String(data.get('password') ?? '');
  if (action === 'reset') {
    if (!email) throw new Error('Enter your email first.');
    try { await auth.sendPasswordResetEmail(instance, email); }
    catch (error) { if (error.code !== 'auth/user-not-found') throw error; }
    return 'If that email has an account, check your inbox for a reset link.';
  }
  if (action === 'create') {
    if (password.length < 12) throw new Error('Choose a password with at least 12 characters.');
    const { user } = await auth.createUserWithEmailAndPassword(instance, email, password);
    await auth.sendEmailVerification(user);
  } else if (action === 'google') {
    await auth.signInWithPopup(instance, new auth.GoogleAuthProvider());
  } else {
    await auth.signInWithEmailAndPassword(instance, email, password);
  }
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

// Page by document ID so score updates don't move a competition between listeners.
function watchPages(db, collection, filters, publish, fail) {
  const pages = [];
  const stop = index => pages.splice(index).forEach(page => page.unsubscribe());
  function listen(index, cursor) {
    const page = { docs: null, next: null };
    pages[index] = page;
    const query = db.query(collection, ...filters, db.orderBy(db.documentId()), db.limit(pageSize),
      ...(cursor ? [db.startAfter(cursor)] : []));
    page.unsubscribe = db.onSnapshot(query, { includeMetadataChanges: true }, snapshot => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      page.docs = snapshot.docs;
      const next = page.docs.length === pageSize ? page.docs.at(-1) : null;
      if ((next?.id ?? null) !== (page.next?.id ?? null)) {
        page.next = next;
        stop(index + 1);
        if (next) listen(index + 1, next);
      }
      if (pages.every(item => item.docs)) publish(pages.flatMap(item => item.docs));
    }, fail);
  }
  listen(0);
  return () => stop(0);
}

function version(doc, digest) {
  return { path: doc.ref.path, revision: doc.get('revision'), hash: digest };
}

function eventFrom(doc) {
  const event = readBackup(decoder.decode(doc.get('payload').toUint8Array()));
  if (event.id !== doc.id) throw new Error('This competition has an invalid ID.');
  return event;
}

function eventFields(db, event, revision) {
  const bytes = encoder.encode(backup(event));
  if (bytes.byteLength > 750_000) throw new Error('This competition is too large to sync. Download a backup to keep a copy.');
  return { name: event.name, payload: db.Bytes.fromUint8Array(bytes), revision, updatedAt: db.serverTimestamp() };
}

class RevisionChanged extends Error {}

export function cloudFeatures({ workspace, useWorkspace, canReplace, commit, refresh }) {
  let connection;
  let firebase;
  let active;
  let starting = true;
  let available = false;
  let timer;
  let visitRecorded = false;
  const seen = new Map();

  async function connect() {
    if (!connection) connection = (async () => {
      const response = await fetch('/api/firebase/config');
      if (!response.ok) throw new Error('Could not connect to Firebase.');
      const settings = await response.json();
      if (settings.metrics && !visitRecorded) {
        visitRecorded = true;
        void fetch('/api/firebase/visit', { method: 'POST', keepalive: true }).catch(() => {});
      }
      if (!settings.config) return null;
      firebase = await connectFirebase(settings);
      return firebase;
    })().catch(error => { connection = undefined; throw error; });
    return connection;
  }

  let observing = false;
  let startup;
  function start() {
    startup ??= (async () => {
      try {
        const sdk = await connect();
        available = Boolean(sdk);
        if (sdk && !observing) {
          observing = true;
          await setUser(sdk.account.currentUser);
          sdk.auth.onIdTokenChanged(sdk.account, user => { void setUser(user); });
        }
      } catch { startup = undefined; }
      finally { starting = false; refresh(); }
    })();
    return startup;
  }

  async function setUser(user) {
    let token = user && await user.getIdTokenResult().catch(() => null);
    if (user?.emailVerified && token && token.claims.email_verified !== true) {
      token = await user.getIdTokenResult(true).catch(() => null);
    }
    if (firebase.account.currentUser !== user) return;
    const session = active;
    // User.reload() can update the profile before Firestore receives a verified ID token.
    const verified = token ? token.claims.email_verified === true : Boolean(user && session?.user.uid === user.uid && session.verified);
    if (user && session?.user.uid === user.uid && session.verified === verified) {
      if (token) {
        const admin = adminRole(token.claims);
        if (session.admin !== admin || session.failed.size) {
          session.admin = admin;
          if (session.verified) watchLibrary(session);
        }
      }
      refresh();
      return;
    }
    if (!user && !active) return;
    active = user ? { user, verified, admin: token ? adminRole(token.claims) : false, stops: [], queue: Promise.resolve(),
      issues: new Map(), own: null, shares: null, staff: [], changes: 0, dirty: false, failed: new Set() } : null;
    session?.stops.forEach(stop => stop());
    clearTimeout(timer);
    seen.clear();
    if (session?.user.uid !== user?.uid) useWorkspace(user?.uid ?? '');
    if (active?.verified) watchLibrary(active);
    refresh();
  }

  function watchLibrary(session) {
    const { user } = session;
    const { db, events } = firebase;
    session.stops.splice(0).forEach(stop => stop());
    session.failed.clear();
    session.own = session.shares = null;
    session.staff = [];
    const generation = session.watchGeneration = (session.watchGeneration ?? 0) + 1;
    const current = () => active === session && session.watchGeneration === generation;
    const sources = [
      ['own', db.collection(events, 'fielddeskUsers', user.uid, 'events'), []],
      ['shares', db.collection(events, 'fielddeskCollaborations'), [db.where('members', 'array-contains', user.email)]],
    ];
    if (session.admin) sources.push(['staff', db.collection(events, 'fielddeskSharedEvents'), []]);
    for (const [key, collection, filters] of sources) {
      session.stops.push(watchPages(db, collection, filters, docs => {
        if (!current()) return;
        session[key] = docs;
        wake(0);
      }, () => {
        if (!current()) return;
        session.failed.add(key);
        refresh();
      }));
    }
  }

  const ready = session => Boolean(session?.own && session.shares && !session.failed.has('own') && !session.failed.has('shares'));
  function catalog(session, state) {
    const docs = new Map();
    for (const doc of session.own ?? []) {
      if (state.cloud[doc.id]?.path !== sharedPath(doc.id)) docs.set(doc.id, doc);
    }
    for (const doc of session.shares ?? []) docs.set(doc.id, doc);
    const staff = new Map(session.staff.map(doc => [doc.ref.path, doc]));
    for (const [id, base] of Object.entries(state.cloud)) {
      if (staff.has(base.path)) docs.set(id, staff.get(base.path));
    }
    return docs;
  }

  function run(session, job) {
    const next = session.queue.then(() => {
      if (session !== active) throw new Error('Your account changed. Try again.');
      return job();
    });
    session.queue = next.catch(() => {});
    return next;
  }

  async function write(session, event, path, revision) {
    const { db, events } = firebase;
    const ref = db.doc(events, path);
    await db.runTransaction(events, async tx => {
      const saved = await tx.get(ref);
      if ((saved.exists() ? saved.get('revision') : 0) !== revision) throw new RevisionChanged();
      if (!saved.exists() && path === ownPath(session.user.uid, event.id) && !session.admin) {
        const quota = db.doc(events, quotaPath(session.user.uid));
        const ids = (await tx.get(quota)).get('eventIds') ?? [];
        if (ids.length >= ownerLimit) throw new Error('Your account already has three competitions.');
        tx.set(quota, { eventIds: [...ids, event.id], changedId: event.id, updatedAt: db.serverTimestamp() });
      }
      tx.set(ref, { ...saved.data(), ...eventFields(db, { ...event, id: ref.id }, revision + 1) });
    });
    return ref.path;
  }

  function wake(delay = 450) {
    if (!active?.verified) return;
    clearTimeout(timer);
    const session = active;
    timer = setTimeout(() => { void run(session, () => synchronize(session)).catch(() => {}); }, delay);
  }

  function changed(event) {
    if (!active?.verified || !event) return;
    const serialized = backup(event);
    if (seen.get(event.id) === serialized) return;
    seen.set(event.id, serialized);
    active.changes++;
    active.dirty = true;
    refresh();
    wake();
  }

  async function synchronize(session) {
    if (!ready(session) || !navigator.onLine) { refresh(); return; }
    const state = workspace();
    const changes = session.changes;
    const docs = catalog(session, state);
    const local = new Map(state.events.map(event => [event.id, event]));
    const owned = new Set([...session.own.map(doc => doc.id), ...(session.creating?.keys() ?? [])]);
    const issues = new Map();
    let eventsChanged = false;
    let saved = false;
    // Put new cloud entries into the workspace before attempting to upload local entries.
    for (const id of new Set([...docs.keys(), ...local.keys()])) {
      if (active !== session || workspace() !== state) return;
      const doc = docs.get(id);
      const event = local.get(id);
      const base = state.cloud[id];
      const content = event && backup(event);
      const currentEvent = () => state.events.find(item => item.id === id);
      const currentLocally = () => active === session && workspace() === state
        && (currentEvent() ? backup(currentEvent()) : undefined) === content;
      try {
        const localHash = content && await hash(content);
        if (!currentLocally()) { wake(); continue; }
        if (doc) {
          session.creating?.delete(id);
          const revision = doc.get('revision');
          if (base?.path === doc.ref.path && base.revision > revision) continue;
          if (sameRevision(base, doc) && base.hash === localHash) continue;
          const remote = { ...eventFrom(doc), id };
          const remoteHash = await hash(backup(remote));
          if (!currentLocally()) { wake(); continue; }
          if (localHash === remoteHash || !event || (base?.hash && base.hash === localHash)) {
            if (localHash !== remoteHash) {
              if (event && !canReplace(id)) continue;
              if (event) state.events[state.events.indexOf(event)] = remote;
              else state.events.push(remote);
              eventsChanged = true;
            }
            state.cloud[id] = version(doc, remoteHash);
            seen.set(id, backup(remote));
            saved = true;
          } else if (sameRevision(base, doc) || (base?.hash && base.hash === remoteHash)) {
            const path = await write(session, JSON.parse(content).event, doc.ref.path, revision);
            if (active !== session || workspace() !== state) return;
            state.cloud[id] = { path, revision: revision + 1, hash: localHash };
            saved = true;
          } else {
            issues.set(id, { kind: 'conflict', text: 'Changes on two devices' });
          }
        } else if (base) {
          if (base.path === sharedPath(id) && owned.has(id)) continue;
          if (base.path === ownPath(session.user.uid, id) && base.revision === 1 && locallyWritten(session, id)) continue;
          if (isStaff(base.path)) continue;
          if (base.hash === localHash && canReplace(id)) {
            state.events = state.events.filter(item => item.id !== id);
            if (state.active === id) state.active = state.events.at(-1)?.id ?? null;
            delete state.cloud[id];
            seen.delete(id);
            eventsChanged = true;
          } else {
            issues.set(id, { kind: 'removed', text: 'Cloud access ended' });
          }
        } else if (!session.admin && owned.size >= ownerLimit) {
          issues.set(id, { kind: 'limit', text: 'On this device · account limit reached' });
        } else {
          const path = await write(session, JSON.parse(content).event, ownPath(session.user.uid, id), 0);
          if (active !== session || workspace() !== state) return;
          owned.add(id);
          rememberCreate(session, id);
          state.cloud[id] = { path, revision: 1, hash: localHash };
          saved = true;
        }
      } catch (error) {
        if (error instanceof RevisionChanged) {
          wake(800);
        } else {
          issues.set(id, { kind: 'retry', text: cloudError(error) || 'Could not save this competition.' });
          if (['aborted', 'unavailable', 'deadline-exceeded', 'failed-precondition'].includes(error.code)) wake(5000);
        }
      }
    }
    if (active !== session || workspace() !== state) return;
    session.issues = issues;
    session.dirty = session.changes !== changes;
    if (eventsChanged || saved) commit(eventsChanged);
    else refresh();
  }

  // The write acknowledgement can arrive before the collection listener.
  function locallyWritten(session, id) {
    const created = session.creating?.get(id);
    if (!created) return false;
    if (Date.now() - created < 10_000) return true;
    session.creating.delete(id);
    return false;
  }

  function rememberCreate(session, id) {
    session.creating ??= new Map();
    session.creating.set(id, Date.now());
  }

  function ownedCount(session = active) {
    const state = workspace();
    const owned = new Set((session?.own ?? []).map(doc => doc.id));
    const joined = new Set((session?.shares ?? []).filter(doc => doc.get('owner') !== session.user.uid).map(doc => doc.id));
    for (const event of state.events) {
      const path = state.cloud[event.id]?.path;
      if (!joined.has(event.id) && (!path || !session || path === ownPath(session.user.uid, event.id) || owned.has(event.id))) owned.add(event.id);
    }
    return owned.size;
  }

  async function createCompetition(event) {
    await start();
    const session = active;
    const state = workspace();
    if (!session?.admin && ownedCount() >= ownerLimit) {
      throw new Error('You can own up to three competitions. Open Account to manage them.');
    }
    if (!session?.verified || !navigator.onLine || !ready(session)) {
      state.events.push(event);
      return;
    }
    await run(session, async () => {
      const digest = await hash(backup(event));
      const path = await write(session, event, ownPath(session.user.uid, event.id), 0);
      if (active !== session || workspace() !== state) throw new Error('Your account changed. Open Account to find the new competition.');
      rememberCreate(session, event.id);
      state.cloud[event.id] = { path, revision: 1, hash: digest };
      state.events.push(event);
    });
  }

  function info() {
    const state = workspace();
    const session = active;
    const docs = session ? catalog(session, state) : new Map();
    const items = state.events.map(event => {
      const doc = docs.get(event.id);
      const path = state.cloud[event.id]?.path;
      const shared = doc?.get('owner');
      const kind = isStaff(path) ? 'staff' : (shared ? shared === session.user.uid ? 'owned' : 'joined'
        : path?.startsWith('fielddeskCollaborations/') && !doc && session && !session.own?.some(owned => owned.id === event.id) ? 'joined' : 'owned');
      const updated = doc?.get('updatedAt')?.toMillis() ?? event.created;
      return { event, kind, updated, shared: Boolean(shared), issue: session?.issues.get(event.id) };
    }).sort((a, b) => b.updated - a.updated);
    return { starting, available, user: session?.user, verified: session?.verified, admin: session?.admin,
      ready: ready(session), count: ownedCount(), limit: ownerLimit, items,
      staff: session?.staff ?? [],
      canRetry: Boolean(session?.failed.size),
      status: !session?.verified ? 'On this device' : !navigator.onLine ? 'Offline · changes saved here'
        : session.failed.size ? 'Sync paused' : !ready(session) || session.dirty ? 'Syncing…'
          : session.issues.size ? 'Some changes need attention' : 'Synced to your account' };
  }

  async function remove(id) {
    const session = active;
    const state = workspace();
    if (!canReplace(id)) throw new Error('Finish scoring this competition before removing it.');
    const base = state.cloud[id];
    if (session?.verified && (session.own?.some(doc => doc.id === id) || base?.path === ownPath(session.user.uid, id))) {
      const { db, events } = firebase;
      await run(session, () => db.runTransaction(events, async tx => {
        const own = db.doc(events, ownPath(session.user.uid, id));
        const shared = db.doc(events, sharedPath(id));
        const quota = db.doc(events, quotaPath(session.user.uid));
        const [saved, linked, slots] = await Promise.all([tx.get(own), tx.get(shared), tx.get(quota)]);
        if (!saved.exists()) return;
        const ids = slots.get('eventIds') ?? [];
        if (ids.includes(id)) tx.set(quota, { eventIds: ids.filter(entry => entry !== id), changedId: id, updatedAt: db.serverTimestamp() });
        if (linked.exists()) tx.delete(shared);
        tx.delete(own);
      }));
      // Do not resurrect a just-deleted row while the listener catches up.
      session.own = session.own?.filter(doc => doc.id !== id);
      session.shares = session.shares?.filter(doc => doc.id !== id);
    }
    if (workspace() !== state) return;
    state.events = state.events.filter(event => event.id !== id);
    delete state.cloud[id];
    seen.delete(id);
    session?.issues.delete(id);
    if (state.active === id) state.active = state.events.at(-1)?.id ?? null;
    for (const key of Object.keys(state.drafts)) if (key.includes(`:${id}:`)) delete state.drafts[key];
    commit(true);
    wake(0);
  }

  async function useCloudCopy(id) {
    if (!canReplace(id)) throw new Error('Finish scoring before opening the cloud copy.');
    const state = workspace();
    const session = active;
    const { db } = firebase;
    const ref = catalog(session, state).get(id)?.ref;
    if (!ref) throw new Error('The cloud copy is no longer available.');
    await run(session, async () => {
      const doc = await db.getDocFromServer(ref);
      const event = { ...eventFrom(doc), id };
      const content = backup(event);
      const digest = await hash(content);
      if (workspace() !== state || session !== active) return;
      const index = state.events.findIndex(entry => entry.id === id);
      state.events[index] = event;
      state.cloud[id] = version(doc, digest);
      session.issues.delete(id);
      seen.set(id, content);
      commit(true);
    });
  }

  async function saveStaffCopy(event) {
    const { db, events } = firebase;
    const ref = db.doc(db.collection(events, 'fielddeskSharedEvents'), crypto.randomUUID());
    await db.setDoc(ref, eventFields(db, { ...event, id: ref.id }, 1));
  }

  async function openStaffCopy(id) {
    const session = active;
    const doc = session.staff.find(entry => entry.id === id);
    if (!doc) throw new Error('This staff competition is no longer available.');
    const state = workspace();
    const existing = state.events.find(event => state.cloud[event.id]?.path === doc.ref.path);
    if (existing) return existing.id;
    const event = { ...eventFrom(doc), id: crypto.randomUUID() };
    const digest = await hash(backup(event));
    if (session !== active) throw new Error('Your account changed. Try again.');
    state.events.push(event);
    state.cloud[event.id] = version(doc, digest);
    commit(true);
    return event.id;
  }

  async function signIn(data) {
    const sdk = await connect();
    if (!sdk) throw new Error('Firebase is unavailable.');
    const message = await handleAuth(sdk.auth, sdk.account, data);
    if (!message) await setUser(sdk.account.currentUser);
    return message;
  }
  async function verify(resend, { quiet = false } = {}) {
    const { auth, account } = firebase;
    const user = account.currentUser;
    if (!user) return;
    if (resend) { await auth.sendEmailVerification(user); return 'Verification link sent.'; }
    await user.reload();
    if (account.currentUser !== user) return;
    if (!user.emailVerified) {
      if (quiet) return;
      throw new Error('Open the link in your email, then come back to FieldDesk.');
    }
    await user.getIdToken(true);
    if (account.currentUser === user) await setUser(user);
  }
  async function signOut() {
    const session = active;
    if (session?.dirty && ready(session) && navigator.onLine) {
      await Promise.race([run(session, () => synchronize(session)).catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 1500))]);
    }
    await firebase.auth.signOut(firebase.account);
    await setUser(null);
  }

  function retry() {
    if (active?.verified && active.failed.size) watchLibrary(active);
    wake(0);
    refresh();
  }

  addEventListener('online', () => { void start(); retry(); });
  addEventListener('offline', refresh);
  return { start, connect, changed, wake, info, createCompetition, remove, useCloudCopy, saveStaffCopy, openStaffCopy, signIn, verify, signOut,
    retry, signedIn: () => Boolean(active), session: () => active, sdk: () => firebase };
}
