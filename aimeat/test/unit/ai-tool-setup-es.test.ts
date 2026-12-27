/**
 * @file ai-tool-setup-es.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The per-tool setup table (GET /v1/ai-tools, services/ai/tool-setup.ts) and the
 *   desktop app offer answer in Spanish too. Until 2026-12-13 the server wrote them in English and
 *   Finnish only, so a Spanish page showed the agent card's connect panel in English. The test
 *   builds the table in English and in Spanish and walks both side by side: every sentence the
 *   English answer holds must read differently in Spanish. Names, commands, addresses and other
 *   values that stay the same in every language are told apart by having fewer than three words or
 *   by looking like code.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-tool-setup-es.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The short form of the start card's three AI chats.
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { buildAiToolSetup, lang } from '../../src/services/ai/tool-setup.js';
import { desktopAppOffer } from '../../src/services/ai/internal/desktop-app-offer.js';

const config = { nodeId: 'aimeat-test-node', baseUrl: 'https://test.example' } as any;

/** A string a person reads as a sentence: three words or more, and not a command, path or address. */
function isSentence(s: string): boolean {
    if (s.split(/\s+/).filter(Boolean).length < 3) return false;
    if (/^(https?:|\/|\{|\[|npx |npm |claude |codex |gemini |curl |aimeat )/.test(s.trim())) return false;
    return true;
}

/**
 * Fields that are the same in every language on purpose: a tool's product name (`[n].label`), a
 * command, and a form field's label and value as the tool's own interface spells them (AiToolParam:
 * "The field label as the tool's own UI spells it"), which the reader matches on their screen.
 */
const SAME_IN_EVERY_LANGUAGE = /(^\[\d+\]\.label|\.command|\.params\[\d+\]\.(label|value))$/;

/** Every [path, en, es] pair of strings where the English is a sentence and the Spanish equals it. */
function untranslated(en: unknown, es: unknown, path = ''): string[] {
    if (typeof en === 'string') {
        if (SAME_IN_EVERY_LANGUAGE.test(path)) return [];
        return typeof es === 'string' && isSentence(en) && en === es ? [`${path}: ${en.slice(0, 80)}`] : [];
    }
    if (Array.isArray(en)) return en.flatMap((v, i) => untranslated(v, Array.isArray(es) ? es[i] : undefined, `${path}[${i}]`));
    if (en && typeof en === 'object') {
        return Object.entries(en as Record<string, unknown>).flatMap(([k, v]) =>
            untranslated(v, (es as Record<string, unknown> | undefined)?.[k], path ? `${path}.${k}` : k));
    }
    return [];
}

describe('the AI tool setup table in Spanish', () => {
    it('reads es as its own language', () => {
        expect(lang('es')).toBe('es');
        expect(lang('fi')).toBe('fi');
        expect(lang('sv')).toBe('en');
    });

    it('leaves no English sentence in the Spanish table', () => {
        const en = buildAiToolSetup(config, { lang: 'en' });
        const es = buildAiToolSetup(config, { lang: 'es' });
        expect(es.length).toBe(en.length);
        expect(untranslated(en, es)).toEqual([]);
    });

    it('gives the three AI chats of the start card a short form in every language, and no other tool one', () => {
        for (const l of ['en', 'fi', 'es']) {
            const quick = buildAiToolSetup(config, { lang: l }).filter((tool) => tool.mcp?.quick);
            expect(quick.map((tool) => tool.id).sort()).toEqual(['chatgpt', 'claude-web', 'grok']);
            for (const tool of quick) {
                expect(tool.mcp!.quick!.plan).toBeTruthy();
                expect(tool.mcp!.quick!.steps).toHaveLength(3);
            }
        }
    });

    it('offers the desktop app in Spanish', () => {
        expect(untranslated(desktopAppOffer('en'), desktopAppOffer('es'))).toEqual([]);
    });
});
