/**
 * @file test/unit/skills-extension-entry-cache.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP Skills extension's entry cache (mcp/skills-extension.ts skillEntryFor) and what
 *   a caller may read (security review portion 16, open item on skills-extension.ts:89). An entry lists
 *   every file of a skill with its size and SHA-256 digest, only the files the caller's reader shows.
 *   Real SQLite store, classification on for everyone.
 *
 *   1. Two sessions of one agent with different scopes get the same entry: the file filter is the
 *      agent's classification reader, which decides on the agent and its owner, not on the scopes.
 *   2. A file the owner hides from AI after the agent's first listing was named in every later listing
 *      with its size and digest, until the skill was republished; the entry now lives as long as the
 *      listing's cache hint (60 s), and a listing after that leaves the file out.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skills-extension-entry-cache.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 16).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishSkill, resolveSkillRef } from '../../src/services/skills.js';
import { fileKey } from '../../src/services/skill/refs.js';
import { memoryTarget, setLabel, type LabelActor } from '../../src/services/classification/labels.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import { skillEntryFor } from '../../src/mcp/skills-extension.js';
import { mcpSkillAccessor } from '../../src/mcp/skill-accessor.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'aimeat-local-001-dev';
const stamp = '2026-12-16T12:00:00.000Z';
const skillMd = (name: string) => `---
name: ${name}
description: How an AI reads the notes ${name}. Use when asked about them.
license: MIT
---

# ${name}

Read the notes.
`;

describe('the Skills extension entry cache and what the caller may read', () => {
  let s: SqliteStorage;
  let storage: Storage;
  let config: AimeatConfig;
  let owner = '';
  let ghii = '';
  let agent = '';

  beforeEach(async () => {
    s = new SqliteStorage(':memory:');
    storage = s as unknown as Storage;
    config = { ...loadConfig().config, nodeId: N, classificationMode: 'all' };
    resetClassificationAudit();
    await hideFromAiOnNode(storage, N);
    // A fresh owner per test: the entry cache is process-wide and keyed by the principal.
    owner = `alice${Math.random().toString(36).slice(2, 8)}`;
    ghii = `${owner}@${N}`;
    agent = `claude#${ghii}`;
    await s.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
    await s.createGHII({ username: owner, nodeId: N, ghii, displayName: owner, ownerName: owner, verificationLevel: 0, totpEnabled: false, createdAt: stamp, updatedAt: stamp } as never);
    await s.createAgent({ name: 'claude', owner, gaii: agent, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: stamp, lastSeen: stamp } as never);
    await publishSkill(storage, config, { scope: 'user', owner, publisher: ghii, visibility: 'owner',
      files: new Map<string, string>([['SKILL.md', skillMd('notes')], ['references/plan.md', 'the plan']]) });
  });

  const entryFor = async (scopes: string[]) => {
    const acc = await mcpSkillAccessor(storage, config, agent, scopes)();
    const summary = await resolveSkillRef(storage, config, `user:${owner}/notes`, acc, { manifestOnly: true });
    return skillEntryFor(storage, config, acc, agent, summary);
  };
  const paths = (entry: Awaited<ReturnType<typeof entryFor>>) => {
    const listed = entry?.resources;
    return (Array.isArray(listed) ? listed : []).map(r => r.uri.split('/').pop()).sort();
  };

  it('a narrower session of the same agent sees the same files as a wider one, cached or not', async () => {
    const wide = await entryFor(['memory:read', 'memory:read-as-owner', 'memory:write']);
    const narrow = await entryFor(['memory:read']);
    expect(paths(wide)).toEqual(['SKILL.md', 'plan.md']);
    expect(narrow).toEqual(wide);
  });

  it('a file the owner hides from AI after the first listing is not in the next listing', async () => {
    expect(paths(await entryFor(['memory:read']))).toEqual(['SKILL.md', 'plan.md']);
    const actor: LabelActor = { principal: ghii, ownerGhii: ghii, ownerName: owner, kind: 'human' };
    await setLabel({ storage, config }, actor, memoryTarget(ghii, fileKey('notes', 'references/plan.md')), { label: HIDDEN_LABEL });
    // The read of the file itself is refused to the agent now.
    const acc = await mcpSkillAccessor(storage, config, agent, ['memory:read'])();
    const read = await resolveSkillRef(storage, config, `user:${owner}/notes`, acc, { path: 'references/plan.md' }).catch(e => e as Error);
    expect(read instanceof Error || typeof (read as { fileContents: Record<string, unknown> }).fileContents['references/plan.md'] !== 'string').toBe(true);
    // Past the listing's 60 s cache hint, which a client may keep the old listing for anyway.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    try {
      expect(paths(await entryFor(['memory:read']))).toEqual(['SKILL.md']);
    } finally {
      clock.mockRestore();
    }
  });

  it('use kept: within the cache hint a second listing is answered from the cache, unchanged', async () => {
    const first = await entryFor(['memory:read']);
    const second = await entryFor(['memory:read']);
    expect(second).toBe(first);
    expect(paths(second)).toEqual(['SKILL.md', 'plan.md']);
  });
});
