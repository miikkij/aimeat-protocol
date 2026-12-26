/**
 * @file test/unit/cultivar-marks-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description blocksIn reads a source in work linear in its length, whatever its marks (security review
 *   portion 71, F-ed7e23b51a): 2000 opening marks of distinct names, none closed, in front of a large
 *   source searched the rest of the source once per name. The reading of copies is held by
 *   cultivar-marks.test.ts.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/cultivar-marks-linear.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-ed7e23b51a).
 */
import { describe, it, expect } from 'vitest';
import { blocksIn, wrapInMarks, MAX_OPENING_MARKS } from '../../src/services/cultivar/marks.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

describe('blocksIn reads in linear work', () => {
  it('2000 distinct unclosed opening marks in front of 16 MB of source', () => {
    const marks = Array.from({ length: MAX_OPENING_MARKS }, (_, i) => `/* cultivar:begin lost-${i} 000000000000 */`).join('\n');
    const pad = 'x'.repeat(16 * 1024 * 1024);
    const text = `${marks}\n${pad}`;
    const started = threadCpuMs();
    expect(blocksIn(text)).toEqual([]);
    expect(threadCpuMs() - started).toBeLessThan(1000);
  });

  it('use kept: each copy is closed by the first closing mark of its own name after it', () => {
    const a = wrapInMarks('part-a', 'aaaaaaaaaaaa', 'var a = 1;');
    const b = wrapInMarks('part-b', 'bbbbbbbbbbbb', 'var b = 2;');
    const text = `/* cultivar:begin part-b bbbbbbbbbbbb */ never closed before a\n${a}\n${b}\n/* cultivar:end part-a */\n${a}`;
    const blocks = blocksIn(text);
    // part-b's first opening mark closes at b's closing mark, and the text between is that copy.
    expect(blocks.map((x) => x.part)).toEqual(['part-b', 'part-a']);
    expect(blocks[0]!.code).toContain('var a = 1;');
    expect(blocks[1]!.code).toBe('var a = 1;');
  });
});
