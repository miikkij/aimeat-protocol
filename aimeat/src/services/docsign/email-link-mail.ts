/**
 * @file src/services/docsign/email-link-mail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Mails each email party of a signing request its one-time acceptance link
 *   (./email-link.ts), through the outbound mail service, so the owner's send allowance, their
 *   mail settings and the outbound log all apply. Called when a request is created with
 *   `email_parties` (routes/docsign.ts, mcp/docsign.ts). A quote mails its own link, with the quote's
 *   PDF and words (services/quotes/quote-requests.ts).
 *
 *   The mail says what is asked and by whom, names the document and its SHA-256, and gives the
 *   link. It says the acceptance is recorded for the address; it does not call it a signature.
 *   A mail that could not be sent is answered per party, never thrown: the request exists, and
 *   mailSigningLinks can be called again, which makes a new link that replaces the old one.
 * @structure mailSigningLinks(deps, ownerGhii, rec, principal) · MailedLink
 * @usage const links = await mailSigningLinks({ config, storage }, caller.ownerGhii, request, caller.principal);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { ensureContact, sendOutbound, OutboundError } from '../outbound/outbound-service.js';
import { mintSigningLink, checkedEmail } from './email-link.js';
import { createRequest, readRequestRecord, DocsignError, type DocSignRecord, type CreateInput } from './records.js';

/**
 * Create a signing request and mail each email party its link: the one path POST
 * /v1/docsign/requests and aimeat_docsign_request_create both take. A request with email parties
 * sends mail in the owner's name, so the caller needs the word "outbound:send" as well; asked
 * before anything is stored.
 */
export async function createRequestAndMail(
  deps: { config: AimeatConfig; storage: Storage }, caller: CallerContext, input: CreateInput,
): Promise<{ request: DocSignRecord; links: MailedLink[] }> {
  const emailParties = (input.emailParties ?? []).map((p) => ({ email: checkedEmail(p.email), name: p.name ?? null }));
  if (emailParties.length && !caller.has('outbound:send')) {
    throw new DocsignError('SCOPE_DENIED', 403, 'A party named by email address is mailed a link in the owner\'s name: that needs the permission "outbound:send".');
  }
  const request = await createRequest(deps, caller, { ...input, emailParties });
  if (!emailParties.length) return { request, links: [] };
  const links = await mailSigningLinks(deps, caller.ownerGhii, request, caller.principal);
  return { request: (await readRequestRecord(deps, request.id)) ?? request, links };
}

export interface MailedLink { email: string; sent: boolean; expires_at: string; code?: string; message?: string }

/** The address a mailed link opens. The token is after #, so it reaches no server log. */
export const signLinkAddress = (config: AimeatConfig, requestId: string, token: string): string =>
  `${config.baseUrl}/v1/sign-link?request=${encodeURIComponent(requestId)}#t=${token}`;

export async function mailSigningLinks(
  deps: { config: AimeatConfig; storage: Storage }, ownerGhii: string, rec: DocSignRecord, principal: string,
): Promise<MailedLink[]> {
  const out: MailedLink[] = [];
  const owner = await deps.storage.getGHII(ownerGhii);
  const from = owner?.displayName || owner?.username || ownerGhii;
  for (const party of rec.parties) {
    if (party.kind !== 'email' || rec.signatures[party.identity]) continue;
    const email = party.identity.replace(/^email:/, '');
    const { token, link } = await mintSigningLink(deps, rec.id, party.identity);
    try {
      const contact = await ensureContact(deps.storage, ownerGhii, { name: party.name || email, email });
      await sendOutbound(deps.config, deps.storage, ownerGhii, {
        principal, contactId: contact.id, kind: 'transactional',
        subject: `${from} asks you to accept: ${rec.title}`,
        body: `Hello,\n\n${from} asks you to accept "${rec.title}".${rec.message ? `\n\n${rec.message}` : ''}\n\nDocument: ${rec.document.name}\nSHA-256: ${rec.document.sha256}\n\nRead what is asked and accept it through this link:\n${signLinkAddress(deps.config, rec.id, token)}\n\nThe link is for you only and works once, until ${link.expiresAt.slice(0, 10)}. Your acceptance is recorded for this email address, with the time.`,
      });
      out.push({ email, sent: true, expires_at: link.expiresAt });
    } catch (e) {
      if (!(e instanceof OutboundError)) throw e;
      out.push({ email, sent: false, expires_at: link.expiresAt, code: e.code, message: e.message });
    }
  }
  return out;
}
