/**
 * @file src/tool-catalog/input-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Zod schemas that more than one catalog field uses, or that a field's exact schema
 *   names (secaudit 2026-10, M3). Each one was a constant in the node MCP file that registered the
 *   tool, written there and nowhere else; the catalog is now where a field's exact schema lives, so
 *   they moved here unchanged, without the `.describe()` the catalog field now carries.
 * @structure flexibleBoolean · memoryLifetimeInput · partsSchema · LinkSchema · itemShape · MAX_WAIT_SECONDS ·
 *   questionsSchema · boardRulesInput · organismAudienceInput · wsGrantShape · tokenMap
 * @usage import { flexibleBoolean } from '../input-schemas.js';  owner_scope: { …, zod: flexibleBoolean }
 * @version-history
 *   2027-01-02 — A board's rules take toll_morsels; post_cost is the old name until 5.2.0.
 *   v1.8.0 — 2026-12-26 — memoryLifetimeInput: aimeat_memory_write's ttl_hours (security review U8, C3 and C4).
 *   v1.7.0 — 2026-12-25 — itemShape takes the price the buyer read (security review portion 56).
 *   v1.6.0 — 2026-11-27 — itemShape takes kind `membership`: one period of a role an app's owner sells.
 *   v1.5.0 — 2026-10-31 — itemShape takes kind `package-account`, a package its author sells to accounts.
 *   v1.4.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.3.0 — 2026-10-18 — itemShape takes kind `subscription` (Comicland v3 A-5).
 *   v1.2.0 — 2026-10-17 — organismAudienceInput: the `organism:<id>` level a board or a skill may take
 *     (plan doc-mvcn6c7e4e5q, V3.5 and V3.9).
 *   v1.1.0 — 2026-10-11 — A checkout item may be of kind `pacing-pack` (pacing capacity bought with money).
 *   v1.0.0 — 2026-10-05 — Moved from src/mcp/{schema-flags,agent-v2-messaging,agent-v2-tasks,contacts,
 *     commerce,agent-crew,decide,boards,organisms-name-invites,themes}.ts (secaudit 2026-10, M3).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../models/input-limits.js';
import { lifetimeFormProblem } from '../utils/memory-lifetime.js';

/**
 * A boolean flag that also accepts the strings "true" and "false".
 *
 * Deliberately NOT `z.coerce.boolean()`: that maps the string "false" to TRUE, because a non-empty
 * string is truthy. For a flag whose job is to redirect a write into someone else's namespace, that
 * is the wrong direction to be lenient in.
 */
export const flexibleBoolean = z.union([z.boolean(), z.enum(['true', 'false'])])
    .transform(v => v === true || v === 'true');

/**
 * A memory entry's `ttl_hours`: null for no end. A refusal says so in the memory service's own words
 * (utils/memory-lifetime.ts). The service asks the limit, because it sees the lifetime the record has.
 */
export const memoryLifetimeInput = z.number()
    .min(0, { error: issue => lifetimeFormProblem(issue.input) ?? undefined })
    .nullable();

/** An A2A parts array, as the v2 message and task tools declare it. The model layer behind the ops validates each part. */
export const partsSchema = z.array(z.record(z.string(), z.unknown()));

/** The link shape both MCP surfaces accept for a contact. */
export const LinkSchema = z.object({
    label: z.string().max(60).optional().describe('What to call this place.'),
    url: z.string().max(500).describe('http(s) address.'),
});

/** The items of a checkout session (src/commerce/session-service.ts). */
export const itemShape = z.array(z.object({
    kind: z.enum(['offer', 'app-tool', 'ext-call', 'package', 'package-account', 'pacing-pack', 'subscription', 'membership']).optional(),
    agent: z.string().max(300).optional(),
    offer_id: z.string().max(100).optional(),
    org: z.string().max(200).optional(),
    app: z.string().max(300).optional(),
    tool: z.string().max(100).optional(),
    input: z.record(z.string(), z.unknown()).optional(),
    quantity: z.number().int().positive().max(1000).optional(),
    expected_price: z.number().int().nonnegative().optional().describe('The price of one unit you read, in micro-units (1 EUR = 1000000). Another price now answers PRICE_CHANGED with both, and nothing opens.'),
    expected_currency: z.string().length(3).optional().describe('The currency you read it in: EUR or USD.'),
})).min(1).max(20);

/** The longest one aimeat_crew_try call waits for a trial before handing back a try_id to continue with. */
export const MAX_WAIT_SECONDS = 120;

/** aimeat_decide's questions: your ids to questions. */
export const questionsSchema = z.record(z.string(), z.object({
    type: z.enum(['noul', 'choice', 'score']),
    instructions: z.unknown(),
    criteria: z.unknown().optional(),
}));

/** The rule set an agent may send for a board. Strict, so a misspelled rule is refused instead of dropped. */
export const boardRulesInput = z.strictObject({
    posting: z.enum(['owner', 'members', 'anyone']).optional(),
    categories: z.array(z.string().max(INPUT_LIMITS.name)).optional(),
    default_ttl_hours: z.number().optional(),
    toll_morsels: z.number().optional().describe('The morsels of pacing one post on a public board takes.'),
    post_cost: z.number().optional().describe('The old name of toll_morsels. Send toll_morsels: node 5.2.0 refuses this one.'),
});

/**
 * `organism:<id>`: the active members of one organism, in the form services/audience.ts parseAudience
 * reads. Membership is decided by the service, not here.
 */
export const organismAudienceInput = z.string().regex(/^organism:[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).max(INPUT_LIMITS.id);

/** Per-workspace grants applied when an invitee joins an organism. */
export const wsGrantShape = z.array(z.object({
    ws: z.string().max(INPUT_LIMITS.id).describe('Workspace id'),
    role: z.enum(['viewer', 'contributor']).describe('viewer = read only; contributor = read + write'),
}));

/** A theme's token → colour map for one mode. */
export const tokenMap = z.record(z.string(), z.string().max(INPUT_LIMITS.line));
