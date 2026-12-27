/**
 * @file caller-subject.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a caller of an extension is, as the signed caller claim names them.
 * @structure CallerClaimKind · callerKindOf · subjectOf · subjectOfCaller
 * @usage import { CallerClaimKind } from '../extension-record/caller-subject.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from extension/caller-attestation.ts unchanged (folder boundaries, phase 4).
 */
import type { ExtensionCtx } from './ctx-contract.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { principalKindOf, usageActorOfRoles } from '../caller-facts.js';

export type CallerClaimKind = 'person' | 'agent' | 'ecosystem' | 'app' | 'party' | 'visitor';

/** What kind of principal the ctx caller is, read from what the node put into it. */
export function callerKindOf(caller: ExtensionCtx['caller']): CallerClaimKind {
  if (caller.anonymous) return 'visitor';
  if (caller.party) return 'party';
  // The node's one classifier (services/caller-facts.ts): an app grant by its roles, else the
  // identity's shape. An unattended run carries the owner's identity with the operator role, and is
  // the person here; the claim's `unattended` says nobody is present.
  if (usageActorOfRoles(caller.roles) === 'app') return 'app';
  const kind = principalKindOf(caller.gaii);
  return kind === 'eco' ? 'ecosystem' : kind;
}

/** The person the call acts for, as a full identity, or undefined for a visitor. */
export function subjectOf(caller: ExtensionCtx['caller'], kind: CallerClaimKind, nodeId: string): string | undefined {
  if (kind === 'visitor') return undefined;
  if (kind === 'party') return caller.party!.ref;
  if (caller.gaii.includes('@')) return ownerGhiiOf(caller.gaii);
  return caller.owner ? `${caller.owner}@${nodeId}` : undefined;
}

/** The claim's caller_kind and sub for this caller, as callerClaims writes them: for what the claim is asked to carry. */
export function subjectOfCaller(caller: ExtensionCtx['caller'], nodeId: string): { kind: CallerClaimKind; sub?: string } {
  const kind = callerKindOf(caller);
  const sub = subjectOf(caller, kind, nodeId);
  return sub ? { kind, sub } : { kind };
}
