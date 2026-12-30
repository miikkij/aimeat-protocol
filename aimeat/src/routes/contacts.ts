/**
 * @file contact/contacts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Generic per-owner CONTACTS (address book) REST API — a thin HTTP layer over the
 *   shared core in services/contact/contacts.ts (also used by the MCP tools, so both surfaces behave
 *   identically). The address book is a PROJECTION over three sources: contact-consent rows (the
 *   DM first-contact gate, whose `origin` marks how a row arrived), the owner's DM conversation
 *   peers, and contact records — a person who may have no identity on this node at all.
 *   Reusable by any grant surface (organism invites, workspace grants, app grants, pickers).
 *   Email lookup is EXACT-match only (privacy-preserving hash), rate-limited.
 * @structure contactsRouter(config, storage): GET /v1/contacts (merged address book);
 *   POST /v1/contacts (save an identity OR a person); PATCH /v1/contacts/:contactId (what the
 *   owner knows about a person); DELETE /v1/contacts/:contactId (remove — never resets the DM
 *   gate); POST /v1/contacts/resolve (email → GHII exact match, or invite fallback signal);
 *   POST /v1/contacts/invite and /v1/contacts/invite/cancel (send and withdraw an invitation).
 * @usage app.use(contactsRouter(config, storage))
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-22 — POST /v1/contacts/invite/cancel: the sender withdraws an open invitation (security
 *     review portion 37, C10; Jouni, 2026-12-22).
 *   2026-12-10 — The rate limit reads its setting (rate_limits.email_lookup, rate_limits.contact_handles; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   2026-11-05 — PATCH /v1/contacts/:contactId admits the owner's agent holding messages:send, as
 *     DELETE does, and acts on the owner's address book (codebase analysis 2026-11-03, decision 13a
 *     of 2026-11-05: where two verbs of one path check differently, the looser side decides).
 *   2026-10-27 — POST /v1/contacts and PATCH /v1/contacts/:contactId check their bodies with
 *     validateBody (models/write-body-schemas.ts): a too-long or junk value is a 400 naming the field.
 *   2026-10-15 — POST /v1/contacts and DELETE /v1/contacts/:contactId admit the owner's agent holding
 *     messages:send, the word aimeat_contact_add and aimeat_contact_remove declare, and act on the owner's
 *     address book (feature-list audit #127).
 *   v1.7.2 — 2026-10-06 — POST /v1/contacts/handles refuses an app's draft origin (secaudit 2026-10
 *     follow-up, A2).
 *   v1.7.1 — 2026-10-05 — GET /v1/contacts answers listContactsFor (services/contact/contacts.ts), which the MCP
 *     tool calls too, in place of reaching this route over loopback (secaudit 2026-10, M6).
 *   v1.7.0 — 2026-10-01 — GET /v1/contacts admits an app grant, an agent or an ecosystem app holding
 *     contacts:read beside the owner in person, and reads the owner's own book for each of them
 *     (the developer's ruling of 2026-10-01). A caller that may not read the owner's mailbox gets the
 *     rows with the conversation columns empty, and ?include=together only with organism:read. The
 *     write endpoints are unchanged.
 *   v1.6.0 — 2026-09-26 — POST /invite admits the owner's agent holding messages:send beside the owner
 *     in person, as aimeat_contact_invite does and the connector's tool, which asks this door, now
 *     can; an app grant, an ecosystem app and a visitor from another node stay out.
 *   v1.5.1 — 2026-09-26 — POST /invite answers the account's lookup limit as the other doors do: 429
 *     RATE_LIMITED with Retry-After and retry_after_sec (the service counts each invitation).
 *   v1.5.0 — 2026-09-25 — The per-account lookup limit moves into the service, which a save by email
 *     also counts against (services/email-lookup-limit.ts); the resolve door's own limiter and the
 *     per-caller limiter on saves by email are gone, and a RATE_LIMITED refusal carries Retry-After.
 *   v1.4.0 — 2026-09-25 — POST /v1/contacts/resolve admits an agent holding messages:read beside the
 *     owner in person, and counts 20 lookups in 10 minutes per account, the owner and their agents
 *     together, keyed by the owner GHII instead of per caller.
 *   v1.3.1 — 2026-09-13 — A refusal carries its `details` (the handle send's failed attempt names its
 *     send-log row).
 *   v1.3.0 — 2026-09-13 — Every door here takes requireLocalSession(). A session signed in from
 *     another node carries the local part of its home GHII as `owner`, so the address book each door
 *     reached was the local account sharing that name, invitations included. Same fix, same reason
 *     and same suite as routes/messages.ts v1.12.0.
 *   v1.2.1 — 2026-09-06 — `contactKind` is `identityKind` and comes from services/account-name/local-identity.ts,
 *     which the DM send path now shares. No behaviour.
 *   v1.2.0 — 2026-08-30 — The Contacts page in the poster face: GET takes ?include=together,invites
 *     (shared organisms per person; the owner's open invitation per person without an account);
 *     GET /:contactId/together reads what the owner and one person have in common; POST /invite
 *     sends a person an invitation to join this AIMEAT with no organism behind it; saving a
 *     person by email now sits behind the same rate limit as the email lookup, since the saved
 *     record says whether the address has an account here.
 *   v1.1.0 — 2026-08-17 — TARGET-063: POST accepts { name, email, … } for a person the node does
 *     not have, PATCH edits that card, and the list reports `truncated` rather than stopping
 *     silently. No new authorization word: this is the owner's own address book, as before.
 *   v1.0.0 — 2026-07-16 — Initial: merged list, proactive save, gate-safe delete, email resolve.
 */
import { routeText } from '../utils/uri-decode.js';
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import { validateBody } from '../models/schemas.js';
import { ContactAddBody, ContactInviteCancelBody, ContactUpdateBody } from '../models/write-body-schemas.js';
import type { Storage } from '../storage/interface.js';
import type { OutboundContactLink } from '../models/outbound-schemas.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireRole, requireScope, requireLocalSession } from '../auth/middleware.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { usageLimitOptions } from '../config/usage-limits.js';
import { resolveIdentity } from '../utils/gaii.js';
import { callerOf } from '../middleware/caller.js';
import {
  ContactsError, listContactsMerged, listContactsFor, addContact, updatePersonContact, removeContact, resolveContactEmail,
  sendToContact, type AddContactInput,
} from '../services/contact/contacts.js';
import { identityKind } from '../services/account-name/local-identity.js';
import { contactTogether } from '../services/contact/contacts-together.js';
import { createContactInvitation, cancelContactInvitation, ContactInvitationError } from '../services/contact/invitations.js';
import { invitePublic } from '../services/invitations.js';
import { mintContactHandle, resolveContactHandle } from '../services/contact/handles.js';
import { resolveAppOriginTarget } from '../services/app-address/origin-target.js';

/** Links as the caller sent them. Shape only — what is ACCEPTABLE (http(s), caps, count) is the
 *  service's decision, made once in normalizeLinks rather than again per surface. */
function readLinks(raw: unknown): OutboundContactLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((l): l is { label?: unknown; url: unknown } => !!l && typeof l === 'object' && 'url' in l)
    .map((l) => ({ label: typeof l.label === 'string' ? l.label : '', url: String(l.url) }));
}

/** The request body for a save, in whichever of the two shapes the caller used. Anything that is
 *  not a well-formed shape is refused here rather than half-interpreted downstream. */
function parseAddInput(body: Record<string, unknown>): AddContactInput | null {
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  if (email) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return null;
    return {
      name, email,
      note: typeof body.note === 'string' ? body.note : null,
      tags: Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string') : undefined,
      links: readLinks(body.links),
      relation: typeof body.relation === 'string' ? body.relation : null,
    };
  }
  const raw = body.contact_id;
  if (typeof raw === 'string' && raw.trim()) return { contact_id: raw };
  return null;
}

export function contactsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);

  const sendErr = (res: Parameters<Parameters<Router['get']>[1]>[1], e: unknown): boolean => {
    if (e instanceof ContactsError) {
      // The account's email lookups are used up (services/email/lookup-limit.ts): say when to come back.
      const retry = (e.details as { retry_after_sec?: number } | undefined)?.retry_after_sec;
      if (e.code === 'RATE_LIMITED' && retry) res.setHeader('Retry-After', retry);
      res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
      return true;
    }
    return false;
  };

  /* ── GET /v1/contacts — the merged address book (consent rows ∪ DM conversation peers ∪ saved
   * people), enriched with kind + display name. ?state= narrows to one consent state (default
   * hides blocked, and excludes people, who have no consent state); ?q= filters on id, display
   * name, saved name or email.
   *
   * WHO. The owner in person, and anything acting in the owner's name that holds contacts:read: an
   * app grant, an agent, an ecosystem app (the developer's ruling of 2026-10-01). requireScope waves
   * the owner in person through and holds every other principal to the word, with a SCOPE_DENIED
   * refusal naming it. A session from another node stays out (requireLocalSession). Read-only: the
   * write endpoints below keep requireRole('owner').
   *
   * WHOSE BOOK. The owner's, always: ownerCoordinate collapses an agent's GAII, an app grant's or a
   * GEAI's identity to the owner GHII, so no caller names the book it reads.
   *
   * WHAT A SCOPED READER SEES. The row shape is the same for every caller. The conversation columns
   * are the owner's correspondence, so they are filled only for a caller that may read the owner's
   * mailbox (mailboxReaderOf: the owner in person, an app on messages:read, an agent on
   * messages:read-as-owner) and are empty otherwise. ?include=together lists the owner's organisms,
   * so it is answered only for the owner in person or a caller holding organism:read. The owner's
   * own card on each person (saved name, email, note, tags, links) stays: it is the owner's data and
   * the reason the word exists. ── */
  router.get('/v1/contacts', requireAuth(), requireLocalSession(), requireScope('contacts:read'), async (req, res) => {
    res.json(success(config.nodeId, await listContactsFor(storage, config, req.auth!, req.query)));
  });

  /* ── GET /v1/contacts/:contactId/together — what the owner and ONE person have in common: the
   * organisms both are active members of, the workspaces in them both may read, and the person's
   * agents here with the last message each exchanged with the owner. A person with an account
   * only; an agent's or an app's "together" is its owner's. ── */
  router.get('/v1/contacts/:contactId/together', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    const contactId = routeText(req.params.contactId);
    if (identityKind(contactId) !== 'ghii') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Together is read for a person with an account here: pass their owner@node id, or the owner of the agent or app'));
      return;
    }
    const ownerGhii = resolve(req);
    if (contactId === ownerGhii) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'That is your own account: pick a contact')); return; }
    const together = await contactTogether(storage, config, ownerGhii, contactId);
    res.json(success(config.nodeId, { contact_id: contactId, ...together }));
  });

  /* ── POST /v1/contacts/invite — invite a person to join this AIMEAT, no organism behind it. The
   * email goes out in the owner's name with their message; the accept link comes back so it can
   * be handed over when mail is off. Same throttle as the organism email invite, and the service
   * counts each invitation as an address lookup against the account (429 with Retry-After).
   *
   * WHO. The owner in person, or their agent holding messages:send, the word aimeat_contact_invite
   * declares; the connector's tool asks this door, so the node's tool, the connector's and REST give
   * one answer (the developer's ruling of 2026-09-26). requireRole('agent') admits the owner and their
   * agents and keeps an app grant and an ecosystem app out; requireScope then waves the owner in
   * person through and holds an agent to the word. A visitor from another node stays out
   * (requireLocalSession). ── */
  router.post('/v1/contacts/invite', requireAuth(), requireLocalSession(), requireRole('agent'), requireScope('messages:send'), rateLimit(usageLimitOptions(config, 'emailLookup')), async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const { invitation, acceptUrl, emailSent } = await createContactInvitation(storage, config, {
        inviterName: req.auth!.owner as string,
        email: typeof b.email === 'string' ? b.email : '',
        message: typeof b.message === 'string' ? b.message : null,
        locale: typeof req.headers['accept-language'] === 'string' ? req.headers['accept-language'] : undefined,
      });
      res.status(201).json(success(config.nodeId, { invitation: invitePublic(invitation), email_sent: emailSent, accept_url: acceptUrl }));
    } catch (e) {
      if (e instanceof ContactInvitationError) {
        // An invitation counts as an address lookup (services/email/lookup-limit.ts): say when to come back.
        const retry = e.details?.retry_after_sec;
        if (e.code === 'RATE_LIMITED' && retry) res.setHeader('Retry-After', retry);
        res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
        return;
      }
      throw e;
    }
  });

  /* ── POST /v1/contacts/invite/cancel — withdraw an open invitation the owner sent, named by
   * `invitation_id` or by the `email` it went to (in the body, as /invite and /resolve take an address,
   * so that no address is in a URL). The same callers as /invite: who may send one may withdraw one.
   * No address lookup is counted: the answer speaks of the owner's own invitations only. ── */
  router.post('/v1/contacts/invite/cancel', requireAuth(), requireLocalSession(), requireRole('agent'), requireScope('messages:send'), validateBody(ContactInviteCancelBody, config.nodeId), async (req, res) => {
    const b = (req.body ?? {}) as { invitation_id?: string; email?: string };
    try {
      const cancelled = await cancelContactInvitation(storage, req.auth!.owner as string, { invitationId: b.invitation_id, email: b.email });
      res.json(success(config.nodeId, { invitation: invitePublic(cancelled) }));
    } catch (e) {
      if (!(e instanceof ContactInvitationError)) throw e;
      res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
    }
  });

  /* ── POST /v1/contacts — save a contact, in either shape:
   *   { contact_id }              a bare local owner name, GHII, GAII or GEAI
   *   { name, email, … }          a person, who may have no identity on this node
   * A blocked contact stays blocked (409) — lift the block via Messages first. Saving a person by
   * email says on the record whether the address has an account here, the lookup's answer, so the
   * service counts it against the account's lookups (services/email/lookup-limit.ts); a save by id
   * is not an address question and is not counted.
   * WHO. The owner in person, or their agent holding messages:send, the word aimeat_contact_add
   * declares, as on POST /v1/contacts/invite: the node's tool, the connector's (which calls this route)
   * and REST give one answer, and the contact lands in the OWNER's address book whoever saves it
   * (feature-list audit #127). requireRole('agent') keeps an app grant and an ecosystem app out. ── */
  router.post('/v1/contacts', requireAuth(), requireLocalSession(), requireRole('agent'), requireScope('messages:send'), validateBody(ContactAddBody, config.nodeId), async (req, res) => {
    const input = parseAddInput((req.body ?? {}) as Record<string, unknown>);
    if (!input) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'Send either "contact_id" (an identity) or "name" + "email" (a person)'));
      return;
    }
    try {
      const saved = await addContact(storage, config, callerOf(req, config.nodeId, storage).ownerGhii, input);
      res.status(201).json(success(config.nodeId, {
        contact_id: saved.contact_id, kind: saved.kind,
        // `contact` stays the consent row it always was, so existing callers read back unchanged.
        contact: saved.consent ?? null, person: saved.person ?? null,
      }));
    } catch (e) { if (!sendErr(res, e)) throw e; }
  });

  /* ── PATCH /v1/contacts/:contactId — what the OWNER knows about a saved person (name, note,
   * tags, links, relation). Never touches opt-out, bounce or suppression: that is the recipient's
   * state, not the owner's note about them.
   * WHO. As DELETE below: the owner in person, or their agent holding messages:send, on the owner's
   * address book (codebase analysis 2026-11-03, decision 13a of 2026-11-05: the looser of a path's
   * verbs decides). ── */
  router.patch('/v1/contacts/:contactId', requireAuth(), requireLocalSession(), requireRole('agent'), requireScope('messages:send'), validateBody(ContactUpdateBody, config.nodeId), async (req, res) => {
    const contactId = routeText(req.params.contactId);
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const person = await updatePersonContact(storage, callerOf(req, config.nodeId, storage).ownerGhii, contactId, {
        name: typeof b.name === 'string' ? b.name : undefined,
        note: b.note === undefined ? undefined : (typeof b.note === 'string' ? b.note : null),
        tags: Array.isArray(b.tags) ? b.tags.filter((t): t is string => typeof t === 'string') : undefined,
        links: readLinks(b.links),
        relation: b.relation === undefined ? undefined : (typeof b.relation === 'string' ? b.relation : null),
      });
      res.json(success(config.nodeId, { person }));
    } catch (e) { if (!sendErr(res, e)) throw e; }
  });

  /* ── DELETE /v1/contacts/:contactId — remove from the address book WITHOUT resetting the DM
   * first-contact gate (a row with message history keeps its gate state as origin 'message').
   * WHO. As POST /v1/contacts: the owner in person, or their agent holding messages:send, the word
   * aimeat_contact_remove declares, acting on the owner's address book (feature-list audit #127). ── */
  router.delete('/v1/contacts/:contactId', requireAuth(), requireLocalSession(), requireRole('agent'), requireScope('messages:send'), async (req, res) => {
    const contactId = routeText(req.params.contactId);
    try {
      await removeContact(storage, callerOf(req, config.nodeId, storage).ownerGhii, contactId);
      res.json(success(config.nodeId, { removed: contactId }));
    } catch (e) { if (!sendErr(res, e)) throw e; }
  });

  /* ── POST /v1/contacts/handles — the picker's half of "an app may reach ONE person".
   *
   * Called by the apex picker page (public/contact-picker.html) after the OWNER chose somebody,
   * with the app's origin as the popup's opener reported it. The origin is resolved to a published
   * app by the one function that knows that binding, so an app cannot name another app; the chosen
   * contact is re-read from this owner's own address book, so a handle cannot be minted for a
   * contact they do not have. What comes back is a handle plus the little the app is allowed to
   * know — never the address. ── */
  router.post('/v1/contacts/handles', requireAuth(), requireLocalSession(), requireRole('owner'), rateLimit(usageLimitOptions(config, 'contactHandles')), async (req, res) => {
    const ownerGhii = resolve(req);
    const contactId = String((req.body ?? {}).contact_id ?? '');
    const appOrigin = String((req.body ?? {}).app_origin ?? '');
    if (!contactId || !appOrigin) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Body fields "contact_id" and "app_origin" are required'));
      return;
    }
    const target = await resolveAppOriginTarget(config, storage, appOrigin);
    if (!target.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_ORIGIN', `That origin does not serve an app on this node (${target.error})`));
      return;
    }
    // An app's draft origin runs code the owner has not published: it gets no handle to a contact.
    if (target.unpublished) {
      res.status(400).json(error(config.nodeId, 'INVALID_ORIGIN', 'That origin serves an unpublished draft, which does not get contacts.'));
      return;
    }
    // The contact has to be one this owner actually has. Reading it back from the projection is
    // also what decides `reachable`, so the answer the app gets is the address book's, not a claim.
    const { contacts } = await listContactsMerged(storage, ownerGhii);
    const chosen = contacts.find(c => c.contact_id === contactId);
    if (!chosen) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such contact'));
      return;
    }
    // A contact with no saved address cannot be written to through this handle, so no handle is
    // minted for one. Advertising a choice the spend would refuse is the "control that can never
    // work" failure TARGET-057 names, and the picker offers the same set for the same reason.
    if (!chosen.email) {
      res.status(422).json(error(config.nodeId, 'NOT_REACHABLE',
        'That contact has no saved address — an app can be given a person saved with an email'));
      return;
    }
    const handle = mintContactHandle({ ownerGhii, app: target.target, contactId });
    // Decision K1's shape, as GET /v1/connections uses it: the projection is the gate. An app
    // learns what it can act on and nothing it could use to identify the person elsewhere — the
    // address, the node id and the owner's own notes all stay on this side.
    res.status(201).json(success(config.nodeId, {
      handle,
      app: target.target,
      contact: {
        label: chosen.display_name ?? chosen.saved_name ?? chosen.contact_id,
        kind: chosen.kind,
        // What the node will actually do with it, not what the record happens to carry: an
        // identity here is written to in their AIMEAT inbox, anyone else by email.
        reachable: [chosen.kind === 'mail' ? 'email' : 'inbox'],
      },
    }));
  });

  /* ── POST /v1/contacts/handle/send — the app's half. The app spends a handle; the NODE sends.
   *
   * The address never reaches the app and the message never leaves through it: everything the
   * outbound door already enforces (opt-out, suppression, the daily ceiling, the append-only log)
   * applies unchanged, because this is that door with a handle in front of it rather than a second
   * way out. `outbound:send` is the word, because that is exactly the favour being asked. ── */
  router.post('/v1/contacts/handle/send', requireAuth(), requireLocalSession(), requireScope('outbound:send'), async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    // Both bindings are proven inside resolveContactHandle: this owner, and this app. A handle that
    // does not answer to both does not exist, and says so with the same 403 either way.
    const chosen = resolveContactHandle(String(b.handle ?? ''), ownerGhii, req.auth!.app);
    if (!chosen) {
      res.status(403).json(error(config.nodeId, 'INVALID_HANDLE', 'That contact handle is unknown, expired, or was not chosen for this app'));
      return;
    }
    try {
      const result = await sendToContact(config, storage, ownerGhii, chosen.contactId, {
        subject: typeof b.subject === 'string' ? b.subject : '',
        body: typeof b.body === 'string' ? b.body : '',
        kind: b.kind === 'marketing' ? 'marketing' : 'transactional',
      });
      res.json(success(config.nodeId, result));
    } catch (e) { if (!sendErr(res, e)) throw e; }
  });

  /* ── POST /v1/contacts/resolve — EXACT-match email → local owner. Hash equality, no enumeration;
   * the answer (an account or not, can be invited) is what the invite flow already tells.
   *
   * WHO. The owner in person, or their agent holding messages:read, the word the MCP tool has always
   * declared: the tool asks this door over loopback, so the two cannot disagree (the developer's
   * ruling of 2026-09-25). requireRole('agent') admits the owner and their agents and keeps an app
   * grant and an ecosystem app out, which requireScope alone would admit on the word; requireScope
   * then waves the owner in person through and holds an agent to the word. A visitor from another
   * node stays out (requireLocalSession).
   *
   * HOW OFTEN. 20 in 10 minutes per ACCOUNT, the owner and their agents together, a save by email
   * included. The service counts it (services/email/lookup-limit.ts), after these gates, so a refused
   * caller spends nothing. ── */
  router.post('/v1/contacts/resolve', requireAuth(), requireLocalSession(), requireRole('agent'), requireScope('messages:read'), async (req, res) => {
    try {
      const result = await resolveContactEmail(storage, resolve(req), ((req.body ?? {}).email ?? '').toString());
      res.json(success(config.nodeId, result));
    } catch (e) { if (!sendErr(res, e)) throw e; }
  });

  return router;
}
