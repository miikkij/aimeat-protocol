/**
 * @file test/unit/init-wizard-secret-prompts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat init` and the secrets it asks for, run against a scripted prompt (no terminal, no
 *   .env read, no file written: the wizard is cancelled at the output question):
 *   - the SMTP password and the VAPID private key are asked with the hidden-input prompt, as the admin
 *     password is (F-2838f7e697);
 *   - the summary prints neither of them, nor any other setting the config schema marks secret, in clear
 *     (services/config/sealing.ts isSecretField; F-7d66231f8a, coherence p74 C3);
 *   - the use kept: an empty answer keeps the VAPID private key the .env already holds, and a setting
 *     that is no secret is printed as it is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/init-wizard-secret-prompts.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 74).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const SMTP_PASS = 'Smtp-Secret-zq2-alice';
const VAPID_KEY = 'Vapid-Secret-zq3-alice';
const ADMIN_PW = 'Correct-Horse-Battery-Staple-42';

/** What each prompt kind was asked, by message. */
const asked: { text: string[]; password: string[] } = { text: [], password: [] };
const notes: string[] = [];
/** What the operator types for a secret in the current test, whichever prompt asks; undefined is the secret itself. */
let typedSecret: string | undefined;

const { createT } = await import('../../src/i18n.js');
const en = createT('en');
/** The secret a question asks for, by its English message, whichever prompt kind asks it. */
function secretFor(message: string): string | undefined {
    if (message.startsWith(en('init.smtpPass'))) return typedSecret ?? SMTP_PASS;
    if (message.startsWith(en('init.vapidPrivateKey'))) return typedSecret ?? VAPID_KEY;
    return undefined;
}

vi.mock('@clack/prompts', () => ({
    isCancel: () => false,
    cancel: () => undefined,
    intro: () => undefined,
    outro: () => undefined,
    note: (text: string) => { notes.push(text); },
    log: { info: () => undefined, warn: () => undefined, success: () => undefined, step: () => undefined, message: () => undefined, error: () => undefined },
    confirm: async () => true,
    text: async (opts: { message: string; defaultValue?: string }) => {
        asked.text.push(opts.message);
        // A visible prompt with a default answers the default on Enter, as clack's text prompt does.
        const secret = secretFor(opts.message);
        if (secret !== undefined) return opts.defaultValue ?? secret;
        if (opts.defaultValue) return opts.defaultValue;
        if (/url|address/i.test(opts.message)) return 'https://node.example.test';
        if (/mail/i.test(opts.message)) return 'privacy@example.test';
        return `Answer to ${opts.message}`;
    },
    password: async (opts: { message: string }) => {
        asked.password.push(opts.message);
        return secretFor(opts.message) ?? ADMIN_PW;
    },
    // The use case "custom" (it asks push and mail), and "cancel" at the output question.
    select: async (opts: { initialValue?: unknown; options: Array<{ value: unknown }> }) => {
        const values = opts.options.map(o => o.value);
        if (values.includes('custom')) return 'custom';
        if (values.includes('cancel')) return 'cancel';
        return opts.initialValue ?? values[0];
    },
    multiselect: async (opts: { initialValues?: unknown[] }) => opts.initialValues ?? [],
}));

// No .env of the checkout is read: the wizard starts from nothing.
vi.mock('node:fs', async (importOriginal) => {
    const real = await importOriginal<typeof import('node:fs')>();
    return { ...real, existsSync: (p: Parameters<typeof real.existsSync>[0]) => (String(p).endsWith('.env') ? false : real.existsSync(p)) };
});

const { loadConfig } = await import('../../src/config.js');
const { runInitWizard, summaryValue } = await import('../../src/cli/init-wizard.js');
const { askCoreSettings } = await import('../../src/cli/init-wizard/steps-core.js');
const { buildPresets } = await import('../../src/cli/init-wizard/presets.js');
const { CONFIG_FIELDS } = await import('../../src/services/config/schema.js');
const { isSecretField } = await import('../../src/services/config/sealing.js');

let saved: NodeJS.ProcessEnv;
beforeEach(() => {
    saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('AIMEAT_') || k === 'DATABASE_URL') delete process.env[k];
    asked.text.length = 0; asked.password.length = 0; notes.length = 0;
    typedSecret = undefined;
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
});
afterEach(() => {
    vi.restoreAllMocks();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
});

/** The wizard to its summary; the output question is answered "cancel", so nothing is written. */
async function runToSummary(): Promise<string> {
    await expect(runInitWizard(loadConfig({ checkSettings: false }).config)).rejects.toThrow('exit 0');
    return notes.join('\n');
}

describe('aimeat init asks for a secret with hidden input', () => {
    it('the SMTP password and the VAPID private key are asked with the password prompt', async () => {
        await runToSummary();
        for (const key of ['init.smtpPass', 'init.vapidPrivateKey']) {
            expect(asked.password.some(m => m.startsWith(en(key))), `${key} hidden`).toBe(true);
            expect(asked.text.some(m => m.startsWith(en(key))), `${key} not visible`).toBe(false);
        }
    });

    it('the use kept: an empty answer keeps the VAPID private key the .env holds', async () => {
        typedSecret = '';
        const preset = buildPresets(loadConfig({ checkSettings: false }).config).personal;
        const settings = await askCoreSettings(en, preset, 'custom', { AIMEAT_VAPID_PRIVATE_KEY: 'existing-vapid-key-of-alice' });
        expect(settings.AIMEAT_VAPID_PRIVATE_KEY).toBe('existing-vapid-key-of-alice');
        expect(settings.AIMEAT_SMTP_PASS).toBeUndefined();
    });
});

describe('the init summary masks every secret the schema marks', () => {
    it('prints neither the SMTP password nor the VAPID private key in clear', async () => {
        const summary = await runToSummary();
        expect(summary).toMatch(/AIMEAT_SMTP_PASS = /);
        expect(summary).toMatch(/AIMEAT_VAPID_PRIVATE_KEY = /);
        for (const secret of [SMTP_PASS, VAPID_KEY, ADMIN_PW]) expect(summary).not.toContain(secret);
        // The use kept: a setting that is no secret is printed as it is.
        expect(summary).toContain(`AIMEAT_SMTP_HOST = Answer to ${en('init.smtpHost')}`);
    });

    it('masks every row isSecretField marks, the IndexNow key among them, and shows a short secret as stars only', () => {
        const secretRows = CONFIG_FIELDS.filter(f => isSecretField(f));
        expect(secretRows.map(f => f.envVar)).toEqual(expect.arrayContaining(['AIMEAT_INDEXNOW_KEY', 'AIMEAT_SMTP_PASS', 'AIMEAT_VAPID_PRIVATE_KEY']));
        for (const f of secretRows) expect(summaryValue(f.envVar, 'zq-secret-mark-of-alice-zq'), f.envVar).not.toContain('secret-mark');
        expect(summaryValue('AIMEAT_SMTP_PASS', 'abcd')).toBe('****');
        expect(summaryValue('AIMEAT_ADMIN_PASSWORD', 'Correct-Horse')).toBe('Co*********se');
        expect(summaryValue('AIMEAT_SMTP_HOST', 'mail.example.test')).toBe('mail.example.test');
        expect(summaryValue('EXAMPLE_NOT_A_ROW', 'plain')).toBe('plain');
    });
});
