/**
 * @file test/unit/linear-text-readers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The readers that replaced patterns whose time grew with the square of the text give the
 *   pattern's own answer on thousands of small texts, and read a text of 200,000 characters at once.
 *   The old pattern stands beside each reader here as the reference (security review portion 98, V6).
 * @usage pnpm exec vitest run test/unit/linear-text-readers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { runsWithBreakAsSpace, trimEndOf, trimLineEnds, trimOf } from '../../src/utils/trim-end.js';
import { withoutToolParameters } from '../../src/services/chat/internal/tool-markers.js';
import { stripCodeblock } from '../../src/services/ai/llm-strip.js';
import { insertAt, replaceRange, findSections } from '../../src/services/workspace/internal/doc-markdown.js';
import { parsePaste } from '../../src/services/team/prompt.js';
import { checkDesignSpecMarkdown } from '../../src/services/app/design-spec.js';
import { describeUpstreamError } from '../../src/services/mcp-client/internal/upstream-error.js';
import { describeShape } from '../../src/services/builder/app-agent-context.js';
import { saidOf, sourceOf } from '../../src/services/visibility/internal/answer-test-questions.js';
import { slugify } from '../../src/services/company/company-service.js';
import { normalise } from '../../src/services/cultivar/marks.js';
import { cpuNow } from '../helpers/cpu-time.js';

/** Texts of up to `most` pieces, the same ones on every run. */
function texts(pieces: string[], count: number, most: number): string[] {
  let seed = 98;
  const next = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((seed / 2_147_483_648) * n); };
  return Array.from({ length: count }, () => Array.from({ length: next(most) }, () => pieces[next(pieces.length)]).join(''));
}
const same = (all: string[], now: (s: string) => unknown, before: (s: string) => unknown) => {
  for (const s of all) expect(now(s), JSON.stringify(s)).toEqual(before(s));
};

describe('each reader answers as the pattern it replaced', () => {
  const plain = texts(['a', ' ', '\t', '\n', '\r', '\u2028', '-', '-', '中', '"', '_', '.'], 4000, 12);

  it('the ends of a text and of its lines', () => {
    same(plain, s => trimEndOf(s, ' \t'), s => s.replace(/[ \t]+$/, ''));
    same(plain, s => trimOf(s, '-'), s => s.replace(/^-+|-+$/g, ''));
    same(plain, s => trimOf(s, '"'), s => s.replace(/^"+|"+$/g, ''));
    same(plain, trimLineEnds, s => s.replace(/[ \t]+$/gm, ''));
    same(plain, runsWithBreakAsSpace, s => s.replace(/\s*\n+\s*/g, ' '));
  });

  it("the pieces of a tool call in a chat answer", () => {
    const pieces = ['string="', 'string="', '"', '="', ' ', ' ', '\n', 'a', 'name', '=', 'id"', '\t'];
    same(texts(pieces, 20_000, 12), withoutToolParameters, s => s.replace(/(?:[^\s"]*="[^"\n]*"|[^\s"]+")\s+string="[^\n]*/g, ''));
  });

  it('a fenced answer', () => {
    same(texts(['```', '```', '`', '\n', '\n', 'yaml', ' ', 'a'], 8000, 10), stripWhole, stripWholeBefore);
  });

  it('a heading and an inserted block of a document', () => {
    const headings = texts(['#', '#', ' ', '\t', 'a', '\r', '中'], 4000, 8).map(s => `## ${s}`);
    same(headings, s => findSections(s).map(h => h.heading), s => [(/^ {0,3}(#{1,6})(?:[ \t]+([^]*))?$/.exec(s.replace(/\r$/, ''))?.[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim()]);
    same(plain, s => insertAt('x\n\n', 3, `b${s}`), s => `x\n\n${`b${s}`.replace(/[ \t\r\n]+$/, '').replace(/^[\r\n]+/, '')}\n`);
    same(plain, s => replaceRange(`a${s}`, 0, s.length + 1, `b${s}`), s => `b${s}`.replace(/[ \t\r\n]+$/, '') + (/\s*$/.exec(`a${s}`)?.[0] ?? ''));
  });

  it('a pasted team line', () => {
    const before = (raw: string) => { const m = /^\s*[-*]?\s*(DECISION|OPEN|BLOCKER|WAITING)\s*:\s*(.+)$/i.exec(raw); return m ? m[2].split('|')[0].trim() : ''; };
    same(texts(['OPEN', 'open', ':', ' ', ' ', '-', '*', 'a', '|', '\t', '中'], 8000, 9), s => parsePaste(s)[0]?.title ?? '', before);
  });

  it('a source line, a slug and a cultivar', () => {
    same(texts(['Source: ', 'source:', 'https://a.fi/x', '.', ',', ' ', '\n', 'a'], 4000, 9), s => [saidOf(s), sourceOf(s)], s => {
      const line = /^\s*(?:source|lähde|fuente)\s*:\s*(.*)$/im; const url = /https?:\/\/[^\s<>"')\]]+/i;
      const said = line.exec(s)?.[1] ?? ''; const found = url.exec(said)?.[0] ?? (said ? null : url.exec(s)?.[0]) ?? null;
      return [s.replace(line, '').replace(/\s+/g, ' ').trim(), found ? found.replace(/[.,;]+$/, '').slice(0, 500) : null];
    });
    expect(slugify('--Åbo & Söner Oy--')).toBe('abo-soner-oy');
    expect(normalise('  a \t\r\n    b  \n\n')).toBe('a\n  b');
  });
});

/** Only the whole-answer case: two fences, one at each end. */
const isWhole = (s: string) => (s.trim().match(/^```/gm) ?? []).length === 2 && /^```[^\n]*\n([\s\S]*?)```\s*$/.test(s.trim());
const stripWhole = (s: string) => (isWhole(s) ? stripCodeblock(s) : null);
const stripWholeBefore = (s: string) => (isWhole(s) ? /^```[^\n]*\n([\s\S]*?)```\s*$/.exec(s.trim())![1].trim() : null);

describe('a text of 200,000 characters is read at once', () => {
  const N = 200_000;
  const spaces = `a${' '.repeat(N)}b`;
  const reads: Array<[string, () => unknown]> = [
    ['spaces inside a line', () => trimLineEnds(spaces)],
    ['a dashed name', () => slugify(`a${'-'.repeat(N)}b`)],
    ['a cultivar', () => normalise(spaces)],
    ['a design spec', () => checkDesignSpecMarkdown(spaces)],
    ['a chat answer with no space in it', () => withoutToolParameters('a'.repeat(N))],
    ['a chat answer of nothing but marks', () => withoutToolParameters('string="'.repeat(N / 8))],
    ['a fence before many spaces', () => stripCodeblock(`\`\`\`\n${'``` '.repeat(N / 4)}\n\`\`\` x`)],
    ['a heading of a document', () => findSections(`# a${' '.repeat(N)}b`)],
    ['a block put into a document', () => insertAt('x', 1, spaces)],
    ['a section replaced', () => replaceRange(spaces, 0, N, spaces)],
    ['a pasted line', () => parsePaste(`-${' '.repeat(N)}x\nOPEN:${' '.repeat(N)}\u2028`)],
    ['an answer of another server', () => describeUpstreamError(new Error(`https://${'a.'.repeat(N)}`))],
    ['the empty lines of a result', () => describeShape(`${'\n'.repeat(N)}a`)],
    ['the empty lines of a model answer', () => saidOf(`${'\n'.repeat(N)}a`)],
  ];
  it.each(reads)('%s', (_name, read) => {
    const started = cpuNow();
    read();
    // The patterns took from 4 to 40 seconds here. One pass takes a few milliseconds.
    expect(cpuNow() - started).toBeLessThan(1_000);
  });
});

describe('an error of another server keeps no secret', () => {
  it('the cut never leaves half an address or half a key', () => {
    const long = `${'word '.repeat(798)}https://alice:SECRETSECRET@files.example/x?key=SECRET`;
    expect(describeUpstreamError(new Error(long))).not.toContain('SECRET');
    expect(describeUpstreamError(new Error(`https://alice:${'SECRET'.repeat(2_000)}@files.example/`))).not.toContain('SECRET');
    expect(describeUpstreamError(new Error('failed at https://alice:pw@files.example/x?key=1 (HTTP 401): body'))).toBe('failed at https://files.example/… (HTTP 401)');
  });
});
