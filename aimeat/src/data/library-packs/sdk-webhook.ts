/**
 * @file sdk-webhook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-webhook.js, an app's call to an outside URL through the
 *   node's living-hooks extension. Its own file because library-packs/sdk.ts is at the line ceiling;
 *   placed in SDK_PACKS before aimeat-onto.
 * @structure WEBHOOK_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.0.5 - 2026-12-14 - aiDoc: every call with its arguments and answer (status() and read()'s
 *     answer), read from the library source. No library changed.
 *   v1.0.4 — 2026-10-21 — The aiDoc: a host on the operator's list binds by itself; one only on the
 *     person's own allowlist asks once.
 *   v1.0.3 — 2026-10-21 —The aiDoc says to store a key "for host X", and who makes the first use of one
 *     stored without a host.
 *   v1.0.2 — 2026-10-16 —The aiDoc says hosts() and allowHost() throw on a refused allowlist read and
 *     allowHost() then writes nothing (QA audit F6-04); changelog 1.1.0.
 *   v1.0.1 — 2026-10-13 — The aiDoc names ext:invoke: every send and read is an extension action, which
 *     node 4.0 refuses without the word.
 *   v1.0.0 — 2026-09-28 — Initial.
 */
import type { LibraryPack } from './types.js';

export const WEBHOOK_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-webhook',
    kind: 'sdk',
    category: 'core',
    title: 'Webhooks (send to an outside URL)',
    description: 'POST a JSON payload to an outside URL the person allows, or read one, through the node, with a key named rather than held',
    url: '/v1/libs/aimeat-webhook.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-webhook.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.webhook',
    aiDoc: 'The browser never calls a third-party URL itself: AIMEAT.webhook sends through the node, as the signed-in person, and the node calls out only to hosts that person allows. THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS: status() → { signedIn, reason } (reason is the sentence to show when nobody is signed in, else empty); send({ url (required), method? (\'POST\' (default) | \'PUT\'), headers?, body }) → { ok: true, status, ms } or { refusal: { code, message }, ms }; read({ url (required), path? (\'items[0].price\'), raw?, headers? }) → { value, fetchedAt, contentType, cached, ms } or { refusal: { code, message }, ms }; words(refusal) → the sentence to show the person (the node\'s own sentence first, else one per code, in the page\'s language); hosts() → [allowed host names] (the person\'s own list; the operator\'s hosts also apply and are not listed); allowHost(host) → the new list (host may be \'api.example.com\', \'https://api.example.com/x\' or \'.example.com\'; a value that is no host name throws err.code INVALID_INPUT). send() and read() never throw: signed out is { refusal: { code: \'SIGNED_OUT\' } }, a failed request \'UPSTREAM_FAILED\'. hosts() and allowHost() throw an Error with err.code when the node refused the read or the write. SEND: const r = await AIMEAT.webhook.send({ url: "https://hooks.example.com/in", method: "POST", body: { ... }, headers: { Authorization: "Bearer {{secret:EXAMPLE_TOKEN}}" } }). It NEVER throws: the answer is `{ ok: true, status, ms }`, or `{ refusal: { code, message }, ms }`; show AIMEAT.webhook.words(r.refusal) to the person. READ: AIMEAT.webhook.read({ url, path: "items[0].price" }) or { raw: true }. KEYS ARE NAMED, NEVER HELD: write `{{secret:NAME}}` in a header value and the node fills it from the signed-in person vault on the way out; tell the person the NAME and the HOST to store it for ("store NAME for host hooks.example.com" on their Access page, Secrets section, or aimeat_secret_set { name, value, host } through their AI), never draw a field for the key. A key stored without a host is bound by its first use. To a host on the operator\'s node-wide list that use binds by itself; to a host only on the person\'s own allowlist, only the owner signed in or an agent with secrets:manage makes it, and any other first use is refused with SECRET_HOST and names a page where the owner allows it with one press, once per key and host. THE ALLOWLIST: a host the person has not allowed is refused as ALLOWLIST_REFUSED with a sentence naming it. AIMEAT.webhook.hosts() lists the allowed hosts and throws with err.code when the node refused the read (an empty list means none are allowed); AIMEAT.webhook.allowHost("api.example.com") adds one, and when the current list cannot be read it throws and writes nothing (a leading dot, ".example.com", allows every subdomain) and must be called ONLY from a control the person presses, because every app and agent of this person may then send there. Limits are the node: a JSON body up to 256 kB, 60 sends a minute, headers Authorization, Content-Type, Accept, X-Api-Key, X-Requested-With and X-Living-* only. Scopes: ext:invoke for every send and read (they call the living-hooks extension action, which node 4.0 refuses without it), memory:write to send and to change the allowlist, memory:read to read: <meta name="aimeat-scopes" content="memory:read memory:write ext:invoke">.',
    changelog: [
      { version: '1.1.0', date: '2026-10-16', summary: 'CHANGED: hosts() throws with err.code when the node refused the allowlist read, and allowHost() then throws and writes nothing; only a missing record reads as an empty list. Before, a refused read let allowHost() store a list holding only the new host.' },
    ],
    interviewTriggers: ['webhook', 'post to', 'send to url', 'forward', 'integration', 'zapier', 'make.com', 'callback url', 'push data'],
    sizeEstimate: '~5KB',
    status: 'preview',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: '- aimeat-webhook.js — send a JSON payload to an outside URL the person allows, with a key named not held (`AIMEAT.webhook`)',
  },
];
