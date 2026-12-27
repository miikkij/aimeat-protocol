/**
 * @file test/unit/extension-owner-config.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The plain config values an owner set on an installed extension, across an in-place
 *   update (services/extension/owner-config.ts):
 *   - a field the owner set keeps the installed value, and a field nobody set takes the new
 *     manifest's value, so an author's changed default still reaches the install;
 *   - a field the new manifest no longer declares is named as dropped, never carried;
 *   - a secret field, a host field, a node-owned key and emailPolicy are not carried here;
 *   - a record with no mark is compared with the kept snapshot of the installed version;
 *   - a build nobody configured gets no mark, so it stays identical to its manifest.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-owner-config.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { describe, it, expect } from 'vitest';
import {
    carryOwnerConfig, markOwnerSet, ownerSetFields, carriedConfigAnswer, OWNER_SET_KEY,
} from '../../src/services/extension/owner-config.js';
import { SECRET_KEYS_FIELD } from '../../src/services/extension-record/secrets.js';
import { NETWORK_HOST_FIELDS_KEY } from '../../src/services/extension-record/network-hosts.js';

describe('markOwnerSet: what PATCH /v1/extensions/:name/config records', () => {
    it('names the plain fields, sorted, and adds to an earlier mark', () => {
        const once = markOwnerSet({ B: 2, A: 1 }, ['B']);
        expect(once[OWNER_SET_KEY]).toEqual(['B']);
        expect(ownerSetFields(markOwnerSet(once, ['A']))).toEqual(['A', 'B']);
    });

    it('leaves out a secret field, a host field, a node-owned key and emailPolicy', () => {
        const config = {
            PLAIN: 'x', KEY: 'v2:ciphertext', HOST: 'a.example', emailPolicy: 'owner-only',
            [SECRET_KEYS_FIELD]: ['KEY'], [NETWORK_HOST_FIELDS_KEY]: [{ field: 'HOST', required: true }],
        };
        const marked = markOwnerSet(config, ['PLAIN', 'KEY', 'HOST', 'emailPolicy', '__schedules']);
        expect(marked[OWNER_SET_KEY]).toEqual(['PLAIN']);
    });

    it('stores no mark when there is nothing to name', () => {
        const marked = markOwnerSet({ KEY: 'c', [SECRET_KEYS_FIELD]: ['KEY'] }, ['KEY']);
        expect(OWNER_SET_KEY in marked).toBe(false);
    });
});

describe('carryOwnerConfig: an in-place update', () => {
    it('keeps the value the owner set, and takes the new manifest\'s value for a field nobody set', () => {
        const installed = markOwnerSet({ GREETING: 'Moi', LIMIT: 5 }, ['GREETING']);
        const next = { GREETING: 'Hello', LIMIT: 9, ADDED: 'n' };
        const out = carryOwnerConfig(next, installed);
        expect(out.config.GREETING).toBe('Moi');
        expect(out.config.LIMIT).toBe(9);
        expect(out.config.ADDED).toBe('n');
        expect(out.kept).toEqual(['GREETING']);
        expect(out.dropped).toEqual([]);
        expect(out.config[OWNER_SET_KEY]).toEqual(['GREETING']);
        // The new build's object is not changed in place.
        expect(next.GREETING).toBe('Hello');
    });

    it('names a field the new manifest no longer declares as dropped, and does not carry it', () => {
        const installed = markOwnerSet({ GREETING: 'Moi', OLD: 'y' }, ['GREETING', 'OLD']);
        const out = carryOwnerConfig({ GREETING: 'Hello' }, installed);
        expect('OLD' in out.config).toBe(false);
        expect(out.dropped).toEqual(['OLD']);
        expect(out.config[OWNER_SET_KEY]).toEqual(['GREETING']);
    });

    it('does not carry a field that is a secret or a host field in the new build', () => {
        const installed = markOwnerSet({ TOKEN: 'plain-before', HOST: 'old.example' }, ['TOKEN', 'HOST']);
        const next = {
            TOKEN: 'new-default', HOST: '',
            [SECRET_KEYS_FIELD]: ['TOKEN'], [NETWORK_HOST_FIELDS_KEY]: [{ field: 'HOST', required: false }],
        };
        const out = carryOwnerConfig(next, installed);
        expect(out.config.TOKEN).toBe('new-default');
        expect(out.config.HOST).toBe('');
        expect(out.kept).toEqual([]);
        expect(OWNER_SET_KEY in out.config).toBe(false);
    });

    it('a mark that names a node-owned key carries nothing for it', () => {
        const installed = { emailPolicy: 'unrestricted', __schedules: [1], [OWNER_SET_KEY]: ['emailPolicy', '__schedules'] };
        const out = carryOwnerConfig({ emailPolicy: 'owner-only', __schedules: [2] }, installed);
        expect(out.config.emailPolicy).toBe('owner-only');
        expect(out.config.__schedules).toEqual([2]);
        expect(out.kept).toEqual([]);
    });

    it('a build nobody configured gets no mark and equals its manifest', () => {
        const next = { GREETING: 'Hello', LIMIT: 5 };
        const out = carryOwnerConfig(next, { GREETING: 'Hello', LIMIT: 5 });
        expect(out.config).toEqual(next);
        expect(out.kept).toEqual([]);
    });
});

describe('carryOwnerConfig: an install with no mark, judged by the kept snapshot of its version', () => {
    const snapshot = { GREETING: 'Hello', LIMIT: 5, NESTED: { a: 1, b: 2 }, KEY: 'v2:deployed', [SECRET_KEYS_FIELD]: ['KEY'] };

    it('a value that differs from the snapshot counts as the owner\'s', () => {
        const installed = { ...snapshot, GREETING: 'Moi', KEY: 'v2:rotated' };
        const out = carryOwnerConfig({ GREETING: 'Hello', LIMIT: 9, NESTED: { a: 1, b: 2 }, [SECRET_KEYS_FIELD]: ['KEY'] }, installed, snapshot);
        expect(out.config.GREETING).toBe('Moi');
        expect(out.config.LIMIT).toBe(9);
        expect(out.kept).toEqual(['GREETING']);
        // A secret that differs is a fresh ciphertext, never a value to carry here.
        expect('KEY' in out.config).toBe(false);
    });

    it('an object value compares by content, whatever its key order', () => {
        const installed = { ...snapshot, NESTED: { b: 2, a: 1 } };
        expect(carryOwnerConfig({ ...snapshot }, installed, snapshot).kept).toEqual([]);
    });

    it('with no snapshot, nothing is carried: the node cannot tell a set value from a default', () => {
        const out = carryOwnerConfig({ GREETING: 'Hello' }, { GREETING: 'Moi' });
        expect(out.config.GREETING).toBe('Hello');
        expect(out.kept).toEqual([]);
    });

    it('a stored mark wins over the snapshot', () => {
        const installed = markOwnerSet({ GREETING: 'Moi', LIMIT: 7 }, ['LIMIT']);
        const out = carryOwnerConfig({ GREETING: 'Hello', LIMIT: 9 }, installed, { GREETING: 'Hello', LIMIT: 5 });
        expect(out.config.GREETING).toBe('Hello');
        expect(out.config.LIMIT).toBe(7);
    });
});

describe('carriedConfigAnswer: what an update answer shows', () => {
    it('names each list that has a field, and leaves an empty one out', () => {
        expect(carriedConfigAnswer({ configKept: ['A'], configDropped: [] })).toEqual({ config_kept: ['A'] });
        expect(carriedConfigAnswer({ configDropped: ['B'] })).toEqual({ config_dropped: ['B'] });
        expect(carriedConfigAnswer({})).toEqual({});
    });
});
