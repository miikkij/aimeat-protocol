/**
 * @file src/routes/portal-api.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Small JSON API carried over from the removed SSR portal. Currently exposes
 *   POST /v1/portal/try-memory — an authenticated append to a public "board" memory key that keeps only
 *   the last 20 messages with a 72h TTL, used by the try-it demo surface.
 *
 *   A BOARD IS A MEMORY RECORD, and the post is written through the shared memory write
 *   (services/memory/write.ts), so what decides a public record written with POST /v1/memory decides
 *   this one too: the publish gate, the signed-in-only level, the label's audience cap, the archived
 *   mark, the ceilings and the AI statement. A stored record that is not a board is left as it is.
 *   A visitor without an account posts too: the shared writer lets the anonymous identity write a
 *   `board.` key from this route only, and nobody is asked, because that identity has no owner to ask.
 *
 * @structure
 *   - portalApiRouter(config, storage): builds the Express router
 *   - POST /v1/portal/try-memory: validate text (<=280 chars) + boardKey, append message, cap at 20, write back
 *   - messagesOf(stored): the messages of a stored board, or null for a record that is no board
 *
 * @version-history
 *   v1.2.0 — 2026-12-26 — The post goes through writeMemoryRecord with the publish gate, and a stored
 *     record that is private, shared with some people only, or holds no messages is answered 409
 *     NOT_A_PUBLIC_BOARD and not changed (security review portion 64, F-6a14dc1661).
 *   v1.1.0 — 2026-10-19 — The append is written on the board's version (updateRecord)
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { MemoryRecord, Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { callerOf } from '../middleware/caller.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity, isForeignPrincipal } from '../utils/gaii.js';
import { isAnonymousGaii } from '../utils/visibility-words.js';
import { writeMemoryRecord } from '../services/memory/write.js';
import { casPause } from '../services/record-cas.js';

interface BoardMessage { msg: string; t: string }

/** How many messages a board keeps, and for how long after the last post. */
const BOARD_MESSAGES = 20;
const BOARD_TTL_HOURS = 72;

/** How many times a post is written again when another one landed first. */
const POST_ATTEMPTS = 60;

/**
 * The messages of a stored board: a record with a `messages` list that anyone, or every signed-in
 * account, may read already ('members' is the level a board has on a node that shows its content to its
 * own accounts only). Null for any other record.
 */
function messagesOf(stored: MemoryRecord): BoardMessage[] | null {
  if (stored.visibility !== 'public' && stored.visibility !== 'members') return null;
  const messages = (stored.value as { messages?: unknown } | null)?.messages;
  return Array.isArray(messages) ? messages as BoardMessage[] : null;
}

/**
 * Portal API — JSON endpoints extracted from the former SSR portal.
 * Currently contains only POST /v1/portal/try-memory (anonymous memory save).
 */
export function portalApiRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  router.post('/v1/portal/try-memory', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const text = req.body?.text;
    if (!text || typeof text !== 'string' || text.length > 280) {
      res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'Text required (max 280 chars)'));
      return;
    }

    const auth = req.auth!;
    const gaii = resolveIdentity(auth, config.nodeId);
    const rawKey = req.body?.boardKey;
    const boardKey = (typeof rawKey === 'string' && /^board\.[a-z][a-z0-9._-]{0,60}$/.test(rawKey))
      ? rawKey
      : 'board.public';

    // Append the new message and keep the last 20, on the version that was read: a message another post
    // appended meanwhile stays, and this one is tried again on top of it.
    const message: BoardMessage = { msg: text, t: new Date().toISOString() };
    for (let attempt = 1; ; attempt++) {
      const stored = await storage.getMemory(gaii, boardKey);
      const before = stored ? messagesOf(stored) : [];
      if (!before) {
        res.status(409).json(error(config.nodeId, 'NOT_A_PUBLIC_BOARD',
          `The record "${boardKey}" is not a public board, so nothing was posted and the record is unchanged. Post to another board name, or make this one a public record with a "messages" list first.`));
        return;
      }
      const messages = [...before, message].slice(-BOARD_MESSAGES);
      const written = await writeMemoryRecord({
        storage, config, fromAgent: callerOf(req, config.nodeId, storage).kind === 'agent', ownerName: auth.owner,
      }, {
        principal: gaii, targetGaii: gaii, scopes: auth.scopes ?? [], roles: auth.roles,
        federated: isForeignPrincipal(auth), ...(auth.app ? { app: auth.app } : {}),
      }, {
        key: boardKey,
        // Whatever else a stored board says about itself stays: its level, its tags, its lifetime.
        value: { ...(stored?.value as Record<string, unknown> | undefined), messages },
        visibility: stored?.visibility ?? 'public',
        tags: stored?.tags ?? ['board'],
        ttlHours: stored ? stored.ttlHours : BOARD_TTL_HOURS,
        expectedVersion: stored?.version ?? 0,
        gatePublic: !isAnonymousGaii(gaii),
        pipeline: 'portal.try-memory',
      });
      if (!written.ok) {
        if (written.code === 'VERSION_CONFLICT' && attempt < POST_ATTEMPTS) {
          await casPause(attempt - 1);
          continue;
        }
        res.status(written.status).json(error(config.nodeId, written.code, written.message, written.status, written.details));
        return;
      }
      // 202 when the post waits for the owner: a new board is stored private until then, and a board
      // that is public already stays as it is.
      res.status(written.publishRequest ? 202 : 200).json(success(config.nodeId, {
        posted: !written.publishRequest,
        count: written.held ? before.length : messages.length,
        ...(written.publishRequest ? { publish_request: written.publishRequest } : {}),
        ...(written.warnings.length ? { warnings: written.warnings } : {}),
      }));
      return;
    }
  });

  return router;
}
