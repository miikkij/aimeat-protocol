/**
 * @file test/unit/read-yaml.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared reader of YAML that accounts, apps, packages and skills send (utils/read-yaml.ts):
 *   the time it takes grows with the text and not with the square of its keys, errors or aliases; a text over
 *   the limits is refused before it is parsed; and every manifest, definition and skill in this repository,
 *   and text in any script, reads exactly as the `yaml` library reads it.
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-1, V6-5).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, parseAllDocuments } from 'yaml';
import {
  readYaml, readYamlDocument, readYamlStream, YAML_FRONT_MATTER_MAX_BYTES, YAML_MAX_BYTES, YamlTooLargeError,
} from '../../src/utils/read-yaml.js';
import { parseSkillMd } from '../../src/services/skill/md.js';
import { parseCsm } from '../../src/services/csm/csm-parser.js';
import { parseMsm } from '../../src/services/csm/msm-parser.js';
import { parseCortexManifest } from '../../src/services/cortex-record/manifest.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { cortexComponentsOf } from '../../src/services/component-memory/package-component-collisions.js';
import { csmPartOf } from '../../src/services/component/internal/declared-parts.js';
import { rebindSkillMd } from '../../src/services/component/package-skill-component.js';
import { fromSigma } from '../../src/services/usage-watch/sigma.js';
import type { AimeatConfig } from '../../src/config.js';

/** The processor time of this thread, so a busy machine does not decide the answer. */
function cpuMs(fn: () => unknown): number {
  const started = process.threadCpuUsage();
  fn();
  const used = process.threadCpuUsage(started);
  return (used.user + used.system) / 1000;
}
const fill = (bytes: number, line: (i: number) => string): string => {
  const out: string[] = [];
  for (let i = 0, size = 0; size < bytes; i++) { const l = line(i); out.push(l); size += l.length; }
  return out.join('');
};
const said = (fn: () => unknown): string => { try { fn(); } catch (err) { return (err as Error).message; } return '(no error)'; };
/** The library took 6 s for 128 kB of keys, 24 s for 256 kB of anchors and 43 s for 256 kB of commas. */
const FAST_MS = 2500;
const keys = fill(180 * 1024, i => `k${i}: 1\n`);

describe('time grows with the text', () => {
  const shapes: Record<string, string> = {
    'keys of one map': keys,
    'keys of one flow map': `{${fill(180 * 1024, i => `k${i}: 1,`)}}`,
    'commas, each an error': `[${fill(180 * 1024, () => ',')}`,
    'anchors that name nothing, each an error': fill(180 * 1024, () => '& '),
    'the keys of an !!omap': `%YAML 1.1\n---\n!!omap [${fill(180 * 1024, i => `k${i}: 1,`)}]`,
    'an alias for each anchor': fill(180 * 1024, i => `- &a${i} 1\n- *a${i}\n`),
    'nested brackets': '['.repeat(100_000),
  };
  for (const [name, text] of Object.entries(shapes)) {
    it(name, () => {
      expect(cpuMs(() => { try { readYaml(text); } catch { /* refused is as good as read */ } })).toBeLessThan(FAST_MS);
    });
  }

  it('each caller is fast with 180 kB of keys', () => {
    const config = { nodeId: 'test-node' } as unknown as AimeatConfig;
    expect(cpuMs(() => parseCsm(keys)), 'csm').toBeLessThan(FAST_MS);
    expect(cpuMs(() => parseMsm(keys)), 'msm').toBeLessThan(FAST_MS);
    expect(cpuMs(() => parseCortexManifest(keys, 'alice')), 'cortex').toBeLessThan(FAST_MS);
    expect(cpuMs(() => buildExtensionRecordFromManifest(keys, {}, config, 'alice', '2026-12-30T00:00:00Z')), 'extension').toBeLessThan(FAST_MS);
    expect(cpuMs(() => cortexComponentsOf(keys)), 'package part').toBeLessThan(FAST_MS);
    expect(cpuMs(() => csmPartOf(keys)), 'package csm').toBeLessThan(FAST_MS);
    expect(cpuMs(() => fromSigma(keys)), 'sigma').toBeLessThan(FAST_MS);
  });

  it('a SKILL.md whose front matter is over the limit is refused BAD_YAML at once', () => {
    const md = `---\nname: my-skill\ndescription: d\nmetadata:\n${fill(1024 * 1024, i => ` k${i}: v\n`)}---\nbody`;
    const ms = cpuMs(() => { expect(() => parseSkillMd(md)).toThrow(expect.objectContaining({ code: 'BAD_YAML' })); });
    expect(ms).toBeLessThan(200);
    expect(rebindSkillMd(md, 'app:alice/shop.html')).toBe(md);
  });
});

describe('the limits', () => {
  it('a text over the size is refused in bytes, before it is parsed', () => {
    expect(() => readYaml(`a: ${'x'.repeat(YAML_MAX_BYTES)}`)).toThrow(YamlTooLargeError);
    expect(() => readYaml('傷'.repeat(30_000), YAML_FRONT_MATTER_MAX_BYTES)).toThrow(/larger than 64 kB/);
  });

  it('more tokens than the limit are refused, and one long text of the same size is read', () => {
    expect(() => readYaml(fill(900 * 1024, () => '- a\n'))).toThrow(YamlTooLargeError);
    const prompt = fill(900 * 1024, () => '  Reply in the language of the reader, in short sentences.\n');
    expect(readYaml(`content: |\n${prompt}`)).toEqual({ content: prompt.replace(/^ {2}/gm, '') });
  });

  it('aliases that would multiply the document are refused, also over lists of empty lists', () => {
    const laugh = ['a0: &a0 [[], []]', ...Array.from({ length: 30 }, (_, i) => `a${i + 1}: &a${i + 1} [*a${i}, *a${i}]`)].join('\n');
    expect(said(() => readYaml(laugh))).toContain('Excessive alias count');
    expect(said(() => readYaml('a: &a [*a]'))).toContain('Unresolved alias');
    expect(said(() => readYaml('a: *nothing'))).toBe(said(() => parse('a: *nothing')));
    expect(said(() => readYaml(`b: &b [1]\nc: [${'*b, '.repeat(101)}]`))).toBe(said(() => parse(`b: &b [1]\nc: [${'*b, '.repeat(101)}]`)));
  });
});

describe('what reads as before', () => {
  it('a key written twice is refused with the words, line and column of the library', () => {
    for (const text of ['a: 1\nb: 2\na: 3\n', 'x:\n  y: 1\n  y: 2\n', '{a: 1, b: 2, a: 3}', '1: a\n1: b\n', '- {k: 1}\n- {k: 1, "k": 2}\n', '键: 1\n键: 2\n']) {
      expect(said(() => readYaml(text)), text).toBe(said(() => parse(text)));
      expect(said(() => readYaml(text)), text).toContain('Map keys must be unique at line');
    }
    expect(said(() => readYaml('? \n? \n'))).toContain('Map keys must be unique at line');
    // The same key in two maps is two keys.
    expect(readYaml('- {k: 1}\n- {k: 2}\n')).toEqual([{ k: 1 }, { k: 2 }]);
    expect(readYaml('a: {k: 1}\nb: {k: 1}\nk: 2')).toEqual({ a: { k: 1 }, b: { k: 1 }, k: 2 });
  });

  it('every other fault has the message of the library', () => {
    const bad = ['description: one: two', 'a: [1, 2', 'a: b\n c: d', '\ta: 1', 'a: "x', '- a\nb: 1', 'a: 1\n---\nb: 2', `${'x'.repeat(90)}: a: b`,
      `k: ${'ö'.repeat(70)} : ${'y'.repeat(90)}: z`, 'a: |x\n b', '@a', 'a: 1\n  - 2\n', '%BAD\n---\na: [', 'a: b: c\r\nd: 1\r\n'];
    for (const text of bad) expect(said(() => readYaml(text)), text).toBe(said(() => parse(text)));
  });

  it('text in any script, comments, anchors, blocks and an empty text', () => {
    const texts = ['', '# only a comment\n', 'title: 我能吞下玻璃而不傷身體\n"مفتاح": قيمة\nemoji: 👨‍👩‍👧‍👦 𠜎\n',
      'base: &b {role: owner, n: [1, 2.5, true, null, ~]} # shared\nother: *b\n', 'a: >-\n  one\n  two\n\nb: |\n  x: y\n',
      '%YAML 1.1\n---\nb: &b {x: 1}\nc: {<<: *b, y: yes}\n', '&k key: 1\nlist: [*k]\n', '? [a, b]\n: 1\n', '"just a text"', '42', '2026-12-30'];
    for (const text of texts) expect(readYaml(text), text).toEqual(parse(text));
  });

  it('a stream of documents reads as before, a repeated key and a broken document included', () => {
    const text = 'a: 1\n---\nb: 2\nb: 3\n---\nc: [1\n---\n- 4\n';
    expect(readYamlStream(text)).toEqual(parseAllDocuments(text).map(d => d.toJS() as unknown));
  });

  it('a document that is changed keeps its comments and its order', () => {
    const doc = readYamlDocument('# top\nb: 1 # one\na: 2\n');
    doc.set('c', 3);
    expect(doc.toString()).toBe('# top\nb: 1 # one\na: 2\nc: 3\n');
  });

  it('a manifest of 750 kB with Chinese texts and 2000 fields is read', () => {
    const long = '我能吞下玻璃而不傷身體 '.repeat(10);
    const text = fill(330 * 1024, i => `field_${i}:\n  type: string\n  description: "${long}"\n`);
    expect(Buffer.byteLength(text)).toBeGreaterThan(750 * 1024);
    const read = readYaml(text) as Record<string, { description: string }>;
    expect(Object.keys(read).length).toBeGreaterThan(1900);
    expect(read.field_7.description).toBe(long);
  });

  it('every manifest, definition and skill in this repository reads as before, far under the limits', () => {
    const root = resolve(__dirname, '../../..');
    const files: string[] = [];
    const walk = (dir: string): void => {
      if (!existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'dist') continue;
        const at = join(dir, e.name);
        if (e.isDirectory()) walk(at);
        else if (/\.ya?ml$|^SKILL\.md$/.test(e.name)) files.push(at);
      }
    };
    for (const dir of ['packages', 'skills', 'docs', '.claude/skills', 'aimeat/public/cortex-bundled', 'aimeat/test/fixtures', 'tools']) walk(join(root, dir));
    expect(files.length).toBeGreaterThan(40);
    let largest = 0;
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const yaml = file.endsWith('SKILL.md') ? /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '' : text;
      if (!file.endsWith('SKILL.md')) largest = Math.max(largest, statSync(file).size);
      else expect(yaml.length, file).toBeLessThan(YAML_FRONT_MATTER_MAX_BYTES / 4);
      let before: unknown;
      try { before = parse(yaml, { logLevel: 'error' }); } catch { expect(said(() => readYaml(yaml)), file).toBe(said(() => parse(yaml))); continue; }
      expect(readYaml(yaml), file).toEqual(before);
    }
    expect(largest).toBeLessThan(YAML_MAX_BYTES / 4);
  });
});
