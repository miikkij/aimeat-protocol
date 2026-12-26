/**
 * @file test/unit/workspace-publish-named-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A single publish that names the version it was made on is stored only over that version, in
 *   every space (services/workspace/operations/gate.ts publishDraft). The batch held a named version
 *   everywhere; the single publish held it only in a space whose manifest demands one, and stored over a
 *   newer version in every other space.
 *
 *   Beside each refusal stands the ordinary use: the current version, no version, and the same words again.
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-publish-named-version.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, decision U4-12).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { now, NODE, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, OrganismRecord } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import { writeWorkspaceRecord } from '../../src/services/workspace/write.js';

requirePostgresWhenAsked('workspace-publish-named-version');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, contentRiskMode: 'off', contentClassMode: 'off', classificationMode: 'off', workspaceMaxVersions: 0 } as AimeatConfig;
const WS = 'ws-notes';
const text = (words: string) => ({ id: 'n1', text: words });
const stale = (current: number) => ({
  ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_version_mismatch', params: { instance: 'n1', current_version: current } }],
});

describe.each(names)('a single publish that names a version: %s', which => {
  let s: TestStorage;
  let p: People;
  let org: string;
  const keyOf = (space: string) => `organism.${org}.w.${WS}.${space}.n1`;
  const put = (ownerGaii: string, key: string, value: unknown) => s.setMemory({
    key, ownerGaii, value, visibility: 'members' as MemoryRecord['visibility'], tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
  });
  const draft = (space: string, words: string) =>
    writeWorkspaceRecord({ storage: s, config }, { key: `${keyOf(space)}.draft`, value: text(words), owner: p.aliceGhii });
  const wordsAt = async (key: string) => (await s.listAllMemory({ prefix: key, limit: 50 })).items.filter(r => r.key === key).map(r => (r.value as { text: string }).text);
  const publish = (space: string, expected?: number | null) =>
    createOrganismGate(config, s).publishDraft(org, WS, space, 'n1', p.aliceGhii, expected);
  /** Published twice, so the record is at version 2, and a third text waits as a draft. */
  const atTwo = async (space: string) => {
    for (const words of ['first', 'second']) { await draft(space, words); expect(await publish(space)).toMatchObject({ ok: true }); }
    await draft(space, 'third');
  };

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    org = randomUUID();
    await s.createOrganism({
      id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice], admins: [],
      members: [p.alice], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    await s.createMembership({ id: `m-${randomUUID()}`, organismId: org, ghii: p.alice, role: 'creator', status: 'active', joinedAt: now() });
    await put(p.aliceGhii, `organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdAt: now(), createdBy: p.alice }] });
    await put(p.aliceGhii, `organism.${org}.w.${WS}.meta.manifest`, { manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [
      { name: 'notes', namespace: 'notes' }, { name: 'queue', namespace: 'queue', versioned: false },
    ] });
  });

  // A space that keeps no history answers version 1 for every publish; the version a reader sees counts on.
  it.each(['notes', 'queue'])('an older version is refused, the published text and the draft stay (%s)', async (space) => {
    await atTwo(space);
    expect(await publish(space, 1)).toMatchObject(stale(2));
    expect(await wordsAt(`${keyOf(space)}.latest`)).toEqual(['second']);
    expect(await wordsAt(`${keyOf(space)}.draft`)).toEqual(['third']);
    // The version the reader sees publishes the same draft.
    expect(await publish(space, 2)).toMatchObject({ ok: true });
    expect(await wordsAt(`${keyOf(space)}.latest`)).toEqual(['third']);
    expect(await wordsAt(`${keyOf(space)}.draft`)).toEqual([]);
  });

  it('0 says that the record is new: refused over a published one, stored for a new one', async () => {
    await draft('notes', 'first');
    expect(await publish('notes', 0)).toEqual({ ok: true, version: 1 });
    await draft('notes', 'second');
    expect(await publish('notes', 0)).toMatchObject(stale(1));
    expect(await wordsAt(`${keyOf('notes')}.latest`)).toEqual(['first']);
  });

  it('a version of a record that is not published is refused', async () => {
    await draft('notes', 'first');
    expect(await publish('notes', 3)).toMatchObject(stale(0));
    expect(await wordsAt(`${keyOf('notes')}.latest`)).toEqual([]);
    expect(await wordsAt(`${keyOf('notes')}.draft`)).toEqual(['first']);
  });

  it.each([undefined, null])('no version named (%s) publishes over any version, as before', async (none) => {
    await atTwo('notes');
    expect(await publish('notes', none)).toEqual({ ok: true, version: 3 });
    expect(await wordsAt(`${keyOf('notes')}.latest`)).toEqual(['third']);
  });

  it('the words that are published already are no conflict, whatever version is named', async () => {
    await atTwo('notes');
    await draft('notes', 'second');
    expect(await publish('notes', 1)).toEqual({ ok: true, version: 2, skipped: true });
    expect(await wordsAt(`${keyOf('notes')}.draft`)).toEqual([]);
  });
});
