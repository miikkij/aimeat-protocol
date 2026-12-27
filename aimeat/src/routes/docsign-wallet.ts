/**
 * @file src/routes/docsign-wallet.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for signing a PDF with an EU Digital Identity Wallet. The protocol and
 *   every decision are in services/docsign/eudi.ts; the MCP tools call the same functions.
 *
 *   THREE PUBLIC ENDPOINTS, because the wallet carries no AIMEAT credentials: it fetches the
 *   request object, downloads the PDF and posts the signed PDF back. Each is addressed by a wallet
 *   session id of 128 random bits that only the person who started it was given; the document
 *   also needs its own token and the response its `state`. A session serves one signature.
 * @structure docsignWalletRouter(config, storage)
 *   - GET  /v1/docsign/wallet                                public: is wallet signing ready here
 *   - POST /v1/docsign/requests/:id/wallet                   start: the PDF (raw, base64 or storage_key)
 *   - GET  /v1/docsign/requests/:id/wallet/:session          how the started session stands
 *   - GET  /v1/docsign/requests/:id/signed-document          the newest wallet-signed PDF, for a party
 *   - GET  /v1/docsign/wallet/:session/request               wallet: the signed request object
 *   - GET  /v1/docsign/wallet/:session/document/:token       wallet: the PDF to sign
 *   - POST /v1/docsign/wallet/:session/response              wallet: the signed PDF, or an error
 *   - POST /v1/docsign/wallet/response                       the same, the session found by state
 *   - POST /                                                 the same, for a certificate naming the bare origin
 * @usage router.use(docsignWalletRouter(config, storage));
 * @version-history
 *   2026-12-26 — The answer endpoints ask whether wallet signing is on and whether the session is open
 *     before they read the form, which may be 1.5 times the largest document (security review portion 66,
 *     F-25a3943c5f).
 *   2026-12-23 — A start from storage_key says which file it was, so its label goes with it (security
 *     review portion 51, C2).
 *   v1.0.1 — 2026-12-06 — The document is named through attachmentDisposition and inlineDisposition: the
 *     name was percent-encoded inside the plain filename, so a browser saved "Sopimus%20%C3%A4.pdf".
 *   v1.0.0 — 2026-10-10 — Initial (wish-allekirjoitus-eudi-lompakolla).
 *   v1.0.1 — 2026-10-10 — The raw PDF is taken with rawBodyBytes (code scanning alerts 1721-1725).
 *   v1.1.0 — 2026-10-10 — The fixed response addresses for an x509_san_uri access certificate.
 *   v1.2.0 — 2026-10-10 — Starting with no file uses the PDF the node holds for the request
 *     (nextPdfToSign); 409 DOCUMENT_NEEDED when it holds none.
 *   v1.3.0 — 2026-10-10 — Log lines for each step a wallet takes, and for every POST to the
 *     node address, because the first real wallet signature vanished without a trace.
 *   v1.3.1 — 2026-10-10 — DOCUMENT_NEEDED says why in plain words, not "made from a hash"
 *     (pnpm check:plain-language).
 *   v1.5.0 — 2026-11-05 — The wallet's request object, document and two answer endpoints declare the
 *     'docsign-wallet' credential strategy (src/auth/credential-strategies.ts), which checks the
 *     session, its document token or its state with the same refusals; "/" keeps its own lookup,
 *     because a form that matches no session passes on to the next route (codebase analysis
 *     2026-11-03, decision 2 of 2026-11-05).
 *   v1.4.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 */
import { Router, raw, urlencoded, type Request, type Response } from 'express';
import { z } from 'zod';
import { documentText } from '../models/input-limits.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { attachmentDisposition, inlineDisposition } from '../utils/file-download-headers.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { callerOf } from '../middleware/caller.js';
import { DocsignError, signedDocument, nextPdfToSign } from '../services/docsign/records.js';
import { readOwnFile } from '../services/docsign-record/files.js';
import {
  walletStatus, startWalletSignature, walletSessionStatus, walletRequestObject, walletDocument, answerWalletResponse,
  receiveWalletResponseByState, anyOpenWalletSession,
} from '../services/docsign/eudi.js';
import { acceptCredential, credentialOf } from '../auth/credential-strategies.js';
import { docsignMaxBytes } from '../config/docsign.js';
import { rawBodyBytes } from '../utils/raw-body.js';
import { logger } from '../utils/logger.js';

const StartJsonSchema = z.object({
  content_base64: documentText().optional(),
  storage_key: z.string().max(1024).optional(),
  name: z.string().max(255).optional(),
}).refine((v) => !(v.content_base64 && v.storage_key), { message: 'Send the PDF once: the body itself, content_base64, or storage_key.' });

export function docsignWalletRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const ctx = { storage, config };
  const walletLimit = rateLimit({ windowMs: 60_000, max: 60, keyBy: 'ip' });

  const enabled = (_req: Request, res: Response, next: () => void) => {
    if (!config.docsignEnabled) { res.status(404).json(error(config.nodeId, 'FEATURE_DISABLED', 'Document signing is switched off on this node.')); return; }
    next();
  };
  const fail = (res: Response, err: unknown) => {
    if (err instanceof DocsignError) { res.status(err.status).json(error(config.nodeId, err.code, err.message)); return; }
    res.status(500).json(error(config.nodeId, 'DOCSIGN_ERROR', err instanceof Error ? err.message : String(err)));
  };
  const rawPdf = (req: Request, res: Response, next: (err?: unknown) => void) =>
    raw({ type: (r) => !/application\/json/i.test(r.headers['content-type'] || ''), limit: docsignMaxBytes(config) })(req, res, next);
  // Base64 makes the signed PDF a third larger, and the wallet adds its signature.
  const walletForm = (req: Request, res: Response, next: (err?: unknown) => void) =>
    urlencoded({ extended: false, limit: Math.ceil(docsignMaxBytes(config) * 1.5) + 1024 * 1024 })(req, res, next);
  // An answer names no user, and its form is large: it is read only while a session it could belong to is open.
  const walletFormWhileOpen = (req: Request, res: Response, next: (err?: unknown) => void) => {
    if (anyOpenWalletSession()) walletForm(req, res, next); else next();
  };
  const walletEnabled = (_req: Request, res: Response, next: () => void) => {
    if (!config.docsignEudiEnabled) { res.status(404).json(error(config.nodeId, 'FEATURE_DISABLED', 'Wallet signing is switched off on this node.')); return; }
    next();
  };

  router.get('/v1/docsign/wallet', enabled, (_req, res) => {
    res.json(success(config.nodeId, walletStatus(ctx)));
  });

  router.post('/v1/docsign/requests/:id/wallet', enabled, requireAuth(), requireScope('memory:write'), rawPdf, async (req, res) => {
    try {
      const caller = callerOf(req, config.nodeId, storage);
      let doc: Parameters<typeof startWalletSignature>[3];
      const raw = rawBodyBytes(req.body);
      if (raw) {
        doc = { bytes: raw, ...(typeof req.query.name === 'string' ? { name: req.query.name } : {}) };
      } else {
        const parsed = StartJsonSchema.safeParse(req.body ?? {});
        if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
        const d = parsed.data;
        if (d.storage_key) {
          const file = await readOwnFile(ctx, caller, d.storage_key);
          doc = { bytes: file.data, name: d.name ?? file.name, source: file.source };
        } else if (d.content_base64) {
          doc = { bytes: Buffer.from(d.content_base64, 'base64'), ...(d.name ? { name: d.name } : {}) };
        } else {
          // No file sent: the PDF this node already holds for the request, when it holds one.
          const held = await nextPdfToSign(ctx, caller, req.params.id as string);
          if (!held) {
            res.status(409).json(error(config.nodeId, 'DOCUMENT_NEEDED', 'This server does not have the PDF of this request, because the request was made without the file. Send the PDF.'));
            return;
          }
          doc = { bytes: held.data, name: held.name };
        }
      }
      const started = await startWalletSignature(ctx, caller, req.params.id as string, doc);
      res.status(201).json(success(config.nodeId, started, [
        { description: 'How it stands', method: 'GET', url: `/v1/docsign/requests/${req.params.id}/wallet/${started.session_id}` },
      ]));
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/docsign/requests/:id/wallet/:session', enabled, requireAuth(), requireScope('memory:read'), (req, res) => {
    try {
      res.json(success(config.nodeId, walletSessionStatus(callerOf(req, config.nodeId, storage), req.params.id as string, req.params.session as string)));
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/docsign/requests/:id/signed-document', enabled, requireAuth(), requireScope('memory:read'), async (req, res) => {
    try {
      const doc = await signedDocument(ctx, callerOf(req, config.nodeId, storage), req.params.id as string);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', attachmentDisposition(doc.name));
      res.setHeader('X-Content-SHA256', doc.sha256);
      res.send(doc.data);
    } catch (err) { fail(res, err); }
  });

  // ── what the wallet calls ──

  // What the wallet presents (the session, its document token, its state) is verified by the
  // 'docsign-wallet' credential strategy, with the refusals walletSessionFor() gives.
  router.get('/v1/docsign/wallet/:session/request', enabled, walletLimit, acceptCredential('docsign-wallet', { config, proof: 'session' }), async (req, res) => {
    try {
      const jws = await walletRequestObject(ctx, credentialOf(req, 'docsign-wallet'));
      logger.info('docsign: a wallet fetched the request object', { session: String(req.params.session).slice(0, 8), agent: String(req.headers['user-agent'] ?? '').slice(0, 80) });
      res.setHeader('Content-Type', 'application/oauth-authz-req+jwt');
      res.setHeader('Cache-Control', 'no-store');
      res.send(jws);
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/docsign/wallet/:session/document/:token', enabled, walletLimit, acceptCredential('docsign-wallet', { config, proof: 'document' }), (req, res) => {
    try {
      const doc = walletDocument(credentialOf(req, 'docsign-wallet'));
      logger.info('docsign: a wallet downloaded the document', { session: String(req.params.session).slice(0, 8), bytes: doc.bytes.length });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', inlineDisposition(doc.name));
      res.send(doc.bytes);
    } catch (err) { fail(res, err); }
  });

  // The session is checked before its form is read, and again with the form's state after it.
  router.post('/v1/docsign/wallet/:session/response', enabled, walletEnabled, walletLimit, acceptCredential('docsign-wallet', { config, proof: 'session' }), walletForm, acceptCredential('docsign-wallet', { config, proof: 'state' }), async (req, res) => {
    try {
      const out = await answerWalletResponse(ctx, credentialOf(req, 'docsign-wallet'), (req.body ?? {}) as Record<string, unknown>);
      res.json(out);
    } catch (err) { fail(res, err); }
  });

  // An access certificate that names an address (x509_san_uri) makes the wallet answer at exactly
  // that address, so the session comes from the form's state. /v1/docsign/wallet/response is for a
  // certificate naming that path; "/" is for one naming the bare origin (https://aimeat.io), which is
  // what the EU test registrar issued. "/" takes only a form whose state belongs to an open session;
  // everything else passes on as if this route were not here.
  const isForm = (req: Request) => /application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '');
  router.post('/v1/docsign/wallet/response', enabled, walletEnabled, walletLimit, walletFormWhileOpen, acceptCredential('docsign-wallet', { config, proof: 'by-state' }), async (req, res) => {
    try {
      const out = await answerWalletResponse(ctx, credentialOf(req, 'docsign-wallet'), (req.body ?? {}) as Record<string, unknown>);
      res.json(out);
    } catch (err) { fail(res, err); }
  });
  router.post('/', (req, res, next) => {
    if (!config.docsignEnabled || !config.docsignEudiEnabled) { next(); return; }
    // Nothing else posts to the node's own address, so every such request is worth one log line:
    // it says whether a wallet's answer arrived at all, and in what form.
    const seen = { contentType: req.headers['content-type'] ?? null, bytes: req.headers['content-length'] ?? null, agent: String(req.headers['user-agent'] ?? '').slice(0, 80) };
    if (!isForm(req)) { logger.warn('docsign: a POST to the node address that is not a form', seen); next(); return; }
    walletLimit(req, res, () => walletFormWhileOpen(req, res, async (err?: unknown) => {
      if (err) { logger.warn('docsign: a form posted to the node address could not be read', { ...seen, error: String(err) }); next(err); return; }
      try {
        const form = (req.body ?? {}) as Record<string, unknown>;
        const out = await receiveWalletResponseByState(ctx, form);
        if (!out) { logger.warn('docsign: a form posted to the node address matched no open wallet session', { ...seen, fields: Object.keys(form).slice(0, 12) }); next(); return; }
        res.json(out);
      } catch (e) { fail(res, e); }
    }));
  });

  return router;
}
