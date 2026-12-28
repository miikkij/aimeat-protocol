/**
 * @file test/unit/app-model-tools-shared-id.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The save tool of a public kind takes the id an app gives to everybody (a poll: `poll1`): the
 *   person's AI makes their one answer under it and a second call changes that answer. Another person's
 *   record is never changed, and `id` means what it meant: a record that is there.
 *
 *   The tool runs as on a node, on the served data library; only the memory routes are a stand-in.
 *
 *   FIRST FAIL: with the tool before 2026-12-26 `shared_id` is refused as an unknown field.
 * @usage pnpm exec vitest run test/unit/app-model-tools-shared-id.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-28 — A step an agent takes writes the agent's own name where the model says "me".
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 82).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

type Json = Record<string, any>;
/** The node's memory: person → key → record. */
let node: Record<string, Record<string, { value: Json; visibility: string; version: number }>>;

const merge = (t: any, p: Json): Json => {
  const out: Json = { ...(t ?? {}) };
  for (const [k, v] of Object.entries(p)) {
    if (v === null) delete out[k];
    else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v;
  }
  return out;
};
const answer = (status: number, body: Json) => new Response(JSON.stringify(body), { status });
const missing = () => answer(404, { ok: false, error: { code: 'NOT_FOUND', message: 'none' } });

/** The memory routes for the caller whose token is their identity; an agent asks its person's copy. */
async function route(who: string, path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, 'https://node.test');
  const me = who.slice(who.indexOf('#') + 1);
  const mine = (node[me] ??= {});
  const parts = url.pathname.split('/').slice(3).map(decodeURIComponent);
  if (parts[0] === 'discover') {
    return answer(200, { ok: true, data: { items: Object.entries(node).flatMap(([owner, keys]) => Object.keys(keys).map((key) => ({ key, owner_gaii: owner, visibility: 'public' }))) } });
  }
  if (!parts.length) return answer(200, { ok: true, data: { items: Object.entries(mine).map(([key, e]) => ({ key, owner_gaii: me, ...e })) } });
  if (parts.length === 2) {
    const e = node[parts[0]!]?.[parts[1]!];
    return e ? answer(200, { ok: true, data: { key: parts[1], ...e } }) : missing();
  }
  const key = parts[0]!;
  const e = mine[key];
  if (init.method !== 'PATCH') return e ? answer(200, { ok: true, data: { key, ...e } }) : missing();
  const body = JSON.parse(String(init.body)) as Json;
  if (body.if_version !== undefined && body.if_version !== (e?.version ?? 0)) return answer(409, { ok: false, error: { code: 'VERSION_CONFLICT', message: 'changed' } });
  mine[key] = { value: merge(e?.value, body.patch), visibility: body.visibility ?? e?.visibility ?? 'private', version: (e?.version ?? 0) + 1 };
  return answer(200, { ok: true, data: { key, version: mine[key]!.version } });
}

vi.mock('../../src/services/request/injector.js', () => ({
  withInProcessFetch: (_config: unknown, auth: { forBearer: string }, run: (f: (path: string, init?: RequestInit) => Promise<Response>) => Promise<unknown>) => run((path, init) => route(auth.forBearer, path, init)),
}));
vi.mock('../../src/services/app-access/grant-author.js', () => ({
  liveAppGrantFor: async () => ({ revoked: false, scopes: ['memory:read', 'memory:write'] }),
}));

const { runModelTool } = await import('../../src/services/app-model-tools/run.js');
const { toolsFromModel } = await import('../../src/services/app-model-tools/internal/tools.js');
const { bindingOf } = await import('../../src/services/app-model-tools/binding.js');
const { modelCapability } = await import('../../src/services/app-model-tools/capability.js');
const { modelBlock, parseAppModel } = await import('../../src/services/app-model/data-model.js');

const vote = { label: 'Vote', store: 'public', personal: false, why: 'To choose together', title: 'answer', tools: ['list', 'save'], fields: { answer: { type: 'text', label: 'Answer', required: true }, note: { type: 'text', label: 'Note' } } };
const pageOf = (kind: Json) => `<!doctype html><script type="application/json" id="aimeat-model">${JSON.stringify({ app: 'polls', what: 'Polls of a group.', usedFor: 'To choose together.', kinds: { vote: kind } })}</script>`;
let html = pageOf(vote);

const KEY = 'polls.vote';
const deps = {
  storage: { getAppByOwnerName: async () => ({ ownerGaii: 'alice@node-1', ownerName: 'alice', filename: 'polls.html', data: Buffer.from(html) }) } as unknown as Storage,
  config: { nodeId: 'node-1' } as unknown as AimeatConfig,
};
/** One call of a tool, as this person or as an agent of theirs. */
const call = (caller: string, verb: 'list' | 'save' | 'move', input: Json) =>
  runModelTool(deps, { capability: modelCapability(bindingOf('polls.html', 'vote', verb), 'alice@node-1')!, input, caller, jwt: caller }) as Promise<Json>;
const ALICE = 'alice@node-1', BOB = 'bob@node-1', CAROL = 'carol@node-1';
const stored = (who: string) => Object.values((node[who]?.[KEY]?.value.items ?? {}) as Json);

beforeEach(() => { node = {}; html = pageOf(vote); });

describe('a step an agent takes', () => {
  const chore = { label: 'Chore', store: 'public', personal: false, why: 'To share the work', title: 'name', tools: ['list', 'save', 'move'], fields: {
    name: { type: 'text', label: 'Name', required: true }, maker: { type: 'person', label: 'Maker', readonly: true },
    state: { type: 'choice', label: 'State', readonly: true, default: 'free', options: { free: 'Free', taken: 'Taken' }, moves: [{ id: 'take', label: 'Take', from: 'free', to: 'taken', set: { maker: 'me' } }] },
  } };

  it('writes the agent and whose it is, and is not there to take a second time', async () => {
    html = pageOf(chore);
    const made = await call(BOB, 'save', { name: 'Sweep' });
    await call(`claude#${BOB}`, 'move', { id: made.record.id, step: 'take' });
    expect(stored(BOB)[0]).toMatchObject({ name: 'Sweep', state: 'taken', maker: 'claude#bob' });
    await expect(call(BOB, 'move', { id: made.record.id, step: 'take' })).rejects.toBeTruthy();
    expect(stored(BOB)[0]).toMatchObject({ maker: 'claude#bob' });
  });
});

describe('the save tool with the id of a poll', () => {
  it('makes the person\'s own answer, and the second call changes it', async () => {
    const made = await call(`claude#${BOB}`, 'save', { shared_id: 'poll1', answer: 'yes', note: 'first' });
    expect(made).toMatchObject({ added: true, record: { id: 'poll1', shared_id: 'poll1', answer: 'yes' } });
    const again = await call(`claude#${BOB}`, 'save', { shared_id: 'poll1', answer: 'no' });
    expect(again).toMatchObject({ added: false, record: { id: 'poll1', answer: 'no', note: 'first' } });
    expect(stored(BOB)).toHaveLength(1);
    expect(stored(BOB)[0]).toMatchObject({ id: 'poll1', _givenId: 'poll1', answer: 'no', note: 'first' });
  });

  it('gives one answer for each person, whatever number of people answered before', async () => {
    await call(ALICE, 'save', { shared_id: 'poll1', answer: 'yes' });
    await call(BOB, 'save', { shared_id: 'poll1', answer: 'yes' });
    await call(`claude#${CAROL}`, 'save', { shared_id: 'poll1', answer: 'no' });
    await call(CAROL, 'save', { shared_id: 'poll2', answer: 'later' });
    const all = await call(BOB, 'list', { shared_id: 'poll1' });
    expect(all.records.map((r: Json) => [r.id, r.shared_id, r.answer]).sort()).toEqual([
      ['alice@node-1@@poll1', 'poll1', 'yes'], ['carol@node-1@@poll1', 'poll1', 'no'], ['poll1', 'poll1', 'yes'],
    ]);
    expect([stored(ALICE).length, stored(BOB).length, stored(CAROL).length]).toEqual([1, 1, 2]);
  });

  it('refuses another person\'s record and leaves it as it was', async () => {
    const mine = await call(ALICE, 'save', { answer: 'made without an id' });
    await call(ALICE, 'save', { shared_id: 'poll1', answer: 'yes' });
    const before = JSON.stringify(node);
    for (const input of [{ shared_id: 'alice@node-1@@poll1' }, { shared_id: mine.record.id }, { id: 'alice@node-1@@poll1' }]) {
      await expect(call(`claude#${BOB}`, 'save', { ...input, answer: 'changed' })).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(JSON.stringify({ ...node, [BOB]: undefined })).toBe(before);
    expect(stored(BOB)).toEqual([]);
  });

  it('keeps what `id` means: an id that is not there is refused, and both at once are', async () => {
    await expect(call(BOB, 'save', { id: 'poll1', answer: 'yes' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(call(BOB, 'save', { id: 'poll1', shared_id: 'poll1', answer: 'yes' })).rejects.toMatchObject({ statusCode: 422 });
    for (const shared_id of ['', '  ', 'x'.repeat(201), 7]) await expect(call(BOB, 'save', { shared_id, answer: 'yes' })).rejects.toMatchObject({ statusCode: 422 });
    await expect(call(BOB, 'save', { shared_id: 'poll1' })).rejects.toMatchObject({ statusCode: 422, code: 'INVALID_RECORD' });
    expect(stored(BOB)).toEqual([]);
  });

  it('leaves a field of the app that has the same name to the app', async () => {
    html = pageOf({ ...vote, fields: { ...vote.fields, shared_id: { type: 'text', label: 'Shared id' } } });
    const made = await call(BOB, 'save', { shared_id: 'poll1', answer: 'yes' });
    expect(made.added).toBe(true);
    expect(made.record).toMatchObject({ shared_id: 'poll1', answer: 'yes' });
    expect(made.record.id).not.toBe('poll1');
  });
});

describe('what an AI reads about it', () => {
  const said = (kind: Json) => {
    const page = pageOf(kind);
    const model = parseAppModel(page);
    if (!model || 'error' in model) throw new Error(JSON.stringify(model));
    return Object.fromEntries(toolsFromModel('polls.html', modelBlock(page)!, model.model).map((t) => [t.name, t]));
  };
  it('is in the list and the save of a public kind alone', () => {
    const tools = said(vote);
    expect(Object.keys((tools.vote_save!.inputSchema as Json).properties)).toContain('shared_id');
    expect(Object.keys((tools.vote_list!.inputSchema as Json).properties)).toContain('shared_id');
    expect(tools.vote_save!.description).toContain('one answer for each person');
    const own = said({ ...vote, store: 'mine' });
    expect(Object.keys((own.vote_save!.inputSchema as Json).properties)).not.toContain('shared_id');
    expect(own.vote_save!.description).not.toContain('shared_id');
  });
});
