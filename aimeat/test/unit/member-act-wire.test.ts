/**
 * @file test/unit/member-act-wire.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of a forwarded tool call that both nodes must read alike (federation phase 3):
 *   what the home node's signature covers, the receipt the other node signs, and that the act consent
 *   and the sign-in consent never count as each other.
 * @usage pnpm exec vitest run test/unit/member-act-wire.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { describe, it, expect } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { actSignedFields, inputHash, signReceipt, receiptValid, type ActBody } from '../../src/services/federation/member-act/wire.js';
import { isActConsent } from '../../src/services/federation/member-act/consent.js';
import { isNodeAuthConsent } from '../../src/services/federation/auth-consent.js';
import { isMemberNodeTool, withMemberNodeField } from '../../src/tool-catalog/member-node.js';
import { getAimeatToolDefinition } from '../../src/tool-catalog/definitions.js';

const body: ActBody = {
  request_id: 'fa-0123456789ab', ghii: 'alice@home-node', agent: 'claude#alice@home-node',
  scopes: ['organism:read', 'memory:read'], tool: 'aimeat_workspace_read', input: { organism_id: 'o1', ws: 'w1' },
};

describe('what the home node signs', () => {
  it('covers the input by its hash, so a changed input is a different message', () => {
    const a = actSignedFields(body);
    expect(a.input_hash).toBe(inputHash(body.input));
    expect(actSignedFields({ ...body, input: { organism_id: 'o2', ws: 'w1' } }).input_hash).not.toBe(a.input_hash);
  });
  it('covers the scopes in one order, so their order does not matter and a wider list does', () => {
    expect(actSignedFields({ ...body, scopes: ['memory:read', 'organism:read'] }).scopes).toBe(actSignedFields(body).scopes);
    expect(actSignedFields({ ...body, scopes: [...body.scopes, 'organism:write'] }).scopes).not.toBe(actSignedFields(body).scopes);
  });
});

describe('the receipt', () => {
  it('holds for its request and result only', async () => {
    const key = await generateKeyPair();
    const result = { items: [{ id: 'plan' }] };
    const receipt = await signReceipt(key.privateKey, {
      request_id: body.request_id, node: 'visit-node', home: 'home-node', ghii: body.ghii, agent: body.agent,
      tool: body.tool, status: 200, result_hash: inputHash(result), at: new Date().toISOString(),
    });
    const expect0 = { request_id: body.request_id, node: 'visit-node', home: 'home-node', result };
    expect(await receiptValid(key.publicKey, receipt, expect0)).toBe(true);
    expect(await receiptValid(key.publicKey, receipt, { ...expect0, result: { items: [] } })).toBe(false);
    expect(await receiptValid(key.publicKey, receipt, { ...expect0, request_id: 'fa-other0000000' })).toBe(false);
    const other = await generateKeyPair();
    expect(await receiptValid(other.publicKey, receipt, expect0)).toBe(false);
  });
});

describe('the act consent and the sign-in consent', () => {
  const now = new Date();
  const act = { scope: 'auth', dataPattern: '_act', recipient: 'node:visit-node', expires: null, status: 'active' };
  const signIn = { scope: 'auth', dataPattern: '_identity', recipient: 'node:visit-node', expires: null, status: 'active' };
  it('the act consent lets this node act, and is not a sign-in consent', () => {
    expect(isActConsent(act, 'visit-node', now)).toBe(true);
    expect(isNodeAuthConsent(act, 'visit-node', now)).toBe(false);
  });
  it('the sign-in consent signs in, and does not let this node act', () => {
    expect(isNodeAuthConsent(signIn, 'visit-node', now)).toBe(true);
    expect(isActConsent(signIn, 'visit-node', now)).toBe(false);
  });
  it('an act consent for another node, an ended one and a revoked one do not count', () => {
    expect(isActConsent(act, 'third-node', now)).toBe(false);
    expect(isActConsent({ ...act, expires: new Date(Date.now() - 1000).toISOString() }, 'visit-node', now)).toBe(false);
    expect(isActConsent({ ...act, status: 'revoked' }, 'visit-node', now)).toBe(false);
    expect(isActConsent({ ...act, recipient: '*' }, 'visit-node', now)).toBe(false);
  });
});

describe('the forwarded tools', () => {
  it('take `node` from the catalog, and the others do not', () => {
    expect(isMemberNodeTool('aimeat_workspace_read')).toBe(true);
    expect(getAimeatToolDefinition('aimeat_workspace_read')?.input.node).toBeDefined();
    expect(isMemberNodeTool('aimeat_wallet_balance')).toBe(false);
    expect(getAimeatToolDefinition('aimeat_wallet_balance')?.input.node).toBeUndefined();
    const plain = { name: 'aimeat_wallet_balance', input: {} } as never;
    expect(withMemberNodeField(plain)).toBe(plain);
  });
});
