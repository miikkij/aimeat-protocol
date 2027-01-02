/**
 * @file ai-client-branch.test.ts
 * @description Unit tests for the remake's branch decision (aimeat_remake/04-mcp-kyvykkyys.md,
 *   phase 1). The rule the whole feature turns on is negative and therefore easy to break
 *   silently: **an app NAME can never send anyone to branch B.** A wrong A costs one attempt; a
 *   wrong B tells someone whose tools were fine that their tools are not good enough.
 *
 *   So the suite proves three things:
 *     1. all eight ids and their common spellings resolve, and none of them yields B on the name;
 *     2. twenty invented app names yield a QUESTION, never B;
 *     3. B is reachable only one way — the person answered that they do not have the paid tier
 *        their own app requires.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-client-branch.test.ts
 * @version-history
 *   2027-01-02 — "Grok Build", Cursor's new name, resolves to Cursor and not to the Grok chat.
 *   v1.3.0 — 2026-10-30 — Grok works on every tier (x.ai, docs.x.ai/grok/connectors): naming it goes to A.
 *   v1.2.0 — 2026-10-11 — The Gemini app is region-dependent (Jouni's ruling, 2026-10-11): naming
 *     it asks about Google's conditions, and only a "no" reaches B. The test that held "the Gemini
 *     app cannot connect" now holds the Copilot app alone.
 *   v1.1.0 — 2026-10-11 — Six more tools from the merged table (Mistral, LM Studio, Gemini CLI,
 *     Perplexity, OpenClaw, Copilot Studio), Cursor among the paid-tier apps, and the table's own
 *     capability held equal to the branch's. Imports from ai-tool-branch.ts.
 *   v1.0.0 — 2026-08-07 — Initial (remake phase 1).
 */
import { describe, it, expect } from 'vitest';
import {
    AI_TOOL_IDS,
    AI_CLIENT_ALIASES,
    resolveAiClient,
    decideBranch,
    capabilityOf,
    normalizeAiClientClaim,
    aiClientQuestionOptions,
    aiClientVariantOptions,
    type AiToolId,
} from '../../src/services/ai/tool-branch.js';
import { buildAiToolSetup } from '../../src/services/ai/tool-setup.js';

const config = { nodeId: 'aimeat-test-node', baseUrl: 'https://test.example' } as any;

/** The branch a bare claim produces, with nothing answered yet. */
const branchOf = (claim: string | null) => decideBranch(resolveAiClient(claim));

describe('the alias map covers the list it sits next to', () => {
    it('maps every alias onto one of the eight ids — no orphan targets', () => {
        const ids = new Set<string>(AI_TOOL_IDS);
        for (const [alias, id] of Object.entries(AI_CLIENT_ALIASES)) {
            expect(ids.has(id), `alias "${alias}" points at unknown id "${id}"`).toBe(true);
        }
    });

    it('has at least one alias for each of the eight, so no tool is unreachable', () => {
        const targets = new Set(Object.values(AI_CLIENT_ALIASES));
        for (const id of AI_TOOL_IDS) {
            expect(targets.has(id), `no alias resolves to "${id}"`).toBe(true);
        }
    });

    it('keys are already normalized (a key with punctuation could never match)', () => {
        for (const alias of Object.keys(AI_CLIENT_ALIASES)) {
            expect(normalizeAiClientClaim(alias), `alias "${alias}" is not normalized`).toBe(alias);
        }
    });

    it('the question options come from the tool table, not a second hardcoded list', () => {
        const tools = buildAiToolSetup(config);
        const opts = aiClientQuestionOptions(config);
        expect(opts.map(o => o.id)).toEqual([...tools.map(t => t.id), 'other', 'dont-know']);
        // The recommended flag rides along so the picker can default to it.
        expect(opts.find(o => o.id === 'claude-web')?.recommended).toBe(true);
        // Finnish is a translation of the same list, not a different list.
        expect(aiClientQuestionOptions(config, { lang: 'fi' }).map(o => o.id)).toEqual(opts.map(o => o.id));
        expect(aiClientQuestionOptions(config, { lang: 'fi' }).at(-1)?.label).toBe('En ole varma');
    });
});

describe('every one of the eight resolves, in the spellings people actually write', () => {
    // Each id with the ways a model tends to name it: the id itself, the vendor, the product
    // name with and without punctuation, and a sentence that mentions it in passing.
    const SPELLINGS: Record<AiToolId, string[]> = {
        'claude-web': ['claude-web', 'claude.ai', 'Claude AI', 'CLAUDE.AI', 'claude', 'Claude',
            'Anthropic', 'Claude Sonnet 4.5 via claude.ai', 'the claude.ai web interface'],
        'claude-desktop': ['claude-desktop', 'Claude Desktop', 'claude desktop app', 'Claude app',
            'Claude for Mac', 'Claude for Windows'],
        'claude-code': ['claude-code', 'Claude Code', 'claude code (CLI)', 'claude cli',
            'I am running in Claude Code'],
        chatgpt: ['chatgpt', 'ChatGPT', 'Chat GPT', 'OpenAI', 'openai chatgpt', 'GPT-5',
            'gpt-4o', 'ChatGPT Plus'],
        codex: ['codex', 'Codex CLI', 'codex-cli', 'OpenAI Codex'],
        cursor: ['cursor', 'Cursor', 'Cursor IDE', 'cursor.ai', 'Cursor editor', 'Grok Build', 'Grok Build (Cursor)'],
        vscode: ['vscode', 'VS Code', 'Visual Studio Code', 'GitHub Copilot', 'copilot',
            'VS Code (Copilot)', 'Copilot Chat'],
        grok: ['grok', 'Grok', 'grok.com', 'x.ai', 'xAI Grok'],
        goose: ['goose', 'Block goose', 'goose desktop'],
        mistral: ['mistral', 'Mistral Le Chat', 'Le Chat', 'Mistral Vibe', 'mistral.ai'],
        lmstudio: ['lmstudio', 'LM Studio', 'lm-studio', 'LM Studio Bionic'],
        // The bare id is the variant answer of the Gemini question (ai-client-families.ts), so the
        // table entry is reached by a claim that only contains it.
        'gemini-cli': ['Gemini CLI 0.9', 'running in gemini cli'],
        'gemini-app': ['gemini.google.com', 'Gemini on gemini.google.com'],
        perplexity: ['perplexity', 'Perplexity', 'perplexity.ai', 'Perplexity Pro'],
        openclaw: ['openclaw', 'OpenClaw', 'an OpenClaw agent'],
        'copilot-studio': ['Microsoft Copilot Studio agent', 'an agent built in copilot studio'],
    };

    for (const [id, spellings] of Object.entries(SPELLINGS) as [AiToolId, string[]][]) {
        for (const spelling of spellings) {
            it(`"${spelling}" → ${id}`, () => {
                const r = resolveAiClient(spelling);
                expect(r.kind).toBe('known');
                expect(r.kind === 'known' && r.id).toBe(id);
            });
        }
    }

    it('the longest alias wins, so "claude code" never reads as claude.ai', () => {
        // The single most damaging collision in the table: every Claude alias is a prefix
        // relationship away from every other.
        expect(resolveAiClient('claude code')).toMatchObject({ kind: 'known', id: 'claude-code' });
        expect(resolveAiClient('claude desktop')).toMatchObject({ kind: 'known', id: 'claude-desktop' });
        expect(resolveAiClient('using Claude Code CLI here')).toMatchObject({ kind: 'known', id: 'claude-code' });
        expect(resolveAiClient('claude')).toMatchObject({ kind: 'known', id: 'claude-web' });
    });
});

describe('an app name never sends anyone to branch B', () => {
    it('the free-tier-capable apps go straight to A', () => {
        for (const id of ['claude-web', 'claude-desktop', 'claude-code', 'codex', 'vscode', 'goose',
            'mistral', 'lmstudio', 'openclaw']) {
            expect(capabilityOf(id)).toBe('yes');
            const d = branchOf(id);
            expect(d, `${id} must go straight to A`).toMatchObject({ branch: 'A', reason: 'known-capable' });
        }
    });

    it('ChatGPT, Grok and Codex users are never dropped into B on the app name', () => {
        // The specific mistake an earlier five-row capability table would have made.
        for (const claim of ['chatgpt', 'ChatGPT', 'openai', 'GPT-5', 'grok', 'x.ai', 'Grok',
            'codex', 'Codex CLI', 'OpenAI Codex']) {
            expect(branchOf(claim).branch, `"${claim}" must not land in B`).not.toBe('B');
        }
    });

    it('the paid-tier apps are ASKED about the tier, not refused', () => {
        // Cursor since 2026-10-11: its pricing page lists MCP on the paid Individual plan only.
        for (const id of ['chatgpt', 'cursor', 'perplexity'] as const) {
            expect(capabilityOf(id)).toBe('plan-dependent');
            expect(branchOf(id)).toMatchObject({ branch: 'ask', question: 'paid-plan', toolId: id });
        }
        expect(capabilityOf('copilot-studio')).toBe('plan-dependent');
        // Grok since 2026-10-30: x.ai opens connectors to every Grok user, so naming it goes straight to A.
        expect(capabilityOf('grok')).toBe('yes');
        expect(branchOf('grok')).toMatchObject({ branch: 'A', toolId: 'grok' });
    });

    it('the plan line of the table and the branch agree on which tools need a paid tier', () => {
        for (const tool of buildAiToolSetup(config)) {
            expect(capabilityOf(tool.id), tool.id).toBe(tool.mcp.capability ?? 'yes');
        }
    });

    it('twenty invented app names produce a question, never B', () => {
        const INVENTED = [
            'Zorblat', 'Nebulon Assistant', 'MindWeaver 3', 'Talkbox Pro', 'Verdance',
            'Oraculum', 'Hyperion Chat', 'Lumenous', 'Quillith', 'Parabola AI',
            'Ствол', 'Kiviranta Assistant', 'Fjordbot', 'Terrazzo', 'Umbra Console',
            'Bellweather', 'Nimbus Deck', 'Halyard', 'Pomelo Studio', 'Winterlight',
        ];
        expect(INVENTED).toHaveLength(20);
        for (const name of INVENTED) {
            const r = resolveAiClient(name);
            expect(r.kind, `"${name}" must not match a real tool`).toBe('unknown');
            const d = decideBranch(r);
            expect(d, `"${name}" must produce a question`).toEqual({ branch: 'ask', question: 'which-client' });
        }
    });

    it('a missing or empty claim asks rather than assumes', () => {
        for (const claim of [null, '', '   ', '???', '---']) {
            expect(branchOf(claim as string | null)).toEqual({ branch: 'ask', question: 'which-client' });
        }
    });
});

describe('what the person answers', () => {
    const unknown = resolveAiClient('Zorblat');

    it('naming a real app re-runs the same map — the answer is not privileged', () => {
        expect(decideBranch(unknown, { clientAnswer: 'claude-code' }))
            .toMatchObject({ branch: 'A', reason: 'known-capable', toolId: 'claude-code' });
        // Answering with a paid-tier app leads to the tier question, not to B.
        expect(decideBranch(unknown, { clientAnswer: 'chatgpt' }))
            .toMatchObject({ branch: 'ask', question: 'paid-plan' });
    });

    it('"something else" and "not sure" both try A first', () => {
        for (const answer of ['other', 'dont-know']) {
            expect(decideBranch(unknown, { clientAnswer: answer }))
                .toEqual({ branch: 'A', reason: 'unknown-defaults-to-a' });
        }
    });

    it('an unrecognised free-text answer also tries A first', () => {
        expect(decideBranch(unknown, { clientAnswer: 'my own thing' }))
            .toEqual({ branch: 'A', reason: 'unknown-defaults-to-a' });
    });

    it('confirming the paid tier opens A', () => {
        expect(decideBranch(resolveAiClient('chatgpt'), { hasPaidPlan: true }))
            .toMatchObject({ branch: 'A', reason: 'plan-confirmed', toolId: 'chatgpt' });
    });

    it('B has exactly one entrance: the person said they lack the tier', () => {
        expect(decideBranch(resolveAiClient('chatgpt'), { hasPaidPlan: false }))
            .toEqual({ branch: 'B', reason: 'plan-missing', toolId: 'chatgpt' });
        expect(decideBranch(resolveAiClient('perplexity'), { hasPaidPlan: false }))
            .toEqual({ branch: 'B', reason: 'plan-missing', toolId: 'perplexity' });
    });

    it('no combination of an app name alone reaches B', () => {
        // Sweep every alias plus every id with no answers given: none may be B.
        const claims = [...Object.keys(AI_CLIENT_ALIASES), ...AI_TOOL_IDS];
        for (const claim of claims) {
            expect(branchOf(claim).branch, `"${claim}" reached B on the name alone`).not.toBe('B');
        }
    });
});

// One name, two apps (2026-09-18). "Gemini" and "Microsoft Copilot" each cover an app that cannot
// connect and one that can. Before this, neither name was known: the person picked "something
// else", was sent down the MCP road, failed, and only then reached the prompt-driven road. The
// name now raises ONE question, and the rule this file exists for still holds.
describe('a name two apps share raises a question, and only the person\'s answer decides', () => {
    const FAMILY_NAMES = ['Gemini', 'Google Gemini', 'gemini 2.5 pro', 'Bard', 'Microsoft Copilot', 'M365 Copilot', 'Bing Chat', 'Copilot in Windows (Microsoft Copilot)'];

    it('the name alone asks which of the two, and never reaches B', () => {
        for (const name of FAMILY_NAMES) {
            const d = decideBranch(resolveAiClient(name));
            expect(d, name).toMatchObject({ branch: 'ask', question: 'which-variant' });
        }
    });

    it('"copilot" on its own is still GitHub Copilot in VS Code', () => {
        expect(resolveAiClient('GitHub Copilot')).toMatchObject({ kind: 'known', id: 'vscode' });
        expect(resolveAiClient('copilot')).toMatchObject({ kind: 'known', id: 'vscode' });
        expect(resolveAiClient('Microsoft Copilot')).toMatchObject({ kind: 'family' });
    });

    it('the person naming the variant that cannot connect is the second entrance to B', () => {
        expect(decideBranch(resolveAiClient('Microsoft Copilot'), { clientAnswer: 'microsoft-copilot-app' }))
            .toEqual({ branch: 'B', reason: 'variant-has-no-mcp', family: 'microsoft-copilot', variant: 'microsoft-copilot-app' });
    });

    // Ruling, Jouni 2026-10-11: the Gemini app connects over MCP in the United States and takes the
    // prompt-driven path elsewhere. Until then this file held "the Gemini app cannot connect" and
    // sent the person who named it straight to B. Google's page (support.google.com/gemini/answer/
    // 17209137) lists the conditions; the person's own answer about them decides.
    it('the Gemini app is region-dependent: naming it asks about Google\'s conditions, and the answer decides', () => {
        expect(capabilityOf('gemini-app')).toBe('region-dependent');
        expect(decideBranch(resolveAiClient('Gemini'), { clientAnswer: 'gemini-app' }))
            .toEqual({ branch: 'ask', question: 'conditions', toolId: 'gemini-app' });
        expect(decideBranch(resolveAiClient('Gemini'), { clientAnswer: 'gemini-app', meetsConditions: true }))
            .toEqual({ branch: 'A', reason: 'conditions-confirmed', toolId: 'gemini-app' });
        expect(decideBranch(resolveAiClient('Gemini'), { clientAnswer: 'gemini-app', meetsConditions: false }))
            .toEqual({ branch: 'B', reason: 'conditions-missing', toolId: 'gemini-app' });
        // gemini.google.com names the app without the family question.
        expect(decideBranch(resolveAiClient('gemini.google.com'))).toEqual({ branch: 'ask', question: 'conditions', toolId: 'gemini-app' });
    });

    it('the Gemini app\'s row states the conditions and links Google\'s page', () => {
        const row = buildAiToolSetup(config).find(t => t.id === 'gemini-app');
        expect(row?.mcp.capability).toBe('region-dependent');
        expect(row?.mcp.docs).toBe('https://support.google.com/gemini/answer/17209137');
        for (const word of ['United States', '18', 'personal Google Account', 'English', 'Keep Activity']) {
            expect(row?.mcp.plans, word).toContain(word);
        }
    });

    it('the person naming the variant that can connect goes to A', () => {
        expect(decideBranch(resolveAiClient('Gemini'), { clientAnswer: 'gemini-cli' })).toEqual({ branch: 'A', reason: 'variant-capable' });
        expect(decideBranch(resolveAiClient('Microsoft Copilot'), { clientAnswer: 'copilot-studio' })).toEqual({ branch: 'A', reason: 'variant-capable' });
    });

    it('a MODEL saying it is the Gemini app is still a name: it asks, it does not refuse', () => {
        // The page's metadata is a model's claim about its own app. With no answer from the
        // person, the Gemini app raises the conditions question, and the Copilot app, which cannot
        // connect, raises the which-variant question.
        expect(decideBranch(resolveAiClient('gemini-app'))).toEqual({ branch: 'ask', question: 'conditions', toolId: 'gemini-app' });
        expect(decideBranch(resolveAiClient('microsoft-copilot-app'))).toMatchObject({ branch: 'ask', question: 'which-variant', family: 'microsoft-copilot' });
        expect(decideBranch(resolveAiClient('Gemini CLI'))).toEqual({ branch: 'A', reason: 'variant-capable' });
    });

    it('an answer of "something else" or a different app is read like any other answer', () => {
        expect(decideBranch(resolveAiClient('Gemini'), { clientAnswer: 'other' })).toMatchObject({ branch: 'A' });
        expect(decideBranch(resolveAiClient('Gemini'), { clientAnswer: 'claude.ai' })).toMatchObject({ branch: 'A', toolId: 'claude-web' });
        // Naming the other family's app is still the person's own answer about what they use.
        expect(decideBranch(resolveAiClient('Gemini'), { clientAnswer: 'microsoft-copilot-app' }).branch).toBe('B');
    });

    it('the variant options are the two apps, in the person\'s language', () => {
        const en = aiClientVariantOptions('gemini');
        expect(en.map(o => o.id)).toEqual(['gemini-app', 'gemini-cli']);
        expect(aiClientVariantOptions('gemini', { lang: 'fi' })[0].label).toContain('Gemini-sovellus');
        expect(aiClientVariantOptions('no-such-family')).toEqual([]);
    });
});
