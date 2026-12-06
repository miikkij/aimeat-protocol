/**
 * @file src/routes/owners/privacy-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST adapter of the privacy proof (NextGen 2026-12 feature 2): where an account's data
 *   is and which AI services processed it in a period, and the node-signed proof of that for the
 *   account holder's customer. The work is services/privacy-proof/ (facts.ts, proof.ts, words.ts);
 *   the MCP tool aimeat_privacy_proof calls the same functions.
 *
 *   WHO MAY DO WHAT.
 *   - Read the facts, the list and one's own proof: the account holder or their own agent holding
 *     `wallet:read` (the word GET /v1/usage/summary asks). An app, an ecosystem app and a session of
 *     another node are refused: the facts cover the whole account.
 *   - Make a proof: the account holder in person, or their own agent holding
 *     `memory:write-reserved`, the word POST /v1/attestations asks for a signed record. An agent
 *     without it is refused 403 SCOPE_DENIED. A proof is of the caller's own account: the route takes
 *     no account from the request, so nobody makes one in another account's name.
 *   - The whole node's facts: an operator holding `compliance:read`. The answer names no owner and
 *     holds no proof; with fewer than five people behind the calls it leaves the call figures out.
 *
 *   The proof's public read is GET /v1/attestations/:id (routes/attestations.ts), which mounts this
 *   router, as it mounts the document signing routes.
 * @structure
 *   - GET  /v1/privacy-proof/facts              the facts and their document, unsigned (?from=&to=&lang=&in_name_of=)
 *   - GET  /v1/privacy-proof                    the proofs the account made
 *   - POST /v1/privacy-proof                    make one { from, to, in_name_of, lang? }
 *   - GET  /v1/privacy-proof/:id                one of the account's own, with the document and `verified`
 *   - GET  /v1/admin/compliance/privacy-proof   what the node can state (operator)
 * @usage router.use(privacyProofRouter(config, storage)) in routes/attestations.ts
 * @version-history
 *   v1.0.2 — 2026-12-06 — Moved from src/routes/privacy-proof.ts into the owners domain folder (the
 *     account's own data, beside its exports).
 *   v1.0.1 — 2026-12-06 — POST checks its body with MakeProofBody (validateBody), as openapi.yaml
 *     states it: a missing date or name is 400 VALIDATION_ERROR with the field named.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireOperatorPrincipal } from '../../auth/middleware.js';
import { requireOwnerPrincipalOrScope } from '../../auth/owner-principal-or-scope.js';
import { COMPLIANCE_READ_SCOPE } from '../../utils/scope-coverage.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { resolveLocale } from '../../i18n.js';
import { ownerFacts, nodeFacts, PrivacyProofError } from '../../services/privacy-proof/facts.js';
import { makeProof, listProofs, readProof, previewName, PRIVACY_PROOF_READ_SCOPE, PRIVACY_PROOF_MAKE_SCOPE } from '../../services/privacy-proof/proof.js';
import { proofDocument } from '../../services/privacy-proof/words.js';
import { CommerceError } from '../../commerce/errors.js';

export { PRIVACY_PROOF_READ_SCOPE, PRIVACY_PROOF_MAKE_SCOPE };

/**
 * POST /v1/privacy-proof, as openapi.yaml states it. The dates' form and order, and a name that is only
 * white space, are the service's to refuse (400 INVALID_INPUT, makeProof); other fields pass, as before.
 */
const MakeProofBody = z.looseObject({
  from: z.string().max(INPUT_LIMITS.id),
  to: z.string().max(INPUT_LIMITS.id),
  in_name_of: z.string().min(1).max(120),
  lang: z.enum(['en', 'fi', 'es']).optional(),
});

export function privacyProofRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };

  const fail = (res: Response, err: unknown): void => {
    if (err instanceof PrivacyProofError) { res.status(err.status).json(error(config.nodeId, err.code, err.message)); return; }
    if (err instanceof CommerceError) { res.status(err.statusCode).json(error(config.nodeId, err.code, err.message)); return; }
    res.status(500).json(error(config.nodeId, 'PRIVACY_PROOF_ERROR', err instanceof Error ? err.message : String(err)));
  };

  /** The account the caller reads or signs for: their own. Null after the refusal was sent. */
  const ownAccount = (req: Request, res: Response): string | null => {
    const caller = callerOf(req, config.nodeId, storage);
    if (caller.visitor) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'A session from another server has no account here, so it has no privacy proof.'));
      return null;
    }
    if (caller.kind !== 'owner' && caller.kind !== 'agent') {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'The privacy proof covers the whole account; the person or their own agent reads and makes it, an app does not.'));
      return null;
    }
    return caller.ownerGhii;
  };

  const localeOf = (req: Request, given?: unknown) =>
    resolveLocale(typeof given === 'string' && given ? given : typeof req.query.lang === 'string' ? req.query.lang : undefined, req.headers.cookie, req.headers['accept-language']);

  router.get('/v1/privacy-proof/facts', requireAuth(), requireScope(PRIVACY_PROOF_READ_SCOPE), async (req, res) => {
    const owner = ownAccount(req, res);
    if (!owner) return;
    try {
      const facts = await ownerFacts(deps, owner, { from: req.query.from, to: req.query.to });
      // With a name the unsigned document reads as the proof will, the name and its sentence included.
      const name = previewName(req.query.in_name_of);
      res.json(success(config.nodeId, { facts, document: proofDocument(name ? { ...facts, in_name_of: name } : facts, { locale: localeOf(req) }) }, [
        { description: 'Make a signed proof of a period', method: 'POST', url: '/v1/privacy-proof' },
      ]));
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/privacy-proof', requireAuth(), requireScope(PRIVACY_PROOF_READ_SCOPE), async (req, res) => {
    const owner = ownAccount(req, res);
    if (!owner) return;
    try { res.json(success(config.nodeId, { proofs: await listProofs(deps, owner) })); } catch (err) { fail(res, err); }
  });

  router.post('/v1/privacy-proof', requireAuth(), requireOwnerPrincipalOrScope(PRIVACY_PROOF_MAKE_SCOPE), validateBody(MakeProofBody, config.nodeId), async (req, res) => {
    const owner = ownAccount(req, res);
    if (!owner) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const made = await makeProof(deps, owner, { from: body.from, to: body.to, in_name_of: body.in_name_of });
      res.status(201).json(success(config.nodeId, {
        ...made, document: proofDocument(made.payload, { locale: localeOf(req, body.lang), signature: { verified: made.verified, url: made.url } }),
      }, [{ description: 'The address to give your customer', method: 'GET', url: made.url }]));
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/privacy-proof/:id', requireAuth(), requireScope(PRIVACY_PROOF_READ_SCOPE), async (req, res) => {
    const owner = ownAccount(req, res);
    if (!owner) return;
    try {
      const got = await readProof(deps, owner, req.params.id as string);
      res.json(success(config.nodeId, {
        ...got, document: proofDocument(got.payload, { locale: localeOf(req), signature: { verified: got.verified, url: got.url } }),
      }));
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/admin/compliance/privacy-proof', requireAuth(), requireOperatorPrincipal(storage, COMPLIANCE_READ_SCOPE), async (req, res) => {
    try { res.json(success(config.nodeId, await nodeFacts(deps, { from: req.query.from, to: req.query.to }))); } catch (err) { fail(res, err); }
  });

  return router;
}
