/**
 * @file test/unit/kyc-closed-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The customer due diligence page of a compliance officer on a server that has stopped it (Jouni,
 *   2026-12-24): the suspicions and the card show the actions the server accepts then, and no other. The view
 *   functions are run as they are; only the components they name are not rendered.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/kyc-closed-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { draftOf, secSuspicions } from '../../public/views/profile/kyc/suspicions.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { secCard } from '../../public/views/profile/kyc/card.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { secCustomers } from '../../public/views/profile/kyc/customers.js';

type Props = Record<string, unknown>;
const HANDLERS = ['onClick', 'onInput', 'onChange', 'onOpen', 'onEnter'];

/** Every handler that a control under `node` can call: a disabled or read-only control cannot. */
function handlers(node: unknown, out = new Set<unknown>()): Set<unknown> {
  if (Array.isArray(node)) { for (const n of node) handlers(n, out); return out; }
  if (!node || typeof node !== 'object' || !('props' in node)) return out;
  const props = (node as { props: Props }).props ?? {};
  if (!props.disabled && !props.readOnly) for (const h of HANDLERS) if (props[h]) out.add(props[h]);
  for (const v of Object.values(props)) if (v && typeof v === 'object') handlers(v, out);
  return out;
}

const CASE = { id: 'r-1', status: 'marked', observation: 'Cash in small notes.', markedBy: 'bob@node-id', markedAt: '2026-12-01T00:00:00.000Z' };
function suspicions(over: Props = {}, report: Props = {}) {
  const r = { ...CASE, ...report };
  const acts = { sendMark: vi.fn(), addTx: vi.fn(), saveDraft: vi.fn(), assist: vi.fn(), submit: vi.fn(), decline: vi.fn() };
  return {
    ...acts, active: true, officer: true, closed: false, alone: false, mark: { customerId: '', observation: 'A long enough sentence.' }, setMark: vi.fn(),
    list: [r], err: '', open: vi.fn(), openId: r.id, report: r, draft: { ...draftOf(r), goamlRef: 'GOAML-1', closeDecision: 'x' },
    setDraft: vi.fn(), setTx: vi.fn(), dropTx: vi.fn(), busy: '', msg: null, ...over,
  };
}
const offered = (su: ReturnType<typeof suspicions>) => {
  const all = handlers(secSuspicions(su as never, { list: [], names: {} } as never, '02'));
  return (['sendMark', 'addTx', 'saveDraft', 'assist', 'submit', 'decline'] as const).filter(k => all.has(su[k]));
};

describe('the suspicions of an officer', () => {
  it('after the server stopped: record the submission or close, on a marked case and on a draft', () => {
    expect(offered(suspicions({ closed: true }))).toEqual(['submit', 'decline']);
    expect(offered(suspicions({ closed: true }, { status: 'draft', narrative: 'Facts.' }))).toEqual(['submit', 'decline']);
    expect(offered(suspicions({ closed: true }, { status: 'submitted', retainUntil: '2031-12-01' }))).toEqual([]);
  });

  it('use kept: while it is on, every action is there, and a decided case has only the mark form', () => {
    expect(offered(suspicions())).toEqual(['sendMark', 'addTx', 'saveDraft', 'assist', 'submit', 'decline']);
    expect(offered(suspicions({}, { status: 'submitted', retainUntil: '2031-12-01' }))).toEqual(['sendMark']);
  });
});

describe('the card', () => {
  /** The dialogs a card's actions open. */
  const dialogs = (oldCards: boolean, status: string, role = 'officer'): string[] => {
    const opened: string[] = [];
    const card = {
      id: 'c-1', n: 1, kind: 'person', name: 'Erin Example', status, pep: 'no', at: CASE.markedAt, by: 'bob@node-id', aliases: [], beneficialOwners: [],
      identity: null, screening: { status: 'clear', lists: {}, hits: [] }, risk: { level: 'low', reasons: [], blocking: [] }, retainUntil: '2031-12-01',
    };
    const c = {
      org: 'org-kyc', role, oldCards, id: card.id, read: { card, versions: [], register: null }, err: '', day: '', setDay: vi.fn(), asOf: null, setAsOf: vi.fn(),
      loadAsOf: vi.fn(), dlg: null, setDlg: (d: { kind: string }) => { opened.push(d.kind); }, busy: '', msg: null, open: vi.fn(), close: vi.fn(), load: vi.fn(),
      act: vi.fn(), makeLink: vi.fn(), fill: { ready: false },
    };
    for (const h of handlers(secCard(c as never, '02'))) (h as () => void)();
    return opened;
  };

  it('after the server stopped: an open card can be ended, and an ended one kept longer', () => {
    expect(dialogs(true, 'active')).toEqual(['end']);
    expect(dialogs(true, 'ended')).toEqual(['hold']);
  });

  it('use kept: while it is on, an ended card is kept longer by the officer only, and an open one has its other actions', () => {
    expect(dialogs(false, 'ended')).toEqual(['hold']);
    expect(dialogs(false, 'ended', 'manager')).toEqual([]);
    expect(dialogs(false, 'active')).toEqual(expect.arrayContaining(['identity', 'review', 'end']));
  });
});

describe('the list of customers', () => {
  it('with no card left says so, and does not ask to open one', () => {
    const cu = { oldCards: true, list: [], all: [], names: {}, err: '', due: false, setDue: vi.fn(), startForm: vi.fn() };
    const node = secCustomers(cu as never, { id: '', open: vi.fn() } as never, '01');
    expect(handlers(node).has(cu.startForm)).toBe(false);
    expect(JSON.stringify(node)).toContain('kyc.closed.empty');
    expect(JSON.stringify(node)).toContain('kyc.closed.lead');
  });
});
