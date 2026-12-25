/**
 * @file src/tool-catalog/definitions/learned-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entry of aimeat_learned_rule: a correction a person gave one AI, as a sentence
 *   every AI of theirs follows once they approve it (services/learned-rules/). One name with an
 *   `action`, because the actions work on one record and share its fields.
 *
 *   TWO WORDS: rules:write reads, proposes and records how a rule worked, and rides along with
 *   memory:write; rules:approve puts a rule in force in the owner's name and is outside every wildcard
 *   (utils/scope-coverage.ts).
 * @structure LEARNED_RULE_ACTION_SCOPES · learnedRuleTools
 * @usage imported by tool-catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { LEARNED_RULE_ACTS, ruleCases, ruleResults } from '../../models/learned-rule-schemas.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const LEARNED_RULE_ACTIONS = ['list', 'read', 'propose', ...LEARNED_RULE_ACTS] as const;

const NO_APPROVAL: readonly string[] = ['list', 'read', 'propose', 'check'];
/** The word each action needs; tool-catalog/action-scopes.ts reads it. */
export const LEARNED_RULE_ACTION_SCOPES: Record<string, string> = Object.fromEntries(
    LEARNED_RULE_ACTIONS.map(a => [a, NO_APPROVAL.includes(a) ? 'rules:write' : 'rules:approve']));

const words = (max: number) => z.string().max(max);

export const learnedRuleTools = [
    {
        name: 'aimeat_learned_rule',
        description: 'Turn a correction your owner gave you into a rule that every AI they use follows: Claude, ChatGPT, their agents and the ones they connect later. Use it when they correct the same kind of thing twice, or say "always", "never", "from now on" or "remember how I want this". Also when they ask what their AIs have learned. '
            + 'Actions: "list" (their rules, the ones that need them first; `corrections` names work of theirs that somebody returned and that no rule came from yet) · "read" { id } (one rule with its cases) · '
            + '"propose" { text, why, when?, cases?, matter?, replaces?, approve? } (one short sentence that would have prevented the mistake; it is not in force before your owner approves it) · '
            + '"check" { id, results: [{ case_id?, result, note? }] } (try the rule: do its cases again as if they were new, and say for each whether you followed it, missed it or it did not suit; without case_id it tells how the rule worked in real work) · '
            + '"approve" { id, text?, when? } (your owner\'s yes; `text` and `when` change the words at the same time) · "decline" { id, reason? } · "confirm" { id } (it still holds) · "remove" { id }. '
            + 'Show your owner the exact sentence before you propose it, and use "approve", "decline", "confirm" and "remove" only on their word. A rule is about how they want things done: a fact belongs in memory, and a rule for one project in that project\'s context. '
            + 'A rule with `look_again` is old or did not suit: ask your owner whether it still holds, then confirm, change or remove it. '
            + 'Needs rules:write, which memory:write includes; approving, declining, confirming and removing need rules:approve, which no wildcard includes. The skill aimeat-learned-rules has the whole way of working.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Teach Every AI a Rule', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'rules:write',
        surfaces: ['agent'],
        input: {
            action: { type: 'string', enum: [...LEARNED_RULE_ACTIONS], description: 'What to do. Default "list".' },
            id: { type: 'string', description: 'The rule (lr_…), from "list". Every action but list and propose.', zod: words(INPUT_LIMITS.id) },
            text: { type: 'string', description: 'For propose, and approve with changed words: what to do, as one sentence of at most 300 characters, in your owner\'s language.', zod: words(300) },
            when: { type: 'string', description: 'When the rule applies ("offers to customers"), at most 150 characters. Leave it out when it always does.', zod: words(150) },
            why: { type: 'string', description: 'For propose: what your owner corrected, in one or two sentences.', zod: words(1000) },
            cases: { type: 'array', description: 'For propose: the correction as a case to try again, each { asked, wrong, right }: what was asked, what you did, what your owner wanted. At most 5. Leave out names and private details.', zod: ruleCases },
            matter: { type: 'string', description: 'For propose: the shared matter (mt_…) whose returned work the rule comes from.', zod: words(INPUT_LIMITS.id) },
            replaces: { type: 'string', description: 'For propose: a rule in force that this one takes the place of when it is approved.', zod: words(INPUT_LIMITS.id) },
            approve: { type: 'boolean', description: 'For propose: true when your owner already said yes to exactly these words. Needs rules:approve.' },
            results: { type: 'array', description: 'For check: each { case_id?, result, note? }. `result` is "followed", "missed" or "did_not_fit".', zod: ruleResults },
            reason: { type: 'string', description: 'For decline: why, so that it is not proposed again.', zod: words(500) },
            include_declined: { type: 'boolean', description: 'For list: also the rules your owner said no to.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
