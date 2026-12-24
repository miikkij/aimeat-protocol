/**
 * @file test/unit/prover-fv6-page-twice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Federation page (federation-tab.settlements.js) when a later difference names a part of what an earlier one
 *   named: two uses are not known at the home, and the home learns of one of them. Expected (openapi.yaml,
 *   `work_settlements`: `unstated` is how many uses of a difference are in no statement now and in no newer row): the page
 *   does not count the use of the newer difference a second time in the earlier one.
 */
import { it, expect, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());
vi.mock('/js/i18n.js', () => ({ t: (key: string, params?: unknown) => `${key} ${JSON.stringify(params ?? {})}`, getLocale: () => 'en' }));
vi.mock('../../public/views/admin/shared.js', () => ({ dt: (x: string) => x, day: (x: string) => x, num: (x: number) => String(x) }));

import type { UsageCallRecord } from '../../src/storage/interface.js';
import { listWorkSettlements, runWorkSettlement } from '../../src/services/federation/work/settlement.js';
import { closeServers, link, makeServer, type Server } from './federation-work-pair.js';

const DAY = 86_400_000;
const END = 20_460;
afterAll(async () => { vi.useRealTimers(); await closeServers(); });

const textOf = (v: unknown): string => {
  if (v == null || typeof v === 'boolean') return '';
  if (Array.isArray(v)) return v.map(textOf).join('\n');
  if (typeof v === 'object') return textOf((v as { props?: { children?: unknown } }).props?.children);
  return String(v);
};

it('two uses in no statement are two on the page, not three', async () => {
  const { WorkSettlements } = await import('../../public/views/admin/federation-tab.settlements.js' as string) as { WorkSettlements: (p: unknown) => unknown };
  const home = await makeServer(`aimeat-unit-pt-a-${process.pid}`);
  const other = await makeServer(`aimeat-unit-pt-b-${process.pid}`);
  link(home, other);
  vi.useFakeTimers({ toFake: ['Date'] });
  const row = (here: Server, there: Server, id: string, day: number) => here.storage.appendUsageCall([{
    id: `${id}-${here.nodeId}`, ts: new Date(day * DAY).toISOString(), ownerGhii: `alice@${here.nodeId}`, actorGaii: `alice@${here.nodeId}`,
    actorKind: 'owner', surface: 'federation', coordinate: `money:x@${there.nodeId}`, appId: '', counterpartyGhii: '', outcome: 'ok',
    reason: '', durationMs: 0, answerChars: 0, chargedUnits: 1000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '',
    meta: { tracking_code: id, direction: here === home ? 'out' : 'in' },
  } as UsageCallRecord]);
  const night = async (day: number) => {
    vi.setSystemTime(day * DAY + (2 * 60 + 35) * 60_000);
    await runWorkSettlement(home.deps, Date.now());
    await runWorkSettlement(other.deps, Date.now());
  };
  await night(END - 29);
  await row(home, other, 'c-0', END - 7); await row(other, home, 'c-0', END - 7);
  await row(other, home, 'c-1', END - 5);
  await row(other, home, 'c-2', END - 4);
  await night(END);
  // The home learns of c-1 from its receipt. c-2 is still missing there, so the period waits.
  await row(home, other, 'c-1', END - 5);
  await night(END + 1);
  const list = await listWorkSettlements(other.storage, undefined, 30);
  expect(list.settlements).toEqual([]);
  expect(list.mismatches.map(m => m.unstated), 'the list counts each use once').toEqual([1, 1]);
  const page = textOf(WorkSettlements({ overview: { work_settlements: list } }));
  const counted = [...page.matchAll(/differedPart (\{.*\})/g)].map(m => JSON.parse(m[1]!) as { n: string; codes: string });
  expect(counted.map(c => Number(c.n)).reduce((a, b) => a + b, 0), JSON.stringify(counted)).toBe(2);
}, 60_000);
