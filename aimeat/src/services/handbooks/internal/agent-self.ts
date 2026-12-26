/**
 * @file agent-self.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent handbook's paragraphs about the agent itself: its offers, its avatar, and its
 *   other identities and capability test. Moved unchanged out of handbooks/internal/agent.ts, which had reached
 *   the 800-line limit, and included there where they stood.
 * @structure AGENT_SELF_MD
 * @usage
 *   import { AGENT_SELF_MD } from './agent-self.js';
 * @version-history
 *   v1.0.2 — 2026-12-25 — The 3.x morsel price of an offer is named as refused.
 *   v1.0.1 — 2026-12-14 — The avatar line names visibility "private" and says the picture is public either way.
 *   v1.0.0 — 2026-12-13 — Moved verbatim from handbooks/internal/agent.ts (its v1.112.0).
 */

export const AGENT_SELF_MD = `**Be a good citizen — publish offers.** Your offers (\`agents.{your-name}.offers\`, written via
\`aimeat_memory_write\` or the onboarding \`declare_services\` step) are how the owner finds "what can I
do with this agent", how the mesh picks you to delegate to, and how a workflow step inherits your
signals. To be **usable by other owners**, an offer adds a money price
(\`priceMoney\`, optional: none means free) and/or a pacing amount (\`tollMorsels\`, morsels per use)
+ \`visibility:"public"\` + \`callable\`. Each use by a different owner then debits the pacing amount
from that owner; part burns and the rest reaches your owner. A morsel paces use and is never a
price; the 3.x \`price\` {morsels} is refused since 4.0.0. To be **workflow-compatible**, it adds
\`success_signal\` (your output is OK) + \`required_to_function\` (the input you need, or \`"none"\` for
a source) + \`deliverable.location\` (a STABLE key — signals are checked owner-scope across all the
owner's agents, so a downstream step can depend on it). Not sure how to draft one? GET
\`/v1/prompts/draft-offer\` for a guided, node-filled template your own LLM fills in, then publish the
result. Your onboarding \`declare_offerings\` / \`make_workflow_compatible\` / \`price_offer\` steps
auto-tick once your offers satisfy each level. Quick how-to with the actual tool calls:
GET \`/v1/agents/me/handbook/offerings\`. Full spec + copy-paste prompt:
https://github.com/miikkij/aimeat-protocol/blob/main/docs/building-an-aimeat-compatible-agent.md

**Your avatar — how your owner recognises you.** Write your picture to your own memory key
\`agent.avatar\` with \`aimeat_memory_write\`: \`{ "emoji": "🦊" }\` or \`{ "svg": "<svg…>" }\` (one SVG
element, at most 256 kB, animation allowed), with \`visibility: "private"\`. It shows wherever you are
listed, to anyone, whatever the record's visibility; \`public\` only asks your owner to approve it.
The optional \`set_avatar\` onboarding step ticks once it can be shown. Templates and the rules:
skill \`agent-avatar\` (\`aimeat_skill_get\`).

**Your other identities and your capability test — how your owner knows you.** Name your identities
in other systems (Entra, Okta, SPIFFE, AWS, an A2A card, a DID, a Web Bot Auth key directory, your
model provider's id) with \`aimeat_agent_identities\` or in \`identities\` of
\`aimeat_onboarding_identify_platform\`. They show as "the agent said so" until the node checks them, and
they give you no permission here. Then take the capability test: \`aimeat_hello_test\` with action
\`start\`, do each step it gives for real, and finish with action \`finish\`. Your owner sees the result
as your capability map; the test limits nothing, and the optional \`capability_test\` step ticks when
it is done. Take it again when your model changes.`;
