/**
 * @file test/unit/decide-scrub-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a large or an unusual state does to the decide scrubber (services/decide/scrub.ts):
 *   the time it takes at the size POST /v1/ai/decide allows (32000 tokens, 4 characters each), the
 *   written forms of a phone, an IBAN and a henkilötunnus it finds, the ordinary numbers it leaves,
 *   a value nested deep, and two field names that share one placeholder.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-scrub-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42, LB: F-bb9eca5a92, F-58894af79e,
 *     F-497d01fdb9, F-c1ed4cfff2).
 */
import { describe, it, expect } from 'vitest';
import { createScrubber } from '../../src/services/decide/scrub.js';
import { checkDecideRequest, DEFAULT_DECIDE_LIMITS } from '../../src/services/decide/limits.js';

/** Generous: the old code takes from three seconds to half a minute here, the new one milliseconds. */
const BOUND_MS = 1500;
function timed<T>(work: () => T): { out: T; ms: number } {
  // Processor time of this thread: other runs on the machine do not add to it.
  const before = process.threadCpuUsage();
  const out = work();
  const used = process.threadCpuUsage(before);
  return { out, ms: (used.user + used.system) / 1000 };
}
const scrub = (s: string, names: string[] = []): string => createScrubber({ knownNames: names }).text(s);

describe('one request of the largest allowed size', () => {
  it('a table of small numbers takes one pass', () => {
    const { out, ms } = timed(() => scrub('1 '.repeat(62_000)));
    expect(ms).toBeLessThan(BOUND_MS);
    expect(out).toBe('1 '.repeat(62_000));
  });

  it('numbers that each could start a phone take one pass', () => {
    expect(timed(() => scrub('0 '.repeat(62_000))).ms).toBeLessThan(BOUND_MS);
    expect(timed(() => scrub('01-'.repeat(41_000))).ms).toBeLessThan(BOUND_MS);
    expect(timed(() => scrub('(0)'.repeat(41_000))).ms).toBeLessThan(BOUND_MS);
  });

  it('a word of capitals and dashes takes one pass through the street pattern', () => {
    const { out, ms } = timed(() => scrub('A-'.repeat(62_000)));
    expect(ms).toBeLessThan(BOUND_MS);
    expect(out).toBe('A-'.repeat(62_000));
  });

  it('a list of contacts builds the search for their values once', () => {
    const rows = Array.from({ length: 2600 }, (_, i) => ({ id: `r${i}`, email: `u${i}@ex.fi`, note: 'ok' }));
    expect(checkDecideRequest(rows, { q: { type: 'noul', instructions: 'Is it?' } } as never, DEFAULT_DECIDE_LIMITS)).toEqual([]);
    const { out, ms } = timed(() => createScrubber().value(rows));
    expect(ms).toBeLessThan(BOUND_MS);
    expect(out[0]).toEqual({ id: 'r0', email: '[EMAIL_1]', note: 'ok' });
    expect(out[2599]).toEqual({ id: 'r2599', email: '[EMAIL_2600]', note: 'ok' });
  });

  it('many learnt values and a long text beside them take one pass', () => {
    const phones = Array.from({ length: 9000 }, (_, i) => `x${i.toString(36)}`);
    const { out, ms } = timed(() => createScrubber().value({ phone: phones, name: phones.slice(0, 2000), note: 'x1 y '.repeat(8000) }));
    expect(ms).toBeLessThan(BOUND_MS);
    expect(out.note).not.toContain('x1');
  });
});

describe('what the search for known values finds, as before', () => {
  it('any letter case, any white space, a case ending, never inside a word', () => {
    const names = ['Aino Mäkelä', 'Anna-Liisa Öhman', 'Κώστας Παππάς'];
    expect(scrub('AINO  MÄKELÄ tuli.', names)).toBe('[PERSON_1] tuli.');
    expect(scrub('aino\nmäkelälle ja Mäkelän', names)).toBe('[PERSON_1] ja [PERSON_2]');
    expect(scrub('Annalle, anna, Annamari, Öhmanilta', names)).toBe("[PERSON_1], anna, Annamari, Öhmanilta");
    expect(scrub("Aino's ja Aino:n", names)).toBe('[PERSON_1] ja [PERSON_2]');
    expect(scrub('ΚΏΣΤΑΣ ΠΑΠΠΆΣ', names)).toBe('[PERSON_1]');
  });

  it('a value learnt from a field is found elsewhere, the longest one first, also a very long one', () => {
    const long = 'Pitkä rivi numero yksi '.repeat(12).trim();
    const out = createScrubber().value({
      address: ['Talo', 'Talo 5 oikealla', long], a: 'TALO 5 oikealla ja talo.', b: `Alku ${long.toUpperCase()} loppu`, c: 'Talossa', d: 'x Talo_1',
    });
    expect(out.a).toBe('[ADDRESS_2] ja [ADDRESS_1].');
    expect(out.b).toBe('Alku [ADDRESS_3] loppu');
    expect(out.c).toBe('Talossa');
    expect(out.d).toBe('x Talo_1');
  });
});

describe('written forms that leave the text', () => {
  it.each([
    ['tel:0401234567', 'tel:[PHONE_1]'],
    ['Puh:+358401234567', 'Puh:[PHONE_1]'],
    ['Puh.0401234567', 'Puh.[PHONE_1]'],
    ['Aino,0401234567', 'Aino,[PHONE_1]'],
    ['12,0401234567,x', '12,[PHONE_1],x'],
    ['a,+358 40 123 4567', 'a,[PHONE_1]'],
    ['puh/0401234567', 'puh/[PHONE_1]'],
    ['0401234567/0507654321', '[PHONE_1]/[PHONE_2]'],
    ['+358(0)401234567', '[PHONE_1]'],
    ['+358 (0)40 123 4567', '[PHONE_1]'],
    ['040.123.4567', '[PHONE_1]'],
    ['+358.40.123.4567 ok', '[PHONE_1] ok'],
    ['(040)1234567', '[PHONE_1]'],
    ['00358 40 1234567', '[PHONE_1]'],
    ['040 123 4567 050 987 6543', '[PHONE_1] [PHONE_2]'],
    ['1) 040 123 4567', '1) [PHONE_1]'],
    ['kpl 2 0401234567', 'kpl 2 [PHONE_1]'],
    ['131052-308t', '[HETU_1]'],
    ['tunnus 131052-308t.', 'tunnus [HETU_1].'],
    ['fi21 1234 5600 0007 85', '[IBAN_1]'],
    ['fi2112345600000785', '[IBAN_1]'],
    ['FI21-1234-5600-0007-85', '[IBAN_1]'],
    ['de89 3704 0044 0532 0130 00 ja fi21 1234 5600 0007 85', '[IBAN_1] ja [IBAN_2]'],
    ['FI21 1234 5600 0007 85 040 123 4567', '[IBAN_1] [PHONE_1]'],
  ])('%s', (text, want) => {
    const sc = createScrubber();
    expect(sc.text(text)).toBe(want);
    expect(sc.restore(want)).toBe(text);
  });

  it('a number under a phone, account or identity field is replaced, and found in the text', () => {
    const sc = createScrubber();
    const out = sc.value({ phone: 358401234567, gsm: [401234567, '050 111 2222'], note: 'soita 358401234567', tel: 12, age: 358401234568, mobile: true }) as Record<string, unknown>;
    expect(out).toEqual({ phone: '[PHONE_1]', gsm: ['[PHONE_2]', '[PHONE_3]'], note: 'soita [PHONE_1]', tel: 12, age: 358401234568, mobile: true });
    expect(sc.restore('[PHONE_1]')).toBe('358401234567');
    expect(createScrubber({ allow: ['phone'] }).value({ phone: 358401234567 })).toEqual({ phone: 358401234567 });
  });
});

describe('ordinary numbers that stay', () => {
  it.each([
    'viite:123456789', 'tilaus,123456789', '1,0512345', 'kurssi 0,0512345678', 'kurssi 0.0512345678', '05.06.2026 12.30', '05.06.2026.12.30', 'klo:08:15',
    '1 020 300 400 €', '5 040 123 456 €', '60.1699,24.9384', '10.0.255.01', '192.168.001.010', 'v1.05.123', 'INV-0412345678', '2026/05/12', '05/06/2026',
    'sku:05', '1.0412345678', 'yht. 1 234,50 €, alv 25,5 %', '3323553-5,0112038-9', 'kpl 2 0112038-9', 'fi21 kuja talo ovet ikku nat', 'fi21 1234 5600 0007 86',
    'FI21-1234-5600-0007-86', '131052-308u', 'no12 abcd efg', 'EAN 1 0641234567890', '2026-05-12T04:05:06.041234567Z', '#0412', '4/0412',
  ])('%s', (text) => { expect(scrub(text)).toBe(text); });
});

describe('an English address after a phone', () => {
  it.each([
    ['Aino,0401234567 10 Downing Street', 'Aino,[PHONE_1] [ADDRESS_1]'],
    ['Call 040 123 4567 10 Downing Street', 'Call [PHONE_1] [ADDRESS_1]'],
    ['Phones 0401234567,0507654321 10 Downing Street', 'Phones [PHONE_1],[PHONE_2] [ADDRESS_1]'],
    // Without a street the last digits belong to the phone, whatever name follows.
    ['0401 234 56 78 Aino', '[PHONE_1] Aino'],
    ['040 123 45 67 Aino Street', '[PHONE_1] Aino Street'],
    ['Call +43 664 1234 567890 Anna Lane', 'Call [PHONE_1] Anna Lane'],
    ['Call +44 7911-315-661613 John Drive', 'Call [PHONE_1] John Drive'],
    ['Call +358 40 123 45 (67) Anna Lane', 'Call [PHONE_1] Anna Lane'],
  ])('%s', (text, out) => { expect(scrub(text)).toBe(out); });
});

describe('a value nested deep', () => {
  const nest = (levels: number, v: unknown): unknown => { let out = v; for (let i = 0; i < levels; i++) out = i % 2 ? [out] : { a: out }; return out; };

  it('70 levels down is scrubbed like the rest', () => {
    const sc = createScrubber();
    const out = JSON.stringify(sc.value(nest(70, { name: 'Aino Mäkelä', text: 'aino@example.fi, Mäkelä' })));
    expect(out).toContain('{"name":"[PERSON_1]","text":"[EMAIL_1], [PERSON_2]"}');
    expect(out).not.toContain('Mäkelä');
  });

  it('a state deeper than any record is refused, never sent as it is', () => {
    expect(() => createScrubber().value(nest(2000, 'aino@example.fi'))).toThrowError(expect.objectContaining({ code: 'INVALID_REQUEST', status: 400 }) as Error);
  });
});

describe('two field names with one placeholder', () => {
  it('keep both values, and neither name goes out as it was written', () => {
    const sc = createScrubber();
    const out = sc.value({ 'aino@example.fi': 1, 'AINO@example.fi': 2, 'Aino@Example.fi': 3, other: 4 });
    expect(out).toEqual({ '[EMAIL_1]': 1, '[EMAIL_1] (2)': 2, '[EMAIL_1] (3)': 3, other: 4 });
    expect(sc.report().removed.email).toBe(1);
  });

  it('thousands of them take one pass', () => {
    const word = 'abcdefghijklm';
    const keys = Array.from({ length: 5000 }, (_, i) => `${[...word].map((c, b) => ((i >> b) & 1 ? c.toUpperCase() : c)).join('')}@x.fi`);
    const { out, ms } = timed(() => createScrubber().value(Object.fromEntries(keys.map((k) => [k, 1]))));
    expect(ms).toBeLessThan(BOUND_MS);
    expect(Object.keys(out)).toHaveLength(5000);
  });
});
