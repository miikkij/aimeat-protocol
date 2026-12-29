/**
 * @file test/unit/query-value-refusals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes that read a query parameter as one value or as a number, on a whole node booted
 *   by the server's own createServer:
 *   - a parameter given twice, or a number parameter that holds no number, answers 400 INVALID_INPUT
 *     with the parameter's name;
 *   - the same route with no parameter, with the parameter once and with an empty value answers as it did,
 *     and a number is read as before (`20abc` is 20, a page given twice is its first value);
 *   - DELETE /v1/apps/:filename with a version that names none (no number, 0, empty) removes nothing.
 * @structure TABLE (route, one-value names, number names, caller) · refusals · what keeps working · app version
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/query-value-refusals.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-29 — GET /v1/admin/installations (CodeQL alerts 1989 and 1990).
 *   v1.0.0 — 2026-12-26 — Initial (security review, decision U3-9).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootNode, type BootedNode } from '../helpers/boot-node.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { wholeQuery } from '../../src/middleware/single-query.js';
import { deleteOwnedApp } from '../../src/services/app/lifecycle.js';
import { appTools } from '../../src/tool-dispatch/tool-call-defs-apps.js';

let node: BootedNode;
const tokens: Record<string, string> = {};

beforeAll(async () => {
  node = await bootNode({ port: 28_494, nodeId: 'aimeat-unit-001-queries', configure: c => {
    const open = { windowMs: 1_000, max: 100_000 };
    const { roleMultipliers, ...areas } = c.rateLimits;
    c.rateLimits = { ...Object.fromEntries(Object.keys(areas).map(area => [area, open])), roleMultipliers } as unknown as typeof c.rateLimits;
  } });
  const at = new Date().toISOString();
  for (const [name, roles] of [['alice', ['owner', 'operator']], ['bob', ['owner']]] as const) {
    await node.storage.createOwner({ name, displayName: name, publicKey: (await generateKeyPair()).publicKey, roles: [...roles], createdAt: at });
    tokens[name] = await issueJWT({ sub: name, owner: name, node: node.nodeId, roles: [...roles], scopes: ['*'] }, 3600, generateSessionId());
  }
  await node.storage.createAgent({ name: 'helper', owner: 'bob', gaii: `helper#bob@${node.nodeId}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
  await node.storage.createOrganism({
    id: 'org-one', name: 'org-one', description: '', type: 'project', visibility: 'private', joinPolicy: 'open', interests: [], maxMembers: 10,
    creatorGhii: `bob@${node.nodeId}`, admins: [], members: [`bob@${node.nodeId}`], agentGaiis: [], boardId: '', moderationConfig: {},
    memoryNamespace: 'org:org-one', archived: false, createdAt: at, updatedAt: at,
  } as never);
  await node.storage.createMembership({ id: 'm-org-one-bob', organismId: 'org-one', ghii: 'bob', role: 'creator', status: 'active', joinedAt: at } as never);
}, 120_000);
afterAll(async () => { node?.scheduler?.stop?.(); await new Promise(r => { if (node) node.server.close(r); else r(null); }); });

interface Answer { ok?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } }
async function call(path: string, as: string, method = 'GET'): Promise<{ status: number; body: Answer; text: string }> {
  const res = await fetch(`${node.baseUrl}${path}`, { method, headers: { Authorization: `Bearer ${tokens[as]}` } });
  const text = await res.text();
  let body: Answer = {};
  try { body = JSON.parse(text) as Answer; } catch { /* a page, not an envelope: the status is what is read */ }
  return { status: res.status, body, text };
}
/** `path` with one more query parameter. */
const add = (path: string, query: string) => `${path}${path.includes('?') ? '&' : '?'}${query}`;

/** Each route, the parameters it reads as one text, the ones it reads as a number, who asks, and the status of the plain call. */
const TABLE: Array<[path: string, single: string[], numbers: string[], as: string, plain: number]> = [
  ['/v1/admin/agent-tasks', ['status', 'agent'], ['page', 'per_page'], 'alice', 200],
  ['/v1/admin/capabilities', ['owner', 'source_type', 'status', 'visibility', 'search'], [], 'alice', 200],
  ['/v1/admin/capabilities/none/logs', ['status'], [], 'alice', 200],
  ['/v1/admin/installations', ['from', 'to'], [], 'alice', 200],
  ['/v1/admin/memory/search?q=note', ['owner', 'prefix', 'visibility'], ['max_flags'], 'alice', 200],
  ['/v1/admin/memory?owner=bob', ['prefix', 'visibility'], [], 'alice', 200],
  ['/v1/admin/prompts', ['group'], [], 'alice', 200],
  ['/v1/admin/scheduler/jobs', ['type', 'extensionName'], [], 'alice', 200],
  ['/v1/admin/scheduler/execution-log', ['jobId', 'extensionName', 'trigger', 'result'], ['limit', 'offset'], 'alice', 200],
  ['/v1/admin/translations', ['lang'], [], 'alice', 200],
  ['/v1/agents/helper/inbox', ['since'], [], 'bob', 200],
  ['/v1/agents/helper/messages', ['direction', 'thread_id'], ['page', 'per_page'], 'bob', 200],
  ['/v1/agents/helper/skill-bundle', ['runtime'], [], 'bob', 200],
  ['/v1/agents/helper/skill-bundle/version', ['runtime'], [], 'bob', 200],
  ['/v1/agents/helper/tasks/none/events', [], ['page', 'per_page'], 'bob', 404],
  ['/v1/agents/helper/tasks', ['status', 'q'], ['page', 'per_page'], 'bob', 200],
  ['/v1/agents/v2/messages', ['context_id', 'task_id', 'to', 'from', 'since'], [], 'bob', 200],
  ['/v1/agents/v2/push-config', ['principal'], [], 'bob', 200],
  ['/v1/agents/v2/tasks', ['context_id', 'assigned_to', 'created_by'], [], 'bob', 200],
  ['/v1/ai/decisions', ['subject', 'app_id', 'rule', 'principal', 'provider', 'before', 'before_id'], ['limit'], 'bob', 200],
  ['/v1/ai/decisions/stats?group_by=rule', ['rule', 'principal', 'provider'], [], 'bob', 200],
  ['/v1/ai/models', ['status'], [], 'bob', 200],
  ['/v1/appeals', ['status'], [], 'alice', 200],
  ['/v1/flags', ['status', 'targetType'], [], 'alice', 200],
  ['/v1/app-store/license-check', ['app_filename', 'app_owner'], [], 'bob', 400],
  ['/v1/apps/bob/none.html', [], ['version'], 'bob', 404],
  ['/v1/consent', ['status', 'recipient'], [], 'bob', 200],
  ['/v1/consent/audit', ['accessor_gaii', 'consent_id'], [], 'bob', 200],
  ['/v1/cortex', ['status', 'namespace', 'visibility'], [], 'bob', 200],
  ['/v1/ecosystem-apps/none/data', ['prefix', 'visibility'], [], 'bob', 404],
  ['/v1/ecosystem/subscriptions', ['app'], [], 'bob', 200],
  ['/v1/federation/genesis-peers', ['status'], [], 'alice', 200],
  ['/v1/instances', ['status', 'packageGroupId'], [], 'bob', 200],
  ['/v1/knowledge/none/links', ['relation'], [], 'bob', 404],
  ['/v1/knowledge/none/export', ['entries'], [], 'bob', 404],
  ['/v1/librarian/search?q=note', ['prefix'], [], 'bob', 200],
  ['/v1/memory/export', ['agent', 'prefix'], [], 'bob', 200],
  ['/v1/memory/discover', ['prefix', 'owner', 'q'], [], 'bob', 200],
  ['/v1/memory', ['agent', 'prefix', 'visibility', 'tags'], ['max_flags'], 'bob', 200],
  ['/v1/memory/search?q=note', ['agent', 'type', 'visibility', 'prefix'], ['max_flags'], 'bob', 200],
  ['/v1/memory/none', ['agent'], [], 'bob', 404],
  ['/v1/messages/inbox', [], ['page', 'per_page'], 'bob', 200],
  ['/v1/messages/conversations/none', [], ['page', 'per_page'], 'bob', 200],
  ['/v1/messages/agent-inbox', [], ['page', 'per_page'], 'bob', 200],
  ['/v1/messages/agent-thread/none', [], ['page', 'per_page'], 'bob', 200],
  ['/v1/messages/contacts', ['state'], [], 'bob', 200],
  ['/v1/organisms/org-one/approvals', ['status'], [], 'bob', 200],
  ['/v1/personal/nodes', ['status'], [], 'alice', 200],
  ['/v1/presence', ['ids'], [], 'bob', 200],
];

describe('a query value a route cannot read', () => {
  it.each(TABLE)('%s answers 400 and names the parameter', async (path, single, numbers, as) => {
    for (const name of single) {
      const { status, body } = await call(add(path, `${name}=a&${name}=b`), as);
      expect({ name, status, code: body.error?.code }).toEqual({ name, status: 400, code: 'INVALID_INPUT' });
      expect(body.error?.message).toContain(`"${name}" is given more than once`);
    }
    for (const name of numbers) {
      const { status, body } = await call(add(path, `${name}=abc`), as);
      expect({ name, status, code: body.error?.code }).toEqual({ name, status: 400, code: 'INVALID_INPUT' });
      expect(body.error?.message).toContain(`"${name}" is not a number`);
    }
  });

  it('names it for the text a search is made with, too', async () => {
    for (const [path, as] of [['/v1/librarian/search', 'bob'], ['/v1/memory/search', 'bob'], ['/v1/admin/memory/search', 'alice'], ['/v1/admin/memory', 'alice']] as const) {
      const name = path === '/v1/admin/memory' ? 'owner' : 'q';
      expect((await call(`${path}?${name}=a&${name}=b`, as)).body.error?.message).toContain(`"${name}" is given more than once`);
    }
  });

  it('names it on the two deletes that read the query', async () => {
    expect((await call('/v1/ecosystem/subscriptions?app=a&app=b&event=c', 'bob', 'DELETE')).body.error?.message).toContain('"app" is given more than once');
    expect((await call('/v1/admin/scheduler/execution-log?olderThanDays=abc', 'alice', 'DELETE')).body.error?.message).toContain('"olderThanDays" is not a number');
    expect((await call('/v1/admin/scheduler/execution-log?olderThanDays=30', 'alice', 'DELETE')).status).toBe(200);
  });
});

describe('what keeps working', () => {
  it.each(TABLE)('%s: no parameter, one value, an empty value', async (path, single, numbers, as, plain) => {
    expect((await call(path, as)).status).toBe(plain);
    for (const name of single) {
      for (const value of ['a', '']) {
        const { status, body } = await call(add(path, `${name}=${value}`), as);
        expect({ name, value, server: status >= 500, refused: body.error?.message?.includes('more than once') ?? false }).toEqual({ name, value, server: false, refused: false });
      }
    }
    for (const name of numbers) {
      // A number with letters after it, a number given twice, an empty value, and one past every integer column.
      for (const query of [`${name}=1`, `${name}=20abc`, `${name}=1&${name}=2`, `${name}=`, `${name}=99999999999999999999`]) {
        expect({ query, status: (await call(add(path, query), as)).status }).toEqual({ query, status: plain });
      }
    }
  });

  it('reads the number as before', () => {
    expect([wholeQuery('5', 1), wholeQuery('20abc', 1), wholeQuery(['5', '6'], 1), wholeQuery('', 7), wholeQuery(undefined, 7), wholeQuery('-3', 1)]).toEqual([5, 20, 5, 7, 7, -3]);
    expect(wholeQuery('99999999999999999999', 1)).toBe(2_147_483_647);
  });

  it('a period of the installed AIMEATs is the period that was asked for', async () => {
    const { status, body } = await call('/v1/admin/installations?from=2026-12-01&to=2026-12-05', 'alice');
    expect({ status, from: body.data?.from, to: body.data?.to }).toEqual({ status: 200, from: '2026-12-01', to: '2026-12-05' });
  });

  it('a page is the page that was asked for', async () => {
    const at = new Date().toISOString();
    for (const n of [1, 2, 3]) {
      await node.storage.createExecutionLog({ id: `log-${n}`, jobId: 'job-one', jobName: 'job-one', type: 'core', trigger: 'manual', result: 'success', durationMs: 1, memoryReads: [], memoryWrites: [], createdAt: at });
    }
    const { body } = await call('/v1/admin/scheduler/execution-log?jobId=job-one&limit=2&offset=2', 'alice');
    expect({ rows: (body.data?.entries as unknown[]).length, limit: body.data?.limit, offset: body.data?.offset }).toEqual({ rows: 1, limit: 2, offset: 2 });
  });
});

describe('an app deleted with a version', () => {
  const versions = async () => (await node.storage.listAppVersions(`bob@${node.nodeId}`, 'notes.html')).map(a => a.versionNumber).sort();

  /** Three versions of notes.html, whatever the test before left. */
  const three = async () => {
    await node.storage.deleteApp(`bob@${node.nodeId}`, 'notes.html');
    for (const versionNumber of [1, 2, 3]) {
      const data = Buffer.from(`<h1>v${versionNumber}</h1>`);
      await node.storage.createApp({
        ownerGaii: `bob@${node.nodeId}`, ownerName: 'bob', filename: 'notes.html', versionNumber, mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
        manifest: { name: 'Notes', description: 'notes', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'bob', usesCortex: [] },
      });
    }
  };

  it.each(['abc', '0', '-1', '', '%20'])('version=%s names no version: 400, and every version is still there', async (value) => {
    await three();
    const { status, body } = await call(`/v1/apps/notes.html?version=${value}`, 'bob', 'DELETE');
    expect({ status, code: body.error?.code }).toEqual({ status: 400, code: 'INVALID_INPUT' });
    expect(body.error?.message).toContain('version');
    expect(await versions()).toEqual([1, 2, 3]);
  });

  it('the service aimeat_app_delete calls refuses the same', async () => {
    await three();
    for (const version of [0, -1, 1.5, Number.NaN]) {
      const out = await deleteOwnedApp(node.storage, { ownerName: 'bob', ownerGhii: `bob@${node.nodeId}`, callerGaii: `helper#bob@${node.nodeId}`, filename: 'notes.html', version, config: node.config });
      expect({ version, refusal: 'refusal' in out ? `${out.refusal.status} ${out.refusal.code}` : null }).toEqual({ version, refusal: '400 INVALID_INPUT' });
    }
    expect(await versions()).toEqual([1, 2, 3]);
  });

  it('one version is deleted by its number, and the whole app without the parameter', async () => {
    await three();
    expect((await call('/v1/apps/notes.html?version=2', 'bob', 'DELETE')).status).toBe(200);
    expect(await versions()).toEqual([1, 3]);
    expect((await call('/v1/apps/notes.html', 'bob', 'DELETE')).status).toBe(200);
    expect(await versions()).toEqual([]);
  });

  it('the CLI call sends an empty version on, and never as a call for the whole app', async () => {
    const tool = appTools.find(t => t.name === 'aimeat_app_delete')!;
    const paths: string[] = [];
    const client = { delete: async (path: string) => { paths.push(path); return { ok: true, data: {} }; } };
    const run = (input: Record<string, unknown>) => tool.handler({ client } as never, input as never);
    for (const input of [{}, { version: 2 }, { version: 0 }, { version: '' }]) await run({ filename: 'notes.html', ...input });
    expect(paths).toEqual(['/v1/apps/notes.html', '/v1/apps/notes.html?version=2', '/v1/apps/notes.html?version=0', '/v1/apps/notes.html?version=']);
    // The operator's delete takes no version, an empty one included, and nothing is sent.
    expect(await run({ filename: 'notes.html', owner: 'carol', version: '' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(paths).toHaveLength(4);
  });

  it('the CLI call sends the operator\'s reason with the app it deletes', async () => {
    const tool = appTools.find(t => t.name === 'aimeat_app_delete')!;
    const paths: string[] = [];
    const client = { delete: async (path: string) => { paths.push(path); return { ok: true, data: {} }; } };
    await tool.handler({ client } as never, { filename: 'notes.html', owner: 'carol', reason: 'A copy of a paid app' } as never);
    expect(paths).toHaveLength(1);
    const sent = new URL(paths[0]!, 'http://node');
    expect([sent.pathname, sent.searchParams.get('reason')]).toEqual(['/v1/admin/apps/carol/notes.html', 'A copy of a paid app']);
  });
});
