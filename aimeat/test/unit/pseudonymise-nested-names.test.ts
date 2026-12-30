/**
 * @file test/unit/pseudonymise-nested-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's name written as an object or a list is a name in the protect and the drop mode
 *   of a regulated data domain (services/classification/internal/pseudonymise.ts, security review
 *   portion 98): `name: { first, last }` went to an outside model unchanged, because only a string under a
 *   name field was read as one. Also a text that was taken out of a record, which loses the record's
 *   name fields unless the record is given beside it.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/pseudonymise-nested-names.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect } from 'vitest';
import { protectValue } from '../../src/services/classification/internal/pseudonymise.js';

const KEY = Buffer.alloc(32, 7);
const C = 'workspace\u0000organism:o1\u0000ws-1';
const NAME = /^\[name-[0-9a-f]{8}\]$/;
const protect = <T>(v: T, opts?: Parameters<typeof protectValue>[3]) => protectValue(v, KEY, C, opts);

describe('a name field whose value is an object or a list', () => {
  it('protect: every text inside it is replaced, whatever the inner fields are called', () => {
    const { value, counts } = protect({ name: { first: 'Aino', last: 'Esimerkki' }, visits: 3 });
    expect(value.name.first).toMatch(NAME);
    expect(value.name.last).toMatch(NAME);
    expect(value.visits).toBe(3);
    expect(counts.name).toBe(2);
  });

  it('protect: a list of name objects, with a list inside, and a name chosen from a list of options', () => {
    const { value } = protect({
      name: [{ use: 'official', family: 'Esimerkki', given: ['Aino', 'Maria'] }],
      displayName: { label: 'Aino Esimerkki', value: 'aino' },
    });
    expect(JSON.stringify(value)).not.toMatch(/Esimerkki|Aino|Maria/i);
  });

  it('protect: a person field holding an object loses the parts of the name and keeps the rest', () => {
    const { value } = protect({ potilas: { first: 'Aino', last: 'Esimerkki', diagnosis: 'influenza', seen: { first: 'Aino' } } });
    expect(value.potilas.first).toMatch(NAME);
    expect(value.potilas.last).toMatch(NAME);
    expect(value.potilas.diagnosis).toBe('influenza');
  });

  it('drop: the name field leaves the record, as a plain name does', () => {
    const { value, counts } = protect({
      name: { first: 'Aino', last: 'Esimerkki' }, nimi: ['Aino', 'Maria'],
      asiakas: { given: 'Aino', family: 'Esimerkki', status: 'active' }, note: 'control visit',
    }, { drop: true });
    expect(value).toEqual({ asiakas: { status: 'active' }, note: 'control visit' });
    expect(counts.name).toBe(6);
  });

  it('protects nothing twice', () => {
    const once = protect({ name: { first: 'Aino', last: 'Esimerkki' } }).value;
    expect(protect(once).value).toEqual(once);
  });

  it('use kept: a record without a name goes as it was, and a plain name field as before', () => {
    const plain = { title: 'Report', range: { first: 'a', last: 'z' }, tags: ['x'], count: 2 };
    expect(protect(plain).value).toEqual(plain);
    expect(protect({ name: 'Aino Esimerkki' }).value.name).toMatch(NAME);
    expect(protect({ name: 'Aino Esimerkki', a: 1 }, { drop: true }).value).toEqual({ a: 1 });
  });
});

describe('a text taken out of a record', () => {
  const record = { name: { first: 'Aino', last: 'Esimerkki' }, note: 'control visit, aino@example.com' };

  it('protect: the names of the record are replaced in it with the stand-ins the record itself gets', () => {
    const text = 'Aino Esimerkki control visit, aino@example.com';
    const { value } = protect(text, { takenFrom: record });
    const names = protect(record).value.name;
    expect(value).toMatch(new RegExp(`^\\[name-${names.first.slice(6, 14)}\\] \\[name-${names.last.slice(6, 14)}\\] control visit, \\[email-`));
  });

  it('drop: they are removed', () => {
    expect(protect('Aino Esimerkki control visit', { takenFrom: record, drop: true }).value).toBe('[removed name] [removed name] control visit');
  });

  it('a name cut by the edge of the text is replaced too', () => {
    expect(protect('…merkki control visit, seen by Esim…', { takenFrom: record }).value).not.toMatch(/merkki|Esim/);
  });

  it('use kept: a longer word that only begins with a name stays', () => {
    expect(protect('Ainokainen control visit', { takenFrom: record }).value).toBe('Ainokainen control visit');
  });
});
