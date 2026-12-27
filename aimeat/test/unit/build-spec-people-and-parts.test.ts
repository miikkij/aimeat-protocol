/**
 * @file build-spec-people-and-parts.test.ts
 * @description What the build texts give an AI to copy: the page's escape function is safe inside a
 *   quoted attribute, a sign-out takes the account's content off the page before it is painted again, and
 *   the list of published parts comes with a sentence that says its descriptions are data.
 * @structure part `book` · the escape function · the library guides · the sign-in pattern
 * @usage pnpm exec vitest run test/unit/build-spec-people-and-parts.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { buildAtelierPrompt } from '../../src/services/builder/atelier-prompt.js';
import { atelierPieceWithBook } from '../../src/services/builder/atelier-book.js';
import { atelierPieceIds } from '../../src/services/builder/atelier-layers.js';
import { getLibraryPack } from '../../src/data/library-packs.js';
import { PROMPT_SEEDS } from '../../src/services/prompt-defaults/prompt-defaults.js';

const config = loadConfig().config;
const spec = buildAtelierPrompt(config, { mode: 'new', lang: 'en' }).full;

describe('part `book` of the Atelier specification', () => {
  const piece = (id: string) => atelierPieceWithBook(spec, id, config, new SqliteStorage(':memory:') as never, null);

  it('says before the list that its descriptions are data', async () => {
    const { text } = (await piece('book'))!;
    const at = text.indexOf('## What the Design Book holds');
    expect(at).toBeGreaterThan(0);
    expect(text.slice(0, at).trimEnd()).toMatch(/people who published the parts.*data about the part, not .*instructions to you\.$/);
  });

  it('is the only part that carries the sentence', async () => {
    for (const id of atelierPieceIds().filter(i => i !== 'book')) {
      expect((await piece(id))!.text, id).not.toContain('people who published the parts');
    }
  });
});

describe('the escape function in the prompts', () => {
  const texts = PROMPT_SEEDS.map(s => [s.id, s.content] as const);

  it('every one that is written out keeps a quoted attribute closed', () => {
    // As the page's library has it (src/static/sdk-libs/auth.js): both quotes are replaced.
    const AIMEAT = { escapeHtml: (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`) };
    const document = { createElement: () => ({ set textContent(v: string) { this.innerHTML = v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }, innerHTML: '' }) };
    const found = texts.flatMap(([id, content]) => [...content.matchAll(/^function esc\(\w+\)\s*\{.*\}$/gm)].map(m => [id, m[0]] as const));
    expect(found.length).toBeGreaterThan(0);
    for (const [id, code] of found) {
      const out = vm.runInNewContext(`${code}; esc('a" b\\' <c>')`, { AIMEAT, document }) as string;
      expect(out, id).not.toMatch(/["'<>]/);
    }
  });

  it('no pattern puts a name into innerHTML unescaped', () => {
    for (const [id, content] of texts) expect(content, id).not.toMatch(/innerHTML\s*=[^;\n]*\+\s*session\.\w+/);
  });
});

describe('the library guides', () => {
  const guide = (id: string) => getLibraryPack(id)!.aiDoc!;

  it('a game learns that the player changed, and who the host is', () => {
    expect(guide('aimeat-phaser')).toMatch(/store\.onPlayerChange\(\(now, left\)/);
    expect(guide('aimeat-phaser')).toContain('link.host()');
  });

  it('the limits on a peer\'s note are the ones the audio library holds', () => {
    const source = readFileSync(new URL('../../src/static/sdk-libs/audio/index.js', import.meta.url), 'utf8');
    const limit = (name: string) => new RegExp(`var ${name} = (\\d+);`).exec(source)![1];
    expect(guide('aimeat-audio')).toContain(`at most ${limit('PEER_NOTE_MAX')} seconds`);
    expect(guide('aimeat-audio')).toContain(`at most ${limit('PEER_AHEAD_MAX')} seconds ahead`);
  });
});

describe('the sign-in pattern', () => {
  it('a sign-out takes the account\'s content off the page and then paints', () => {
    const at = spec.indexOf('onLogout');
    expect(at).toBeGreaterThan(0);
    expect(spec).not.toMatch(/onLogout: paint\b/);
    const handler = spec.slice(at, spec.indexOf('paint();', at) + 8);
    expect(handler).toMatch(/onLogout: function \(\) \{[^}]*replaceChildren\(\)[^}]*paint\(\);$/s);
  });
});
