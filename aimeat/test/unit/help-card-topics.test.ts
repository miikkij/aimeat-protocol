/**
 * @file test/unit/help-card-topics.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description topicsFromCardHtml reads the topics a published business card names in its JSON-LD
 *   blocks, and its time grows linearly with the page. A member writes their own card, up to the
 *   page size limit, and GET /v1/help/me reads it on the node's main thread, so a page built from
 *   many unclosed `<script` tags must not stall the node (unit review of 2026-12-10, F-e0259d0b43).
 * @usage cd aimeat && pnpm exec vitest run test/unit/help-card-topics.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-10 — Initial
 */
import { describe, it, expect } from 'vitest';
import { topicsFromCardHtml } from '../../src/services/help-record/participants.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const ld = (value: unknown, attrs = 'type="application/ld+json"'): string =>
  `<script ${attrs}>${JSON.stringify(value)}</script>`;

describe('topicsFromCardHtml: the topics of a business card', () => {
  it('reads knowsAbout, skills and skill from every JSON-LD block, in any letter case and quote style', () => {
    const html = [
      '<html><head>',
      ld({ '@type': 'Person', knowsAbout: ['Entra', 'PostgreSQL'] }),
      ld({ skills: 'Kubernetes; Terraform' }, "id='card' TYPE='application/ld+json' data-x=1"),
      '<SCRIPT type="application/ld+json">{"hasOccupation":{"skill":[{"name":"Accounting"}]}}</SCRIPT>',
      '</head><body>card</body></html>',
    ].join('\n');
    expect(topicsFromCardHtml(html)).toEqual(['Entra', 'PostgreSQL', 'Kubernetes', 'Terraform', 'Accounting']);
  });

  it('skips scripts of another type and blocks that do not parse', () => {
    const html = [
      '<script>var knowsAbout = ["not this"];</script>',
      '<script type="text/javascript">{"knowsAbout":["nor this"]}</script>',
      '<script type="application/ld+json">{not json</script>',
      ld({ knowsAbout: 'Payroll' }),
    ].join('');
    expect(topicsFromCardHtml(html)).toEqual(['Payroll']);
  });

  it('suggests nothing for a page with no JSON-LD, an unclosed tag or an unclosed block', () => {
    expect(topicsFromCardHtml('<p>no card data</p>')).toEqual([]);
    expect(topicsFromCardHtml('<script type="application/ld+json" ')).toEqual([]);
    expect(topicsFromCardHtml('<script type="application/ld+json">{"knowsAbout":["x"]}')).toEqual([]);
  });

  it('still finds a block that follows many tags of other kinds', () => {
    const html = '<script src="a.js"></script>'.repeat(2000) + ld({ knowsAbout: ['Tax'] });
    expect(topicsFromCardHtml(html)).toEqual(['Tax']);
  });

  it('reads a page of many unclosed script tags in linear time', () => {
    // 70 kB: the old regular expression backtracked cubically here and took about 25 s.
    const openTags = "<script type='application/ld+json' ".repeat(2000);
    const openBlocks = '<script type="application/ld+json">{"knowsAbout":["x"]}'.repeat(1500);
    const big = '<script '.repeat(64_000);
    for (const html of [openTags, openBlocks, big]) {
      const start = threadCpuMs();
      expect(topicsFromCardHtml(html)).toEqual([]);
      expect(threadCpuMs() - start).toBeLessThan(500);
    }
  });
});
