/**
 * @file src/storage/types/component-versions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Kept versions of extensions and cortexes. An app keeps every version it publishes;
 *   an extension or a cortex used to be replaced in place, so an update to a shared cortex changed
 *   every app that loaded it at once. Now every install and update also stores a snapshot under
 *   (kind, name, version), and an address that pins a version (`name@1.2.0`) is served from the
 *   snapshot while the bare address keeps serving the latest.
 * @structure ComponentKind · ComponentVersionRecord · ComponentVersionSummary · ReleasedComponentNameRecord ·
 *   FREED_RELEASE_PREFIX · NamedRecord · byNameTaken · isFreedRelease
 * @version-history
 *   2026-12-28 — byNameTaken: the order in which accounts' records answer a plain name, which the name
 *     resolver and the erasure both ask (security review portions 85 and 86, F-3).
 *   2026-12-26 — ReleasedComponentNameRecord.nameSince: the date a namespaced record took its name.
 *   2026-10-29 — FREED_RELEASE_PREFIX and isFreedRelease: a name freed by account erasure or the held-name
 *     settlement (secaudit2026oct26 round 8c).
 *   2026-10-25 — ReleasedComponentNameRecord: a bare name released by uninstall and the account that
 *     held it (owner namespaces wish, secaudit2026oct22).
 *   v1.0.0 — 2026-09-03 — Initial (versions, slice 2; brief doc-mtkr34qa1dg1).
 */

export type ComponentKind = 'extension' | 'cortex';

export interface ComponentVersionRecord {
  kind: ComponentKind;
  name: string;
  /** The manifest's version string, as published. */
  version: string;
  /**
   * Extension: the stored ExtensionRecord (actions with their scripts, limits, requiredApis,
   * config as stored, secrets still encrypted). Cortex: { manifest, components, libs: { file: js } }.
   */
  snapshot: Record<string, unknown>;
  bytes: number;
  createdAt: string;
  createdBy: string;
}

export interface ComponentVersionSummary {
  kind: ComponentKind;
  name: string;
  version: string;
  bytes: number;
  createdAt: string;
  createdBy: string;
}

/**
 * A bare extension or cortex name an uninstall released. Names are stored as `<owner>/<name>` since
 * 2026-10-25; a bare name is one stored before that, or a shipped one. Only `holder` may install
 * under the bare name again (services/component-address/address.ts).
 */
export interface ReleasedComponentNameRecord {
  kind: ComponentKind;
  name: string;
  /** The account that held the name: an installedBy value (a bare account name, or `system@<node>`). */
  holder: string;
  releasedAt: string;
  /**
   * Of a name `<owner>/<name>`: when the uninstalled record took it (ExtensionRecord.nameSince), which a
   * reinstall takes back. Absent for a bare name and for a record that had no date.
   */
  nameSince?: string;
}

/**
 * The holder prefix of a name freed by account erasure or the operator's held-name settlement:
 * `freed:<erasure pseudonym>`, which no account matches. Such a row records that the holder changed and
 * leaves the name free for the next install; an uninstall's row retires it instead
 * (services/component-address/address.ts, services/cortex/holder-change.ts; secaudit2026oct26 round 8c).
 * The uninstall of a cortex `<owner>/<name>` that answered the plain address writes `freed:uninstall` under
 * the plain name.
 */
export const FREED_RELEASE_PREFIX = 'freed:';

/** What decides which `<account>/<name>` record answers the plain name when no plain record has it. */
export interface NamedRecord { name: string; installedAt: string | Date; nameSince?: string | null }

/** The order those records answer in: the ones from before `nameSince` first, then by the date the name was taken. */
export function byNameTaken(a: NamedRecord, b: NamedRecord): number {
  const at = (r: NamedRecord): number => new Date(r.nameSince ?? r.installedAt).getTime();
  return (a.nameSince ? 1 : 0) - (b.nameSince ? 1 : 0) || at(a) - at(b) || a.name.localeCompare(b.name);
}

/** Was this name freed for the next install, rather than kept for the holder that released it? */
export function isFreedRelease(row: { holder: string }): boolean {
  return row.holder.startsWith(FREED_RELEASE_PREFIX);
}
