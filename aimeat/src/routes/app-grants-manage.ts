/**
 * @file app-grants-manage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's side of an app grant once it exists: list the keys the apps hold, narrow
 *   one, cap what one may spend, and revoke one. Extracted by pure move from routes/app-grants.ts on
 *   2026-09-05 when the narrowing door would have taken that file past 800 lines; the issuing half
 *   (authorize, consent, code, token, the silent bridge) stays there and this file changes nothing
 *   about it.
 *
 *   NARROWING NEVER WIDENS. PATCH /v1/app-grants/:grantId takes the scopes the owner wants the app
 *   to keep, and refuses anything the grant does not already hold: the consent screen is the only
 *   door that ADDS a word, because it is the only place the app's own ask is on the screen. The
 *   grant is stamped `scopesFixedAt` so the boot-time vocabulary migration leaves it alone; without
 *   the stamp the eight grandfathered words came back on the next restart, which made the page's
 *   "take this away" a lie told twice a day.
 *
 *   ONE WORD THE OWNER MAY ADD HERE, and only in person. Reading a connected mailbox took its own
 *   word on 2026-09-24 (connections:read-through), and the apps granted before then hold
 *   connections:use without it, deliberately: their owners approved them when the screen said
 *   "publish". POST /v1/app-grants/:grantId/read-through lets the owner, signed in themselves, add
 *   that one word to a grant that already holds connections:use, and DELETE takes it away. The word
 *   is recorded as the owner's own (`ownerAddedScopes`), so the narrowing to the app's declaration
 *   keeps it (services/app-record/grant-scopes.ts). Any other word still comes only from the consent screen.
 * @structure appGrantsManageRouter(config, storage): GET /v1/app-grants, PATCH /v1/app-grants/:grantId,
 *   POST|DELETE /v1/app-grants/:grantId/read-through, PATCH /v1/app-grants/:grantId/spend-cap,
 *   DELETE /v1/app-grants/:grantId
 * @usage app.use(appGrantsManageRouter(config, storage));
 * @version-history
 *   2026-12-26 — DELETE marks the grant as ended by its owner, so the owner's own app asks once at the
 *     next sign-in (services/app/own-app-consent.ts; Jouni, 2026-12-26).
 *   v1.5.0 — 2026-12-24 — Narrowing, and adding or taking read-through, write only over the words they
 *     read, so a sign-in or a refresh at the same moment does not bring a removed word back
 *     (security review portion 53, F-008447ee23).
 *   2026-12-22 — Revoking a grant removes the push devices the person registered for that app
 *     (security review portion 32, F-4b7742f766).
 *   v1.4.0 — 2026-12-14 — Narrowing a grant and taking read-through away apply to the app's live token
 *     at once (auth/effective-scopes.ts), so both answer applies_within_seconds: 0 (F-eae7806891).
 *     Adding read-through still waits for the app's next token.
 *   v1.3.0 — 2026-09-27 — GET /v1/app-grants: the owner, or an agent holding consent:manage
 *     (requireRoleOrScope), and never a federated visitor. The listing moved to
 *     services/app-grant-list.ts (listActiveAppGrants), same answer. Narrowing, the spend cap,
 *     read-through and DELETE stay owner-only.
 *   v1.2.0 — 2026-09-26 — POST and DELETE /v1/app-grants/:grantId/read-through, the owner's own door
 *     for reading mail; GET says which words the owner added by hand, and narrowing drops a word from
 *     that list together with the grant.
 *   v1.1.0 — 2026-09-05 — PATCH /v1/app-grants/:grantId: keep a subset of the scopes, stamp the grant
 *     as fixed by the owner. The Access page's "take this right away" door.
 *   v1.0.0 — 2026-09-05 — Extracted verbatim from routes/app-grants.ts v1.12.0 (max-file-lines).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { AppGrantRecord, Storage } from '../storage/interface.js';
import { requireAuth, requireRole, requireRoleOrScope, requireOwnerPrincipal } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { READ_THROUGH_SCOPE, heldOwnerAdded } from '../services/app-record/grant-scopes.js';
import { endAppGrant } from '../services/app-access/grant-end.js';
import { listActiveAppGrants } from '../services/app/grant-list.js';
import { changeAppGrant, type AppGrantDecision } from '../services/scope/list-swap.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { isForeignPrincipal, localAccountName } from '../utils/gaii.js';

/** Sends one decision's answer. */
type SendAnswer = (res: Response) => Response;

export function appGrantsManageRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** Why the read-through door is the owner's in person: letting an app read mail is consent. */
  const IN_PERSON = 'Letting an app read your mail is your own decision, so only you, signed in yourself, can make it here. '
    + 'An app asks for it on its own consent screen.';

  /** A decision that answers this error and writes nothing. */
  const refuse = (status: number, code: string, message: string): { stop: SendAnswer } =>
    ({ stop: res => res.status(status).json(error(config.nodeId, code, message)) });

  /**
   * One change of the words of the caller's own live grant. `decide` runs on the stored grant and the
   * write holds only over the words it read, so a sign-in, a refresh or a second change at the same
   * moment is read again and decided again (services/scope/list-swap.ts, F-008447ee23).
   */
  const changeOwnGrant = async (owner: string, grantId: string, res: Response, decide: (grant: AppGrantRecord) => AppGrantDecision<SendAnswer>): Promise<Response> => {
    const read = (): Promise<AppGrantRecord | null> => storage.getAppGrant(grantId);
    const answer = await changeAppGrant<SendAnswer>(storage, read, grant =>
      !grant || grant.owner !== owner || grant.revoked ? refuse(404, 'NOT_FOUND', 'Grant not found') : decide(grant));
    return answer(res);
  };

  // ── GET /v1/app-grants ── the owner lists the apps they've granted access to.
  // The owner, or an agent the owner gave consent:manage (decided 2026-09-27): reading the list is
  // not changing it. A federated visitor takes only the scope path (requireRoleOrScope), and the
  // list is always the SESSION's own owner's, never a name from the request.
  router.get('/v1/app-grants', requireAuth(), requireRoleOrScope('owner', 'consent:manage'), async (req: Request, res: Response) => {
    if (isForeignPrincipal(req.auth)) {
      return res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'This action requires a local session'));
    }
    const owner = localAccountName(req.auth!.owner);
    return res.json(success(config.nodeId, await listActiveAppGrants(storage, owner)));
  });

  /**
   * PATCH /v1/app-grants/:grantId — keep only some of the rights this app holds.
   *
   * Body: `{ scopes: string[] }`, every one of them a scope the grant already carries. A word the
   * grant does not hold is refused (SCOPES_WIDEN), an empty list is refused (that is what DELETE is
   * for), and the grant is stamped as fixed by its owner. The access token the app already holds loses
   * the removed words on its next request (auth/effective-scopes.ts reads the grant on every request of
   * an app), so `applies_within_seconds` is 0; the next refresh mints from the narrowed grant.
   */
  router.patch('/v1/app-grants/:grantId', requireAuth(), requireRole('owner'), async (req: Request, res: Response) => {
    const wanted = (req.body ?? {}).scopes;
    return changeOwnGrant(req.auth!.owner, req.params.grantId as string, res, (grant) => {
      if (!Array.isArray(wanted) || wanted.some((s: unknown) => typeof s !== 'string')) {
        return refuse(400, 'BAD_REQUEST', 'scopes must be a list of the scopes to keep');
      }
      const keep = [...new Set(wanted as string[])];
      if (keep.length === 0) {
        return refuse(400, 'BAD_REQUEST', 'Keep at least one scope, or revoke the grant with DELETE');
      }
      const held = grant.scopes ?? [];
      const widen = keep.filter(s => !held.includes(s));
      if (widen.length) {
        return refuse(400, 'SCOPES_WIDEN', `A grant can only be narrowed here; the app has to ask for [${widen.join(', ')}] on its own consent screen`);
      }
      const removed = held.filter(s => !keep.includes(s));
      // A word the owner added by hand and now takes away goes from that list too, or the narrowing to
      // the app's declaration would keep a word the grant no longer holds.
      const ownerAddedScopes = heldOwnerAdded(grant).filter(s => keep.includes(s));
      const scopesFixedAt = new Date().toISOString();
      return {
        scopes: keep, also: { ownerAddedScopes, scopesFixedAt },
        answer: () => res.json(success(config.nodeId, {
          grant_id: grant.grantId, app: grant.app,
          scopes: keep,
          removed,
          owner_added_scopes: ownerAddedScopes,
          scopes_fixed_at: scopesFixedAt,
          // The app's live token reads the narrowed grant on its next request (auth/effective-scopes.ts).
          applies_within_seconds: 0,
        })),
      };
    });
  });

  /**
   * POST /v1/app-grants/:grantId/read-through — let this app read what is in the accounts you have
   * connected: your mail, its attachments, the addresses you send from. Adds connections:read-through
   * to this one grant and nothing else, and records it as the owner's own word so that a refresh or a
   * sign-in that follows the app's declaration keeps it.
   *
   * Only for a grant that already holds connections:use. Until 2026-09-24 that word also opened the
   * mailbox, so this gives such an app back the reach it had, on the owner's say. An app that never
   * held it asks on its consent screen like any other widening. Idempotent: a grant that can already
   * read answers `added: false` and is left as it is.
   */
  router.post('/v1/app-grants/:grantId/read-through', requireAuth(), requireOwnerPrincipal(IN_PERSON), async (req: Request, res: Response) => {
    return changeOwnGrant(req.auth!.owner, req.params.grantId as string, res, (grant) => {
      const held = grant.scopes ?? [];
      if (scopeIsCovered(held, READ_THROUGH_SCOPE)) {
        return { stop: () => res.json(success(config.nodeId, { grant_id: grant.grantId, app: grant.app, added: false, scopes: held, owner_added_scopes: heldOwnerAdded(grant) })) };
      }
      if (!held.includes('connections:use')) {
        return refuse(409, 'NOT_ELIGIBLE',
          `${grant.appName} may not use your connected accounts, so there is nothing for it to read through. `
          + 'If it should read your mail, the app asks for connections:read-through on its own consent screen.');
      }
      const scopes = [...held, READ_THROUGH_SCOPE];
      const ownerAddedScopes = [...heldOwnerAdded(grant), READ_THROUGH_SCOPE];
      return {
        scopes, also: { ownerAddedScopes },
        answer: () => res.json(success(config.nodeId, {
          grant_id: grant.grantId, app: grant.app, added: true,
          scopes,
          owner_added_scopes: ownerAddedScopes,
          // The app's current token was minted before this; its next refresh carries the word.
          applies_within_seconds: config.accessTtlSeconds,
        }, [
          { description: 'Take it away again', method: 'DELETE', url: `/v1/app-grants/${encodeURIComponent(grant.grantId)}/read-through` },
        ])),
      };
    });
  });

  /**
   * DELETE /v1/app-grants/:grantId/read-through — this app no longer reads your mail. Takes
   * connections:read-through off the grant, however it got there, and out of the words the owner
   * added; everything else stays. Idempotent: a grant without the word answers `removed: false`.
   */
  router.delete('/v1/app-grants/:grantId/read-through', requireAuth(), requireOwnerPrincipal(IN_PERSON), async (req: Request, res: Response) => {
    return changeOwnGrant(req.auth!.owner, req.params.grantId as string, res, (grant) => {
      const held = grant.scopes ?? [];
      if (!held.includes(READ_THROUGH_SCOPE)) {
        return { stop: () => res.json(success(config.nodeId, { grant_id: grant.grantId, app: grant.app, removed: false, scopes: held, owner_added_scopes: heldOwnerAdded(grant) })) };
      }
      const scopes = held.filter(s => s !== READ_THROUGH_SCOPE);
      if (scopes.length === 0) {
        return refuse(400, 'BAD_REQUEST', 'This is the only right the app holds; revoke the grant with DELETE /v1/app-grants/:grantId instead');
      }
      const ownerAddedScopes = heldOwnerAdded(grant).filter(s => s !== READ_THROUGH_SCOPE);
      return {
        scopes, also: { ownerAddedScopes, scopesFixedAt: new Date().toISOString() },
        answer: () => res.json(success(config.nodeId, {
          grant_id: grant.grantId, app: grant.app, removed: true,
          scopes,
          owner_added_scopes: ownerAddedScopes,
          // Taken from the app's live token on its next request, as the narrowing above.
          applies_within_seconds: 0,
        })),
      };
    });
  });

  /**
   * PATCH /v1/app-grants/:grantId/spend-cap — how much of your money this app may spend.
   *
   * The `contract:spend` scope answers whether an app may buy on your behalf. This answers how much,
   * which is the answer most people actually want: a yes with no number is a blank cheque. Body:
   * `{ cap_morsels: number | null }` — null clears the ceiling, 0 stops it without revoking anything
   * else it was trusted with. `{ reset: true }` puts the counter back to zero (a new month, say).
   */
  router.patch('/v1/app-grants/:grantId/spend-cap', requireAuth(), requireRole('owner'), async (req: Request, res: Response) => {
    const owner = req.auth!.owner;
    const grant = await storage.getAppGrant(req.params.grantId as string);
    if (!grant || grant.owner !== owner) {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Grant not found'));
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const raw = b.cap_morsels;
    if (raw !== undefined && raw !== null && !(typeof raw === 'number' && Number.isInteger(raw) && raw >= 0)) {
      return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'cap_morsels must be a whole number of morsels, or null to remove the ceiling'));
    }
    const updates: Parameters<typeof storage.updateAppGrant>[1] = {};
    if (raw !== undefined) updates.spendCapMorsels = raw === null ? null : (raw as number);
    if (b.reset === true) updates.spentMorsels = 0;
    if (!Object.keys(updates).length) {
      return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'Nothing to change — pass cap_morsels and/or reset'));
    }
    const updated = await storage.updateAppGrant(grant.grantId, updates);
    return res.json(success(config.nodeId, {
      grant_id: grant.grantId, app: grant.app,
      cap_morsels: updated?.spendCapMorsels ?? null,
      spent_morsels: updated?.spentMorsels ?? 0,
      can_spend: (updated?.scopes ?? []).includes('contract:spend'),
    }));
  });

  // ── DELETE /v1/app-grants/:grantId ── the owner revokes an app's access.
  router.delete('/v1/app-grants/:grantId', requireAuth(), requireRole('owner'), async (req: Request, res: Response) => {
    const owner = req.auth!.owner;
    const grant = await storage.getAppGrant(req.params.grantId as string);
    if (!grant || grant.owner !== owner) {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Grant not found'));
    }
    await endAppGrant(storage, grant, 'owner');
    res.json(success(config.nodeId, { revoked: true, grant_id: grant.grantId }));
  });

  return router;
}
