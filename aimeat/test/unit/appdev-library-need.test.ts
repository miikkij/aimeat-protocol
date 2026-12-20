/**
 * @file test/unit/appdev-library-need.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The need search (src/services/appdev/library-need.ts): what an app must do, said in
 *   a person's words, answers the library of this node that does it. Each need below is one the
 *   measurement of 2026-12-19 found apps doing by hand, and the library named is the one that was
 *   skipped. The quiet cases matter as much: a need that names nothing answers nothing, and a loose
 *   word does not bring a library in.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-library-need.test.ts
 * @version-history
 *   2026-12-20 — A photo taken and stored finds aimeat-picture.
 *   2026-12-20 — An export to Excel and a backup to a file find aimeat-datafile.
 *   v1.0.0 — 2026-12-19 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { librariesForNeed, needWords, wordMatch, NEED_MAX_CHARS, NEED_MAX_MATCHES } from '../../src/services/appdev/library-need.js';
import { getLibraryPacks } from '../../src/data/library-packs.js';

const NODE = 'https://node.example';
const ids = (need: string) => librariesForNeed(need, NODE).items.map(i => i.id);

describe('a need said in a person\'s words finds its library first', () => {
  const cases: Array<[string, string]> = [
    ['the app prints a weekly report as a PDF', 'aimeat-print'],
    ['sovellus tulostaa viikkoraportin', 'aimeat-print'],
    ['let the person copy the link to the clipboard', 'aimeat-agentface'],
    ['reads the recipe aloud', 'aimeat-speech'],
    ['works on a train with no connection', 'aimeat-offline'],
    ['a leaderboard of high scores for every player', 'aimeat-app-space'],
    ['ajanvaraus kalenteriin, toistuvat vuorot', 'aimeat-calendar'],
    ['tarkista y-tunnus ja IBAN lomakkeella', 'aimeat-validate'],
    ['export my expenses to Excel as a CSV file', 'aimeat-datafile'],
    ['varmuuskopio tiedostoksi ja tuonti takaisin', 'aimeat-datafile'],
    ['take a photo with the phone camera and store it smaller', 'aimeat-picture'],
    ['ota valokuva kameralla ja tallenna se', 'aimeat-picture'],
    ['record that an order was placed so it shows in my history', 'aimeat-events'],
    ['a game with levels and a boss', 'aimeat-phaser'],
    ['an audit trail of what the team did', 'aimeat-rows'],
  ];
  for (const [need, id] of cases) it(`${need} → ${id}`, () => expect(ids(need)[0]).toBe(id));

  it('a need with two parts answers both libraries', () => {
    const found = ids('show the notes as formatted text and let the person copy a link to the clipboard');
    expect(found).toContain('aimeat-markdown');
    expect(found).toContain('aimeat-agentface');
  });
  it('a list that must update by itself is answered with live updates, not with a timer', () => {
    expect(ids('the list must update by itself when a colleague adds a row')).toContain('aimeat-live');
  });
});

describe('what an answer carries', () => {
  const answer = librariesForNeed('the app prints a weekly report', NODE);
  const print = answer.items[0];

  it('the include lines with this node\'s address, the example and where the guide is', () => {
    expect(print.include.join(' ')).toContain(`${NODE}/v1/libs/aimeat-print.js`);
    expect(print.example).toMatch(/AIMEAT\.print\.preview\(/);
    expect(print.guide).toBe('GET /v1/library-packs/aimeat-print');
    expect(print.api).toBe('AIMEAT.print');
    expect(print.matched).toContain('print');
  });
  it('says what to do with it', () => expect(answer.note).toMatch(/before you write the mechanism yourself/));
  it('at most six libraries', () => {
    expect(librariesForNeed('game music sound image file upload calendar form print report chart map', NODE).items.length).toBeLessThanOrEqual(NEED_MAX_MATCHES);
  });
});

describe('what stays quiet', () => {
  it('a need that names nothing answers nothing, and says where the whole list is', () => {
    const a = librariesForNeed('xyzzy frobnicate quux', NODE);
    expect(a.items).toEqual([]);
    expect(a.note).toMatch(/GET \/v1\/libs/);
  });
  it('an empty need answers nothing', () => expect(librariesForNeed('   ', NODE).items).toEqual([]));
  it('a deprecated library is never answered', () => {
    const deprecated = new Set(getLibraryPacks().filter(p => p.status === 'deprecated').map(p => p.id));
    expect(deprecated.size).toBeGreaterThan(0);
    for (const need of ['a 3d scene with three.js', 'a phaser game', 'creative coding sketch with p5']) {
      for (const id of ids(need)) expect(deprecated.has(id), `${id} for "${need}"`).toBe(false);
    }
  });
  it('a loose word does not bring a library in: "works" is not a workspace, "text" is not a texture', () => {
    expect(ids('works on a train with no connection')).not.toContain('aimeat-organism');
    expect(ids('copy the text to the clipboard')).not.toContain('aimeat-assets');
  });
  it('a long need is read to its limit and no further', () => {
    const long = 'print '.repeat(400);
    expect(librariesForNeed(long, NODE).need.length).toBe(NEED_MAX_CHARS);
  });
});

describe('how a word of the need answers to a trigger word', () => {
  it('the same word, or one the start of the other at five letters or more, is a full match', () => {
    expect(wordMatch('print', 'print')).toBe(3);
    expect(wordMatch('prints', 'print')).toBe(3);
    expect(wordMatch('kalenteriin', 'kalenteri')).toBe(3);
    expect(wordMatch('tulostaa', 'tulosta')).toBe(3);
  });
  it('a changed stem is a weak match, and so is a compound', () => {
    expect(wordMatch('lomakkeella', 'lomake')).toBe(1);
    expect(wordMatch('tulostaa', 'tulostaulu')).toBe(1);
  });
  it('under five letters only the same word counts', () => {
    expect(wordMatch('list', 'listing')).toBe(0);
    expect(wordMatch('text', 'texture')).toBe(0);
    expect(wordMatch('game', 'game')).toBe(3);
  });
  it('the words of a need leave out the ones that say nothing', () => {
    expect(needWords('The app should print a report for the user')).toEqual(['print', 'report']);
  });
});
