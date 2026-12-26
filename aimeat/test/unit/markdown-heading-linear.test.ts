/**
 * @file test/unit/markdown-heading-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The first heading of a text as its name, in a search hit (services/librarian.ts), in the
 *   structure overview (services/structure/overview.ts) and as a section's name in the approval inbox
 *   (services/organism/operations/approval-context.ts): reading it costs time in proportion to the line, and it is
 *   the heading the pattern before it gave.
 * @usage cd aimeat && pnpm exec vitest run test/unit/markdown-heading-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-8e0cbc9f81).
 */
import { describe, expect, it } from 'vitest';
import { titleOf } from '../../src/services/librarian.js';
import { entryTitle } from '../../src/services/structure/overview.js';
import { sectionChange } from '../../src/services/organism/operations/approval-context.js';

/** Many spaces, then a character a line can hold and `.` does not match. */
const slowLine = (spaces: number): string => `# a${' '.repeat(spaces)}\u2028b`;
const ms = (work: () => unknown): number => {
  const from = performance.now();
  work();
  return performance.now() - from;
};

describe('the time it takes to read a heading', () => {
  // The pattern took 0.4 s and more at 1,000 spaces, and eight times that for each doubling.
  for (const [name, line] of [['a line separator', slowLine(1000)], ['a carriage return', `# a${' '.repeat(1000)}\rb`]]) {
    it(`a search hit's title, ${name} after many spaces`, () => {
      expect(ms(() => titleOf({ markdown: line }, 'k'))).toBeLessThan(150);
      expect(ms(() => titleOf(line, 'k'))).toBeLessThan(150);
    });
    it(`an overview entry's title, ${name} after many spaces`, () => {
      expect(ms(() => entryTitle({ markdown: line }, 'k'))).toBeLessThan(150);
    });
    it(`an approval's section names, ${name} after many spaces`, () => {
      expect(ms(() => sectionChange('', line))).toBeLessThan(150);
    });
  }
  // The sizes above stay small on purpose: at ten times the size the pattern took minutes.
});

describe('what the heading of a text is', () => {
  // The three functions as they were, the reference for what they answer.
  const before = (md: string): string | null => {
    for (const line of md.split('\n')) {
      const m = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
      if (m) return m[1].trim();
      if (line.trim()) return line.trim();
    }
    return null;
  };
  const clipped = (s: string): string => {
    const one = s.replace(/\s+/g, ' ').trim();
    return one.length > 80 ? `${one.slice(0, 79)}…` : one;
  };
  const sectionsBefore = (md: string): string[] => {
    const names: string[] = [];
    let fenced = false;
    for (const line of md.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      const h = fenced ? null : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
      if (h && !names.includes(h[1])) names.push(h[1]);
    }
    return names;
  };
  const agrees = (md: string): void => {
    // A text value with no heading is named by its own text, a blank one by the fallback.
    const expected = md.trim() ? clipped(before(md) || md.trim()) : 'fallback';
    if (titleOf(md, 'fallback') !== expected) expect(titleOf(md, 'fallback'), JSON.stringify(md)).toBe(expected);
    if (entryTitle(md, 'fallback') !== expected) expect(entryTitle(md, 'fallback'), JSON.stringify(md)).toBe(expected);
    // A heading is `changed` against an empty text when it has a body; the marker gives each one.
    const withBodies = md.split('\n').map(l => `${l}\nbody`).join('\n');
    const names = sectionChange('', withBodies).changed;
    if (names.join('|') !== sectionsBefore(withBodies).join('|')) expect(names, JSON.stringify(md)).toEqual(sectionsBefore(withBodies));
  };

  it('is the same as before for the headings a document holds', () => {
    for (const md of [
      '# Title', '## Title ##', '### Title #', '#### C# and F#', '# C #', '# a # b #', '# #', '# ###', '## #1 issue', '#NoSpace', '####### Seven',
      '   # Indented', '    # Code block', '\t# Tab', '#\tTab after', '#   Many   spaces   ', '# Title\r\n\r\nText\r\n', '#', '#  ', '#   \nText after an empty heading',
      '\n\n# After blank lines\n', 'Plain first line\n# Then a heading', '# Työn otsikko: ääkköset ja 日本語 🚀', '# **Bold** title', '# Title {#id}', '', '   ',
      '```\n# in code\n```\n# Real', '# Same\n# Same\n## Other', '# Title\u00a0', '\ufeff# With a byte order mark', `# ${'long '.repeat(60)}`,
    ]) agrees(md);
    expect(titleOf({ markdown: '\n## C# and F# ##\r\ntext' }, 'k')).toBe('C# and F#');
  });

  it('is the same as before for every line of up to seven of the characters that decide it', () => {
    const alphabet = [' ', '#', 'a', '\r', '\u2028'];
    let checked = 0;
    const walk = (line: string, left: number): void => {
      agrees(line);
      checked++;
      if (left) for (const c of alphabet) walk(line + c, left - 1);
    };
    walk('', 7);
    expect(checked).toBe((5 ** 8 - 1) / 4);
  });
});
