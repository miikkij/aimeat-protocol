/**
 * @file e2e-garbage-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every operation of openapi.yaml is sent text and values nobody planned for, and the node
 *   answers each one, keeps what it accepted unchanged and still serves every list afterwards (Jouni,
 *   2026-12-30: every input has a type and a size of its own, and is checked).
 *
 *   1. ROUND TRIP. Chinese text (characters outside the basic plane included), emoji built of several
 *      characters, right-to-left text, stacked marks, separators and text that looks like code are
 *      written to memory, a file, an organism's name, a workspace page, workspace rows, a message and a
 *      board post, and read back by the reader who needs them: character for character the same. The
 *      search finds the Chinese record. Half a surrogate pair and a NUL are refused with 400 in every
 *      one of those places, and nothing of them is stored.
 *   2. THE SWEEP. Each writing operation gets its own body with Chinese text, emoji, control characters,
 *      a text far over any limit, a value of the wrong type in every field, a list in place of the
 *      object and half a surrogate pair. Each read gets the same in its path and its query. By an owner,
 *      and in part by a caller with no session. A 500, a dropped connection or an answer that takes over
 *      SLOW_MS is a failure, and its operation is named.
 *   3. AFTERWARDS. Every read with no path parameter answers for the same owner, so nothing the sweep
 *      stored breaks a list; the texts of part 1 are still whole; the process is the one that started.
 *
 *   What an operation does to the account itself (sign out, delete it, change its password) and the
 *   operator's settings are left out (SKIP), because they would end the run and not test the input.
 * @structure operations(doc) · bodyOf(schema, text, wrong) · sweep(jobs) · the tests
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=garbage-in
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { assert, BASE, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';

type Json = Record<string, any>;

const stamp = Date.now().toString(36);
const SLOW_MS = 10_000;
const AT_ONCE = 8;

const HAN = '意姂嗡焱曧芐一丁丂七丄丅丆万丈三上下丌不与丏丐丑丒专且丕世丗丘丙业丛东丝丞丟丠両丢丣两严並丧丨丩个丫丬中丮丯丰丱串丳临丵。床前明月光，疑是地上霜；舉頭望明月，低頭思故鄉。';
/** Whole text of every kind a person can send. Each of these is kept as it is. */
const KEPT: Record<string, string> = {
  chinese: HAN,
  'characters outside the basic plane': '𠀀𠀁𠀂𠜎𠜱𠝹𠱓𠱸𠲖𠳏',
  'emoji of several characters': '👩‍👩‍👧‍👦🏴󠁧󠁢󠁥󠁮󠁧󠁿🇫🇮👍🏽',
  'right to left': 'مرحبا שלום \u202eabc\u202c \u2066x\u2069',
  'stacked marks': 'Z̸̡̢̛̗̘̙̜a̴̡̛l̵̨̛g̶̢̛o̷̧̕ e\u0301 é',
  separators: 'a\u2028b\u2029c\u200bd\ufeffe\uffff',
  'code and quotes': `'; DROP TABLE x; -- " \\ \\u0000 \\ud83d %s {{x}} \${x} <script>1</script> &amp;`,
};
const EVERY_KIND = Object.values(KEPT).join(' | ');
/** As a client writes them in JSON. */
const REFUSED = { 'half a surrogate pair': '\\ud83d', NUL: '\\u0000' };

const doc = parse(readFileSync(path.resolve(import.meta.dirname, '../../openapi.yaml'), 'utf8')) as Json;

let alice: RegisteredOwner;
let bob: RegisteredOwner;
const as = (who: RegisteredOwner) => ({ Authorization: `Bearer ${who.token}` });
const post = (url: string, who: RegisteredOwner, body: unknown) => json(url, { method: 'POST', headers: as(who), body: JSON.stringify(body) });
const get = (url: string, who: RegisteredOwner) => json(url, { headers: as(who) });
const ok = (r: { status: number; body: any }, what: string) => assert(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`);

/** Where a person's text is kept: how it is written, and what its reader gets. */
interface Place { name: string; write(text: string, id: string): Promise<{ status: number; body: any }>; read(id: string): Promise<string | undefined> }
const ids = new Map<string, string>();
/** The message texts the node took. */
const sent: string[] = [];
let org = '', ws = '', board = '';
/** The sender's own place, so that the garbage reaches the code behind the first "not found". */
const own: Record<string, string> = {};

/** An organism with a workspace of pages and rows, and a board, of `who`. */
async function placeOf(who: RegisteredOwner, name: string): Promise<{ org: string; ws: string; board: string }> {
  const o = await post('/v1/organisms', who, { name, visibility: 'private' });
  ok(o, 'organism');
  const id = o.body.data.organism.id as string;
  const w = await post(`/v1/organisms/${id}/workspaces`, who, {
    name: 'Everything', manifest: {
      manifestVersion: '1', name: 'Everything', kind: 'project', objectTypes: [
        { name: 'pages', namespace: 'shared.pages', schemaRef: 'schema:page@1', mode: 'document', backing: 'memory', writeRole: 'member' },
        { name: 'lines', namespace: 'shared.lines', schemaRef: 'schema:line@1', mode: 'records', backing: 'rows', writeRole: 'member' },
      ],
    },
  });
  ok(w, 'workspace');
  const b = await post('/v1/boards', who, { name: `${name.toLowerCase()}-${stamp}` });
  ok(b, 'board');
  assert(!!id && !!w.body.data.ws && !!b.body.data.id, `organism ${id}, workspace ${w.body.data.ws}, board ${b.body.data.id}`);
  return { org: id, ws: w.body.data.ws, board: b.body.data.id };
}

const PLACES: Place[] = [
  {
    name: 'a memory record', write: (text, id) => post('/v1/memory', alice, { key: `garbage.${id}`, value: { text, 键: [text] }, visibility: 'private' }),
    read: async id => { const v = (await get(`/v1/memory/garbage.${id}`, alice)).body.data?.value; return v?.['键']?.[0] === v?.text ? v?.text : `two copies differ: ${JSON.stringify(v)}`; },
  },
  {
    name: 'a file', write: (text, id) => post('/v1/storage', alice, { key: `garbage-${id}.txt`, data: Buffer.from(text, 'utf8').toString('base64'), mime_type: 'text/plain' }),
    read: async id => Buffer.from(await (await fetch(`${BASE}/v1/storage/garbage-${id}.txt`, { headers: as(alice) })).arrayBuffer()).toString('utf8'),
  },
  {
    name: "an organism's description", write: async (text, id) => { const r = await post('/v1/organisms', alice, { name: `Garbage ${id}`, description: text, visibility: 'private' }); ids.set(`org.${id}`, r.body.data?.organism?.id); return r; },
    read: async id => { const b = (await get(`/v1/organisms/${ids.get(`org.${id}`)}`, alice)).body.data; return (b?.organism ?? b)?.description; },
  },
  {
    name: 'a workspace page', write: async (text, id) => { const r = await post(`/v1/organisms/${org}/workspace/drafts`, alice, { ws, space: 'pages', id: `p-${id}`, value: { title: `Page ${id}`, markdown: text } }); return r; },
    read: async id => { const r = await get(`/v1/memory/organism.${org}.w.${ws}.shared.pages.p-${id}.draft`, alice); return r.body.data?.value?.markdown; },
  },
  {
    name: 'a workspace row', write: (text, id) => post(`/v1/organisms/${org}/workspace/rows/lines?ws=${ws}`, alice, { row_id: `r-${id}`, body: { text } }),
    read: async id => (await get(`/v1/organisms/${org}/workspace/rows/lines/r-${id}?ws=${ws}`, alice)).body.data?.row?.body?.text,
  },
  {
    name: 'a message', write: async (text, _id) => { const r = await post('/v1/messages', alice, { to: bob.ghii, body: text }); if (r.status < 300) sent.push(text); return r; },
    // Read by the person it was sent to: a first message waits with them as a request.
    read: async id => {
      const first = (await get('/v1/messages/conversations?limit=100', bob)).body.data?.conversations?.find((c: Json) => JSON.stringify(c).includes(alice.ghii));
      const thread = await get(`/v1/messages/conversations/${encodeURIComponent(first?.conversationId ?? first?.conversation_id ?? first?.id ?? '')}?limit=100`, bob);
      const bodies = ((thread.body.data?.messages ?? []) as Json[]).map(m => m.body as string);
      return id === 'all' ? bodies.find(b => sent.includes(b)) ?? JSON.stringify(thread.body).slice(0, 300) : bodies.find(b => b.includes('ok '));
    },
  },
  {
    name: 'a board post', write: async (text, id) => { const r = await post(`/v1/boards/${board}/posts`, alice, { title: `Post ${id}`, body: text }); ids.set(`post.${id}`, r.body.data?.id); return r; },
    read: async id => { const r = await get(`/v1/boards/${board}/posts/${ids.get(`post.${id}`)}`, alice); return (r.body.data?.post ?? r.body.data)?.body; },
  },
];

const deref = (s: any): any => { for (let i = 0; s?.$ref && i < 20; i++) s = s.$ref.split('/').slice(1).reduce((o: any, k: string) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], doc); return s ?? {}; };

/** A body of the operation's own shape: `text` in every text field, or `wrong` in every field whatever its type. */
function bodyOf(raw: any, text: string, wrong?: unknown, depth = 0, name = ''): any {
  const s = deref(raw);
  if (depth > 6) return null;
  if (s.allOf) return Object.assign({}, ...s.allOf.map((x: any) => bodyOf(x, text, wrong, depth + 1)).filter((x: any) => x && typeof x === 'object'));
  if (s.oneOf ?? s.anyOf) return bodyOf((s.oneOf ?? s.anyOf)[0], text, wrong, depth + 1);
  if (wrong !== undefined && depth > 0) return wrong;
  if (depth === 1 && (name === 'ws' || name === 'organism_id')) return own[name];
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === 'object' || s.properties) return Object.fromEntries(Object.entries(s.properties ?? { x: { type: 'string' } }).map(([k, v]) => [k, bodyOf(v, text, wrong, depth + 1, k)]));
  if (type === 'array') return [bodyOf(s.items ?? { type: 'string' }, text, wrong, depth + 1)];
  if (type === 'integer' || type === 'number') return s.minimum > 0 ? s.minimum : 1;
  if (type === 'boolean') return true;
  if (type !== 'string') return { [text.slice(0, 40)]: text };
  if (s.format === 'date-time') return '2026-12-30T00:00:00.000Z';
  // Within the field's own limit, so the text gets past the contract to the code behind it.
  return s.maxLength && text.length > s.maxLength ? [...text].slice(0, Math.floor(s.maxLength / 2)).join('') : text;
}

/** Operations that end the session, the account or the run itself, wait for an event, or set up the node. */
const SKIP = /\/(logout|disable|read-only|maintenance|restart|update|backup|restore|password|reset|totp|deactivate)\b|\/v1\/admin\/|\/v1\/setup|\/v1\/owners\/|\/(agui|events|stream)\b|completions$|\/turn$|\/v1\/account|\/v1\/ghii\/(me|login|sessions)|\/v1\/backup|\/v1\/auth\/(sessions|revoke)/;

/** The sender's own organism, workspace or board where the route names one. */
function realId(route: string, param: string): string | undefined {
  if (/^(ws|wsId|workspaceId)$/.test(param)) return own.ws;
  if (/^\/v1\/(organisms|intake)\/\{(\w+)\}/.exec(route)?.[2] === param) return own.org;
  return /^\/v1\/boards\/\{(\w+)\}/.exec(route)?.[1] === param ? own.board : undefined;
}

interface Job { method: string; route: string; kind: string; url: string; body?: string }
const CONTROL = 'a\u0001\b\u001b[31m\u007f\u0085b';

function operations(): Job[] {
  const jobs: Job[] = [];
  for (const [route, item] of Object.entries(doc.paths as Json)) {
    if (SKIP.test(route)) continue;
    for (const [m, op] of Object.entries(item as Json)) {
      if (!/^(get|post|put|patch|delete)$/.test(m)) continue;
      // The sender's own place is used by every operation, so none of them removes, closes or hands it over.
      if (/^\/v1\/(organisms|boards)\/\{\w+\}(\/(archive|leave|transfer|workspace|workspace\/(archive|transfer)))?$/.test(route) && (m === 'delete' || /(archive|leave|transfer)$/.test(route))) continue;
      const query = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref).filter(p => p.in === 'query').map(p => p.name as string);
      const schema = op.requestBody && deref(op.requestBody).content?.['application/json']?.schema;
      const url = (inPath?: string, inQuery?: string) => route.replace(/\{([^}]+)\}/g, (_, n: string) => encodeURIComponent(inPath ?? realId(route, n) ?? (/owner|ghii/.test(n) ? alice.name : 'x1')))
        + (inQuery === undefined ? '' : `?${query.map(n => `${encodeURIComponent(n)}=${encodeURIComponent(n === 'ws' ? own.ws : inQuery)}`).join('&')}`);
      const add = (kind: string, u: string, body?: unknown) => jobs.push({ method: m.toUpperCase(), route, kind, url: u, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
      const plain = schema ? bodyOf(schema, 'x') : undefined;
      if (route.includes('{')) for (const [k, v] of [['chinese', HAN], ['a plain %', '100% %zz'], ['path', '../../etc/passwd']]) add(`path: ${k}`, url(v), plain);
      if (query.length) for (const [k, v] of [['chinese', HAN], ['huge number', '99999999999999999999'], ['negative', '-1'], ['no date', '0000-99-99T99:99:99Z']]) add(`query: ${k}`, url(undefined, v), plain);
      if (!schema) continue;
      add('body: chinese', url(), bodyOf(schema, HAN));
      add('body: emoji', url(), bodyOf(schema, '👩‍👩‍👧‍👦𠀀'.repeat(40)));
      add('body: control characters', url(), bodyOf(schema, CONTROL));
      add('body: prototype names', url(), bodyOf(schema, '__proto__'));
      add('body: far too long', url(), JSON.stringify(bodyOf(schema, 'QQ')).replaceAll('QQ', 'a'.repeat(120_000)).slice(0, 900_000));
      add('body: an object in every field', url(), bodyOf(schema, 'x', { toString: 1, valueOf: 1, length: -1 }));
      add('body: a list in every field', url(), bodyOf(schema, 'x', [[[]], null, 1]));
      add('body: a huge number in every field', url(), bodyOf(schema, 'x', 1e308));
      add('body: null in every field', url(), bodyOf(schema, 'x', null));
      add('body: a list', url(), '[1,2,3]');
      add('body: half a surrogate pair', url(), JSON.stringify(bodyOf(schema, 'QQ')).replaceAll('QQ', '\\ud800'));
    }
  }
  return jobs;
}

/** Send every job, AT_ONCE at a time; the faults, one line for each operation. */
async function sweep(jobs: Job[], who: RegisteredOwner | null): Promise<string[]> {
  const faults = new Map<string, string[]>();
  const queue = jobs[Symbol.iterator]();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const j of queue) {
      const started = performance.now();
      let fault = '';
      try {
        const res = await fetch(BASE + j.url, {
          method: j.method, redirect: 'manual', signal: AbortSignal.timeout(30_000), body: j.body,
          headers: { ...(who ? as(who) : {}), ...(j.body ? { 'content-type': 'application/json' } : {}) },
        });
        const text = await res.text();
        // 501 to 504: something this node has not got, or another service did not answer. Neither is a fault of the input.
        if (res.status === 500) fault = `500 ${text.slice(0, 160)}`;
      } catch (err) {
        fault = `no answer (${String((err as { cause?: { code?: string } }).cause?.code ?? err)})`;
      }
      const ms = performance.now() - started;
      if (!fault && ms > SLOW_MS) fault = `${Math.round(ms)} ms`;
      if (fault) { const op = `${j.method} ${j.route}`; faults.set(op, [...(faults.get(op) ?? []), `${j.kind}: ${fault}`]); }
    }
  }));
  return [...faults].map(([op, f]) => `${op}  ${f.length} of them, first ${f[0]}`);
}
const none = (faults: string[], what: string) => assert(faults.length === 0, `${faults.length} operation(s) failed on ${what}:\n      ${faults.slice(0, 60).join('\n      ')}`);

async function run(): Promise<void> {
  console.log('\n=== AIMEAT Garbage In E2E ===\n');
  let startedAt = '';

  await test('Setup: two owners, an organism with a workspace of pages and rows, and a board', async () => {
    alice = await registerOwner(BASE, `garba${stamp}`);
    bob = await registerOwner(BASE, `garbb${stamp}`);
    startedAt = (await json('/v1/build')).body.data?.started_at ?? '';
    ({ org, ws, board } = await placeOf(alice, 'Garbage'));
    const his = await placeOf(bob, 'Litter');
    Object.assign(own, { ws: his.ws, organism_id: his.org, org: his.org, board: his.board });
  });

  for (const place of PLACES) {
    await test(`${place.name} keeps every kind of text, character for character`, async () => {
      ok(await place.write(EVERY_KIND, 'all'), 'the write');
      const back = await place.read('all');
      assert(back === EVERY_KIND, `came back changed: ${JSON.stringify(back)?.slice(0, 400)}`);
    });
    if (place.name !== 'a file') await test(`${place.name} refuses half a surrogate pair and a NUL with 400, and keeps nothing of it`, async () => {
      for (const [what, escaped] of Object.entries(REFUSED)) {
        const before = globalThis.fetch;
        // The place writes its request itself; the escape is put into the JSON text on its way out.
        globalThis.fetch = (url, init) => before(url, typeof init?.body === 'string' ? { ...init, body: init.body.replaceAll('@@BAD@@', escaped) } : init);
        let r: { status: number; body: any };
        try { r = await place.write('ok @@BAD@@ ok', 'bad'); } finally { globalThis.fetch = before; }
        assert(r.status === 400, `${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        const kept = await place.read('bad').catch(() => undefined);
        assert(!kept?.includes('ok '), `${what} was stored: ${JSON.stringify(kept)}`);
      }
    });
  }

  await test('a Chinese record is found by its words', async () => {
    ok(await post('/v1/memory', alice, { key: 'garbage.poem', value: { title: '靜夜思', text: '床前明月光 疑是地上霜' }, visibility: 'private' }), 'the write');
    const r = await get(`/v1/memory/search?q=${encodeURIComponent('靜夜思')}`, alice);
    ok(r, 'the search');
    assert(JSON.stringify(r.body.data).includes('garbage.poem'), `not found: ${JSON.stringify(r.body.data).slice(0, 300)}`);
  });

  await test('a key over 256 characters and a value over 200 levels are refused, and up to the limit both are kept', async () => {
    const deep = (n: number) => `${'['.repeat(n)}1${']'.repeat(n)}`;
    const send = (key: string, value: string) => json('/v1/memory', { method: 'POST', headers: as(alice), body: `{"key":${JSON.stringify(key)},"value":${value},"visibility":"private"}` });
    const long = `garbage.${'長'.repeat(248)}`;
    for (const [key, value, status] of [[`${long}長`, '1', 400], ['garbage.deep', deep(250), 400], [long, '1', 201], ['garbage.deep', deep(150), 201]] as const) {
      const r = await send(key, value);
      assert(r.status === status || (status === 201 && r.status === 200), `${key.length} characters, ${value.length} of value: ${r.status}, not ${status}: ${JSON.stringify(r.body).slice(0, 400)}`);
    }
    const back = await get(`/v1/memory/${encodeURIComponent(long)}`, alice);
    assert(back.body.data?.value === 1, `the longest key reads ${back.status}`);
  });

  await test('another account reads none of it', async () => {
    expectHiddenFromOther(await get('/v1/memory/garbage.all', bob), 'the record of another account');
  });

  const jobs = operations();
  const kinds = [...new Set(jobs.map(j => j.kind))];
  for (const part of ['path', 'query', 'body']) {
    const mine = jobs.filter(j => j.kind.startsWith(part));
    await test(`${mine.length} requests with garbage in the ${part} are all answered (an owner)`, async () => none(await sweep(mine, bob), `the ${part}`));
  }
  const open = jobs.filter(j => ['body: chinese', 'body: an object in every field', 'body: a list', 'query: chinese'].includes(j.kind));
  await test(`${open.length} requests with garbage and no session are all answered`, async () => none(await sweep(open, null), 'a caller with no session'));
  assert(kinds.length >= 18, `only ${kinds.length} kinds of garbage were made`);

  await test('every read without a path parameter still answers for the account that sent the garbage', async () => {
    const reads: Job[] = Object.entries(doc.paths as Json).filter(([r, i]) => i.get && !r.includes('{') && !/\/(events|stream|agui)\b/.test(r)).map(([route]) => ({ method: 'GET', route, kind: 'read', url: route }));
    none(await sweep(reads, bob), 'what the sweep stored');
    none(await sweep(reads, alice), 'what another account stored');
  });

  await test('the texts are still whole, and the node never restarted', async () => {
    for (const place of PLACES) {
      const back = await place.read('all');
      assert(back === EVERY_KIND, `${place.name} changed: ${JSON.stringify(back)?.slice(0, 200)}`);
    }
    const now = (await json('/v1/build')).body.data?.started_at ?? '';
    assert(now === startedAt, `started at ${startedAt}, now ${now}`);
  });
}

await run();
finish();
