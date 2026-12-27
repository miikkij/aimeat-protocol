/**
 * @file src/tool-catalog/definitions/privacy-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_privacy_proof (NextGen 2026-12 feature 2): where the person's data is and which
 *   AI services processed it, and the node-signed proof of that for their customer. On all three
 *   surfaces: the node's MCP endpoint (src/mcp/privacy-proof.ts), the connector MCP and the CLI
 *   dispatch (src/tool-dispatch/tool-call-defs-privacy-proof.ts), the last two over
 *   /v1/privacy-proof (routes/owners/privacy-proof.ts).
 *
 *   WHY A TOOL OF ITS OWN. A proof needs the node's signature, which a memory write cannot make,
 *   and no existing tool of a person makes a node-signed record: aimeat_compliance_snapshot is the
 *   operator's unsigned shelf of reports, aimeat_docsign_* signs with a person's own key, and
 *   aimeat_exposure_report and aimeat_usage_report only read.
 * @structure privacyProofTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-27 — The description says that the name stays public after the account is deleted (security
 *     review portion 72, item 7).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.1 — 2026-12-06 — The REST route's file is named at its new path (routes/owners/privacy-proof.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const privacyProofTools = [
    {
        name: 'aimeat_privacy_proof',
        description: 'Where the person\'s data is kept on this server and which AI services processed it, and a signed one-page proof of that for their customer. Use it when the person asks where their data is, which AI service or which region handled it, or wants something to show a customer about how their data was handled. action "preview" answers `facts` for a period (`from` and `to` as YYYY-MM-DD; without them the last 30 days) and `document`: the sentences a proof of that period says, in `lang` (en, fi or es). Read those sentences to the person as they are. action "make" signs a proof of a past period in the name the person gives (`in_name_of`: their company or their own name; the proof says the server did not check the name) and answers `url`, the address the person gives their customer: it opens a page with the proof and whether the signature holds. Ask the person for the period and the name before you make one, and tell them that the name stays public at that address, also after the account is deleted. A proof never changes; a new period needs a new proof. action "list" names the proofs the person made, newest first, each with its `url`. action "read" with `id` answers one of them with its `document` and `verified`. The facts are totals only: where records and files are kept, the AI services by region with the number of calls, and the calls in which the server gave stored content classified confidential or higher to a model outside its own machine. No content, no customer names, no keys. Region `eu` is the EU address of OpenRouter (it processes in the EU or the EEA, the United Kingdom or Switzerland); `none` means the service\'s address names no region. A proof states what was in a past period: never tell the person that it guarantees or certifies anything. Reading needs wallet:read. Making a proof is for the person in their own session, or an agent of theirs that holds memory:write-reserved; another caller is refused (SCOPE_DENIED).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not readOnly: action "make" adds a signed record. Not destructive: it only ever adds one, and
        // nothing a proof says can be changed afterwards. Not idempotent: a second "make" is a second proof.
        annotations: { title: 'Privacy Proof', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // The word the read routes ask (GET /v1/privacy-proof/facts). The handler asks for
        // memory:write-reserved when the action is "make", as POST /v1/privacy-proof does.
        scope: 'wallet:read',
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', required: true, enum: ['preview', 'make', 'list', 'read'], description: 'What to do. Start with "preview".' },
            from: { type: 'string', description: 'For "preview" and "make": the first day of the period, YYYY-MM-DD (UTC). Required for "make".' },
            to: { type: 'string', description: 'For "preview" and "make": the last day of the period, YYYY-MM-DD (UTC), today at the latest. Required for "make".' },
            in_name_of: { type: 'string', description: 'For "make": the name the proof is shown under, the person\'s company or their own name. At most 120 characters. With "preview" the document shows the name as the proof will.' },
            id: { type: 'string', description: 'For "read": the proof\'s id, from "list" or "make".' },
            lang: { type: 'string', enum: ['en', 'fi', 'es'], description: 'The language of `document`. Default: English.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
