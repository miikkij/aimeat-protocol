/**
 * @file test/unit/app-domains-dns-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one DNS check of an own domain takes and keeps (services/app-domains/internal/dns.ts), with the
 *   operating system's resolver replaced: name servers that never answer end in a failed lookup within
 *   the check's own time, thousands of addresses are kept as a few, an address of an internal network is
 *   not kept, and a failed lookup of the node's own CNAME target does not call a right record wrong
 *   (security review portion 30, F-faa06e4c06, F-317b3b5232, F-f332603976).
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Answers = { a?: string[]; aaaa?: string[]; cname?: string[]; txt?: string[][] };
const dns = vi.hoisted(() => ({ answer: null as null | ((kind: string, name: string) => Promise<unknown>), cancelled: 0 }));
vi.mock('node:dns/promises', () => ({
  Resolver: class {
    private ask(kind: string, name: string) { return dns.answer!(kind, name); }
    resolve4(n: string) { return this.ask('a', n); }
    resolve6(n: string) { return this.ask('aaaa', n); }
    resolveCname(n: string) { return this.ask('cname', n); }
    resolveTxt(n: string) { return this.ask('txt', n); }
    cancel() { dns.cancelled++; }
  },
}));
const { checkDns } = await import('../../src/services/app-domains/internal/dns.js');

const config = { appDomainsIpv4: ['192.0.2.10'], appDomainsIpv6: [], appDomainsCnameTarget: '', appDomainsDnsFake: '' };
const absent = () => Promise.reject(Object.assign(new Error('no data'), { code: 'ENODATA' }));
const from = (names: Record<string, Answers>) => (kind: string, name: string) => {
  const got = names[name]?.[kind as keyof Answers];
  return got ? Promise.resolve(got) : absent();
};

beforeEach(() => { dns.cancelled = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('one DNS check', () => {
  it('ends when the name servers never answer, and says that the lookup failed', async () => {
    vi.useFakeTimers();
    dns.answer = () => new Promise(() => {});
    const check = checkDns(config, 'slow.example.com', 'tok');
    await vi.advanceTimersByTimeAsync(10_001);
    const seen = await check;
    expect(seen.error).toBe('TIMEOUT');
    expect(seen.pointsHere).toBe(false);
    expect(dns.cancelled).toBe(1);
  });

  it('keeps twenty of three thousand addresses, and decides on all of them', async () => {
    const mine = Array.from({ length: 3000 }, () => '192.0.2.10');
    dns.answer = from({ 'wide.example.com': { a: [...mine.map((_, i) => `198.51.${100 + (i >> 8)}.${i & 255}`)] }, 'last.example.com': { a: [...mine, '198.51.100.7'] } });
    const wide = await checkDns(config, 'wide.example.com', 'tok');
    expect([wide.a.length, wide.foreign.length, wide.more, wide.pointsHere]).toEqual([20, 20, 2980, false]);
    expect((await checkDns(config, 'last.example.com', 'tok')).pointsHere).toBe(false);
  });

  it('hides an internal address and the name that led to it; shows a public one, and the server\'s own internal one', async () => {
    dns.answer = from({
      'intra.example.com': { a: ['10.1.2.3'], aaaa: ['fd00::7'], cname: ['db01.corp.example.com'] },
      'public.example.com': { a: ['198.51.100.7'], cname: ['shop.host.example.net'] },
      'own.example.com': { a: ['10.0.0.5'] },
    });
    const intra = await checkDns(config, 'intra.example.com', 'tok');
    expect(intra).toMatchObject({ a: ['private address'], aaaa: ['private address'], cname: null, foreign: ['private address'], pointsHere: false });
    expect(await checkDns(config, 'public.example.com', 'tok')).toMatchObject({ a: ['198.51.100.7'], cname: 'shop.host.example.net', foreign: ['198.51.100.7'] });
    // A node inside a company network points owners at an internal address of its own.
    expect(await checkDns({ ...config, appDomainsIpv4: ['10.0.0.5'] }, 'own.example.com', 'tok')).toMatchObject({ a: ['10.0.0.5'], pointsHere: true });
  });

  it('a failed lookup of the node\'s own target is a failed check, not a wrong record; the right record is right without it', async () => {
    const names = from({ 'cname.example.com': { a: ['192.0.2.99'] }, 'direct.example.com': { a: ['192.0.2.10'] } });
    dns.answer = (kind, name) => (name === 'domains.node.example.org' ? Promise.reject(Object.assign(new Error('x'), { code: 'ESERVFAIL' })) : names(kind, name));
    const withTarget = { ...config, appDomainsCnameTarget: 'domains.node.example.org' };
    expect((await checkDns(withTarget, 'cname.example.com', 'tok')).error).toBe('ESERVFAIL');
    expect(await checkDns(withTarget, 'direct.example.com', 'tok')).toMatchObject({ pointsHere: true });
  });
});
