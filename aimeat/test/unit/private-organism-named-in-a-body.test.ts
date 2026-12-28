/**
 * @file test/unit/private-organism-named-in-a-body.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A private organism answers a caller with no relation to it exactly as an id that names
 *   nothing, also where the id is not the resource of a route behind organismKnownGate: the routes built
 *   for somebody outside the organism, a team setup, a Cultivar offer, the classification of a board, a
 *   report on an organism's record, the rows of a workspace, a stop and a start of agents, an approvals export,
 *   and the workspace and archive operations an extension calls. A member,
 *   an invited person, their agents and an owner keep the refusal that says why.
 *
 *   The organism admits only the agents it lists (agentAccess 'listed'), which is the case where a refusal
 *   carries its name. Real SQLite store, real services, real routes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/private-organism-named-in-a-body.test.ts
 * @version-history
 *   2026-12-28 — Initial (security review portion 87).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import express from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { knownGates } from '../../src/middleware/known-gates.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { offerPart } from '../../src/services/cultivar/service.js';
import { resolveContainer, assertMayLabelContainer } from '../../src/services/classification/containers.js';
import { reportContent } from '../../src/services/content-review/report.js';
import { reportsThatHide, withoutFlagHiddenMemory } from '../../src/services/moderation/flags.js';
import { workspaceCallerOf, writeWorkspaceDraftsOp, publishRecordsBatchOp, deleteRecordsBatchOp } from '../../src/services/workspace/tool-ops.js';
import { workspaceStanding } from '../../src/services/workspace/operations/change-core.js';
import { nameSpaceExtensions } from '../../src/services/workspace/operations/space-extensions.js';
import { listSuggestions } from '../../src/services/workspace/operations/suggestions.js';
import { archiveRecordsBatchOp } from '../../src/services/archive/archive.js';
import { appendRows, deleteRow, deleteRowsBefore, readRow, readRows, spaceStats, type RowCaller } from '../../src/services/workspace-rows/row-service.js';
import { startReach, stopReach } from '../../src/services/agent/stop-all.js';
import { approvalsExportStatus, cancelApprovalsExport, startApprovalsExport } from '../../src/services/owner-export/approvals-export-ops.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'test-node';
const NAME = 'Quiet support group';
const REAL = 'org-11111111-1111-4111-8111-111111111111';
const MISSING = 'org-22222222-2222-4222-8222-222222222222';
const PUBLIC = 'org-33333333-3333-4333-8333-333333333333';
const WS = 'ws-notes';
const at = '2026-11-01T10:00:00.000Z';
let config: AimeatConfig;
let storage: Storage & { close(): void | Promise<void> };
let server: Server;
let base = '';

const deps = () => ({ storage, config });
type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
const person = (name: string): Auth => ({ sub: name, owner: name, roles: ['owner'], scopes: [] });
const agent = (owner: string, name = 'scout'): Auth => ({ sub: `${name}#${owner}@${NODE}`, owner, roles: ['agent'], scopes: ['*'] });

async function organism(id: string, visibility: OrganismRecord['visibility']): Promise<void> {
  await storage.createOrganism({
    id, name: NAME, description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: ['alice'], members: ['alice', 'bob'], agentGaiis: [`pilot#alice@${NODE}`], agentAccess: 'listed', boardId: `b-${id}`,
    joinPolicy: 'invite_only', maxMembers: 10, visibility,
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 1, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  for (const [ghii, role, status] of [['alice', 'creator', 'active'], ['bob', 'member', 'active'], ['carol', 'member', 'invited']] as const) {
    await storage.createMembership({ id: `${id}-${ghii}`, organismId: id, ghii, role, status, joinedAt: at } as never);
  }
}

beforeAll(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'http://localhost', autoHideThreshold: 1, reporterMinAgeDays: 0 };
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  for (const name of ['alice', 'bob', 'carol', 'dave', 'mallory', 'trent']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
  await organism(REAL, 'private');
  await organism(PUBLIC, 'public');
  // A workspace of alice's in the private organism, with a viewer grant to dave, who is no member.
  const manifest = `organism.${REAL}.w.${WS}.meta.manifest`;
  await storage.setMemory({
    key: manifest, ownerGaii: `alice@${NODE}`, value: { name: 'Notes', objectTypes: [] }, visibility: 'private', tags: [],
    ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  } as never);
  await storage.createConsent({
    id: 'consent-dave', ownerGaii: `alice@${NODE}`, dataPattern: `organism.${REAL}.w.${WS}.**`, recipient: `ghii:dave@${NODE}`, purpose: 'viewer',
    scope: 'private', status: 'active', grantedAt: at, metadata: { role: 'viewer', grantedBy: 'alice' },
  } as never);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const as = req.headers['x-as'];
    if (typeof as === 'string') (req as unknown as { auth: unknown }).auth = { ...JSON.parse(as), node: NODE };
    next();
  });
  app.use(knownGates(config, storage));
  app.use(organismsRouter(config, storage));
  await new Promise<void>(r => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise(r => { server.close(r); }); await storage.close(); });

/** The status and the error of one request, without what differs in every answer. */
async function ask(method: string, path: string, as: Auth, body?: unknown): Promise<{ status: number; error: unknown }> {
  const r = await fetch(`${base}${path}`, {
    method, headers: { 'x-as': JSON.stringify(as), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const b = await r.json() as { error?: { code?: string; message?: string } };
  return { status: r.status, error: { code: b.error?.code, message: b.error?.message } };
}

const OUTSIDER_ROUTES: Array<[method: string, path: (id: string) => string, body?: unknown]> = [
  ['POST', id => `/v1/organisms/${id}/join`, {}],
  ['GET', id => `/v1/organisms/${id}/workspace/public/documents?ws=${WS}`],
  ['GET', id => `/v1/organisms/${id}/workspace/public/document?ws=${WS}&type=doc&id=d1`],
  ['GET', id => `/v1/organisms/${id}/workspace/public/records?ws=${WS}`],
  ['POST', id => `/v1/organisms/${id}/workspace/share/unlock`, { ws: WS, password: 'wrong' }],
  ['GET', id => `/v1/organisms/${id}/workspace/records?ws=${WS}`],
  ['POST', id => `/v1/organisms/${id}/workspace/documents/doc/d1/frame?ws=${WS}`, {}],
  ['POST', id => `/v1/organisms/${id}/workspace/documents/doc/d1/opened?ws=${WS}`, {}],
];

describe('the routes for somebody outside the organism', () => {
  it.each(OUTSIDER_ROUTES)('%s %s: a stranger\'s agent reads the answer of a missing organism', async (method, path, body) => {
    const missing = await ask(method, path(MISSING), agent('mallory'), body);
    expect(await ask(method, path(REAL), agent('mallory'), body)).toEqual(missing);
    expect(missing.status).toBeGreaterThanOrEqual(400);
  });

  it('an agent without the permission of the route gets the same refusal for both ids', async () => {
    const weak = { ...agent('mallory'), scopes: ['memory:read'] };
    for (const [method, path, body] of OUTSIDER_ROUTES) {
      expect(await ask(method, path(REAL), weak, body), path(REAL)).toEqual(await ask(method, path(MISSING), weak, body));
    }
  });

  it('use kept: the agent of a member, of an invited person and of a grant holder read why, and so does anybody\'s on a public organism', async () => {
    for (const [method, path, body] of OUTSIDER_ROUTES) {
      for (const who of ['alice', 'bob', 'carol']) {
        expect(await ask(method, path(REAL), agent(who), body), `${who} ${path(REAL)}`)
          .toMatchObject({ status: 403, error: { code: 'AGENT_NOT_ADMITTED', message: expect.stringContaining(NAME) } });
      }
      expect(await ask(method, path(PUBLIC), agent('mallory'), body)).toMatchObject({ status: 403, error: { code: 'AGENT_NOT_ADMITTED' } });
    }
    expect(await ask('GET', `/v1/organisms/${REAL}/workspace/records?ws=${WS}`, agent('dave')))
      .toMatchObject({ status: 403, error: { code: 'AGENT_NOT_ADMITTED', message: expect.stringContaining(NAME) } });
  });

  it('use kept: a grant holder in person and the listed agent read the records', async () => {
    const path = `/v1/organisms/${REAL}/workspace/records?ws=${WS}`;
    expect((await ask('GET', path, person('dave'))).status).toBe(200);
    expect((await ask('GET', path, agent('alice', 'pilot'))).status).toBe(200);
  });
});

describe('a team setup that names an organism', () => {
  const problems = async (as: Auth, id: string): Promise<string[]> => {
    const r = await teamSetupForCaller(deps(), callerFromAuth(as as never, NODE, storage), { teams: [{ organism_id: id, name: 'Team', language: 'en' }] });
    if (!r.ok) throw new Error(r.message);
    return r.teams[0]!.problems;
  };

  it('a stranger and a stranger\'s agent read the line of a missing organism', async () => {
    const missing = await problems(person('mallory'), MISSING);
    expect(missing).toEqual([expect.stringMatching(/^NOT_FOUND/)]);
    expect(await problems(person('mallory'), REAL)).toEqual(missing);
    expect(await problems(agent('mallory'), REAL)).toEqual(missing);
  });

  it('use kept: a member reads who may change it, an unlisted agent of theirs who admits it, and a lead goes on', async () => {
    expect(await problems(person('bob'), REAL)).toEqual([expect.stringMatching(/^FORBIDDEN/)]);
    expect(await problems(person('carol'), REAL)).toEqual([expect.stringMatching(/^FORBIDDEN/)]);
    expect(await problems(agent('bob'), REAL)).toEqual([expect.stringMatching(/^AGENT_NOT_ADMITTED/)]);
    expect(await problems(person('alice'), REAL)).toEqual([expect.stringMatching(/^NOT_A_TEAM/)]);
  });
});

describe('a Cultivar part offered to an organism', () => {
  const offer = (as: Auth, id: string) => offerPart(deps(), callerFromAuth(as as never, NODE, storage), {
    part: {
      name: 'reader-part', job: 'Reads a thing.', use: 'general', use_when: 'When a thing is read.', not_when: 'Never for other things.',
      entry_points: ['one()'], origin: { note: 'cut from an app' }, reach: 'organism', organism: id,
    }, text: 'export function one() {\n  return 1;\n}', run: false,
  });

  it('a stranger\'s agent gets the answer of a missing organism', async () => {
    const missing = await offer(agent('mallory'), MISSING);
    expect(missing).toMatchObject({ ok: false, status: 403, code: 'NOT_A_MEMBER' });
    expect(await offer(agent('mallory'), REAL)).toEqual(missing);
  });

  it('use kept: a member\'s unlisted agent reads why, and a listed agent offers the part', async () => {
    expect(await offer(agent('bob'), REAL)).toMatchObject({ ok: false, status: 403, code: 'AGENT_NOT_ADMITTED', message: expect.stringContaining(NAME) });
    expect(await offer(agent('alice', 'pilot'), REAL)).toMatchObject({ ok: true, status: 201 });
  });
});

describe('the classification of a board', () => {
  const actor = (name: string) => ({
    principal: `${name}@${NODE}`, ownerGhii: `${name}@${NODE}`, ownerName: name, roles: ['owner'], kind: 'person',
  }) as unknown as Parameters<typeof assertMayLabelContainer>[1];
  const label = async (name: string, id: string): Promise<unknown> => {
    try {
      await assertMayLabelContainer(deps() as never, actor(name), await resolveContainer(storage, { kind: 'board', scope: '', key: id }), 'read');
      return 'allowed';
    } catch (e) {
      const err = e as { status?: number; code?: string; message: string };
      return { status: err.status, code: err.code, message: err.message };
    }
  };

  it('a private board of somebody else answers in the words of a missing one, and its owner and a public board as before', async () => {
    for (const [id, visibility] of [['board-shut', 'private'], ['board-open', 'public']] as const) {
      await storage.createBoard({ id, name: 'Notes', description: 'x', type: 'topic', ownerGaii: `alice@${NODE}`, visibility, allowedGaiis: [], createdAt: at, updatedAt: at } as never);
    }
    const missing = await label('mallory', 'board-none');
    expect(missing).toMatchObject({ code: 'NOT_FOUND' });
    expect(await label('mallory', 'board-shut')).toEqual(missing);
    expect(await label('alice', 'board-shut')).toBe('allowed');
    expect(await label('mallory', 'board-open')).toMatchObject({ code: 'NOT_ALLOWED' });
  });
});

describe('a report on a record of an organism that takes no reports', () => {
  const HOLDER = `bob@${NODE}`;
  const report = async (as: Auth, id: string, key = 'shared.note') => {
    const out = await reportContent(deps(), as.sub, { targetType: 'memory', targetId: `${HOLDER}::organism.${id}.${key}`, reason: 'spam' });
    return out.ok ? { ok: true, hidden: out.hidden, fields: Object.keys(out.flag).sort() } : { ok: false, status: out.status, code: out.code, message: out.message };
  };

  it('a stranger\'s report gets the answer it gets for a missing organism, the first time and the second', async () => {
    for (const as of [person('mallory'), agent('mallory')]) {
      const missing = [await report(as, MISSING), await report(as, MISSING)];
      expect(missing[0]).toMatchObject({ ok: true });
      expect([await report(as, REAL), await report(as, REAL)]).toEqual(missing);
    }
  });

  it('use kept: the organism\'s own setting holds, so those reports neither hide the record nor mark it', async () => {
    const key = `organism.${REAL}.shared.kept`;
    await storage.setMemory({ key, ownerGaii: HOLDER, value: { text: 'kept' }, visibility: 'members', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    for (const name of ['mallory', 'trent']) expect(await report(person(name), REAL, 'shared.kept')).toMatchObject({ ok: true });
    const rec = (await storage.getMemory(HOLDER, key))!;
    expect(rec.flagCount ?? 0).toBe(0);
    expect(await reportsThatHide(deps(), 'memory', `${HOLDER}::${key}`)).toEqual([]);
    expect(await withoutFlagHiddenMemory(deps(), [{ ...rec, flagCount: 2 }])).toHaveLength(1);
  });

  it('use kept: a member, an invited person and their agents read that the organism takes no reports, and so does anybody of a public one', async () => {
    for (const as of [person('bob'), person('carol'), agent('bob')]) {
      expect(await report(as, REAL, 'shared.other')).toMatchObject({ ok: false, status: 403, code: 'FLAGS_DISABLED' });
    }
    expect(await report(person('mallory'), PUBLIC)).toMatchObject({ ok: false, status: 403, code: 'FLAGS_DISABLED' });
    // A grant on the record's workspace is a relation too.
    for (const as of [person('dave'), agent('dave')]) {
      expect(await report(as, REAL, `w.${WS}.shared.doc.x`)).toMatchObject({ ok: false, status: 403, code: 'FLAGS_DISABLED' });
    }
  });
});

describe('the rows of a workspace', () => {
  const ROWS_WS = 'ws-rows';
  const rowCaller = (as: Auth, more: object = {}) => ({
    principal: as.sub, identity: as.sub.includes('#') ? as.sub : `${as.owner}@${NODE}`, owner: as.owner, roles: as.roles, scopes: as.scopes, ...more,
  }) as RowCaller;
  const receiver = (owner: string) => rowCaller({ ...person(owner), sub: `receiver:${owner}/in@${NODE}`, roles: ['receiver'] }, { identity: `receiver:${owner}/in@${NODE}`, receiver: true });
  const STRANGERS: Array<[string, RowCaller]> = [
    ['a person', rowCaller(person('mallory'))], ['an agent', rowCaller(agent('mallory'))],
    ['an app', rowCaller({ ...person('mallory'), roles: ['app'], scopes: ['organism:rows'] }, { app: 'mallory/app.html' })],
    ['an extension', rowCaller(person('mallory'), { extension: 'tool' })], ['a receiver', receiver('mallory')],
  ];
  const CALLS: Array<[string, (c: RowCaller, organismId: string) => Promise<unknown>]> = [
    ['append', (c, organismId) => appendRows(deps(), c, { organismId, wsId: ROWS_WS, space: 'log', rows: [{ rowId: 'r1', body: { a: 1 } }] })],
    ['read', (c, organismId) => readRows(deps(), c, { organismId, wsId: ROWS_WS, space: 'log', reader: readerFor(deps(), person(c.owner) as never) })],
    ['a space that is not there', (c, organismId) => readRows(deps(), c, { organismId, wsId: ROWS_WS, space: 'nothing', reader: readerFor(deps(), person(c.owner) as never) })],
    ['read one', (c, organismId) => readRow(deps(), c, organismId, ROWS_WS, 'log', 'r1', readerFor(deps(), person(c.owner) as never))],
    ['delete', (c, organismId) => deleteRow(deps(), c, organismId, ROWS_WS, 'log', 'r1')],
    ['delete before', (c, organismId) => deleteRowsBefore(deps(), c, organismId, ROWS_WS, 'log', at)],
    ['stats', (c, organismId) => spaceStats(deps(), c, organismId, ROWS_WS, 'log')],
  ];
  const outcome = (p: Promise<unknown>) => p.then(() => 'done', (e: { code?: string; statusCode?: number; message?: string }) => ({ code: e.code, status: e.statusCode, message: e.message }));

  beforeAll(async () => {
    await storage.setMemory({
      key: `organism.${REAL}.w.${ROWS_WS}.meta.manifest`, ownerGaii: `alice@${NODE}`, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      value: { name: 'Log', objectTypes: [{ name: 'log', namespace: 'shared.log', backing: 'rows', apps: ['alice/log.html'], extensions: ['alice/tool'] }] },
    } as never);
  });

  it.each(CALLS)('%s: a stranger of every kind gets the answer of a missing organism', async (_name, run) => {
    for (const [who, c] of STRANGERS) {
      const missing = await outcome(run(c, MISSING));
      expect(missing, who).toMatchObject({ status: 404 });
      expect(await outcome(run(c, REAL)), who).toEqual(missing);
    }
  });

  it('use kept: a member writes and reads a row, and an invited person reads why not', async () => {
    expect(await outcome(CALLS[0]![1](rowCaller(person('alice')), REAL))).toBe('done');
    expect(await outcome(CALLS[1]![1](rowCaller(person('alice')), REAL))).toBe('done');
    expect(await outcome(CALLS[1]![1](rowCaller(person('carol')), REAL))).toMatchObject({ status: 403 });
  });
});

describe('a stop, a start and an approvals export that name an organism', () => {
  const stopCaller = (as: Auth) => ({ principal: as.sub.includes('#') ? as.sub : `${as.owner}@${NODE}`, owner: as.owner, inPerson: !as.sub.includes('#'), operator: false });
  /** The id is in the sentence for both, so it is taken out of the comparison. */
  const plain = (out: unknown, id: string) => JSON.parse(JSON.stringify(out).replaceAll(id, 'ID')) as unknown;
  const ACTS: Array<[string, (as: Auth, id: string) => Promise<unknown>]> = [
    ['a preview of a stop', (as, organismId) => stopReach(deps(), stopCaller(as), { reach: 'place', mode: 'dry_run', organismId })],
    ['a stop', (as, organismId) => stopReach(deps(), stopCaller(as), { reach: 'place', mode: 'stop', organismId })],
    ['a start', (as, organismId) => startReach(deps(), stopCaller(as), { reach: 'place', organismId })],
    ['an export of the whole node narrowed to it', (as, organism_id) => startApprovalsExport(deps(), callerFromAuth(as as never, NODE, storage), { reach: 'node' }, { organism_id })],
    ['its own export', (as, organism) => startApprovalsExport(deps(), callerFromAuth(as as never, NODE, storage), { reach: 'organism', organism }, {})],
    ['the state of its own export', (as, organism) => approvalsExportStatus(deps(), callerFromAuth(as as never, NODE, storage), { reach: 'organism', organism })],
    ['the end of its own export', (as, organism) => cancelApprovalsExport(deps(), callerFromAuth(as as never, NODE, storage), { reach: 'organism', organism })],
  ];

  it.each(ACTS)('%s: a stranger and a stranger\'s agent get the answer of a missing organism', async (_name, act) => {
    for (const as of [person('mallory'), agent('mallory')]) {
      const missing = await act(as, MISSING);
      expect(missing).toMatchObject({ ok: false });
      expect(plain(await act(as, REAL), REAL)).toEqual(plain(missing, MISSING));
    }
  });

  it('use kept: a member reads who may do it, and the lead does it', async () => {
    for (const [name, act] of ACTS.filter(([n]) => !n.includes('whole node'))) {
      expect(await act(person('bob'), REAL), name).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
    }
    expect(await ACTS[0]![1](person('alice'), REAL)).toMatchObject({ ok: true });
    // Past the rule: the lead's account has made no export yet.
    expect(await ACTS[5]![1](person('alice'), REAL)).toMatchObject({ ok: false, status: 404, code: 'NO_EXPORT' });
  });
});

describe('the workspace operations an extension calls', () => {
  const caller = (as: Auth) => workspaceCallerOf({ principal: as.sub.includes('#') ? as.sub : `${as.owner}@${NODE}`, ownerName: as.owner, roles: as.roles, scopes: as.scopes }, config);
  const change = (as: Auth) => ({ principal: as.sub.includes('#') ? as.sub : `${as.owner}@${NODE}`, owner: as.owner, roles: as.roles, scopes: as.scopes });
  const OPS: Array<[name: string, run: (as: Auth, organismId: string) => Promise<unknown>, member: RegExp]> = [
    ['write', (as, organismId) => writeWorkspaceDraftsOp(deps(), caller(as), { organismId, ws: WS, space: 'doc', id: 'x', value: {}, pipeline: 'ext.t.a' }), /^Not an active member/],
    ['publishRecords', (as, organismId) => publishRecordsBatchOp(deps(), caller(as), { organismId, ws: WS, namespace: 'shared.doc', records: [{ id: 'x', value: {} }] } as never), /^Not an active member/],
    ['deleteRecords', (as, organismId) => deleteRecordsBatchOp(deps(), caller(as), { organismId, ws: WS, namespace: 'shared.doc', ids: ['x'] }), /^Not an active member/],
    ['archiveRecords', (as, organismId) => archiveRecordsBatchOp(deps(), { principal: caller(as).principal, ownerName: as.owner }, { organismId, ws: WS, namespace: 'shared.doc', ids: ['x'] }), /^Only the creator or an admin/],
    ['addSpace', (as, organismId) => workspaceStanding(deps(), change(as) as never, organismId, WS), /^You are not an active member/],
    ['nameExtensions', (as, organismId) => nameSpaceExtensions(deps(), change(as) as never, { orgId: organismId, ws: WS, space: 'doc', add: ['alice/tool'] }), /^Not an active member/],
    ['suggestions', (as, orgId) => listSuggestions(deps(), change(as) as never, { orgId, ws: WS }), /^You are not an active member/],
  ];

  it.each(OPS)('%s: a stranger gets the answer of a missing organism', async (_name, run) => {
    const missing = await run(person('mallory'), MISSING);
    expect(missing).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await run(person('mallory'), REAL)).toEqual(missing);
  });

  it.each(OPS)('%s: use kept, an invited person and a non-member of a public organism read why', async (_name, run, words) => {
    for (const refused of [await run(person('carol'), REAL), await run(person('mallory'), PUBLIC)]) {
      expect(refused).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED', message: expect.stringMatching(words) });
    }
  });

  it('use kept: a member passes the membership check of each', async () => {
    for (const [name, run] of OPS) {
      const out = await run(person('alice'), REAL);
      expect(JSON.stringify(out), name).not.toMatch(/active member|Organism not found/);
    }
  });
});
