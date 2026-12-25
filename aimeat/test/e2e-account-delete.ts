/**
 * @file test/e2e-account-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a person deleting their own account (services/owner/erasure-confirmation.ts,
 *   services/owner/erasure-preview.ts, mcp/account-delete.ts):
 *   - the preview says what goes, which organism gets which owner, what stays and how to confirm, and
 *     the MCP tool and its CLI twin say the same to the person's own agent, with the page's address;
 *   - an app, another account and an agent without the word read no preview;
 *   - a session alone deletes nothing: no password, a wrong password, another account's password; the
 *     account, its records and its memberships are all there after each refusal;
 *   - the password deletes it: the records, the agent and both spellings of every organism membership
 *     are gone, the organism has the owner the preview named, and the next holder of the name is a
 *     member of nothing (Core ID-11);
 *   - an app given to a name with no account deletes nothing; given to an account, the offer reaches it;
 *   - with two-step sign-in on, the password and a code (or a backup code) are both needed;
 *   - a first password set from a session confirms only after a new sign-in;
 *   - an account with no password confirms with a sign-in at most ten minutes old, in person only;
 *   - guesses are counted per account;
 *   - an operator erases another account as before, without that person's password.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-account-delete
 * @version-history
 *   v1.1.0 — 2026-12-25 — A permission given while the account is deleted opens nothing of the next holder
 *     of the name (security review portion 58, C1).
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import { sql } from 'kysely';
import { TOTP, Secret } from 'otpauth';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { callTool, openSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { storageFor } from './helpers/verified-email.js';
import { leaveErasureToTheSuite } from './helpers/confirm-own-erasure.js';

leaveErasureToTheSuite();

const NODE_ID = process.env.E2E_NODE_ID ?? process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now().toString(36).slice(-6);
const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
const call = (method: string, path: string, token: string, body?: unknown) =>
  json(path, { method, headers: bearer(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const erase = (token: string, name: string, body?: unknown) => call('DELETE', `/v1/owners/${name}`, token, body);
const preview = (token: string, name: string) => call('GET', `/v1/owners/${name}/erasure`, token);
const short = (v: unknown): string => String(JSON.stringify(v)).slice(0, 400);

/** The account and what it holds are as they were: read back after every refusal. */
async function stillThere(who: RegisteredOwner, key: string): Promise<void> {
  const me = await call('GET', '/v1/ghii/me', who.token);
  assert(me.status === 200, `the account after a refusal: ${me.status}`);
  const rec = await call('GET', `/v1/memory/${key}`, who.token);
  assert(rec.status === 200, `the record after a refusal: ${rec.status}`);
}
async function note(who: RegisteredOwner, key: string): Promise<void> {
  const r = await call('POST', '/v1/memory', who.token, { key, value: { text: 'mine' }, visibility: 'private' });
  assert(r.status === 201 || r.status === 200, `record: ${r.status} ${short(r.body?.error)}`);
}
async function organism(by: RegisteredOwner, name: string, members: RegisteredOwner[]): Promise<string> {
  const r = await call('POST', '/v1/organisms', by.token, { name, description: 'a shared place', type: 'project', join_policy: 'open', visibility: 'public' });
  assert(r.status === 201, `organism: ${r.status} ${short(r.body?.error)}`);
  const id = r.body.data.organism.id as string;
  for (const m of members) {
    const j = await call('POST', `/v1/organisms/${id}/join`, m.token, {});
    assert(j.status === 201 || j.status === 200, `join: ${j.status} ${short(j.body?.error)}`);
  }
  return id;
}
/** Write the account's sign-in time and its password straight into the node's database. */
async function put(who: string, set: { signedInMinutesAgo?: number; noPassword?: boolean }): Promise<void> {
  const storage = await storageFor() as any;
  if (set.noPassword) await storage.updateGHII(`${who}@${NODE_ID}`, { passwordHash: null });
  if (set.signedInMinutesAgo !== undefined) {
    const at = new Date(Date.now() - set.signedInMinutesAgo * 60_000);
    if (typeof storage.db.prepare === 'function') storage.db.prepare('UPDATE sessions SET issuedAt = ? WHERE owner = ?').run(at.toISOString(), who);
    else await sql`UPDATE "Session" SET "issuedAt" = ${at} WHERE "owner" = ${who}`.execute(storage.db);
  }
  const rec = await storage.getGHII(`${who}@${NODE_ID}`);
  if (set.noPassword) assert(!rec.passwordHash, 'the account has no password now');
}
const codeNow = (secret: string, offset = 0): string =>
  new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 }).generate({ timestamp: Date.now() + offset * 30_000 });
async function armTwoStep(who: RegisteredOwner): Promise<{ secret: string; backup: string[] }> {
  const s = await call('POST', '/v1/ghii/totp/setup', who.token, {});
  assert(s.status === 200, `setup: ${s.status} ${short(s.body?.error)}`);
  const v = await call('POST', '/v1/ghii/totp/verify', who.token, { code: codeNow(s.body.data.totp_secret, -1) });
  assert(v.status === 200, `verify: ${v.status} ${short(v.body?.error)}`);
  const backup = s.body.data.backup_codes as string[];
  assert(Array.isArray(backup) && backup.length > 0, `backup codes: ${short(v.body.data)}`);
  return { secret: s.body.data.totp_secret, backup };
}

(async () => {
  console.log('\n── A person deletes their own account ──');
  // The first account of an empty node is its operator.
  const operator = await registerOwner(BASE, `delop${stamp}`);
  const alice = await registerOwner(BASE, `dela${stamp}`);
  const bob = await registerOwner(BASE, `delb${stamp}`);
  const carol = await registerOwner(BASE, `delc${stamp}`);
  await note(alice, 'delete.note');
  const team = await organism(alice, `Harbour ${stamp}`, [bob]);
  const alone = await organism(alice, `Alone ${stamp}`, []);
  const bobs = await organism(bob, `Bob's ${stamp}`, [alice]);
  const bot = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'delbot', scopes: ['memory:read'] });
  const strong = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'delstrong', scopes: ['memory:read', 'account:security'] });

  await test('the preview says what goes, who gets each organism, what stays and how to confirm', async () => {
    const r = await preview(alice.token, alice.name);
    assert(r.status === 200, `preview: ${r.status} ${short(r.body?.error)}`);
    const d = r.body.data;
    assert(d.goes.memory_records >= 1 && d.goes.agents === 2 && d.goes.organism_memberships === 3, `goes: ${short(d.goes)}`);
    const next = Object.fromEntries((d.organisms_handed_on as any[]).map(o => [o.id, o.next_owner]));
    assert(Object.keys(next).length === 2 && String(next[team]).split('@')[0] === bob.name && next[alone] === null, `handed on: ${short(d.organisms_handed_on)}`);
    assert(d.confirm.with === 'password' && d.only_operator === false && d.export === null, `confirm: ${short(d.confirm)}`);
    assert(Array.isArray(d.stays.places) && d.stays.other.length >= 4 && Array.isArray(d.apps), `stays: ${short(d.stays)}`);
    assert(d.page.endsWith('/v1/profile?tab=dataWallet&section=dw-delete'), `page: ${d.page}`);
  });

  await test('the person\'s agent reads the same over MCP and the CLI, and the tool deletes nothing', async () => {
    const page = (await preview(alice.token, alice.name)).body.data;
    const session = await openSession(BASE, bot.token, 'account-delete');
    const viaMcp = await callTool(session, 'aimeat_account_delete', {});
    assert(!viaMcp.isError, `MCP: ${viaMcp.text.slice(0, 300)}`);
    const viaCli = await callToolOnCli(session, 'aimeat_account_delete', {});
    for (const [surface, r] of [['MCP', viaMcp], ['CLI', viaCli]] as const) {
      assert(r && !r.isError, `${surface}: ${r?.text.slice(0, 300)}`);
      const got = JSON.parse(r!.text);
      const d = got.data ?? got;
      assert(d.page === page.page && d.confirm.with === 'password' && short(d.organisms_handed_on) === short(page.organisms_handed_on), `${surface} says the same: ${short(d)}`);
    }
    await stillThere(alice, 'delete.note');
  });

  await test('another account, another account\'s agent and the operator read no preview of it', async () => {
    expectRefusal(await preview(bob.token, alice.name), 403, 'ACCESS_DENIED');
    expectRefusal(await preview(operator.token, alice.name), 403, 'ACCESS_DENIED');
    expectRefusal(await preview(bot.token, bob.name), 403, 'ACCESS_DENIED');
  });

  await test('a session alone deletes nothing: no password, a wrong one, an empty one', async () => {
    const none = await erase(alice.token, alice.name);
    expectRefusal(none, 403, 'CONFIRMATION_REQUIRED');
    assert(none.body.error.details.confirm_with === 'password', `says with what: ${short(none.body.error)}`);
    expectRefusal(await erase(alice.token, alice.name, { password: '' }), 403, 'CONFIRMATION_REQUIRED');
    // Not a string: the contract refuses it before the handler.
    expectRefusal(await erase(alice.token, alice.name, { password: { $ne: null } }), 400, 'VALIDATION_ERROR');
    expectRefusal(await erase(alice.token, alice.name, { totp_code: '123456' }), 403, 'CONFIRMATION_REQUIRED');
    expectRefusal(await erase(alice.token, alice.name, { password: 'Not-the-password-1' }), 403, 'WRONG_PASSWORD');
    await stillThere(alice, 'delete.note');
  });

  await test('an agent holding account:security needs the password too, and one without it is refused', async () => {
    expectRefusal(await erase(strong.token, alice.name), 403, 'CONFIRMATION_REQUIRED');
    expectRefusal(await erase(bot.token, alice.name, { password: alice.password }), 403);
    expectRefusal(await erase(bob.token, alice.name, { password: bob.password }), 403, 'ACCESS_DENIED');
    await stillThere(alice, 'delete.note');
  });

  await test('the password deletes the account: records, agents and every membership are gone, and bob has the organism', async () => {
    const r = await erase(alice.token, alice.name, { password: alice.password });
    assert(r.status === 200 && r.body.data.deleted === true && r.body.data.agents_deleted === 2, `erase: ${r.status} ${short(r.body)}`);
    assert((await call('GET', '/v1/ghii/me', alice.token)).status === 401, 'the session ended');
    assert((await call('GET', '/v1/memory', bot.token)).status === 401, 'the agent\'s token ended');
    const storage = await storageFor();
    for (const id of [team, alone, bobs]) {
      const o = await storage.getOrganism(id);
      assert(!!o && !JSON.stringify([o.owners, o.admins, o.members, o.creatorGhii]).includes(`"${alice.name}`), `lists of ${id}: ${short(o)}`);
    }
    for (const spelling of [alice.name, alice.ghii]) {
      assert((await storage.listMembershipsByGhii(spelling)).length === 0, `memberships of ${spelling}`);
    }
    const o = (await storage.getOrganism(team))!;
    assert(o.owners.length === 1 && o.owners[0].split('@')[0] === bob.name, `the owner the preview named: ${short(o.owners)}`);
  });

  await test('the next holder of the name is a member of nothing and holds nothing', async () => {
    const again = await registerOwner(BASE, alice.name);
    const d = (await preview(again.token, alice.name)).body.data;
    assert(d.goes.organism_memberships === 0 && d.goes.agents === 0 && d.organisms_handed_on.length === 0, `the new account: ${short(d.goes)}`);
    assert((await call('GET', '/v1/memory/delete.note', again.token)).status === 404, 'the old record');
    const r = await erase(again.token, again.name, { password: again.password });
    assert(r.status === 200, `cleanup: ${r.status} ${short(r.body?.error)}`);
  });

  await test('a permission given while the account is deleted opens nothing of the next holder of the name', async () => {
    const erin = await registerOwner(BASE, `dele${stamp}`);
    const key = 'diary.today';
    const allow = (to: string) => call('POST', '/v1/consent', erin.token, { data_pattern: 'diary.*', recipient: to, purpose: 'reading together', scope: 'local' });
    const read = (who: RegisteredOwner) => call('GET', `/v1/memory/${encodeURIComponent(erin.ghii)}/${key}`, who.token);
    await note(erin, key);
    expectRefusal(await read(carol), 404, 'NOT_FOUND');
    // The designed use: bob reads the record with the permission erin gave.
    const given = await allow(bob.ghii);
    assert(given.status === 201, `consent: ${given.status} ${short(given.body?.error)}`);
    const reads = await read(bob);
    assert(reads.status === 200 && reads.body.data.value.text === 'mine', `bob reads it: ${reads.status} ${short(reads.body?.error)}`);
    // Permissions sent beside the deletion: each is stored before it and goes with it, or is refused.
    const erasing = erase(erin.token, erin.name, { password: erin.password });
    const beside: Promise<any>[] = [];
    for (let i = 0; i < 12; i++) {
      beside.push(allow(i % 2 ? bob.ghii : carol.ghii));
      await new Promise(r => setTimeout(r, 5));
    }
    const gone = await erasing;
    assert(gone.status === 200, `erase: ${gone.status} ${short(gone.body?.error)}`);
    // Which side of the deletion each landed on is chance; what each may answer is not. What is stored is read below.
    const answers = (await Promise.all(beside)).map(r => `${r.status} ${r.body?.error?.code ?? 'stored'}`);
    const unexpected = answers.filter(a => a !== '201 stored' && a !== '410 ACCOUNT_GONE' && !a.startsWith('401 '));
    assert(unexpected.length === 0, `a permission beside the deletion answered: ${unexpected.join(', ')}`);
    const again = await registerOwner(BASE, erin.name);
    await note(again, key);
    expectRefusal(await read(bob), 404, 'NOT_FOUND');
    expectRefusal(await read(carol), 404, 'NOT_FOUND');
    const mine = await call('GET', '/v1/consent', again.token);
    assert(mine.status === 200 && mine.body.data.consents.length === 0, `the new account gave none: ${short(mine.body.data)}`);
    const r = await erase(again.token, again.name, { password: again.password });
    assert(r.status === 200, `cleanup: ${r.status} ${short(r.body?.error)}`);
  });

  await test('an app given to a name with no account deletes nothing; given to an account, the offer reaches its person', async () => {
    const hana = await registerOwner(BASE, `delh${stamp}`);
    await note(hana, 'delete.note');
    const file = `given${stamp}.html`;
    const page = Buffer.from('<!doctype html><html><head><title>Given</title></head><body><h1>Given</h1></body></html>').toString('base64');
    const made = await call('POST', '/v1/apps', hana.token, { filename: file, mime_type: 'text/html', content: page, name: 'Given', description: 'An app that is given on.' });
    assert(made.status === 201 || made.status === 200, `app: ${made.status} ${short(made.body?.error)}`);
    const nobody = `nobody${stamp}`;
    for (const to of [nobody, hana.name]) {
      const r = await erase(hana.token, hana.name, { password: hana.password, apps: { [file]: { give: to } } });
      expectRefusal(r, 400, 'APP_RECEIVER_NOT_FOUND');
      assert(r.body.error.details.accounts.join() === to, `names the account: ${short(r.body.error)}`);
    }
    await stillThere(hana, 'delete.note');
    assert((await preview(hana.token, hana.name)).body.data.apps.some((a: any) => a.filename === file), 'the app is still hers');
    const r = await erase(hana.token, hana.name, { password: hana.password, apps: { [file]: { give: bob.name } } });
    assert(r.status === 200, `given to bob: ${r.status} ${short(r.body?.error)}`);
    const offers = (await call('GET', '/v1/me/app-offers', bob.token)).body.data.incoming;
    assert(JSON.stringify(offers).includes(file), `the offer reached bob: ${short(offers)}`);
  });

  await test('with two-step sign-in on, the password alone, a code alone and a wrong code delete nothing; both do it', async () => {
    const dave = await registerOwner(BASE, `deld${stamp}`);
    await note(dave, 'delete.note');
    const { secret } = await armTwoStep(dave);
    const seen = (await preview(dave.token, dave.name)).body.data.confirm;
    assert(seen.with === 'password' && seen.two_step === true, `the preview asks both: ${short(seen)}`);
    const pw = await erase(dave.token, dave.name, { password: dave.password });
    expectRefusal(pw, 403, 'CONFIRMATION_REQUIRED');
    assert(pw.body.error.details.confirm_with === 'password' && pw.body.error.details.two_step === true, short(pw.body.error));
    // The session armed the factor itself, so its code stands in for nothing.
    expectRefusal(await erase(dave.token, dave.name, { totp_code: codeNow(secret) }), 403, 'CONFIRMATION_REQUIRED');
    expectRefusal(await erase(dave.token, dave.name, { password: dave.password, totp_code: '000000' }), 403, 'INVALID_TOTP');
    await stillThere(dave, 'delete.note');
    const r = await erase(dave.token, dave.name, { password: dave.password, totp_code: codeNow(secret) });
    assert(r.status === 200 && r.body.data.deleted === true, `with both: ${r.status} ${short(r.body)}`);
  });

  await test('a backup code does it as well, and a wrong password does not spend it', async () => {
    const erin = await registerOwner(BASE, `dele${stamp}`);
    const { backup } = await armTwoStep(erin);
    expectRefusal(await erase(erin.token, erin.name, { password: 'Not-the-password-1', backup_code: backup[0] }), 403, 'WRONG_PASSWORD');
    const r = await erase(erin.token, erin.name, { password: erin.password, backup_code: backup[0] });
    assert(r.status === 200, `with a backup code: ${r.status} ${short(r.body?.error)}`);
    const gone = await call('GET', '/v1/ghii/me', erin.token);
    assert(gone.status === 401, `the account is gone: ${gone.status}`);
  });

  await test('an agent holding account:security deletes the account when it is given the password', async () => {
    const gina = await registerOwner(BASE, `delg${stamp}`);
    const agent = await connectAgentByDevice(BASE, { owner: gina.name, ownerToken: gina.token, name: 'ginabot', scopes: ['account:security'] });
    const r = await erase(agent.token, gina.name, { password: gina.password });
    assert(r.status === 200 && r.body.data.agents_deleted === 1, `the agent with the password: ${r.status} ${short(r.body)}`);
    assert((await call('GET', '/v1/ghii/me', gina.token)).status === 401, 'the account is gone');
  });

  await test('a first password set from the session does not confirm in that session, and does after a new sign-in', async () => {
    const ivan = await registerOwner(BASE, `deli${stamp}`);
    await note(ivan, 'delete.note');
    await put(ivan.name, { noPassword: true, signedInMinutesAgo: 11 });
    const password = 'A-first-password-1';
    const set = await call('POST', '/v1/ghii/password/change', ivan.token, { new_password: password });
    assert(set.status === 200, `first password: ${set.status} ${short(set.body?.error)}`);
    expectRefusal(await erase(ivan.token, ivan.name, { password }), 403, 'SIGN_IN_AGAIN');
    await stillThere(ivan, 'delete.note');
    const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: ivan.name, password }) });
    assert(login.status === 200, `new sign-in: ${login.status} ${short(login.body?.error)}`);
    const token = login.body.data.token as string;
    const seen = (await preview(token, ivan.name)).body.data.confirm;
    assert(seen.with === 'password' && seen.two_step === false, `the password counts now: ${short(seen)}`);
    const r = await erase(token, ivan.name, { password });
    assert(r.status === 200, `after the new sign-in: ${r.status} ${short(r.body?.error)}`);
  });

  await test('an account with no password confirms with a new sign-in, in person only', async () => {
    const frank = await registerOwner(BASE, `delf${stamp}`);
    await note(frank, 'delete.note');
    const agent = await connectAgentByDevice(BASE, { owner: frank.name, ownerToken: frank.token, name: 'frankbot', scopes: ['memory:read', 'account:security'] });
    const pat = await call('POST', '/v1/access/tokens', frank.token, { label: 'script', scopes: ['*'], grant_owner: true });
    await put(frank.name, { noPassword: true, signedInMinutesAgo: 11 });
    const seen = (await preview(frank.token, frank.name)).body.data.confirm;
    assert(seen.with === 'recent_sign_in' && seen.recent === false && seen.within_minutes === 10, short(seen));
    expectRefusal(await erase(frank.token, frank.name), 403, 'SIGN_IN_AGAIN');
    expectRefusal(await erase(frank.token, frank.name, { password: frank.password }), 403, 'SIGN_IN_AGAIN');
    await put(frank.name, { signedInMinutesAgo: 1 });
    expectRefusal(await erase(agent.token, frank.name), 403, 'OWNER_IN_PERSON');
    const raw = pat.body?.data?.token ?? pat.body?.data?.access_token;
    assert(typeof raw === 'string', `an access token was made: ${pat.status} ${short(pat.body)}`);
    expectRefusal(await erase(raw, frank.name), 403, 'OWNER_IN_PERSON');
    await stillThere(frank, 'delete.note');
    assert((await preview(frank.token, frank.name)).body.data.confirm.recent === true, 'recent now');
    const r = await erase(frank.token, frank.name);
    assert(r.status === 200, `with a recent sign-in: ${r.status} ${short(r.body?.error)}`);
  });

  await test('guesses are counted per account, whoever sends them, and the right password waits as well', async () => {
    for (let i = 0; i < 5; i++) expectRefusal(await erase(carol.token, carol.name, { password: `Wrong-guess-${i}` }), 403, 'WRONG_PASSWORD');
    const r = await json(`/v1/owners/${carol.name}`, { method: 'DELETE', headers: bearer(carol.token), body: JSON.stringify({ password: carol.password }), retry429: false });
    expectRefusal(r, 429, 'RATE_LIMITED');
    assert(Number(r.headers.get('retry-after')) > 0, 'says when to try again');
    assert((await call('GET', '/v1/ghii/me', carol.token)).status === 200, 'the account is there');
  });

  await test('an operator erases another account without that person\'s password', async () => {
    const r = await erase(operator.token, carol.name);
    assert(r.status === 200 && r.body.data.owner === carol.name, `operator: ${r.status} ${short(r.body?.error)}`);
    const own = await erase(operator.token, operator.name);
    expectRefusal(own, 403, 'CONFIRMATION_REQUIRED');
    assert((await preview(operator.token, operator.name)).body.data.only_operator === true, 'the only operator is told so');
    const gone = await erase(bob.token, bob.name, { password: bob.password });
    assert(gone.status === 200, `cleanup: ${gone.status} ${short(gone.body?.error)}`);
    const left = await call('GET', '/v1/admin/owners', operator.token);
    assert(left.status === 200 && ![bob.name, carol.name].some(n => JSON.stringify(left.body.data).includes(`"${n}"`)), `neither account is listed: ${left.status}`);
  });

  finish();
})();
