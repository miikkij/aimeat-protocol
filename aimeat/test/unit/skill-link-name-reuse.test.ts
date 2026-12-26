/**
 * @file test/unit/skill-link-name-reuse.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's link to another account's skill names the account by its bare name
 *   (`user:bob/guide`). When that account is erased and a new account registers the name and
 *   publishes a skill of the same name, the link must not hand the new holder's text to the agent
 *   (security review portion 70, F-2cf1c28a29): resolveAgentSkills (GET /v1/agents/:name/skills, the
 *   read run_crew makes) reports it unresolved, and listedSkills (MCP skills/list) leaves it out.
 *   The link made while the same account held the name keeps working, and linking the skill again
 *   accepts the new holder. Real storage: SQLite in memory.
 * @version-history
 *   v1.0.1 — 2026-12-26 — resolveAgentSkills is called with its caller, which it asks since portion 62; no
 *     assertion changed.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-2cf1c28a29).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishSkill } from '../../src/services/skills.js';
import { linkSkillToAgent, resolveAgentSkills, getAgentSkillLinks } from '../../src/services/skill/agent-links.js';
import { listedSkills } from '../../src/services/skill/mcp-entries.js';

const N = 'aimeat-local-001-dev';
const config: AimeatConfig = { ...loadConfig().config, nodeId: N };
let storage: Storage;

const skillMd = (body: string) => `---
name: guide
description: How an AI reads the guide. Use when asked about it.
license: MIT
---

# guide

${body}
`;

beforeAll(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });
afterAll(async () => { await (storage as unknown as { close?: () => unknown }).close?.(); });

async function account(name: string, createdAt: string): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt } as never);
}

async function publishGuide(owner: string, body: string): Promise<void> {
  await publishSkill(storage, config, { scope: 'user', owner, publisher: `${owner}@${N}`, visibility: 'public',
    files: new Map([['SKILL.md', skillMd(body)]]) });
}

/** alice links bob's public guide to her agent claude; answers the names used. */
async function linked(): Promise<{ alice: string; bob: string; ref: string }> {
  const id = randomUUID().slice(0, 8);
  const alice = `alice${id}`; const bob = `bob${id}`;
  await account(alice, '2026-01-01T00:00:00.000Z');
  await account(bob, '2026-01-01T00:00:00.000Z');
  await publishGuide(bob, 'Text bob wrote.');
  const ref = `user:${bob}/guide`;
  await linkSkillToAgent(storage, config, alice, 'claude', ref, `claude#${alice}@${N}`);
  return { alice, bob, ref };
}

/** bob's account is erased and a new account registers the name later, publishing its own guide. */
async function nameTakenOver(bob: string): Promise<void> {
  await storage.deleteOwner(bob);
  // A few milliseconds apart, so the new account is registered after the link and before a new link.
  await new Promise(r => setTimeout(r, 5));
  await account(bob, new Date().toISOString());
  await new Promise(r => setTimeout(r, 5));
  await publishGuide(bob, 'Text a stranger wrote.');
}

const texts = (skills: Array<{ fileContents: Record<string, string> }>) => skills.map(s => s.fileContents['SKILL.md'] ?? '');

describe('an agent\'s link to another account\'s skill, after the name changed hands', () => {
  it('use kept: the link works while the same account holds the name', async () => {
    const { alice, ref } = await linked();
    const { skills, unresolved } = await resolveAgentSkills(storage, config, alice, 'claude', { accessor: { ownerName: alice } });
    expect(unresolved).toEqual([]);
    expect(texts(skills).join('')).toContain('Text bob wrote.');
    const listed = await listedSkills(storage, config, { ownerName: alice }, { agentName: 'claude', canList: true });
    expect(listed.map(s => s.ref)).toContain(ref);
  });

  it('the new holder\'s text is not resolved for the agent, and the link is reported', async () => {
    const { alice, bob, ref } = await linked();
    await nameTakenOver(bob);
    const { skills, unresolved } = await resolveAgentSkills(storage, config, alice, 'claude', { accessor: { ownerName: alice } });
    expect(texts(skills).join('')).not.toContain('Text a stranger wrote.');
    expect(unresolved.map(u => u.ref)).toEqual([ref]);
    expect(unresolved[0].error).toContain('OWNER_CHANGED');
  });

  it('skills/list leaves the link out once the name changed hands', async () => {
    const { alice, bob, ref } = await linked();
    await nameTakenOver(bob);
    const listed = await listedSkills(storage, config, { ownerName: alice }, { agentName: 'claude', canList: true });
    expect(listed.map(s => s.ref)).not.toContain(ref);
  });

  it('use kept: linking the skill again accepts the new holder, and the link record is read back', async () => {
    const { alice, bob, ref } = await linked();
    await nameTakenOver(bob);
    const before = (await getAgentSkillLinks(storage, config, alice, 'claude'))[0].linkedAt;
    await linkSkillToAgent(storage, config, alice, 'claude', ref, `${alice}@${N}`);
    const links = await getAgentSkillLinks(storage, config, alice, 'claude');
    expect(links.map(l => l.ref)).toEqual([ref]);
    expect(links[0].linkedAt > before).toBe(true);
    const { skills, unresolved } = await resolveAgentSkills(storage, config, alice, 'claude', { accessor: { ownerName: alice } });
    expect(unresolved).toEqual([]);
    expect(texts(skills).join('')).toContain('Text a stranger wrote.');
  });
});
