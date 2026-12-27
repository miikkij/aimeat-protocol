/**
 * @file test/unit/skill-registry-window.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The skills registry's cross-owner reads see every row, however many rows sort before
 *   the one they look for. They used to read the first 2000 rows under a key prefix
 *   (`listAcrossOwners`, `listAllMemory({ prefix, limit: 2000 })`, ordered by key, owner) and filter
 *   in JavaScript, so a skill whose key sorted after the 2000th row was cut without a word: on a node
 *   with more `skills.*` rows than that, an app's bound skill whose name sorted late was not listed,
 *   and the publish gate refused the app's update for a missing bound skill (APP_OWES_ITEMS).
 *
 *   Each case seeds more than 2000 rows that sort BEFORE the skill under test, then asks:
 *   - listSkillsByBinding and owedMissing find a user skill bound to the app;
 *   - listSkills (workspace scope) and listSkillLibrary find a workspace skill;
 *   - deleteSkill (workspace scope) removes every file row of a skill that holds more than 2000;
 *   - the key-shape read takes `infix` and `valueEquals` in SQL, on both providers.
 *
 *   A run without DATABASE_URL checks SQLite only.
 * @structure provs · seedFiller · cases
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-registry-window.test.ts
 * @version-history
 *   2026-12-03 — Initial (incident: bound skills past the first 2000 skills.* rows are invisible).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, MemoryRecord, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishSkill, listSkillsByBinding, listSkills, listSkillLibrary, deleteSkill } from '../../src/services/skills.js';
import { owedMissing } from '../../src/services/app/internal/owed-gate.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const SQLITE_PATH = `./test/.skill-registry-window-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
requirePostgresWhenAsked('skill-registry-window');

const NODE = 'node-test';
const config = { nodeId: NODE } as unknown as AimeatConfig;
/** More rows than the old window held. */
const FILLER = 2100;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);
const OWNER = `alice${RUN}`;
const GHII = `${OWNER}@${NODE}`;
const FILLER_GHII = `filler${RUN}@${NODE}`;
const ORG = `org-${RUN}`;
const WS = `ws-${RUN}`;
const APP = 'late.html';
/** Sorts after every filler row: `skills.zz…` > `skills.aa…`, `…skills.zz…` > `…skills.aa…`. */
const LATE = `zz-late-${RUN}`;
const WS_LATE = `zz-ws-late-${RUN}`;
const stamp = new Date().toISOString();

const skillMd = (name: string, binding?: string) => `---
name: ${name}
description: How to use the late app with your own AI. Use when the person works in the late app.
${binding ? `metadata:\n  binding: "${binding}"\n` : ''}---

# Late app

Read the app's records and write them back.
`;

function row(ownerGaii: string, key: string, value: unknown, visibility: MemoryRecord['visibility'] = 'private'): MemoryRecord {
  return { key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp };
}

/** `count` rows under `prefix`, each key sorting before anything named `zz…`. */
async function seedFiller(s: Storage, ownerGaii: string, prefix: (i: number) => string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) await s.setMemory(row(ownerGaii, prefix(i), `filler ${i}`));
}

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[skill-registry-window] providers checked: ${provs.map(p => p.name).join(', ')}`);
  for (const { storage: s } of provs) {
    await s.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
    await s.createGHII({ username: OWNER, nodeId: NODE, ghii: GHII, displayName: OWNER, ownerName: OWNER, verificationLevel: 0, totpEnabled: false, createdAt: stamp, updatedAt: stamp } as never);
    await s.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: GHII, createdBy: GHII, owners: [GHII],
      admins: [GHII], members: [GHII], agentGaiis: [], boardId: `b-${RUN}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: stamp, updatedAt: stamp,
    } as OrganismRecord);
    await s.createMembership({ id: `m-${RUN}`, organismId: ORG, ghii: OWNER, role: 'creator', status: 'active', joinedAt: stamp } as OrganismMembershipRecord);
    // The workspace's own manifest: its key ends in `.manifest` too, and is not a skill.
    await s.setMemory(row(GHII, `organism.${ORG}.w.${WS}.meta.manifest`, { name: 'Workspace', objectTypes: [] }));
    // Another account's skill file rows, all sorting before `skills.zz…`.
    await seedFiller(s, FILLER_GHII, i => `skills.aa-${RUN}-${String(i).padStart(5, '0')}.files.SKILL.md`, FILLER);
    // The workspace's rows: other skills' files, sorting before `…skills.zz…` and before `…w.<ws>.skills.`.
    await seedFiller(s, GHII, i => `organism.${ORG}.w.${WS}.skills.aa-${String(i).padStart(5, '0')}.files.SKILL.md`, FILLER);
    await publishSkill(s, config, { scope: 'user', owner: OWNER, publisher: GHII, visibility: 'public',
      files: new Map([['SKILL.md', skillMd(LATE, `app:${OWNER}/${APP}`)]]) });
    await publishSkill(s, config, { scope: 'workspace', owner: OWNER, publisher: GHII, organismId: ORG, workspaceId: WS,
      accessor: { ownerName: OWNER }, files: new Map([['SKILL.md', skillMd(WS_LATE)]]) });
  }
}, 300_000);

afterAll(async () => {
  for (const { storage: s } of provs) {
    for (const prefix of [`skills.aa-${RUN}-`, `skills.${LATE}.`, `organism.${ORG}.`]) {
      for (const r of await s.listMemoryKeysByPrefix(prefix)) await s.deleteMemory(r.ownerGaii, r.key);
    }
    await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
}, 300_000);

describe('skill registry reads see every row past the old 2000-row window', () => {
  it('listSkillsByBinding finds a bound user skill whose key sorts after 2000 other skills rows', async () => {
    for (const { name, storage: s } of provs) {
      const refs = (await listSkillsByBinding(s, config, `app:${OWNER}/${APP}`, { ownerName: OWNER })).map(x => x.ref);
      expect({ provider: name, refs }).toEqual({ provider: name, refs: [`user:${OWNER}/${LATE}`] });
      // A signed-out reader sees the public skill too (the WebMCP listing and the AI-use mark).
      expect((await listSkillsByBinding(s, config, `app:${OWNER}/${APP}`, { ownerName: null })).map(x => x.ref)).toEqual([`user:${OWNER}/${LATE}`]);
    }
  });

  it('the publish gate does not ask for a bound skill the app has', async () => {
    for (const { name, storage: s } of provs) {
      const missing = await owedMissing(s, config, {
        ownerName: OWNER, ownerGhii: GHII, filename: APP, html: '<!doctype html><title>Late</title>', hasDesignSpec: true, hasDataModel: false, lacksDataModel: false, roadmapLine: 'x',
      });
      expect({ provider: name, items: missing.map(m => m.item).filter(i => i === 'bound_skill') }).toEqual({ provider: name, items: [] });
    }
  });

  it('listSkills (workspace) and listSkillLibrary find a workspace skill past 2000 rows of the workspace', async () => {
    for (const { name, storage: s } of provs) {
      const inWs = (await listSkills(s, config, 'workspace', { ownerName: OWNER }, undefined, { org: ORG, ws: WS })).map(x => x.ref);
      expect({ provider: name, inWs }).toEqual({ provider: name, inWs: [`ws:${ORG}/${WS}/${WS_LATE}`] });
      const library = (await listSkillLibrary(s, config, { ownerName: OWNER })).workspace.map(x => x.ref);
      expect({ provider: name, library }).toEqual({ provider: name, library: [`ws:${ORG}/${WS}/${WS_LATE}`] });
    }
  });

  it('deleteSkill (workspace) removes every file row of a skill that holds more than 2000', async () => {
    for (const { name, storage: s } of provs) {
      const doomed = `bulky-${RUN}`;
      await publishSkill(s, config, { scope: 'workspace', owner: OWNER, publisher: GHII, organismId: ORG, workspaceId: WS,
        accessor: { ownerName: OWNER }, files: new Map([['SKILL.md', skillMd(doomed)]]) });
      await seedFiller(s, GHII, i => `organism.${ORG}.w.${WS}.skills.${doomed}.files.references/r${String(i).padStart(5, '0')}.md`, FILLER);
      expect(await deleteSkill(s, config, 'workspace', doomed, { org: ORG, ws: WS, accessor: { ownerName: OWNER } })).toBe(true);
      const left = await s.listMemoryKeysByPrefix(`organism.${ORG}.w.${WS}.skills.${doomed}.`);
      expect({ provider: name, left: left.length }).toEqual({ provider: name, left: 0 });
    }
  }, 300_000);

  it('the key-shape read filters by infix and by a value field in SQL', async () => {
    for (const { name, storage: s } of provs) {
      const shaped = await s.listAllMemoryByKeyShape(`organism.${ORG}.w.`, '.manifest', { infix: '.skills.' });
      expect({ provider: name, keys: shaped.map(r => r.key) }).toEqual({ provider: name, keys: [`organism.${ORG}.w.${WS}.skills.${WS_LATE}.manifest`] });
      const bound = await s.listAllMemoryByKeyShape('skills.', '.manifest', { valueEquals: { field: 'binding', value: `app:${OWNER}/${APP}` } });
      expect({ provider: name, keys: bound.map(r => [r.ownerGaii, r.key]) }).toEqual({ provider: name, keys: [[GHII, `skills.${LATE}.manifest`]] });
      await expect(s.listAllMemoryByKeyShape('skills.', '.manifest', { valueEquals: { field: "binding') OR 1=1 --", value: 'x' } })).rejects.toThrow();
    }
  });
});
