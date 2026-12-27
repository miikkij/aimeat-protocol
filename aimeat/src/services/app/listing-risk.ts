/**
 * @file src/services/app/listing-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of the words an app's owner wrote about the app: its name, its
 *   descriptions, its longer text and its tags. The app list, the app read, the similar apps, the copies
 *   of an app, its news and the discovery answers (its tools too) give another account's words to an AI,
 *   so they carry the field the memory reads carry (Jouni, 2026-12-27).
 *
 *   WHO GETS IT. An AI reader, for an app of another account or another server. The account holder in
 *   person, a reader with no sign-in and the app owner's own agents get the answer as it was.
 *
 *   MARKS ONLY. The words are read as `external`, which no rule holds (content/internal/risk-held.ts), so
 *   the name and the address of an app are never left out. An app with nothing to say about carries no
 *   field: a catalogue page has up to 200 apps, and an empty field on each would double its size.
 * @structure AppWords · RiskFields · appWordsOf(app) · appWordsRisk(deps, reader, apps) ·
 *   appRowsForReader(deps, reader, rows, wordsOf) · discoveredAppWords(entry) · newsWordsOf(news)
 * @usage const { rows, warning } = await appRowsForReader(deps, callerOf(req), result, r => ({ owner: r.owner, filename: r.filename, words: [r.name] }));
 * @version-history
 *   2026-12-27 — An app's tool in discovery (discoveredAppWords) and an app's news (newsWordsOf).
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 9).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppManifest } from '../../storage/types/apps.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { riskForRead, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content-risk/risk-types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One app's words: `owner` is a GHII or an account name of this node, `words` what its owner wrote. */
export interface AppWords { owner: string; filename: string; words: readonly unknown[] }

/** What an answer about one app carries beside it. */
export interface RiskFields { content_risk?: ContentRisk; content_risk_warning?: string }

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

const saysSomething = (r: ContentRisk | null): boolean => !!r && (r.marked || r.marks.length > 0 || !!r.unchecked);

/**
 * The marks of each app's words, in the order given, and the answer's one warning line. `reader` is null
 * for a caller with no sign-in, as on the read of a public memory record.
 */
export async function appWordsRisk(
  deps: Deps, reader: RiskReader | null, apps: readonly AppWords[],
): Promise<{ risks: Array<ContentRisk | null>; warning: string | null }> {
  const none = { risks: apps.map(() => null), warning: null };
  if (!reader || reader.inPerson) return none;
  const full = (owner: string): string => ownerGhiiOf(owner.includes('@') ? owner : `${owner}@${deps.config.nodeId}`);
  const outside = apps.map((app, at) => ({ app, at })).filter(({ app }) => full(app.owner) !== reader.ownerGhii);
  if (!outside.length) return none;
  const read = await riskForRead(deps, reader, outside.map(({ app }) => ({
    subject: { kind: 'external' as const, owner: reader.ownerGhii, ref: `app:${app.owner}/${app.filename}` },
    text: app.words.filter((w): w is string => typeof w === 'string' && !!w.trim()).join('\n\n'),
  })));
  const risks: Array<ContentRisk | null> = none.risks;
  outside.forEach(({ at }, i) => { const r = read.items[i] ?? null; if (saysSomething(r)) risks[at] = r; });
  return { risks, warning: read.warning };
}

/** The rows of a list with the marks of the apps they are about; a row `wordsOf` answers null for is left as it is. */
export async function appRowsForReader<R extends object>(
  deps: Deps, reader: RiskReader | null, rows: readonly R[], wordsOf: (row: R) => AppWords | null,
): Promise<{ rows: Array<R & RiskFields>; warning: RiskFields }> {
  const about = rows.map(wordsOf);
  const { risks, warning } = await appWordsRisk(deps, reader, about.filter((a): a is AppWords => a !== null));
  let next = 0;
  return {
    rows: rows.map((row, i) => { const risk = about[i] ? risks[next++] : null; return risk ? { ...row, content_risk: risk } : row; }),
    warning: warning ? { content_risk_warning: warning } : {},
  };
}
