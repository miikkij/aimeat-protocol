/**
 * @file test/unit/mail-refused-recipient.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node tells its operators about the mail transport (notifications/node-state-watch.ts,
 *   email/transport-health.ts), through the real outbox and a transport that answers as a mail
 *   server does: one recipient its server refuses is no failing transport, a transport that fails
 *   is told and its recovery too, and a server that refuses every recipient is a failing transport.
 *   The Email page's newest failure holds every one of them.
 * @version-history
 *   v1.1.0 — 2026-12-30 — The mail library's own refusal of a recipient and of a sender (nodemailer 11).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-8a7c9dd474).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTransport, type Transporter } from 'nodemailer';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { createMailSender } from '../../src/services/email/outbox.js';
import { mailTransportHealth, resetMailTransportHealth } from '../../src/services/email/transport-health.js';
import { checkNodeState, stopNodeStateWatch } from '../../src/services/notifications/node-state-watch.js';

const config = { nodeId: 'aimeat-test-mail-state' } as AimeatConfig;
/** The errors as the mail library builds them. */
const refusedRecipient = () => Object.assign(new Error('Can\'t send mail - all recipients were rejected: 550 5.1.1 no such user'), { code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' });
const refusedSender = () => Object.assign(new Error('Mail command failed: 550 5.7.1 sender not allowed'), { code: 'EENVELOPE', responseCode: 550, command: 'MAIL FROM' });
const refusedLogin = () => Object.assign(new Error('Invalid login: 535 5.7.8'), { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' });

let ctx: { storage: Storage; config: AimeatConfig };
let answer: (to: string) => Error | null;
let send: (to: string) => Promise<void>;
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stopNodeStateWatch(); resetMailTransportHealth();
    ctx = { storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage, config };
    const transporter = { sendMail: async (m: { to: string }) => { const err = answer(m.to); if (err) throw err; return {}; } } as unknown as Transporter;
    const sender = createMailSender(transporter, { config });
    send = async (to) => {
        const done = sender({ from: 'node@node.example', to, subject: 's', html: 'h', text: 't', type: 'verification' });
        await vi.advanceTimersByTimeAsync(60_000);
        await done;
    };
});
afterEach(() => { vi.useRealTimers(); stopNodeStateWatch(); resetMailTransportHealth(); });
const mailChange = async () => {
    const changed = checkNodeState(ctx);
    await vi.advanceTimersByTimeAsync(0);
    return (await changed).filter(c => c.part === 'mail');
};

describe('the mail transport as the operators are told of it', () => {
    it('a recipient its server refuses is no failing transport, however often the mail is tried, and the Email page still shows it', async () => {
        answer = () => refusedRecipient();
        await send('nobody@mail.example');
        await send('Nobody@mail.example');
        expect(await mailChange()).toEqual([]);
        expect(mailTransportHealth().lastFailure).toMatchObject({ code: 'EENVELOPE', status: 550 });
        // A mail that went out after it tells no recovery either.
        answer = () => null;
        await send('alice@mail.example');
        expect(await mailChange()).toEqual([]);
    });

    it('a transport that fails is told once, and its recovery', async () => {
        answer = () => refusedLogin();
        await send('alice@mail.example');
        expect(await mailChange()).toEqual([{ part: 'mail', failing: true }]);
        expect(await mailChange()).toEqual([]);
        answer = () => null;
        await send('alice@mail.example');
        expect(await mailChange()).toEqual([{ part: 'mail', failing: false }]);
    });

    it('a refused sender is a failing transport', async () => {
        answer = () => refusedSender();
        await send('alice@mail.example');
        expect(await mailChange()).toEqual([{ part: 'mail', failing: true }]);
    });

    // The library's own transport builds these two errors, so a new version that changes them shows here.
    it('a recipient the mail library itself refuses is no failing transport, and a sender it refuses is one', async () => {
        const library = createTransport({ jsonTransport: true });
        const refusal = (from: string, to: string) => library.sendMail({ from, to, text: 't' }).then(() => null, (err: Error) => err);
        const badRecipient = await refusal('node@node.example', 'nobody@mail.example Nobody');
        const badSender = await refusal('AIMEAT', 'alice@mail.example');
        expect([badRecipient, badSender]).toEqual([expect.objectContaining({ code: 'EENVELOPE' }), expect.objectContaining({ code: 'EENVELOPE' })]);

        answer = () => badRecipient;
        await send('nobody@mail.example Nobody');
        expect(await mailChange()).toEqual([]);
        expect(mailTransportHealth().lastFailure).toMatchObject({ code: 'EENVELOPE', status: null });
        answer = () => badSender;
        await send('alice@mail.example');
        expect(await mailChange()).toEqual([{ part: 'mail', failing: true }]);
    });

    it('a server that refuses three different recipients in a row is a failing transport, and a sent mail starts the count again', async () => {
        answer = to => (to.startsWith('bad') ? refusedRecipient() : null);
        await send('bad1@mail.example'); await send('bad2@mail.example');
        await send('alice@mail.example');
        await send('bad3@mail.example'); await send('bad4@mail.example');
        expect(await mailChange()).toEqual([]);
        await send('bad5@mail.example');
        expect(await mailChange()).toEqual([{ part: 'mail', failing: true }]);
    });
});
