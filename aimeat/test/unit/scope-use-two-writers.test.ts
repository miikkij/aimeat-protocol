/**
 * @file test/unit/scope-use-two-writers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of which permissions an account's `*` agents used (services/scope/use.ts) is one
 *   record per account, written by the flush of every process and by the narrowing of one agent. What one
 *   of them stores stays when another had read the record before it. On the real SQLite store, and on
 *   PostgreSQL when DATABASE_URL is set; the other writer runs inside the first one's read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/scope-use-two-writers.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeEach, onTestFinished } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, type People, type TestStorage } from './erasure-test-kit.js';
import { changeScopeUse, flushScopeUse, noteScopeUse, readScopeUse, SCOPE_USE_KEY } from '../../src/services/scope/use.js';
import { narrowAgent } from '../../src/services/scope/narrowing.js';

requirePostgresWhenAsked('scope-use-two-writers');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('the record of used permissions: %s', (which) => {
  let s: TestStorage;
  let p: People;
  const gaii = (name: string) => `${name}#${p.aliceGhii}`;
  const agent = async (name: string, scopes = ['*']) => {
    await s.createAgent({
      name, owner: p.alice, gaii: gaii(name), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes, createdAt: now(), lastSeen: now(),
    } as never);
  };
  const words = async (name: string) => Object.keys((await readScopeUse(s, p.aliceGhii)).agents[name]?.words ?? {}).sort();
  /** Another process notes a word of an agent: the change its flush makes. */
  const elsewhere = (name: string, word: string) => changeScopeUse(s, p.aliceGhii, (record) => {
    (record.agents[name] ??= { since: now(), words: {} }).words[word] = now();
    return true;
  });
  /** Run `other` once, right after the record has been read `reads` times. */
  const afterRead = (other: () => Promise<unknown>, reads = 1) => {
    const real = s.getMemory.bind(s);
    let left = reads;
    s.getMemory = (async (owner: string, key: string) => {
      const answer = await real(owner, key);
      if (key === SCOPE_USE_KEY && --left === 0) { s.getMemory = real; await other(); }
      return answer;
    }) as typeof s.getMemory;
    onTestFinished(() => { s.getMemory = real; });
  };

  beforeEach(async () => {
    s = await storageOf(which);
    p = await people(s);
    await agent('reader'); await agent('painter');
  });

  it('a flush keeps what another process stored after the flush had read', async () => {
    await elsewhere('reader', 'memory:read');
    noteScopeUse(gaii('reader'), ['messages:send']);
    afterRead(() => elsewhere('painter', 'ai:use'));
    await flushScopeUse(s);
    expect(await words('reader')).toEqual(['memory:read', 'messages:send']);
    expect(await words('painter')).toEqual(['ai:use']);
  });

  it('two first writes of an account both stay', async () => {
    noteScopeUse(gaii('reader'), ['messages:send']);
    afterRead(() => elsewhere('painter', 'ai:use'));
    await flushScopeUse(s);
    expect([await words('reader'), await words('painter')]).toEqual([['messages:send'], ['ai:use']]);
  });

  it('a narrowing takes its own agent out and keeps what another agent used meanwhile', async () => {
    await elsewhere('reader', 'memory:read');
    afterRead(() => elsewhere('painter', 'ai:use'));
    const out = await narrowAgent(s, p.aliceGhii, { gaii: gaii('reader') });
    expect(out.ok).toBe(true);
    expect((await s.getAgent(gaii('reader')))?.defaultScopes).toEqual(['memory:read']);
    expect(await words('painter')).toEqual(['ai:use']);
    expect((await readScopeUse(s, p.aliceGhii)).agents.reader).toBeUndefined();
  });

  it('a flush that meets a narrowing does not start the narrowed agent\'s record again', async () => {
    await elsewhere('reader', 'memory:read');
    noteScopeUse(gaii('reader'), ['messages:send']);
    afterRead(async () => {
      await s.updateAgent(gaii('reader'), { defaultScopes: ['memory:read'] });
      await changeScopeUse(s, p.aliceGhii, (record) => { delete record.agents.reader; return true; });
    });
    await flushScopeUse(s);
    expect((await readScopeUse(s, p.aliceGhii)).agents.reader).toBeUndefined();
  });

  it('an agent without `*` is not recorded, and a word just noted is not written again', async () => {
    await agent('named', ['memory:read']);
    noteScopeUse(gaii('named'), ['memory:read']);
    noteScopeUse(gaii('reader'), ['memory:read']);
    await flushScopeUse(s);
    expect((await readScopeUse(s, p.aliceGhii)).agents.named).toBeUndefined();
    const version = (await s.getMemory(p.aliceGhii, SCOPE_USE_KEY))?.version;
    noteScopeUse(gaii('reader'), ['memory:read']);
    await flushScopeUse(s);
    expect((await s.getMemory(p.aliceGhii, SCOPE_USE_KEY))?.version).toBe(version);
  });
});
