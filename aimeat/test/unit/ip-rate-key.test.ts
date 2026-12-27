/**
 * @file test/unit/ip-rate-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ipRateKey() (src/middleware/rate-limit.ts), the key every address-counted limiter
 *   uses. A node that listens on a dual-stack socket with no proxy in front sees an IPv4 client as
 *   `::ffff:a.b.c.d`. The /64 rule kept the first four groups of that address, which are all zero,
 *   so every IPv4 client shared one bucket: on such a node five sign-in links per ten minutes were
 *   the limit for all IPv4 visitors together (found in a WebKit run on a sandbox node, 2026-12-01).
 *
 *   FIRST FAIL: against rate-limit.ts v1.5.0 the two mapped addresses both key as `0:0:0:0::/64`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ip-rate-key.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { ipRateKey } from '../../src/middleware/rate-limit.js';
import { visitorRunShareKey } from '../../src/services/extension-record/run-slots.js';

describe('ipRateKey', () => {
  it('two IPv4 clients of a dual-stack socket get two keys, each its IPv4 address', () => {
    expect(ipRateKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(ipRateKey('::FFFF:198.51.100.20')).toBe('198.51.100.20');
    expect(ipRateKey('::ffff:203.0.113.7')).not.toBe(ipRateKey('::ffff:198.51.100.20'));
  });

  it('a mapped address and the same plain IPv4 address share one key', () => {
    expect(ipRateKey('::ffff:203.0.113.7')).toBe(ipRateKey('203.0.113.7'));
  });

  it('IPv6 still counts by its /64 network, so rotating host bits gives no new bucket', () => {
    expect(ipRateKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(ipRateKey('2001:db8:1:2:bbbb::9')).toBe('2001:db8:1:2::/64');
    expect(ipRateKey('::1')).toBe('0:0:0:0::/64');
  });

  it('no address is one key, and the extension visitor share follows the same rule', () => {
    expect(ipRateKey(undefined)).toBe('unknown');
    expect(visitorRunShareKey('::ffff:203.0.113.7')).toBe('visitor:203.0.113.7');
  });
});
