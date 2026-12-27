/**
 * @file src/services/compliance/internal/doc-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mark `answerSentBy` of a compliance document (doc-stamps.ts has the rule), for the
 *   two operations a caller writes with, docs-ops.ts writeDocOp and patchItemOp. An answer named
 *   `evidence` is compared with what the node itself reads: its register drafts, and its own list of
 *   processors. The drafts are read only when a call names an answer as evidence that is new or changed.
 *
 *   A balancing test is not here: lia-write.ts decides the source of each of its answers itself.
 * @structure markDocAnswers()
 * @usage doc = await markDocAnswers(deps, 'registers', scope, stored, doc, { by: caller.sub, forSomeone: true });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, F-816947c890).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { stableStringify } from '../../../utils/stable-json.js';
import { appRegisterDraft, derivedProcessors, nodeRegistersDraft, organismRegisterDraft } from '../derived.js';
import { markSenders, needsProof, type AnswerSender, type Entry } from '../../compliance-record/doc-stamps.js';
import type { ComplianceScope } from '../../compliance-record/docs.js';
import { isSingleDocKind, type ComplianceDocKind, type ComplianceDocs } from '../../compliance-record/docs-schemas.js';
import { appPartiesRegister } from '../register-drafts.js';

type Deps = { storage: Storage; config: AimeatConfig };
const map = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** What the node itself reads for a kind, by the entry's id. */
async function ownReading(deps: Deps, kind: ComplianceDocKind, scope: ComplianceScope): Promise<Map<unknown, Entry>> {
  const { storage, config } = deps;
  const of = (items: readonly unknown[]): Map<unknown, Entry> => new Map(items.filter(Boolean).map(i => [(i as Entry).id, i as Entry]));
  if (kind === 'processors') return of(derivedProcessors(config));
  if (kind !== 'registers') return new Map();
  if (scope.kind === 'node') return of(nodeRegistersDraft(config));
  if (scope.kind === 'organism') return of(await organismRegisterDraft(storage, scope.organismId, { nodeId: config.nodeId }));
  const [draft, parties] = await Promise.all([
    appRegisterDraft(storage, `${scope.ownerName}@${config.nodeId}`, scope.app), appPartiesRegister(deps, scope.ownerName, scope.app),
  ]);
  return of([draft.register, parties]);
}

const withMark = <T extends Entry>({ answerSentBy: _sent, ...rest }: T, sentBy: unknown): T =>
  (sentBy ? { ...rest, answerSentBy: sentBy } : rest) as unknown as T;

/** The document with `answerSentBy` as the node decides it; a value the caller sent there is dropped. */
export async function markDocAnswers<K extends ComplianceDocKind>(
  deps: Deps, kind: K, scope: ComplianceScope, stored: ComplianceDocs[K], asked: ComplianceDocs[K], sender: AnswerSender,
): Promise<ComplianceDocs[K]> {
  if (kind === 'frameworks') {
    const was = stored as unknown as Entry, is = asked as unknown as Entry;
    const out: Record<string, Record<string, string>> = {};
    for (const fw of Object.keys(map(is.answerSources))) {
      const sent = markSenders(
        { answers: map(map(was.answers)[fw]), sources: map(map(was.answerSources)[fw]), sentBy: map(map(was.answerSentBy)[fw]) },
        { answers: map(map(is.answers)[fw]), sources: map(map(is.answerSources)[fw]) }, sender,
        // The node reads no framework answer from its own records.
        () => false,
      );
      if (sent) out[fw] = sent;
    }
    return withMark(is, Object.keys(out).length ? out : null) as unknown as ComplianceDocs[K];
  }
  if (isSingleDocKind(kind) || kind === 'lias') return asked;
  const before = new Map((stored as { items: Entry[] }).items.map(i => [i.id, i]));
  const items = (asked as { items: Entry[] }).items;
  const read = (e: Entry | undefined) => ({ answers: e ?? {}, sources: map(e?.answerSources), sentBy: map(e?.answerSentBy) });
  const own = items.some(i => needsProof(read(before.get(i.id)), read(i))) ? await ownReading(deps, kind, scope) : new Map<unknown, Entry>();
  return {
    items: items.map((i) => {
      const node = own.get(i.id);
      return withMark(i, markSenders(read(before.get(i.id)), read(i), sender,
        (key, value) => node?.[key] !== undefined && stableStringify(node[key]) === stableStringify(value)));
    }),
  } as unknown as ComplianceDocs[K];
}
