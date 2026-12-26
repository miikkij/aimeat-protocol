/**
 * @file test/unit/same-origin-path.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is an address a path of THIS node, the way a browser reads it: the helper in
 *   src/utils/same-origin-path.ts, and every door that sends a person's browser to an address a
 *   request named, or shows them a link to follow.
 *
 *   The doors are asserted here beside the helper, and not only the helper, because the defect was
 *   never in one function: the same `startsWith('/') && !startsWith('//')` was written out in seven
 *   places, and each admitted `/\evil.example`, which a browser reads as `//evil.example`. The
 *   route-level arms live with their routes (account-events.test.ts, e2e-mcp-proxy.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/same-origin-path.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-25 — A path that starts with two slashes once its dot parts are removed (security
 *     review portion 55).
 *   v1.2.0 — 2026-11-27 — hasDotSegment, and the tool dispatch client that asks it before it sends
 *     (secaudit2026nov26).
 *   v1.1.0 — 2026-11-10 — withQueryParam: a parameter lands before the fragment.
 *   v1.0.0 — 2026-09-24 — Initial (secaudit 2026-09 A2-3, A5-5).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { isSameOriginPath, safeRedirectPath, withQueryParam, hasDotSegment, isDotSegment } from '../../src/utils/same-origin-path.js';
import { AimeatClient } from '../../src/tool-dispatch/api-client.js';
import { safeNotificationLink } from '../../src/services/extension/internal/notify.js';
import { isSafeNotifActionEndpoint } from '../../src/services/notify.js';
import { createPrincipalNotification } from '../../src/services/notifications/create.js';

/** Each of these is `//evil.example` to a browser: another site. */
const OFF_SITE = [
  '//evil.example/x', '/\\evil.example/x', '/\\/evil.example', '\\\\evil.example',
  '/\t/evil.example', '/\n/evil.example', '/\r\n/evil.example',
];

describe('hasDotSegment: the path a URL parser would change', () => {
  it('finds `.` and `..` in every spelling a URL parser removes', () => {
    for (const p of ['/v1/ext/../auth/refresh', '/v1/ext/./x', '/v1/%2e%2e/auth', '/v1/%2E%2e/auth', '/v1/.%2e/a', '/v1/%2e./a',
      '/v1/a\\..\\auth', '/v1/x/..', '..', '/v1/pub/a/../../auth/app-grant-silent?app=x']) {
      expect(hasDotSegment(p), p).toBe(true);
    }
  });

  it('leaves a path whose dots are part of a name, or sit in the query', () => {
    for (const p of ['/v1/ext/my.ext/run', '/v1/memory/a.b.c', '/v1/x/...', '/v1/x/.hidden', '/v1/pub/a/b?next=../x', '/v1/a#../b', '/v1/%2e%2e%2e']) {
      expect(hasDotSegment(p), p).toBe(false);
    }
    expect(isDotSegment('.')).toBe(true);
    expect(isDotSegment('my.ext')).toBe(false);
  });

  it('the tool dispatch client refuses such a path and sends nothing', async () => {
    const sent: string[] = [];
    const client = new AimeatClient('http://node.invalid', 'bearer');
    client.setFetch((async (url: string) => { sent.push(url); return new Response('{"ok":true}', { status: 200 }); }) as never);
    const r = await client.post('/v1/ext/../auth/refresh', {});
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('INVALID_INPUT');
    expect(client.lastStatus).toBe(400);
    expect(sent).toEqual([]);
    await client.get('/v1/ext/my.ext/run');
    expect(sent).toEqual(['http://node.invalid/v1/ext/my.ext/run']);
  });
});

describe('isSameOriginPath and safeRedirectPath', () => {
  it('keep a path of this node', () => {
    for (const path of ['/', '/spa.html#access', '/profile?tab=access&x=1', '/v1/apps/a/b.html?mode=inline']) {
      expect(isSameOriginPath(path), path).toBe(true);
      expect(safeRedirectPath(path)).toBe(path);
    }
  });

  it('refuse every address a browser resolves to another site', () => {
    for (const raw of [...OFF_SITE, 'https://evil.example/x', 'evil.example', '', 42, null, undefined]) {
      expect(isSameOriginPath(raw), JSON.stringify(raw)).toBe(false);
      expect(safeRedirectPath(raw), JSON.stringify(raw)).toBe('/');
    }
  });

  it('refuse a backslash or a control character anywhere, since no path of ours holds one', () => {
    for (const raw of ['/x\\..\\evil', '/spa.html#a\\b', '/a\u0000b', '/a\u007fb', '/a\u001bb']) {
      expect(isSameOriginPath(raw), JSON.stringify(raw)).toBe(false);
    }
  });

  it('refuse a path that starts with two slashes once a browser has removed its dot parts (security review portion 55)', () => {
    for (const raw of ['/.//other.example', '/x/..//other.example', '/%2e//other.example', '/./%2E%2e//other.example/a?b=1']) {
      expect(new URL(raw, 'https://node.test').pathname.startsWith('//'), raw).toBe(true);
      expect(isSameOriginPath(raw), raw).toBe(false);
      expect(safeRedirectPath(raw), raw).toBe('/');
    }
    // A dot part or an empty part that leaves one leading slash is still a path of this node.
    for (const raw of ['/a//b', '/a/../b', '/./b', '/b?next=/.//x', '/b#/.//x']) expect(isSameOriginPath(raw), raw).toBe(true);
  });

  it('answer with the fallback the caller names', () => {
    expect(safeRedirectPath('//evil.example', '/profile#access')).toBe('/profile#access');
    expect(safeRedirectPath(undefined, '/profile#access')).toBe('/profile#access');
    // An empty fallback lets a caller tell "no safe address" apart from "go to the root".
    expect(safeRedirectPath('/\\evil.example', '')).toBe('');
    expect(safeRedirectPath('/spa.html#access', '')).toBe('/spa.html#access');
  });
});

// A query parameter added after the `#` is part of the fragment, so location.search never sees it.
// A first sign-in from a link ending in `#/` lost the username-choice marker that way and looped
// back to the sign-in dialog.
describe('withQueryParam', () => {
  it('puts the parameter into the query, before any fragment', () => {
    expect(withQueryParam('/', 'aimeat_signup', '1')).toBe('/?aimeat_signup=1');
    expect(withQueryParam('/a.html?x=1', 'aimeat_signup', '1')).toBe('/a.html?x=1&aimeat_signup=1');
    expect(withQueryParam('/a.html#/', 'aimeat_signup', '1')).toBe('/a.html?aimeat_signup=1#/');
    expect(withQueryParam('/a.html?x=1#/view?y=2', 'aimeat_signup', '1')).toBe('/a.html?x=1&aimeat_signup=1#/view?y=2');
    expect(withQueryParam('/a.html?#top', 'k', 'a b')).toBe('/a.html?k=a%20b#top');
  });

  it('leaves the parameter readable by URLSearchParams(location.search)', () => {
    const url = new URL(`https://node.example${withQueryParam('/apps/o/turva.html#/', 'aimeat_signup', '1')}`);
    expect(new URLSearchParams(url.search).get('aimeat_signup')).toBe('1');
    expect(url.hash).toBe('#/');
  });
});

describe('the links a notification carries', () => {
  const config = {
    nodeId: 'test-node-001', baseUrl: 'https://node.example', appHost: 'apps.node.example',
  } as unknown as AimeatConfig;

  it("an extension's link: a path of this node, an app origin of this node, or the fallback", () => {
    const fallback = '/v1/profile?tab=extensions';
    expect(safeNotificationLink(config, '/v1/profile?tab=agents', fallback)).toBe('/v1/profile?tab=agents');
    expect(safeNotificationLink(config, 'https://shop.apps.node.example/x', fallback))
      .toBe('https://shop.apps.node.example/x');
    for (const link of OFF_SITE) {
      expect(safeNotificationLink(config, link, fallback), JSON.stringify(link)).toBe(fallback);
    }
  });

  it("an action's endpoint or link is a path of this node, or it is refused", () => {
    expect(isSafeNotifActionEndpoint('/v1/agents/pending/approve')).toBe(true);
    for (const path of OFF_SITE) {
      expect(isSafeNotifActionEndpoint(path), JSON.stringify(path)).toBe(false);
    }
  });

  it('a principal notifying its own owner gives a path of this node, or is refused', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const auth = { owner: 'alice', sub: 'alice', roles: ['owner'] };
    for (const link of OFF_SITE) {
      await expect(createPrincipalNotification(storage, config, auth, { title: 'Hello', link }),
        JSON.stringify(link)).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    }
  });
});
