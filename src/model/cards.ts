// The Train tab as a deck of cards: a start card (readiness and warm-up) when the day has either, one card per
// exercise, then a finish card (notes and the done button). Which card is open, and where a tick moves it, is worked
// out here from the plan and the session, so the views only draw.
import type {Block, BlockItem, TrainDay} from './block';
import type {Session} from './logs';

export type Card =
  | {kind: 'start'}
  | {kind: 'exercise'; ex: BlockItem}
  | {kind: 'finish'};

export function dayCards(block: Block, day: TrainDay): Card[] {
  const start: Card[] = block.readiness.length || block.warmup(day).length ? [{kind: 'start'}] : [];
  return [...start, ...day.items.map(ex => ({kind: 'exercise' as const, ex})), {kind: 'finish'}];
}

/** A card number kept inside the deck. */
export const clampCard = (i: number, count: number) => Math.max(0, Math.min(count - 1, Math.trunc(i) || 0));

const ticked = (s: Session | undefined, ex: BlockItem, si: number) => !!s?.sets?.[ex.id]?.[si]?.done;

/** Every set the exercise asks for is ticked: optional sets don't count, unless all its sets are optional. */
export function exerciseComplete(ex: BlockItem, s: Session | undefined): boolean {
  const required = ex.sets.map((st, si) => ({st, si})).filter(x => !x.st.opt);
  return (required.length ? required : ex.sets.map((st, si) => ({st, si}))).every(x => ticked(s, ex, x.si));
}

/**
 * The card a day opens on: the first card when nothing is ticked yet, else the first exercise with a set still to do,
 * else the finish card.
 */
export function openingCard(cards: Card[], s: Session | undefined): number {
  const exercises = cards.flatMap(c => c.kind === 'exercise' ? [c.ex] : []);
  if (!exercises.some(ex => ex.sets.some((_, si) => ticked(s, ex, si)))) return 0;
  const open = cards.findIndex(c => c.kind === 'exercise' && !exerciseComplete(c.ex, s));
  return open >= 0 ? open : cards.length - 1;
}

/** Where the deck goes after a set changes: the next card when that tick completed the exercise, else where it was. */
export const cardAfterTick = (current: number, count: number, wasComplete: boolean, isComplete: boolean) =>
  !wasComplete && isComplete ? clampCard(current + 1, count) : current;

/**
 * The rest a lifter can start by hand on an exercise card: after the last ticked set, or the first set when none is
 * ticked yet. Null when the plan gives that set no rest time.
 */
export function manualRest(ex: BlockItem, s: Session | undefined): {seconds: number; after: string} | null {
  let si = 0;
  ex.sets.forEach((_, i) => { if (ticked(s, ex, i)) si = i; });
  const seconds = ex.sets[si]?.rest;
  return seconds ? {seconds, after: `${ex.name} · set ${si + 1}`} : null;
}
