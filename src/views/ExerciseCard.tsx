// One exercise of a training day: its prescription, every set with target, inputs and tick, the plates per side,
// last week's line, a new best, and the exercise's extra fields.
import type {PlateSetup} from '../model/plates';
import {platesFor} from '../model/plates';
import {DEFAULT_FIELDS} from '../../program.js';
import type {Block, BlockItem} from '../model/block';
import {fmt} from '../model/format';
import type {Session, SetLog} from '../model/logs';
import {extraVal} from '../model/logs';
import {prevEntry} from '../model/stats';
import type {Seg} from '../model/train';
import {plainText, prescription, prevLine, setInputSpec, setTarget} from '../model/train';
import {DraftField} from './DraftField';
import {manualRest} from '../model/cards';
import {clock} from '../model/rest';
import {setKey} from '../model/records';
import type {TrainDayProps} from './TrainDay';

const SUFFIX = {load: 'w', reps: 'r', rpe: 'p', time: 't', distance: 'd'} as const;
const COL = {load: 'minmax(0,1fr)', reps: 'minmax(0,.8fr)', rpe: 'minmax(0,.8fr)', time: 'minmax(0,1fr)', distance: 'minmax(0,.9fr)'} as const;

function Segs({segs}: {segs: Seg[]}) {
  return <>{segs.map((x, i) => x.strong ? <strong key={i}>{x.text}</strong> : x.text)}</>;
}

export function Exercise({block, logs, week: w, day: d, records, plates, resting, actions, ex, s}: TrainDayProps & {ex: BlockItem; s: Session}) {
  const custom = ex.fields.join() !== DEFAULT_FIELDS.join();
  const label = (f: keyof typeof COL) => ({load: block.units, reps: 'Reps', rpe: 'RPE', time: 'Time', distance: block.distanceUnit})[f];
  return <div className={'ex' + (ex.track ? ' main' : '')}>
    <div className="exh"><span className="exn">{ex.name}</span><span className="rx"><Segs segs={prescription(block, ex)} /></span></div>
    {ex.note && <p className="note">{ex.note}</p>}
    <div className="sets" style={custom ? {gridTemplateColumns: `24px minmax(0,1.15fr) ${ex.fields.map(f => COL[f]).join(' ')} 40px`} : undefined}>
      <span className="lab">#</span><span className="lab">Target</span>{ex.fields.map(f => <span className="lab" key={f}>{label(f)}</span>)}<span className="lab"></span>
      {ex.sets.map((st, si) => {
        const a: SetLog = ((s.sets || {})[ex.id] || {})[si] || {}, idp = `${w}-${d}-${ex.id}-${si}`;
        const target = setTarget(block, ex, st), prev = prevEntry(logs, w, d, ex, si);
        const best = a.done ? records?.newBest.get(setKey(block.id, w, d, ex.id, si)) : undefined;
        return <div className={'row' + (a.done ? ' done' : '') + (st.opt ? ' opt' : '')} data-ex={ex.id} data-si={si} key={si}>
          <span className="sn">{ex.singles ? 'S' + (si + 1) : si + 1}</span>
          {(() => {
            const title = plainText(target) + (st.rpe ? ' @ RPE ' + st.rpe : ''), inner = <><Segs segs={target} />{st.rpe ? <> <span className="muted">@{st.rpe}</span></> : null}</>;
            return <span className="tg" title={title}>{inner}</span>;
          })()}
          {ex.fields.map(f => {
            const spec = setInputSpec(block, ex, st, f, si);
            return <DraftField key={f} inputMode={spec.inputMode} id={`i-${idp}-${SUFFIX[f]}`} stored={a[spec.key] ?? ''} placeholder={spec.placeholder}
              aria-label={spec.label} onType={v => actions.typeSet(ex, si, spec.key, v.trim())} onCommit={actions.commit} />;
          })}
          <button className="chk" id={'c-' + idp} aria-pressed={!!a.done} aria-label={`Set ${si + 1} done`} onClick={() => actions.tickSet(ex, si)}>✓</button>
          {prev && <Prev block={block} ex={ex} w={w} prev={prev} cur={a} id={'pv-' + idp} />}
          {best && <span className="prev best" id={'nb-' + idp}>★ New best × {best.reps}: <b>{fmt(best.load)} {best.units}</b></span>}
          {plates && block.units === 'kg' && loadFor(a, st) != null && <PlatesLine load={loadFor(a, st)!} setup={plates} id={'pl-' + idp} />}
        </div>;
      })}
    </div>
    {ex.extra.length > 0 && <div className="extra">{ex.extra.map(f => {
      const v = extraVal(s, ex.id, f.id), id = `x-${w}-${d}-${ex.id}-${f.id}`;
      return f.type === 'choice'
        ? <select key={f.id} id={id} data-xf={f.id} data-ex={ex.id} aria-label={f.label} value={v} onChange={e => actions.setExtra(ex.id, f.id, e.target.value)}>
          <option value="">{f.label}</option>{(f.options || []).map(o => <option key={o}>{o}</option>)}</select>
        : <DraftField key={f.id} id={id} data-xf={f.id} data-ex={ex.id} stored={v} placeholder={f.label} aria-label={f.label}
          onType={val => actions.setExtra(ex.id, f.id, val)} onCommit={actions.commit} />;
    })}</div>}
    <RestButton ex={ex} s={s} resting={!!resting} actions={actions} />
  </div>;
}

/** Starts the plan's rest for the last ticked set by hand, or stops the rest that is running. */
function RestButton({ex, s, resting, actions}: {ex: BlockItem; s: Session; resting: boolean; actions: TrainDayProps['actions']}) {
  if (resting) return <button className="btn ghost rest-btn" id={'rest-stop-' + ex.id} onClick={actions.stopRest}>■ Stop rest</button>;
  const r = manualRest(ex, s);
  return r && <button className="btn ghost rest-btn" id={'rest-start-' + ex.id} title={`Rest after ${r.after}`}
    onClick={() => actions.startRest(ex)}>▶ Start rest {clock(r.seconds)}</button>;
}

function Prev({block, ex, w, prev, cur, id}: {block: Block; ex: BlockItem; w: number; prev: SetLog; cur: SetLog; id: string}) {
  const l = prevLine(block, ex, w, prev, cur);
  return <span className="prev" id={id}>{l.label}<b>{l.main}</b>{l.rpe}
    {l.change === 'matched' ? ' · matched' : l.change ? <> · <span className={l.change.up ? 'up' : ''}>{l.change.text}</span></> : null}</span>;
}

/** The load to plate up: what was typed, if it is a number, else the plan's number; null when there is none. */
function loadFor(a: SetLog, st: {load?: number | string}): number | null {
  const typed = a.w != null && a.w !== '' ? Number(a.w) : NaN;
  if (typed > 0) return typed;
  return typeof st.load === 'number' && st.load > 0 ? st.load : null;
}

function PlatesLine({load, setup, id}: {load: number; setup: PlateSetup; id: string}) {
  const r = platesFor(load, setup);
  return <span className="prev plates" id={id}>
    {r.kind === 'bar' ? <>{fmt(load)} kg: <b>the bar alone</b></>
      : r.kind === 'below' ? <>{fmt(load)} kg is lighter than your {fmt(r.bar)} kg bar</>
        : <>{fmt(r.short ? r.loaded : load)} kg: <b>{r.perSide.length ? r.perSide.map(fmt).join(' + ') : 'no plates'}</b> per side on a {fmt(setup.bar)} kg bar
          {r.short ? <> · <span className="warn-text">{fmt(r.short)} kg short of {fmt(load)}: your plates go no closer</span></> : null}</>}
  </span>;
}

