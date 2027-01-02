/**
 * @file src/services/classification/effective.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The EFFECTIVE label of content (plan doc-mvdipuyqraas, L1.3): the highest-ranked of
 *   the content's own label (or the policy's default when it has none) and the labels of the
 *   containers it sits in, with where it came from.
 *     organism or workspace content, a row, a file shared into a workspace:
 *                       own, its workspace's, its organism's
 *     a comment:        the same, and the label of the document or the row it is on (comment-anchor.ts)
 *     a workspace:      own, its organism's
 *     a board post:     the default raised to its board's (a post has no label of its own)
 *     an app's data:    own, its app's (containers.ts, AN APP'S DATA)
 *     an organism, a board, an app: own
 *   A container counts only with a label someone or something set on it: a container with no row,
 *   or a row that only carries a suggestion over the default, raises nothing, so content labelled
 *   Public stays Public in a workspace nobody classified.
 *
 *   ONE FUNCTION. effectiveLabels() is what the reader (reader.ts: show, useForAi, leave, the
 *   audit and the audience), the federation exit (egress.ts, through leave) and the exposure report
 *   (through show) decide on, and what the label read (labels.ts readContentLabel) reports as
 *   `effective`. effectiveLabel() is the same for one target.
 *
 *   COST. One batch per call: the content's own labels as labelsFor reads them (one query per kind
 *   and scope), then every distinct container of the whole list in one query per container kind and
 *   scope. A page of a thousand records in one workspace reads two container rows' worth of queries,
 *   not a thousand.
 *
 *   WHO MAY LEARN ABOUT A LABEL. decidingLabels() names the labels whose AI rule and reader audience
 *   decide who may read or move a label and who sees it in the explorer: the content's own label (or
 *   the default) and its effective label. The label read, set, review and exception (labels.ts) and
 *   the explorer (explorer.ts) ask it, so a container's label keeps out of an item's label whoever
 *   the reader keeps out of the item (secaudit 2026-12, F-b4b65367ba, F-45808bbcd1).
 * @structure EffectiveFrom · EffectiveLabel · effectiveLabels() · effectiveLabel() · decidingLabels()
 * @usage
 *   const eff = await effectiveLabels(storage, policy, targets);   // Map by targetId()
 *   const { label, from } = await effectiveLabel(deps, target);
 *   for (const l of decidingLabels(policy, row.label, eff.get(targetId(row))?.label)) ...
 * @version-history
 *   v1.3.0 — 2027-01-02 — A comment's label is at least that of the document or the row it is on (Core COL-10);
 *     `on` names that content, so an exception made for it holds for its comments.
 *   v1.2.0 — 2026-12-22 — A row finds its space's label whatever the space is called (row-address.ts),
 *     and keeps it while a suggestion waits on the row.
 *   v1.1.0 — 2026-12-14 — decidingLabels(): the own label and the effective label, which the label
 *     access checks and the explorer ask, so a workspace's, organism's or app's label also decides
 *     who reads or moves the label of the content in it (secaudit 2026-12, F-b4b65367ba, F-45808bbcd1).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvdipuyqraas, L1.3).
 */
import type { Storage, ContentLabelRow, ContentLabelTarget, ContentLabelKind } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { labelById, type ClassificationLabel, type ClassificationPolicy } from './defaults.js';
import { isSetLabel, labelsFor, targetId } from './label-rows.js';
import { rowSpaceOf } from './row-address.js';
import { containersOf, type ContainerFrom } from './containers.js';
import { commentAnchors } from './comment-anchor.js';
import { policyFor } from './policy.js';

/** Where an effective label came from: the content itself, the document or row a comment is on, or a container. */
export type EffectiveFrom = 'own' | 'document' | ContainerFrom;

export interface EffectiveLabel {
  label: string;
  from: EffectiveFrom;
}

/** The effective label, with the content's own stored row (null when it has none). */
export interface EffectiveRead extends EffectiveLabel {
  row: ContentLabelRow | null;
  /**
   * With `from` 'document': the document or the row whose label a comment takes, when one alone carries
   * a label. An exception the person made for that content is asked for its comments too (reader.ts).
   */
  on?: ContentLabelTarget;
}

/** A label a comment takes, and the content a person makes an exception for to open it. */
interface CommentedLabel {
  label: string;
  on: ContentLabelTarget;
}

/** The stored labels of containers, by targetId: one query per kind and scope; defaults left out. */
async function storedContainerLabels(storage: Storage, targets: readonly ContentLabelTarget[]): Promise<Map<string, string>> {
  const groups = new Map<string, { kind: ContentLabelKind; scope: string; keys: string[] }>();
  for (const t of targets) {
    const g = `${t.kind}\u0000${t.scope}`;
    const cur = groups.get(g) ?? { kind: t.kind, scope: t.scope, keys: [] };
    cur.keys.push(t.key);
    groups.set(g, cur);
  }
  const out = new Map<string, string>();
  await Promise.all([...groups.values()].map(async g => {
    for (const row of await storage.getContentLabels(g.kind, g.scope, g.keys)) {
      // A row that only carries a waiting suggestion holds the default label: nobody set it.
      if (row.source !== 'default') out.set(targetId(row), row.label);
    }
  }));
  return out;
}

/**
 * The labels someone set on what each comment among the targets is on, by the comment's targetId: the
 * document's (its copies folded in, label-rows.ts labelsFor), or the row's, or its row space's for a row
 * with none of its own. A list without comments reads nothing (comment-anchor.ts).
 */
async function commentedLabels(storage: Storage, policy: ClassificationPolicy, targets: readonly ContentLabelTarget[]): Promise<Map<string, CommentedLabel[]>> {
  const out = new Map<string, CommentedLabel[]>();
  const anchors = await commentAnchors(storage, targets);
  if (!anchors.size) return out;
  const asked = new Map<string, ContentLabelTarget>();
  for (const list of anchors.values()) {
    for (const a of list) for (const t of [a.document, a.row, rowSpaceOf(a.row)]) asked.set(targetId(t), t);
  }
  const found = await labelsFor(storage, policy, [...asked.values()]);
  const setOn = (t: ContentLabelTarget): string | null => {
    const at = found.get(targetId(t));
    return isSetLabel(at?.row) ? at!.label : null;
  };
  for (const [id, list] of anchors) {
    out.set(id, list.flatMap(a => [
      { label: setOn(a.document), on: a.document },
      { label: setOn(a.row) ?? setOn(rowSpaceOf(a.row)), on: a.row },
    ]).filter((l): l is CommentedLabel => l.label !== null));
  }
  return out;
}

/**
 * The effective label of each target under `policy` (the policy of the targets' scope; a target's
 * containers share it: the organism's for organism content, the owner's for personal content). A
 * row with no label of its own takes its row space's (decided 2026-09-29; row-address.ts rowSpaceOf),
 * and that is its own label here. A row where only a suggestion waits has none of its own.
 */
export async function effectiveLabels(
  storage: Storage, policy: ClassificationPolicy, targets: readonly ContentLabelTarget[],
): Promise<Map<string, EffectiveRead>> {
  const out = new Map<string, EffectiveRead>();
  if (!targets.length) return out;
  const own = await labelsFor(storage, policy, [...targets]);
  const unlabelled = (t: ContentLabelTarget) => t.kind === 'row' && !isSetLabel(own.get(targetId(t))?.row);
  const orphanRows = targets.filter(unlabelled);
  const spaces = orphanRows.length ? await labelsFor(storage, policy, orphanRows.map(rowSpaceOf)) : new Map<string, { label: string; row: ContentLabelRow | null }>();
  const ofSpace = (t: ContentLabelTarget): string => {
    const space = spaces.get(targetId(rowSpaceOf(t)));
    return isSetLabel(space?.row) ? space!.label : policy.defaultLabel;
  };

  const floors = targets.map(t => containersOf(t));
  const distinct = new Map<string, ContentLabelTarget>();
  for (const list of floors) for (const c of list) distinct.set(targetId(c.target), c.target);
  const stored = distinct.size ? await storedContainerLabels(storage, [...distinct.values()]) : new Map<string, string>();

  const commented = await commentedLabels(storage, policy, targets);

  const rank = (id: string) => labelById(policy, id)?.rank ?? -1;
  targets.forEach((t, i) => {
    const mine = own.get(targetId(t));
    const ownId = unlabelled(t) ? ofSpace(t) : (mine?.label ?? policy.defaultLabel);
    let best: Omit<EffectiveRead, 'row'> = { label: ownId, from: 'own' };
    const onContent = commented.get(targetId(t)) ?? [];
    for (const c of onContent) {
      if (rank(c.label) > rank(best.label)) best = { label: c.label, from: 'document', ...(onContent.length === 1 ? { on: c.on } : {}) };
    }
    for (const c of floors[i]!) {
      const id = stored.get(targetId(c.target));
      if (id && rank(id) > rank(best.label)) best = { label: id, from: c.from };
    }
    out.set(targetId(t), { ...best, row: mine?.row ?? null });
  });
  return out;
}

/**
 * The labels that decide who may learn about content's label (the file header): its own label, or the
 * policy's default when it has none, and its effective label when that is another one. A label the
 * policy does not have is left out. Each is asked for its AI rule and its reader audience.
 */
export function decidingLabels(policy: ClassificationPolicy, ownId: string | null | undefined, effectiveId: string | null | undefined): ClassificationLabel[] {
  const own = labelById(policy, ownId ?? policy.defaultLabel);
  const eff = effectiveId ? labelById(policy, effectiveId) : undefined;
  return [own, eff].filter((l, i, all): l is ClassificationLabel => !!l && all.indexOf(l) === i);
}

/** The effective label of one target, under the policy of its scope. */
export async function effectiveLabel(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'classificationMode' | 'nodeId'> }, target: ContentLabelTarget,
): Promise<EffectiveLabel> {
  const policy = await policyFor(deps.storage, deps.config, target.scope);
  const e = (await effectiveLabels(deps.storage, policy, [target])).get(targetId(target))!;
  return { label: e.label, from: e.from };
}
