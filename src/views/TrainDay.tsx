// The Train tab for one day: warm-up, every exercise with its sets, extra fields, notes and the done button.
// A rest or recovery day shows its text, notes and (for recovery) a done button.
import type {PlateSetup} from '../model/plates';
import type {LogKey} from '../../program.js';
import {dstr} from '../../program.js';
import type {Block, BlockItem, TrainDay as TrainDayPlan} from '../model/block';
import {DAY_NAMES, dateOf} from '../model/dates';
import type {Logs, Session} from '../model/logs';
import {dayProgress} from '../model/stats';
import {DraftField} from './DraftField';
import {Exercise} from './ExerciseCard';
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
}
export interface TrainDayProps {
  block: Block;
  logs: Logs;
  week: number;
  day: number;
  /** Records for the plan's record tracks: a ticked set that was a new best says so. */
  records?: Records;
  /** The lifter's bar and plates: tapping a kg load shows the plates per side. Absent, or a plan in lb, shows none. */
  plates?: PlateSetup;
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
  const prog = dayProgress(block, logs, w, d);
  return <>{head}
    {block.readiness.length > 0 && <div className="card" id="ready">
      <div className="eyebrow">How do you feel today?</div>
      <FieldForm fields={block.readiness} values={s.ready || {}} inputId={id => `rd-${id}-${w}-${d}`} rateId={(id, n) => `rd-${id}-${w}-${d}-${n}`}
        set={actions.setReady} commit={actions.commit} />
    </div>}
    <Warmup block={block} day={day} s={s} actions={actions} />
    <div className="card">{day.items.map(ex => <Exercise key={ex.id} {...p} ex={ex} s={s} />)}</div>
    <div className="card"><label className="f" htmlFor={`notes-${w}-${d}`}>Session notes
      <DraftField multiline id={`notes-${w}-${d}`} placeholder="How it went, anything off-script…" stored={s.notes || ''} onType={actions.setNotes} onCommit={actions.commit} />
    </label></div>
    <div className="flex">
      <button className={'btn ' + (s.done ? 'ok' : '')} id="sess-done" onClick={actions.toggleDone}>{s.done ? '✓ Session complete' : 'Mark session complete'}</button>
      <span className="muted small" id="sets-count">{`${prog.done}/${prog.total} sets ticked`}</span>
    </div>
  </>;
}

function Warmup({block, day, s, actions}: {block: Block; day: TrainDayPlan; s: Session; actions: TrainDayActions}) {
  const warm = block.warmup(day);
  if (!warm.length) return null;
  const done = (i: number) => !!(s.warm || {})[i];
  return <div className="card"><div className="eyebrow" style={{marginBottom: '8px'}}>Warm-up</div><div className="warm">
    {warm.map((t, i) => <button className="tick" id={'wu-' + i} key={i} aria-pressed={done(i)} onClick={() => actions.toggleWarm(i)}>{done(i) ? '✓ ' : ''}{t}</button>)}
  </div></div>;
}
