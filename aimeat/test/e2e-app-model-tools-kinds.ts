/**
 * @file test/e2e-app-model-tools-kinds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app tools of a data model whose kinds are more than plain fields in one place, on REST,
 *   the node MCP and the CLI: a memory record per thing (`key`) with a version check, fields with parts
 *   (a text in several languages, lines, an object, several choices, a local time), kinds in a workspace
 *   beside the app's main one (`places`), and tools bound to an action of the app's own extension. Beside
 *   each: the refusal, another account, and an agent without the permission word.
 *
 *   THE STALE SAVE is made by the data library itself over HTTP, as the app's page does it: a tool call
 *   reads and saves in one go, so it never holds an old version.
 * @structure model and page; publish; a record per thing; fields with parts; places; extension tools; republish
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-model-tools-kinds
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { modelCalls } from '../src/services/app-model-tools/internal/calls.js';
import { modelLib } from '../src/services/app-model-tools/internal/lib.js';
import { assert, BASE, countFailure, finish, json, test } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { approveApp } from './helpers/app-grant.js';

const stamp = randomBytes(4).toString('hex'), APP = `mk${stamp}`, FILE = `${APP}.html`, EXT = `mkext${stamp}`;
interface Person { name: string; token: string }
interface Answer { ok: boolean; status: number; code: string; data: any; text: string }
type Call = (tool: string, input?: object) => Promise<Answer>;
const people: Person[] = [];

const api = (path: string, token?: string, method = 'GET', body?: unknown) => json(path, {
  method, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
async function makePerson(prefix: string): Promise<Person> {
  const name = prefix + stamp, password = 'ModelKinds1234';
  const made = await api('/v1/ghii', undefined, 'POST', { username: name, display_name: name, password });
  assert(made.status === 201, `register ${made.status}`);
  const login = await ownerSignIn(BASE, name, password);
  assert(login.status === 200, `sign in ${login.status}`);
  const person = { name, token: login.body.data.token as string };
  people.push(person);
  return person;
}

// ── The app ──────────────────────────────────────────────────────────────────────────────────────────
const text = (label: string, more = {}) => ({ type: 'text', label, ...more });
const team = (label: string, more = {}) => ({ label, store: 'team', personal: false, why: 'To keep the family on the same page', tools: ['list', 'save', 'remove'], fields: { name: text('Name', { required: true }) }, ...more });
const book = { name: 'book', action: `ext:${EXT}:book`, description: 'Book a free time for the caller.', input: { type: 'object', properties: { start: { type: 'string' } }, required: ['start'], additionalProperties: false } };
const agree = { name: 'agree', action: `ext:${EXT}:agree`, description: 'Agree to the terms of a booking.', input: { type: 'object', properties: {} } };
const places = {
  adults: { label: 'The adults\' space', kind: `adults-${stamp}` },
  circle: { label: 'A child\'s circle', kind: `circle-${stamp}`, many: true },
  garage: { label: 'The garage', kind: `garage-${stamp}` },
};
const kinds = {
  plan: { label: 'Plan', store: 'mine', key: `${APP}.plans.<id>`, tags: ['plans'], personal: false, why: 'To see what a plan costs', title: 'name', tools: ['list', 'save', 'remove'], fields: {
    name: text('Name', { languages: ['fi', 'en'], required: true }),
    events: { type: 'lines', label: 'Events', title: 'title', fields: { title: text('What', { required: true }), date: { type: 'date', label: 'Date' }, done: { type: 'yesno', label: 'Done' } } },
    cash: { type: 'object', label: 'Cash', fields: { date: { type: 'date', label: 'Day' }, amount: { type: 'money', label: 'Amount', currency: 'EUR' } } },
    days: { type: 'choice', many: true, numbers: true, label: 'Days', options: [{ value: 1, label: 'Mon' }, { value: 3, label: 'Wed' }, { value: 0, label: 'Sun' }] },
    zone: { type: 'zone', label: 'Zone' }, allDay: { type: 'yesno', label: 'All day' },
    from: { type: 'localtime', label: 'Starts', zone: 'zone', allDay: 'allDay' }, to: { type: 'localtime', label: 'Ends', zone: 'zone', allDay: 'allDay', dayAfter: true },
  } },
  chore: team('Chore'),
  payslip: team('Payslip', { place: 'adults' }),
  ride: team('Ride', { place: 'circle' }),
  car: team('Car', { place: 'garage' }),
  slot: { label: 'Booking', store: 'app', personal: false, why: 'To keep the times that are taken', tools: [book, agree], fields: { start: text('Start') } },
};
const SCOPES = 'memory:read memory:write memory:delete organism:read organism:write organism:rows';
const page = (its: object) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Model kinds</title><meta name="aimeat-scopes" content="${SCOPES}">
<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-data.js"></script>
<script type="application/json" id="aimeat-model">${JSON.stringify(block(its))}</script></head><body><p>Model kinds</p><script>const m = AIMEAT.data.model(); m.plan.load();</script></body></html>`;
const block = (its: object) => ({ app: APP, what: 'Plans, rides and bookings that a test keeps.', usedFor: 'To try the kinds a data model can have.', places, kinds: its });
const publish = (person: Person, its: object) => api('/v1/apps', person.token, 'POST', {
  filename: FILE, content: Buffer.from(page(its)).toString('base64'), name: 'Model kinds', description: 'An app whose data model has every kind of kind', category: 'utility',
});
// The bookings are the caller's own: the action keeps them under the name of who called.
const SCRIPTS = {
  book: `export default async function(ctx, input){
    const key = 'slots.' + ctx.caller.gaii.replace(/[^a-z0-9]/gi, '-');
    const taken = (await ctx.memory.get(key)) || [];
    taken.push(input.start);
    await ctx.memory.set(key, taken, { visibility: 'private' });
    return { by: ctx.caller.gaii, taken: taken };
  }`,
  agree: 'export default async function(){ return { agreed: true }; }',
};

// ── The surfaces ─────────────────────────────────────────────────────────────────────────────────────
const cli: typeof callTool = async (session, name, args) => {
  const answer = await callToolOnCli(session, name, args ?? {});
  assert(answer !== null, `the CLI has no ${name}`);
  return answer;
};
/** The three ways one caller calls a tool of the app. A permission refusal reads 403 on REST. */
async function surfacesOf(owner: Person, token: string): Promise<[string, Call][]> {
  const session: McpSession = await openSession(BASE, token);
  const over = (run: typeof callTool): Call => async (tool, input = {}) => {
    const r = await run(session, 'aimeat_app_tool_invoke', { owner: owner.name, app: FILE, tool, input });
    return { ok: !r.isError, status: 0, code: r.isError ? /^([A-Z][A-Z0-9_]+):/.exec(r.text)?.[1] ?? '' : '', data: r.data?.result, text: r.text };
  };
  return [['REST', rest(owner, token)], ['MCP', over(callTool)], ['CLI', over(cli)]];
}
const rest = (owner: Person, token: string): Call => async (tool, input = {}) => {
  const r = await api(`/v1/apps/${owner.name}/${FILE}/webmcp/tools/${tool}`, token, 'POST', { input });
  return { ok: r.status === 200, status: r.status, code: r.body?.error?.code ?? '', data: r.body?.data?.result, text: `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}` };
};
const refused = (a: Answer, code: string, what: string) => assert(!a.ok && a.code === code, `${what}: wanted ${code}, got ${a.text}`);
const same = (a: unknown, b: unknown, what: string) => assert(isDeepStrictEqual(a, b), `${what}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`);
/** A record as a surface answers it, without who wrote it. */
const without = (rec: any, name: string) => Object.fromEntries(Object.entries(rec ?? {}).filter(([k]) => k !== name)) as Record<string, any>;
const bare = (rec: any) => without(rec, 'origin');

console.log(`App tools of a data model with keys, parts, places and an extension at ${BASE}`);
try {
  const alice = await makePerson('mka'), bob = await makePerson('mkb');
  const call = ['exchange:write', 'ext:invoke'], reads = ['memory:read', 'memory:read-as-owner', 'organism:read'], writes = ['memory:write', 'memory:write-as-owner', 'organism:write'];
  const claude = await makeAgent(BASE, alice, [...call, ...reads, ...writes, 'memory:delete']);
  const keeper = await makeAgent(BASE, alice, [...call, ...reads, ...writes]), reader = await makeAgent(BASE, alice, [...call, ...reads]);
  const mute = await makeAgent(BASE, alice, [...reads, ...writes]);
  const bobs = await makeAgent(BASE, bob, [...call, ...reads, ...writes, 'memory:delete']);
  const me = claude.gaii.slice(claude.gaii.indexOf('#') + 1);
  const person = rest(alice, alice.token);
  const surfaces = await surfacesOf(alice, claude.token);
  const his = await surfacesOf(alice, bobs.token);
  const stored = (key: string) => api(`/v1/memory/${encodeURIComponent(key)}`, alice.token);
  const plans = async () => ((await api(`/v1/memory?prefix=${APP}.plans.`, alice.token)).body.data.items as any[]).map((i) => i.key as string).sort();

  await test('the app\'s extension is installed, with one action that is the person\'s own decision', async () => {
    const action = (id: string, more = {}) => ({ id, method: 'POST', path: `/${id}`, script: id, ...more });
    const manifest = JSON.stringify({ metadata: { name: EXT, version: '1.0.0', description: 'Bookings of a test app', author: 'e2e' }, actions: [action('book'), action('agree', { decision: 'person' })], limits: { timeout_ms: 5000, max_api_calls: 20 } });
    const made = await api('/v1/extensions', alice.token, 'POST', { manifest, scripts: SCRIPTS });
    assert(made.status === 201, `install ${made.status} ${JSON.stringify(made.body.error)}`);
    const on = await api(`/v1/extensions/${EXT}/activate`, alice.token, 'POST');
    assert(on.status === 200, `activate ${on.status} ${JSON.stringify(on.body.error)}`);
    const kept = await api(`/v1/extensions/${EXT}`, alice.token);
    assert(kept.body.data?.extension?.status === 'active' && kept.body.data.extension.actions.length === 2, `the extension as it is read: ${JSON.stringify(kept.body.data?.extension)}`);
  });

  const named = Object.entries(kinds).flatMap(([k, v]) => v.tools.map((t) => `${k}_${typeof t === 'string' ? t : t.name}`)).filter((n) => n !== 'slot_agree').sort();
  const manifestTools = async () => ((await api(`/v1/memory/${encodeURIComponent(me)}/apps.${FILE}.tools`)).body?.data?.value?.tools ?? []) as any[];

  await test('a publish stores every tool but the one bound to the person\'s decision, and names that one', async () => {
    const r = await publish(alice, kinds);
    assert(r.status === 201, `publish ${r.status} ${JSON.stringify(r.body.error)}`);
    const said = r.body.data.data_model;
    assert(said?.problems?.length === 1 && said.problems[0].includes('slot_agree') && !said.problems[0].includes('slot_book'), `problems ${JSON.stringify(said?.problems)}`);
    const kept = await api(`/v1/memory/${encodeURIComponent(me)}/apps.${FILE}.tools`);
    assert(kept.status === 200, `the manifest ${kept.status}`);
    const tools = kept.body.data.value.tools as any[];
    same(tools.map((t) => t.name).sort(), named, 'the manifest');
    same(tools.find((t) => t.name === 'slot_book')?.action_id, book.action, 'the binding');
    refused(await person('slot_agree'), 'TOOL_NOT_FOUND', 'the tool that was left out');
  });

  await test('the publish answer names the tools that are stored, and no other', async () => {
    const r = await publish(alice, kinds);
    assert(r.status < 300, `publish ${r.status} ${JSON.stringify(r.body.error)}`);
    same([...(r.body.data.data_model?.tools ?? [])].sort(), named, 'data_model.tools');
  });

  // ── A memory record per thing ─────────────────────────────────────────────────────────────────────
  let planId = '', lastId = '';
  await test('each record of a kind with a key is a memory record of its own', async () => {
    const ids: string[] = [];
    for (const [name, by] of surfaces) {
      const made = await by('plan_save', { name: { en: `Plan ${name}` } });
      assert(made.ok && made.data.added, `${name} ${made.text}`);
      ids.push(made.data.record.id);
    }
    same(await plans(), ids.map((id) => `${APP}.plans.${id}`).sort(), 'one key per plan');
    const one = await stored(`${APP}.plans.${ids[0]}`);
    same(one.body.data.value.name, { en: 'Plan REST' }, 'the value is the record');
    same([one.body.data.tags, one.body.data.visibility], [['plans'], 'owner'], 'its tags and who sees it');
    for (const [name, by] of surfaces) same((await by('plan_list')).data?.total, 3, `${name} lists them`);
    planId = ids[0]!;
    lastId = ids[2]!;
  });

  await test('a save over a plan that changed meanwhile is refused, and the newer one stays', async () => {
    const { nodeModel } = await modelLib();
    const io = modelCalls(((path: string, init?: RequestInit) => fetch(`${BASE}${path}`, init)) as Parameters<typeof modelCalls>[0], { token: alice.token, me, agent: false });
    const open = nodeModel(block(kinds), io.calls, null).plan!;
    await open.load();
    assert(open.get(planId), 'the page has read the plan');
    assert((await surfaces[1]![1]('plan_save', { id: planId, cash: { amount: 20 } })).ok, 'an agent changes it');
    const late = await open.save({ id: planId, cash: { amount: 10 } }).then(() => 'stored', (e: any) => e.code);
    same(late, 'VERSION_CONFLICT', 'the save of the page');
    same((await stored(`${APP}.plans.${planId}`)).body.data.value.cash, { amount: 20 }, 'what is stored');
    // The page has the newest after the refusal, so what the person then saves goes through.
    await open.save({ id: planId, cash: { amount: 30 } });
    same((await person('plan_list', { id: planId })).data.records[0].cash, { amount: 30 }, 'the next save');
  });

  await test('a plan is deleted with memory:delete and not without it', async () => {
    for (const [name, by] of await surfacesOf(alice, keeper.token)) {
      assert((await by('plan_save', { id: planId, name: { fi: `Suunnitelma ${name}` } })).ok, `${name} may write`);
      const no = await by('plan_remove', { id: planId });
      assert(!no.ok && /memory:delete/.test(no.text), `${name} deletes without the word: ${no.text}`);
    }
    same((await plans()).length, 3, 'nothing was deleted');
    for (const [i, [name, by]] of surfaces.entries()) {
      const id = i ? (await person('plan_save', { name: { en: 'One more' } })).data.record.id : lastId;
      assert((await by('plan_remove', { id })).ok, `${name} with the word`);
      same([(await stored(`${APP}.plans.${id}`)).status, (await plans()).length], [404, 2], `${name} that record and no other is gone`);
      refused(await by('plan_remove', { id }), 'RECORD_NOT_FOUND', `${name} twice`);
    }
  });

  // ── Fields with parts ─────────────────────────────────────────────────────────────────────────────
  const whole = {
    name: { fi: 'Mökki', en: 'Cottage' }, events: [{ title: 'Roof', date: '2027-05-03', done: true }, { title: 'Paint' }], cash: { date: '2027-04-30', amount: 1250.5 },
    days: [0, 1], zone: 'Europe/Helsinki', allDay: true, from: '2027-05-01', to: '2027-05-03',
  };
  await test('what one surface saves the other two read in the same form', async () => {
    for (const [name, by] of surfaces) {
      const made = await by('plan_save', whole);
      assert(made.ok, `${name} ${made.text}`);
      const rec = bare(made.data.record);
      assert(rec.events.length === 2 && rec.events.every((l: any) => typeof l.id === 'string' && l.id) && rec.events[0].id !== rec.events[1].id, `${name} the lines have ids: ${JSON.stringify(rec.events)}`);
      same({ ...rec, id: '', events: rec.events.map((l: any) => without(l, 'id')) }, { id: '', ...whole, days: [1, 0] }, `${name} answers what was given, the days in the order of the choices`);
      for (const [other, read] of surfaces) {
        const listed = await read('plan_list', { id: rec.id });
        same(bare(listed.data?.records?.[0]), rec, `${other} reads what ${name} saved`);
      }
      same({ id: rec.id, ...bare((await stored(`${APP}.plans.${rec.id}`)).body.data.value) }, rec,`${name} stored it in that form`);
    }
  });

  await test('a change of one part leaves the others, on every surface', async () => {
    for (const [name, by] of surfaces) {
      const old = bare((await person('plan_save', whole)).data.record);
      const now = await by('plan_save', { id: old.id, name: { en: 'House' }, cash: { amount: 5 }, events: [{ ...old.events[1], done: true }, { title: 'New' }] });
      assert(now.ok, `${name} ${now.text}`);
      const rec = now.data.record;
      same([rec.name, rec.cash], [{ fi: 'Mökki', en: 'House' }, { date: '2027-04-30', amount: 5 }], `${name} the text and the object`);
      same([rec.events.length, rec.events[0]], [2, { ...old.events[1], done: true }], `${name} a line keeps its id`);
      const timed = await by('plan_save', { id: old.id, allDay: false, from: '2027-05-01T10:00', to: '2027-05-01T12:00' });
      same([timed.data?.record.from, timed.data?.record.to], ['2027-05-01T10:00', '2027-05-01T12:00'], `${name} times: ${timed.text}`);
      const days = await by('plan_save', { id: old.id, allDay: true });
      same([days.data?.record.from, days.data?.record.to], ['2027-05-01', '2027-05-02'], `${name} whole days, ended by the day after: ${days.text}`);
      assert((await person('plan_remove', { id: old.id })).ok, 'taken away');
    }
  });

  await test('a wrong part is refused with its place, and nothing is stored', async () => {
    const before = await plans();
    for (const [name, by] of surfaces) {
      const day = await by('plan_save', { ...whole, events: [{ title: 'Roof' }, { title: 'Paint', date: 'soon' }] });
      refused(day, 'INVALID_RECORD', `${name} a day that is not`);
      assert(day.text.includes('events.1.date'),`${name} names the line and the field: ${day.text}`);
      refused(await by('plan_save', { ...whole, events: [{ date: '2027-05-03' }] }), 'INVALID_RECORD', `${name} a line without what it needs`);
      refused(await by('plan_save', { ...whole, zone: 'Mars/Phobos' }), 'INVALID_RECORD', `${name} a zone that is not`);
      refused(await by('plan_save', { ...whole, name: {} }), 'INVALID_RECORD', `${name} no words in any language`);
      refused(await by('plan_save', { ...whole, name: { sv: 'Stuga' } }), 'INVALID_INPUT', `${name} a language the field has not`);
      refused(await by('plan_save', { ...whole, days: [5] }), 'INVALID_INPUT', `${name} a choice that is not`);
      refused(await by('plan_save', { ...whole, cash: { colour: 'red' } }), 'INVALID_INPUT', `${name} a field the object has not`);
    }
    same(await plans(), before, 'the records');
  });

  // ── Kinds in other workspaces ─────────────────────────────────────────────────────────────────────
  let org = '';
  const ws = { main: '', adults: '', one: '', two: '' };
  const main = () => ({ organism_id: org, ws: ws.main });
  await test('a place is not ready before the app\'s workspace is chosen', async () => {
    for (const [name, by] of surfaces) {
      const no = await by('payslip_list');
      refused(no, 'PLACE_NOT_READY', name);
      assert(no.text.includes('has not been chosen yet'), `${name} says why: ${no.text}`);
    }
  });

  await test('the organism has its workspaces, each made with the kind the model names', async () => {
    const o = await api('/v1/organisms', alice.token, 'POST', { name: `Kinds ${stamp}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'private' });
    assert(o.status === 201, `organism ${o.status}`);
    org = o.body.data.organism.id;
    const make = async (name: string, kind: string, space: string) => {
      const r = await api(`/v1/organisms/${org}/workspaces`, alice.token, 'POST', { name, manifest: { manifestVersion: '1', name, kind, status: 'active',
        objectTypes: [{ name: space, namespace: space, mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: `schema:${space}@1`, cardinality: 'many' }] } });
      assert(r.status === 201, `workspace ${name} ${r.status} ${JSON.stringify(r.body.error)}`);
      return r.body.data.ws as string;
    };
    ws.main = await make('Family', APP, 'chore');
    ws.adults = await make('Adults', places.adults.kind, 'payslip');
    ws.one = await make('Circle one', places.circle.kind, 'ride');
    ws.two = await make('Circle two', places.circle.kind, 'ride');
  });

  await test('a kind in a second workspace is saved there and read from there, on every surface', async () => {
    for (const [name, by] of surfaces) {
      const made = await by('payslip_save', { name: `Payslip ${name}`, workspace: main() });
      assert(made.ok, `${name} ${made.text}`);
      assert((await by('chore_save', { name: `Chore ${name}`, workspace: main() })).ok, `${name} the main workspace too`);
    }
    for (const [name, by] of surfaces) same((await by('payslip_list', { workspace: main() })).data?.total, 3, `${name} reads them`);
    const held = async (id: string) => (await api(`/v1/organisms/${org}/workspace?ws=${id}`, alice.token)).body.data.objects as Record<string, any[]>;
    const [inMain, inAdults] = [await held(ws.main), await held(ws.adults)];
    same([inAdults.payslip?.length, inMain.payslip?.length ?? 0, inMain.chore?.length], [3, 0, 3], 'where the records are');
  });

  await test('the workspaces of a place with many are read together, and a new record says which one', async () => {
    for (const [name, by] of surfaces) {
      const asked = await by('ride_save', { name: 'Nowhere', workspace: main() });
      refused(asked, 'INVALID_RECORD', `${name} which one`);
      assert(asked.text.includes('workspace'), `${name} names what is missing: ${asked.text}`);
      refused(await by('ride_save', { name: 'Elsewhere', into: ws.adults, workspace: main() }), 'INVALID_RECORD', `${name} a workspace of another place`);
      for (const [into, label] of [[ws.one, 'one'], [ws.two, 'two']] as const) {
        const made = await by('ride_save', { name: `${name} ${label}`, into, workspace: main() });
        assert(made.ok && made.data.record.workspace === into, `${name} ${label} ${made.text}`);
      }
    }
    for (const [name, by] of surfaces) {
      const all = await by('ride_list', { workspace: main() }), some = await by('ride_list', { in_workspace: ws.two, workspace: main() });
      same([all.data?.total, some.data?.count, some.data?.records.every((r: any) => r.workspace === ws.two)], [6, 3, true], `${name} all of them and one of them`);
      const one = all.data.records.find((r: any) => r.name === `${name} one`);
      const changed = await by('ride_save', { id: one.id, name: `${name} changed`, workspace: main() });
      assert(changed.ok && changed.data.record.workspace === ws.one, `${name} a change stays in its workspace: ${changed.text}`);
      refused(await by('ride_save', { id: one.id, into: ws.two, workspace: main() }), 'INVALID_RECORD', `${name} a record does not move`);
    }
    const gone = await person('ride_list', { q: 'cli two', workspace: main() });
    assert((await surfaces[2]![1]('ride_remove', { id: gone.data.records[0].id, workspace: main() })).ok, 'deleted');
    const left = await person('ride_list', { workspace: main() });
    same([left.data.total, left.data.records.filter((r: any) => r.workspace === ws.two).length], [5, 2], 'one record less, in its own workspace');
  });

  await test('a place no workspace is of is refused, and nothing is saved elsewhere', async () => {
    for (const [name, by] of surfaces) {
      const none = await by('car_list', { workspace: main() });
      refused(none, 'PLACE_NOT_READY', `${name} reads`);
      assert(none.text.includes('has no workspace of the kind'), `${name} says that it is missing: ${none.text}`);
      refused(await by('car_save', { name: 'Volvo', workspace: main() }), 'PLACE_NOT_READY', `${name} saves`);
    }
    const everywhere = await Promise.all(Object.values(ws).map(async (id) => (await api(`/v1/organisms/${org}/workspace?ws=${id}`, alice.token)).text));
    assert(!everywhere.some((t) => t.includes('Volvo')), 'the car is in no workspace');
  });

  await test('an agent without the permission word reads the kinds and writes none of them', async () => {
    const before = await plans();
    for (const [name, by] of await surfacesOf(alice, reader.token)) {
      assert((await by('plan_list')).ok && (await by('ride_list', { workspace: main() })).ok && (await by('payslip_list', { workspace: main() })).ok, `${name} reads`);
      for (const [tool, input, word] of [['plan_save', whole, 'memory:write'], ['payslip_save', { name: 'Sneaked in', workspace: main() }, 'organism:write'], ['ride_save', { name: 'Sneaked in', into: ws.one, workspace: main() }, 'organism:write']] as const) {
        const no = await by(tool, input);
        assert(!no.ok && (no.status === 0 || no.status === 403) && no.text.includes(word), `${name} ${tool}: ${no.text}`);
      }
    }
    same([await plans(), (await person('payslip_list', { q: 'sneaked', workspace: main() })).data.count, (await person('ride_list', { q: 'sneaked', workspace: main() })).data.count], [before, 0, 0], 'nothing was stored');
  });

  // ── Another account ───────────────────────────────────────────────────────────────────────────────
  await test('another account gets nothing before its person has allowed the app', async () => {
    for (const [name, by] of [...his, ['person', rest(alice, bob.token)] as [string, Call]]) {
      for (const [tool, input] of [['plan_list', {}], ['plan_save', whole], ['plan_remove', { id: planId }], ['payslip_list', { workspace: main() }], ['ride_list', { workspace: main() }], ['ride_save', { name: 'x', into: ws.one, workspace: main() }]] as const) {
        const no = await by(tool, input);
        refused(no, 'APP_NOT_APPROVED', `${name} ${tool}`);
        assert(!no.text.includes('Payslip') && !no.text.includes('Cottage'), `${name} ${tool} shows a record: ${no.text}`);
      }
    }
  });

  await test('allowed, it has its own plans only, and nothing of an organism it is not in', async () => {
    await approveApp(BASE, { app: `${alice.name}/${FILE}`, scope: 'memory:read memory:write', token: bob.token });
    const less = await his[0]![1]('plan_remove', { id: planId });
    refused(less, 'APP_NOT_APPROVED', 'a deletion the person did not allow');
    assert(less.text.includes('memory:delete'), `it names the word: ${less.text}`);
    await approveApp(BASE, { app: `${alice.name}/${FILE}`, scope: SCOPES, token: bob.token });
    const before = await plans();
    for (const [name, by] of his) {
      same((await by('plan_list')).data?.total, 0, `${name} sees no plan of alice`);
      refused(await by('plan_list', { id: planId }), 'RECORD_NOT_FOUND', `${name} by its id`);
      refused(await by('plan_save', { id: planId, cash: { amount: 0 } }), 'RECORD_NOT_FOUND', `${name} changes it`);
      refused(await by('plan_remove', { id: planId }), 'RECORD_NOT_FOUND', `${name} deletes it`);
      for (const tool of ['payslip_list', 'ride_list', 'car_list']) {
        const out = await by(tool, { workspace: main() });
        assert(!out.ok && !out.text.includes('Payslip') && !out.text.includes('Circle'), `${name} ${tool} outside the organism: ${out.text}`);
      }
    }
    const own = await his[1]![1]('plan_save', { name: { en: 'Bob\'s' } });
    assert(own.ok, own.text);
    assert((await his[2]![1]('plan_remove', { id: own.data.record.id })).ok, 'and deletes his own');
    same([await plans(), (await person('plan_list', { id: planId })).data.records[0].cash], [before, { amount: 30 }], 'alice\'s plans are as they were');
  });

  await test('a place this person may not open is refused, and of many only the open ones are read', async () => {
    const joined = await api(`/v1/organisms/${org}/join`, bob.token, 'POST', {});
    assert(joined.status === 201, `join ${joined.status} ${JSON.stringify(joined.body.error)}`);
    for (const id of [ws.main, ws.one]) {
      const g = await api(`/v1/organisms/${org}/workspace-access/grant`, alice.token, 'POST', { ws: id, grantee: bob.name, role: 'contributor' });
      assert(g.status === 200, `grant ${g.status} ${JSON.stringify(g.body.error)}`);
    }
    for (const [name, by] of his) {
      const closed = await by('payslip_list', { workspace: main() });
      refused(closed, 'PLACE_NOT_READY', `${name} reads`);
      assert(closed.text.includes('is not open to the person'), `${name} says that it is closed: ${closed.text}`);
      refused(await by('payslip_save', { name: 'Planted', workspace: main() }), 'PLACE_NOT_READY', `${name} saves`);
      const rides = await by('ride_list', { workspace: main() });
      same([rides.data?.total, rides.data?.records.every((r: any) => r.workspace === ws.one)], [3, true], `${name} the open circle alone: ${rides.text}`);
      refused(await by('ride_save', { name: 'Planted', into: ws.two, workspace: main() }), 'INVALID_RECORD', `${name} into the closed one`);
    }
    same([(await person('payslip_list', { workspace: main() })).data.total, (await person('ride_list', { q: 'planted', workspace: main() })).data.count], [3, 0], 'nothing was planted');
    const his_ = await his[0]![1]('ride_save', { name: 'By bob', workspace: main() });
    assert(his_.ok && his_.data.record.workspace === ws.one, `the only open circle needs no name: ${his_.text}`);
  });

  // ── The app's own extension ───────────────────────────────────────────────────────────────────────
  await test('a tool bound to the app\'s extension runs as its caller, on every surface', async () => {
    const taken: string[] = [];
    for (const [name, by] of surfaces) {
      taken.push(`2027-01-0${taken.length + 1}`);
      const made = await by('slot_book', { start: taken.at(-1) });
      assert(made.ok, `${name} ${made.text}`);
      same(made.data, { by: claude.gaii, taken }, `${name} the action's own answer`);
      refused(await by('slot_book', {}), 'INVALID_INPUT', `${name} without what the action needs`);
    }
  });

  await test('another account gets none of the bookings, and an agent without the word gets no answer', async () => {
    for (const [name, by] of his) {
      const r = await by('slot_book', { start: name });
      assert(!r.text.includes('2027-01-0') && (!r.ok || r.data.by === bobs.gaii), `${name} ${r.text}`);
    }
    const no = await rest(alice, mute.token)('slot_book', { start: 'never' });
    assert(!no.ok && no.status === 403, `an agent without ext:invoke: ${no.text}`);
    const mine = await surfaces[0]![1]('slot_book', { start: 'last' });
    same(mine.data?.taken, ['2027-01-01', '2027-01-02', '2027-01-03', 'last'], 'the bookings of the first caller');
  });

  await test('the next publish without the tool takes it away, and the others stay', async () => {
    const r = await publish(alice, without(kinds, 'slot'));
    assert(r.status < 300, `publish ${r.status} ${JSON.stringify(r.body.error)}`);
    same(r.body.data.data_model?.problems, [], 'no problems');
    same((await manifestTools()).map((t) => t.name).sort(), named.filter((n) => !n.startsWith('slot_')), 'the manifest');
    for (const [name, by] of surfaces) {
      refused(await by('slot_book', { start: 'x' }), 'TOOL_NOT_FOUND', name);
      assert((await by('plan_list')).ok, `${name} the others`);
    }
  });
} catch (e) { countFailure(); console.error(`Setup failed: ${(e as Error).message}`); } finally {
  for (const p of people.reverse()) await test(`cleanup ${p.name.slice(0, 3)}`, async () => {
    assert((await api(`/v1/owners/${p.name}`, p.token, 'DELETE')).status === 200, 'owner cleanup');
  });
}
finish();
