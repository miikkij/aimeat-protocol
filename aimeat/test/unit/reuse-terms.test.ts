/**
 * @file test/unit/reuse-terms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a licence allows (services/datapackage/reuse-terms.ts), read from the spellings the
 *   sources really use: the ids of this node's wizard, the CKAN ids and deed addresses of the Finnish
 *   open data catalogue, and the EU vocabulary IRIs of data.europa.eu. Content nobody licensed gives no
 *   permission, and the directory's `uses` filter leaves it out.
 * @usage pnpm exec vitest run test/unit/reuse-terms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { creditLine, readUses, termsOfLicence, termsWithSale, usesNotGiven } from '../../src/services/datapackage/reuse-terms.js';
import { applyFilters } from '../../src/services/discovery/facets.js';
import type { DiscoveryEntry } from '../../src/services/discovery/types.js';

const EU = 'http://publications.europa.eu/resource/authority/licence/';

describe('a licence is read from every spelling the sources use', () => {
  it.each([
    ['CC-BY-4.0', 'CC-BY-4.0'], ['cc-by-4.0', 'CC-BY-4.0'], ['cc-by', 'CC-BY-4.0'],
    ['http://creativecommons.org/licenses/by/4.0/', 'CC-BY-4.0'],
    ['https://creativecommons.org/licenses/by/4.0/deed.fi', 'CC-BY-4.0'],
    ['https://creativecommons.org/licenses/by-sa/3.0/', 'CC-BY-SA-3.0'],
    ['http://dcat-ap.de/def/licenses/cc-by', 'CC-BY-4.0'],
    ['http://dcat-ap.de/def/licenses/cc-by/4.0', 'CC-BY-4.0'],
    [`${EU}CC_BY_4_0`, 'CC-BY-4.0'], [`${EU}CC_BYNC_4_0`, 'CC-BY-NC-4.0'], [`${EU}CC_BYNCSA_4_0`, 'CC-BY-NC-SA-4.0'],
    [`${EU}CC0`, 'CC0-1.0'], ['CC0-1.0', 'CC0-1.0'], ['cc-zero', 'CC0-1.0'], ['cc-zero-1.0', 'CC0-1.0'],
    ['https://creativecommons.org/publicdomain/zero/1.0/', 'CC0-1.0'],
    ['odc-odbl', 'ODbL-1.0'], [`${EU}ODC_BL`, 'ODbL-1.0'], [`${EU}ODC_BY`, 'ODC-By-1.0'], [`${EU}ODC_PDDL`, 'PDDL-1.0'],
    ['http://dcat-ap.de/def/licenses/dl-by-de/2.0', 'DL-DE-BY-2.0'], ['https://www.govdata.de/dl-de/zero-2-0', 'DL-DE-ZERO-2.0'],
  ])('%s is %s', (said, id) => {
    expect(termsOfLicence(said).licence).toBe(id);
  });

  it('does not take another licence for a known one', () => {
    for (const said of ['notspecified', 'other-open', 'CC-BYTE-1.0', 'hki-cc-by-like', 'OGL-UK-3.0', 'https://example.org/terms/cc-by-our-way']) {
      const t = termsOfLicence(said);
      expect(t.licence, said).toBe(said);
      expect(Object.values(t.uses).every(a => a === 'unstated'), said).toBe(true);
    }
  });

  it('takes the address when the id says nothing', () => {
    expect(termsOfLicence('other', 'https://creativecommons.org/licenses/by/4.0/').licence).toBe('CC-BY-4.0');
    expect(termsOfLicence('other', 'https://example.org/terms').url).toBe('https://example.org/terms');
  });
});

describe('what a licence allows', () => {
  it('CC BY gives all five and asks for the credit', () => {
    const t = termsOfLicence('CC-BY-4.0');
    expect(t.uses).toEqual({ modify: 'yes', publish: 'yes', commercial: 'yes', resell: 'yes', ai_training: 'yes' });
    expect(t.attribution).toBe(true);
    expect(t.share_alike).toBeUndefined();
  });
  it('NC refuses commercial use, ND refuses changes, SA is told', () => {
    expect(termsOfLicence('CC-BY-NC-4.0').uses).toMatchObject({ commercial: 'no', resell: 'no', publish: 'yes', modify: 'yes' });
    expect(termsOfLicence('CC-BY-ND-4.0').uses).toMatchObject({ commercial: 'yes', modify: 'no', ai_training: 'unstated' });
    expect(termsOfLicence('CC-BY-SA-4.0').share_alike).toBe(true);
  });
  it('no licence gives no permission', () => {
    for (const none of [undefined, null, '', '  ']) {
      const t = termsOfLicence(none);
      expect(t.licence).toBeNull();
      expect(usesNotGiven(t, ['publish'])).toEqual([{ use: 'publish', answer: 'unstated' }]);
    }
    expect(usesNotGiven(null, ['modify'])).toEqual([{ use: 'modify', answer: 'unstated' }]);
  });
  it('a seller\'s own terms answer before the licence', () => {
    const t = termsWithSale(termsOfLicence('proprietary'), { derivatives: true, resale: false, attribution: true, commercial: true, note: 'Ask first' });
    expect(t.uses).toEqual({ modify: 'yes', publish: 'unstated', commercial: 'yes', resell: 'no', ai_training: 'unstated' });
    expect(t.attribution).toBe(true);
    expect(t.note).toBe('Ask first');
  });
});

describe('the words a caller names', () => {
  it('reads a list and a CSV, and names what is not a use', () => {
    expect(readUses('commercial, Publish,commercial')).toEqual({ uses: ['commercial', 'publish'], unknown: [] });
    expect(readUses(['modify', 'sell'])).toEqual({ uses: ['modify'], unknown: ['sell'] });
    expect(readUses(undefined)).toEqual({ uses: [], unknown: [] });
  });
  it('credits the maker, in the maker\'s own words when there are any', () => {
    const terms = termsOfLicence('CC-BY-4.0');
    expect(creditLine({ title: 'City prices', maker: 'alice', terms, address: 'https://node.example/d' })).toBe('"City prices", alice, CC-BY-4.0, https://node.example/d');
    expect(creditLine({ title: 'x', maker: 'y', terms, words: 'Source: Alice' })).toBe('Source: Alice');
  });
});

describe('the directory filter', () => {
  const entry = (id: string, licence: string | null, type: DiscoveryEntry['type'] = 'dataset'): DiscoveryEntry => ({
    type, segment: null, id, title: id, description: '', tags: [], visibility: 'public', owner: 'alice@n', node: 'n', score: 0, updatedAt: '', href: '',
    ...(type === 'dataset' ? { dataset: { terms: termsOfLicence(licence) } as DiscoveryEntry['dataset'] } : {}),
  });
  it('keeps only what gives every named use', () => {
    const all = [entry('by', 'CC-BY-4.0'), entry('nc', 'CC-BY-NC-4.0'), entry('none', null), entry('app', null, 'app')];
    expect(applyFilters(all, { uses: ['commercial'] }).map(e => e.id)).toEqual(['by']);
    expect(applyFilters(all, { uses: ['publish'] }).map(e => e.id)).toEqual(['by', 'nc']);
    expect(applyFilters(all, {}).length).toBe(4);
  });
});
