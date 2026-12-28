/**
 * @file src/services/content/app-words-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of the words an app's owner wrote about the app, for every list that
 *   names apps: the app lists (services/app/), and the apps of a team (services/team/). The two folders
 *   cannot import each other, so what both ask is here.
 *
 *   WHO GETS IT. An AI reader, for an app of another account or another server. The account holder in
 *   person, a reader with no sign-in and the app owner's own agents get the answer as it was.
 *
 *   MARKS ONLY. The words are read as `external`, which no rule holds (./internal/risk-held.ts), so
 *   the name and the address of an app are never left out. An app with nothing to say about carries no
 *   field: a catalogue page has up to 200 apps, and an empty field on each would double its size.
 * @structure AppWords · RiskFields · appWordsRisk(deps, reader, apps) · appRowsForReader(deps, reader, rows, wordsOf)
 * @usage const { rows, warning } = await appRowsForReader(deps, callerOf(req), result, r => ({ owner: r.owner, filename: r.filename, words: [r.name] }));
 * @version-history
 *   v1.0.0 — 2026-12-28 — Moved unchanged out of services/app/listing-risk.ts, so that the apps of a team
 *     are marked by the same function (security review portion 88, F-4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import type { ContentRisk } from '../content-risk/risk-types.js';
import { riskForRead, type RiskReader } from './risk-read.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One app's words: `owner` is a GHII or an account name of this node, `words` what its owner wrote. */
export interface AppWords { owner: string; filename: string; words: readonly unknown[] }

/** What an answer about one app carries beside it. */
export interface RiskFields { content_risk?: ContentRisk; content_risk_warning?: string }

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
