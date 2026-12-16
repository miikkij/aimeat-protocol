/**
 * @file test/unit/skill-agent-links-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two skill links (or a link and an unlink) on one agent at the same moment keep both
 *   changes (security review portion 16, lead on services/skill/agent-links.ts). The links record
 *   `agents.<name>.skills` was read, changed and written back without its version, so the second
 *   writer wrote over the first one's link. Real storage: SQLite in memory, and PostgreSQL when
 *   DATABASE_URL is set; the service functions REST and MCP call.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-agent-links-concurrent.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline): a
 *     private skill is visibility 'owner'; 'private' is no skill visibility and was stored as an audience.
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 16).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishSkill } from '../../src/services/skills.js';
import { getAgentSkillLinks, linkSkillToAgent, unlinkSkillFromAgent } from '../../src/services/skill/agent-links.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('skill-agent-links-concurrent');
const PG_URL = process.env.DATABASE_URL ?? '';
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

interface Provider { name: 'sqlite' | 'postgres-kysely'; storage: Storage }
const provs: Provider[] = [];
const config: AimeatConfig = { ...loadConfig().config, nodeId: N };

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: new SqliteStorage(':memory:') as unknown as Storage });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => unknown }).close?.();
});

/** A fresh owner (alice-<id>) with three private skills, so the providers and the tests share nothing. */
async function owner(storage: Storage): Promise<{ name: string; gaii: string; refs: string[] }> {
  const name = `alice${randomUUID().slice(0, 8)}`;
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
  const refs: string[] = [];
  for (const skill of ['notes-one', 'notes-two', 'notes-three']) {
    await publishSkill(storage, config, { scope: 'user', owner: name, publisher: `${name}@${N}`, visibility: 'owner',
      files: new Map([['SKILL.md', skillMd(skill)]]) });
    refs.push(`user:${name}/${skill}`);
  }
  return { name, gaii: `claude#${name}@${N}`, refs };
}

describe.each(['sqlite', 'postgres-kysely'] as const)('skill links on one agent, written at the same moment (%s)', (which) => {
  const storageOf = () => provs.find(p => p.name === which)?.storage;
  const linked = async (storage: Storage, name: string) => (await getAgentSkillLinks(storage, config, name, 'claude')).map(l => l.ref).sort();

  it('control: one after the other, both links stay', async ({ skip }) => {
    const storage = storageOf();
    if (!storage) return skip();
    const o = await owner(storage);
    await linkSkillToAgent(storage, config, o.name, 'claude', o.refs[0], o.gaii);
    await linkSkillToAgent(storage, config, o.name, 'claude', o.refs[1], o.gaii);
    expect(await linked(storage, o.name)).toEqual([o.refs[0], o.refs[1]].sort());
  });

  it('two links at the same moment: both stay', async ({ skip }) => {
    const storage = storageOf();
    if (!storage) return skip();
    const o = await owner(storage);
    await Promise.all([
      linkSkillToAgent(storage, config, o.name, 'claude', o.refs[0], o.gaii),
      linkSkillToAgent(storage, config, o.name, 'claude', o.refs[1], o.gaii),
    ]);
    expect(await linked(storage, o.name)).toEqual([o.refs[0], o.refs[1]].sort());
  });

  it('a link and an unlink of another skill at the same moment: the new link stays and the other goes', async ({ skip }) => {
    const storage = storageOf();
    if (!storage) return skip();
    const o = await owner(storage);
    await linkSkillToAgent(storage, config, o.name, 'claude', o.refs[0], o.gaii);
    await Promise.all([
      linkSkillToAgent(storage, config, o.name, 'claude', o.refs[2], o.gaii),
      unlinkSkillFromAgent(storage, config, o.name, 'claude', o.refs[0]),
    ]);
    expect(await linked(storage, o.name)).toEqual([o.refs[2]]);
  });
});
