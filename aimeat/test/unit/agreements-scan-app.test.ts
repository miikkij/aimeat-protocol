/**
 * @file test/unit/agreements-scan-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The check of a scanned agreement asks a model as whoever sent the copy, an app included:
 *   the owner's model list for that app holds here as in every other call of the app. The whole path to
 *   the provider runs as it is; only the provider itself is the test's.
 * @structure the list for one app · KEPT: another app and the owner in person
 * @usage cd aimeat && pnpm exec vitest run test/unit/agreements-scan-app.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, area U9), with the fix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { goneNode, says } from '../helpers/account-gone.js';
import { writeOwnerAiPolicy } from '../../src/services/ai/policy-store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { signedCopyOp } from '../../src/services/compliance/agreements-sign.js';
import { readAgreement, writeNewAgreement } from '../../src/services/compliance/agreements.js';
import { AgreementSchema } from '../../src/services/compliance/internal/agreements-schemas.js';

const ID = 'dpa-abcdef123456';
const BOOKS = 'bob/books.html';
let node: AiUnitNode;
let n = 0;

beforeEach(async () => {
    node = await goneNode(`aimeat-scan-app-${n++}`);
    providerNet.answer = () => says('{"tag_on_every_page":true}');
    const at = new Date().toISOString();
    const erin = `erin@${node.config.nodeId}`;
    const party = { name: 'Alice Salon', account: node.owner, signerName: 'Alice' };
    await node.storage.createOwner({ name: 'erin', displayName: 'erin', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at } as never);
    await writeNewAgreement(node.storage, node.config.nodeId, AgreementSchema.parse({
        id: ID, type: 'dpa-art28', template: 'eu-scc-2021-915', language: 'en', ourRole: 'processor', product: 'place', subject: 'A place',
        counterparty: party, counterpartyNamedAt: at, createdAt: at, updatedAt: at, history: [{ at, by: erin, event: 'created' }],
        versions: [{
            n: 1, status: 'sent', options: {}, createdAt: at, createdBy: erin, pdfKey: `${erin}:agreements/one.pdf`,
            annexes: {
                I: { controller: party, processor: { name: 'The node' } }, IV: { subprocessors: [] }, III: { measures: [], assistance: 'x' },
                II: { subjects: [], categories: [], sensitive: 'x', nature: 'x', purposes: 'x', duration: 'x' },
            },
        }],
    }));
    await node.storage.createStorageFile({
        key: 'signed.pdf', ownerGaii: node.owner, data: Buffer.from('%PDF-1.4 a copy'), mimeType: 'application/pdf', size: 15, visibility: 'private', tags: [], createdAt: at, updatedAt: at,
    } as never);
    // Alice leaves this one app no model that this node can reach; everything else stays open.
    await writeOwnerAiPolicy(node.storage, node.owner, { mode: 'open', apps: { [BOOKS]: { allow: ['openrouter:example/none'] } } });
});
afterEach(() => node.close());

const scan = async (auth: Record<string, unknown>) => {
    const caller = callerFromAuth({ sub: 'alice', owner: 'alice', scopes: [], ...auth } as never, node.config.nodeId, node.storage);
    await signedCopyOp(node, caller, ID, { storage_key: 'signed.pdf', kind: 'scan' });
    return (await readAgreement(node.storage, node.config.nodeId, ID))!.versions[0]!.review!;
};
/** An app grant as its token has it: the subject is the owner's full name. */
const app = (ref: string) => ({ sub: `alice@${node.config.nodeId}`, roles: ['app'], app: ref,scopes: ['compliance:write', 'storage:read'] });

describe('the check of a scan that an app sends', () => {
    it('asks no model when the owner left the app none, and the copy waits for a person', async () => {
        const review = await scan(app(BOOKS));
        expect(providerNet.sent).toHaveLength(0);
        expect(review.verdict).toBe('attention');
    });

    it.each([['another app', () => app('bob/notes.html')], ['the owner in person', () => ({ roles: ['owner'] })]])('KEPT: a model reads the copy for %s', async (_who, auth) => {
        const review = await scan(auth());
        expect(providerNet.sent).toHaveLength(1);
        expect(review.checkedBy).toBe('openai/gpt-4o');
    });
});
