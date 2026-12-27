/**
 * @file test/unit/shared-answers-one-rule.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One question, one answer (security review portion 76). Which app a grant on a remote MCP
 *   server is for (F-82f08939ef, F-22f28f9f61), whose publish request it is (F-22f28f9f61), which keys a
 *   group share and a workflow check may reach (coherence C1, C2), who can be paid a share (C8), what a
 *   name of another node means on an invitation (C9), which reply address a mail may have (C7) and which
 *   permissions hold every task (C10).
 * @usage cd aimeat && pnpm exec vitest run test/unit/shared-answers-one-rule.test.ts
 * @version-history
 *   2026-12-26 — Notifications moved from the keys a share may reach to the keys it may not: the developer's
 *     decision of that day. The two old expectations about `notif.` changed with it.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { putMcpGrant, resolveMcpAccess, type McpGrant } from '../../src/services/mcp-client/grants.js';
import { callAuthority } from '../../src/auth/effective-scopes.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { listPublishRequestsFor, readPublishRequestFor } from '../../src/services/publish-decisions/decide.js';
import { putRequest, readPublishRequest } from '../../src/services/publish-requests/store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { isKeyShared, validateSharePattern } from '../../src/services/sharing-groups/group-shares.js';
import { authorizeRead } from '../../src/services/access-guard.js';
import { evaluateSignal, globToRegExp } from '../../src/services/workflow/signal-eval.js';
import { heldTaskWarnings } from '../../src/services/agent/proposals.js';
import { floorScopesOf } from '../../src/services/agent/task-rules.js';
import { declareSplit } from '../../src/commerce/beneficiary-split-declare.js';
import { putSplit, readSplit } from '../../src/commerce/beneficiary-split.js';
import { takeDesignations } from '../../src/commerce/beneficiary-designation.js';
import { recordApprovalAs } from '../../src/commerce/beneficiary-approval-access.js';
import { putApproval, readApproval } from '../../src/commerce/beneficiary-release.js';
import { ensureContact, sendOutbound } from '../../src/services/outbound/outbound-service.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { zodShapeFor } from '../../src/tool-catalog/zod-shape.js';
import { inviteAcceptRouter } from '../../src/routes/invite-accept.js';
import { hashInviteToken, inviteEmailHash } from '../../src/services/invitations.js';
import { readAccountName } from '../../src/utils/login-identifier.js';
import { z } from 'zod';

const NODE = 'unit-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const at = new Date().toISOString();
let storage: Storage;
let config: AimeatConfig;
const ctx = () => ({ storage, config });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://unit.test', publishGate: 'agents-and-apps' } as AimeatConfig;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ ghii: `${name}@${NODE}`, nodeId: NODE, ownerName: name, username: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
});

describe('a grant on a remote MCP server names one publisher\'s app', () => {
  const GEAI = `eco:helper-html#${ALICE}`; // what callerPrincipal names a helper.html in alice's account
  const server = (): McpServerRecord => ({ id: randomUUID(), slug: 'jira', title: 'Jira', ownership: 'owner', ownerGhii: ALICE, organismId: null, enabled: true, status: 'active' } as unknown as McpServerRecord);
  const give = (s: McpServerRecord, grantee: string, tools: string[]) => putMcpGrant(storage, {
    type: 'aimeat:McpGrant', ownerGhii: ALICE, server: s.slug, serverId: s.id, grantee, tools, expires: null, grantedBy: ALICE, grantedAt: at,
  } as McpGrant);
  const may = async (s: McpServerRecord, tool: string, app?: string) =>
    (await resolveMcpAccess({ storage, server: s, grantee: GEAI, tool, scopes: ['mcp:use'], ...(app ? { app } : {}) })).allowed;

  it('ATTACK: a grant written for another publisher\'s app narrows that app', async () => {
    const s = server();
    await give(s, 'app:bob/helper.html', ['read_issue']);
    expect([await may(s, 'read_issue', 'bob/helper.html'), await may(s, 'delete_issue', 'bob/helper.html')]).toEqual([true, false]);
  });

  it('ATTACK: a grant for the owner\'s own app gives a namesake of another publisher nothing over `*`', async () => {
    const s = server();
    await give(s, 'app:alice/helper.html', ['delete_issue']);
    await give(s, '*', ['read_issue']);
    expect([await may(s, 'delete_issue', 'bob/helper.html'), await may(s, 'read_issue', 'bob/helper.html')]).toEqual([false, true]);
    expect(await may(s, 'delete_issue', 'alice/helper.html')).toBe(true);
  });

  it('USE KEPT: the eco form means every app of that name, and no app reaches more than it did', async () => {
    const s = server();
    await give(s, GEAI, ['read_issue']);
    for (const app of ['alice/helper.html', 'bob/helper.html', undefined]) {
      expect([app, await may(s, 'read_issue', app), await may(s, 'delete_issue', app)]).toEqual([app, true, false]);
    }
    const t = server();
    await give(t, 'app:alice/helper.html', ['read_issue']);
    // Only that grant is there: the namesake was held by it, and it still is.
    expect(await may(t, 'delete_issue', 'bob/helper.html')).toBe(false);
  });

  it('the call authority names the app of an app grant only', () => {
    const of = (auth: Parameters<typeof callAuthority>[0] & { sub: string; owner: string }) => callAuthority(auth).app;
    expect(of({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['mcp:use'], app: 'bob/helper.html' })).toBe('bob/helper.html');
    expect(of({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] })).toBeUndefined();
  });
});

describe('a publish request belongs to the app that filed it', () => {
  const auth = (app: string) => ({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['memory:write'], app });
  const viewer = (app: string) => ({ caller: callerFromAuth(auth(app), NODE, storage), app });
  const file = async (app: string, text: string): Promise<string> => {
    const out = await writeMemoryRecord(ctx(), { principal: ALICE, targetGaii: ALICE, scopes: ['memory:write'], roles: ['app'], app },
      { key: 'site.text', value: { text }, visibility: 'public', gatePublic: true, pipeline: 'test' } as never);
    if (!out.ok || !('held' in out) || !out.held || !out.publishRequest) throw new Error(`not held: ${JSON.stringify(out).slice(0, 300)}`);
    return out.publishRequest.request_id;
  };
  const seen = async (app: string) => { const r = await listPublishRequestsFor(ctx(), viewer(app)); return r.ok ? r.requests.length : -1; };
  beforeEach(async () => {
    for (const [name, appId] of [['alice', 'app_a'], ['bob', 'app_b']]) {
      await storage.ensureAppIdentity({ ownerGhii: `${name}@${NODE}`, ownerName: name, filename: 'helper.html', appId, createdAt: at });
    }
    await storage.setMemory({ key: 'site.text', ownerGaii: ALICE, value: { text: 'first' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  });

  it('ATTACK: another publisher\'s app of the same file name does not see it', async () => {
    const id = await file('alice/helper.html', 'private plan');
    expect(await seen('bob/helper.html')).toBe(0);
    expect((await readPublishRequestFor(ctx(), viewer('bob/helper.html'), id)).ok).toBe(false);
  });

  it('USE KEPT: the app itself, the owner, and an app whose request was filed before the app was recorded', async () => {
    const id = await file('alice/helper.html', 'private plan');
    expect(await seen('alice/helper.html')).toBe(1);
    const owner = { caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, NODE, storage) };
    expect((await readPublishRequestFor(ctx(), owner, id)).ok).toBe(true);
    const old = (await readPublishRequest(storage, ALICE, id))!;
    delete old.requested_by.app;
    await putRequest(storage, ALICE, old);
    expect(await seen('alice/helper.html')).toBe(1);
  });
});

describe('a group share and the keys the node keeps (C1)', () => {
  it('ATTACK: a pattern that reaches a record only a service writes is refused', () => {
    for (const p of ['parties', 'part*', 'identity.verified-name.**', 'identity.adult.x', 'app-parties.**', 'openrouter.**', 'notif.**', 'notif.n1', 'noti**']) {
      expect([p, validateSharePattern(p)]).toMatchObject([p, { ok: false, code: 'RESERVED_KEY' }]);
    }
  });

  it('USE KEPT: the owner\'s own keys and their data space records can be shared', () => {
    for (const p of ['deliveries.abc.*', 'parties.summer.**', 'notes.trip', 'dsp.negotiations.**']) expect([p, validateSharePattern(p)]).toEqual([p, { ok: true }]);
  });

  it('ATTACK: a share that is there already gives its other keys, and no such record', async () => {
    await storage.createSharingGroup({ id: 'g1', name: 'Crew', ownerGaii: ALICE, members: [{ identifier: BOB, addedAt: at, addedBy: ALICE, permissions: { read: true, write: false } }], defaultPermissions: { read: true, write: false }, createdAt: at, updatedAt: at } as never);
    for (const [id, keyPattern] of [['s1', 'parties'], ['s2', 'identity.**'], ['s3', 'notif.**']]) {
      await storage.createGroupShare({ id, groupId: 'g1', ownerGaii: ALICE, keyPattern, createdAt: at, createdBy: ALICE } as never);
    }
    const shared = async (key: string) => (await isKeyShared(storage, ALICE, key, BOB)).shared;
    expect([await shared('parties'), await shared('identity.adult.x'), await shared('identity.notes'), await shared('notif.n1')]).toEqual([false, false, true, false]);
    // Kept: the owner reads their own notifications; only the group's way to them closed.
    const read = (accessorGaii: string) => authorizeRead(storage, config, { ownerGaii: ALICE, accessorGaii, resourceKey: 'notif.n1', visibility: 'private', action: 'read' });
    expect([(await read(ALICE)).allowed, (await read(BOB)).allowed]).toEqual([true, false]);
  });
});

describe('a workflow check by a model and the keys the node keeps (C2)', () => {
  const judge = async (store: Record<string, unknown>) => {
    const given: string[] = [];
    const recs = Object.entries(store).map(([key, value]) => ({ key, value }));
    const r = await evaluateSignal({ kind: 'llm', key_glob: 'part*', ask: 'Is it done?' } as never, {
      read: async (key: string) => recs.find((x) => x.key === key) ?? null,
      listGlob: async (glob: string) => { const re = globToRegExp(glob); return recs.filter((x) => re.test(x.key)); },
      vars: {}, llm: async (...a: unknown[]) => { given.push(JSON.stringify(a)); return { ok: true, reason: 'yes' }; },
    } as never);
    return { ok: r.ok, given: given.join() };
  };
  it('ATTACK: the outside parties are not sent to the model, and the owner\'s own record is judged', async () => {
    const both = await judge({ parties: { contact: 'carol@example.com' }, 'partners.list': 'our partners' });
    expect([both.ok, both.given.includes('carol@example.com'), both.given.includes('our partners')]).toEqual([true, false, true]);
    // Alone, it is as a pattern that finds nothing: the model is asked about no content.
    expect((await judge({ parties: { contact: 'carol@example.com' } })).given).toContain('"content":null');
  });
});

describe('who can be paid a share (C8)', () => {
  const who = { providerGhii: ALICE, createdBy: ALICE };
  const declare = (body: Record<string, unknown>) => declareSplit(storage, who, { ext: 'x', action: 'a', pool_percent: 20, ...body });
  const WRONG = ['bob@gmail.com', `bot#${BOB}`, `Bob@${NODE}`, `a@b@${NODE}`];

  it('ATTACK: a name no account can have is refused, as a beneficiary, in a role and in an approval', async () => {
    for (const ghii of WRONG) {
      expect([ghii, await declare({ beneficiaries: [{ ghii }] })]).toMatchObject([ghii, { ok: false, code: 'INVALID_INPUT' }]);
      expect([ghii, await declare({ mode: 'roles', roles: [{ role: 'label', percent: 10, ghii }] })]).toMatchObject([ghii, { ok: false }]);
      expect([ghii, await recordApprovalAs(ctx(), null, ALICE, ALICE, { ghii, state: 'verified', method: 'contract' } as never)]).toMatchObject([ghii, { ok: false, code: 'INVALID_INPUT' }]);
      expect(takeDesignations({ a: 1, _revenue: { beneficiaries: [{ ghii }] } })).toEqual({ designations: [], result: { a: 1 } });
    }
  });

  it('USE KEPT: a person of this node or another, and a split stored with another name can still be changed', async () => {
    expect((await declare({ beneficiaries: [{ ghii: BOB }, { ghii: 'carol@other-node' }] })).ok).toBe(true);
    expect(takeDesignations({ _revenue: { beneficiaries: [{ ghii: 'carol@other-node' }] } }).designations).toHaveLength(1);
    await putSplit(storage, { ...who, ext: 'old', action: 'a', poolPercent: 20, beneficiaries: [{ ghii: 'bob@gmail.com', weight: 1, note: '' }] });
    expect((await declare({ ext: 'old', pool_percent: 10, beneficiaries: [{ ghii: 'bob@gmail.com' }] })).ok).toBe(true);
    expect((await readSplit(storage, ALICE, 'old', 'a'))?.poolPercent).toBe(10);
    await putApproval(storage, { ghii: 'alice@gmail.com', state: 'verified', method: 'x', verifiedBy: ALICE });
    expect((await recordApprovalAs(ctx(), null, 'alice@gmail.com', ALICE, { ghii: 'alice@gmail.com', state: 'rejected' } as never)).ok).toBe(true);
    expect((await readApproval(storage, 'alice@gmail.com'))?.state).toBe('rejected');
  });
});

describe('the reply address and the lengths of a mail (C7)', () => {
  const sent: string[] = [];
  beforeAll(() => setActiveEmailService({ enabled: true, sendWithAttachments: async (to: string) => { sent.push(to); return true; } } as unknown as EmailService));
  afterAll(() => setActiveEmailService({ enabled: false } as unknown as EmailService));

  it('ATTACK: a reply address that is no address is refused and nothing goes out; a right one and none go out', async () => {
    const contact = await ensureContact(storage, ALICE, { name: 'Carol', email: 'carol@example.com' });
    const send = (replyTo?: string) => sendOutbound(config, storage, ALICE, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.', ...(replyTo ? { replyTo } : {}) });
    for (const wrong of ['reply to alice', 'a@example.com,b@example.com']) await expect(send(wrong)).rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    expect(sent).toHaveLength(0);
    expect([(await send('alice@example.com')).status, (await send()).status]).toEqual(['sent', 'sent']);
  });

  it('the MCP tool states the lengths POST /v1/outbound/send has', () => {
    const shape = z.object(zodShapeFor('aimeat_mail_send'));
    const ok = (over: object) => shape.safeParse({ contact_id: 'c', subject: 'Hello', body: 'Hi.', ...over }).success;
    expect([ok({}), ok({ subject: 'x'.repeat(300), body: 'x'.repeat(20_000), reply_to: '' })]).toEqual([true, true]);
    expect([ok({ subject: 'x'.repeat(301) }), ok({ body: 'x'.repeat(20_001) }), ok({ reply_to: 'x'.repeat(201) })]).toEqual([false, false, false]);
  });
});

describe('a proposal warns when every task will wait (C10)', () => {
  it('ATTACK: the answer is the one of the rule that holds the task, for a domain wildcard too', () => {
    for (const scopes of [['commerce:*'], ['exchange:*'], ['connections:*'], ['exchange:write'], ['memory:read'], ['*'], ['*', 'commerce:buy'], ['exchange:invoke']]) {
      const held = floorScopesOf({ defaultScopes: scopes } as never);
      const text = heldTaskWarnings(scopes).map((w) => w.message).join();
      expect([scopes, text !== '', held.every((s) => text.includes(s))]).toEqual([scopes, held.length > 0, true]);
    }
  });
});

describe('a name of another node on an invitation (C9)', () => {
  let server: Server;
  let url = '';
  const accept = async (username: string) => {
    const token = randomUUID();
    const email = 'carol@example.com';
    await storage.createInvitation({
      id: randomUUID(), tokenHash: hashInviteToken(token), organismId: null, orgRole: 'member', type: 'registration', workspaces: [], email, emailHash: inviteEmailHash(email),
      invitedBy: 'alice', provisionedOwner: null, message: null, status: 'pending', createdAt: at, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      acceptedAt: null, acceptedBy: null, returnUrl: null, meta: null,
    } as never);
    const app = express();
    app.use(express.json());
    app.use(inviteAcceptRouter({ ...config, registrationMode: 'open' } as AimeatConfig, storage, { findWsEntry: async () => null }));
    server = app.listen(0);
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const r = await fetch(`${url}/v1/invitations/${token}/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username }) });
      const body = await r.json() as { error?: { code: string; message: string } };
      return `${r.status} ${body.error?.code} ${body.error?.message}`;
    } finally { await new Promise((done) => server.close(done)); }
  };

  it('ATTACK: is refused as registration refuses it, before an account is made', async () => {
    expect(await accept('zed@other-node')).toMatch(/^400 FEDERATION_REGISTER_UNSUPPORTED .*"zed" belongs to node other-node/);
  });

  it('USE KEPT: a bare name, the name on this node and an email address go on to the next question', async () => {
    for (const name of ['zed', `Zed@${NODE}`, 'zed@example.com']) expect([name, await accept(name)]).toEqual([name, '400 INVALID_INPUT code or password is required']);
  });

  it('one reader for every surface', () => {
    expect(readAccountName(' Alice@unit-node ', NODE)).toEqual({ name: 'alice' });
    expect(readAccountName('alice@other-node', NODE)).toEqual({ name: 'alice', remoteNode: 'other-node' });
    expect(readAccountName('alice', NODE)).toEqual({ name: 'alice' });
  });
});
