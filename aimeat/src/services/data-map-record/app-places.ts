/**
 * @file src/services/data-map-record/app-places.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an app keeps its data, read from what the node already has: the app's data map and
 *   the workspaces an install made for it. The one reader of those statements, so the overview
 *   (services/overview/internal/overview-sources.ts), the links between apps and data products
 *   (services/dataproduct/data-links.ts) and the personal data check of a public package
 *   (services/datapackage/personal-guard.ts) answer the same for one app.
 *
 *   A PLACE IS AN ORGANISM AND A WORKSPACE. A map row in an organism states them in its free-text
 *   `whereExactly`; a row may name several workspaces, and each belongs to the organism named last
 *   before it. An app installed from a package states its workspace by contract, and the install wrote
 *   the ids beside the app (services/app/workspaces.ts), so those count too.
 *
 *   A STATEMENT, NOT A PERMISSION. Nothing here says who may read the workspace.
 * @structure AppPlace · placesOfMap · appIdOfMapKey · statedPlaces · ownDataMaps · appPlaces · familyMatches · closestRows · namesExtension
 * @usage const places = placesOfMap(map); // [{ organismId, workspaceId }]
 * @version-history
 *   2026-12-29 — closestRows: the rows that decide for a key when several cover it (security review portion 90).
 *   v1.0.0 — 2026-12-22 — Initial. appPlaces moved here from services/overview/internal/overview-sources.ts,
 *     familyMatches from services/dataproduct/internal/sources-memory.ts and namesExtension from
 *     services/datapackage/personal-guard.ts. appPlaces reads every workspace a row names (it read the
 *     first) and the workspaces an install made.
 */
import type { Storage } from '../../storage/interface.js';
import { lit, notDot, starPart, walkGlob, type GlobPart } from '../../utils/glob-match.js';
import { appDataMapId, htmlFilenameOf } from '../app-record/app-ref.js';
import { DATA_MAP_SPEC, type DataMap } from './data-map-types.js';

/** Where one app keeps data: an organism, and a workspace when one is named. */
export interface AppPlace { organismId: string; workspaceId: string | null }

const PLACE_IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\bws-[a-z0-9]+\b/gi;
const DATAMAP_KEY = /^apps\.(.+)\.datamap$/;
const WORKSPACES_KEY = /^apps\.(.+)\.workspaces$/;

const placeKey = (p: AppPlace): string => `${p.organismId}/${p.workspaceId ?? ''}`;

/** The app a data map's memory key belongs to, or undefined for another key. */
export const appIdOfMapKey = (key: string): string | undefined => DATAMAP_KEY.exec(key)?.[1];

/** The places one free-text `whereExactly` names. */
function placesOfText(text: string): AppPlace[] {
  const ids = text.match(PLACE_IDS) ?? [];
  const isWorkspace = (id: string) => /^ws-/i.test(id);
  const organisms = ids.filter(id => !isWorkspace(id)).map(id => id.toLowerCase());
  if (!organisms.length) return [];
  const out: AppPlace[] = [];
  const withWorkspace = new Set<string>();
  // A workspace named before any organism belongs to the first one: "workspace ws-a in <organism>".
  let organism = organisms[0]!;
  for (const id of ids) {
    if (!isWorkspace(id)) { organism = id.toLowerCase(); continue; }
    out.push({ organismId: organism, workspaceId: id });
    withWorkspace.add(organism);
  }
  for (const o of organisms) if (!withWorkspace.has(o)) out.push({ organismId: o, workspaceId: null });
  return out;
}

/** The organisms and workspaces a data map says the app keeps data in, each once. */
export function placesOfMap(map: { held?: unknown } | null | undefined): AppPlace[] {
  const out = new Map<string, AppPlace>();
  for (const row of (Array.isArray(map?.held) ? map.held : []) as Array<{ where?: unknown; whereExactly?: unknown } | null>) {
    if (!row || typeof row.where !== 'string' || !row.where.startsWith('organism-') || typeof row.whereExactly !== 'string') continue;
    for (const p of placesOfText(row.whereExactly)) out.set(placeKey(p), p);
  }
  return [...out.values()];
}

/** The workspaces an install recorded for an app (the value of `apps.<filename>.workspaces`). */
function placesOfLinks(value: unknown): AppPlace[] {
  const links = (value as { links?: unknown } | null | undefined)?.links;
  if (!links || typeof links !== 'object' || Array.isArray(links)) return [];
  return (Object.values(links) as Array<{ organism_id?: unknown; workspace_id?: unknown } | null>)
    .filter(l => typeof l?.organism_id === 'string' && typeof l.workspace_id === 'string')
    .map(l => ({ organismId: (l!.organism_id as string).toLowerCase(), workspaceId: l!.workspace_id as string }));
}

/** Every data map of one account, by the app's id. One tagged query. */
export async function ownDataMaps(storage: Storage, ownerGhii: string): Promise<Map<string, DataMap>> {
  const out = new Map<string, DataMap>();
  for (const rec of await storage.listMemory(ownerGhii, { prefix: 'apps.', tags: ['datamap'] })) {
    const appId = appIdOfMapKey(rec.key);
    const map = rec.value as DataMap | null;
    if (appId && map && typeof map === 'object' && map.spec === DATA_MAP_SPEC) out.set(appId, map);
  }
  return out;
}

/** Where each of these apps keeps data: what its map states, and the workspaces an install made for it. */
export async function statedPlaces(storage: Storage, ownerGhii: string, maps: Map<string, DataMap>): Promise<Map<string, AppPlace[]>> {
  const found = new Map<string, Map<string, AppPlace>>();
  const add = (appId: string, places: AppPlace[]) => {
    if (!places.length) return;
    const at = found.get(appId) ?? new Map<string, AppPlace>();
    for (const p of places) at.set(placeKey(p), p);
    found.set(appId, at);
  };
  for (const [appId, map] of maps) add(appId, placesOfMap(map));
  for (const rec of await storage.listMemory(ownerGhii, { prefix: 'apps.', tags: ['app-workspaces'] })) {
    const filename = WORKSPACES_KEY.exec(rec.key)?.[1];
    if (filename) add(appDataMapId(filename), placesOfLinks(rec.value));
  }
  return new Map([...found].map(([appId, at]) => [appId, [...at.values()]]));
}

/**
 * The organisms and workspaces each of the owner's apps keeps data in, by the app's filename, kept only
 * when they name one of `known` (the reader's own places), so a map cannot draw a line to somewhere the
 * reader is not. An app that states no place has no entry.
 */
export async function appPlaces(
  storage: Storage, ownerGhii: string, known: { organisms: Set<string>; workspaces: Set<string> },
): Promise<Map<string, AppPlace[]>> {
  const out = new Map<string, AppPlace[]>();
  for (const [appId, stated] of await statedPlaces(storage, ownerGhii, await ownDataMaps(storage, ownerGhii))) {
    const places = new Map<string, AppPlace>();
    for (const p of stated) {
      if (!known.organisms.has(p.organismId)) continue;
      const here: AppPlace = { organismId: p.organismId, workspaceId: p.workspaceId && known.workspaces.has(`${p.organismId}/${p.workspaceId}`) ? p.workspaceId : null };
      places.set(placeKey(here), here);
    }
    if (places.size) out.set(htmlFilenameOf(appId), [...places.values()]);
  }
  return out;
}

/** A map that names the extension: its namespace, or a row placed in that extension's space. */
export function namesExtension(map: DataMap, ext: string): boolean {
  return (Array.isArray(map.held) ? map.held : []).some(r => (typeof r?.what === 'string' && r.what.includes(`ext:${ext}`))
    || (r?.where === 'extension-namespace' && `${r.whereExactly ?? ''} ${r.what ?? ''}`.includes(ext)));
}

/**
 * Does a key belong to a data map family? `news.<date>.*`, `items.{id}`, `crm.*` and a plain prefix
 * (`items` covers `items` and `items.x`) are the forms a map writes.
 */
export function familyMatches(what: unknown, key: string): boolean {
  const family = familyOf(what);
  if (!family) return false;
  if (!/[*<{]/.test(family)) return key === family || key.startsWith(`${family}.`);
  // Walked once over the key (utils/glob-match.ts), as the RegExp `^…(\..*)?$` with `.*` per star
  // run and `[^.]+` per `<x>` or `{x}` answered: that RegExp backtracked over every split of the key
  // among the stars, 5.3 s for `a*a*a*a*a*a*b` on 100 characters (coherence review C2).
  return walkGlob(familyParts(family), key, { dottedTail: true });
}

/** The family a row's `what` names: its first word. A row stored before the write held `what` to text can have anything here. */
const familyOf = (what: unknown): string => (typeof what === 'string' ? what : '').trim().split(/\s+/)[0] ?? '';

/**
 * The rows that say what this key is: every row whose family covers it, without the ones that another of
 * them names more closely (`crm.*` when `crm.people.*` covers the key too). Two rows for the same family,
 * and two that only cross each other, both stay.
 */
export function closestRows<T extends { what?: unknown }>(rows: readonly T[], key: string): T[] {
  const covering = rows.filter(r => familyMatches(r?.what, key));
  const closer = (a: T, b: T) => familyMatches(b.what, familyOf(a.what)) && !familyMatches(a.what, familyOf(b.what));
  return covering.filter(r => !covering.some(other => closer(other, r)));
}

/**
 * A family's parts, read left to right as the split `(\*+|<[^>]*>|\{[^}]*\})` read it: a run of stars
 * is one star, `<…>` and `{…}` (the first closer after the opener) are a name, and anything else,
 * an opener with no closer included, is itself. Where the next `>` and `}` are is found once.
 */
function familyParts(family: string): GlobPart[] {
  // The next closer after `i`, searched again only once the last one found lies behind `i`, so the
  // searches of all the openers together read the family once. -2: not searched yet; -1: none.
  const closer = (close: string) => {
    let at = -2;
    return (i: number): number => {
      if (at === -2 || (at !== -1 && at <= i)) at = family.indexOf(close, i + 1);
      return at;
    };
  };
  const nextGt = closer('>');
  const nextBrace = closer('}');
  const parts: GlobPart[] = [];
  for (let i = 0; i < family.length;) {
    const ch = family[i]!;
    if (ch === '*') {
      while (family[i] === '*') i++;
      parts.push(starPart);
      continue;
    }
    const end = ch === '<' ? nextGt(i) : ch === '{' ? nextBrace(i) : -1;
    if (end > i) { parts.push(...notDot); i = end + 1; continue; }
    parts.push(lit(ch));
    i++;
  }
  return parts;
}
