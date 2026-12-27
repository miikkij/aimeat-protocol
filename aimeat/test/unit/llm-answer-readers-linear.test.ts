/**
 * @file test/unit/llm-answer-readers-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The readers of a model's answer (services/ai/llm-strip.ts and the callers of its patterns)
 *   take time in proportion to the answer, and read what the patterns they replace read (security
 *   review portion 31, F-7fbf1ab321).
 *   - DENIAL: answers of 200 000 characters that made the patterns quadratic are read at once;
 *   - KEPT: on 40 000 small random texts of fences, words and brackets the result is the same as
 *     the patterns gave, written out here as they were.
 * @usage cd aimeat && pnpm exec vitest run test/unit/llm-answer-readers-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import * as strip from '../../src/services/ai/llm-strip.js';
import { extractHtml } from '../../src/services/visibility/behaviour-fixer.js';
import { parseWelcomeMat } from '../../src/services/welcome/mat-parse.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const { stripCodeblock } = strip;
const F = '```';

/** stripCodeblock as it was before the readers were made linear. */
function before(text: string): string {
    if (!text) return text;
    const trimmed = text.trim();
    const fenceCount = (trimmed.match(/^```/gm) || []).length;
    if (fenceCount === 2) {
        const match = trimmed.match(/^```[^\n]*\n([\s\S]*?)```\s*$/);
        if (match) return match[1].trim();
        const looseMatch = trimmed.match(/```[^\n]*\n([\s\S]*?)```/);
        if (looseMatch) return looseMatch[1].trim();
    }
    if (fenceCount > 2) {
        const outerMatch = trimmed.match(/^```\s*\n([\s\S]*)\n```\s*$/);
        if (outerMatch) return outerMatch[1].trim();
        const blocks: Array<{ lang: string; content: string }> = [];
        for (const m of trimmed.matchAll(/```(\w*)\s*\n([\s\S]*?)```/g)) blocks.push({ lang: m[1], content: m[2].trim() });
        if (blocks.length >= 2) {
            const yaml = blocks.find(b => b.lang === 'yaml' || b.lang === 'yml');
            const js = blocks.filter(b => b.lang === 'javascript' || b.lang === 'js' || b.lang === '');
            if (yaml && js.length > 0 && js.some(b => /^\/\/\s*actions\//m.test(b.content))) {
                return yaml.content + '\n' + js.map(b => b.content).join('\n');
            }
            return blocks.map(b => b.content).join('\n\n');
        }
        const stripped = trimmed.replace(/^```\w*\s*$/gm, '').trim();
        return stripped !== trimmed ? stripped : trimmed;
    }
    return trimmed;
}

// The bounds read the thread's CPU time, so waiting for a core beside other runs does not count.
const N = 200_000;
const WITHIN_MS = 1500;

describe('a model\'s answer is read in linear time', () => {
    it.each([
        ['an outer fence and a long run of empty lines', `${F}${'\n'.repeat(N)}x\n${F}a\n${F}b\nend`],
        ['a block that never closes after a long run of empty lines', `${F}a\nx\n${F}\ny\n${F}js${'\n'.repeat(N)}end`],
        ['many fences on one line', `${F}\n${F}\n${F}\n${`${F} `.repeat(N / 4)}`],
        ['one long run of backticks', `${F}\n${F}\n${F}x\n${'`'.repeat(N)}`],
    ])('DENIAL: stripCodeblock on %s', (_name, text) => {
        expect(cpuMs(() => stripCodeblock(text))).toBeLessThan(WITHIN_MS);
    });

    it.each([['{'], ['['], ['{[']])('DENIAL: the JSON of an answer that only opens %s', (open) => {
        const text = open.repeat(N / open.length);
        expect(cpuMs(() => { expect(strip.jsonIn(text)).toBeNull(); expect(strip.jsonObjectIn(text)).toBeNull(); })).toBeLessThan(WITHIN_MS);
    });

    it('DENIAL: the HTML of an answer and of a pasted welcome page', () => {
        expect(cpuMs(() => expect(extractHtml(`${F}${'\n'.repeat(N)}x`)).toBeNull())).toBeLessThan(WITHIN_MS);
        expect(cpuMs(() => parseWelcomeMat(`${F}${' '.repeat(N)}x`))).toBeLessThan(WITHIN_MS);
    });
});

/** Texts built from the pieces the patterns decide on, from a fixed seed. */
function* texts(count: number, pieces: string[]): Generator<string> {
    let seed = 20261222;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    for (let i = 0; i < count; i++) {
        let out = '';
        for (let k = next(14); k >= 0; k--) out += pieces[next(pieces.length)];
        yield out;
    }
}

describe('KEPT: the readers read what the patterns read', () => {
    it('stripCodeblock', () => {
        const pieces = [F, F, `\n${F}`, `\n${F}`, `${F}yaml\n`, `${F}js\n`, '\n', '\n\n', ' ', '\r\n', 'word', '// actions/a', '`', '{}'];
        for (const text of texts(40_000, pieces)) {
            const want = before(text);
            const got = stripCodeblock(text);
            if (got !== want) expect({ text, got }).toEqual({ text, got: want });
        }
    });

    it('jsonIn and jsonObjectIn', () => {
        for (const text of texts(40_000, ['{', '}', '[', ']', 'a', '\n', ' '])) {
            const want = [/\{[\s\S]*\}|\[[\s\S]*\]/.exec(text)?.[0] ?? null, /\{[\s\S]*\}/.exec(text)?.[0] ?? null];
            const got = [strip.jsonIn(text), strip.jsonObjectIn(text)];
            if (got[0] !== want[0] || got[1] !== want[1]) expect({ text, got }).toEqual({ text, got: want });
        }
    });

    it('fencedBlocks reads the blocks of the two HTML patterns', () => {
        const pieces = [F, `\n${F}`, 'html', 'HTML', 'js', '\n', '\n\n', ' ', '\t', '\r\n', 'word', '`'];
        for (const text of texts(40_000, pieces)) {
            const want = /```(?:html)?\s*\n([\s\S]*?)```/i.exec(text)?.[1].trim();
            const [first] = strip.fencedBlocks(text, (head) => /^(html)?$/i.test(head.trimEnd()));
            if (first?.body.trim() !== want) expect({ text, got: first?.body.trim() }).toEqual({ text, got: want });
            const all = [...text.matchAll(/```[ \t]*([a-zA-Z0-9]*)[ \t]*\r?\n([\s\S]*?)```/g)].map(m => `${m[1]}:${m[2]}`);
            const read = [...strip.fencedBlocks(text, (h) => /^[a-zA-Z0-9]*$/.test(h.trim()))].map(b => `${b.head.trim()}:${b.body}`);
            if (read.join('|') !== all.join('|')) expect({ text, read }).toEqual({ text, read: all });
        }
    });
});
