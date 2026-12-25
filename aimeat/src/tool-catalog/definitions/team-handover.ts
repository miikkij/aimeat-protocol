/**
 * @file src/tool-catalog/definitions/team-handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entry of aimeat_team_handover: work goes from one team to another on the receiving
 *   team's terms, and somebody there takes it or returns it with the reason. Over /v1/teams/:id/handovers
 *   (routes/organisms/team-handovers.ts).
 *
 *   WHY IT IS A TOOL. The person who takes the work is not a member of the team it comes from, so no
 *   workspace call reaches it, and a work must be taken once also when two people take it together.
 * @structure TEAM_HANDOVER_ACTION_SCOPES · teamHandoverTools
 * @usage imported by tool-catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { HANDOVER_CHECK_STATES, HandoverChecks } from '../../models/team-handover-schemas.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const TEAM_HANDOVER_ACTIONS = ['read', 'intake', 'send', 'take', 'return', 'done', 'withdraw'] as const;
/** The word each action needs, as the routes ask it; tool-catalog/action-scopes.ts reads it. */
export const TEAM_HANDOVER_ACTION_SCOPES: Record<string, string> = Object.fromEntries(
    TEAM_HANDOVER_ACTIONS.map(a => [a, a === 'read' ? 'organism:read' : 'organism:write']));

const id = z.string().max(INPUT_LIMITS.id);

export const teamHandoverTools = [
    {
        name: 'aimeat_team_handover',
        description: 'Work goes from one team to another without a gap: from sales to delivery, from design to production, from a project to support. The receiving team has written what it needs before it can start (its terms); you answer every term with your owner before the work goes, and somebody there takes it or returns it with the reason. Use it when your owner says something moves to another team, asks what came in to theirs, or says that work arrives half-finished. For work between two people use the skill aimeat-handover. '
            + 'Anybody in the team: "read" (what came in and went out; with `id` one work whole; with `to` the terms of another team) · "send" { to, title, text, checks, item?, refs? } (read the terms with `to` first; `checks` answers every term; `item` sends an open matter of the team; with the `id` of a returned work, corrects and sends it again) · "take" { id, checks? } (your owner has it from then on; a lead gives it to `who`) · "return" { id, reason, checks? } · "done" { id, answer? } (whoever has it, or a lead) · "withdraw" { id } (whoever sent it, or a lead, before anybody took it). '
            + 'The team\'s lead: "intake" { on, takes?, terms?, receivers? } (what the team takes in, its terms, and who hears of incoming work). '
            + 'A term nothing shows as met is "missing": say so, it does not stop the sending. Read the work and the answers to your owner before every action but "read". The other team reads the work you send and nothing else of the sending team.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Work Between Teams', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', enum: [...TEAM_HANDOVER_ACTIONS], description: 'What to do. Default "read".' },
            organism_id: { type: 'string', required: true, description: 'Your owner\'s team: the sending one for "send" and "withdraw", the receiving one for "intake", "take", "return" and "done" (from aimeat_team_status).' },
            id: { type: 'string', description: 'The work\'s id, from "read". For send: a returned work, to send it again.', zod: id },
            to: { type: 'string', description: 'For send, and for read of another team\'s terms: the receiving team\'s organism_id (`targets` in "read" names some), or the address of its page.', zod: z.string().max(2000) },
            item: { type: 'string', description: 'For send: the id of an open matter of the team that becomes the work.', zod: id },
            title: { type: 'string', description: 'For send: what the work is, in one line. The matter\'s own title when left out with `item`.', zod: z.string().max(200) },
            text: { type: 'string', description: 'For send: everything a person who was not there needs: what is agreed, what is done, what is open, what must not be promised or changed, and by when.', zod: z.string().max(8000) },
            refs: { type: 'array', description: 'For send: addresses of the documents, at most 10. The other team opens them with its own rights.', zod: z.array(z.string().max(500)).max(10) },
            checks: { type: 'array', description: `For send: one answer per term, { term, state, basis }: the term's id, ${HANDOVER_CHECK_STATES.join(', ')}, and what the answer rests on. For take and return: the terms you found otherwise; basis may be left out.`, zod: HandoverChecks },
            who: { type: 'string', description: 'For take, by a lead: the member who takes it, by account name.', zod: id },
            reason: { type: 'string', description: 'For return: what must be corrected, for the sender to read.', zod: z.string().max(1000) },
            answer: { type: 'string', description: 'For done: how it ended, for the sender to read.', zod: z.string().max(2000) },
            on: { type: 'boolean', description: 'For intake: true takes work in, false stops it. What has come in already stays.' },
            takes: { type: 'string', description: 'For intake: what kind of work the team takes in.', zod: z.string().max(500) },
            terms: { type: 'array', description: 'For intake: the whole list of terms, one sentence each, at most 20. Five good ones are better.', zod: z.array(z.string().max(300)).max(20) },
            receivers: { type: 'array', description: 'For intake: account names of the members who hear of incoming work. The leads when empty.', zod: z.array(id).max(20) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
