/**
 * @file test/e2e-app-transfer-offer-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the offer a recipient accepts when an app moves to another owner
 *   (services/app/transfer/service.ts), through the real routes and the node MCP. An offer the owner
 *   changed after the recipient read it is not accepted: an accept naming the offer it read, or naming
 *   none, is refused OFFER_CHANGED and nothing moves; the accept naming the current offer moves the app
 *   (F-fdcc8dfd91). The same offer made again tells the recipient nothing new (F-fec0967db1), and an
 *   agent's eleventh offer in a minute is refused on MCP and REST alike. A recipient's private app of
 *   the same name is not named to the offerer; the accept tells the recipient instead, and a listed one
 *   is still named at the offer (F-c6dc170c3b).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-transfer-offer-binding
 * @version-history
 *   2026-12-17 — Initial (security review portion 25). On the old code: the accept without offered_at
 *     after a changed offer moved the app (200) with the former owner kept at `full`; the repeated offer
 *     notified again; the eleventh offer was taken; the offer naming a recipient's unlisted app answered
 *     409 FILENAME_TAKEN.
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  '<title>Bound</title></head><body><p>bound</p></body></html>',
].join('\n');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
type Who = { name: string; token: string };

(async () => {
  console.log('\n── App transfer: the offer the recipient read ──');
  const alice = await registerOwner(BASE, `oba${stamp}`);
  const bob = await registerOwner(BASE, `obb${stamp}`);
  const carol = await registerOwner(BASE, `obc${stamp}`);
  const dave = await registerOwner(BASE, `obd${stamp}`);

  const publish = async (who: Who, f: string) => {
    const r = await json('/v1/apps', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(f)), name: 'Bound', description: 'An app that moves.' }) });
    // Every app here is new, so the publish creates it.
    assert(r.status === 201, `publish ${f}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(who.name)}/${encodeURIComponent(f)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    const id = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    return id;
  };
  const transfer = (appId: string, path = '') => `/v1/apps/${appId}/transfer${path}`;
  const offerTo = (by: Who, appId: string, body: Record<string, unknown>) =>
    json(transfer(appId), { method: 'POST', headers: auth(by.token), body: JSON.stringify(body) });
  const incoming = async (who: Who, appId: string) => {
    const r = await json('/v1/me/app-offers', { headers: auth(who.token) });
    return (r.body?.data?.incoming ?? []).find((o: { app_id: string }) => o.app_id === appId) as { offered_at: string; choices: { formerOwner: string } } | undefined;
  };
  const ownsApp = async (who: Who, f: string) => (await json(`/v1/apps/${who.name}/${f}?mode=inline`, { headers: auth(who.token), redirect: 'manual' })).status !== 404;

  await test('an accept after the owner changed the offer is refused, without naming the offer and naming the old one; nothing moves', async () => {
    const f = `swap${stamp}.html`;
    const appId = await publish(alice, f);
    assert(/^app_/.test(appId), `stable id: ${appId}`);
    assert((await offerTo(alice, appId, { to: bob.name, choices: { formerOwner: 'none' } })).status === 201, 'first offer');
    const read = await incoming(bob, appId);
    assert(read?.choices.formerOwner === 'none', `bob read: ${JSON.stringify(read)}`);
    const swapped = await offerTo(alice, appId, { to: bob.name, choices: { formerOwner: 'full' } });
    assert(swapped.status === 201, `changed offer: ${swapped.status}`);
    const bare = await json(transfer(appId, '/accept'), { method: 'POST', headers: auth(bob.token), body: '{}' });
    expectRefusal(bare, 409);
    assert(bare.body?.error?.code === 'OFFER_CHANGED', `bare accept: ${bare.status} ${JSON.stringify(bare.body?.error ?? bare.body?.data)}`);
    const stale = await json(transfer(appId, '/accept'), { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ offered_at: read!.offered_at }) });
    expectRefusal(stale, 409);
    assert(stale.body?.error?.code === 'OFFER_CHANGED', `stale accept: ${JSON.stringify(stale.body?.error)}`);
    assert(await ownsApp(alice, f), 'the app stayed alice\'s');
    assert(!(await ownsApp(bob, f)), 'bob holds no copy');
    // Read again, bob accepts what he now reads, and the app moves on those terms.
    const now = await incoming(bob, appId);
    assert(now?.choices.formerOwner === 'full' && now.offered_at !== read!.offered_at, `bob reads the change: ${JSON.stringify(now)}`);
    const ok = await json(transfer(appId, '/accept'), { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ offered_at: now!.offered_at }) });
    assert(ok.status === 200 && ok.body?.data?.app === `${bob.name}/${f}`, `accept: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    assert(await ownsApp(bob, f), 'the app is bob\'s');
  });

  await test('over MCP the accept names the offer it read; a changed one is refused and the current one moves the app', async () => {
    const f = `swapm${stamp}.html`;
    const appId = await publish(alice, f);
    const owner = await openSession(BASE, (await makeAgent(BASE, alice, ['memory:read', 'app:write'])).token);
    const rcpt = await openSession(BASE, (await makeAgent(BASE, bob, ['memory:read', 'app:write'])).token);
    const first = await callTool(owner, 'aimeat_app_transfer', { action: 'offer', app_id: appId, to: bob.name });
    assert(!first.isError, `offer: ${first.text}`);
    const seen = await callTool(rcpt, 'aimeat_app_transfer', { action: 'preview', app_id: appId });
    const seenAt = seen.data?.offer?.offered_at as string;
    assert(!seen.isError && !!seenAt, `preview: ${seen.text}`);
    const changed = await callTool(owner, 'aimeat_app_transfer', { action: 'offer', app_id: appId, to: bob.name, choices: { formerOwner: 'publisher' } });
    assert(!changed.isError, `changed: ${changed.text}`);
    const stale = await callTool(rcpt, 'aimeat_app_transfer', { action: 'accept', app_id: appId, offered_at: seenAt });
    assert(stale.isError && /OFFER_CHANGED/.test(stale.text), `stale accept: ${stale.text}`);
    assert(await ownsApp(alice, f), 'the app stayed alice\'s');
    const now = await callTool(rcpt, 'aimeat_app_transfer', { action: 'list' });
    const cur = (now.data?.incoming ?? []).find((o: { app_id: string }) => o.app_id === appId) as { offered_at: string } | undefined;
    const ok = await callTool(rcpt, 'aimeat_app_transfer', { action: 'accept', app_id: appId, offered_at: cur?.offered_at });
    assert(!ok.isError && ok.data?.app === `${bob.name}/${f}`, `accept: ${ok.text}`);
    assert(await ownsApp(bob, f), 'the app is bob\'s');
  });

  await test('use kept: an offer never changed is accepted without naming it, as before', async () => {
    const f = `plain${stamp}.html`;
    const appId = await publish(alice, f);
    assert((await offerTo(alice, appId, { to: carol.name })).status === 201, 'offer');
    const ok = await json(transfer(appId, '/accept'), { method: 'POST', headers: auth(carol.token), body: '{}' });
    assert(ok.status === 200, `accept: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    assert(await ownsApp(carol, f), 'the app is carol\'s');
  });

  await test('the same offer made again tells the recipient nothing new; a changed one tells them', async () => {
    const f = `again${stamp}.html`;
    const appId = await publish(alice, f);
    const count = async () => {
      const r = await json('/v1/notifications?limit=100', { headers: auth(dave.token) });
      return ((r.body?.data?.notifications ?? []) as Array<{ title?: string }>).filter(n => (n.title ?? '').includes(f)).length;
    };
    assert((await offerTo(alice, appId, { to: dave.name, note: 'yours' })).status === 201, 'offer');
    assert(await count() === 1, `one notice after the offer: ${await count()}`);
    for (let n = 0; n < 3; n++) {
      const again = await offerTo(alice, appId, { to: dave.name, note: 'yours' });
      assert(again.status === 201 && again.body?.data?.repeated === true, `repeat ${n}: ${again.status} ${JSON.stringify(again.body?.data)}`);
    }
    assert(await count() === 1, `still one notice after three repeats: ${await count()}`);
    assert((await offerTo(alice, appId, { to: dave.name, note: 'changed' })).status === 201, 'changed offer');
    assert(await count() === 2, `the change is told: ${await count()}`);
    assert((await json(transfer(appId), { method: 'DELETE', headers: auth(alice.token) })).status === 200, 'cancel');
  });

  await test('a recipient\'s unlisted app of the same name is not named to the offerer; the accept tells the recipient; a listed one is named', async () => {
    const f = `clash${stamp}.html`;
    const mine = await publish(alice, f);
    await publish(carol, f);
    const unlist = await json(`/v1/apps/${f}`, { method: 'PATCH', headers: auth(carol.token), body: JSON.stringify({ listing: 'unlisted' }) });
    assert(unlist.status === 200 && unlist.body?.data?.listing === 'unlisted', `unlist: ${unlist.status} ${JSON.stringify(unlist.body?.error ?? unlist.body?.data)}`);
    const offer = await offerTo(alice, mine, { to: carol.name });
    assert(offer.status === 201, `the offer named carol's unlisted app: ${offer.status} ${offer.body?.error?.code}`);
    const accept = await json(transfer(mine, '/accept'), { method: 'POST', headers: auth(carol.token), body: '{}' });
    expectRefusal(accept, 409);
    assert(accept.body?.error?.code === 'FILENAME_TAKEN', `accept: ${accept.body?.error?.code}`);
    assert(await ownsApp(alice, f) && await ownsApp(carol, f), 'both apps stayed where they were');
    assert((await json(transfer(mine), { method: 'DELETE', headers: auth(alice.token) })).status === 200, 'cancel');
    // Listed, the collision is everyone's to see, and the offer is refused at once as before.
    const g = `seen${stamp}.html`;
    const listed = await publish(alice, g);
    await publish(dave, g);
    const clash = await offerTo(alice, listed, { to: dave.name });
    expectRefusal(clash, 409);
    assert(clash.body?.error?.code === 'FILENAME_TAKEN', `listed clash: ${clash.body?.error?.code}`);
    assert(!(await incoming(dave, listed)), 'no offer reached dave');
  });

  await test('an agent\'s eleventh offer in a minute is refused on MCP, and its REST offer counts in the same limit', async () => {
    const f = `many${stamp}.html`;
    const appId = await publish(alice, f);
    const agent = await makeAgent(BASE, alice, ['memory:read', 'app:write']);
    const s = await openSession(BASE, agent.token);
    for (let n = 0; n < 10; n++) {
      const r = await callTool(s, 'aimeat_app_transfer', { action: 'offer', app_id: appId, to: dave.name, note: `try ${n}` });
      assert(!r.isError, `offer ${n}: ${r.text}`);
    }
    const over = await callTool(s, 'aimeat_app_transfer', { action: 'offer', app_id: appId, to: dave.name, note: 'eleven' });
    assert(over.isError && /RATE_LIMITED/.test(over.text), `eleventh offer: ${over.text}`);
    const rest = await offerTo(agent, appId, { to: dave.name, note: 'twelve' });
    expectRefusal(rest, 429);
    // Neither refused offer changed the open one: dave reads the tenth.
    const left = await incoming(dave, appId) as unknown as { note?: string } | undefined;
    assert(left?.note === 'try 9', `the open offer is the tenth: ${JSON.stringify(left)}`);
  });

  finish();
})();
