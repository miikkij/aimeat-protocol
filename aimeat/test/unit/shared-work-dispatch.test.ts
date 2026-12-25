/**
 * @file test/unit/shared-work-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_matter and aimeat_learned_rule on the CLI dispatch: each action reaches its route
 *   (routes/matters/matters.ts, routes/learned-rules/learned-rules.ts) with every parameter it takes, and
 *   with no parameter of another action. cli-tool-param-forwarding.test.ts holds one action of each tool,
 *   so the fields of the other actions are measured here.
 * @usage pnpm exec vitest run test/unit/shared-work-dispatch.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-24 — aimeat_team_tools: every action.
 *   v1.2.0 — 2026-12-24 — aimeat_team_handover: every action.
 *   v1.1.0 — 2026-12-24 — aimeat_team_unit: every action.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

async function run(name: string, input: JsonObject): Promise<Sent[]> {
  const sent: Sent[] = [];
  const ok = { ok: true, data: {} } as never;
  const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
  const ctx = {
    client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b), delete: (p: string) => push('DELETE', p) },
    config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
    agentPath: 'probe',
  };
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
  if (!tool) throw new Error(`${name} is not in the CLI dispatch table`);
  await tool.handler(ctx as never, input);
  return sent;
}

describe('aimeat_matter on the CLI dispatch', () => {
  const matter = (input: JsonObject) => run('aimeat_matter', input);

  it('list reads the open matters, and the closed ones when asked', async () => {
    expect(await matter({})).toEqual([{ method: 'GET', path: '/v1/matters', body: undefined }]);
    expect(await matter({ action: 'list', include_closed: true })).toEqual([{ method: 'GET', path: '/v1/matters?include_closed=true', body: undefined }]);
  });

  it('start sends who, the title, the goal, the first points, the note and the work', async () => {
    const body = { with: 'bob', title: 'Delivery date', goal: 'A date both can keep', points: [{ text: 'May suits us' }], note: 'for me only', work: { text: 'draft' }, agree: true };
    expect(await matter({ action: 'start', ...body })).toEqual([{ method: 'POST', path: '/v1/matters', body }]);
  });

  it('read names the matter in the path and the earlier entries in the query', async () => {
    expect(await matter({ action: 'read', id: 'm 1' })).toEqual([{ method: 'GET', path: '/v1/matters/m%201', body: undefined }]);
    expect(await matter({ action: 'read', id: 'm1', before: 40 })).toEqual([{ method: 'GET', path: '/v1/matters/m1?before=40', body: undefined }]);
  });

  it('an act names the matter in the path, and the body holds the action and its fields only', async () => {
    expect(await matter({ action: 'return', id: 'm1', rev: 3, why: 'no_source', reason: 'Where is this from?', title: 'not an act field' }))
      .toEqual([{ method: 'POST', path: '/v1/matters/m1/act', body: { action: 'return', rev: 3, why: 'no_source', reason: 'Where is this from?' } }]);
  });
});

describe('aimeat_team_proposal and aimeat_team_start_message on the CLI dispatch', () => {
  const post = (path: string, body: unknown) => [{ method: 'POST', path: `/v1/teams/t%201/${path}`, body }];
  const team = (input: JsonObject) => run('aimeat_team_proposal', { organism_id: 't 1', ...input });

  it('each action reaches its route with its own fields', async () => {
    expect(await team({})).toEqual([{ method: 'GET', path: '/v1/teams/t%201/proposals', body: undefined }]);
    const items = [{ kind: 'open', title: 'Two references are missing' }];
    expect(await team({ action: 'propose', items, accept: true, reason: 'not its field' })).toEqual(post('proposals', { items, accept: true }));
    expect(await team({ action: 'accept', ids: ['tp_1'], title: 'New words', detail: 'why' })).toEqual(post('proposals/accept', { ids: ['tp_1'], title: 'New words', detail: 'why' }));
    expect(await team({ action: 'dismiss', ids: ['tp_1'], reason: 'done', title: 'not its field' })).toEqual(post('proposals/dismiss', { ids: ['tp_1'], reason: 'done' }));
    expect(await team({ action: 'mode', direct: false })).toEqual(post('proposals/mode', { direct: false }));
  });

  it('the start message goes as asked, and weekly true or false changes the weekly sending only', async () => {
    const start = (input: JsonObject) => run('aimeat_team_start_message', { organism_id: 't 1', ...input });
    expect(await start({ to: ['bob'], note: 'Hi', dry_run: false })).toEqual(post('start-message', { to: ['bob'], note: 'Hi', dry_run: false }));
    expect(await start({ weekly: false, dry_run: false })).toEqual(post('start-message/weekly', { on: false }));
  });
});

describe('aimeat_team_unit on the CLI dispatch', () => {
  const post = (path: string, body: unknown) => [{ method: 'POST', path: `/v1/teams/t%201/unit${path}`, body }];
  const unit = (input: JsonObject) => run('aimeat_team_unit', { organism_id: 't 1', ...input });

  it('each action reaches its route with its own fields', async () => {
    expect(await unit({})).toEqual([{ method: 'GET', path: '/v1/teams/t%201/unit', body: undefined }]);
    expect(await unit({ action: 'ask', unit: 'u1', blockers: true, decisions: false, reason: 'not its field' })).toEqual(post('', { unit: 'u1', blockers: true, decisions: false }));
    expect(await unit({ action: 'shares', blockers: false, unit: 'not its field' })).toEqual(post('/shares', { blockers: false }));
    expect(await unit({ action: 'leave' })).toEqual([{ method: 'DELETE', path: '/v1/teams/t%201/unit', body: undefined }]);
    expect(await unit({ action: 'answer', team: 't 2', accept: false, reason: 'Another unit' })).toEqual(post('/teams/t%202', { accept: false, reason: 'Another unit' }));
    expect(await unit({ action: 'take', team: 't2', item: 'it-1', who: 'bob', note: 'On Monday', answer: 'Bought' })).toEqual(post('/blockers', { team: 't2', item: 'it-1', who: 'bob', note: 'On Monday', answer: 'Bought' }));
    expect(await unit({ action: 'for_teams', decision: 'd 1', on: false })).toEqual(post('/for-teams', { decision: 'd 1', on: false }));
    expect(await unit({ action: 'adopt', decision: 'd 1', adopt: false, reason: 'We have no lab' })).toEqual(post('/decisions/d%201', { adopt: false, reason: 'We have no lab' }));
  });
});

describe('aimeat_team_handover on the CLI dispatch', () => {
  const at = '/v1/teams/t%201/handovers';
  const get = (path: string) => [{ method: 'GET', path: `${at}${path}`, body: undefined }];
  const post = (path: string, body: unknown) => [{ method: 'POST', path: `${at}${path}`, body }];
  const work = (input: JsonObject) => run('aimeat_team_handover', { organism_id: 't 1', ...input });
  const checks = [{ term: 't1', state: 'met', basis: 'The offer' }];

  it('each action reaches its route with its own fields', async () => {
    expect(await work({})).toEqual(get(''));
    expect(await work({ to: 'https://n/?org=t2&x' })).toEqual(get('?to=https%3A%2F%2Fn%2F%3Forg%3Dt2%26x'));
    expect(await work({ id: 'h 1' })).toEqual(get('/h%201'));
    expect(await work({ action: 'intake', on: true, takes: 'Projects', terms: ['a'], receivers: ['bob'], who: 'not its field' })).toEqual(post('/intake', { on: true, takes: 'Projects', terms: ['a'], receivers: ['bob'] }));
    expect(await work({ action: 'send', to: 't2', id: 'h1', item: 'i1', title: 'A', text: 'B', refs: ['c'], checks, reason: 'not its field' })).toEqual(post('', { to: 't2', id: 'h1', item: 'i1', title: 'A', text: 'B', refs: ['c'], checks }));
    expect(await work({ action: 'take', id: 'h 1', who: 'bob', checks })).toEqual(post('/h%201', { action: 'take', who: 'bob', checks }));
    expect(await work({ action: 'return', id: 'h1', reason: 'No date', checks })).toEqual(post('/h1', { action: 'return', reason: 'No date', checks }));
    expect(await work({ action: 'done', id: 'h1', answer: 'Delivered' })).toEqual(post('/h1', { action: 'done', answer: 'Delivered' }));
    expect(await work({ action: 'withdraw', id: 'h1' })).toEqual(post('/h1', { action: 'withdraw' }));
  });
});

describe('aimeat_team_tools on the CLI dispatch', () => {
  const tools = (input: JsonObject) => run('aimeat_team_tools', { organism_id: 't 1', app: 'bob/a.html', note: 'N', on: false, ...input });
  const post = (body: unknown) => [{ method: 'POST', path: '/v1/teams/t%201/tools', body }];

  it('each action reaches its route with its own fields', async () => {
    expect(await tools({})).toEqual([{ method: 'GET', path: '/v1/teams/t%201/tools?limit=20', body: undefined }]);
    expect(await tools({ q: 'crane & hook' })).toEqual([{ method: 'GET', path: '/v1/teams/t%201/tools?limit=20&q=crane%20%26%20hook', body: undefined }]);
    expect(await tools({ action: 'add' })).toEqual(post({ action: 'add', app: 'bob/a.html', note: 'N' }));
    expect(await tools({ action: 'remove' })).toEqual(post({ action: 'remove', app: 'bob/a.html' }));
    expect(await tools({ action: 'everyone' })).toEqual(post({ action: 'everyone', app: 'bob/a.html', on: false }));
  });
});

describe('aimeat_learned_rule on the CLI dispatch', () => {
  const rule = (input: JsonObject) => run('aimeat_learned_rule', input);

  it('list reads the rules, and the declined ones when asked', async () => {
    expect(await rule({})).toEqual([{ method: 'GET', path: '/v1/learned-rules', body: undefined }]);
    expect(await rule({ action: 'list', include_declined: true })).toEqual([{ method: 'GET', path: '/v1/learned-rules?include_declined=true', body: undefined }]);
  });

  it('propose sends the rule, its cases, the matter it comes from and the rule it replaces', async () => {
    const body = { text: 'Name the source', when: 'a figure', why: 'returned twice', cases: [{ asked: 'a', wrong: 'b', right: 'c' }], matter: 'm1', replaces: 'r0', approve: true };
    expect(await rule({ action: 'propose', ...body })).toEqual([{ method: 'POST', path: '/v1/learned-rules', body }]);
  });

  it('read names the rule in the path', async () => {
    expect(await rule({ action: 'read', id: 'r1' })).toEqual([{ method: 'GET', path: '/v1/learned-rules/r1', body: undefined }]);
  });

  it('check sends the results and decline the reason, with the rule in the path', async () => {
    const results = [{ case_id: 'c1', result: 'followed' }];
    expect(await rule({ action: 'check', id: 'r1', results })).toEqual([{ method: 'POST', path: '/v1/learned-rules/r1/act', body: { action: 'check', results } }]);
    expect(await rule({ action: 'decline', id: 'r1', reason: 'too wide', matter: 'not an act field' }))
      .toEqual([{ method: 'POST', path: '/v1/learned-rules/r1/act', body: { action: 'decline', reason: 'too wide' } }]);
  });
});
