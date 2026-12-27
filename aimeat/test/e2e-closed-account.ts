/**
 * @file test/e2e-closed-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a closed account made public is gone from every list and address, and is back when the
 *   account opens again (moderation.hide_closed_content on): apps, on REST, the catalogue and MCP. With the
 *   setting off, a closed account's app stays, as on every node before the setting existed. A moderator's
 *   decision against one app hides that app alone, an update of it does not make the hide permanent, and
 *   turning the decision over shows it again. The other kinds: e2e-closed-account-places.ts,
 *   e2e-closed-account-files.ts and e2e-closed-account-market.ts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-closed-account
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5, rows 1 and 2).
 */
import { assert, finish, test } from './helpers/harness.js';
import { closeAccount, hideClosed, openAccount, proveClosing, proveDecided, type Look } from './helpers/closed-account.js';
import { openWorld } from './helpers/stranger/world.js';
import { callTool } from './helpers/mcp-session.js';

console.log('\n=== CLOSED ACCOUNT E2E (apps) ===\n');
const w = await openWorld('ca');
const FILE = `tide-${w.S}.html`;
const MISSING = `none-${w.S}.html`;
const page = (line: string) => Buffer.from(`<!doctype html><title>${w.word}</title><p>${line} ${w.word}</p>`).toString('base64');

const publish = (line: string) => w.post('/v1/apps', w.alice.token, {
    filename: FILE, content: page(line), mime_type: 'text/html', listing: 'listed', open_to: 'anyone',
    name: `Tide ${w.word}`, description: `A tide table ${w.word}`,
});

await test('fixture: alice publishes an app that anybody opens', async () => {
    await publish('first');
});

await test('only an operator closes an account: bob is refused, and alice still works', async () => {
    const r = await w.send(`/v1/admin/owners/${w.alice.name}/disable`, w.bob.token, {});
    assert(r.status === 403, `bob closed alice: ${r.status} ${r.text.slice(0, 220)}`);
    assert((await w.get('/v1/memory?limit=1', w.alice.token)).status === 200, 'alice does not work any more');
});

const address = (path: (file: string) => string, name: string, token?: string): Look => ({
    name, ask: () => w.get(path(FILE), token), missing: () => w.get(path(MISSING), token), names: [[FILE, MISSING]],
});
const looks: Look[] = [
    address(f => `/v1/apps/${w.alice.name}/${f}`, 'the app, signed out'),
    address(f => `/v1/apps/${w.alice.name}/${f}`, 'the app, to another account', w.bob.token),
    { name: 'the catalogue, signed out', ask: () => w.get(`/v1/apps?q=${w.word}`) },
    { name: 'the catalogue, to another account', ask: () => w.get(`/v1/apps?q=${w.word}`, w.bob.token) },
    { name: 'aimeat_app_list', ask: async () => ({ status: 200, text: JSON.stringify(await callTool(w.carolMcp, 'aimeat_app_list', { search: w.word })) }) },
];

console.log('\nPhase 1 — the setting is off');
await test('a closed account\'s app stays', async () => {
    await closeAccount(w, w.alice.name);
    const r = await looks[0].ask();
    assert(r.status === 200 && r.text.includes(w.word), `the app went with the account: ${r.status} ${r.text.slice(0, 200)}`);
    await openAccount(w, w.alice.name);
});

console.log('\nPhase 2 — the setting is on');
await hideClosed(w, true);
await proveClosing(w, looks);

console.log('\nPhase 3 — a decision against one app');
await proveDecided(w, 'app', `${w.alice.name}/${FILE}`, looks);

finish();
