const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function inviteCode(input, origin = '') {
  let value = String(input ?? '').trim();
  if (value.includes('://')) {
    try {
      const url = new URL(value);
      if (url.origin !== origin || url.pathname.replace(/\/$/, '') !== '/join') return '';
      value = url.hash.slice(1);
    } catch { return ''; }
  }
  value = value.replace(/[\s-]/g, '').toUpperCase();
  if (/^[A-F0-9]{32}$/.test(value)) return value.toLowerCase();
  value = value.replaceAll('O', '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(value) ? value : '';
}

export const displayCode = code => code.length === 12 ? code.match(/.{4}/g).join('-') : code;
export const inviteLink = (code, origin) => new URL(`/join#${displayCode(code)}`, origin).href;

export function invitationTools(cloud) {
  const setup = () => {
    const { user } = cloud.session();
    const { db, events } = cloud.sdk();
    return { user, db, events, invitations: db.collection(events, 'fielddeskInvitations') };
  };
  const requestRef = (db, invite, uid) => db.doc(invite, 'requests', uid);
  const decisionRef = (db, invite, uid) => db.doc(invite, 'decisions', uid);
  const closedRef = (db, invite) => db.doc(invite, 'status', 'closed');

  async function requestAccess(code) {
    if (!navigator.onLine) throw new Error('Connect to the internet to send your request.');
    const { user, db, events, invitations } = setup();
    const invite = db.doc(invitations, code);
    const request = requestRef(db, invite, user.uid);
    const decision = decisionRef(db, invite, user.uid);
    try {
      await db.runTransaction(events, async tx => {
        const [receipt, pending] = await Promise.all([tx.get(decision), tx.get(request)]);
        if (!receipt.exists() && !pending.exists()) {
          tx.set(request, { email: user.email, createdAt: db.serverTimestamp() });
        }
      });
    } catch (error) {
      if (error.code === 'permission-denied') throw new Error('This invite is unavailable. Ask the owner for a new link.');
      throw error;
    }
  }

  function watchRequest(code, publish) {
    const { user, db, invitations } = setup();
    const invite = db.doc(invitations, code);
    let request;
    let decision;
    let closed = false;
    const confirmed = snapshot => !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites;
    const update = () => {
      if (decision?.status) publish(decision);
      else if (decision !== undefined && (closed || request !== undefined)) publish({ status: closed ? 'closed' : request });
    };
    const stopDecision = db.onSnapshot(decisionRef(db, invite, user.uid), { includeMetadataChanges: true }, snapshot => {
      if (!confirmed(snapshot)) return;
      decision = snapshot.data() ?? null;
      update();
    }, () => publish({ status: 'unavailable' }));
    const stopRequest = db.onSnapshot(requestRef(db, invite, user.uid), { includeMetadataChanges: true }, snapshot => {
      if (!confirmed(snapshot)) return;
      request = snapshot.exists() ? 'pending' : 'new';
      update();
    }, error => {
      request = error.code === 'permission-denied' ? 'closed' : 'unavailable';
      update();
    });
    const stopClosed = db.onSnapshot(closedRef(db, invite), { includeMetadataChanges: true }, snapshot => {
      if (!confirmed(snapshot) || !snapshot.exists()) return;
      closed = true;
      update();
    }, () => {});
    return () => { stopDecision(); stopRequest(); stopClosed(); };
  }

  function listen(eventId, send, fail) {
    const { user, db, invitations } = setup();
    const query = db.query(invitations, db.where('owner', '==', user.uid), db.where('eventId', '==', eventId), db.limit(100));
    let requests = [];
    const stop = db.onSnapshot(query, { includeMetadataChanges: true }, snapshot => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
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
    if (!navigator.onLine) throw new Error('Connect to the internet to create an invite.');
    const { user, db, invitations } = setup();
    const code = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => alphabet[byte & 31]).join('');
    await db.setDoc(db.doc(invitations, code), { owner: user.uid, eventId, createdAt: db.serverTimestamp() });
  }

  async function decide(eventId, request, approved) {
    const { user, db, events } = setup();
    await db.runTransaction(events, async tx => {
      const invite = request.ref.parent.parent;
      const [invitation, pending] = await Promise.all([tx.get(invite), tx.get(request.ref)]);
      if (invitation.get('owner') !== user.uid || invitation.get('eventId') !== eventId || !pending.exists()) {
        throw new Error('This request is no longer pending.');
      }
      if (approved) {
        const own = db.doc(events, 'fielddeskUsers', user.uid, 'events', eventId);
        const shared = db.doc(events, 'fielddeskCollaborations', eventId);
        const [previous, original] = await Promise.all([tx.get(shared), tx.get(own)]);
        const email = pending.get('email');
        if (previous.exists()) {
          if (previous.get('owner') !== user.uid) throw new Error('Only the competition owner can approve requests.');
          const members = previous.get('members');
          if (!members.includes(email)) {
            if (members.length >= 10) throw new Error('This competition already has nine collaborators.');
            tx.update(shared, { members: [...members, email], revision: previous.get('revision') + 1,
              updatedAt: db.serverTimestamp() });
          }
        } else {
          if (!original.exists()) throw new Error('Wait for the competition to finish syncing before approving.');
          tx.set(shared, { ...original.data(), owner: user.uid, members: [user.email, email], revision: 1,
            updatedAt: db.serverTimestamp() });
        }
      }
      tx.set(decisionRef(db, invite, request.id), { status: approved ? 'approved' : 'declined',
        eventId: approved ? eventId : null, decidedAt: db.serverTimestamp() });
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
      tx.update(ref, { members: members.filter(member => member !== email), revision: current.get('revision') + 1,
        updatedAt: db.serverTimestamp() });
    });
  }

  async function disableCodes(codes) {
    const { db, events } = setup();
    await Promise.all(codes.map(code => {
      const batch = db.writeBatch(events);
      batch.set(closedRef(db, code.ref), { closedAt: db.serverTimestamp() });
      batch.delete(code.ref);
      return batch.commit();
    }));
  }

  return { requestAccess, watchRequest, listen, createCode, decide, removeEditor, disableCodes };
}
