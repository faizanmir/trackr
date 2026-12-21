import {expect, test} from 'vitest';
import type {Plan} from '../../program.js';
import {planBlock} from './block';
import type {TrainDay} from './block';
import {cardAfterTick, clampCard, dayCards, exerciseComplete, manualRest, openingCard} from './cards';
import type {Session} from './logs';
import {testPlan} from './test-plan';

const block = planBlock('t', testPlan());
const monday = block.day(1, 0) as TrainDay;
const kinds = (b = block, day = monday) => dayCards(b, day).map(c => c.kind === 'exercise' ? c.ex.id : c.kind);
const done = (sets: Record<string, number[]>): Session =>
  ({sets: Object.fromEntries(Object.entries(sets).map(([id, ss]) => [id, Object.fromEntries(ss.map(i => [i, {done: true}]))]))});

test('a day with a warm-up starts with a start card, then one card per exercise, then a finish card', () => {
  expect(kinds()).toEqual(['start', 'bench', 'row', 'dips', 'finish']);
});

test('a day with no warm-up and no readiness has no start card', () => {
  const p: Plan = testPlan();
  delete p.warmup;
  const b = planBlock('t', p);
  expect(kinds(b, b.day(2, 0) as TrainDay)).toEqual(['bench-single', 'finish']);
});

test('a card number is kept inside the deck', () => {
  expect([-1, 0, 2, 5, 9, 1.7, NaN].map(i => clampCard(i, 5))).toEqual([0, 0, 2, 4, 4, 1, 0]);
});

test('an exercise is complete when every set it asks for is ticked; optional sets do not count', () => {
  const bench = monday.items[0];
  expect(exerciseComplete(bench, undefined)).toBe(false);
  expect(exerciseComplete(bench, done({bench: [0]}))).toBe(false);
  expect(exerciseComplete(bench, done({bench: [0, 1]}))).toBe(true);
});

test('an exercise whose sets are all optional is complete when all are ticked', () => {
  const ex = {...monday.items[1], sets: monday.items[1].sets.map(s => ({...s, opt: true}))};
  expect(exerciseComplete(ex, undefined)).toBe(false);
  expect(exerciseComplete(ex, done({row: [0]}))).toBe(true);
});

test('a day opens on the first card until a set is ticked, then on the first exercise with work left', () => {
  const cards = dayCards(block, monday);
  expect(openingCard(cards, undefined)).toBe(0);
  expect(openingCard(cards, {notes: 'x'})).toBe(0);
  expect(openingCard(cards, done({bench: [0]}))).toBe(1);
  expect(openingCard(cards, done({bench: [0, 1]}))).toBe(2);
  expect(openingCard(cards, done({bench: [0, 1], row: [0], dips: [0]}))).toBe(4);
});

test('a tick that completes an exercise moves to the next card; any other tick, or the last card, stays', () => {
  expect(cardAfterTick(1, 5, false, true)).toBe(2);
  expect(cardAfterTick(1, 5, false, false)).toBe(1);
  expect(cardAfterTick(1, 5, true, true)).toBe(1);
  expect(cardAfterTick(1, 5, true, false)).toBe(1);
  expect(cardAfterTick(4, 5, false, true)).toBe(4);
});

test('a rest started by hand follows the last ticked set, using the plan\'s rest for it; none when the plan gives none', () => {
  const p = testPlan();
  const items = (p.days['w1-mon'] as {items: {rest?: number; sets: {rest?: number}[]}[]}).items;
  items[0].rest = 120;
  items[0].sets[1].rest = 240;
  const bench = (planBlock('t', p).day(1, 0) as TrainDay).items[0];
  expect(manualRest(bench, undefined)).toEqual({seconds: 120, after: 'Bench · set 1'});
  expect(manualRest(bench, done({bench: [0, 1]}))).toEqual({seconds: 240, after: 'Bench · set 2'});
  expect(manualRest(monday.items[1], undefined)).toBeNull();
});
