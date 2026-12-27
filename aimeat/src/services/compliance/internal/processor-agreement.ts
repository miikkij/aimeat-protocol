/**
 * @file src/services/compliance/internal/processor-agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a processor of the node's list has a data processing agreement now (GDPR art. 28).
 *
 *   An agreement with a processor is written in up to three places: the agreements the node keeps
 *   (agreements.ts), the entry's `agreement` (one of those, or one kept somewhere else, with the state the
 *   operator wrote), and `dpaSignedAt`, the date of a contract signed elsewhere. The date says that a
 *   contract was signed, never that it still holds, so an agreement that has ended or expired takes away
 *   the date it was recorded with; a contract signed after that end counts again.
 *
 *   An agreement of the node is this processor's when the entry names it, or when this node is its
 *   controller and the other party has the processor's name. One that ended before it ever came into force
 *   says nothing about the processor.
 * @structure ProcessorAgreement · processorAgreement(p, agreements) · withAgreementState(storage, nodeId, processors)
 * @usage const { covered, lapsed } = processorAgreement(p, await listAgreements(storage, nodeId));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item 52.4).
 */
import type { Storage } from '../../../storage/interface.js';
import { asSent, listAgreements, sameParty, statusOf } from '../agreements.js';
import type { Agreement } from './agreements-schemas.js';
import type { ComplianceProcessor } from '../../compliance-record/docs-schemas.js';

export interface ProcessorAgreement {
  /** An agreement holds now. */
  covered: boolean;
  /** Why it does not, when one held before: the agreement, and when it ended (null when nobody wrote the date). */
  lapsed: { id: string; how: 'ended' | 'expired'; at: string | null } | null;
}

/** An agreement that held once and holds no more, with the time it was signed. */
type Past = NonNullable<ProcessorAgreement['lapsed']> & { signedAt: string | null };

/** The agreements of the node with this processor: the company of the version that was sent, never of a later draft. */
const withProcessor = (p: ComplianceProcessor, agreements: readonly Agreement[]): Agreement[] =>
  agreements.filter(a => a.id === p.agreement?.agreementId || (a.ourRole === 'controller' && sameParty({ name: p.name }, (asSent(a) ?? a).counterparty)));

/** When the last version that held was signed, or null when none did. */
const signedOf = (a: Agreement): string | null => a.versions.map(v => v.signedAt).filter((x): x is string => !!x).at(-1) ?? null;

/** Was a contract dated `signed` made after `past` ended? On the day of the end, only when that is not the day `past` was signed. */
function newerThan(signed: string, past: Past): boolean {
  const day = (iso: string) => new Date(iso).toISOString().slice(0, 10);
  if (!past.at) return !!past.signedAt && day(signed) > day(past.signedAt);
  return Date.parse(signed) > Date.parse(past.at)
    || (day(signed) === day(past.at) && !!past.signedAt && day(signed) > day(past.signedAt));
}

export function processorAgreement(p: ComplianceProcessor, agreements: readonly Agreement[]): ProcessorAgreement {
  const ours = withProcessor(p, agreements);
  const slot = p.agreement && !ours.some(a => a.id === p.agreement!.agreementId) ? p.agreement : null;
  if (ours.some(a => statusOf(a) === 'signed') || slot?.status === 'signed') return { covered: true, lapsed: null };

  const past: Past[] = ours.flatMap((a) => {
    const how = statusOf(a);
    const signedAt = signedOf(a);
    return signedAt && (how === 'ended' || how === 'expired') ? [{ id: a.id, how, at: a.endedAt ?? null, signedAt }] : [];
  });
  if (slot && (slot.status === 'ended' || slot.status === 'expired')) past.push({ id: slot.agreementId, how: slot.status, at: null, signedAt: slot.signedAt ?? null });
  past.sort((a, b) => (b.at ?? b.signedAt ?? '').localeCompare(a.at ?? a.signedAt ?? ''));

  if (p.dpaSignedAt && past.every(x => newerThan(p.dpaSignedAt!, x))) return { covered: true, lapsed: null };
  const last = past[0];
  return { covered: false, lapsed: last ? { id: last.id, how: last.how, at: last.at } : null };
}

/**
 * The processors with the state each entry's `agreement` has now, when the node keeps that agreement: the
 * entry's own state was written once and does not follow it. A state the entry has no word for
 * (`test-signed`) stays as written.
 */
export async function withAgreementState<T extends ComplianceProcessor>(storage: Storage, nodeId: string, processors: T[]): Promise<T[]> {
  if (!processors.some(p => p.agreement)) return processors;
  const byId = new Map((await listAgreements(storage, nodeId)).map(a => [a.id, statusOf(a)]));
  return processors.map((p) => {
    const now = p.agreement && byId.get(p.agreement.agreementId);
    return !now || now === 'test-signed' || now === p.agreement!.status ? p : { ...p, agreement: { ...p.agreement!, status: now } };
  });
}
