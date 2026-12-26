/**
 * @file src/routes/outbound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The outbound door's REST surface: recipient registry CRUD, the policied
 *   send, the append-only send log, bounce marking, and the PUBLIC token-based
 *   unsubscribe (the one endpoint here that must work without any authentication —
 *   an opt-out that requires a login is not an opt-out).
 *
 *   Identity: owner-bucket resolution (same as finance) — the owner, their agents and
 *   granted apps all operate the same registry. Sends require scope outbound:send.
 *
 * @structure zod schemas · sendErr mapper · outboundRouter
 * @usage app.use(outboundRouter(config, storage)) in routes-loader
 * @version-history
 *   2026-12-24 — The unsubscribe page has a button that takes the unsubscribe back, with the link of the
 *     mail as the proof (security review, item 37.1).
 *   2026-12-24 — An agent's message with an invoice whose mail the owner has not approved is refused, when
 *     the owner approves each send (INVOICE_APPROVAL_REQUIRED; Jouni, 2026-12-24).
 *   2026-12-24 — A contact is saved for the account that asked, or not at all (410 ACCOUNT_GONE; security
 *     review portion 51, change-prover).
 *   2026-12-23 — The unsubscribe page says the same in Spanish too.
 *   2026-12-22 — Security review portion 37. The unsubscribe and the bounce stop outlive a removed contact, and
 *     the owner's opt-out switch lifts only the owner's own mark (F-f3b36c806e). Attaching an invoice needs
 *     finance:read or finance:write beside outbound:send (F-b866d463c9), and a refusal by an inbox reads
 *     as any other undelivered message to a caller who does not see accounts (F-1b9b1f6d47).
 *   2026-10-16 — POST /v1/outbound/unsubscribe: the RFC 8058 one-click opt-out a mail program posts to
 *     the List-Unsubscribe address. GET /v1/outbound/sender: the footer's sender record, validated. The
 *     send takes locale, image_url and image_alt.
 *   2026-10-15 — POST /v1/outbound/send sends through an agent's own mailbox when it names one, as the
 *     MCP tool does (feature-list audit 129).
 *   2026-10-08 — POST /v1/outbound/send answers with the message's ai_provenance_id (aiprov D9).
 *   2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   2026-10-05 — The per-minute send limit moves from this route into sendOutbound, counted per
 *     account, so the MCP tool shares it (secaudit 2026-10, C5).
 *   2026-09-28 — The send names its principal, so an organism's company refuses an agent the organism does not admit.
 *   v1.4.0 — 2026-09-25 — Whether an address has an account here reaches the owner in person only:
 *     a contact's `ghii` on the save, the list, the opt-out and the bounce answers, and the `channel`
 *     of a send, its log rows and its refusal's details, are left out for an agent, an app and any
 *     other principal acting for the owner. Saving stays uncounted, so bulk imports keep working.
 *   v1.3.0 — 2026-09-13 — A send that did not go out answers an error envelope instead of 200: code
 *     SEND_FAILED, 502 when the channel refused or failed it, 503 when the node had nothing to send
 *     through, and the send-log id plus the reason in error.details. A send that went out keeps 200
 *     and its body. A deliberate contract change for REST callers, decided by the developer on
 *     2026-09-13; the decision lives in sendOutbound, and every OutboundError that names a logged
 *     attempt (SUPPRESSED and OPTED_OUT too) now carries it in details.
 *   v1.2.1 — 2026-09-13 — The send handler says why a failed send still answers 200 and where the
 *     tool doors turn that outcome into an error. No behaviour change.
 *   v1.2.0 — 2026-08-30 — The log read accepts ?company=<id>: one company's sends, resolved to
 *     its organism with the same resolveCompanyScope the finance reads use.
 *   v1.1.0 — 2026-08-07 — The send accepts company_id: the message then leaves through that
 *     company's own SMTP server when it has one.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { isOwnerInPerson } from '../auth/effective-scopes.js';
import type { OutboundContactRecord, OutboundMessageRecord } from '../models/outbound-schemas.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { parseDisclosure } from '../services/outbound/ai-disclosure.js';
import {
  BUILT_IN_THEMES, BUILT_IN_THEME_IDS, DEFAULT_THEME_ID, FONT_NAMES, isThemeId, validateTheme,
} from '../services/outbound/email-theme.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { emitChange } from '../services/event-bus.js';
import {
  OutboundError, ensureContact, requireOwnContact, removeOutboundContact, recordBounce, clearBounces, setOptOut, sendOutbound,
} from '../services/outbound/outbound-service.js';
import { requireSenderAccount } from '../services/outbound/sender-account.js';
import { logRowWithoutAccounts, refusalWithoutAccounts } from '../services/outbound/outbound-error.js';
import { INVOICE_ATTACH_REFUSAL, INVOICE_ATTACH_WORD, mayAttachInvoice } from '../services/outbound/invoice-attachment.js';
import { denyScope403 } from '../auth/deny.js';
import { resolveCompanyScope } from '../services/finance/company-scope.js';
import { FinanceError } from '../services/finance/errors.js';
import { requireInvoiceMailApproved } from '../services/finance/invoice-mail.js';
import { resolveIdentity } from '../utils/gaii.js';
import { mailboxHolderFor } from '../services/connections/access.js';
import { resolveSendingCompany } from '../services/outbound/company-sender-access.js';
import { loadSenderIdentity, senderRecordOut } from '../services/outbound/sender-identity.js';

const ContactSchema = z.object({
  name: z.string().min(1).max(140),
  email: z.string().email().max(200),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  notes: z.string().max(1000).nullish(),
}).strict();

const SendSchema = z.object({
  contact_id: z.string().min(1).max(80),
  kind: z.enum(['transactional', 'marketing', 'invoice']),
  subject: z.string().max(300).optional(),
  body: z.string().max(20000).optional(),
  template_id: z.string().max(80).optional(),
  variables: z.record(z.string(), z.string().max(2000)).optional(),
  invoice_id: z.string().max(80).optional(),
  reply_to: z.string().email().max(200).optional(),
  /**
   * What the message looks like: a built-in id or one of the owner's own themes. Validated at
   * SHAPE only here; whether it exists is answered by GET /v1/outbound/themes, because a theme
   * that is missing is the default look rather than a refused send.
   */
  theme: z.string().max(40).optional(),
  from_name: z.string().max(140).optional(),
  /** Send as this company: its own SMTP identity is used when it has one. */
  company_id: z.string().max(80).optional(),
  /**
   * Send THROUGH the caller's own connected mailbox, so the message really leaves their Gmail or
   * Outlook and lands in their Sent Items. Must be their OWN connection and must carry the sending
   * permission; both are checked against the connection store, never taken from the request.
   */
  connection_id: z.string().max(80).optional(),
  /** A verified alias of that mailbox to send as. Checked against the provider, never trusted. */
  from_alias: z.string().email().max(200).optional(),
  /**
   * Optionally mark the message as machine-written, in a header. A level on its own, or a level
   * with the provenance record this node minted for the completion. Declaring it and then asking
   * for it to be left out is not possible: there is no parameter for that.
   */
  ai_disclosure: z.union([
    z.enum(['none', 'ai-assisted', 'ai-generated', 'autonomous']),
    z.object({
      level: z.enum(['none', 'ai-assisted', 'ai-generated', 'autonomous']),
      provenance_id: z.string().max(80).optional(),
    }).strict(),
  ]).optional(),
  /** Buttons, as data. The server builds the anchors; see SendInput.links for why. */
  links: z.array(z.object({
    label: z.string().max(120),
    url: z.string().url().max(600),
  })).max(10).optional(),
  /** Count opens of this message into a signal stream the sender owns. */
  signal_stream_id: z.string().max(64).optional(),
  /** The sender's own opaque token for this recipient. Never an address, never a name. */
  signal_subject: z.string().max(64).optional(),
  /** The language of the words the layout adds itself: the unsubscribe line and the sender footer. */
  locale: z.enum(['fi', 'en', 'es']).optional(),
  /** One picture across the top of the card. sendOutbound refuses it without https or alt text. */
  image_url: z.string().max(600).optional(),
  image_alt: z.string().max(200).optional(),
}).strict();

/**
 * What may leave this route. Two fields never do, for two different reasons:
 *   optOutToken is the RECIPIENT's capability (the unsubscribe link) — anyone holding it can
 *     unsubscribe that person, so it is theirs and not the owner's to see.
 *   emailHash is the server-internal join key promotion uses. It says nothing the caller does not
 *     already have (they sent the address), and publishing it would hand out a precomputed
 *     rainbow-table entry for an address on every read.
 * Written as a deny-list on a spread, which is the pattern that let emailHash out the moment the
 * column existed; the fields are named here so the next one added is a deliberate choice.
 *
 * A third leaves only for the owner in person: `ghii`, the account the address belongs to. It says
 * whether the address has an account here, which is the email lookup's answer, and the lookup is
 * limited per account (services/email/lookup-limit.ts) while saving a contact here is not, so an app
 * could otherwise save addresses in bulk and read the answers back. The owner still sees it here and
 * in their own address book.
 */
function publicContact(c: OutboundContactRecord, seesAccounts: boolean): Record<string, unknown> {
  const safe: Record<string, unknown> = { ...c };
  delete safe.optOutToken;
  delete safe.emailHash;
  if (!seesAccounts) delete safe.ghii;
  return safe;
}

/**
 * Who learns which addresses have an account here: the owner in person, and nobody acting in their
 * name (auth/effective-scopes.ts isOwnerInPerson). A send's `channel` says the same thing as a
 * contact's `ghii`, because only an address with an account here takes the inbox, so it follows the
 * same rule on the send, its log and its refusal.
 */
function seesAccounts(req: Request): boolean {
  return !!req.auth && isOwnerInPerson(req.auth);
}

/** A send-log row as this caller may read it: without `channel` unless they see accounts. */
function publicMessage(m: OutboundMessageRecord, sees: boolean): Record<string, unknown> {
  return sees ? { ...m } : logRowWithoutAccounts(m);
}

/**
 * An OutboundError as the envelope. When the refusal wrote a send-log row, `details` names it and the
 * next action is the log read that lists it, so a caller holding only the error can still find the
 * attempt: the id to match, and the status filter that narrows the list to rows like it.
 */
function sendErr(res: Response, config: AimeatConfig, e: unknown, sees = true): boolean {
  if (e instanceof OutboundError) {
    const hints = e.details
      ? [{
        description: `Find this attempt (${e.details.message_id}) in the send log`,
        method: 'GET',
        url: `/v1/outbound/log?status=${encodeURIComponent(e.details.status)}`,
      }]
      : undefined;
    // The channel tried, and a refusal by an inbox, say whether the address has an account here; see
    // seesAccounts() and services/outbound/outbound-error.ts.
    const { message, details } = sees ? e : refusalWithoutAccounts(e);
    res.status(e.statusCode).json(error(config.nodeId, e.code, message, e.statusCode, details ? { ...details } : undefined, hints));
    return true;
  }
  return false;
}

export function outboundRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const resolve = (req: Request): string => `${req.auth!.owner}@${config.nodeId}`;
  // The send's per-minute allowance is counted per account in sendOutbound (services/account/limits.ts),
  // so this route and the MCP tool share it (secaudit 2026-10, C5).

  // ── Contacts ──────────────────────────────────────────────────────────────

  router.post('/v1/outbound/contacts', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    try {
      const account = await requireSenderAccount(storage, resolve(req));
      const parsed = ContactSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_CONTACT', parsed.error.message));
        return;
      }
      const contact = await ensureContact(storage, resolve(req), parsed.data, account);
      emitChange('outbound', resolve(req));
      res.status(201).json(success(config.nodeId, { contact: publicContact(contact, seesAccounts(req)) }));
    } catch (e) {
      if (!sendErr(res, config, e, seesAccounts(req))) throw e;
    }
  });

  router.get('/v1/outbound/contacts', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    const owner = resolve(req);
    const page = Math.max(1, parseInt((req.query.page as string) ?? '1', 10) || 1);
    const perPage = Math.min(200, Math.max(1, parseInt((req.query.per_page as string) ?? '50', 10) || 50));
    const query = {
      ownerGhii: owner,
      optedOut: req.query.opted_out === 'true' ? true : req.query.opted_out === 'false' ? false : undefined,
      suppressed: req.query.suppressed === 'true' ? true : req.query.suppressed === 'false' ? false : undefined,
      tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
    };
    const [rows, total] = await Promise.all([
      storage.listOutboundContacts({ ...query, limit: perPage, offset: (page - 1) * perPage }),
      storage.countOutboundContacts(query),
    ]);
    const sees = seesAccounts(req);
    const contacts = rows.map(c => publicContact(c, sees));
    res.json(success(config.nodeId, { contacts, total }, undefined, { page, per_page: perPage, total }));
  });

  router.delete('/v1/outbound/contacts/:id', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    try {
      const contact = await requireOwnContact(storage, resolve(req), req.params.id as string);
      await removeOutboundContact(storage, contact);
      emitChange('outbound', resolve(req));
      res.json(success(config.nodeId, { removed: contact.id }));
    } catch (e) {
      if (!sendErr(res, config, e, seesAccounts(req))) throw e;
    }
  });

  // Owner-side opt-out toggle (the recipient's own path is the public unsubscribe link). It lifts the
  // mark the owner's side set, and answers 409 OPTED_OUT_BY_RECIPIENT for the recipient's own.
  router.post('/v1/outbound/contacts/:id/opt-out', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    try {
      const optedOut = req.body?.opted_out;
      if (typeof optedOut !== 'boolean') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'opted_out must be a boolean'));
        return;
      }
      const contact = await requireOwnContact(storage, resolve(req), req.params.id as string);
      const updated = await setOptOut(storage, contact, optedOut, 'sender');
      emitChange('outbound', resolve(req));
      res.json(success(config.nodeId, { contact: publicContact(updated, seesAccounts(req)) }));
    } catch (e) {
      if (!sendErr(res, config, e, seesAccounts(req))) throw e;
    }
  });

  // Bounce marking (a provider callback or the owner reading their bounce mailbox).
  // The third bounce suppresses the address; clearing is explicit with clear=true.
  router.post('/v1/outbound/contacts/:id/bounce', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    try {
      const contact = await requireOwnContact(storage, resolve(req), req.params.id as string);
      if (req.body?.clear === true) {
        const cleared = await clearBounces(storage, contact);
        emitChange('outbound', resolve(req));
        res.json(success(config.nodeId, { contact: publicContact(cleared, seesAccounts(req)) }));
        return;
      }
      const updated = await recordBounce(storage, contact);
      emitChange('outbound', resolve(req));
      res.json(success(config.nodeId, { contact: publicContact(updated, seesAccounts(req)) }));
    } catch (e) {
      if (!sendErr(res, config, e, seesAccounts(req))) throw e;
    }
  });

  // ── Send ──────────────────────────────────────────────────────────────────

  /**
   * Does this session hold `connections:use`?
   *
   * It reuses `scopeIsCovered` rather than comparing strings, because scope coverage understands
   * families and a hand-rolled `includes()` would quietly refuse a caller holding a broader word.
   * An owner session that is not acting as an agent or an app bypasses scopes, which is the same
   * rule every requireScope door keeps — written out here because this check is inside a handler
   * rather than in the middleware chain, and an exception the middleware makes has to be made here
   * too or the two doors disagree.
   */
  function holdsConnectionsUse(req: Request): boolean {
    const auth = req.auth;
    if (!auth) return false;
    if (isOwnerInPerson(auth)) return true;
    return scopeIsCovered(auth.scopes, 'connections:use');
  }

  router.post('/v1/outbound/send', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    try {
      const parsed = SendSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_SEND', parsed.error.message));
        return;
      }
      const b = parsed.data;
      const parsedDisclosure = parseDisclosure(b.ai_disclosure);
      if (parsedDisclosure && 'error' in parsedDisclosure) {
        res.status(400).json(error(config.nodeId, 'INVALID_DISCLOSURE', parsedDisclosure.error));
        return;
      }
      const disclosure = parsedDisclosure;
      // TWO WORDS FOR TWO ACTS. `outbound:send` says this caller may send in their owner's name;
      // using somebody's connected MAILBOX is the separate thing `connections:use` governs, and a
      // caller granted only the first must not reach the second by naming a connection here. Owner
      // sessions bypass scopes, as everywhere.
      if (b.connection_id && !holdsConnectionsUse(req)) {
        res.status(403).json(error(config.nodeId, 'SCOPE_REQUIRED',
          'Sending through a connected mailbox needs the connections:use permission as well as outbound:send.'));
        return;
      }
      // The same for an invoice: the attachment is a read of the owner's books (invoice-attachment.ts).
      if (b.invoice_id && !isOwnerInPerson(req.auth!) && !mayAttachInvoice(req.auth!.scopes ?? [])) {
        denyScope403(req, res, [INVOICE_ATTACH_WORD], INVOICE_ATTACH_REFUSAL);
        return;
      }
      // And the way it goes: an agent's mail of an invoice the owner approved another way waits (finance/internal/send-method.ts).
      if (b.invoice_id) {
        await requireInvoiceMailApproved({ config, storage }, resolve(req), b.invoice_id,
          { inPerson: isOwnerInPerson(req.auth!), principal: resolveIdentity(req.auth!, config.nodeId) });
      }
      const result = await sendOutbound(config, storage, resolve(req), {
        principal: resolveIdentity(req.auth!, config.nodeId),
        // An agent's own mailbox when it names one of its own; the owner's otherwise (feature-list audit 129).
        ...(b.connection_id ? { mailboxHolder: await mailboxHolderFor(storage, resolveIdentity(req.auth!, config.nodeId), resolve(req), b.connection_id) } : {}),
        contactId: b.contact_id, kind: b.kind,
        subject: b.subject, body: b.body,
        templateId: b.template_id, variables: b.variables,
        invoiceId: b.invoice_id, replyTo: b.reply_to, fromName: b.from_name,
        theme: b.theme,
        companyId: b.company_id,
        connectionId: b.connection_id, fromAlias: b.from_alias,
        ...(disclosure ? { aiDisclosure: disclosure } : {}),
        links: b.links, signalStreamId: b.signal_stream_id, signalSubject: b.signal_subject,
        ...(b.locale ? { locale: b.locale } : {}),
        ...(b.image_url ? { image: { url: b.image_url, alt: b.image_alt ?? '' } } : {}),
      });
      // 200 ONLY FOR A SEND THAT WENT OUT. A send the channel refused, or one with no transport,
      // is logged and then THROWN by sendOutbound as SEND_FAILED (502 or 503, the row and the reason
      // in details), and sendErr below answers it. It answered 200 with data.status 'failed' until
      // the developer decided otherwise on 2026-09-13, and a caller reading the status or `ok` took
      // a message nobody received for a sent one.
      // The channel says whether the address has an account here: only the owner in person reads it.
      const sees = seesAccounts(req);
      res.json(success(config.nodeId, {
        message: publicMessage(result.log, sees), ...(sees ? { channel: result.channel } : {}), status: result.status,
        // The record the message carries: the sender's own, attached or minted (aiprov D9).
        ...(result.aiProvenanceId ? { ai_provenance_id: result.aiProvenanceId } : {}),
      }));
    } catch (e) {
      if (!sendErr(res, config, e, seesAccounts(req))) throw e;
    }
  });

  // ── Themes ────────────────────────────────────────────────────────────────
  //
  // What a picker reads. The built-ins plus whatever the caller has stored under
  // `outbound.theme.*`, each already validated, so a surface can show "this one has a bad value"
  // BEFORE somebody sends with it. That is the whole reason this route exists rather than leaving
  // themes to a plain memory list: the send path deliberately never refuses over decoration, so
  // without a place that says what is wrong, a broken theme would be discovered by a customer.

  router.get('/v1/outbound/themes', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    const owner = resolve(req);
    const own = await storage.listMemory(owner, { prefix: 'outbound.theme.' });
    const mine = own.map((rec) => {
      const id = rec.key.slice('outbound.theme.'.length);
      const { tokens, problems } = validateTheme(rec.value);
      return { id, source: 'own' as const, tokens, ok: problems.length === 0, problems };
    }).filter((t) => isThemeId(t.id));
    // An owner's own name WINS over a built-in of the same id, exactly as the send path resolves it.
    // Listing both would show a person two rows and no way to know which one they would get.
    const overridden = new Set(mine.map((t) => t.id));
    const builtIn = BUILT_IN_THEME_IDS
      .filter((id) => !overridden.has(id))
      .map((id) => ({ id, source: 'built-in' as const, tokens: BUILT_IN_THEMES[id], ok: true, problems: [] }));
    res.json(success(config.nodeId, {
      default: DEFAULT_THEME_ID,
      fonts: FONT_NAMES,
      themes: [...builtIn, ...mine],
    }, [{
      description: 'Store your own theme',
      method: 'PUT',
      url: '/v1/memory/outbound.theme.{id}',
    }]));
  });

  // ── Sender identity ───────────────────────────────────────────────────────
  //
  // The footer a marketing email carries, read from the record the owner keeps (outbound.sender, or
  // outbound.sender.<company id> for a company) and VALIDATED, for the same reason the themes route
  // exists: the send path drops an unusable field rather than refusing the send, so a broken privacy
  // address would otherwise be found by a recipient. See services/outbound/sender-identity.ts.

  router.get('/v1/outbound/sender', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    const owner = resolve(req);
    const companyId = typeof req.query.company_id === 'string' && req.query.company_id ? req.query.company_id : undefined;
    const company = companyId
      ? await resolveSendingCompany(storage, owner, companyId, resolveIdentity(req.auth!, config.nodeId))
      : null;
    if (companyId && !company) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Company not found'));
      return;
    }
    const loaded = await loadSenderIdentity(storage, owner, company);
    // The record lives in the book owner's memory; only they can store it, so only they get the hint.
    const canWrite = !company || company.bookOwner === owner;
    res.json(success(config.nodeId, {
      key: loaded.key,
      found: loaded.found,
      ok: !!loaded.sender && loaded.problems.length === 0,
      sender: loaded.sender ? senderRecordOut(loaded.sender) : null,
      problems: loaded.problems,
    }, canWrite ? [{ description: 'Store the sender record', method: 'PUT', url: `/v1/memory/${loaded.key}` }] : undefined));
  });

  // ── Send log ──────────────────────────────────────────────────────────────

  router.get('/v1/outbound/log', requireAuth(), requireScope('outbound:send'), async (req, res) => {
    const owner = resolve(req);
    const page = Math.max(1, parseInt((req.query.page as string) ?? '1', 10) || 1);
    const perPage = Math.min(200, Math.max(1, parseInt((req.query.per_page as string) ?? '50', 10) || 50));
    // `?company=<id>` narrows the log to one company's sends, resolved to the organism its books
    // live under, as the voucher list does (services/finance/company-scope.ts). A send names no
    // seller, so a company with no organism matches nothing here, while GET /v1/finance/invoices
    // still finds the invoices that company sent as itself.
    let organismId: string | undefined;
    try {
      organismId = await resolveCompanyScope(storage, owner, req.query.company);
    } catch (e) {
      if (e instanceof FinanceError) {
        res.status(e.statusCode).json(error(config.nodeId, e.code, e.message));
        return;
      }
      throw e;
    }
    const query = {
      ownerGhii: owner,
      organismId,
      contactId: typeof req.query.contact_id === 'string' ? req.query.contact_id : undefined,
      kind: (['transactional', 'marketing', 'invoice'] as const).find((k) => k === req.query.kind),
      status: (['sent', 'failed', 'suppressed', 'skipped'] as const).find((s) => s === req.query.status),
      // `sent_by=me` is the question a colleague actually asks, and it is resolved here rather
      // than by the caller: a client that had to compose its own principal string would get it
      // wrong for an agent, whose sends are recorded under the agent's own GAII and not its
      // owner's. Any other value filters as given, which is how an owner reads one colleague.
      sentBy: req.query.sent_by === 'me'
        ? owner
        : (typeof req.query.sent_by === 'string' ? req.query.sent_by : undefined),
    };
    const [rows, total] = await Promise.all([
      storage.listOutboundMessages({ ...query, limit: perPage, offset: (page - 1) * perPage }),
      storage.countOutboundMessages(query),
    ]);
    const sees = seesAccounts(req);
    const messages = rows.map(m => publicMessage(m, sees));
    res.json(success(config.nodeId, { messages, total }, undefined, { page, per_page: perPage, total }));
  });

  // ── Public unsubscribe (token-based, NO auth — an opt-out behind a login is not one) ──

  // One limiter for both methods: the link and the one-click POST spend the same allowance per address.
  const unsubscribeLimit = rateLimit({ windowMs: 60_000, max: 30, keyBy: 'ip' });

  /** The recipient's own decision. It also takes over a mark the sender's side had already set. */
  async function unsubscribe(contact: OutboundContactRecord): Promise<void> {
    if (contact.optedOut && contact.optOutBy !== 'sender') return;
    await setOptOut(storage, contact, true, 'recipient');
    emitChange('outbound', contact.ownerGhii);
  }

  router.get('/v1/outbound/unsubscribe', unsubscribeLimit, async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!token || token.length > 100) {
      res.status(400).send('Invalid unsubscribe link');
      return;
    }
    const contact = await storage.findOutboundContactByToken(token);
    // Unknown token answers the same as success — the link must not confirm address existence.
    if (contact) await unsubscribe(contact);
    // Both forms on these pages go back to the address of the page itself, so the page holds no token and
    // is the same for every link.
    sendRecipientPage(res, ['Tilaus peruttu', 'Unsubscribed', 'Suscripción cancelada'],
      '<p>Et saa enää markkinointiviestejä tältä lähettäjältä. Laskut ja tilausvahvistukset toimitetaan edelleen.</p>'
      + '<p lang="en">You will no longer receive marketing messages from this sender. Invoices and order confirmations are still delivered.</p>'
      + '<p lang="es">Ya no recibirás mensajes de marketing de este remitente. Las facturas y las confirmaciones de pedido se siguen enviando.</p>'
      + '<form method="post" action=""><input type="hidden" name="subscribe_again" value="1">'
      + '<button type="submit" style="font:inherit;padding:.75rem 1.25rem;margin-top:1rem;cursor:pointer">'
      + 'Tilaa uudelleen / <span lang="en">Subscribe again</span> / <span lang="es">Volver a suscribirme</span></button></form>');
  });

  /**
   * RFC 8058 one-click unsubscribe. A mail program that shows its own unsubscribe button POSTs
   * `List-Unsubscribe=One-Click` to the address in the message's List-Unsubscribe header, which is
   * the same tokenised address the link uses, and expects the opt-out without a page or a redirect.
   * A POST, because link scanners fetch every GET in a message and must not unsubscribe anybody.
   * Same token, same limiter and the same answer for an unknown token as the GET; doing it twice is
   * the same as doing it once.
   *
   * The same address with `subscribe_again` in the body takes the unsubscribe back: the button on the
   * page above, or the recipient's own agent (security review, item 37.1). The token of the mail is the
   * proof for both acts. A one-click body always unsubscribes, whatever else it holds.
   */
  router.post('/v1/outbound/unsubscribe', unsubscribeLimit, async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!token || token.length > 100) {
      res.status(400).json(error(config.nodeId, 'INVALID_TOKEN', 'Invalid unsubscribe link'));
      return;
    }
    if (!(await isOneClickBody(req))) {
      if (!asksToSubscribeAgain(req)) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
          'Expected the RFC 8058 body List-Unsubscribe=One-Click, or subscribe_again=1 to take the unsubscribe back'));
        return;
      }
      const again = await storage.findOutboundContactByToken(token);
      // Only the recipient's own unsubscribe is lifted; the stop after bounces and the sender's own mark stay.
      if (again?.optedOut) {
        await setOptOut(storage, again, false, 'recipient');
        emitChange('outbound', again.ownerGhii);
      }
      if (req.accepts(['json', 'html']) !== 'html') {
        res.json(success(config.nodeId, { subscribed_again: true }));
        return;
      }
      sendRecipientPage(res, ['Tilaus on taas voimassa', 'Subscribed again', 'Suscripción activa de nuevo'],
        '<p>Peruutuksesi on poistettu. Lähettäjä päättää, lähettääkö se sinulle taas markkinointiviestejä.</p>'
        + '<p lang="en">Your unsubscribe is taken back. The sender decides whether to send you marketing messages again.</p>'
        + '<p lang="es">Tu cancelación ya no está activa. El remitente decide si vuelve a enviarte mensajes de marketing.</p>'
        + '<p><a href="">Peru tilaus / <span lang="en">Unsubscribe</span> / <span lang="es">Cancelar la suscripción</span></a></p>');
      return;
    }
    const contact = await storage.findOutboundContactByToken(token);
    // Unknown token answers the same as success, as on the GET: no address is confirmed.
    if (contact) await unsubscribe(contact);
    res.json(success(config.nodeId, { unsubscribed: true }));
  });

  return router;
}

/** The page a recipient reads after a press on the link of a mail, its title in Finnish, English and Spanish. */
function sendRecipientPage(res: Response, title: [string, string, string], body: string): void {
  const [fi, en, es] = title;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><html lang="fi"><head><meta charset="utf-8"><title>${fi} / ${en} / ${es}</title></head>`
    + '<body style="font-family:sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">'
    + `<h1>${fi} / <span lang="en">${en}</span> / <span lang="es">${es}</span></h1>${body}</body></html>`);
}

/** Whether the body asks to take the unsubscribe back: the page's form, or JSON. */
function asksToSubscribeAgain(req: Request): boolean {
  const v = (req.body as Record<string, unknown> | undefined)?.subscribe_again;
  return v === true || v === '1' || v === 'true';
}

/** The most of a multipart one-click body this reads; the real one is under 300 bytes. */
const ONE_CLICK_MAX_BYTES = 16 * 1024;

/**
 * Whether the POST carries `List-Unsubscribe=One-Click`. RFC 8058 says the body SHOULD be
 * multipart/form-data and MAY be urlencoded. The urlencoded form is parsed by the global body
 * parser (server.ts); multipart is not, so its raw bytes are read here, up to a small cap.
 */
async function isOneClickBody(req: Request): Promise<boolean> {
  const parsed = req.body as Record<string, unknown> | undefined;
  if (parsed && typeof parsed === 'object' && parsed['List-Unsubscribe'] === 'One-Click') return true;
  if (!/^multipart\/form-data/i.test(req.headers['content-type'] ?? '')) return false;
  let raw = '';
  for await (const chunk of req) {
    raw += typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf-8');
    if (raw.length > ONE_CLICK_MAX_BYTES) return false;
  }
  return /name="?List-Unsubscribe"?[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\nOne-Click\r?\n/.test(raw);
}
