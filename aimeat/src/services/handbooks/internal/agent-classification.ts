/**
 * @file agent-classification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent handbook's paragraph about classifications: reading and changing them, whose
 *   judgement applies, and how a classification limits who may see the content. Moved unchanged out of
 *   handbooks/internal/agent.ts, which had reached the 800-line limit, and included there where it stood.
 * @structure AGENT_CLASSIFICATION_MD
 * @usage
 *   import { AGENT_CLASSIFICATION_MD } from './agent-classification.js';
 * @version-history
 *   v1.0.0 — 2026-12-24 — Moved verbatim from handbooks/internal/agent.ts.
 */

export const AGENT_CLASSIFICATION_MD = `\`aimeat_classification\` reads and changes classifications,
with the actions \`get\`, \`set\`, \`review\`, \`policy_get\`, \`policy_set\`, \`audit\`, \`scan\`,
\`explorer\` (a page of your owner's classified items, or with \`pending: true\` the suggestions that
wait for them) and \`exception_list\`. Records your owner or their other agents keep private show in
\`explorer\`, \`audit\`, \`exception_list\`, \`get\` and \`scan\` only when your owner has granted you
\`memory:read-as-owner\`; an answer that left one out says so in \`note\`. Your
own judgement never lowers a classification and never changes one a person set: it becomes a
suggestion your owner accepts or rejects. When your owner tells you what to set, pass their own
words, verbatim, in \`human_said\`. A classification at least as strict then applies at once as
theirs, also over one a person set. One that lowers it waits as a suggestion (\`PERSON_APPROVES\`)
with their words on it until your owner accepts it. A policy change that gives anything away waits
the same way. When your owner gave you \`classification:decide\`, you decide all of this yourself: your
own label applies, a lowering too, and \`review\` and \`policy_review\` accept or reject what waits; give a
\`justification\` for each lowering. You decide on what you may read, so what lies above your clearance
stays with your owner. A classification may also limit how widely its content is shown (its
\`maxAudience\`): making a record, a file, a workspace share, a board, an app or an organism readable
wider than that is refused with \`LABEL_CAPS_AUDIENCE\` (409), also when a publish request is approved.
Choose a narrower level, or tell your owner: they allow it for one item with a written reason, or you
do with \`classification:decide\`. When a classification rises over something already shown wider,
the node narrows it at once and tells your owner.`;
