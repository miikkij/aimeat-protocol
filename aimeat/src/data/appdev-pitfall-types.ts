/**
 * @file appdev-pitfall-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of a curated appdev pitfall: AppdevPitfallScope and AppdevPitfallEntry,
 *   moved verbatim from appdev-pitfalls.ts on 2026-10-17 to keep that registry under 800 lines when
 *   team-data-in-personal-memory joined it. appdev-pitfalls.ts re-exports both, so every importer
 *   keeps its import.
 * @structure CHECKED_5_0 · AppdevPitfallScope · AppdevPitfallEntry · PitfallCover
 * @usage import type { AppdevPitfallEntry } from './appdev-pitfall-types.js';
 * @version-history
 *   v1.3.0 — 2026-12-30 — CHECKED_5_0, the stamp of the watch round of 2026-12-30.
 *   v1.2.0 — 2026-12-29 — retiredBy: what retired an outdated curated entry, as a learned entry's
 *     retired_by says. PitfallCover: served text that says what a learned entry says, so the research
 *     lists leave the entry out and name the text (services/appdev/internal/pitfall-covers.ts).
 *   v1.1.0 — 2026-11-21 — enforcedBy: the publish check that enforces an entry, which leaves it out
 *     of the research overview.
 *   v1.0.0 — 2026-10-17 — Moved verbatim from appdev-pitfalls.ts.
 */

/**
 * The watch round of 2026-12-30: every active curated entry was read against the code of 5.0.0. Each
 * tool, address, template and call it names was looked up, and the check that enforces it was run.
 */
export const CHECKED_5_0 = { verifiedAt: '2026-12-30', verifiedVersion: '5.0.0' } as const;

/** Facet a pitfall applies to. Kept small and app-build-shaped on purpose. */
export type AppdevPitfallScope =
  | 'app'       // single-file HTML app itself
  | 'auth'      // login / session / identity from an app origin
  | 'ext'       // sandboxed extensions
  | 'cortex'    // cortex layer / libs
  | 'iam'       // apps with their own users/roles (aimeat-iam)
  | 'realtime'  // AimeatRealtime multiplayer
  | 'ai'        // AI calls from apps
  | 'mobile'    // mobile / viewport / keyboard
  | 'publish';  // publishing & updating apps over MCP

export interface AppdevPitfallEntry {
  /** Stable kebab-case id (referenced from prompts and learned-KB dedup). */
  id: string;
  title: string;
  /** What the builder observes when they hit it. */
  symptom: string;
  /** What to do instead. */
  fix: string;
  appliesTo: AppdevPitfallScope[];
  severity: 'info' | 'warn' | 'critical';
  source: 'curated';
  /** Entries can be superseded without deletion: outdated drops from default views. */
  status?: 'active' | 'outdated';
  /** Pointer into repo docs for maintainers (not served meaningfully to agents). */
  docRef?: string;
  updatedAt: string;
  /**
   * The day somebody last checked this entry against the platform code, and the node version that
   * code was. `updatedAt` says when the WORDS changed; these say whether the words are still true.
   * A registry nobody re-reads goes stale in silence: on 2026-09-13 one learned entry of 166 was
   * marked outdated, while three that described fixed code were still telling builders to work
   * around it.
   */
  verifiedAt?: string;
  verifiedVersion?: string;
  /**
   * The publish check that enforces this entry (a lint rule id or finding code). Such an entry is
   * shown where the check fires, at publish, and the research overview leaves it out of the list a
   * builder reads before building (services/appdev/overview.ts).
   */
  enforcedBy?: string;
  /**
   * With status outdated: what retired the entry (the skill section or check that now says it, or
   * "general web craft" for advice that is not about AIMEAT). GET /v1/appdev/pitfalls/{id} still opens it.
   */
  retiredBy?: string;
}

/**
 * Served text that says what a learned pitfall says. A learned entry it names leaves the research
 * lists (aimeat_appdev_pitfall_list, GET /v1/appdev/pitfalls/index, the overview's learned section)
 * and is named there with `covered_by`; it still opens by its key, and `enforced: true` lists it
 * again. Nothing is written to the entry, which belongs to the owner who reported it.
 */
export interface PitfallCover {
  /**
   * Where the text is served, as a builder asks for it: a skill and its section
   * (`node:aimeat-extension-builder#4`), a section of the build specification
   * (`build-app-atelier/verify`) or a library's guide (`library-pack:three`).
   */
  at: string;
  /** The learned entries the text covers, each as `category/slug`. */
  pitfalls: readonly string[];
}
