/**
 * @file test/unit/publish-gate-listed-organism.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism at `listed` shows its name and description to anyone, so where the node asks
 *   the owner before an agent or an app makes something public, it asks about `listed` too: on a create,
 *   on an update and through a starting shape. The person, an agent with publish:public and a node that
 *   does not ask set it at once. On real SQLite storage, to the owner's answer and what it changes.
 * @structure asked · kept at once · the owner's answer
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/publish-gate-listed-organism.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial. Red on the code before: `listed` was set without a request.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { createOrganismRecord, updateOrganismRecord } from '../../src/services/organism/lifecycle.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-a';
const ALICE = `alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node-a.test', publishGate: 'agents-and-apps' } as AimeatConfig;
  await standingAccount(storage, 'alice');
});
afterEach(async () => { await (storage as unknown as SqliteStorage).close(); });

const agent = (...scopes: string[]): CallerContext => agentSessionCaller(`helper#${ALICE}`, 'alice', scopes, NODE, storage);
const app = (): CallerContext => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['organism:write'], app: 'alice/clubs.html' } as never, NODE, storage);
const person = (): CallerContext => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, NODE, storage);

async function create(caller: CallerContext, input: Record<string, unknown>) {
  const out = await createOrganismRecord({ storage, config }, 'alice', { name: 'Chess evenings', description: 'Tuesdays', ...input, publishGate: { caller } });
  if (!out.ok) throw new Error(out.message);
  return { ...out, level: await levelOf(out.organism) };
}
async function update(caller: CallerContext, organism: OrganismRecord, input: Record<string, unknown>) {
  const out = await updateOrganismRecord({ storage, config }, organism, { ...input, publishGate: { caller } });
  if (!out.ok) throw new Error(out.message);
  return { ...out, level: await levelOf(organism) };
}
const levelOf = async (o: OrganismRecord) => (await storage.getOrganism(o.id))!.visibility;
const waiting = async () => (await listPublishRequests(storage, ALICE)).filter(r => r.state === 'awaiting_owner');
const answer = (id: string, decision: 'approve' | 'decline') => decidePublishRequest({ storage, config }, { caller: person() }, id, decision);
/** The question on the owner's notifications: its text and the locale key that says it. */
const question = async () => (await storage.listMemory(ALICE, { prefix: 'notif.' }))
  .map(r => r.value as { type?: string; title: string; body: string; i18n?: { key: string } }).find(n => n.type === 'publish_request');

describe('a listed organism, on a node that asks the owner', () => {
  it('an agent\'s create is made private and the owner is asked', async () => {
    const made = await create(agent('organism:write'), { visibility: 'listed' });
    expect(made.level).toBe('private');
    expect(made.publishRequest).toMatchObject({ status: 'awaiting_owner', kind: 'organism' });
    expect((await waiting()).map(r => r.change)).toEqual([{ field: 'visibility', from: 'private', to: 'listed' }]);
    // The owner reads what is asked: the listing, not the whole organism.
    expect(await question()).toMatchObject({ i18n: { key: 'publish_request_listed' } });
  });

  it('a starting shape whose level is listed asks as well', async () => {
    const made = await create(agent('organism:write'), { shape: 'club' });
    expect([made.level, made.workspaces?.length]).toEqual(['private', 1]);
    expect(made.publishRequest).toBeTruthy();
  });

  it('an app asks too', async () => {
    const made = await create(app(), { visibility: 'listed' });
    expect(made.level).toBe('private');
    expect(made.publishRequest).toBeTruthy();
  });

  it('an agent\'s raise from private keeps the level and applies the rest', async () => {
    const { organism } = await create(person(), { visibility: 'private' });
    const out = await update(agent('organism:write'), organism, { visibility: 'listed', description: 'Tuesdays at seven' });
    expect(out.level).toBe('private');
    expect(out.publishRequest).toBeTruthy();
    expect((await storage.getOrganism(organism.id))!.description).toBe('Tuesdays at seven');
  });
});

describe('set at once', () => {
  it('by the person, by an agent with publish:public, and by anyone where the node does not ask', async () => {
    expect((await create(person(), { visibility: 'listed' })).level).toBe('listed');
    expect((await create(agent('organism:write', 'publish:public'), { visibility: 'listed' })).level).toBe('listed');
    config = { ...config, publishGate: 'off' } as AimeatConfig;
    expect((await create(agent('organism:write'), { visibility: 'listed' })).level).toBe('listed');
    expect((await create(agent('organism:write'), { shape: 'club' })).level).toBe('listed');
    expect(await waiting()).toEqual([]);
  });

  it('a change that shows less, or the level it has, asks nothing', async () => {
    const { organism } = await create(person(), { visibility: 'public' });
    expect((await update(agent('organism:write'), organism, { visibility: 'listed' })).level).toBe('listed');
    const now = (await storage.getOrganism(organism.id))!;
    expect((await update(agent('organism:write'), now, { visibility: 'listed', name: 'Chess club' })).level).toBe('listed');
    expect(await waiting()).toEqual([]);
  });
});

describe('the owner\'s answer', () => {
  it('approved: the organism is listed, not public', async () => {
    const made = await create(agent('organism:write'), { visibility: 'listed' });
    expect((await answer(made.publishRequest!.request_id, 'approve')).ok).toBe(true);
    expect(await levelOf(made.organism)).toBe('listed');
  });

  it('declined: it stays private', async () => {
    const made = await create(agent('organism:write'), { visibility: 'listed' });
    expect((await answer(made.publishRequest!.request_id, 'decline')).ok).toBe(true);
    expect(await levelOf(made.organism)).toBe('private');
  });

  it('a request for public still makes it public, from listed too', async () => {
    const { organism } = await create(person(), { visibility: 'listed' });
    const out = await update(agent('organism:write'), organism, { visibility: 'public' });
    expect(out.level).toBe('listed');
    expect(await question()).toMatchObject({ i18n: { key: 'publish_request' } });
    expect((await answer(out.publishRequest!.request_id, 'approve')).ok).toBe(true);
    expect(await levelOf(organism)).toBe('public');
  });

  it('listed together with a member list shown to anyone: one request, both applied', async () => {
    const made = await create(agent('organism:write'), { visibility: 'listed', memberVisibility: 'public' });
    expect(await waiting()).toHaveLength(1);
    expect((await answer(made.publishRequest!.request_id, 'approve')).ok).toBe(true);
    expect(await storage.getOrganism(made.organism.id)).toMatchObject({ visibility: 'listed', memberVisibility: 'public' });
  });
});
