import {initializeApp} from "firebase/app";
import {initializeFirestore,persistentLocalCache,persistentMultipleTabManager,doc,setDoc,writeBatch,serverTimestamp} from "firebase/firestore";
import {getAuth,GoogleAuthProvider,signInWithPopup,signOut,onAuthStateChanged} from "firebase/auth";
import {firebaseConfig} from "../config.js";
import {dstr,isObj,parseDate,validateProgram,PLAN_TEMPLATE,profileErrors} from "../program.js";
import {startOfDay,weekDayOf} from "./model/dates";
import {newUpload,checkUpload} from "./model/upload";
import {tickFragment} from "./model/train";
import {dayCards,clampCard,openingCard,exerciseComplete,cardAfterTick,manualRest} from "./model/cards";
import {planBlock,pickBlock as pickBlockIn,nextFreeMonday} from "./model/block";
import {TEMPLATES} from "./templates";
import {sessionId,weekId,logsOf,merge,autoDone} from "./model/logs";
import * as stats from "./model/stats";
import {restAfterTick,addRestTime,startRest} from "./model/rest";
import {recordsFor} from "./model/records";
import {planChange,withDismissed} from "./model/change";
import {plateSetup} from "./model/plates";
import {browserRestDevice,browserClock} from "./restDevice";
import {createStore} from "./store";
import {firestoreRemote} from "./remote";
import {pageRoot,shellView,gateView,rulesView,blockView,emptyView,compareView,weekLogView,trainDayView,profileView,restTimerView,recordsView} from "./views/mount";
(function(){
// ---------- Dates and formatting ----------
// The clock: the only place the app reads the current date.
const today=()=>startOfDay(new Date());

// ---------- Blocks ----------
// A block is one dated plan. Every view reads the selected block through B, and B reads only its plan (version 2):
// loads, units, logged fields, check-in fields, charts and comparisons all come from there. The app works nothing out.
// A version 1 program is not shown: it is listed with the programs that need fixing.
// Logs use document IDs "{blockId}~w4-mon" and "{blockId}~w4".
let B=null;
const todayIn=b=>weekDayOf(b.start,today());
// Input id suffix per logged field. load, reps and RPE keep the suffixes the app has always used.
// All usable blocks in date order, plus programs that failed validation.
function allBlocks(){const list=[],bad=[];
  for(const [id,p] of Object.entries(D.programs)){
    const e=isObj(p)&&p.version!==2?['version 1 programs are no longer shown: save it again as a version 2 plan with final numbers']:validateProgram(id,p);
    if(e.length)bad.push({id,name:isObj(p)?p.name:'',errors:e});
    else list.push(planBlock(id,p))}
  list.sort((a,b)=>a.start-b.start);return {list,bad}}
const pickBlock=list=>pickBlockIn(list,S.view.block,today());
function applyBlock(b){
  const changed=!B||B.id!==b.id;B=b;TODAY=todayIn(b);if(!changed)return;
  if(TODAY.w>=1&&TODAY.w<=b.weeks){S.view.week=TODAY.w;S.view.day=TODAY.d}else{S.view.week=TODAY.w>b.weeks?b.weeks:1;S.view.day=0}}

// ---------- State ----------
// Synced data lives in the store (D is its data); S holds what this page alone knows: who is signed in and what is on screen.
const store=createStore({timers:{set:(fn,ms)=>setTimeout(fn,ms),clear:h=>clearTimeout(h)},isOnline:()=>navigator.onLine,warn:(...a)=>console.warn(...a)});
const D=store.data;
// rest: the running rest timer (model/rest), on this device only.
const S={user:null,authReady:false,sync:'Loading…',view:{tab:'train',week:1,day:0},rest:null};
// Set by applyBlock once a block is chosen, which also moves the view to today.
let TODAY=null;
try{const v=JSON.parse(localStorage.getItem('trackr-view')||'null');if(v&&v.tab)S.view.tab=v.tab}catch(e){}

// ---------- Firebase store ----------
let fs=null, auth=null, uid=null;
const CONFIGURED=firebaseConfig&&firebaseConfig.apiKey&&!/^REPLACE/.test(firebaseConfig.apiKey);
const $=id=>document.getElementById(id);
function setSync(t){if(S.sync===t)return;S.sync=t;render()}
const sessKey=(w,d)=>sessionId(B,w,d);
const weekKey=w=>weekId(B,w);
function getSess(w,d,create){const k=sessKey(w,d);if(!D.sessions[k]&&create)D.sessions[k]={sets:{},warm:{},extra:{},notes:'',done:false};return D.sessions[k]}
function getWeek(w,create){const k=weekKey(w);if(!D.weeks[k]&&create)D.weeks[k]={};return D.weeks[k]}

const patch=store.patch;
const patchSess=(w,d,f)=>patch('sessions',sessKey(w,d),f);
const patchWeek=(w,f)=>patch('weeks',weekKey(w),f);

// deferred render while typing
let pendingRender=false;
function requestRender(){const a=document.activeElement;if(a&&$('app').contains(a)&&/INPUT|TEXTAREA|SELECT/.test(a.tagName)){pendingRender=true;return}render()}
document.addEventListener('focusout',()=>setTimeout(()=>{if(pendingRender){const a=document.activeElement;if(!(a&&$('app').contains(a)&&/INPUT|TEXTAREA|SELECT/.test(a.tagName))){pendingRender=false;render()}}},50));

function clean(d){const x=Object.assign({},d);delete x.updatedAt;return JSON.parse(JSON.stringify(x))}
store.onStatus(setSync);
store.subscribe(()=>requestRender());
function initStore(){
  if(!CONFIGURED){setSync('Not configured');render();return}
  const app=initializeApp(firebaseConfig);
  fs=initializeFirestore(app,{localCache:persistentLocalCache({tabManager:persistentMultipleTabManager()})});
  auth=getAuth(app);
  onAuthStateChanged(auth,u=>{
    S.user=u?{email:u.email,name:u.displayName||'',photo:u.photoURL||null}:null;uid=u?u.uid:null;
    if(S.rest){S.rest=null;restDevice.release()}
    if(u)store.start(firestoreRemote(fs,u.uid));else{store.stop();setSync('Signed out')}
    S.authReady=true;render();
  });
}
async function signIn(){try{await signInWithPopup(auth,new GoogleAuthProvider())}catch(e){setSync('Sign-in failed – '+(e.code||'error'));console.warn(e)}}
async function exportJSON(){
  const data={app:'trackr',exportedAt:new Date().toISOString(),settings:D.settings,profile:D.profile,sessions:D.sessions,weeks:D.weeks,programs:D.programs};
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  a.download='trackr-'+new Date().toISOString().slice(0,10)+'.json';document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},500);
}
async function importJSON(file){
  try{const x=JSON.parse(await file.text());// Exports made before the rename carry app:'hlm-tracker'.
    if(x.app!=='trackr'&&x.app!=='hlm-tracker')throw new Error('Not a trackr export');
    const b=writeBatch(fs);
    if(x.settings)b.set(doc(fs,'users',uid,'settings','main'),{s:+x.settings.s,b:+x.settings.b,d:+x.settings.d,updatedAt:serverTimestamp()});
    if(x.profile&&!profileErrors(x.profile).length)b.set(doc(fs,'users',uid,'settings','profile'),Object.assign(clean(x.profile),{updatedAt:serverTimestamp()}),{merge:true});
    for(const col of ['sessions','weeks','programs'])for(const [id,v] of Object.entries(x[col]||{}))b.set(doc(fs,'users',uid,col,id),Object.assign(clean(v),{updatedAt:serverTimestamp()}));
    setSync('Importing…');await b.commit();setSync('Imported');
  }catch(e){setSync('Import failed – '+e.message);console.warn(e)}
}

// ---------- Derived ----------
// The pure versions live in model/stats.ts; these read the selected block and the loaded logs.
const logs=()=>logsOf(B,D.sessions,D.weeks);
const weekStats=w=>stats.weekStats(B,logs(),w);
// The plan's last change through MCP, until dismissed on this device (localStorage, newest 20 dismissals).
const SEEN_KEY='trackr-seen-changes';
function seenChanges(){try{const v=JSON.parse(localStorage.getItem(SEEN_KEY)||'[]');return Array.isArray(v)?v:[]}catch(e){console.warn('Dismissed plan changes unreadable, showing them again:',e.message);return []}}
function changeBanner(){
  const c=planChange(B.id,B.plan.lastChange);if(!c||seenChanges().includes(c.key))return null;
  return {change:c,onDismiss:()=>{try{localStorage.setItem(SEEN_KEY,JSON.stringify(withDismissed(seenChanges(),c.key)))}catch(e){console.warn('Could not remember the dismissal:',e.message)}render()}}}
// Records for the selected plan's record tracks, from every usable block's logs.
const records=()=>recordsFor(allBlocks().list.map(b=>({block:b,logs:logsOf(b,D.sessions,D.weeks)})),(B.plan.views||{}).records||[]);
// ---------- Render ----------
// ---------- React views: props and actions ----------
const programIds=()=>Object.keys(D.programs);
function uploadState(){const draft=S.upload||null;
  return {draft,check:draft?checkUpload(draft,allBlocks().list,programIds()):null,message:S.uploadMsg||null}}
const uploadActions={
  chooseFile:f=>f.text().then(text=>{S.upload=newUpload(f.name,text,allBlocks().list,today());S.uploadMsg=null;render()}),
  setField:(k,v)=>{if(!S.upload)return;S.upload={...S.upload,[k]:v};render()},
  save:()=>saveUpload(),
  cancel:()=>{S.upload=null;S.uploadMsg=null;render()},
  downloadTemplate:()=>downloadText('plan-template.json',JSON.stringify(PLAN_TEMPLATE,null,2)+'\n','application/json'),
};
const dataActions={exportJSON:()=>exportJSON(),importJSON:f=>importJSON(f),signOut:()=>signOut(auth)};
const blockActions={
  goToWeek:w=>{S.view.week=w;S.view.tab='train';S.view.day=TODAY.w===w?TODAY.d:0;persistView();render();window.scrollTo(0,0)},
};
const weekLogActions={
  setCheckin:(w,id,value)=>{patchWeek(w,{[id]:value});if(typeof value!=='string')render()},
  commit:()=>requestRender(),
};
// ---------- Rest timer ----------
// A rest starts when a set goes from not done to done (ticked, or filled in) and the plan gives it a rest time.
const restDevice=browserRestDevice((...a)=>console.warn(...a));
function restAfter(ex,si,wasDone,nowDone){
  const r=restAfterTick(wasDone,nowDone,ex.sets[si].rest,`${ex.name} · set ${si+1}`,browserClock.now());
  if(r){S.rest=r;restDevice.begin()}}
const restActions={
  onAdd:s=>{S.rest=addRestTime(S.rest,s,browserClock.now());restDevice.begin();render()},
  onClose:()=>{S.rest=null;restDevice.release();render()},
  onEnd:()=>restDevice.ring(),
};
// ---------- Card deck ----------
// The Train tab shows one card of the day at a time. S.view.card remembers the card the lifter moved to, with the
// block, week and day it belongs to; on any other day the deck opens where model/cards says.
function deck(){const {week:w,day:d}=S.view,day=B.day(w,d);if(day.type!=='train')return null;
  const cards=dayCards(B,day),key=`${B.id}~${w}~${d}`,c=S.view.card;
  return {cards,key,at:c&&c.key===key?clampCard(c.i,cards.length):openingCard(cards,getSess(w,d))}}
const setCard=(key,i)=>{S.view.card={key,i}};
// Moves to the next card when a tick completed its exercise. dk and was are read before the tick is stored: after it,
// the opening card may already be the next one. Typing never moves the deck: the field would go from under the thumb.
function advanceAfter(dk,ex,was){if(!dk)return;const {week:w,day:d}=S.view;
  setCard(dk.key,cardAfterTick(dk.at,dk.cards.length,was,exerciseComplete(ex,getSess(w,d))))}
// Every Train-day action acts on the day on screen.
const trainActions={
  toggleWarm:i=>{const {week:w,day:d}=S.view,s=getSess(w,d,true);patchSess(w,d,{warm:{[i]:!(s.warm||{})[i]}});render()},
  tickSet:(ex,si)=>{const {week:w,day:d}=S.view,s=getSess(w,d,true);const cur=((s.sets||{})[ex.id]||{})[si]||{};
    // Read before the patch: it merges into the stored set, which cur may be.
    const wasDone=!!cur.done,frag=tickFragment(ex,ex.sets[si],cur),dk=deck(),was=exerciseComplete(ex,s);
    patchSess(w,d,{sets:{[ex.id]:{[si]:frag}}});restAfter(ex,si,wasDone,frag.done);advanceAfter(dk,ex,was);render()},
  typeSet:(ex,si,key,v)=>{const {week:w,day:d}=S.view,s=getSess(w,d,true);const frag={[key]:v};
    const wasDone=!!(((s.sets||{})[ex.id]||{})[si]||{}).done;
    const auto=autoDone(s,ex,si,key,v);if(auto!==null)frag.done=auto;
    patchSess(w,d,{sets:{[ex.id]:{[si]:frag}}});restAfter(ex,si,wasDone,auto===null?undefined:auto);render()},
  setExtra:(exId,fid,v)=>{const {week:w,day:d}=S.view;patchSess(w,d,{extra:{[exId]:{[fid]:v}}});render()},
  // A cleared scale is stored as null, as the weekly check-in does.
  setReady:(fid,v)=>{const {week:w,day:d}=S.view;patchSess(w,d,{ready:{[fid]:v}});if(typeof v!=='string')render()},
  setNotes:v=>{const {week:w,day:d}=S.view;patchSess(w,d,{notes:v})},
  toggleDone:()=>{const {week:w,day:d}=S.view,s=getSess(w,d,true);patchSess(w,d,{done:!s.done});render()},
  commit:()=>requestRender(),
  // A rest started or stopped by hand on an exercise card; the rest bar runs it as it runs one started by a tick.
  startRest:ex=>{const {week:w,day:d}=S.view,r=manualRest(ex,getSess(w,d));if(!r)return;
    S.rest=startRest(browserClock.now(),r.seconds,r.after);restDevice.begin();render()},
  stopRest:()=>restActions.onClose(),
  goToCard:i=>{const dk=deck();if(!dk)return;setCard(dk.key,clampCard(i,dk.cards.length));render();window.scrollTo(0,0)},
};
// Templates start after every existing block; the request is copied for the lifter to paste into Claude.
const templatesProps=()=>({templates:TEMPLATES,maxes:D.profile.maxes,start:nextFreeMonday(allBlocks().list,today()),copy:t=>navigator.clipboard.writeText(t)});
const emptyProps=()=>({loaded:store.loaded,bad:allBlocks().bad,email:S.user.email,upload:uploadState(),uploadActions,dataActions,templates:templatesProps()});
const blockProps=()=>({block:B,logs:logs(),currentWeek:TODAY.w,bad:allBlocks().bad,email:S.user.email,upload:uploadState(),
  actions:blockActions,uploadActions,dataActions,templates:templatesProps()});
const page=pageRoot(document.getElementById('root'));
// The profile opens from the header and closes back to the tab the lifter came from. It is not remembered across loads.
const profileActions={
  set:frag=>{store.patch('settings','profile',frag);requestRender()},
  commit:()=>requestRender(),
  close:()=>{S.view.tab=S.view.back||'train';render();window.scrollTo(0,0)},
  signOut:()=>signOut(auth),
};
const accountHeader=()=>({account:{name:S.user.name,email:S.user.email,photo:S.user.photo},open:S.view.tab==='profile',
  onOpen:()=>{if(S.view.tab==='profile')return profileActions.close();S.view.back=S.view.tab;S.view.tab='profile';render();window.scrollTo(0,0)}});
const profileContent=()=>profileView({account:{name:S.user.name,email:S.user.email,photo:S.user.photo},profile:D.profile,actions:profileActions});
const navActions={
  onTab:t=>{S.view.tab=t;persistView();render();window.scrollTo(0,0)},
  onWeek:w=>{S.view.week=w;render()},
  onDay:d=>{S.view.day=d;render();window.scrollTo(0,0)},
};
// The pick lasts for this visit only: each load opens the block that is running by date.
const pickActions=id=>{S.view.block=id;render();window.scrollTo(0,0)};
// Everything on screen is drawn from S, the store's data and the selected block B.
function render(){
  const v=S.view,base={title:'trackr',brand:true,sub:'',sync:S.sync,picker:null,nav:null};
  if(!CONFIGURED||!S.user){page.show(shellView(base,gateView({configured:!!CONFIGURED,authReady:S.authReady,onSignIn:signIn})));return}
  base.account=accountHeader();
  const {list}=allBlocks();
  if(!list.length){page.show(shellView(base,v.tab==='profile'?profileContent():emptyView(emptyProps())));return}
  applyBlock(pickBlock(list));
  const header={...base,title:B.name,brand:false,sub:`${B.weeks} weeks · from ${dstr(B.start)} ${B.start.getFullYear()}`,
    picker:list.length<2?null:{blocks:list,selected:B.id,onPick:pickActions},
    nav:{block:B,logs:logs(),tab:v.tab,week:v.week,day:v.day,today:TODAY,...navActions},
    footer:S.rest?restTimerView({rest:S.rest,clock:browserClock,...restActions}):null};
  page.show(shellView(header,content(v)));
}
function content(v){
  if(v.tab==='profile')return profileContent();
  if(v.tab==='block')return blockView(blockProps());
  if(v.tab==='rules')return rulesView(B);
  if(v.tab==='week')return weekLogView({block:B,logs:logs(),week:v.week,checkin:getWeek(v.week),records:records(),actions:weekLogActions});
  if(v.tab==='records')return recordsView({blockName:B.name,records:records()});
  if(v.tab==='compare')return compareView({block:B,stats:[...Array(B.weeks)].map((_,i)=>weekStats(i+1)),currentWeek:TODAY.w,goToWeek:blockActions.goToWeek});
  return trainDayView({block:B,logs:logs(),week:v.week,day:v.day,records:records(),plates:plateSetup(D.profile),resting:!!S.rest,card:deck()?.at??0,actions:trainActions},changeBanner());
}

async function saveUpload(){
  if(!S.upload)return;const r=checkUpload(S.upload,allBlocks().list,programIds());if(!r.ok)return;
  try{setSync('Saving…');await setDoc(doc(fs,'users',uid,'programs',r.id),Object.assign({},r.program,{updatedAt:serverTimestamp()}));
    D.programs[r.id]=r.program;S.upload=null;
    S.uploadMsg={ok:true,text:`Saved "${r.program.name}". It opens by itself from ${dstr(parseDate(r.program.start))}. To see it now, pick it in the header.`};setSync('Saved')}
  catch(e){S.uploadMsg={ok:false,text:'Not saved – '+(e.code||e.message)};setSync('Not saved');console.warn(e)}
  render()}
function downloadText(name,text,type){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},500)}
// ---------- Events ----------
function persistView(){if(S.view.tab==='profile')return;try{localStorage.setItem('trackr-view',JSON.stringify({tab:S.view.tab}))}catch(e){}}

initStore();
})();
