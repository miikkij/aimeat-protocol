/**
 * @file src/tool-catalog/definitions/app-manage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_app_manage: every setting and read of one of the owner's apps, in ONE tool
 *   with an `action` parameter and a field list per action.
 *
 *   WHY ONE TOOL. The app catalogue could do about twenty things no MCP tool reached (verified
 *   2026-09-27, docs/internal/appcat-mcp-gaps.md in the main checkout), and the node already lists
 *   over 300 tools. The developer ruled on 2026-09-27: one tool with an action parameter, which also
 *   takes over ten small app tools (seo, marks, legal, screenshot, visitors, visitors_measure,
 *   versions, audit, ui_get, ui_set), so the list gets shorter while the capability grows.
 *
 *   ONE TABLE. APP_MANAGE_ACTIONS is the only place an action's fields, required fields, permission
 *   word and one-line summary are written. The catalog input, the description, the per-action
 *   permission check (catalog/action-scopes.ts) and checkAppManageInput(), which all three MCP
 *   interfaces call before anything else, are derived from it.
 * @structure APP_MANAGE_FIELDS · APP_MANAGE_ACTIONS · checkAppManageInput · appManageTools ·
 *   UI_DETAIL_PARAM · uiReadQuery
 * @usage
 *   const checked = checkAppManageInput(input);
 *   if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — listing and the visibility choice say that an unlisted app still opens to anyone who
 *     knows its address, and what limits that (consumer accounts phase 1, row 12).
 *   2026-12-25 — visitors without a filename names the trends, sources, search state and events it answers.
 *   2026-12-24 — visitors without a filename answers the statistics of all the caller's apps, in pages.
 *   2026-12-23 — marks takes `analytics` (the owner's Clarity and Google Analytics tags on the app, absent = on).
 *   2026-12-22 — subdomain_list: heldSince also marks a redirect whose app was removed.
 *   2026-12-21 — scope_allowance_remove says a scope the app's published version declares stays on
 *     every grant, and names grants_changed, grants_kept and note.
 *   2026-12-21 — errors names the browsers, the sign-in states and the failed loads each error carries,
 *     and without a filename answers every app of the caller's that has errors.
 *   2026-12-21 — legal: format statement and its fields conformance, checked, method, limitations,
 *     language and contact (wish-an-app-s-accessibility-statement-drafted-by-the-node-and-sho).
 *   2026-12-20 — spec_history and the `revision` field; spec_set names expected_revision over a spec
 *     that is there (wish-spec-set-kirjoitus-olemassa-olevan-specin-p-lle-vaatii-expec).
 *   2026-12-20 — settings.name and the structure_set filename say what the app does in plain words, never a
 *     coined brand word, a picture, a trademark or all capitals (services/app/new-app-name.ts).
 *   2026-12-20 — marks takes `errorReports` (the app's error reporter, absent = on); errors answers
 *     `collecting`.
 *   2026-12-20 — errors and errors_clear: the app's uncaught page errors, counted for its owner
 *     (services/app/error-reports.ts, routes/apps/errors.ts).
 *   2026-12-17 — dev_level: full names what it changes (how the app is offered) and what stays the
 *     owner's to write; it said "works on it as on their own app" (decision a of security review portion 23).
 *   2026-12-16 — move (filename, to): the app's addresses forward for good to another of the owner's apps and
 *     the app is deleted (services/app/move-ops.ts).
 *   2026-12-14 — icon_upload's storage_key may name a PNG of the owner, `<owner@node>/<key>`, for the owner's own agent.
 *   2026-12-12 — marks takes `feedback`: the app's feedback channel, off, on or hidden.
 *   2026-12-12 — The icon field says the picture is the installed icon on every device and the tab's
 *     icon, and that Android crops it to a circle, so its subject stays inside the middle 80 %.
 *   2026-12-07 — structure_clear: the owner removes an app's plan (DELETE .../structure).
 *   2026-12-07 — face_set's summary calls it the app's description for AIs and tells the AI to say so to the person.
 *   2026-12-03 — face_set writes the face in the app owner's own memory, and its answer names the
 *     record the address serves (services/app/agent-face-write.ts).
 *   2026-12-03 — filename and name state the new-app name rule for structure_set (services/app/new-app-name.ts).
 *   2026-11-28 — scenarios_set, the `scenarios` field and audit's `playtest` are gone: the node opens
 *     no app in a browser of its own for a test (Jouni, 2026-11-28, after secaudit2026nov26). A
 *     criterion's check "scenario" is a walk-through the builder makes in a browser of their own.
 *   2026-11-28 — criteria_set takes `still_hold` in place of `criteria`: evidenced lines checked
 *     again after an update, by their ids.
 *   2026-12-24 — compliance: `needs` and `unread` (security review portion 52, F-e0c20c7be6, F-7e88f1e0c8).
 *   2026-12-02 — compliance: what the law still asks of an app, or of the owner's apps
 *     (services/app/internal/compliance-check.ts).
 *   2026-12-01 — products_get, products_set, purchases and sale_check: what an app sells once to a buyer
 *     with no account, its sales and the check before real money (services/app/product-ops.ts).
 *   2026-11-27 — member_plan_set takes `sale`: the roles the owner sells, their price and renewal, and
 *     the owner's own Stripe Price ids (commerce/membership-sale.ts).
 *   2026-11-27 — scenarios_set and audit name the picture a scenario run answers per run at the
 *     phone and the desktop size, and say to use the node's browser before one of the caller's own.
 *   2026-11-27 — scenarios_set says what a scenario run gets (an account per size and theme, a
 *     run that goes on in the background when it is long) and that a scenario's criteria must exist first.
 *   2026-11-27 — `choices` names `frame` and `moments`, and a value takes 400 characters for the
 *     moments list (wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   2026-11-26 — scenarios_set and the `scenarios` field: the builder's playtest scenarios
 *     (services/app/scenarios.ts), run by audit with playtest.
 *   2026-11-26 — freshness: what beside the app is behind it (services/app/freshness.ts).
 *   2026-11-26 — criteria_set and the `criteria` field: the acceptance criteria inside the design spec
 *     (services/app/acceptance-criteria.ts).
 *   2026-11-26 — rollback: an earlier version back as the newest, with the reason in the audit log
 *     (services/app/rollback-ops.ts); `version` and `note` describe it.
 *   2026-11-20 — `filename` is the app's name without `.html`; the file name works too (services/app-record/app-ref.ts).
 *   2026-11-15 — icon_upload, with the icon and storage_key fields: the app's PNG icon over MCP, as
 *     POST /v1/apps/:owner/:filename/icon sets it; marks also answers whether the app can be installed
 *     and by whom (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti).
 *   2026-11-15 — parties takes limit and offset (a page of the people, 200 by default) and answers the
 *     app's cap: how many people it holds against the server's limit, and how many more it takes.
 *   2026-11-11 — The four agent_* actions say what they do since the approval path: a proposal, the
 *     agent the caller already has, the states of agent_status (services/app-agent-deploy.ts).
 *   2026-11-06 — settings takes `about` and `about_lang`: the owner's longer text about the app, shown on
 *     the app page under the description (TARGET-093).
 *   2026-11-01 — party_stop and party_resume: the owner stops a registered person and lets it in again (WP9d).
 *   2026-11-01 — member_set takes `party` (an outside party of the owner), and parties, party_remove and
 *     party_registration_set manage the people who register to the app without an account (plan D4.1 to D4.3).
 *   2026-10-30 — structure_set: proposals, the layouts and navigations the AI drew for the app; it takes ai_provenance and leaves it unused.
 *   2026-10-29 — structure_set: layout and nav take "custom" with a note, and a note takes 600 characters.
 *   2026-10-29 — The app's structure and plan from the first moment of building: structure,
 *     structure_set and plans over the structure routes, and the purpose, data, choices and now
 *     fields (wish-sovelluksen-rakenne-ja-tila-sivu-luonnoksesta-asti-josta-voi).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-31 — settings takes `screenshot_public`: show the screenshot of an app that opens for fewer
 *     people to everyone (secaudit2026oct31w2 round 10, W2-12).
 *   2026-11-22 — settings takes `tour_invite`: the one-time invitation to the app's guided tour.
 *   2026-10-25 — subdomain_list and subdomain_delete say what a held address is and that deleting it
 *     releases it (secaudit2026oct22, app-label-recycled-after-delete).
 *   2026-10-25 — subdomain_set takes `origin` (operator | publisher), the operator's decision
 *     on who a label belongs to (secaudit2026oct22).
 *   2026-10-18 — settings says it answers with publish_request when the node asks the owner first (V4).
 *   2026-10-18 — marks takes `info` (the app-info mark) and `tucked` (the marks start tucked away).
 *   2026-12-26 — `open_to` takes "owner": only the app's owner opens it.
 *   2026-10-17 — settings takes `open_to` (anyone, signed-in, organism:<id>): who may open the app.
 *   2026-10-15 — audit_keep: a number is set by an agent holding account:security, as the route allows; the text said it was always refused (feature-list audit 105).
 *   2026-10-13 — scope_allowance and scope_allowance_remove, with the `words` field: the permissions an
 *     app kept when the node moved to 4.0, and the owner taking one away (services/app-scope-allowance.ts).
 *   2026-10-12 — settings takes `listing` (listed, community, unlisted); `parked` stays as its older
 *     two-state form.
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   2026-10-02 — The design spec beside the app: spec, spec_set and spec_clear over the design-spec
 *     routes, and the markdown and expected_revision fields. A second builder had nothing that said
 *     what the app was (wish-sovelluksen-design-speksi-sovelluksen-l-helle-settings-contr).
 *   2026-10-02 — The development right from a chat: builders, builder_set and builder_remove over the
 *     dev-grants routes, and the dev_level field. An owner who asks their AI to let somebody develop
 *     an app got no tool for it and no address of the page that does it
 *     (wish-kehitysoikeus-sovellukseen-chatista-anna-jounille-p-sy-kehit).
 *   2026-10-01 — Keeping the audit log: `audit` takes `year` and answers the archived years and the
 *     limit in force; audit_archive moves the entries before a date into the archive; audit_keep
 *     reads or sets how much is kept (a deleting limit is the account holder's own, signed in).
 *   2026-10-01 — `email` says the invitation lives 7 days and carries a sign-up link, and that the
 *     answer gives acceptUrl when no email left.
 *   2026-10-01 — IAM round 2 on the member actions: member_set takes `email` and `locale` (a verified account's
 *     address approves it, any other address is invited by email), members takes `q`, `limit` and
 *     `offset`, member_plan_set takes `manage_roles`, and member_audit and member_invite_cancel are
 *     new. The roster actions name the managers beside the owner.
 *   2026-10-01 — The app's member roster: members, member_set, member_remove, member_decline,
 *     member_dismiss, member_plan_get, member_plan_set and member_sweep for the owner and their
 *     agents, member_me and member_request for anybody (routes/app-members.ts). New fields account,
 *     role, level, offerings, expires_at, roles, seats, terms, access, roster_visibility; days and
 *     note name their member meaning too (wish-manage-an-app-s-members-from-chat-mcp-cli-and-crewai-tools-f).
 *   2026-09-28 — config_get and config_set, with the `values` field: the config an app declares
 *     (services/app-config.ts).
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.0.0 — 2026-09-27 — Initial (wish-app-toiminnot-ilman-mcp-ty-kalua-ja-ty-kalujen-m-r-n-hallint).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { AimeatToolDefinition, ToolInputField } from './types.js';
import { agentEverywhere } from './types.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';

/** What the `detail` field of ui_get says, on every interface. */
export const UI_DETAIL_PARAM = 'For ui_get: names from the catalogue index to get IN FULL: component ids ("table", "statRow") or section names ("effects", "layouts", "ambients"). Omit it for the index alone.';

/** The query the connector and the CLI send the ui route: the index, and the named parts in full. */
export function uiReadQuery(detail: unknown): string {
    const names = Array.isArray(detail) ? detail.filter((d): d is string => typeof d === 'string' && !!d.trim()) : [];
    return '?catalogue=index' + (names.length ? '&detail=' + encodeURIComponent(names.join(',')) : '');
}

/** Every field any action takes. A field's description names the actions that read it. */
export const APP_MANAGE_FIELDS: Record<string, ToolInputField> = {
    filename: { type: 'string', description: 'The app\'s name, e.g. "shop" (its file name "shop.html" works too). For structure_set on an app not yet published, the name becomes its address and never changes: plain English that says what the app does, never a coined brand word, lowercase words joined by hyphens (a-z, 0-9 and -, 2 to 63 characters), e.g. "team-calendar"; any other is refused with APP_NAME_INVALID and a suggested name.' },
    owner: { type: 'string', description: 'The app\'s owner. Omit for your own apps; another owner\'s app needs a development grant, or is read only where the action is public.' },
    // seo
    index: { type: 'boolean', description: 'For seo: true makes the app findable in search engines, false takes it back out. Off until you ask.' },
    title: { type: 'string', description: 'For seo: title for search results and social cards. Empty derives it from the app name.' },
    description: { type: 'string', description: 'For seo: the search-result description (empty derives it). For settings: the app\'s own catalogue description.' },
    keywords: { type: 'array', description: 'For seo: keywords. Empty uses the app tags.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
    image: { type: 'string', description: 'For seo: absolute https URL for the social card. Empty uses the app screenshot.' },
    lang: { type: 'string', description: 'For seo: language tag such as "fi". Empty reads what the app declares.' },
    // marks
    badge: { type: 'boolean', description: 'For marks: false takes the "publish your own app" badge off the app; true puts it back.' },
    install: { type: 'boolean', description: 'For marks: false stops offering visitors to install the app in their browser; true offers it again.' },
    aiUse: { type: 'boolean', description: 'For marks: false takes the "Use with your AI" mark off the app (shown when it has public app tools or skills); true puts it back. The tools and skills stay public either way.' },
    info: { type: 'boolean', description: 'For marks: false takes the app-info mark off (the version, when it was last updated, what changed); true puts it back. An open page reloads itself on a new version either way.' },
    tucked: { type: 'boolean', description: 'For marks: true starts the optional marks tucked away until the pointer nears the corner; false starts them in view (the default). The AI label and the cookie mark are never tucked; a visitor\'s own choice wins.' },
    errorReports: { type: 'boolean', description: 'For marks: false serves the app without the error reporter and records no report for it, so its page errors no longer reach you; true (the default) collects them again. Errors already kept stay until errors_clear. The node\'s operator can switch the reporter off for every app.' },
    analytics: { type: 'boolean', description: 'For marks: false serves this app without the owner\'s Clarity and Google Analytics tags, for example an app children use or one with health data; true (the default) carries the tags the owner has set (aimeat_visibility_settings_set). The owner\'s other apps are not changed. While an app carries a tag its privacy notice does not name, the node adds a section about it to the notice.' },
    feedback: { type: 'string', enum: ['off', 'on', 'hidden'], description: 'For marks: the app\'s feedback channel. "on" shows the feedback mark on the app and takes feedback from signed-in people and their AIs; "hidden" takes feedback the same way without the mark (for an app with its own feedback button, which links to the feedback page); "off" (the default) takes none. Feedback arrives in the owner\'s Messages; read and handle it with aimeat_app_feedback_list.' },
    // legal
    kind: { type: 'string', enum: ['terms', 'privacy', 'imprint', 'refunds', 'accessibility', 'cookies', 'support'], description: 'For legal: which page. Omit to read where the app stands.' },
    format: { type: 'string', enum: ['markdown', 'html', 'url', 'statement'], description: 'For legal: markdown (rendered with every character escaped), html (served as written on the app\'s own origin), url (a link to where the page is), or statement (kind accessibility only: the node writes the accessibility statement from conformance, checked, method, limitations, language and contact, and keeps those facts so App Catalog shows them; no content).' },
    content: { type: 'string', description: 'For legal: the page text, the HTML document, or the absolute https URL. Not with format statement.' },
    remove: { type: 'boolean', description: 'For legal: true removes the named page.' },
    conformance: { type: 'string', enum: ['full', 'partial', 'none'], description: 'For legal with format statement: how far the app meets WCAG 2.2 level AA. Say partial or none when anything in limitations remains; full only when the check found nothing.' },
    checked: { type: 'string', description: 'For legal with format statement: the day the app was checked, YYYY-MM-DD. Check it first: walk it with the keyboard alone (every control reached by Tab with a visible focus, dialogs keep and return the focus, controls without words have a name, one h1), and run an automatic test such as axe-core if you can.', zod: z.string().max(10).regex(/^\d{4}-\d{2}-\d{2}$/) },
    method: { type: 'string', enum: ['self', 'outside'], description: 'For legal with format statement: self (the owner or their AI checked the app; the default) or outside (an independent assessor did).' },
    limitations: { type: 'array', description: 'For legal with format statement: what does not work for everyone, one plain sentence each in the statement\'s language, with the way around it where there is one. Required unless conformance is full. At most 40.', zod: z.array(z.string().max(600)).max(40) },
    language: { type: 'string', enum: ['en', 'fi', 'es'], description: 'For legal with format statement: the language the statement is written in (default en). Write limitations in the same language.' },
    contact: { type: 'string', description: 'For legal with format statement: where a person reports a barrier, an email address or an https address. Without it the statement points to the app\'s support page, and an app with neither is refused.', zod: z.string().max(320) },
    // audit
    limit: { type: 'number', description: 'For audit and member_audit: how many of the newest entries. Default 50, at most 500. For members: how many people per list on one page. Default 100, at most 500. For parties: how many registered people on one page. Default 200, at most 500. For visitors without filename: how many apps on one page. Default 50, at most 500.', zod: z.number().int().min(1).max(500) },
    // visitors
    days: { type: 'number', description: 'For visitors: the trailing window in days, 0 to 360 (without filename at most 90). 0 is today only. Default 30. For member_set: how many days the membership lasts, counted from now; omit it to use the role\'s term from the plan.', zod: z.number().int().min(0).max(36500) },
    on: { type: 'boolean', description: 'For visitors_measure: true starts counting who opens the app; false stops and keeps what was counted.' },
    geo: { type: 'string', enum: ['off', 'country', 'region', 'city'], description: 'For visitors_measure: the place kept for each person. Choose the coarsest that answers the question. Omit to keep what it was.' },
    // ui
    detail: { type: 'array', description: UI_DETAIL_PARAM, zod: z.array(z.string().max(INPUT_LIMITS.id)) },
    layout: { type: 'object', description: 'For ui_set: the WHOLE layout { v: 1, look?, nav?, blocks: [{ id, component, props }] }. It replaces what is there; read it first with ui_get.' },
    note: { type: 'string', description: 'For ui_set: one line on what this change was for. For member_set and builder_set: the owner\'s own note on the decision (at most 400 characters; the person does not see it). For member_request: your message to the owner, who sees it with the request. For rollback: why the version is put back, at most 400 characters; it goes into the audit log.' },
    to: { type: 'string', description: 'For move: the app that replaces this one, another of your apps published here, by its name (e.g. "family-home"). The moved app\'s addresses forward to its address.', zod: z.string().min(1).max(INPUT_LIMITS.name) },
    version: { type: 'number', description: 'For ui_restore: the layout version to put back (ui_set answers with the one it replaced). For rollback: the published version number to put back, earlier than the live one (versions lists them).', zod: z.number().int().min(1) },
    // settings
    name: { type: 'string', description: 'For settings: the app\'s display name. Changes it without a new version. For structure_set: the app\'s name while it is not published yet. Plain English that says what the app does, so someone who sees only the name knows it ("Competitor Watch", "Customer Register"); never a coined brand word alone or before a descriptive word, a picture that needs explaining, another company\'s trademark or all capitals.' },
    descriptions: { type: 'object', description: 'For settings: the description per language, { "fi": "…", "es": "…" }.', zod: z.record(z.string(), z.string().max(INPUT_LIMITS.description)) },
    about: { type: 'string', description: 'For settings: a longer text about the app for people, in markdown, 150 to 400 words: what it does, for whom and how it is used. The app page shows it under the description, also to a reader without JavaScript such as a search engine, headed "About this app" in the text\'s language. Write facts the app really has, and no instructions to an AI. Send about_lang with a new text. An empty string removes it.', zod: z.string().max(8000) },
    about_lang: { type: 'string', description: 'For settings: the language the about text is written in, such as "fi" or "en". The page states it to search engines.', zod: z.string().max(20) },
    listing: { type: 'string', enum: ['listed', 'community', 'unlisted'], description: 'For settings: where the app is listed. listed: everywhere, including search and other nodes. community: only in the community list of people signed in to this node, nowhere public. unlisted: only in your own list. A link opens the app in all three. Unlisted does not close the app and there is no private listing: anyone who knows the address opens it, unless open_to or access_code limits who may; for an app only the person opens, set open_to "owner". Say so to the person when they choose it.' },
    parked: { type: 'boolean', description: 'For settings: the older two-state switch. true is listing "unlisted", false is listing "listed". Prefer listing.' },
    forkable: { type: 'boolean', description: 'For settings: true lets anyone signed in fork the app into their own catalogue.' },
    access_code: { type: 'string', description: 'For settings: a code visitors must type to open the app. An empty string removes it. Never read back.' },
    open_to: { type: 'string', description: 'For settings: who may OPEN the app (listing is only who sees it in a list). "anyone": the link opens it. "signed-in": only people signed in to this node; others are asked to sign in first. "organism:<organism id>": only the members of that organism (you must be a member). "owner": only the app\'s owner, with the owner\'s own agents and apps; the app is then in nobody else\'s list or search, another account is told that there is no such app, and its sales and public tools stop while it is on. Ask the person which one they want before setting it.' },
    screenshot_public: { type: 'boolean', description: 'For settings: true shows the app\'s screenshot to everyone, also to people the app does not open for. false (the default) shows it only to the people who may open the app. It changes nothing for an app anyone may open. The app\'s icon is always public.' },
    tour_invite: { type: 'boolean', description: 'For settings: for an app whose published version has a guided tour (its aimeat-tour block), true (the default) invites a person who opens the app for the first time to the tour, once; false invites nobody. The tour button stays in the app\'s header either way. The answer includes tour_invite and has_tour.' },
    protection: { type: 'object', description: 'For settings: copy protection { obfuscate, domainLock, watermark, noRawDownload }, each true or false.', zod: z.record(z.string(), z.boolean()) },
    // screenshot_upload
    screenshot: { type: 'string', description: 'For screenshot_upload: the image as base64, at most 2 MB.' },
    screenshot_mime_type: { type: 'string', description: 'For screenshot_upload: image/png, image/jpeg or image/webp. Default image/png.' },
    // icon_upload
    icon: { type: 'string', description: 'For icon_upload: the PNG as base64, at most 1 MB, square, 512 x 512 is best. It becomes the installed icon on a phone and a computer and the browser tab\'s icon; Android crops it to a circle, so keep the subject inside the middle 80 %. Over about 1 KB, upload it with aimeat_storage_upload and give storage_key instead.', zod: z.string().max(1_400_000) },
    storage_key: { type: 'string', description: 'For icon_upload: the key of a PNG you stored with aimeat_storage_upload, in your own storage, or a PNG of your owner named "<owner@node>/<key>" that your owner made readable to their own agents (visibility owner, as aimeat_storage_download reads it). Its bytes are copied to the app owner\'s icon; the file stays where it is.', zod: z.string().max(INPUT_LIMITS.name) },
    // subdomains
    subdomain: { type: 'string', description: 'For subdomain_set and subdomain_delete: the subdomain label (e.g. "shop").' },
    target: { type: 'string', description: 'For subdomain_set: what it serves, "owner/filename" for an app or an absolute URL for a redirect.' },
    subdomain_kind: { type: 'string', enum: ['app', 'redirect'], description: 'For subdomain_set: app serves an app at the subdomain, redirect sends visitors to target.' },
    enabled: { type: 'boolean', description: 'For subdomain_set: false keeps the entry but stops serving it.' },
    origin: { type: 'string', enum: ['operator', 'publisher'], description: 'For subdomain_set on an existing entry: who the label belongs to. operator: your own site, served at <label>.<apex> and at its app address. publisher: a label a publish gave an app, served only at its app address. Set it for an entry the Security page lists as undecided.' },
    // bundled agents
    bundled_agent: { type: 'string', description: 'For agent_*: the name of an agent the app declares in its manifest.' },
    runner_agent: { type: 'string', description: 'For agent_deploy, agent_undeploy and agent_status: one of your own agents that sets agents up on its computer (a crew-forge). Omit it: the agent then reaches the owner as a proposal to approve, or the request acts on the agent you already have.' },
    organism_id: { type: 'string', description: 'For agent_deploy: the organism the deployed agent works in, when the app needs one.' },
    // config
    values: { type: 'object', description: 'For config_set: the fields to change, { "<field>": value }. A null puts a field back to its default; fields not named keep their values.' },
    // members (routes/app-members.ts)
    account: { type: 'string', description: 'For member_set, member_remove, member_decline, member_dismiss, builder_set and builder_remove: the person, as an account name ("bob"), their identity ("bob@node") or one of their agents. All three mean the same person. The person needs an account on this server; aimeat_contact_resolve_email finds the account name from an email address.' },
    dev_level: { type: 'string', enum: ['full', 'publisher', 'drafter'], description: 'For builder_set: how much the person may do to the app. drafter writes drafts and you publish them; publisher also publishes and keeps the app\'s name, description and look; full also changes how the app is offered (who may open it, its access code, listing, parking, forkability, protection). The data map, the app\'s skill, its description for AIs, search settings, marks and legal pages stay the owner\'s to write. No level deletes the app, changes its price or licence, or passes the right on. Use drafter unless the person asked for more.' },
    role: { type: 'string', description: 'For member_set: the role to give, in the app\'s own words (e.g. "member", "editor"). It starts with a letter and holds letters, digits, ".", "_" or "-", at most 40 characters. "owner" is refused: the owner already reaches everything.' },
    level: { type: 'number', description: 'For member_set: an optional rank inside the app, where a lower number is more power. Most apps leave it out.' },
    offerings: { type: 'array', description: 'For member_set: the offering ids this membership gives free access to. Omit it to use what the app\'s plan says for the role (member_plan_get).', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
    expires_at: { type: 'string', description: 'For member_set: when the membership ends, as a date such as "2026-12-31T00:00:00Z". It wins over days. An empty string means it does not end.' },
    roles: { type: 'object', description: 'For member_plan_set: each role and the offering ids a member in that role uses free, { "member": ["<offering id>"] }. A role with no entry gives nothing free.', zod: z.record(z.string(), z.array(z.string().max(INPUT_LIMITS.id))) },
    seats: { type: 'object', description: 'For member_plan_set: each role and how many people may hold it at once, { "editor": 3 }. A role with no entry has no limit.', zod: z.record(z.string(), z.number().min(0)) },
    terms: { type: 'object', description: 'For member_plan_set: each role and how long it lasts, { "member": { "days": 30, "renewal": "self-serve" } }. renewal is "manual", "self-serve" or "none" and says what is meant to happen. A role priced in sale is bought for days at a time and needs days.', zod: z.record(z.string(), z.object({ days: z.number().positive().optional(), renewal: z.enum(['manual', 'self-serve', 'none']).optional() })) },
    sale: { type: 'object', description: 'For member_plan_set: the roles you sell, { "member": { "amount": 4900000, "currency": "EUR", "renews": true, "stripePrices": ["price_..."] } }. amount is one period in 6-decimal micro-units (4.90 EUR is 4900000); the period is terms.<role>.days. renews false is a one-time payment. stripePrices are Price ids of your own Stripe account whose payments make the payer a member through your Stripe webhook. The money goes to your own Stripe account and no platform fee is taken. A person buys on the app\'s join page /v1/app-join?app=<owner>/<file>, an agent with a checkout line { kind: "membership", app: "<owner>/<file>", tool: "<role>" }. Omit sale to keep what is sold.', zod: z.record(z.string(), z.object({ amount: z.number().int().positive().optional(), currency: z.string().length(3).optional(), renews: z.boolean().optional(), stripePrices: z.array(z.string().max(255)).max(10).optional() })) },
    access: { type: 'string', enum: ['members-free', 'free', 'members-only'], description: 'For member_plan_set: who pays for the app\'s paid calls. members-free (default): members pay nothing, everybody else pays. free: nobody pays. members-only: only members have access at all.' },
    roster_visibility: { type: 'string', enum: ['owner', 'members'], description: 'For member_plan_set: who reads the roster. owner (default) or members, who then see names, roles and join dates only.' },
    manage_roles: { type: 'array', description: 'For member_plan_set: the roles whose holders manage the roster beside the owner: they approve, decline, change and remove roles that do not manage, invite by email and read the history. They never change the plan, run the sweep, or give or take away a managing role. Empty: the owner alone.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
    email: { type: 'string', description: 'For member_set, instead of account: an email address. When it belongs to a verified account on this server, that person is approved; any other address gets an invitation by email, valid 7 days, with a sign-up link: opening it makes the account with that address and a member at once. When no email could leave, the answer includes acceptUrl, the link to pass on yourself. Open invitations are listed by members and cancelled with member_invite_cancel, which also stops the link.' },
    locale: { type: 'string', enum: ['en', 'fi', 'es'], description: 'For member_set with email: the language of the invitation email. Omit it to use your own language.' },
    q: { type: 'string', description: 'For members: show only people whose account name, display name, email or note contains this text.', zod: z.string().max(100) },
    offset: { type: 'number', description: 'For members and parties: how many people to skip, for the next page. For visitors without filename: how many apps to skip (`next_offset`). Default 0.', zod: z.number().int().min(0) },
    before: { type: 'string', description: 'For member_audit: the time of the oldest entry you already have, to read the page before it. For audit_archive: a date or ISO time; the entries older than it move into the archive.' },
    year: { type: 'string', description: 'For audit: read that year\'s archived entries (four digits, e.g. "2026") instead of the active log. The audit answer lists the archived years.', zod: z.string().regex(/^\d{4}$/).max(INPUT_LIMITS.id) },
    keep: { type: 'string', description: 'For audit_keep: "all" keeps every entry of every app\'s audit log (nothing deleted), a whole number such as "1000" keeps that many newest entries per app and deletes the rest, "default" returns to the node default. Omit it to read the setting. A number deletes, so it takes the account:security permission: without it the number is refused, and the account holder sets it on the app page, signed in.', zod: z.string().max(20) },
    invite_id: { type: 'string', description: 'For member_invite_cancel: the invitation id, from the invites list of members.' },
    // the app's users without an account (routes/app-parties.ts; plan doc-mvwxcas3dom3, D4)
    party: { type: 'string', description: 'For member_set, instead of account or email: an outside party of the app\'s owner, party:<owner>/<name>@<node> (a person registered to the app, or a party of aimeat_party). The role gives no free access, because a party has no account.', zod: z.string().max(INPUT_LIMITS.id) },
    party_name: { type: 'string', description: 'For party_remove, party_stop and party_resume: the name of a person registered to the app (ap-..., from parties).', zod: z.string().max(40) },
    open: { type: 'boolean', description: 'For party_registration_set: true lets people without an account register to the app (when this server allows it), false closes the signup. For products_set: true opens the sale of the app\'s products, false closes it; omit it to keep what it is (a new record starts closed).' },
    products: { type: 'array', description: 'For products_set: everything the app sells once, replacing what was there: [{ "id": "card", "title": "Christmas card", "amount": 5000000, "currency": "EUR", "uses": 1, "valid_days": 60 }]. id is what the app buys by (a-z, 0-9, - and _). amount is in 6-decimal micro-units (5 EUR is 5000000), currency EUR or USD. uses is how many things one payment covers (default 1; more is a pack). valid_days is how long the right lasts after the payment; omit it for no end. At most 50.', zod: z.array(z.record(z.string(), z.unknown())).max(50) },
    status: { type: 'string', enum: ['open', 'paid', 'refunded'], description: 'For purchases: only the purchases in this state. Omit for all.' },
    // design spec (routes/apps/design-spec.ts)
    confirm: { type: 'boolean', description: 'For spec_set, in place of markdown: true says the design spec that is there still describes the app, and marks it current for the app\'s version without sending the text again. Use it after a publish that changed nothing the spec says.' },
    markdown: { type: 'string', description: 'For spec_set: the WHOLE design spec as one markdown document, at most 64 KB. It replaces what is there. When nothing in it changed, send confirm: true instead of the text. For face_set: the app\'s whole description for AIs as one markdown document, at most 256 KB; it replaces the description there.' },
    words: { type: 'array', description: 'For scope_allowance_remove: the scopes to take away from what the app kept when this server moved to 4.0, e.g. ["ext:invoke"]. Read them first with scope_allowance.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
    still_hold: {
        type: 'array',
        description: 'For criteria_set, in place of criteria: the ids of evidenced criteria you checked again at the app\'s version now, e.g. ["phone-layout", "empty-state"]. Each keeps its evidence and is marked checked at this version. Every id must name an evidenced line.',
        zod: z.array(z.string().max(40)).min(1).max(50),
    },
    criteria: {
        type: 'array',
        description: 'For criteria_set: the WHOLE list of acceptance criteria, at most 50; it replaces what is there. Each line: { id (short, lowercase, e.g. "empty-state"), text (one behaviour, one sentence), check ("lint", "scenario", "screenshot", "eval" or "person"), status ("open", "evidenced" or "waived"), evidence (with evidenced: what proved it), waived_reason (with waived: why the app ships without it) }.',
        zod: z.array(z.object({
            id: z.string().max(40),
            text: z.string().max(400),
            check: z.enum(['lint', 'scenario', 'screenshot', 'eval', 'person']),
            status: z.enum(['open', 'evidenced', 'waived']).optional(),
            evidence: z.string().max(400).optional(),
            waived_reason: z.string().max(400).optional(),
        })).max(50),
    },
    expected_revision: { type: 'number', description: 'For spec_set and criteria_set: the revision you read (spec answers it). For structure_set: plan.revision from structure. When the stored revision differs the write is refused with REVISION_MISMATCH and what is stored, so read again, keep what the stored text holds, and write from that. spec_set needs it whenever a spec is already there and the text differs (refused with REVISION_REQUIRED otherwise); criteria_set and structure_set write over whatever is there without it.', zod: z.number().int().min(0) },
    revision: { type: 'number', description: 'For spec_history: the earlier revision whose text you want, as the history lists it. Omit it for the list.', zod: z.number().int().min(1) },
    // the app's structure and plan (routes/apps/structure.ts)
    purpose: { type: 'string', description: 'For structure_set: who the app is for and the one job it does for them, in the person\'s words, at most 800 characters. An empty string clears it.', zod: z.string().max(800) },
    data: { type: 'object', description: 'For structure_set: the data in short, before the data map can be written: { "summary": "what the app keeps and whose it is", "personalData": "yes" | "no" | "unstated" }. Write it once the person has confirmed the data map questions.', zod: z.object({ summary: z.string().max(800), personalData: z.enum(['yes', 'no', 'unstated']).optional() }) },
    choices: { type: 'object', description: 'For structure_set: the choices made, keyed by layout (a layout preset id), nav (a navigation mode), look (an Atelier look id), genre (a Design Book id), visibility (listed, community, unlisted: out of the lists, and anyone who knows the address still opens it), frame (pages, tool, stage or reading) or moments (a comma-separated list of the moments the app asks of a person, such as "ask:signIn,propose:draft", "" for none), each { "value": "<id>", "state": "waiting" | "done", "note": "why" }, or null to clear it. The ids are the ones `values` in the structure answer lists; layout and nav also take the id of an option you drew in proposals, or "custom" with a note describing a screen no preset fits. A note on the person\'s choice is what they want changed in it. A choice nobody made stays unset, and the page says the AI decides. A choice you make yourself is built at once (state done); a choice the person made on the structure page waits for you, so build it and write the same value with state "done". Leave out the choices you are not changing.', zod: z.record(z.string(), z.union([z.object({ value: z.string().max(400), state: z.enum(['waiting', 'done']).optional(), note: z.string().max(600).optional() }), z.null()])) },
    proposals: { type: 'object', description: 'For structure_set: layouts (key "layout") and navigations (key "nav") you drew for THIS app, which the structure page shows first, each drawn as a sketch, with the node\'s presets after them; the person picks one by seeing it. Each key is a list of 1 to 4 options { "id": "board-side", "name": "Board and a side panel", "note": "one sentence on what it gives the person", "sketch": [rows top to bottom] }; a row is { "height": "s" (a strip) | "m" (a band) | "l" (the rest), "cells": 1 to 4 blocks side by side }, a block { "w": "full" | "main" (two shares) | "side" (one share) | "half" | "tiny", "label": "Turn and score", "tone": "ink" (a bar) | "sun" (the part the option is about) }. Labels in the person\'s language. A choice\'s value may name an option\'s id, in the same call too. Writing a key replaces its list; null clears it.', zod: z.record(z.string(), z.union([z.array(z.object({ id: z.string().max(40), name: z.string().max(60), note: z.string().max(400), sketch: z.array(z.object({ height: z.enum(['s', 'm', 'l']), cells: z.array(z.object({ w: z.enum(['full', 'main', 'side', 'half', 'tiny']), label: z.string().max(40).optional(), tone: z.enum(['ink', 'sun']).optional() })).min(1).max(4) })).min(1).max(6) })).min(1).max(4), z.null()])) },
    now: { type: 'string', description: 'For structure_set: what you are doing now, one line the structure page shows the person live, such as "Building the sign-up view". An empty string clears it.', zod: z.string().max(200) },
};

/** One action: its fields (true = required), its permission word (null = none), and one line. */
export interface AppManageAction {
    fields: Record<string, boolean>;
    scope: string | null;
    summary: string;
    /** At least one of these must be present (settings changes something). */
    oneOf?: string[];
    /** The action records an AI provenance declaration, so it takes the two provenance fields. */
    provenance?: boolean;
}

const F = (required: string[], optional: string[] = []): Record<string, boolean> =>
    Object.fromEntries([...required.map(f => [f, true] as const), ...optional.map(f => [f, false] as const)]);

const SETTINGS_FIELDS = ['name', 'description', 'descriptions', 'about', 'about_lang', 'listing', 'parked', 'forkable', 'access_code', 'open_to', 'screenshot_public', 'tour_invite', 'protection'];

/**
 * The member roster. Each action is one route of routes/app-members.ts and names the word that route
 * asks; the route checks it and decides who is the owner, so another owner's app is refused there.
 * Spread into APP_MANAGE_ACTIONS before the account-wide actions, so the operator actions stay last.
 */
const MEMBER_ACTION_SPECS: Record<string, AppManageAction> = {
    members: { fields: F(['filename'], ['owner', 'q', 'limit', 'offset']), scope: 'app:write',
        summary: 'the app\'s member roster: who holds which role, with display names, who asked to join and waits for your decision, who opened the app without a role, and the open email invitations. The owner, and members whose role the plan names as managing the roster read it all; when the plan shows the roster to members, a member reads names and roles only' },
    member_set: { fields: F(['filename', 'role'], ['owner', 'account', 'email', 'party', 'locale', 'level', 'note', 'offerings', 'days', 'expires_at']), oneOf: ['account', 'email', 'party'], scope: 'exchange:grant',
        summary: 'approve a person into a role, or change their role or end date, by account or by email (an unknown address is invited). The person is notified of a new membership and of a role change, and the plan\'s free access for the role is given to them; the answer says what was given and taken back. The owner, and members whose role the plan names as managing the roster; only the owner gives a managing role' },
    member_remove: { fields: F(['filename', 'account'], ['owner']), scope: 'exchange:grant',
        summary: 'remove a member: they are notified and the free access the membership gave them is taken back. A right to build the app stays. The owner, and members whose role the plan names as managing the roster; only the owner removes a manager' },
    member_decline: { fields: F(['filename', 'account'], ['owner']), scope: 'app:manage',
        summary: 'decline a request to join. The person is told, and may ask again after seven days; until then their ask is kept as declined. The owner, and members whose role the plan names as managing the roster' },
    member_dismiss: { fields: F(['filename', 'account'], ['owner']), scope: 'app:manage',
        summary: 'take a person off the list of people who opened the app without a role. It blocks nobody; they appear again on their next visit. The owner, and members whose role the plan names as managing the roster' },
    member_plan_get: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'what membership of the app means: the free access per role, seats, terms, who pays, who reads the roster, and which roles manage it. Owner only' },
    member_plan_set: { fields: F(['filename', 'roles'], ['owner', 'seats', 'terms', 'access', 'roster_visibility', 'manage_roles', 'sale']), scope: 'commerce:sell',
        summary: 'replace the whole membership plan (read it first with member_plan_get). It applies to approvals from now on; people approved before keep what they have until they are approved again. Owner only' },
    products_get: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'what the app sells once to a buyer with no account (a card, a level, a pack), and whether its sale is open. Owner only; anyone reads the public list at GET /v1/apps/{owner}/{filename}/products' },
    products_set: { fields: F(['filename', 'products'], ['owner', 'open']), scope: 'commerce:sell',
        summary: 'replace the products the app sells once, and open or close the sale. The money goes to the owner\'s own Stripe on Stripe\'s card page, and the page asks AIMEAT.commerce.isPaid(product, ref). The answer carries the sale check. Owner only' },
    purchases: { fields: F(['filename'], ['owner', 'limit', 'offset', 'status']), scope: 'commerce:sell',
        summary: 'the purchases of the app\'s products, newest first, in pages (limit default 50, at most 200): what each covers, whether it is paid, and the payment as the owner\'s Stripe names it. Owner only' },
    sale_check: { fields: F(['filename'], ['owner']), scope: 'commerce:sell',
        summary: 'the check before real money: whether the stored Stripe key is a live or a test key, whether a webhook secret is stored, what is for sale and whether the sale is open, a price Stripe refuses, the legal pages a seller owes, and what happens to test purchases. Each line says ok, warn or blocker and what to do. Owner only' },
    compliance: { fields: F([], ['filename', 'owner', 'limit', 'offset']), scope: 'app:write',
        summary: 'what the law still asks of the app: the legal pages it ought to have, its data map, its record of processing and the other compliance documents, its AI label and EU AI Act questions, and for an app that sells, the sale check. Each matter says whether a law requires it (must) or it is recommended (should), which law, what the server found, what to do with which tool, and the app page section that holds it; `prompt` is the text for the owner\'s own AI. A matter with `needs` is open and names the permission (compliance:read) that shows what its records say; `unread` names what the server could not read, so more may be open there. Fix, save and publish what the person\'s request or your task covers, and tell them in plain words what you changed; for the rest, explain the matter in plain words and ask first. Without a filename: the owner\'s apps with something open, those with a required matter first, a page of `limit` apps (default 50, at most 200) from `offset`; `next_offset` names the next page. Owner only' },
    member_sweep: { fields: F(['filename'], ['owner']), scope: 'exchange:grant',
        summary: 'close every membership whose end date has passed now, and take back its free access, instead of waiting for the hourly run. Owner only' },
    member_audit: { fields: F(['filename'], ['owner', 'limit', 'before']), scope: 'app:write',
        summary: 'the roster\'s history, newest first: who approved, declined, invited, changed a role or removed whom, and when, and every plan change. The owner, and members whose role the plan names as managing the roster' },
    member_invite_cancel: { fields: F(['filename', 'invite_id'], ['owner']), scope: 'app:manage',
        summary: 'cancel an open email invitation, so the address no longer becomes a member on sign-up. The owner, and members whose role the plan names as managing the roster; only the owner cancels an invitation into a managing role' },
    member_me: { fields: F(['filename'], ['owner']), scope: null,
        summary: 'your own standing in an app, yours or somebody else\'s: your role, whether you are the owner, and your request to join and its state' },
    member_request: { fields: F(['filename', 'owner'], ['note']), scope: 'social:write',
        summary: 'ask the owner of somebody else\'s app to make you a member. The owner is notified with your note; asking again replaces the note. A member is told they already are one' },
    parties: { fields: F(['filename'], ['limit', 'offset']), scope: 'app:write',
        summary: 'the people without an account who registered to the app (outside parties of yours), a page at a time, each with their e-mail address, state and role; whether the signup is open; and `limit`: how many people the app holds against the server\'s limit per app, and how many more it takes before a signup is refused. Owner only' },
    party_remove: { fields: F(['filename', 'party_name'], []), scope: 'app:manage',
        summary: 'remove one registered person: their sign-in ends at once, they leave the roster, and everything they kept in the app is deleted. Owner only' },
    party_stop: { fields: F(['filename', 'party_name'], []), scope: 'app:manage',
        summary: 'stop one registered person: their sign-in is refused at once and no new sign-in link is mailed, while their role and what they kept in the app stay. party_resume lets them sign in again. Owner only' },
    party_resume: { fields: F(['filename', 'party_name'], []), scope: 'app:manage',
        summary: 'let a stopped registered person sign in again, with the role and the data they had. A person who never opened the mailed link stays waiting for it. Owner only' },
    party_registration_set: { fields: F(['filename', 'open'], ['role']), scope: 'app:manage',
        summary: 'open or close the app\'s signup for people without an account, and with role the roster role they get. When this server asks its operator first (apps-ask), opening files a request and the signup opens when the operator approves. Owner only' },
};

/**
 * The development right: who, other than the owner, may build the app (routes/app-members.ts,
 * dev-grants). Over the route like the member actions, which decides that only the owner gives it.
 * The right over EVERY app of the owner is not here: its route takes the account holder in person,
 * so the summaries send the agent to the settings page the answers name.
 */
const BUILDER_ACTION_SPECS: Record<string, AppManageAction> = {
    builders: { fields: F(['filename'], []), scope: 'app:write',
        summary: 'who, other than you, may build the app, at which level, and who may build every app of yours; the answer gives the settings page where the owner sees and takes back these rights. Owner only' },
    builder_set: { fields: F(['filename', 'account', 'dev_level'], ['note']), scope: 'app:manage',
        summary: 'give a person the right to build the app with their own AI, or change their level. Use it when the owner asks to let somebody develop, edit or work on the app. The person is notified, every agent of theirs is covered, and the answer says what their AI does next and gives the settings page to pass to the owner. A right over every app of the owner at once is the account holder\'s own act on that page, never this tool. Owner only' },
    builder_remove: { fields: F(['filename', 'account'], []), scope: 'app:manage',
        summary: 'take the right to build the app back. A membership the person holds stays. Owner only' },
};

/**
 * The design spec beside the app (services/app/design-spec.ts): what the app is for, its screens,
 * where its data lives, what was decided and what is open, for everybody who builds it. Over the
 * route like the member actions, which decides who is inside the build (the owner, the owner's
 * agents, and everybody holding a development right) and that only the owner removes it.
 */
const SPEC_ACTION_SPECS: Record<string, AppManageAction> = {
    spec: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'read the app\'s design spec: the document that says what the app is for, its screens, where its data is stored, what was decided and what is open. Read it BEFORE you change an app somebody else owns or shares. The answer says whether the app has moved past the version the spec was written against (stale), and gives an outline to start from when nobody has written one. The owner and everybody who may build the app' },
    spec_set: { fields: F(['filename'], ['markdown', 'confirm', 'owner', 'expected_revision']), scope: 'app:write',
        summary: 'write the whole design spec with markdown (read it first with spec), or with confirm: true say that the one there still describes the app. Keep what is still true, change what is not, and write it back after every publish with what changed; the publish answer says when it has fallen behind. confirm: true marks it current for the app\'s version without the text. A text that replaces a spec names expected_revision, the revision you read; the answer\'s removed_lines lists what the replaced revision held that the text does not. The owner and everybody who may build the app' },
    spec_history: { fields: F(['filename'], ['revision', 'owner']), scope: 'app:write',
        summary: 'the kept earlier revisions of the design spec, newest first, who wrote each and when; with revision, that one with its text, to bring back lines a later write removed. The owner and everybody who may build the app' },
    freshness: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'what beside the app has fallen behind it, in one answer: the design spec (written against an older version), the acceptance criteria (open, or evidenced at an older version), the data map (missing), and each bound skill whose calls the app\'s tools now refuse. Each item behind says what to do. Read it before you change an app and after you publish one. The owner and everybody who may build the app' },
    criteria_set: { fields: F(['filename'], ['criteria', 'still_hold', 'owner', 'expected_revision']), scope: 'app:write',
        summary: 'write the app\'s acceptance criteria, the whole list (read it first with spec, where it is design_spec.criteria): what "correct" means for the app, one line each, with how it is proven (check: lint, scenario (a walk-through you make in the open app, in a browser of your own), screenshot, eval or person) and where it stands (status: open, evidenced with evidence that says what proved it, or waived with waived_reason). Write the lines with the person before you build; the empty, error and loading states, the phone width and both themes are where builds fall short. An open line holds no publish back; the answer\'s `acceptance_state` says whether the app is accepted at its live version (every line waived, or evidenced at that version). Everybody who may build the app writes it; only the owner waives a line. The spec must exist first. After an update, the lines evidenced at an earlier version that you checked again are confirmed with still_hold: [ids] in place of criteria: their evidence is kept and they are marked checked at the app\'s version now (writing the same list again does not do that)' },
    spec_clear: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'remove the design spec. Owner only: a builder corrects it with spec_set instead' },
    // The permissions the app kept when the node moved to 4.0 (services/app/scope-allowance.ts).
    scope_allowance: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'the permissions the app kept when this server moved to 4.0 because its code calls routes its aimeat-scopes declaration does not name: the scopes, the code that needs each, and the scopes its owner removed. The owner and everybody who may build the app' },
    scope_allowance_remove: { fields: F(['filename', 'words'], ['owner']), scope: 'app:manage',
        summary: 'take kept permissions away from the app: they leave the list and stay removed, and leave every live grant of the app, except a scope the app\'s published version declares in aimeat-scopes, which every grant keeps. The answer counts the grants changed (grants_changed) and kept (grants_kept) and says why (note). Owner only' },
};

/**
 * The app's structure and plan (services/app/structure.ts, services/app/plan.ts): the eight steps the
 * structure page shows, from the first moment of building, before any code or publish. Over the
 * route like the spec actions, which decides who is inside the build.
 */
const STRUCTURE_ACTION_SPECS: Record<string, AppManageAction> = {
    structure: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'the app\'s structure and status: eight steps (purpose, data, layout, look, build, builders, visibility, requirements), each with its state and one sentence on what to do, the plan with the choices the person made on the structure page, and page_url, the page to give the person. Read it before you build and after the person says they chose something. Works before the app is published' },
    // `provenance` so the check takes the two fields; neither is passed on, because the plan is the
    // node's record of a build and not content. The other write actions ask for them, and a cold run
    // that sent ai_provenance here out of habit was refused.
    structure_set: { fields: F(['filename'], ['owner', 'name', 'purpose', 'data', 'choices', 'proposals', 'now', 'expected_revision']), provenance: true, oneOf: ['name', 'purpose', 'data', 'choices', 'proposals', 'now'], scope: 'app:write',
        summary: 'write the app\'s plan; the fields you leave out stay. Call it FIRST when you start a new app, with name and purpose, and give the person page_url from the answer: the page shows them the steps and lets them pick a layout and a look if they want to. Draw two or three layouts of your own for this app in proposals, and the page shows them beside the presets. Then write data after the data map questions, now while you build, and a choice when you make one or have built the person\'s. The owner and everybody who may build the app' },
    structure_clear: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'remove one plan: a plan started under the name without .html first (one the app was never published as, which otherwise stays in the person\'s list of started apps), else the app\'s own plan. Only the plan goes: an app, its draft and its versions stay. The answer\'s `app` names the plan removed. Owner only' },
    plans: { fields: F([], []), scope: 'app:write',
        summary: 'the apps you have started, published or not, each with its step count and page_url' },
};

export const APP_MANAGE_ACTIONS: Record<string, AppManageAction> = {
    settings: { fields: F(['filename'], ['owner', ...SETTINGS_FIELDS]), oneOf: SETTINGS_FIELDS, scope: 'app:write',
        summary: 'change name, description, per-language descriptions, listing (listed, community for signed-in members only, or unlisted), who may open it (anyone, signed-in, or one organism\'s members), whether its screenshot shows to everyone, forkable, access code or copy protection, without a new version. When the node asks the owner before making something public, a change that would make the app public (listed, no code, open to anyone) is applied without that one field and answers with publish_request' },
    seo: { fields: F(['filename'], ['index', 'title', 'description', 'keywords', 'image', 'lang']), scope: 'app:write',
        summary: 'decide whether the app can be found in search engines (off until you ask) and what it says there; naming nothing reports where it stands' },
    marks: { fields: F(['filename'], ['badge', 'install', 'aiUse', 'info', 'tucked', 'errorReports', 'analytics', 'feedback']), scope: 'app:write',
        summary: 'switch the "publish your own app" badge, the install offer, the "Use with your AI" mark and the app-info mark, whether the marks start tucked away, whether the app reports its page errors to you (errorReports), whether it carries your Clarity or Google Analytics tag (analytics), and the feedback channel (off, on, hidden); naming nothing reports them. The answer\'s install block says who can install the app on a phone or a computer and whether it has its own PNG icon. Naming the reviewer who lifts the AI label is the account holder\'s own act and is not here' },
    legal: { fields: F(['filename'], ['kind', 'format', 'content', 'remove', 'conformance', 'checked', 'method', 'limitations', 'language', 'contact']), provenance: true, scope: 'app:write',
        summary: 'publish, replace or remove one of the app\'s legal pages (terms, privacy, imprint, refunds, accessibility, cookies, support), served under its address; no kind reports which pages it still ought to have. For the accessibility statement give format statement with conformance, checked, limitations and language, and the node writes the page in the EU model statement\'s order' },
    audit: { fields: F(['filename'], ['limit', 'year']), scope: 'app:write',
        summary: 'read the app\'s change log, newest first, with the archived years and the limit in force; year reads one archived year' },
    audit_archive: { fields: F(['filename', 'before'], []), scope: 'app:write',
        summary: 'move the app\'s log entries older than a date into the archive for their year. Nothing is deleted; audit with year reads them back' },
    audit_keep: { fields: F([], ['keep']), scope: 'app:write',
        summary: 'read or set how much of each app\'s audit log is kept. Everything is kept by default; "all" keeps it so, and a limit that deletes is the account holder\'s own decision' },
    versions: { fields: F(['filename'], ['owner']), scope: null,
        summary: 'list the version history (number, display version, size, created at)' },
    move: { fields: F(['filename', 'to']), scope: 'app:manage',
        summary: 'retire the app for another of your apps that replaces it: every address the app has (its own label and any other that serves it) forwards for good to the app named in `to`, and the app is deleted with everything it alone used, its own data included, as delete deletes it. No new address is made, so an app leaves at most the addresses it had; an app with no address of its own is refused (delete it instead). `to` is another app of yours published here, never an outside address. The owner only, and for an organism\'s app its owners and admins; a development right does not move an app' },
    rollback: { fields: F(['filename', 'version', 'note'], ['owner']), scope: 'app:write',
        summary: 'put an earlier version back when a release broke the app: its bytes are published again as the newest version, the broken one stays in the history, and the reason goes into the audit log. Every check on the bytes still holds; what the app owes beside them (design spec, data map, skill) is named in the answer and does not stop the rollback. audit counts the rollbacks of the last 90 days as failed changes. The owner and everybody who may publish the app' },
    lineage: { fields: F(['filename'], ['owner']), scope: null,
        summary: 'the fork tree: where the app came from and every fork made of it' },
    screenshot: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'render the published app in a real browser, store the picture as its thumbnail, and answer its URL so you can look at it' },
    screenshot_upload: { fields: F(['filename', 'screenshot'], ['owner', 'screenshot_mime_type']), scope: 'app:write',
        summary: 'set your own image as the thumbnail' },
    screenshot_clear: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'remove the thumbnail; the next scheduled run takes a new one' },
    icon_upload: { fields: F(['filename'], ['owner', 'icon', 'storage_key']), oneOf: ['icon', 'storage_key'], scope: 'app:write',
        summary: 'set the app\'s icon picture: the PNG a phone shows on its home screen when the app is installed (the emoji icon stays for the catalogue). Give icon (base64) or storage_key (a PNG you stored with aimeat_storage_upload). This is the only way to set it: a file you upload with aimeat_storage_upload stays in your own storage and never becomes the icon by itself, whatever its key. marks answers whether the app has one' },
    preview_link: { fields: F(['filename'], ['owner']), scope: 'app:write',
        summary: 'a short-lived link that opens the app\'s unpublished draft' },
    visitors: { fields: F([], ['filename', 'days', 'limit', 'offset']), scope: 'signals:read',
        summary: 'who opened the app and from where; read the answer\'s `reading` block before repeating a number. Without filename: the statistics of all your apps together and each app beside the whole, over at most 90 days: opens, people, AIs and bots per day, countries and places, the change between the last two weeks, when each app was published, in `quiet` the apps nobody opened in 30 days, in `trends` four weeks against the four before them with the risers and fallers, in `sources` where people came from by channel and by the link\'s utm_source and utm_campaign (counted from `sources.since` on), in `search` whether search engines may show each app, and in `events` the posts and other events of the window (an event beside a change is not its cause; to add one, write a line into the owner\'s memory record named in `events.key`, visibility owner); a page of `limit` apps (default 50) from `offset`, and every total covers all apps' },
    errors: { fields: F([], ['filename']), scope: 'signals:read',
        summary: 'without filename: every app of yours that has errors, the one that broke last first, each with its counts and newest errors (no stacks). With filename: the app\'s uncaught page errors, each distinct error once with how many times, when first and last, the app versions, the first stack lines, the browsers it happened in, whether the page was signed in or the owner\'s own, and the scripts that had failed to load with their HTTP status (all of them failed: a network or the node, not the app\'s code); no user data. `collecting` says whether new errors arrive (the node\'s switch and the app\'s marks errorReports). Read it when the owner says the app breaks, then fix the code' },
    errors_clear: { fields: F(['filename'], []), scope: 'app:write',
        summary: 'empty the app\'s error list once the errors are fixed, so a new one shows' },
    visitors_measure: { fields: F(['filename', 'on'], ['geo']), scope: 'signals:write',
        summary: 'switch visitor measurement on or off and choose how precisely a person\'s place is kept; say it in the app\'s privacy notice' },
    ui_get: { fields: F(['filename'], ['detail']), scope: 'memory:read',
        summary: 'read an Atelier app\'s screen layout and the component catalogue index' },
    ui_set: { fields: F(['filename', 'layout'], ['note']), provenance: true, scope: 'memory:write',
        summary: 'replace the WHOLE layout (read it first); the answer names the version it replaced' },
    ui_restore: { fields: F(['filename', 'version'], []), scope: 'memory:write',
        summary: 'put a replaced layout version back' },
    // The agent face (services/app/agent-face-write.ts): one of the four owed items, and the one the
    // appdev surface had no tool for.
    face_set: { fields: F(['filename', 'markdown'], []), provenance: true, scope: 'memory:write',
        summary: 'write the app\'s description for AIs (call it that to the person, never "agent face"), one of the four things an app owes: the markdown an AI reads at the app\'s address instead of the page. It replaces the description there. It is one PUBLIC record (apps.<filename>.agentface) in the app owner\'s own memory, also when an agent writes it, so it says what the app does, its views and how to act on it, never a person\'s records. The answer\'s `served` names the record the address serves after the write. The app\'s own code may also keep it current with AIMEATAgentFace.publish, which writes the same record' },
    config_get: { fields: F(['filename'], ['owner']), scope: null,
        summary: 'the config the app declares it needs: each field, its value (defaults filled in) and which required ones are still empty' },
    config_set: { fields: F(['filename', 'values'], []), scope: 'app:write',
        summary: 'change the app\'s config values, checked against what it declares; a managed package install allows it, since config is a setting' },
    cost: { fields: F(['filename'], ['owner']), scope: 'exchange:read',
        summary: 'what the app\'s contracts for other people\'s tools cost: per contract, and totals' },
    agent_deploy: { fields: F(['filename', 'bundled_agent'], ['owner', 'runner_agent', 'organism_id']), scope: 'task:write',
        summary: 'add an agent the app declares to your account: it becomes a proposal the owner approves (kind "proposed"; nothing exists before the approval). When you already have it, this starts it if it is stopped and publishes the app\'s newer definition to it (kind present, started or updated). With runner_agent, or when you have a crew-forge, it is a task for that runner instead' },
    agent_undeploy: { fields: F(['filename', 'bundled_agent'], ['owner', 'runner_agent']), scope: 'task:write',
        summary: 'stop your agent made from it (kind "stopped"; needs agent:write unless the owner asks in person); the agent and what it wrote stay. With a runner it is a task for the runner' },
    agent_instances: { fields: F(['filename', 'bundled_agent'], ['owner']), scope: null,
        summary: 'who runs an agent the app declares, with their public offers' },
    agent_status: { fields: F(['filename', 'bundled_agent'], ['owner', 'runner_agent']), scope: null,
        summary: 'your own copy: state (none, waiting, running, stopped), approval_url while it waits, whether it runs the app\'s current definition, and the permissions it holds or a proposal would ask for' },
    ...MEMBER_ACTION_SPECS,
    ...BUILDER_ACTION_SPECS,
    ...SPEC_ACTION_SPECS,
    ...STRUCTURE_ACTION_SPECS,
    grants: { fields: F([], []), scope: 'consent:manage',
        summary: 'the apps your owner has granted permissions to, with their permissions and spend; revoking one is the owner\'s own act on the Access page' },
    backup_export: { fields: F([], []), scope: 'app:write',
        summary: 'write a ZIP backup of all your apps to your private storage and answer its storage key (fetch it with aimeat_storage_download); restoring a backup is the owner\'s own act on the App Catalog page' },
    subdomain_list: { fields: F([], []), scope: 'operator:admin',
        summary: 'operator: the subdomains this server serves apps or redirects on; heldSince marks the address of a removed app, held for its owner, or a redirect whose app was removed' },
    subdomain_set: { fields: F(['subdomain'], ['target', 'subdomain_kind', 'enabled', 'origin']), scope: 'operator:admin',
        summary: 'operator: create or change one' },
    subdomain_delete: { fields: F(['subdomain'], []), scope: 'operator:admin',
        summary: 'operator: remove one; on a held address this releases it, and another owner\'s app may then get it' },
};

export const APP_MANAGE_ACTION_NAMES = Object.keys(APP_MANAGE_ACTIONS);

/** The provenance fields, which an action with `provenance` takes. */
const PROVENANCE_FIELDS = Object.keys(aiProvenanceCatalogInput);

/** The fields an action takes, required ones first, as the refusal lists them. */
function fieldList(action: AppManageAction): string {
    const names = Object.entries(action.fields).sort((a, b) => Number(b[1]) - Number(a[1]))
        .map(([f, req]) => (req ? `${f} (required)` : f));
    if (action.provenance) names.push(...PROVENANCE_FIELDS);
    return names.length ? names.join(', ') : 'none';
}

export type AppManageCheck =
    | { ok: true; action: string }
    | { ok: false; message: string };

/**
 * Check one call against its action's field list, and name everything wrong in one answer: an
 * unknown action, every missing required field, and every field the action does not take.
 * `extra` names parameters an interface adds itself (the connector's agent_name), which are ignored.
 */
export function checkAppManageInput(input: Record<string, unknown>, extra: string[] = []): AppManageCheck {
    const actionName = typeof input.action === 'string' ? input.action : '';
    const action = APP_MANAGE_ACTIONS[actionName];
    if (!action) {
        return { ok: false, message: `action must be one of: ${APP_MANAGE_ACTION_NAMES.join(', ')}.${actionName ? ` "${actionName}" is not one.` : ''}` };
    }
    const present = (f: string) => input[f] !== undefined && input[f] !== null;
    const missing = Object.entries(action.fields).filter(([f, req]) => req && !present(f)).map(([f]) => f);
    const allowed = new Set(['action', ...Object.keys(action.fields), ...(action.provenance ? PROVENANCE_FIELDS : []), ...extra, 'response_format']);
    const foreign = Object.keys(input).filter(f => present(f) && !allowed.has(f));
    const parts: string[] = [];
    if (missing.length) parts.push(`is missing: ${missing.join(', ')}`);
    if (foreign.length) parts.push(`does not take: ${foreign.join(', ')}`);
    if (!missing.length && action.oneOf && !action.oneOf.some(present)) {
        parts.push(`needs at least one of: ${action.oneOf.join(', ')}`);
    }
    if (!parts.length) return { ok: true, action: actionName };
    return { ok: false, message: `action "${actionName}" ${parts.join('. It ')}. Its fields: ${fieldList(action)}.` };
}

const DESCRIPTION = 'Manage one of your apps: its settings, search visibility, legal pages, visitors, screen layout, thumbnail, versions, forks, cost, bundled agents, members, who else may build it, and backup, in one tool. Two member actions work on somebody else\'s app: member_me reads your standing and member_request asks to join. Pick `action`; each action takes only its own fields, and a call with a missing or foreign field is refused with every problem named at once, so nothing is charged or changed. Actions:\n'
    + APP_MANAGE_ACTION_NAMES.map(n => `- ${n} (${fieldList(APP_MANAGE_ACTIONS[n]!)}): ${APP_MANAGE_ACTIONS[n]!.summary}.`).join('\n')
    + '\nPermissions are checked per action: an action needs the scope shown by the refusal, so an agent without app:write can still read versions, lineage and agent status.'
    + AI_PROVENANCE_TOOL_NOTE;

export const appManageTools = [
    {
        name: 'aimeat_app_manage',
        description: DESCRIPTION,
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        // Destructive because some actions are: ui_set replaces a layout, subdomain_delete and
        // screenshot_clear remove, an empty access_code clears one. Not idempotent: agent_deploy starts
        // a new task on every call. A client that confirms each call is the safe reading of a mixed tool.
        annotations: { title: 'Manage an App', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        surfaces: ['appdev', 'agent'],
        input: {
            action: { type: 'string', required: true, enum: APP_MANAGE_ACTION_NAMES, description: 'What to do. The description lists each action with its fields.' },
            ...APP_MANAGE_FIELDS,
            ...aiProvenanceCatalogInput,
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
