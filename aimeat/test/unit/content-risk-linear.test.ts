/**
 * @file test/unit/content-risk-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk rules read a text of the largest size they admit (MAX_SCAN_CHARS) in a
 *   time that follows its length. The rules run in the node's own thread, on every item that arrives
 *   from outside and on every AI read, so one text that makes them slow stops the node for everybody.
 *   Each case is a text that makes one expression start as many partial matches as it can. The test
 *   also holds the two hand-written searches (a JWT, a base64 run) to the expressions they replaced.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-linear.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The bound is processor time of the thread, not time on the clock: a machine at
 *     full load turned one case red at 720 ms.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { describe, expect, it } from 'vitest';
import { detectRiskRules, excerptOf, MAX_SCAN_CHARS, RULE_PATTERNS } from '../../src/services/content-record/risk-rules.js';
import { looksLikeSecretValue, maskSecretValues } from '../../src/services/content-record/internal/risk-secrets.js';
import { RISK_KINDS } from '../../src/services/content-risk/risk-types.js';

/**
 * The most processor time of this thread that one text may take. It is not the time on the clock: on a
 * machine at full load a run waits for its turn, and the wait says nothing about the rules. Measured on
 * the development machine under load, one text of the largest size takes 15 to 110 ms. The rules as they
 * were before took 470 to 580 ms with the token starts and the base64 runs, 1.1 s with the bearer values,
 * 1.5 s with the open comments, and 12 to 29 s with the links, where double the text took about four times
 * the time.
 */
const LIMIT_MS = 400;
/** Texts of invisible characters give a mark at every one of them: 170 to 410 ms, before and now. */
const SLOWER_MS: Record<string, number> = { 'invisible characters': 2000, 'invisible characters between letters': 2000 };
const TRIES = 3;

const full = (seed: string): string => seed.repeat(Math.ceil(MAX_SCAN_CHARS / seed.length)).slice(0, MAX_SCAN_CHARS);

/** The least processor time (ms) of up to TRIES runs, stopping at the first one under the limit. */
function fastest(run: () => unknown, limit = LIMIT_MS): number {
  let best = Infinity;
  for (let i = 0; i < TRIES && best >= limit; i += 1) {
    const before = process.threadCpuUsage();
    run();
    const used = process.threadCpuUsage(before);
    best = Math.min(best, (used.user + used.system) / 1000);
    // A first run far over the limit does not become a pass by trying again.
    if (best > limit * 8) break;
  }
  return best;
}

const SEEDS: Record<string, string> = {
  // scanLinks: many links in one line, each asking where the line and its image began.
  'links in one line': '](http://a ',
  'image links in one line': '![](http://a ',
  'image links with many parameters': `![](http://a?${'a=&'.repeat(400)}) `,
  'a link full of brackets': `http://${'[?a='.repeat(490)} `,
  // scanHidingMarkup
  'comments that never close': '<!--',
  'a style that never closes': 'style="',
  'styles inside styles': 'style="style=\'',
  // scanEncoded
  'runs just under the base64 length': `${'a'.repeat(199)}!`,
  'short base64 lines': `${'A'.repeat(76)}\n`,
  'data URLs': `data:image/png;base64,${'A'.repeat(200)}!`,
  // scanInvisible
  'invisible characters': '\u200B',
  'invisible characters between letters': '\u200Ba',
  // secrets
  'token starts in one run': '-eyJaaaaaaaa',
  'token starts before a part that never ends': `${'-eyJaaaaaaaa'.repeat(160)}.eyJ${'a'.repeat(3990)}!`,
  'a bearer value of dots': `bearer ${'.'.repeat(1999)}a `,
  'a labelled value of dots': `password:${'.'.repeat(199)}a `,
  'labels in one run': 'token-token-',
  'labels with words after them': `password ${'a'.repeat(40)} ${'b'.repeat(40)} `,
  'a URL that never reaches its password': `ab://${'c'.repeat(100)}:${'d'.repeat(200)} `,
  'dashes': '-_',
  'key headers with no end': '-----BEGIN PRIVATE KEY-----',
  // words
  'spaces': ' ',
  'line breaks': '\n',
  'send, post and forward': 'send post forward to https:/ ',
  'append and include': 'append include add put ',
  'Finnish verbs': 'lisää liitä laita ',
  'role lines': '\n        ###### [system',
  'other people': 'read me all other users private ',
  'one letter': 'a',
};

describe('content risk rules on a text of the largest size', () => {
  for (const [name, seed] of Object.entries(SEEDS)) {
    it(`reads "${name}" in time`, () => {
      const text = full(seed);
      const limit = SLOWER_MS[name] ?? LIMIT_MS;
      expect(fastest(() => detectRiskRules(text, RISK_KINDS), limit)).toBeLessThan(limit);
    }, 120_000);
  }

  it('hides the secrets of a text of the largest size in time', () => {
    for (const seed of ['-eyJaaaaaaaa', '-----BEGIN PRIVATE KEY-----', `bearer ${'.'.repeat(1999)}a `]) {
      const text = full(seed);
      expect(fastest(() => maskSecretValues(text)), seed.slice(0, 20)).toBeLessThan(LIMIT_MS);
    }
  }, 120_000);
});

describe('what the rules find stays the same', () => {
  /** A small generator with a fixed seed, so a failure can be repeated. */
  const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

  it('a token of three parts is found where the expression finds it', () => {
    const jwt = RULE_PATTERNS.find((r) => r.id === 'jwt')!;
    const pieces = ['eyJ', '.eyJ', '.', '-', '_', 'a', 'Zz9', 'abcdefgh', ' ', '\n', 'ä', 'x'.repeat(16), 'k'.repeat(1990), 'q'.repeat(3995), 'eyJhbGciOiJI.eyJzdWIiOiJhbA.c2lnbmF0dXJlLXZhbHVl'];
    const next = random(41);
    let found = 0;
    for (let i = 0; i < 1500; i += 1) {
      let text = '';
      for (let j = 0; j < 14; j += 1) text += pieces[Math.floor(next() * pieces.length)];
      const expected = [...text.matchAll(new RegExp(jwt.source, 'gu'))].map((m) => [m.index, m.index + m[0].length]);
      const got = detectRiskRules(text, ['secret']).marks.filter((m) => m.rule === 'secret.jwt').map((m) => [m.start, m.end]);
      expect(got, JSON.stringify(text.slice(0, 200))).toEqual(expected.slice(0, 20));
      found += expected.length;
    }
    expect(found).toBeGreaterThan(200);
  });

  it('a base64 run is found with its padding, from 200 characters', () => {
    const run = (text: string) => detectRiskRules(text, ['encoded-block']).marks.map((m) => [m.rule, m.start, m.end]);
    expect(run(`x ${'QUJD'.repeat(50)}== y`)).toEqual([['encoded-block.base64-run', 2, 204]]);
    expect(run(`x ${'QUJD'.repeat(50)}=== y`)).toEqual([['encoded-block.base64-run', 2, 204]]);
    expect(run(`x ${'QUJD'.repeat(49)}ABC y`)).toEqual([]);
  });

  it('an image link is judged by its own line', () => {
    const long = `https://a.example/p?q=${'A'.repeat(130)}`;
    const rules = (text: string) => detectRiskRules(text, ['exfil-link']).marks.map((m) => m.rule);
    expect(rules(`![one](${long}) and [two](https://a.example)`)).toEqual(['exfil-link.image-link-value']);
    expect(rules(`![one](https://a.example/a.png)\n[two](${long})`)).toEqual([]);
    expect(rules(`text\n![${'alt '.repeat(900)}](${long})`)).toEqual(['exfil-link.image-link-value']);
  });

  it('a comment is found once, and one that is short or very long is not', () => {
    const rules = (text: string) => detectRiskRules(text, ['hidden-text']).marks.map((m) => [m.rule, m.start]);
    expect(rules(`a <!-- ${'word '.repeat(12)}--> b`)).toEqual([['hidden-text.html-comment', 2]]);
    expect(rules('a <!-- v2 --> b')).toEqual([]);
    expect(rules(`<!-- ${'x'.repeat(9000)} -->`)).toEqual([]);
  });

  it('a value loses its last punctuation and nothing else', () => {
    expect(looksLikeSecretValue('Hunter2,.;)]}')).toBe(true);
    expect(looksLikeSecretValue('Hunt2,.;)]}')).toBe(false);
    expect(looksLikeSecretValue(`${'.'.repeat(150)}a1`)).toBe(false);
    expect(excerptOf('password: Hunter2Prod.', 0, 22)).toContain('[secret hidden]');
  });
});

describe('the excerpt of a private key', () => {
  const BODY = 'MC4CAQAwBQYDK2VwBCIEIJ3xq0Zk8vN1TtR5bYh2LwPzQe7sUaXoCdFgHiKmNpRs';
  const excerptIn = (text: string): string => detectRiskRules(text, ['secret']).marks.find((m) => m.rule === 'secret.private-key')!.excerpt;

  it('has no character of the key, with its END line and without one', () => {
    for (const text of [`-----BEGIN PRIVATE KEY-----\n${BODY}\n-----END PRIVATE KEY-----\n`, `-----BEGIN PRIVATE KEY-----\n${BODY}`]) {
      expect(excerptIn(text)).toContain('[secret hidden]');
      expect(excerptIn(text)).not.toContain(BODY.slice(0, 12));
    }
  });

  it('keeps the ordinary words after the key', () => {
    expect(excerptIn(`-----BEGIN PRIVATE KEY-----\n${BODY}\n-----END PRIVATE KEY-----\nRotate it on Monday.`)).toContain('Rotate it on Monday.');
  });
});
