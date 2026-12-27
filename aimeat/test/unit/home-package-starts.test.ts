/**
 * @file test/unit/home-package-starts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description packageStartsFor (src/services/home/internal/package-starts.ts): the start app of each package
 *   installed for the person, read from the install record's `landing_path`, with the app's shown name
 *   and address. Another owner's record, a record with no landing, a path that is not an app of the
 *   person and an app removed since are left out; the newest install comes first.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (wish-omistajan-kotin-kym-paketin-paikalla-paketin-aloitus-ensin-e).
 */
import { describe, it, expect } from 'vitest';
import { packageStartsFor } from '../../src/services/home/internal/package-starts.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const config = { nodeId: 'node-test', baseUrl: 'https://place.example', appOriginEnabled: false } as unknown as AimeatConfig;
const SPEC = 'aimeat.install-set-applied/1';

const record = (key: string, value: Record<string, unknown>) => ({ key, value: { spec: SPEC, ...value } });
const apps: Record<string, string> = {
    'alice-family-start-get-started.html': 'GET STARTED',
    'alice-open-onboarding.html': 'ONBOARDING',
};

function storageWith(rows: Array<{ key: string; value: unknown }>): Storage {
    return {
        listMemory: async (ns: string, opts: { prefix?: string }) => (ns === 'install-sets' ? rows.filter(r => r.key.startsWith(opts.prefix ?? '')) : []),
        getAppByOwnerName: async (owner: string, filename: string) => (owner === 'alice' && apps[filename]
            ? { ownerName: owner, filename, manifest: { name: apps[filename] } } : null),
        listSubdomainSites: async () => [],
    } as unknown as Storage;
}

describe('packageStartsFor', () => {
    it('names the start app each install records, with its name and address, newest install first', async () => {
        const storage = storageWith([
            record('install-sets.alice.family-pack--a', {
                owner: 'alice', bundle: { name: 'Family & Friends' }, applied_at: '2026-12-11T10:00:00Z',
                landing_path: '/v1/apps/alice/alice-family-start-get-started.html?mode=inline',
            }),
            record('install-sets.alice.open-start--a', {
                owner: 'alice', bundle: { name: 'Open Start' }, applied_at: '2026-12-12T10:00:00Z',
                landing_path: '/v1/apps/alice/alice-open-onboarding.html?mode=inline',
            }),
        ]);
        expect(await packageStartsFor(storage, config, 'alice')).toEqual([
            { package: 'Open Start', app: 'alice-open-onboarding.html', name: 'ONBOARDING', url: 'https://place.example/v1/apps/alice/alice-open-onboarding.html?mode=inline' },
            { package: 'Family & Friends', app: 'alice-family-start-get-started.html', name: 'GET STARTED', url: 'https://place.example/v1/apps/alice/alice-family-start-get-started.html?mode=inline' },
        ]);
    });

    it('leaves out an install with no landing, another owner\'s record, another owner\'s app and an app removed since', async () => {
        const storage = storageWith([
            record('install-sets.alice.no-landing', { owner: 'alice', bundle: { name: 'A' }, landing_path: null }),
            // The key says alice but the record names bob: both must agree.
            record('install-sets.alice.mismatch', { owner: 'bob', bundle: { name: 'B' }, landing_path: '/v1/apps/alice/alice-open-onboarding.html?mode=inline' }),
            record('install-sets.alice.other-app', { owner: 'alice', bundle: { name: 'C' }, landing_path: '/v1/apps/bob/alice-open-onboarding.html?mode=inline' }),
            record('install-sets.alice.gone', { owner: 'alice', bundle: { name: 'D' }, landing_path: '/v1/apps/alice/removed.html?mode=inline' }),
            record('install-sets.alice.not-a-path', { owner: 'alice', bundle: { name: 'E' }, landing_path: 'https://elsewhere.example/x' }),
            { key: 'install-sets.alice.not-a-record', value: { owner: 'alice', landing_path: '/v1/apps/alice/alice-open-onboarding.html?mode=inline' } },
        ]);
        expect(await packageStartsFor(storage, config, 'alice')).toEqual([]);
    });

    it('answers nothing for a person with no install, which is every home the store did not sell', async () => {
        expect(await packageStartsFor(storageWith([]), config, 'alice')).toEqual([]);
    });
});
