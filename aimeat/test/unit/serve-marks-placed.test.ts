/**
 * @file test/unit/serve-marks-placed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The serve pass decides whether a page already carries one of the node's marks by the
 *   node's own placed element, not by the marker text anywhere (secaudit 2026-12, portion 25,
 *   F-4d087be644).
 *
 *   applyServeMarks skipped a mark when its marker occurred anywhere in the page, so an app that wrote
 *   `id="aimeat-ai-provenance"` in a script comment was served without the AI-disclosure meta, the
 *   record link, the JSON-LD, the `<html>` attribute and the visible AI label; the same text in a
 *   script turned off the badge, the identity block, the discovery block and every other mark. The
 *   strip (services/app/serve-marks-strip.ts) already told a placed mark from text; the serve pass now
 *   asks it. A page that carries the node's real marks is still not marked twice.
 * @usage cd aimeat && pnpm exec vitest run test/unit/serve-marks-placed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-4d087be644).
 */
import { describe, expect, it } from 'vitest';
import { applyServeMarks, type ServeMarksSpec } from '../../src/services/app/serve-marks.js';
import { FIXTURE_CONFIG, provFixture } from './serve-marks-fixtures.js';

const FULL: ServeMarksSpec = {
  isDocument: true, badge: true, provenance: provFixture('labelled'),
  visibleLabel: { config: FIXTURE_CONFIG, locale: 'en' },
  discovery: { owner: 'alice', filename: 'demo.html', appName: 'Demo', description: 'A demo', baseUrl: 'https://aimeat.io', toolNames: ['search'], webmcp: true },
  aiUse: { use: { tools: 1, skills: 0, guideUrl: 'https://aimeat.io/v1/use-with-ai/alice/demo.html' }, locale: 'en' },
  internetOpen: { text: 'Open to everyone.', who: 'Example' },
  appBody: { name: 'Demo', description: 'A demo', lang: 'en' },
};

/** Every marker the serve pass used to test with `includes`. */
const MARKERS = ['id="aimeat-chrome-reserve"', 'id="aimeat-app-badge"', 'id="aimeat-ai-use"', 'id="aimeat-internet-open"',
  'id="aimeat-ai-provenance"', 'id="aimeat-agent-discovery"', 'id="aimeat-app-body"', 'id="aimeat-app-ref"', 'name="aimeat-reviewed-by"'];

const page = (script: string) => `<!DOCTYPE html><html><head><title>t</title></head><body><p>x</p><script>${script}</script></body></html>`;
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe('marker text in an app does not stop the node\'s marks (F-4d087be644)', () => {
  it('the AI-disclosure marks and the visible label are written when a script comment names the marker', () => {
    const doc = page('// <script type="application/ld+json" id="aimeat-ai-provenance"></script>');
    const out = applyServeMarks(doc, FULL).toString('utf-8');
    expect(out).toContain('<meta name="ai-disclosure"');
    expect(out).toContain('<link rel="ai-provenance"');
    expect(out).toContain('id="aimeat-ai-label"');
    expect(out).toMatch(/<html ai-disclosure="/);
    expect(count(out, 'id="aimeat-ai-provenance"')).toBe(2);
  });

  it('every other mark is written when a script holds all the markers as text', () => {
    const doc = page(`var names = '${MARKERS.join(' ')}';`);
    const out = applyServeMarks(doc, { ...FULL, reviewedBy: 'Carol' }).toString('utf-8');
    for (const m of MARKERS) expect([m, count(out, m)]).toEqual([m, 2]);
  });

  it('a comment and a textarea holding the markers do not count either', () => {
    const doc = `<!DOCTYPE html><html><head><title>t</title></head><body><!-- id="aimeat-app-badge" --><textarea>id="aimeat-app-ref"</textarea></body></html>`;
    const out = applyServeMarks(doc, FULL).toString('utf-8');
    expect(count(out, 'id="aimeat-app-badge"')).toBe(2);
    expect(count(out, 'id="aimeat-app-ref"')).toBe(2);
  });
});

describe('a page that carries the node\'s real marks is not marked twice', () => {
  const DOC = '<!DOCTYPE html><html lang="fi"><head><meta charset="utf-8"><title>Demo</title></head><body><h1>Hei</h1></body></html>';

  it('every mark, served twice, is the same bytes', () => {
    const spec = { ...FULL, reviewedBy: 'Carol' };
    const once = applyServeMarks(DOC, spec).toString('utf-8');
    expect(applyServeMarks(once, spec).toString('utf-8')).toBe(once);
  });

  it('a served page that also names the markers in a script, served again, is the same bytes', () => {
    const once = applyServeMarks(page(`var names = '${MARKERS.join(' ')}';`), FULL).toString('utf-8');
    expect(applyServeMarks(once, FULL).toString('utf-8')).toBe(once);
  });

  it('a page with non-ASCII text before the marks is recognised as marked', () => {
    const doc = '<!DOCTYPE html><html><head><title>İstanbul été \u{1F600}</title></head><body><p>İ</p></body></html>';
    const once = applyServeMarks(doc, FULL).toString('utf-8');
    expect(applyServeMarks(once, FULL).toString('utf-8')).toBe(once);
  });
});
