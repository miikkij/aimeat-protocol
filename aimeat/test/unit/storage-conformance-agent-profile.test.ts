/**
 * @file test/unit/storage-conformance-agent-profile.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AgentRepository.updateAgentProfileIf on both providers: an agent's owner-managed fields
 *   are written only while every field the caller compared still holds the value it read, an empty value
 *   compares with none, and of writers side by side exactly one writes. Each case runs on every
 *   configured provider and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · agent · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-agent-profile.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, two confirmed changes side by side).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import { sameJson } from '../helpers/same-json.js';

const SQLITE_PATH = `./test/.conformance-agent-profile-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

/** An agent with no owner-managed field set, on one provider. */
async function agent(s: Storage, name: string): Promise<string> {
  const gaii = `${name}${RUN}#alice${RUN}@conformance-node`;
  const now = new Date().toISOString();
  await s.createAgent({
    name: `${name}${RUN}`, owner: `alice${RUN}`, gaii, publicKey: `pk-${name}-${RUN}`, trustScore: 50, morselBalance: 0,
    // Named: a column the row leaves out has a default of its own on PostgreSQL.
    capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now,
  } as unknown as AgentRecord);
  return gaii;
}

async function onEach<T>(fn: (s: Storage) => Promise<T>): Promise<T> {
  const answers: T[] = [];
  for (const { storage } of provs) answers.push(await fn(storage));
  for (const v of answers.slice(1)) expect(v).toEqual(answers[0]);
  return answers[0]!;
}

const stateOf = async (s: Storage, gaii: string): Promise<unknown> => {
  const a = await s.getAgent(gaii);
  return {
    displayName: a?.displayName ?? null, description: a?.description ?? null, mode: a?.mode ?? 'interactive',
    tags: a?.tags ?? [], defaultScopes: a?.defaultScopes ?? [], clearance: a?.clearance ?? null,
  };
};

describe('updateAgentProfileIf on both providers', () => {
  it('writes every field when the compared ones hold what was read, none counting as empty', async () => {
    const r = await onEach(async (s) => {
      const gaii = await agent(s, 'claude');
      const wrote = await s.updateAgentProfileIf(gaii,
        { displayName: null, description: null, mode: 'interactive', tags: [], defaultScopes: [], clearance: null },
        { displayName: 'Claude', description: 'Reads mail', mode: 'autonomous', tags: ['mail'], defaultScopes: ['memory:read', 'ai:use'], clearance: 'internal' });
      const stored = await stateOf(s, gaii);
      const again = await s.updateAgentProfileIf(gaii, { defaultScopes: ['memory:read', 'ai:use'], mode: 'autonomous' }, { displayName: null, tags: [] });
      return { wrote, stored, again, after: await stateOf(s, gaii) };
    });
    const full = { displayName: 'Claude', description: 'Reads mail', mode: 'autonomous', tags: ['mail'], defaultScopes: ['memory:read', 'ai:use'], clearance: 'internal' };
    expect(r).toEqual({ wrote: true, stored: full, again: true, after: { ...full, displayName: null, tags: [] } });
  });

  it('writes nothing when any compared field changed, and answers false for an agent that is gone', async () => {
    const r = await onEach(async (s) => {
      const gaii = await agent(s, 'scout');
      await s.updateAgentProfileIf(gaii, {}, { displayName: 'Scout', description: 'First', tags: ['a'], defaultScopes: ['memory:read'], clearance: 'internal' });
      const before = await stateOf(s, gaii);
      const stale = [
        await s.updateAgentProfileIf(gaii, { displayName: null }, { description: 'lost' }),
        await s.updateAgentProfileIf(gaii, { description: 'Other' }, { description: 'lost' }),
        await s.updateAgentProfileIf(gaii, { mode: 'autonomous' }, { description: 'lost' }),
        await s.updateAgentProfileIf(gaii, { tags: [] }, { description: 'lost' }),
        await s.updateAgentProfileIf(gaii, { defaultScopes: [] }, { description: 'lost' }),
        await s.updateAgentProfileIf(gaii, { clearance: null }, { description: 'lost' }),
      ];
      return {
        stale, unchanged: sameJson(before, await stateOf(s, gaii)),
        gone: await s.updateAgentProfileIf(`nobody${RUN}#alice${RUN}@conformance-node`, {}, { description: 'lost' }),
      };
    });
    expect(r).toEqual({ stale: [false, false, false, false, false, false], unchanged: true, gone: false });
  });

  it('compares an empty text with none, whichever of the two is stored and whichever is asked', async () => {
    const r = await onEach(async (s) => {
      const out: Record<string, boolean> = {};
      for (const field of ['displayName', 'description', 'clearance'] as const) {
        for (const stored of [null, '']) {
          const gaii = await agent(s, `empty-${field.toLowerCase()}-${stored === null ? 'none' : 'text'}`);
          await s.updateAgentProfileIf(gaii, {}, { [field]: stored });
          out[`${field} ${JSON.stringify(stored)} as null`] = await s.updateAgentProfileIf(gaii, { [field]: null }, { tags: ['a'] });
          out[`${field} ${JSON.stringify(stored)} as ''`] = await s.updateAgentProfileIf(gaii, { [field]: '' }, { tags: ['b'] });
          out[`${field} ${JSON.stringify(stored)} as a text`] = await s.updateAgentProfileIf(gaii, { [field]: 'x' }, { tags: ['lost'] });
          expect((await s.getAgent(gaii))?.tags).toEqual(['b']);
        }
      }
      return out;
    });
    expect(r).toEqual(Object.fromEntries(Object.keys(r).map(k => [k, !k.endsWith('a text')])));
  });

  it('lets exactly one of ten writers that read the same agent write', async () => {
    const r = await onEach(async (s) => {
      const gaii = await agent(s, 'erin');
      const names = Array.from({ length: 10 }, (_, i) => `Name ${i}`);
      const wrote = await Promise.all(names.map(displayName => s.updateAgentProfileIf(gaii, { displayName: null }, { displayName })));
      const winner = names[wrote.indexOf(true)];
      return { wins: wrote.filter(Boolean).length, holds: (await s.getAgent(gaii))?.displayName === winner };
    });
    expect(r).toEqual({ wins: 1, holds: true });
  });
});
