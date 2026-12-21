import { authForm, cloudError } from './cloud.mjs';
import { download } from './storage.mjs';
import { escapeHTML as text } from './ui.mjs';
import { displayCode, invitationTools, inviteCode, inviteLink } from './invitations.mjs';

const control = (label, action, id = '', style = '') =>
  `<button type="button" class="button ${style}" data-account-action="${action}" data-id="${text(id)}">${text(label)}</button>`;

export function accountPage(root, { cloud, openCompetition, openJoin, currentCompetition, canLeaveScore }) {
  const invitations = invitationTools(cloud);
  let mode;
  let managed;
  let management;
  let watching;
  let stopWatching;
  let working = false;
  let loginMode = 'signin';
  let authEmail = '';
  let autoInvite;
  let joinKey;
  let joinStatus;
  let stopJoin;
  let qrModule;
  let qrImage;
  let lastVerificationCheck = 0;
  const joining = () => location.pathname.replace(/\/$/, '') === '/join';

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

  function stopSharing() {
    stopWatching?.();
    stopWatching = undefined;
    watching = undefined;
    management = undefined;
  }

  function stopJoining() {
    stopJoin?.();
    stopJoin = undefined;
    joinKey = undefined;
    joinStatus = undefined;
  }

  function stop() {
    stopSharing();
    stopJoining();
    autoInvite = undefined;
  }

  function manage(id) {
    stopSharing();
    autoInvite = undefined;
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
      stopSharing();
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
    if (own && view.verified && autoInvite === id && management?.codes && !working) {
      autoInvite = undefined;
      if (!code) queueMicrotask(() => { if (managed === id && panel()) void perform(() => invitations.createCode(id)); });
    }
    const link = code && inviteLink(code.id, location.origin);
    const codePanel = !view.verified ? '<p class="account-note">Sign in and verify your email to invite editors.</p>'
      : !own ? '<p class="account-note">This competition needs to sync before you can invite editors.</p>'
        : `<div class="account-share">
      ${management?.error ? `<p class="form-error">${text(management.error)}</p>`
        : !management ? '<p class="account-note">Loading sharing controls…</p>'
          : code ? `<div class="invite-share">
            <img data-invite-qr="${text(link)}" width="156" height="156" alt="Scan to open the competition invite" hidden>
            <div class="invite-share-details"><p>Send the link or have someone scan the QR code. Their request will appear here.</p>
            ${control('Copy invite link', 'copy-link', '', 'primary')}
            <input class="invite-link-input" data-invite-link readonly aria-label="Competition invite link" value="${text(link)}" hidden>
            <p class="account-note">Code <code>${text(displayCode(code.id))}</code></p>
            ${control('Disable invite', 'disable-code', '', 'ghost')}</div></div>`
          : `<p class="account-note">Anyone you invite can request to edit this competition.</p>
          ${control('Create invite', 'create-code', '', 'primary')}`}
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

  function renderAuth() {
    const region = find('[data-account-auth]');
    if (!region) return;
    const other = loginMode === 'signin' ? `${control('Create an account', 'auth-mode', 'create', 'ghost')}
      ${control('Forgot password?', 'auth-mode', 'reset', 'ghost')}` : control('Back to sign in', 'auth-mode', 'signin', 'ghost');
    setMarkup('[data-account-auth]', `${loginMode === 'signin' ? `${control('Continue with Google', 'google', '', 'primary')}
      <h2 class="account-email-heading">Or sign in with email</h2>` : `<h2>${loginMode === 'create' ? 'Create your account' : 'Reset your password'}</h2>`}
      ${authForm(loginMode)}<div class="actions auth-options">${other}</div>`);
    const email = region.querySelector('[name="email"]');
    if (email && authEmail && !email.value) email.value = authEmail;
  }

  function renderJoin(code, view) {
    if (!view.verified || !code) { stopJoining(); return; }
    const key = `${view.user.uid}:${code}`;
    if (joinKey !== key) {
      stopJoining();
      joinKey = key;
      stopJoin = invitations.watchRequest(code, result => {
        if (joinKey !== key) return;
        joinStatus = result;
        renderIfMounted();
      });
    }
    const competition = view.items.find(item => item.event.id === joinStatus?.eventId);
    const statuses = {
      new: `<p>The owner will review your request to edit this competition.</p>${control('Request access', 'join-request', code, 'primary')}`,
      pending: '<h2>Waiting for approval</h2><p>The owner received your request. This page will update when they respond.</p>',
      approved: `<h2>You’re approved</h2>${competition ? control('Open competition', 'open', competition.event.id, 'primary')
        : '<p>Look for the competition under Shared with you in Account.</p>'}`,
      declined: '<h2>Request declined</h2><p>Ask the competition owner if you still need access.</p>',
      closed: '<h2>Invite unavailable</h2><p>Ask the competition owner for a new link.</p>',
      unavailable: `<p>Could not check this invite. Check your connection and try again.</p>${control('Try again', 'retry-join', '', 'ghost')}`,
    };
    const offline = '<p>Connect to the internet to check this invite.</p>';
    setMarkup('[data-join-status]', !navigator.onLine && joinStatus?.status !== 'approved' ? offline
      : statuses[joinStatus?.status] ?? '<p>Checking invite…</p>');
  }

  function renderQR() {
    const image = find('[data-invite-qr]');
    if (!image || image.src) return;
    const link = image.dataset.inviteQr;
    qrModule ??= import('/qrcode-2-0-4.mjs');
    void qrModule.then(({ default: qrcode }) => {
      if (!image.isConnected) return;
      if (qrImage?.link !== link) {
        const qr = qrcode(0, 'M');
        qr.addData(link);
        qr.make();
        qrImage = { link, src: qr.createDataURL(5, 20) };
      }
      image.src = qrImage.src;
      image.hidden = false;
    }).catch(() => { qrModule = undefined; });
  }

  function render() {
    const view = cloud.info();
    const isJoin = joining();
    const code = isJoin ? inviteCode(location.hash.slice(1)) : '';
    const next = view.user ? (view.verified ? 'signed-in' : 'verify') : view.starting ? 'loading' : view.available ? 'guest' : 'unavailable';
    const route = location.pathname + location.search + (isJoin ? location.hash : '');
    if (!panel() || mode !== next || panel().dataset.user !== (view.user?.uid ?? '') || panel().dataset.route !== route
      || panel().dataset.admin !== String(Boolean(view.admin))) {
      stopSharing();
      stopJoining();
      mode = next;
      if (mode === 'guest') { loginMode = 'signin'; authEmail = ''; }
      managed = new URLSearchParams(location.search).get('competition');
      const title = isJoin ? 'Join a competition' : view.user ? 'Your competitions' : 'Sign in to FieldDesk';
      const detail = isJoin ? (view.user ? view.user.email : 'Sign in to request editing access.')
        : view.user ? view.user.email : 'Save your teams, schedules, and scores on every device for free.';
      root.innerHTML = `<div class="account-page" data-user="${text(view.user?.uid)}" data-route="${text(route)}" data-admin="${Boolean(view.admin)}">
        <header class="account-heading"><div><h1>${title}</h1><p class="account-email">${text(detail)}</p></div>
          ${view.user && !isJoin ? '<p class="account-sync" data-account-sync role="status"></p>' : ''}</header>
        <p data-account-notice role="status" hidden></p>
        ${isJoin && !code ? '<p class="account-note">Open the full invite link or enter the code in Account.</p>'
          : next === 'guest' ? '<section class="account-login" aria-label="Sign in" data-account-auth></section>'
          : next === 'loading' ? '<p class="account-note" role="status">Checking your sign-in…</p>'
          : next === 'unavailable' ? `<p class="account-note">Sign-in is temporarily unavailable.</p>${control('Try again', 'restart', '', 'ghost')}`
          : next === 'verify' ? `<section class="account-login"><h2>Check your email</h2>
            <p>Open the verification link and come back here.</p>
            <div class="actions">${control('Check again', 'verify', '', 'primary')}${control('Resend email', 'resend', '', 'ghost')}</div></section>`
          : isJoin ? '<section class="account-login" data-join-status aria-live="polite"></section>' : ''}
        ${isJoin ? '<p class="join-back"><a href="/account" data-action="page" data-value="account">Go to Account</a></p>'
          : `<div class="account-layout">
            <section class="account-library"><div class="account-library-head">
              <div><h2>${view.verified ? 'Owned competitions' : 'On this device'}</h2>
              ${view.verified ? '<p class="account-capacity" data-account-capacity></p>' : ''}</div><div data-account-create></div>
            </div><section class="account-tools" data-account-tools hidden></section>
            <div data-account-library></div><div class="account-joined" data-account-joined></div></section>
            <aside class="account-side">${view.verified ? `
              <div data-account-retry hidden></div>
              <details class="account-join"><summary>Join a competition</summary>
                <form data-account-form="join"><label class="field">Invite link or code
                <input name="code" required maxlength="180" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX"></label>
                <button type="submit" class="button primary">Request access</button></form></details>` : ''}
              ${view.user ? control('Sign out', 'signout', '', 'ghost') : ''}
              ${view.admin ? '<details class="account-join"><summary>Staff competitions</summary><div data-account-staff></div></details>' : ''}
            </aside>
          </div>`}
      </div>`;
    }
    if (next === 'guest') renderAuth();
    if (isJoin) { renderJoin(code, view); return; }
    const status = find('[data-account-sync]');
    if (status && status.textContent !== view.status) status.textContent = view.status;
    const retry = find('[data-account-retry]');
    if (retry) {
      setMarkup('[data-account-retry]', view.canRetry ? control('Retry sync', 'retry') : '');
      retry.hidden = !view.canRetry;
    }
    library(view);
    const item = view.items.find(entry => entry.event.id === managed && (entry.kind === 'owned' || entry.issue));
    const tools = find('[data-account-tools]');
    if (item) {
      setMarkup('[data-account-tools]', sharing(item, view));
      renderQR();
    }
    tools.hidden = !item;
    find('.account-library').hidden = !view.user && !view.items.length;
    if (!item && watching) stopSharing();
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
      renderIfMounted();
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
      const code = inviteCode(data.get('code'), location.origin);
      if (!code) throw new Error('Enter a FieldDesk invite link or competition code.');
      openJoin(code);
      await invitations.requestAccess(code);
    }, event.submitter);
  });

  root.addEventListener('click', event => {
    const button = event.target.closest('[data-account-action]');
    if (!button || !panel()) return;
    const { accountAction: action, id } = button.dataset;
    if (action === 'open') { openCompetition(id); return; }
    if (action === 'manage') { manage(id); return; }
    if (action === 'auth-mode') {
      authEmail = find('[name="email"]')?.value ?? '';
      loginMode = id;
      announce('');
      renderAuth();
      find('[name="email"]')?.focus();
      return;
    }
    void perform(async () => {
      if (action === 'google') return cloud.signIn(new URLSearchParams('action=google'));
      if (action === 'restart') { await cloud.start(); return; }
      if (action === 'join-request') { await invitations.requestAccess(id); return; }
      if (action === 'retry-join') { stopJoining(); return; }
      if (action === 'verify' || action === 'resend') return cloud.verify(action === 'resend');
      if (action === 'signout') { if (canLeaveScore()) await cloud.signOut(); return; }
      if (action === 'open-staff') { if (canLeaveScore()) openCompetition(await cloud.openStaffCopy(id)); return; }
      if (action === 'save-staff') {
        await cloud.saveStaffCopy(currentCompetition());
        return 'Saved to Staff competitions.';
      }
      if (action === 'create-code') { await invitations.createCode(managed); return 'Invite created.'; }
      if (action === 'copy-link') {
        const input = find('[data-invite-link]');
        try { await navigator.clipboard.writeText(input.value); return 'Invite link copied.'; }
        catch {
          input.hidden = false;
          input.select();
          return 'Copy the selected link.';
        }
      }
      if (action === 'disable-code') {
        if (window.confirm('Disable the invite and close pending requests? Approved collaborators can still edit.')) {
          await invitations.disableCodes(management.codes);
          return 'Invite disabled.';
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
      if (action === 'retry') { cloud.retry(); return 'Retrying sync…'; }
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

  function checkVerification() {
    if (!panel() || mode !== 'verify' || document.hidden || working || Date.now() - lastVerificationCheck < 3000) return;
    lastVerificationCheck = Date.now();
    void cloud.verify(false, { quiet: true }).catch(() => {});
  }
  window.addEventListener('focus', checkVerification);
  document.addEventListener('visibilitychange', checkVerification);
  return { render, stop, refresh: renderIfMounted, prepareInvite(id) { autoInvite = id; renderIfMounted(); } };
}
