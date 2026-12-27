/**
 * @file src/services/app/internal/inline-data.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a publish says when an app carries its pictures, sounds or game data INSIDE
 *   the page instead of as files.
 *
 *   WHY IT EXISTS. On 2026-12-08 a published story game was 2.86 MB in one HTML file: 1.4 MB of
 *   campaign and dialogue JSON in `<script type="application/json">` blocks, and some 740 kB of
 *   pictures as base64 `data:` addresses, part of them inside that JSON. Every player downloads all
 *   of it on every visit, every AI edit reads it, and the owner cannot change a line of dialogue
 *   without publishing the whole app again. The node already serves files anyone can read
 *   (`AIMEAT.assets.upload`, /v1/pub/<owner>/<key>) and the asset manifest lists them, data files
 *   included, but nothing at publish said so: the size note speaks only near the ceiling, and the
 *   runtime refusals of a `data:` address are in libraries such a page never loads.
 *
 *   A WARNING, read from the page's bytes, never a refusal: a small icon or one font inline is
 *   reasonable, and a prototype may keep its data in the page on purpose. It speaks only past a
 *   size worth a person's attention, and it says how much and where.
 *
 *   LINEAR. The page can be megabytes, so it is scanned with indexOf and a character loop, never a
 *   regular expression that can backtrack over the payload.
 * @structure measureInlineData(html) → InlineDataMeasure · inlineDataFindings(html) → AppArtifactFinding[]
 * @usage const hints = inlineDataFindings(html);   // services/app/publish.ts, with the other hints
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-pelien-sis-lt-kaikille-assets-luettelo-pelidata-tulostaulu-y).
 */
import type { AppArtifactFinding } from '../../app-record/artifact-finding.js';
import { elementBodies } from '../../../utils/html-blocks.js';

const PITFALL = 'inline-assets-and-data';

/** Base64 files in the page past this many bytes are worth saying so: a few icons and a font are not. */
export const INLINE_FILES_WARN_BYTES = 200 * 1024;
/** JSON data blocks in the page past this many bytes: a configuration is not, a campaign is. */
export const INLINE_JSON_WARN_BYTES = 100 * 1024;
/** The longest media type with its parameters (`image/svg+xml;charset=utf-8;base64` is 33). */
const MEDIA_TYPE_MAX = 120;

export interface InlineDataMeasure {
  /** `data:…;base64,` addresses in the page, and the characters of their payloads. */
  files: { count: number; bytes: number };
  /** `<script type="application/json">` blocks, and the characters of their bodies. */
  json: { count: number; bytes: number; largest: number };
}

/** A character of a base64 payload (the URL-safe alphabet included). */
function isBase64Char(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57)
    || code === 43 || code === 47 || code === 61 || code === 45 || code === 95;
}

/** Every `data:<type>;base64,` payload in the text: how many, and how many characters in all. */
function base64Payloads(html: string): { count: number; bytes: number } {
  const lower = html.toLowerCase();
  let count = 0;
  let bytes = 0;
  let at = lower.indexOf('data:');
  while (at !== -1) {
    // The media type and its parameters end at the comma, and only a short run is a media type, so
    // the comma is looked for in that run alone: an unbounded search would read to the end of the
    // page from every `data:` that has no comma after it.
    let comma = -1;
    const stop = Math.min(lower.length, at + 5 + MEDIA_TYPE_MAX);
    for (let i = at + 5; i < stop; i++) {
      if (lower.charCodeAt(i) === 44) { comma = i; break; }
    }
    const head = comma === -1 ? '' : lower.slice(at + 5, comma);
    let next = at + 5;
    if (head.endsWith(';base64')) {
      let end = comma + 1;
      while (end < html.length && isBase64Char(html.charCodeAt(end))) end++;
      const size = end - comma - 1;
      if (size > 0) {
        count++;
        bytes += size;
      }
      next = end;
    }
    at = lower.indexOf('data:', next);
  }
  return { count, bytes };
}

/** How much the page carries inline: base64 files anywhere in it, and JSON data blocks. */
export function measureInlineData(html: string): InlineDataMeasure {
  const blocks = elementBodies(html, 'script', attrs => /\btype\s*=\s*["']?application\/json\b/i.test(attrs));
  let jsonBytes = 0;
  let largest = 0;
  for (const body of blocks) {
    jsonBytes += body.length;
    if (body.length > largest) largest = body.length;
  }
  return { files: base64Payloads(html), json: { count: blocks.length, bytes: jsonBytes, largest } };
}

const kb = (n: number): string => `${Math.round(n / 1024)} kB`;

export function inlineDataFindings(html: string): AppArtifactFinding[] {
  const m = measureInlineData(html);
  const parts: string[] = [];
  if (m.files.bytes > INLINE_FILES_WARN_BYTES) {
    parts.push(`${m.files.count} file(s) written into the page as base64 \`data:\` addresses, ${kb(m.files.bytes)}`);
  }
  if (m.json.bytes > INLINE_JSON_WARN_BYTES) {
    parts.push(`${m.json.count} JSON data block(s) (\`<script type="application/json">\`), ${kb(m.json.bytes)}, the largest ${kb(m.json.largest)}`);
  }
  if (!parts.length) return [];
  return [{
    pitfall: PITFALL,
    severity: 'warn',
    message: 'This page carries its content inside itself: ' + parts.join('; ') + '. Every player downloads all of it on '
      + 'every visit, every edit reads it, and a change to one picture or one line of dialogue means publishing the whole app '
      + 'again. Put each file on the node instead: `AIMEAT.assets.upload(file, { app })` stores it at a public address every '
      + 'player reads without signing in, `AIMEAT.assets.library({ app })` lists it (pictures, sounds, fonts, maps, and the '
      + 'game\'s own JSON as kind `data`), and after `await lib.load()` a Phaser game loads the lot with '
      + '`AIMEAT.phaser.preloadPack(this, lib)`; a page '
      + 'without Phaser reads one data file with `lib.json(name)`. Uploading a file again under the same key changes it for '
      + 'every player without a new publish. If the content belongs in the page on purpose, say why to the owner.',
    url: `/v1/appdev/pitfalls/${PITFALL}`,
  }];
}
