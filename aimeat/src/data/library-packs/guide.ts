/**
 * @file src/data/library-packs/guide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a library's guide is served to an AI. Every guide starts with the same opening:
 *   when to use the library, when not, and the smallest working example as a code block with the
 *   lines that load it. A long guide is also served as a core and parts an AI reads on demand: the
 *   guide's own text is never changed, ./guide-sections.ts only names where each part starts.
 *
 *   Measured on 2026-12-19 over the 63 AIMEAT-made libraries: 40 guides were one unbroken line, none
 *   had a code block, 7 named an example, and the longest were 32 000, 20 000 and 15 000 characters.
 *   Of the apps made after each library existed, most wrote by hand what a library does, so the
 *   first lines of a guide now answer the question the builder has: is this the library I need.
 * @structure guideOpening() · guideParts() · renderGuide() · GuidePart
 * @usage import { renderGuide, guideParts } from '../data/library-packs/guide.js';
 *   const { text } = renderGuide(pack, config.baseUrl, { view: 'core' }, requires);
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial.
 */
import type { LibraryPack } from './types.js';
import { GUIDE_SECTIONS } from './guide-sections.js';
import { trimOf } from '../../utils/trim-end.js';

export interface GuidePart {
  /** The address word: `GET /v1/library-packs/<id>?part=<id>`. */
  id: string;
  title: string;
  /** One sentence that tells an AI whether it needs this part. */
  what: string;
  text: string;
}

const atBase = (text: string, baseUrl: string): string => text.replaceAll('{{BASE_URL}}', baseUrl.replace(/\/+$/, ''));

const slug = (title: string): string => trimOf(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-');

/**
 * The opening every guide starts with, or '' for a pack that has none of the three. `requires` are
 * the packs this one needs loaded first, so the example's code block runs as it stands.
 */
export function guideOpening(pack: LibraryPack, baseUrl: string, requires: LibraryPack[] = []): string {
  if (!pack.useWhen && !pack.notWhen && !pack.example) return '';
  let s = '';
  if (pack.useWhen) s += 'USE IT WHEN ' + pack.useWhen + '\n';
  if (pack.notWhen) s += 'NOT WHEN ' + pack.notWhen + '\n';
  if (pack.example) {
    const load = [...new Set([...requires.flatMap(r => r.include), ...pack.include])].map(l => atBase(l, baseUrl));
    s += 'SMALLEST WORKING EXAMPLE:\n```html\n' + load.join('\n') + '\n<script>\n' + pack.example + '\n</script>\n```\n';
  }
  return s + '\n';
}

/**
 * A guide as its core and its parts. A pack without sections, or one whose guide no longer holds a
 * section's start, is all core: a guide is never served with a piece missing because a start moved
 * (test/unit/library-guide.test.ts fails on a start that is not found exactly once).
 */
export function guideParts(pack: LibraryPack): { core: string; parts: GuidePart[] } {
  const sections = GUIDE_SECTIONS[pack.id];
  if (!sections?.length) return { core: pack.aiDoc, parts: [] };
  const starts = sections.map(s => pack.aiDoc.indexOf(s.at));
  if (starts.some((at, i) => at < 0 || (i > 0 && at <= starts[i - 1]))) return { core: pack.aiDoc, parts: [] };
  const parts = sections.map((s, i) => ({
    id: slug(s.title),
    title: s.title,
    what: s.what,
    text: pack.aiDoc.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : undefined).trim(),
  }));
  return { core: pack.aiDoc.slice(0, starts[0]).trim(), parts };
}

/**
 * The guide text for one request. No option: the opening and the whole guide, as before 2026-12-19
 * with the opening added. `view: 'core'`: the opening, the core and one line per part. `part`: that
 * part alone, or null when the guide has no such part.
 */
export function renderGuide(
  pack: LibraryPack, baseUrl: string, opts: { view?: 'core'; part?: string } = {}, requires: LibraryPack[] = [],
): { text: string; parts: GuidePart[] } | null {
  const base = baseUrl.replace(/\/+$/, '');
  const { core, parts } = guideParts(pack);
  if (opts.part !== undefined) {
    const one = parts.find(p => p.id === opts.part);
    return one ? { text: `${pack.id}, part "${one.title}". ${one.what}\n\n` + atBase(one.text, base), parts } : null;
  }
  const opening = guideOpening(pack, base, requires);
  if (opts.view !== 'core' || parts.length === 0) return { text: opening + atBase(pack.aiDoc, base), parts };
  const index = parts.map(p => `- \`${p.id}\`: ${p.title}. ${p.what} (${p.text.length} characters)`).join('\n');
  return {
    text: opening + atBase(core, base)
      + `\n\nTHE REST OF THIS GUIDE IS IN PARTS. Read the one the app needs with GET ${base}/v1/library-packs/${pack.id}?part=<id>, `
      + `or the whole guide with GET ${base}/v1/library-packs/${pack.id}:\n` + index + '\n',
    parts,
  };
}
