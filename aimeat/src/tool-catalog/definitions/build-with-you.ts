/**
 * @file build-with-you.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for "build it with you" ("Rakennamme kanssasi"): the place's one build
 *   request, sent and read by the owner's AI in conversation (aimeat_build_request_submit,
 *   aimeat_build_request_status), and the place's trail (aimeat_trail_list). The operations are in
 *   services/builder/with-you.ts and services/activity/place-trail.ts; REST: routes/build-with-you.ts.
 * @structure buildWithYouTools — the three definitions
 * @usage imported by catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.5.0 — 2026-12-05 — aimeat_trail_list takes export, reach, organism_id and lang: the approvals
 *     package of the account or of an organism (services/owner-export/approvals-export-ops.ts).
 *   v1.4.0 — 2026-12-02 — With a build code the submit keeps the request with the code for the operator,
 *     and the person connects nothing else; BUILD_CONNECT_FIRST is gone (Solo walk B5).
 *   v1.3.1 — 2026-12-02 — aimeat_build_request_submit says that on a store place the request is the buyer's
 *     and another account is refused NOT_THE_BUYER.
 *   v1.3.0 — 2026-11-26 — aimeat_trail_list takes actor, app and summary, and says it is the node's own record.
 *   v1.2.1 — 2026-11-01 — aimeat_build_request_submit takes the four fields flat or under `spec`, the
 *     shape the status's `send` shows; the test lane's chat sent them nested and was refused before the call.
 *   v1.2.0 — 2026-11-01 — With a build code aimeat_build_request_submit sends the request itself, with the
 *     person's own account through the server they attached (BUILD_CONNECT_FIRST, BUILD_SEND_FAILED).
 *   v1.1.0 — 2026-11-01 — buildCode and `send` on the status: the request goes with the person's own
 *     aimeat.io account; the place's own submit is refused where a build code is set.
 *   v1.0.0 — 2026-11-01 — Initial ("Rakennamme kanssasi"; Jouni, 1.11 16.22).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const buildWithYouTools = [
  {
    name: 'aimeat_build_request_submit',
    description: 'Send this place\'s one build request: the first thing the person wants built WITH the operator\'s builders, one agent or one small app (bigger work is a separate paid service). FILL IT IN WITH THE PERSON FIRST, in their words: what to build, who it is for, what it is used for, and when it is ready (a sentence the person can check). Read aimeat_build_request_status before you offer it: it says whether the offer is open and whether a request was already sent. One request per place; a second one is refused. On a place the store sold it is the buyer\'s: a person the buyer invited is refused NOT_THE_BUYER, so tell them the person who bought this AIMEAT sends it. The request waits on the place until the operator takes it to their build queue, usually within minutes, and its status then shows the queue\'s state and place in line. Never promise a time. ON A PLACE WITH A BUILD CODE (aimeat_build_request_status answers buildCode) this one call is all it takes: the request is kept with the code until the operator takes it to the queue, and the person connects nothing else. Only when the person already attached a server for the builders\' node is it sent at once with their own account there; then BUILD_SEND_FAILED means that node did not take it, nothing was stored, and it can be sent again.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Build request: send', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scope: 'memory:write',
    surfaces: ['agent'],
    input: {
      what: { type: 'string', description: 'What to build, in the person\'s words. Needed, here or in `spec`.' },
      forWhom: { type: 'string', description: 'Who it is for. Needed, here or in `spec`.' },
      use: { type: 'string', description: 'What it is used for: the work it does for them. Needed, here or in `spec`.' },
      readyWhen: { type: 'string', description: 'When it is ready, as a sentence the person can check. Needed, here or in `spec`.' },
      spec: { type: 'object', description: 'The same four fields as one object { what, forWhom, use, readyWhen }, the shape the status answer\'s `send` shows; a field given at the top level wins.' },
      lang: { type: 'string', enum: ['en', 'fi', 'es'], description: 'The language the builders answer in; omit it for the person\'s own.' },
      email: { type: 'string', description: 'Where the builders write, when the person gave an address for it; omit it for the one in their notification settings.' },
    },
  },
  {
    name: 'aimeat_build_request_status',
    description: 'Read this place\'s build request: whether the offer is open (offer.available, and offer.reason: off when the place has no build queue, not-yet before an AI or the chat has been used, used when the request was sent), and the request as it stands: state (waiting-for-operator until the operator takes it to the queue, then queued, building, invited, done or declined), position and queueLength (no time estimate exists, so never give one), and, once the builders invited the person, the organism they work in (organism.name, organism.url) and the address the invitation went to (inviteEmail). Tell the person what it means in their words, and what happens next. buildCode is the store\'s code for this place\'s one request (RK-XXXX-XXXX-XXXX). On such a place, send the request with aimeat_build_request_submit, which keeps it with the code for the operator to take to the queue; `send` only describes the queue\'s own tool (the node\'s MCP address `send.mcp`, the tool and its arguments), for an AI of the person\'s that is connected to the builders\' node itself.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Build request: status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {},
  },
  {
    name: 'aimeat_trail_list',
    description: 'What has been done on this account, as the node itself recorded it, newest first: each entry says when (at), who (actorName, and actorKind: person, ai for the person\'s AI over MCP or in the chat, agent, app, operator), what (action, and code: the MCP tool or the REST route), to what (target), how long it took (ms) and, when it failed, why (reason). readOnly marks a call that only read. Use it to answer "what did you do", "what has my agent done today" or "who changed this": it is the record the node keeps, not what an agent reported about itself. actor (an agent\'s name, or "me") and app (an app\'s filename) narrow it to one; summary: true answers the calls, refusals, errors, times, and the tools and reasons seen most over the window (default the last 24 hours) instead of the entries. since (ISO time) and limit (default 100, at most 500) narrow it; next is the before value for the following page. THE APPROVALS EXPORT: with `export` this tool answers no entries; it makes the file an auditor asks for, one ZIP of CSV files that shows where a person approved or declined an agent\'s act: who, when, the verdict and on what ground, never the content of what was approved (reviews of AI decisions, approvals decided in organisms, a team\'s approval gate, the organism decision log with its archived rows, answers to workflow questions, and the approval acts of this trail). export "start" queues it (it needs memory:write, or organism:write for an organism), "status" reads its state, "cancel" stops or removes it. reach "own" (default) is what this account decided; reach "organism" with organism_id is everything decided in one organism, for its owner or an admin. since and before narrow the rows\' time. The export holds at most the node\'s row limit (limit names a smaller one): when it is reached the state says so in limit_reached and gives next.to, the `before` to ask the rest with. The node signs the export\'s checksum; the state gives checksum.sha256 and checksum.verify_url, which anyone can open to check it. The download link goes to the person only, signed in, never to you: tell them the export is ready.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    // Not read-only since 2026-12-05: export "start" queues a file and "cancel" removes one.
    annotations: { title: 'Trail: what was done', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {
      since: { type: 'string', description: 'Only entries at or after this ISO time.' },
      before: { type: 'string', description: 'Only entries before this ISO time: the `next` of the page before.' },
      limit: { type: 'number', description: 'How many entries, 1 to 500 (default 100).' },
      actor: { type: 'string', description: 'Only what one identity of this account did: an agent\'s name (or its full name#owner@node), or "me" for the account itself.' },
      app: { type: 'string', description: 'Only what was done through or to one app of this account: its filename.' },
      summary: { type: 'boolean', description: 'true: answer the summary of the window (default the last 24 hours) instead of the entries.' },
      export: { type: 'string', enum: ['start', 'status', 'cancel'], description: 'The approvals export instead of the entries: start queues it, status reads its state, cancel stops it or removes a finished one. With start, since and before are the rows\' time span and limit is the most rows it holds.' },
      reach: { type: 'string', enum: ['own', 'organism'], description: 'With export: "own" (default) is what this account decided; "organism" is everything decided in the organism organism_id names.' },
      organism_id: { type: 'string', description: 'With export and reach "organism": the organism. Its owner or an admin gets the export.' },
      lang: { type: 'string', enum: ['en', 'fi', 'es'], description: 'With export start: the language of the export\'s summary (default en).' },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
