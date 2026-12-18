import { authForm, cloudError } from './cloud.mjs';
import { download } from './storage.mjs';
import { escapeHTML as text } from './ui.mjs';

const codeAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const displayCode = code => code.length === 12 ? code.match(/.{4}/g).join('-') : code;
const control = (label, action, id = '', style = '') =>
  `<button type="button" class="button ${style}" data-account-action="${action}" data-id="${text(id)}">${text(label)}</button>`;

function invitationTools(cloud) {
  const setup = () => {
    const { user } = cloud.session();
    const { db, events } = cloud.sdk();
    return { user, db, events, invitations: db.collection(events, 'fielddeskInvitations') };
  };

  async function requestAccess(input) {
    const code = input.trim().replace(/[\s-]/g, '').toUpperCase();
    const legacy = /^[A-F0-9]{32}$/.test(code);
    if (!legacy && !/^[0-9A-HJKMNP-TV-Z]{12}$/.test(code)) throw new Error('Enter the competition code.');
    const { user, db, invitations } = setup();
    const invite = db.doc(invitations, legacy ? code.toLowerCase() : code);
    const request = db.doc(invite, 'requests', user.uid);
    if ((await db.getDocFromServer(request)).exists()) return;
    try { await db.setDoc(request, { email: user.email, createdAt: db.serverTimestamp() }); }
    catch (error) {
      if (error.code === 'permission-denied') throw new Error('This code is invalid or has been disabled.');
      throw error;
    }
  }

  function listen(eventId, send, fail) {
    const { user, db, invitations } = setup();
    const query = db.query(invitations, db.where('owner', '==', user.uid), db.where('eventId', '==', eventId), db.limit(100));
    let requests = [];
    const stop = db.onSnapshot(query, snapshot => {
      requests.forEach(unsubscribe => unsubscribe());
      const codes = snapshot.docs;
      const waiting = new Map();
      const publish = () => send({ codes, requests: [...waiting.values()].flat() });
      requests = codes.map(code => db.onSnapshot(db.query(db.collection(code.ref, 'requests'), db.limit(100)), pending => {
        waiting.set(code.id, pending.docs);
        publish();
      }, fail));
      publish();
    }, fail);
    return () => { stop(); requests.forEach(unsubscribe => unsubscribe()); };
  }

  async function createCode(eventId) {
    const { user, db, invitations } = setup();
    const code = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => codeAlphabet[byte & 31]).join('');
    await db.setDoc(db.doc(invitations, code), { owner: user.uid, eventId, createdAt: db.serverTimestamp() });
  }

  async function decide(eventId, request, approved) {
    const { user, db, events } = setup();
    if (!approved) { await db.deleteDoc(request.ref); return; }
    await db.runTransaction(events, async tx => {
      const own = db.doc(events, 'fielddeskUsers', user.uid, 'events', eventId);
      const shared = db.doc(events, 'fielddeskCollaborations', eventId);
      const [invitation, pending, previous, original] = await Promise.all([
        tx.get(request.ref.parent.parent), tx.get(request.ref), tx.get(shared), tx.get(own),
      ]);
      if (invitation.get('owner') !== user.uid || invitation.get('eventId') !== eventId || !pending.exists()) {
        throw new Error('This request is no longer pending.');
      }
      const email = pending.get('email');
      if (previous.exists()) {
        if (previous.get('owner') !== user.uid) throw new Error('Only the competition owner can approve requests.');
        const members = previous.get('members');
        if (!members.includes(email)) {
          if (members.length >= 10) throw new Error('This competition already has nine collaborators.');
          tx.update(shared, { members: [...members, email], revision: previous.get('revision') + 1, updatedAt: db.serverTimestamp() });
        }
      } else {
        if (!original.exists()) throw new Error('Wait for the competition to finish syncing before approving.');
        tx.set(shared, { ...original.data(), owner: user.uid, members: [user.email, email], revision: 1, updatedAt: db.serverTimestamp() });
      }
      tx.delete(request.ref);
    });
  }

  async function removeEditor(eventId, email) {
    const { user, db, events } = setup();
    const ref = db.doc(events, 'fielddeskCollaborations', eventId);
    await db.runTransaction(events, async tx => {
      const current = await tx.get(ref);
      if (current.get('owner') !== user.uid) throw new Error('Only the owner can remove access.');
      const members = current.get('members');
      tx.update(ref, { members: members.filter(member => member !== email), revision: current.get('revision') + 1, updatedAt: db.serverTimestamp() });
    });
  }

  async function disableCodes(codes) {
    const { db, events } = setup();
    const batch = db.writeBatch(events);
    for (const code of codes) batch.delete(code.ref);
    await batch.commit();
  }

  return { requestAccess, listen, createCode, decide, removeEditor, disableCodes };
}

export function accountPage(root, { cloud, openCompetition, currentCompetition, canLeaveScore }) {
  const invitations = invitationTools(cloud);
  let mode;
  let managed;
  let management;
  let watching;
  let stopWatching;
  let working = false;

  const panel = () => root.querySelector('.account-page');
  const find = selector => panel()?.querySelector(selector);

  function announce(message, problem = false) {
    const notice = find('[data-account-notice]');
    if (!notice) return;
    notice.textContent = message;
    notice.classList.toggle('form-error', problem);
    notice.hidden = !message;
  }

  function setMarkup(selector, html) {
    const container = find(selector);
    if (!container || container.accountMarkup === html) return;
    const focused = container.contains(document.activeElement) ? document.activeElement.dataset : null;
    container.accountMarkup = html;
    container.innerHTML = html;
    if (focused?.accountAction) {
      [...container.querySelectorAll('[data-account-action]')].find(node =>
        node.dataset.accountAction === focused.accountAction && node.dataset.id === focused.id)?.focus({ preventScroll: true });
    }
  }

  function stop() {
    stopWatching?.();
    stopWatching = undefined;
    watching = undefined;
    management = undefined;
  }

  function manage(id) {
    stop();
    managed = managed === id ? null : id;
    render();
    if (managed) find('[data-account-tools]')?.querySelector('h3')?.focus();
  }

  function row({ event, shared, issue, kind }) {
    const message = issue?.text ?? (shared && kind === 'owned' ? 'Shared with collaborators' : '');
    return `<li class="account-row">
      <button type="button" class="account-event-name" data-account-action="open" data-id="${text(event.id)}">${text(event.name)}</button>
      ${message ? `<span class="account-row-note">${text(message)}</span>` : ''}
      ${kind === 'owned' || issue ? control(managed === event.id ? 'Close' : 'Manage', 'manage', event.id, 'ghost') : ''}
    </li>`;
  }

  function library(view) {
    const owned = view.items.filter(item => item.kind === 'owned');
    const joined = view.items.filter(item => item.kind === 'joined');
    const count = view.admin ? 'Unlimited competitions' : `${Math.min(view.count, view.limit)} of ${view.limit} competition spaces used`;
    const full = !view.admin && view.count >= view.limit;
    setMarkup('[data-account-capacity]', `<span>${text(count)}</span>
      ${view.admin ? '' : `<meter min="0" max="${view.limit}" value="${Math.min(view.count, view.limit)}" aria-label="Owned competitions"></meter>`}`);
    setMarkup('[data-account-create]', full ? '' : '<button class="button primary" type="button" data-action="new-event">New competition</button>');
    setMarkup('[data-account-library]', owned.length ? `<ul class="account-list">${owned.map(row).join('')}</ul>`
      : `<p class="account-empty">${view.verified && !view.ready ? 'Loading your competitions…' : 'No competitions yet.'}</p>`);
    setMarkup('[data-account-joined]', joined.length ? `<h2>Shared with you</h2><ul class="account-list">${joined.map(row).join('')}</ul>` : '');
    if (view.admin) {
      setMarkup('[data-account-staff]', `<p class="account-note">Competitions shared with FieldDesk admins.</p>
        ${view.staff.length ? `<ul class="account-list">${view.staff.map(doc => `<li>${control(doc.get('name'), 'open-staff', doc.id, 'ghost')}</li>`).join('')}</ul>` : '<p>No staff competitions yet.</p>'}
        ${currentCompetition() ? control('Save current competition to Staff', 'save-staff') : ''}`);
    }
  }

  function sharing(item, view) {
    const id = item.event.id;
    const cloudSession = cloud.session();
    const own = cloudSession?.own?.find(doc => doc.id === id);
    const shared = cloudSession?.shares?.find(doc => doc.id === id && doc.get('owner') === view.user?.uid);
    if (own && view.verified && watching !== id) {
      stop();
      watching = id;
      stopWatching = invitations.listen(id, data => { management = data; render(); }, error => {
        management = { error: cloudError(error) };
        render();
      });
    }
    const editors = shared?.get('members').filter(email => email !== view.user.email) ?? [];
    const code = management?.codes?.[0];
    const codes = management?.codes ?? [];
    const requests = management?.requests ?? [];
    const codePanel = !own || !view.verified ? '' : `<div class="account-share">
      <p class="account-note">Give someone a code, then approve their request here.</p>
      ${management?.error ? `<p class="form-error">${text(management.error)}</p>`
    : !management ? '<p class="account-note">Loading sharing controls…</p>'
      : code ? `<div class="account-code"><code>${text(displayCode(code.id))}</code>${control('Copy code', 'copy')}</div>
        ${control(codes.length > 1 ? 'Disable codes' : 'Disable code', 'disable-code', '', 'ghost')}`
        : control('Create join code', 'create-code', '', 'tinted')}
      ${requests.length ? `<h4>Join requests</h4><ul class="account-people">${requests.map(request =>
        `<li><span>${text(request.get('email'))}</span><div class="actions">
          ${control('Approve', 'approve', request.ref.path, 'tinted')}${control('Decline', 'decline', request.ref.path, 'ghost')}</div></li>`).join('')}</ul>` : ''}
      ${editors.length ? `<h4>Can edit</h4><ul class="account-people">${editors.map(email =>
        `<li><span>${text(email)}</span>${control('Remove', 'remove-editor', email, 'ghost')}</li>`).join('')}</ul>` : ''}
    </div>`;
    const conflict = item.issue?.kind === 'conflict';
    const canDelete = item.kind === 'owned' || item.issue?.kind === 'removed';
    return `<div class="account-library-head"><h3 tabindex="-1">Manage ${text(item.event.name)}</h3>${control('Close', 'manage', id, 'ghost')}</div>${codePanel}
      ${conflict ? '<p class="account-note">Download your local changes before loading the latest cloud copy.</p>' : ''}
      <div class="actions">
        ${control('Download backup', 'backup', id, 'ghost')}
        ${conflict ? control('Load cloud copy', 'use-cloud', id) : ''}
        ${item.issue?.kind === 'retry' ? control('Retry sync', 'retry') : ''}
        ${canDelete ? control(own ? 'Delete competition' : 'Remove from device', 'delete', id, 'danger ghost') : ''}
      </div>`;
  }

  function render() {
    const view = cloud.info();
    const next = view.user ? (view.verified ? 'signed-in' : 'verify') : view.starting ? 'loading' : view.available ? 'guest' : 'unavailable';
    if (!panel() || mode !== next || panel().dataset.user !== (view.user?.uid ?? '')
      || panel().dataset.route !== location.search) {
      stop();
      mode = next;
      managed = new URLSearchParams(location.search).get('competition');
      root.innerHTML = `<div class="account-page" data-user="${text(view.user?.uid)}" data-route="${text(location.search)}">
        ${view.user ? `<header class="account-heading"><div><h1>Your competitions</h1>
          <p class="account-email">${text(view.user.email)}</p></div>
          <p class="account-sync" data-account-sync role="status"></p></header>` :
    `<header class="account-heading"><div><h1>Take your competitions with you</h1>
      <p>Sign in free to save your teams, schedules, and scores on every device.</p></div></header>`}
        ${next === 'loading' ? '<p class="account-note" role="status">Checking your sign-in…</p>' : ''}
        ${next === 'guest' ? `<section class="account-login" aria-label="Sign in">
          ${control('Continue with Google', 'google', '', 'primary')}
          <details><summary>Use email and password</summary>${authForm()}</details>
          <p class="account-note">Own up to three competitions. Shared competitions don’t use a space.</p>
        </section>` : ''}
        ${next === 'unavailable' ? `<p class="account-note">Sign-in is temporarily unavailable.</p>${control('Try again', 'restart', '', 'ghost')}` : ''}
        ${next === 'verify' ? `<section class="account-login"><p>Verify your email to sync and share competitions.</p>
          <div class="actions">${control('I verified my email', 'verify', '', 'primary')}${control('Resend link', 'resend', '', 'ghost')}</div></section>` : ''}
        <p data-account-notice role="status" hidden></p>
        <div class="account-layout">
          <section class="account-library"><div class="account-library-head">
            <div><h2>${view.verified ? 'Owned competitions' : 'On this device'}</h2>
            ${view.verified ? '<p class="account-capacity" data-account-capacity></p>' : ''}</div><div data-account-create></div>
          </div><section class="account-tools" data-account-tools hidden></section>
          <div data-account-library></div>
          <div class="account-joined" data-account-joined></div></section>
          <aside class="account-side">${view.verified ? `
            <details class="account-join"><summary>Join with a code</summary>
              <form data-account-form="join"><label class="field">Competition code<input name="code" required maxlength="40" autocomplete="off" spellcheck="false" autocapitalize="characters" placeholder="XXXX-XXXX-XXXX"></label>
              <button type="submit" class="button primary">Request access</button></form></details>` : ''}
            ${view.user ? control('Sign out', 'signout', '', 'ghost') : ''}
            ${view.admin ? '<details class="account-join"><summary>Staff competitions</summary><div data-account-staff></div></details>' : ''}
          </aside>
        </div></div>`;
    }
    const status = find('[data-account-sync]');
    if (status && status.textContent !== view.status) status.textContent = view.status;
    library(view);
    const item = view.items.find(entry => entry.event.id === managed && (entry.kind === 'owned' || entry.issue));
    const tools = find('[data-account-tools]');
    if (item) setMarkup('[data-account-tools]', sharing(item, view));
    tools.hidden = !item;
    find('.account-library').hidden = !view.user && !view.items.length;
    if (!item && watching) stop();
  }

  async function perform(task, button) {
    if (working) return;
    working = true;
    if (button) button.disabled = true;
    announce('');
    try {
      const message = await task();
      renderIfMounted();
      if (message) announce(message);
    } catch (error) { announce(cloudError(error), true); }
    finally {
      working = false;
      if (button) button.disabled = false;
    }
  }

  const renderIfMounted = () => { if (panel()) render(); };
  root.addEventListener('submit', event => {
    const form = event.target;
    const kind = form.dataset.accountForm;
    if (!kind) return;
    event.preventDefault();
    const data = new FormData(form, event.submitter);
    void perform(async () => {
      if (kind === 'auth') return cloud.signIn(data);
      await invitations.requestAccess(String(data.get('code')));
      form.reset();
      return 'Request sent. The competition will appear here once the owner approves.';
    }, event.submitter);
  });

  root.addEventListener('click', event => {
    const button = event.target.closest('[data-account-action]');
    if (!button || !panel()) return;
    const { accountAction: action, id } = button.dataset;
    if (action === 'open') { openCompetition(id); return; }
    if (action === 'manage') { manage(id); return; }
    void perform(async () => {
      if (action === 'google') return cloud.signIn(new URLSearchParams('action=google'));
      if (action === 'restart') { await cloud.start(); return; }
      if (action === 'verify' || action === 'resend') return cloud.verify(action === 'resend');
      if (action === 'signout') { if (canLeaveScore()) await cloud.signOut(); return; }
      if (action === 'open-staff') { if (canLeaveScore()) openCompetition(await cloud.openStaffCopy(id)); return; }
      if (action === 'save-staff') {
        await cloud.saveStaffCopy(currentCompetition());
        return 'Saved to Staff competitions.';
      }
      if (action === 'create-code') { await invitations.createCode(managed); return 'Join code created.'; }
      if (action === 'copy') {
        const code = find('.account-code code');
        try { await navigator.clipboard.writeText(code.textContent); return 'Code copied.'; }
        catch {
          const selection = window.getSelection();
          selection.selectAllChildren(code);
          return 'Copy the selected code.';
        }
      }
      if (action === 'disable-code') {
        if (window.confirm('Disable these codes and their pending requests? Approved collaborators can still edit.')) {
          await invitations.disableCodes(management.codes);
          return 'Codes disabled.';
        }
        return;
      }
      if (action === 'approve' || action === 'decline') {
        const request = management.requests.find(entry => entry.ref.path === id);
        if (!request) throw new Error('This request is no longer pending.');
        await invitations.decide(managed, request, action === 'approve');
        return action === 'approve' ? 'Collaborator approved.' : 'Request declined.';
      }
      if (action === 'remove-editor') {
        if (window.confirm(`Remove ${id} from this competition?`)) await invitations.removeEditor(managed, id);
        return;
      }
      if (action === 'retry') { cloud.wake(0); return 'Retrying sync…'; }
      const item = cloud.info().items.find(entry => entry.event.id === id);
      if (!item) return;
      if (action === 'backup') {
        download('fielddesk-competition.json', 'application/json', JSON.stringify({ format: 'fielddesk-event', version: 1, event: item.event }, null, 2));
      } else if (action === 'use-cloud' && window.confirm('Replace this device’s changes with the latest cloud copy?')) {
        await cloud.useCloudCopy(id);
        return 'Cloud copy loaded.';
      } else if (action === 'delete' && window.confirm(`Remove “${item.event.name}”? A competition deleted from your account is removed for collaborators too.`)) {
        await cloud.remove(id);
        managed = null;
        return 'Competition removed.';
      }
    }, button);
  });

  return { render, stop, refresh: renderIfMounted };
}
