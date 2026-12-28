/**
 * @file src/services/data-map-record/app-space-parts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads each part of an app's own space (`app:<appId>`), as the app's data map
 *   declares it. A part is a key prefix or a file folder; the longest prefix that matches a key or a
 *   path decides, and a key or path no part names is for the app's builders only.
 *
 *   The audiences are app-wide: `public` (anyone, also signed out), `signed-in` (an account of this
 *   node), `members` (the app's roster), `builders` (the owner, the co-developers and the owner's
 *   agents). There is no team inside an app space: a team's data belongs in its organism.
 * @structure APP_SPACE_AUDIENCES · AppSpaceAudience · AppSpacePart · AppSpaceParts · audienceOfPart ·
 *   audienceWhileClosed · appSpacePartProblems
 * @usage const audience = audienceOfPart(map?.space, { kind: 'files', path: 'art/ship.png' });
 * @version-history
 *   2026-12-28 — audienceWhileClosed (security review portion 85, C-4).
 *   v1.1.0 — 2026-12-08 — `parts` may be absent when the space declares only row spaces
 *     (app-space-rows.ts, phase 2).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */

export const APP_SPACE_AUDIENCES = ['public', 'signed-in', 'members', 'builders'] as const;
export type AppSpaceAudience = typeof APP_SPACE_AUDIENCES[number];

/** One part of the app space and who reads it on the live side. */
export interface AppSpacePart {
  kind: 'keys' | 'files';
  /** A key prefix (`levels.`) or a file folder (`art/`). Empty names every key or every file. */
  prefix: string;
  audience: AppSpaceAudience;
  /** In the app's own words, what the part holds: "the level files", "the sounds". */
  holds?: string;
}

/** The data map's app-level `space` field. */
export interface AppSpaceParts {
  parts: AppSpacePart[];
}

/** The most parts one data map may declare. */
export const APP_SPACE_MAX_PARTS = 100;

/** The audience of one key or file path on the live side: the longest matching prefix, else builders. */
export function audienceOfPart(
  space: AppSpaceParts | null | undefined, part: { kind: 'keys' | 'files'; path: string },
): AppSpaceAudience {
  let best: AppSpacePart | null = null;
  for (const p of Array.isArray(space?.parts) ? space!.parts : []) {
    if (!p || p.kind !== part.kind || typeof p.prefix !== 'string') continue;
    if (!(APP_SPACE_AUDIENCES as readonly string[]).includes(p.audience)) continue;
    if (!part.path.startsWith(p.prefix)) continue;
    if (!best || p.prefix.length > best.prefix.length) best = p;
  }
  return best?.audience ?? 'builders';
}

/**
 * The audience a change in a part of a closed app is told to (services/app-access/access.ts appClosureOf):
 * the builders, whose streams live.ts then asks for the owner alone. An app that only its owner's closed
 * account closes and that an organism's members keep (`kept`) tells the part's own audience, and a public
 * part as a signed-in one, because a public change goes to every stream without a question.
 */
export function audienceWhileClosed(audience: AppSpaceAudience, at: { closed: boolean; kept?: boolean }): AppSpaceAudience {
  if (!at.closed) return audience;
  return !at.kept ? 'builders' : audience === 'public' ? 'signed-in' : audience;
}

/** What is wrong with a declared `space` field, one sentence each; empty when nothing is. */
export function appSpacePartProblems(space: unknown): string[] {
  if (space === undefined || space === null) return [];
  const parts = (space as { parts?: unknown }).parts;
  // A space that declares only row spaces (app-space-rows.ts) names no parts.
  if (parts === undefined) return [];
  if (!Array.isArray(parts)) return ['space.parts must be a list of { kind, prefix, audience }.'];
  if (parts.length > APP_SPACE_MAX_PARTS) return [`space.parts holds ${parts.length} parts; at most ${APP_SPACE_MAX_PARTS} are read.`];
  const problems: string[] = [];
  const seen = new Set<string>();
  parts.forEach((p, i) => {
    const part = p as Partial<AppSpacePart> | null;
    if (!part || (part.kind !== 'keys' && part.kind !== 'files')) { problems.push(`space.parts[${i}].kind must be "keys" or "files".`); return; }
    if (typeof part.prefix !== 'string' || part.prefix.length > 200) { problems.push(`space.parts[${i}].prefix must be text of at most 200 characters.`); return; }
    if (!(APP_SPACE_AUDIENCES as readonly string[]).includes(part.audience as string)) {
      problems.push(`space.parts[${i}].audience must be one of ${APP_SPACE_AUDIENCES.join(', ')}.`);
      return;
    }
    const id = `${part.kind}:${part.prefix}`;
    if (seen.has(id)) problems.push(`space.parts[${i}] names ${part.kind} "${part.prefix}" a second time; the first one is read.`);
    seen.add(id);
  });
  return problems;
}
