/**
 * @file test/unit/package-team-skill-room.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package install and a team setup publish a skill for the person who runs them. When the
 *   person's live records and their bin hold close to two quotas, the oldest deleted records make room, as
 *   for every other write in person (docs/it-adoption/05-data-protection.md; services/quota/room.ts). An
 *   agent without `memory:purge` ends no deleted record early.
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 10; found by the change-prover).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { publishTeamSkill } from '../../src/services/team/internal/setup.js';
import { createOrganismRecord } from '../../src/services/organism/lifecycle.js';
import type { RoomWriter } from '../../src/services/quota/room.js';

requirePostgresWhenAsked('package-team-skill-room');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const MB = 1024 * 1024;
const PERSON: RoomWriter = { roles: ['owner'], scopes: [] };
const AGENT: RoomWriter = { roles: ['agent'], scopes: ['memory:read', 'memory:write', 'skill:publish'] };

describe.each(names)('a full bin and a skill on %s', (which) => {
  let s: Storage; let config: AimeatConfig; let alice = ''; let bob = ''; let ghii = '';
  const now = () => new Date().toISOString();
  const md = (name: string) => `---\nname: ${name}\ndescription: Use when a test needs a skill.\n---\n${'b'.repeat(60_000)}\n`;
  const put = (key: string, bytes: number) => s.setMemory({ key, ownerGaii: ghii, value: 'x'.repeat(bytes), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });

  beforeEach(async () => {
    s = storageOf(which);
    const tag = randomBytes(3).toString('hex');
    config = { ...loadConfig().config, nodeId: 'skill-room', baseUrl: 'https://node.test', memoryQuotaMb: 1 } as AimeatConfig;
    setThisNodeId('skill-room');
    alice = `alice${tag}`; bob = `bob${tag}`; ghii = `${alice}@skill-room`;
    for (const n of [alice, bob]) await standingAccount(s, n);
  });
  afterEach(() => setThisNodeId(null));

  /** 0.3 MB of live records and 1.65 MB in the bin: under the two quotas, and no room for 60 kB more beside them. */
  async function fullBin(): Promise<void> {
    await put('live', 0.3 * MB);
    for (const i of [1, 2, 3]) { await put(`old.${i}`, 0.55 * MB); await s.deleteMemory(ghii, `old.${i}`, ghii); }
  }
  async function installWithSkill(name: string) {
    const made = await createPackageGroup({ storage: s, config }, { owner: bob }, {
      name, visibility: 'public', status: 'published', category: 'utility', description: 'a fixture', components: [
        { id: 'shop.html', type: 'app', label: 'Shop', dependencies: [], content: '<!doctype html><html><head><title>Shop</title></head><body>shop</body></html>' },
        { id: `skill-${name}`, type: 'skill', label: 'Guide', dependencies: ['shop.html'], content: JSON.stringify({ files: { 'SKILL.md': md(name) } }), meta: { skill: { bindsTo: 'shop.html' } } },
      ] as never,
    });
    if (!made.ok) throw new Error(`${made.code} ${made.message}`);
    return installPackage({ storage: s, config }, { owner: alice, ownerGhii: ghii, sub: alice, roles: ['owner'], scopes: [] }, { groupId: made.package.packageGroupId });
  }

  it('use kept: a package with a skill installs with an empty bin', async () => {
    const out = await installWithSkill('guide-a');
    expect(out.ok, JSON.stringify(out).slice(0, 600)).toBe(true);
  });

  it('the person installs a package that has a skill, and the oldest deleted records make room', async () => {
    await fullBin();
    const out = await installWithSkill('guide-b');
    expect(out.ok, JSON.stringify(out).slice(0, 900)).toBe(true);
    expect((await s.getMemory(ghii, 'live')) !== null).toBe(true);
  });

  async function teamSkill(writer: RoomWriter) {
    const made = await createOrganismRecord({ storage: s, config }, alice, { name: 'Garden', description: 'a fixture', type: 'team', joinPolicy: 'invite_only', visibility: 'private', lang: 'en' });
    if (!made.ok) throw new Error(`${made.code} ${made.message}`);
    await fullBin();
    // The team's guide is a few kB: fill the rest of the room.
    await put('live2', 2 * MB - (await s.getMemoryTotals(ghii)).bytes - 200);
    return publishTeamSkill({ storage: s, config }, { owner: alice, principal: ghii, writer }, {
      orgId: made.organism.id, teamName: 'Garden', lang: 'en',
      ws: { shared: 'ws-a', decisions: 'ws-b', waiting: 'ws-c' }, teamType: 'general',
    });
  }

  it('the person who sets up a team gets its skill, and the oldest deleted records make room', async () => {
    const out = await teamSkill(PERSON);
    expect(out.ok ? 'ok' : out.message).toBe('ok');
  });

  it('an agent without memory:purge ends no deleted record early', async () => {
    const out = await teamSkill(AGENT);
    expect(out.ok).toBe(false);
    expect((await s.getMemoryTotals(ghii)).bytes).toBeGreaterThan(1.9 * MB);
  });
});
