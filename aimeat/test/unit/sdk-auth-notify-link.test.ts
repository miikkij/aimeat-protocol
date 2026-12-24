/**
 * @file sdk-auth-notify-link.test.ts
 * @description The link of a notification an app sends (src/static/sdk-libs/auth/notify-link.js). An
 *   address inside the app becomes the app's path on the node, which the notification route accepts; a
 *   link anywhere else reaches the route unchanged, so the route still refuses it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-notify-link.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { isSameOriginPath } from '../../src/utils/same-origin-path.js';

const PAGE = 'https://loans.apps.node.test/#/things';
const session = { _app: 'alice/loans.html' };
let notifyLink: (link: any, session: any, here?: string) => any;

beforeAll(async () => {
  const g = globalThis as any;
  g.window = { __AIMEAT_SDK_CFG__: { nodeId: 'node.test', baseUrl: 'https://node.test' } };
  g.document = { querySelector: () => null };
  g.location = new URL(PAGE);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ notifyLink } = await import('../../src/static/sdk-libs/auth/notify-link.js'));
});

describe('the link of a notification an app sends', () => {
  it('turns a view of the app and the page address into the path of the app on the node', () => {
    for (const link of ['#/loans/1', 'https://loans.apps.node.test/#/loans/1']) {
      const got = notifyLink(link, session, PAGE);
      expect(got).toBe('/v1/apps/alice/loans.html#/loans/1');
      expect(isSameOriginPath(got)).toBe(true);
    }
  });

  it('keeps the path when the app is served on the address of the node itself', () => {
    expect(notifyLink('#/loans/1', {}, 'https://node.test/v1/apps/alice/loans.html')).toBe('/v1/apps/alice/loans.html#/loans/1');
  });

  it('leaves every other link as it was given, for the route to judge', () => {
    for (const link of ['/v1/profile', 'https://evil.test/#/loans/1', '//evil.test/x', 'https://loans.apps.node.test/other', undefined, '']) {
      expect(notifyLink(link, session, PAGE)).toBe(link);
    }
  });
});
