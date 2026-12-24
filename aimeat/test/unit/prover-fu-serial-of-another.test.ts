/**
 * @file test/unit/prover-fu-serial-of-another.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run on portion 47, unit FU: whoever narrows a credential writes the new one's serial, so a
 *   holder's revocation may end only what was narrowed below its own credential
 *   (services/federation/publications/holder-ops.ts revokeNarrowedOp). carol holds a credential from each of
 *   two partners, so she reads both partners' serials in her own chains.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu-serial-of-another.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, narrow, ask, docOf, gateCode, type Answer, type Node } from './publication-harness.js';

vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: (url: string, init: never) => net.fetch(url, init),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { createPublication } from '../../src/services/federation/publications/publisher.js';
import { notifyOp, revokeNarrowedOp } from '../../src/services/federation/publications/holder-ops.js';
import { readFollowers } from '../../src/services/federation/publications/store.js';

const o = 'alice';
let pub: Node;
beforeEach(async () => {
  net.reset();
  pub = await newNode();
  await createPublication(deps(pub), o, { id: 'manual', title: 'M', narrowing: true });
});
const as = (v: unknown) => v as Answer;
const addresses = async () => Object.values((await readFollowers(pub.storage, o, 'manual')).notify).map(n => n.url).sort();

describe('a holder\'s revocation that names a serial it did not make', () => {
  it('does not take another partner\'s notice address away', async () => {
    const A = await generateKeyPair(); const B = await generateKeyPair(); const carol = await generateKeyPair(); const any = await generateKeyPair();
    const a = await issue(pub, o, A, { may_narrow: true });
    const b = await issue(pub, o, B, { may_narrow: true });
    await notifyOp(deps(pub), await ask(pub, o, 'manual', b, B), 'https://b.example/n');
    // carol is below both partners; b's serial is the first link of the chain she got from b.
    const fromA = await narrow(a, A, carol, 'carol-a', { may_narrow: true });
    const fromB = await narrow(b, B, carol, 'carol-b');
    const named = await narrow(fromA, carol, any, docOf(fromB[0]!).serial);
    await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', fromA, carol), named[2]);
    expect(await gateCode(pub, o, 'manual', b, B), 'partner b was not revoked').toBe('ok');
    expect(await addresses(), 'and is still told of changes').toEqual(['https://b.example/n']);
  });

  it('does not end the credential of another holder below the same partner', async () => {
    const A = await generateKeyPair(); const bob = await generateKeyPair(); const carol = await generateKeyPair(); const any = await generateKeyPair();
    const a = await issue(pub, o, A, { may_narrow: true });
    const toBob = await narrow(a, A, bob, 'bob-serial', { may_narrow: true });
    const direct = await narrow(a, A, carol, 'carol-direct', { may_narrow: true });
    const viaBob = await narrow(toBob, bob, carol, 'carol-via-bob');
    expect(await gateCode(pub, o, 'manual', toBob, bob)).toBe('ok');
    // The serial of bob's credential stands in the chain carol got from bob.
    const named = await narrow(direct, carol, any, docOf(viaBob[1]!).serial);
    const out = as(await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', direct, carol), named[2]));
    expect(await gateCode(pub, o, 'manual', toBob, bob), `carol did not narrow bob's credential (her revocation answered ${JSON.stringify(out)})`).toBe('ok');
  });
});
