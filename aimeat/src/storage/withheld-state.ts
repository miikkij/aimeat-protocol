/**
 * @file src/storage/withheld-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose content, and which single pieces of content, this node shows to nobody but their
 *   owner and an operator: the accounts that are closed, and the targets a moderator decided against.
 *   services/moderation/withheld.ts fills it on a node with moderation.hide_closed_content on; on any other
 *   node the sets stay empty, so every question here answers no, and an app an operator hid keeps the rules it
 *   always had (closedContentHidden). The memory an extension keeps has no
 *   account in its owner (`ext:<name>`), so the memory of the extensions behind either is a set of its own.
 *
 *   It is a leaf below storage because both layers ask it: the app rows of both providers read as
 *   operator-hidden while their owner's account is closed (every surface of an app obeys that mark
 *   already), and the services ask it for every other kind of content.
 * @structure setWithheldState · withheldReading · closedContentHidden · extensionMemoryWithheld · ownerNameClosed · targetWithheld · appWithheld · appKeptFor · closedAppOf · withheldApps ·
 *   withheldForSql · withheldCapabilitySources · capabilitySourceWithheld
 * @usage if (appWithheld(row.ownerName, row.filename)) record.operatorHidden = true;
 * @version-history
 *   v1.2.0 — 2026-12-28 — appKeptFor: an app opened to one organism stays its members' when its owner's
 *     account closes (security review portion 85, C-4).
 *   v1.1.0 — 2026-12-28 — withheldReading(): a list made of the sets is kept until they are replaced
 *     (security review portion 85, B-7).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 1 and 2).
 */
import type { ClosedApp } from './types/app-gates.js';
import { currentNodeId } from '../utils/gaii.js';

// process-local: a copy each process reads again every few seconds (services/moderation/withheld.ts).
let closedOwners: ReadonlySet<string> = new Set();
// process-local: as above; the key is the target's type and id.
let decided: ReadonlySet<string> = new Set();
// process-local: as above; `ext:<name>`, and one entry more for each instance, which a filter in SQL compares whole.
let extensionMemory: ReadonlySet<string> = new Set();
// process-local: as above; whether moderation.hide_closed_content is on.
let hidesClosed = false;
// process-local: how many times this process replaced the sets.
let readings = 0;

const keyOf = (targetType: string, targetId: string): string => `${targetType}|${targetId}`;

/**
 * Replace the sets: the bare names of the closed accounts, the targets decided against, and the memory
 * owners of the extensions behind either (`ext:<name>` and each `ext:<name>.<instance>`). `on` is the
 * setting itself; off, the sets are given empty.
 */
export function setWithheldState(
  owners: Iterable<string>, targets: Iterable<{ targetType: string; targetId: string }>, extMemory: Iterable<string> = [], on = true,
): void {
  hidesClosed = on;
  closedOwners = new Set(owners);
  decided = new Set([...targets].map(t => keyOf(t.targetType, t.targetId)));
  extensionMemory = new Set(extMemory);
  readings++;
}

/** Changes when the sets are replaced. What somebody made of the sets holds while this answers the same. */
export function withheldReading(): number {
  return readings;
}

/**
 * Is moderation.hide_closed_content on? What it adds for an app an operator hid (no fork and no preview link
 * by its owner, no sign-in to it, no listing of its tools) asks this first, so a node without the setting
 * treats a hidden app as it did before the setting existed.
 */
export function closedContentHidden(): boolean {
  return hidesClosed;
}

/** Is this the memory of an extension kept from the public? An instance's goes with its extension's. */
export function extensionMemoryWithheld(memoryOwner: string): boolean {
  // The name of an extension holds no dot, so what follows the first one is the instance.
  return extensionMemory.size > 0 && extensionMemory.has(memoryOwner.split('.')[0]!);
}

/** Is the account of this bare name closed, on a node that then shows nothing of it? */
export function ownerNameClosed(name: string): boolean {
  return closedOwners.has(name);
}

/** What appWithheld answers yes to, for a filter in SQL: the owners' names, and single apps as "owner/filename". */
export function withheldApps(): { owners: string[]; apps: string[] } {
  return { owners: [...closedOwners], apps: [...decided].filter(k => k.startsWith('app|')).map(k => k.slice(4)) };
}

/**
 * What a filter in SQL leaves out. `accounts`, for an owner column: the bare name and `name@node` of each
 * closed account, which is what stands after the `#` in every identity of the account, and the memory
 * owners of the extensions kept from the public. `ids`: the targets of one type that were decided
 * against. Both are empty on a node that hides nobody.
 */
export function withheldForSql(targetType?: string): { accounts: string[]; ids: string[] } {
  const node = currentNodeId();
  const prefix = `${targetType}|`;
  return {
    accounts: [...[...closedOwners].flatMap(name => (node ? [name, `${name}@${node}`] : [name])), ...extensionMemory],
    ids: targetType ? [...decided].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)) : [],
  };
}

/** How the source of a capability begins (`<word>:<name>`, then `:<action>`) for each kind that can be decided against. */
const CAPABILITY_SOURCES: ReadonlyArray<[targetType: string, word: string]> = [['extension', 'ext'], ['cortex', 'cortex'], ['app', 'app-tool']];

/** The beginnings of the sources of capabilities decided against: `ext:<name>`, `cortex:<name>`, `app-tool:<owner>/<app>`. */
export function withheldCapabilitySources(): string[] {
  return CAPABILITY_SOURCES.flatMap(([type, word]) => withheldForSql(type).ids.map(id => `${word}:${id}`));
}

/** Is the extension, the cortex or the app behind this capability source decided against? */
export function capabilitySourceWithheld(ref: string): boolean {
  const [word = '', name = ''] = ref.split(':');
  const type = CAPABILITY_SOURCES.find(([, w]) => w === word)?.[0];
  return !!type && targetWithheld(type, name);
}

/** Did a moderator decide against this one target? */
export function targetWithheld(targetType: string, targetId: string): boolean {
  return decided.has(keyOf(targetType, targetId));
}

/** Is this app kept from everyone but its owner and an operator, by either of the two? */
export function appWithheld(ownerName: string, filename: string): boolean {
  return closedOwners.has(ownerName) || decided.has(keyOf('app', `${ownerName}/${filename}`));
}

/**
 * The organism whose active members keep an app that only its owner's closed account hides
 * (`organism:<id>`, the row's `access`), or undefined: content shared in an organism stays with it, as its
 * records do. An app a moderator decided against is kept for nobody; whether an operator hid the row is
 * the caller's to say, because that is stored on the row (Jouni, 2026-12-28).
 */
export function appKeptFor(app: { ownerName: string; filename: string; access?: string | null }): string | undefined {
  return closedOwners.has(app.ownerName) && !targetWithheld('app', `${app.ownerName}/${app.filename}`) && app.access?.startsWith('organism:')
    ? app.access : undefined;
}

/** One app row as findClosedApps answers it, for both providers: `hidden` is the operator's hide stored on the row. */
export function closedAppOf(row: { ownerName: string; filename: string; hidden: boolean; access: string | null }): ClosedApp {
  const { ownerName, filename, hidden, access } = row;
  const keptFor = hidden ? undefined : appKeptFor(row);
  return { ownerName, filename, operatorHidden: hidden || appWithheld(ownerName, filename), ownerOnly: access === 'owner', ...(keptFor ? { keptFor } : {}) };
}
