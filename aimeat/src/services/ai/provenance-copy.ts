/**
 * @file src/services/ai/provenance-copy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a COPY of content says about AI: the one answer for every place that copies an item
 *   from one place to another (a memory record, the entries of a cloned knowledge package, a forked app).
 *
 *   The person who copies did not write the bytes, and copying does not change how they were made. So:
 *   - The same account and the same bytes keep the source's own record.
 *   - Another account's copy gets a record of its own that says the same about the same content (level,
 *     involvement, method, medium, model), names the source record in `derivedFrom`, and names the
 *     copier. The source account's private words (its notes, the reason of an exception) stay with it.
 *   - A copy of content whose record is absent says nothing either. An agent that copies is not
 *     stamped as the writer of it, because it wrote nothing.
 * @structure provenanceForCopy(storage, config, input) → a record id, or undefined for "unstated"
 * @usage
 *   const id = await provenanceForCopy(storage, config, {
 *     sourceId: source.aiProvenanceId, principal: caller.principal, content: memoryContentBytes(value),
 *     unchanged: true, pipeline: 'rest.memory_copy', visibility: 'public', held });
 *   await storage.setMemory({ ..., ...(id ? { aiProvenanceId: id } : {}) });
 *   await storeHeldProvenance(storage, held);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, from forkProvenance in services/app/lifecycle.ts; the memory copy and
 *     the package clone carried no record (security review portion 38, coherence C3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AiProvenanceRecordRow } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import type { SurfaceContext } from '../ai-provenance/disclosure.js';
import { mintProvenance } from '../ai-provenance/provenance.js';

export interface ProvenanceCopyInput {
  /** The record the source carries, if any. */
  sourceId: string | null | undefined;
  /** The resolved identity that copies. */
  principal: string;
  /** The bytes of the copy as it is stored. */
  content: string | Uint8Array;
  /** The copy holds exactly the source's content. False for a copy that was changed on the way. */
  unchanged: boolean;
  /** Which code path copied, for the record. */
  pipeline: string;
  /** Who reads the copy. */
  visibility: SurfaceContext['visibility'];
  /** Further records the content was made from, named beside the source's. */
  derivedFrom?: readonly string[];
  /** Words for the record's notes, when the caller has better ones. */
  notes?: string;
  /** Hand a new record back here instead of storing it (mintProvenance says when). */
  held?: AiProvenanceRecordRow[];
}

const COPY_NOTE = 'Copied from another account: this states what the source\'s record said about the same content.';

/** The record a copy carries, or undefined when the source says nothing. */
export async function provenanceForCopy(
  storage: Storage, config: AimeatConfig, input: ProvenanceCopyInput,
): Promise<string | undefined> {
  const source = input.sourceId ? await storage.getAiProvenance(input.sourceId) : undefined;
  if (!source) return undefined;
  const ownerGhii = ownerGhiiOf(input.principal);
  if (source.ownerGhii === ownerGhii && input.unchanged) return source.id;
  if (config.aiProvenance === false) return undefined;
  const { record } = source;
  const copy = await mintProvenance(storage, {
    // The node carries the statement over; it did not watch the generation, and says so.
    stampedBy: 'node', observed: false, ownerGhii, principal: input.principal,
    level: record.level, humanInvolvement: record.humanInvolvement, method: record.method,
    mediaKind: record.mediaKind, mediaType: record.mediaType, resemblesReal: record.resemblesReal,
    // What the rules did when it was made, never the copier's own rules, which were not asked.
    genRules: (record.rules ?? []).map(({ id, version, state }) => ({ id, version, state })),
    content: input.content,
    generator: {
      ...(record.generator?.model ? { model: record.generator.model } : {}),
      ...(record.generator?.provider ? { provider: record.generator.provider } : {}),
      pipeline: input.pipeline,
    },
    // The record names at most a hundred (AiProvenanceSchema.derivedFrom), the source first.
    derivedFrom: [...new Set([source.id, ...(input.derivedFrom ?? [])])].slice(0, 100),
    notes: input.notes ?? COPY_NOTE,
    surface: { visibility: input.visibility, humanAudience: true },
    labelPolicy: config.aiLabelPublic, nodeId: config.nodeId, baseUrl: config.baseUrl,
  }, input.held);
  return copy.id;
}
