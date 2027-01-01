/**
 * @file test/e2e-msm-ownership.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for who deletes an MSM integration (security review portion 60, coherence C3).
 *   1 The account that registered one deletes it; another account is refused.
 *   2 After an account is erased and its name registered again, the new account does not delete the
 *     integration the erased one left, everyone else still reads it, and the operator removes it.
 *   3 The new account registers and deletes an integration of its own.
 *   The twin for a CSM is case 3 of test/e2e-csm-ownership.ts.
 *   5 With msm.install_role "operator", an ordinary account registers none, directly or in a package,
 *     from the moment the setting is saved; the operator does both.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=msm-ownership
 * @version-history
 *   2027-01-02 — Case 5: the install role applies at once and to a package's integration.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { registerOwner, setupOperator, ownerSignIn } from './helpers/owner-login.js';
import { BASE, assert, expectRefusal, finish, json, test, type JsonResponse } from './helpers/harness.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const call = (path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<JsonResponse> => json(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: opts.token ? { Authorization: `Bearer ${opts.token}` } : {},
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: JsonResponse) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;
const stamp = Date.now() % 10_000_000;
const enc = encodeURIComponent;

const YAML = (name: string) => `version: "1.0"
service:
  name: ${name}
  description: Weather readings from a program.
  category: data
auth:
  type: none
actions:
  - id: now
    display_name: The weather now
    description: Reads the weather of one place.
    endpoint:
      method: GET
      url: https://weather.example.test/now
    input:
      place:
        type: string
        required: true
    output:
      body:
        type: string
`;

console.log('\n=== AIMEAT MSM ownership E2E ===\n');
let A = { name: '', token: '' }, B = { name: '', token: '' }, OP = { name: '', token: '' };

/** Register an integration as `token`; asserts 201 and who the answer names. */
async function msm(who: { name: string; token: string }, name: string): Promise<string> {
    const r = await call('/v1/msm', { token: who.token, body: { yaml: YAML(name) } });
    assert(r.status === 201, `MSM ${name}: ${show(r)}`);
    assert(r.body.data.integration.registered_by === who.name, `registered by ${who.name}: ${show(r)}`);
    return name;
}
const remove = (name: string, token: string) => call(`/v1/msm/${enc(name)}`, { token, method: 'DELETE' });
const readable = async (name: string) => (await call(`/v1/msm/${enc(name)}`)).status;

await test('Setup: owners A and B, an operator', async () => {
    const a = await registerOwner(BASE, `mowa${stamp}`);
    const b = await registerOwner(BASE, `mowb${stamp}`);
    const op = await setupOperator(BASE, ADMIN_PW, `mowop${stamp}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token }; OP = { name: op.name, token: op.token };
});

await test('1 The account that registered an integration deletes it; another account is refused', async () => {
    const name = await msm(A, `weather-one-${stamp}`);
    const refused = await remove(name, B.token);
    expectRefusal(refused, 403, 'FORBIDDEN');
    assert(await readable(name) === 200, 'the integration is still there');
    const own = await remove(name, A.token);
    assert(own.status === 200 && own.body.data.deleted === true, `A's delete: ${show(own)}`);
    assert(await readable(name) === 404, 'the integration is gone');
});

await test('2 The next account of an erased name does not delete what the erased account registered; the operator does', async () => {
    const cName = `mowc${stamp}`;
    const c = await registerOwner(BASE, cName);
    const name = await msm({ name: c.name, token: c.token }, `weather-api-${stamp}`);
    const erased = await call(`/v1/owners/${cName}`, { token: c.token, method: 'DELETE' });
    assert(erased.status === 200, `erase C: ${show(erased)}`);
    assert(await readable(name) === 200, 'the integration outlives the account');

    await registerOwner(BASE, cName);
    const tok = await ownerSignIn(BASE, cName);
    assert(tok.body.ok === true, `the new account signs in: ${JSON.stringify(tok.body?.error)}`);
    const next = { name: cName, token: tok.body.data.token as string };
    try {
        // The new account does not delete C's integration.
        const refused = await remove(name, next.token);
        expectRefusal(refused, 403, 'FORBIDDEN');
        const list = await call('/v1/msm', { token: B.token });
        assert(list.status === 200 && JSON.stringify(list.body).includes(name), `B still finds it in the list: ${show(list)}`);
        assert(await readable(name) === 200, 'everyone still reads it');
        // The new account has every right to what it registers itself.
        const mine = await msm(next, `weather-next-${stamp}`);
        const ownDelete = await remove(mine, next.token);
        assert(ownDelete.status === 200, `the new account deletes its own: ${show(ownDelete)}`);
        assert(await readable(mine) === 404, 'its own integration is gone');
        const op = await remove(name, OP.token);
        assert(op.status === 200, `the operator removes what the erased account left: ${show(op)}`);
        assert(await readable(name) === 404, 'the integration is gone');
    } finally {
        await call(`/v1/owners/${cName}`, { token: next.token, method: 'DELETE' });
    }
});

await test('3 A name in use answers 409 MSM_NAME_TAKEN, two registrations at the same moment included', async () => {
    const name = `weather-both-${stamp}`;
    const both = await Promise.all([A, B].map(w => call('/v1/msm', { token: w.token, body: { yaml: YAML(name) } })));
    assert(both.filter(r => r.status === 201).length === 1, `one is stored: ${both.map(show).join(' / ')}`);
    // The other is told that the name is taken.
    expectRefusal(both[0].status === 201 ? both[1] : both[0], 409, 'MSM_NAME_TAKEN');
    const winner = both[0].status === 201 ? A : B;
    const read = await call(`/v1/msm/${enc(name)}`);
    assert(read.status === 200 && read.body.data.integration.registered_by === winner.name, `the stored one is the winner's: ${show(read)}`);
    assert((await remove(name, winner.token)).status === 200, 'the winner deletes it');
});

/** Make a package with one integration in it and install it as the same account; the install's answer. */
async function installPackage(who: { token: string }, name: string): Promise<JsonResponse> {
    const made = await call('/v1/packages', { token: who.token, body: {
        name, description: 'One integration', category: 'utility', visibility: 'private',
        components: [{ id: 'weather', type: 'msm', label: 'Weather', content: YAML(name), dependencies: [] }],
    } });
    assert(made.status === 201, `package ${name}: ${show(made)}`);
    return call(`/v1/packages/${enc(made.body.data.packageGroupId)}/install`, { token: who.token, body: { label: name } });
}

await test('5 With msm.install_role "operator" only the operator registers one, from the moment it is saved, also in a package', async () => {
    const setRole = async (value: string) => {
        const r = await call('/v1/admin/config', { token: OP.token, method: 'PUT', body: { changes: [{ path: 'msm.install_role', value }] } });
        assert(r.status === 200, `msm.install_role ${value}: ${show(r)}`);
    };
    const listed = async () => JSON.stringify((await call('/v1/msm', { token: B.token })).body.data);
    // B, because A is the first account of a fresh node and so its operator.
    const mine = await msm(B, `weather-role-before-${stamp}`);
    await setRole('operator');
    try {
        const direct = `weather-role-direct-${stamp}`, packed = `weather-role-packed-${stamp}`;
        expectRefusal(await call('/v1/msm', { token: B.token, body: { yaml: YAML(direct) } }), 403, 'ACCESS_DENIED');
        const pack = await installPackage(B, packed);
        expectRefusal(pack, 403, 'ACCESS_DENIED');
        assert(JSON.stringify(pack.body.error).includes('AIMEAT_MSM_INSTALL_ROLE'), `the refusal names the setting: ${show(pack)}`);
        const list = await listed();
        assert(!list.includes(direct) && !list.includes(packed), 'a refused integration is registered');
        // Use kept: the operator registers one both ways, and B still removes the one B had.
        const own = await msm(OP, `weather-role-op-${stamp}`);
        const opPack = await installPackage(OP, `weather-role-oppack-${stamp}`);
        assert(opPack.status === 201, `the operator's package: ${show(opPack)}`);
        const part = opPack.body.data.installedComponents[0].registeredAs as string;
        assert(await readable(own) === 200 && await readable(part) === 200, 'both of the operator\'s are registered');
        assert((await remove(own, OP.token)).status === 200 && (await remove(part, OP.token)).status === 200, 'the operator removes them');
        assert((await remove(mine, B.token)).status === 200, 'B removes the one registered before the change');
    } finally {
        await setRole('owner');
    }
    const again = await msm(B, `weather-role-after-${stamp}`);
    assert((await remove(again, B.token)).status === 200, 'with "owner" again, B registers and removes one');
});

finish();
