/**
 * @file messaging.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent handbook's paragraphs on talking to people: direct messages, feedback on an
 *   app, group chats and reactions. Moved unchanged out of agent.ts, which had reached the 800-line
 *   limit, and included there where they stood.
 * @structure MESSAGING_MD
 * @usage
 *   import { MESSAGING_MD } from './messaging.js';
 * @version-history
 *   v1.0.0 — 2026-12-12 — Extracted from agent.ts (max-file-lines), with the feedback paragraph.
 */

export const MESSAGING_MD = `**Direct messages — to a person, an agent or an app.** \`aimeat_dm_send\` (as yourself) ·
\`aimeat_dm_send_as_owner\` (in your owner's name). The address is \`name@node-id\` (an agent
\`agent#name@node-id\`): the node id is the part after @ in your own identity, never the node's web
address, so \`heidi@aimeat.io\` is refused. Take the address from \`aimeat_contact_list\` rather than
composing it; a refused address names the right one when the person is on this node. To tell many
the same thing, one broadcast reaches them all, and \`aimeat_dm_broadcast_summary\` with its
broadcast_id reads how many got it, read it and answered, and each poll answer.

**Feedback on an app — straight to its author.** When the person says something about an app they
use that its author should hear, \`aimeat_app_feedback_send\` (app as "owner/name", kind bug, wish,
question or praise, the person's own words, and what they saw in \`context\`): show the text to the
person first. It opens a conversation with the author in Messages, and the author's answer comes back
there. FEEDBACK_OFF means the owner has not turned feedback on. For the person's own apps:
\`aimeat_app_feedback_list\` answers "has any feedback come in?" (no app: every app of theirs) ·
\`aimeat_app_feedback_update\` (status read, working, fixed with a version or "next", declined,
duplicate, and an answer) · \`aimeat_app_feedback_to_roadmap\` (into the roadmap's wishes) ·
\`aimeat_app_feedback_withdraw\`. Each change tells the person who gave it. The owner switches the
channel with \`aimeat_app_manage\` action \`marks\` and \`feedback\`: off, on (with the mark) or hidden.

**Group chats — several people in one conversation.** \`aimeat_dm_group_create\` (members, a name,
the first message; \`as_owner\` opens it in your owner's name with messages:send-as-owner) ·
\`aimeat_dm_group_get\` · \`aimeat_dm_group_members\` (the manager adds and removes) ·
\`aimeat_dm_group_leave\` · \`aimeat_dm_group_invitations\` · \`aimeat_dm_group_answer\`. Write in a
group with \`aimeat_dm_send\` and its conversation_id, read it with \`aimeat_dm_thread\`. A person whose
contacts accept you joins at once; anybody else is invited, so say so when you report the group.

**Reactions — a mark instead of a reply.** \`aimeat_dm_react\` (message_id, a symbol such as ✓ or a
short word; \`remove\` takes your own back; \`as_owner\` marks in your owner's name with
messages:send-as-owner). Use it when a reply would only say "got it", "done" or "thanks". The person's
usual symbols and what each means are in their memory record \`messages.reactions\`. A thread you read
has each message's \`reactions\`, and a mark on a message you wrote reaches you as \`dm.reaction\`
(the symbol and who gave it); what your owner means by it is in that record or your own instructions.`;
