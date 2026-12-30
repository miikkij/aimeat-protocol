/**
 * @file companies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entries for the company registry tools. A company on AIMEAT is a
 *   first-class entity the way an app is: registering one reserves {slug}.co.<apex>, and the
 *   record carries the legal identity every invoice prefills its seller party from.
 *
 *   These exist so an AI chat with the AIMEAT MCP can do the whole setup conversationally —
 *   register the company, fill in the business id / VAT id / address / bank details, publish a
 *   page, and point the address at it — instead of the founder retyping the same nine fields
 *   into a form. The copy-prompt buttons in the profile's Companies tab hand a chat exactly
 *   this workflow.
 *
 * @structure companyTools: AimeatToolDefinition[]
 * @usage import { companyTools } from './definitions/companies.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-26 — aimeat_company_update takes mail_without_protection (security review portion 79, F-2a53943bdb).
 *   2026-12-26 — IDENTITY_FIELDS says the limits of the address, the IBAN and the description.
 *   2026-12-26 — aimeat_company_list can hold another account's text: the bookings are visitors' words
 *     (security review portion 79, lead 2).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — booking_decision says what booker_mail in the answer means and what to do (item 37.5).
 *   2026-12-24 — aimeat_company_update takes the actions signatories_show and signatories_hide, and
 *     aimeat_company_list says who sees the confirmed signatories (`signatories.visibility`).
 *   2026-12-24 — The onboarding reminder answers recently_reminded and not_sent: one reminder a person and
 *     company in seven days (security review portion 52, F-ff371686bb).
 *   2026-12-23 — IDENTITY_FIELDS gains vat_status: whether the company is in the VAT register.
 *   2026-12-15 — aimeat_company_create and aimeat_company_list say that a server serving no company addresses
 *     gives the company no address (seventh chat walk).
 *   2026-12-15 — aimeat_company_create says the reserved address shows nothing until a page is published,
 *     names the two steps that put one there, and the answer's address_shows and next_step (sixth chat walk).
 *   2026-12-14 — aimeat_portfolio_publish names its answer: stored, served, published and note (third walk, 14.12).
 *   2026-12-13 — booking_decision says that an agent's decision is refused with PLACE_AGENTS_STOPPED during
 *     a place stop, and what to do (round 2 of F-2bbf6fb531, decided 2026-12-13).
 *   2026-12-05 — aimeat_company_update takes public_facts, booking and booking_decision, and
 *     aimeat_company_list takes public_for: a company's public facts and bookings (NextGen 2026-12 #7).
 *   2026-12-05 — aimeat_company_update takes action, storage_key and include_signatories, and
 *     aimeat_company_list says it answers `verification` (NextGen 2026-12 #17).
 *   2026-12-05 — aimeat_company_list takes `ai_act` (a company's AI Act status) and aimeat_company_update
 *     takes `ai_onboarding_reminder` (services/compliance/ai-act-status.ts; NextGen 2026-12 #3).
 *   2026-12-05 — IDENTITY_FIELDS gains peppol_id, the company's Peppol participant id (NextGen 2026-12 #5).
 *   2026-11-20 — An app front page's `target` is "owner/name" without `.html` (services/app-record/app-ref.ts).
 *   2026-10-18 — aimeat_company_front_page and aimeat_portfolio_publish take `access` (anyone, signed-in,
 *     organism:<id>): who may open the page; `kind` and `html` may be left out to change only that (V3.10).
 *   2026-10-18 — aimeat_company_front_page, aimeat_company_portfolio_publish and aimeat_portfolio_publish
 *     say they answer with publish_request when the node asks the owner first (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-12 — The six tools declare all three interfaces (agentEverywhere): each has a CLI dispatch
 *     definition (tool-dispatch/tool-call-defs-companies.ts) and the connector MCP registers it. They
 *     declared connectorMcp: false while the connector registered every one of them.
 *   2026-10-05 — aimeat_company_create and aimeat_company_update take ai_provenance and ai_provenance_id for
 *     the description (secaudit 2026-10, M3 follow-up; the developer's decision).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.1.0 — 2026-10-03 — aimeat_portfolio_publish takes `enable`: switches the person's page on.
 *   v1.0.0 — 2026-08-08 — Initial: list/get/create/update/front_page/portfolio_publish.
 */
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';

/**
 * Shared across create and update. All but `organism_id` are the seller-party snapshot an invoice
 * reads; that one is here because the REST route takes it, and a tool missing a field its own route
 * accepts answers "done" while writing nothing. The service refuses a value over its limit
 * (services/company/company-service.ts DETAILS), so the limits a value can meet are said here.
 */
export const IDENTITY_FIELDS = {
    organism_id: { type: 'string', description: 'The organism this company keeps its knowledge in. An empty string unlinks it.' },
    business_id: { type: 'string', description: 'Company registration number (Finnish Y-tunnus, e.g. "1234567-8").' },
    vat_id: { type: 'string', description: 'VAT number (e.g. "FI12345678").' },
    vat_status: { type: 'string', description: 'Whether the company is in the VAT register: "registered" or "not_registered"; an empty string when it is not known. With "not_registered" its invoices and quotes show no VAT rate, no VAT amount and no VAT number, and a line with a VAT rate above zero is refused (use vatCodeId "fi-exempt"). Ask the person; never conclude it from a missing VAT number.' },
    street_address: { type: 'string', description: 'Street address of the registered office, at most 70 characters. A longer value in any of these fields is refused and nothing is shortened.' },
    postal_code: { type: 'string', description: 'Postal code, at most 20 characters.' },
    city: { type: 'string', description: 'City, at most 70 characters.' },
    country: { type: 'string', description: 'ISO 3166-1 alpha-2 country code, exactly two letters (e.g. "FI").' },
    email: { type: 'string', description: 'Contact email shown to customers.' },
    phone: { type: 'string', description: 'Contact phone.' },
    iban: { type: 'string', description: 'Bank account in IBAN form — this is what an invoice tells the buyer to pay into. At most 34 characters without the spaces.' },
    bic: { type: 'string', description: 'Bank BIC/SWIFT.' },
    einvoice_address: { type: 'string', description: 'E-invoice address (Finnish OVT identifier) if the company receives e-invoices.' },
    einvoice_operator: { type: 'string', description: 'E-invoice operator/intermediary id (often a bank BIC, e.g. "NDEAFIHH").' },
    peppol_id: { type: 'string', description: 'Peppol participant id: the four-digit scheme, a colon and the identifier. A Finnish company uses scheme 0216 and its OVT code, e.g. "0216:003712345671". A malformed id answers INVALID_PEPPOL_ID.' },
    description: { type: 'string', description: 'One or two sentences about what the company does, at most 500 characters.' },
} as const satisfies AimeatToolDefinition['input'];

export const companyTools = [
    {
        name: 'aimeat_company_list',
        description: "The owner's registered companies, each with its id, slug, public address ({slug}.co.<apex>; null on a server that serves no company addresses), front-page setting, and legal-identity fields, and `verification`: whether the business id and the VAT number are checked from the public registers (with the register and the day), who may sign for the company (the confirmed signatories, a proposal that waits for the owner, and `signatories.visibility`: whether an organisation on this server that must by law identify the companies it deals with, and that knows the business id, sees the confirmed signatories now, and what that waits for), and the statements issued. Start here: every other company tool takes the id from this list. An empty list means the owner has not registered a company yet — aimeat_company_create is the first step. With `public_for` it answers one company's public side instead: the public facts as stored, the booking settings, whether this server has public facts and booking switched on, the address anyone reads the facts at, and the company's bookings from yesterday on, each with the booker's name and email (at most per_page, 100 by default). The booker's email is for the owner only: use it to answer that person, and do not copy it elsewhere. With `ai_act` set to a company id it answers that company's AI Act status instead of the list (use it when the owner asks \"what is our AI Act status and what is missing\"): one row per obligation of Regulation (EU) 2024/1689, each with `ref.article` (Art. 4 AI literacy, Art. 50 transparency, the apps' own statements, Art. 26(2) human oversight), `ref.text` (what the article asks and since when), `status` (evidence, check, missing or not_applicable), `text` (the evidence this node holds), `gap` (what is missing) and `fix` (where it is fixed). The people are the owner and the active members of the shared place the company is linked to; the people without a recorded AI onboarding are named only when the owner also leads that place. Say what the node holds and what is missing. Never say the company complies or is compliant, and tell the owner the table is a list of evidence and no legal advice (`note`). To remind the people without a recorded onboarding: aimeat_company_update with ai_onboarding_reminder.",
        // The tool states the writers (mcp/companies.ts): the owner, or unknown when bookings are in it.
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'List Companies', readOnlyHint: true },
        // Contacts (address book) — the owner's messaging graph, so the messaging scopes gate it:
        // reading the list / resolving an email rides messages:read; editing the book (save/remove)
        // rides messages:send (the same trust level as opening conversations on the owner's behalf).
        // The company registry: reading the owner's companies rides company:read; registering one,
        // filling in its legal identity, choosing its front page and publishing its page all write
        // to a PUBLIC address, so they ride company:write.
        scope: 'company:read',
        surfaces: ['agent'],
        input: {
            page: { type: 'number', description: 'Page number (default 1).' },
            per_page: { type: 'number', description: 'Companies per page (default 50, max 100). With public_for: the most bookings answered (default 100, max 200).' },
            public_for: { type: 'string', description: 'A company id from this list. Answers that company\'s public facts, booking settings and bookings instead of the list.' },
            ai_act: { type: 'string', description: 'A company id from this list: answer that company\'s AI Act status (obligation, evidence, gap) instead of the list.' },
        },
    },
    {
        name: 'aimeat_company_create',
        description: "Register a company, which immediately reserves its public address {slug}.co.<apex> — the same way publishing an app reserves an apps subdomain. The address shows NOTHING until a page is published there: it answers a not-found page, like an address nobody holds. So tell the person that, and that the next step is the page: aimeat_company_portfolio_publish publishes one whole HTML page and points the address at it, or aimeat_company_front_page kind \"app\" points it at one of their own published apps. The answer says the same in address_shows and next_step. A server that serves no company addresses reserves none: there the answer's company.address is null and address_shows says the company has no public address, so tell the person that and give them no address. Do not register a company only to get an address the person will not use: invoices and the company's public facts need the record, a page needs one of the two steps above. The slug is derived from the name unless given; a taken name answers SLUG_TAKEN and a reserved infrastructure label answers SLUG_RESERVED, so pick another and retry rather than treating it as a failure. Supplying the legal-identity fields here saves a follow-up aimeat_company_update, and they are what every later invoice prefills its seller party from." + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Register Company', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'company:write',
        surfaces: ['agent'],
        input: {
            name: { type: 'string', required: true, description: 'Trade name as it should appear on invoices (e.g. "Perustaja Oy").' },
            slug: { type: 'string', description: 'Address label. Defaults to a normalised form of the name (ä→a, ö→o, spaces→hyphens).' },
            ...IDENTITY_FIELDS,
            // About the description, the one free-text field: the front page and the company tools show it.
            ...aiProvenanceCatalogInput,
        },
    },
    {
        name: 'aimeat_company_update',
        description: "Fill in or correct a company's details. Every field is optional and only the ones passed are written, so this is safe to call repeatedly as a conversation gathers information — ask the owner for what is missing, then write just that. Passing an empty string clears a field. These values become the seller party on every invoice and the supplier block in the Finvoice e-invoice, so they must be the real registered details rather than plausible-looking ones: leave a field out when the owner has not stated it. The same tool writes the company's PUBLIC side. `public_facts` is what the company tells anyone who asks, also an AI with no account: opening hours, services, prices, contact details and frequent questions. It replaces the stored facts whole, so read them first with aimeat_company_list { public_for } and send every part again. Anyone reads them at the company's public address once the operator has switched public facts on; on a server that asks the owner before something becomes public, the answer contains publish_request. `booking` holds the booking settings, and only the fields sent change: a person with no account books a time of a service marked bookable, confirms through a link sent to their email, and the booking becomes a row in the workspace named in booking.workspace. Without a workspace the answer BOOKING_NEEDS_WORKSPACE carries the manifest to create one with aimeat_workspace_create. `booking_decision` accepts or declines a booking that waits for the owner, or cancels one, and the booker is told by email. `action` checks the company against the public registers, reads a proposal of its signatories from a trade register extract, shows or hides the confirmed signatories, or gets a signed statement of the checked details. You never confirm a signatory: the owner does that signed in themselves, at the confirm_url the proposal answers with." + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Update Company Details', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'company:write',
        surfaces: ['agent'],
        input: {
            company_id: { type: 'string', required: true, description: 'Company id from aimeat_company_list.' },
            name: { type: 'string', description: 'Trade name (the address is not renamed by this).' },
            ...IDENTITY_FIELDS,
            public_facts: { type: 'object', description: 'The company\'s public facts, whole: { time_zone: "Europe/Helsinki", opening_hours: { mon: [{ from: "09:00", to: "17:00" }], … sun }, closed_dates?: ["2026-12-24"], description?, contact?: { email, phone, address, website }, services?: [{ id: "haircut", name, description?, duration_minutes?, price?: { amount, currency: "EUR", unit?, vat_included? }, bookable? }], faq?: [{ q, a }], languages?: ["fi"] }. A weekday left out is closed. A bookable service needs duration_minutes. A field the schema does not know is refused by name.' },
            booking: { type: 'object', description: 'Booking settings; only the fields sent change: { enabled?: boolean, approval?: "auto" (accepted at once) | "owner" (waits for the owner), workspace?: { organism_id, ws, space }, min_notice_minutes?, max_days_ahead?, slot_step_minutes? }.' },
            public_answers: { type: 'boolean', description: 'Whether the company answers anyone, with no sign-in, from its public facts. False keeps the facts for the owner only, and booking stops with it. True is the default.' },
            booking_decision: { type: 'object', description: 'The owner\'s decision on one booking: { booking_id, decision: "accept" | "decline" | "cancel", message?: a sentence for the booker }. Take booking_id from aimeat_company_list { public_for }. The answer\'s booker_told says whether the booker was mailed; when booker_mail is there, the decision holds and the mail waits for the account\'s mail limit: send the same decision again after retry_after_sec, and only the mail goes. While a lead has stopped the agents\' work in the booking workspace\'s organism, your decision is refused with PLACE_AGENTS_STOPPED: tell the owner, who decides it signed in themselves, or decide after a lead starts the work again.' },
            mail_without_protection: { type: 'boolean', description: 'Whether the company\'s mail may go through its own mail server when that server gives no protected connection. True: the mailbox password then goes in plain text, so set it when the owner\'s request or your task covers that, and otherwise ask first. False (the default) sends nothing without protection. It is for the server that is set now: a change of server turns it off.' },
            ai_onboarding_reminder: { type: 'boolean', description: 'True sends a reminder to the people of the company who have no recorded AI onboarding (aimeat_company_list with ai_act names them) and changes nothing else. It records nothing for them: each person records their own. One person gets at most one reminder a week per company; `recently_reminded` in the answer names who got none now for that reason. Only an owner who also leads the linked shared place can send it.' },
            // About the description, when this call writes one.
            ...aiProvenanceCatalogInput,
            // The company's checked details and signatories (mcp/company-verification.ts).
            action: { type: 'string', enum: ['verify', 'signatories_propose', 'signatories_discard', 'signatories_show', 'signatories_hide', 'statement'], description: 'One act on the company, alone or after the fields of the same call. "verify": check the business id with the Finnish YTJ register and the VAT number with the EU\'s VIES; each identifier answers verified, not_found or not_checked (a register that does not answer is not_checked, not an error). "signatories_propose": read who may sign for the company from a trade register extract (storage_key); the proposal waits for the owner. "signatories_discard": throw the waiting proposal away. "signatories_hide": stop showing the confirmed signatories to an organisation that looks the company up by its business id; "signatories_show": show them again. Shown is the default; the list does not change. "statement": a statement of the checked details, signed by this server, with an address anyone can verify it at.' },
            storage_key: { type: 'string', description: 'With action "signatories_propose": the trade register extract (PDF or picture) as a PRIVATE file in your storage, uploaded with aimeat_storage_upload. It names people, so a public file is refused.' },
            include_signatories: { type: 'boolean', description: 'With action "statement": name the confirmed signatories in the statement. Name them when the owner\'s request or your task covers it, otherwise ask first: the statement is readable by anyone who has its address and cannot be taken back. Default false: it says only how many signatories there are and how the company signs.' },
        },
    },
    {
        name: 'aimeat_company_front_page',
        description: "Choose what the company's address serves, and who may open it: 'app' serves one of the OWNER'S OWN published apps (target \"owner/name\", e.g. \"alice/shop\"; someone else's answers FRONT_PAGE_NOT_YOURS), 'portfolio' serves the page published with aimeat_company_portfolio_publish, 'redirect' sends visitors to an absolute http(s) URL, and 'none' keeps the address reserved while serving nothing. Choosing 'portfolio' before a page exists answers NO_PORTFOLIO — publish first. `access` says who may open the front page: 'anyone' (the default), 'signed-in' (people signed in to this node; others are asked to sign in first) or 'organism:<organism id>' (only that organism's members; the owner must be a member). Ask the person which one they want. Send `access` without `kind` to change only who may open it. When the node asks the owner before making something public, pointing an address that serves nothing at a page open to anyone, or opening a served front page to anyone, leaves that one change waiting and answers with publish_request.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set Company Front Page', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'company:write',
        surfaces: ['agent'],
        input: {
            company_id: { type: 'string', required: true, description: 'Company id from aimeat_company_list.' },
            kind: { type: 'string', required: false, enum: ['app', 'portfolio', 'redirect', 'none'], description: 'What the address serves. Omit it only to change `access` alone.' },
            target: { type: 'string', description: '"owner/name" for kind app (e.g. "alice/shop"; "alice/shop.html" works too); an absolute URL for kind redirect; omit for portfolio and none.' },
            access: { type: 'string', required: false, description: 'Who may open the front page: "anyone", "signed-in" or "organism:<organism id>". Omit it to keep the current setting.' },
        },
    },
    {
        name: 'aimeat_company_portfolio_publish',
        description: "Publish a standalone HTML page as the company's public front page and point the address at it in one act. Send the WHOLE document (doctype through </html>) — it is served as-is on an isolated, session-less origin, so everything it needs must be inside it or loaded from this node. Style it with the node's theme variables rather than hardcoded colours so it follows light and dark mode, and keep it under the node's portfolio size limit (512KB by default). Re-publishing replaces the previous page. When the node asks the owner before making something public and the address serves nothing yet, the page is stored, the address stays as it is, and the answer contains publish_request.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Publish Company Page', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'company:write',
        surfaces: ['agent'],
        input: {
            company_id: { type: 'string', required: true, description: 'Company id from aimeat_company_list.' },
            html: { type: 'string', required: true, description: 'The complete HTML document to serve at the company address.' },
        },
    },
    {
        name: 'aimeat_portfolio_publish',
        description: "Publish this person's own welcome page — the page at their address, which is also their portfolio. Use it when they ask you to make their page, improve it, or change what it says: you write the HTML and publish it, they never copy or paste anything. Send the WHOLE document (doctype through </html>); it is served as-is on an isolated, session-less origin, so everything it needs must be inside it or loaded from this node. Style it with the node's theme variables rather than hardcoded colours so it follows light and dark mode. Re-publishing replaces the previous page, so read what is there first if they asked for a change rather than a rewrite. This is the person's page; the company equivalent is aimeat_company_portfolio_publish. `access` says who may open the page: 'anyone' (the default), 'signed-in' (people signed in to this node; others are asked to sign in first) or 'organism:<organism id>' (only that organism's members; the person must be a member). Ask the person which one they want; send `access` without `html` to change only that. When the node asks the owner before making something public, enable: true on a page never switched on, or access 'anyone' on a page that is on, leaves that one change waiting and answers with publish_request. The answer: `stored` (the page was saved), `served` (the address shows a page now), `published` (both: the page you sent is what the address shows), and `note`, which says why a stored page is not served yet and what switches it on.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Publish Your Welcome Page', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Stores a file, or takes one back — the same permission over the same namespace.
        scope: 'storage:write',
        // On `agent`: The person's own welcome page, beside the company one: same act, different owner.
        surfaces: ['agent'],
        input: {
            html: { type: 'string', required: false, description: "The complete HTML document to serve as this person's welcome page. Omit it only to change `access` alone." },
            enable: { type: 'boolean', required: false, description: 'true when the person approved the page and wants it public now: switches their page on, unless they switched it off themselves. Without it the page is stored and stays as switched as it was.' },
            access: { type: 'string', required: false, description: 'Who may open the page: "anyone", "signed-in" or "organism:<organism id>". Omit it to keep the current setting.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
