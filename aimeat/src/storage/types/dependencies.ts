/**
 * @file src/storage/types/dependencies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dependency map: which app loads which cortex and calls which extension, and
 *   which cortex library calls which extension. Read from the SOURCE at publish and install time
 *   (services/dependency-map.ts), never written by hand, so the map is only ever as true as the
 *   bytes being served. One row per edge; a marker row (toKind 'none') says a source was scanned
 *   and used nothing, which is how the boot backfill tells "never scanned" from "needs nothing".
 * @structure DependencyEdge · DependencyFromKind · DependencyToKind · DependencyVia · DependencyEdgeFilter
 * @version-history
 *   v1.0.0 — 2026-09-03 — Initial (dependency map, slice 1).
 *   v1.1.0 — 2026-09-03 — 'pack' edges (library packs matched by include path) and the scan
 *     generation on the marker row, so the Libraries page can say who uses a library.
 *   v1.2.0 — 2026-12-04 — 'part' edges: a Cultivar part the app holds a COPY of, read from the
 *     marks in its source. toVersion is the version the copy was taken from, and `via` says
 *     whether the copy is as taken, changed with a reason, or changed without one.
 *   v1.3.0 — 2026-12-04 — 'job' edges: a job the app's own code does, as its builder marked it.
 *   v1.4.0 — 2026-12-04 — 'job' edges are gone again with the pair mechanism.
 *   v1.5.0 — 2026-12-19 — 'hand' edges: a library pack whose job the app does by hand, so the
 *     Libraries page can say how many apps did not find the library.
 */

/** Who depends: an app (fromRef "owner/filename") or a cortex (fromRef its name). */
export type DependencyFromKind = 'app' | 'cortex';
/**
 * What is depended on: a cortex, a server extension, or a library pack (an SDK, vendored or bundle
 * pack from the registry, matched by its include path); 'none' marks a scanned source with no
 * dependencies, and its toName carries the scan generation ('scan:2') so a later, wider scan can
 * tell an old scan from a current one. A 'part' is a Cultivar part: the app does not load it, it
 * holds a copy of it between two marks (services/cultivar/marks.ts). 'hand' is the opposite of a
 * 'pack' edge: the app does NOT load that library pack and writes by hand what the pack does, as
 * the publish check reads it (services/app/hand-rolled.ts). It is never a requirement of the app.
 */
export type DependencyToKind = 'cortex' | 'extension' | 'pack' | 'part' | 'hand' | 'none';

/**
 * How the edge is known. 'source' = read from the bytes; 'manifest' = declared in the app manifest
 * (usesCortex). A 'part' edge says where the app's copy stands: 'copy' = as taken, 'copy-changed' =
 * changed with a reason written under the mark, 'copy-unexplained' = changed with none.
 */
export type DependencyVia = 'source' | 'manifest' | 'copy' | 'copy-changed' | 'copy-unexplained';

export interface DependencyEdge {
  fromKind: DependencyFromKind;
  /** App: "owner/filename". Cortex: its name. */
  fromRef: string;
  /** The version of the source that was scanned: an app's version number, a cortex's manifest version. */
  fromVersion: string;
  toKind: DependencyToKind;
  /** The cortex, extension, pack or part name; '' on the marker row. */
  toName: string;
  /**
   * The version pinned in the address (`name@1.2.0`), or null when the source takes the latest.
   * On a 'part' edge: the 12-character name of the version the copy was taken from.
   */
  toVersion: string | null;
  via: DependencyVia;
  updatedAt: string;
}

export interface DependencyEdgeFilter {
  fromKind?: DependencyFromKind;
  fromRef?: string;
  toKind?: DependencyToKind;
  toName?: string;
}
