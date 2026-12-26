/**
 * @file src/services/portfolio/memory-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish gate for the welcome page's switch when it is written through a memory
 *   door (POST, PUT, PATCH /v1/memory, aimeat_memory_write, the batch doors) instead of
 *   PUT /v1/portfolio/config (secaudit2026oct26, services/portfolio/config.ts:portfolio.config:
 *   unreserved-key-bypasses-publish-gate).
 *
 *   WHY. The switch is the ordinary memory record `portfolio.config`, and the page is served by what
 *   the owner's records of it say together (config.ts configInForce). With the node's publish gate on, PUT /v1/portfolio/config files a
 *   one-press request before an agent (or an app, under 'agents-and-apps') switches the page on or
 *   opens it to anyone (services/portfolio/publish-gate.ts). The same change written as a memory record
 *   asked nothing, so an agent without publish:public made the page public by writing its own copy.
 *
 *   WHAT IT DOES. The same decision as the portfolio route, measured on the page as it is served: a
 *   write by a caller the gate asks about that would make the served page public when it was not
 *   stores everything but that one change, and the door files the same request
 *   (filePortfolioAsk), which the owner allows with one press and the applier makes as the owner.
 *   With the gate off (the default), for the owner in person, and for a write that does not make the
 *   served page public, nothing changes.
 * @structure PortfolioMemoryGate · portfolioMemoryWriteGate
 * @usage
 *   const gate = await portfolioMemoryWriteGate(ctx, writer, key, value);
 *   if (gate.kind === 'refused') refuse(gate); if (gate.kind === 'ask') { store gate.value; then filePortfolioAsk(ctx, gate.ownerName, gate) }
 * @version-history
 *   2026-12-26 — The request names the switch of the record this write stores, the one the applier now
 *     reads (config.ts heldPortfolioConfig; security review portion 64).
 *   2026-12-26 — Measured on the settings in force (config.ts configInForce), as the page is served now;
 *     the write counts as the newest record, which it is once it is stored (security review U9).
 *   2026-10-27 — Initial (secaudit2026oct26).
 */
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { memoryWriterAsk, type MemoryPublishWriter } from '../memory/publish-gate.js';
import { PORTFOLIO_CONFIG_KEY, configInForce, portfolioReadGaiis, type PortfolioConfigRow } from './config.js';
import { pageAccessOf } from '../page/access.js';
import type { PortfolioChange } from './publish-gate.js';
import type { PublishRequester, PublishStoreCtx } from '../publish-requests/store.js';

type Config = Record<string, unknown>;

export type PortfolioMemoryGate =
  | { kind: 'go' }
  | { kind: 'refused'; status: number; code: string; message: string }
  | { kind: 'ask'; value: Config; ownerName: string; requester: PublishRequester; change: PortfolioChange };

const asConfig = (v: unknown): Config | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Config : null);

const isPublic = (c: Config | null): boolean => !!c?.enabled && pageAccessOf(c.access) === 'anyone';

/**
 * Does this memory write of the welcome page's switch make the served page public, and may this
 * writer do that alone? `value` is the whole record the write stores (a merge door passes the merged
 * value). Never touches storage beyond reading the owner's portfolio records.
 */
export async function portfolioMemoryWriteGate(
  ctx: PublishStoreCtx, writer: MemoryPublishWriter, key: string, value: unknown,
): Promise<PortfolioMemoryGate> {
  if (key !== PORTFOLIO_CONFIG_KEY) return { kind: 'go' };
  const config = asConfig(value);
  if (!config) return { kind: 'go' };
  // The cheap question first: with the gate off, or for a writer the gate allows, nothing is read.
  const ask = memoryWriterAsk(ctx, writer);
  if (ask.kind === 'allowed') return { kind: 'go' };

  const ownerName = localAccountName(ownerGhiiOf(writer.targetGaii));
  const order = await portfolioReadGaiis(ctx.storage, ownerName, ctx.config.nodeId);
  // A namespace the page is not served from (an ecosystem app's own) changes nothing.
  if (!order.includes(writer.targetGaii)) return { kind: 'go' };
  const rows = new Map<string, PortfolioConfigRow>(
    (await ctx.storage.getMemoryForOwners(order, PORTFOLIO_CONFIG_KEY)).map((r) => [r.ownerGaii, r]));
  const before = configInForce(order.map((g) => rows.get(g)));
  // The settings once `value` is stored: this write is then the newest record of all.
  const others = order.filter((g) => g !== writer.targetGaii).map((g) => rows.get(g));
  const withWrite = (written: Config): Config | null =>
    configInForce([{ value: written, updatedAt: new Date(8.64e15).toISOString() }, ...others]);
  if (isPublic(before) || !isPublic(withWrite(config))) return { kind: 'go' };
  if (ask.kind === 'refused') return ask;

  // Everything but the one change: who may open the page when it is on, else the switch. The field is
  // left out of the record, and when an older record would then answer for it differently, it is stored
  // as it was in force.
  const field = before?.enabled ? 'access' as const : 'enabled' as const;
  const kept: Config = { ...config };
  delete kept[field];
  const was = before?.[field];
  if (withWrite(kept)?.[field] !== was) kept[field] = was ?? null;
  // `from` as the applier reads it once this write is stored (portfolioSwitchState), so the approval
  // finds it unchanged.
  const change: PortfolioChange = field === 'access'
    ? { field, from: typeof was === 'string' ? was : null, to: 'anyone' }
    : { field, from: was === false ? false : null, to: true };
  return { kind: 'ask', value: kept, ownerName, requester: ask.requester, change };
}
