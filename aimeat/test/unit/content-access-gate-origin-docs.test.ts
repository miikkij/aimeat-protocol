/**
 * @file test/unit/content-access-gate-origin-docs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the origin of an app opened to the internet serves a stranger on a signed-in-only
 *   node (secaudit2026oct26, content-access-gate.ts:opened-app-origin-passes-every-non-v1-path): the
 *   app's own documents, its legal pages and the open static files, and none of the node's discovery
 *   documents. The legal page paths are spelled in the gate; this test holds them equal to the
 *   service that serves them.
 * @version-history
 *   v1.3.0 — 2026-12-22 — The two scripts of the page that holds an app on the shared app host.
 *   v1.2.0 — 2026-12-13 — APP_INSTALL_FILE names the manifest and icon paths a granted request passes to.
 *   v1.1.0 — 2026-12-07 — APP_LEGAL_PAGE names the legal page paths, and carriesAppAccessGrant reads the cookie.
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import { describe, it, expect } from 'vitest';
import { contentAccessGate, isOpenedOriginDocument, APP_LEGAL_PAGE, APP_INSTALL_FILE, carriesAppAccessGrant } from '../../src/middleware/content-access-gate.js';
import { LEGAL_KIND_INFO } from '../../src/services/app/legal.js';
import { APP_LEGAL_KINDS } from '../../src/storage/types/apps.js';

describe('an app\'s legal pages for a request carrying its access grant', () => {
  it('names every legal page path the app legal service serves, and no other path', () => {
    for (const kind of APP_LEGAL_KINDS) expect(APP_LEGAL_PAGE.test(LEGAL_KIND_INFO[kind].path), kind).toBe(true);
    for (const p of ['/llms.txt', '/privacy/', '/privacy.html', '/v1/privacy', '/']) expect(APP_LEGAL_PAGE.test(p), p).toBe(false);
  });

  it('names the install files the origin docs serve with a grant, and no other path', () => {
    for (const p of ['/manifest.webmanifest', '/icon.svg', '/apple-touch-icon.png', '/favicon.ico']) expect(APP_INSTALL_FILE.test(p), p).toBe(true);
    for (const p of ['/llms.txt', '/manifest.json', '/icon.svg/x', '/v1/manifest.webmanifest', '/favicon.svg', '/']) expect(APP_INSTALL_FILE.test(p), p).toBe(false);
  });

  it('sees the grant cookie among others, and not a cookie that only ends in its name', () => {
    expect(carriesAppAccessGrant({ headers: { cookie: 'a=1; aimeat_app_access=tok' } })).toBe(true);
    expect(carriesAppAccessGrant({ headers: { cookie: 'x_aimeat_app_access=tok' } })).toBe(false);
    expect(carriesAppAccessGrant({ headers: {} })).toBe(false);
  });
});

describe('the page that holds an app on the shared app host, on a signed-in-only node', () => {
  const asks = async (path: string, over: object = {}) => {
    let answer = 'waiting';
    const res = { status(code: number) { answer = String(code); return this; }, json() { return this; } };
    const req = { method: 'GET', path, headers: {}, query: {}, appOrigin: true, subdomain: null, ...over };
    await contentAccessGate({ nodeId: 'n1', contentAccess: 'signed-in' } as any)(req as any, res as any, () => { answer = 'passed'; });
    return answer;
  };
  it('loads its two scripts, which are the node\'s own code, and nothing else beside them opens', async () => {
    for (const p of ['/app-frame.js', '/app-frame-core.js']) expect(await asks(p), p).toBe('passed');
    for (const p of ['/app-frame-shim.js', '/app-frame.js/x', '/llms.txt', '/js/app.js']) expect(await asks(p), p).toBe('404');
    expect(await asks('/app-frame.js', { method: 'POST' })).toBe('404');
  });
});

describe('the opened app origin', () => {
  it('serves every legal page path the app legal service serves', () => {
    for (const kind of APP_LEGAL_KINDS) expect(isOpenedOriginDocument('GET', LEGAL_KIND_INFO[kind].path), kind).toBe(true);
  });

  it.each([
    '/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml', '/sitemap.md', '/.md', '/index.md', '/AGENTS.md',
    '/agents.md', '/manifest.webmanifest', '/icon.svg', '/apple-touch-icon.png', '/.well-known/mcp.json',
    '/.well-known/mcp/server-card.json', '/webmcp', '/webmcp/tools', '/favicon.ico', '/favicon.svg', '/sw.js',
  ])('serves %s', (path) => {
    expect(isOpenedOriginDocument('GET', path)).toBe(true);
    expect(isOpenedOriginDocument('HEAD', path)).toBe(true);
  });

  it.each([
    '/.well-known/agent-card.json', '/.well-known/agent-skills/index.json', '/.well-known/agent-skills/x/SKILL.md',
    '/.well-known/ucp', '/.well-known/acp.json', '/sitemap-apps.xml', '/v1/apps', '/v1/libs/aimeat-auth.js', '/anything',
  ])('does not pass %s outside the open /v1/ routes', (path) => {
    expect(isOpenedOriginDocument('GET', path)).toBe(false);
  });

  it('passes no write', () => {
    expect(isOpenedOriginDocument('POST', '/llms.txt')).toBe(false);
  });
});
