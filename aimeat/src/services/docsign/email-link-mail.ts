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
 * @structure signingLinkMail(lang, facts) · mailSigningLinks(deps, ownerGhii, rec, principal) · MailedLink
 * @usage const links = await mailSigningLinks({ config, storage }, caller.ownerGhii, request, caller.principal);
 * @version-history
 *   v1.0.3 — 2026-12-24 — The outbound mail takes back what it stored for an account erased meanwhile, the
 *     log row included, so this file keeps no copy of that rule (outbound/sender-account.ts; security
 *     review portion 51, change-prover).
 *   v1.0.2 — 2026-12-23 — No contact and no mail in the name of an account erased meanwhile (security
 *     review portion 51, change-prover).
 *   v1.0.1 — 2026-12-23 — The mail is written in the request owner's language (en, fi, es), and the
 *     link's last day the way that language writes it.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { toLocale } from '../../i18n.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import type { CallerContext } from '../caller-context.js';
import { ensureContact, sendOutbound, OutboundError } from '../outbound/outbound-service.js';
import { requireAccount, ACCOUNT_GONE } from './internal/account-mark.js';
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

/** What the mail says, in the request owner's language: nothing is known of the reader's own. */
export function signingLinkMail(
  lang: 'en' | 'fi' | 'es', f: { from: string; title: string; message?: string | null; document: { name: string; sha256: string }; url: string; expiresAt: string },
): { subject: string; body: string } {
  const until = calendarDayText(f.expiresAt, lang);
  const note = f.message ? `\n\n${f.message}` : '';
  if (lang === 'fi') {
    return {
      subject: `${f.from} pyytää hyväksyntääsi: ${f.title}`,
      body: `Hei,\n\n${f.from} pyytää sinua hyväksymään asiakirjan "${f.title}".${note}\n\nAsiakirja: ${f.document.name}\nSHA-256: ${f.document.sha256}\n\nLue pyyntö ja hyväksy se tästä linkistä:\n${f.url}\n\nLinkki on vain sinulle. Se toimii yhden kerran ja on voimassa ${until} asti. Hyväksyntäsi ja sen kellonaika kirjataan tälle sähköpostiosoitteelle.`,
    };
  }
  if (lang === 'es') {
    return {
      subject: `${f.from} te pide que aceptes: ${f.title}`,
      body: `Hola,\n\n${f.from} te pide que aceptes "${f.title}".${note}\n\nDocumento: ${f.document.name}\nSHA-256: ${f.document.sha256}\n\nLee lo que se te pide y acéptalo con este enlace:\n${f.url}\n\nEl enlace es solo para ti y funciona una sola vez, hasta el ${until}. Tu aceptación queda registrada para esta dirección de correo, con la hora.`,
    };
  }
  return {
    subject: `${f.from} asks you to accept: ${f.title}`,
    body: `Hello,\n\n${f.from} asks you to accept "${f.title}".${note}\n\nDocument: ${f.document.name}\nSHA-256: ${f.document.sha256}\n\nRead what is asked and accept it through this link:\n${f.url}\n\nThe link is for you only and works once, until ${until}. Your acceptance is recorded for this email address, with the time.`,
  };
}

export async function mailSigningLinks(
  deps: { config: AimeatConfig; storage: Storage }, ownerGhii: string, rec: DocSignRecord, principal: string,
): Promise<MailedLink[]> {
  const out: MailedLink[] = [];
  // The mail goes in this account's name and saves the address in its contacts (outbound/sender-account.ts).
  const account = await requireAccount(deps.storage, ownerGhii);
  const owner = await deps.storage.getGHII(ownerGhii);
  const from = owner?.displayName || owner?.username || ownerGhii;
  for (const party of rec.parties) {
    if (party.kind !== 'email' || rec.signatures[party.identity]) continue;
    const email = party.identity.replace(/^email:/, '');
    const { token, link } = await mintSigningLink(deps, rec.id, party.identity);
    try {
      const contact = await ensureContact(deps.storage, ownerGhii, { name: party.name || email, email }, account);
      await sendOutbound(deps.config, deps.storage, ownerGhii, {
        principal, contactId: contact.id, kind: 'transactional',
        ...signingLinkMail(toLocale(owner?.locale), {
          from, title: rec.title, message: rec.message, document: rec.document,
          url: signLinkAddress(deps.config, rec.id, token), expiresAt: link.expiresAt,
        }),
      });
      out.push({ email, sent: true, expires_at: link.expiresAt });
    } catch (e) {
      if (!(e instanceof OutboundError)) throw e;
      // The request went with its maker's account, so there is no party left to answer for.
      if (e.code === ACCOUNT_GONE) throw new DocsignError(e.code, e.statusCode, e.message);
      out.push({ email, sent: false, expires_at: link.expiresAt, code: e.code, message: e.message });
    }
  }
  return out;
}
