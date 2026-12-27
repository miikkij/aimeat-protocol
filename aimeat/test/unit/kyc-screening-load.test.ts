/**
 * @file test/unit/kyc-screening-load.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sanctions screening's cost on a hostile customer card (services/kyc/screening/
 *   match.ts; secaudit2026nov23 round 1, services/kyc/screening/internal/match.ts:screen:p). A name whose words
 *   start with every letter of the alphabet passed the first-letter prefilter for every listed name,
 *   so Jaro-Winkler ran on every pair: a card with that name, 20 such aliases and 50 such beneficial
 *   owners held the event loop for seconds on each save while the AML mode was on.
 *
 *   - A hostile card (21 names and 50 owners, every letter's initial in each) scores less than one pair in
 *     a hundred against a 20 000-entry list. The first letters alone let every pair through.
 *   - The bound that skips a pair is exact: the same card's real near-matches are still found, with
 *     the same scores, and an ordinary name finds the same hits as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-screening-load.test.ts
 * @version-history
 *   2026-12-27 — The bound counts the pairs that are scored. In CPU time it failed on a slow CI machine.
 *   2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not the wall
 *     clock: under the parallel unit run the wall clock counted waiting for a core.
 *   2026-12-11 — Initial (secaudit2026nov23 round 1, node load).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jaroWinkler, normaliseName, screen, type SanctionsEntry, type SanctionsList } from '../../src/services/kyc/screening/internal/index.js';
import { _clearScreeningCache } from '../../src/services/kyc/screening/internal/match.js';

beforeEach(() => _clearScreeningCache());
afterEach(() => { vi.unstubAllGlobals(); });

/** How many pairs `run` scores: jaroWinkler() makes two byte arrays for each pair, and nothing else here makes one. */
function pairsScored(run: () => void): number {
  let made = 0;
  const Real = Uint8Array;
  vi.stubGlobal('Uint8Array', new Proxy(Real, { construct: (target, args) => { made++; return Reflect.construct(target, args) as object; } }));
  try { run(); } finally { vi.unstubAllGlobals(); }
  return made / 2;
}

const syllables = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'to', 'vi', 'ze', 'da', 'ri', 'po', 'gu', 'he', 'bo', 'an', 'el', 'is'];
let seed = 7;
const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
const word = (): string => {
  const n = 2 + (rnd() % 3);
  let w = '';
  for (let i = 0; i < n; i++) w += syllables[rnd() % syllables.length];
  return w[0].toUpperCase() + w.slice(1);
};

/** A 20 000-entry list: persons of two or three words, and entities with long trading names. */
function bigList(): SanctionsList {
  const entries: SanctionsEntry[] = [];
  for (let i = 0; i < 20_000; i++) {
    const person = i % 4 !== 0;
    const names = person
      ? [`${word()} ${word()}`, `${word()} ${word()} ${word()}`]
      : [`${word()} ${word()} Trading and Shipping Company Limited`, `${word()} ${word()} Holdings`];
    entries.push({ source: 'eu-fsf', id: `gen-${i}`, kind: person ? 'person' : 'entity', names, birthDates: [], countries: [], programme: 'TEST' });
  }
  entries.push({ source: 'eu-fsf', id: 'known-1', kind: 'person', names: ['Ivan Petrovski'], birthDates: [], countries: [], programme: 'TEST' });
  return { source: 'eu-fsf', version: 'load-test', entries };
}

/** A name of 26 words, one starting with each letter, padded toward the 300-character limit. */
function everyInitial(salt: number): string {
  const words: string[] = [];
  for (let c = 0; c < 26; c++) words.push(String.fromCharCode(97 + c) + syllables[(c + salt) % syllables.length] + syllables[(c * 3 + salt) % syllables.length].repeat(3));
  return words.join(' ').slice(0, 300);
}

describe('sanctions screening on a hostile card (secaudit2026nov23 round 1)', () => {
  it('a card of 21 names and 50 owners with every initial scores few of the pairs of a 20 000-entry list', () => {
    const lists = [bigList()];
    const pairs = 71 * lists[0]!.entries.filter(e => e.kind === 'person').reduce((n, e) => n + e.names.length, 0);
    const scored = pairsScored(() => {
      screen({ kind: 'person', name: everyInitial(0), aliases: Array.from({ length: 20 }, (_, i) => everyInitial(i + 1)) }, lists);
      for (let o = 0; o < 50; o++) screen({ kind: 'person', name: everyInitial(o + 30).slice(0, 200) }, lists);
    });
    expect(pairs).toBeGreaterThan(2_000_000);
    expect(scored).toBeLessThan(pairs / 100);
    // The count itself is right: one pair that is scored is counted as one.
    expect(pairsScored(() => { jaroWinkler('ivan', 'iban'); })).toBe(1);
  }, 120_000);

  it('the same card still finds a real near-match among its aliases, with the same score', () => {
    const lists = [bigList()];
    const hits = screen({ kind: 'person', name: everyInitial(0), aliases: ['Ivan Petrovsky'] }, lists);
    const known = hits.find(h => h.id === 'known-1');
    expect(known?.matchedName).toBe('Ivan Petrovsky');
    expect(known?.score).toBeGreaterThanOrEqual(0.88);
    _clearScreeningCache();
    const alone = screen({ kind: 'person', name: 'Ivan Petrovsky' }, lists).find(h => h.id === 'known-1');
    expect(alone?.score).toBe(known?.score);
  }, 60_000);

  it('the bound changes no hit: 300 names, near and far, give the same hits and scores as scoring every pair', () => {
    // The reference scores every pair the first-letter prefilter lets through, as match.ts did before
    // the bound: equal names 1, reordered 0.97, otherwise Jaro-Winkler of the sorted tokens.
    const list: SanctionsList = { ...bigList(), entries: bigList().entries.slice(0, 2_000) };
    const prep = (raw: string) => {
      const norm = normaliseName(raw);
      const tokens = norm.split(' ');
      let mask = 0;
      for (const t of tokens) { const c = t.charCodeAt(0); mask |= c >= 97 && c <= 122 ? 1 << (c - 97) : c >= 48 && c <= 57 ? 1 << 26 : 1 << 27; }
      const bits = mask.toString(2).replace(/0/g, '').length;
      return { raw, norm, sorted: tokens.slice().sort().join(' '), mask, bits };
    };
    const reference = (name: string) => {
      const s = prep(name);
      const out: Array<[string, number]> = [];
      for (const entry of list.entries.filter(x => x.kind === 'person')) {
        let best = -1;
        for (const e of entry.names.map(prep)) {
          const shared = (s.mask & e.mask).toString(2).replace(/0/g, '').length;
          if (!(shared > 0 && shared * 2 >= Math.min(s.bits, e.bits))) continue;
          const score = s.norm === e.norm ? 1 : s.sorted === e.sorted ? 0.97 : jaroWinkler(s.sorted, e.sorted);
          best = Math.max(best, score);
        }
        if (best >= 0.88) out.push([entry.id, Math.round(best * 1000) / 1000]);
      }
      return out.sort((a, b) => a[0].localeCompare(b[0]));
    };
    const names: string[] = [];
    for (const entry of list.entries.slice(0, 150)) {
      const n = entry.names[0];
      names.push(n.slice(0, -1) + 'x');                    // one letter off: a near match
      names.push(`${word()} ${n.split(' ')[0]}`);           // one word shared
    }
    let compared = 0;
    for (const name of names) {
      const got = screen({ kind: 'person', name }, [list]).map(h => [h.id, h.score] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));
      expect(got, name).toEqual(reference(name));
      compared += got.length;
    }
    // The comparison means something only when the names do hit.
    expect(compared).toBeGreaterThan(100);
  }, 120_000);
});
