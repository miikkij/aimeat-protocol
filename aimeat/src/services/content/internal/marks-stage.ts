/**
 * @file src/services/content/internal/marks-stage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pipeline's `risk` stage for one item (pipeline.ts runs it after the facts are
 *   stored): the item's words go to risk-core.ts markText, which keeps the marks beside the item, and
 *   the stage says how it went.
 *
 *   NO WORDS IS NOT CLEAN. A file's words come from its technical read or from its kept text. When they
 *   could not be read now (the kept text is gone and the file is too large, a limit was reached), the
 *   marks made of the same bytes stay with their hold, and the stage is stored as not done with the
 *   reason. Marks of other bytes do not describe the item any more and go, as they always did.
 *
 *   THE SAME WORDS ARE ASKED ONCE. With rules+ai in force, words this stage already gave to the model
 *   under the same rules are not given to it again unless `force` says so (`with` on the stage). Everyone who
 *   may inspect the item may force it, and the model's part is then paid by the one who asks.
 * @structure RiskStageInput · RiskStageResult · runRiskStage · openMarksNow
 * @usage const r = await runRiskStage(deps, { source, hash, text, facts, ... });
 * @version-history
 *   2026-12-30 — A forced check is paid by the account that asks for it (risk-core.ts askedAgainBy).
 *   2026-12-23 — openMarksNow leaves out the marks of an earlier item at the same key (security review
 *     portion 41).
 *   v1.0.0 — 2026-12-23 — Initial: moved from pipeline.ts, with the marks of an item whose words cannot
 *     be read kept (security review portion 41, F-fe9e7db167) and one model call for the same words
 *     (F-4565364089).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { UNCHANGED } from '../../record-cas.js';
import { changeFacts, ownWriter } from '../../content-record/facts-store.js';
import { hashText, markText, openMarks, resolveForHome } from './risk-core.js';
import { entryFor } from '../../content-record/risk-entry.js';
import { detectRiskRules } from '../../content-record/risk-rules.js';
import { getRiskMarks, homeOf } from '../../content-record/risk-store.js';
import { riskTextOf } from '../../content-risk/risk-text.js';
import type { ResolvedRisk, RiskMarks, RiskPoint } from '../../content-risk/risk-types.js';
import type { ContentFacts, ContentSource, StageState } from '../../content-record/types.js';

type Deps = { storage: Storage; config: AimeatConfig };

export interface RiskStageInput {
  ownerGhii: string;
  source: ContentSource;
  /** The hash of the item as the pipeline read it. */
  hash: string;
  /** The words of a file, or null when there are none. */
  text: string | null;
  /** A memory record's value as the pipeline shows it; undefined for a file. */
  memoryValue?: unknown;
  measure: { mimeType: string; size: number };
  /** The facts as they are stored now. */
  facts: ContentFacts;
  point: RiskPoint;
  now: string;
  force: boolean;
  /** The words exist and were not read now: why. Absent when the item has none. */
  notRead?: string;
  /** false: the caller may not spend on an AI model, so words that rules+ai decides are not looked at. */
  mayUseAi?: boolean;
}

export interface RiskStageResult { marks: RiskMarks | null; state: StageState; skipped?: string }

/** What the stage ran with: the words and the rules. Another value of either makes it run again. */
const ranWith = (hash: string, r: ResolvedRisk): string => `${hash}|${r.detect}|${[...r.kinds].sort().join(',')}`;

/** Keep the stage's own state on the stored entry, when it is still about the same words. */
async function keepState(deps: Deps, i: RiskStageInput, state: StageState): Promise<void> {
  await changeFacts(deps, ownWriter(i.ownerGhii), i.facts.sourceId, (cur) => (cur && cur.readFrom === i.hash
    ? { ...cur, stages: { ...cur.stages, risk: state } } : UNCHANGED));
}

/** Mark one item's words, or say why its marks stay as they are. */
export async function runRiskStage(deps: Deps, i: RiskStageInput): Promise<RiskStageResult> {
  const subject = { kind: i.source.kind, owner: i.source.owner, key: i.source.key };
  const memory = i.memoryValue !== undefined;
  // A memory record is marked on its words as every point reads them (risk-text.ts), hashed the same
  // way; a file on the text its technical read took out, bound to its bytes.
  const text = memory ? riskTextOf(i.memoryValue) : i.text ?? '';
  const stored = await getRiskMarks(deps, subject);

  if (!memory && !text.trim()) {
    const ofThese = stored?.contentHash === i.hash;
    if (stored && !ofThese) await markText(deps, { subject, text: '', hash: i.hash, point: i.point, measure: i.measure });
    const why = i.notRead ?? (ofThese && stored.marks.length ? 'The words the marks were made from cannot be read now, so the marks stay as they are.' : undefined);
    const state: StageState = why ? { at: i.now, ok: false, note: why } : { at: i.now, ok: true, note: 'no words to read' };
    await keepState(deps, i, state);
    return { marks: ofThese ? stored : null, state, ...(why ? { skipped: why } : {}) };
  }

  const resolved = await resolveForHome(deps, homeOf(subject));
  const withAi = resolved.detect === 'rules+ai';
  if (withAi && i.mayUseAi === false) {
    const why = 'The rules in force ask an AI model, and that needs the permission ai:use.';
    return { marks: stored, state: i.facts.stages.risk ?? { at: i.now, ok: false, note: why }, skipped: why };
  }
  // The words' own hash: the pipeline's hash of a document leaves out its other fields, which are marked too.
  const ran = ranWith(memory ? hashText(text) : i.hash, resolved);
  const before = i.facts.stages.risk;
  if (withAi && !i.force && i.point === 'request' && before?.ok && before.with === ran) return { marks: stored, state: before };

  let modelRead = false;
  const marks = await markText(deps, {
    subject, text, ...(memory ? {} : { hash: i.hash }), point: i.point, measure: i.measure, resolved,
    ...(i.force && i.point === 'request' ? { askedAgainBy: i.ownerGhii } : {}),
    onModel: (skipped) => { modelRead = !skipped; },
  });
  const state: StageState = { at: i.now, ok: true, ...(marks ? {} : { note: 'nothing marked, or the point is off' }),
    // A model that was not asked, or did not answer, is asked by the next run.
    ...(modelRead ? { with: ran } : {}) };
  await keepState(deps, i, state);
  return { marks, state };
}

/**
 * Whether an item holds marks nobody accepted, for a decision that must not follow its words alone. An
 * item no point has marked yet is looked at with the rules in force, without a model: the arrival's own
 * marking can come after this.
 */
export async function openMarksNow(deps: Deps, source: ContentSource, text: string | null): Promise<boolean> {
  if (deps.config.contentRiskMode === 'off') return false;
  const subject = { kind: source.kind, owner: source.owner, key: source.key };
  const kept = await getRiskMarks(deps, subject);
  const { kinds } = await resolveForHome(deps, homeOf(subject));
  // Marks of an earlier item at this key say nothing about these words (risk-entry.ts).
  const stored = kept?.binned ? await entryFor(deps, subject, kept, { text: text ?? '', hash: hashText(text ?? '') }, kinds) : kept;
  if (stored && openMarks(stored.marks, stored.accepted).length) return true;
  if (!text?.trim()) return false;
  return openMarks(detectRiskRules(text, kinds).marks, stored?.accepted).length > 0;
}
