/**
 * @file src/services/app/listing-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of the words an app's owner wrote about the app: its name, its
 *   descriptions, its longer text and its tags. The app list, the app read, the similar apps, the copies
 *   of an app, its news and the discovery answers (its tools too) give another account's words to an AI,
 *   so they carry the field the memory reads carry (Jouni, 2026-12-27).
 *
 *   This file says which words those are. Who gets the marks, and the marks themselves, are in
 *   services/content/app-words-risk.ts, which the apps of a team ask too.
 * @structure appWordsOf(app) · discoveredAppWords(entry) · newsWordsOf(news)
 * @usage const { rows, warning } = await appRowsForReader(deps, callerOf(req), result, r => ({ owner: r.owner, filename: r.filename, words: appWordsOf(r.manifest) }));
 * @version-history
 *   2026-12-28 — The marks themselves moved to services/content/app-words-risk.ts (security review portion 88, F-4).
 *   2026-12-27 — An app's tool in discovery (discoveredAppWords) and an app's news (newsWordsOf).
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 9).
 */
import type { AppManifest } from '../../storage/types/apps.js';
import type { AppWords } from '../content/app-words-risk.js';

// For test/unit/app-listing-risk.test.ts, which asks for it here. Code in src/ imports app-words-risk.ts.
export { appWordsRisk } from '../content/app-words-risk.js';

/** The words of an app that a listing or a read of it hands out, from its manifest (a stored one may lack any of them). */
export function appWordsOf(manifest: Partial<AppManifest> | null | undefined): unknown[] {
  const m = manifest ?? {};
  return [m.name, m.description, ...Object.values(m.descriptions ?? {}), m.about?.text, ...(Array.isArray(m.tags) ? m.tags : [])];
}

/**
 * The app words of a discovery entry, or null for an entry of another type (its source decides what it
 * shows). An app's tool (`tool`) is described by the app's owner too, so its name and description count.
 */
export function discoveredAppWords(e: { type: string; owner: string; id: string; title: string; description: string; tags: readonly string[] }): AppWords | null {
  return e.type === 'app' || e.type === 'tool' ? { owner: e.owner, filename: e.id, words: [e.title, e.description, ...e.tags] } : null;
}

/** The words an app's news hands out: the version label, what the last versions changed and the draft's notice. */
export function newsWordsOf(news: { label?: string; changes: ReadonlyArray<{ what: string }>; draft?: { notice?: { text: string } } | null }): unknown[] {
  return [news.label, ...news.changes.map(c => c.what), news.draft?.notice?.text];
}
