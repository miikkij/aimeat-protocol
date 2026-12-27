/**
 * @file inactivity-nudge.test.ts
 * @description Unit tests for the fortnight-of-silence nudge.
 *
 *   The failure modes here are not "it did not send" — they are "it sent, to the wrong person, or
 *   every night". So the tests that matter most are the ones asserting SILENCE: an active user, a
 *   user whose AI has been working, a user who turned notifications off, a user already nudged
 *   this month, and the whole feature switched off.
 * @usage cd aimeat && pnpm exec vitest run test/unit/inactivity-nudge.test.ts
 * @version-history
 *   v1.1.3 — 2026-12-26 — The fake storage answers getGHII, getOwner and withAccounts, which the job asks
 *     before the mail; no assertion changed (security review portion 64).
 *   v1.1.2 — 2026-11-05 — The mail service comes from a mocked nodeContext() instead of a mocked
 *     getActiveEmailService; no assertion changed (codebase analysis 2026-11-03, item D-i; Jouni
 *     2026-11-05, decision 5).
 *   v1.1.1 — 2026-11-04 — The fake storage answers createMemoryIfAbsent and setMemoryIfVersion through its
 *     setMemory: both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.1.0 — 2026-11-04 — The verified fixture carries the flag and the hash the code-confirm paths
 *     write with level 1; an address that changed, an unproven address at level 3 and an address the
 *     hash does not name get no mail (codebase analysis 2026-11-03, item A9).
 *   v1.0.0 — 2026-08-07 — Initial.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendRaw = vi.hoisted(() => vi.fn(async () => true));
const nodeContext = vi.hoisted(() => vi.fn(() => ({
    scheduler: null, email: { enabled: true, sendRaw }, aiJobs: null, workflow: null, tunnel: null,
})));
vi.mock('../../src/services/node/context.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../src/services/node/context.js')>()), nodeContext,
}));

const {
    runInactivityNudgeJob, lastSeenAt, mayEmailOwner, INACTIVITY_DAYS, NUDGE_COOLDOWN_DAYS,
} = await import('../../src/services/onboarding/inactivity-nudge.js');

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-09-01T12:00:00Z');
const EPOCH = Date.parse('2026-08-01T00:00:00Z');
const iso = (t: number) => new Date(t).toISOString();

const config = {
    nodeId: 'node-1', baseUrl: 'https://example.test', inactivityNudge: true,
} as never as import('../../src/config.js').AimeatConfig;

const hashOf = (a: string) => createHash('sha256').update(a.toLowerCase().trim()).digest('hex');

function ghii(over: Record<string, unknown> = {}) {
    const rec: Record<string, unknown> = {
        ghii: 'quiet@node-1', username: 'quiet', ownerName: 'quiet', displayName: 'Quiet Person',
        notificationEmail: 'quiet@example.test', verificationLevel: 1, locale: 'en',
        createdAt: iso(NOW - 200 * DAY), lastLoginAt: iso(NOW - 30 * DAY),
        ...over,
    };
    // A verified account as the code-confirm paths write it (routes/ghii/web-verify.ts, recovery.ts,
    // services/owner/provisioning.ts): level 1, the flag and the address's hash land together. A case
    // that names the flag itself describes a record those paths did not write whole.
    if ((rec.verificationLevel as number) >= 1 && typeof rec.notificationEmail === 'string' && !('emailVerifiedAt' in over)) {
        rec.emailVerifiedAt = iso(NOW - 200 * DAY);
        rec.emailHash = hashOf(rec.notificationEmail);
    }
    return rec;
}

/**
 * Only what the job reads. `getMemory` answers the consent key with an explicit opt-in, because
 * that is now the precondition for any send at all — a fake that returned null everywhere would
 * make every "it sends" test pass for the wrong reason.
 */
function fakeStorage(over: Record<string, unknown> = {}) {
    const s: Record<string, unknown> = {
        listGHIIs: async () => [ghii()],
        listActiveSessions: async () => [],
        listChatInstances: async () => [],
        getMemory: async (_g: string, key: string) =>
            key === 'settings.email_notifications' ? { value: { enabled: true } } : null,
        setMemory: vi.fn(async () => undefined),
        ...over,
    };
    // The conditional writes every Storage has (required since 2026-11-04). Nothing else writes in
    // this fake, so each one lands, and it lands through the fake's setMemory, which the cases read.
    const land = async (r: unknown) => { await (s.setMemory as (r: unknown) => Promise<unknown>)(r); return r; };
    s.createMemoryIfAbsent ??= land;
    s.setMemoryIfVersion ??= land;
    // The account as the job reads it again before the mail: the row of the list, and its owner.
    s.getGHII ??= async (id: string) => (await (s.listGHIIs as () => Promise<Array<{ ghii: string }>>)()).find(g => g.ghii === id) ?? null;
    s.getOwner ??= async (name: string) => ({ name, createdAt: iso(NOW - 200 * DAY) });
    s.withAccounts ??= (_accounts: string[], work: () => Promise<unknown>) => work();
    return s as never;
}

const run = (storage: unknown, cfg = config) =>
    runInactivityNudgeJob(cfg, storage as never, { now: NOW, epoch: EPOCH });

describe('lastSeenAt — the largest of the signals that already exist', () => {
    it('prefers a browser session over a stale lastLoginAt', async () => {
        const t = await lastSeenAt(fakeStorage({
            listActiveSessions: async () => [{ lastUsedAt: iso(NOW - 2 * DAY) }],
        }), ghii() as never);
        expect(t).toBe(NOW - 2 * DAY);
    });

    it('counts the AI connector calling as the person being alive', async () => {
        const t = await lastSeenAt(fakeStorage({
            listChatInstances: async () => [{ lastSeen: iso(NOW - 1 * DAY) }],
        }), ghii() as never);
        expect(t).toBe(NOW - 1 * DAY);
    });

    it('survives a storage failure instead of taking the job down', async () => {
        const t = await lastSeenAt(fakeStorage({
            listActiveSessions: async () => { throw new Error('db down'); },
        }), ghii() as never);
        expect(t).toBe(NOW - 30 * DAY);   // falls back to what it could read
    });
});

describe('mayEmailOwner — the switch the profile has always written', () => {
    const noKey = () => fakeStorage({ getMemory: async () => null });

    it('absent means NO by default — the toggle renders unchecked, so sending would contradict it', async () => {
        expect(await mayEmailOwner(noKey(), 'x@node-1')).toBe(false);
    });

    it('...but the caller can ask for the opposite, which is how the older rescue keeps working', async () => {
        expect(await mayEmailOwner(noKey(), 'x@node-1', true)).toBe(true);
    });

    it('honours {enabled:false}', async () => {
        const s = fakeStorage({ getMemory: async () => ({ value: { enabled: false } }) });
        expect(await mayEmailOwner(s, 'x@node-1')).toBe(false);
    });

    it('honours a bare boolean false', async () => {
        const s = fakeStorage({ getMemory: async () => ({ value: false }) });
        expect(await mayEmailOwner(s, 'x@node-1')).toBe(false);
    });

    it('a read failure means DO NOT SEND — silence is recoverable, an unwanted email is not', async () => {
        const s = fakeStorage({ getMemory: async () => { throw new Error('db down'); } });
        expect(await mayEmailOwner(s, 'x@node-1')).toBe(false);
    });
});

describe('runInactivityNudgeJob', () => {
    beforeEach(() => { sendRaw.mockClear(); sendRaw.mockResolvedValue(true); });

    it('sends to somebody quiet for longer than the window', async () => {
        const r = await run(fakeStorage());
        expect(r.sent).toBe(1);
        expect(sendRaw).toHaveBeenCalledTimes(1);
        const [to, subject, html, text] = sendRaw.mock.calls[0] as unknown as string[];
        expect(to).toBe('quiet@example.test');
        expect(subject).toBe('Your AIMEAT account is still active');
        // The prompt is IN the message — reading it and doing it are the same action.
        expect(html).toContain('<pre');
        expect(text.length).toBeGreaterThan(subject.length);
    });

    it('says nothing to somebody who was here yesterday', async () => {
        const r = await run(fakeStorage({
            listActiveSessions: async () => [{ lastUsedAt: iso(NOW - 1 * DAY) }],
        }));
        expect(r.sent).toBe(0);
        expect(sendRaw).not.toHaveBeenCalled();
    });

    it('THE ONE THAT MATTERS — an agent working all week means the person is not absent', async () => {
        const r = await run(fakeStorage({
            listChatInstances: async () => [{ lastSeen: iso(NOW - 3 * DAY) }],
        }));
        expect(r.sent).toBe(0);
    });

    it('does not mail the same person twice inside the cooldown', async () => {
        const r = await run(fakeStorage({
            getMemory: async (_g: string, key: string) => key.endsWith('inactivity_nudge')
                ? { value: { sentAt: iso(NOW - 10 * DAY), count: 1 } }
                : key === 'settings.email_notifications' ? { value: { enabled: true } } : null,
        }));
        expect(r.sent).toBe(0);
        expect(sendRaw).not.toHaveBeenCalled();
    });

    it('does mail again once the cooldown has passed, and counts it', async () => {
        const setMemory = vi.fn(async () => undefined);
        const r = await run(fakeStorage({
            setMemory,
            getMemory: async (_g: string, key: string) => key.endsWith('inactivity_nudge')
                ? { value: { sentAt: iso(NOW - (NUDGE_COOLDOWN_DAYS + 1) * DAY), count: 1 } }
                : key === 'settings.email_notifications' ? { value: { enabled: true } } : null,
        }));
        expect(r.sent).toBe(1);
        expect((setMemory.mock.calls[0][0] as never as { value: { count: number } }).value.count).toBe(2);
    });

    it('sends NOTHING to somebody who never touched the notification switch', async () => {
        const r = await run(fakeStorage({ getMemory: async () => null }));
        expect(r.sent).toBe(0);
        expect(sendRaw).not.toHaveBeenCalled();
    });

    it('respects the notification switch', async () => {
        const r = await run(fakeStorage({
            getMemory: async (_g: string, key: string) => key.endsWith('email_notifications')
                ? { value: { enabled: false } } : null,
        }));
        expect(r.sent).toBe(0);
        expect(sendRaw).not.toHaveBeenCalled();
    });

    it('leaves alone anyone whose silence began before the feature existed', async () => {
        const r = await run(fakeStorage({
            listGHIIs: async () => [ghii({ lastLoginAt: iso(EPOCH - 5 * DAY), createdAt: iso(EPOCH - 100 * DAY) })],
        }));
        expect(r.sent).toBe(0);
    });

    it('never mails an unverified address', async () => {
        const r = await run(fakeStorage({ listGHIIs: async () => [ghii({ verificationLevel: 0 })] }));
        expect(r.sent).toBe(0);
    });

    // Codebase analysis 2026-11-03, item A9: a change of address clears the flag and leaves the
    // account's level, so the level does not say the address the account names now is proven.
    it('never mails an address that changed after the account was verified (the level stays, the flag is gone)', async () => {
        const r = await run(fakeStorage({ listGHIIs: async () => [ghii({ notificationEmail: 'someone-else@example.test', emailVerifiedAt: null })] }));
        expect(r.sent).toBe(0);
        expect(sendRaw).not.toHaveBeenCalled();
    });

    it('never mails an unproven address of an account a bank ID raised to level 3', async () => {
        const r = await run(fakeStorage({ listGHIIs: async () => [ghii({ verificationLevel: 3, emailVerifiedAt: null })] }));
        expect(r.sent).toBe(0);
    });

    it('never mails an address other than the one the flag proved', async () => {
        const r = await run(fakeStorage({ listGHIIs: async () => [ghii({
            notificationEmail: 'someone-else@example.test', emailVerifiedAt: iso(NOW - 100 * DAY), emailHash: hashOf('quiet@example.test'),
        })] }));
        expect(r.sent).toBe(0);
    });

    it('skips measurement accounts', async () => {
        const r = await run(fakeStorage({ listGHIIs: async () => [ghii({ username: 'uxtest-42' })] }));
        expect(r.sent).toBe(0);
    });

    it('DEFAULT OFF — does nothing at all unless the operator turned it on', async () => {
        const r = await run(fakeStorage(), { ...config, inactivityNudge: false } as never);
        expect(r).toEqual({ sent: 0, considered: 0 });
        expect(sendRaw).not.toHaveBeenCalled();
    });

    it('a bounced send still records the attempt, so it is not retried nightly', async () => {
        sendRaw.mockResolvedValue(false);
        const setMemory = vi.fn(async () => undefined);
        const r = await run(fakeStorage({ setMemory }));
        expect(r.sent).toBe(0);
        expect(setMemory).toHaveBeenCalledTimes(1);
        expect((setMemory.mock.calls[0][0] as never as { value: { delivered: boolean } }).value.delivered).toBe(false);
    });

    it('the marker never expires — a swept marker would restart the whole cycle', async () => {
        const setMemory = vi.fn(async () => undefined);
        await run(fakeStorage({ setMemory }));
        expect((setMemory.mock.calls[0][0] as never as { ttlHours: null }).ttlHours).toBeNull();
    });

    it('uses Finnish for a Finnish account', async () => {
        await run(fakeStorage({ listGHIIs: async () => [ghii({ locale: 'fi' })] }));
        const [, subject] = sendRaw.mock.calls[0] as unknown as string[];
        expect(subject).toBe('AIMEAT-tilisi on yhä käytössä');
    });

    it('uses Spanish for a Spanish account, the prompt included', async () => {
        await run(fakeStorage({ listGHIIs: async () => [ghii({ locale: 'es' })] }));
        const [, subject, html, text] = sendRaw.mock.calls[0] as unknown as string[];
        expect(subject).toBe('Tu cuenta de AIMEAT sigue disponible');
        expect(html).toContain('Hola, Quiet Person');
        expect(text).not.toContain('You have not visited AIMEAT');
    });

    it('the window is exactly the documented fortnight', async () => {
        expect(INACTIVITY_DAYS).toBe(14);
        const justInside = await run(fakeStorage({
            listActiveSessions: async () => [{ lastUsedAt: iso(NOW - (INACTIVITY_DAYS - 1) * DAY) }],
        }));
        expect(justInside.sent).toBe(0);
        sendRaw.mockClear();
        const justOutside = await run(fakeStorage({
            listActiveSessions: async () => [{ lastUsedAt: iso(NOW - (INACTIVITY_DAYS + 1) * DAY) }],
        }));
        expect(justOutside.sent).toBe(1);
    });
});
