// End-to-end: OAuth discovery, registration, sign-in, token exchange and refresh, then MCP tool calls,
// against a local HTTP server with an in-memory store, a controllable clock and a fake Google sign-in.
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {createOAuth} from '../oauth.js';
import {createHandler, errorSummary} from '../app.js';
import {createMcpServer} from '../tools.js';
import {loadTemplates} from '../templates.js';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'a-long-random-pkce-verifier-0123456789-abcdefghijklmnop';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

function memoryStore() {
  const m = new Map();
  const k = (kind, id) => kind + '/' + id;
  return {
    async get(kind, id) { return m.has(k(kind, id)) ? structuredClone(m.get(k(kind, id))) : null; },
    async put(kind, id, v) { m.set(k(kind, id), structuredClone(v)); },
    async take(kind, id) { const v = m.get(k(kind, id)) ?? null; m.delete(k(kind, id)); return v; },
  };
}

const PROGRAM = {name: 'Next block', start: '2026-12-21', weeks: 2,
  days: {'w1-mon': {type: 'train', items: [{id: 'bench', name: 'Bench Press', lift: 'bench', main: true, sets: [{load: {pct: 0.75, of: 'bench'}, reps: 5}]}]}}};
// In-memory tracker data with the same interface as firestore.js trackerData().
const programStore = {'next-block-20261221': PROGRAM, broken: {name: 'Broken', start: '2026-12-22', weeks: 1, days: {}}};
const history = {};
// Each write gives a program a new revision; a program put in programStore directly has revision r0.
const revisions = {};
let programWrites = 0;
// One block's session logs by day key, as firestore.js reads them in a write's transaction.
const fakeLogs = async id => Object.fromEntries(Object.entries(await fakeData.sessions())
  .filter(([k]) => k.startsWith(id + '~')).map(([k, v]) => [k.slice(id.length + 1), structuredClone(v)]));
const fakeData = {
  programs: async () => structuredClone(programStore),
  program: async (uid, id) => programStore[id] ? {program: structuredClone(programStore[id]), revision: revisions[id] ?? 'r0'} : null,
  async saveProgram(uid, id, program, savedAt, check = () => []) {
    const errors = check(await fakeLogs(id));
    if (errors.length) return {errors, versionId: null, replaced: false};
    let versionId = null;
    if (programStore[id]) { versionId = `${id}~${savedAt}`; history[versionId] = {programId: id, savedAt, program: structuredClone(programStore[id])}; }
    const replaced = !!programStore[id];
    programStore[id] = structuredClone(program);
    revisions[id] = 'r' + ++programWrites;
    return {versionId, replaced};
  },
  // Mirrors firestore.js editProgram: nothing is written unless the program exists, the revision matches and edit accepts.
  async editProgram(uid, id, revision, edit, savedAt) {
    if (!programStore[id]) return {status: 'missing'};
    const current = revisions[id] ?? 'r0';
    if (current !== revision) return {status: 'stale', revision: current};
    const r = edit(structuredClone(programStore[id]), await fakeLogs(id));
    if (r.errors) return {status: 'refused', errors: r.errors};
    const versionId = `${id}~${savedAt}`;
    history[versionId] = {programId: id, savedAt, program: structuredClone(programStore[id])};
    programStore[id] = structuredClone(r.program);
    revisions[id] = 'r' + ++programWrites;
    return {status: 'saved', versionId, program: r.program};
  },
  async deleteProgram(uid, id, savedAt) {
    if (!programStore[id]) return {versionId: null, existed: false};
    const versionId = `${id}~${savedAt}`; history[versionId] = {programId: id, savedAt, program: programStore[id]}; delete programStore[id];
    return {versionId, existed: true};
  },
  versions: async (uid, id) => Object.entries(history).filter(([, v]) => v.programId === id).map(([versionId, v]) => ({versionId, savedAt: v.savedAt, name: v.program.name})).sort((a, b) => b.savedAt - a.savedAt),
  version: async (uid, versionId) => structuredClone(history[versionId] ?? null),
  sessions: async () => ({'w1-mon': {sets: {'bench-top': {0: {w: '105', r: '4', done: true}}}}, 'w2-mon': {notes: 'ok'},
    'next-block-20261221~w1-mon': {sets: {bench: {0: {w: '90', r: '5', done: true}}}}, ...copiedSessions}),
  weeks: async () => ({w1: {bw: '106.5'}, 'next-block-20261221~w1': {bw: '105'}}),
  profile: async () => structuredClone(profileStore),
  async saveProfile(uid, fragment) {
    for (const [k, v] of Object.entries(fragment)) profileStore[k] = k === 'maxes' && v ? {...profileStore.maxes, ...v} : v;
  },
};
// The lifter profile, merged like Firestore's set with merge.
let profileStore = {goals: 'Total 500'};
// The real templates, as copied into functions/templates by npm run sync.
const {templates, problems: templateProblems} = loadTemplates(new URL('../templates/', import.meta.url));

// Extra session documents a test adds; empty otherwise.
let copiedSessions = {};
// Lines the handler logged, and a switch that makes the MCP server throw.
const logged = [];
let failMcp = false;

let server, base, clock = Date.UTC(2026, 11, 14), counter = 0;
before(async () => {
  const oauth = createOAuth({
    store: memoryStore(), now: () => clock, randomToken: () => 'tok' + (++counter) + '-' + Math.random().toString(36).slice(2),
    verifyIdToken: async t => { if (t === 'owner-id-token') return {uid: 'owner'}; if (t === 'other-id-token') return {uid: 'someone-else'}; throw new Error('bad'); },
    ownerUid: 'owner', firebaseConfig: {apiKey: 'k'},
  });
  const handler = createHandler({oauth, baseUrl: () => base, log: (severity, message, fields) => logged.push({severity, message, ...fields}),
    makeMcpServer: uid => { if (failMcp) throw new Error('boom'); return createMcpServer({uid, data: fakeData, now: () => clock, templates}); }});
  server = http.createServer(async (req, res) => {
    // Express-like request/response surface, as Cloud Functions provides.
    const url = new URL(req.url, 'http://x');
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const type = req.headers['content-type'] || '';
    req.body = !raw ? undefined : type.includes('json') ? JSON.parse(raw) : type.includes('urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : raw;
    req.path = url.pathname; req.query = Object.fromEntries(url.searchParams); req.get = h => req.headers[h.toLowerCase()];
    res.status = c => { res.statusCode = c; return res; };
    res.set = (h, v) => { res.setHeader(h, v); return res; };
    res.json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    res.send = s => res.end(s);
    await handler(req, res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = (path, opts) => fetch(base + path, {redirect: 'manual', ...opts});
const postJSON = (path, body) => get(path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
const postForm = (path, body) => get(path, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams(body).toString()});

async function registerClient() {
  const r = await postJSON('/register', {redirect_uris: [CALLBACK], client_name: 'Claude'});
  assert.equal(r.status, 201);
  return (await r.json()).client_id;
}
async function signIn(clientId, idToken = 'owner-id-token') {
  const q = new URLSearchParams({response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, code_challenge: CHALLENGE,
    code_challenge_method: 'S256', state: 'st-1', resource: base + '/mcp', scope: 'programs'});
  const page = await get('/authorize?' + q);
  assert.equal(page.status, 200);
  const rid = JSON.parse(/const RID=("[^"]+")/.exec(await page.text())[1]);
  return postJSON('/authorize/complete', {rid, idToken});
}
async function codeFor(clientId) {
  const r = await signIn(clientId);
  assert.equal(r.status, 200);
  return new URL((await r.json()).redirect).searchParams.get('code');
}
const exchange = (clientId, code, verifier = VERIFIER) => postForm('/token', {grant_type: 'authorization_code', code, client_id: clientId,
  redirect_uri: CALLBACK, code_verifier: verifier, resource: base + '/mcp'});
async function mcpClient(token) {
  const client = new Client({name: 'test', version: '1.0.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), {requestInit: {headers: {Authorization: 'Bearer ' + token}}}));
  return client;
}
const call = async (client, name, args = {}) => { const r = await client.callTool({name, arguments: args}); return {isError: !!r.isError, body: r.content[0].text}; };

test('discovery documents point at this server', async () => {
  const prm = await (await get('/.well-known/oauth-protected-resource')).json();
  assert.deepEqual(prm.authorization_servers, [base]);
  assert.equal(prm.resource, base + '/mcp');
  const as = await (await get('/.well-known/oauth-authorization-server')).json();
  assert.equal(as.token_endpoint, base + '/token');
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
});

test('mcp without a token answers 401 with the resource metadata URL', async () => {
  const r = await postJSON('/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/list'});
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), new RegExp(`resource_metadata="${base}/.well-known/oauth-protected-resource"`));
});

test('registration accepts only Claude callback URLs', async () => {
  assert.equal((await postJSON('/register', {redirect_uris: ['https://evil.example/cb']})).status, 400);
  assert.equal((await postJSON('/register', {})).status, 400);
  assert.ok(await registerClient());
});

test('authorize rejects unknown clients and requires PKCE', async () => {
  assert.equal((await get('/authorize?client_id=nope&redirect_uri=' + encodeURIComponent(CALLBACK))).status, 400);
  const id = await registerClient();
  const r = await get('/authorize?' + new URLSearchParams({response_type: 'code', client_id: id, redirect_uri: CALLBACK, state: 's'}));
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('location'));
  assert.equal(loc.searchParams.get('error'), 'invalid_request');
  assert.equal(loc.searchParams.get('state'), 's');
});

test('a different Google account is refused', async () => {
  const r = await signIn(await registerClient(), 'other-id-token');
  assert.equal(r.status, 403);
});

test('an unverifiable sign-in is refused', async () => {
  const r = await signIn(await registerClient(), 'garbage');
  assert.equal(r.status, 401);
});

test('owner sign-in returns code and state to the Claude callback', async () => {
  const r = await signIn(await registerClient());
  const redirect = new URL((await r.json()).redirect);
  assert.equal(redirect.origin + redirect.pathname, CALLBACK);
  assert.equal(redirect.searchParams.get('state'), 'st-1');
  assert.ok(redirect.searchParams.get('code'));
});

test('token exchange checks the PKCE verifier and codes work once', async () => {
  const id = await registerClient();
  assert.equal((await exchange(id, await codeFor(id), 'wrong-verifier')).status, 400);
  const code = await codeFor(id);
  const ok = await exchange(id, code);
  assert.equal(ok.status, 200);
  const t = await ok.json();
  assert.equal(t.token_type, 'Bearer');
  assert.ok(t.access_token && t.refresh_token);
  assert.equal((await exchange(id, code)).status, 400, 'a used code must fail');
});

test('a code from one client cannot be redeemed by another', async () => {
  const a = await registerClient(), b = await registerClient();
  assert.equal((await exchange(b, await codeFor(a))).status, 400);
});

test('tools: list_blocks, get_program, get_logs', async () => {
  const id = await registerClient();
  const {access_token} = await (await exchange(id, await codeFor(id))).json();
  const client = await mcpClient(access_token);
  const tools = (await client.listTools()).tools;
  assert.match(tools.find(t => t.name === 'get_logs').description, /ready: \{readinessFieldId: value\}/);
  const names = tools.map(t => t.name).sort();
  assert.deepEqual([...names].sort(), ['delete_program', 'edit_program', 'get_logs', 'get_program', 'list_blocks', 'list_program_versions', 'program_format', 'restore_program_version', 'save_profile', 'save_program', 'get_profile', 'list_templates', 'get_template'].sort());

  const blocks = JSON.parse((await call(client, 'list_blocks')).body);
  assert.deepEqual(blocks.blocks.map(b => b.id), ['next-block-20261221'], 'only stored programs: there is no built-in block');
  assert.equal(blocks.blocks[0].end, '2027-01-03');
  assert.equal(blocks.invalid[0].id, 'broken');

  const prog = JSON.parse((await call(client, 'get_program', {id: 'next-block-20261221'})).body);
  assert.equal(prog.days['w1-mon'].items[0].sets[0].load.pct, 0.75);
  assert.equal((await call(client, 'get_program', {id: 'missing'})).isError, true);
  assert.equal((await call(client, 'get_program', {id: 'hlm'})).isError, true, 'no program stored at hlm in this fixture');
  assert.equal(prog.revision, 'r0', 'the revision that was read comes with the program');

  const nb = JSON.parse((await call(client, 'get_logs', {block_id: 'next-block-20261221'})).body);
  assert.deepEqual(Object.keys(nb.sessions), ['w1-mon'], 'prefix is removed and unprefixed documents are excluded');
  assert.equal(nb.sessions['w1-mon'].sets.bench[0].w, '90');
  assert.equal((await call(client, 'get_logs', {block_id: 'missing'})).isError, true);
  await client.close();
});

test('access tokens expire; refresh rotates and old refresh tokens fail', async () => {
  const id = await registerClient();
  const first = await (await exchange(id, await codeFor(id))).json();
  clock += 2 * 3600e3;
  const expired = await postJSON('/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/list'});
  assert.equal(expired.status, 401);
  const refreshed = await postForm('/token', {grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: id});
  assert.equal(refreshed.status, 200);
  const second = await refreshed.json();
  const client = await mcpClient(second.access_token);
  assert.equal((await client.listTools()).tools.length, 13);
  await client.close();
  const reused = await postForm('/token', {grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: id});
  assert.equal(reused.status, 400);
});

async function connected() {
  const id = await registerClient();
  const {access_token} = await (await exchange(id, await codeFor(id))).json();
  return mcpClient(access_token);
}
const WINTER = {version: 2, name: 'Winter base', start: '2027-01-04', weeks: 1, units: 'kg',
  days: {'w1-mon': {type: 'train', items: [{id: 'bench', name: 'Bench Press', track: 'Bench', sets: [{load: 87.5, reps: 5}]}]}}};

test('program_format explains final loads, views, rest times, readiness and the id rule', async () => {
  const client = await connected();
  const f = (await call(client, 'program_format')).body;
  assert.match(f, /rest\?: seconds to rest after each set/);
  assert.match(f, /readiness\?: \[same shape as checkin\]/);
  assert.match(f, /records\?: \[track\]/);
  assert.match(f, /a lastChange inside the document is ignored/);
  assert.match(f, /Percentages are not accepted/);
  assert.match(f, /views\?:/);
  assert.match(f, /keep the ids of exercises that were logged/);
  assert.match(f, /To change a saved block, use edit_program/);
  await client.close();
});

test('a plan with rest times is saved through MCP, and a bad rest time is refused, naming where', async () => {
  const client = await connected();
  const withRest = structuredClone({...WINTER, name: 'Rested', start: '2027-09-06'});
  const day = Object.values(withRest.days).find(d => d.type === 'train');
  day.items[0].rest = 180;
  day.items[0].sets[0].rest = 240;
  const ok = await call(client, 'save_program', {id: 'rested', program: withRest});
  assert.equal(ok.isError, false, ok.body);
  assert.equal(Object.values(programStore.rested.days).find(d => d.type === 'train').items[0].rest, 180);
  day.items[0].rest = '3 min';
  const bad = await call(client, 'save_program', {id: 'rested', program: withRest});
  assert.equal(bad.isError, true);
  assert.match(bad.body, /exercise 1: rest must be a whole number of seconds from 0 to 1800/);
  delete programStore.rested;
  await client.close();
});

test('save_program saves a valid JSON program, then replacing keeps the old version, which can be restored', async () => {
  const client = await connected();
  const first = JSON.parse((await call(client, 'save_program', {id: 'winter-base', program: WINTER})).body);
  assert.deepEqual([first.saved, first.replaced], ['winter-base', false]);
  assert.equal(programStore['winter-base'].days['w1-mon'].items[0].sets[0].load, 87.5);
  clock += 1000;
  const edited = structuredClone(WINTER); edited.name = 'Winter base v2';
  const second = JSON.parse((await call(client, 'save_program', {id: 'winter-base', program: edited})).body);
  assert.equal(second.replaced, true);
  assert.equal(programStore['winter-base'].name, 'Winter base v2');
  const versions = JSON.parse((await call(client, 'list_program_versions', {id: 'winter-base'})).body);
  assert.equal(versions[0].name, 'Winter base');
  clock += 1000;
  await call(client, 'restore_program_version', {version_id: versions[0].versionId});
  assert.equal(programStore['winter-base'].name, 'Winter base');
  assert.equal(JSON.parse((await call(client, 'list_program_versions', {id: 'winter-base'})).body).length, 2, 'the restore archived v2');
  await client.close();
});

test('save_program refuses invalid and overlapping programs and saves nothing', async () => {
  const client = await connected();
  const before = JSON.stringify(programStore);
  const bad = await call(client, 'save_program', {id: 'bad', program: {...WINTER, name: 'Bad', start: '2027-02-02'}});
  assert.equal(bad.isError, true);
  assert.match(bad.body, /start must be a Monday/);
  const overlap = await call(client, 'save_program', {id: 'clash', program: {...WINTER, name: 'Clash', start: '2026-12-28'}});
  assert.equal(overlap.isError, true);
  assert.match(overlap.body, /Dates overlap "Next block"/);
  assert.equal((await call(client, 'save_program', {id: 'x'})).isError, true, 'no program');
  assert.equal(JSON.stringify(programStore), before);
  await client.close();
});

test('the example plan in program_format can be saved as it is', async () => {
  const client = await connected();
  const f = (await call(client, 'program_format')).body;
  const example = JSON.parse(f.slice(f.indexOf('Example plan:') + 'Example plan:'.length));
  const r = JSON.parse((await call(client, 'save_program', {id: 'example', program: {...example, start: '2027-03-01'}})).body);
  assert.equal(r.saved, 'example');
  assert.equal(programStore.example.views.charts[0].title, 'Sets done');
  delete programStore.example;
  await client.close();
});

test('a save gives the program a new revision, and a revision copied into the plan from get_program is not stored', async () => {
  const client = await connected();
  const plan = {...WINTER, name: 'Revised', start: '2027-10-04'};
  await call(client, 'save_program', {id: 'revised', program: plan});
  const first = JSON.parse((await call(client, 'get_program', {id: 'revised'})).body);
  const {id, ...copied} = first;
  assert.equal((await call(client, 'save_program', {id, program: copied})).isError, false);
  assert.equal('revision' in programStore.revised, false);
  assert.notEqual(JSON.parse((await call(client, 'get_program', {id: 'revised'})).body).revision, first.revision);
  delete programStore.revised;
  await client.close();
});

// A two-set block saved through save_program, as edit_program finds it; returns its revision.
async function savedForEdit(client, id) {
  const plan = {...WINTER, name: 'Editable', start: '2027-11-01', days: {'w1-mon': {type: 'train', title: 'Upper', items: [
    {id: 'bench', name: 'Bench Press', track: 'Bench', sets: [{load: 100, reps: 3}, {load: 90, reps: 5}]},
    {id: 'row', name: 'Row', sets: [{load: 60, reps: 10}]}]}}};
  await call(client, 'save_program', {id, program: plan});
  return JSON.parse((await call(client, 'get_program', {id})).body).revision;
}

test('edit_program changes one set, records the reason, keeps the old version and returns the new revision', async () => {
  const client = await connected();
  const revision = await savedForEdit(client, 'editable');
  const r = await call(client, 'edit_program', {id: 'editable', revision, reason: 'W1 bench -2.5 kg: last top set RPE 9.5',
    ops: [{op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 1, fields: {load: 97.5}}]});
  assert.equal(r.isError, false, r.body);
  const body = JSON.parse(r.body);
  assert.deepEqual(body.changed, ['w1-mon']);
  assert.notEqual(body.revision, revision);
  assert.deepEqual(programStore.editable.days['w1-mon'].items[0].sets, [{load: 97.5, reps: 3}, {load: 90, reps: 5}]);
  assert.deepEqual(programStore.editable.lastChange, {at: new Date(clock).toISOString(), reason: 'W1 bench -2.5 kg: last top set RPE 9.5'});
  assert.equal(history[body.previousVersion].program.days['w1-mon'].items[0].sets[0].load, 100);
  delete programStore.editable;
  await client.close();
});

test('edit_program with an old revision saves nothing and says to read the block again', async () => {
  const client = await connected();
  const revision = await savedForEdit(client, 'editable');
  await call(client, 'edit_program', {id: 'editable', revision, ops: [{op: 'remove_set', day: 'w1-mon', exercise: 'bench', set: 2}]});
  const r = await call(client, 'edit_program', {id: 'editable', revision, ops: [{op: 'remove_exercise', day: 'w1-mon', exercise: 'row'}]});
  assert.equal(r.isError, true);
  assert.match(r.body, /changed since revision .* Call get_program again/);
  assert.equal(programStore.editable.days['w1-mon'].items.length, 2, 'the second edit was not applied');
  delete programStore.editable;
  await client.close();
});

test('edit_program dry_run shows the changed days and fields with both values, and saves nothing', async () => {
  const client = await connected();
  const revision = await savedForEdit(client, 'editable');
  const r = await call(client, 'edit_program', {id: 'editable', revision, dry_run: true, ops: [
    {op: 'move_exercise', day: 'w1-mon', exercise: 'row', before: 'bench'},
    {op: 'set_plan_field', field: 'name', value: 'Peak'}]});
  assert.equal(r.isError, false, r.body);
  const {saved, changes} = JSON.parse(r.body);
  assert.equal(saved, false);
  assert.deepEqual(changes.map(c => c.field ?? c.day), ['name', 'w1-mon']);
  assert.deepEqual(changes[0], {field: 'name', before: 'Editable', after: 'Peak'});
  assert.deepEqual(changes[1].after.items.map(it => it.id), ['row', 'bench']);
  assert.equal(programStore.editable.name, 'Editable');
  assert.equal(JSON.parse((await call(client, 'get_program', {id: 'editable'})).body).revision, revision, 'a dry run is not a write');
  delete programStore.editable;
  await client.close();
});

test('edit_program refuses an op that cannot apply, or a result the plan checks refuse, naming why, and saves nothing', async () => {
  const client = await connected();
  const revision = await savedForEdit(client, 'editable');
  const bad = await call(client, 'edit_program', {id: 'editable', revision, ops: [
    {op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 1, fields: {load: 95}},
    {op: 'update_set', day: 'w1-mon', exercise: 'squat', set: 1, fields: {load: 140}}]});
  assert.equal(bad.isError, true);
  assert.match(bad.body, /op 2 \(update_set\): no exercise "squat" in w1-mon/);
  const invalid = await call(client, 'edit_program', {id: 'editable', revision, ops: [{op: 'update_set', day: 'w1-mon', exercise: 'bench', set: 1, fields: {load: -5}}]});
  assert.equal(invalid.isError, true);
  assert.match(invalid.body, /after the edit: w1-mon exercise 1 set 1:/);
  const dry = await call(client, 'edit_program', {id: 'editable', revision, dry_run: true, ops: [{op: 'set_plan_field', field: 'views', value: {compare: [{label: 'Sleep', metric: 'checkin:sleep'}]}}]});
  assert.match(dry.body, /Would not save[\s\S]*after the edit: views compare row 1: checkin:sleep: no check-in field/);
  assert.equal(programStore.editable.days['w1-mon'].items[0].sets[0].load, 100);
  assert.equal((await call(client, 'edit_program', {id: 'missing', revision, ops: [{op: 'remove_day', day: 'w1-mon'}]})).isError, true);
  assert.equal((await call(client, 'edit_program', {id: 'editable', revision, ops: [{op: 'rename'}]})).isError, true, 'an unknown op is refused by the schema');
  delete programStore.editable;
  await client.close();
});

test('edits that take a logged exercise out of its day are refused, naming it; unlogged ones may go', async () => {
  const client = await connected();
  const revision = await savedForEdit(client, 'editable');
  copiedSessions = {'editable~w1-mon': {sets: {bench: {0: {w: '100', r: '3', done: true}}}}};
  try {
    for (const op of [
      {op: 'remove_exercise', day: 'w1-mon', exercise: 'bench'},
      {op: 'set_day', day: 'w1-mon', value: {type: 'train', items: [{id: 'bench-press', name: 'Bench Press', sets: [{load: 100, reps: 3}]}]}},
      {op: 'remove_day', day: 'w1-mon'},
    ]) {
      for (const dry_run of [false, true]) {
        const r = await call(client, 'edit_program', {id: 'editable', revision, ops: [op], dry_run});
        assert.equal(r.isError, true, op.op);
        assert.match(r.body, /after the edit: w1-mon: exercise "bench" has logs/, op.op);
      }
    }
    assert.equal(programStore.editable.days['w1-mon'].items[0].id, 'bench');
    const ok = await call(client, 'edit_program', {id: 'editable', revision, ops: [{op: 'remove_exercise', day: 'w1-mon', exercise: 'row'},
      {op: 'update_exercise', day: 'w1-mon', exercise: 'bench', fields: {name: 'Paused bench'}}]});
    assert.equal(ok.isError, false, ok.body);
  } finally { copiedSessions = {}; delete programStore.editable; await client.close(); }
});

test('save_program and restore_program_version refuse a plan without a logged exercise, and save nothing', async () => {
  const client = await connected();
  await savedForEdit(client, 'editable');
  const old = structuredClone(programStore.editable);
  const renamed = structuredClone(old);
  renamed.days['w1-mon'].items[0].id = 'bench-press';
  await call(client, 'save_program', {id: 'editable', program: renamed});
  const {versionId} = JSON.parse((await call(client, 'list_program_versions', {id: 'editable'})).body)[0];
  await call(client, 'save_program', {id: 'editable', program: old});
  copiedSessions = {'editable~w1-mon': {sets: {bench: {1: {w: '90'}}}}};
  try {
    const saved = await call(client, 'save_program', {id: 'editable', program: renamed});
    assert.equal(saved.isError, true);
    assert.match(saved.body, /^Not saved\. Problems:\nw1-mon: exercise "bench" has logs/);
    const restored = await call(client, 'restore_program_version', {version_id: versionId});
    assert.equal(restored.isError, true);
    assert.match(restored.body, /^Not restored\. Problems:\nw1-mon: exercise "bench" has logs/);
    assert.equal(programStore.editable.days['w1-mon'].items[0].id, 'bench');
  } finally { copiedSessions = {}; delete programStore.editable; await client.close(); }
});

test('save_program records a reason as lastChange; a save without one clears it, and a lastChange in the document is ignored', async () => {
  const client = await connected();
  const plan = {...WINTER, name: 'Reasoned', start: '2027-10-04'};
  await call(client, 'save_program', {id: 'reasoned', program: plan});
  assert.equal(programStore.reasoned.lastChange, undefined, 'a new block without a reason has none');
  const r = await call(client, 'save_program', {id: 'reasoned', program: {...plan, lastChange: {at: 'x', reason: 'forged'}}, reason: 'W2 bench -2.5 kg: W1 top set RPE 9.5'});
  assert.equal(r.isError, false, r.body);
  assert.deepEqual(programStore.reasoned.lastChange, {at: new Date(clock).toISOString(), reason: 'W2 bench -2.5 kg: W1 top set RPE 9.5'});
  await call(client, 'save_program', {id: 'reasoned', program: {...plan, lastChange: {at: 'x', reason: 'forged'}}});
  assert.equal(programStore.reasoned.lastChange, undefined, 'cleared, and the forged one ignored');
  for (const bad of ['', '   ', 'x'.repeat(301)])
    assert.equal((await call(client, 'save_program', {id: 'reasoned', program: plan, reason: bad})).isError, true, JSON.stringify(bad));
  delete programStore.reasoned;
  await client.close();
});

test('the review_week prompt is listed and gives the steps, with today, the block and the week', async () => {
  const client = await connected();
  const {prompts} = await client.listPrompts();
  assert.deepEqual(prompts.map(p => p.name), ['review_week']);
  const named = await client.getPrompt({name: 'review_week', arguments: {block_id: 'hlm', week: '4'}});
  const t = named.messages[0].content.text;
  assert.equal(named.messages[0].role, 'user');
  assert.match(t, new RegExp(`Today is ${new Date(clock).toISOString().slice(0, 10)}`));
  assert.match(t, /Block: "hlm"\. Week: week 4\./);
  for (const step of [/get_profile, get_program/, /ready in each session/, /plan's own rules/, /Keep exercise ids unchanged/, /Only when I agree, call edit_program/, /Do not resend the whole plan/])
    assert.match(t, step);
  const plain = (await client.getPrompt({name: 'review_week', arguments: {}})).messages[0].content.text;
  assert.match(plain, /Block: the one running today \(call list_blocks\)\. Week: the last week with logged sessions\./);
  await assert.rejects(client.getPrompt({name: 'review_week', arguments: {week: 'four'}}));
  await client.close();
});

test('save_program no longer takes CSV', async () => {
  const client = await connected();
  const r = await call(client, 'save_program', {csv: 'week,day,exercise,sets,reps,load\n1,Mon,Row,3,5,50\n', name: 'X', start: '2027-04-05'});
  assert.equal(r.isError, true);
  assert.equal(programStore['x-20270405'], undefined);
  await client.close();
});
test('a block with id hlm is an ordinary block: it can be edited and deleted', async () => {
  const client = await connected();
  const hlm = {version: 2, name: 'HLM Block', start: '2026-10-05', weeks: 11, units: 'kg', days: {'w11-tue': {type: 'train', items: [{id: 'dead-single', name: 'Deadlift singles', track: 'Deadlift', singles: true, sets: [{load: 185, reps: 1}]}]}}};
  programStore.hlm = structuredClone(hlm);
  hlm.days['w11-tue'].items[0].sets.push({load: 195, reps: 1, opt: true});
  const saved = JSON.parse((await call(client, 'save_program', {id: 'hlm', program: hlm})).body);
  assert.equal(saved.replaced, true);
  assert.equal(programStore.hlm.days['w11-tue'].items[0].sets.length, 2);
  const del = JSON.parse((await call(client, 'delete_program', {id: 'hlm'})).body);
  assert.equal(del.deleted, 'hlm');
  assert.equal(programStore.hlm, undefined);
  await client.close();
});

test('delete_program removes a program and keeps it in history', async () => {
  const client = await connected();
  await call(client, 'save_program', {id: 'temp-block', program: {...WINTER, name: 'Temp', start: '2027-06-07'}});
  const r = JSON.parse((await call(client, 'delete_program', {id: 'temp-block'})).body);
  assert.equal(r.deleted, 'temp-block');
  assert.equal(programStore['temp-block'], undefined);
  assert.equal(JSON.parse((await call(client, 'list_program_versions', {id: 'temp-block'})).body).length, 1);
  assert.equal((await call(client, 'delete_program', {id: 'temp-block'})).isError, true);
  await client.close();
});

test('get_logs reads only documents prefixed with the block id, never the unprefixed originals', async () => {
  const client = await connected();
  programStore.hlm = {version: 2, name: 'HLM Block', start: '2026-10-05', weeks: 11, units: 'kg', days: {}};
  copiedSessions = {'hlm~w1-mon': {sets: {'bench-top': {0: {w: '105', r: '4', done: true}}}, extra: {'bench-top': {speed: 'Fast'}}, ready: {energy: 4, note: 'tired'}}};
  try {
    const logs = JSON.parse((await call(client, 'get_logs', {block_id: 'hlm'})).body);
    assert.deepEqual(Object.keys(logs.sessions), ['w1-mon']);
    assert.equal(logs.sessions['w1-mon'].extra['bench-top'].speed, 'Fast');
    assert.deepEqual(logs.sessions['w1-mon'].ready, {energy: 4, note: 'tired'}, 'daily readiness comes with the session');
    assert.deepEqual(logs.weeks, {});
  } finally { copiedSessions = {}; delete programStore.hlm; await client.close(); }
});

test('error responses are logged with their reason, successes are not, and no secret is logged', async () => {
  logged.length = 0;
  await postJSON('/register', {redirect_uris: ['https://evil.example/cb']});
  await postJSON('/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/list'});
  const id = await registerClient();
  await exchange(id, 'not-a-real-code');
  const client = await connected();
  await client.listTools();
  await client.close();
  const lines = logged.map(l => `${l.status} ${l.path} ${l.rpc?.join() ?? ''}`);
  assert.ok(lines.some(l => l.startsWith('400 /register')), lines.join('\n'));
  assert.ok(lines.some(l => l === '401 /mcp tools/list'), lines.join('\n'));
  const tok = logged.find(l => l.path === '/token');
  assert.equal(tok.grantType, 'authorization_code');
  assert.equal(tok.error, 'invalid_grant');
  assert.ok(!logged.some(l => l.status < 400), 'successful requests are not logged');
  const text = JSON.stringify(logged);
  assert.ok(!/not-a-real-code|Bearer|tok\d+-|code_verifier/.test(text), 'no codes, tokens or verifiers in logs: ' + text);
});

test('an exception is logged and answered with 500', async () => {
  const client = await connected();
  await client.close();
  const id = await registerClient();
  const {access_token} = await (await exchange(id, await codeFor(id))).json();
  logged.length = 0; failMcp = true;
  try {
    const r = await get('/mcp', {method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + access_token},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})});
    assert.equal(r.status, 500);
  } finally { failMcp = false; }
  const ex = logged.find(l => l.message === 'unhandled exception');
  assert.match(ex.error, /boom/);
  assert.deepEqual(ex.rpc, ['tools/list']);
  assert.ok(logged.some(l => l.status === 500), 'the 500 response is logged too');
  assert.ok(!JSON.stringify(logged).includes(access_token));
});

test('only the error code and message of an error body are logged', () => {
  assert.deepEqual(errorSummary('{"error":"invalid_grant","error_description":"Code expired.","refresh_token":"secret-1"}'), {error: 'invalid_grant', message: 'Code expired.'});
  assert.deepEqual(errorSummary('{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error","data":"secret-2"},"id":null}'), {error: '-32700', message: 'Parse error'});
  assert.deepEqual(errorSummary('{"error":"not_owner","message":"This tracker belongs to a different Google account."}'), {error: 'not_owner', message: 'This tracker belongs to a different Google account.'});
  assert.deepEqual(errorSummary('<html>secret-3</html>'), {format: 'non-json'});
  assert.deepEqual(errorSummary(''), {});
  assert.ok(!JSON.stringify(errorSummary('{"error":{"code":1,"message":"x","token":"secret-4"}}')).includes('secret'));
});

test('save_program refuses version 1 programs and the fields the tracker no longer works out, and saves nothing', async () => {
  const client = await connected();
  const before = JSON.stringify(programStore);
  const v1 = await call(client, 'save_program', {id: 'old', program: {name: 'Old', start: '2027-05-03', weeks: 1, days: {}}});
  assert.match(v1.body, /version must be 2/);
  const old = structuredClone(WINTER);
  Object.assign(old, {start: '2027-05-03', refs: {b: {name: 'Bench', value: 120}}, rounding: 2.5, rpeTable: [{rpe: 8, pct: 0.92}], weekMeta: {1: {label: 'Base', ph: 'vol'}}});
  old.days['w1-mon'].items[0].estimate = 'b';
  old.days['w1-mon'].items[0].sets[0].load = {pct: 0.7, of: 'b'};
  const r = await call(client, 'save_program', {id: 'old', program: old});
  assert.equal(r.isError, true);
  for (const reason of ['refs is no longer', 'rounding is no longer', 'rpeTable is no longer', 'weekMeta.1.ph is no longer', 'w1-mon exercise 1: estimate', 'w1-mon exercise 1 set 1: load must be a final number'])
    assert.ok(r.body.includes(reason), reason + ' in ' + r.body);
  assert.equal(JSON.stringify(programStore), before);
  await client.close();
});

test('restore_program_version refuses a version in the old format and leaves the current program alone', async () => {
  const client = await connected();
  programStore['legacy-block'] = {...structuredClone(WINTER), name: 'Legacy now', start: '2027-07-05'};
  history['legacy-block~1'] = {programId: 'legacy-block', savedAt: 1, program: {name: 'Legacy', start: '2027-07-05', weeks: 1, days: {}}};
  const r = await call(client, 'restore_program_version', {version_id: 'legacy-block~1'});
  assert.equal(r.isError, true);
  assert.match(r.body, /old format/);
  assert.equal(programStore['legacy-block'].name, 'Legacy now');
  delete programStore['legacy-block']; delete history['legacy-block~1'];
  await client.close();
});

test('get_profile returns the stored profile; save_profile merges a fragment, nested maxes included', async () => {
  const client = await connected();
  assert.deepEqual(JSON.parse((await call(client, 'get_profile')).body), {goals: 'Total 500'});
  await call(client, 'save_profile', {profile: {maxes: {squat: 185}, heightCm: 178}});
  const r = JSON.parse((await call(client, 'save_profile', {profile: {maxes: {bench: 125}, goals: null}})).body);
  assert.deepEqual(r.saved, ['maxes', 'goals']);
  assert.deepEqual(r.profile, {goals: null, maxes: {squat: 185, bench: 125}, heightCm: 178});
  profileStore = {goals: 'Total 500'};
  await client.close();
});

test('save_profile refuses unknown fields and bad values, naming them, and saves nothing', async () => {
  const client = await connected();
  const r = await call(client, 'save_profile', {profile: {heightCm: 30, maxes: {ohp: 80, squat: -1}, shoe: 'Adidas', birthDate: '30/06/1995'}});
  assert.equal(r.isError, true);
  for (const reason of ['heightCm must be a number from 100 to 250', 'maxes.ohp: must be one of squat, bench, deadlift',
    'maxes.squat must be a number of kg above 0', 'shoe is not a profile field', 'birthDate must be a date like 1995-06-30'])
    assert.ok(r.body.includes(reason), reason + ' in ' + r.body);
  assert.deepEqual(profileStore, {goals: 'Total 500'});
  await client.close();
});

test('the copied templates all load', () => {
  assert.deepEqual(templateProblems, []);
  assert.deepEqual(templates.map(t => t.id), ['beginner-3day', 'peak-test-4wk', 'strength-8wk']);
});

test('list_templates gives each template without its plan', async () => {
  const client = await connected();
  const list = JSON.parse((await call(client, 'list_templates')).body);
  assert.deepEqual(list.map(t => t.id), ['beginner-3day', 'peak-test-4wk', 'strength-8wk']);
  assert.deepEqual(Object.keys(list[0]).sort(), ['id', 'needs', 'summary', 'title', 'weeks']);
  await client.close();
});

test('get_template gives the template, the maxes it needs from the profile, and the steps; a missing max is asked for first', async () => {
  const client = await connected();
  const saved = profileStore;
  try {
    profileStore = {maxes: {squat: 180, bench: 120, deadlift: null}};
    const r = JSON.parse((await call(client, 'get_template', {id: 'strength-8wk'})).body);
    assert.equal(r.template.id, 'strength-8wk');
    assert.deepEqual(r.maxes, {squat: 180, bench: 120, deadlift: null});
    assert.deepEqual(r.missing, ['deadlift']);
    assert.match(r.steps, /^1\. First ask the lifter for their deadlift max/);
    assert.match(r.steps, /pct × the lifter's squat\/bench\/deadlift max, rounded to the nearest 2\.5 kg/);
    assert.match(r.steps, /ask before saving/);
    profileStore = {maxes: {squat: 180, bench: 120, deadlift: 220}};
    const all = JSON.parse((await call(client, 'get_template', {id: 'strength-8wk'})).body);
    assert.deepEqual(all.missing, []);
    assert.match(all.steps, /^1\. Replace every load/);
    const none = await call(client, 'get_template', {id: 'nope'});
    assert.equal(none.isError, true);
    assert.match(none.body, /No template with id "nope"/);
  } finally { profileStore = saved; await client.close(); }
});

test('save_program refuses a template plan whose placeholders were not filled', async () => {
  const client = await connected();
  const r = await call(client, 'save_program', {id: 'unfilled', program: {...templates[0].plan, start: '2028-01-03'}});
  assert.equal(r.isError, true);
  assert.match(r.body, /percentages are not worked out/);
  assert.equal(programStore.unfilled, undefined);
  await client.close();
});
