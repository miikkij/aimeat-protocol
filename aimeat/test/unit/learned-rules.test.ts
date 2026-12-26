/**
 * @file test/unit/learned-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Learned rules, the parts that need no server: when a rule is asked about again and how
 *   each AI did on it (services/learned-rules/view.ts), the text every AI reads and who reads it
 *   (index-line.ts), and which record holds a sentence (store.ts). The whole path over MCP, CLI and
 *   REST is test/e2e-learned-rules.ts.
 * @structure lookAgain · triesOf · rulesText · mayHearRules · ruleIdFor · correctionsOf
 * @usage pnpm exec vitest run test/unit/learned-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { correctionsOf, lookAgain, triesOf } from '../../src/services/learned-rules/view.js';
import { HANDSHAKE_CHARS, mayHearRules, rulesText } from '../../src/services/learned-rules/index-line.js';
import { ruleIdFor, ruleIdOf } from '../../src/services/learned-rules/internal/store.js';
import { isRuleId, LOOK_AGAIN_DAYS, MAX_APPROVED, MAX_RULE, MAX_WHEN, type LearnedRule, type RuleBy, type RuleCheck } from '../../src/services/learned-rules/types.js';
import type { Matter } from '../../src/services/matters/types.js';

const ALICE = 'alice@node-test';
const BOB = 'bob@node-test';
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const ago = (days: number): string => new Date(NOW - days * DAY).toISOString();
const by = (name: string, at = ago(1)): RuleBy => ({ via: `${name}#${ALICE}`, name, ai: true, at });

function rule(over: Partial<LearnedRule> = {}): LearnedRule {
    const text = over.text ?? 'Give prices without VAT and say so.';
    const when = over.when ?? 'offers';
    return {
        id: ruleIdOf(text, when), text, when, why: 'The price had VAT in it.', cases: [], state: 'approved',
        proposed: by('claude', ago(10)), approved: by('claude', ago(10)), confirmed_at: ago(10), checks: [],
        created_at: ago(10), updated_at: ago(10), ...over,
    };
}
const check = (name: string, result: RuleCheck['result'], at: string, caseId?: string): RuleCheck =>
    ({ by: by(name, at), result, ...(caseId ? { case_id: caseId } : {}) });

describe('lookAgain', () => {
    it('asks about a rule nobody has confirmed for half a year, and not a day before', () => {
        expect(lookAgain(rule({ confirmed_at: ago(LOOK_AGAIN_DAYS + 1) }), NOW)).toBe('old');
        expect(lookAgain(rule({ confirmed_at: ago(LOOK_AGAIN_DAYS - 1) }), NOW)).toBeNull();
    });

    it('asks after the rule twice did not suit the work, and forgets what came before the last confirmation', () => {
        const twice = [check('claude', 'did_not_fit', ago(5)), check('chatgpt', 'did_not_fit', ago(4))];
        expect(lookAgain(rule({ checks: twice }), NOW)).toBe('misfits');
        expect(lookAgain(rule({ checks: twice.slice(1) }), NOW)).toBeNull();
        expect(lookAgain(rule({ checks: twice, confirmed_at: ago(3) }), NOW)).toBeNull();
        expect(lookAgain(rule({ checks: [check('claude', 'missed', ago(5)), check('claude', 'missed', ago(4))] }), NOW)).toBeNull();
    });

    it('asks nothing of a rule that is not in force', () => {
        expect(lookAgain(rule({ state: 'proposed', confirmed_at: undefined, created_at: ago(400) }), NOW)).toBeNull();
    });
});

describe('triesOf', () => {
    it('counts the newest answer of each AI on each case, and leaves real work out', () => {
        const r = rule({ checks: [
            check('claude', 'missed', ago(5), 'c1'), check('claude', 'followed', ago(2), 'c1'), check('claude', 'missed', ago(2), 'c2'),
            check('chatgpt', 'followed', ago(1), 'c1'), check('chatgpt', 'missed', ago(1)),
        ] });
        expect(triesOf(r).map(t => [t.name, t.followed, t.cases])).toEqual([['chatgpt', 1, 1], ['claude', 1, 2]]);
    });
});

describe('rulesText', () => {
    it('answers nothing without rules, and one line for each rule otherwise', () => {
        expect(rulesText([])).toBeNull();
        const out = rulesText([rule(), rule({ text: 'Write to me in Finnish.', when: '' })], Infinity, NOW)!;
        expect(out.split('\n').slice(1)).toEqual(['- offers: Give prices without VAT and say so.', '- Write to me in Finnish.']);
    });

    it('stays inside the handshake with the most rules at their longest, and says how many are left out', () => {
        const all = Array.from({ length: MAX_APPROVED }, (_, i) => rule({ text: String(i).padEnd(MAX_RULE, 'x'), when: 'w'.repeat(MAX_WHEN) }));
        const out = rulesText(all, HANDSHAKE_CHARS, NOW)!;
        const lines = out.split('\n').filter(l => l.startsWith('- '));
        expect(lines.length).toBeGreaterThan(0);
        expect(out).toContain(`…and ${MAX_APPROVED - lines.length} more: aimeat_handbook_get`);
        expect(out.length).toBeLessThanOrEqual(HANDSHAKE_CHARS + 100);
        expect(rulesText(all, Infinity, NOW)!.split('\n').filter(l => l.startsWith('- '))).toHaveLength(MAX_APPROVED);
    });

    it('marks a rule the person should be asked about', () => {
        expect(rulesText([rule({ confirmed_at: ago(LOOK_AGAIN_DAYS + 1) })], Infinity, NOW)).toContain('whether this still holds');
        expect(rulesText([rule()], Infinity, NOW)).not.toContain('whether this still holds');
    });
});

describe('mayHearRules', () => {
    it('is the person and their own agents, and no app, no other person and no namesake of another node', () => {
        expect(mayHearRules(ALICE, 'alice')).toBe(true);
        expect(mayHearRules(`claude#${ALICE}`, 'alice')).toBe(true);
        expect(mayHearRules(`eco:notes#${ALICE}`, 'alice')).toBe(false);
        expect(mayHearRules(`claude#${BOB}`, 'alice')).toBe(false);
        expect(mayHearRules(undefined, 'alice')).toBe(false);
        expect(mayHearRules(undefined, null)).toBe(false);
    });
});

describe('ruleIdFor', () => {
    it('gives the same sentence one id, whatever its case, spaces and full stop', () => {
        const id = ruleIdOf('Give prices without VAT.', 'Offers');
        expect(isRuleId(id)).toBe(true);
        expect(ruleIdOf('give  prices without vat', 'offers')).toBe(id);
        expect(ruleIdOf('Give prices without VAT.', '')).not.toBe(id);
    });

    it('finds the rule that has the words today, also under an id its first words gave', () => {
        const first = ruleIdOf('Give prices without VAT.', 'offers');
        const changed = rule({ id: first, text: 'Give prices with VAT.' });
        expect(ruleIdFor([changed], 'Give prices with VAT.', 'offers')).toBe(first);
        const again = ruleIdFor([changed], 'Give prices without VAT.', 'offers');
        expect(isRuleId(again)).toBe(true);
        expect(again).not.toBe(first);
    });
});

describe('correctionsOf', () => {
    const work = (id: string, over: { by?: string; returnedBy?: string } = {}) => ({
        id, title: `Offer ${id}`,
        proposal: {
            work: { text: 'x' }, by: { person: over.by ?? ALICE },
            returned: { reason: 'SECRET WORDS', why: 'wrong', by: { person: over.returnedBy ?? BOB, at: ago(1) } },
        },
    }) as unknown as Matter;

    it('names the work of this person that somebody returned, without the other person\'s words', () => {
        const out = correctionsOf([work('m1'), work('m2', { by: BOB, returnedBy: ALICE })], ALICE, []);
        expect(out.map(c => c.matter)).toEqual(['m1']);
        expect(JSON.stringify(out)).not.toContain('SECRET WORDS');
    });

    it('leaves out work a rule came from already, a declined one included', () => {
        expect(correctionsOf([work('m1')], ALICE, [rule({ matter: 'm1', state: 'declined' })])).toEqual([]);
    });
});
