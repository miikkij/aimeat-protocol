/**
 * @file test/unit/sdk-audio-sample-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The recorded samples of the audio library (src/static/sdk-libs/audio/index.js,
 *   SAMPLE_NOTES) are files the node serves, and the library's guide lists the same ones. A proof
 *   run builder of 2026-12-19 left the recorded piano out because nothing said which files exist
 *   and the folder has no listing; a guide list written by hand is held to the library's table here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-audio-sample-files.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-19 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLibraryPack } from '../../src/data/library-packs.js';

const AIMEAT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The library's own table, read from its source: instrument → the notes it has a file for. */
function sampleNotes(): Record<string, string[]> {
  const source = readFileSync(resolve(AIMEAT_DIR, 'src/static/sdk-libs/audio/index.js'), 'utf8');
  const block = source.match(/var SAMPLE_NOTES = \{([\s\S]*?)\n\};/);
  if (!block) throw new Error('SAMPLE_NOTES not found in audio/index.js');
  const table: Record<string, string[]> = {};
  for (const row of block[1]!.matchAll(/^\s*'?([a-z-]+)'?: \[([^\]]*)\],$/gm)) {
    table[row[1]!] = [...row[2]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  }
  return table;
}

describe('the audio library\'s recorded samples', () => {
  const table = sampleNotes();

  it('reads the library\'s table', () => {
    expect(Object.keys(table).sort()).toEqual(
      ['bass', 'drums', 'epiano', 'flute', 'guitar', 'guitar-el', 'guitar-steel', 'organ', 'piano', 'strings', 'trumpet']);
  });

  it('every sample the library asks for is a file the node serves', () => {
    const missing: string[] = [];
    for (const [instrument, notes] of Object.entries(table)) {
      for (const note of notes) {
        if (!existsSync(resolve(AIMEAT_DIR, 'public/lib/samples', instrument, note + '.mp3'))) missing.push(`${instrument}/${note}.mp3`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the guide lists the notes of every instrument as the library has them', () => {
    const guide = getLibraryPack('aimeat-audio')!.aiDoc;
    const absent = Object.entries(table).filter(([, notes]) => !guide.includes(notes.join(' '))).map(([name]) => name);
    expect(absent).toEqual([]);
  });
});
