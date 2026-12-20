/**
 * @file test/unit/app-badge-site.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The attribution badge names the AIMEAT that serves the app (ServeMarksSpec
 *   `badgeSite`): its link and its name are that AIMEAT's, its words are in the visitor's language,
 *   and its round button and toggle say what they are. Without `badgeSite` it is the aimeat.io badge
 *   it always was, which app-badge-encoding.test.ts and the goldens hold. Also the two other round
 *   marks (the "Use with your AI" mark and the app-info mark): their buttons carry a tooltip and
 *   their toggles an accessible name.
 * @structure the badge with a site · the badge without one · the two other round marks
 * @usage pnpm exec vitest run test/unit/app-badge-site.test.ts
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial (usability review of the public pages: the badge pointed every
 *     node's visitors to aimeat.io in English, and the round marks had no words).
 */
import { describe, it, expect } from 'vitest';
import { applyServeMarks } from '../../src/services/app/serve-marks.js';
import { aiUseBadgeSnippet } from '../../src/utils/app-ai-use-badge.js';
import { appInfoBadgeSnippet } from '../../src/utils/app-info-badge.js';

const DOC = '<!doctype html><html><head><title>t</title></head><body><p>hi</p></body></html>';

/** Every byte outside printable ASCII: the badge goes into documents that declare no charset. */
const nonAscii = (html: string): string[] => [...html].filter((c) => c.codePointAt(0)! > 0x7e);

describe('the badge with the serving AIMEAT named', () => {
  const fi = applyServeMarks(DOC, { badge: true, badgeSite: { baseUrl: 'https://node.example:8443/', locale: 'fi' } }).toString('utf-8');

  it('links that AIMEAT and shows its name, not aimeat.io', () => {
    expect(fi).toContain('href="https://node.example:8443/"');
    expect(fi).toContain('<span>node.example:8443</span>');
    expect(fi).not.toContain('https://aimeat.io/');
  });

  it('speaks the language the route gave, as entities', () => {
    expect(fi).toContain('Julkaise oma sovelluksesi palvelussa node.example:8443');
    expect(fi).toContain('&#183; Julkaise oma sovelluksesi ilmaiseksi');
    expect(nonAscii(fi)).toEqual([]);
  });

  it('gives the round button a tooltip and its toggle a name', () => {
    expect(fi).toContain('<input type="checkbox" id="aimeat-app-badge-open" aria-label="Julkaise oma sovelluksesi palvelussa node.example:8443">');
    expect(fi).toContain('title="Julkaise oma sovelluksesi palvelussa node.example:8443"');
  });

  it('takes the visitor\'s language from another mark before the site\'s', () => {
    const config = { baseUrl: 'https://node.example', aiProvenanceDetail: 'full' } as never;
    const es = applyServeMarks(DOC, { badge: true, badgeSite: { baseUrl: 'https://node.example', locale: 'fi' }, visibleLabel: { config, locale: 'es' } }).toString('utf-8');
    expect(es).toContain('Publica tu propia aplicaci&#243;n en node.example');
  });

  it('escapes an address that carries markup', () => {
    const odd = applyServeMarks(DOC, { badge: true, badgeSite: { baseUrl: 'https://a.example/"><b>' } }).toString('utf-8');
    expect(odd).not.toContain('"><b>');
  });
});

describe('the badge without a site', () => {
  it('is the aimeat.io attribution, with no tooltip and no added name', () => {
    const none = applyServeMarks(DOC, { badge: true }).toString('utf-8');
    expect(none).toContain('href="https://aimeat.io/"');
    // The toggle carries the name since 2026-12-20 (a <label> may not carry aria-label).
    expect(none).toContain('<input type="checkbox" id="aimeat-app-badge-open" aria-label="Publish your own app on aimeat.io">');
    expect(none).not.toMatch(/<label for="aimeat-app-badge-open"[^>]*aria-label/);
    expect(none).not.toContain('title="Publish');
  });
});

describe('the other two round marks say what they are', () => {
  it('the "Use with your AI" mark', () => {
    const html = aiUseBadgeSnippet({ guideUrl: '/v1/use-with-ai/alice/a.html', title: 'Use this app with your AI', counts: '1 tool', link: 'How', open: 'Use this app with your AI: show' });
    expect(html).toContain('<input type="checkbox" id="aimeat-ai-use-open" aria-label="Use this app with your AI: show">');
    expect(html).toContain('title="Use this app with your AI"');
  });

  it('the app-info mark', () => {
    const html = appInfoBadgeSnippet({
      appId: 'alice/a.html', version: 2, tucked: false, moreUrl: '/v1/appcat?app=alice%2Fa.html',
      open: 'About this app: version and changes', title: 'About this app', versionLine: 'Version 2',
      changesTitle: 'What changed', changes: [], more: 'More',
      words: { draft: '', draftBy: '', draftSaved: '', draftStale: '', draftOpen: '', tuck: '', untuck: '', reloaded: '' },
    });
    expect(html).toContain('<input type="checkbox" id="aimeat-app-info-open" aria-label="About this app: version and changes">');
    expect(html).toContain('title="About this app"');
  });
});
