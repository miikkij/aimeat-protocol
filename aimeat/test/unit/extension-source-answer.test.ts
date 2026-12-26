/**
 * @file test/unit/extension-source-answer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension's source as one tool answer (services/extension/source-answer.ts): each
 *   script once, inside the answer limit, the others named, and one script read in parts that join
 *   back to the code byte for byte. The large case has the size of the largest real extension measured
 *   on 2026-12-18: 72 actions, each its own script, 16.5 MB together.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-source-answer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { ExtensionRecord } from '../../src/storage/interface.js';
import { extensionSource, extensionScript, noSuchScript } from '../../src/services/extension/source-answer.js';
import { TOOL_ANSWER_CHARS_DEFAULT } from '../../src/models/answer-budget.js';

function extension(codes: string[]): ExtensionRecord {
  return {
    name: 'alice-tools', version: '1.0.0', description: 'Tools', author: 'alice', status: 'active',
    requiredApis: [], config: {}, installedBy: 'alice@test-node', installedAt: '2026-12-26T00:00:00.000Z',
    actions: codes.map((scriptContent, i) => ({ id: `act${i}`, method: 'POST', path: `/act${i}`, inputSchema: {}, outputSchema: {}, scriptContent })),
  } as unknown as ExtensionRecord;
}

/** About `kb` kB of code with quotes and line breaks, which take two characters in JSON. */
const code = (i: number, kb: number) => `// ${i}\n` + 'const s = "a";\n'.repeat(Math.ceil((kb * 1024) / 15));

/** Read one script to its end, checking each answer's size on the way. */
function readAll(ext: ExtensionRecord, script: string, limit: number): string {
  let out = '';
  let offset = 0;
  for (let i = 0; i < 100; i++) {
    const part = extensionScript(ext, script, offset, limit)!;
    expect(JSON.stringify(part).length).toBeLessThanOrEqual(limit);
    expect(part.offset).toBe(offset);
    out += part.content;
    if (part.next_offset === undefined) return out;
    expect(part.next_offset).toBeGreaterThan(offset);
    offset = part.next_offset;
  }
  throw new Error('the script did not end');
}

describe('extensionSource', () => {
  it('a small extension is answered whole, and actions with the same code share one script', () => {
    const src = extensionSource(extension(['A', 'B', 'A']), TOOL_ANSWER_CHARS_DEFAULT);
    expect(src.source_complete).toBe(true);
    expect(src.scripts_left_out).toBeUndefined();
    expect(src.scripts).toEqual({ 'act0.js': 'A', 'act1.js': 'B' });
    expect(parseYaml(src.manifest).actions.map((a: { script: string }) => a.script)).toEqual(['act0.js', 'act1.js', 'act0.js']);
  });

  it('the largest real extension fits in one answer, and every script it left out is readable', () => {
    const codes = Array.from({ length: 72 }, (_, i) => code(i, 229));
    const ext = extension(codes);
    const src = extensionSource(ext, TOOL_ANSWER_CHARS_DEFAULT);
    expect(JSON.stringify(src).length).toBeLessThanOrEqual(TOOL_ANSWER_CHARS_DEFAULT);
    expect(src.source_complete).toBe(false);
    const left = src.scripts_left_out!;
    expect(Object.keys(src.scripts).length + left.length).toBe(72);
    for (const { script, chars } of [left[0]!, left.at(-1)!]) {
      const whole = readAll(ext, script, TOOL_ANSWER_CHARS_DEFAULT);
      expect(whole.length).toBe(chars);
      expect(whole).toBe(codes[Number(/\d+/.exec(script)![0])]);
    }
  });

  it('two hundred small scripts at a low operator limit stay inside it', () => {
    const src = extensionSource(extension(Array.from({ length: 200 }, (_, i) => code(i, 1))), 60_000);
    expect(JSON.stringify(src).length).toBeLessThanOrEqual(60_000);
    expect(Object.keys(src.scripts).length).toBeGreaterThan(0);
    expect(src.scripts_left_out!.length).toBeGreaterThan(0);
  });

  it('no limit (0 in the setting) answers everything', () => {
    const src = extensionSource(extension(Array.from({ length: 5 }, (_, i) => code(i, 229))), Number.POSITIVE_INFINITY);
    expect(src.source_complete).toBe(true);
    expect(Object.keys(src.scripts)).toHaveLength(5);
  });
});

describe('extensionScript', () => {
  it('a character of two units is never cut in half', () => {
    const text = '🙂'.repeat(5_000);
    const ext = extension([text]);
    const first = extensionScript(ext, 'act0.js', 0, 4_001)!;
    expect(first.content.length % 2).toBe(0);
    expect(readAll(ext, 'act0.js', 4_001)).toBe(text);
  });

  it('an unknown name is no script, and the refusal names the ones there are', () => {
    const ext = extension(['A', 'B']);
    expect(extensionScript(ext, 'other.js', 0, 10_000)).toBeNull();
    expect(extensionScript(ext, 'constructor', 0, 10_000)).toBeNull();
    expect(noSuchScript(ext, 'other.js')).toContain('act0.js, act1.js');
  });

  it('an offset past the end answers an empty last part', () => {
    const part = extensionScript(extension(['AB']), 'act0.js', 99, 10_000)!;
    expect(part).toMatchObject({ offset: 2, content: '', chars: 2 });
    expect(part.next_offset).toBeUndefined();
  });
});
