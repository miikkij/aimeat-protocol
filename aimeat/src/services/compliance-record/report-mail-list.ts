/**
 * @file src/services/compliance-record/report-mail-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of addresses that get the compliance report by e-mail, when an operator stops being
 *   one: the role is taken, or the account is closed or erased. Such an address leaves the list, and the
 *   operators that remain are told and can add it again (Jouni, 2026-12-29).
 *
 *   ONLY THE ACCOUNT'S OWN ADDRESS LEAVES. An address of no account, such as an outside auditor's, stays, and
 *   so does one that a remaining operator's account has too. Addresses are compared without letter case.
 *
 *   THE NOTICE OF AN ERASURE HOLDS NO NAME AND NO ADDRESS, because it outlives the account.
 *
 *   What the list holds and how it is sent is in services/compliance-report/report-mail.ts. This file is here
 *   because the account services end an operator, and they do not import the report.
 * @structure REPORT_MAIL_KEY · OperatorEnd · takeEndedOperatorOffReportMail
 * @usage await takeEndedOperatorOffReportMail(storage, nodeId, 'bob', 'role');
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, C-3).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { notify, type NotifyInput } from '../notify.js';
import { activeOperatorNames } from '../operators.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { securityOwner } from '../security-incident.js';

export const REPORT_MAIL_KEY = 'compliance.report_mail';

/** How an operator stopped being one. */
export type OperatorEnd = 'role' | 'closed' | 'erased';

type Row = { email?: unknown };
type List = { recipients?: unknown } | null;
const rowsOf = (list: List): Row[] => (Array.isArray(list?.recipients) ? list.recipients as Row[] : []);

/** Whether an address of the list is the account's: its notification address, or the one it signed up or in with. */
async function ownAddress(storage: Storage, name: string): Promise<(email: string) => boolean> {
  const ghii = await storage.getGHIIByOwner(name);
  const plain = ghii?.notificationEmail?.trim().toLowerCase();
  const hash = ghii?.emailHash;
  return email => (!!plain && email === plain) || (!!hash && createHash('sha256').update(email).digest('hex') === hash);
}

type Words = Pick<NotifyInput, 'title' | 'body' | 'i18n'>;
const WORDS: Record<OperatorEnd, (name: string, email: string) => Words> = {
  role: (name, email) => ({
    title: `${email} no longer gets the compliance report`,
    body: `${name} is no longer an operator, so the address was removed from the list. If this person should still get the report, add the address again on the Compliance page.`,
    i18n: { key: 'compliance_report_mail_role_ended', vars: { name, email } },
  }),
  closed: (name, email) => ({
    title: `${email} no longer gets the compliance report`,
    body: `The operator's account ${name} was closed, so the address was removed from the list. If this person should still get the report, add the address again on the Compliance page.`,
    i18n: { key: 'compliance_report_mail_account_closed', vars: { name, email } },
  }),
  erased: () => ({
    title: 'One address no longer gets the compliance report',
    body: 'An operator\'s account was erased, so its address was removed from the list. The Compliance page shows who gets the report, and you can add an address there.',
    i18n: { key: 'compliance_report_mail_account_erased' },
  }),
};

/**
 * Take the address of an account that is no operator any more off the list, and tell the operators that
 * remain. The account's own rows are read, so an erasure calls this before it removes them. Answers how
 * many addresses left; the caller has asked that the account was an operator.
 */
export async function takeEndedOperatorOffReportMail(storage: Storage, nodeId: string, name: string, why: OperatorEnd): Promise<number> {
  const owner = securityOwner(nodeId);
  if (!rowsOf((await storage.getMemory(owner, REPORT_MAIL_KEY))?.value as List ?? null).length) return 0;
  const remaining = (await activeOperatorNames(storage)).filter(o => o !== name);
  const theirs = await ownAddress(storage, name);
  const kept = await Promise.all(remaining.map(o => ownAddress(storage, o)));
  let gone: string[] = [];
  await updateRecord<List>(storage, owner, REPORT_MAIL_KEY, v => (v ?? null) as List, (cur) => {
    const rows = rowsOf(cur);
    const leaves = (r: Row): boolean => {
      if (typeof r?.email !== 'string') return false;
      const email = r.email.trim().toLowerCase();
      return theirs(email) && !kept.some(has => has(email));
    };
    gone = rows.filter(leaves).map(r => String(r.email));
    return gone.length ? { ...cur, recipients: rows.filter(r => !leaves(r)) } : UNCHANGED;
  }, { tag: 'compliance-report-mail' });
  for (const email of gone) {
    for (const operator of remaining) {
      const ghii = `${operator}@${nodeId}`;
      await notify(storage, ghii, {
        type: 'compliance_report_mail_operator_ended', ...WORDS[why](name, email), link: '/v1/admin?tab=compliance',
      });
      emitChange('notifications', ghii);
    }
  }
  if (gone.length) emitChange('compliance');
  return gone.length;
}
