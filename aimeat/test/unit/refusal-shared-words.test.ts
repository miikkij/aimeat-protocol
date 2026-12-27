/**
 * @file test/unit/refusal-shared-words.test.ts
 * @description A refusal reaches a person in the shared words for its code: api.js throws with the
 *   words of `refusal.<CODE>` when the locale has them and keeps the server's sentence when it has
 *   none, and refusalMessage (the one reading every page helper uses) says the words before the
 *   server's English sentence in err.response.
 * @version-history
 *   v1.0.1 -- 2026-12-16 -- Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 -- 2026-12-03 -- Initial: about 30 pages showed the server's sentence for an AI.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const WORDS: Record<string, string> = {
    'refusal.ACCOUNT_READ_ONLY': 'Your account is read only.',
    'refusal.ACCOUNT_READ_ONLY_REASON': 'Your account is read only. Reason: {operator_reason}',
    'refusal.NO_IMAGE_MODEL': 'No image model is chosen yet. Choose one on the AI models page.',
    'refusal.generic': 'The action failed. Try again.',
    'page.saveFailed': 'Saving failed.',
    'refusal.TOO_MANY_ROWS': 'The list holds {limit} rows at most. Remove one first.',
};
vi.mock('/js/i18n.js', () => ({
    t: (key: string, vars?: Record<string, unknown>) => Object.entries(vars ?? {})
        .reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), WORDS[key] ?? key),
}));
vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'token', refresh: vi.fn() }) }));
vi.mock('/js/field-errors.js', () => ({ fieldErrorsOf: () => ({}) }));

// @ts-expect-error a browser module under public/ with no declaration file
import { api } from '../../public/js/api.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { refusalMessage } from '../../public/js/refusal-words.js';

const refused = (code: string, message: string, details?: unknown) => new Response(
    JSON.stringify({ ok: false, error: { code, message, details } }),
    { status: 400, headers: { 'Content-Type': 'application/json' } });

afterEach(() => { vi.unstubAllGlobals(); });

describe('api.js says a refusal in the shared words for its code', () => {
    it('throws with the words when the locale has them, and keeps the server sentence in err.response', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused('NO_IMAGE_MODEL', 'Choose one in Profile > OpenRouter.')));
        const err: any = await api('/v1/example', { method: 'POST' }).catch((e: unknown) => e);
        expect(err.message).toBe(WORDS['refusal.NO_IMAGE_MODEL']);
        expect(err.code).toBe('NO_IMAGE_MODEL');
        expect(err.response.error.message).toBe('Choose one in Profile > OpenRouter.');
    });
    it('fills the words from the refusal details, and keeps the server sentence when a detail is missing', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused('TOO_MANY_ROWS', 'At most 50 rows.', { limit: 50 })));
        const filled: any = await api('/v1/example', { method: 'POST' }).catch((e: unknown) => e);
        expect(filled.message).toBe('The list holds 50 rows at most. Remove one first.');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused('TOO_MANY_ROWS', 'At most 50 rows.')));
        const unfilled: any = await api('/v1/example', { method: 'POST' }).catch((e: unknown) => e);
        expect(unfilled.message).toBe('At most 50 rows.');
        expect(refusalMessage(unfilled)).toBe('At most 50 rows.');
    });
    it('says why the operator keeps an account read only, when a reason was given', async () => {
        const saidFor = async (details?: unknown) => {
            vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused('ACCOUNT_READ_ONLY', 'This account has been read only since 2026-12-27.', details)));
            return ((await api('/v1/example', { method: 'POST' }).catch((e: unknown) => e)) as Error).message;
        };
        expect(await saidFor({ operator_reason: 'The invoice is open.' })).toBe('Your account is read only. Reason: The invoice is open.');
        expect(await saidFor()).toBe('Your account is read only.');
    });
    it('keeps the server sentence for a code with no words', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused('NOT_FOUND', 'Workspace ws-1 not found.')));
        const err: any = await api('/v1/example', { method: 'POST' }).catch((e: unknown) => e);
        expect(err.message).toBe('Workspace ws-1 not found.');
    });
});

describe('refusalMessage', () => {
    it('says the shared words before the server sentence an ok:false envelope carries', () => {
        const envelope = { ok: false, error: { code: 'NO_IMAGE_MODEL', message: 'Send accept_cost: true.' } };
        expect(refusalMessage(envelope, 'Saving failed.')).toBe(WORDS['refusal.NO_IMAGE_MODEL']);
    });
    it('says the words for a thrown error whose response holds the English sentence', () => {
        const err = Object.assign(new Error('Send accept_cost: true.'), {
            code: 'NO_IMAGE_MODEL', response: { ok: false, error: { code: 'NO_IMAGE_MODEL', message: 'Send accept_cost: true.' } },
        });
        expect(refusalMessage(err)).toBe(WORDS['refusal.NO_IMAGE_MODEL']);
    });
    it('keeps the server sentence for a code with no words, then the page fallback, then the generic words', () => {
        expect(refusalMessage(Object.assign(new Error('Workspace ws-1 not found.'), { code: 'NOT_FOUND' }), 'x')).toBe('Workspace ws-1 not found.');
        expect(refusalMessage({}, 'Saving failed.')).toBe('Saving failed.');
        expect(refusalMessage(null)).toBe(WORDS['refusal.generic']);
        expect(refusalMessage('Plain words.')).toBe('Plain words.');
    });
});
