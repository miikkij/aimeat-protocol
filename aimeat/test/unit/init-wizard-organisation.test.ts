/**
 * @file test/unit/init-wizard-organisation.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The "organisation" choice of `aimeat init`, run against a scripted prompt (no terminal, no
 *   .env read; the wizard is cancelled at the output question, so nothing is written):
 *   - the summary holds the public node's answers and every stricter setting;
 *   - loadConfig() takes each of them, so a renamed value or setting fails here and not on a node;
 *   - a value the .env already holds stays;
 *   - the "public" choice writes none of them, so it is as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/init-wizard-organisation.test.ts
 * @version-history
 *   2027-01-02 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

let choice = 'organisation';
const notes: string[] = [];

vi.mock('@clack/prompts', () => ({
    isCancel: () => false,
    cancel: () => undefined, intro: () => undefined, outro: () => undefined,
    note: (text: string) => { notes.push(text); },
    log: { info: () => undefined, warn: () => undefined, success: () => undefined, step: () => undefined, message: () => undefined, error: () => undefined },
    confirm: async () => false,
    text: async (opts: { message: string; defaultValue?: string }) => {
        if (opts.defaultValue) return opts.defaultValue;
        if (/url|address/i.test(opts.message)) return 'https://node.example.test';
        if (/mail/i.test(opts.message)) return 'privacy@example.test';
        return `Answer to ${opts.message}`;
    },
    password: async () => 'Correct-Horse-Battery-Staple-42',
    select: async (opts: { initialValue?: unknown; options: Array<{ value: unknown }> }) => {
        const values = opts.options.map(o => o.value);
        if (values.includes('custom')) return choice;
        if (values.includes('cancel')) return 'cancel';
        return opts.initialValue ?? values[0];
    },
    multiselect: async (opts: { initialValues?: unknown[] }) => opts.initialValues ?? [],
}));

vi.mock('node:fs', async (importOriginal) => {
    const real = await importOriginal<typeof import('node:fs')>();
    return { ...real, existsSync: (p: Parameters<typeof real.existsSync>[0]) => (String(p).endsWith('.env') ? false : real.existsSync(p)) };
});

const { loadConfig } = await import('../../src/config.js');
const { runInitWizard } = await import('../../src/cli/init-wizard.js');
const { ORGANISATION_SETTINGS, organisationSettings } = await import('../../src/cli/init-wizard/presets.js');

let saved: NodeJS.ProcessEnv;
beforeEach(() => {
    saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('AIMEAT_') || k === 'DATABASE_URL') delete process.env[k];
    notes.length = 0;
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
});
afterEach(() => {
    vi.restoreAllMocks();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
});

async function summaryOf(use: string): Promise<string> {
    choice = use;
    await expect(runInitWizard(loadConfig({ checkSettings: false }).config)).rejects.toThrow('exit 0');
    return notes.join('\n');
}

describe('aimeat init for an organisation', () => {
    it('asks what a public node is asked and adds every stricter setting', async () => {
        const summary = await summaryOf('organisation');
        expect(summary).toContain('AIMEAT_BASE_URL = https://node.example.test');
        for (const [key, value] of Object.entries(ORGANISATION_SETTINGS)) expect(summary).toContain(`${key} = ${value}`);
    });

    it('adds none of them for a public node', async () => {
        const summary = await summaryOf('public');
        expect(summary).toContain('AIMEAT_BASE_URL = https://node.example.test');
        for (const key of Object.keys(ORGANISATION_SETTINGS)) expect(summary, key).not.toContain(`${key} = `);
    });

    it('the node takes every value as it is written', () => {
        Object.assign(process.env, ORGANISATION_SETTINGS, { AIMEAT_BASE_URL: 'https://node.example.test' });
        const { config } = loadConfig({ checkSettings: false });
        expect({
            profile: config.securityProfile, registration: config.registrationMode, content: config.contentAccess,
            twoStep: config.twoStepRequired, lockout: config.signInLockout, classification: config.classificationMode,
            extensions: config.extInstallRole, stats: config.statsAccess, unlisted: config.hideUnlistedAgents, accounts: config.hideAccountsFromStrangers,
        }).toEqual({
            profile: 'public', registration: 'invite', content: 'signed-in',
            twoStep: 'operators', lockout: 'on', classification: 'all',
            extensions: 'operator', stats: 'operator', unlisted: true, accounts: true,
        });
    });

    it('keeps a value the .env already holds', () => {
        const out = organisationSettings({ AIMEAT_REGISTRATION_MODE: 'oauth', AIMEAT_CLASSIFICATION: '' });
        expect(out.AIMEAT_REGISTRATION_MODE).toBe('oauth');
        expect(out.AIMEAT_CLASSIFICATION).toBe('all');
    });
});
