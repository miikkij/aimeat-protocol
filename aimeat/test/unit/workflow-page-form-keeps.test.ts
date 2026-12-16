/**
 * @file test/unit/workflow-page-form-keeps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two things the Workflows page does with loops, branches and cost guards, over the real en.json:
 *   a save through the form keeps what the form does not draw (public/views/profile/workflows/form.js formOf and
 *   defOf: the loops, a step's for_each, join and feedback_key, on_cost_limit, on_no_progress, cost_confirmation
 *   and log_retention_days), and a run waiting at a question the node itself asks says it in the reader's words
 *   (frame.js verdictOf and nodeQuestionPrompt).
 * @version-history
 *   v1.0.1 -- 2026-12-16 -- Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L8).
 */
import { describe, it, expect, vi } from 'vitest';

// The same flatten + interpolation contract as public/js/i18n.js, over the real en.json.
vi.mock('/js/i18n.js', async () => {
    const { readFileSync } = await import('node:fs');
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(obj)) {
            const key = prefix ? `${prefix}.${k}` : k;
            if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v as Record<string, unknown>, key));
            else out[key] = String(v);
        }
        return out;
    };
    const dict = flatten(JSON.parse(readFileSync(new URL('../../locales/en.json', import.meta.url), 'utf-8')));
    const t = (key: string, vars?: Record<string, unknown>) => {
        let s = dict[key] ?? key;
        if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
        return s;
    };
    return { t, getLocale: () => 'en' };
});
vi.mock('/js/swallowed.js', () => ({ swallowed: vi.fn() }));

// @ts-expect-error a browser module under public/ with no declaration file
const { formOf, defOf } = await import('../../public/views/profile/workflows/form.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { verdictOf, nodeQuestionPrompt } = await import('../../public/views/profile/workflows/frame.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { money } = await import('../../public/js/format.js');

describe('a save through the form keeps what the form does not draw', () => {
    const def = {
        id: 'pack', title: 'Pack', description: 'd', trigger: { kind: 'manual' }, vars: [],
        maxCostUsd: 0.2, on_cost_limit: 'ask', on_no_progress: 'ask', log_retention_days: 30,
        cost_confirmation: { worst_case_usd: 1.5 },
        loops: [{ id: 'r', kind: 'while', first: 'a', last: 'b', max: 3, while: { kind: 'deterministic', key: 'k', op: 'exists' } }],
        steps: [
            { id: 'a', action: { kind: 'ai', prompt: 'p' }, description: 'A', feedback_key: 'fb-{run}' },
            { id: 'b', after: ['a'], description: 'B', action: { kind: 'workflow', workflow: 'art', version: 2 }, for_each: { from_var: 'list', as: 'item', max: 3 }, join: { mode: 'any' } },
        ],
    };
    const out = defOf(formOf(def));

    it('keeps the loops and the cost guards of the definition', () => {
        expect(out.loops).toEqual(def.loops);
        expect(out.on_cost_limit).toBe('ask');
        expect(out.on_no_progress).toBe('ask');
        expect(out.cost_confirmation).toEqual({ worst_case_usd: 1.5 });
        expect(out.log_retention_days).toBe(30);
        expect(out.maxCostUsd).toBe(0.2);
    });
    it('keeps a step\'s branches, its join and its feedback key', () => {
        expect(out.steps[1].for_each).toEqual({ from_var: 'list', as: 'item', max: 3 });
        expect(out.steps[1].join).toEqual({ mode: 'any' });
        expect(out.steps[0].feedback_key).toBe('fb-{run}');
    });
    it('adds none of them to a definition that has none', () => {
        const plain = defOf(formOf({ id: 'p', title: 'P', description: 'd', trigger: { kind: 'manual' }, vars: [], steps: [{ id: 'a', agent: 'bot', offer: 'o', description: 'A' }] }));
        for (const k of ['loops', 'on_cost_limit', 'on_no_progress', 'cost_confirmation', 'log_retention_days']) expect(k in plain).toBe(false);
        for (const k of ['for_each', 'join', 'feedback_key']) expect(k in plain.steps[0]).toBe(false);
    });
});

describe('a question the node itself asks, in the reader\'s words', () => {
    const waiting = (human: Record<string, unknown>) => ({
        status: 'waiting-step', startedAt: '2026-12-09T10:00:00.000Z',
        defSnapshot: { steps: [{ id: 'review', description: 'Review' }] },
        steps: { review: { state: 'waiting-human', human: { question: { prompt: 'English words from the node' }, ...human } } },
    });
    it('says a loop\'s limit, a round with nothing new and the spending limit in the page\'s words', () => {
        expect(verdictOf(waiting({ loop: 'r' })).head).toContain('Loop r has run all its rounds');
        expect(verdictOf(waiting({ loop: 'r', noProgress: true })).head).toContain('A round of loop r made the same result');
        expect(verdictOf(waiting({ cost: { capUsd: 0.2, spentUsd: 0.19, held: 'pending' } })).head).toContain(`spent ${money(0.19)} on AI, and its limit is ${money(0.2)}`);
    });
    it('leaves a question the workflow asks in its own words', () => {
        expect(nodeQuestionPrompt({ question: { prompt: 'x' } })).toBe('');
        expect(verdictOf(waiting({})).head).toContain('English words from the node');
    });
});
