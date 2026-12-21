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
  // A query on document id ranges, the only kind the adapter makes: where(FieldPath.documentId(), op, id).
  const query = (path, tests) => ({
    where: (field, op, value) => query(path, [...tests, id => op === '>=' ? id >= value : op === '<' ? id < value : false]),
    get: async () => ({docs: [...docs.keys()].filter(k => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/'))
      .map(k => snap(k)).filter(sn => tests.every(t => t(sn.id)))}),
  });
  const colRef = path => ({doc: id => docRef(`${path}/${id}`), where: (...a) => query(path, []).where(...a)});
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
const LOGS = {'base~w1-mon': {sets: {bench: {0: {done: true}}}, updatedAt: 'stamp'}, 'base~w2-mon': {notes: 'ok'},
  'basement~w1-mon': {notes: 'another block'}, 'w1-mon': {notes: 'unprefixed backup'}};
const setup = () => {
  const db = fakeDb();
  db.docs.set('users/u/programs/base', {value: {...PLAN, updatedAt: 'stamp'}, time: {seconds: 1766300000, nanoseconds: 7}});
  for (const [id, value] of Object.entries(LOGS)) db.docs.set(`users/u/sessions/${id}`, {value, time: {seconds: 1, nanoseconds: 0}});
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
  assert.equal(db.docs.size, 1 + Object.keys(LOGS).length);
});

test('editProgram writes nothing for a missing program, or when the edit is refused', async () => {
  const {db, data} = setup();
  assert.deepEqual(await data.editProgram('u', 'nope', 'x', p => ({program: p}), 123), {status: 'missing'});
  assert.deepEqual(await data.editProgram('u', 'base', '1766300000.000000007', () => ({errors: ['op 1 (remove_day): no day "w9-mon"']}), 123),
    {status: 'refused', errors: ['op 1 (remove_day): no day "w9-mon"']});
  assert.equal(db.docs.size, 1 + Object.keys(LOGS).length);
  assert.equal((await data.program('u', 'base')).revision, '1766300000.000000007');
});

test('the edit and the save check are given this block\'s logs by day key, without their timestamps', async () => {
  const {data} = setup();
  const seen = [];
  await data.editProgram('u', 'base', '1766300000.000000007', (p, logs) => { seen.push(logs); return {errors: ['stop']}; }, 1);
  await data.saveProgram('u', 'base', PLAN, 2, logs => { seen.push(logs); return []; });
  const expected = {'w1-mon': {sets: {bench: {0: {done: true}}}}, 'w2-mon': {notes: 'ok'}};
  assert.deepEqual(seen, [expected, expected]);
});

test('saveProgram writes nothing when the check finds problems, and returns them', async () => {
  const {db, data} = setup();
  const r = await data.saveProgram('u', 'base', {...PLAN, name: 'Peak'}, 3, () => ['w1-mon: exercise "bench" has logs']);
  assert.deepEqual(r, {errors: ['w1-mon: exercise "bench" has logs'], versionId: null, replaced: false});
  assert.equal((await data.program('u', 'base')).program.name, 'Base');
  assert.equal(db.docs.has('users/u/program_history/base~3'), false);
});
