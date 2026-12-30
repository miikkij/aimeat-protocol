/**
 * @file src/services/structure/history-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism's structure timeline as one reader may see it. The timeline is recorded
 *   from the creator's view (snapshot.ts): every workspace's spaces, their counts, and change lines
 *   such as "+3 docs in X". The overview and the graph show a workspace the reader may not read by
 *   its name only, and so does this view: such a workspace keeps its id and name, its spaces and
 *   counts go, and each version's change line is written again from the pruned versions, so no line
 *   counts what happens inside it (secaudit unitreview 2026-12-10, F-dffed8c1b9).
 * @structure TimelineVersion · structureTimelineFor
 * @usage
 *   const view = await structureTimelineFor(current, history, wsId => canReadWorkspace(...));
 * @version-history
 *   2026-12-30 — Each version's fingerprint is read field by field (snapshot.ts storedFingerprint), so one
 *     of another form no longer ends the timeline (security review portion 98, V1-12).
 *   2026-12-13 — A version whose only change is inside a workspace the reader may not read names no
 *     actor and no time (_actor, _recordedAt), and an earlier such version is left out of the timeline;
 *     the current version stays (F-20e70d5a98).
 *   v1.0.0 — 2026-12-11 — Initial (F-dffed8c1b9). A version that changed a hidden workspace keeps only
 *     the rewritten change line as its event, since the act's own words name the space and the count.
 */
import { diffSummary, storedFingerprint, type StructureFingerprint } from './snapshot.js';
import { stableStringify } from '../../utils/stable-json.js';

/** One version of the timeline: the record's value with its fingerprint and change line. */
export interface TimelineVersion { value: unknown }

interface StructureValue { fingerprint?: StructureFingerprint; _event?: string; _diff?: string; [field: string]: unknown }

/**
 * `versions` newest first (the current record, then its history). Answers them in the same order,
 * unchanged when the reader may read every workspace the timeline names.
 */
export async function structureTimelineFor<T extends TimelineVersion>(
  versions: readonly T[], canRead: (wsId: string) => Promise<boolean>,
): Promise<T[]> {
  const read = new Map(versions.map(v => [v as TimelineVersion, storedFingerprint(v.value)]));
  const fingerprintOf = (v: TimelineVersion): StructureFingerprint | null => read.get(v) ?? null;
  const hidden = new Set<string>();
  const asked = new Set<string>();
  for (const v of versions) {
    for (const w of fingerprintOf(v)?.workspaces ?? []) {
      if (asked.has(w.id)) continue;
      asked.add(w.id);
      if (!(await canRead(w.id))) hidden.add(w.id);
    }
  }
  if (!hidden.size) return [...versions];
  const pruned = versions.map(v => {
    const fp = fingerprintOf(v);
    if (!fp) return null;
    return {
      ...fp,
      workspaces: fp.workspaces.map(w => (hidden.has(w.id) ? { id: w.id, name: w.name, totalRecords: 0, totalDocuments: 0, spaces: [] } : w)),
    };
  });
  // What a hidden workspace looked like in each version, to tell which versions changed inside one.
  const hiddenState = versions.map(v => JSON.stringify((fingerprintOf(v)?.workspaces ?? []).filter(w => hidden.has(w.id))));
  // A version the reader sees no difference in, against the version before it: its change was made
  // only inside a hidden workspace (a version is recorded only when the structure changed). Who made
  // it and when are not the reader's (F-20e70d5a98).
  const visibleState = pruned.map(fp => (fp ? stableStringify(fp) : null));
  const hiddenOnly = (i: number): boolean =>
    i + 1 < versions.length && visibleState[i] !== null && visibleState[i] === visibleState[i + 1];
  const shown = versions.map((v, i) => {
    const fp = pruned[i];
    if (!fp) return v;
    const value = v.value as StructureValue;
    // The event's own words before the change line come from the act that caused it ("deleted 3
    // record(s) in salaries"), so a version that changed a hidden workspace keeps only the rewritten
    // change line (change-prover, 2026-12-11).
    const touchedHidden = i + 1 >= versions.length || hiddenState[i] !== hiddenState[i + 1];
    // The change line from the version before, pruned the same way. The oldest version in the window
    // has none before it, and its line is kept only when it named no workspace.
    const before = pruned[i + 1];
    const original = typeof value._diff === 'string' ? value._diff : '';
    const diff = before
      ? diffSummary(before, fp)
      : (original === 'initial snapshot' || !/ in |workspace "/.test(original) ? original : 'structure changed');
    const event = typeof value._event !== 'string' ? value._event
      : touchedHidden ? diff
      : original && value._event.endsWith(original) ? `${value._event.slice(0, value._event.length - original.length)}${diff}`
      : value._event;
    const shownValue: StructureValue = { ...value, fingerprint: fp, _diff: diff, ...(event !== undefined ? { _event: event } : {}) };
    if (hiddenOnly(i)) { delete shownValue._actor; delete shownValue._recordedAt; }
    return { ...v, value: shownValue };
  });
  // The current version (first) stays, since it is the structure now; an earlier version the reader
  // sees no difference in is left out, so the timeline does not count the changes made inside.
  return shown.filter((_, i) => i === 0 || !hiddenOnly(i));
}
