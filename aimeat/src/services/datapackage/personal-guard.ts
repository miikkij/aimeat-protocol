/**
 * @file src/services/datapackage/personal-guard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package made public from personal data asks for the owner's confirmation first.
 *
 *   An app states in its data map (services/data-map/) which of its data is personal: a row with
 *   `personalData: 'yes'`, or with the regulated `domains` its personal data falls in. When such an app
 *   (or an extension the app's map names) publishes a package to `public`, the publish is refused with
 *   PERSONAL_DATA_PUBLIC before anything is written, unless the request carries the confirmation
 *   (`confirm_personal_public: true` on POST /v1/datapackages, `confirmPersonalPublic: true` on
 *   ctx.datapackage.publish). A confirmed publish records the confirmation on the package's
 *   service-owned audience record (./audience-record.ts, `personalPublicConfirmed`; the pointer keeps a
 *   copy no decision reads), so the producer's later public versions are not asked again. A
 *   proposal, not a block: the owner decides, and a package below public is never asked.
 *
 *   WHICH ROWS COUNT. A map row that names the package's own storage family (`datapkg/...` with the
 *   package name or a wildcard) is the producer's statement about this package, and only those rows
 *   decide. A map with no such row is read whole: an app that holds personal data and publishes from it
 *   is asked. A producer with no data map is not asked, and nothing changes for it.
 *
 *   WHICH PRODUCERS. An app grant (the token's own app id, never a body field), and an extension, linked
 *   to the owner's apps whose map names it (a row whose `where` or `whereExactly` names the extension,
 *   or whose family is in its `ext:{name}` namespace). A data product run is asked about the app that
 *   started it and about the personal columns it includes. An agent, a workflow step and the owner by
 *   hand have no data map of their own and are not asked here; an agent without publish:public goes
 *   through the publish request, where the owner decides anyway.
 *
 *   WHOSE CONFIRMATION. The owner's. The owner in person, and an agent of the owner, confirm with the
 *   flag on their own request, as before. An app, an extension, a workflow step and an unattended data
 *   product run cannot confirm on their own: their confirmed publish of a package with no recorded
 *   confirmation is published below public, and one datapackage publish request asks the owner
 *   (publish-ask.ts fileDatapackageAsk, `personal`). The approval records the confirmation on the
 *   service's record (publish-decisions/internal/apply-datapackage.ts), so the package's later versions pass.
 * @structure personalRowsFor · AskedPlacement · placementWhileAsked · personalPublicGuard · PERSONAL_DATA_PUBLIC
 * @usage
 *   const guard = await personalPublicGuard(deps, ownerGhii, name, visibility, producer, input.confirmPersonalPublic, trusted.personalPublicConfirmed);
 *   if (!guard.ok) return refusal;
 *   if (guard.askOwner) → publish below public, and the caller files the request
 * @version-history
 *   2026-12-29 — isPersonal is exported, so a data product's sources ask the same rule, and it reads the mark as
 *     the record of processing does (map-read.ts personalMarkOf); statesPersonal (security review portion 90).
 *   2026-12-22 — namesExtension moved to services/data-map-record/app-places.ts.
 *   v1.2.0 — 2026-12-15 — The confirmation is the owner's: an app, an extension or an unattended run
 *     that sends it gets `askOwner`, and the publish files one publish request instead of going public;
 *     a data product run's personal columns are checked here too (finding F-13af3a5d43, the
 *     developer's decision of 2026-12-15, portion 10 decision 1). placementWhileAsked: a public
 *     package keeps its public version while the new one waits, stored only.
 *   v1.1.1 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.1.0 — 2026-11-01 — Decides on the confirmation the service recorded, not the pointer's
 *     `personalPublicConfirmed`, which an app with storage:write rewrites (WP9e).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D1.7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appDataMapKey, DATA_MAP_SPEC, type DataMap, type DataMapRow } from '../data-map-record/data-map-types.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import type { PublicConfirmation } from '../datapackage-record/audience-record.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { namesExtension } from '../data-map-record/app-places.js';
import { personalMarkOf } from '../data-map-record/map-read.js';

export const PERSONAL_DATA_PUBLIC = 'PERSONAL_DATA_PUBLIC' as const;

/** The producer facts the guard reads: the app a grant belongs to, or the extension that ran. */
export interface GuardProducer {
  /** `owner/filename` of the app whose grant published (req.auth.app). */
  app?: string;
  /** The extension whose action published. */
  extension?: string;
  /** The columns a data product run includes that a source's data map marks personal (dataproduct/internal/combine.ts). */
  personalColumns?: readonly string[];
  /**
   * May this producer's own confirmation stand for the owner's? Only when a person asked for this
   * publish now: the owner in person, or an agent of the owner, by hand (./store.ts restoresWithdrawn).
   * An app, an extension, a workflow step and an unattended data product run may not: their
   * confirmation files one publish request the owner approves (askOwner).
   */
  confirmsForOwner: boolean;
}

/**
 * One app's data map, read as data-map-store.ts readAppDataMap reads it. Not imported from there: that
 * file writes through memory-write.ts, whose import graph reaches the workflow engine and back here.
 */
async function readAppDataMap(storage: Storage, ownerGhii: string, appId: string): Promise<DataMap | null> {
  const value = (await storage.getMemory(ownerGhii, appDataMapKey(appId)))?.value as DataMap | undefined;
  return value && typeof value === 'object' && value.spec === DATA_MAP_SPEC && Array.isArray(value.held) ? value : null;
}

/** A row that says its data is personal: the one rule for a publish and for a data product's sources. */
export const isPersonal = (r: DataMapRow): boolean => personalMarkOf(r) === 'yes' || (Array.isArray(r.domains) && r.domains.length > 0);

/** A row that says yes or no of personal data. `unstated` is silence, and silence decides nothing over another row. */
export const statesPersonal = (r: DataMapRow | null | undefined): r is DataMapRow => !!r && (isPersonal(r) || personalMarkOf(r) !== 'unstated');

/** A row about the package's own storage family: `datapkg/` with the package name or a wildcard. */
function namesPackage(r: DataMapRow, name: string): boolean {
  const what = `${r.what ?? ''} ${r.whereExactly ?? ''}`;
  if (!what.includes('datapkg/')) return false;
  return what.includes(`datapkg/${name}`) || /datapkg\/(\*|\{|<)/.test(what);
}

/** The data maps of the producer: the app's own, or the owner's apps that name the extension. */
async function producerMaps(storage: Storage, ownerGhii: string, producer: Pick<GuardProducer, 'app' | 'extension'>): Promise<Array<{ app: string; map: DataMap }>> {
  const owner = localAccountName(ownerGhii);
  if (producer.app) {
    const [appOwner, filename] = producer.app.split('/');
    if (appOwner !== owner || !filename) return [];
    const appId = appDataMapId(filename);
    const map = await readAppDataMap(storage, ownerGhii, appId);
    return map ? [{ app: appId, map }] : [];
  }
  if (producer.extension) {
    const { apps } = await storage.listApps({ ownerGaii: ownerGhii, viewerGhii: ownerGhii, limit: 500 });
    const out: Array<{ app: string; map: DataMap }> = [];
    for (const a of apps) {
      const appId = appDataMapId(a.filename);
      const map = await readAppDataMap(storage, ownerGhii, appId);
      if (map && namesExtension(map, producer.extension)) out.push({ app: appId, map });
    }
    return out;
  }
  return [];
}

/** The personal rows that decide for this package, with the app each is from. Empty: nothing to ask. */
export async function personalRowsFor(
  storage: Storage, ownerGhii: string, name: string, producer: Pick<GuardProducer, 'app' | 'extension'>,
): Promise<Array<{ app: string; row: DataMapRow }>> {
  const maps = await producerMaps(storage, ownerGhii, producer);
  const out: Array<{ app: string; row: DataMapRow }> = [];
  for (const { app, map } of maps) {
    const own = map.held.filter(r => namesPackage(r, name));
    const deciding = own.length ? own : map.held;
    for (const row of deciding) if (isPersonal(row)) out.push({ app, row });
  }
  return out;
}

/** Where a version waits while the owner is asked (./store.ts personalAsk). */
export interface AskedPlacement {
  /** The version's own audience while it waits. */
  from: string;
  /** The package is public now: the version is stored only, and the package's recorded audience and
   *  `latest` stay on `previous`, so its readers keep reading that version until the approval. */
  storedOnly?: true;
  /** The version the package stands on while this one waits (with `storedOnly`). */
  previous?: string;
}

/**
 * Where a version waits while the owner is asked (askOwner). A public package keeps its public
 * version: the new one is stored only, at private (`storedOnly`). Any other package takes the version
 * at the audience it had, as a publish the gate holds below public does, and a package with no
 * version, or a withdrawn one, takes it private. `had` is what the service recorded
 * (./audience-record.ts trustedAudienceOf).
 */
export function placementWhileAsked(had: { current?: string; withdrawnAt?: string; visibility?: string }): AskedPlacement {
  const level = had.current && !had.withdrawnAt ? (had.visibility ?? 'public') : undefined;
  if (level === 'public') return { from: 'private', storedOnly: true, previous: had.current };
  return { from: level ?? 'private' };
}

export type PersonalGuardResult =
  /** `askOwner`: the producer confirmed on its own, so this version is published below public and one
   *  publish request asks the owner; their approval records the confirmation (apply-datapackage.ts). */
  | { ok: true; confirmedAt?: string; askOwner?: true }
  | { ok: false; code: typeof PERSONAL_DATA_PUBLIC; message: string; rows: Array<{ app: string; what: string; holds: string }> };

/**
 * May this version go public? Ok when it is not going public, when the package has a confirmation the
 * service recorded (`recorded`, ./audience-record.ts trustedAudienceOf; never the pointer file's own
 * word, which an app with storage:write rewrites), when nothing personal is in it (the producer's data
 * map, and the personal columns a data product run includes), or when the request confirms. A
 * confirmation from a producer that may confirm for the owner (`confirmsForOwner`) gives `confirmedAt`,
 * the stamp to record; one from an app, an extension or an unattended run gives `askOwner`. Refused
 * otherwise, before any write.
 */
export async function personalPublicGuard(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, name: string, visibility: string,
  producer: GuardProducer, confirm: boolean | undefined, recorded: PublicConfirmation | undefined,
): Promise<PersonalGuardResult> {
  if (visibility !== 'public') return { ok: true };
  if (recorded) return { ok: true };
  const columns = producer.personalColumns ?? [];
  if (!producer.app && !producer.extension && !columns.length) return { ok: true };
  let rows: Array<{ app: string; row: DataMapRow }> = [];
  if (producer.app || producer.extension) {
    try {
      rows = await personalRowsFor(deps.storage, ownerGhii, name, producer);
    } catch (err) {
      // A map that cannot be read is not a statement that the data is personal; the publish goes on.
      logger.warn('datapackage: the producer\'s data map could not be read, the personal-data check is skipped', { package: name, error: String(err) });
    }
  }
  if (!rows.length && !columns.length) return { ok: true };
  if (confirm === true) {
    // The owner's confirmation is the owner's: a producer that is not the owner asking now cannot give
    // it on its own (the developer's decision of 2026-12-15, portion 10 decision 1).
    return producer.confirmsForOwner ? { ok: true, confirmedAt: new Date().toISOString() } : { ok: true, askOwner: true };
  }
  const named = [
    ...rows.slice(0, 5).map(r => `"${r.row.what}" (${r.row.holds || 'no description'}) in ${r.app}`),
    ...(columns.length ? [`the columns ${columns.join(', ')}`] : []),
  ].join('; ');
  return {
    ok: false, code: PERSONAL_DATA_PUBLIC,
    rows: rows.map(r => ({ app: r.app, what: r.row.what, holds: r.row.holds })),
    message: `The data map of the app that produces this package marks its data as personal: ${named}. `
      + 'Publishing it to public puts that data at an address anyone can read. Nothing was written. '
      + 'Ask the owner: when they agree, send the publish again with confirm_personal_public: true '
      + '(confirmPersonalPublic in an extension); or publish it to members, an organism or private instead. '
      + 'Sent by an app, an extension or an unattended run, the confirmation files one publish request, '
      + 'and the package goes public when the owner approves it.',
  };
}
