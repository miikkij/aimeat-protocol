/**
 * @file src/services/notebook/internal/titles-for-model.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The document titles the notebook's placement prompt names as examples, as the model of the
 *   call may read them. The structure is read for the person who asked, who sees every title; what goes to
 *   a model is one more question, asked of the content reader (classification/reader.ts useForAi): the
 *   label, the permission to use AI in that place, and the mode of a regulated data domain.
 *
 *   A TITLE IS AN EXAMPLE, AND THE FILING GOES ON WITHOUT IT. A title that may not go is left out of the
 *   prompt, and its space stays in it, so a note is still filed there. Under protect and drop the title goes
 *   with its details and the names of its record replaced or removed.
 *
 *   THE CALL KEEPS ITS MODEL. The titles are judged by the models the call has (allOf): they go when every
 *   one of them may read them, and an example title never moves the call to another model. Only when all of
 *   them run on this server, and the title was judged so, is the call held to models on this server.
 * @structure ExampleTitle · titlesForModel()
 * @usage const { titles, models } = await titlesForModel(owner, reader, groups);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { MemoryRecord } from '../../../storage/interface.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { modelsOfAiCall } from '../../ai/call-models.js';
import { OWNER_CALLER } from '../../ai/caller-context.js';
import { ClassificationError, memoryTarget } from '../../classification/labels.js';
import type { ContentReader } from '../../classification/reader.js';
import type { OwnerModel } from '../ai.js';

/** One example title, with the record it is the title of. */
export interface ExampleTitle { title: string; record: MemoryRecord }

/** The models of a call as one answer: a rule lets the content go when it lets every one of them. */
function allOf(call: ModelsOfCall): ModelsOfCall {
  let planned: string[] | null = null;
  return {
    allows: ref => call.allows(ref),
    hold: fits => call.hold(fits),
    async narrow(fits) {
      planned ??= (await call.narrow(() => true)).left;
      const refused = planned.find(ref => !fits(ref));
      if (refused === undefined) return { left: planned };
      return { left: [], first: refused };
    },
  };
}

/**
 * The titles of each group (a workspace) that may go into the call, by record, and the models to make the
 * call with. A group that is refused whole is asked about title by title.
 */
export async function titlesForModel(
  owner: OwnerModel, reader: ContentReader, groups: ReadonlyArray<readonly ExampleTitle[]>,
): Promise<{ titles: Map<MemoryRecord, string>; models: ModelsOfCall }> {
  const models = modelsOfAiCall(owner.storage, owner.config, owner.gaii, { ...(owner.model ? { model: owner.model } : {}), appId: owner.appId, ...(owner.who ?? OWNER_CALLER) });
  const judged = allOf(models);
  const titles = new Map<MemoryRecord, string>();
  const ask = async (some: readonly ExampleTitle[]): Promise<boolean> => {
    try {
      const use = await reader.useForAi(some.map(t => memoryTarget(t.record.ownerGaii, t.record.key)), { capability: 'text', models: judged, redacts: true });
      for (const { title, record } of some) {
        const target = memoryTarget(record.ownerGaii, record.key);
        titles.set(record, use ? use.protect(target, title, record.value) : title);
      }
      return true;
    } catch (err) {
      if (err instanceof ClassificationError) return false;
      throw err;
    }
  };
  for (const group of groups) {
    if (!group.length || await ask(group) || group.length === 1) continue;
    for (const one of group) await ask([one]);
  }
  return { titles, models };
}
