// Named plan edits: applyPlanOps changes a copy of a plan, one op at a time, and names the op that can't apply.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyPlanOps, validateProgram, strictPlanErrors} from '../program.js';

const plan = () => ({
  version: 2, name: 'Base', start: '2027-01-04', weeks: 2, units: 'kg',
  weekMeta: {'1': {label: 'Base'}},
  days: {
    'w1-mon': {type: 'train', title: 'Upper', items: [
      {id: 'bench', name: 'Bench', track: 'Bench', rest: 180, sets: [{load: 100, reps: 3, rpe: 8}, {load: 90, reps: 5}, {load: 90, reps: 5}]},
      {id: 'row', name: 'Row', sets: [{load: 'RPE 8', reps: 10}]},
      {id: 'dips', name: 'Dips', sets: [{load: 'Bodyweight', reps: '8-10'}]},
    ]},
    'w1-wed': {type: 'recovery', text: 'Walk.'},
  },
});
const ids = p => p.days['w1-mon'].items.map(it => it.id);
const run = (...ops) => applyPlanOps(plan(), ops);

test('an edit leaves the plan passed in unchanged', () => {
  const p = plan();
  applyPlanOps(p, [{op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 1, fields: {load: 97.5}}]);
  assert.deepEqual(p, plan());
});

test('update_set changes only the given fields of one set, and null removes a field', () => {
  const r = run({op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 1, fields: {load: 97.5, rpe: null, rest: 240}});
  assert.equal(r.errors, undefined);
  assert.deepEqual(r.plan.days['w1-mon'].items[0].sets[0], {load: 97.5, reps: 3, rest: 240});
  assert.deepEqual(r.plan.days['w1-mon'].items[0].sets[1], {load: 90, reps: 5});
});

test('many ops apply in order, each seeing the one before', () => {
  const r = run(
    {op: 'add_set', day: 'w1-mon', exercise: 'bench', values: {load: 80, reps: 8}},
    {op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 4, fields: {reps: 6}},
    {op: 'remove_set', day: 'w1-mon', exercise: 'bench', set: 2},
  );
  assert.deepEqual(r.plan.days['w1-mon'].items[0].sets, [{load: 100, reps: 3, rpe: 8}, {load: 90, reps: 5}, {load: 80, reps: 6}]);
});

test('add_set inserts at a set number, first and last included', () => {
  const sets = at => run({op: 'add_set', day: 'w1-mon', exercise: 'row', values: {load: 'Light', reps: 12}, at}).plan.days['w1-mon'].items[1].sets;
  assert.deepEqual(sets(1).map(s => s.load), ['Light', 'RPE 8']);
  assert.deepEqual(sets(2).map(s => s.load), ['RPE 8', 'Light']);
  assert.match(run({op: 'add_set', day: 'w1-mon', exercise: 'row', values: {reps: 1}, at: 3}).errors[0], /at must be a set number from 1 to 2/);
  assert.match(run({op: 'add_set', day: 'w1-mon', exercise: 'row', values: {kg: 1}}).errors[0], /kg is not a set field/);
});

test('a set number outside the exercise is refused, naming the range', () => {
  for (const set of [0, 4, 1.5, '1']) {
    assert.deepEqual(run({op: 'update_set', day: 'w1-mon', exercise: 'bench', set, fields: {reps: 1}}).errors,
      ['op 1 (update_set): set must be a number from 1 to 3']);
  }
});

test('update_exercise changes exercise fields but never its id or sets', () => {
  const r = run({op: 'update_exercise', day: 'w1-mon', exercise: 'row', fields: {name: 'Chest-supported row', note: 'Pause at top'}});
  assert.deepEqual(r.plan.days['w1-mon'].items[1], {id: 'row', name: 'Chest-supported row', note: 'Pause at top', sets: [{load: 'RPE 8', reps: 10}]});
  assert.match(run({op: 'update_exercise', day: 'w1-mon', exercise: 'row', fields: {id: 'pull'}}).errors[0], /id can't be changed on an exercise/);
  assert.match(run({op: 'update_exercise', day: 'w1-mon', exercise: 'row', fields: {sets: []}}).errors[0], /sets can't be changed/);
  assert.match(run({op: 'update_exercise', day: 'w1-mon', exercise: 'row', fields: {}}).errors[0], /at least one field/);
});

test('add_exercise goes at the end, after or before a named exercise', () => {
  const curl = {id: 'curl', name: 'Curl', sets: [{load: 15, reps: 12}]};
  assert.deepEqual(ids(run({op: 'add_exercise', day: 'w1-mon', exercise: curl}).plan), ['bench', 'row', 'dips', 'curl']);
  assert.deepEqual(ids(run({op: 'add_exercise', day: 'w1-mon', exercise: curl, after: 'bench'}).plan), ['bench', 'curl', 'row', 'dips']);
  assert.deepEqual(ids(run({op: 'add_exercise', day: 'w1-mon', exercise: curl, before: 'bench'}).plan), ['curl', 'bench', 'row', 'dips']);
});

test('add_exercise refuses an id already in the day, and an unknown place', () => {
  assert.match(run({op: 'add_exercise', day: 'w1-mon', exercise: {id: 'row', name: 'Row', sets: [{reps: 1}]}}).errors[0], /already has exercise "row"/);
  assert.match(run({op: 'add_exercise', day: 'w1-mon', exercise: {id: 'x', name: 'X', sets: [{reps: 1}]}, after: 'nope'}).errors[0], /no exercise "nope" to place it after/);
  assert.match(run({op: 'add_exercise', day: 'w1-mon', exercise: {id: 'x', name: 'X', sets: [{reps: 1}]}, after: 'row', before: 'row'}).errors[0], /not both/);
});

test('move_exercise reorders a day, and an unknown place leaves it as it was', () => {
  assert.deepEqual(ids(run({op: 'move_exercise', day: 'w1-mon', exercise: 'dips', before: 'bench'}).plan), ['dips', 'bench', 'row']);
  assert.deepEqual(ids(run({op: 'move_exercise', day: 'w1-mon', exercise: 'bench', after: 'dips'}).plan), ['row', 'dips', 'bench']);
  assert.match(run({op: 'move_exercise', day: 'w1-mon', exercise: 'bench', after: 'bench'}).errors[0], /next to itself/);
  assert.match(run({op: 'move_exercise', day: 'w1-mon', exercise: 'bench', after: 'nope'}).errors[0], /no exercise "nope"/);
});

test('remove_exercise takes one exercise out of a day', () => {
  assert.deepEqual(ids(run({op: 'remove_exercise', day: 'w1-mon', exercise: 'row'}).plan), ['bench', 'dips']);
});

test('set_day writes a whole day, and remove_day takes one out', () => {
  const day = {type: 'rest', text: 'Off.'};
  assert.deepEqual(run({op: 'set_day', day: 'w2-fri', value: day}).plan.days['w2-fri'], day);
  assert.equal('w1-wed' in run({op: 'remove_day', day: 'w1-wed'}).plan.days, false);
  assert.match(run({op: 'set_day', day: 'monday', value: day}).errors[0], /day must look like w1-mon/);
  assert.match(run({op: 'remove_day', day: 'w2-fri'}).errors[0], /no day "w2-fri"/);
});

test('exercise ops name a missing day, a day with no exercises and a missing exercise', () => {
  assert.equal(run({op: 'remove_set', day: 'w2-mon', exercise: 'bench', set: 1}).errors[0], 'op 1 (remove_set): no day "w2-mon"');
  assert.equal(run({op: 'remove_set', day: 'w1-wed', exercise: 'bench', set: 1}).errors[0], 'op 1 (remove_set): w1-wed has no exercises');
  assert.equal(run({op: 'remove_set', day: 'w1-mon', exercise: 'squat', set: 1}).errors[0], 'op 1 (remove_set): no exercise "squat" in w1-mon');
});

test('set_plan_field sets or removes a top-level field or one week\'s meta', () => {
  const sections = [{title: 'Rules', items: ['No grinders.']}];
  assert.deepEqual(run({op: 'set_plan_field', field: 'sections', value: sections}).plan.sections, sections);
  assert.deepEqual(run({op: 'set_plan_field', field: 'weekMeta.2', value: {label: 'Peak'}}).plan.weekMeta, {'1': {label: 'Base'}, '2': {label: 'Peak'}});
  assert.deepEqual(run({op: 'set_plan_field', field: 'weekMeta.1', value: null}).plan.weekMeta, {});
  assert.match(run({op: 'set_plan_field', field: 'start', value: '2027-02-01'}).errors[0], /field must be one of/);
  assert.match(run({op: 'set_plan_field', field: 'name', value: null}).errors[0], /name can't be removed/);
});

test('the first op that can\'t apply stops the edit and is named by number', () => {
  const r = run(
    {op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 1, fields: {load: 95}},
    {op: 'rename', day: 'w1-mon'},
    {op: 'remove_day', day: 'nope'},
  );
  assert.equal(r.plan, undefined);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^op 2 \(rename\): unknown op; use one of update_set, /);
});

test('an empty, missing or oversized op list is refused', () => {
  assert.deepEqual(applyPlanOps(plan(), []).errors, ['ops must be a non-empty list']);
  assert.deepEqual(applyPlanOps(plan(), undefined).errors, ['ops must be a non-empty list']);
  assert.deepEqual(applyPlanOps(plan(), Array(201).fill({op: 'remove_day', day: 'w1-wed'})).errors, ['at most 200 ops in one edit']);
  assert.deepEqual(applyPlanOps(plan(), ['x']).errors, ['op 1 (?): not an object']);
});

test('an edit that applies can still leave a plan the checks refuse, so the caller must check the result', () => {
  const r = run({op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 1, fields: {load: {pct: 0.8, of: 'bench'}}});
  assert.equal(r.errors, undefined);
  assert.ok(strictPlanErrors(r.plan).length + validateProgram('base', r.plan).length > 0);
  assert.deepEqual(validateProgram('base', run({op: 'remove_set', day: 'w1-mon', exercise: 'bench', set: 3}).plan), []);
});
