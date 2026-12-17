/**
 * @file test/unit/cortex-lib-refs-malformed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A malformed percent escape in a cortex library address is skipped, never thrown
 *   (secaudit 2026-12, portion 25, F-c50329bd2e).
 *
 *   cortexLibRefs (services/app/scope-needs.ts) decoded the name and the file of every
 *   `/v1/cortex/<name>/libs/<file>.js` it found with decodeURIComponent and no guard, so a page that
 *   carried `/v1/cortex/%/libs/a.js` anywhere threw URIError out of the publish lint (the author's
 *   own publish answered 500) and out of the once-only keep-working step on every start. A
 *   well-formed reference, escaped or not, is read as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-lib-refs-malformed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-c50329bd2e).
 */
import { describe, expect, it } from 'vitest';
import { cortexLibRefs, undeclaredScopeFindings } from '../../src/services/app/scope-needs.js';

const page = (body: string): string => `<!DOCTYPE html><html><head></head><body>${body}<script src="/v1/libs/aimeat.js"></script></body></html>`;

describe('a malformed cortex library address (F-c50329bd2e)', () => {
  for (const bad of ['/v1/cortex/%/libs/a.js', '/v1/cortex/foo/libs/%zz.js', '/v1/cortex/alice/%E0%A4/libs/a.js']) {
    it(`is skipped, not thrown: ${bad}`, () => {
      expect(() => cortexLibRefs(page(`<script>const u = "${bad}";</script>`))).not.toThrow();
      expect(cortexLibRefs(page(`<script>const u = "${bad}";</script>`))).toEqual([]);
    });
  }

  it('does not fail the publish lint, and a good address beside it is still read', async () => {
    const html = page('<script>const u = "/v1/cortex/%/libs/a.js";</script><script src="/v1/cortex/foo-cortex/libs/foo.js"></script>');
    const asked: string[] = [];
    const findings = await undeclaredScopeFindings(html, async (path) => { asked.push(path); return "session.fetch('/v1/ext/foo/run')"; });
    expect(asked).toEqual(['/v1/cortex/foo-cortex/libs/foo.js']);
    expect(findings.map(f => f.pitfall)).toEqual(['undeclared-scope-words']);
  });
});

describe('a well-formed address keeps its reading', () => {
  it('an escaped name and file decode as before', () => {
    expect(cortexLibRefs('<script src="/v1/cortex/foo%2Dbar/libs/a%20b.js"></script>')).toEqual([
      { name: 'foo-bar', file: 'a b.js', path: '/v1/cortex/foo%2Dbar/libs/a%20b.js' },
    ]);
  });

  it('an owner-scoped address keeps its owner', () => {
    expect(cortexLibRefs('<script src="/v1/cortex/alice/notes/libs/n.js"></script>')).toEqual([
      { name: 'alice/notes', file: 'n.js', path: '/v1/cortex/alice/notes/libs/n.js' },
    ]);
  });
});
