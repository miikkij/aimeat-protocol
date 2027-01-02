/**
 * @file test/e2e-app-transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for moving an app to another owner and for what an erasure does to an account's
 *   apps (services/app/transfer/, app space phase 3, plan Development doc-mxf06bhe66q5), through the
 *   real routes. An offer is refused for a stranger, an unknown recipient, the owner and a recipient
 *   who already has an app of that name; a declined and a cancelled offer move nothing; an accepted one
 *   moves the versions, the app's own space, the data map and the audit log, keeps the former owner
 *   as a publisher when the offer says so, and revokes the grants people gave the app. An erasure plan
 *   says delete for an app nobody else uses and operator for one with a grant; the erasure moves the
 *   used app to the operator account in custody, deletes the other and holds its audit log; an
 *   operator lists the custody app and gives it on, and the recipient's accept ends the custody. With
 *   apps.legal_records = export-and-consent the erasure is refused without the person's confirmation
 *   and runs with it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-transfer
 * @version-history
 *   v1.1.0 — 2026-12-16 — The plan's `outside` names the data map's `elsewhere` rows that have left, on REST and MCP.
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 *   2026-12-15 — The erasure plan's `outside`: the data a data map keeps on an outside service or another node.
 *   2026-12-24 — The account apps.custody_account names holds the apps only while it is an active
 *     operator (security review, item 45.2).
 *   2027-01-02 — An app's token and an ecosystem app read no offers and no erasure plan.
 *   2026-12-15 — Rule 2b: after the refused offer the named recipient's incoming list holds no offer.
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { appConsent } from './helpers/purpose-kit.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  '<title>Move</title></head><body><p>move</p></body></html>',
].join('\n');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
type Who = { name: string; token: string };

(async () => {
  console.log('\n── App transfer ──');
  const owner = await registerOwner(BASE, `tro${stamp}`);
  const rcpt = await registerOwner(BASE, `trr${stamp}`);
  const taken = await registerOwner(BASE, `trt${stamp}`);
  const user = await registerOwner(BASE, `tru${stamp}`);
  const leaver = await registerOwner(BASE, `trl${stamp}`);
  const heir = await registerOwner(BASE, `trh${stamp}`);
  const strict = await registerOwner(BASE, `trs${stamp}`);
  const operator = await setupOperator(BASE, ADMIN_PW, `trop${stamp}`);
  const FILE = `move${stamp}.html`;

  const publish = async (who: Who, f: string) => {
    const r = await json('/v1/apps', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(f)), name: 'Move', description: 'An app that moves.' }) });
    assert(r.status === 201, `publish ${f}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(who.name)}/${encodeURIComponent(f)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    const id = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(id), `no stable id for ${f}: ${id}`);
    return id;
  };
  const transfer = (appId: string, path = '') => `/v1/apps/${appId}/transfer${path}`;
  let appId = '';

  await test('setup: an app with a key in its own space, a data map and a grant a person gave it', async () => {
    appId = await publish(owner, FILE);
    await publish(taken, FILE);
    const map = await json(`/v1/datamap/apps/${owner.name}/${FILE}`, {
      method: 'PUT', headers: auth(owner.token),
      body: JSON.stringify({ spec: 'aimeat.datamap/2', what: 'A game.', usedFor: 'Playing.', form: 'static', arrangement: 'x', machinery: [], leaves: [], held: [], elsewhere: [] }),
    });
    assert(map.status === 200, `data map: ${map.status}`);
    const w = await json(`/v1/apps/${appId}/space/keys/levels.one`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ value: { size: 3 } }) });
    assert(w.status === 200, `space key: ${w.status}`);
    const g = await appConsent(`${owner.name}/${FILE}`, user.token, 'memory:read');
    assert(g.status === 200 && !!g.token, `grant: ${g.status}`);
    // An app's token reads no erasure plan of the person it acts for.
    const planByApp = await json(`/v1/me/erasure-plan`, { headers: auth(g.token) });
    assert(planByApp.status === 403, `an app read the erasure plan: ${planByApp.status}`);
  });

  await test('an offer is refused for a stranger, an unknown recipient, the owner and a recipient who has an app of that name', async () => {
    const stranger = await json(`/v1/apps/${appId}/transfer`, { method: 'POST', headers: auth(user.token), body: JSON.stringify({ to: rcpt.name }) });
    assert(stranger.status === 403, `a stranger offered the app: ${stranger.status}`);
    expectRefusal(await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: `nobody${stamp}` }) }), 404);
    expectRefusal(await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: owner.name }) }), 400);
    const clash = await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: taken.name }) });
    expectRefusal(clash, 409);
    assert(clash.body?.error?.code === 'FILENAME_TAKEN', `code: ${clash.body?.error?.code}`);
  });

  await test('a declined and a cancelled offer move nothing; a stranger cannot accept', async () => {
    assert((await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: rcpt.name }) })).status === 201, 'offer');
    const mine = await json('/v1/me/app-offers', { headers: auth(rcpt.token) });
    assert(mine.body?.data?.incoming?.some((o: { app_id: string }) => o.app_id === appId), 'the recipient sees the offer');
    const strangerAccept = await json(`/v1/apps/${appId}/transfer/accept`, { method: 'POST', headers: auth(user.token), body: '{}' });
    assert(strangerAccept.status === 404, `a stranger accepted: ${strangerAccept.status}`);
    const strangerDecline = await json(`/v1/apps/${appId}/transfer/decline`, { method: 'POST', headers: auth(user.token), body: '{}' });
    assert(strangerDecline.status === 404, `a stranger declined: ${strangerDecline.status}`);
    assert((await json(transfer(appId, '/decline'), { method: 'POST', headers: auth(rcpt.token), body: '{}' })).status === 200, 'decline');
    assert((await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: rcpt.name }) })).status === 201, 'offer again');
    const strangerCancel = await json(`/v1/apps/${appId}/transfer`, { method: 'DELETE', headers: auth(user.token) });
    assert(strangerCancel.status === 403, `a stranger withdrew the offer: ${strangerCancel.status}`);
    const strangerPreview = await json(`/v1/apps/${appId}/transfer`, { headers: auth(user.token) });
    assert(strangerPreview.status === 404, `a stranger read the move: ${strangerPreview.status}`);
    const cancel = await json(transfer(appId), { method: 'DELETE', headers: auth(owner.token) });
    assert(cancel.status === 200, `cancel: ${cancel.status}`);
    expectRefusal(await json(transfer(appId, '/accept'), { method: 'POST', headers: auth(rcpt.token), body: '{}' }), 404);
    assert((await json(`/v1/apps/${owner.name}/${FILE}?mode=inline`, { redirect: 'manual' })).status !== 404, 'the app is still the owner\'s');
  });

  await test('an app\'s token and an ecosystem app read no offers and no erasure plan; the person and their agent do', async () => {
    assert((await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: rcpt.name, note: 'for you' }) })).status === 201, 'offer');
    const words = ['memory:read'];
    const byApp = await appConsent(`${taken.name}/${FILE}`, rcpt.token, words.join(' '));
    assert(byApp.status === 200 && !!byApp.token, `grant: ${byApp.status}`);
    const hello = await json('/v1/ecosystem-apps/hello', { method: 'POST', body: JSON.stringify({ owner: rcpt.name, app: `offers-eco-${stamp}`, display_name: 'Offer reader', public_key: b64(`key-${stamp}`), scopes: words }) });
    const approved = await json(`/v1/ecosystem-apps/${hello.body?.data?.user_code}/approve`, { method: 'POST', headers: auth(rcpt.token), body: JSON.stringify({ action: 'approve', scopes: words }) });
    assert(approved.status === 200, `approve: ${approved.status} ${JSON.stringify(approved.body?.error)}`);
    const eco = await json('/v1/ecosystem-apps/token', { method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    assert(eco.status === 200 && !!eco.body.access_token, `ecosystem token: ${eco.status}`);
    for (const [who, token] of [['an app', byApp.token], ['an ecosystem app', eco.body.access_token as string]] as const) {
      const offers = await json('/v1/me/app-offers', { headers: auth(token) });
      assert(offers.status === 403 && !JSON.stringify(offers.body).includes(appId), `${who} read the offers: ${offers.status}`);
      const plan = await json('/v1/me/erasure-plan', { headers: auth(token) });
      assert(plan.status === 403, `${who} read the erasure plan: ${plan.status}`);
    }
    const agent = await makeAgent(BASE, rcpt, words);
    for (const token of [rcpt.token, agent.token]) {
      const offers = await json('/v1/me/app-offers', { headers: auth(token) });
      assert(offers.body?.data?.incoming?.some((o: { app_id: string; note?: string }) => o.app_id === appId && o.note === 'for you'), `the offer is read: ${offers.status}`);
      assert((await json('/v1/me/erasure-plan', { headers: auth(token) })).status === 200, 'the plan is read');
    }
    assert((await json(transfer(appId), { method: 'DELETE', headers: auth(owner.token) })).status === 200, 'cancel');
  });

  await test('an accepted offer moves the app with its space, data map and audit log, keeps the former owner as publisher and revokes the grants', async () => {
    const offer = await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: rcpt.name, choices: { formerOwner: 'publisher' }, note: 'yours' }) });
    assert(offer.status === 201, `offer: ${offer.status} ${JSON.stringify(offer.body?.error)}`);
    const acc = await json(transfer(appId, '/accept'), { method: 'POST', headers: auth(rcpt.token), body: '{}' });
    assert(acc.status === 200 && acc.body.data.app === `${rcpt.name}/${FILE}`, `accept: ${acc.status} ${JSON.stringify(acc.body)}`);
    assert(Array.isArray(acc.body.data.failed) && acc.body.data.failed.length === 0, `steps failed: ${JSON.stringify(acc.body.data.failed)}`);
    const key = await json(`/v1/apps/${appId}/space/keys/levels.one`, { headers: auth(rcpt.token) });
    assert(key.status === 200 && key.body?.data?.value?.size === 3, `the new owner reads the space: ${key.status}`);
    const map = await json(`/v1/datamap/apps/${rcpt.name}/${FILE}`, { headers: auth(rcpt.token) });
    assert(map.status === 200 && map.body?.data?.data_map?.what === 'A game.', `the data map moved: ${map.status} ${JSON.stringify(map.body).slice(0, 200)}`);
    const audit = await json(`/v1/apps/${rcpt.name}/${FILE}/audit`, { headers: auth(rcpt.token) });
    assert(JSON.stringify(audit.body).includes('app.transferred'), 'the audit log moved and names the move');
    const asPublisher = await json(`/v1/apps/${appId}/space/keys/levels.two`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ value: 2 }) });
    assert(asPublisher.status === 200, `the former owner writes as publisher: ${asPublisher.status}`);
    const again = await json(transfer(appId), { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ to: user.name }) });
    assert(again.status === 403, `the former owner offered it again: ${again.status}`);
    const grants = await json('/v1/app-grants', { headers: auth(user.token) });
    const g = (grants.body?.data?.grants ?? []).find((x: { app: string }) => x.app.endsWith(FILE));
    assert(!g || g.revoked === true, `the grant stayed live: ${JSON.stringify(g)}`);
  });

  await test('the erasure plan names the data an app keeps outside this server, which the erasure does not reach', async () => {
    const svc = `svc${stamp}.html`;
    await publish(leaver, svc);
    const row = (what: string, where: string, whereExactly: string) => ({
      what, holds: `${what} rows`, kind: 'register', usedFor: 'user-returns-to-read', where, whereExactly, owner: 'person',
      readers: 'owner-only', writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted',
      lossRisk: 'only-copy', personalData: 'no', why: 'test',
    });
    const map = await json(`/v1/datamap/apps/${leaver.name}/${svc}`, {
      method: 'PUT', headers: auth(leaver.token),
      body: JSON.stringify({ spec: 'aimeat.datamap/2', what: 'A shop.', usedFor: 'Selling.', form: 'one-person', arrangement: 'x', machinery: [], leaves: [], elsewhere: [],
        held: [row('orders', 'external-service', 'https://msc.example.test/s/orders'), row('settings', 'owner-memory-private', '')] }),
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
    const plan = await json('/v1/me/erasure-plan', { headers: auth(leaver.token) });
    assert(plan.status === 200, `plan: ${plan.status}`);
    const apps = plan.body.data.apps as Array<{ filename: string; outside?: Array<{ what: string; where: string; at: string }> }>;
    const mine = apps.find(r => r.filename === svc);
    assert(mine?.outside?.length === 1, `outside: ${JSON.stringify(mine)}`);
    assert(mine!.outside![0].what === 'orders' && mine!.outside![0].where === 'external-service' && mine!.outside![0].at === 'https://msc.example.test/s/orders', `outside row: ${JSON.stringify(mine!.outside)}`);
    // An app whose map keeps everything on this server names nothing outside.
    assert(apps.filter(r => r.filename !== svc).every(r => r.outside === undefined), `another app named outside data: ${JSON.stringify(apps)}`);
  });

  await test('the erasure plan names what the data map says has already left (an application on a Central), on REST and to the person\'s agent over MCP; a work in progress is not named', async () => {
    const host = `host${stamp}.html`;
    await publish(leaver, host);
    const away = (what: string, status: string, where: string) => ({
      what, status, where, controlledBy: 'the application\'s owner on that Central', deletion: `Deleting this app leaves ${what} there.`,
    });
    const map = await json(`/v1/datamap/apps/${leaver.name}/${host}`, {
      method: 'PUT', headers: auth(leaver.token),
      body: JSON.stringify({ spec: 'aimeat.datamap/2', what: 'A host page.', usedFor: 'Showing an application.', form: 'one-person', arrangement: 'x', machinery: [], leaves: [],
        held: [{ what: 'embed.demo.example.test', holds: 'the application\'s items', kind: 'user-written', usedFor: 'app-resumes-where-it-left', where: 'owner-memory-private',
          whereExactly: 'https://demo.example.test/', owner: 'person', readers: 'owner-only', writers: ['the-app-for-the-person'], shape: 'one-record', keptFor: 'until-deleted',
          lossRisk: 'user-can-rewrite', personalData: 'yes', why: 'test' }],
        elsewhere: [
          away('the application\'s files', 'already-left', 'Microservices Central, https://demo.example.test/'),
          away('a login at the shop', 'account-in-a-foreign-system', 'https://shop.example.test/'),
          away('a draft export', 'work-in-progress', 'this server'),
        ] }),
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
    type Out = { what: string; holds: string; where: string; at: string; controlled_by?: string; deletion?: string };
    const check = (apps: Array<{ filename: string; outside?: Out[] }>, surface: string) => {
      const mine = apps.find(r => r.filename === host);
      const out = mine?.outside ?? [];
      assert(out.length === 2, `${surface} outside: ${JSON.stringify(mine)}`);
      const files = out.find(r => r.what === 'the application\'s files');
      assert(files?.where === 'elsewhere' && files.at === 'Microservices Central, https://demo.example.test/' && files.holds === ''
        && files.controlled_by === 'the application\'s owner on that Central' && files.deletion === 'Deleting this app leaves the application\'s files there.', `${surface} files row: ${JSON.stringify(out)}`);
      assert(out.some(r => r.what === 'a login at the shop' && r.where === 'elsewhere' && r.at === 'https://shop.example.test/'), `${surface} account row: ${JSON.stringify(out)}`);
      assert(!out.some(r => r.what === 'a draft export' || r.what === 'embed.demo.example.test'), `${surface} named data that is on this server: ${JSON.stringify(out)}`);
      // The app whose map keeps a service outside still names only that row.
      const svcRow = apps.find(r => r.filename === `svc${stamp}.html`);
      assert(svcRow?.outside?.length === 1 && svcRow.outside[0].where === 'external-service', `${surface} svc app: ${JSON.stringify(svcRow)}`);
    };
    const plan = await json('/v1/me/erasure-plan', { headers: auth(leaver.token) });
    assert(plan.status === 200, `plan: ${plan.status}`);
    check(plan.body.data.apps, 'REST');
    const s = await openSession(BASE, (await makeAgent(BASE, leaver, ['memory:read'])).token);
    const viaMcp = await callTool(s, 'aimeat_owner_erasure_plan', {});
    assert(!viaMcp.isError, `MCP plan: ${viaMcp.text}`);
    check(viaMcp.data.apps, 'MCP');
  });

  let custodyId = '';
  await test('the erasure plan says operator for a used app and delete for an unused one; the erasure follows it and holds the deleted app\'s audit log', async () => {
    custodyId = await publish(leaver, `used${stamp}.html`);
    await publish(leaver, `lone${stamp}.html`);
    // An entry in the lone app's audit log: a record a law asks to keep, which the erasure holds.
    const parked = await json(`/v1/apps/${encodeURIComponent(`lone${stamp}.html`)}`, { method: 'PATCH', headers: auth(leaver.token), body: JSON.stringify({ parked: true }) });
    assert(parked.status === 200, `park: ${parked.status} ${JSON.stringify(parked.body?.error)}`);
    const g = await appConsent(`${leaver.name}/used${stamp}.html`, user.token, 'memory:read');
    assert(g.status === 200, `grant: ${g.status}`);
    const plan = await json('/v1/me/erasure-plan', { headers: auth(leaver.token) });
    assert(plan.status === 200, `plan: ${plan.status} ${JSON.stringify(plan.body?.error)}`);
    const rows = plan.body.data.apps as Array<{ filename: string; will: string }>;
    assert(rows.find(r => r.filename === `used${stamp}.html`)?.will === 'operator', `used: ${JSON.stringify(rows)}`);
    assert(rows.find(r => r.filename === `lone${stamp}.html`)?.will === 'delete', `lone: ${JSON.stringify(rows)}`);
    const del = await json(`/v1/owners/${leaver.name}`, { method: 'DELETE', headers: auth(leaver.token), body: JSON.stringify({}) });
    assert(del.status === 200, `erase: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const log = (del.body.data.deletion_log as string[]).join(' ');
    assert(/apps_to_custody:1/.test(log), `custody in the log: ${log}`);
    assert(/legal_records_held:\d+/.test(log), `the audit log was held: ${log}`);
  });

  await test('an operator lists the app in custody and gives it on; the recipient\'s accept ends the custody; a person who is no operator cannot list it', async () => {
    const notOperator = await json('/v1/me/app-offers', { headers: auth(user.token) });
    assert(notOperator.status === 200 && notOperator.body.data.custody === undefined, `a person got the custody apps: ${JSON.stringify(notOperator.body?.data)}`);
    const list = await json('/v1/me/app-offers', { headers: auth(operator.token) });
    assert(list.status === 200 && list.body.data.custody.some((a: { app_id: string }) => a.app_id === custodyId), `custody list: ${JSON.stringify(list.body)}`);
    const offer = await json(transfer(custodyId), { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ to: heir.name }) });
    assert(offer.status === 201 && offer.body.data.offer.from_custody === true, `operator offer: ${offer.status} ${JSON.stringify(offer.body)}`);
    const acc = await json(transfer(custodyId, '/accept'), { method: 'POST', headers: auth(heir.token), body: '{}' });
    assert(acc.status === 200, `accept: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    const after = await json('/v1/me/app-offers', { headers: auth(operator.token) });
    assert(!after.body.data.custody.some((a: { app_id: string }) => a.app_id === custodyId), 'the custody ended');
  });

  await test('with apps.legal_records = export-and-consent the erasure is refused without the confirmation and runs with it', async () => {
    await publish(strict, `kept${stamp}.html`);
    const parked = await json(`/v1/apps/${encodeURIComponent(`kept${stamp}.html`)}`, { method: 'PATCH', headers: auth(strict.token), body: JSON.stringify({ parked: true }) });
    assert(parked.status === 200, `park: ${parked.status} ${JSON.stringify(parked.body?.error)}`);
    const on = await json('/v1/admin/config', { method: 'PUT', headers: auth(operator.token), body: JSON.stringify({ changes: [{ path: 'apps.legal_records', value: 'export-and-consent' }] }) });
    assert(on.status === 200, `setting: ${on.status} ${JSON.stringify(on.body?.error)}`);
    try {
      const refused = await json(`/v1/owners/${strict.name}`, { method: 'DELETE', headers: auth(strict.token), body: JSON.stringify({}) });
      expectRefusal(refused, 409);
      assert(refused.body?.error?.code === 'LEGAL_RECORDS_CONSENT_REQUIRED', `code: ${refused.body?.error?.code}`);
      const ok = await json(`/v1/owners/${strict.name}`, { method: 'DELETE', headers: auth(strict.token), body: JSON.stringify({ legal_records_consent: { exported: true, accepts_duty: true } }) });
      assert(ok.status === 200, `erase with consent: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    } finally {
      await json('/v1/admin/config', { method: 'PUT', headers: auth(operator.token), body: JSON.stringify({ changes: [{ path: 'apps.legal_records', value: 'keep' }] }) });
    }
  });

  await test('the account apps.custody_account names holds the apps while it is an active operator; deactivated, the active operator holds them and the Security page says so', async () => {
    const named = await registerOwner(BASE, `trn${stamp}`);
    const first = await registerOwner(BASE, `trx${stamp}`);
    const second = await registerOwner(BASE, `try${stamp}`);
    const asOperator = (path: string, body: unknown, method = 'POST') => json(path, { method, headers: auth(operator.token), body: JSON.stringify(body) });
    const grant = await asOperator('/v1/admin/roles/grant', { owner: named.name, role: 'operator' });
    assert(grant.status === 200, `role: ${grant.status} ${JSON.stringify(grant.body?.error)}`);
    // With no account named, the overview names the oldest active operator: the holder to fall back to.
    const unnamed = await json('/v1/admin/security/overview', { headers: auth(operator.token) });
    const oldest = unnamed.body?.data?.now?.custody_account?.in_use as string | undefined;
    const on = await asOperator('/v1/admin/config', { changes: [{ path: 'apps.custody_account', value: named.name }] }, 'PUT');
    assert(on.status === 200, `setting: ${on.status} ${JSON.stringify(on.body?.error)}`);
    // Erases a person whose app somebody else uses, and answers who holds that app after it.
    const holderAfterErasing = async (who: Who): Promise<string> => {
      const f = `held-${who.name}.html`;
      const id = await publish(who, f);
      const g = await appConsent(`${who.name}/${f}`, user.token, 'memory:read');
      assert(g.status === 200, `grant: ${g.status}`);
      const del = await json(`/v1/owners/${who.name}`, { method: 'DELETE', headers: auth(who.token), body: JSON.stringify({}) });
      assert(del.status === 200, `erase: ${del.status} ${JSON.stringify(del.body?.error)}`);
      const list = await json('/v1/me/app-offers', { headers: auth(operator.token) });
      const row = (list.body?.data?.custody ?? []).find((a: { app_id: string }) => a.app_id === id);
      return String(row?.app ?? '').split('/')[0]!;
    };
    const overview = async () => {
      const o = await json('/v1/admin/security/overview', { headers: auth(operator.token) });
      assert(o.status === 200, `overview: ${o.status}`);
      return o.body.data.now.custody_account as { named: string | null; in_use: string | null; reason: string | null };
    };
    try {
      const before = await overview();
      assert(oldest !== named.name && !!oldest, `the oldest operator: ${oldest}`);
      assert(before?.named === named.name && before.in_use === named.name && before.reason === null, `active: ${JSON.stringify(before)}`);
      const whileActive = await holderAfterErasing(first);
      assert(whileActive === named.name, `the named operator does not hold the app: ${whileActive}`);

      const off = await asOperator(`/v1/admin/owners/${named.name}/disable`, {});
      assert(off.status === 200, `disable: ${off.status} ${JSON.stringify(off.body?.error)}`);
      const afterOff = await holderAfterErasing(second);
      assert(afterOff === oldest, `a deactivated account was given the app: ${afterOff}`);
      const now = await overview();
      assert(now?.named === named.name && now.in_use === oldest && now.reason === 'deactivated', `deactivated: ${JSON.stringify(now)}`);
    } finally {
      await asOperator('/v1/admin/config', { changes: [{ path: 'apps.custody_account', value: '' }] }, 'PUT');
    }
  });

  await test('an agent works through both tools; an agent of another person and one without the word are refused', async () => {
    const s = await openSession(BASE, (await makeAgent(BASE, rcpt, ['memory:read', 'app:write'])).token);
    const list = await callTool(s, 'aimeat_app_transfer', { action: 'list' });
    assert(!list.isError && Array.isArray(list.data?.incoming), `list: ${list.text}`);
    const preview = await callTool(s, 'aimeat_app_transfer', { action: 'preview', app_id: appId });
    assert(!preview.isError && preview.data?.app === `${rcpt.name}/${FILE}`, `preview: ${preview.text}`);
    const plan = await callTool(s, 'aimeat_owner_erasure_plan', {});
    assert(!plan.isError && plan.data?.apps?.some((a: { app_id: string }) => a.app_id === appId), `plan: ${plan.text}`);
    const stranger = await openSession(BASE, (await makeAgent(BASE, user, ['memory:read', 'app:write'])).token);
    const offer = await callTool(stranger, 'aimeat_app_transfer', { action: 'offer', app_id: appId, to: user.name });
    assert(offer.isError && /FORBIDDEN/.test(offer.text), `another person's agent offered the app: ${offer.text}`);
    const incoming = await callTool(stranger, 'aimeat_app_transfer', { action: 'list' });
    assert(!incoming.isError && !JSON.stringify(incoming.data?.incoming ?? []).includes(appId), `the refused offer reached its recipient: ${incoming.text.slice(0, 300)}`);
    const noWord = await openSession(BASE, (await makeAgent(BASE, rcpt, ['task:read'])).token);
    const refused = await callTool(noWord, 'aimeat_owner_erasure_plan', {});
    assert(refused.isError, `an agent without memory:read read the plan: ${refused.text}`);
  });

  finish();
})();
