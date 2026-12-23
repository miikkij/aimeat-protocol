/**
 * @file test/e2e-companies.ts
 * @description E2E for the company registry and the co origin: claiming {slug}.co.<apex>
 *   (slugify, reserved labels, the unique-index arbitration on a duplicate), the front-page
 *   contract (an app must be YOUR app; a redirect must be absolute; 'none' keeps the address
 *   reserved but unserved), the address the record reports, cross-owner isolation, cross-scope
 *   403, and the serving half: a company host serves its front-page app, a redirect front page
 *   301s, an unclaimed label 404s, and the invoice seller prefills from the company record.
 * @version-history
 *   2026-12-23 — 16 gives the server and its password again after 15b changed the host: the password does
 *     not follow to another host (Jouni, 2026-12-23, decision D4 of security review portion 31).
 *   2026-12-15 — Rule 2b: the created company, the refused duplicate and invoice, and the SMTP settings after
 *     an update and after another owner's refused write and delete are read back.
 *   2026-12-15 — 1b: the create answer says what the address shows (address_shows) and the step that puts a
 *     page there (next_step), and the address does answer not-found (sixth chat walk).
 *   2026-11-15 — Audit M168, 7b: an access-code-protected front page app answers 404 on the company address.
 *   2026-10-29 — 32, 33: a company address that keeps its holder clears nothing; the first visit after a
 *     deleted company's address passed to another account clears the old storage once (secaudit2026oct26
 *     round 8c, origin-handed-to-next-name-holder).
 *   2026-10-25 — 15b: a private-network SMTP host is refused with the setting named and accepted once
 *     the operator lists its network; 18b: a non-SMTP first line from the server is not passed back
 *     (secaudit2026oct22, sendAsCompany:smtp-host-address-class).
 *   v1.5.0 — 2026-08-31 — 8b: the server-side front-page reachability check (false for a host
 *     that resolves nowhere; somebody else's company id answers the uniform 404).
 *   v1.4.0 — 2026-08-23 — Phase 7: signing in at the company address. An app served as a company's
 *     front page can start the app-grant flow with a redirect on its own `{slug}.co.<apex>`, and the
 *     address binds to that one app — another owner's app naming it is refused by the binding, an
 *     unclaimed label and the bare co host by the origin check. All five failed before the two host
 *     checks learned the co family; the co host is a sibling of `apps.<apex>`, not a child.
 *   v1.3.0 — 2026-08-12 — `coFetch` opens its own socket so the company Host really arrives.
 *     It passed `Host` in a `fetch` headers bag, and undici drops that as a forbidden header, so
 *     every serving assertion reached the server as plain `localhost`. subdomain.ts v1.5.0 honours
 *     `x-co-origin` only on a Host in the co family, which turned the silent drop into 404s; the
 *     404-expecting cases had been passing on the same wrong request all along.
 *   v1.2.0 — 2026-08-08 — Phase 6: the company's own page (publish switches the front
 *     page, re-publish replaces, removal falls back to none, cross-owner refused).
 *   v1.1.0 — 2026-08-07 — Phase 5: the company's own SMTP identity (the password never leaves
 *     the server, an update without one keeps it, and a send really uses the company's server).
 *   v1.0.0 — 2026-08-07 — Company registry + co origin.
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-companies.ts

import { createHash } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import * as ed from '@noble/ed25519';
import { hostRequest } from './helpers/host-request.js';
import { ownerSignIn } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
/** The runner pins AIMEAT_CO_HOST for the spawned server; the suite must agree with it. */
const CO_HOST = process.env.AIMEAT_CO_HOST ?? 'co.localhost';
/** The port goes into the company Host the way a browser writes it on a non-80 server. */
const PORT = new URL(BASE).port || '80';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`✅ ${name}`);
  } catch (e) {
    failed++;
    console.log(`❌ ${name}: ${(e as Error).message}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
    });
    if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, 1200)); continue; }
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = { _raw: text }; }
    return { status: res.status, body };
  }
}

/**
 * A request that arrives on the company origin the way nginx delivers it: the company Host, plus
 * the `x-co-origin` marker and the label.
 *
 * Over `fetch` this could not be expressed. `Host` is a forbidden header name in undici, so the
 * one this function used to pass was dropped without a word and every request below arrived as
 * plain `localhost`. Since subdomain.ts v1.5.0 the marker is honoured only on a Host in the co
 * family, which is what a browser and nginx both send, so the helper opens the socket itself.
 */
async function coFetch(slug: string, path = '/'): Promise<{ status: number; body: string; location: string | null; contentType: string | null }> {
  const res = await hostRequest(BASE, path, `${slug}.${CO_HOST}:${PORT}`, {
    headers: { 'x-co-origin': '1', 'x-subdomain': slug },
  });
  return {
    status: res.status,
    body: res.body,
    location: res.header('location'),
    contentType: res.header('content-type'),
  };
}

(ed as any).hashes.sha512 = (...msgs: Uint8Array[]) => {
  const h = createHash('sha512');
  for (const m of msgs) h.update(m);
  return new Uint8Array(h.digest());
};
async function signMsg(privB64: string, msg: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}

async function makeOwner(name: string): Promise<{ token: string; ghii: string; owner: string; privKey: string }> {
  const owner = `${name}${Date.now().toString(36).slice(-6)}`;
  for (let attempt = 0; ; attempt++) {
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: owner, password: 'CompanyTest1234' }) });
    if (reg.status === 429 && attempt < 8) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    assert(reg.status === 201, `registration failed: ${reg.status} ${JSON.stringify(reg.body)}`);
    const privKey = reg.body.data.private_key as string;
    const tok = await ownerSignIn(BASE, owner, 'CompanyTest1234');
    assert(tok.status === 200, `token failed: ${tok.status}`);
    return { token: tok.body.data.token as string, ghii: `${owner}@${NODE_ID}`, owner, privKey };
  }
}

async function makeNarrowAgent(ownerCtx: { token: string; owner: string }): Promise<string> {
  const name = `narrow${Date.now().toString(36).slice(-5)}`;
  const reg = await json('/v1/agents', {
    method: 'POST', headers: authed(ownerCtx.token),
    body: JSON.stringify({ name, owner: ownerCtx.owner, scopes: ['memory:read'] }),
  });
  assert(reg.status === 201, `agent registration failed: ${reg.status}`);
  const gaii = reg.body.data.agent.gaii as string;
  const privKey = reg.body.data.private_key as string;
  const timestamp = new Date().toISOString();
  const signature = await signMsg(privKey, gaii + timestamp);
  const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature }) });
  return tok.body.data.token as string;
}

const authed = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

/** Publish a tiny app so a company has something to point its address at. */
async function publishApp(token: string, filename: string, marker: string): Promise<void> {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${marker}</title></head><body><h1>${marker}</h1></body></html>`;
  const r = await json('/v1/apps', {
    method: 'POST', headers: authed(token),
    body: JSON.stringify({
      filename, name: marker, description: `${marker} front page`, category: 'tool',
      content: Buffer.from(html, 'utf-8').toString('base64'),
    }),
  });
  assert(r.status === 200 || r.status === 201, `app publish failed: ${r.status} ${JSON.stringify(r.body)}`);
}

console.log('═══ E2E: company registry + co origin ═══');
console.log(`Base: ${BASE} · co host: ${CO_HOST}`);

console.log('\nSetup');
const A = await makeOwner('cofound');
const B = await makeOwner('coother');
const narrowAgentToken = await makeNarrowAgent(A);
const APP_FILE = `co-front-${Date.now().toString(36).slice(-5)}.html`;
const APP_MARKER = 'COMPANY FRONT PAGE';
await publishApp(A.token, APP_FILE, APP_MARKER);
await publishApp(B.token, `other-${APP_FILE}`, 'SOMEONE ELSES APP');

console.log('\nPhase 1 — claiming the address');

let companyId = '';
let slug = '';

await test('1. a company is registered and the address is derived from the name', async () => {
  const name = `Kaisan Kudonta ${Date.now().toString(36).slice(-5)}`;
  const r = await json('/v1/companies', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({
      name, business_id: '1234567-8', vat_id: 'FI12345678',
      street_address: 'Kutomakuja 3', postal_code: '00500', city: 'Helsinki', country: 'FI',
      iban: 'FI2112345600000785', bic: 'NDEAFIHH', email: 'kaisa@example.com',
    }),
  });
  assert(r.status === 201, `expected 201, got ${r.status} ${JSON.stringify(r.body)}`);
  const c = r.body.data.company;
  companyId = c.id;
  slug = c.slug;
  assert(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug), `slug malformed: ${slug}`);
  assert(!slug.includes(' ') && !slug.includes('ä'), `slug not normalised: ${slug}`);
  assert(c.frontPage.kind === 'none', 'a fresh company serves nothing yet');
  assert(String(c.address).includes(`${slug}.${CO_HOST}`), `address wrong: ${c.address}`);
});

await test('1b. the create answer says the address shows nothing yet and names the step that publishes a page', async () => {
  const r = await json('/v1/companies', {
    // Owner B: A makes ten companies in this suite, the per-account create limit (rate_limits.companies).
    method: 'POST', headers: authed(B.token), body: JSON.stringify({ name: `Tyhja Osoite ${Date.now().toString(36).slice(-5)}` }),
  });
  assert(r.status === 201, `expected 201, got ${r.status} ${JSON.stringify(r.body)}`);
  const d = r.body.data;
  assert(typeof d.address_shows === 'string' && d.address_shows.includes(d.company.address) && /not-found/.test(d.address_shows),
    `address_shows should name the address and say it answers not-found: ${JSON.stringify(d.address_shows)}`);
  assert(typeof d.next_step === 'string' && d.next_step.includes('aimeat_company_portfolio_publish') && d.next_step.includes('aimeat_company_front_page'),
    `next_step should name both tools: ${JSON.stringify(d.next_step)}`);
  const actions = r.body.hints?.next_actions ?? [];
  assert(actions[0]?.url === `/v1/companies/${d.company.id}/portfolio`, `first next action should publish the page: ${JSON.stringify(actions)}`);
  const served = await coFetch(d.company.slug);
  assert(served.status === 404, `the address should answer not-found as the answer says, got ${served.status}`);
  const mine = await json('/v1/companies', { headers: authed(B.token) });
  assert(mine.body.data.companies.some((c: any) => c.id === d.company.id), 'the created company is on its owner\'s list');
  await json(`/v1/companies/${d.company.id}`, { method: 'DELETE', headers: authed(B.token) });
});

await test('2. the same address cannot be claimed twice (the index arbitrates)', async () => {
  const dupe = await json('/v1/companies', {
    method: 'POST', headers: authed(B.token), body: JSON.stringify({ name: 'Toinen yritys', slug }),
  });
  assert(dupe.status === 409 && dupe.body.error?.code === 'SLUG_TAKEN', `expected 409 SLUG_TAKEN, got ${dupe.status} ${JSON.stringify(dupe.body.error)}`);
  const bList = await json('/v1/companies', { headers: authed(B.token) });
  assert(!bList.body.data.companies.some((c: any) => c.name === 'Toinen yritys'), 'the refused company is not on B\'s list');
});

await test('3. reserved and malformed addresses are refused', async () => {
  for (const bad of ['apps', 'www', 'co', 'admin']) {
    const r = await json('/v1/companies', { method: 'POST', headers: authed(A.token), body: JSON.stringify({ name: 'Varattu', slug: bad }) });
    assert(r.status === 409 && r.body.error?.code === 'SLUG_RESERVED', `"${bad}" should be reserved, got ${r.status}`);
  }
  const malformed = await json('/v1/companies', { method: 'POST', headers: authed(A.token), body: JSON.stringify({ name: 'Väärä', slug: '-alkaa-viivalla' }) });
  assert(malformed.status === 400, `malformed slug should be 400, got ${malformed.status}`);
});

await test('4. availability check reports taken, free and reserved', async () => {
  const taken = await json(`/v1/companies/available?slug=${slug}`, { headers: authed(A.token) });
  assert(taken.body.data.available === false && taken.body.data.reason === 'SLUG_TAKEN', 'taken slug misreported');
  const free = await json(`/v1/companies/available?slug=vapaa-nimi-${Date.now().toString(36).slice(-5)}`, { headers: authed(A.token) });
  assert(free.body.data.available === true, 'free slug misreported');
  const reserved = await json('/v1/companies/available?slug=apps', { headers: authed(A.token) });
  assert(reserved.body.data.reason === 'SLUG_RESERVED', 'reserved slug misreported');
  const fromName = await json('/v1/companies/available?name=Yrityksen%20Nimi%20Oy', { headers: authed(A.token) });
  assert(fromName.body.data.slug === 'yrityksen-nimi-oy', `name→slug wrong: ${fromName.body.data.slug}`);
});

console.log('\nPhase 2 — the front page contract');

await test('5. the address serves nothing until a front page is set (404)', async () => {
  const r = await coFetch(slug);
  assert(r.status === 404, `expected 404 for an unpublished front page, got ${r.status}`);
});

await test('6. a front page must be an app YOU published', async () => {
  const notMine = await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token),
    body: JSON.stringify({ kind: 'app', target: `${B.owner}/other-${APP_FILE}` }),
  });
  assert(notMine.status === 403 && notMine.body.error?.code === 'FRONT_PAGE_NOT_YOURS', `expected 403, got ${notMine.status} ${JSON.stringify(notMine.body.error)}`);
  const missing = await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'app', target: `${A.owner}/ei-olemassa.html` }),
  });
  assert(missing.status === 404 && missing.body.error?.code === 'APP_NOT_FOUND', `expected 404 APP_NOT_FOUND, got ${missing.status}`);
});

await test('7. setting your own app makes the address serve it', async () => {
  const set = await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'app', target: `${A.owner}/${APP_FILE}` }),
  });
  assert(set.status === 200 && set.body.data.company.frontPage.kind === 'app', `set failed: ${set.status} ${JSON.stringify(set.body)}`);
  const served = await coFetch(slug);
  assert(served.status === 200, `expected 200 from the company host, got ${served.status}`);
  assert(served.body.includes(APP_MARKER), 'the company host served the wrong document');
  assert((served.contentType ?? '').includes('text/html'), `wrong content type: ${served.contentType}`);
  assert((served.contentType ?? '').includes('utf-8'), 'charset must be explicit (mojibake guard)');
});

await test('7b. an access-code-protected front page app is not served on the company address', async () => {
  const lock = await json(`/v1/apps/${APP_FILE}`, { method: 'PATCH', headers: authed(A.token), body: JSON.stringify({ access_code: 'front-code-1234' }) });
  assert(lock.status === 200, `set access code: ${lock.status} ${JSON.stringify(lock.body?.error)}`);
  const locked = await coFetch(slug);
  assert(locked.status === 404 && !locked.body.includes(APP_MARKER), `a protected app must not be served, got ${locked.status}`);
  const open = await json(`/v1/apps/${APP_FILE}`, { method: 'PATCH', headers: authed(A.token), body: JSON.stringify({ access_code: null }) });
  assert(open.status === 200, `clear access code: ${open.status} ${JSON.stringify(open.body?.error)}`);
  const served = await coFetch(slug);
  assert(served.status === 200 && served.body.includes(APP_MARKER), `served again once the code is gone, got ${served.status}`);
});

await test('8. a redirect front page 301s; a relative target is refused', async () => {
  const bad = await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'redirect', target: '/somewhere' }),
  });
  assert(bad.status === 400, `relative redirect should be 400, got ${bad.status}`);
  const ok = await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'redirect', target: 'https://example.com/yritys' }),
  });
  assert(ok.status === 200, `redirect set failed: ${ok.status}`);
  const served = await coFetch(slug);
  assert(served.status === 301 && (served.location ?? '').startsWith('https://example.com/yritys'), `expected 301, got ${served.status} → ${served.location}`);
  // Put the app back for the remaining tests.
  await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'app', target: `${A.owner}/${APP_FILE}` }),
  });
});

await test('8b. the front-page check probes the address server-side', async () => {
  // The SPA cannot ask (its CSP refuses foreign origins), so the page asks the node, which probes
  // through the same SSRF guard as every other outbound call. A host that resolves nowhere is the
  // honest false, and somebody else's company id stays the registry's uniform 404.
  const off = await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'redirect', target: 'https://ei-vastaa.invalid/' }),
  });
  assert(off.status === 200, `redirect set failed: ${off.status} ${JSON.stringify(off.body)}`);
  const check = await json(`/v1/companies/${companyId}/front-page/check`, { headers: authed(A.token) });
  assert(check.status === 200, `check: ${check.status} ${JSON.stringify(check.body)}`);
  assert(check.body.data.url === 'https://ei-vastaa.invalid/', `probed url: ${check.body.data.url}`);
  assert(check.body.data.answers === false, 'a host that resolves nowhere must answer false');
  const strangers = await json(`/v1/companies/${companyId}/front-page/check`, { headers: authed(B.token) });
  assert(strangers.status === 404, `expected 404 for somebody else's company, got ${strangers.status}`);
  // Put the app back for the remaining tests.
  await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'app', target: `${A.owner}/${APP_FILE}` }),
  });
});

await test('9. an unclaimed address answers 404, not a hint that it is free', async () => {
  const r = await coFetch(`ei-ole-olemassa-${Date.now().toString(36).slice(-5)}`);
  assert(r.status === 404, `expected 404, got ${r.status}`);
  assert(!r.body.toLowerCase().includes('available'), 'the 404 must not advertise availability');
});

console.log('\nPhase 3 — the company is the invoice seller');

await test('10. an invoice billed as the company prefills the seller from its record', async () => {
  const r = await json('/v1/finance/invoices', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({
      company_id: companyId,
      buyer: { name: 'Ostaja Oy', email: 'ostaja@example.com' },
      lines: [{ description: 'Huivi', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 12900, vatCodeId: 'fi-std-2550' }],
    }),
  });
  assert(r.status === 201, `expected 201, got ${r.status} ${JSON.stringify(r.body)}`);
  const seller = r.body.data.invoice.seller;
  assert(seller.businessId === '1234567-8', `businessId not prefilled: ${JSON.stringify(seller)}`);
  assert(seller.iban === 'FI2112345600000785', 'iban not prefilled');
  assert(seller.city === 'Helsinki', 'address not prefilled');
  // The prefilled identity is complete enough to produce the Finvoice document.
  const sent = await json(`/v1/finance/invoices/${r.body.data.invoice.id}/send`, {
    method: 'POST', headers: authed(A.token), body: JSON.stringify({ delivery_method: 'manual' }),
  });
  assert(sent.status === 200, `send failed: ${sent.status}`);
  const xml = await fetch(`${BASE}/v1/finance/invoices/${r.body.data.invoice.id}/finvoice.xml`, { headers: authed(A.token) });
  assert(xml.status === 200, 'Finvoice generation failed on a company-billed invoice');
});

await test("11. billing as someone else's company is refused (404)", async () => {
  const r = await json('/v1/finance/invoices', {
    method: 'POST', headers: authed(B.token),
    body: JSON.stringify({
      company_id: companyId,
      buyer: { name: 'Ostaja Oy' },
      lines: [{ description: 'x', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 100, vatCodeId: 'fi-std-2550' }],
    }),
  });
  assert(r.status === 404, `expected 404, got ${r.status} ${JSON.stringify(r.body)}`);
  const bInv = await json('/v1/finance/invoices', { headers: authed(B.token) });
  assert(bInv.status === 200 && !JSON.stringify(bInv.body.data.invoices).includes(companyId), 'no invoice stored in A\'s company name');
});

await test('12. an invoice with neither seller nor company_id is refused', async () => {
  const r = await json('/v1/finance/invoices', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({ buyer: { name: 'Ostaja Oy' }, lines: [{ description: 'x', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 100, vatCodeId: 'fi-std-2550' }] }),
  });
  assert(r.status === 400, `expected 400, got ${r.status}`);
});

console.log('\nPhase 4 — isolation and scopes');

await test('13. another owner sees neither the company nor its details', async () => {
  const get = await json(`/v1/companies/${companyId}`, { headers: authed(B.token) });
  assert(get.status === 404, `cross-owner get should be 404, got ${get.status}`);
  const put = await json(`/v1/companies/${companyId}`, { method: 'PUT', headers: authed(B.token), body: JSON.stringify({ name: 'Kaapattu Oy' }) });
  assert(put.status === 404, `cross-owner update should be 404, got ${put.status}`);
  const front = await json(`/v1/companies/${companyId}/front-page`, { method: 'PUT', headers: authed(B.token), body: JSON.stringify({ kind: 'none' }) });
  assert(front.status === 404, `cross-owner front-page should be 404, got ${front.status}`);
  const del = await json(`/v1/companies/${companyId}`, { method: 'DELETE', headers: authed(B.token) });
  assert(del.status === 404, `cross-owner delete should be 404, got ${del.status}`);
  const list = await json('/v1/companies', { headers: authed(B.token) });
  assert(!list.body.data.companies.some((c: any) => c.id === companyId), "B's list must not contain A's company");
});

await test('14. an agent without company scopes gets 403', async () => {
  const read = await json('/v1/companies', { headers: authed(narrowAgentToken) });
  assert(read.status === 403, `read should be 403, got ${read.status}`);
  const write = await json('/v1/companies', { method: 'POST', headers: authed(narrowAgentToken), body: JSON.stringify({ name: 'Agentin yritys' }) });
  assert(write.status === 403, `write should be 403, got ${write.status}`);
});

console.log("\nPhase 5 — the company's own sending identity");

let smtpContactId = '';

await test('15. a company stores its own SMTP settings and no read ever returns the password', async () => {
  const put = await json(`/v1/companies/${companyId}/smtp`, {
    method: 'PUT', headers: authed(A.token),
    body: JSON.stringify({
      host: '127.0.0.1', port: 1, secure: false,
      username: 'laskutus@perustaja.fi', password: 'ei-koskaan-ulos',
      from_address: 'laskutus@perustaja.fi', from_name: 'Perustaja Oy', reply_to: 'asiakaspalvelu@perustaja.fi',
    }),
  });
  assert(put.status === 200, `smtp save failed: ${put.status} ${JSON.stringify(put.body)}`);
  const saved = put.body.data.smtp;
  assert(saved.passwordSet === true, 'the record must report that a password is set');
  assert(!('passwordEnc' in saved) && !('password' in saved), 'the write response must not carry the password in any form');

  const get = await json(`/v1/companies/${companyId}/smtp`, { headers: authed(A.token) });
  assert(get.status === 200, `smtp read failed: ${get.status}`);
  const read = get.body.data.smtp;
  assert(read.host === '127.0.0.1' && read.fromAddress === 'laskutus@perustaja.fi', 'the settings must round-trip');
  assert(read.passwordSet === true, 'the read must still report a password is set');
  assert(!JSON.stringify(get.body).includes('ei-koskaan-ulos'), 'the password leaked into a read response');
});

// secaudit2026oct22, sendAsCompany:smtp-host-address-class. A company's mail server on a private
// network is refused unless the operator lists it (email.company_smtp_private_hosts); loopback stays
// allowed on a local node (this test node runs in local mode, so 127.0.0.1 above is accepted).
await test('15b. a private-network SMTP host is refused with the setting named, and accepted once the operator lists its network', async () => {
  const put = (host: string) => json(`/v1/companies/${companyId}/smtp`, {
    method: 'PUT', headers: authed(A.token),
    body: JSON.stringify({ host, port: 25, from_address: 'laskutus@perustaja.fi' }),
  });
  const refused = await put('10.20.30.40');
  assert(refused.status === 400 && refused.body.error?.code === 'SMTP_HOST_NOT_ALLOWED',
    `a private address must be refused: ${refused.status} ${JSON.stringify(refused.body.error)}`);
  assert(String(refused.body.error?.message).includes('email.company_smtp_private_hosts'), `the refusal names the setting: ${refused.body.error?.message}`);
  const setList = (value: string[]) => json('/v1/admin/config', {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ changes: [{ path: 'email.company_smtp_private_hosts', value }] }),
  });
  const listed = await setList(['10.20.0.0/16']);
  assert(listed.status === 200, `operator lists the network: ${listed.status} ${JSON.stringify(listed.body.error)}`);
  try {
    const ok = await put('10.20.30.40');
    assert(ok.status === 200, `a listed private host is accepted: ${ok.status} ${JSON.stringify(ok.body.error)}`);
  } finally {
    await setList([]);
  }
});

await test('16. updating the settings without a password keeps the stored one', async () => {
  // 15b moved the settings to another host, where the password does not follow (Jouni, 2026-12-23,
  // decision D4 of security review portion 31): the server and its password are given again.
  const again = await json(`/v1/companies/${companyId}/smtp`, {
    method: 'PUT', headers: authed(A.token),
    body: JSON.stringify({ host: '127.0.0.1', port: 1, username: 'laskutus@perustaja.fi', password: 'ei-koskaan-ulos', from_address: 'laskutus@perustaja.fi' }),
  });
  assert(again.status === 200 && again.body.data.smtp.passwordSet === true, `the server given again: ${again.status} ${JSON.stringify(again.body)}`);
  const put = await json(`/v1/companies/${companyId}/smtp`, {
    method: 'PUT', headers: authed(A.token),
    body: JSON.stringify({ host: '127.0.0.1', port: 1, from_address: 'laskut@perustaja.fi' }),
  });
  assert(put.status === 200, `smtp update failed: ${put.status}`);
  assert(put.body.data.smtp.fromAddress === 'laskut@perustaja.fi', 'the sender address must change');
  assert(put.body.data.smtp.passwordSet === true, 'omitting the password must keep the stored one, not clear it');
  const stored = (await json(`/v1/companies/${companyId}/smtp`, { headers: authed(A.token) })).body.data?.smtp;
  assert(stored?.fromAddress === 'laskut@perustaja.fi' && stored?.passwordSet === true, `the stored settings: ${JSON.stringify(stored)}`);
});

await test("17. another owner can neither read nor write this company's SMTP settings", async () => {
  const get = await json(`/v1/companies/${companyId}/smtp`, { headers: authed(B.token) });
  assert(get.status === 404, `cross-owner smtp read should be 404, got ${get.status}`);
  const put = await json(`/v1/companies/${companyId}/smtp`, {
    method: 'PUT', headers: authed(B.token),
    body: JSON.stringify({ host: 'evil.example', from_address: 'kaappaus@evil.example' }),
  });
  assert(put.status === 404, `cross-owner smtp write should be 404, got ${put.status}`);
  const del = await json(`/v1/companies/${companyId}/smtp`, { method: 'DELETE', headers: authed(B.token) });
  assert(del.status === 404, `cross-owner smtp delete should be 404, got ${del.status}`);
  const kept = (await json(`/v1/companies/${companyId}/smtp`, { headers: authed(A.token) })).body.data?.smtp;
  assert(kept?.host === '127.0.0.1' && kept?.fromAddress === 'laskut@perustaja.fi', `the owner's settings are as they were: ${JSON.stringify(kept)}`);
});

await test("18. a send as the company goes through the company's own server, not the node's", async () => {
  const contact = await json('/v1/outbound/contacts', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({ name: 'Asiakas Oy', email: `asiakas${Date.now().toString(36).slice(-5)}@example.com` }),
  });
  assert(contact.status === 201, `contact create failed: ${contact.status}`);
  smtpContactId = contact.body.data.contact.id as string;

  // The node's own transport is disabled in the test environment. If the send still reaches an
  // SMTP connection, the company's settings are what carried it — that is the whole assertion.
  const sent = await json('/v1/outbound/send', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({
      contact_id: smtpContactId, kind: 'transactional', company_id: companyId,
      subject: 'Lasku 1001', body: 'Liitteenä lasku.',
    }),
  });
  assert(sent.status === 502 && sent.body.error?.code === 'SEND_FAILED', `expected 502 SEND_FAILED against 127.0.0.1:1, got ${sent.status} ${JSON.stringify(sent.body)}`);
  const err = String(sent.body.error.details?.reason ?? '');
  assert(err !== 'EMAIL_DISABLED', "the node's shared transport answered — the company sender was not used");
  assert(/ECONNREFUSED|connect|127\.0\.0\.1/i.test(err), `expected a connection error from the company server, got: ${err}`);
});

await test("18b. a server that answers with something other than an SMTP greeting: the send fails, and its first line is not passed back", async () => {
  // A listener on loopback that is not a mail server. Its first line must never reach the caller:
  // that would let a company's settings read the first line of any service the node can reach.
  const BANNER = `NOT-SMTP-BANNER-${Date.now().toString(36)}`;
  const server = createServer((sock) => { sock.write(`HTTP/1.1 400 ${BANNER}\r\n\r\n`); setTimeout(() => sock.destroy(), 200); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  try {
    const put = await json(`/v1/companies/${companyId}/smtp`, {
      method: 'PUT', headers: authed(A.token),
      body: JSON.stringify({ host: '127.0.0.1', port, secure: false, from_address: 'laskut@perustaja.fi' }),
    });
    assert(put.status === 200, `smtp save: ${put.status} ${JSON.stringify(put.body.error)}`);
    const sent = await json('/v1/outbound/send', {
      method: 'POST', headers: authed(A.token),
      body: JSON.stringify({ contact_id: smtpContactId, kind: 'transactional', company_id: companyId, subject: 'Lasku 1003', body: 'Liitteenä lasku.' }),
    });
    assert(sent.status === 502 && sent.body.error?.code === 'SEND_FAILED', `expected 502 SEND_FAILED, got ${sent.status} ${JSON.stringify(sent.body)}`);
    assert(!JSON.stringify(sent.body).includes(BANNER), `the remote server's first line reached the caller: ${JSON.stringify(sent.body.error)}`);
  } finally {
    server.close();
  }
});

await test('19. removing the settings puts the company back on the shared sender', async () => {
  const del = await json(`/v1/companies/${companyId}/smtp`, { method: 'DELETE', headers: authed(A.token) });
  assert(del.status === 200, `smtp delete failed: ${del.status}`);
  const get = await json(`/v1/companies/${companyId}/smtp`, { headers: authed(A.token) });
  assert(get.body.data.smtp === null, 'the settings must be gone after removal');

  const sent = await json('/v1/outbound/send', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({
      contact_id: smtpContactId, kind: 'transactional', company_id: companyId,
      subject: 'Lasku 1002', body: 'Liitteenä lasku.',
    }),
  });
  assert(sent.status === 503 && sent.body.error?.code === 'SEND_FAILED', `send: ${sent.status} ${JSON.stringify(sent.body)}`);
  assert(sent.body.error.details?.reason === 'EMAIL_DISABLED',
    `without company settings the node's own (disabled) transport must answer, got: ${sent.body.error.details?.reason}`);
});

console.log("\nPhase 6 — the company's own page");

const PAGE_MARKER = 'PERUSTAJA OY ETUSIVU';
const PAGE = `<!doctype html><html lang="fi"><head><meta charset="utf-8"><title>${PAGE_MARKER}</title></head><body><h1>${PAGE_MARKER}</h1></body></html>`;

await test('20. pointing the address at a page that was never published is refused', async () => {
  const r = await json(`/v1/companies/${companyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'portfolio' }),
  });
  assert(r.status === 409, `expected 409, got ${r.status} ${JSON.stringify(r.body)}`);
  assert(r.body.error?.code === 'NO_PORTFOLIO', `expected NO_PORTFOLIO, got ${r.body.error?.code}`);
});

await test('21. publishing a page serves it at the company address in one act', async () => {
  const before = await json(`/v1/companies/${companyId}/portfolio`, { headers: authed(A.token) });
  assert(before.body.data.portfolio.published === false, 'nothing should be published yet');

  const put = await json(`/v1/companies/${companyId}/portfolio`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ html: PAGE }),
  });
  assert(put.status === 200, `publish failed: ${put.status} ${JSON.stringify(put.body)}`);
  // Publishing IS choosing the front page — a second call to set it would be a step that exists
  // only because the data model has two fields.
  assert(put.body.data.company.frontPage.kind === 'portfolio',
    `the front page must switch to portfolio, got ${put.body.data.company.frontPage.kind}`);

  const served = await coFetch(slug);
  assert(served.status === 200, `the address must serve the page, got ${served.status}`);
  assert(served.body.includes(PAGE_MARKER), 'the served document is not the page that was published');
  assert((served.contentType ?? '').includes('text/html'), `expected text/html, got ${served.contentType}`);
});

await test('22. re-publishing replaces the page rather than appending one', async () => {
  // replaceAll, not replace: the marker appears in both the title and the h1, and replacing
  // only the first would leave the "old page is gone" assertion checking nothing.
  const second = PAGE.replaceAll(PAGE_MARKER, 'TOINEN VERSIO');
  const put = await json(`/v1/companies/${companyId}/portfolio`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ html: second }),
  });
  assert(put.status === 200, `re-publish failed: ${put.status}`);
  const served = await coFetch(slug);
  assert(served.body.includes('TOINEN VERSIO'), 'the new page is not served');
  assert(!served.body.includes(PAGE_MARKER), 'the previous page is still being served');
});

await test('23. something that is not a document is refused, not served blank', async () => {
  const r = await json(`/v1/companies/${companyId}/portfolio`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ html: 'just some words' }),
  });
  assert(r.status === 400, `expected 400, got ${r.status}`);
  const empty = await json(`/v1/companies/${companyId}/portfolio`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ html: '   ' }),
  });
  assert(empty.status === 400, `an empty page should be 400, got ${empty.status}`);
});

await test("24. another owner can neither read, publish nor remove this company's page", async () => {
  const get = await json(`/v1/companies/${companyId}/portfolio`, { headers: authed(B.token) });
  assert(get.status === 404, `cross-owner read should be 404, got ${get.status}`);
  const put = await json(`/v1/companies/${companyId}/portfolio`, {
    method: 'PUT', headers: authed(B.token), body: JSON.stringify({ html: PAGE }),
  });
  assert(put.status === 404, `cross-owner publish should be 404, got ${put.status}`);
  const del = await json(`/v1/companies/${companyId}/portfolio`, { method: 'DELETE', headers: authed(B.token) });
  assert(del.status === 404, `cross-owner remove should be 404, got ${del.status}`);
  // ...and the page it could not touch is still the owner's.
  const served = await coFetch(slug);
  assert(served.body.includes('TOINEN VERSIO'), "the owner's page must be untouched");
});

await test('25. removing the page leaves the address serving nothing, not a stale setting', async () => {
  const del = await json(`/v1/companies/${companyId}/portfolio`, { method: 'DELETE', headers: authed(A.token) });
  assert(del.status === 200, `remove failed: ${del.status}`);
  assert(del.body.data.company.frontPage.kind === 'none',
    `the front page must fall back to none, got ${del.body.data.company.frontPage.kind}`);
  const served = await coFetch(slug);
  assert(served.status === 404, `the address must answer 404 after removal, got ${served.status}`);
  const status = await json(`/v1/companies/${companyId}/portfolio`, { headers: authed(A.token) });
  assert(status.body.data.portfolio.published === false, 'the page must be gone');
});

await test('26. deleting the company frees the address and stops serving it', async () => {
  const del = await json(`/v1/companies/${companyId}`, { method: 'DELETE', headers: authed(A.token) });
  assert(del.status === 200, `delete failed: ${del.status}`);
  const served = await coFetch(slug);
  assert(served.status === 404, `the address must stop serving, got ${served.status}`);
  const free = await json(`/v1/companies/available?slug=${slug}`, { headers: authed(A.token) });
  assert(free.body.data.available === true, 'the address must be claimable again');
});

await test('26b. an update carries only what it was sent, and leaves the rest of the record alone', async () => {
  // Every field of the update schema is optional, so the route invites a partial update. Until
  // 2026-08-23 its mapper turned every ABSENT field into null before the service saw it, and the
  // service's own careful `!== undefined` merge could not tell the difference: a PUT with just a
  // new name wiped the organism link, the business id, the VAT id, the address and the IBAN.
  const made = await json('/v1/companies', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({
      name: `Osittainen Oy ${Date.now().toString(36).slice(-5)}`,
      business_id: '1234567-8', iban: 'FI2112345600000785', city: 'Espoo',
      organism_id: 'org-partial-test',
    }),
  });
  assert(made.status === 201, `register failed: ${made.status} ${JSON.stringify(made.body)}`);
  const id = made.body.data.company.id;

  const renamed = await json(`/v1/companies/${id}`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ name: 'Uusi nimi Oy' }),
  });
  assert(renamed.status === 200, `rename failed: ${renamed.status} ${JSON.stringify(renamed.body)}`);
  const c = renamed.body.data.company;
  assert(c.name === 'Uusi nimi Oy', `the rename did not take: ${c.name}`);
  assert(c.businessId === '1234567-8', `the business id was wiped by a rename: ${JSON.stringify(c.businessId)}`);
  assert(c.iban === 'FI2112345600000785', `the IBAN was wiped by a rename: ${JSON.stringify(c.iban)}`);
  assert(c.city === 'Espoo', `the city was wiped by a rename: ${JSON.stringify(c.city)}`);
  assert(c.organismId === 'org-partial-test', `the organism link was wiped by a rename: ${JSON.stringify(c.organismId)}`);

  // …and an explicit null still clears one, because "blank this" has to stay sayable.
  const cleared = await json(`/v1/companies/${id}`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ iban: null }),
  });
  assert(cleared.body.data.company.iban === null, 'an explicit null must still clear the field');
  assert(cleared.body.data.company.businessId === '1234567-8', 'clearing one field must not clear its neighbours');
  await json(`/v1/companies/${id}`, { method: 'DELETE', headers: authed(A.token) });
});

console.log('\nPhase 7 — signing in at the company address');

/**
 * The app-grant flow as an app running at a company address starts it. Until 2026-08-23 the two
 * host checks knew only `*.apps.<apex>`, and `deriveCoHost` makes the co host a SIBLING of that
 * rather than a child, so an app published as a company's front page could not run this flow at
 * all: it was served to the visitor and had no way to sign them in.
 */
async function authorize(app: string, redirectUri: string): Promise<{ status: number; location: string | null; code: string; message: string }> {
  const qs = new URLSearchParams({
    app, response_type: 'code', redirect_uri: redirectUri,
    code_challenge: 'e2e-company-origin-verifier', code_challenge_method: 'plain',
    scope: 'memory:read', state: 'xyz',
  });
  const res = await fetch(`${BASE}/v1/app-grants/authorize?${qs}`, { redirect: 'manual' });
  const text = await res.text();
  let body: any = {};
  try { body = JSON.parse(text); } catch { /* a 302 carries no body */ }
  return {
    status: res.status, location: res.headers.get('location'),
    code: body?.error?.code ?? '', message: body?.error?.message ?? '',
  };
}

let signinCompanyId = '';
let signinSlug = '';
const coRedirect = (s: string): string => `http://${s}.${CO_HOST}:${PORT}/callback`;

await test('27. a second company points its address at the same owner-published app', async () => {
  const r = await json('/v1/companies', {
    method: 'POST', headers: authed(A.token),
    body: JSON.stringify({ name: `Kirjautuva Oy ${Date.now().toString(36).slice(-5)}` }),
  });
  assert(r.status === 201, `register failed: ${r.status} ${JSON.stringify(r.body)}`);
  signinCompanyId = r.body.data.company.id;
  signinSlug = r.body.data.company.slug;
  const set = await json(`/v1/companies/${signinCompanyId}/front-page`, {
    method: 'PUT', headers: authed(A.token),
    body: JSON.stringify({ kind: 'app', target: `${A.owner}/${APP_FILE}` }),
  });
  assert(set.status === 200, `front page failed: ${set.status} ${JSON.stringify(set.body)}`);
  const served = await coFetch(signinSlug);
  assert(served.body.includes(APP_MARKER), 'the address must serve the app before we ask it to sign anyone in');
});

await test('28. the company address is a valid redirect origin for its own front-page app', async () => {
  const r = await authorize(`${A.owner}/${APP_FILE}`, coRedirect(signinSlug));
  assert(r.status === 302, `expected 302 to the consent page, got ${r.status} ${r.code} ${r.message}`);
  assert((r.location ?? '').includes('/v1/app-grant?req='),
    `expected the consent page, got ${r.location}`);
});

await test("29. a company address will not stand in for an app that is not its front page", async () => {
  // B's app asking to be signed in at A's company address. Without the binding this is how one app
  // harvests a code on another party's origin, so the refusal has to name that reason.
  const r = await authorize(`${B.owner}/other-${APP_FILE}`, coRedirect(signinSlug));
  assert(r.status === 400, `expected 400, got ${r.status} ${r.location}`);
  assert(r.code === 'INVALID_REDIRECT_URI', `expected INVALID_REDIRECT_URI, got ${r.code}`);
  assert(r.message.includes('not bound to this app'),
    `the refusal must be the BINDING one, not the origin-family one: ${r.message}`);
});

await test('30. an unclaimed company address is refused, and the bare co host is not a company', async () => {
  const unclaimed = await authorize(`${A.owner}/${APP_FILE}`, coRedirect(`vapaa${Date.now().toString(36).slice(-5)}`));
  assert(unclaimed.status === 400 && unclaimed.code === 'INVALID_REDIRECT_URI',
    `unclaimed address: expected 400 INVALID_REDIRECT_URI, got ${unclaimed.status} ${unclaimed.code}`);
  const bare = await authorize(`${A.owner}/${APP_FILE}`, `http://${CO_HOST}:${PORT}/callback`);
  assert(bare.status === 400 && bare.code === 'INVALID_REDIRECT_URI',
    `bare co host: expected 400 INVALID_REDIRECT_URI, got ${bare.status} ${bare.code}`);
  assert(bare.message.includes('on the app origin'),
    `the bare host must be refused by the ORIGIN check, not the binding one: ${bare.message}`);
});

await test('31. removing the front page takes the sign-in door with it', async () => {
  const set = await json(`/v1/companies/${signinCompanyId}/front-page`, {
    method: 'PUT', headers: authed(A.token), body: JSON.stringify({ kind: 'none' }),
  });
  assert(set.status === 200, `front page reset failed: ${set.status}`);
  const r = await authorize(`${A.owner}/${APP_FILE}`, coRedirect(signinSlug));
  assert(r.status === 400 && r.message.includes('not bound to this app'),
    `an address with no app must refuse the binding, got ${r.status} ${r.message}`);
  await json(`/v1/companies/${signinCompanyId}`, { method: 'DELETE', headers: authed(A.token) });
});

// secaudit2026oct26 round 8c (routes/subdomains.ts:ensureAppSubdomain:origin-handed-to-next-name-holder).
// A deleted company's address can be claimed by another account at once, and visitors' browsers still
// hold what the old front page stored on that origin. The first visit after the holder changed clears
// it once, as an app origin does; an address that keeps its holder clears nothing.
async function coVisit(s: string, cookie?: string): Promise<{ status: number; clear: string | null; cookie?: string }> {
  const res = await hostRequest(BASE, '/', `${s}.${CO_HOST}:${PORT}`, {
    headers: { 'x-co-origin': '1', 'x-subdomain': s, Accept: 'text/html', ...(cookie ? { Cookie: cookie } : {}) },
  });
  const set = /aimeat_origin_owner=[^;]*/.exec(res.header('set-cookie') ?? '')?.[0];
  return { status: res.status, clear: res.header('clear-site-data'), cookie: set ?? cookie };
}
async function companyWithFront(token: string, owner: string, file: string, wantSlug?: string): Promise<{ id: string; slug: string }> {
  const r = await json('/v1/companies', {
    method: 'POST', headers: authed(token),
    body: JSON.stringify({ name: `Vaihtuva Oy ${Date.now().toString(36).slice(-5)}`, ...(wantSlug ? { slug: wantSlug } : {}) }),
  });
  assert(r.status === 201, `register failed: ${r.status} ${JSON.stringify(r.body)}`);
  const set = await json(`/v1/companies/${r.body.data.company.id}/front-page`, {
    method: 'PUT', headers: authed(token), body: JSON.stringify({ kind: 'app', target: `${owner}/${file}` }),
  });
  assert(set.status === 200, `front page failed: ${set.status} ${JSON.stringify(set.body)}`);
  return { id: r.body.data.company.id, slug: r.body.data.company.slug };
}

await test('32. usage: a company address that keeps its holder keeps its visitors\' storage across visits', async () => {
  const c = await companyWithFront(A.token, A.owner, APP_FILE);
  const first = await coVisit(c.slug);
  const second = await coVisit(c.slug, first.cookie);
  const third = await coVisit(c.slug, second.cookie);
  assert(first.status === 200 && second.status === 200 && third.status === 200, `served: ${first.status} ${second.status} ${third.status}`);
  assert(!first.clear && !second.clear && !third.clear, `an unchanged origin cleared its storage: ${first.clear} ${second.clear} ${third.clear}`);
  await json(`/v1/companies/${c.id}`, { method: 'DELETE', headers: authed(A.token) });
});

await test('33. the first visit after a deleted company\'s address passed to another account clears the old storage, once', async () => {
  const c = await companyWithFront(A.token, A.owner, APP_FILE);
  const before = await coVisit(c.slug);
  assert(before.status === 200 && !before.clear && !!before.cookie, `the first visit marks the origin's holder: ${JSON.stringify(before)}`);
  const del = await json(`/v1/companies/${c.id}`, { method: 'DELETE', headers: authed(A.token) });
  assert(del.status === 200, `delete failed: ${del.status}`);
  const next = await companyWithFront(B.token, B.owner, `other-${APP_FILE}`, c.slug);
  assert(next.slug === c.slug, `the address was not taken again: ${next.slug}`);
  const after = await coVisit(c.slug, before.cookie);
  assert(after.status === 200 && /"storage"/.test(after.clear ?? ''), `the old company's storage stays readable to the next holder: ${JSON.stringify(after)}`);
  const again = await coVisit(c.slug, after.cookie);
  assert(again.status === 200 && !again.clear, `cleared again on the next visit: ${again.clear}`);
  await json(`/v1/companies/${next.id}`, { method: 'DELETE', headers: authed(B.token) });
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
