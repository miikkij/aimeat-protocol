/**
 * @file test/unit/app-marks-place.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the serve pass writes an app's identity block, its description and its reviewer,
 *   and what the upload strip takes for a mark (security review portion 77, F-beee2ca2a7): never inside
 *   a script that holds `</head>` as text, and at the same place when the page holds `İ`, whose lower
 *   case is longer. And an app's name in a compliance matter is written as it is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-marks-place.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, expect, it } from 'vitest';
import { appCompliance } from '../../src/services/app/internal/compliance-check.js';
import { applyServeMarks, type ServeMarksSpec } from '../../src/services/app/serve-marks.js';
import { stripServedMarks } from '../../src/services/app/serve-marks-strip.js';
import { badgeSnippet } from '../../src/utils/app-badge.js';
import { scriptElements } from '../../src/utils/html-blocks.js';
import { appDataMapId } from '../../src/services/app-record/app-ref.js';
import { addApp, dataMap, node, putMap, row } from './compliance-integrity-fixture.js';

const DISCOVERY: ServeMarksSpec['discovery'] = {
  owner: 'alice', filename: 'demo.html', appName: 'Demo', description: 'A demo', baseUrl: 'https://node.example', toolNames: [], webmcp: false,
};
const serve = (html: string, spec: ServeMarksSpec): string => applyServeMarks(html, { isDocument: true, ...spec }).toString('utf-8');

describe('the marks of an app stand in the page and not in its script', () => {
  const code = "var page = '<html><head></head><body><p>x</p></body></html>';";
  const html = `<!doctype html><html><head><title>t</title><script>${code}</script></head><body class="a"><h1>Demo</h1></body></html>`;

  it('the reviewer goes before the head\'s own end', () => {
    const out = serve(html, { reviewedBy: 'Carol' });
    expect(scriptElements(out)[0]!.body).toBe(code);
    expect(out).toMatch(/<\/script><meta name="author" content="Carol"><meta name="aimeat-reviewed-by"[^>]*><\/head><body class="a">/);
  });

  it('the description goes after the page\'s own body tag', () => {
    const out = serve(html, { appBody: { name: 'Demo', description: 'A demo', lang: 'en' } });
    expect(scriptElements(out)[0]!.body).toBe(code);
    expect(out).toMatch(/<\/head><body class="a"><[^>]*id="aimeat-app-body"/);
  });

  it('kept: an ordinary page, a page with no head end and a page with no head and body', () => {
    const tags = '<meta name="author" content="Carol"><meta name="aimeat-reviewed-by" content="Carol">';
    expect(serve('<html><head><title>t</title></HEAD ><body><p>x</p></body></html>', { reviewedBy: 'Carol' }))
      .toBe(`<html><head><title>t</title>${tags}</HEAD ><body><p>x</p></body></html>`);
    expect(serve('<html><body id="b"><p>x</p></body></html>', { reviewedBy: 'Carol' })).toBe(`<html><body id="b">${tags}<p>x</p></body></html>`);
    expect(serve('<p>x</p>', { reviewedBy: 'Carol' })).toBe(`${tags}<p>x</p>`);
  });
});

describe('a letter whose lower case is longer', () => {
  it('in a comment before the page: the identity block is the head\'s first child', () => {
    const out = serve(`<!-- ${'İ'.repeat(8)} --><!doctype html><html><head><title>t</title></head><body></body></html>`, { discovery: DISCOVERY });
    expect(out).toMatch(/^<!-- İ{8} --><!doctype html><html><head><script[^>]*id="aimeat-app-ref"/);
  });

  it('kept: a mark the app holds as text in its script is not taken out of an upload', () => {
    const doc = (text: string): Buffer => Buffer.from(`<!doctype html><html><head><title>t</title></head><body><p>${text}</p><script>var badge = \`${badgeSnippet()}\`;</script></body></html>`);
    for (const page of [doc('Bakery'), doc('İ'.repeat(600))]) {
      const out = stripServedMarks(page);
      expect(out.removed).toEqual([]);
      expect(out.data.equals(page)).toBe(true);
    }
  });

  it('kept: a real mark after such a text is taken out, and only it', () => {
    const doc = (mark: string): string => `<html><head><title>t</title></head><body><p>${'İ'.repeat(600)}</p>${mark}</body></html>`;
    expect(stripServedMarks(Buffer.from(doc(badgeSnippet()))).data.toString()).toBe(doc(''));
  });
});

describe('the name of an app in its compliance matters', () => {
  it('is written as it is', async () => {
    const n = await node();
    for (const name of ['shop.html', "a$&b$1$$c.html"]) {
      await addApp(n.storage, 'alice', name);
      // Personal data that others in a workspace read: the register matter, whose text names the app.
      await putMap(n.storage, 'alice', appDataMapId(name), dataMap([row()]));
      const rec = (await n.storage.listApps({ limit: 10, adminView: true })).apps.find(a => a.filename === name)!;
      const fix = (await appCompliance(n.deps, rec as never)).matters.map(m => m.fix).join('\n');
      expect(fix).toContain(`"${name}"`);
      expect(fix).not.toContain('{app}');
    }
  });
});
