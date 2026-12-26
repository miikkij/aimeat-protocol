/**
 * @file test/e2e-extension-owner-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an in-place update of an extension does to the config its owner set
 *   (services/extension/owner-config.ts). Until 2026-12-01 an update rebuilt the config from the new
 *   manifest, so a value set with PATCH /v1/extensions/:name/config returned to the manifest's
 *   default and nothing in the answer said so.
 *
 *     1. A value the owner set is still what a run sees after an update; a value nobody set follows
 *        the new manifest; a field the new manifest dropped is named, never carried.
 *     2. The same manifest again is unchanged, and the owner's value is still there.
 *     3. A second owner cannot set the config.
 *
 *   The config is read through the action itself: the stored record and what a run sees are two
 *   things, and the second is what the owner notices.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-extension-owner-config
 * @version-history
 *   2026-12-26 — A PUT to a name another account holds makes the caller's own `<account>/<name>`; it was 403.
 *   2026-12-15 — Rule 2b: the removed extension reads 404 from GET /v1/extensions/{name}.
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import { registerOwner } from './helpers/owner-login.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const EXT = `ownercfg-${stamp}`;
let ownerToken = '';
let strangerToken = '';
const ownerAuth = () => ({ Authorization: `Bearer ${ownerToken}` });
const strangerAuth = () => ({ Authorization: `Bearer ${strangerToken}` });

const manifest = (version: string, fields: string) => `
extension: "1.0"
metadata:
  name: "${EXT}"
  version: "${version}"
  description: "Answers with the config a run sees, to prove what an update keeps"
  author: "test"
required_apis:
  - memory
config:
${fields}
actions:
  - id: read
    description: "Answer with the config the run sees"
    method: POST
    path: "/v1/ext/${EXT}/read"
    script: "actions/read.js"
limits:
  memory_mb: 16
  timeout_ms: 2000
  max_api_calls: 10
federation:
  advertise: false
`;
const V1 = manifest('1.0.0', `  GREETING:
    type: string
    default: "Hello"
  LIMIT:
    type: number
    default: 5
  OLD:
    type: string
    default: "x"`);
const V2 = manifest('2.0.0', `  GREETING:
    type: string
    default: "Hello"
  LIMIT:
    type: number
    default: 9
  ADDED:
    type: string
    default: "n"`);
const scripts: Record<string, string> = {
  'actions/read.js': `export default async function(ctx) {
    const c = ctx.config || {};
    return { greeting: c.GREETING, limit: c.LIMIT, old: c.OLD === undefined ? null : c.OLD, added: c.ADDED === undefined ? null : c.ADDED };
  }`,
};
/** The config as a run of the extension sees it. */
const seenByRun = async () => {
  const run = await json(`/v1/ext/${EXT}/read`, { method: 'POST', headers: ownerAuth(), body: JSON.stringify({}) });
  assert(run.status === 200, `read action ${run.status}: ${JSON.stringify(run.body)}`);
  return (run.body.data?.result ?? run.body.data) as { greeting: unknown; limit: unknown; old: unknown; added: unknown };
};
const setConfig = (values: Record<string, unknown>, headers: Record<string, string>) =>
  json(`/v1/extensions/${EXT}/config`, { method: 'PATCH', headers, body: JSON.stringify({ config: values }) });
const update = (yaml: string) =>
  json(`/v1/extensions/${EXT}`, { method: 'PUT', headers: ownerAuth(), body: JSON.stringify({ manifest: yaml, scripts }) });

console.log('\n=== An extension update keeps the config values the owner set ===\n');

await test('two owners; the first installs 1.0.0, activates it, and the run sees the manifest\'s values', async () => {
  ownerToken = (await registerOwner(BASE, `cfgowner${stamp}`)).token;
  strangerToken = (await registerOwner(BASE, `cfgstranger${stamp}`)).token;
  const inst = await json('/v1/extensions', { method: 'POST', headers: ownerAuth(), body: JSON.stringify({ manifest: V1, scripts }) });
  assert(inst.status === 201, `install ${inst.status}: ${JSON.stringify(inst.body)}`);
  const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: ownerAuth() });
  assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body)}`);
  const seen = await seenByRun();
  assert(seen.greeting === 'Hello' && seen.limit === 5 && seen.old === 'x', `the manifest's values: ${JSON.stringify(seen)}`);
});

await test('the owner sets two values, and the run sees them', async () => {
  const set = await setConfig({ GREETING: 'Moi', OLD: 'y' }, ownerAuth());
  assert(set.status === 200, `config ${set.status}: ${JSON.stringify(set.body)}`);
  const seen = await seenByRun();
  assert(seen.greeting === 'Moi' && seen.old === 'y' && seen.limit === 5, `the owner's values: ${JSON.stringify(seen)}`);
});

await test('an update to 2.0.0 keeps the value the owner set, follows the manifest for the rest, and says which', async () => {
  const put = await update(V2);
  assert(put.status === 200, `update ${put.status}: ${JSON.stringify(put.body)}`);
  assert(put.body.data?.action === 'updated', `action ${put.body.data?.action}`);
  assert(JSON.stringify(put.body.data?.config_kept) === '["GREETING"]', `config_kept ${JSON.stringify(put.body.data?.config_kept)}`);
  // OLD was the owner's too, and 2.0.0 no longer declares it: named, never carried.
  assert(JSON.stringify(put.body.data?.config_dropped) === '["OLD"]', `config_dropped ${JSON.stringify(put.body.data?.config_dropped)}`);
  const seen = await seenByRun();
  assert(seen.greeting === 'Moi', `the owner's value is gone after the update: ${JSON.stringify(seen)}`);
  // LIMIT was never set by the owner, so the author's new default reaches this install.
  assert(seen.limit === 9, `a value nobody set must follow the new manifest: ${JSON.stringify(seen)}`);
  assert(seen.old === null && seen.added === 'n', `the new manifest's fields: ${JSON.stringify(seen)}`);
  const read = await json(`/v1/extensions/${EXT}`, { headers: ownerAuth() });
  assert(read.body.data?.extension?.version === '2.0.0', `the version reads ${JSON.stringify(read.body.data?.extension?.version)}`);
});

await test('the same manifest again is unchanged, and the owner\'s value is still there', async () => {
  // Before the mark, the owner's value made an identical manifest read as a change, and the
  // "update" that followed was what reset it.
  const put = await update(V2);
  assert(put.status === 200, `status ${put.status}: ${JSON.stringify(put.body)}`);
  assert(put.body.data?.action === 'unchanged', `expected unchanged, got ${put.body.data?.action}`);
  const seen = await seenByRun();
  assert(seen.greeting === 'Moi' && seen.limit === 9, `after the no-op: ${JSON.stringify(seen)}`);
});

await test('FAILURE: a second owner cannot set the config or update the extension, and the value stays the owner\'s', async () => {
  // On the config route "not found" and "not yours" read the same (routes/extensions/config.ts).
  const theirs = await setConfig({ GREETING: 'Theirs' }, strangerAuth());
  assert(theirs.status === 404, `expected 404, got ${theirs.status}`);
  const put = await json(`/v1/extensions/${EXT}`, { method: 'PUT', headers: strangerAuth(), body: JSON.stringify({ manifest: V2, scripts }) });
  // The second owner gets an extension of their own under their account's name.
  assert(put.status === 201 && String(put.body.data.extension.full_name).endsWith(`/${EXT}`), `a second owner's update: ${put.status}`);
  // By its exact address the owner's extension refuses them.
  const exact = await json(`/v1/extensions/${encodeURIComponent(`cfgowner${stamp}/${EXT}`)}`, { method: 'PUT', headers: strangerAuth(), body: JSON.stringify({ manifest: V1, scripts }) });
  expectRefusal(exact, 403);
  const kept = await json(`/v1/extensions/${EXT}`, { headers: ownerAuth() });
  assert(kept.body.data?.extension?.version === '2.0.0', `the owner's version after it: ${JSON.stringify(kept.body.data?.extension?.version)}`);
  const seen = await seenByRun();
  assert(seen.greeting === 'Moi', `a refused write changed the value: ${JSON.stringify(seen)}`);
});

await test('the owner removes the extension', async () => {
  const gone = await json(`/v1/extensions/${EXT}`, { method: 'DELETE', headers: ownerAuth() });
  assert(gone.status === 200, `delete ${gone.status}: ${JSON.stringify(gone.body)}`);
  const read = await json(`/v1/extensions/${EXT}`, { headers: ownerAuth() });
  assert(read.status === 404, `the removed extension is gone: ${read.status}`);
});

finish();
