/**
 * @file test/unit/rows-left-by-erasures.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step for the rows that account erasures of earlier versions left under the
 *   account's name (services/owner/rows-left-once.ts; Jouni, 2026-12-26). A name this node logged as
 *   erased and nobody holds is cleaned as an erasure cleans it; a name that has a new account, or no
 *   evidence of how the old one ended, is only asked about; an account a backup brought back keeps
 *   everything. SQLite always, PostgreSQL when DATABASE_URL is set.
 *
 *   Every test has a node id of its own: the step reads a whole node, and the PostgreSQL database keeps
 *   the rows of other files. Each column of the erasure's list is in account-records-erasure.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/rows-left-by-erasures.test.ts
 * @version-history
 *   2027-01-02 — A node that ran the step before reads the places added since, and asks about a name once.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { listSecurityIncidents, recordSecurityIncident } from '../../src/services/security-incident.js';
import { appendRequest, readDoc } from '../../src/services/compliance-record/docs.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { ERASURE_NAME_INCIDENT_TYPE, readPendingErasure, reserveErasedName } from '../../src/services/owner/erasure-pending.js';
import { NAMES_LEFT_INCIDENT_TYPE } from '../../src/services/owner/names-left-once.js';
import { ROWS_LEFT_INCIDENT_TYPE, ROWS_LEFT_KEY, ROWS_LEFT_KEY_2027_01, settleRowsLeftOnce } from '../../src/services/owner/rows-left-once.js';

requirePostgresWhenAsked('rows-left-by-erasures');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const HOUR = 3_600_000;
const at = (ms: number): string => new Date(ms).toISOString();
const ago = (ms: number): string => at(Date.now() - ms);
const tag = (): string => randomUUID().slice(0, 8);
const base = loadConfig({}).config;
const PSEUDONYM = /^erased:[0-9a-f]{24}$/;
let seq = 0;
afterAll(() => setThisNodeId('erasure-buffers'));

/** A node of its own in the shared storage, with bob, whose records name the others. */
async function node(s: TestStorage) {
  const nodeId = `rows-${tag()}`;
  setThisNodeId(nodeId);
  const config: AimeatConfig = { ...base, nodeId };
  const register = async (name: string, createdAt: string): Promise<string> => {
    const ghii = `${name}@${nodeId}`;
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
    await s.createGHII({ ghii, username: name, nodeId, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt });
    return ghii;
  };
  const bob = `bob${tag()}`, bobGhii = await register(bob, ago(1000 * HOUR));
  const mine = new Set<string>();
  /** The line the erasure of `name` wrote in the node's list of requests. */
  const logged = (name: string, when: string) =>
    appendRequest(s, nodeId, { kind: 'node' }, { kind: 'erasure', subject: name, receivedAt: when, status: 'done', closedAt: when, channel: 'node', auto: true });

  /** What an erasure of an earlier version left of the account `name`, all written at `when`. */
  const rows = async (name: string, when: string) => {
    mine.add(name);
    const ghii = `${name}@${nodeId}`;
    const message = randomUUID(), invoice = `inv_${randomUUID()}`, call = randomUUID(), event = randomUUID(), draft = `draft-${tag()}.html`, fork = `copy-${tag()}.html`;
    await s.createDirectMessage({
      id: message, ownerGhii: ghii, conversationId: `c-${message}`, senderGhii: bobGhii, recipientGhii: ghii, body: 'See you at the choir.', status: 'delivered',
      direction: 'inbound', origin: 'local', originNodeId: nodeId, createdAt: when, deliveredAt: when,
    } as never);
    await s.createInvoice({
      id: invoice, ownerGhii: ghii, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent', numberSeq: ++seq, invoiceNumber: `2026-${seq}`,
      seller: { name: 'Choir' }, buyer: { name: 'Bob' }, lines: [], currency: 'EUR', totalNetMinor: 0, totalVatMinor: 0, totalGrossMinor: 0,
      vatBreakdown: [], referenceNumber: null, paymentTermsDays: 14, invoiceDate: when.slice(0, 10), dueDate: when.slice(0, 10), deliveryMethod: null,
      deliveryStatus: null, operatorMessageId: null, paidAt: null, paymentRef: null, fiscalYearId: null, notes: null, createdAt: when, updatedAt: when,
    } as never);
    await s.saveAppDraft({
      ownerGaii: ghii, ownerName: name, filename: draft, manifest: { name: 'Draft', description: 'd', version: '1', category: 'tool', tags: [] } as never,
      mimeType: 'text/html', size: 1, data: Buffer.from('x'), updatedAt: when,
    });
    // The names in what bob has: a call he paid, a line of his event list, his copy of an app.
    await s.appendUsageCall([{
      id: call, ts: when, ownerGhii: bobGhii, actorGaii: bobGhii, actorKind: 'owner', surface: 'apptool', coordinate: `apptool:${name}/shop.html/quote`, appId: `${name}/shop.html`,
      counterpartyGhii: 'erased:0123456789abcdef01234567', outcome: 'ok', reason: '', durationMs: 7, answerChars: 3, chargedUnits: 250_000, unit: 'money', currency: 'EUR', entitlementId: '', runId: '', meta: {},
    } as never]);
    await s.appendAccountEvent({ id: event, ownerGhii: bobGhii, at: when, kind: 'payment_sent', actorGaii: bobGhii, data: { who: name, amount: '2.50 EUR' }, link: '', subject: '' });
    const data = Buffer.from('<p>copy</p>');
    await s.createApp({
      ownerGaii: bobGhii, ownerName: bob, filename: fork, versionNumber: 1, mimeType: 'text/html', size: data.length, data, createdAt: when,
      manifest: { name: 'Copy', description: 'd', version: '1', category: 'tool', tags: [], authorDisplay: bob, usesCortex: [], forkedFrom: { owner: name, filename: 'shop.html', version: 1, node: nodeId } },
    } as never);
    return {
      invoice,
      read: async () => ({
        message: (await s.getDirectMessage(message, ghii))?.body ?? null,
        invoice: (await s.getInvoice(invoice))?.ownerGhii ?? null,
        draft: (await s.getAppDraft(ghii, draft))?.filename ?? null,
        call: (await s.listUsageCalls({ ownerGhii: bobGhii, limit: 100 })).find(c => c.id === call)?.coordinate ?? null,
        event: (await s.listAccountEvents({ ownerGhii: bobGhii, limit: 100 })).find(e => e.id === event)?.data ?? null,
        fork: (await s.getAppByOwnerName(bob, fork))?.manifest.forkedFrom?.owner ?? null,
      }),
      whole: {
        message: 'See you at the choir.', invoice: ghii, draft, call: `apptool:${name}/shop.html/quote`, event: { who: name, amount: '2.50 EUR' }, fork: name,
      },
    };
  };
  const incidents = async (type: string) => (await listSecurityIncidents(s, config)).items.filter(i => i.type === type);
  /**
   * The step's incident with this test's names only. The app of a tool and the source of a copy are
   * stored as a bare account name, so the rows of the other tests' names are this node's rows too.
   */
  const asked = async () => {
    const [incident] = await incidents(ROWS_LEFT_INCIDENT_TYPE);
    return { id: incident?.id ?? '', entries: (incident?.entries ?? []).filter(e => mine.has(String(e.params?.account))) };
  };
  const settle = async () => {
    const done = await settleRowsLeftOnce(s, config);
    return done && { ...done, asked: (await asked()).entries.length };
  };
  const decide = async (id: string, name: string, resolution: string) =>
    decideIncidentCase(config, s, { incidentId: id, name, resolution, by: { principal: bobGhii, kind: 'human' } });
  return { nodeId, config, bob, bobGhii, register, logged, rows, incidents, asked, settle, decide, record: async () => (await s.getMemory(`system@${nodeId}`, ROWS_LEFT_KEY))?.value };
}

/** What stays of the rows once they are settled: bob's own records without the name, and the invoice the law keeps. */
function expectSettled(after: Awaited<ReturnType<Awaited<ReturnType<Awaited<ReturnType<typeof node>>['rows']>>['read']>>): void {
  expect(after.invoice).toMatch(PSEUDONYM);
  expect(after).toEqual({
    message: null, draft: null, invoice: after.invoice, call: `apptool:${after.invoice}/shop.html/quote`,
    event: { who: after.invoice, amount: '2.50 EUR' }, fork: after.invoice,
  });
}

/** The step's incident with the entries of these names only. */
async function incidentOf(n: Awaited<ReturnType<typeof node>>, accounts: string[]) {
  const [incident] = await n.incidents(ROWS_LEFT_INCIDENT_TYPE);
  const place = (e: { params?: Record<string, unknown> }): number => accounts.indexOf(String(e.params?.account));
  return { id: incident?.id ?? '', entries: (incident?.entries ?? []).filter(e => place(e) >= 0).sort((a, b) => place(a) - place(b)) };
}

describe.each(names)('rows an earlier version\'s account erasure left (%s)', which => {
  it('of a name this node logged as erased and nobody holds go as an erasure takes them, once', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const alice = `alice${tag()}`, carol = `carol${tag()}`;
    await n.register(carol, ago(500 * HOUR));
    const left = await n.rows(alice, ago(200 * HOUR)), live = await n.rows(carol, ago(200 * HOUR));
    await n.logged(alice, ago(100 * HOUR));

    expect(await n.settle()).toEqual({ cleaned: 1, reserved: 0, asked: 0 });
    expectSettled(await left.read());
    expect(await live.read(), 'an account that lives keeps its rows and its name').toEqual(live.whole);
    expect(await s.getOwner(alice), 'the name is free again').toBeNull();
    expect(await readPendingErasure(s, n.nodeId, alice)).toBeNull();
    expect((await readDoc(s, n.nodeId, 'requests', { kind: 'node' })).items, 'no second erasure is logged').toHaveLength(1);
    expect((await n.asked()).entries).toEqual([]);
    expect(JSON.stringify(await n.record()), 'the record keeps counts, never a name').not.toContain(alice);

    const later = await n.rows(alice, ago(200 * HOUR));
    expect(await n.settle(), 'a second start does nothing').toBeNull();
    expect(await later.read()).toEqual(later.whole);
  }, 90_000);

  it.each(['delete', 'keep'])('of a name that has a new account stay until the operator decides: %s', async resolution => {
    const s = storageOf(which);
    const n = await node(s);
    const made = Date.now() - 50 * HOUR, name = `alice${tag()}`;
    const ghii = await n.register(name, at(made));
    await n.logged(name, at(made - 10 * HOUR));
    const old = await n.rows(name, at(made - 20 * HOUR)), own = await n.rows(name, at(made + 10 * HOUR));

    expect(await n.settle()).toEqual({ cleaned: 0, reserved: 0, asked: 1 });
    expect(await old.read(), 'the server changes nothing itself').toEqual(old.whole);
    const incident = await n.asked();
    expect(incident.entries).toMatchObject([{
      id: `rows/${name}`, kind: 'rows_older_than_account', where: ghii, action: 'delete', status: 'open', params: { account: name, registered: at(made) },
    }]);
    for (const word of ['messages: 1', 'invoices: 1', 'app drafts: 1', 'account events: 1', 'copies of apps: 1']) expect(incident.entries[0]!.params!.parts).toContain(word);

    expect(await n.decide(incident.id, `rows/${name}`, resolution)).toMatchObject({ ok: true });
    expect((await n.asked()).entries[0]!.status).toBe(resolution === 'delete' ? 'done' : 'kept');
    if (resolution === 'delete') expectSettled(await old.read());
    else expect(await old.read()).toEqual(old.whole);
    expect(await own.read(), 'what the account wrote itself').toEqual(own.whole);
    expect(await s.getOwner(name)).not.toBeNull();
    expect(await n.decide(incident.id, `rows/${name}`, 'delete'), 'a case is decided once').toMatchObject({ ok: false, code: 'CONFLICT' });
  }, 90_000);

  it('of a free name are asked about when nothing shows the erasure, or a row is newer than it', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const unknown = `alice${tag()}`, newer = `dave${tag()}`;
    const a = await n.rows(unknown, ago(200 * HOUR)), b = await n.rows(newer, ago(50 * HOUR));
    await n.logged(newer, ago(100 * HOUR));

    expect(await n.settle()).toEqual({ cleaned: 0, reserved: 0, asked: 2 });
    expect([await a.read(), await b.read()]).toEqual([a.whole, b.whole]);
    const incident = await n.asked();
    expect(incident.entries.map(e => [e.id, e.kind])).toEqual([[`rows/${unknown}`, 'rows_without_account'], [`rows/${newer}`, 'rows_without_account']]);
    expect(await n.decide(incident.id, `rows/${unknown}`, 'delete')).toMatchObject({ ok: true });
    expectSettled(await a.read());
    expect(await s.getOwner(unknown), 'the name is free').toBeNull();
    expect(await b.read()).toEqual(b.whole);
  }, 90_000);

  it('of a name that stands only as who published an app of another person are asked about and go', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const [person, maker] = [`alice${tag()}`, `dave${tag()}`];
    const data = Buffer.from('<p>choir</p>');
    const put = (filename: string, more: object) => s.createApp({
      ownerGaii: n.bobGhii, ownerName: n.bob, filename, versionNumber: 1, mimeType: 'text/html', size: data.length, data, createdAt: ago(200 * HOUR),
      manifest: { name: 'Choir', description: 'd', version: '1', category: 'tool', tags: [], authorDisplay: n.bob, usesCortex: [], ...more },
    } as never);
    const files = [`one-${tag()}.html`, `two-${tag()}.html`] as const;
    await put(files[0], { publishedBy: `${person}@${n.nodeId}` });
    await put(files[1], { publishedBy: n.bobGhii, publishedByApp: `${maker}/editor.html` });
    await n.settle();
    const incident = await incidentOf(n, [person, maker]);
    expect(incident.entries.map(e => [e.id, e.kind, e.params!.rows])).toEqual([[`rows/${person}`, 'rows_without_account', 1], [`rows/${maker}`, 'rows_without_account', 1]]);
    for (const name of [person, maker]) expect(await n.decide(incident.id, `rows/${name}`, 'delete')).toMatchObject({ ok: true });
    const by = async (f: string) => (await s.getAppByOwnerName(n.bob, f))!.manifest as { publishedBy?: string; publishedByApp?: string };
    expect((await by(files[0])).publishedBy).toMatch(PSEUDONYM);
    expect(await by(files[1])).toMatchObject({ publishedBy: n.bobGhii, publishedByApp: expect.stringMatching(/^erased:[0-9a-f]{24}\/editor\.html$/) });
  }, 90_000);

  it('are not looked for under an account that a backup brought back, whatever the log says', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const name = `alice${tag()}`;
    // The account and its rows came back with their own times, and the node logged an erasure after them.
    await n.register(name, ago(500 * HOUR));
    const live = await n.rows(name, ago(200 * HOUR));
    await n.logged(name, ago(100 * HOUR));
    expect(await n.settle()).toEqual({ cleaned: 0, reserved: 0, asked: 0 });
    expect(await live.read()).toEqual(live.whole);
    expect((await n.asked()).entries).toEqual([]);
  }, 90_000);

  it('are not asked about again when the operator gave the older rows of the name to its holder', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const made = ago(50 * HOUR), name = `alice${tag()}`;
    await n.register(name, made);
    const old = await n.rows(name, ago(200 * HOUR));
    await recordSecurityIncident(s, n.config, {
      type: NAMES_LEFT_INCIDENT_TYPE, code: 'X', actorGhii: `system@${n.nodeId}`, detail: 'x',
      entries: [{ id: `names/${name}`, kind: 'names_in_records', where: 'x', what: 'x', action: 'pseudonymise', status: 'kept', params: { account: name, registered: made } }],
    });
    expect(await n.settle()).toEqual({ cleaned: 0, reserved: 0, asked: 0 });
    expect(await old.read()).toEqual(old.whole);
  }, 90_000);

  it('of a name that somebody registers at that moment stay, and the new account is not touched', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const alice = `alice${tag()}`;
    const left = await n.rows(alice, ago(200 * HOUR));
    await n.logged(alice, ago(100 * HOUR));
    const real = s.getAgentsByOwner.bind(s);
    // The step has read that nobody holds the name; the account is made before the step reserves it.
    s.getAgentsByOwner = async name => {
      if (name === alice && !(await s.getOwner(alice))) await n.register(alice, ago(0));
      return real(name);
    };
    try {
      expect(await n.settle()).toEqual({ cleaned: 0, reserved: 0, asked: 0 });
    } finally { delete (s as Partial<TestStorage>).getAgentsByOwner; }
    expect(await left.read()).toEqual(left.whole);
    expect((await s.getOwner(alice))?.roles).toEqual(['owner']);
  }, 90_000);

  it('keep the name reserved when a step fails, and a run that stopped half way is finished', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const alice = `alice${tag()}`, dave = `dave${tag()}`;
    await n.rows(alice, ago(200 * HOUR));
    await n.logged(alice, ago(100 * HOUR));
    // dave: reserved by a run of this step that ended before the erasure did.
    const half = await n.rows(dave, ago(200 * HOUR));
    await reserveErasedName(s, n.nodeId, { name: dave, agents: [], pseudonym: 'erased:89abcdef0123456789abcdef', steps: ['rows_of_an_earlier_erasure'], at: ago(HOUR) });
    const real = s.deletePasskeysByOwner.bind(s);
    s.deletePasskeysByOwner = async name => { if (name === alice) throw new Error('the store is not answering'); return real(name); };
    try {
      expect(await n.settle()).toEqual({ cleaned: 1, reserved: 1, asked: 0 });
    } finally { delete (s as Partial<TestStorage>).deletePasskeysByOwner; }
    expectSettled(await half.read());
    expect(await s.getOwner(dave)).toBeNull();
    expect((await readPendingErasure(s, n.nodeId, alice))?.steps).toEqual(['passkeys']);
    const [reserved] = await n.incidents(ERASURE_NAME_INCIDENT_TYPE);
    expect(await n.decide(reserved!.id, alice, 'retry')).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    expect(await s.getOwner(alice)).toBeNull();
  }, 90_000);

  it('in a place added since are settled on a node that ran the step before, and a name is asked about once', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const [gone, unknown, both, kept, later] = [`alice${tag()}`, `dave${tag()}`, `erin${tag()}`, `frank${tag()}`, `greta${tag()}`];
    const consent = async (name: string) => {
      const id = randomUUID(), at = ago(200 * HOUR);
      await s.createConsent({ id, ownerGaii: n.bobGhii, dataPattern: 'choir.*', recipient: `${name}@${n.nodeId}`, purpose: 'reading', scope: 'local', expires: null, status: 'revoked', grantedAt: at, revokedAt: at } as never);
      return async () => (await s.getConsent(id))?.recipient;
    };
    // The first round ran with the version that did not know the place, and the operator has two answers in it.
    await n.rows(both, ago(200 * HOUR));
    await n.rows(kept, ago(200 * HOUR));
    expect(await n.settle()).toEqual({ cleaned: 0, reserved: 0, asked: 2 });
    expect(await n.decide((await n.asked()).id, `rows/${kept}`, 'keep')).toMatchObject({ ok: true });
    await s.deleteMemory(`system@${n.nodeId}`, ROWS_LEFT_KEY_2027_01, `system@${n.nodeId}`);

    const [a, d, e, f] = [await consent(gone), await consent(unknown), await consent(both), await consent(kept)];
    // greta's log line is older than a row in a place this round does not read. The line of the kept name
    // changes nothing: the operator has answered.
    const [g, newer] = [await consent(later), await n.rows(later, ago(50 * HOUR))];
    for (const name of [gone, kept, later]) await n.logged(name, ago(100 * HOUR));
    expect(await settleRowsLeftOnce(s, n.config)).toEqual({ cleaned: 1, reserved: 0, asked: 2 });
    expect([await g(), await newer.read()]).toEqual([`${later}@${n.nodeId}`, newer.whole]);
    expect(await a()).toMatch(PSEUDONYM);
    expect([await d(), await e(), await f()]).toEqual([unknown, both, kept].map(name => `${name}@${n.nodeId}`));
    const open = (await n.incidents(ROWS_LEFT_INCIDENT_TYPE)).flatMap(i => (i.entries ?? []).map(x => ({ incident: i.id, id: x.id, status: x.status, parts: x.params?.parts })))
      .filter(x => [unknown, both, kept].some(name => x.id === `rows/${name}`));
    expect(open.map(x => [x.id, x.status]).sort()).toEqual([[`rows/${unknown}`, 'open'], [`rows/${both}`, 'open'], [`rows/${kept}`, 'kept']].sort());
    expect(open.find(x => x.id === `rows/${unknown}`)?.parts).toBe('consents of other people: 1');
    // The question that was open before settles the added place too.
    expect(await n.decide(open.find(x => x.id === `rows/${both}`)!.incident, `rows/${both}`, 'delete')).toMatchObject({ ok: true });
    expect(await e()).toMatch(PSEUDONYM);
    expect(await settleRowsLeftOnce(s, n.config)).toBeNull();
  }, 90_000);

  it('leave the incident without the name when the account of that name is erased too', async () => {
    const s = storageOf(which);
    const n = await node(s);
    const name = `alice${tag()}`;
    await n.register(name, ago(50 * HOUR));
    const old = await n.rows(name, ago(200 * HOUR));
    expect(await n.settle()).toMatchObject({ asked: 1 });
    const [entry] = (await n.asked()).entries;
    const at = (await n.incidents(ROWS_LEFT_INCIDENT_TYPE))[0]!.entries!.findIndex(e => e.id === entry!.id);
    await eraseOwner(s, n.nodeId, name, n.config);
    expectSettled(await old.read());
    const [incident] = await n.incidents(ROWS_LEFT_INCIDENT_TYPE);
    expect(JSON.stringify(incident)).not.toContain(name);
    expect(await n.decide(incident!.id, incident!.entries![at]!.id, 'delete')).toMatchObject({ ok: true });
  }, 90_000);
});
