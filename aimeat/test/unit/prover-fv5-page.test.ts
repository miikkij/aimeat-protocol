/**
 * @file test/unit/prover-fv5-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Federation page (federation-tab.settlements.js) with money that a difference names. Expected (settlement.ts
 *   MONEY: each server shows its operator the money rows no statement has; the page's own rule: money uses that no
 *   statement has need the operator, so each such row is shown): a use that is left out of `not_stated` because a listed
 *   difference names it is on the page through that difference.
 */
import { it, expect, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());
vi.mock('/js/i18n.js', () => ({ t: (key: string, params?: unknown) => `${key} ${JSON.stringify(params ?? {})}`, getLocale: () => 'en' }));
vi.mock('../../public/views/admin/shared.js', () => ({ dt: (x: string) => x, day: (x: string) => x, num: (x: number) => String(x) }));

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, person, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
const END = 20_460;
afterAll(async () => { vi.useRealTimers(); await closeServers(); });

const textOf = (v: unknown): string => {
  if (v == null || typeof v === 'boolean') return '';
  if (Array.isArray(v)) return v.map(textOf).join('\n');
  if (typeof v === 'object') return textOf((v as { props?: { children?: unknown } }).props?.children);
  return String(v);
};

it('a use that an earlier difference names is on the page after a later difference', async () => {
  const { WorkSettlements } = await import('../../public/views/admin/federation-tab.settlements.js' as string) as { WorkSettlements: (p: unknown) => unknown };
  const home = await makeServer(`aimeat-unit-pg-a-${process.pid}`);
  const other = await makeServer(`aimeat-unit-pg-b-${process.pid}`);
  link(home, other);
  vi.useFakeTimers({ toFake: ['Date'] });
  const row = (here: Server, there: Server, id: string, day: number, owner = 'alice') => here.storage.appendUsageCall([{
    id: `${id}-${here.nodeId}`, ts: new Date(day * DAY).toISOString(), ownerGhii: `${owner}@${here.nodeId}`, actorGaii: `${owner}@${here.nodeId}`,
    actorKind: 'owner', surface: 'federation', coordinate: `money:x@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
    reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
    meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
  } as UsageCallRecord]);
  const night = async (day: number) => {
    vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000);
    await runWorkSettlement(home.deps, Date.now());
    await runWorkSettlement(other.deps, Date.now());
  };
  const page = async () => textOf(WorkSettlements({ overview: { work_settlements: await listWorkSettlements(other.storage, undefined, 30) } }));
  await person(home, 'bob');
  await night(END - 29);
  await row(other, home, 'c-1', END - 5);
  await row(home, other, 'c-2', END - 6, 'bob');
  await night(END);
  expect(await page()).toContain('c-1');
  await eraseOwner(home.storage, home.nodeId, 'bob', home.config);
  await row(home, other, 'c-3', END + 15);
  for (let d = 1; d <= 30; d++) await night(END + d);
  expect((await listWorkSettlements(other.storage)).settlements).toEqual([]);
  expect(await page(), 'neither the earlier difference nor a not_stated row tells of c-1').toMatch(/c-1|notStated/);
}, 60_000);
