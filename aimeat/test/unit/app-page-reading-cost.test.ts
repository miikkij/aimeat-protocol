/**
 * @file test/unit/app-page-reading-cost.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The passes over a page that run in the node's own process at a draft write, at a publish and
 *   at a read of the statistics take time that grows with the text and no faster, whatever the text is:
 *   the use of the data model, the switches of modelApp(), the keyframe check and the links of a post.
 *   The cost is processor time of a long text against that of its parts, or the count where a ceiling ends the
 *   work; no test holds a number of milliseconds. Beside each stands what the pass still finds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-page-reading-cost.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { parseAppModel, type AppModel } from '../../src/services/app-model/data-model.js';
import { modelReport, modelView } from '../../src/services/app/data-model-report.js';
import { modelUse } from '../../src/services/app/internal/data-model-use.js';
import { keyframeHideFindings } from '../../src/services/app/internal/page-code-lint.js';
import { appLinks } from '../../src/services/app/internal/statistics-events.js';
import { modelAppHandsOut, modelAppVisits } from '../../src/services/data-map/data-map-from-model.js';
import type { AimeatConfig } from '../../src/config.js';

const many = Array.from({ length: 70 }, (_, i) => `f${i}`);
const kinds = (rename = '') => ({
  loan: {
    label: 'Loan', store: 'team', why: 'Shared.', title: 'thing', writers: ['person', 'ai'], tools: ['list', 'move'],
    fields: {
      thing: { type: 'text', label: 'Thing' }, holder: { type: 'person', label: 'Holder' },
      state: { type: 'choice', label: 'State', options: { open: 'Open', doing: 'Doing' }, moves: [{ id: 'take', label: 'Take', from: 'open', to: 'doing', set: { holder: 'me' } }] },
      ...Object.fromEntries(many.map((f) => [f + rename, { type: 'text', label: f, ...(rename ? { was: f } : {}) }])),
    },
  },
  friend: { label: 'Friend', store: 'mine', why: 'Own.', fields: { name: { type: 'text', label: 'Name' } } },
});
const blockOf = (rename = '') => `<script type="application/json" id="aimeat-model">${JSON.stringify({ app: 'lent-items', what: 'Lent things.', usedFor: 'Getting them back.', kinds: kinds(rename) })}</script>`;
const page = (code: string, rename = '') => `<!doctype html><html><head><script src="/v1/libs/aimeat-atelier-2.js"></script>${blockOf(rename)}</head><body><script>${code}</script></body></html>`;
const model = ((): AppModel => {
  const out = parseAppModel(page(''));
  if (!out || 'error' in out) throw new Error(out ? out.error : 'none');
  return out.model;
})();
const MAKE = 'var model=AIMEAT.data.model();';
const KB = 1024;
const fill = (piece: string, chars: number) => piece.repeat(Math.ceil(chars / piece.length));
/** The processor time this process has used, in milliseconds. A wait for the processor is not in it. */
const cpu = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
/** What the text costs in one piece of eight parts against eight times one part: near 1 when the cost grows with
 *  the length, near 8 when it grows with its square. The lowest of up to three readings. */
function growth(textOf: (chars: number) => string, read: (text: string) => unknown, chars: number): number {
  const small = textOf(chars);
  const big = textOf(chars * 8);
  read(small);
  let lowest = Infinity;
  for (let attempt = 0; attempt < 3 && lowest > LINEAR / 2; attempt++) {
    let rounds = 0;
    let at = cpu();
    do { for (let i = 0; i < 8; i++) read(small); rounds++; } while (cpu() - at < 100);
    const parts = (cpu() - at) / rounds;
    let bigs = 0;
    at = cpu();
    do { read(big); bigs++; } while (bigs < rounds && cpu() - at < 1000);
    lowest = Math.min(lowest, (cpu() - at) / bigs / parts);
  }
  return lowest;
}
/** Between the two: a cost that grows with the length stays well under it, one that grows with the square is over it. */
const LINEAR = 3.5;
const report = (html: string) => modelReport(null, html);

describe('where a page uses its data model', () => {
  it('costs in proportion to its length for a name that is given a value on every line', { timeout: 120_000 }, () => {
    expect(growth((n) => page(MAKE + fill('x=model.loan;', n) + fill('y=x.view();', n)), report, 24 * KB)).toBeLessThan(LINEAR);
  });

  it('costs in proportion to its length for a name in thousands of blocks, one inside the other', { timeout: 120_000 }, () => {
    const nested = (n: number) => page(MAKE + fill('{x=model.loan;', n) + fill('}', n / 14) + fill('y=x.view();', n));
    expect(growth(nested, report, 24 * KB)).toBeLessThan(LINEAR);
  });

  it('reads the sources of calls inside calls up to a ceiling, and says from where on it stopped', () => {
    const nested = `${'.a({from:'.repeat(700)}1${'})'.repeat(700)};\n`;
    expect(modelReport(null, page(MAKE + nested))!.problems).toEqual([]);
    expect(modelReport(null, page(MAKE + nested.repeat(12)))!.problems).toEqual([expect.stringMatching(/from line \d+ on/)]);
  });

  it('counts a whole app drawn in every script of the page up to a ceiling, and says from where on it stopped', () => {
    const drawn = (n: number) => modelReport(null, page(MAKE) + '<script>a.modelApp()</script>\n'.repeat(n))!;
    expect(drawn(20)).toMatchObject({ kinds: { loan: { components: 20 } }, problems: [] });
    expect(drawn(200)).toMatchObject({ kinds: { loan: { components: 40 } }, problems: [expect.stringMatching(/from line 41 on/)] });
  });

  it('is read once for the lines of all fields, not once for each', { timeout: 120_000 }, () => {
    const html = page(MAKE + fill('a.zz;', 512 * KB));
    /** The cost of asking 16 readings of the page for these fields; what comes before the question is not in it. */
    const asked = (fields: string[]): number => {
      const uses = Array.from({ length: 16 }, () => modelUse(html, model));
      const at = cpu();
      for (const use of uses) for (const f of fields) use.readsOf(f);
      return cpu() - at;
    };
    asked(many);
    let lowest = Infinity;
    for (let attempt = 0; attempt < 3 && lowest > LINEAR / 2; attempt++) lowest = Math.min(lowest, asked(many) / Math.max(1, asked(['f1'])));
    expect(lowest).toBeLessThan(LINEAR);
  });

  it('finds the lines of every changed field', () => {
    const changed = modelReport(page(''), page(`${MAKE}a.zz;b.f1;b.f69;`, 'b'));
    const renamed = changed!.changes.filter((c) => c.change === 'renamed');
    expect(renamed).toHaveLength(many.length);
    expect(renamed.filter((c) => c.reaches.code.length).map((c) => c.what)).toEqual(['loan.f1', 'loan.f69']);
  });

  it('counts the variable of the nearest open block, the last value given in it, and one given later only when none is nearer', () => {
    const kindsOf = (code: string) => modelUse(page(MAKE + code), model).components.map((c) => c.kind);
    const show = 'A.records({ from: x });';
    expect(kindsOf(`x = model.loan; { x = model.friend; ${show} } ${show}`)).toEqual(['friend', 'loan']);
    expect(kindsOf(`{ { x = model.loan; } x = model.friend; { ${show} } } ${show}`)).toEqual(['friend', 'friend']);
    expect(kindsOf(`x = model.loan; x = model.friend; ${show} x = model.loan; ${show}`)).toEqual(['friend', 'loan']);
    expect(kindsOf(`${show} { x = model.loan; }`)).toEqual(['loan']);
    expect(kindsOf(`x = model.loan; { const x = rows[0]; ${show} } ${show}`)).toEqual(['loan']);
    expect(kindsOf(`x = model.loan; { y = x.view(); { x = y; A.records({ from: y }); } }`)).toEqual(['loan']);
    expect(kindsOf(`{ { { x = model.loan; { { ${show} } } } } }`.repeat(40))).toEqual(Array(40).fill('loan'));
  });

  it('says from which line on it counted no more, and says nothing about a page it read whole', () => {
    const calls = (n: number) => `${MAKE}\n${"A.records({ from: model.loan, fields: ['thing'] });\n".repeat(n)}`;
    const whole = modelReport(null, page(calls(30)))!;
    expect(whole.kinds.loan!.components).toBe(30);
    expect(whole.problems).toEqual([]);
    const cut = modelReport(null, page(calls(500)))!;
    expect(cut.kinds.loan!.components).toBe(400);
    expect(cut.problems).toEqual([expect.stringMatching(/from line 402 on/)]);
    expect(modelView(page(calls(500)))!.problems).toEqual(cut.problems);
  });

  it('says it when one call is too long to read, and only when the call shows a kind', () => {
    const long = (from: string) => `${MAKE}\nA.records({ from: ${from}, text: [${'1,'.repeat(12_000)}] });`;
    expect(modelReport(null, page(long('model.loan')))!.problems).toContainEqual(expect.stringMatching(/line 2\b.*too long/));
    expect(modelReport(null, page(`A.records({ from: model.loan });\n${long('rows')}`))!.problems).toEqual([]);
    const other = [long('0').replace('from: 0', 'items: model.loan'), `${MAKE}\nmodel.loan.form([${"'thing',".repeat(3000)}]);`];
    for (const code of other) expect(modelReport(null, page(code))!.problems).toContainEqual(expect.stringMatching(/line 2\b.*too long/));
  });
});

describe('the switches of modelApp()', () => {
  const call = 'AIMEAT.atelier.modelApp({ title: "Lent" });';

  it('cost in proportion to its length on one long line of matches behind a comment', { timeout: 120_000 }, () => {
    const line = (piece: string) => (n: number) => page(`${call} //${fill(piece, n)}`);
    expect(growth(line(' overview:{activity:false}'), (html) => modelAppVisits(html, model), 96 * KB)).toBeLessThan(LINEAR);
    expect(growth(line(' ai:false'), (html) => modelAppHandsOut(html, model), 64 * KB)).toBeLessThan(LINEAR);
  });

  it('count in the code and not in a comment, on whatever line the comment is', () => {
    const visits = (code: string) => modelAppVisits(page(`${call}\n${code}`), model);
    expect(visits('// overview: { activity: false }\n/* overview: { activity: false }')).toBe(true);
    expect(visits('/*\n   * overview: { activity: false }\n*/')).toBe(true);
    expect(visits('// overview: { activity: false }\nx = { overview: { activity: false } }')).toBe(false);
    expect(visits('a = b / c; x = { overview: { activity: false } }')).toBe(false);
    expect(visits('a * b; x = { overview: { activity: false } }')).toBe(false);
    expect(visits('// a note\nx = { overview: { activity: false } } // overview: { activity: false }')).toBe(false);
  });
});

describe('the keyframes of a page', () => {
  const css = (text: string) => `<script src="/v1/libs/aimeat-atelier-2.js"></script><style>${text}</style>`;

  it('cost in proportion to the length of the style when none of them ends', { timeout: 120_000 }, () => {
    expect(growth((n) => css(fill('@keyframes a{', n)), keyframeHideFindings, 16 * KB)).toBeLessThan(LINEAR);
  });

  it('are each read to their own end', () => {
    const hides = '@keyframes in{from{opacity:0}to{opacity:1}} @keyframes one{to{opacity:0}} @media print{@keyframes two{100%{visibility:hidden}}}';
    const found = keyframeHideFindings(css(`${hides} .a{animation:one 1s both} .b{animation:two 1s forwards} .c{animation:in 1s both}`));
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain('`one`, `two`');
  });
});

describe('the links in a post', () => {
  const config = { baseUrl: 'https://node.example', appHost: 'apps.node.example' } as unknown as AimeatConfig;
  const files = new Set(['shop.html', 'game.html']);
  const of = (text: string) => appLinks(text, 'alice', files, config, new Map([['shop', 'shop.html']]));

  it('are looked for at a cost in proportion to the length of a text that is one long word', { timeout: 120_000 }, () => {
    for (const word of ['a', 'a-', 'a1.', '1.a', 'https://a']) {
      expect(growth((n) => fill(word, n), of, 16 * KB), word).toBeLessThan(LINEAR);
    }
  });

  it('are found with and without a scheme, with a port and a path, and behind any mark', () => {
    const shop = { apps: ['shop.html'], campaign: null };
    for (const text of ['shop.apps.node.example', 'http://shop.apps.node.example', 'https://shop.apps.node.example:8443/x', '(shop.apps.node.example)', '"shop.apps.node.example"',
      '...shop.apps.node.example', '-shop.apps.node.example', 'see:shop.apps.node.example.', 'x_shop.apps.node.example', 'uhttps://shop.apps.node.example/', 'SHOP.apps.node.example', 'ä-shop.apps.node.example']) {
      expect(of(text), text).toEqual(shop);
    }
    expect(of('a.b.c1 https://node.example/v1/apps/alice/game.html?utm_campaign=May')).toEqual({ apps: ['game.html'], campaign: 'may' });
    expect(of('shop.apps.node.example?utm_campaign=June game.example').campaign).toBe('june');
  });
});
