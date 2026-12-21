// A plan change must keep every logged exercise in its day: logs are keyed by day and exercise id.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loggedExercises, loggedIdErrors} from '../program.js';

const plan = () => ({version: 2, name: 'Base', start: '2027-01-04', weeks: 1, units: 'kg', days: {
  'w1-mon': {type: 'train', items: [{id: 'bench', name: 'Bench', sets: [{load: 100, reps: 5}]}, {id: 'row', name: 'Row', sets: [{reps: 10}]}]},
  'w1-thu': {type: 'train', items: [{id: 'squat', name: 'Squat', sets: [{load: 140, reps: 5}]}]},
}});
const logs = {
  'w1-mon': {sets: {bench: {'0': {w: '100', r: '5', done: true}}, row: {'0': {w: '', done: false}}}, extra: {row: {speed: ''}}, notes: 'ok'},
  'w1-thu': {extra: {squat: {speed: 'Fast'}}},
};

test('an exercise counts as logged when a set or extra field holds a value; empty, unticked entries do not count', () => {
  assert.deepEqual(loggedExercises(logs), {'w1-mon': ['bench'], 'w1-thu': ['squat']});
});

test('no logs, empty logs and documents that are not day logs give no logged exercises', () => {
  assert.deepEqual(loggedExercises(undefined), {});
  assert.deepEqual(loggedExercises({}), {});
  assert.deepEqual(loggedExercises({w1: {bw: '80'}, 'w1-mon': null, 'w1-tue': {notes: 'rest'}}), {});
});

test('a plan that keeps every logged exercise in its day passes, whatever else changes', () => {
  const p = plan();
  p.days['w1-mon'].items = [{id: 'bench', name: 'Paused bench', sets: [{load: 95, reps: 3}]}];
  p.days['w1-fri'] = {type: 'rest'};
  assert.deepEqual(loggedIdErrors(p, logs), []);
});

test('renaming the id of a logged exercise is refused, naming the day and the id', () => {
  const p = plan();
  p.days['w1-mon'].items[0].id = 'bench-press';
  assert.deepEqual(loggedIdErrors(p, logs),
    ['w1-mon: exercise "bench" has logs; keep an exercise with that id in that day (change its name, sets or loads instead)']);
});

test('removing a logged exercise, its day, or making the day a rest day is refused, one problem per exercise', () => {
  const removed = plan();
  removed.days['w1-mon'].items.splice(0, 1);
  assert.match(loggedIdErrors(removed, logs)[0], /^w1-mon: exercise "bench"/);
  const noDay = plan();
  delete noDay.days['w1-thu'];
  assert.match(loggedIdErrors(noDay, logs)[0], /^w1-thu: exercise "squat"/);
  const rest = plan();
  rest.days['w1-mon'] = {type: 'rest'};
  rest.days['w1-thu'] = {type: 'recovery'};
  assert.equal(loggedIdErrors(rest, logs).length, 2);
});

test('an exercise with no logs may be renamed or removed', () => {
  const p = plan();
  p.days['w1-mon'].items[1].id = 'pendlay-row';
  assert.deepEqual(loggedIdErrors(p, logs), []);
});
