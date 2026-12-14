/**
 * @file test/unit/app-domains-input-time.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two places the app-domains code reads caller text with a pattern: the domain an
 *   owner types (names.ts normalizeDomain) and the task's Authorization header (cert-task.ts
 *   taskTokenOk). A long hostile input is answered in time linear in its length, and the designed
 *   inputs keep their answers. CodeQL alerts 1847 and 1848 (polynomial regular expression).
 * @version-history
 *   v1.0.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-03 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { normalizeDomain } from '../../src/services/app-domains/names.js';
import { taskTokenOk } from '../../src/services/app-domains/cert-task.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const hosts = { baseUrl: 'https://node.example.org', appHost: 'apps.node.example.org', portfolioHost: '', coHost: '', pageHost: '', appDomainsCnameTarget: '' } as unknown as AimeatConfig;
const taskConfig = { appDomainsTaskToken: 'tok-123' } as unknown as AimeatConfig;

// Thread CPU time, not wall-clock: waiting for a core under parallel load is not the code's work.
const timed = (fn: () => unknown) => cpuMs(fn);

describe('app-domains input patterns', () => {
    it('a domain of many separators and colons is refused in time', () => {
        // A line break stops `.*` short of the end, so a pattern that scans to the end from every
        // separator does work that grows with the square of the length.
        for (const hostile of ['#'.repeat(80_000) + '\nx', '/'.repeat(80_000) + '\nx', ':1'.repeat(100_000) + 'x']) {
            expect(timed(() => normalizeDomain(hosts, hostile))).toBeLessThan(500);
        }
    });

    it('an Authorization header of many spaces is refused in time', () => {
        const hostile = 'Bearer ' + ' '.repeat(80_000) + '\u0000\n';
        expect(timed(() => taskTokenOk(taskConfig, hostile))).toBeLessThan(500);
        expect(taskTokenOk(taskConfig, hostile)).toBe(false);
    });

    it('keeps the designed answers', () => {
        const ok = (s: string) => { const r = normalizeDomain(hosts, s); return r.ok ? r.ascii : r.code; };
        expect(ok('https://Calendar.Example.com/path?q=1#x')).toBe('calendar.example.com');
        expect(ok('calendar.example.com:8443')).toBe('calendar.example.com');
        expect(ok('calendar.example.com.')).toBe('calendar.example.com');
        expect(ok('shop.example.com#frag')).toBe('shop.example.com');
        expect(ok('my.apps.node.example.org')).toBe('DOMAIN_OF_THIS_NODE');
        expect(ok('')).toBe('INVALID_DOMAIN');
        expect(taskTokenOk(taskConfig, 'Bearer tok-123')).toBe(true);
        expect(taskTokenOk(taskConfig, 'bearer   tok-123  ')).toBe(true);
        expect(taskTokenOk(taskConfig, 'Bearer other')).toBe(false);
        expect(taskTokenOk(taskConfig, undefined)).toBe(false);
    });
});
