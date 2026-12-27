/**
 * @file test/unit/package-read-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission word for one data package, `datapackage:read:<name>`, at every place
 *   that decides on a word: what is such a word, what covers it, what an app may ask, when the owner
 *   is asked again, which live domains it opens, what a publish says about it and what a data map owes.
 * @usage pnpm exec vitest run test/unit/package-read-scope.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { packageOfReadScope, packageReadScope } from '../../src/utils/package-read-scope.js';
import { scopeIsCovered } from '../../src/utils/scope-coverage.js';
import { appScopeDescription, isAppGrantable } from '../../src/services/app-record/grant-vocabulary.js';
import { beyondGrant, narrowToDeclared } from '../../src/services/app-record/grant-scopes.js';
import { allowedDomains, filterDomains } from '../../src/auth/sse-domain-scopes.js';
import { undeclaredScopeFindings, undeclaredScopeNeeds } from '../../src/services/app/scope-needs.js';
import { checkMap } from '../../src/services/data-map/data-map-check.js';
import { DATA_MAP_SPEC, type DataMap } from '../../src/services/data-map-record/data-map-types.js';

const WORD = packageReadScope('open-findings');
const NOT_WORDS = ['datapackage:read:*', 'datapackage:read:', 'datapackage:read', 'datapackage:read:Open', 'datapackage:read:a:b', 'datapackage:write:open-findings', 'storage:read'];

describe('the word', () => {
  it('names its package, and has no wildcard form', () => {
    expect(packageOfReadScope(WORD)).toBe('open-findings');
    for (const w of NOT_WORDS) expect([w, packageOfReadScope(w)]).toEqual([w, null]);
  });

  it('is covered by itself, storage:read and the wildcards over files, and covers nothing else', () => {
    for (const held of ['storage:read', 'storage:*', '*', WORD]) expect([held, scopeIsCovered([held], WORD)]).toEqual([held, true]);
    for (const held of ['storage:write', 'memory:*', packageReadScope('other-one')]) expect([held, scopeIsCovered([held], WORD)]).toEqual([held, false]);
    for (const wanted of ['storage:read', 'storage:write', packageReadScope('other-one')]) expect([wanted, scopeIsCovered([WORD], wanted)]).toEqual([wanted, false]);
  });

  it('is one an app may ask, and its sentence names the package', () => {
    expect(isAppGrantable(WORD)).toBe(true);
    expect(isAppGrantable('memory:read')).toBe(true);
    for (const w of NOT_WORDS.slice(0, 6)) expect([w, isAppGrantable(w)]).toEqual([w, false]);
    expect(appScopeDescription(WORD)).toContain('open-findings');
  });
});

describe('an app that changes what it asks', () => {
  it('asks nobody when it moves from storage:read to the word, and asks for the word when it held neither', () => {
    expect(beyondGrant(['memory:read', 'storage:read'], ['memory:read', WORD])).toEqual([]);
    expect(beyondGrant(['memory:read'], ['memory:read', WORD])).toEqual([WORD]);
    expect(beyondGrant([WORD], ['storage:read'])).toEqual(['storage:read']);
    expect(beyondGrant([WORD], [packageReadScope('other-one')])).toEqual([packageReadScope('other-one')]);
  });

  it('keeps every other word exact: a wide word held is no reason to skip the question about another', () => {
    expect(beyondGrant(['memory:*'], ['memory:write'])).toEqual(['memory:write']);
  });

  it('keeps the package part of storage:read when the grant follows the declaration down', () => {
    expect(narrowToDeclared(['memory:read', 'storage:read'], ['memory:read', WORD], [])).toEqual(['memory:read', WORD]);
    expect(narrowToDeclared(['memory:read'], ['memory:read', WORD], [])).toEqual(['memory:read']);
    expect(narrowToDeclared(['memory:read', 'storage:read'], ['memory:read', 'ai:use'], [])).toEqual(['memory:read']);
  });
});

describe('the live domains', () => {
  const every = ['datapackages', 'datapackage:open-findings', 'datapackage:other-one', 'files', 'memory'];
  it('opens the domain of its own package only, and storage:read opens every one', () => {
    expect(filterDomains(every, allowedDomains([WORD]))).toEqual(['datapackage:open-findings']);
    expect(filterDomains(every, allowedDomains(['storage:read']))).toEqual(every.slice(0, 4));
    expect(filterDomains(every, allowedDomains(['memory:read']))).toEqual(['memory']);
  });
});

describe('what a publish says', () => {
  const page = (code: string, scopes: string) => `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${scopes}"><script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`;
  const ROWS = "AIMEAT.datapackage.rows('pkg:' + me + '/open-findings', 'rows')";

  it('takes the word for a read of a package, and still asks storage:read for the list of them all', () => {
    expect(undeclaredScopeNeeds(page(ROWS, `memory:read ${WORD}`)).missing).toEqual([]);
    expect(undeclaredScopeNeeds(page(ROWS, 'memory:read')).missing).toEqual(['storage:read']);
    expect(undeclaredScopeNeeds(page('AIMEAT.datapackage.list()', WORD)).missing).toEqual(['storage:read']);
    expect(undeclaredScopeNeeds(page("img.src = '/v1/pub/' + path", WORD)).missing).toEqual(['storage:read']);
  });

  it('offers the narrow word to an app that asked for neither', async () => {
    const said = async (code: string) => (await undeclaredScopeFindings(page(code, 'memory:read'), async () => null))[0]?.message;
    expect(await said(ROWS)).toContain('datapackage:read:<name>');
    const file = await said("img.src = '/v1/pub/' + path");
    expect(file).toContain('storage:read');
    expect(file).not.toContain('datapackage:read:<name>');
  });
});

describe('the data map', () => {
  const map = (reads: unknown): DataMap => ({ spec: DATA_MAP_SPEC, what: 'An overview.', usedFor: 'Seeing the week.', form: 'one-person', arrangement: 'It keeps nothing.', machinery: [], leaves: [], held: [], elsewhere: [], source: 'declared', reads } as unknown as DataMap);
  const found = (reads: unknown, scopes: string[]) => checkMap(map(reads), '', scopes).findings.find(f => f.code === 'DATAMAP_READS_UNSTATED');

  it('names a package the app asks for and `reads` leaves out', () => {
    expect(found(undefined, [WORD])?.message).toContain('open-findings');
    expect(found([{ package: 'other-one', fields: ['a'], what: 'x' }], [WORD, packageReadScope('other-one')])?.message).not.toContain('other-one,');
    expect(found([{ package: 'open-findings', fields: ['open'], what: 'the count' }], [WORD])).toBeUndefined();
    expect(found(undefined, ['storage:read'])).toBeUndefined();
  });
});
