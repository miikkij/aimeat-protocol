/**
 * @file src/services/ai-functions/reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may find an AI function's card and who may run it (spec section 14): seeing and
 *   using are separate. One answer for every door and every caller that is not a door (the capability
 *   routes and tools through capability-for.ts, the AI job, the schedule, the workflow step, ctx.ai.fn).
 *
 *   THE ANSWERS, in order:
 *     owner     the function's own account side (the owner and the owner's agents) reads and runs it
 *     binding   a run through an app or a workspace workflow the function is bound to: a person who uses
 *               that app runs it there, and only there, though the function stays private and its card
 *               does not show to them (`invoke` only, never `read`)
 *     open      the row is open to others (visibility owner or public, published), or it was, the node
 *               withholds it now, and the caller holds a contract for it that is in force
 *     grant     the caller, its account, or an organism it is a member of is named in visibility.grants
 *   A CLOSED function whose author did not allow a direct call (openness.directCall false) is run by
 *   anyone but its owner's side through a binding only: `invoke` by an open row or a grant is refused
 *   as BOUND_USE_ONLY, while the card stays readable to them.
 * @structure FunctionVia · FunctionAdmit · functionAdmits
 * @version-history
 *   v1.1.2 — 2026-12-28 — The holder of a contract goes on running a sold function the node withholds (security review portions 85 and 86, C-2).
 *   v1.1.1 — 2026-12-22 — The time a grant was given is the copied version's when an update plan published (security review portion 33, F-9036d5c202).
 *   v1.1.0 — 2026-12-12 — A grant by name holds only for the account that held the name at publish (change-prover, phase 3).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { isCapabilityOwnersSide, capabilityOnlyWithheld, capabilityOpenToOthers } from '../capabilities-record/reach.js';
import { localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { holdsContract } from './internal/sale.js';
import { organismMemberGate } from '../organism-read/member.js';
import { heldSince } from '../account/instance.js';
import { loadFunctionForRow } from '../ai-functions-record/store.js';
import { grantedAtOf, withDefaults, type AiFunctionRecord } from '../ai-functions-record/definition.js';

/** How the call reaches the function: who calls, and the app or workspace workflow it comes through. */
export interface FunctionVia {
  identity: string | null;
  /** The app an app grant names (`<owner>/<file>.html`), verified by the node, never a body field. */
  app?: string | null;
  /** The workspace workflow a run belongs to. */
  workflow?: { organism: string; ws: string; id: string } | null;
}

export type FunctionAdmit = 'owner' | 'binding' | 'open' | 'grant' | 'bound-only' | null;

/**
 * How `via` may reach the function behind `cap` for `action`. 'bound-only' is a refusal that says
 * why: the caller may see the card but runs the function only through its binding.
 */
export async function functionAdmits(
  storage: Storage, cap: CapabilityRecord, via: FunctionVia, action: 'read' | 'invoke', rec?: AiFunctionRecord | null,
): Promise<FunctionAdmit> {
  if (isCapabilityOwnersSide(cap, via.identity)) return 'owner';
  const record = rec === undefined ? await loadFunctionForRow(storage, cap) : rec;
  const cur = record?.versions.find(v => v.version === record.current)?.def;
  if (!cur) return capabilityOpenToOthers(cap) ? 'open' : null;
  const def = withDefaults(cur);
  if (action === 'invoke') {
    const bound = def.visibility.bindings.some(b => ('app' in b && !!via.app && b.app === via.app)
      || ('workflow' in b && !!via.workflow && b.workflow.organism === via.workflow.organism && b.workflow.ws === via.workflow.ws && b.workflow.id === via.workflow.id));
    if (bound) return 'binding';
  }
  const current = record?.versions.find(v => v.version === record.current);
  const grantedAt = current ? grantedAtOf(current) : undefined;
  const seen = capabilityOpenToOthers(cap) || await boughtBefore(storage, cap, record!, via.identity) ? 'open' as const
    : (await granted(storage, def.visibility.grants, via.identity, grantedAt)) ? 'grant' as const : null;
  if (!seen) return null;
  if (action === 'invoke' && def.openness.level === 'closed' && !def.openness.directCall) return 'bound-only';
  return seen;
}

/** An open function the node withholds now, and the caller holds a contract for it that is in force. */
async function boughtBefore(storage: Storage, cap: CapabilityRecord, record: AiFunctionRecord, identity: string | null): Promise<boolean> {
  return !!identity && capabilityOnlyWithheld(cap)
    && holdsContract(storage, identity, localAccountOf(record.ownerGhii) ?? record.ownerGhii, record.name);
}

/**
 * The caller, its account, or one of its organisms is named in the grants. A grant by name holds only
 * for the account that held the name when the version was published: an erased name is released for
 * reuse, and a grant an older erasure left does not pass to the next holder (erasure.ts; heldSince).
 */
async function granted(storage: Storage, grants: string[], identity: string | null, grantedAt?: string): Promise<boolean> {
  if (!identity || grants.length === 0) return false;
  const account = ownerGhiiOf(identity);
  if ((grants.includes(identity) || grants.includes(account)) && await heldSince(storage, account, grantedAt)) return true;
  for (const g of grants) {
    if (!g.startsWith('organism:')) continue;
    const gate = await organismMemberGate(storage, g.slice('organism:'.length), { owner: localAccountName(account) });
    if (gate.ok) return true;
  }
  return false;
}
