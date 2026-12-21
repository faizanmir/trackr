// Program model shared by the web app (src/) and the MCP server (functions/).
// Pure functions only: no DOM, no Firebase, no clock. functions/ gets a copy at deploy time (see firebase.json predeploy).

export const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export function dstr(x){return x.getDate()+' '+MON[x.getMonth()]}
export const LIFTS=['squat','bench','dead'];
export const isObj=v=>v&&typeof v==='object'&&!Array.isArray(v);
// Blocks are program documents in users/{uid}/programs/{id}. Their logs use document IDs prefixed "{id}~".
// Version 1 shape, still validated so stored version 1 programs can be listed as needing a fix:
// Shape: {name, start:"YYYY-MM-DD" (a Monday), weeks, notes?, warmup?:[text],
//   weekMeta?:{"1":{label, ph:"vol|int|del|test", n?, deload?, test?, rule?, scheme?}},
//   days:{"w1-mon":{type:"train|recovery|rest", title?, text?, warmup?:[text], items?:[{id, name, lift?, main?, singles?, rpe?, note?,
//     sets:[{load: kg number | {pct, of:"squat|bench|dead", plus?: kg} | text, reps, rpe?, opt?}]}]}}}
// A percent load is MROUND(1RM × pct, 2.5) + plus.
// Days that are not listed are rest days.
export const PROGRAM_ID=/^[a-z0-9-]{1,40}$/;
export const DAYKEY=/^w(\d+)-(mon|tue|wed|thu|fri|sat|sun)$/;
export const PHASES=['vol','int','del','test'];
export function parseDate(v){const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(v||'');if(!m)return null;const x=new Date(+m[1],m[2]-1,+m[3]);return x.getDate()===+m[3]?x:null}
export function loadError(l){
  if(typeof l==='number')return l>0&&l<1000?null:'kg must be between 0 and 1000';
  if(typeof l==='string')return l.trim()?null:'load is empty';
  if(isObj(l)){
    if(!LIFTS.includes(l.of)||typeof l.pct!=='number'||!(l.pct>0&&l.pct<=1.5))return 'a percent load needs pct (0–1.5) and of (squat, bench or dead)';
    if(l.plus!=null&&(typeof l.plus!=='number'||Math.abs(l.plus)>100))return 'plus must be a kg number between -100 and 100';
    return null}
  return 'load is required'}
// Returns a list of problems; an empty list means the program can be used. Version 2 plans are checked by validatePlanV2.
export function validateProgram(id,p){
  if(isObj(p)&&p.version===2)return validatePlanV2(id,p);
  const e=[];
  if(!PROGRAM_ID.test(id))e.push('id must be 1–40 lowercase letters, digits or dashes');
  if(!isObj(p))return e.concat('program is not an object');
  if(typeof p.name!=='string'||!p.name.trim())e.push('name is required');
  const st=parseDate(p.start);if(!st)e.push('start must be a date like 2026-12-21');else if(st.getDay()!==1)e.push('start must be a Monday');
  if(!Number.isInteger(p.weeks)||p.weeks<1||p.weeks>52)e.push('weeks must be a whole number from 1 to 52');
  if(!isObj(p.days)){e.push('days is required');return e}
  for(const [k,day] of Object.entries(p.days)){
    const m=DAYKEY.exec(k);if(!m){e.push(`${k}: day key must look like w1-mon`);continue}
    if(+m[1]<1||+m[1]>p.weeks)e.push(`${k}: week is outside 1–${p.weeks}`);
    if(!isObj(day)||!['train','recovery','rest'].includes(day.type)){e.push(`${k}: type must be train, recovery or rest`);continue}
    if(day.type!=='train')continue;
    if(day.warmup!=null&&(!Array.isArray(day.warmup)||!day.warmup.every(t=>typeof t==='string')))e.push(`${k}: warmup must be a list of text lines`);
    if(!Array.isArray(day.items)||!day.items.length){e.push(`${k}: a train day needs at least one exercise`);continue}
    const ids=new Set();
    day.items.forEach((it,i)=>{const at=`${k} exercise ${i+1}`;
      if(!isObj(it)){e.push(`${at}: not an object`);return}
      if(!PROGRAM_ID.test(it.id||''))e.push(`${at}: id must be lowercase letters, digits or dashes`);else if(ids.has(it.id))e.push(`${at}: duplicate id ${it.id}`);else ids.add(it.id);
      if(typeof it.name!=='string'||!it.name.trim())e.push(`${at}: name is required`);
      if(it.lift!=null&&!LIFTS.includes(it.lift))e.push(`${at}: lift must be squat, bench or dead`);
      if(!Array.isArray(it.sets)||!it.sets.length||it.sets.length>20){e.push(`${at}: needs 1–20 sets`);return}
      it.sets.forEach((x,j)=>{const le=loadError(x&&x.load);if(le)e.push(`${at} set ${j+1}: ${le}`);
        if(!x||!['number','string'].includes(typeof x.reps)||x.reps==='')e.push(`${at} set ${j+1}: reps is required`)})})}
  return e}
// ---------- Program upload ----------
// RFC 4180: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF, optional BOM.
export const slug=t=>String(t).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40);
// Program id from name and start date, e.g. "next-block-20261221". Re-uploading the same name and start replaces it.
export const programId=(name,start)=>(slug(name).slice(0,28)||'program')+'-'+String(start).replace(/-/g,'');
// Problems that depend on the other blocks: dates must not overlap any block except the one being replaced.
export function overlapErrors(id,p,list){const st=parseDate(p.start);if(!st||!p.weeks)return [];
  const end=new Date(st);end.setDate(end.getDate()+p.weeks*7);
  return list.filter(b=>b.id!==id).filter(b=>{const be=new Date(b.start);be.setDate(be.getDate()+b.weeks*7);return st<be&&b.start<end})
    .map(b=>`Dates overlap "${b.name}" (${dstr(b.start)} – ${dstr(new Date(b.start.getTime()+(b.weeks*7-1)*864e5))}). Pick a later start.`)}
export const isoDate=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
// An example plan, offered as a download by the app and shown by the MCP program_format tool.
export const PLAN_TEMPLATE={version:2,name:'Next block',start:'2027-01-04',weeks:1,units:'kg',
  sections:[{title:'Rules',items:['Stay under RPE 8 on the top set.']}],
  warmup:['5 min bike','Empty bar × 10'],
  checkin:[{id:'bw',label:'Bodyweight',type:'number',unit:'kg'},{id:'sleep',label:'Sleep',type:'scale',min:1,max:5},{id:'note',label:'Week notes',type:'text'}],
  readiness:[{id:'energy',label:'Energy',type:'scale',min:1,max:5},{id:'sore',label:'Soreness',type:'scale',min:1,max:5},{id:'note',label:'Anything off?',type:'text'}],
  weekMeta:{'1':{label:'Base',rule:'One top set, then back-off sets.',scheme:'1 × 5 + 2 × 5'}},
  views:{charts:[{title:'Sets done',metrics:['sets']},{title:'Top set (kg)',metrics:['top:Bench','top:Squat']},{title:'Bodyweight (kg)',metrics:['checkin:bw']}],
    compare:[{label:'Sets done',metric:'sets'},{label:'Bench top set',metric:'top:Bench'},{label:'Squat top set',metric:'top:Squat'},{label:'Sleep',metric:'checkin:sleep'}],
    records:['Bench','Squat']},
  days:{
    'w1-mon':{type:'train',title:'Upper',items:[
      {id:'bench',name:'Bench Press',track:'Bench',rpe:'7-8',note:'2ct pause',rest:180,extra:[{id:'speed',label:'Bar speed',type:'choice',options:['Fast','Normal','Slow','Grind']}],
        sets:[{load:90,reps:5,rest:240},{load:77.5,reps:5},{load:77.5,reps:5}]},
      {id:'row',name:'T-bar row',sets:[{load:'RPE 8',reps:10},{load:'RPE 8',reps:10},{load:'RPE 8',reps:10}]}]},
    'w1-wed':{type:'recovery',title:'Active recovery',text:'20-30 min easy cardio and stretching.'},
    'w1-thu':{type:'train',title:'Run',items:[{id:'run',name:'Easy run',fields:['time','distance','rpe'],sets:[{time:1800,distance:5,rpe:6}]}]},
    'w1-sat':{type:'train',title:'Lower',items:[
      {id:'squat',name:'Low bar squat',track:'Squat',sets:[{load:105,reps:4},{load:95,reps:4,opt:true}]}]}}};
// A plan from the text of a JSON file. errors says why it can't be read; the plan itself is checked by validateProgram.
export function parsePlanJSON(text){
  let p;try{p=JSON.parse(text)}catch(e){return {errors:['The file is not valid JSON: '+e.message]}}
  if(!isObj(p))return {errors:['The file must hold one plan object, like the template.']};
  return {program:p,errors:[]}}

// ---------- Plan format, version 2 ----------
// A plan carries all of its own numbers: final loads, units, labels, check-in fields, rules, charts and comparisons.
// The app and the MCP server only validate, display and log; they work nothing out.
//
// {version:2, name, start:"YYYY-MM-DD" (a Monday), weeks (1-52), units:"kg"|"lb", distanceUnit?:"km"|"mi"|"m",
//  sections?: [{title, items:[text]}]                       rules, warnings and notes for the whole plan
//  warmup?: [text],
//  checkin?: [{id, label, type:"number"|"scale"|"text", unit?, min?, max?}]   the weekly check-in form
//  readiness?: [same field shape as checkin]   asked at the top of every training day; logged in the session as ready:{id: value}
//  weekMeta?: {"1": {label, rule?, scheme?}},
//  views?: {charts?: [{title, metrics:[metric], range?: {min, max}}], compare?: [{label, metric}], records?: [track]}
//    records: tracks (e.g. "Bench") whose best sets to list: per rep count, the heaviest ticked set across every block,
//    matched by track name and units. Each must be a track in this plan.
//    what the Week log charts and the Compare tab show; a plan without views shows none. metric: "sets" | "volume" |
//    "distance" | "time" (weekly totals, drawn as bars, one per chart) | "top:<track>" (heaviest ticked set of that
//    track) | "checkin:<id>" (a check-in field); "top:" and "checkin:" metrics are drawn as lines and can share a chart.
//  days: {"w1-mon": {type:"train"|"recovery"|"rest", title?, text?, warmup?:[text],
//    items?: [{id, name, note?, rpe?, track?: series name for charts (exercises with the same name form one line, e.g. "Bench"),
//      singles?: true for heavy singles,
//      fields?: subset of ["load","reps","time","distance","rpe"]   what is logged per set; default load, reps, rpe,
//      extra?: [{id, label, type:"text"|"choice", options?:[text]}]   per-exercise notes, e.g. bar speed,
//      rest?: seconds to rest after each set (0-1800); the app starts a rest timer when a set is ticked,
//      sets: [{load?, reps?, time?, distance?, rpe?, rest?: seconds, overrides the exercise's rest, opt?: true if optional}]}]}}}
//    (lists hold objects, not lists: Firestore cannot store an array directly inside an array)
// lastChange?: {at: ISO time, reason} is written by the MCP save_program from its reason argument, never from the document.
// load: a number in units, or text. time: seconds or text ("20:00"). distance: a number in distanceUnit, or text.
// reps: a number or text ("8-10", "30s"). Days that are not listed are rest days.
// validatePlanV2 still accepts the old fields refs, rounding, rpeTable, estimate, percent loads {pct, of, plus} and
// weekMeta ph, n, deload, test, so stored plans that hold them keep loading; strictPlanErrors refuses them on save.
export const SET_FIELDS=['load','reps','time','distance','rpe'];
export const TOTAL_METRICS=['sets','volume','distance','time'];
// Problems that stop a plan being saved, on top of validateProgram: version 1, and the fields the app used to work
// numbers out from. Stored plans may still hold those fields; the app ignores them.
export function strictPlanErrors(p){
  if(!isObj(p))return ['the program must be an object'];
  if(p.version!==2)return ['version must be 2: see program_format'];
  const e=[];
  if(p.refs!=null)e.push('refs is no longer part of the format: give every load as a final number');
  if(p.rounding!=null)e.push('rounding is no longer part of the format: give every load as a final number');
  if(p.rpeTable!=null)e.push('rpeTable is no longer part of the format: the app no longer estimates maxes');
  if(isObj(p.weekMeta))for(const [w,m] of Object.entries(p.weekMeta))if(isObj(m))for(const f of ['ph','n','deload','test'])
    if(m[f]!=null)e.push(`weekMeta.${w}.${f} is no longer part of the format: put the phase name in label`);
  if(isObj(p.days))for(const [k,d] of Object.entries(p.days))if(isObj(d)&&Array.isArray(d.items))d.items.forEach((it,i)=>{
    if(!isObj(it))return;const at=`${k} exercise ${i+1}`;
    if(it.estimate!=null)e.push(`${at}: estimate is no longer part of the format: the app no longer estimates maxes`);
    if(Array.isArray(it.sets))it.sets.forEach((x,j)=>{if(isObj(x)&&isObj(x.load))e.push(`${at} set ${j+1}: load must be a final number or text; percentages are not worked out`)})});
  return e}
// Problems with a form of fields (the weekly check-in, or daily readiness): name is the plan field it sits in.
function formErrors(list,name){
  if(!Array.isArray(list))return [`${name} must be a list of fields`];
  const e=[],ids=new Set();
  list.forEach((c,i)=>{const at=`${name} field ${i+1}`;
    if(!isObj(c)){e.push(`${at}: not an object`);return}
    if(!REF_ID.test(c.id||''))e.push(`${at}: id must be lowercase letters, digits, _ or -`);else if(ids.has(c.id))e.push(`${at}: duplicate id ${c.id}`);else ids.add(c.id);
    if(!isText(c.label))e.push(`${at}: label is required`);
    if(!CHECKIN_TYPES.includes(c.type))e.push(`${at}: type must be number, scale or text`);
    if(c.type==='scale'&&(c.min!=null||c.max!=null)&&!(Number.isInteger(c.min)&&Number.isInteger(c.max)&&c.min<c.max&&c.max-c.min<=10))e.push(`${at}: a scale needs whole-number min < max, at most 10 apart`)});
  return e}
// Problems with a plan's views, given its check-in fields and days (for the tracks that records may name).
function viewErrors(v,checkin,days){
  const e=[];if(!isObj(v))return ['views must be an object'];
  const ids=new Set(Array.isArray(checkin)?checkin.filter(isObj).map(c=>c.id):[]);
  const metricError=m=>{if(typeof m!=='string')return 'a metric must be text';
    if(TOTAL_METRICS.includes(m))return null;
    if(/^top:./.test(m))return null;
    if(/^checkin:/.test(m))return ids.has(m.slice(8))?null:`${m}: no check-in field with that id`;
    return `${m}: must be sets, volume, distance, time, top:<track> or checkin:<id>`};
  if(v.charts!=null){
    if(!Array.isArray(v.charts))e.push('views.charts must be a list');
    else v.charts.forEach((c,i)=>{const at=`views chart ${i+1}`;
      if(!isObj(c)){e.push(`${at}: not an object`);return}
      if(!isText(c.title))e.push(`${at}: title is required`);
      if(!Array.isArray(c.metrics)||!c.metrics.length){e.push(`${at}: metrics must be a non-empty list`);return}
      for(const m of c.metrics){const me=metricError(m);if(me)e.push(`${at}: ${me}`)}
      if(c.metrics.some(m=>TOTAL_METRICS.includes(m))&&c.metrics.length>1)e.push(`${at}: a weekly total (${TOTAL_METRICS.join(', ')}) must be the chart's only metric`);
      if(c.range!=null&&!(isObj(c.range)&&typeof c.range.min==='number'&&typeof c.range.max==='number'&&c.range.min<c.range.max))e.push(`${at}: range must be {min, max} with min below max`)})}
  if(v.compare!=null){
    if(!Array.isArray(v.compare))e.push('views.compare must be a list');
    else v.compare.forEach((r,i)=>{const at=`views compare row ${i+1}`;
      if(!isObj(r)){e.push(`${at}: not an object`);return}
      if(!isText(r.label))e.push(`${at}: label is required`);
      const me=metricError(r.metric);if(me)e.push(`${at}: ${me}`)})}
  if(v.records!=null){
    if(!Array.isArray(v.records)||v.records.length>20||!v.records.every(isText))e.push('views.records must be a list of up to 20 track names');
    else{const tracks=planTracks(days),seen=new Set();
      for(const t of v.records){
        if(seen.has(t))e.push(`views.records: ${t} is listed twice`);seen.add(t);
        if(!tracks.has(t))e.push(`views.records: no exercise in this plan has track "${t}"${tracks.size?` (tracks: ${[...tracks].join(', ')})`:''}`)}}}
  return e}
// Every track name the plan's exercises use.
function planTracks(days){
  const out=new Set();
  if(isObj(days))for(const d of Object.values(days))if(isObj(d)&&Array.isArray(d.items))for(const it of d.items)if(isObj(it)&&isText(it.track))out.add(it.track);
  return out}
export const DEFAULT_FIELDS=['load','reps','rpe'];
export const REF_ID=/^[a-z0-9_-]{1,40}$/;
const UNITS=['kg','lb'],DIST_UNITS=['km','mi','m'],CHECKIN_TYPES=['number','scale','text'],EXTRA_TYPES=['text','choice'];
const isText=v=>typeof v==='string'&&v.trim()!=='';
const isTextList=v=>Array.isArray(v)&&v.every(t=>typeof t==='string');
const posNum=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
const isRest=v=>Number.isInteger(v)&&v>=0&&v<=1800;
const REST_RULE='rest must be a whole number of seconds from 0 to 1800';
// Path of the first list that sits directly inside another list, or null. Firestore rejects such documents.
function nestedListAt(v,path){
  if(Array.isArray(v)){for(let i=0;i<v.length;i++){const at=`${path}[${i}]`;if(Array.isArray(v[i]))return at;const x=nestedListAt(v[i],at);if(x)return x}return null}
  if(isObj(v))for(const [k,x] of Object.entries(v)){const r=nestedListAt(x,path?path+'.'+k:k);if(r)return r}
  return null}
// Where each logged field is stored in a session's sets: {"<exerciseId>": {"<setIndex>": {w, r, rpe, time, dist, done}}}.
// Extra fields are stored as extra: {"<exerciseId>": {"<fieldId>": value}}.
export const LOG_KEY={load:'w',reps:'r',rpe:'rpe',time:'time',distance:'dist'};
function planLoadError(l,refs){
  if(posNum(l))return l<10000?null:'load is too large';
  if(isText(l))return null;
  if(isObj(l)){
    if(!(l.of in refs))return `load refers to "${l.of}", which is not in refs`;
    if(!posNum(l.pct)||l.pct>2)return 'pct must be a number above 0 and at most 2';
    if(l.plus!=null&&(typeof l.plus!=='number'||!Number.isFinite(l.plus)||Math.abs(l.plus)>1000))return 'plus must be a number';
    return null}
  return 'load must be a number, text, or {pct, of}'}

export function validatePlanV2(id,p){
  const e=[];
  if(!PROGRAM_ID.test(id))e.push('id must be 1–40 lowercase letters, digits or dashes');
  if(typeof p.name!=='string'||!p.name.trim())e.push('name is required');
  const st=parseDate(p.start);if(!st)e.push('start must be a date like 2026-12-21');else if(st.getDay()!==1)e.push('start must be a Monday');
  if(!Number.isInteger(p.weeks)||p.weeks<1||p.weeks>52)e.push('weeks must be a whole number from 1 to 52');
  if(!UNITS.includes(p.units))e.push('units must be kg or lb');
  // rounding only applies to percent loads, so a plan with final numbers needs none.
  const usesPercent=isObj(p.days)&&Object.values(p.days).some(d=>isObj(d)&&Array.isArray(d.items)&&d.items.some(it=>isObj(it)&&Array.isArray(it.sets)&&it.sets.some(x=>isObj(x)&&isObj(x.load))));
  if(p.rounding!=null||usesPercent){if(!posNum(p.rounding)||p.rounding>100)e.push('rounding must be a number above 0, e.g. 2.5')}
  if(p.distanceUnit!=null&&!DIST_UNITS.includes(p.distanceUnit))e.push('distanceUnit must be km, mi or m');
  const nested=nestedListAt(p,'');if(nested)e.push(`${nested}: a list directly inside a list can't be stored (use a list of objects)`);
  const refs=p.refs==null?{}:p.refs;
  if(!isObj(refs))e.push('refs must be an object');
  else for(const [k,r] of Object.entries(refs)){
    if(!REF_ID.test(k))e.push(`refs: "${k}" must be lowercase letters, digits, _ or -`);
    if(!isObj(r)||!isText(r.name))e.push(`refs.${k}: name is required`);
    else if(r.value!==null&&!posNum(r.value))e.push(`refs.${k}: value must be a positive number, or null if not known yet`)}
  if(p.rpeTable!=null&&(!Array.isArray(p.rpeTable)||!p.rpeTable.every(x=>isObj(x)&&typeof x.rpe==='number'&&posNum(x.pct)&&x.pct<=1)))
    e.push('rpeTable must be a list of {rpe, pct}, pct a fraction of the max, at most 1');
  if(p.sections!=null&&(!Array.isArray(p.sections)||!p.sections.every(x=>isObj(x)&&isText(x.title)&&isTextList(x.items))))
    e.push('sections must be a list of {title, items:[text]}');
  if(p.warmup!=null&&!isTextList(p.warmup))e.push('warmup must be a list of text lines');
  if(p.checkin!=null)e.push(...formErrors(p.checkin,'checkin'));
  if(p.readiness!=null)e.push(...formErrors(p.readiness,'readiness'));
  if(p.views!=null)e.push(...viewErrors(p.views,p.checkin,p.days));
  if(!isObj(p.days)){e.push('days is required');return e}
  for(const [k,day] of Object.entries(p.days)){
    const m=DAYKEY.exec(k);if(!m){e.push(`${k}: day key must look like w1-mon`);continue}
    if(+m[1]<1||+m[1]>p.weeks)e.push(`${k}: week is outside 1–${p.weeks}`);
    if(!isObj(day)||!['train','recovery','rest'].includes(day.type)){e.push(`${k}: type must be train, recovery or rest`);continue}
    if(day.warmup!=null&&!isTextList(day.warmup))e.push(`${k}: warmup must be a list of text lines`);
    if(day.type!=='train')continue;
    if(!Array.isArray(day.items)||!day.items.length){e.push(`${k}: a train day needs at least one exercise`);continue}
    const ids=new Set();
    day.items.forEach((it,i)=>{const at=`${k} exercise ${i+1}`;
      if(!isObj(it)){e.push(`${at}: not an object`);return}
      if(!PROGRAM_ID.test(it.id||''))e.push(`${at}: id must be lowercase letters, digits or dashes`);else if(ids.has(it.id))e.push(`${at}: duplicate id ${it.id}`);else ids.add(it.id);
      if(!isText(it.name))e.push(`${at}: name is required`);
      if(it.track!=null&&!isText(it.track))e.push(`${at}: track must be a series name`);
      const fields=it.fields==null?DEFAULT_FIELDS:it.fields;
      if(!Array.isArray(fields)||!fields.length||!fields.every(f=>SET_FIELDS.includes(f)))e.push(`${at}: fields must be a list drawn from ${SET_FIELDS.join(', ')}`);
      if(it.estimate!=null&&(!isObj(refs)||!(it.estimate in refs)))e.push(`${at}: estimate refers to "${it.estimate}", which is not in refs`);
      if(it.estimate!=null&&!p.rpeTable)e.push(`${at}: estimate needs an rpeTable`);
      if(it.extra!=null){
        if(!Array.isArray(it.extra))e.push(`${at}: extra must be a list`);
        else it.extra.forEach((x,j)=>{if(!isObj(x)||!REF_ID.test(x.id||'')||!isText(x.label)||!EXTRA_TYPES.includes(x.type)||(x.type==='choice'&&!(isTextList(x.options)&&x.options.length)))
          e.push(`${at} extra ${j+1}: needs id, label, type text or choice, and options for a choice`)})}
      if(it.rest!=null&&!isRest(it.rest))e.push(`${at}: ${REST_RULE}`);
      if(!Array.isArray(it.sets)||!it.sets.length||it.sets.length>50){e.push(`${at}: needs 1–50 sets`);return}
      it.sets.forEach((x,j)=>{const as=`${at} set ${j+1}`;
        if(!isObj(x)){e.push(`${as}: not an object`);return}
        if(x.rest!=null&&!isRest(x.rest))e.push(`${as}: ${REST_RULE}`);
        for(const f of Object.keys(x)){if(f==='opt'||f==='rest')continue;
          if(!SET_FIELDS.includes(f)){e.push(`${as}: unknown field ${f}`);continue}
          if(Array.isArray(fields)&&!fields.includes(f))e.push(`${as}: ${f} is not in this exercise's fields`)}
        if(x.load!=null){const le=planLoadError(x.load,isObj(refs)?refs:{});if(le)e.push(`${as}: ${le}`)}
        for(const f of ['reps','time','distance','rpe'])if(x[f]!=null&&!posNum(x[f])&&!isText(x[f])&&!(f==='rpe'&&x[f]===0))e.push(`${as}: ${f} must be a number or text`)})})}
  return e}


// ---------- Templates ----------
// templates/<id>.json: a ready-made plan to start from. Its main-lift loads are placeholders {pct, of}: a fraction of the
// lifter's max of that lift (of: squat, bench or deadlift). Claude turns each into a final load (pct x the profile max,
// rounded to the nearest rounding) and picks a start Monday before save_program, which refuses placeholders.
// {id, title, summary, weeks, needs: [lift], rounding: kg, plan: {version 2 plan without start}}
export function templateErrors(t){
  if(!isObj(t))return ['the template must be an object'];
  const e=[];
  if(!PROGRAM_ID.test(t.id||''))e.push('id must be 1–40 lowercase letters, digits or dashes');
  for(const k of ['title','summary'])if(!isText(t[k]))e.push(`${k} is required`);
  if(!Array.isArray(t.needs)||!t.needs.length||!t.needs.every(l=>PROFILE_LIFTS.includes(l)))e.push(`needs must list lifts from ${PROFILE_LIFTS.join(', ')}`);
  if(!posNum(t.rounding)||t.rounding>10)e.push('rounding must be a number of kg above 0, at most 10');
  if(!isObj(t.plan))return e.concat('plan is required');
  if(t.plan.start!=null)e.push('plan.start must be left out: it is chosen when the template is used');
  if(t.weeks!==t.plan.weeks)e.push('weeks must equal plan.weeks');
  // The plan is checked as it will be saved: each placeholder stands in for a final load, and is checked on its own.
  const needs=new Set(Array.isArray(t.needs)?t.needs:[]),filled=JSON.parse(JSON.stringify(t.plan));filled.start='2001-01-01';
  if(isObj(filled.days))for(const [k,d] of Object.entries(filled.days))if(isObj(d)&&Array.isArray(d.items))d.items.forEach((it,i)=>{
    if(isObj(it)&&Array.isArray(it.sets))it.sets.forEach((x,j)=>{if(!isObj(x)||!isObj(x.load))return;
      const {pct,of}=x.load,at=`${k} exercise ${i+1} set ${j+1}`;
      if(!needs.has(of))e.push(`${at}: load is a share of "${of}", which needs does not list`);
      if(!posNum(pct)||pct>1.1)e.push(`${at}: pct must be a number above 0 and at most 1.1`);
      x.load=1})});
  e.push(...strictPlanErrors(filled).map(m=>'plan: '+m),...validatePlanV2(t.id||'template',filled).map(m=>'plan: '+m));
  return e}

// ---------- Lifter profile ----------
// users/{uid}/settings/profile: who the lifter is, for display and for Claude to read. The app works nothing out from it.
// {weightClass?: text, heightCm?: number, birthDate?: "YYYY-MM-DD", trainingYears?: number,
//  maxes?: {squat?, bench?, deadlift?: kg or null}, goals?: text, notes?: text,
//  bar?: kg (5-50), plates?: [{weight: kg, pairs}]   the barbell and plates the lifter owns, for the plate calculator}
// Any field may be null, which clears it.
export const PROFILE_LIFTS=['squat','bench','deadlift'];
const PROFILE_TEXT={weightClass:40,goals:4000,notes:4000};
// Problems with a profile fragment, each naming its field. An empty list means it can be saved.
export function profileErrors(p){
  if(!isObj(p))return ['the profile must be an object'];
  const e=[];
  for(const [k,v] of Object.entries(p)){
    if(v===null)continue;
    if(k in PROFILE_TEXT){if(typeof v!=='string'||v.length>PROFILE_TEXT[k])e.push(`${k} must be text of at most ${PROFILE_TEXT[k]} characters`)}
    else if(k==='heightCm'){if(typeof v!=='number'||!(v>=100&&v<=250))e.push('heightCm must be a number from 100 to 250')}
    else if(k==='trainingYears'){if(typeof v!=='number'||!(v>=0&&v<=80))e.push('trainingYears must be a number from 0 to 80')}
    else if(k==='birthDate'){if(!parseDate(v))e.push('birthDate must be a date like 1995-06-30')}
    else if(k==='maxes'){
      if(!isObj(v)){e.push('maxes must be an object like {squat: 180}');continue}
      for(const [l,x] of Object.entries(v)){
        if(!PROFILE_LIFTS.includes(l))e.push(`maxes.${l}: must be one of ${PROFILE_LIFTS.join(', ')}`);
        else if(x!==null&&(typeof x!=='number'||!(x>0&&x<1000)))e.push(`maxes.${l} must be a number of kg above 0 and below 1000, or null`)}}
    else if(k==='bar'){if(typeof v!=='number'||!(v>=5&&v<=50))e.push('bar must be a number of kg from 5 to 50')}
    else if(k==='plates')e.push(...plateErrors(v));
    else e.push(`${k} is not a profile field`)}
  return e}
// Problems with the plates a lifter owns: up to 15 weights, each once, as {weight: kg, pairs}.
function plateErrors(v){
  if(!Array.isArray(v)||v.length>15)return ['plates must be a list of up to 15 {weight, pairs}, e.g. [{"weight": 25, "pairs": 4}]'];
  const e=[],seen=new Set();
  v.forEach((x,i)=>{const at=`plates ${i+1}`;
    if(!isObj(x)){e.push(`${at}: must be {weight, pairs}`);return}
    if(typeof x.weight!=='number'||!(x.weight>=0.25&&x.weight<=50))e.push(`${at}: weight must be a number of kg from 0.25 to 50`);
    else if(seen.has(x.weight))e.push(`${at}: ${x.weight} kg is listed twice`);else seen.add(x.weight);
    if(!Number.isInteger(x.pairs)||x.pairs<0||x.pairs>20)e.push(`${at}: pairs must be a whole number from 0 to 20`);
    for(const k of Object.keys(x))if(k!=='weight'&&k!=='pairs')e.push(`${at}: ${k} is not a plate field`)});
  return e}

// ---------- Plan edits ----------
// Named edits to a stored plan, used by the MCP edit_program tool so Claude sends only what changes. Days are named by key
// ("w5-mon"), exercises by id and sets by number from 1. The ops run in order on a copy; the first one that can't apply stops
// the edit. The result still has to pass validateProgram and strictPlanErrors before it is saved.
// A field given as null is removed. An exercise id can't be changed: logs are keyed by it.
export const PLAN_OPS=['update_set','add_set','remove_set','update_exercise','add_exercise','remove_exercise','move_exercise',
  'set_day','remove_day','set_plan_field'];
const SET_KEYS=[...SET_FIELDS,'rest','opt'];
const EXERCISE_KEYS=['name','note','rpe','rest','track','fields','extra','singles'];
const PLAN_FIELDS=['name','sections','warmup','checkin','readiness','views'];
const MAX_OPS=200;
// {plan} with the ops applied, or {errors: [one message naming the op]}; the plan passed in is never changed.
export function applyPlanOps(plan,ops){
  if(!isObj(plan))return {errors:['the program must be an object']};
  if(!Array.isArray(ops)||!ops.length)return {errors:['ops must be a non-empty list']};
  if(ops.length>MAX_OPS)return {errors:[`at most ${MAX_OPS} ops in one edit`]};
  const p=JSON.parse(JSON.stringify(plan));
  for(let i=0;i<ops.length;i++){
    const o=ops[i],name=isObj(o)&&typeof o.op==='string'?o.op:'?';
    const err=isObj(o)?applyOp(p,o):'not an object';
    if(err)return {errors:[`op ${i+1} (${name}): ${err}`]}}
  return {plan:p}}
// Applies one op to p in place; returns why it can't, or null.
function applyOp(p,o){
  switch(o.op){
    case 'set_day':{if(!DAYKEY.test(o.day||''))return 'day must look like w1-mon';if(!isObj(o.value))return 'value must be a day object';
      if(!isObj(p.days))p.days={};p.days[o.day]=o.value;return null}
    case 'remove_day':{if(!isObj(p.days)||!(o.day in p.days))return `no day "${o.day}"`;delete p.days[o.day];return null}
    case 'set_plan_field':return setPlanField(p,o.field,o.value);
  }
  if(!PLAN_OPS.includes(o.op))return `unknown op; use one of ${PLAN_OPS.join(', ')}`;
  const day=isObj(p.days)?p.days[o.day]:null;
  if(!isObj(day))return `no day "${o.day}"`;
  if(!Array.isArray(day.items))return `${o.day} has no exercises`;
  const items=day.items;
  if(o.op==='add_exercise'){
    if(!isObj(o.exercise)||typeof o.exercise.id!=='string')return 'exercise must be an object with an id';
    if(items.some(it=>isObj(it)&&it.id===o.exercise.id))return `${o.day} already has exercise "${o.exercise.id}"`;
    const at=placeAt(items,o);if(typeof at==='string')return at;
    items.splice(at,0,o.exercise);return null}
  const xi=items.findIndex(it=>isObj(it)&&it.id===o.exercise);
  if(xi<0)return `no exercise "${o.exercise}" in ${o.day}`;
  const ex=items[xi];
  switch(o.op){
    case 'remove_exercise':items.splice(xi,1);return null;
    case 'move_exercise':{if(o.after===o.exercise||o.before===o.exercise)return 'an exercise can\'t be placed next to itself';
      items.splice(xi,1);const at=placeAt(items,o);if(typeof at==='string'){items.splice(xi,0,ex);return at}
      items.splice(at,0,ex);return null}
    case 'update_exercise':return assignFields(ex,o.fields,EXERCISE_KEYS,'exercise');
  }
  if(!Array.isArray(ex.sets))return `${o.exercise} has no sets`;
  if(o.op==='add_set'){
    if(!isObj(o.values))return 'values must be a set object, e.g. {"load": 100, "reps": 5}';
    const n=o.at==null?ex.sets.length+1:o.at;
    if(!Number.isInteger(n)||n<1||n>ex.sets.length+1)return `at must be a set number from 1 to ${ex.sets.length+1}`;
    const bad=Object.keys(o.values).find(k=>!SET_KEYS.includes(k));if(bad)return `${bad} is not a set field; use ${SET_KEYS.join(', ')}`;
    ex.sets.splice(n-1,0,o.values);return null}
  if(!Number.isInteger(o.set)||o.set<1||o.set>ex.sets.length)return `set must be a number from 1 to ${ex.sets.length}`;
  if(o.op==='remove_set'){ex.sets.splice(o.set-1,1);return null}
  if(!isObj(ex.sets[o.set-1]))ex.sets[o.set-1]={};
  return assignFields(ex.sets[o.set-1],o.fields,SET_KEYS,'set')}
// Copies fields onto target; null removes a field. Refuses keys outside allowed, so an id or the sets can't be replaced here.
function assignFields(target,fields,allowed,what){
  if(!isObj(fields)||!Object.keys(fields).length)return 'fields must be an object with at least one field';
  const bad=Object.keys(fields).find(k=>!allowed.includes(k));
  if(bad)return `${bad} can't be changed on ${what==='set'?'a set':'an exercise'}; use ${allowed.join(', ')}`;
  for(const [k,v] of Object.entries(fields)){if(v===null)delete target[k];else target[k]=v}
  return null}
// Index to insert at, from after or before (an exercise id); neither means the end.
function placeAt(items,o){
  if(o.after!=null&&o.before!=null)return 'give after or before, not both';
  const ref=o.after??o.before;if(ref==null)return items.length;
  const i=items.findIndex(it=>isObj(it)&&it.id===ref);
  if(i<0)return `no exercise "${ref}" to place it ${o.after!=null?'after':'before'}`;
  return o.after!=null?i+1:i}
// name, sections, warmup, checkin, readiness, views, or weekMeta.<week>.
function setPlanField(p,field,value){
  const wm=/^weekMeta\.(\d+)$/.exec(field||'');
  if(wm){if(value===null){if(isObj(p.weekMeta))delete p.weekMeta[wm[1]];return null}
    if(!isObj(value))return 'a weekMeta value must be an object like {"label": "Peak"}';
    if(!isObj(p.weekMeta))p.weekMeta={};p.weekMeta[wm[1]]=value;return null}
  if(!PLAN_FIELDS.includes(field))return `field must be one of ${PLAN_FIELDS.join(', ')} or weekMeta.<week>`;
  if(value===null){if(field==='name')return 'name can\'t be removed';delete p[field];return null}
  if(value===undefined)return 'value is required (null removes the field)';
  p[field]=value;return null}

// ---------- Logged exercises ----------
// Logs are keyed by day and exercise id, so a plan change must not take a logged exercise out of its day: renamed,
// removed, or with its day replaced or removed, its logs would no longer show. logs: one block's session documents by
// day key, e.g. {"w1-mon": {sets: {bench: {"0": {w: "100", done: true}}}, extra: {bench: {speed: "Fast"}}}}.
// An entry counts as logged when it holds any value other than empty text, null or false (an unticked, empty set).
const holdsValue=v=>v!==''&&v!=null&&v!==false&&(!isObj(v)||Object.values(v).some(holdsValue));
export function loggedExercises(logs){
  const out={};
  for(const [day,s] of Object.entries(logs||{})){if(!isObj(s)||!DAYKEY.test(day))continue;
    const ids=new Set();
    for(const part of [s.sets,s.extra])if(isObj(part))for(const [id,v] of Object.entries(part))if(holdsValue(v))ids.add(id);
    if(ids.size)out[day]=[...ids].sort()}
  return out}
// One problem per logged exercise the plan no longer has in that day; empty when every one is kept.
export function loggedIdErrors(plan,logs){
  const e=[],days=isObj(plan)&&isObj(plan.days)?plan.days:{};
  for(const [day,ids] of Object.entries(loggedExercises(logs)).sort(([a],[b])=>a<b?-1:1)){
    const d=days[day],items=isObj(d)&&d.type==='train'&&Array.isArray(d.items)?d.items:[];
    for(const id of ids)if(!items.some(it=>isObj(it)&&it.id===id))
      e.push(`${day}: exercise "${id}" has logs; keep an exercise with that id in that day (change its name, sets or loads instead)`)}
  return e}

// Every valid program's dates, in date order. Input: {programId: programDoc}.
export function blockSpans(programs){
  const list=[];
  for(const [id,p] of Object.entries(programs||{}))if(!validateProgram(id,p).length)list.push({id,name:p.name,start:parseDate(p.start),weeks:p.weeks});
  return list.sort((a,b)=>a.start-b.start)}
