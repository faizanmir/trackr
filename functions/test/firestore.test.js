// The tracker data adapter against an in-memory Firestore with the few calls it uses: documents, transactions and
// update times that change on every write.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackerData} from '../firestore.js';

function fakeDb() {
  const docs = new Map();
  let writes = 0;
  const write = (path, value) => docs.set(path, {value, time: {seconds: 1766300000 + ++writes, nanoseconds: 42}});
  const snap = path => {
    const d = docs.get(path);
    return {exists: !!d, id: path.split('/').pop(), data: () => d && {...d.value}, get: f => d?.value[f], updateTime: d?.time};
  };
  const docRef = path => ({path, collection: name => colRef(`${path}/${name}`), get: async () => snap(path), set: async v => write(path, v)});
  const colRef = path => ({doc: id => docRef(`${path}/${id}`)});
  return {
    docs,
    collection: name => colRef(name),
    // Writes are held until the callback returns, as Firestore commits them together at the end.
    async runTransaction(fn) {
      const pending = [];
      const result = await fn({get: r => r.get(), set: (r, v) => pending.push(() => write(r.path, v)), delete: r => pending.push(() => docs.delete(r.path))});
      pending.forEach(w => w());
      return result;
    },
  };
}

const PLAN = {version: 2, name: 'Base', days: {'w1-mon': {type: 'train', items: []}}};
const setup = () => {
  const db = fakeDb();
  db.docs.set('users/u/programs/base', {value: {...PLAN, updatedAt: 'stamp'}, time: {seconds: 1766300000, nanoseconds: 7}});
  return {db, data: trackerData(db)};
};

test('program returns the stored plan without its timestamp, and a revision exact to the nanosecond', async () => {
  const {data} = setup();
  assert.deepEqual(await data.program('u', 'base'), {program: PLAN, revision: '1766300000.000000007'});
  assert.equal(await data.program('u', 'missing'), null);
});

test('editProgram writes the edited plan, keeps the old one in history and changes the revision', async () => {
  const {db, data} = setup();
  const r = await data.editProgram('u', 'base', '1766300000.000000007', p => ({program: {...p, name: 'Peak'}}), 123);
  assert.deepEqual(r, {status: 'saved', versionId: 'base~123', program: {...PLAN, name: 'Peak'}});
  const now = await data.program('u', 'base');
  assert.equal(now.program.name, 'Peak');
  assert.notEqual(now.revision, '1766300000.000000007');
  assert.deepEqual(db.docs.get('users/u/program_history/base~123').value, {programId: 'base', savedAt: 123, program: PLAN});
});

test('editProgram writes nothing when the revision is no longer current, and gives the current one', async () => {
  const {db, data} = setup();
  let called = false;
  const r = await data.editProgram('u', 'base', '1766300000.000000006', p => { called = true; return {program: p}; }, 123);
  assert.deepEqual(r, {status: 'stale', revision: '1766300000.000000007'});
  assert.equal(called, false, 'the edit is not even tried on a plan Claude has not seen');
  assert.equal(db.docs.size, 1);
});

test('editProgram writes nothing for a missing program, or when the edit is refused', async () => {
  const {db, data} = setup();
  assert.deepEqual(await data.editProgram('u', 'nope', 'x', p => ({program: p}), 123), {status: 'missing'});
  assert.deepEqual(await data.editProgram('u', 'base', '1766300000.000000007', () => ({errors: ['op 1 (remove_day): no day "w9-mon"']}), 123),
    {status: 'refused', errors: ['op 1 (remove_day): no day "w9-mon"']});
  assert.equal(db.docs.size, 1);
  assert.equal((await data.program('u', 'base')).revision, '1766300000.000000007');
});
