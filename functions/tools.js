// MCP tools over one user's tracker data. data is the interface in firestore.js (or a fake in tests).
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {blockSpans, validateProgram, strictPlanErrors, isoDate, overlapErrors, PLAN_TEMPLATE, profileErrors, applyPlanOps, SET_FIELDS, loggedIdErrors} from './program.js';

const text = value => ({content: [{type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2)}]});
const failure = message => ({isError: true, content: [{type: 'text', text: message}]});

// Logs of one block, at "{blockId}~w4-mon" and "{blockId}~w4". The prefix is removed.
function logsOf(blockId, docs, week) {
  const out = {};
  for (const [id, value] of Object.entries(docs)) {
    if (!id.startsWith(blockId + '~')) continue;
    const key = id.slice(blockId.length + 1);
    if (week != null && key !== 'w' + week && !key.startsWith('w' + week + '-')) continue;
    out[key] = value;
  }
  return out;
}

const FORMAT = `A program is a version 2 plan. The tracker works nothing out: every load, rep, RPE, label, chart and comparison
comes from the plan as written. A JSON document:
{version: 2, name, start: "YYYY-MM-DD" (a Monday), weeks (1-52), units: "kg" | "lb", distanceUnit?: "km" | "mi" | "m",
 sections?: [{title, items: [text]}]   rules, warnings and notes shown on the Block tab,
 warmup?: [text],
 checkin?: [{id, label, type: "number" | "scale" | "text", unit?, min?, max?}]   the weekly check-in form,
 readiness?: [same shape as checkin]   a short form at the top of every training day (e.g. energy, soreness 1-5), logged per session,
 weekMeta?: {"1": {label, rule?: text shown on every day of the week, scheme?: short text}},
 views?: {charts?: [{title, metrics: [metric], range?: {min, max}}], compare?: [{label, metric}], records?: [track]},
 days: {"w1-mon": {type: "train" | "recovery" | "rest", title?, text? (recovery/rest), warmup?: [text] (replaces the plan warm-up that day),
   items?: [{id, name, note?, rpe?, track?: series name (exercises with the same track form one line on charts, e.g. "Bench"),
     singles?: true for heavy singles, fields?: subset of ["load","reps","time","distance","rpe"] (default load, reps, rpe),
     extra?: [{id, label, type: "text" | "choice", options?: [text]}]   per-exercise notes, e.g. bar speed,
     rest?: seconds to rest after each set (whole number, 0-1800); the app starts a rest timer when a set is ticked,
     sets: [{load?, reps?, time?, distance?, rpe?, rest?: seconds, overrides the exercise's rest, opt?: true for optional sets}]}]}}}
load is the final weight in units (102.5) or text ("RPE 8", "Light"). Percentages are not accepted: work them out before saving.
reps is a number or text ("8-10", "30s"); time is seconds or text; distance a number in distanceUnit or text; rpe a number or text.
metric: "sets" | "volume" | "distance" | "time" (weekly totals, drawn as bars, alone in their chart) | "top:<track>" (heaviest
ticked set of that track) | "checkin:<id>" (a check-in field). top and checkin metrics are lines and can share a chart.
records lists tracks (e.g. "Bench", each a track in this plan) whose best sets the app shows: per rep count, the heaviest
ticked set across every block with that track and the same units. Nothing is estimated.
A plan without views shows no charts, no comparisons and no records.
Day keys are w{week}-{mon|tue|wed|thu|fri|sat|sun}. Days not listed are rest days.
Exercise ids are lowercase letters, digits and dashes, unique within a day.
Logged sets are matched to exercises by id: when editing a block that already has logs, keep the ids of exercises that were logged.
A save, edit or restore that takes a logged exercise out of its day (new id, removed, or its day replaced or removed) is refused.
To change a saved block, use edit_program with named ops and the revision from get_program; save_program is for new blocks
and whole rewrites.
Blocks may not overlap in dates.
lastChange: {at, reason} is set by save_program from its reason argument; a lastChange inside the document is ignored.
No longer accepted: version 1 programs, refs, rounding, rpeTable, estimate, and weekMeta ph, n, deload and test.

Example plan:
${JSON.stringify(PLAN_TEMPLATE, null, 2)}`;

// templates: the plan templates from loadTemplates (templates.js).
export function createMcpServer({uid, data, now, templates = []}) {
  const server = new McpServer({name: 'trackr', version: '1.0.0'});

  server.registerTool('list_blocks', {
    title: 'List training blocks',
    description: 'Lists every training block in the tracker in date order, '
      + 'and any uploaded program that fails validation with its errors.',
    annotations: {readOnlyHint: true},
  }, async () => {
    const programs = await data.programs(uid);
    const blocks = blockSpans(programs).map(b => {
      const end = new Date(b.start); end.setDate(end.getDate() + b.weeks * 7 - 1);
      return {id: b.id, name: b.name, start: isoDate(b.start), end: isoDate(end), weeks: b.weeks};
    });
    const invalid = Object.entries(programs).map(([id, p]) => ({id, name: p?.name, errors: validateProgram(id, p)})).filter(x => x.errors.length);
    return text({blocks, invalid});
  });

  server.registerTool('get_program', {
    title: 'Get a program',
    description: 'Returns one program document by id (from list_blocks), with its revision: the version that was read.',
    inputSchema: {id: z.string().describe('Program id from list_blocks')},
    annotations: {readOnlyHint: true},
  }, async ({id}) => {
    const r = await data.program(uid, id);
    if (!r) return failure(`No program with id "${id}". Call list_blocks to see the ids.`);
    return text({id, revision: r.revision, ...r.program});
  });

  server.registerTool('get_logs', {
    title: 'Get training logs',
    description: 'Returns what was logged for one block: per-session documents keyed like "w4-mon" '
      + '(sets: {exerciseId: {setIndex: {w: load, r: reps, rpe, time, dist, done}}}, extra: {exerciseId: {fieldId: value}}, '
      + 'ready: {readinessFieldId: value} (the plan\'s daily readiness answers), notes, done) '
      + 'and per-week documents keyed like "w4" (the plan\'s check-in fields, e.g. bw, sleep, note). Optionally one week only.',
    inputSchema: {
      block_id: z.string().describe('Block id from list_blocks'),
      week: z.number().int().min(1).max(52).optional().describe('Only this week'),
    },
    annotations: {readOnlyHint: true},
  }, async ({block_id, week}) => {
    const programs = await data.programs(uid);
    if (!programs[block_id]) return failure(`No block with id "${block_id}". Call list_blocks to see the ids.`);
    const [sessions, weeks] = await Promise.all([data.sessions(uid), data.weeks(uid)]);
    return text({block_id, week: week ?? null, sessions: logsOf(block_id, sessions, week), weeks: logsOf(block_id, weeks, week)});
  });

  server.registerPrompt('review_week', {
    title: 'Review my training week',
    description: 'Compares a logged week with the plan and its rules, and proposes changes to the next week. Saves only after you agree.',
    argsSchema: {
      block_id: z.string().optional().describe('Block id from list_blocks; default: the block running today'),
      week: z.string().regex(/^\d{1,2}$/).optional().describe('Week to review, e.g. 4; default: the last week with logged sessions'),
    },
  }, ({block_id, week}) => ({messages: [{role: 'user', content: {type: 'text', text: reviewWeekText(new Date(now()), block_id, week)}}]}));

  server.registerTool('list_templates', {
    title: 'List plan templates',
    description: 'Lists the ready-made plans a new block can start from: id, title, summary, weeks and the maxes it needs. '
      + 'Use get_template to read one and turn it into a plan.',
    annotations: {readOnlyHint: true},
  }, async () => text(templates.map(({id, title, summary, weeks, needs}) => ({id, title, summary, weeks, needs}))));

  server.registerTool('get_template', {
    title: 'Get a plan template',
    description: 'Returns one template with the lifter\'s maxes from the profile and the steps to turn it into a plan for save_program.',
    inputSchema: {id: z.string().describe('Template id from list_templates')},
    annotations: {readOnlyHint: true},
  }, async ({id}) => {
    const t = templates.find(x => x.id === id);
    if (!t) return failure(`No template with id "${id}". Call list_templates to see the ids.`);
    const maxes = (await data.profile(uid)).maxes || {};
    const missing = t.needs.filter(l => typeof maxes[l] !== 'number');
    return text({template: t, maxes: Object.fromEntries(t.needs.map(l => [l, typeof maxes[l] === 'number' ? maxes[l] : null])), missing,
      steps: templateSteps(t, missing)});
  });

  server.registerTool('program_format', {
    title: 'Program format',
    description: 'Explains the program document format with an example plan, and the rules save_program checks. Read this before writing a program.',
    annotations: {readOnlyHint: true},
  }, async () => text(FORMAT));

  server.registerTool('save_program', {
    title: 'Save a program',
    description: 'Creates or replaces a training block in the tracker: give its id and the program (a JSON document, see program_format). '
      + 'The program is validated and checked for date overlap with other blocks; nothing is saved if there are errors. '
      + 'A replaced program is kept in its version history and can be restored. When changing a running block, give a reason.',
    inputSchema: {
      id: z.string().describe('Program id: 1-40 lowercase letters, digits or dashes, e.g. spring-block-2027'),
      program: z.record(z.string(), z.any()).describe('Program document'),
      reason: z.string().trim().min(1).max(300).optional()
        .describe('Why the plan changed, in one line tied to what was logged, e.g. "W5 bench -2.5 kg: W4 top set was RPE 9.5, planned 8". '
          + 'The app shows it to the lifter. Leave it out for a new block.'),
    },
    annotations: {destructiveHint: true},
  }, async ({id, program, reason}) => {
    // lastChange is written here, never taken from the document: a save without a reason clears an older one.
    // revision comes from get_program and describes the stored copy, so it is never part of a plan.
    const doc = {...program};
    delete doc.lastChange;
    delete doc.revision;
    if (reason) doc.lastChange = {at: new Date(now()).toISOString(), reason};
    const outdated = strictPlanErrors(doc);
    if (outdated.length) return failure('Not saved. Problems:\n' + outdated.join('\n'));
    const programs = await data.programs(uid);
    const problems = validateProgram(id, doc).concat(validateProgram(id, doc).length ? [] : overlapErrors(id, doc, blockSpans(programs)));
    if (problems.length) return failure('Not saved. Problems:\n' + problems.join('\n'));
    const r = await data.saveProgram(uid, id, doc, now(), logs => loggedIdErrors(doc, logs));
    if (r.errors) return failure('Not saved. Problems:\n' + r.errors.join('\n'));
    return text({saved: id, replaced: r.replaced, previousVersion: r.versionId,
      note: r.replaced ? 'The previous version is kept; restore_program_version can bring it back.' : 'New block saved. It appears in the app\'s block picker.'});
  });

  const setValues = z.object(Object.fromEntries([...SET_FIELDS.map(f => [f, z.union([z.number(), z.string()]).nullable().optional()]),
    ['rest', z.number().int().nullable().optional()], ['opt', z.boolean().nullable().optional()]]));
  const place = {after: z.string().optional().describe('Exercise id to place it after'), before: z.string().optional().describe('Exercise id to place it before')};
  const day = z.string().describe('Day key, e.g. w5-mon');
  const exercise = z.string().describe('Exercise id in that day');
  const PlanOp = z.discriminatedUnion('op', [
    z.object({op: z.literal('update_set'), day, exercise, set: z.number().int().describe('Set number from 1'),
      fields: setValues.describe('Fields to change; null removes one')}),
    z.object({op: z.literal('add_set'), day, exercise, values: setValues.describe('The new set'),
      at: z.number().int().optional().describe('Set number it becomes; default: after the last')}),
    z.object({op: z.literal('remove_set'), day, exercise, set: z.number().int().describe('Set number from 1')}),
    z.object({op: z.literal('update_exercise'), day, exercise,
      fields: z.record(z.string(), z.any()).describe('Any of name, note, rpe, rest, track, fields, extra, singles; null removes one. Never id or sets.')}),
    z.object({op: z.literal('add_exercise'), day, exercise: z.record(z.string(), z.any()).describe('The whole exercise, with id, name and sets'), ...place}),
    z.object({op: z.literal('remove_exercise'), day, exercise}),
    z.object({op: z.literal('move_exercise'), day, exercise, ...place}),
    z.object({op: z.literal('set_day'), day, value: z.record(z.string(), z.any()).describe('The whole day')}),
    z.object({op: z.literal('remove_day'), day}),
    z.object({op: z.literal('set_plan_field'), field: z.string().describe('name, sections, warmup, checkin, readiness, views or weekMeta.<week>'),
      value: z.any().describe('New value; null removes the field')}),
  ]);

  server.registerTool('edit_program', {
    title: 'Edit a program',
    description: 'Changes a saved block with named ops, so only what changes is sent: e.g. one set\'s load, an exercise added or moved, '
      + 'a day replaced. Days are keyed like w5-mon, exercises named by id, sets numbered from 1. The ops apply in order, and the '
      + 'result is checked like save_program; nothing is saved if any op or check fails. Give the revision from get_program: '
      + 'if the block changed since, nothing is saved. dry_run shows the changed days and fields without saving. '
      + 'The replaced version is kept in history. When changing a running block, give a reason.',
    inputSchema: {
      id: z.string().describe('Program id from list_blocks'),
      revision: z.string().describe('revision from get_program'),
      ops: z.array(PlanOp).min(1).max(200).describe('Edits, applied in order'),
      reason: z.string().trim().min(1).max(300).optional()
        .describe('Why the plan changed, in one line tied to what was logged. The app shows it to the lifter.'),
      dry_run: z.boolean().optional().describe('Check the edit and show the changes without saving'),
    },
    annotations: {destructiveHint: true},
  }, async ({id, revision, ops, reason, dry_run}) => {
    let before = null;
    // Applies the ops to the stored plan and checks the result as save_program does; lastChange is written here, as there.
    const edit = (program, logs) => {
      before = program;
      const r = applyPlanOps(program, ops);
      if (r.errors) return r;
      const doc = r.plan;
      delete doc.lastChange;
      if (reason) doc.lastChange = {at: new Date(now()).toISOString(), reason};
      const outdated = strictPlanErrors(doc), invalid = outdated.length ? outdated : validateProgram(id, doc);
      const problems = invalid.length ? invalid : loggedIdErrors(doc, logs);
      return problems.length ? {errors: problems.map(m => 'after the edit: ' + m)} : {program: doc};
    };
    const missing = () => failure(`No program with id "${id}". Call list_blocks to see the ids.`);
    const stale = current => failure(`Not saved: the block changed since revision ${revision} was read (now ${current}). `
      + 'Call get_program again and redo the edit on what is there now.');
    if (dry_run) {
      const cur = await data.program(uid, id);
      if (!cur) return missing();
      if (cur.revision !== revision) return stale(cur.revision);
      const r = edit(cur.program, logsOf(id, await data.sessions(uid)));
      if (r.errors) return failure('Would not save. Problems:\n' + r.errors.join('\n'));
      return text({dry_run: true, saved: false, changes: planChanges(before, r.program)});
    }
    const r = await data.editProgram(uid, id, revision, edit, now());
    if (r.status === 'missing') return missing();
    if (r.status === 'stale') return stale(r.revision);
    if (r.status === 'refused') return failure('Not saved. Problems:\n' + r.errors.join('\n'));
    const after = await data.program(uid, id);
    return text({saved: id, revision: after?.revision ?? null, previousVersion: r.versionId,
      changed: planChanges(before, r.program).map(c => c.day ?? c.field),
      note: 'The previous version is kept; restore_program_version can bring it back.'});
  });

  server.registerTool('delete_program', {
    title: 'Delete a program',
    description: 'Deletes a program. Its logs stay in the tracker and the program is kept in version history.',
    inputSchema: {id: z.string().describe('Program id from list_blocks')},
    annotations: {destructiveHint: true},
  }, async ({id}) => {
    const r = await data.deleteProgram(uid, id, now());
    if (!r.existed) return failure(`No program with id "${id}".`);
    return text({deleted: id, savedVersion: r.versionId});
  });

  server.registerTool('list_program_versions', {
    title: 'List program versions',
    description: 'Lists earlier versions of a program (kept whenever save_program replaced it or delete_program removed it), newest first.',
    inputSchema: {id: z.string().describe('Program id')},
    annotations: {readOnlyHint: true},
  }, async ({id}) => text(await data.versions(uid, id)));

  server.registerTool('restore_program_version', {
    title: 'Restore a program version',
    description: 'Puts an earlier version back as the current program. The version it replaces is itself kept in history.',
    inputSchema: {version_id: z.string().describe('versionId from list_program_versions')},
    annotations: {destructiveHint: true},
  }, async ({version_id}) => {
    const v = await data.version(uid, version_id);
    if (!v) return failure(`No version "${version_id}".`);
    const outdated = strictPlanErrors(v.program);
    if (outdated.length) return failure('Not restored. This version uses the old format, which the tracker no longer reads:\n' + outdated.join('\n')
      + '\nTo bring it back, write it with final numbers and save it with save_program.');
    const programs = await data.programs(uid);
    const problems = validateProgram(v.programId, v.program).concat(overlapErrors(v.programId, v.program, blockSpans(programs)));
    if (problems.length) return failure('Not restored. Problems:\n' + problems.join('\n'));
    const r = await data.saveProgram(uid, v.programId, v.program, now(), logs => loggedIdErrors(v.program, logs));
    if (r.errors) return failure('Not restored. Problems:\n' + r.errors.join('\n'));
    return text({restored: v.programId, fromVersion: version_id, previousVersion: r.versionId});
  });

  server.registerTool('get_profile', {
    title: 'Get the lifter profile',
    description: 'Returns the lifter\'s profile: weight class, height, date of birth, years training, current maxes (kg, for reference: '
      + 'plans carry their own loads), goals and notes such as injuries and meet dates, and the bar and plates owned. Read it before writing a plan.',
    annotations: {readOnlyHint: true},
  }, async () => text(await data.profile(uid)));

  server.registerTool('save_profile', {
    title: 'Update the lifter profile',
    description: 'Updates the lifter\'s profile. Give only the fields to change; the others are kept, and null clears a field. '
      + 'Fields: weightClass (text), heightCm (100-250), birthDate (YYYY-MM-DD), trainingYears (0-80), '
      + 'maxes {squat, bench, deadlift} in kg, goals (text), notes (text), bar (kg, 5-50) and plates [{weight: kg, pairs}] '
      + '(the whole list; used by the app\'s plate calculator). The lifter sees the change in the app.',
    inputSchema: {profile: z.record(z.string(), z.any()).describe('The fields to change, e.g. {"maxes": {"squat": 185}}')},
    annotations: {destructiveHint: false, idempotentHint: true},
  }, async ({profile}) => {
    const problems = profileErrors(profile);
    if (problems.length) return failure('Not saved. Problems:\n' + problems.join('\n'));
    await data.saveProfile(uid, profile);
    return text({saved: Object.keys(profile), profile: await data.profile(uid)});
  });

  return server;
}

// What an edit changed: each day and top-level field whose value differs, with both values (null when absent).
// lastChange is left out: the tool sets it from the reason.
export function planChanges(before, after) {
  const differ = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
  const keys = (a, b) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])];
  const out = [];
  for (const field of keys(before, after)) {
    if (field === 'days' || field === 'lastChange' || !differ(before[field], after[field])) continue;
    out.push({field, before: before[field] ?? null, after: after[field] ?? null});
  }
  for (const day of keys(before.days, after.days).sort()) {
    const a = before.days?.[day], b = after.days?.[day];
    if (differ(a, b)) out.push({day, before: a ?? null, after: b ?? null});
  }
  return out;
}

// The review_week prompt: the steps for Claude to compare a week with the plan and propose the next one.
export function reviewWeekText(today, blockId, week) {
  return [
    `Review my training week in trackr and propose changes to the next week. Today is ${today.toISOString().slice(0, 10)}.`,
    `Block: ${blockId ? `"${blockId}"` : 'the one running today (call list_blocks)'}. Week: ${week ? `week ${week}` : 'the last week with logged sessions'}.`,
    '',
    '1. Call get_profile, get_program for the block, and get_logs for that week and the week before.',
    '2. Compare what I logged with what the plan prescribed, per exercise: loads, reps and RPE against the targets, sets skipped or added. '
      + 'Read my daily readiness answers (ready in each session), the weekly check-in and my session notes.',
    '3. Apply the plan\'s own rules: its sections and the week rules in weekMeta. If the plan has no rules for adjusting, say so, '
      + 'and name the conservative rule you use instead.',
    '4. Propose changes to the next week only: final loads, reps and sets per exercise, each with one line of reason tied to a logged number. '
      + 'Keep exercise ids unchanged and leave past weeks as they are. Give final numbers: no percentages, no estimated maxes.',
    '5. Wait for my answer. Only when I agree, call edit_program with the ops for those changes, the revision from get_program '
      + 'and a one-line reason. Do not resend the whole plan.',
  ].join('\n');
}

// How Claude turns a template into a plan: the arithmetic is Claude's, done once before saving; the app shows final loads.
export function templateSteps(t, missing) {
  return [
    missing.length ? `First ask the lifter for their ${missing.join(', ')} max (kg), and save it with save_profile once they agree.` : null,
    `Replace every load {pct, of} with pct × the lifter's ${t.needs.join('/')} max, rounded to the nearest ${t.rounding} kg. Leave text loads as they are.`,
    'Set plan.start to a Monday: the next one unless the lifter says otherwise. It must not overlap another block (list_blocks).',
    `Pick an id such as ${t.id}-<start date>, and a name if the lifter wants one.`,
    'Show the lifter the week 1 main-lift loads and ask before saving.',
    'Then call save_program with the id and the filled plan (no reason: it is a new block).',
  ].filter(Boolean).map((x, i) => `${i + 1}. ${x}`).join('\n');
}

