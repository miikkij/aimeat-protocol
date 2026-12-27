/**
 * @file src/services/component-address/name-context.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose name a plain extension or cortex name is, as a type, and the node's setting for how
 *   a new one is named (Jouni, 2026-12-25).
 *
 *   A plain name is read for an account. A person or an agent that types it is read for themselves, and
 *   the caller's name alone says so. A name written in code (an app, a cortex library, a capability) is
 *   read for the owner of that code, which is a NameContext: the owner, when the code was created, the
 *   visitor who runs it, and the accounts the code came from. The dates and the accounts are functions,
 *   because most names are answered without them and each costs a storage read.
 *
 *   The setting: 'shared' stores a new record under the plain name when it is free, 'own' keeps the plain
 *   names for the operator and the node. It is read through a function set at start, because the
 *   resolver has some sixty callers and most of them hold no config.
 * @structure NameContext · CodeOrigin · NameReader · writtenByOwner · writtenInCapability · useComponentNaming · componentNaming · tookNameAfter
 * @usage
 *   const ext = await findExtension(storage, 'weather', writtenByOwner(cap.registeredBy, cap.createdAt));
 *   useComponentNaming(() => config.extensionComponentNames);   // at start
 * @version-history
 *   v1.1.0 — 2026-12-26 — CodeOrigin.author: who wrote code that moved to another account, and when.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { ComponentNaming } from '../../config/extension-load.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';

/** Where code came from: the accounts it was copied or moved from, nearest first, and when this copy was created. */
export interface CodeOrigin {
  accounts: string[];
  createdAt: string | null;
  /** Set for code its author wrote and gave to another account: whose it was, and the date its names are judged by. */
  author?: Pick<NameContext, 'owner' | 'writtenAt'>;
}

/** The account a plain name written in code is read for, and what else decides it. */
export interface NameContext {
  /** The owner of the code: an app's owner, a cortex's installer, the account that registered a capability. */
  owner: string | null;
  /**
   * When the code was created, asked only when the owner's own record carries `nameSince`. Null when it
   * is not known or when another account wrote the code: the owner's own then never comes before the
   * platform's.
   */
  writtenAt: () => Promise<string | null>;
  /** The signed-in account that runs the code, whose own record a plain name reached before. */
  visitor?: string | null;
  /** Asked only when the owner has no record of their own under the name. */
  origin?: () => Promise<CodeOrigin>;
  /**
   * The accounts whose cortex libraries the code loads, in the page's order. A library that writes a
   * plain extension name means its installer's, and a call does not say which file it came from, so they
   * are asked last, only where the name would reach nothing.
   */
  libraries?: () => Promise<string[]>;
}

/** Who a plain name is read for: the account that typed it (or nobody), or the code it is written in. */
export type NameReader = string | null | undefined | NameContext;

/** A name written in something `owner` created at `createdAt`: a capability, a workflow, a package. */
export function writtenByOwner(owner: string | null | undefined, createdAt: string | null | undefined): NameContext {
  return { owner: owner ?? null, writtenAt: () => Promise.resolve(createdAt ?? null) };
}

/**
 * The extension name in a capability's `source.ref`: written by the account that registered it, when it
 * did. A row the node makes of an installed action has the ref as its id and holds a stored name, so
 * nobody wrote it and it means the record of exactly that name.
 */
export function writtenInCapability(cap: { id: string; ownerGhii: string; createdAt?: string; source: { ref?: string } }): NameContext {
  return writtenByOwner(localAccountName(ownerGhiiOf(cap.ownerGhii)), cap.id === cap.source.ref ? null : cap.createdAt);
}

/** Was `date` after `mark`? False when either is missing or no date. */
export function isAfter(date: string | null | undefined, mark: string | null | undefined): boolean {
  const d = Date.parse(date ?? '');
  const m = Date.parse(mark ?? '');
  return !Number.isNaN(d) && !Number.isNaN(m) && d > m;
}

/**
 * Did the plain record take its name after the account's own record took it? Only when both say so. A
 * plain name nobody but accounts held then goes on reaching the account's own for that account.
 */
export function tookNameAfter(plain: { nameSince?: string }, own: { nameSince?: string }): boolean {
  return isAfter(plain.nameSince, own.nameSince);
}

// It reads the live config object, so a saved value applies to the next call.
// process-local: nothing breaks; every process sets it at start from the same stored setting.
let naming: () => ComponentNaming = () => 'shared';

/** Set at start, before a route exists: where the setting is read from. */
export function useComponentNaming(read: () => ComponentNaming): void {
  naming = read;
}

/** The node's setting for how a new extension or cortex is named. */
export function componentNaming(): ComponentNaming {
  return naming() === 'own' ? 'own' : 'shared';
}
