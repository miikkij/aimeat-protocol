/**
 * @file test/e2e-backup-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the computers a person approves to back up their account
 *   (routes/owners/backup-computers.ts, services/backup-computers/):
 *   - the person allows a computer, its program exchanges the code and the verifier for a key, and the
 *     person sees the computer in the list and in the bell;
 *   - the code works once, only with its verifier, and only for its own account and computer;
 *   - an agent, a personal access token, an app-less caller and another account cannot allow or remove one;
 *   - the key opens no other endpoint, no other computer and no other account;
 *   - a removed computer's key is refused at once, and a computer can give up its own key;
 *   - the computer makes, reads, downloads and removes an export of its own account, and never holds,
 *     replaces or cancels one somebody else asked for;
 *   - a download link it holds ends with the approval: on removal, on a password change and on "sign
 *     out everywhere", and while the account is deactivated.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=backup-computers
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (backup of an online account in AIMEAT Desktop).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { OWNER_PASSWORD, registerOwner, setupOperator } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { callTool, openSession } from './helpers/mcp-session.js';

const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
const send = (method: string, headers: Record<string, string> = {}, body?: unknown) =>
  ({ method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** What AIMEAT Desktop makes before it opens the approval page. */
function proof(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

(async () => {
  console.log('\n── A computer the person allows to back up their account ──');
  const stamp = Date.now();
  const alice = await registerOwner(BASE, `bkpa${stamp}`);
  const bob = await registerOwner(BASE, `bkpb${stamp}`);
  const NAME = 'Alice\'s desk computer';

  const allow = async (token: string, challenge: string, name = NAME) =>
    json('/v1/backup-computers', send('POST', bearer(token), { name, challenge }));
  const exchange = async (owner: string, id: string, code: string, verifier: string) =>
    json(`/v1/backup-computers/${owner}/${id}/key`, send('POST', {}, { code, code_verifier: verifier }));
  const connect = async (who: { name: string; token: string }, name = NAME) => {
    const p = proof();
    const a = await allow(who.token, p.challenge, name);
    assert(a.status === 201, `allow: ${a.status} ${JSON.stringify(a.body?.error)}`);
    const k = await exchange(who.name, a.body.data.computer.id, a.body.data.code, p.verifier);
    assert(k.status === 201, `key: ${k.status} ${JSON.stringify(k.body?.error)}`);
    return { id: a.body.data.computer.id as string, key: k.body.data.key as string, code: a.body.data.code as string, verifier: p.verifier };
  };
  const list = async (token: string) => (await json('/v1/backup-computers', { headers: bearer(token) })).body?.data?.computers as any[];

  let desk: Awaited<ReturnType<typeof connect>>;
  await test('the approval page opens without a sign-in and is not kept by a cache', async () => {
    const r = await fetch(`${BASE}/v1/backup-computers/approve?name=PC&challenge=${'A'.repeat(43)}&port=50123&state=${'s'.repeat(43)}`);
    const html = await r.text();
    assert(r.status === 200 && html.includes('backupComputer.'), `the page: ${r.status} ${html.slice(0, 120)}`);
    assert(/no-store/.test(r.headers.get('cache-control') ?? ''), `cache: ${r.headers.get('cache-control')}`);
  });

  await test('the person allows a computer, and its program gets a key', async () => {
    const p = proof();
    const a = await allow(alice.token, p.challenge);
    assert(a.status === 201 && a.body.data.owner === alice.name && a.body.data.expires_in === 300, `allow: ${a.status} ${JSON.stringify(a.body)}`);
    assert((await list(alice.token)).length === 0, 'a computer with no key yet is not listed');
    const id = a.body.data.computer.id;
    const wrong = await exchange(alice.name, id, a.body.data.code, proof().verifier);
    expectRefusal(wrong, 404, 'APPROVAL_NOT_VALID');
    const other = await exchange(bob.name, id, a.body.data.code, p.verifier);
    expectRefusal(other, 404, 'APPROVAL_NOT_VALID');
    const k = await exchange(alice.name, id, a.body.data.code, p.verifier);
    assert(k.status === 201 && k.body.data.key.startsWith('aimeat_bkp_') && k.body.data.computer.name === NAME, `key: ${k.status} ${JSON.stringify(k.body?.error)}`);
    desk = { id, key: k.body.data.key, code: a.body.data.code, verifier: p.verifier };
  });

  await test('the code works once, also when it is used twice at the same moment', async () => {
    expectRefusal(await exchange(alice.name, desk.id, desk.code, desk.verifier), 404, 'APPROVAL_NOT_VALID');
    const p = proof();
    const a = await allow(alice.token, p.challenge, 'Twice');
    const id = a.body.data.computer.id;
    const both = await Promise.all([exchange(alice.name, id, a.body.data.code, p.verifier), exchange(alice.name, id, a.body.data.code, p.verifier)]);
    assert(both.map(r => r.status).sort().join() === '201,404', `one key: ${both.map(r => r.status)}`);
    const gone = await json(`/v1/backup-computers/${id}`, send('DELETE', bearer(alice.token)));
    assert(gone.status === 200, `remove: ${gone.status}`);
  });

  await test('the person and their agent see the computer, without its key, and the person is told in the bell', async () => {
    const mine = await list(alice.token);
    assert(mine.length === 1 && mine[0].id === desk.id && mine[0].name === NAME, `list: ${JSON.stringify(mine)}`);
    assert(!JSON.stringify(mine).includes('hash') && !JSON.stringify(mine).includes('aimeat_bkp_'), 'no key and no hash in the list');
    assert((await list(bob.token)).length === 0, 'another account does not see it');
    const bell = (await json('/v1/notifications', { headers: bearer(alice.token) })).body?.data?.notifications as any[];
    assert(bell.some(n => n.type === 'backup_computer_approved' && JSON.stringify(n).includes(desk.id) === false && JSON.stringify(n).includes('desk computer')), `bell: ${JSON.stringify(bell).slice(0, 300)}`);
    const memory = await json('/v1/memory?prefix=backup.', { headers: bearer(alice.token) });
    assert(!JSON.stringify(memory.body).includes(desk.id), 'the record is in no memory list');
  });

  await test('an agent, a personal access token and a caller with no credential cannot allow or remove one', async () => {
    const bot = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'bkpbot', scopes: ['*'] });
    assert((await list(bot.token))?.length === 1, 'the agent reads the list');
    const tool = await callTool(await openSession(BASE, bot.token, 'backup-computers'), 'aimeat_account_export', { action: 'computers' });
    const told = JSON.parse(tool.text).computers;
    assert(!tool.isError && told.length === 1 && told[0].name === NAME && !tool.text.includes('hash'), `over MCP: ${tool.text.slice(0, 300)}`);
    expectRefusal(await allow(bot.token, proof().challenge), 403);
    expectRefusal(await json(`/v1/backup-computers/${desk.id}`, send('DELETE', bearer(bot.token))), 403);
    const pat = await json('/v1/access/tokens', send('POST', bearer(alice.token), { label: 'as me', grant_owner: true, expires_in: 3600 }));
    assert(pat.status === 201, `token: ${pat.status} ${JSON.stringify(pat.body?.error)}`);
    const raw = String(JSON.stringify(pat.body.data).match(/aimeat_pat_[A-Za-z0-9_-]+/)?.[0]);
    expectRefusal(await allow(raw, proof().challenge), 403, 'OWNER_IN_PERSON');
    expectRefusal(await json(`/v1/backup-computers/${desk.id}`, send('DELETE', bearer(raw))), 403, 'OWNER_IN_PERSON');
    const none = await json('/v1/backup-computers', send('POST', {}, { name: NAME, challenge: proof().challenge }));
    expectRefusal(none, 401);
    expectRefusal(await json(`/v1/backup-computers/${desk.id}`, send('DELETE', bearer(bob.token))), 404, 'NOT_FOUND');
    assert((await list(alice.token)).length === 1, 'nothing changed');
  });

  await test('the key is no sign-in: every other endpoint refuses it', async () => {
    for (const path of ['/v1/memory', `/v1/owners/${alice.name}/exports/plan`, '/v1/backup-computers', '/v1/notifications']) {
      const r = await json(path, { headers: bearer(desk.key) });
      assert(r.status === 401, `${path}: ${r.status}`);
    }
    const w = await json('/v1/memory', send('POST', bearer(desk.key), { key: 'notes.x', value: 1 }));
    assert(w.status === 401, `write: ${w.status}`);
  });

  await test('the key opens its own computer only, and a session does not open it', async () => {
    const theirs = await connect(bob, 'Bob\'s computer');
    const del = (owner: string, id: string, h: Record<string, string>) => json(`/v1/backup-computers/${owner}/${id}`, send('DELETE', h));
    expectRefusal(await del(bob.name, theirs.id, bearer(desk.key)), 401);
    expectRefusal(await del(alice.name, desk.id, bearer(theirs.key)), 401);
    expectRefusal(await del(alice.name, desk.id, bearer(alice.token)), 401);
    expectRefusal(await del(alice.name, desk.id, {}), 401);
    assert((await list(alice.token)).length === 1 && (await list(bob.token)).length === 1, 'both computers are still there');
    const own = await del(bob.name, theirs.id, bearer(theirs.key));
    assert(own.status === 200 && (await list(bob.token)).length === 0, `a computer gives up its own key: ${own.status}`);
  });

  await test('a removed computer\'s key is refused at once', async () => {
    const r = await json(`/v1/backup-computers/${desk.id}`, send('DELETE', bearer(alice.token)));
    assert(r.status === 200 && (await list(alice.token)).length === 0, `remove: ${r.status}`);
    expectRefusal(await json(`/v1/backup-computers/${alice.name}/${desk.id}`, send('DELETE', bearer(desk.key))), 401);
  });

  await test('an account has at most ten computers, and a name with hidden characters is refused', async () => {
    const bad = await allow(bob.token, proof().challenge, 'Desk\u202Ecomputer');
    assert(bad.status === 400, `hidden character: ${bad.status}`);
    for (let i = 0; i < 10; i++) assert((await allow(bob.token, proof().challenge, `PC ${i}`)).status === 201, `computer ${i}`);
    expectRefusal(await allow(bob.token, proof().challenge, 'PC 11'), 409, 'TOO_MANY_COMPUTERS');
  });

  const at = (who: { name: string }, pc: { id: string; key: string }) => {
    const path = `/v1/backup-computers/${who.name}/${pc.id}`;
    return {
      plan: () => json(`${path}/plan`, { headers: bearer(pc.key) }),
      start: (parts?: string[]) => json(`${path}/export`, send('POST', bearer(pc.key), parts ? { parts } : {})),
      status: () => json(`${path}/export`, { headers: bearer(pc.key) }),
      remove: () => json(`${path}/export`, send('DELETE', bearer(pc.key))),
    };
  };
  const ready = async (read: () => ReturnType<typeof json>): Promise<any> => {
    for (let i = 0; i < 150; i++) {
      const e = (await read()).body?.data?.export;
      if (e?.state === 'ready') return e;
      if (e && !['queued', 'running'].includes(e.state)) throw new Error(`the export stopped: ${JSON.stringify(e)}`);
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error('the export was not ready in 30 s');
  };
  /** The status of a download link, at the address the test server answers on. */
  const fetchLink = async (url: string): Promise<{ status: number; bytes: Buffer }> => {
    const r = await fetch(BASE + new URL(url).pathname);
    return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
  };

  const carol = await registerOwner(BASE, `bkpc${stamp}`);
  const pc = await connect(carol, 'Carol\'s computer');
  const mine = at(carol, pc);
  const theirExport = { read: () => json(`/v1/owners/${carol.name}/exports/current`, { headers: bearer(carol.token) }) };

  await test('the computer makes an export of its account and downloads it whole', async () => {
    const note = await json('/v1/memory', send('POST', bearer(carol.token), { key: 'notes.boat', value: 'The boat is in the harbour', visibility: 'private' }));
    assert(note.status < 300, `note: ${note.status}`);
    const plan = await mine.plan();
    assert(plan.status === 200 && plan.body.data.parts.some((p: any) => p.id === 'memories' && p.count > 0 && p.default), `plan: ${plan.status} ${JSON.stringify(plan.body?.data?.parts)}`);
    expectRefusal(await mine.status(), 404, 'NO_EXPORT');
    expectRefusal(await mine.start(['no-such-part']), 400);
    const s = await mine.start(['memories']);
    assert(s.status === 202 && s.body.data.export.mine === true, `start: ${s.status} ${JSON.stringify(s.body?.error)}`);
    const e = await ready(mine.status);
    assert(e.files.length === 1 && e.mine === true, `files: ${JSON.stringify(e)}`);
    const zip = await fetchLink(e.files[0].url);
    assert(zip.status === 200 && zip.bytes.length === e.files[0].bytes, `download: ${zip.status} ${zip.bytes.length}`);
    assert(createHash('sha256').update(zip.bytes).digest('hex') === e.files[0].sha256, 'the file is the one the server named');
    assert((await list(carol.token))[0].last_backup_at, 'the person sees when the computer last made a backup');
    // Written in the account's events, where it stays; a scheduled backup must not ring the bell every week.
    let made: any;
    for (let i = 0; i < 50 && !made; i++) {
      made = ((await json('/v1/account/events?limit=50', { headers: bearer(carol.token) })).body.data.events as any[]).find(x => x.kind === 'account_backed_up');
      if (!made) await new Promise(r => setTimeout(r, 100));
    }
    assert(made?.data?.name === 'Carol\'s computer', `the account's event: ${JSON.stringify(made)}`);
    const bells = (await json('/v1/notifications', { headers: bearer(carol.token) })).body.data.notifications as any[];
    assert(!bells.some(b => b.type === 'owner_export_ready'), 'a computer\'s backup rings no bell');
    const agent = await connectAgentByDevice(BASE, { owner: carol.name, ownerToken: carol.token, name: 'bkpreader', scopes: ['*'] });
    const seen = await json(`/v1/owners/${carol.name}/exports/current`, { headers: bearer(agent.token) });
    assert(seen.status === 200 && !JSON.stringify(seen.body).includes('/exports/download/'), 'an agent still gets no link');
  });

  await test('a repeated request is answered after the key is checked, never from the store of earlier answers', async () => {
    const path = `/v1/backup-computers/${carol.name}/${pc.id}/export`;
    const again = { 'Idempotency-Key': randomUUID() };
    const first = await json(path, send('POST', { ...bearer(pc.key), ...again }, { parts: ['memories'] }));
    assert(first.status === 202, `start: ${first.status} ${JSON.stringify(first.body?.error)}`);
    expectRefusal(await json(path, send('POST', again, { parts: ['memories'] })), 401);
    await ready(mine.status);
  });

  await test('no computer of another account, no session and no caller without the key opens any endpoint of a computer', async () => {
    const stranger = await connect(alice, 'Stranger');
    for (const h of [bearer(stranger.key), bearer(carol.token), bearer(alice.token), {}]) {
      const plan = await json(`/v1/backup-computers/${carol.name}/${pc.id}/plan`, { headers: h });
      expectRefusal(plan, 401);
      const status = await json(`/v1/backup-computers/${carol.name}/${pc.id}/export`, { headers: h });
      expectRefusal(status, 401);
      const start = await json(`/v1/backup-computers/${carol.name}/${pc.id}/export`, { method: 'POST', headers: h, body: JSON.stringify({ parts: ['memories'] }) });
      expectRefusal(start, 401);
      const stop = await json(`/v1/backup-computers/${carol.name}/${pc.id}/export`, { method: 'DELETE', headers: h });
      expectRefusal(stop, 401);
      const giveUp = await json(`/v1/backup-computers/${carol.name}/${pc.id}`, { method: 'DELETE', headers: h });
      expectRefusal(giveUp, 401);
    }
    assert((await ready(mine.status)).mine === true && (await list(carol.token)).length === 1, 'the computer and its export are still there');
    assert((await json(`/v1/backup-computers/${alice.name}/${stranger.id}`, { method: 'DELETE', headers: bearer(stranger.key) })).status === 200, 'the stranger gives up its own key');
  });

  await test('a copy brought into another AIMEAT with content_only leaves out what the server acts on', async () => {
    const entries = [{ key: 'imp.content', value: 1 }, { key: 'openrouter.settings', value: { model: 'x/y' } }, { key: 'ai.jobs.j1', value: { state: 'queued' } },
      { key: 'publish.requests.r1', value: {} }, { key: 'notif.2026-01-01T00:00:00.000Z.aaaaaaaa', value: {} }];
    const bring = (body: Record<string, unknown>) => json('/v1/memory/import', send('POST', bearer(carol.token), body));
    const r = await bring({ content_only: true, entries });
    assert(r.status === 200 && r.body.data.created === 1 && r.body.data.left_out === 4 && r.body.data.failed.length === 0, `content only: ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    for (const e of entries.slice(1)) assert((await json(`/v1/memory/${encodeURIComponent(e.key)}`, { headers: bearer(carol.token) })).status === 404, `${e.key} was not stored`);
    const whole = await bring({ entries: [entries[4]] });
    assert(whole.body.data.failed.length === 1 && !('left_out' in whole.body.data), `without it: ${JSON.stringify(whole.body?.data)}`);
  });

  await test('another computer of the account neither holds nor removes the export, and no session opens these endpoints', async () => {
    const second = at(carol, await connect(carol, 'Second'));
    const e = (await second.status()).body.data.export;
    assert(e.mine === false && !JSON.stringify(e).includes('/exports/download/'), `not its own: ${JSON.stringify(e)}`);
    expectRefusal(await second.remove(), 404, 'NO_EXPORT');
    expectRefusal(await second.start(['memories']), 409, 'OTHER_EXPORT');
    expectRefusal(await at(carol, { id: pc.id, key: carol.token }).status(), 401);
    expectRefusal(await at(bob, pc).plan(), 401);
    assert((await ready(mine.status)).mine === true, 'the first computer\'s export is still there');
    const gone = await mine.remove();
    assert(gone.status === 200, `remove: ${gone.status}`);
  });

  await test('an export the person made is not given to the computer, and the computer does not replace it', async () => {
    const s = await json(`/v1/owners/${carol.name}/exports`, send('POST', bearer(carol.token), { parts: ['memories'] }));
    assert(s.status === 202, `start: ${s.status}`);
    const theirs = await ready(theirExport.read);
    const e = (await mine.status()).body.data.export;
    assert(e.mine === false && !JSON.stringify(e).includes('/exports/download/'), `no link: ${JSON.stringify(e)}`);
    expectRefusal(await mine.start(['memories']), 409, 'OTHER_EXPORT');
    expectRefusal(await mine.remove(), 404, 'NO_EXPORT');
    assert((await fetchLink(theirs.files[0].url)).status === 200, 'the person\'s own link still works');
    assert((await json(`/v1/owners/${carol.name}/exports/current`, send('DELETE', bearer(carol.token)))).status === 200, 'the person removes it');
  });

  const heldLink = async (who: { name: string; token: string }): Promise<{ link: string; computer: ReturnType<typeof at> }> => {
    const computer = at(who, await connect(who, 'Held'));
    assert((await computer.start(['memories'])).status === 202, 'start');
    const link = (await ready(computer.status)).files[0].url as string;
    assert((await fetchLink(link)).status === 200, 'the link works before');
    return { link, computer };
  };
  const ended = async (h: Awaited<ReturnType<typeof heldLink>>): Promise<void> => {
    expectRefusal(await h.computer.status(), 401);
    const r = await fetchLink(h.link);
    assert(r.status === 404, `the link it already held: ${r.status}`);
  };

  await test('a removed computer loses the download link it already held', async () => {
    const h = await heldLink(carol);
    const id = (await list(carol.token)).find(c => c.name === 'Held').id;
    assert((await json(`/v1/backup-computers/${id}`, send('DELETE', bearer(carol.token)))).status === 200, 'remove');
    await ended(h);
  });

  await test('a password change ends every approved computer and the link it held, also an approval that waits', async () => {
    const h = await heldLink(carol);
    const p = proof();
    const waiting = await allow(carol.token, p.challenge, 'Waiting');
    const r = await json('/v1/ghii/password/change', send('POST', bearer(carol.token), { current_password: OWNER_PASSWORD, new_password: `New-${stamp}-Passw0rd!` }));
    assert(r.status === 200, `password: ${r.status} ${JSON.stringify(r.body?.error)}`);
    await ended(h);
    expectRefusal(await exchange(carol.name, waiting.body.data.computer.id, waiting.body.data.code, p.verifier), 404, 'APPROVAL_NOT_VALID');
    assert((await list(carol.token)).length === 0, 'no computer is left');
  });

  await test('a deactivated account\'s computer stops at once, with the link it held, and an operator\'s computer reaches no other account', async () => {
    const op = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? '', `bkpo${stamp}`);
    const dave = await registerOwner(BASE, `bkpd${stamp}`);
    const h = await heldLink(dave);
    const boss = await connect({ name: op.name, token: op.token }, 'Operator\'s computer');
    expectRefusal(await at(dave, boss).plan(), 401);
    expectRefusal(await at(dave, boss).status(), 401);
    const own = await at(op, boss).plan();
    assert(own.status === 200, `its own account: ${own.status}`);
    const off = await json(`/v1/admin/owners/${dave.name}/disable`, send('POST', bearer(op.token)));
    assert(off.status === 200, `disable: ${off.status} ${JSON.stringify(off.body?.error)}`);
    expectRefusal(await h.computer.status(), 403, 'ACCOUNT_DISABLED');
    assert((await fetchLink(h.link)).status === 401, 'the link it already held');
  });

  await test('"sign out everywhere" ends every approved computer and the link it held', async () => {
    const h = await heldLink(carol);
    const r = await json('/v1/auth/sessions', send('DELETE', bearer(carol.token)));
    assert(r.status === 200, `sign out: ${r.status} ${JSON.stringify(r.body?.error)}`);
    await ended(h);
  });

  finish();
})();
