/**
 * @file src/data/library-packs/sdk-parties.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-parties.js: an app's own users without an AIMEAT account,
 *   who register with an e-mail address and become outside parties of the app's owner (plan
 *   doc-mvwxcas3dom3, D4.2). Its own file, spread into SDK_PACKS by library-packs/sdk.ts.
 * @structure PARTIES_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.1.3 - 2026-12-22 - aiDoc points 6 and 7: a full app answers every address alike, and the limits of the
 *     mailed links (security review portion 30). No library changed.
 *   v1.1.2 - 2026-12-14 - aiDoc: every call with its arguments and answer, parties.data.* included,
 *     read from the library source; one string in place of the line array. No library changed.
 *   v1.1.1 - 2026-11-15 - aiDoc point 6: the people one app holds (consent.app_party_max, 10 000), the 429
 *     a full app answers, and where the limit is read before building for a large audience.
 *   v1.1.0 - 2026-11-01 - aimeat-parties 1.1.0: AIMEAT.iam for every member, this library for the signup
 *     and the sign-in only; fetch() and the session event (WP9d).
 *   v1.0.0 - 2026-11-01 - Initial (plan doc-mvwxcas3dom3, D4.2).
 */
import type { LibraryPack } from './types.js';

export const PARTIES_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-parties',
    kind: 'sdk',
    category: 'core',
    title: 'Outside users of an app',
    description: 'Let people without an AIMEAT account register to your app with an e-mail address, sign in with a mailed link, and keep their own records in it. They are outside parties of the app\'s owner and never accounts of the node.',
    url: '/v1/libs/aimeat-parties.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-parties.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.parties',
    aiDoc: 'For an app whose users are NOT AIMEAT accounts: the buyers of a market place, the members of a club, the customers of a shop. Each registers with an e-mail address and becomes an outside party of the app\'s owner. The node decides everything; this library makes the calls. THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS (a refusal throws an Error with err.code and err.status, the node\'s message, or REQUEST_FAILED when the answer is not JSON; a page the node did not serve throws NOT_AN_APP): ready() → a Promise that resolves when a mailed link the page was loaded with (?aimeat_party_link=) has been opened and removed from the address; a used or expired link leaves the page signed out. signedIn() → boolean, whether this tab holds a session (kept in sessionStorage). registration() → { open, effective }, whether people may register now. signUp(email, displayName?) → 202 { sent: true, note }: a link is mailed to the address, valid for 30 minutes. signIn(email) → 202 { sent: true, note }, the same for an address that is not registered: a new link, for a person already registered. me() → { party: { uid, name, party_ref, app, display_name, kind, email?, status, created_at, verified_at, last_seen_at }, role, app }. signOut() → { signed_out: true }, and ends every session of the person here. AIMEAT.parties.fetch(path, opts?) → the node\'s parsed envelope { ok, data } or { ok: false, error }, never thrown, a request with the person\'s sign-in where path starts at /v1 (what AIMEAT.iam uses). data.get(key, { shared? }) → the value, or null when nothing is kept; data.set(key, value) → { key, stored: true, version, updated_at }; data.remove(key) → { key, deleted }. The mail link\'s language follows <html lang>, then the browser. THE FLOW: await AIMEAT.parties.ready() opens a mailed link the page was loaded with; const { open } = await AIMEAT.parties.registration() says whether people may register now; await AIMEAT.parties.signUp(\'person@example.org\') answers 202 and a link is mailed to the address; await AIMEAT.parties.signIn(\'person@example.org\') mails a new link, for a person already registered; if (AIMEAT.parties.signedIn()) { const me = await AIMEAT.parties.me(); } gives { party, role, app }; await AIMEAT.parties.signOut() ends every session of the person here. THE DATA OF ONE PERSON: one record per collection, at most 20 collections of 64 kB each (a key is 1 to 40 lowercase letters, digits, - or _). await AIMEAT.parties.data.set(\'cart\', { items: [...] }); const cart = await AIMEAT.parties.data.get(\'cart\') (null when nothing is kept); const prices = await AIMEAT.parties.data.get(\'prices\', { shared: true }) reads what the app shares to all; await AIMEAT.parties.data.remove(\'cart\'). A value over 64 kB throws TOO_LARGE, a 21st collection QUOTA_EXCEEDED. A person reads and writes only their own collections and reads the shared ones. The app writes a shared collection with its owner\'s session: PUT /v1/apps/{owner}/{app}/party-data-shared/{key} { value } (app:write; a null value deletes it). WHAT WILL SURPRISE YOU: 1. signUp() answers the same for an address already registered, so it never tells who is registered. Tell the person to open the link from their mail. 2. The signup works only when the node allows it (AIMEAT_PARTY_SELF_REGISTRATION) and the owner opened it for this app (PUT /v1/apps/{owner}/{app}/parties/registration { open: true }). Otherwise PARTY_REGISTRATION_OFF or PARTY_REGISTRATION_CLOSED: show "registration is closed", not an error. 3. A node that sends no mail answers MAIL_NOT_CONFIGURED: nobody could open the link. 4. The session is a token for THIS app only: no other app and no node route takes it. A 401 drops it, and signedIn() is then false. 5. The people are personal data the owner holds. The data map says so: "registers-parties" in machinery, or "registers": { "who": "...", "keeps": ["e-mail address", ...] }. 6. ONE APP HOLDS A LIMITED NUMBER OF PEOPLE: the node\'s consent.app_party_max, 10 000 unless its operator set another (1 to 1 000 000). A signup waiting for its link counts until its reservation runs out. A full app answers signUp() with 429 TOO_MANY_PARTIES, for a registered address too: tell the person the app is full now, and that a person who has registered before signs in. Before you build for a large audience, read the limit: GET /v1/apps/{owner}/{app}/parties with the owner\'s session answers limit { max, used, left } (aimeat_app_manage action parties). Say it to the owner when the audience can be bigger, so they ask the operator to raise it in time. 7. LINKS ARE LIMITED: one a minute to a person and 10 an hour to an address (more answers the same 202 and mails nothing; a link mailed before still works), and 30 signups, 30 signIn() calls and 30 opened links an hour from one network address, past which the call throws RATE_LIMITED: show its message, which says when to try again. ROLES AND WHAT A PERSON MAY DO: AIMEAT.iam, never this library. Use AIMEAT.iam for EVERY member, the account holders and the registered people alike, and this library for the signup and the sign-in only. Load this file BEFORE aimeat-iam.js; AIMEAT.iam then reads the signed-in person through AIMEAT.parties.fetch, so one init({ app, roles }) and one can()/guard() serve both: await AIMEAT.iam.init({ app: \'owner/market.html\', roles: { member: [\'buy\'], seller: [\'buy\', \'sell\'] } }); AIMEAT.iam.me().kind is \'party\' for a registered person, \'account\' otherwise; await AIMEAT.iam.guard(\'sell\', () => list()) asks the node, or the app\'s IAM extension. The app\'s IAM extension (config.app = this app) sees the person in ctx.caller: gaii and owner are `party:<owner>/ap-…@<node>`, ctx.caller.party names them, ctx.caller.member is their roster row. MemberAdmin shows the owner the registered people beside the account holders. AIMEAT.parties.fetch(path, opts) is a node request with the person\'s sign-in (what AIMEAT.iam uses). A sign-in that starts or ends sends the window event `aimeat-party-session`, with detail { signedIn }.',
    changelog: [
      { version: '1.1.0', date: '2026-11-01', summary: 'A fetch method carries the person\'s sign-in to the node for AIMEAT.iam, which now answers for a registered person as for an account holder; the window event aimeat-party-session when the sign-in starts or ends. Additive.' },
      { version: '1.0.0', date: '2026-11-01', summary: 'Initial: signUp, signIn, ready, me, signOut, registration, and data.get/set/remove over /v1/apps/{owner}/{app}/parties and party-data.' },
    ],
    interviewTriggers: ['register', 'sign up', 'customers', 'members without account', 'marketplace users', 'rekisteröityminen', 'asiakkaat', 'kauppapaikka'],
    sizeEstimate: '~4KB',
    status: 'preview',
    modelTier: 'needs-doc',
    proofs: [],
    promptGroup: 'core',
    promptLine: '- aimeat-parties.js — people without an AIMEAT account register to the app with an e-mail link and keep their own records in it (`AIMEAT.parties.signUp(email)`, `signIn`, `me`, `signOut`, `data.get/set/remove`). Sign-up and sign-in only: their roles and what they may do go through `AIMEAT.iam` like every other member (load this file first). Works only when the node and the app owner allow registration.',
  },
];
