/**
 * @file src/routes/attestations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST adapter for dual-signed attestations (TINKI phase 1): create (as a party),
 *   sign with your registered Ed25519 key, and read/verify publicly. The signing key is the same
 *   one the party's auth already uses, so no new key distribution exists — an agent signs a deed
 *   with the identity it already is.
 * @structure
 *   - POST /v1/attestations           create (creator must be a party; 2-4 parties)
 *   - GET  /v1/attestations/:id       public read + server-side signature verification
 *   - POST /v1/attestations/:id/sign  add the caller's signature (completes when all have signed)
 * @version-history
 *   2026-12-26 — GET /v1/attestations/:id answers `signed` and `missing` for a co-signed record, and
 *     `verified` is true only when every party has signed (security review portion 66, F-bf4924ce53).
 *   v1.5.1 — 2026-12-06 — The mandate and privacy proof routers are imported from their domain folders
 *     (routes/agents/mandates.ts, routes/owners/privacy-proof.ts).
 *   v1.5.0 — 2026-12-06 — A company statement answers `disclosure` beside the record: its signatories
 *     while the company exists, after its deletion how many were checked.
 *   v1.4.1 — 2026-12-06 — A mandate's redirect carries the presentation `p` on, so the one signed-record
 *     page (views/attestation-open.js) opened at this address shows who showed the mandate.
 *   v1.4.0 — 2026-12-05 — GET /v1/attestations/:id sends a record of kind agent-mandate to its own
 *     check at /v1/mandates/:id, for a browser and for a program: this route reads only the signature,
 *     and a withdrawn mandate's signature still holds.
 *   v1.3.0 — 2026-12-05 — GET /v1/attestations/:id sends a browser to the page /v1/attestation-open and
 *     answers a privacy proof with its sentences (`document`); mounts privacyProofRouter (routes/privacy-proof.ts).
 *   v1.3.0 — 2026-12-05 — Mounts mandatesRouter (routes/mandates.ts): agent mandates.
 *   v1.2.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): memory:write on POST /v1/attestations/:id/sign. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.1.0 — 2026-10-09 — Mounts docsignRouter (routes/docsign.ts): document signing and validation.
 *   v1.0.0 — 2026-08-06 — Initial attestation routes (TINKI phase 1)
 */
import { Router } from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { attestationSigners, createAttestation, getAttestation, signAttestation, verifyAttestation } from '../services/attestation/attestation.js';
import { CommerceError } from '../commerce/errors.js';
import { docsignRouter } from './docsign.js';
import { mandatesRouter } from './agents/mandates.js';
import { requireRestScope } from '../auth/rest-scope-gate.js';
import { prefersHtmlPage } from '../services/node-docs/markdown-negotiation.js';
import { resolveLocale } from '../i18n.js';
import { privacyProofRouter } from './owners/privacy-proof.js';
import { PRIVACY_PROOF_KIND, proofAddress, type ProofPayload } from '../services/privacy-proof/proof.js';
import { proofDocument } from '../services/privacy-proof/words.js';
import { MANDATE_KIND } from '../services/mandate/types.js';
import { companyStatementDisclosure } from '../services/company-verification/statement.js';

const CreateSchema = z.object({
  payload: z.unknown(),
  parties: z.array(z.string().min(3).max(300)).min(2).max(4),
  reference: z.string().min(1).max(200).optional(),
});

const SignSchema = z.object({
  signature: z.string().min(16).max(2000),
});

function sendError(res: Response, config: AimeatConfig, err: unknown): void {
  if (err instanceof CommerceError) {
    res.status(err.statusCode).json(error(config.nodeId, err.code, err.message));
    return;
  }
  res.status(500).json(error(config.nodeId, 'ATTESTATION_ERROR', err instanceof Error ? err.message : String(err)));
}

export function attestationsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // POST /v1/attestations — create; the creator must be one of the parties.
  router.post('/v1/attestations', requireAuth(), requireScope('memory:write-reserved'), async (req, res) => {
    const parsed = CreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_ATTESTATION', parsed.error.message)); return; }
    try {
      const attestation = await createAttestation(storage, config, {
        payload: parsed.data.payload,
        parties: parsed.data.parties,
        reference: parsed.data.reference,
        creatorIdentity: resolveIdentity(req.auth!, config.nodeId),
      });
      res.status(201).json(success(config.nodeId, { attestation }, [
        { description: 'Sign', method: 'POST', url: `/v1/attestations/${attestation.id}/sign` },
      ]));
    } catch (err) { sendError(res, config, err); }
  });

  // GET /v1/attestations/:id — public read; the node re-verifies every signature on the way out.
  // A browser that opens the address is a person, so it goes to the page that shows the record and
  // whether its signature holds (views/attestation-open.js, which reads this route as data); every
  // other client gets the record. A privacy proof also carries its sentences, in the reader's
  // language, so the page and a program show the same words (services/privacy-proof/words.ts).
  //
  // An agent mandate is a signed record too, and its signature holds after the mandate is withdrawn
  // or has ended. So a mandate opened at this address goes to its own check (GET /v1/mandates/:id,
  // routes/agents/mandates.ts), which answers whether it is in force; that holds for a browser and a program.
  router.get('/v1/attestations/:id', async (req, res) => {
    const id = req.params.id as string;
    const asPage = prefersHtmlPage(req);
    try {
      const attestation = await getAttestation(storage, id);
      if (attestation.kind === MANDATE_KIND) {
        // A presentation (`p`) the address carries goes with it, so the check can name who showed it.
        const p = typeof req.query.p === 'string' && req.query.p ? `?p=${encodeURIComponent(req.query.p)}` : '';
        res.redirect(302, `/v1/mandates/${encodeURIComponent(attestation.id)}${p}`);
        return;
      }
      if (asPage) { res.redirect(302, `/v1/attestation-open?id=${encodeURIComponent(id)}`); return; }
      const verified = await verifyAttestation(storage, attestation);
      const document = attestation.kind === PRIVACY_PROOF_KIND
        ? proofDocument(attestation.payload as ProofPayload, {
          locale: resolveLocale(typeof req.query.lang === 'string' ? req.query.lang : undefined, req.headers.cookie, req.headers['accept-language']),
          signature: { verified, url: proofAddress(config, attestation.id) },
        })
        : undefined;
      // A company statement's signatories are disclosed beside the record while the company exists.
      const disclosure = await companyStatementDisclosure(storage, attestation);
      // An open record is never `verified`; `signed` and `missing` say how far the parties are.
      const signers = await attestationSigners(storage, attestation);
      res.json(success(config.nodeId, { attestation, verified, ...(signers ?? {}), ...(document ? { document } : {}), ...(disclosure ? { disclosure } : {}) }));
    } catch (err) {
      // A browser still gets the page, which says in words that the record was not found.
      if (asPage) { res.redirect(302, `/v1/attestation-open?id=${encodeURIComponent(id)}`); return; }
      sendError(res, config, err);
    }
  });

  // POST /v1/attestations/:id/sign — the caller signs as the identity they are.
  router.post('/v1/attestations/:id/sign', requireAuth(), requireRestScope('memory:write'), async (req, res) => {
    const parsed = SignSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_ATTESTATION', parsed.error.message)); return; }
    try {
      const attestation = await signAttestation(storage, config, {
        id: req.params.id as string,
        signerIdentity: resolveIdentity(req.auth!, config.nodeId),
        signature: parsed.data.signature,
      });
      res.json(success(config.nodeId, { attestation }));
    } catch (err) { sendError(res, config, err); }
  });

  // Document signing and signature validation (routes/docsign.ts) are the same family of signed
  // records and are mounted with it, which keeps server-bootstrap/routes-loader.ts at its line ceiling.
  router.use(docsignRouter(config, storage));
  // The privacy proof is a node-signed attestation of kind `privacy-proof` (routes/owners/privacy-proof.ts).
  router.use(privacyProofRouter(config, storage));
  // Agent mandates (routes/agents/mandates.ts): node attestations of kind agent-mandate, mounted here for the same reason.
  router.use(mandatesRouter(config, storage));

  return router;
}
