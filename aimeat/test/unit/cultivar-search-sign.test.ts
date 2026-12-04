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
 *   THE SAME JOB IN TWO APPS (src/services/cultivar/same-thing.ts): two apps that marked one job
 *   name in their own code (`cultivar:wrote`) are a pair; words never make one, and one writing
 *   copied is none. The search lists the jobs a builder may reuse the name of.
 *
 *   A PROMISE THE MACHINE CANNOT JUDGE (promise-run.ts summarise): counted nowhere, and named.
 * @usage cd aimeat && pnpm vitest run test/unit/cultivar-search-sign.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-04 — The same job by the name in the `cultivar:wrote` mark.
 *   v1.1.0 — 2026-12-04 — The same-thing rule and the unjudged promise.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { scoreCard, situationWords, wordsMatch, type SearchableCard } from '../../src/services/cultivar/search.js';
import { removalBetween, signFrom, usedIn, SIGN_RULES, type SignInputs } from '../../src/services/cultivar/sign.js';
import { markedJobsFor, sameThings } from '../../src/services/cultivar/same-thing.js';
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

describe('Cultivar: which apps wrote the same job in their own code', () => {
  const row = (app: string, job: string, what: string) => ({ app, job, what });
  const sameOwner = async (a: string, b: string): Promise<boolean> => a === b;
  const ZIP_A = 'Reads the files inside a ZIP the person attached.';
  const ZIP_B = 'Lists what is inside an uploaded ZIP and gives one file as bytes.';

  it('two apps of one owner that marked one job are a pair, and each one\'s sign names the other', async () => {
    const map = await sameThings([row('alice/a.html', 'zip-read-attached', ZIP_A), row('alice/b.html', 'zip-read-attached', ZIP_B)], sameOwner);
    expect(map.pairs).toEqual([{ a: 'alice/a.html', b: 'alice/b.html', job: 'zip-read-attached', what_a: ZIP_A, what_b: ZIP_B }]);
    expect(map.byApp.get('alice/a.html')).toEqual([{ app: 'alice/b.html', name: 'zip-read-attached', what: ZIP_B, mine: ZIP_A }]);
    expect(map.byApp.get('alice/b.html')).toEqual([{ app: 'alice/a.html', name: 'zip-read-attached', what: ZIP_A, mine: ZIP_B }]);
  });

  it('the names decide, never the words: two sentences alike under two names are no pair', async () => {
    const map = await sameThings([row('alice/a.html', 'zip-read-attached', ZIP_A), row('alice/b.html', 'zip-listing', ZIP_A.replace('Reads', 'Lists'))], sameOwner);
    expect(map.pairs).toEqual([]);
    expect(map.byApp.size).toBe(0);
  });

  it('one writing copied (a fork, an install, a test copy) carries the same sentence and is no pair', async () => {
    const map = await sameThings([row('alice/app.html', 'zip-read-attached', ZIP_A), row('alice/app-test.html', 'zip-read-attached', `  ${ZIP_A.toUpperCase()} `)], sameOwner);
    expect(map.pairs).toEqual([]);
  });

  it('two apps of accounts that share nothing are no pair', async () => {
    const map = await sameThings([row('alice/a.html', 'zip-read-attached', ZIP_A), row('bob/b.html', 'zip-read-attached', ZIP_B)], sameOwner);
    expect(map.byApp.size).toBe(0);
  });

  it('three apps that marked one job are three pairs, and each app\'s sign names both others', async () => {
    const map = await sameThings([row('alice/a.html', 'j', 'one'), row('alice/b.html', 'j', 'two'), row('alice/c.html', 'j', 'three')], sameOwner);
    expect(map.pairs).toHaveLength(3);
    expect(map.byApp.get('alice/a.html')!.map((m) => m.app)).toEqual(['alice/b.html', 'alice/c.html']);
  });
});

describe('Cultivar: the jobs a builder may name its code after', () => {
  const rows = [
    { app: 'alice/a.html', job: 'zip-read-attached', what: 'Reads the files inside a ZIP the person attached.' },
    { app: 'alice/b.html', job: 'zip-read-attached', what: 'Lists what is inside an uploaded ZIP.' },
    { app: 'alice/c.html', job: 'business-id-check', what: 'Checks a Finnish business ID and its check digit.' },
    { app: 'bob/d.html', job: 'invoice-total', what: 'Adds up the rows of an invoice.' },
    { app: 'carol/e.html', job: 'zip-read-attached', what: 'Reads a ZIP.' },
  ];
  const together = async (a: string, b: string): Promise<boolean> => a === b || (a === 'alice' && b === 'carol') || (a === 'carol' && b === 'alice');
  const all = (): boolean => true;

  it('lists the jobs of the viewer\'s own apps and of the accounts it stands together with, most apps first', async () => {
    const jobs = await markedJobsFor(rows, 'alice', () => true, together, all);
    expect(jobs.map((j) => [j.job, j.apps.length])).toEqual([['zip-read-attached', 3], ['business-id-check', 1]]);
  });

  it('never lists a job of an account the viewer shares nothing with, nor of an app the viewer cannot see', async () => {
    expect((await markedJobsFor(rows, 'alice', () => true, together, all)).some((j) => j.job === 'invoice-total')).toBe(false);
    const hidden = await markedJobsFor(rows, 'alice', (app) => app !== 'carol/e.html', together, all);
    expect(hidden.find((j) => j.job === 'zip-read-attached')!.apps).toEqual(['alice/a.html', 'alice/b.html']);
  });

  it('with words, only the jobs whose name or sentence fits them', async () => {
    const fits = (job: string, what: string): boolean => scoreCard({ name: job, job: what, use_when: '', not_when: '', entry_points: [] }, situationWords('read the files in a ZIP')).fits;
    expect((await markedJobsFor(rows, 'alice', () => true, together, fits)).map((j) => j.job)).toEqual(['zip-read-attached']);
  });
});
