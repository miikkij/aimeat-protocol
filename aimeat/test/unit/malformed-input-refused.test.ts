/**
 * @file test/unit/malformed-input-refused.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes that check their own request body (data/openapi-body-modes.ts) refuse a value of
 *   the wrong kind with 400 and change nothing, over the real routers and SQLite. Every route is asked
 *   three ways: the wrong value, the value left out or null, and the designed use. The day of the archive
 *   prune has its own file, usage-archive-prune-day.test.ts.
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Router } from 'express';
import type { PeerInfo } from '../../src/services/federation.js';
import { agentsRouter } from '../../src/routes/agents.js';
import { agentsV2Router } from '../../src/routes/agents-v2.js';
import { agentOnboardingRouter } from '../../src/routes/agent-onboarding.js';
import { aiRouter } from '../../src/routes/ai.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { packagesRouter } from '../../src/routes/packages.js';
import { pushRouter } from '../../src/routes/push.js';
import { realtimeRouter } from '../../src/routes/realtime.js';
import { federationPeerRouter } from '../../src/routes/federation-peer.js';
import { federationSyncRouter } from '../../src/routes/federation-sync.js';
import { adminExtensionsRouter } from '../../src/routes/admin/extensions.js';
import { adminFeaturesRouter } from '../../src/routes/admin/features.js';
import { adminMonitoringRouter } from '../../src/routes/admin/monitoring.js';
import { registerSetupRegisterRoute } from '../../src/routes/admin/setup-register.js';
import { RealtimeManager } from '../../src/services/realtime/manager.js';
import { createDefaultSteps } from '../../src/models/agent-onboarding-schemas.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';

let node: AdminNode;
let manager: RealtimeManager;
let helper: string;
const peers = new Map<string, PeerInfo>();
const mails: string[] = [];
const now = new Date().toISOString();
const enc = encodeURIComponent;
const HTML = '<!doctype html><html><head><title>Notes</title></head><body><h1>Notes</h1></body></html>';
const PASSWORD = 'Correct-Horse-42-Battery';

const post = (path: string, body: unknown, token = node.aliceToken) => node.call('POST', path, token, body);
const put = (path: string, body: unknown, token = node.aliceToken) => node.call('PUT', path, token, body);
/** A request with no body at all, as a client that sends no JSON makes it. */
const bodyless = (method: string, path: string, token: string) => node.call(method, path, token, undefined, 'text/plain');
const at = (name: string) => `${name}@${node.nodeId}`;

/** The answer is a 400 with the code, and its text names the field. */
function refused(answer: Awaited<ReturnType<typeof post>>, code: string, field: string): void {
  expect(answer.status, answer.text.slice(0, 300)).toBe(400);
  expect(answer.body.error?.code).toBe(code);
  expect(answer.body.error?.message).toContain(field);
}

beforeAll(async () => {
  node = await startAdminNode('malformed', (config, storage) => {
    Object.assign(config, {
      adminSetupOpenAfterFirstOperator: true, packageCreateRole: 'owner', realtimeEnabled: true, encryptionKey: 'ab'.repeat(32),
    });
    manager = new RealtimeManager(config, storage);
    const setup = Router();
    registerSetupRegisterRoute(setup, { config, storage, rateLimiter: (_req, _res, next) => next(), admitAdmin: async () => true });
    const services = {
      emailService: { enabled: true, send: async (to: string) => { mails.push(to); return true; } }, directoryService: {}, pushService: { enabled: false }, genesisPeeringService: {},
    } as unknown as Parameters<typeof adminFeaturesRouter>[2];
    const push = { subscribe: async (ownerName: string, sub: { endpoint: string }) => ({ ownerName, endpoint: sub.endpoint, createdAt: now }) } as never;
    return [
      setup, agentsRouter(config, storage), agentsV2Router(config, storage), agentOnboardingRouter(config, storage), aiRouter(config, storage),
      memoryRouter(config, storage), packagesRouter(config, storage), pushRouter(config, storage, push), realtimeRouter(config, storage, manager, peers),
      federationPeerRouter(config, storage, peers), federationSyncRouter(config, storage, peers),
      adminExtensionsRouter(config, storage), adminFeaturesRouter(config, storage, services), adminMonitoringRouter(config, storage, peers),
    ];
  });
  helper = await node.addAgent('helper', 'alice');
  await node.storage.updateGHII(at('alice'), { morselBalance: 500 });
  await node.storage.createOnboarding({ agentGaii: helper, status: 'in_progress', startedAt: now, steps: createDefaultSteps('interactive') });
  await node.storage.createApp({
    ownerGaii: at('alice'), ownerName: 'alice', filename: 'notes.html', versionNumber: 1,
    manifest: { name: 'notes.html', description: 'Notes', version: '1.0.0', category: 'utility', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: now,
  } as never);
}, 60_000);

afterAll(async () => { await node.stop(); });

describe('agents', () => {
  const importing = (name: string, more: Record<string, unknown>) => post('/v1/agents/import', { agent: { name, owner: 'alice', ...more } });
  const stored = (name: string) => node.storage.getAgent(`${name}#alice@${node.nodeId}`);

  it.each([
    ['display_name', { display_name: { a: 1 } }], ['description', { description: ['x'] }],
    ['capabilities', { capabilities: [{ a: 1 }] }], ['capabilities', { capabilities: 'search' }],
  ])('an import with a wrong %s makes no agent', async (field, more) => {
    refused(await importing('broken', more), 'INVALID_INPUT', field);
    expect(await stored('broken')).toBeNull();
  });

  it('an import with the fields, and one with null as an export writes it, make the agent', async () => {
    expect((await importing('whole', { display_name: 'Whole', description: 'Reads', capabilities: ['search'] })).status).toBe(201);
    expect(await stored('whole')).toMatchObject({ displayName: 'Whole', capabilities: ['search'] });
    expect((await importing('bare', { display_name: null, description: null, capabilities: null })).status).toBe(201);
    expect((await stored('bare'))?.capabilities).toEqual([]);
  });

  it('a port to an address that is none takes no fee, and one to an address takes it', async () => {
    const balance = async () => (await node.storage.getGHII(at('alice')))?.morselBalance;
    const path = `/v1/agents/${enc(helper)}/port`;
    for (const target_node_url of ['banana', 'ftp://node.example', { a: 1 }, 'https://']) {
      refused(await post(path, { target_node_url }), 'INVALID_INPUT', 'target_node_url');
    }
    expect(await balance()).toBe(500);
    expect((await post(path, { target_node_url: 'https://node.example' })).status).toBe(200);
    expect(await balance()).toBe(500 - node.config.agentPortingFeeMorsels);
  });

  it('a proposal with a wrong purpose or display_name is not stored', async () => {
    const propose = (more: Record<string, unknown>) =>
      post('/v1/agents/v2/agent-proposals', { name: 'reader', purpose: 'Reads the morning news for me', scopes: ['memory:read'], ...more });
    const waiting = async () => (await node.storage.listMemory(at('alice'))).filter(m => m.key.startsWith('agents.proposals.')).length;
    refused(await propose({ purpose: { a: 1 } }), 'INVALID_INPUT', 'purpose');
    refused(await propose({ display_name: ['x'] }), 'INVALID_INPUT', 'display_name');
    expect(await waiting()).toBe(0);
    const made = await propose({ display_name: null });
    expect(made.status, made.text.slice(0, 300)).toBeLessThan(300);
    expect(await waiting()).toBe(1);
  });

  it('a readiness override takes a reason that is text, or none', async () => {
    const path = '/v1/agents/helper/onboarding/override';
    refused(await put(path, { level: 'full', reason: { a: 1 } }), 'INVALID_INPUT', 'reason');
    expect((await node.storage.getOnboarding(helper))?.readinessOverride ?? null).toBeNull();
    expect((await put(path, { level: 'full' })).status).toBe(200);
    expect((await put(path, { level: 'full', reason: 'Tested by hand' })).status).toBe(200);
    expect((await node.storage.getOnboarding(helper))?.readinessOverride?.reason).toBe('Tested by hand');
  });
});

describe('memory, packages and AI calls', () => {
  it('a copy keeps to the visibility levels', async () => {
    await node.storage.setMemory({
      key: 'shared.note', ownerGaii: at('bob'), value: 'hello', visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    } as never);
    const copy = (more: Record<string, unknown>) => post('/v1/memory/copy', { source_gaii: at('bob'), key: 'shared.note', ...more });
    const held = () => node.storage.getMemory(at('alice'), 'shared.note');
    for (const visibility of ['banana', { a: 1 }, 7]) refused(await copy({ visibility }), 'INVALID_INPUT', 'visibility');
    expect(await held()).toBeNull();
    expect((await copy({ visibility: null })).status).toBe(200);
    expect((await held())?.visibility).toBe('private');
    expect((await copy({ visibility: 'owner' })).status).toBe(200);
    expect((await held())?.visibility).toBe('owner');
  });

  it('a set with a wrong text writes none of its packages', async () => {
    const compose = (more: Record<string, unknown>) => post('/v1/packages/compose-set', { name: 'my-set', apps: ['notes.html'], ...more });
    const packages = async () => (await node.storage.listPackages({ author: 'alice', limit: 10, offset: 0 } as never)).packages.length;
    for (const [field, more] of [['description', { description: { a: 1 } }], ['category', { category: 5 }], ['tags', { tags: [{ a: 1 }] }], ['tags', { tags: 'x' }]] as const) {
      refused(await compose(more), 'INVALID_INPUT', field);
    }
    expect(await packages()).toBe(0);
    const made = await compose({ description: null, category: null, tags: null });
    expect(made.status, made.text.slice(0, 300)).toBe(201);
    expect(await packages()).toBe(2);
  });

  it.each(['/v1/ai/complete', '/v1/ai/image', '/v1/ai/transcribe', '/v1/ai/speak', '/v1/ai/stream'])('%s refuses an app_id that is not text', async (path) => {
    for (const app_id of [{ a: 1 }, ['x'], 7]) refused(await post(path, { prompt: 'Hi', app_id }), 'INVALID_BODY', 'app_id');
  });

  it.each(['/v1/ai/complete', '/v1/ai/image'])('%s takes a null app_id as none', async (path) => {
    const answer = await post(path, { prompt: 'Hi', app_id: null });
    expect(answer.text).not.toContain('app_id');
  });
});

describe('notifications and mail', () => {
  it('a push registration without a body is answered 400', async () => {
    const answer = await bodyless('POST', '/v1/push/subscribe', node.aliceToken);
    expect(answer.status, answer.text).toBe(400);
    expect(answer.body.error?.code).toBe('VALIDATION_ERROR');
  });

  it('a push template without a body is answered 400, and a whole one is saved', async () => {
    const path = '/v1/admin/push/templates/web_push_mailbox/en';
    refused(await bodyless('PUT', path, node.opToken), 'VALIDATION_ERROR', 'fields.body');
    expect((await put(path, { fields: { body: 'Hello' } }, node.opToken)).status).toBe(200);
  });

  it('a group mail with a wrong subject or body sends nothing', async () => {
    const send = (more: Record<string, unknown>) => post('/v1/admin/email/send-group', { group: 'operators', subject: 'Hi', body: 'Hello', ...more }, node.opToken);
    refused(await send({ subject: { a: 1 } }), 'VALIDATION_ERROR', 'subject');
    refused(await send({ body: ['x'] }), 'VALIDATION_ERROR', 'body');
    expect(mails).toEqual([]);
    expect((await send({})).status).toBe(200);
  });
});

describe('the operator\'s routes', () => {
  it('a script write without a body is answered 400', async () => {
    const answer = await bodyless('PUT', '/v1/admin/extensions/available/nothing-here/scripts/ping', node.opToken);
    refused(answer, 'VALIDATION_ERROR', 'scriptContent');
  });

  it('a setup registration with a wrong display_name makes no account', async () => {
    const register = (name: string, display_name: unknown) => post('/v1/admin/setup/register', { name, display_name, password: PASSWORD });
    refused(await register('carol', { a: 1 }), 'INVALID_INPUT', 'display_name');
    expect(await node.storage.getOwner('carol')).toBeNull();
    const made = await register('carol', null);
    expect(made.status, made.text.slice(0, 300)).toBeLessThan(300);
    expect(await node.storage.getOwner('carol')).not.toBeNull();
  });

  it.each(['/v1/admin/federation/trust-advisory', '/v1/federation/trust-advisory'])('%s stores no advisory with a wrong field', async (path) => {
    const advise = (more: Record<string, unknown>) => post(path, { target_node: 'other-node', advisory_type: 'warning', reason: 'Slow answers', ...more }, node.opToken);
    const stored = async () => (await node.storage.listAllMemory()).items.filter(m => m.tags?.includes('trust_advisory')).length;
    const before = await stored();
    for (const [field, more] of [['evidence_hash', { evidence_hash: { a: 1 } }], ['reason', { reason: { a: 1 } }], ['target_node', { target_node: ['x'] }]] as const) {
      refused(await advise(more), 'INVALID_INPUT', field);
    }
    expect(await stored()).toBe(before);
    const made = await advise({ evidence_hash: null });
    expect(made.status, made.text.slice(0, 300)).toBeLessThan(300);
    expect(await stored()).toBe(before + 1);
  });

  it('a peer with a wrong node_id or url is not kept, and a whole one is', async () => {
    const { publicKey } = await generateKeyPair();
    const add = (more: Record<string, unknown>) => post('/v1/federation/peers', { node_id: 'peer-one', url: 'https://peer.example', public_key: publicKey, ...more }, node.opToken);
    refused(await add({ node_id: { a: 1 } }), 'INVALID_INPUT', 'node_id');
    refused(await add({ url: ['https://peer.example'] }), 'INVALID_INPUT', 'url');
    expect(peers.size).toBe(0);
    expect((await add({})).status).toBe(201);
    expect([...peers.keys()]).toEqual(['peer-one']);
  });

  it('a relay to an address that is none leaves no link, so the right address connects after it', async () => {
    const { id } = await manager.createRoom({ appType: 'game', name: 'here', createdBy: at('alice') } as Parameters<typeof manager.createRoom>[0]);
    const links = () => (manager as unknown as { relays: { links: Map<string, unknown> } }).relays.links.size;
    const relay = (more: Record<string, unknown>) =>
      post('/v1/realtime/relay', { local_room_id: id, remote_node_url: 'http://127.0.0.1:9', remote_room_id: 'there', token: 't', ...more }, node.opToken);
    for (const remote_node_url of [{ a: 1 }, 'banana', 'ftp://node.example']) refused(await relay({ remote_node_url }), 'INVALID_INPUT', 'remote_node_url');
    for (const field of ['local_room_id', 'remote_room_id', 'token']) refused(await relay({ [field]: { a: 1 } }), 'INVALID_INPUT', field);
    expect(links()).toBe(0);
    const made = await relay({});
    expect(made.status, made.text.slice(0, 300)).toBe(200);
    expect(made.body.data.status).toBe('connecting');
  });
});
