/**
 * @file test/unit/page-markdown-links.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one-pass reader of a Markdown text's links is written twice, for the node
 *   (src/utils/markdown-link.ts) and for its pages (public/js/services/markdown-links.js), because a
 *   page loads no module of src/. This test holds them together: the same links on the same texts. And
 *   the images of a text that are files of this node (public/js/services/node-file-address.js) are found
 *   and replaced in time in proportion to the text's size.
 * @usage cd aimeat && pnpm exec vitest run test/unit/page-markdown-links.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portions 81 and 82).
 */
import { describe, expect, it } from 'vitest';
import { linkSpans, replaceLinks, type LinkShape } from '../../src/utils/markdown-link.js';
import { cpuMs } from '../helpers/thread-cpu.js';

// @ts-expect-error a browser module under public/ with no declaration file
const page = await import('../../public/js/services/markdown-links.js') as unknown as {
  linkSpans: typeof linkSpans; replaceLinks: typeof replaceLinks; dropTags: (t: string) => string; trimEndOf: (t: string, marks: string) => string;
};
// @ts-expect-error a browser module under public/ with no declaration file
const files = await import('../../public/js/services/node-file-address.js') as unknown as {
  FILE_ROUTES: string[]; nodeImages: (md: string, starts: string[]) => Array<{ written: string; file: string }>;
  showImages: (md: string, starts: string[], shown: Map<string, string>) => string;
};

describe('the page and the node read the same links', () => {
  const PARTS = ['![', '[', ']', '(', ')', '](', '](/v1/storage/a', '](/v1/pub/bob/', 'a', 'b c', ' ', '\n', '!', '/'];
  let seed = 82;
  const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const texts = Array.from({ length: 20_000 }, () => Array.from({ length: 1 + next(14) }, () => PARTS[next(PARTS.length)]).join(''));
  const accept = (_text: string, address: string) => address.startsWith('/v1/');
  const shapes: LinkShape[] = [{ open: '[' }, { open: '![' }, { open: '![', noSpace: true }, { open: '![', noSpace: true, accept }, { open: '[', accept }];
  for (const shape of shapes) {
    it(`${JSON.stringify(shape)}${shape.accept ? ', only some addresses' : ''}`, () => {
      let links = 0;
      for (const text of texts) {
        const own = linkSpans(text, shape);
        links += own.length;
        expect(page.linkSpans(text, shape), JSON.stringify(text)).toEqual(own);
        expect(page.replaceLinks(text, shape, (t, a) => `<${t}|${a}>`)).toBe(replaceLinks(text, shape, (t, a) => `<${t}|${a}>`));
      }
      expect(links).toBeGreaterThan(200);
    });
  }
});

describe('the images that are files of this node', () => {
  const N = 200_000;
  const texts: Record<string, string> = {
    'image marks that never close': '!['.repeat(N / 2),
    'file addresses that never close': '![](/v1/pub/o/a'.repeat(N / 15),
    'file addresses before one close': `${'![](/v1/pub/o/a'.repeat(N / 15)})`,
    'other addresses before one close': `${'![](/v1/x'.repeat(N / 9)})`,
    'a run of dot parts in one address': `![](/v1/pub/${'../'.repeat(N / 3)})`,
  };
  for (const [name, text] of Object.entries(texts)) {
    it(`are looked for in proportion to the text: ${name}`, () => {
      expect(cpuMs(() => files.showImages(text, files.FILE_ROUTES, new Map(files.nodeImages(text, files.FILE_ROUTES).map(f => [f.written, 'blob:x']))))).toBeLessThan(250);
    });
  }
  it('an ordinary large document with a thousand images shows each of them', () => {
    const text = Array.from({ length: 1000 }, (_, i) => `## Part ${i}\n\nSome [text](https://example.com/${i}) and ![Figure ${i}](/v1/storage/f-${i}.png) here.\n`).join('\n');
    const found = files.nodeImages(text, files.FILE_ROUTES);
    expect(found).toHaveLength(1000);
    const out = files.showImages(text, files.FILE_ROUTES, new Map(found.map((f, i) => [f.written, `blob:${i}`])));
    expect(out).toBe(text.replace(/\/v1\/storage\/f-(\d+)\.png/g, 'blob:$1'));
  });
});
