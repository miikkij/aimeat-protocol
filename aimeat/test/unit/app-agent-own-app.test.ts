/**
 * @file test/unit/app-agent-own-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent whose approved proposal names one app is never taken for the bundled agent of
 *   another app, when the cut names of the two are equal (services/app-agents/app-agent-link.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-agent-own-app.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U8, F-5831dcbf3a).
 */
import { describe, expect, it } from 'vitest';
import { findOwnBundledAgent } from '../../src/services/app-agents/app-agent-link.js';
import { proposedAgentName, deployedAgentName } from '../../src/models/crew-def-schemas.js';
import { proposeAgent, type ProposalContext } from '../../src/services/agent/proposals.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const AGENT = 'weekly-report-of-the-whole-shop';
const FIRST = 'alice/stock-counter.html', SECOND = 'alice/stock-orders.html';
const NAME = proposedAgentName(AGENT, FIRST);

function ctx(names: string[], proposals: object[]): ProposalContext {
  return {
    config: { nodeId: 'n1' },
    storage: {
      listMemory: async () => proposals.map((p, i) => ({ key: `agents.proposals.${i}`, value: { id: `p${i}`, ...p } })),
      getAgent: async (gaii: string) => (names.some(n => gaii === `${n}#bob@n1`) ? { gaii, name: gaii.split('#')[0], owner: 'bob' } : null),
    },
  } as unknown as ProposalContext;
}
const from = (app: string) => ({ source_app: { app_id: app, agent_name: AGENT, definition_hash: 'h' } });

describe('the agent of one app is not the agent of another', () => {
  it('the two apps give one cut name', () => { expect(proposedAgentName(AGENT, SECOND)).toBe(NAME); });

  it('an approved proposal that names the first app is not the second app\'s agent', async () => {
    const c = ctx([NAME], [{ name: NAME, state: 'approved', ...from(FIRST) }]);
    expect(await findOwnBundledAgent(c, 'bob', FIRST, AGENT)).toMatchObject({ state: 'running', definitionHash: 'h' });
    expect(await findOwnBundledAgent(c, 'bob', SECOND, AGENT)).toEqual({ state: 'none' });
  });

  it('an agent made before a proposal carried its app, and a fleet\'s agent, are still found by name', async () => {
    expect(await findOwnBundledAgent(ctx([NAME], [{ name: NAME, state: 'approved' }]), 'bob', SECOND, AGENT)).toMatchObject({ state: 'running', via: 'proposal' });
    const deployed = deployedAgentName(AGENT, SECOND);
    expect(await findOwnBundledAgent(ctx([deployed], [{ name: NAME, state: 'approved', ...from(FIRST) }]), 'bob', SECOND, AGENT))
      .toMatchObject({ state: 'running', via: 'fleet', agent: { name: deployed } });
  });
});

describe('the second app gets an agent of its own', () => {
  const NODE = 'n1';
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  const bob = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] };
  const source = (app: string) => ({ sourceApp: { app_id: app, agent_name: AGENT, definition_hash: 'h' } });
  const input = { name: NAME, purpose: 'Writes the weekly report of the shop.' };
  const setUp = async () => {
    setThisNodeId(NODE);
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    await storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    return { config, storage };
  };

  it('while the first app\'s proposal waits, and once its agent exists', async () => {
    const c = await setUp();
    const first = await proposeAgent(c, bob, input, source(FIRST));
    if (!first.ok) throw new Error(first.message);
    expect(first.proposal.name).toBe(NAME);
    const second = await proposeAgent(c, bob, input, source(SECOND));
    if (!second.ok) throw new Error(second.message);
    expect(second.alreadyWaiting ?? false).toBe(false);
    expect(second.proposal.source_app?.app_id).toBe(SECOND);
    expect(second.proposal.name).not.toBe(NAME);
    expect(second.proposal.name).toMatch(/^[a-z][a-z0-9-]{2,39}$/);
    expect(await findOwnBundledAgent(c, 'bob', SECOND, AGENT)).toMatchObject({ state: 'waiting', proposal: { id: second.proposal.id } });
    // Asked again, each app gets its own waiting proposal back.
    expect(await proposeAgent(c, bob, input, source(SECOND))).toMatchObject({ ok: true, alreadyWaiting: true, proposal: { id: second.proposal.id } });
    expect(await proposeAgent(c, bob, input, source(FIRST))).toMatchObject({ ok: true, alreadyWaiting: true, proposal: { id: first.proposal.id } });
  });

  it('a name another agent has, with no app named, is still refused', async () => {
    const c = await setUp();
    await c.storage.createAgent({ name: NAME, owner: 'bob', gaii: `${NAME}#bob@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z' } as never);
    expect(await proposeAgent(c, bob, input)).toMatchObject({ ok: false, code: 'NAME_TAKEN' });
  });
});
