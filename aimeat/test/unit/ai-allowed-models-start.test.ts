/**
 * @file test/unit/ai-allowed-models-start.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's list of allowed AI models in the environment (AIMEAT_AI_ALLOWED_MODELS)
 *   with an entry that is not a model reference (security review portion 31, F-03a779accd): the valid
 *   entries are the rule, on a real call, and the bad one is named at start, on the Security page and
 *   by `aimeat validate`. With no valid entry the setting is treated as every other setting whose value
 *   the node does not accept: its default, and the same words.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-allowed-models-start.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, chatAnswer, onNodeKey, providerNet } from '../helpers/ai-unit-node.js';
import { loadConfig } from '../../src/config.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { settleSettingIncidentsAtStart } from '../../src/services/config/setting-incidents.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { validateEnv } from '../../src/utils/env-validator.js';

const VAR = 'AIMEAT_AI_ALLOWED_MODELS';
const ALLOWED = 'openrouter:openai/gpt-4o';
let saved: NodeJS.ProcessEnv;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { saved = { ...process.env }; warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined); providerNet.reset(); });
afterEach(() => {
    warn.mockRestore();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
});
const start = (value: string): ReturnType<typeof loadConfig> => { process.env[VAR] = value; return loadConfig(); };
const lines = (): string => warn.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.includes(VAR)).join('\n');

describe('F-03a779accd: a list with one malformed entry still limits the models', () => {
    const PARTLY = `${ALLOWED}, gpt-4o-mini`;

    it('DENIAL: a model outside the valid entries is refused, and one of them answers', async () => {
        const { config } = start(PARTLY);
        expect(config.aiAllowedModels).toBe(ALLOWED);
        const node = await aiUnitNode({ nodeId: 'aimeat-allowed-start', settings: null, config: onNodeKey(5, { aiAllowedModels: config.aiAllowedModels }) });
        providerNet.answer = () => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.0001 });
        const ask = (model?: string) => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', ...(model ? { model } : {}) } as never);
        await expect(ask('openrouter:other/model')).rejects.toMatchObject({ code: 'AI_MODEL_NOT_ALLOWED', status: 403 });
        expect(providerNet.sent).toHaveLength(0);
        expect((await ask()).content).toBe('Hei');
        await node.close();
    });

    it('the start line, the Security page and `aimeat validate` name the bad entry and what applies', async () => {
        const { settingFallbacks } = start(PARTLY);
        expect(settingFallbacks).toMatchObject([{ variable: VAR, value: PARTLY, used: ALLOWED, kept: ALLOWED, dotPath: 'ai.allowed_models' }]);
        expect(lines()).toContain('"gpt-4o-mini"');
        expect(lines()).toContain(ALLOWED);
        expect(lines()).not.toContain('uses the default');

        const node = await aiUnitNode({ nodeId: 'aimeat-allowed-start-page', settings: null });
        await settleSettingIncidentsAtStart(node.storage, node.config, settingFallbacks);
        const incident = (await listSecurityIncidents(node.storage, node.config)).items.find(i => i.setting?.variable === VAR)!;
        expect(incident).toMatchObject({ status: 'open', code: 'SETTING_NOT_ACCEPTED' });
        expect(incident.detail).toContain('"gpt-4o-mini"');
        expect(incident.detail).toContain(`the part it accepts, ${ALLOWED}`);
        await node.close();

        // Before a start: `validate` reads the environment as the operator wrote it.
        process.env[VAR] = PARTLY;
        const found = validateEnv().find(r => r.variable === VAR)!;
        expect(found.level).toBe('error');
        expect(found.message).toContain('"gpt-4o-mini"');
        expect(found.message).toContain('the part it accepts');
    });

    it('more than the largest number of entries keeps the first ones', () => {
        const all = Array.from({ length: 205 }, (_, i) => `openrouter:vendor/m${i}`);
        expect(start(all.join(',')).config.aiAllowedModels.split(',')).toEqual(all.slice(0, 200));
    });
});

describe('F-03a779accd: what stays', () => {
    it('KEPT: a list that is all valid, and an empty one, are read as they are and say nothing', () => {
        const both = `${ALLOWED},openrouter:mistralai/mistral-small-2603`;
        expect(start(both).config.aiAllowedModels).toBe(both);
        expect(start('').config.aiAllowedModels).toBe('');
        expect(lines()).toBe('');
    });

    it('KEPT: with no valid entry the node starts on the default and says so, as for every other setting', () => {
        const { config, settingFallbacks } = start('gpt-4o; gpt-4o-mini');
        expect(config.aiAllowedModels).toBe('');
        expect(settingFallbacks).toMatchObject([{ variable: VAR, used: '' }]);
        expect(settingFallbacks[0]!.kept).toBeUndefined();
        expect(lines()).toContain('uses the default');
        expect(lines()).toContain('every model is allowed');
    });
});
