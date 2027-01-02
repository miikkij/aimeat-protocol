/**
 * @file src/services/app-rights/organism-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who decides for an organism's app (spec §19, rule 2: a leaving employee cannot take the
 *   app). Moving a bound app to another owner, unbinding it, deleting it and changing who builds it are
 *   acts of the organism's owners and admins; the responsible person alone is refused unless they are
 *   one. The places that do those acts ask organismAppRefusal before they write: the transfer service,
 *   the app delete (REST and MCP), the per-app builder rights and the blanket build grant.
 *
 *   A PRINCIPAL, NOT A NAME. The organism's roster names accounts by their bare name; a principal of
 *   another node never matches one, whatever its bare name (security.md, a visitor is decided where
 *   the token is read).
 * @structure isPersonOrTheirAgent · mayActOnAppHolding · managesOrganism · boundOrganismOf · organismAppRefusal
 * @usage const no = await organismAppRefusal(storage, { app, principal, act: 'delete it' }); if (no) refuse(no);
 * @version-history
 *   2027-01-02 — isPersonOrTheirAgent: the caller test the reads of an app's offers, organism and erasure
 *     plan share with mayActOnAppHolding.
 *   2026-12-16 — mayActOnAppHolding: the caller test the transfer service and the organism binding
 *     service each held as a private copy named mayAct (security review portion 23, remark 5).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import type { CallerContext } from '../caller-context.js';
import { organismOwners } from '../place/owners.js';
import { localAccountOf } from '../../utils/gaii.js';

/**
 * Is this caller a person of this node, or an agent of theirs? Never an app's own token, an ecosystem
 * app, a visitor or the anonymous caller. What a person holds and with whom (their offers, the
 * organisms of their apps, their erasure plan) is read by these two alone.
 */
export function isPersonOrTheirAgent(caller: CallerContext): boolean {
  return !caller.anonymous && !caller.visitor && caller.kind !== 'app' && caller.kind !== 'ecosystem';
}

/**
 * May this caller change who holds an app (move it, bind it to an organism, answer a binding)? A
 * person, or their agent holding app:write; never an app's own token, an ecosystem app, a visitor or
 * the anonymous caller. Whose app it is, is the caller's own question.
 */
export function mayActOnAppHolding(caller: CallerContext): boolean {
  return isPersonOrTheirAgent(caller) && (caller.inPerson || caller.has('app:write'));
}

const nodeOf = (id: string): string => id.slice(id.lastIndexOf('@') + 1);

/** The bare account name of a principal of `nodeId` (`alice@n`, `claude#alice@n`), or null for another node's. */
export function localAccountOfPrincipal(principal: string, nodeId: string): string | null {
  if (!principal.includes('@') || nodeOf(principal) !== nodeId) return null;
  const name = localAccountOf(principal);
  return name ? name.toLowerCase() : null;
}

/**
 * Whether the principal acts for an owner or an admin of the organism: an owner whatever their row
 * says, an admin while their membership is active. Their agents act with their standing.
 */
export async function managesOrganism(storage: Storage, organism: OrganismRecord, principal: string, nodeId: string): Promise<boolean> {
  const account = localAccountOfPrincipal(principal, nodeId);
  if (!account) return false;
  if (organismOwners(organism).some(o => o.toLowerCase() === account)) return true;
  const admin = (organism.admins ?? []).find(a => a.toLowerCase() === account);
  return !!admin && (await storage.getMembership(organism.id, admin))?.status === 'active';
}

/** Whether this bare account name is an active member of the organism (an owner always is). */
export async function isActiveMember(storage: Storage, organism: OrganismRecord, account: string): Promise<boolean> {
  const name = account.toLowerCase();
  if (organismOwners(organism).some(o => o.toLowerCase() === name)) return true;
  const listed = [...(organism.admins ?? []), ...(organism.members ?? [])].find(m => m.toLowerCase() === name) ?? account;
  return (await storage.getMembership(organism.id, listed))?.status === 'active';
}

/** The app `ownerGhii/filename` with its organism, when it is bound to one. */
export async function boundOrganismOf(
  storage: Storage, ownerGhii: string, filename: string,
): Promise<{ app: AppIdentityRow; organism: OrganismRecord } | null> {
  const app = await storage.getAppIdentityByApp(ownerGhii, filename);
  if (!app?.organismId) return null;
  const organism = await storage.getOrganism(app.organismId);
  return organism ? { app, organism } : null;
}

/**
 * The refusal for an act on an organism's app by someone who is not one of the organism's owners or
 * admins, or null when the app is personal or the principal may. `act` completes "Only its owners and
 * admins …".
 */
export async function organismAppRefusal(
  storage: Storage, ask: { ownerGhii: string; filename: string; principal: string; act: string },
): Promise<{ status: number; code: string; message: string } | null> {
  const bound = await boundOrganismOf(storage, ask.ownerGhii, ask.filename);
  if (!bound) return null;
  if (await managesOrganism(storage, bound.organism, ask.principal, nodeOf(ask.ownerGhii))) return null;
  return {
    status: 403, code: 'ORGANISM_APP',
    message: `${ask.filename} belongs to the organism ${bound.organism.name || bound.organism.id}. Only its owners and admins ${ask.act}.`,
  };
}
