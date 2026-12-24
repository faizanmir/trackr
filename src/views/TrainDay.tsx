// The Train tab for one day, as a deck of cards shown one at a time: readiness, the day's exercises and warm-up, then one card per
// exercise, then notes and the done button. A rest or recovery day shows its text, notes and (for recovery) a done button.
import type {ReactNode} from 'react';
import {useEffect, useRef} from 'react';
import type {PlateSetup} from '../model/plates';
import type {LogKey} from '../../program.js';
import {dstr} from '../../program.js';
import type {Block, BlockItem, TrainDay as TrainDayPlan} from '../model/block';
import {DAY_NAMES, dateOf} from '../model/dates';
import type {Logs, Session} from '../model/logs';
import {dayProgress} from '../model/stats';
import {DraftField} from './DraftField';
import {Exercise} from './ExerciseCard';
import type {Card} from '../model/cards';
import {clampCard, dayCards, exerciseComplete} from '../model/cards';
import {plainText, prescription} from '../model/train';
import {FieldForm} from './FieldForm';
import type {Records} from '../model/records';

export interface TrainDayActions {
  toggleWarm(i: number): void;
  tickSet(ex: BlockItem, si: number): void;
  /** A set field as typed. */
  typeSet(ex: BlockItem, si: number, key: LogKey, value: string): void;
  setExtra(exId: string, fieldId: string, value: string): void;
  /** One daily readiness answer; null clears it. */
  setReady(fieldId: string, value: string | number | null): void;
  setNotes(value: string): void;
  toggleDone(): void;
  /** A typed field lost focus: redraw what depends on it. */
  commit(): void;
  /** Open another card of the day's deck. */
  goToCard(i: number): void;
  /** Start the plan's rest for this exercise's last ticked set (model/cards manualRest). */
  startRest(ex: BlockItem): void;
  /** Stop the running rest. */
  stopRest(): void;
}
export interface TrainDayProps {
  block: Block;
  logs: Logs;
  week: number;
  day: number;
  /** Records for the plan's record tracks: a ticked set that was a new best says so. */
  records?: Records;
  /** The lifter's bar and plates: every set with a kg load shows the plates per side. Absent, or a plan in lb, shows none. */
  plates?: PlateSetup;
  /** A rest timer is running: exercise cards offer to stop it instead of starting one. */
  resting?: boolean;
  /** The card on screen, counted from 0 (see model/cards); ignored on rest and recovery days. */
  card: number;
  actions: TrainDayActions;
}

export function TrainDay(p: TrainDayProps) {
  const {block, logs, week: w, day: d, actions} = p;
  const k = block.wk(w), day = block.day(w, d), s: Session = logs.session(w, d) || {};
  const rule = block.rule(w);
  const head = <div className="head">
    <div className="eyebrow">Week {w} · {DAY_NAMES[d]} {dstr(dateOf(block.start, w, d))}<span className="chip">{k.label}</span></div>
    <h2>{day.title}</h2>{day.type === 'train' && rule && <p className="rule">{rule}</p>}
  </div>;
  if (day.type !== 'train') {
    return <>{head}
      <div className="card restcard"><p>{day.text}</p>
        {day.type === 'recovery' && <button className={'btn ' + (s.done ? 'ok' : '')} id="rest-done" onClick={actions.toggleDone}>
          {s.done ? '✓ Recovery done' : 'Mark recovery done'}</button>}
        <label className="f" htmlFor={`notes-${w}-${d}`} style={{width: '100%'}}>Notes
          <DraftField multiline id={`notes-${w}-${d}`} placeholder="Steps, how you feel…" stored={s.notes || ''} onType={actions.setNotes} onCommit={actions.commit} />
        </label>
      </div>
    </>;
  }
  const prog = dayProgress(block, logs, w, d), cards = dayCards(day), at = clampCard(p.card, cards.length), card = cards[at];
  return <>{head}
    <div className="deck-top">
      <span className="eyebrow" id="card-pos">{`${at + 1} / ${cards.length} · ${cardTitle(card)}`}</span>
      <span className="muted small" id="sets-count">{`${prog.done}/${prog.total} sets ticked`}</span>
    </div>
    <div className="deck-dots" aria-hidden="true">{cards.map((_, i) => <span key={i} className={i === at ? 'on' : ''} />)}</div>
    <Swipe onSwipe={dir => { if (at + dir >= 0 && at + dir < cards.length) actions.goToCard(at + dir); }}>
    {card.kind === 'start' && <>
      {block.readiness.length > 0 && <div className="card" id="ready">
        <div className="eyebrow">How do you feel today?</div>
        <FieldForm fields={block.readiness} values={s.ready || {}} inputId={id => `rd-${id}-${w}-${d}`} rateId={(id, n) => `rd-${id}-${w}-${d}-${n}`}
          set={actions.setReady} commit={actions.commit} />
      </div>}
      <Overview block={block} day={day} s={s} />
      <Warmup block={block} day={day} s={s} actions={actions} />
    </>}
    {card.kind === 'exercise' && <div className="card" key={card.ex.id}><Exercise {...p} ex={card.ex} s={s} /></div>}
    {card.kind === 'finish' && <>
      <div className="card"><label className="f" htmlFor={`notes-${w}-${d}`}>Session notes
        <DraftField multiline id={`notes-${w}-${d}`} placeholder="How it went, anything off-script…" stored={s.notes || ''} onType={actions.setNotes} onCommit={actions.commit} />
      </label></div>
      <div className="flex">
        <button className={'btn ' + (s.done ? 'ok' : '')} id="sess-done" onClick={actions.toggleDone}>{s.done ? '✓ Session complete' : 'Mark session complete'}</button>
      </div>
    </>}
    </Swipe>
    <div className="deck-nav">
      <button className="btn ghost" id="card-prev" disabled={at === 0} onClick={() => actions.goToCard(at - 1)}>← Back</button>
      <button className="btn" id="card-next" disabled={at === cards.length - 1} onClick={() => actions.goToCard(at + 1)}>
        {at + 1 < cards.length ? `Next: ${cardTitle(cards[at + 1])} →` : 'Next →'}</button>
    </div>
  </>;
}

// Fewer pixels than this sideways is a tap or a scroll, not a swipe.
const SWIPE_MIN = 60;
const typing = (el: Element | null) => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);

/**
 * The cards, moved on by a sideways swipe across them or by the left and right arrow keys: -1 back, +1 on. A swipe
 * that starts in a field, or a key pressed while typing, is left alone so text can be selected and edited.
 */
function Swipe({onSwipe, children}: {onSwipe(dir: -1 | 1): void; children: ReactNode}) {
  const start = useRef<{x: number; y: number} | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || typing(document.activeElement)) return;
      if (e.key === 'ArrowLeft') onSwipe(-1);
      else if (e.key === 'ArrowRight') onSwipe(1);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onSwipe]);
  return <div className="deck" id="deck"
    onPointerDown={e => { start.current = typing(e.target as Element) ? null : {x: e.clientX, y: e.clientY}; }}
    onPointerCancel={() => { start.current = null; }}
    onPointerUp={e => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      const dx = e.clientX - s.x, dy = e.clientY - s.y;
      if (Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > 2 * Math.abs(dy)) onSwipe(dx < 0 ? 1 : -1);
    }}>{children}</div>;
}

function cardTitle(c: Card): string {
  return c.kind === 'exercise' ? c.ex.name : c.kind === 'start' ? 'Overview' : 'Finish';
}

/** Every exercise of the day with its prescription, in plan order; a finished one is checked off. */
function Overview({block, day, s}: {block: Block; day: TrainDayPlan; s: Session}) {
  return <div className="card" id="overview"><div className="eyebrow" style={{marginBottom: '8px'}}>Exercises</div>
    <div className="ex">{day.items.map(ex => <div className="exh" key={ex.id}>
      <span className="exn">{exerciseComplete(ex, s) ? '✓ ' : ''}{ex.name}</span><span className="rx">{plainText(prescription(block, ex))}</span>
    </div>)}</div>
  </div>;
}

function Warmup({block, day, s, actions}: {block: Block; day: TrainDayPlan; s: Session; actions: TrainDayActions}) {
  const warm = block.warmup(day);
  if (!warm.length) return null;
  const done = (i: number) => !!(s.warm || {})[i];
  return <div className="card"><div className="eyebrow" style={{marginBottom: '8px'}}>Warm-up</div><div className="warm">
    {warm.map((t, i) => <button className="tick" id={'wu-' + i} key={i} aria-pressed={done(i)} onClick={() => actions.toggleWarm(i)}>{done(i) ? '✓ ' : ''}{t}</button>)}
  </div></div>;
}
