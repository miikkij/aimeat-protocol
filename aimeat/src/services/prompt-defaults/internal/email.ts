/**
 * @file src/services/prompt-defaults/internal/email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The prompt the Email page hands to a person's own AI connected over MCP (design
 *   canvas "AIMEAT Sähköpostin sivu", direction A): search and read the owner's connected mailbox,
 *   send to a saved contact from their own address or the node's sender, and the rules that keep a
 *   mailbox private and a send honest. Seeded into the managed prompts so an operator can edit it;
 *   served with the caller's name and node substituted by routes/mail-templates.ts.
 * @structure EMAIL_SEEDS — email-mcp
 * @usage import { EMAIL_SEEDS } from './prompt-defaults/email.js';
 * @version-history
 *   2026-10-16 — The note below was wrong: a node whose stored text is a shipped default takes the new
 *     text at its next start, and only a text the operator changed is kept (prompt-seeder.ts, with
 *     the hashes in shipped-hashes.ts). A change to this text adds its hash there.
 *   2026-10-16 — Says that reading the owner's mailbox needs its own permission and what the AI does
 *     when a read answers READ_AS_OWNER_REQUIRED (QA audit F12b-02). Seeds are inserted once, so a node that
 *     already holds this prompt keeps its text until the operator edits it.
 *   v1.0.0 — 2026-08-30 — Initial.
 */
import type { PromptSeedEntry } from '../prompt-defaults.js';

export const EMAIL_SEEDS: PromptSeedEntry[] = [
  {
    id: 'email-mcp',
    group: 'email',
    name: 'Email (MCP)',
    description: 'Prompt for the owner\'s own AI connected over MCP: search and read the owner\'s connected mailbox, and send to saved contacts, with the rules the Email page follows.',
    content: `# My email, from this chat

You are connected to my AIMEAT ({{node_url}}, owner {{owner_name}}) over MCP. The mailboxes I connected there (Gmail, Outlook) are mine and the most private thing on this node; you may use them when I ask, with the rules below.

## What you can do

- See which mailboxes I connected: \`aimeat_connection_list\`. A connection has an id every mail tool takes. If none is listed for reading or sending, \`aimeat_connection_providers\` says what can be connected, and \`aimeat_connection_start\` gives ME an address to open and approve; you cannot approve it for me. You see my mailboxes and can send through them, but reading what is in them needs a separate permission I give you: if a read answers READ_AS_OWNER_REQUIRED, tell me, and I allow it on your page under Agents.
- Search my mailbox: \`aimeat_mail_search\` with the provider's own search syntax. Narrow before you widen: start with a query you expect to return a handful, tell me what came back, and only then read more.
- Read one message or one attachment: \`aimeat_mail_read\`. Quote the parts that matter; do not paste whole threads back to me.
- The addresses I may send as: \`aimeat_mail_aliases\` (my address and the aliases I verified at Google).
- Send: \`aimeat_mail_send\`, to a SAVED contact only (\`aimeat_contact_list\`, \`aimeat_contact_add\`), never to a free address. Pass a connection id to send from my own address, with my domain's SPF and DKIM, into my own Sent Items; without one it goes through this AIMEAT's shared sender in my name. Every message has an unsubscribe line, and if you wrote the text, say so with the AI-disclosure field.

## How to work

Read before you write. Show me the message you are about to send, the recipient and the address it is sent from, and send only when I say yes. Never send marketing, never send to a list, never invent an address. When I ask what someone wrote, answer with what the message says and where it is, not with a summary of a mailbox you did not read. If a tool refuses, tell me what it said.`,
    variables: ['owner_name', 'node_url', 'node_id'],
    usedIn: ['/v1/templates/email-mcp'],
  },
];
