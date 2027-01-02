/**
 * @file src/tool-catalog/definitions/classification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification tool (TARGET-082 V2): the classification of a piece of content,
 *   and the policy at the node, owner or organism level. On all three surfaces: the node's MCP
 *   endpoint (src/mcp/classification.ts), the connector MCP (src/cli/connect/mcp/tools/classification.ts)
 *   and the CLI dispatch (src/tool-dispatch/tool-call-defs-classification.ts); the last two send the
 *   call to /v1/classification/* through src/tool-dispatch/classification-call.ts.
 * @structure classificationTools · POLICY_PENDING_NEXT · CLASSIFICATION_ACTION_FIELDS ·
 *   CLASSIFICATION_ACTIONS · checkClassificationInput()
 * @usage imported by catalog/definitions.ts and src/tool-dispatch/classification-call.ts
 * @version-history
 *   2026-12-26 — aimeat_classification is `always`: the history holds other members' reasons.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — policy_review and exception_remove, and what classification:decide lets an agent do
 *     alone (security review, items 50.5a and 50.5d; Jouni, 2026-12-24).
 *   2026-12-23 — The field list of exception_set takes board_id and app, which the schema has offered
 *     since 2026-11-15 (security review portion 51, coherence C5).
 *   2026-12-22 — kind row takes no `row_id` (the row space itself) and an explorer item's `key`.
 *   2026-12-03 — pack_set takes `eu`: the EU classes (RESTREINT UE to TRÈS SECRET UE).
 *   2026-11-21 — AUDIT_ACTIONS takes `regulated`: regulated data domain content sent to an outside model.
 *   2026-11-15 — exception_set names a board (board_id) or an app (app) for an audience exception,
 *     as the service and POST /v1/classification/exceptions take it.
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-23 — pack_list and pack_set (the TL and NATO label packs), and a label's externalAi in the
 *     policy shape (plan doc-mvlftkh9zmc9, C3.2, C3.4).
 *   2026-10-18 — The audience cap (plan doc-mvdipuyqraas, L3): a label's maxAudience in the policy
 *     shape, LABEL_CAPS_AUDIENCE and the owner's 'audience' exception in the description, and
 *     'audience' in EXCEPTION_ACTION_VALUES.
 *   2026-10-18 — get, set and review take a container: kind organism, workspace, board (board_id) or
 *     app (app); get answers `effective`; exception_set keeps the content kinds (plan
 *     doc-mvdipuyqraas, L1.5). CLASSIFICATION_KINDS for the three surfaces.
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.7.0 — 2026-09-30 — Review of the texts: scan judges up to 3 keys at once (scan.ts NOW_MAX),
 *     not 20; exception_set says where an exception is withdrawn; POLICY_PENDING_NEXT names the page
 *     where the person accepts (the Data Wallet, the admin Security page) and keeps the REST route
 *     for an organism's policy; organism_id lists every action that reads it.
 *   v1.6.0 — 2026-09-30 — Jouni's decisions of 2026-09-30: an AI sees everything by default (no
 *     default classification hides content); exception_list and exception_set (refused for an AI
 *     with PERSON_REQUIRED); exception_action, until; audit_action exception; what an AI's send-out
 *     leaves behind. AUDIT_ACTIONS and EXCEPTION_ACTION_VALUES for the three surfaces.
 *   v1.5.0 — 2026-09-30 — human_said: a classification at least as strict applies at once; a lowering
 *     or a change to a person's label waits as PERSON_APPROVES, which only the person accepts.
 *   v1.4.0 — 2026-09-29 — The explorer action (the classifications on the caller's own content and
 *     the items where a suggestion waits, paged) and switch_set (the node's switch, an operator's,
 *     refused from an AI when it gives protection away, and kept in the audit log). get, set and
 *     review take `owner`: the agent or app of the owner that holds the key.
 *   v1.3.0 — 2026-09-29 — V5: visibility agentEverywhere (the connector MCP and the CLI dispatch);
 *     POLICY_PENDING_NEXT, the hint added to a policy change that waits; and the field list per
 *     action with checkClassificationInput(), which the REST-backed surfaces use to refuse a field
 *     its action does not read.
 *   v1.2.0 — 2026-09-29 — V3: the scan action.
 *   v1.1.0 — 2026-09-29 — V4: the audit action, and what an AI sees of classified content.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V2. Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

/**
 * Added to a policy_set answer that the node kept as a proposal, on every surface, so an AI knows
 * who takes the next step.
 */
export const POLICY_PENDING_NEXT = 'This gives something away, so it waits. The person accepts or rejects it: their own policy in the Data Wallet, the node\'s policy on the admin Security page, an organism\'s policy over REST (POST /v1/classification/policy/review). An agent accepts or rejects it with action policy_review once its owner has given it the classification:decide permission on its page.';

/**
 * What names content or a container (organism, workspace, board, app): get, set, review and
 * exception_set. An exception names a container only with exception_action audience, which the
 * service checks (exception-admin.ts makeException).
 */
const TARGET_FIELDS = ['kind', 'key', 'organism_id', 'ws', 'space', 'row_id', 'owner', 'board_id', 'app'];

/** Every kind a classification is read and set on: content first, then the containers. */
export const CLASSIFICATION_KINDS = ['memory', 'file', 'row', 'organism', 'workspace', 'board', 'app'] as const;

/** The fields each action reads. A field outside its action's list would be ignored in silence. */
export const CLASSIFICATION_ACTION_FIELDS: Record<string, string[]> = {
    get: TARGET_FIELDS,
    set: [...TARGET_FIELDS, 'label', 'justification', 'human_said', 'confidence', 'reason'],
    review: [...TARGET_FIELDS, 'decision', 'justification', 'human_said'],
    policy_get: ['level', 'organism_id'],
    policy_set: ['level', 'organism_id', 'policy', 'human_said'],
    policy_review: ['level', 'organism_id', 'decision'],
    audit: ['level', 'organism_id', 'since', 'audit_action', 'limit'],
    scan: ['keys', 'prefix', 'key'],
    explorer: ['level', 'organism_id', 'label', 'pending', 'kind', 'limit', 'cursor'],
    switch_set: ['level', 'mode'],
    exception_list: ['level', 'organism_id', 'since', 'exception_action', 'limit'],
    exception_set: [...TARGET_FIELDS, 'exception_action', 'reason', 'until'],
    exception_remove: ['exception_id'],
    pack_list: [],
    pack_set: ['pack', 'on', 'up_to', 'acknowledge_not_accredited', 'human_said'],
};

/** Every action, in the order the tool's enum lists them on all three surfaces. */
export const CLASSIFICATION_ACTIONS = ['get', 'set', 'review', 'policy_get', 'policy_set', 'policy_review', 'audit', 'scan', 'explorer', 'switch_set', 'exception_list', 'exception_set', 'exception_remove', 'pack_list', 'pack_set'] as const;

/** The audit log's row kinds, for audit_action on all three surfaces. */
export const AUDIT_ACTIONS = ['shown', 'used', 'refused', 'changed', 'exception', 'regulated'] as const;

/** An exception's act, for exception_action on all three surfaces. exception_set makes leave, ai-send or audience. */
export const EXCEPTION_ACTION_VALUES = ['leave', 'ai-send', 'audience', 'lower', 'policy', 'review'] as const;

/** Fields an interface or a wrapper adds to every call, which no action reads itself. */
const INTERFACE_FIELDS = ['action', 'agent_name', 'response_format', 'ai_provenance', 'ai_provenance_id'];

/**
 * Check one call against its action's field list: an unknown action, or a field the action does not
 * read, is refused with every problem named at once, so the caller does not lose a value it meant.
 * @param {Record<string, unknown>} input the call's arguments
 * @returns {{ ok: true, action: string } | { ok: false, message: string }}
 */
export function checkClassificationInput(input: Record<string, unknown>): { ok: true; action: string } | { ok: false; message: string } {
    const action = typeof input.action === 'string' ? input.action : '';
    const fields = CLASSIFICATION_ACTION_FIELDS[action];
    if (!fields) {
        return { ok: false, message: `action is one of: ${Object.keys(CLASSIFICATION_ACTION_FIELDS).join(', ')}.${action ? ` "${action}" is not one.` : ''}` };
    }
    const allowed = new Set([...fields, ...INTERFACE_FIELDS]);
    const foreign = Object.keys(input).filter(f => input[f] !== undefined && input[f] !== null && !allowed.has(f));
    if (!foreign.length) return { ok: true, action };
    return { ok: false, message: `action "${action}" does not take: ${foreign.join(', ')}. Its fields: ${fields.join(', ')}.` };
}

export const classificationTools = [
    {
        name: 'aimeat_classification',
        description: 'How sensitive a piece of content is, and the rules for that. Every memory record, workspace record or document, stored file and workspace row has a classification: public, internal, confidential, highly confidential, or a level the owner or an organism added, such as top secret. The classification decides which people and which AI may read it and whether it may leave its organism. CONTAINERS: an organism, a workspace, a board and an app have a classification too, the floor for everything in them: content reads as the highest of its own and its workspace\'s and organism\'s (a board post: its board\'s; what an app keeps in its own namespace: the app\'s), and get answers that as `effective` with `from` (own, workspace, organism, board or app). A workspace comment reads as at least the document or row it is on (`from` document). The organism\'s creator or an admin sets an organism\'s or a workspace\'s; the owner sets a board\'s or an app\'s. ACTIONS: get (the classification of one item, its waiting suggestion and its last changes), set (give it a classification), review (the person accepts or rejects a waiting suggestion; relay their words in human_said; a PERSON_APPROVES suggestion the person accepts, or you with classification:decide), policy_get (the labels, detection rules, default and AI mode that apply at level node, owner or organism, and whether classification is on), policy_set (replace a level: read it with policy_get and send `stored` back changed), policy_review (accept or reject the change of a level that waits, with `decision`; needs classification:decide), audit (the log of a level: which classified items were shown to or used by an AI, which were refused and which classifications changed; one row per reader, item and action per minute, with a count), scan (the Content Classifier judges memory keys: `key` or up to 3 `keys` at once, more keys or a `prefix` wait in a queue the server works through within the daily caps; detection rules run first, then the decision model or the text model the policy names, with personal data removed before anything leaves; its label follows the same AI rules as yours), explorer (a page of the classifications stored on your owner\'s content, theirs and their agents\', their boards and apps first, or at level organism on an organism, its workspaces and its content for its creator or an admin: filter with `label`, or with `pending: true` for the items where a suggestion waits for the person; pass `next` back as `cursor` for the next page; content with no stored classification reads as the default and is not listed), switch_set (the operator\'s own agent, with the operator:admin permission: set the node\'s switch `mode` to off, owner or all, at once. Every change is kept in the audit log at level node), exception_list (the exceptions list of a level, newest first: each act against a classification with who did it, the item, the classification and the reason. An exception made by decision lets one item leave (leave) or lets an AI send it out (ai-send) despite its classification; an app\'s act against a classification is recorded automatically (auto true: lower, policy, review, leave). Filter with exception_action and since; level node is the whole node, for an operator), exception_set (let one item leave, be sent out by an AI or be shown wider, with exception_action and a written `reason`; needs classification:decide, and without it the answer is SCOPE_DENIED with where the person allows it; the person also makes one in their Data Wallet), exception_remove (withdraw one: `exception_id` is the `id` of a row of exception_list; needs classification:decide), pack_list (the label packs the operator can switch on: the Finnish security classes TL IV to TL I, the EU classes RESTREINT UE / EU RESTRICTED to TRÈS SECRET UE / EU TOP SECRET and NATO RESTRICTED to COSMIC TOP SECRET, which are on, and up to which class), pack_set (the operator, or their agent with operator:admin: `pack` tl, eu or nato, `on` true or false, `up_to` the highest class to switch on, default the highest that is not one of the two top classes; a top class (TL II, TL I, SECRET UE, TRÈS SECRET UE, NATO SECRET, COSMIC TOP SECRET) needs acknowledge_not_accredited: true, because this node is not an accredited system. A pack adds its labels and the detection rules that recognise its markings in upper case, such as "TL III", "EU SECRET" or "NATO SECRET"; a marking above what is on raises the content to the highest class that is on. Switching it off retires its labels and keeps every item that has one as protected as it was). WHAT YOU SEE: by default you see everything; no default classification hides content from AI, and the sensitive ones (confidential, highly confidential) reach you with a warning. An owner or an organism may choose a classification that hides content from AI: such an item is not in your lists and reads as absent, and an AI call that names one is refused (CLASSIFIED). An item with a warning classification has classification_warning, and you use it only for the task you were given. A classification may also refuse an outside model (externalAi refused; every TL and NATO class does): its content reaches only a model on this machine, so it is absent to you unless your runtime report (aimeat_agent_runtime_report) says llm "local", and an AI call that names it with a model that is not local: is refused (CLASSIFIED). No exception opens it. WHAT YOU SEND OUT: when content you send leaves (an export, a share link, another node, an outside service), an item whose classification hides it from AI stays behind, and so does an organism\'s item whose classification keeps it in the organism; the answer names each one with its reason, and the person, or you with classification:decide, can make an exception with a reason. WHO MAY SEE IT: a classification may name the widest audience its content may have (maxAudience: public, link, signed-in, organism or private). Making content, or an organism, workspace share, board or app, readable wider than its classification allows is refused with LABEL_CAPS_AUDIENCE (409), whoever asks and also when a publish request is approved; choose a narrower level. When a classification rises over content that is already wider, the content is lowered to the cap at once and its owner is told. The owner, or you with classification:decide, can allow a wider audience for one item with a written reason (an exception with action audience); without that permission tell the person what you wanted to share and why. WHAT YOU MAY DO: with the classification:decide permission, which the owner ticks on your page, you decide alone as the owner does, at once and in your own name: set lowers a classification or changes one a person set, review accepts a PERSON_APPROVES suggestion, policy_set applies a change that gives something away, policy_review, exception_set and exception_remove work; at level node you need operator:admin as well. You decide on content you may read: a private record of the owner needs memory:read-as-owner too, and content above your clearance (CLEARANCE_LIMIT) stays with the owner. Without it: your own judgement never lowers a classification and never changes one a person set; it becomes a suggestion the person accepts or rejects. When the person told you what to set, pass their own words, verbatim, in human_said. A classification at least as strict then applies at once as theirs, also over one a person set. One that lowers it waits as a suggestion (PERSON_APPROVES) with their words on it, and the person accepts it: you cannot accept that suggestion, even with their words (SCOPE_DENIED). A policy change that only tightens applies at once. One that gives anything away (turns classification off, lets an AI see more, drops an audit trail or a rule, lowers the default) waits until the person accepts it. A lower level only tightens the node: an owner or an organism adds its own labels between the node\'s ones and adds rules, and a refusal names the node\'s rule it would have loosened.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // policy_set replaces a level; set and review change one item's classification.
        annotations: { title: 'Classification: content and policy', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // Classification labels and policy are about stored content, so the memory words govern them:
        // the tool needs memory:read, and its writing actions check memory:write in the handler
        // (mcp/classification.ts WRITES). TARGET-082 V2. The acts that give protection away also ask
        // classification:decide in the service (services/classification/label-core.ts decidesAlone).
        scope: 'memory:read',
        // On `admin`: TARGET-082: the operator's AI sets the node's classification switch and policy.
        surfaces: ['agent', 'admin'],
        input: {
            action: { type: 'string', required: true, enum: [...CLASSIFICATION_ACTIONS], description: 'What to do.' },
            keys: { type: 'array', description: 'scan: memory keys to classify.', zod: z.array(z.string().max(INPUT_LIMITS.key)).max(500) },
            prefix: { type: 'string', description: 'scan: classify every memory key under this prefix (queued).' },
            since: { type: 'string', description: 'audit, exception_list: only rows from this ISO time on.' },
            audit_action: { type: 'string', enum: [...AUDIT_ACTIONS], description: 'audit: only this kind of row. exception: an exception made, used or withdrawn. regulated: content of a regulated data domain that went to an AI model outside the server.' },
            exception_action: { type: 'string', enum: [...EXCEPTION_ACTION_VALUES], description: 'exception_list: only exceptions of this act (audience: the owner let one item be shown wider than its classification allows). exception_set: leave (the item may leave), ai-send (an AI may send it out) or audience (it may be shown wider).' },
            exception_id: { type: 'string', description: 'exception_remove: the exception to withdraw, the `id` of a row of exception_list.', zod: z.string().max(INPUT_LIMITS.id) },
            until: { type: 'string', description: 'exception_set: when the exception ends, ISO. Absent: until it is withdrawn.' },
            limit: { type: 'number', description: 'audit, exception_list: at most this many rows, default 200. explorer: items per page, default 50, at most 200.', zod: z.number().int().min(1).max(1000) },
            pending: { type: 'boolean', description: 'explorer: only the items where a suggestion waits for a person.' },
            cursor: { type: 'string', description: 'explorer: the `next` value of the previous page.' },
            mode: { type: 'string', enum: ['off', 'owner', 'all'], description: "switch_set: the node's switch. off: nothing is classified; owner: each owner decides for their own content; all: on for every owner." },
            kind: { type: 'string', enum: [...CLASSIFICATION_KINDS], description: 'get, set, review: what is classified. Default memory. Content: memory, file, row. A container: organism (organism_id), workspace (organism_id and ws), board (board_id), app (app). explorer: only this kind. exception_set: memory, file or row; a container only with exception_action audience.' },
            key: { type: 'string', description: 'get, set, review: the memory key (an organism workspace key included) or the stored file key. A row from explorer: its `key` with organism_id, in place of ws, space and row_id.' },
            organism_id: { type: 'string', description: 'A row, an organism or a workspace: the organism. policy_get, policy_set, policy_review, audit, explorer, exception_list at level organism: the organism.' },
            ws: { type: 'string', description: 'A row or a workspace: the workspace id.' },
            board_id: { type: 'string', description: 'get, set, review, exception_set with kind board: the board id.' },
            app: { type: 'string', description: 'get, set, review, exception_set with kind app: the filename of your hosted app or the name of your ecosystem app.' },
            space: { type: 'string', description: 'A row: its row space, by name or namespace.' },
            row_id: { type: 'string', description: 'A row: its id. get, set, review without it: the whole row space, whose classification every row takes that has none of its own; the organism\'s creator or an admin sets it.' },
            owner: { type: 'string', description: 'get, set, review: the identity that holds the key when it is one of your agents or apps (a memory key or a stored file). Absent: your own.' },
            label: { type: 'string', description: 'set: the label id, from policy_get. explorer: only items with this label.' },
            justification: { type: 'string', description: 'set: why the content is less sensitive, when lowering from a label that needs a reason.' },
            human_said: { type: 'string', description: "The person's own words, verbatim, when you relay their instruction. Never your own summary." },
            confidence: { type: 'number', description: 'set: how sure you are, 0 to 1, when the label is your own judgement.', zod: z.number().min(0).max(1) },
            reason: { type: 'string', description: 'set: why you chose the label, when it is your own judgement. exception_set: why the item may go out despite its classification.' },
            decision: { type: 'string', enum: ['accept', 'reject'], description: 'review: the decision on the waiting suggestion. policy_review: the decision on the waiting change of the level.' },
            level: { type: 'string', enum: ['node', 'owner', 'organism'], description: 'policy_get, policy_set, policy_review, audit, exception_list: which level. Default owner. explorer: owner or organism. switch_set: node, the only one.' },
            pack: { type: 'string', enum: ['tl', 'eu', 'nato'], description: 'pack_set: which label pack. tl: the Finnish security classes; eu: the EU classes (EUCI); nato: the NATO classes.' },
            on: { type: 'boolean', description: 'pack_set: true switches the pack on, false switches it off.' },
            up_to: { type: 'string', description: 'pack_set: the highest class to switch on, e.g. tl-iii, eu-confidential or nato-confidential. Default: the highest that is not a top class.' },
            acknowledge_not_accredited: { type: 'boolean', description: 'pack_set: true when the operator acknowledged that this node is not an accredited system; needed for a top class.' },
            policy: { type: 'object', description: 'policy_set: the WHOLE level as policy_get returned it in `stored`, changed. It replaces the level. A label: { id, name: { fi, en, es }, rank 0-999, color, description, aiVisibility hidden|warning|allowed, audit, mayLeaveOrganism, lowerNeedsJustification, audience: { roles, groups, people }, maxAudience public|link|signed-in|organism|private or null for no cap, externalAi allowed|refused }. A rule: { id, name, kind keyword|regex|classifier, pattern, flags, minLabel, enabled, appliesTo: { kinds, organismId, ws, keyPrefix } }. An owner or organism level also has enabled, which turns classification on for its content when the node lets each owner decide.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
