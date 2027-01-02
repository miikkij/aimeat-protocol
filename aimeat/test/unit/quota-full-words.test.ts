/**
 * @file test/unit/quota-full-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write refused for a full quota reaches a person in their own language, with the figures:
 *   the sentence services/quota/full-words.ts writes is read back by the same file, the envelope carries
 *   the figures as `error.details.quota`, and the browser's one module (public/js/refusal-words.js) says
 *   them from the locale. A person never reads the operator's setting name; an operator does. The real
 *   locale files are read, so a missing key turns this red.
 * @usage cd aimeat && pnpm exec vitest run test/unit/quota-full-words.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-23 — The figures are looked for in linear time.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { quotaDetailsOf, quotaFullWords } from '../../src/services/quota/full-words.js';
import { error } from '../../src/middleware/envelope.js';

const page = vi.hoisted(() => ({ locale: 'fi', roles: ['owner'] as string[], words: {} as Record<string, Record<string, string>> }));
for (const tag of ['en', 'fi', 'es']) page.words[tag] = JSON.parse(readFileSync(new URL(`../../locales/${tag}.json`, import.meta.url), 'utf8')) as Record<string, string>;
vi.mock('/js/i18n.js', () => ({
    t: (key: string, vars?: Record<string, unknown>) => Object.entries(vars ?? {})
        .reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), page.words[page.locale]![key] ?? key),
}));
vi.mock('/js/format.js', () => ({ fmtBytes: (b: number) => `${(b / 1048576).toFixed(1)} MB` }));
vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'token', roles: page.roles, refresh: vi.fn() }) }));
vi.mock('/js/field-errors.js', () => ({ fieldErrorsOf: () => ({}) }));

// @ts-expect-error a browser module under public/ with no declaration file
import { api } from '../../public/js/api.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { quotaEntriesText, refusalMessage, uploadRefusalText } from '../../public/js/refusal-words.js';

const MB = 1024 * 1024;
const sentence = (setting = 'quota.memory_mb') => quotaFullWords('Memory quota exceeded', 1.76 * MB, 2, 0.5 * MB, setting);
const answer = (code: string, message: string) => new Response(JSON.stringify(error('node', code, message)), { status: 413, headers: { 'Content-Type': 'application/json' } });

afterEach(() => { vi.unstubAllGlobals(); page.locale = 'fi'; page.roles = ['owner']; });

describe('the figures of a full quota', () => {
    it('are read back from the sentence, also when a caller put words before it', () => {
        const figures = { setting: 'quota.memory_mb', used_bytes: Math.round(1.76 * MB), quota_bytes: 2 * MB, adding_bytes: 512 * 1024 };
        expect(quotaDetailsOf('QUOTA_EXCEEDED', sentence())).toEqual({ quota: figures });
        expect(quotaDetailsOf('QUOTA_EXCEEDED', `Entry 2: putting it back is refused. ${sentence()}`)).toEqual({ quota: figures });
    });

    it('are looked for in a time that follows the length of the message', () => {
        // The start of the sentence, many times, and never its end. No clock is asserted here
        // (check:unit-clock-bounds): a search that reads on to the end from every start outlasts the test
        // runner's own timeout on two megabytes, and one that stops at the first wrong word answers at once.
        const hostile = ': 1 MB of 1 MB is used, and this write would add 1 MB.'.repeat(40_000);
        expect(quotaDetailsOf('QUOTA_EXCEEDED', hostile)).toBeUndefined();
        expect(quotaDetailsOf('QUOTA_EXCEEDED', hostile + sentence())).toMatchObject({ quota: { quota_bytes: 2 * MB } });
    });

    it('go with every envelope of such a refusal, and with no other', () => {
        expect(error('node', 'QUOTA_EXCEEDED', sentence()).error?.details).toMatchObject({ quota: { setting: 'quota.memory_mb' } });
        expect(error('node', 'QUOTA_EXCEEDED', 'Value size 5 bytes exceeds limit of 4 bytes').error?.details).toBeUndefined();
        expect(error('node', 'NOT_FOUND', sentence()).error?.details).toBeUndefined();
        expect(error('node', 'QUOTA_EXCEEDED', sentence(), 413, { mine: 1 }).error?.details).toEqual({ mine: 1 });
    });
});

describe('what the person reads', () => {
    const thrown = async (message = sentence()): Promise<string> => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer('QUOTA_EXCEEDED', message)));
        return ((await api('/v1/memory/a', { method: 'PUT' }).catch((e: unknown) => e)) as Error).message;
    };

    it('is in their language with the figures and what to do, and names no setting', async () => {
        expect(await thrown()).toBe('Muisti on täynnä. Käytössä on 1.8 MB, raja on 2.0 MB, ja tämä lisäisi vielä 0.5 MB. Mitään ei tallennettu. '
            + 'Poista jotain, mitä et enää tarvitse, ja yritä uudelleen. Voit myös pyytää palvelimen ylläpitäjältä lisää tilaa.');
        page.locale = 'es';
        expect(await thrown()).toMatch(/^La memoria está llena: .*1\.8 MB de 2\.0 MB/);
        page.locale = 'en';
        expect(await thrown()).not.toMatch(/quota\./);
    });

    it('tells an operator which setting raises the limit', async () => {
        page.roles = ['owner', 'operator'];
        expect(await thrown()).toMatch(/nosta rajaa quota\.memory_mb Asetukset-sivulla/);
    });

    it.each(['quota.memory_mb', 'quota.storage_mb', 'quota.app_space_mb', 'quota.app_space_owner_mb', 'quota.app_space_organism_mb'])(
        'has words for %s in every language', async (setting) => {
            const said = new Set<string>();
            for (const tag of ['en', 'fi', 'es']) { page.locale = tag; said.add(await thrown(sentence(setting))); }
            expect(said.size).toBe(3);
            for (const s of said) { expect(s).not.toMatch(/[{}]|refusal\./); expect(s).not.toBe(sentence(setting)); }
        });

    it('is the same for an envelope a service returned and for a presigned upload', async () => {
        const body = error('node', 'QUOTA_EXCEEDED', sentence('quota.storage_mb'));
        expect(refusalMessage(body)).toMatch(/^Tiedostoille varattu tila on täynnä\./);
        // What PUT /v1/upload/{token} answers: the envelope, with the earlier flat fields beside it (src/routes/upload/answer.ts).
        const put = { success: false, message: sentence('quota.storage_mb'), ...body };
        // Response.json sets the content type, as the route's res.json does.
        expect(await uploadRefusalText(Response.json(put), 'x')).toMatch(/^Tiedostoille varattu tila on täynnä\./);
        expect(await uploadRefusalText(Response.json({ error: { code: 'FILE_TOO_LARGE', message: 'Upload exceeds limit' } }), 'x')).toBe('Upload exceeds limit');
        expect(await uploadRefusalText(new Response('not json'), 'the page\'s words')).toBe('the page\'s words');
    });

    it('says once why entries of an import did not fit, and nothing when the quota refused none', () => {
        const quota = { setting: 'quota.memory_mb', used_bytes: 1.8 * MB, quota_bytes: 2 * MB, adding_bytes: 3 * MB, entries: 2 };
        expect(quotaEntriesText(quota)).toBe('2 merkintää ei mahtunut, koska muisti on täynnä. Käytössä on 1.8 MB, raja on 2.0 MB, ja merkintöjen koko on yhteensä 3.0 MB. '
            + 'Poista jotain, mitä et enää tarvitse, ja yritä uudelleen. Voit myös pyytää palvelimen ylläpitäjältä lisää tilaa.');
        for (const tag of ['en', 'fi', 'es']) {
            page.locale = tag;
            for (const entries of [1, 2]) {
                const said = quotaEntriesText({ ...quota, entries });
                expect(said).toMatch(/1\.8 MB.*2\.0 MB.*3\.0 MB/);
                expect(said).not.toMatch(/[{}]|refusal\.|quota\./);
            }
        }
        page.roles = ['owner', 'operator'];
        expect(quotaEntriesText(quota)).toMatch(/quota\.memory_mb/);
        expect(quotaEntriesText(undefined)).toBe('');
    });

    it('keeps the server\'s sentence for the code\'s other meanings', async () => {
        expect(await thrown('Value size 5 bytes exceeds limit of 4 bytes')).toBe('Value size 5 bytes exceeds limit of 4 bytes');
    });
});
