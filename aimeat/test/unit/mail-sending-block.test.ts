/**
 * @file test/unit/mail-sending-block.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The functions every mail of an account passes ask the block of mail sending: the turn a
 *   send or an invitation takes, the mail gate, the send service (a connected mailbox and a company's own
 *   server go through it too), an extension's ctx.email and the notices of a data package. A mail the node
 *   sends a person about their own account never asks it. The HTTP half is test/e2e-mail-sending-block.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mail-sending-block.test.ts
 * @version-history
 *   2027-01-02 — Asks only the turn functions the services call; the one-process forms are removed.
 *   v1.0.1 — 2026-12-25 — The steps receive setAgentStopped (services/usage-watch/steps.ts).
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 49.4; Jouni, 2026-12-24).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ConsentRecord, Storage } from '../../src/storage/interface.js';
import { emailHashOf } from '../../src/services/owner/provisioning.js';
import { takeInviteEmailOnNode, takeMailSendOnNode } from '../../src/services/account/limits.js';
import { noticeWithdrawn } from '../../src/services/datapackage/share-notices.js';
import { buildExtensionEmail } from '../../src/services/extension/internal/email.js';
import { sendMail } from '../../src/services/mail-gate.js';
import type { EmailService } from '../../src/services/email.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { ensureContact, sendOutbound } from '../../src/services/outbound/outbound-service.js';
import { insertParty } from '../../src/services/parties/store.js';
import type { PartyRecord } from '../../src/services/parties/contract.js';
import { configureEnforce, mailHold } from '../../src/services/usage-watch-record/steps-enforce.js';
import { DEFAULT_STEP_POLICY, stepPolicyOf } from '../../src/services/usage-watch/steps-policy.js';
import { configureSteps, decideStep, takeStep } from '../../src/services/usage-watch/steps.js';
import { stopStepsSync } from '../../src/services/usage-watch-record/steps-store.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'mblk-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const OPERATOR = `carol@${NODE}`;
const OLD_NAMES = 'POST /v1/outbound/send,aimeat_mail_send';
let storage: Storage;
let config: AimeatConfig;
const sent: string[] = [];
const mailer = {
  enabled: true,
  sendRaw: vi.fn(async (to: string) => { sent.push(to); return true; }),
  sendNotification: vi.fn(async (to: string) => { sent.push(to); return true; }),
  sendWithAttachments: vi.fn(async (to: string) => { sent.push(to); return true; }),
  sendMagicLink: vi.fn(async (to: string) => { sent.push(to); return true; }),
} as unknown as EmailService;

const person = async (name: string, roles = ['owner']) => {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
    notificationEmail: `${name}@example.test`, emailVerifiedAt: at, emailHash: emailHashOf(`${name}@example.test`) } as never);
};

/** Block an account's act for the time of `fn`. */
async function blocked(act: string, fn: () => Promise<void>, account = ALICE): Promise<void> {
  const out = await takeStep({ kind: 'block_action', target: { account, act }, reason: 'Too many refused mails.', hours: 24, by: OPERATOR, via: 'operator', hold: true });
  if (!out.ok) throw new Error(out.message);
  try { await fn(); } finally { await decideStep(out.step.id, 'lift', OPERATOR); }
}

beforeAll(async () => {
  setThisNodeId(NODE);
  bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE, baseUrl: 'https://node.test', usageWatchMode: 'live', usageWatchParts: '', usageWatchModelAssist: false };
  await person('alice');
  await person('bob');
  await person('carol', ['owner', 'operator']);
  configureEnforce(config);
  configureSteps(config, storage, setAgentStopped);
  stopStepsSync();
  provideNodeService('email', mailer);
}, 60_000);
afterAll(() => { provideNodeService('email', null); stopStepsSync(); });
afterEach(() => { sent.length = 0; });

describe('which block is one of mail sending', () => {
  it.each([OLD_NAMES, 'aimeat_mail_send', 'POST /v1/outbound/send', 'post /V1/Outbound', 'DELETE /v1/memory, aimeat_mail_send'])('%s holds', act =>
    blocked(act, async () => {
      expect(mailHold(ALICE)?.target.act).toBe(act);
      expect(mailHold(`helper#${ALICE}`)?.target.act).toBe(act);
      expect(mailHold(BOB)).toBeNull();
    }));

  it.each(['DELETE /v1/memory', 'GET /v1/outbound/send', 'aimeat_mail_read'])('%s does not', act =>
    blocked(act, async () => { expect(mailHold(ALICE)).toBeNull(); }));

  it('the row of the built-in policy and a stored row with the two names are blocks of mail sending', async () => {
    const custom = [{ step: 'block_action', when: { rule: ['uw-outbound-mail-burst'] }, hours: 24, act: OLD_NAMES }];
    for (const policy of [DEFAULT_STEP_POLICY, stepPolicyOf(custom)]) {
      const act = policy.find(r => r.step === 'block_action')?.act ?? '';
      await blocked(act, async () => { expect(mailHold(ALICE)).not.toBeNull(); });
    }
  });

  it('holds nobody while the watch does not act', () => blocked(OLD_NAMES, async () => {
    configureEnforce({ ...config, usageWatchMode: 'shadow' });
    try { expect(mailHold(ALICE)).toBeNull(); } finally { configureEnforce(config); }
  }));
});

describe('a turn of a mail and of an emailed invitation', () => {
  it('is refused under the block, for the account and its agent, and given to another account', () => blocked(OLD_NAMES, async () => {
    for (const turn of [await takeMailSendOnNode(ALICE), await takeInviteEmailOnNode(ALICE), await takeInviteEmailOnNode(`helper#${ALICE}`)]) {
      expect(turn).toMatchObject({ ok: false, code: 'ACTION_BLOCKED' });
      expect((turn as { message: string }).message).toContain('Too many refused mails.');
    }
    expect((await takeMailSendOnNode(BOB)).ok).toBe(true);
    expect((await takeInviteEmailOnNode(BOB)).ok).toBe(true);
  }));

  it('is given again when the block is lifted', async () => {
    await blocked(OLD_NAMES, async () => {});
    expect((await takeMailSendOnNode(ALICE)).ok).toBe(true);
    expect((await takeInviteEmailOnNode(ALICE)).ok).toBe(true);
  });
});

describe('the mail gate', () => {
  const html = { form: 'html' as const, subject: 'S', html: '<p>B</p>', text: 'B' };

  it('sends no third-party mail of a blocked account, whichever way it was counted', async () => {
    const turn = await takeMailSendOnNode(ALICE);
    if (!turn.ok) throw new Error('the turn was refused before the block');
    await blocked(OLD_NAMES, async () => {
      expect(await sendMail(mailer, { kind: 'third-party', to: 'dave@example.test', count: { turn } }, html)).toBe('blocked');
      expect(await sendMail(mailer, { kind: 'third-party', to: 'dave@example.test', count: { uncounted: 'bounded elsewhere', account: `helper#${ALICE}` } }, html)).toBe('blocked');
      expect(sent).toEqual([]);
      expect(await sendMail(mailer, { kind: 'third-party', to: 'dave@example.test', count: { uncounted: 'bounded elsewhere', account: BOB } }, html)).toBe('sent');
    });
    expect(await sendMail(mailer, { kind: 'third-party', to: 'erin@example.test', count: { turn } }, html)).toBe('sent');
    expect(sent).toEqual(['dave@example.test', 'erin@example.test']);
  });

  it('sends what the node tells a person about their own account, and the operator\'s own mail', () => blocked(OLD_NAMES, async () => {
    const account = await storage.getGHII(ALICE);
    expect(await sendMail(mailer, { kind: 'sign-in', to: 'alice@example.test', why: 'a link' }, { form: 'magic-link', url: 'https://node.test/x' })).toBe('sent');
    expect(await sendMail(mailer, { kind: 'owner', account }, html)).toBe('sent');
    expect(await sendMail(mailer, { kind: 'operator', to: 'carol@example.test', why: 'a test' }, html)).toBe('sent');
    expect(sent).toHaveLength(3);
  }));
});

describe('the senders', () => {
  it('sendOutbound refuses before it reads the mailbox, the company or the contact, and logs nothing', () => blocked(OLD_NAMES, async () => {
    const contact = await ensureContact(storage, ALICE, { name: 'Dave', email: 'dave@example.test' });
    const message = { contactId: contact.id, kind: 'transactional' as const, subject: 'S', body: 'B' };
    for (const input of [message, { ...message, connectionId: 'conn-1' }, { ...message, companyId: 'co-1' }, { ...message, principal: `helper#${ALICE}` }]) {
      await expect(sendOutbound(config, storage, ALICE, input)).rejects.toMatchObject({ code: 'ACTION_BLOCKED', statusCode: 403 });
    }
    expect(sent).toEqual([]);
    expect(await storage.listOutboundMessages({ ownerGhii: ALICE, limit: 10, offset: 0 })).toHaveLength(0);
  }));

  it('an extension mails nobody else for a blocked account, and still mails the owner', () => blocked(OLD_NAMES, async () => {
    const email = (unrestricted: boolean) => buildExtensionEmail({
      storage, config, extName: 'mailer', ownerName: 'alice', emailService: mailer, extConfig: unrestricted ? { emailPolicy: 'unrestricted' } : {},
    });
    await expect(email(true)('dave@example.test', 'S', 'B')).rejects.toThrow(/^ACTION_BLOCKED: /);
    expect(sent).toEqual([]);
    expect(await email(false)('alice@example.test', 'S', 'B')).toBe(true);
    expect(sent).toEqual(['alice@example.test']);
  }));

  it('a data package\'s notice is not mailed to its parties', async () => {
    const party = { uid: 'uid-dave', name: 'dave', displayName: 'dave', kind: 'person', status: 'active', createdAt: '2026-12-01T00:00:00.000Z',
      createdBy: ALICE, keys: [], failedAttempts: 0, lastSeenAt: null, contact: 'dave@example.test' } as unknown as PartyRecord;
    await insertParty(storage, ALICE, party);
    const share = { id: 's1', recipient: 'party:dave', metadata: { partyUid: 'uid-dave' } } as unknown as ConsentRecord;
    await blocked(OLD_NAMES, async () => { expect(await noticeWithdrawn({ storage }, ALICE, 'prices', [share])).toBe(0); });
    expect(sent).toEqual([]);
    expect(await noticeWithdrawn({ storage }, ALICE, 'prices', [share])).toBe(1);
    expect(sent).toEqual(['dave@example.test']);
  });
});
