/**
 * @file src/services/app-domains/internal/suspensions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's suspension of a name outlives the name's row. The owner may remove a
 *   suspended address, the app may be deleted, and another account may add the name; whoever adds it
 *   again gets it suspended, until an operator resumes it (security review portion 30, F-b9b1be5f52).
 *
 *   KEPT AS one memory record of the node's system owner: the name, when, and the reason, and never who
 *   suspended it or whose address it was. store.ts removeRow writes the name here before the row goes;
 *   service.ts addDomain reads it; operator.ts resumeDomain takes it off, with or without a row. The
 *   reason was written to the owner of that time, so an account that adds the name later reads a
 *   general sentence, and the operators read the reason in their list (view.ts `kept_suspensions`).
 * @structure KEPT_BY · HeldSuspension · keepSuspension · keptSuspension · listKeptSuspensions · dropSuspension
 * @usage const kept = await keptSuspension(ctx, 'calendar.example.com');
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';

type Ctx = { storage: Storage; config: AimeatConfig };

const SUSPENDED_KEY = 'app-domains.suspended';
const SPEC = 'aimeat.app-domains-suspended/v1';
const systemOwner = (nodeId: string) => `system@${nodeId}`;

/** `suspended.by` of a row whose suspension came back from this record; no principal reads so. */
export const KEPT_BY = 'operator';

export interface HeldSuspension { domain: string; at: string; reason: string }
interface SuspendedRecord { spec: typeof SPEC; domains: HeldSuspension[] }

const parse = (v: unknown): SuspendedRecord => {
  const r = v as SuspendedRecord | null | undefined;
  return r && r.spec === SPEC && Array.isArray(r.domains) ? r : { spec: SPEC, domains: [] };
};

/** Every name whose suspension is kept, oldest first. */
export async function listKeptSuspensions(ctx: Ctx): Promise<HeldSuspension[]> {
  return parse((await ctx.storage.getMemory(systemOwner(ctx.config.nodeId), SUSPENDED_KEY))?.value).domains;
}

export async function keptSuspension(ctx: Ctx, domain: string): Promise<HeldSuspension | null> {
  return (await listKeptSuspensions(ctx)).find(d => d.domain === domain) ?? null;
}

/**
 * Keep the operator's suspension of a name whose row goes. `by` is who suspended the row: KEPT_BY names
 * a suspension that came back from here, whose own reason stays as the operator wrote it.
 */
export async function keepSuspension(ctx: Ctx, domain: string, suspended: { by: string; at: string; reason: string }): Promise<void> {
  const held: HeldSuspension = { domain, at: suspended.at, reason: suspended.reason };
  await updateRecord<SuspendedRecord>(ctx.storage, systemOwner(ctx.config.nodeId), SUSPENDED_KEY, parse, cur => {
    const had = cur.domains.find(d => d.domain === domain);
    if (had && (suspended.by === KEPT_BY || (had.at === held.at && had.reason === held.reason))) return UNCHANGED;
    return { ...cur, domains: [...cur.domains.filter(d => d.domain !== domain), held] };
  }, { tag: 'app-domains' });
}

/** An operator resumed the name. True when its suspension was kept. */
export async function dropSuspension(ctx: Ctx, domain: string): Promise<boolean> {
  let had = false;
  await updateRecord<SuspendedRecord>(ctx.storage, systemOwner(ctx.config.nodeId), SUSPENDED_KEY, parse, cur => {
    had = cur.domains.some(d => d.domain === domain);
    return had ? { ...cur, domains: cur.domains.filter(d => d.domain !== domain) } : UNCHANGED;
  }, { tag: 'app-domains' });
  return had;
}
