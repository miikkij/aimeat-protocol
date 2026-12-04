/**
 * @file test/unit/cultivar-search-sign.test.ts
 * @description Two sets of rules a builder and an owner meet in words, tested without a node.
 *
 *   THE SEARCH (src/services/cultivar/search.ts): a situation said in plain words finds the part
 *   whose card says it is for that, and not a part whose "do not use when" happens to hold the
 *   same words. The two cards here are the first two real parts, a general one and a showpiece.
 *
 *   THE SIGN (src/services/cultivar/sign.ts): when an app has a reason for a harvest reading. The
 *   rules that are easiest to get wrong are the ones that say what is NOT a sign: use without the
 *   owner's word, the owner's word without use, and an app too young to have weeks to show.
 * @usage cd aimeat && pnpm vitest run test/unit/cultivar-search-sign.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { scoreCard, situationWords, wordsMatch, type SearchableCard } from '../../src/services/cultivar/search.js';
import { removalBetween, sameJob, signFrom, usedIn, SIGN_RULES, type SignInputs } from '../../src/services/cultivar/sign.js';

const ZIP: SearchableCard = {
  name: 'zip-read',
  job: 'Lists the files inside a ZIP archive that is already in memory, and gives one file\'s bytes. No library: the browser\'s own unpacking does the work',
  use_when: 'A person opens or attaches a ZIP and the app shows what is in it, reads documents out of it, or checks its files',
  not_when: 'The archive is larger than fits in memory, is encrypted, or was written as ZIP64. The part says so; it does not read them',
  entry_points: ['zipEntries(bytes) gives a list of { name, method, csize, usize, lho }', 'zipRead(bytes, entry) gives a promise of the file\'s bytes'],
};
const FILM: SearchableCard = {
  name: 'eruption-film',
  job: 'Plays one time series as a 3D film: bars burst out of a grid floor ahead of the camera, and the film lands on the plain bar chart seen straight on',
  use_when: 'One series is shown to an audience and the moment should have force: a yearly review, a sales result, a launch',
  not_when: 'A person reads the figures every day: a film of 14 to 18 seconds in front of a daily dashboard is in the way; use a plain chart',
  entry_points: ['eruptionFilm(opts) gives { ok, play(series), skip(), seek(t), resize(), dispose() }'],
};
const fits = (card: SearchableCard, situation: string) => scoreCard(card, situationWords(situation)).fits;

describe('finding a part by its situation', () => {
  it('a ZIP a person attached finds the ZIP reader and not the film', () => {
    const q = 'read the files inside a ZIP a person attached';
    expect(fits(ZIP, q)).toBe(true);
    expect(fits(FILM, q)).toBe(false);
  });

  it('a sales result shown with force finds the film and not the ZIP reader', () => {
    const q = 'show a sales result to an audience with force';
    expect(fits(FILM, q)).toBe(true);
    expect(fits(ZIP, q)).toBe(false);
  });

  it('a word found only in "do not use when" does not count for the part, and is named', () => {
    const s = scoreCard(FILM, situationWords('a person reads figures on a daily dashboard'));
    expect(s.fits).toBe(false);
    expect(s.only_in_not_when).toEqual(expect.arrayContaining(['person', 'reads', 'daily', 'dashboard']));
  });

  it('matches a word with another ending, and a short word only whole', () => {
    expect(wordsMatch('attached', 'attaches')).toBe(true);
    expect(wordsMatch('show', 'shown')).toBe(true);
    expect(wordsMatch('zip', 'zipper')).toBe(false);
    expect(wordsMatch('data', 'date')).toBe(false);
  });

  it('a situation of words that carry nothing finds nothing', () => {
    expect(situationWords('the a of with')).toEqual([]);
    expect(fits(ZIP, 'the a of with')).toBe(false);
  });
});

describe('the sign of an app', () => {
  const base: SignInputs = { used: { weeks: 0, lately: false }, kept: false, ageDays: 90, sameJob: [] };
  const state = (f: Partial<SignInputs>) => signFrom('alice/app.html', { ...base, ...f }).state;

  it('steady use AND the owner\'s word make an app settled; either one alone does not', () => {
    expect(state({ used: { weeks: 3, lately: true }, kept: true })).toBe('settled');
    expect(state({ used: { weeks: 4, lately: true }, kept: false })).toBe('growing');
    expect(state({ used: { weeks: 1, lately: true }, kept: true })).toBe('growing');
  });

  it('an app younger than three weeks has no weeks to show yet', () => {
    expect(state({ used: { weeks: 3, lately: true }, kept: true, ageDays: SIGN_RULES.minAgeDays - 1 })).toBe('growing');
  });

  it('a large part leaving outranks settled, and the same job elsewhere outranks both', () => {
    const removed = { version: 9, from_version: 8, bytes: 14_000, of_bytes: 60_000, at: new Date().toISOString() };
    const settled = { used: { weeks: 4, lately: true }, kept: true };
    expect(state({ ...settled, removed })).toBe('part-leaving');
    expect(state({ ...settled, removed, sameJob: [{ app: 'alice/other.html', name: 'ZIP reader', what: '', mine: 'zip listing' }] })).toBe('same-job');
  });

  it('a draft that would remove a large part says to read before the publish', () => {
    const sign = signFrom('alice/app.html', { ...base, removed: { version: null, from_version: 8, bytes: 14_000, of_bytes: 60_000, at: new Date().toISOString() } });
    expect(sign.state).toBe('part-leaving');
    expect(sign.next).toMatch(/Before the draft is published, read version 8/);
  });

  it('use is counted in weeks that had a call, inside the last four', () => {
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    expect(usedIn([{ bucket: day(1), calls: 3 }, { bucket: day(2), calls: 1 }])).toEqual({ weeks: 1, lately: true });
    expect(usedIn([{ bucket: day(1), calls: 1 }, { bucket: day(9), calls: 1 }, { bucket: day(22), calls: 1 }]).weeks).toBe(3);
    expect(usedIn([{ bucket: day(20), calls: 5 }])).toEqual({ weeks: 1, lately: false });
    expect(usedIn([{ bucket: day(40), calls: 5 }, { bucket: day(1), calls: 0 }])).toEqual({ weeks: 0, lately: false });
  });
});

describe('what counts as a large part leaving, and as the same job', () => {
  const lines = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `  ${prefix}Line${i} = compute(${i}, "some value here");`).join('\n');

  it('the lines of the earlier version that the next one no longer has', () => {
    const kept = lines('kept', 200);
    const gone = lines('videoCutter', 200);
    const r = removalBetween(`${kept}\n${gone}`, `${kept}\n${lines('added', 30)}`)!;
    expect(r.bytes).toBeGreaterThan(SIGN_RULES.removedBytes);
    expect(r.bytes / r.of_bytes).toBeGreaterThan(0.4);
    // Moving lines is not removing them.
    expect(removalBetween(`${kept}\n${gone}`, `${gone}\n${kept}`)!.bytes).toBe(0);
  });

  it('a source written as a few very long lines cannot be compared, and is not guessed at', () => {
    expect(removalBetween('x'.repeat(50_000), 'y'.repeat(50_000))).toBeNull();
  });

  it('two things made by hand are the same job when their builders used the same words for them', () => {
    expect(sameJob({ name: 'ZIP reader', what: 'lists the files inside an attached ZIP archive' }, { name: 'archive listing', what: 'reads a ZIP archive and lists its files' })).toBe(true);
    expect(sameJob({ name: 'ZIP reader', what: 'lists the files inside an attached ZIP archive' }, { name: 'fingering chart', what: 'shows which holes a flute player covers' })).toBe(false);
  });
});
