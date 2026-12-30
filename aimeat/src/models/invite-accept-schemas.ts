/**
 * @file src/models/invite-accept-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The zod shape of the body of POST /v1/invitations/:token/accept (routes/invite-accept.ts), a
 *   public route: every text is bounded before the handler reads it, the password before it is hashed. A
 *   signed-in person sends no body. What a new account needs, and the code or the password it is made with,
 *   is the handler's own question, which answers with the sentence the page shows.
 * @structure InviteAcceptSchema
 * @usage router.post('/v1/invitations/:token/accept', ..., validateBody(InviteAcceptSchema, config.nodeId), handler)
 * @version-history
 *   v1.0.1 — 2026-12-30 — display_name is shownName (security review portion 98).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 37).
 */
import { z } from 'zod';
import { INPUT_LIMITS, shownName } from './input-limits.js';

export const InviteAcceptSchema = z.object({
    username: z.string().max(INPUT_LIMITS.id).nullish(),
    display_name: shownName(INPUT_LIMITS.name).nullish(),
    password: z.string().max(256).nullish(),
    code: z.string().max(64).nullish(),
    request_code: z.boolean().nullish(),
    locale: z.string().max(64).nullish(),
}).nullish();
