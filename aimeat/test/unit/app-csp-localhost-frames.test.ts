/**
 * @file test/unit/app-csp-localhost-frames.test.ts
 * @description A published app may frame a page on the viewer's own machine at a subdomain of
 *   localhost, as it may frame localhost itself: a public application of Microservices Central
 *   runs on `<name>.apps.localhost` while it is developed, and an app hosting it with
 *   aimeat-embed.js frames that origin. Nothing else on http opens.
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial.
 */

import { describe, expect, it } from 'vitest';
import { appCsp } from '../../src/utils/app-csp.js';

const frameSrc = (csp: string) => (/frame-src ([^;]*)/.exec(csp)?.[1] ?? '').split(/\s+/);

describe('app CSP frame-src on the developer\'s machine', () => {
  it('allows http://localhost:* and http://*.localhost:*, and no other http origin', () => {
    const sources = frameSrc(appCsp('https://aimeat.io'));
    expect(sources).toContain('http://localhost:*');
    expect(sources).toContain('http://*.localhost:*');
    expect(sources.filter((s) => s.startsWith('http:'))).toEqual(['http://localhost:*', 'http://*.localhost:*']);
    expect(sources).toContain('https:');
  });
});
