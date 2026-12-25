/**
 * @file src/tool-catalog/definitions/account-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog entry of aimeat_account_delete: what deleting the account would do, and the
 *   page where the person does it. REST: routes/owners/erasure.ts; the rules: services/owner/
 *   erasure-preview.ts and erasure-confirmation.ts.
 * @structure accountDeleteTools — the one definition
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const accountDeleteTools = [
  {
    name: 'aimeat_account_delete',
    description: 'When the person says they want to delete their account or leave this server: what the deletion would do, and the page where they do it. This call deletes nothing. '
      + 'The answer: `goes` (their records, files, agents and memberships, counted), `apps` (per app: deleted, left to the operator or handed to its organism, and why), `organisms_handed_on` (each organism only they own and who gets it; next_owner null means nobody can), `stays` (what they wrote into shared places, per place, and the rest that remains), `export` (their data export, null when they have none), `only_operator` (nobody would be left to run this server), `confirm` (what the page asks: `with` their password or a new sign-in, and a two-step code too when `two_step` is true) and `page`. '
      + 'Tell them all of it in their own words before you give them the address, offer the export first when they have no ready one (aimeat_account_export), and say that the deletion happens at once and nobody can undo it. '
      + 'They confirm on `page`, signed in themselves. Never ask for their password or a code in the chat, and do not send one if they write it. '
      + 'To try another choice for an app, aimeat_owner_erasure_plan. The same as GET /v1/owners/{name}/erasure.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Delete the account', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {},
  },
] as const satisfies readonly AimeatToolDefinition[];
