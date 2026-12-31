/**
 * @file test/unit/admin-password-same-work.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The check of the node's admin password (services/node-admin/password.ts) does the same
 *   work for every wrong password: the constant-time compare runs whatever the length of the input, on
 *   two values of one fixed length. The right password still opens, a long or a non-ASCII one too.
 * @usage cd aimeat && pnpm exec vitest run test/unit/admin-password-same-work.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-31 — A password that only starts with the right one, or lacks its end, is wrong.
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const compared: Array<[number, number]> = [];
vi.mock('node:crypto', async (orig) => {
  const real = await orig<typeof import('node:crypto')>();
  return {
    ...real,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      compared.push([a.byteLength, b.byteLength]);
      return real.timingSafeEqual(a, b);
    },
  };
});

import { checkAdminPassword, resetAdminPasswordMisses } from '../../src/services/node-admin/password.js';

const config = { adminPassword: 'the-right-one', adminAuthRateLimitMax: 50, adminAuthRateLimitWindowMs: 60_000 };
const kindOf = (input: string, adminPassword = config.adminPassword) => checkAdminPassword({ ...config, adminPassword }, '10.0.0.9', input).kind;

beforeEach(() => { compared.length = 0; resetAdminPasswordMisses(); });

describe('the compare of the admin password', () => {
  it('FAILURE: a wrong password of any length gets the same compare', () => {
    for (const wrong of ['x', 'the-wrong-one', 'the-right-one-and-more', 'y'.repeat(5000)]) expect(kindOf(wrong)).toBe('wrong');
    expect(compared).toHaveLength(4);
    expect(new Set(compared.map(String)).size).toBe(1);
  });

  it('USE KEPT: the right password opens, a long and a non-ASCII one too, and a near one does not', () => {
    expect(kindOf('the-right-one')).toBe('ok');
    expect(kindOf('ä'.repeat(300), 'ä'.repeat(300))).toBe('ok');
    expect(kindOf('ä'.repeat(299), 'ä'.repeat(300))).toBe('wrong');
    expect(kindOf('The-right-one')).toBe('wrong');
  });

  it('FAILURE: the right password with more after it, a part of it, or zero bytes for its end is wrong', () => {
    for (const near of ['the-right-one2', 'the-right-one\0', 'the-right-on', 'the-right-on\0', '\0'.repeat(13)]) expect(kindOf(near)).toBe('wrong');
    expect(kindOf('the-right-on', 'the-right-on\0')).toBe('wrong');
  });
});
