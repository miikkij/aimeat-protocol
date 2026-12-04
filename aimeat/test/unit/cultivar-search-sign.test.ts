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
 *
 *   THE SAME THING IN TWO APPS (src/services/cultivar/same-thing.ts): a pair, a thing three or more
 *   apps wrote, and two apps that are variants of one another. The thresholds were measured on a
 *   node's real notes, and the cases here are the shapes that measurement found.
 *
 *   A PROMISE THE MACHINE CANNOT JUDGE (promise-run.ts summarise): counted nowhere, and named.
 * @usage cd aimeat && pnpm vitest run test/unit/cultivar-search-sign.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-04 — The same-thing rule and the unjudged promise.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { scoreCard, situationWords, wordsMatch, type SearchableCard } from '../../src/services/cultivar/search.js';
import { removalBetween, signFrom, usedIn, SIGN_RULES, type SignInputs } from '../../src/services/cultivar/sign.js';
import { sameJob, sameThings, SAME_RULES } from '../../src/services/cultivar/same-thing.js';
import { summarise } from '../../src/services/cultivar/promise-run.js';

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

  it('two things made by hand are the same job when their builders described them with the same words', () => {
    expect(sameJob({ what: 'lists the files inside an attached ZIP archive' }, { what: 'reads a ZIP archive and lists its files' })).toBe(true);
    expect(sameJob({ what: 'lists the files inside an attached ZIP archive' }, { what: 'shows which holes a flute player covers' })).toBe(false);
  });

  it('a shared word in two names is not the same job: the descriptions decide', () => {
    // Measured on a node's real notes: "card", "map" and "facts" in two names matched things that had nothing in common.
    expect(sameJob({ what: 'the facts of one angle as a definition list' }, { what: 'one lore entry with a picture and three tags' })).toBe(false);
    expect(sameJob({ what: 'a map' }, { what: 'a map' })).toBe(false);
  });
});

describe('Cultivar: a promise the machine cannot judge', () => {
  const run = (results: Array<{ name: string; since: number; ok: boolean; note: string; unjudged?: true }>) =>
    ({ ran: true, at: '2026-12-04T00:00:00.000Z', promises_hash: 'aaaaaaaaaaaa', results });

  it('counts neither as kept nor as broken, and is named with its reason', () => {
    const s = summarise(run([
      { name: 'draws the bars', since: 1, ok: true, note: '' },
      { name: 'runs smoothly', since: 1, ok: false, note: 'no graphics card here', unjudged: true },
    ]), 1)!;
    expect(s).toEqual({ passed: 1, of: 1, failed: [], unjudged: ['runs smoothly (no graphics card here)'] });
  });

  it('a promise that failed is still a failure beside one that could not be judged', () => {
    const s = summarise(run([
      { name: 'draws the bars', since: 1, ok: false, note: 'nothing was drawn' },
      { name: 'runs smoothly', since: 1, ok: false, note: 'no graphics card here', unjudged: true },
    ]), 1)!;
    expect(s.passed).toBe(0);
    expect(s.of).toBe(1);
    expect(s.failed).toEqual(['draws the bars']);
  });

  it('a version whose every promise could not be judged has nothing counted', () => {
    const s = summarise(run([{ name: 'runs smoothly', since: 1, ok: false, note: '', unjudged: true }]), 1)!;
    expect(s).toEqual({ passed: 0, of: 0, failed: [], unjudged: ['runs smoothly'] });
  });
});

describe('Cultivar: which apps wrote the same thing', () => {
  const row = (app: string, name: string, what: string) => ({ app, name, what, why: 'the Book had nothing', at: '2026-12-01T00:00:00.000Z', kept: false }) as never;
  const sameOwner = async (a: string, b: string): Promise<boolean> => a === b;
  const SUM = 'a table of rows with prices and a sum line that recalculates when a row changes';
  const SUM2 = 'price rows in a table with a sum line that recalculates on every change';
  const SAY = 'a sentence a person copies to their home to make an agent';

  it('two apps of one owner that wrote the same thing are a pair, and each one\'s sign names the other', async () => {
    const map = await sameThings([row('alice/a.html', 'sum-table', SUM), row('alice/b.html', 'price-rows', SUM2)], sameOwner);
    expect(map.pairs).toEqual([{ a: 'alice/a.html', b: 'alice/b.html', job_a: 'sum-table', job_b: 'price-rows' }]);
    expect(map.byApp.get('alice/a.html')).toEqual([{ app: 'alice/b.html', name: 'price-rows', what: SUM2, mine: 'sum-table' }]);
    expect(map.byApp.get('alice/b.html')![0]).toMatchObject({ app: 'alice/a.html', mine: 'price-rows' });
    expect(map.inMany).toEqual([]);
  });

  it('a thing three apps wrote lights no sign: it is listed as written in many apps', async () => {
    const rows = ['a', 'b', 'c'].map((x) => row(`alice/${x}.html`, `${x}-say`, SAY));
    const map = await sameThings(rows, sameOwner);
    expect(map.byApp.size).toBe(0);
    expect(map.pairs).toEqual([]);
    expect(map.inMany).toEqual([{ name: 'a-say', what: SAY, apps: ['alice/a.html', 'alice/b.html', 'alice/c.html'] }]);
  });

  it('the count is over every app on the node: two apps of one owner are no pair for a thing a third owner wrote too', async () => {
    const map = await sameThings([row('alice/a.html', 'a-say', SAY), row('alice/b.html', 'b-say', SAY), row('bob/c.html', 'c-say', SAY)], sameOwner);
    expect(map.byApp.size).toBe(0);
    expect(map.inMany[0]!.apps).toHaveLength(3);
  });

  it('two apps of accounts that share nothing are no pair', async () => {
    const map = await sameThings([row('alice/a.html', 'sum-table', SUM), row('bob/b.html', 'price-rows', SUM2)], sameOwner);
    expect(map.byApp.size).toBe(0);
    expect(map.pairs).toEqual([]);
  });

  it('two apps that share three things are variants of one another, and light nothing', async () => {
    const things = [SUM, 'a dark stage where each of the nine instruments has its own colour', 'a lesson that calibrates the microphone before the first note is played'];
    const rows = things.flatMap((what, i) => [row('alice/app.html', `t${i}`, what), row('alice/app-test.html', `t${i}`, what)]);
    const map = await sameThings(rows, sameOwner);
    expect(map.byApp.size).toBe(0);
    expect(map.pairs).toEqual([]);
    expect(map.variants).toEqual([{ a: 'alice/app-test.html', b: 'alice/app.html', things: 3 }]);
    // With two shared things they are still two apps that wrote the same thing.
    expect((await sameThings(rows.slice(0, 4), sameOwner)).pairs).toHaveLength(1);
  });

  it('the rule keeps its measured thresholds', () => {
    expect(SAME_RULES).toEqual({ sharedWords: 4, share: 0.6, manyApps: 3, variantThings: 3 });
  });
});
