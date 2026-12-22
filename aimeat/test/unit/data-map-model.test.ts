/**
 * @file test/unit/data-map-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map's vocabulary, and the one check that pays for the whole feature actually
 *   fires.
 *
 *   THE CONTRADICTION TEST IS THE POINT. An app that says several people share it, whose every row
 *   lands in one person's own memory, is the defect this exists to catch — four separate bugs in one
 *   CRM that were all the same bug. If that assertion ever goes green by accident, the map is
 *   decoration.
 * @version-history
 *   v2.3.0 — 2026-12-22 — Every word the component reads is in every language, and every finding of the
 *     node's check has words of its own.
 *   v2.2.0 — 2026-11-22 — The byte-identical check against the old app catalogue's copy
 *     (src/static/app-catalog/js/data-map-model.js) goes with that copy; one model file is left.
 *   v2.1.0 — 2026-11-01 — A static page that reads files somebody else writes is no contradiction, on
 *     both the page's copy and the server's check (WP10e C3).
 *   v2.0.0 — 2026-08-25 — Rewritten for aimeat.datamap/2.
 */
import { describe, it, expect } from 'vitest';
import {
  labelKeyFor, orderRows, contradictionOf, placesOf, stateOf, findingWords, VALUES, DATA_MAP_SPEC, FINDING_CODES as PAGE_CODES,
} from '../../public/components/data-map/model.js';
import { checkMap, FINDING_CODES } from '../../src/services/data-map/data-map-check.js';
import { readFileSync } from 'node:fs';

const words = (lang: string) => JSON.parse(readFileSync(new URL(`../../locales/${lang}.json`, import.meta.url), 'utf8')) as Record<string, unknown>;

describe('the words of the component', () => {
  const component = readFileSync(new URL('../../public/components/DataMap.js', import.meta.url), 'utf8');
  it.each(['en', 'fi', 'es'])('are all in %s, in the one place the component reads', lang => {
    const table = words(lang);
    const keys = [...component.matchAll(/say\('(dataMap\.[^']+)'\)/g)].map(m => m[1]!)
      .concat(Object.entries(VALUES as Record<string, string[]>).flatMap(([axis, vs]) => vs.map(v => `dataMap.${axis}.${v}`)))
      .concat(FINDING_CODES.map(c => `dataMap.finding.${c}`));
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.filter(k => typeof table[k] !== 'string')).toEqual([]);
  });
  it('knows every finding the node makes', () => {
    expect([...PAGE_CODES]).toEqual([...FINDING_CODES]);
  });
  it('says a finding from its code, with the rows it is about, and a newer one in the node\'s words', () => {
    const say = (k: string) => k;
    const { findings } = checkMap({ ...map({ held: [row({ what: 'notes.*', why: '' })] }) } as never, '2026-12-22T00:00:00.000Z');
    expect(findingWords(say, findings[0]!)).toBe('dataMap.finding.DATAMAP_ROW_NO_WHY: notes.*');
    expect(findingWords(say, { code: 'DATAMAP_NO_ARRANGEMENT', message: 'm' })).toBe('dataMap.finding.DATAMAP_NO_ARRANGEMENT.');
    expect(findingWords(say, { code: 'DATAMAP_OF_A_NEWER_NODE', message: 'As written.' })).toBe('As written.');
  });
});

describe('labelKeyFor', () => {
  it('maps a known value to its key', () => {
    expect(labelKeyFor('where', 'organism-workspace')).toBe('dataMap.where.organism-workspace');
  });
  it('returns null for a word this build does not know, so the raw word can be printed', () => {
    expect(labelKeyFor('where', 'somewhere-a-newer-node-invented')).toBeNull();
  });
  it('every axis value has a key', () => {
    for (const axis of Object.keys(VALUES)) {
      for (const value of VALUES[axis as keyof typeof VALUES]) {
        expect(labelKeyFor(axis, value)).toBe(`dataMap.${axis}.${value}`);
      }
    }
  });
});

/** The shape a real map has, trimmed to what these functions read. */
const row = (over: Record<string, unknown> = {}) => ({
  what: 'x.*', holds: 'things', kind: 'register', usedFor: 'shown-as-a-list',
  where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
  writers: ['the-app-for-the-person'], shape: 'one-record', keptFor: 'until-deleted',
  lossRisk: 'only-copy', personalData: 'no', why: 'because.', ...over,
});
const map = (over: Record<string, unknown> = {}) => ({
  spec: 'aimeat.datamap/2', what: 'An app.', usedFor: 'Doing a thing.', form: 'one-person',
  arrangement: 'In your own memory.', machinery: [], leaves: [], held: [row()], elsewhere: [],
  source: 'declared', at: '2026-08-25T00:00:00.000Z', ...over,
});

describe('contradictionOf: the check the whole feature exists for', () => {
  it('catches a shared app whose every row is in one person own memory', () => {
    // This is CADENCE's original defect, in one assertion.
    expect(contradictionOf(map({ form: 'group' }))).toBe('dataMap.contradiction.sharedButPrivate');
  });

  it.each(['group', 'organism-workspace', 'shared-with-named'])(
    'fires for form %s', form => {
      expect(contradictionOf(map({ form }))).toBe('dataMap.contradiction.sharedButPrivate');
    });

  it('does not fire when a shared app really does write where the group can read', () => {
    const shared = map({ form: 'group', held: [row({ where: 'organism-workspace' })] });
    expect(contradictionOf(shared)).toBeNull();
  });

  it('does not fire when the only shared space is a ROW store', () => {
    // The row store is a separate `where` from the workspace it sits in, so a check that only knew
    // about 'organism-workspace' would accuse an app whose team data all lives in rows of keeping it
    // in one person's memory — which is the opposite of true.
    const shared = map({ form: 'group', held: [row({ where: 'organism-rows' })] });
    expect(contradictionOf(shared)).toBeNull();
  });

  it('catches a one-person app writing where more than one person reads', () => {
    const m = map({ form: 'one-person', held: [row({ where: 'organism-workspace' })] });
    expect(contradictionOf(m)).toBe('dataMap.contradiction.personalButShared');
  });

  it('catches a one-person app writing into a shared ROW store', () => {
    const m = map({ form: 'one-person', held: [row({ where: 'organism-rows' })] });
    expect(contradictionOf(m)).toBe('dataMap.contradiction.personalButShared');
  });

  it('catches a static page that lists things it stores', () => {
    expect(contradictionOf(map({ form: 'static' }))).toBe('dataMap.contradiction.staticButStores');
  });

  it('says nothing about a map with no rows', () => {
    expect(contradictionOf(map({ held: [] }))).toBeNull();
  });

  // Varoituskartta (2026-11-02): a static page that draws public files the owner's agent writes.
  it('says nothing about a static page that reads files somebody else writes', () => {
    const read = row({ where: 'file-storage', readers: 'anyone', writers: ['an-agent'] });
    expect(contradictionOf(map({ form: 'static', held: [read] }))).toBeNull();
    const words = row({ where: 'file-storage', writers: 'Claude Jounin pyynnöstä' });
    expect(contradictionOf(map({ form: 'static', held: [words] }))).toBeNull();
    const checked = checkMap(map({ form: 'static', held: [read, words] }) as never, '2026-11-02T00:00:00.000Z');
    expect(checked.findings.map(f => f.code)).not.toContain('DATAMAP_FORM_CONTRADICTED');
  });

  it('still catches a static page with a row the page writes or that names no writer', () => {
    const own = row({ writers: ['person-in-the-ui'] });
    expect(contradictionOf(map({ form: 'static', held: [own] }))).toBe('dataMap.contradiction.staticButStores');
    const silent = row({ writers: [] });
    expect(contradictionOf(map({ form: 'static', held: [silent] }))).toBe('dataMap.contradiction.staticButStores');
    const checked = checkMap(map({ form: 'static', held: [own] }) as never, '2026-11-02T00:00:00.000Z');
    expect(checked.findings.map(f => f.code)).toContain('DATAMAP_FORM_CONTRADICTED');
  });
});

describe('orderRows: what would cost the most comes first', () => {
  it('puts the only copy of something about a person above a replaceable cache', () => {
    const cache = row({ what: 'cache.*', lossRisk: 'may-vanish', personalData: 'no' });
    const people = row({ what: 'people.*', lossRisk: 'only-copy', personalData: 'yes' });
    expect(orderRows([cache, people])[0].what).toBe('people.*');
  });

  it('puts an unexplained row above an explained one of the same weight', () => {
    const explained = row({ what: 'a.*', why: 'because.' });
    const not = row({ what: 'b.*', why: '' });
    expect(orderRows([explained, not])[0].what).toBe('b.*');
  });
});

describe('placesOf', () => {
  it('counts rows per place, biggest first', () => {
    const m = map({ held: [
      row({ where: 'organism-workspace' }),
      row({ where: 'organism-workspace' }),
      row({ where: 'owner-memory-private' }),
    ] });
    expect(placesOf(m)).toEqual([
      { where: 'organism-workspace', n: 2 },
      { where: 'owner-memory-private', n: 1 },
    ]);
  });
});

describe('stateOf', () => {
  it('a map nobody wrote is missing, and that is never guessed away', () => {
    expect(stateOf(null)).toBe('missing');
    expect(stateOf(map({ source: 'none' }))).toBe('missing');
  });

  // Found on the production node: 110 apps still carried a stamp from the version that DERIVED a
  // map from permission words, and the list read those as written maps — the same lie, one layer up.
  it('a map from an older spec is missing, because that version guessed', () => {
    expect(stateOf(map({ spec: 'aimeat.datamap/1' }))).toBe('missing');
    expect(DATA_MAP_SPEC).toBe('aimeat.datamap/2');
  });
  it('a contradiction outranks an unfinished row', () => {
    expect(stateOf(map({ form: 'group', held: [row({ why: '' })] }))).toBe('contradicted');
  });
  it('a row with no why is unfinished', () => {
    expect(stateOf(map({ held: [row({ why: '' })] }))).toBe('unfinished');
  });
  it('a complete map is written', () => {
    expect(stateOf(map())).toBe('stated');
  });
});
