/**
 * @file test/unit/compliance-own-check.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The check of what the law still asks of an account's own apps: what the compliance
 *   records say goes to the owner and to an agent with the permission to read them, a part that could
 *   not be read is said, and one app that cannot be checked does not stop the list.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-own-check.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { complianceStore, ghii, NODE, personalRow, type ComplianceStore } from './compliance-apps-fixture.js';
import { readAppComplianceOp, readOwnComplianceOp } from '../../src/services/app/compliance-ops.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import type { Storage } from '../../src/storage/interface.js';

const SUBJECT = 'erin the customer';
let s: ComplianceStore;
const ref = { owner: 'bob', filename: 'mine.html' };
const inPerson = { sub: 'bob', owner: 'bob', roles: ['owner'] };
const agent = (...scopes: string[]) => ({ sub: `scout#${ghii('bob')}`, owner: 'bob', roles: ['agent'], scopes });

beforeAll(async () => {
  s = await complianceStore();
  await s.person('bob');
  await s.app('bob', 'mine.html', { map: { held: [personalRow('orders.v1')] } });
  await s.app('bob', 'other.html');
  await writeDoc(s.storage, NODE, 'requests', { kind: 'app', ownerName: 'bob', app: 'mine.html' }, {
    items: [{ id: 'r1', kind: 'access', subject: SUBJECT, receivedAt: '2026-01-01T00:00:00Z', status: 'open' }],
  } as never, ghii('bob'));
});

const read = async (caller: unknown, storage: Storage = s.storage) => {
  const r = await readAppComplianceOp(storage, s.config, caller as never, ref) as unknown as { ok: boolean; data?: Record<string, any>; body?: Record<string, any> };
  expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
  return (r.data ?? r) as Record<string, any>;
};
const list = async (caller: unknown, storage: Storage = s.storage) => {
  const r = await readOwnComplianceOp(storage, s.config, caller as never, { full: true }) as unknown as { ok: boolean; data?: Record<string, any> };
  expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
  return (r.data ?? r) as Record<string, any>;
};
const without = (method: string, when: (args: unknown[]) => boolean): Storage => new Proxy(s.storage, { get(t, k) {
  const v = Reflect.get(t, k) as unknown;
  if (typeof v !== 'function') return v;
  return (...a: unknown[]) => { if (k === method && when(a)) throw new Error('the store does not answer'); return (v as (...x: unknown[]) => unknown).apply(t, a); };
} }) as Storage;

describe('what the compliance records say (F-e0c20c7be6)', () => {
  it('is not in the answer of an agent without compliance:read, which still sees that something is open', async () => {
    for (const answer of [await read(agent('app:write')), await list(agent('app:write'))]) expect(JSON.stringify(answer)).not.toContain(SUBJECT);
    const m = (await read(agent('app:write'))).matters.find((x: { id: string }) => x.id === 'requests');
    expect(m).toMatchObject({ level: 'must', needs: 'compliance:read', facts: { count: 1 } });
    expect(m.fix).toBeTruthy();
  });

  it('is in the answer of the owner, and of an agent that holds the permission', async () => {
    expect(JSON.stringify(await read(inPerson))).toContain(SUBJECT);
    const byAgent = await read(agent('app:write', 'compliance:read'));
    expect(JSON.stringify(byAgent)).toContain(SUBJECT);
    expect(byAgent.matters.find((x: { id: string }) => x.id === 'requests')).not.toHaveProperty('needs');
  });
});

describe('a check that could not read everything', () => {
  it('says so, and the prompt names the app (F-7e88f1e0c8)', async () => {
    const answer = await read(inPerson, without('getMemory', a => String(a[1]).includes('requests')));
    expect(answer.unread).toEqual(['gaps']);
    expect(answer.prompt).toContain('could not read every record of: bob/mine.html');
    expect(await read(inPerson)).not.toHaveProperty('unread');
  });

  it('of one app leaves the other apps in the list (F-0a949213ed)', async () => {
    const answer = await list(inPerson, without('getMemory', a => String(a[1]).endsWith('mine.datamap')));
    expect(answer.unread).toEqual([expect.objectContaining({ app: 'bob/mine.html' })]);
    expect(answer.apps.map((a: { app: string }) => a.app)).toContain('bob/other.html');
  });
});
