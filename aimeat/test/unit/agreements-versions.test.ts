/**
 * @file test/unit/agreements-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a version of a data processing agreement holds and proves, on SQLite:
 *     - the subject, the language and the counterparty belong to the version, and a change of them is
 *       signed, not announced;
 *     - the source of a measure says who wrote it;
 *     - the PDF that was sent is compared with its hash before it is served or mailed;
 *     - a returned PDF is this version only when nothing but valid signatures was added to its bytes;
 *     - the number of copies waiting for the operator is limited, and the history keeps its record;
 *     - the check of a scan runs as whoever asks, and reads the label of the file where the file is;
 *     - the node's copy of a returned file carries that file's label;
 *     - a released account name signs for nobody, and what it signed before is kept;
 *     - a new version keeps the sub-processors that a person or an agent wrote;
 *     - a version made with another company is not shown to a later draft's account.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agreements-versions.test.ts
 * @version-history
 *   2026-12-25 — The counterparty reads a version once it is sent, and the node's copy of a returned copy
 *     is read from the record (security review, item 52.2).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52: F-e387024963, F-394719e198,
 *     F-ea2b5edcaa, F-6ff7eb7185, F-bf7213b48c, F-042b94cc58, F-f738d526f4; the sub-processors,
 *     the other company and the early signature after the change proof).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The calls of the scan check, and the answer it gets: a copy with nothing wrong. */
const ai = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
  ...await original<typeof import('../../src/services/ai/completion.js')>(),
  completeForOwner: async (_s: unknown, _c: unknown, _o: string, req: Record<string, unknown>) => {
    ai.calls.push(req);
    return { model: 'test/model', content: JSON.stringify({ tag_on_every_page: true, pages_seen: [1], pages_total: 1, signature_present: true, printed_name: 'Alice Example', date_written: '2026-12-24', date_clear: true, handwritten_changes: false, notes: '' }) };
  },
}));

const { A, startAgreementsNode } = await import('./agreements-fixture.js');
const { useOwnAnchor } = await import('../fixtures/docsign/own-anchor.js');
const { appendField } = await import('../fixtures/docsign/signed-updates.js');
const { buildCmsX } = await import('../fixtures/docsign/trust-fixtures.js');
const { withUpdate } = await import('../fixtures/docsign/pdf-update.js');
const { fileTarget, setLabel } = await import('../../src/services/classification/labels.js');
const { hideFromAiOnNode, HIDDEN_LABEL } = await import('./classification-fixtures.js');
const { releaseCounterpartyAccount } = await import('../../src/services/compliance/agreements.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { signedCopyOp } = await import('../../src/services/compliance/agreements-sign.js');
const { agentSessionCaller, callerFromAuth } = await import('../../src/services/caller-context.js');

const w = useOwnAnchor();
let n: Awaited<ReturnType<typeof startAgreementsNode>>;
beforeAll(async () => {
  n = await startAgreementsNode('versions');
  const { nodeId, baseUrl, ...docsign } = w.config();
  void nodeId; void baseUrl;
  Object.assign(n.config, docsign);
}, 60_000);
afterAll(async () => { await n.stop(); });
beforeEach(() => { n.mails.length = 0; ai.calls.length = 0; });

const newestOf = async (id: string) => (await n.stored(id)).versions.at(-1)!;
const textOf = async (id: string, v: number) => (await n.op('GET', `${A}/${id}/document?version=${v}&format=text`)).text;
/** Version 1 sent for signature. */
async function sent(over: Record<string, unknown> = {}): Promise<string> {
  const id = await n.make(over);
  expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
  n.mails.length = 0;
  return id;
}
const file = (owner: string, key: string, data: Buffer, mimeType = 'image/png', over: Record<string, unknown> = {}) =>
  n.storage.createStorageFile({ ownerGaii: owner, key, data, size: data.length, mimeType, visibility: 'private', tags: [], createdAt: new Date().toISOString(), ...over } as never);
const storedPdfOf = async (id: string) => {
  const key = (await newestOf(id)).pdfKey!;
  const at = key.indexOf(':');
  return { owner: key.slice(0, at), key: key.slice(at + 1), data: (await n.storage.getStorageFile(key.slice(0, at), key.slice(at + 1)))!.data };
};
let copies = 0;
/** Alice sends a file as the signed copy. */
async function copyFrom(id: string, data: Buffer, kind: 'pdf' | 'scan') {
  const key = `copy-${++copies}.${kind === 'pdf' ? 'pdf' : 'png'}`;
  await file(`alice@${n.nodeId}`, key, data, kind === 'pdf' ? 'application/pdf' : 'image/png');
  return n.alice('POST', `${A}/${id}/signed-copy`, { storage_key: key, kind });
}
const checkOf = (r: { body: { data: Record<string, any> } }, id: string) => r.body.data.review.checks.find((c: { id: string }) => c.id === id);

describe('the terms of a version', () => {
  it('stay as signed when a draft changes the subject, and the change is signed, not announced (F-e387024963)', async () => {
    const id = await n.inForce({ subject: 'Hosting of the shop' });
    const signed = await textOf(id, 1);
    expect(signed).toContain('Hosting of the shop');
    await n.op('POST', `${A}/${id}/versions`);
    expect((await n.op('PATCH', `${A}/${id}`, { subject: 'Hosting and advertising' })).status).toBe(200);
    expect(await textOf(id, 1)).toBe(signed);
    expect(await textOf(id, 2)).toContain('Hosting and advertising');
    n.mails.length = 0;
    const notice = await n.op('POST', `${A}/${id}/notice`);
    expect([notice.status, notice.body.error?.code]).toEqual([409, 'NEEDS_SIGNATURE']);
    expect((await newestOf(id)).status).toBe('draft');
    expect(n.mails).toEqual([]);
    // The draft is sent for signature as before.
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
  });

  it('a new counterparty account reads the draft made with it, and the signed version stays with the account that signed (F-e387024963)', async () => {
    const id = await n.inForce();
    await n.op('POST', `${A}/${id}/versions`);
    expect((await n.op('PATCH', `${A}/${id}`, { counterparty: n.counterparty({ name: 'Bob Oy', account: `bob@${n.nodeId}` }) })).status).toBe(200);
    const read = await n.alice('GET', `${A}/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.data.versions.map((v: { n: number }) => v.n)).toEqual([1]);
  });

  it('a notice names a changed measure, and a change of the measures is still announced (F-e387024963)', async () => {
    const id = await n.inForce();
    await n.op('POST', `${A}/${id}/versions`);
    const measures = (await newestOf(id)).annexes.III.measures;
    expect((await n.op('PATCH', `${A}/${id}`, { annexes: { III: { measures: [...measures, { area: 'restore', text: 'A copy is kept for ninety days.', source: 'human' }] } } })).status).toBe(200);
    n.mails.length = 0;
    const r = await n.op('POST', `${A}/${id}/notice`);
    expect([r.status, r.body.data.delivered]).toEqual([200, true]);
    expect(n.mails.find(m => m.to === 'alice@example.test')!.text).toMatch(/Security measure changed: .*restore/i);
  });
});

describe('the source of a measure (F-394719e198)', () => {
  const measure = { area: 'restore', text: 'A copy is kept for ninety days.' };
  it('is the model when an agent writes it, whatever the request calls it', async () => {
    const r = await n.tool('aimeat_compliance_agreement', { action: 'create', input: { counterparty: n.counterparty(), product: 'custom', annexes: { III: { measures: [{ ...measure, source: 'evidence' }] } } } });
    expect(r.isError).toBe(false);
    const id = JSON.parse(r.text).id ?? JSON.parse(r.text).data?.id;
    expect((await newestOf(id)).annexes.III.measures.filter(m => m.area === 'restore')).toEqual([{ ...measure, source: 'ai' }]);
  });

  it('is the person when the operator writes it, and the node only for what the node reads', async () => {
    const id = await n.make();
    const own = (await newestOf(id)).annexes.III.measures.filter(m => m.source === 'evidence');
    expect(own.length).toBeGreaterThan(0);
    expect((await n.op('PATCH', `${A}/${id}`, { annexes: { III: { measures: [...own, { ...measure, source: 'evidence' }] } } })).status).toBe(200);
    const after = (await newestOf(id)).annexes.III.measures;
    expect(after.slice(0, -1)).toEqual(own);
    expect(after.at(-1)).toEqual({ ...measure, source: 'human' });
  });
});

describe('the PDF that was sent (F-ea2b5edcaa)', () => {
  it('is served as it was sent, and a file written over it is neither served nor mailed as the agreement', async () => {
    const id = await sent();
    const pdf = await storedPdfOf(id);
    const { documentOp } = await import('../../src/services/compliance/agreements-ops.js');
    const caller = agentSessionCaller(n.agentGaii, 'opal', ['operator:admin', 'compliance:read'], n.nodeId, n.storage);
    expect((await documentOp(n.deps, caller, id, {})).data).toEqual(pdf.data);

    const other = Buffer.from('%PDF-1.4\n% another agreement\n%%EOF\n');
    const rec = (await n.storage.getStorageFile(pdf.owner, pdf.key))!;
    await n.storage.createStorageFile({ ...rec, ownerGaii: pdf.owner, key: pdf.key, data: other, size: other.length } as never);
    expect((await storedPdfOf(id)).data).toEqual(other);
    const served = await documentOp(n.deps, caller, id, {});
    expect(Buffer.from(served.data as Buffer).equals(other)).toBe(false);
    await n.signIn(id, `alice@${n.nodeId}`);
    await n.signIn(id, n.opGhii);
    expect((await n.op('GET', `${A}/${id}`)).body.data.status).toBe('signed');
    expect(n.mails.length).toBeGreaterThan(0);
    expect(n.mails.flatMap(m => m.attachments).filter(x => x.content.equals(other))).toEqual([]);
  });
});

describe('a signed PDF that came back (F-6ff7eb7185)', () => {
  const signedBy = (pdf: Buffer) => {
    const who = w.issue(w.root, 'Alice Example');
    return appendField(pdf, { subFilter: 'ETSI.CAdES.detached', contents: (b) => buildCmsX(b, who.cert, who.key, [w.root.cert]) });
  };

  it('is this version when only a valid signature was added after its own bytes', async () => {
    const id = await sent();
    const r = await copyFrom(id, signedBy((await storedPdfOf(id)).data), 'pdf');
    expect(r.status).toBe(200);
    expect(checkOf(r, 'version').ok).toBe(true);
    expect(r.body.data.review.verdict).toBe('pass');
  });

  it('is left for the operator to compare when a page was changed before the signature', async () => {
    const id = await sent();
    const own = (await storedPdfOf(id)).data;
    const page = Number(/(\d+) 0 obj\s*<<[^>]*\/Type \/Page\b/.exec(own.toString('latin1'))?.[1] ?? 3);
    const changed = withUpdate(own, [[page, '<< /Type /Page /Contents 900 0 R >>'], [900, '<< /Length 5 >>\nstream\nq Q q\nendstream']]);
    const r = await copyFrom(id, signedBy(changed), 'pdf');
    expect(checkOf(r, 'signature').ok).toBe(true);
    expect(checkOf(r, 'version').ok).toBeNull();
    expect(r.body.data.review.verdict).toBe('attention');
    // The operator may accept it after looking, as before.
    expect((await n.op('POST', `${A}/${id}/confirm`, { accept: true })).body.data.accepted).toBe(true);
  });

  it('is left for the operator to compare when another document only names the version', async () => {
    const id = await sent();
    const { plainPdf } = await import('../fixtures/docsign/pdf-sign.js');
    const r = await copyFrom(id, signedBy(plainPdf(`${id} v1`)), 'pdf');
    expect(checkOf(r, 'version').ok).toBeNull();
    expect(r.body.data.review.verdict).toBe('attention');
  });
});

describe('the copies that wait for a decision (F-bf7213b48c)', () => {
  it('ten may be sent, the eleventh waits for the operator, and a decision opens the version again', async () => {
    const id = await sent();
    for (let i = 0; i < 10; i++) expect((await copyFrom(id, Buffer.from(`scan ${i}`), 'scan')).status).toBe(200);
    const before = await n.stored(id);
    const more = await copyFrom(id, Buffer.from('scan 10'), 'scan');
    expect([more.status, more.body.error?.code]).toEqual([409, 'COPIES_WAITING']);
    expect((await n.stored(id)).history).toEqual(before.history);
    expect((await n.op('POST', `${A}/${id}/confirm`, { accept: false, reason: 'A page is missing.' })).status).toBe(200);
    expect((await copyFrom(id, Buffer.from('scan 11'), 'scan')).status).toBe(200);
  });

  it('a full history keeps who made and sent the agreement', async () => {
    const id = await sent();
    await n.rewrite(id, a => ({ ...a, history: [...a.history, ...Array.from({ length: 498 }, () => ({ at: new Date().toISOString(), by: 'x', event: 'copy-received' }))] }));
    expect((await copyFrom(id, Buffer.from('scan'), 'scan')).status).toBe(200);
    const events = (await n.stored(id)).history.map(h => h.event);
    expect(events).toEqual(expect.arrayContaining(['created', 'sent', 'copy-received']));
    expect(events.length).toBeLessThanOrEqual(500);
  });
});

describe('the check of a scan', () => {
  it('runs as the agent that asks, and as the person when the person asks (F-042b94cc58)', async () => {
    const id = await sent();
    expect((await copyFrom(id, Buffer.from('scan'), 'scan')).body.data.review.verdict).toBe('pass');
    expect(ai.calls.at(-1)).toMatchObject({ caller: 'owner' });
    await file(n.agentGaii, 'agent-scan.png', Buffer.from('scan'));
    const r = await n.tool('aimeat_compliance_agreement', { action: 'signed_copy', id, storage_key: 'agent-scan.png', kind: 'scan', party: 'controller' });
    expect(r.isError).toBe(false);
    expect(ai.calls.at(-1)).toMatchObject({ caller: 'agent' });
  });

  it('is not made by a model when the workspace hides the file from one, and the kept copy has the label', async () => {
    n.config.classificationMode = 'all';
    try {
      await hideFromAiOnNode(n.storage as never, n.nodeId);
      const id = await sent();
      const alice = `alice@${n.nodeId}`;
      const at0 = new Date().toISOString();
      await n.storage.createOrganism({
        id: 'org-1', name: 'Shop', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice],
        admins: [alice], members: [alice], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org-1', createdAt: at0, updatedAt: at0,
      } as never);
      await n.storage.createMembership({ id: 'm-alice', organismId: 'org-1', ghii: 'alice', role: 'creator', status: 'active', joinedAt: at0 } as never);
      const person = { principal: alice, ownerGhii: alice, ownerName: 'alice', kind: 'human' as const };
      await file(alice, 'ws/scan.png', Buffer.from('scan of a workspace'), 'image/png', { workspaceRef: 'org-1/ws-1' });
      await setLabel(n.deps, person, fileTarget(alice, 'ws/scan.png', 'org-1/ws-1'), { label: HIDDEN_LABEL });
      const calls = ai.calls.length;
      const caller = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, n.nodeId, n.storage);
      const out = await signedCopyOp(n.deps, caller, id, { storage_key: 'ws/scan.png', kind: 'scan' });
      expect(ai.calls.length).toBe(calls);
      expect((out.review as { verdict: string }).verdict).toBe('attention');
      // Where the node keeps its copy is the node's to read, not the counterparty's (item 52.2).
      const review = (await newestOf(id)).review!;
      const at = review.copyKey!.indexOf(':');
      const label = await n.storage.getContentLabel(fileTarget(review.copyKey!.slice(0, at), review.copyKey!.slice(at + 1)));
      expect(label?.label).toBe(HIDDEN_LABEL);
    } finally { n.config.classificationMode = 'off'; }
  });
});

describe('a counterparty whose account was erased (F-f738d526f4)', () => {
  it('leaves Annex I of the versions not signed yet, and the next holder of the name is no party of a new one', async () => {
    const id = await n.inForce();
    const alice = `alice@${n.nodeId}`;
    const signedText = await textOf(id, 1);
    await n.op('POST', `${A}/${id}/versions`);
    expect(await releaseCounterpartyAccount(n.storage, n.nodeId, alice)).toBeGreaterThan(0);
    const a = await n.stored(id);
    expect(a.versions[1]!.annexes.I.controller.account).toBeUndefined();
    expect(a.versions[1]!.annexes.I.controller.name).toBe('Alice Oy');
    expect(await textOf(id, 1)).toBe(signedText);
    // The name has a new holder: alice's session here is one.
    expect((await n.alice('GET', `${A}/${id}`)).status).toBe(404);
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    const v = await newestOf(id);
    const rec = await n.storage.getMemory('sys:docsign', `docsign.req.${v.docsignId}`);
    expect(JSON.stringify(rec!.value)).not.toContain(alice);
    await n.signIn(id, alice);
    await n.signIn(id, n.opGhii);
    expect((await n.op('GET', `${A}/${id}`)).body.data.versions.at(-1).signatures.map((s: { party: string }) => s.party)).toEqual(['processor']);
  });

  it('a draft made after the erasure does not take the account from the signed version', async () => {
    const id = await n.inForce();
    await releaseCounterpartyAccount(n.storage, n.nodeId, `alice@${n.nodeId}`);
    expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
    expect((await newestOf(id)).annexes.I.controller.account).toBeUndefined();
  });
});

describe('the sub-processors of a new version', () => {
  const HETZNER = { name: 'Hetzner Online GmbH', country: 'Germany', description: 'servers' };
  const signed = async (input?: Record<string, unknown>) => {
    n.config.operator = { ...n.config.operator, hostingName: 'Scaleway SAS', hostingLocation: 'France' } as never;
    const id = await n.make({ product: 'place' });
    expect((await newestOf(id)).annexes.IV.subprocessors.length).toBeGreaterThan(0);
    if (input) expect((await n.tool('aimeat_compliance_agreement', { action: 'update', id, input })).isError).toBe(false);
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    await n.signIn(id, `alice@${n.nodeId}`);
    await n.signIn(id, n.opGhii);
    expect((await n.op('GET', `${A}/${id}`)).body.data.status).toBe('signed');
    return id;
  };
  const next = async (id: string) => {
    expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
    return (await newestOf(id)).annexes.IV.subprocessors.map(s => s.name);
  };

  it('are the ones an agent wrote, whether or not it said who wrote them', async () => {
    expect(await next(await signed({ annexes: { IV: { subprocessors: [HETZNER] } } }))).toEqual([HETZNER.name]);
    expect(await next(await signed({ annexes: { IV: { subprocessors: [HETZNER] } }, written_by: 'human' }))).toEqual([HETZNER.name]);
  });

  it('are read again when the node wrote them', async () => {
    const id = await signed();
    n.config.operator = { ...n.config.operator, hostingName: 'OVH SAS' } as never;
    expect((await next(id)).join()).toContain('OVH SAS');
  });
});

describe('a version made with another company that named only an e-mail', () => {
  const first = async (counterparty: Record<string, unknown>) => {
    const id = await n.make({ counterparty: n.counterparty({ account: undefined, ...counterparty }) });
    await n.op('POST', `${A}/${id}/send`);
    await n.rewrite(id, a => ({ ...a, versions: a.versions.map(v => ({ ...v, status: 'signed' as const, signedAt: v.sentAt, effectiveFrom: v.sentAt })) }));
    await n.op('POST', `${A}/${id}/versions`);
    expect((await n.op('PATCH', `${A}/${id}`, { counterparty: n.counterparty() })).status).toBe(200);
    // Alice reads version 2 once it is sent (item 52.2).
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    const read = await n.alice('GET', `${A}/${id}`);
    expect(read.status).toBe(200);
    return { versions: read.body.data.versions.map((v: { n: number }) => v.n), text: JSON.stringify(read.body.data) };
  };

  it('is not shown to the account of a later draft', async () => {
    const seen = await first({ name: 'Carol Oy', contactEmail: 'carol@example.test', signerName: 'Carol Example' });
    expect(seen.versions).toEqual([2]);
    expect(seen.text).not.toContain('Carol');
  });

  it('is shown when it is the same company, by its name or its e-mail', async () => {
    expect((await first({ name: ' alice oy', contactEmail: 'old@example.test' })).versions).toEqual([1, 2]);
    expect((await first({ name: 'Alice Trading Oy', contactEmail: 'Alice@example.test' })).versions).toEqual([1, 2]);
  });
});

// Last in the file: alice's account is erased here.
describe('a signature made before the account was erased', () => {
  it('is on the version, and the account is not', async () => {
    const id = await n.make();
    await n.op('POST', `${A}/${id}/send`);
    await n.signIn(id, `alice@${n.nodeId}`);
    await eraseOwner(n.storage, n.nodeId, 'alice', n.config);
    const r = await n.op('GET', `${A}/${id}`);
    expect(r.body.data.versions.at(-1).signatures.map((s: { party: string }) => s.party)).toEqual(['controller']);
    expect(r.body.data.counterparty.account).toBeUndefined();
    await n.signIn(id, n.opGhii);
    expect((await n.op('GET', `${A}/${id}`)).body.data.status).toBe('signed');
  });
});
