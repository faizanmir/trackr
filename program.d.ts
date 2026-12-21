// Types for program.js, which stays plain JavaScript because the MCP server (functions/) imports it too.
// Keep in step with program.js: TypeScript reads this file instead of program.js.

export type Phase = 'vol' | 'int' | 'del' | 'test';
export type SetField = 'load' | 'reps' | 'time' | 'distance' | 'rpe';
export type LogKey = 'w' | 'r' | 'rpe' | 'time' | 'dist';

export interface PercentLoad { pct: number; of: string; plus?: number }
/** A number in the plan's units, a percentage of a reference value, or text such as "RPE 8". */
export type Load = number | string | PercentLoad;

export interface PlanSet {
  load?: Load;
  reps?: number | string;
  time?: number | string;
  distance?: number | string;
  rpe?: number | string;
  /** Seconds to rest after this set; overrides the exercise's rest. */
  rest?: number;
  opt?: boolean;
}
export interface ExtraField { id: string; label: string; type: 'text' | 'choice'; options?: string[] }
export interface PlanItem {
  id: string;
  name: string;
  note?: string;
  rpe?: string;
  track?: string;
  singles?: boolean;
  estimate?: string;
  fields?: SetField[];
  extra?: ExtraField[];
  /** Seconds to rest after each set, 0-1800. */
  rest?: number;
  sets: PlanSet[];
}
export interface PlanDay {
  type: 'train' | 'recovery' | 'rest';
  title?: string;
  text?: string;
  warmup?: string[];
  items?: PlanItem[];
}
export interface CheckinField {
  id: string;
  label: string;
  type: 'number' | 'scale' | 'text';
  unit?: string;
  min?: number;
  max?: number;
}
export interface WeekMeta {
  label?: string;
  ph?: Phase;
  n?: number;
  deload?: boolean;
  test?: boolean;
  rule?: string;
  scheme?: string;
}
export interface Ref { name: string; value: number | null }
export interface RpeRow { rpe: number; pct: number }
/** A version 2 plan, as documented above validatePlanV2() in program.js. */
export interface Plan {
  version: 2;
  name: string;
  start: string;
  weeks: number;
  units: 'kg' | 'lb';
  rounding?: number;
  distanceUnit?: 'km' | 'mi' | 'm';
  refs?: Record<string, Ref>;
  rpeTable?: RpeRow[];
  sections?: { title: string; items: string[] }[];
  warmup?: string[];
  checkin?: CheckinField[];
  /** Asked at the top of every training day, logged in the session as ready: {id: value}. Same shape as checkin. */
  readiness?: CheckinField[];
  weekMeta?: Record<string, WeekMeta>;
  views?: PlanViews;
  /** Set by the MCP save_program from its reason; shown in the app. */
  lastChange?: { at: string; reason: string };
  days: Record<string, PlanDay>;
}
/** "sets" | "volume" | "distance" | "time" | "top:<track>" | "checkin:<id>" */
export type Metric = string;
export interface PlanViews {
  charts?: { title: string; metrics: Metric[]; range?: { min: number; max: number } }[];
  compare?: { label: string; metric: Metric }[];
  /** Tracks whose best sets to list, per rep count, across every block. */
  records?: string[];
}
/** A version 1 program: loads as kg, text or a percent of one of the three 1RM inputs. */
export type ProgramV1 = Record<string, unknown>;
/** 1RM inputs for version 1 programs; null when not set. */
export interface OneRepMaxes { s: number | null; b: number | null; d: number | null }
export interface BlockSpan { id: string; name: string; start: Date; weeks: number }

export const MON: string[];
export function dstr(x: Date): string;
export const LIFTS: string[];
export function isObj(v: unknown): v is Record<string, unknown>;
export const PROGRAM_ID: RegExp;
export const DAYKEY: RegExp;
export const PHASES: Phase[];
export function parseDate(v: string | null | undefined): Date | null;
export function loadError(l: unknown): string | null;
export function validateProgram(id: string, p: unknown): string[];
export function slug(t: string): string;
/** A plan from the text of a JSON file; program is missing when the text is not a JSON object. */
export function parsePlanJSON(text: string): { program?: Plan; errors: string[] };
/** Reasons a plan can't be saved beyond validateProgram: version 1, refs, rounding, rpeTable, phases, estimate, percent loads. */
export function strictPlanErrors(p: unknown): string[];
export function programId(name: string, start: string): string;
export function overlapErrors(id: string, p: { start: string; weeks: number }, list: BlockSpan[]): string[];
export function isoDate(d: Date): string;
/** An example version 2 plan. */
export const PLAN_TEMPLATE: Plan;
export const SET_FIELDS: SetField[];
export const TOTAL_METRICS: string[];
export const DEFAULT_FIELDS: SetField[];
export const REF_ID: RegExp;
export const LOG_KEY: Record<SetField, LogKey>;
export function validatePlanV2(id: string, p: unknown): string[];
export function blockSpans(programs: Record<string, unknown>): BlockSpan[];

/** The lifter's profile at users/{uid}/settings/profile. Any field may be null, which clears it. */
export interface Profile {
  weightClass?: string | null;
  heightCm?: number | null;
  birthDate?: string | null;
  trainingYears?: number | null;
  maxes?: { squat?: number | null; bench?: number | null; deadlift?: number | null } | null;
  goals?: string | null;
  notes?: string | null;
  /** Barbell weight in kg. */
  bar?: number | null;
  /** The plates owned, by weight in kg, counted in pairs. */
  plates?: { weight: number; pairs: number }[] | null;
}
export const PROFILE_LIFTS: ('squat' | 'bench' | 'deadlift')[];
/** Problems with a profile fragment, each naming its field; empty when it can be saved. */
export function profileErrors(p: unknown): string[];

/** A ready-made plan in templates/: main-lift loads are {pct, of} placeholders that Claude fills from the profile maxes. */
export interface Template {
  id: string;
  title: string;
  summary: string;
  weeks: number;
  needs: ('squat' | 'bench' | 'deadlift')[];
  rounding: number;
  plan: Omit<Plan, 'start'>;
}
export function templateErrors(t: unknown): string[];


/** One named edit for applyPlanOps. Days by key ("w5-mon"), exercises by id, sets by number from 1; null removes a field. */
export type PlanOp =
  | { op: 'update_set'; day: string; exercise: string; set: number; fields: Partial<Record<SetField | 'rest' | 'opt', unknown>> }
  | { op: 'add_set'; day: string; exercise: string; values: PlanSet; at?: number }
  | { op: 'remove_set'; day: string; exercise: string; set: number }
  | { op: 'update_exercise'; day: string; exercise: string; fields: Record<string, unknown> }
  | { op: 'add_exercise'; day: string; exercise: PlanItem; after?: string; before?: string }
  | { op: 'remove_exercise'; day: string; exercise: string }
  | { op: 'move_exercise'; day: string; exercise: string; after?: string; before?: string }
  | { op: 'set_day'; day: string; value: PlanDay }
  | { op: 'remove_day'; day: string }
  | { op: 'set_plan_field'; field: string; value: unknown };
export const PLAN_OPS: PlanOp['op'][];
/** The plan with the ops applied in order, or one error naming the first op that couldn't apply. Never changes plan. */
export function applyPlanOps(plan: unknown, ops: unknown): { plan: Plan; errors?: undefined } | { plan?: undefined; errors: string[] };

/** The ids of the exercises with logs, per day key, from one block's sessions keyed by day ("w1-mon"). */
export function loggedExercises(logs: Record<string, unknown>): Record<string, string[]>;
/** One problem per logged exercise the plan no longer has in its day; empty when every one is kept. */
export function loggedIdErrors(plan: unknown, logs: Record<string, unknown>): string[];
