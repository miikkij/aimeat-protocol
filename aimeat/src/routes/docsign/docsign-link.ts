/**
 * @file src/routes/docsign/docsign-link.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes a person with no account uses to accept a signing request through the
 *   one-time link mailed to them (services/docsign/email-link.ts): a customer accepting a quote, or
 *   an email party of any signing request.
 *
 *   - POST /v1/docsign/link/:id/card      what the link opens: the request, and for a quote the offer
 *   - POST /v1/docsign/link/:id/document  the quote's PDF, the bytes the acceptance is recorded against
 *   - POST /v1/docsign/link/:id/sign      accept: seals the statement and uses the link up
 *
 *   THE CREDENTIAL. Every route takes the link's token in the body (`token`) and declares
 *   acceptCredential('docsign-link'): a wrong token, a used or expired link and an unknown or closed
 *   request answer the same 404 LINK_NOT_VALID. The token is in the body and never in the address,
 *   so it reaches no access log; the page keeps it after # for the same reason. No session is read.
 *
 *   LIMITS. Thirty requests a minute per client address on all three (linkLimit), and ten wrong
 *   tokens per request or per address in fifteen minutes inside the verifier. The address that sent
 *   them is refused; the right token from another address still opens the request.
 *
 *   WHAT ACCEPTING DOES. The signing service seals the statement first (the party's address, the
 *   time, method `link`). A request about a quote then moves the quote to accepted and makes the
 *   invoice draft (services/quotes/quote-requests.ts). A quote that can no longer be accepted is
 *   refused before anything is sealed.
 * @structure docsignLinkRouter(config, storage)
 * @usage app.use(docsignLinkRouter(config, storage)) in routes-loader
 * @version-history
 *   v1.0.5 — 2026-12-23 — A signing request that is not a quote's answers 404 FEATURE_DISABLED while
 *     document signing is switched off, as the other signing routes do (security review portion 51, C3).
 *   v1.0.4 — 2026-12-07 — Each route names acceptCredential('docsign-link') in its own chain, where the
 *     open-writes gate reads it; a shared variable hid it from the gate.
 *   v1.0.3 — 2026-12-06 — Moved from src/routes/docsign-link.ts into the docsign domain folder.
 *   v1.0.2 — 2026-12-06 — The `{ token }` body is checked with validateBody and its `refuse` (the same
 *     404 LINK_NOT_VALID as before), so the write-validation gate reads the schema.
 *   v1.0.1 — 2026-12-06 — The quote PDF's Content-Disposition goes through attachmentDisposition()
 *     (RFC 5987): a name with a letter above U+00FF made setHeader throw and the route answer 500.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validateBody } from '../../models/schemas.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { DocsignError, readRequestRecord } from '../../services/docsign/records.js';
import { linkCard, signByLink, LINK_REFUSAL } from '../../services/docsign/email-link.js';
import { FinanceError } from '../../services/finance/errors.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';
import { quoteAcceptableByLink, quoteAcceptedByLink, quoteOfferView, quotePdfByLink } from '../../services/quotes/quote-requests.js';

const TokenBody = z.object({ token: z.string().min(1).max(200) }).strict();

export function docsignLinkRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { config, storage };
  const linkLimit = rateLimit({ windowMs: 60_000, max: 30, keyBy: 'ip' });

  const refused = (res: Response): void => { res.status(LINK_REFUSAL.status).json(error(config.nodeId, LINK_REFUSAL.code, LINK_REFUSAL.message)); };
  const fail = (res: Response, err: unknown): void => {
    if (err instanceof DocsignError) { res.status(err.status).json(error(config.nodeId, err.code, err.message)); return; }
    // A quote that changed under the acceptance is the same refusal as a link that opens nothing.
    if (err instanceof FinanceError) { refused(res); return; }
    throw err;
  };
  /**
   * With document signing switched off (docsign.enabled), a signing request answers what the routes of
   * routes/docsign.ts answer. A quote is accepted still: whether the switch covers a quote's acceptance
   * is the developer's decision, so it stays as it was (security review portion 51, C3).
   */
  const switchedOff = (res: Response, rec: { subject?: { kind: string } | null } | null): boolean => {
    if (config.docsignEnabled || rec?.subject?.kind === 'quote') return false;
    res.status(404).json(error(config.nodeId, 'FEATURE_DISABLED', 'Document signing is switched off on this node.'));
    return true;
  };
  // The body is `{ token }` and nothing else (TokenBody, checked before the link's verifier runs):
  // anything else is the same refusal as a wrong link, through validateBody's `refuse`.

  router.post('/v1/docsign/link/:id/card', linkLimit, validateBody(TokenBody, config.nodeId, refused), acceptCredential('docsign-link', deps), async (req, res) => {
    try {
      const opened = credentialOf(req, 'docsign-link');
      const card = await linkCard(deps, opened);
      if (switchedOff(res, card)) return;
      if (card.subject?.kind === 'quote') {
        const quote = await quoteAcceptableByLink(deps, { id: card.id, subject: card.subject });
        if (!quote) { refused(res); return; }
        res.json(success(config.nodeId, { card, quote: quoteOfferView(quote) }));
        return;
      }
      res.json(success(config.nodeId, { card }));
    } catch (err) { fail(res, err); }
  });

  router.post('/v1/docsign/link/:id/document', linkLimit, validateBody(TokenBody, config.nodeId, refused), acceptCredential('docsign-link', deps), async (req, res) => {
    try {
      const opened = credentialOf(req, 'docsign-link');
      const rec = await readRequestRecord(deps, opened.requestId);
      const file = rec ? await quotePdfByLink(deps, rec) : null;
      if (!file) { refused(res); return; }
      res.setHeader('Content-Type', 'application/pdf');
      // RFC 5987 through the shared helper: a raw name with a letter above U+00FF threw in setHeader.
      res.setHeader('Content-Disposition', attachmentDisposition(file.name));
      res.send(file.pdf);
    } catch (err) { fail(res, err); }
  });

  router.post('/v1/docsign/link/:id/sign', linkLimit, validateBody(TokenBody, config.nodeId, refused), acceptCredential('docsign-link', deps), async (req, res) => {
    try {
      const opened = credentialOf(req, 'docsign-link');
      const before = await readRequestRecord(deps, opened.requestId);
      if (switchedOff(res, before)) return;
      // Refuse before you write: a quote that can no longer be accepted seals nothing.
      if (before?.subject?.kind === 'quote' && !(await quoteAcceptableByLink(deps, before))) { refused(res); return; }
      const rec = await signByLink(deps, opened);
      const statement = rec.signatures[opened.party]?.statement;
      const accepted = { email: opened.email, at: statement?.signedAt ?? null, method: 'link' as const, title: rec.title, document: rec.document.name };
      if (rec.subject?.kind === 'quote') {
        const { quote } = await quoteAcceptedByLink(deps, rec, opened);
        res.json(success(config.nodeId, { accepted, quote: quoteOfferView(quote) }));
        return;
      }
      res.json(success(config.nodeId, { accepted }));
    } catch (err) { fail(res, err); }
  });

  return router;
}
