/**
 * @file test/unit/matters-agent-block.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A block on one agent and shared matters (services/matters/actions.ts startMatter and
 *   sendWork, notBlocked), on SQLite: when bob blocked alice's agent itself, the matter that agent starts
 *   and the draft it sends are refused 403 NOT_POSSIBLE, the rule messages use
 *   (contact-record/same-account.ts blockedSenderAccount), and nothing reaches bob; alice in person, whom bob did
 *   not block, still starts one, and another of her agents is not held by it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/matters-agent-block.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U5 decision 2, C5).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { twoProviders, people, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { startMatter, sendWork } from '../../src/services/matters/internal/actions.js';
import { listMatters } from '../../src/services/matters/view.js';
import { answering } from '../../src/services/matters/types.js';

const { storageOf } = twoProviders(['sqlite']);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });
const inPerson = (s: TestStorage, name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
const asAgent = (s: TestStorage, gaii: string, owner: string) =>
  callerFromAuth({ sub: gaii, owner, roles: ['agent'], scopes: ['matters:write', 'matters:agree'] }, NODE, s);
const WORK = { text: 'The report', rests_on: 'I read it' };

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); setThisNodeId(NODE); });

describe('a block on one agent', () => {
  it('refuses the matter that agent starts and the draft it sends; nothing reaches the person who blocked it', async () => {
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    // A draft made before the block reaches nobody until it is sent.
    const draft = await startMatter(deps, asAgent(s, p.star, p.alice), { with: p.bob, title: 'Report', goal: 'Take it', work: { text: 'The report' } });
    expect(draft.state).toBe('draft');
    await s.setContactState(p.bobGhii, p.star, 'blocked');

    const started = await answering(() => startMatter(deps, asAgent(s, p.star, p.alice), { with: p.bob, title: 'Blocked start', goal: 'x' }));
    expect(started).toMatchObject({ ok: false, status: 403, code: 'NOT_POSSIBLE' });
    const sent = await answering(() => sendWork(deps, asAgent(s, p.star, p.alice), draft.id, { work: WORK }));
    expect(sent).toMatchObject({ ok: false, status: 403, code: 'NOT_POSSIBLE' });

    const bobs = await listMatters(deps, inPerson(s, p.bob), { include_closed: true });
    expect(bobs.matters.length).toBe(0);
    const alices = await listMatters(deps, inPerson(s, p.alice), { include_closed: true });
    expect(alices.matters.map(m => [m.title, m.state])).toEqual([['Report', 'draft']]);
  });

  it('the owner in person and another of her agents are not held by it', async () => {
    const s = storageOf('sqlite');
    const deps = { storage: s, config: configOf() };
    const p = await people(s);
    await s.setContactState(p.bobGhii, p.star, 'blocked');
    expect((await startMatter(deps, inPerson(s, p.alice), { with: p.bob, title: 'In person', goal: 'Go on' })).state).toBe('open');
    expect((await startMatter(deps, asAgent(s, p.scout, p.alice), { with: p.bob, title: 'Other agent', goal: 'Go on' })).state).toBe('open');
    const bobs = await listMatters(deps, inPerson(s, p.bob), { include_closed: true });
    expect(bobs.matters.map(m => m.title).sort()).toEqual(['In person', 'Other agent']);
  });
});
