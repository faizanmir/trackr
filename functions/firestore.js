import {FieldPath, FieldValue} from 'firebase-admin/firestore';

// Firestore adapters. OAuth state lives in top-level mcp_* collections, which firestore.rules closes to every client;
// only this function (Admin SDK) can read them. Tracker data is read from users/{uid}, the same documents the app uses.

// Timestamps (updatedAt) are bookkeeping, not tracker data.
function clean(doc) {
  const {updatedAt, ...rest} = doc;
  return rest;
}

// A document's update time as text, e.g. "1766300000.123456789"; it changes on every write.
const revisionOf = snap => `${snap.updateTime.seconds}.${String(snap.updateTime.nanoseconds).padStart(9, '0')}`;

export function oauthStore(db) {
  const ref = (kind, id) => db.collection('mcp_' + kind).doc(id);
  return {
    async get(kind, id) { const s = await ref(kind, id).get(); return s.exists ? s.data() : null; },
    put(kind, id, value) { return ref(kind, id).set(value); },
    // Read-and-delete in one transaction, so a code or refresh token can be used only once.
    take(kind, id) {
      return db.runTransaction(async tx => {
        const s = await tx.get(ref(kind, id));
        if (!s.exists) return null;
        tx.delete(ref(kind, id));
        return s.data();
      });
    },
  };
}

export function trackerData(db) {
  const user = uid => db.collection('users').doc(uid);
  async function all(uid, col) {
    const q = await user(uid).collection(col).get();
    return Object.fromEntries(q.docs.map(d => [d.id, clean(d.data())]));
  }
  return {
    programs: uid => all(uid, 'programs'),
    sessions: uid => all(uid, 'sessions'),
    weeks: uid => all(uid, 'weeks'),
    // The lifter's profile at settings/profile, the document the app edits; {} when there is none yet.
    async profile(uid) { const s = await user(uid).collection('settings').doc('profile').get(); return s.exists ? clean(s.data()) : {}; },
    // Merges a profile fragment: fields not in it are kept, nested maxes included.
    saveProfile(uid, fragment) {
      return user(uid).collection('settings').doc('profile').set({...fragment, updatedAt: FieldValue.serverTimestamp()}, {merge: true});
    },
    // One program and its revision, or null. The revision is the document's update time, exact to the nanosecond.
    async program(uid, id) {
      const s = await user(uid).collection('programs').doc(id).get();
      return s.exists ? {program: clean(s.data()), revision: revisionOf(s)} : null;
    },
    // Changes a stored program in one transaction: edit(program, logs) returns {program} or {errors}; logs are the
    // block's sessions by day key, read in the same transaction. Nothing is written when the program is missing, its
    // revision is no longer the one given, or edit refuses. The old version goes to program_history, as with saveProgram.
    editProgram(uid, id, revision, edit, savedAt) {
      const ref = user(uid).collection('programs').doc(id);
      return db.runTransaction(async tx => {
        const cur = await tx.get(ref);
        if (!cur.exists) return {status: 'missing'};
        if (revisionOf(cur) !== revision) return {status: 'stale', revision: revisionOf(cur)};
        const r = edit(clean(cur.data()), await blockLogs(tx, uid, id));
        if (r.errors) return {status: 'refused', errors: r.errors};
        const versionId = archive(tx, uid, id, cur.data(), savedAt);
        tx.set(ref, {...r.program, updatedAt: FieldValue.serverTimestamp()});
        return {status: 'saved', versionId, program: r.program};
      });
    },
    // Writes a program; the version it replaces is first copied to program_history, in the same transaction.
    // check(logs) is given the block's sessions by day key, read in that transaction; any problem it returns stops the
    // write and comes back as errors.
    saveProgram(uid, id, program, savedAt, check = () => []) {
      const ref = user(uid).collection('programs').doc(id);
      return db.runTransaction(async tx => {
        const cur = await tx.get(ref);
        const errors = check(await blockLogs(tx, uid, id));
        if (errors.length) return {errors, versionId: null, replaced: false};
        const versionId = cur.exists ? archive(tx, uid, id, cur.data(), savedAt) : null;
        tx.set(ref, {...program, updatedAt: FieldValue.serverTimestamp()});
        return {versionId, replaced: cur.exists};
      });
    },
    // Deletes a program after copying it to program_history.
    deleteProgram(uid, id, savedAt) {
      const ref = user(uid).collection('programs').doc(id);
      return db.runTransaction(async tx => {
        const cur = await tx.get(ref);
        if (!cur.exists) return {versionId: null, existed: false};
        const versionId = archive(tx, uid, id, cur.data(), savedAt);
        tx.delete(ref);
        return {versionId, existed: true};
      });
    },
    async versions(uid, id) {
      const q = await user(uid).collection('program_history').where('programId', '==', id).get();
      return q.docs.map(d => ({versionId: d.id, savedAt: d.get('savedAt'), name: d.get('program.name')})).sort((a, b) => b.savedAt - a.savedAt);
    },
    async version(uid, versionId) {
      const s = await user(uid).collection('program_history').doc(versionId).get();
      return s.exists ? {programId: s.get('programId'), program: s.get('program')} : null;
    },
  };
  // One block's session documents ("{id}~w1-mon") by day key, read in a transaction.
  async function blockLogs(tx, uid, id) {
    const sessions = user(uid).collection('sessions');
    const q = await tx.get(sessions.where(FieldPath.documentId(), '>=', id + '~').where(FieldPath.documentId(), '<', id + '~\uf8ff'));
    return Object.fromEntries(q.docs.map(d => [d.id.slice(id.length + 1), clean(d.data())]));
  }
  function archive(tx, uid, id, program, savedAt) {
    const versionId = `${id}~${savedAt}`;
    tx.set(user(uid).collection('program_history').doc(versionId), {programId: id, savedAt, program: clean(program)});
    return versionId;
  }
}
