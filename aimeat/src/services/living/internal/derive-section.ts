/**
 * @file src/services/living/internal/derive-section.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One section of a living document written by a model from its sources: the prompt, the rules
 *   of the places the sources came from (sources-for-model.ts) and the call. The scheduled pulse
 *   (../pulse.ts) and the page's own "Pulse now" (../derive-now.ts) both write a section here, so a
 *   source meets the same rules whichever of the two sends it.
 *
 *   The answer is only returned: each caller stores the text, the history and the ledger line itself.
 * @structure SectionWords · DerivedSection · deriveSection()
 * @usage
 *   const { answer, given, leftOut, models } = await deriveSection(deps, { holder, reader, readsAll }, words, copies, call);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial: the derive step moved from ../pulse.ts, unchanged (security review portion 98).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { completeForOwner, type CompleteForOwnerOptions } from '../../ai/completion.js';
import { modelsOfAiCall } from '../../ai/call-models.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { sourcesForModel, type LivingSource, type PulseReach } from './sources-for-model.js';

const DERIVE_SYSTEM =
  'You maintain ONE section of a living document. Rewrite the section so it is current, concise and well-organized, using ONLY the sources provided. Keep strictly to the section scope. Output clean markdown only — no preamble. Cite sources inline as 〔origin〕 where useful. Do not invent facts beyond the sources.';

/** What the model is told of the section beside its sources. */
export interface SectionWords { section: unknown; desc: unknown; documentScope: string | undefined }

export interface DerivedSection {
  answer: Awaited<ReturnType<typeof completeForOwner>>;
  /** The sources the model was given. */
  given: LivingSource[];
  /** How many active sources were left out of the call. */
  leftOut: number;
  /** The models that were allowed to answer. */
  models: ModelsOfCall;
}

/**
 * Write one section from its active source copies. The holder of the document pays. Throws the refusal of
 * sourcesForModel when a source may not go to a model, and completeForOwner's when the call fails.
 */
export async function deriveSection(
  deps: { storage: Storage; config: AimeatConfig }, reach: PulseReach, words: SectionWords, copies: readonly MemoryRecord[],
  call: Omit<CompleteForOwnerOptions, 'prompt' | 'systemPrompt' | 'models'>,
): Promise<DerivedSection> {
  const { storage, config } = deps;
  // The sources go to a model: the classification component decides first (TARGET-082). The records the
  // copies were taken from are asked about too, and a regulated domain's mode is applied to the text.
  const models = modelsOfAiCall(storage, config, reach.holder, call);
  const { given, leftOut } = await sourcesForModel(deps, reach, copies, { capability: 'text', models });
  const srcList = given.map(s => `- ${s.text}${s.origin ? ` 〔${s.origin}〕` : ''}`).join('\n');
  const prompt = `Section: ${words.section}\nScope: ${words.desc || ''}\nDocument scope: ${words.documentScope || ''}\n\nSources:\n${srcList}\n\nWrite the section.`;
  const answer = await completeForOwner(storage, config, reach.holder, { ...call, prompt, systemPrompt: DERIVE_SYSTEM, models });
  return { answer, given, leftOut, models };
}
