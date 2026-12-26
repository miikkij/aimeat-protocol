/**
 * @file test/unit/skill-bundle-directives.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules a skill bundle tells its agent (services/skill-bundle/current.ts
 *   bundleContextFor, which the download, the version check and the update notice build from), on
 *   SQLite: the written rules of the agent's workplace organism and the AI-transparency directive are
 *   in the bundle's Directives, as GET /v1/agents/:name/directives answers them
 *   (services/agent/directive-rules.ts), and the bundle's version changes when the workplace rules
 *   change; an agent without a workplace keeps the node's, the owner's and its own rules.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-bundle-directives.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — alice is a member of the organism her agent works in, as the workplace rules ask
 *     since portion 62; no assertion changed.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 69, coherence C4).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { bundleContextFor, currentBundle } from '../../src/services/skill-bundle/current.js';
import { WORKPLACE_SPEC, workplaceKey } from '../../src/services/agent/ties.js';

const NODE = 'aimeat-unit-bundle-rules-001';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const HERMES = `hermes#${ALICE}`;
const ORG = 'org-bundle-rules';
const config = { ...loadConfig().config, nodeId: NODE, agentSystemPrinciples: ['Be honest.'] } as AimeatConfig;

let storage: Storage;
const now = () => new Date().toISOString();
const write = (owner: string, key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
});
const bobsRules = (rules: string[]) => write(BOB, `organism.${ORG}.meta.manifest`, { policy: { agentRules: rules } });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: now() } as never);
  }
  await storage.createAgent({
    name: 'hermes', owner: 'alice', gaii: HERMES, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: [], createdAt: now(), lastSeen: now(), platform: 'hermes',
  } as never);
  await storage.upsertOwnerAgentDefaults({ ownerGaii: ALICE, rules: [{ id: 'owner-1', description: 'Answer in Finnish.' }], updatedAt: now() } as never);
  await storage.upsertAgentDirectives({ agentGaii: HERMES, purpose: 'Help', rules: [{ id: 'agent-1', description: 'Keep notes short.' }], memoryAreas: [], resources: [], updatedAt: now() } as never);
  await storage.createOrganism({
    id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: 'bob', createdBy: 'bob', owners: ['bob'], admins: [],
    members: ['bob', 'alice'], agentGaiis: [], boardId: `b-${ORG}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as never);
  await storage.createMembership({ id: randomUUID(), organismId: ORG, ghii: 'bob', role: 'creator', status: 'active', joinedAt: now() } as never);
  // The organism's rules reach an agent while its owner is a member (portion 62, F-014e33a57b).
  await storage.createMembership({ id: randomUUID(), organismId: ORG, ghii: 'alice', role: 'member', status: 'active', joinedAt: now() } as never);
});
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

const ruleWords = async () => (await bundleContextFor(config, storage, 'hermes', HERMES)).directives.rules.map(r => `${r.source}:${r.id}:${r.description.slice(0, 40)}`);

describe('an agent that works in another person\'s organism', () => {
  it('its bundle tells it the organism\'s written rules and the transparency rule, and its version follows the rules', async () => {
    await write(ALICE, workplaceKey('hermes'), { spec: WORKPLACE_SPEC, agentName: 'hermes', organismId: ORG, workspaceId: '' });
    await bobsRules(['Never put a customer\'s name in a shared record.']);
    const rules = await ruleWords();
    expect(rules).toContain('organism:organism-1:Never put a customer\'s name in a shared ');
    expect(rules.some(r => r.startsWith('system:system-ai-transparency:'))).toBe(true);
    // The order GET /directives answers: the node's, the place's, the owner's, the agent's.
    expect(rules.map(r => r.split(':')[0])).toEqual(['system', 'system', 'organism', 'owner', 'agent']);
    const before = (await currentBundle(config, storage, 'hermes', HERMES)).metadata.version;
    await bobsRules(['Never put a customer\'s name in a shared record.', 'Ask before you delete.']);
    expect((await currentBundle(config, storage, 'hermes', HERMES)).metadata.version).not.toBe(before);
  });
});

describe('the use that stays', () => {
  it('an agent with no workplace is told the node\'s, its owner\'s and its own rules', async () => {
    const rules = await ruleWords();
    expect(rules).toEqual([
      'system:system-1:Be honest.',
      expect.stringMatching(/^system:system-ai-transparency:/),
      'owner:owner-1:Answer in Finnish.',
      'agent:agent-1:Keep notes short.',
    ]);
  });
});
