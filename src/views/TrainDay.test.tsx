// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, expect, test, vi} from 'vitest';
import {planBlock} from '../model/block';
import {logsOf} from '../model/logs';
import type {Session} from '../model/logs';
import {testPlan} from '../model/test-plan';
import {TrainDay} from './TrainDay';
import {recordsFor} from '../model/records';

afterEach(cleanup);

const plan = testPlan();
(plan.days['w1-mon'] as {items: {extra?: object[]}[]}).items[0].extra = [
  {id: 'speed', label: 'Bar speed', type: 'choice', options: ['Fast', 'Slow']}, {id: 'cue', label: 'Cue', type: 'text'}];
const block = planBlock('t', plan);

const acts = () => ({toggleWarm: vi.fn(), tickSet: vi.fn(), typeSet: vi.fn(), setExtra: vi.fn(), setReady: vi.fn(), setNotes: vi.fn(),
  toggleDone: vi.fn(), commit: vi.fn(), goToCard: vi.fn(), startRest: vi.fn(), stopRest: vi.fn()});

// Monday's cards: 0 warm-up, 1 Bench, 2 Row, 3 Dips, 4 finish.
function setup(week: number, day: number, sessions: Record<string, Session> = {}, b = block, card = 0) {
  const actions = acts();
  return {...render(<TrainDay block={b} logs={logsOf(b, sessions, {})} week={week} day={day} card={card} actions={actions} />), actions};
}

test('the heading gives week, day, date, phase, title and the week rule', () => {
  setup(1, 0);
  expect(screen.getByText('Week 1 · Mon 4 Jan')).toBeTruthy();
  expect(screen.getByRole('heading', {name: 'Upper'})).toBeTruthy();
  expect(screen.getByText('Stay at RPE 7.')).toBeTruthy();
});

test('a rest day shows its text and notes, and no done button', () => {
  setup(2, 6);
  expect(screen.getByText('Sleep in.')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByLabelText('Notes')).toBeTruthy();
});

test('a recovery day can be marked done', async () => {
  const {actions} = setup(1, 2, {'t~w1-wed': {done: true}});
  const btn = screen.getByRole('button', {name: '✓ Recovery done'});
  await userEvent.click(btn);
  expect(actions.toggleDone).toHaveBeenCalled();
});

test('the plan warm-up shows with its ticks, and an item ticks', async () => {
  const {actions} = setup(1, 0, {'t~w1-mon': {warm: {'0': true}}});
  const items = screen.getAllByRole('button').filter(b => b.classList.contains('tick'));
  expect(items.map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['✓ Bike 5 min', 'true']]);
  await userEvent.click(items[0]);
  expect(actions.toggleWarm).toHaveBeenCalledWith(0);
});

test('a day with its own warm-up shows that instead of the plan\'s', () => {
  setup(1, 3);
  expect(screen.getAllByRole('button').filter(b => b.classList.contains('tick')).map(b => b.textContent)).toEqual(['Jog 2 min']);
});

test('each exercise card shows its prescription, with numbers in bold', () => {
  const rx = [1, 2, 3].map(card => {
    const {container, unmount} = setup(1, 0, {}, block, card);
    const text = [...container.querySelectorAll('.rx')].map(r => r.textContent);
    unmount();
    return text;
  });
  expect(rx).toEqual([['3 × 5/3/10 · ramp'], ['1 × 8 · RPE 8'], ['1 × 8-10 · Bodyweight']]);
  const {container} = setup(1, 0, {}, block, 1);
  expect(container.querySelector('.row .tg strong')?.textContent).toBe('75');
});

const overview = (c: Element) => [...c.querySelectorAll('#overview .exh')].map(e => [...e.children].map(x => x.textContent));

test('the first card lists every exercise of the day with its prescription, in plan order', () => {
  const {container} = setup(1, 0);
  expect(screen.getByText('1 / 5 · Overview')).toBeTruthy();
  expect(overview(container)).toEqual([['Bench', '3 × 5/3/10 · ramp'], ['Row', '1 × 8 · RPE 8'], ['Dips', '1 × 8-10 · Bodyweight']]);
});

test('the overview lists a single cardio exercise by its time and distance', () => {
  expect(overview(setup(1, 3).container)).toEqual([['Easy run', '1 × 30:00 · 5 km']]);
});

test('the overview checks off an exercise once its required sets are ticked, not before', () => {
  const sets = {bench: {'0': {done: true}, '1': {done: true}}, row: {'0': {w: '60'}}};
  const {container} = setup(1, 0, {'t~w1-mon': {sets}});
  expect(overview(container).map(x => x[0])).toEqual(['✓ Bench', 'Row', 'Dips']);
});

test('a day with no readiness and no warm-up opens with the overview alone', () => {
  const {container} = setup(2, 0, {}, planBlock('t', {...plan, warmup: undefined}));
  expect([...container.querySelectorAll('.card')].map(c => c.id)).toEqual(['overview']);
  expect(overview(container)).toEqual([['Bench singles', 'up to 1 singles']]);
});

test('the overview is only on the first card', () => {
  expect(setup(1, 0, {}, block, 1).container.querySelector('#overview')).toBeNull();
});

test('typing a set field sends the trimmed value', async () => {
  const {actions} = setup(1, 0, {}, block, 1);
  await userEvent.type(screen.getByLabelText('Bench set 1 weight'), '80 ');
  expect(actions.typeSet).toHaveBeenLastCalledWith(expect.objectContaining({id: 'bench'}), 0, 'w', '80');
});

test('ticked sets are marked, and the check button ticks', async () => {
  const {actions, container} = setup(1, 0, {'t~w1-mon': {sets: {bench: {'1': {w: '82.5', r: '3', done: true}}}}}, block, 1);
  expect([...container.querySelectorAll('.row')].slice(0, 3).map(r => r.className)).toEqual(['row', 'row done', 'row opt']);
  expect((screen.getByLabelText('Bench set 2 weight') as HTMLInputElement).value).toBe('82.5');
  await userEvent.click(document.getElementById('c-1-0-bench-0')!);
  expect(actions.tickSet).toHaveBeenCalledWith(expect.objectContaining({id: 'bench'}), 0);
  expect(screen.getByText('1/4 sets ticked')).toBeTruthy();
});

test('without a log for last week\'s set there is no last-week line', () => {
  const {container} = setup(1, 0, {}, block, 1);
  expect(container.querySelector('.prev')).toBeNull();
});

test('last week\'s set is shown under this week\'s, with the change', () => {
  const twoWeeks = planBlock('t', {...plan, days: {...plan.days, 'w2-mon': plan.days['w1-mon']}});
  const sessions = {'t~w1-mon': {sets: {bench: {'0': {w: '75', r: '5', rpe: '7'}}}}, 't~w2-mon': {sets: {bench: {'0': {w: '77.5'}}}}};
  const {container} = render(<TrainDay block={twoWeeks} logs={logsOf(twoWeeks, sessions, {})} week={2} day={0}
    card={1} actions={acts()} />);
  const prev = container.querySelector('#pv-2-0-bench-0')!;
  expect(prev.textContent).toBe('Last week (W1): 75 × 5 @ 7 · ▲ +2.5 kg');
  expect(prev.querySelector('.up')?.textContent).toBe('▲ +2.5 kg');
});

test('extra fields show the saved value and send changes', async () => {
  const {actions} = setup(1, 0, {'t~w1-mon': {extra: {bench: {speed: 'Slow', cue: 'chest up'}}}}, block, 1);
  const speed = screen.getByLabelText('Bar speed') as HTMLSelectElement;
  expect(speed.value).toBe('Slow');
  await userEvent.selectOptions(speed, 'Fast');
  expect(actions.setExtra).toHaveBeenCalledWith('bench', 'speed', 'Fast');
  expect((screen.getByLabelText('Cue') as HTMLInputElement).value).toBe('chest up');
});

test('the finish card has the session notes and the done button', async () => {
  const {actions} = setup(1, 0, {'t~w1-mon': {notes: 'felt good', done: true}}, block, 4);
  expect((screen.getByLabelText('Session notes') as HTMLTextAreaElement).value).toBe('felt good');
  await userEvent.type(screen.getByLabelText('Session notes'), '!');
  expect(actions.setNotes).toHaveBeenLastCalledWith('felt good!');
  await userEvent.click(screen.getByRole('button', {name: '✓ Session complete'}));
  expect(actions.toggleDone).toHaveBeenCalled();
  expect(actions.commit).toHaveBeenCalledTimes(1);
});

test('a singles day shows its singles and no max estimate', () => {
  const {container} = setup(2, 0, {'t~w2-mon': {sets: {'bench-single': {'0': {w: '95', r: '1', rpe: '9', done: true}}}}}, block, 1);
  expect([...container.querySelectorAll('.rx')].map(r => r.textContent)).toEqual(['up to 1 singles']);
  expect(screen.queryByText(/max estimate/i)).toBeNull();
});

const ready = planBlock('t', {...plan, readiness: [{id: 'energy', label: 'Energy', type: 'scale', min: 1, max: 5},
  {id: 'hrv', label: 'HRV', type: 'number', unit: 'ms'}, {id: 'note', label: 'Anything off?', type: 'text'}]});

test('a plan with readiness asks it first, on the start card of each training day, with stored answers filled in', () => {
  const {container} = setup(1, 0, {'t~w1-mon': {ready: {energy: 4, hrv: '62'}}}, ready);
  const card = container.querySelector('#ready')!;
  expect(card.textContent).toContain('How do you feel today?');
  expect(container.querySelector('.card')?.id).toBe('ready');
  expect(screen.getByRole('button', {name: '4'}).getAttribute('aria-pressed')).toBe('true');
  expect((screen.getByLabelText('HRV (ms)') as HTMLInputElement).value).toBe('62');
  expect((screen.getByLabelText('Anything off?') as HTMLTextAreaElement).value).toBe('');
});

test('readiness answers are sent as picked or typed; tapping the chosen number again clears it', async () => {
  const {actions} = setup(1, 0, {'t~w1-mon': {ready: {energy: 4}}}, ready);
  await userEvent.click(screen.getByRole('button', {name: '4'}));
  expect(actions.setReady).toHaveBeenLastCalledWith('energy', null);
  await userEvent.click(screen.getByRole('button', {name: '2'}));
  expect(actions.setReady).toHaveBeenLastCalledWith('energy', 2);
  await userEvent.type(screen.getByLabelText('Anything off?'), 'ok');
  expect(actions.setReady).toHaveBeenLastCalledWith('note', 'ok');
});

test('no readiness card on rest and recovery days, or when the plan asks none', () => {
  const {container, unmount} = setup(1, 2, {}, ready);
  expect(container.querySelector('#ready')).toBeNull();
  unmount();
  setup(1, 0);
  expect(document.querySelector('#ready')).toBeNull();
});

test('a ticked set that beat every earlier set at its reps is marked as a new best; others are not', () => {
  const sessions = {'t~w1-mon': {sets: {bench: {'0': {w: '75', r: '5', done: true}, '1': {w: '70', r: '5', done: true}, '2': {w: '90', r: '3'}}}}};
  const records = recordsFor([{block, logs: logsOf(block, sessions, {})}], ['Bench']);
  const {container} = render(<TrainDay block={block} logs={logsOf(block, sessions, {})} week={1} day={0} records={records} card={1} actions={acts()} />);
  expect(container.querySelector('#nb-1-0-bench-0')?.textContent).toBe('★ New best × 5: 75 kg');
  expect(container.querySelector('#nb-1-0-bench-1')).toBeNull();
  expect(container.querySelector('#nb-1-0-bench-2')).toBeNull();
});

const std = {bar: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25].map(weight => ({weight, pairs: 10}))};
function platesSetup(sessions: Record<string, Session> = {}, b = block, plates: typeof std | null = std, card = 1) {
  return render(<TrainDay block={b} logs={logsOf(b, sessions, {})} week={1} day={0} plates={plates ?? undefined} card={card} actions={acts()} />);
}
const platesShown = (c: Element) => [...c.querySelectorAll('.plates')].map(p => [p.id, p.textContent]);

test('every set with a load in kg shows the plates per side for it, with no tap', () => {
  const {container} = platesSetup();
  expect(platesShown(container)).toEqual([
    ['pl-1-0-bench-0', '75 kg: 25 + 2.5 per side on a 20 kg bar'],
    ['pl-1-0-bench-1', '82.5 kg: 25 + 5 + 1.25 per side on a 20 kg bar'],
    ['pl-1-0-bench-2', '50 kg: 15 per side on a 20 kg bar'],
  ]);
  expect(container.querySelector('button.tg')).toBeNull();
});

test('a typed load wins over the planned one; a load the plates cannot reach says how short it is', () => {
  const {container} = platesSetup({'t~w1-mon': {sets: {bench: {'1': {w: '81'}}}}});
  expect(container.querySelector('#pl-1-0-bench-1')?.textContent).toBe('80 kg: 25 + 5 per side on a 20 kg bar · 1 kg short of 81: your plates go no closer');
});

test('text loads, plans in lb, and no plate setup show no plates', () => {
  for (const card of [2, 3]) {
    const {container, unmount} = platesSetup({}, block, std, card);
    expect(platesShown(container)).toEqual([]);
    unmount();
  }
  const lb = platesSetup({}, planBlock('t', {...plan, units: 'lb'}));
  expect(platesShown(lb.container)).toEqual([]);
  lb.unmount();
  expect(platesShown(platesSetup({}, block, null).container)).toEqual([]);
});

test('the deck shows one card at a time, with its place, its title, the sets ticked and a dot per card', () => {
  const {container} = setup(1, 0, {'t~w1-mon': {sets: {bench: {'0': {done: true}}}}}, block, 2);
  expect(screen.getByText('3 / 5 · Row')).toBeTruthy();
  expect(screen.getByText('1/4 sets ticked')).toBeTruthy();
  expect([...container.querySelectorAll('.deck-dots span')].map(d => d.className)).toEqual(['', '', 'on', '', '']);
  expect([...container.querySelectorAll('.exn')].map(e => e.textContent)).toEqual(['Row']);
  expect(container.querySelector('#ready, .warm, #sess-done')).toBeNull();
});

test('Back and Next open the cards either side; Back is off on the first card, Next on the last', async () => {
  const first = setup(1, 0);
  expect((screen.getByRole('button', {name: '← Back'}) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(screen.getByRole('button', {name: 'Next: Bench →'}));
  expect(first.actions.goToCard).toHaveBeenCalledWith(1);
  first.unmount();
  const last = setup(1, 0, {}, block, 4);
  expect((screen.getByRole('button', {name: 'Next →'}) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(screen.getByRole('button', {name: '← Back'}));
  expect(last.actions.goToCard).toHaveBeenCalledWith(3);
});

test('a card number outside the deck shows the nearest card', () => {
  setup(1, 0, {}, block, 9);
  expect(screen.getByText('5 / 5 · Finish')).toBeTruthy();
});

const swipe = (from: [number, number], to: [number, number], on: Element = document.getElementById('deck')!) => {
  fireEvent.pointerDown(on, {clientX: from[0], clientY: from[1]});
  fireEvent.pointerUp(on, {clientX: to[0], clientY: to[1]});
};

test('swiping left opens the next card and swiping right the one before', () => {
  const {actions} = setup(1, 0, {}, block, 2);
  swipe([300, 200], [150, 210]);
  expect(actions.goToCard).toHaveBeenLastCalledWith(3);
  swipe([100, 200], [200, 190]);
  expect(actions.goToCard).toHaveBeenLastCalledWith(1);
});

test('a short or mostly vertical drag is not a swipe, nor is one that starts in a field', () => {
  const {actions} = setup(1, 0, {}, block, 1);
  swipe([300, 200], [250, 200]);
  swipe([300, 100], [200, 400]);
  swipe([300, 200], [100, 200], screen.getByLabelText('Bench set 1 weight'));
  expect(actions.goToCard).not.toHaveBeenCalled();
});

test('swiping past either end of the deck does nothing', () => {
  const first = setup(1, 0);
  swipe([100, 200], [300, 200]);
  expect(first.actions.goToCard).not.toHaveBeenCalled();
  first.unmount();
  const last = setup(1, 0, {}, block, 4);
  swipe([300, 200], [100, 200]);
  expect(last.actions.goToCard).not.toHaveBeenCalled();
});

test('the arrow keys move the deck, except while typing in a field', async () => {
  const {actions} = setup(1, 0, {}, block, 1);
  await userEvent.keyboard('{ArrowRight}');
  expect(actions.goToCard).toHaveBeenLastCalledWith(2);
  await userEvent.keyboard('{ArrowLeft}');
  expect(actions.goToCard).toHaveBeenLastCalledWith(0);
  await userEvent.click(screen.getByLabelText('Bench set 1 weight'));
  await userEvent.keyboard('{ArrowLeft}{ArrowRight}');
  expect(actions.goToCard).toHaveBeenCalledTimes(2);
});

const restful = planBlock('t', {...plan, days: {...plan.days, 'w1-mon': {...plan.days['w1-mon'],
  items: (plan.days['w1-mon'] as {items: object[]}).items.map((it, i) => i === 0 ? {...it, rest: 180} : it)}}} as typeof plan);
const restSetup = (resting: boolean, card = 1, sessions: Record<string, Session> = {}) => {
  const actions = acts();
  return {...render(<TrainDay block={restful} logs={logsOf(restful, sessions, {})} week={1} day={0} card={card} resting={resting} actions={actions} />), actions};
};

test('an exercise the plan gives a rest time offers to start that rest by hand', async () => {
  const {actions} = restSetup(false);
  await userEvent.click(screen.getByRole('button', {name: '▶ Start rest 3:00'}));
  expect(actions.startRest).toHaveBeenCalledWith(expect.objectContaining({id: 'bench'}));
});

test('an exercise with no rest time in the plan offers no rest to start', () => {
  restSetup(false, 2);
  expect(screen.queryByRole('button', {name: /Start rest/})).toBeNull();
});

test('while a rest runs, every exercise card offers to stop it, with or without a rest time in the plan', async () => {
  for (const card of [1, 2]) {
    const {actions, unmount} = restSetup(true, card);
    expect(screen.queryByRole('button', {name: /Start rest/})).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: '■ Stop rest'}));
    expect(actions.stopRest).toHaveBeenCalledTimes(1);
    unmount();
  }
});
