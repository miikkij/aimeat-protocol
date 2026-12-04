/**
 * @file test/unit/cultivar-marks.test.ts
 * @description The name of a Cultivar version and the marks a copy stands between
 *   (src/services/cultivar/marks.ts), held to the format that was settled before the node had any
 *   of it: a command-line tool outside this repository prints the same names for the same texts.
 *   The two texts under test/fixtures/cultivar/ are a real part's two versions, and the names
 *   expected here are the ones that tool prints for them. If one of these changes, every app that
 *   holds a copy would read as changed, so the algorithm is not free to drift.
 * @usage cd aimeat && pnpm vitest run test/unit/cultivar-marks.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-04 — The `cultivar:wrote` mark (jobsIn).
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blocksIn, hashOf, jobsIn, normalise, wrapInMarks, MAX_BLOCKS_PER_SOURCE, MAX_JOB_SENTENCE } from '../../src/services/cultivar/marks.js';
import { extractDependencies, extractPartCopies } from '../../src/services/dependency-map.js';

const fx = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'cultivar');
const v1 = fs.readFileSync(path.join(fx, 'zip-read.v1.part.txt'), 'utf8');
const v2 = fs.readFileSync(path.join(fx, 'zip-read.v2.part.txt'), 'utf8');

describe('a version is named by its text', () => {
  it('names the two versions of a real part as the settled format does', () => {
    expect(hashOf(v1)).toBe('968b68544a2f');
    expect(hashOf(v2)).toBe('e8da9eadd86d');
  });

  it('does not count line ends, shared indentation, trailing spaces or empty lines at the ends', () => {
    const indented = '\r\n\r\n' + v1.split('\n').map((l) => (l ? `      ${l}   ` : l)).join('\r\n') + '\r\n\r\n';
    expect(hashOf(indented)).toBe('968b68544a2f');
  });

  it('counts indentation that only some lines have', () => {
    expect(hashOf('a\n  b')).not.toBe(hashOf('a\nb'));
    expect(normalise('  a\n    b\n')).toBe('a\n  b');
  });

  it('gives an empty text for a text of empty lines', () => {
    expect(normalise('\n  \n\t\n')).toBe('');
  });
});

describe('a copy stands between two marks', () => {
  const page = (inner: string) => `<script>\n  /* cultivar:begin zip-read 968b68544a2f */\n${inner}\n  /* cultivar:end zip-read */\n</script>`;
  const indent = (t: string) => t.split('\n').map((l) => `  ${l}`).join('\n');

  it('reads a copy as taken, whatever the page indents it by', () => {
    const [b] = blocksIn(page(indent(v1)));
    expect(b).toMatchObject({ part: 'zip-read', taken: '968b68544a2f', now: '968b68544a2f', why: null });
  });

  it('reads a changed copy, and its reason when the app wrote one', () => {
    const changed = v1.replace('if (eocd < 0) return null;', 'if (eocd < 0) return [];');
    const [bare] = blocksIn(page(indent(changed)));
    expect(bare!.now).not.toBe(bare!.taken);
    expect(bare!.why).toBeNull();
    const [reasoned] = blocksIn(page(`  /* cultivar:changed This app shows\n     an empty list. */\n${indent(changed)}`));
    expect(reasoned!.why).toBe('This app shows an empty list.');
    // The reason line is not part of the copy: the copy has the same name with it and without it.
    expect(reasoned!.now).toBe(bare!.now);
  });

  it('a reason line on a copy that was not changed leaves it as taken', () => {
    const [b] = blocksIn(page(`  /* cultivar:changed nothing yet */\n${indent(v1)}`));
    expect(b!.now).toBe(b!.taken);
  });

  it('wrapInMarks writes what blocksIn reads back as taken', () => {
    const [b] = blocksIn(wrapInMarks('zip-read', hashOf(v2), v2));
    expect(b).toMatchObject({ part: 'zip-read', taken: 'e8da9eadd86d', now: 'e8da9eadd86d' });
  });

  it('an opening mark with no closing mark is not a copy, and the copy after it is still read', () => {
    const text = `/* cultivar:begin lost-part 000000000000 */\nvar a = 1;\n${page(indent(v1))}`;
    expect(blocksIn(text).map((b) => b.part)).toEqual(['zip-read']);
  });

  it('reads two parts in one source in the order they stand', () => {
    const text = `${page(indent(v1))}\n/* cultivar:begin other-part aaaaaaaaaaaa */\nvar x;\n/* cultivar:end other-part */`;
    expect(blocksIn(text).map((b) => b.part)).toEqual(['zip-read', 'other-part']);
  });

  it('a source of many opening marks is read in bounded work', () => {
    // One name opened 20 000 times and never closed, then 20 000 different names never closed:
    // the first is searched for once, the second stops at the count of opening marks.
    const many = '/* cultivar:begin lost-part 000000000000 */\n'.repeat(20_000);
    const names = Array.from({ length: 20_000 }, (_, i) => `/* cultivar:begin lost-${i} 000000000000 */`).join('\n');
    const started = Date.now();
    expect(blocksIn(many)).toEqual([]);
    expect(blocksIn(names)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
    const closed = '/* cultivar:begin p-1 000000000000 */x/* cultivar:end p-1 */'.repeat(MAX_BLOCKS_PER_SOURCE + 50);
    expect(blocksIn(closed).length).toBe(MAX_BLOCKS_PER_SOURCE);
  });
});

describe('what the dependency map records for an app', () => {
  const page = (code: string, reason = '') => `<script>/* cultivar:begin zip-read 968b68544a2f */\n${reason}${code}\n/* cultivar:end zip-read */</script>`;
  const changed = v1.replace('return null;', 'return [];');

  it('is the version taken and where the copy stands', () => {
    expect(extractPartCopies(page(v1))).toEqual([{ name: 'zip-read', taken: '968b68544a2f', state: 'copy' }]);
    expect(extractPartCopies(page(changed))[0]!.state).toBe('copy-unexplained');
    expect(extractPartCopies(page(changed, '/* cultivar:changed why */\n'))[0]!.state).toBe('copy-changed');
    expect(extractPartCopies('<p>no parts</p>')).toEqual([]);
  });

  it('one row per part, by the copy that most needs a look', () => {
    expect(extractPartCopies(page(v1) + page(changed))).toEqual([{ name: 'zip-read', taken: '968b68544a2f', state: 'copy-unexplained' }]);
  });
});

describe('a job the own code of an app does, as its builder marked it', () => {
  it('reads the job name and the sentence of each mark, once per job', () => {
    const src = `<script>
  /* cultivar:wrote business-id-check Checks a Finnish business ID
     and its check digit. */
  function check() {}
  /* cultivar:wrote invoice-total Adds up the rows of an invoice. */
  /* cultivar:wrote business-id-check A second mark of the same job. */
</script>`;
    expect(jobsIn(src)).toEqual([
      { job: 'business-id-check', what: 'Checks a Finnish business ID and its check digit.' },
      { job: 'invoice-total', what: 'Adds up the rows of an invoice.' },
    ]);
  });

  it('skips a mark with no sentence or a name that is no job name, and cuts a long sentence', () => {
    expect(jobsIn('/* cultivar:wrote lonely */ /* cultivar:wrote Bad_Name Does things. */')).toEqual([]);
    const long = jobsIn(`/* cultivar:wrote long-one ${'word '.repeat(200)}*/`)[0]!;
    expect(long.what.length).toBe(MAX_JOB_SENTENCE);
  });

  it('the dependency map carries the jobs beside the copies', () => {
    const found = extractDependencies('<script>/* cultivar:wrote invoice-total Adds up the rows of an invoice. */</script>');
    expect(found.jobs).toEqual([{ job: 'invoice-total', what: 'Adds up the rows of an invoice.' }]);
  });
});
