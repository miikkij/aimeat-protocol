/**
 * @file test/unit/kyc-screening-parts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The part-by-part name comparison at the size of the real lists (services/kyc/screening/
 *   name-parts.ts; security review portion 44, F-7629658bdc). The list has the shape of the EU and UN
 *   lists together, 23 602 names, all invented (test/helpers/sanctions-list-shape.ts).
 *
 *   - Every listed person is found with a part left out, a part added, the parts reversed, and another
 *     birth year. The whole-name comparison found 135 of 160, 1 of 180, 180 of 180 and 0 of 180.
 *   - 200 ordinary Finnish names give a hit on at most 31 cards (28 before): a person decides each hit,
 *     so a comparison that asked about everyone would be read by nobody.
 *   - One card costs a few milliseconds, and a hostile one is bounded.
 *   - One part in common is no hit, whatever the two names are.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-screening-parts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { describe, expect, it } from 'vitest';
import { screenSubject, type SanctionsList } from '../../src/services/kyc/screening/internal/index.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';
import { finnishNames, nameCount, realShapeList } from '../helpers/sanctions-list-shape.js';

const list = realShapeList();
const ids = (name: string, extra: { birthDate?: string } = {}) => screenSubject({ kind: 'person', name, ...extra }, [list]).hits.map(h => h.id);
const listed = list.entries.filter(e => e.kind === 'person').filter((_, i) => i % 25 === 0);
const one = (names: string[]): SanctionsList => ({
  source: 'un', version: names.join('|'), entries: names.map((n, i) => ({ source: 'un', id: String(i), kind: 'person', names: [n], birthDates: [], countries: [], programme: 'T' })),
});

describe('names compared part by part', () => {
  it('finds every listed person with a part left out, added or moved, and with another birth year', () => {
    expect(nameCount(list)).toBeGreaterThan(20_000);
    const missed: string[] = [];
    for (const e of listed) {
      const w = e.names[0].split(' ');
      if (w.length >= 3 && !ids([w[0], ...w.slice(2)].join(' ')).includes(e.id)) missed.push(`left out: ${e.names[0]}`);
      if (!ids([w[0], 'Aaron', ...w.slice(1)].join(' ')).includes(e.id)) missed.push(`added: ${e.names[0]}`);
      if (!ids([...w].reverse().join(' ')).includes(e.id)) missed.push(`reversed: ${e.names[0]}`);
      if (!ids(e.names[0], { birthDate: '1901' }).includes(e.id)) missed.push(`birth year: ${e.names[0]}`);
    }
    expect(missed).toEqual([]);
  }, 120_000);

  it('ordinary Finnish names stay few, and a card costs a few milliseconds', () => {
    ids('Matti Virtanen');
    const names = finnishNames();
    const start = threadCpuMs();
    const asked = names.filter(n => ids(n).length > 0).length;
    const each = (threadCpuMs() - start) / names.length;
    expect(asked).toBeLessThanOrEqual(31);
    expect(each).toBeLessThan(25);
  }, 120_000);

  it.each([
    ['Ivan Petrov', 'Ivan Sidorov'],
    ['Ivan Petrov', 'Anna Petrov'],
    ['Ivan', 'Ivan Petrov'],
    ['Ivan I.', 'Ivan Petrov'],
    ['Abu al Hassan', 'Abu al Karim'],
    ['Ivan Dmitrievich Petrov', 'Ivan Aleksandrovich Petrov'],
  ])('"%s" is no hit for "%s"', (name, other) => {
    expect(screenSubject({ kind: 'person', name }, [one([other])]).hits).toEqual([]);
  });

  it('a hostile card of 21 names and 50 owners, each with 26 parts, is bounded', () => {
    const many = (salt: number) => Array.from({ length: 26 }, (_, c) => String.fromCharCode(97 + c) + ['ka', 'lo', 'mi', 'ne'][(c + salt) % 4].repeat(2)).join(' ');
    const start = threadCpuMs();
    screenSubject({ kind: 'person', name: many(0), aliases: Array.from({ length: 20 }, (_, i) => many(i + 1)) }, [list]);
    for (let o = 0; o < 50; o++) screenSubject({ kind: 'person', name: many(o + 30) }, [list]);
    expect(threadCpuMs() - start).toBeLessThan(4000);
  }, 120_000);
});
